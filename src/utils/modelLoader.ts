import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FaceData, FoldEdgeKind, IslandData, ObjManufacturingData, ObjPatchKind, ObjPatchRecognitionReport, ObjRegionCertificate, ObjRegionReport, ObjUnfoldCutReason, PartInfo, PartId, SegaDiagnostics } from '@/types/model';
import { absorbObjRegions, buildObjRegionSeed, findObjLocalRegions, ObjRegionSeed, restoreObjRegionCertificate } from './objManufacturingRegions';
import {
  HIGH_POLY_FACE_THRESHOLD,
  WasmQemSimplificationReport,
  autoPreSimplifyUploadedFileIfHighPoly,
  simplifyFaceDataArrayWasmIfHighPoly,
} from '@/utils/qemSimplifier';
import { splitIslandBottlenecks } from '@/utils/seamDetector';
import { MeshTopologyPreprocessingReport, prepareMeshTopology } from '@/utils/meshPreprocessing';
import { OBJ_CANVAS_PX_PER_MM, OBJ_MM_PER_WORLD_UNIT, canProjectObjPatch, legalObjEdge, patchFrame, polygonAreaNormal, polygonsOverlap2D, prepareObjPatchFaces, spatialEdgeKey, topologyVertexKey } from '@/utils/objPatches';

export async function segmentCurrentModel(
  faces: FaceData[], parts: PartInfo[], lockedFaceGroups: number[][],
): Promise<{
  parts: PartInfo[];
  facePartIds: Map<number, PartId>;
  diagnostics: SegaDiagnostics;
  skipped: { partId: string; reason: string }[];
}> {
  const response = await fetch('/api/papercraft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'segment_current',
      payload: {
        faces: faces.map(({ id, partId, vertices, vertexIndices, objMetadata, objSourceFaceId, patchId }) =>
          ({ id, partId, vertices, vertexIndices, objMetadata, objSourceFaceId, patchId })),
        lockedFaceGroups,
      },
    }),
  });
  const data = await response.json();
  if (!response.ok || data.error || data.status !== 'success') {
    throw new Error(data.error || data.detail || '当前工程分件失败');
  }
  const byId = new Map(faces.map((face) => [face.id, face]));
  const parentParts = new Map(parts.map((part) => [part.id, part]));
  const groups: { parentPartId: string; faceIds: number[]; isMainBody: boolean; confidence?: number }[] = data.groups;
  if (!Array.isArray(groups) || !data.diagnostics || !Array.isArray(data.skipped)) {
    throw new Error('分件结果协议无效');
  }
  const faceGroups = new Map<number, number>();
  const perParent = new Map<string, typeof groups>();
  groups.forEach((group, index) => {
    if (!parentParts.has(group.parentPartId) || !Array.isArray(group.faceIds) || !group.faceIds.length) {
      throw new Error('分件结果包含无效部件');
    }
    for (const id of group.faceIds) {
      if (!Number.isSafeInteger(id) || byId.get(id)?.partId !== group.parentPartId || faceGroups.has(id)) {
        throw new Error('分件结果面归属重复、跨原部件或越界');
      }
      faceGroups.set(id, index);
    }
    const siblings = perParent.get(group.parentPartId) || [];
    siblings.push(group);
    perParent.set(group.parentPartId, siblings);
  });
  if (byId.size !== faces.length || faceGroups.size !== faces.length) throw new Error('分件结果未完整覆盖当前模型');
  const atomicGroups = new Map<string, number[]>();
  for (const face of faces) {
    if (face.objSourceFaceId === undefined) continue;
    const key = JSON.stringify([face.partId, face.objMetadata?.object_id, face.objSourceFaceId]);
    const ids = atomicGroups.get(key) || [];
    ids.push(face.id);
    atomicGroups.set(key, ids);
  }
  for (const ids of [...lockedFaceGroups, ...Array.from(atomicGroups.values())]) {
    if (new Set(ids.map((id) => faceGroups.get(id))).size > 1) throw new Error('分件结果拆开了受保护区域');
  }
  const facePartIds = new Map<number, PartId>();
  const nextParts: PartInfo[] = [];
  const usedIds = new Set(parts.map((part) => part.id));
  for (const parent of parts) {
    const siblings = perParent.get(parent.id);
    if (!siblings) { nextParts.push(parent); continue; }
    if (siblings.length === 1) {
      nextParts.push(parent);
      siblings[0].faceIds.forEach((id) => facePartIds.set(id, parent.id));
      continue;
    }
    siblings.sort((a, b) => Number(b.isMainBody) - Number(a.isMainBody) || b.faceIds.length - a.faceIds.length || a.faceIds.reduce((min, id) => Math.min(min, id), Infinity) - b.faceIds.reduce((min, id) => Math.min(min, id), Infinity));
    siblings.forEach((group, index) => {
      let id = parent.id;
      if (index > 0) {
        const base = `${parent.id}_sega_${group.faceIds.reduce((min, faceId) => Math.min(min, faceId), Infinity)}`;
        id = base;
        for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}_${suffix}`;
        usedIds.add(id);
      }
      const part: PartInfo = {
        ...parent, id, name: index === 0 ? parent.name : `${parent.name} · 分件 ${index}`,
        color: index === 0 ? parent.color : SEGA_PART_PALETTE[(parts.length + nextParts.length) % SEGA_PART_PALETTE.length],
        faceCount: group.faceIds.length, isMainBody: group.isMainBody,
        confidence: group.confidence, boundaryEdges: undefined,
      };
      nextParts.push(part);
      group.faceIds.forEach((faceId) => facePartIds.set(faceId, id));
    });
  }
  return { parts: nextParts, facePartIds, diagnostics: data.diagnostics, skipped: data.skipped };
}

export function getPartPatchRecognitionDisabledReason(
  faces: FaceData[], parts: PartInfo[], islands: IslandData[], isUnfolded: boolean,
): string | null {
  if (!faces.length) return '请先导入模型';
  if (isUnfolded || islands.some((island) => island.objRegion || island.flaps.some((flap) => flap.faceId === undefined))) {
    return '已有展开或受保护区域，请在展开前重新识别面片';
  }
  const partIds = new Set(parts.map((part) => part.id));
  const faceIds = new Set<number>();
  const positions = new Map<number, [number, number, number]>();
  const sourceParts = new Map<string, string>();
  for (const face of faces) {
    if (!Number.isSafeInteger(face.id) || face.id < 1 || faceIds.has(face.id) || !partIds.has(face.partId) ||
        !Number.isSafeInteger(face.objSourceFaceId) || face.objSourceFaceId! < 0 ||
        !Number.isSafeInteger(face.objMetadata?.object_id) || face.objMetadata!.object_id < 0 ||
        !Array.isArray(face.vertexIndices) || !Array.isArray(face.vertices) || face.vertices.length < 3 ||
        face.vertexIndices.length !== face.vertices.length || new Set(face.vertexIndices).size !== face.vertexIndices.length) {
      return '需要完整的 OBJ 来源拓扑；其他模型仍可手动分件或直接展开';
    }
    faceIds.add(face.id);
    const source = `${face.objMetadata!.object_id}:${face.objSourceFaceId}`;
    if (sourceParts.has(source) && sourceParts.get(source) !== face.partId) return '同一原始面跨越了部件边界，无法安全重新识别';
    sourceParts.set(source, face.partId);
    for (let corner = 0; corner < face.vertices.length; corner++) {
      const id = face.vertexIndices[corner], position = face.vertices[corner];
      if (!Number.isSafeInteger(id) || id < 0 || !Array.isArray(position) || position.length !== 3 ||
          !position.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        return '需要完整的 OBJ 来源拓扑；其他模型仍可手动分件或直接展开';
      }
      const previous = positions.get(id);
      if (previous && previous.some((value, axis) => value !== position[axis])) return '原始顶点编号存在坐标冲突，无法安全重新识别';
      positions.set(id, position);
    }
  }
  return null;
}

export async function recognizePartPatches(
  faces: FaceData[], parts: PartInfo[], customSeamKeys: string[],
  customSeamSegments: [[number, number, number], [number, number, number]][], planarToleranceMm = 0.1,
): Promise<{
  facePatches: Map<number, { patchId: number; patchKind: ObjPatchKind; patchToleranceMm: number }>;
  objManufacturing: ObjManufacturingData;
}> {
  const disabledReason = getPartPatchRecognitionDisabledReason(faces, parts, [], false);
  if (disabledReason) throw new Error(disabledReason);
  if (!Number.isFinite(planarToleranceMm) || planarToleranceMm <= 0) throw new Error('面片平面容差无效');
  const originalEdgeKey = (u: number, v: number) => u < v ? `${u}:${v}` : `${v}:${u}`;
  const meshEdges = new Map<string, { vertices: [number, number]; faceIds: Set<number> }>();
  const seamKeys = new Set([...customSeamKeys, ...customSeamSegments.map(([a, b]) => spatialEdgeKey(a, b))]);
  const seamEdges = new Map<string, [number, number]>();
  for (const face of faces) {
    for (let corner = 0; corner < face.vertices.length; corner++) {
      const next = (corner + 1) % face.vertices.length;
      const a = face.vertexIndices![corner], b = face.vertexIndices![next];
      const key = originalEdgeKey(a, b);
      const edge = meshEdges.get(key) ?? { vertices: [a, b] as [number, number], faceIds: new Set<number>() };
      edge.faceIds.add(face.id - 1);
      meshEdges.set(key, edge);
      if (seamKeys.has(spatialEdgeKey(face.vertices[corner], face.vertices[next]))) seamEdges.set(key, edge.vertices);
    }
  }
  const response = await fetch('/api/papercraft', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'recognize_part_patches',
      payload: {
        faces: faces.map(({ id, partId, vertices, vertexIndices, objSourceFaceId, objMetadata }) =>
          ({ id, partId, vertices, vertexIndices, objSourceFaceId, objMetadata })),
        mmPerWorldUnit: OBJ_MM_PER_WORLD_UNIT, planarToleranceMm, seamEdges: [...seamEdges.values()],
      },
    }),
  });
  const data = await response.json();
  if (!response.ok || data.error || data.status !== 'success') throw new Error(data.error || data.detail || '按部件重新识别面片失败');
  const invalid = () => new Error('面片识别结果协议无效或与当前模型不一致');
  const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  const nonnegativeId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const sameIds = (actual: number[], expected: Set<number>) => Array.isArray(actual) && actual.length === expected.size &&
    new Set(actual).size === actual.length && actual.every((id) => nonnegativeId(id) && expected.has(id));
  const validConfidence = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
  const manufacturing = data.objManufacturing as ObjManufacturingData;
  if (!Array.isArray(data.assignments) || !manufacturing || manufacturing.schema_version !== 1 ||
      manufacturing.status !== 'experimental_pending_network_review' || !Number.isFinite(manufacturing.model_span_mm) || manufacturing.model_span_mm <= 0 ||
      !record(manufacturing.parameters) || !Object.values(manufacturing.parameters).every((value) => typeof value === 'number' && Number.isFinite(value)) ||
      !record(manufacturing.summary) || !record(manufacturing.network_summary) ||
      !Array.isArray(manufacturing.patches) || !manufacturing.patches.length || !Array.isArray(manufacturing.edges)) throw invalid();
  const byId = new Map(faces.map((face) => [face.id, face]));
  const facePatches = new Map<number, { patchId: number; patchKind: ObjPatchKind; patchToleranceMm: number }>();
  for (const assignment of data.assignments) {
    if (!assignment || !byId.has(assignment.faceId) || facePatches.has(assignment.faceId) || !nonnegativeId(assignment.patchId) ||
        !['planar', 'curved'].includes(assignment.patchKind) || !Number.isFinite(assignment.patchToleranceMm) ||
        assignment.patchToleranceMm <= 0 || assignment.patchToleranceMm !== planarToleranceMm) throw invalid();
    facePatches.set(assignment.faceId, { patchId: assignment.patchId, patchKind: assignment.patchKind, patchToleranceMm: assignment.patchToleranceMm });
  }
  if (facePatches.size !== faces.length) throw invalid();
  const patches = new Map<number, ObjManufacturingData['patches'][number]>();
  const reportedFaces = new Set<number>();
  const sourcePatches = new Map<string, number>();
  for (const patch of manufacturing.patches) {
    if (!patch || !nonnegativeId(patch.id) || patches.has(patch.id) || typeof patch.part_id !== 'string' ||
        !Array.isArray(patch.face_ids) || !patch.face_ids.length || !Array.isArray(patch.source_face_ids) || !Array.isArray(patch.object_ids) ||
        !['planar', 'curved'].includes(patch.kind) || !validConfidence(patch.confidence) ||
        !Array.isArray(patch.boundary_loops) || !Array.isArray(patch.guide_edge_ids) || !record(patch.diagnostics)) throw invalid();
    const sources = new Set<number>(), objects = new Set<number>();
    for (const id of patch.face_ids) {
      const face = byId.get(id + 1), assignment = face && facePatches.get(face.id);
      if (!nonnegativeId(id) || !face || reportedFaces.has(id) || face.partId !== patch.part_id ||
          assignment?.patchId !== patch.id || assignment.patchKind !== patch.kind) throw invalid();
      const source = `${face.objMetadata!.object_id}:${face.objSourceFaceId}`;
      if (sourcePatches.has(source) && sourcePatches.get(source) !== patch.id) throw invalid();
      sourcePatches.set(source, patch.id);
      reportedFaces.add(id);
      sources.add(face.objSourceFaceId!);
      objects.add(face.objMetadata!.object_id);
    }
    if (!sameIds(patch.source_face_ids, sources) || !sameIds(patch.object_ids, objects)) throw invalid();
    patches.set(patch.id, patch);
  }
  if (reportedFaces.size !== faces.length || [...facePatches.values()].some(({ patchId }) => !patches.has(patchId))) throw invalid();
  const edges = new Map<number, ObjManufacturingData['edges'][number]>();
  const reportedEdgeKeys = new Set<string>();
  for (const edge of manufacturing.edges) {
    if (!edge || !nonnegativeId(edge.id) || edges.has(edge.id) || !Array.isArray(edge.vertex_ids) || edge.vertex_ids.length !== 2 ||
        !edge.vertex_ids.every(nonnegativeId) || edge.vertex_ids[0] === edge.vertex_ids[1] ||
        !Array.isArray(edge.face_ids) || !Array.isArray(edge.patch_ids) || typeof edge.status !== 'string' || typeof edge.role !== 'string' ||
        !validConfidence(edge.confidence) || typeof edge.is_partition_boundary !== 'boolean') throw invalid();
    const key = originalEdgeKey(...edge.vertex_ids), original = meshEdges.get(key);
    if (!original || reportedEdgeKeys.has(key) || !sameIds(edge.face_ids, original.faceIds)) throw invalid();
    const adjacentPatches = new Set(edge.face_ids.map((id) => facePatches.get(id + 1)!.patchId));
    const adjacentParts = new Set(edge.face_ids.map((id) => byId.get(id + 1)!.partId));
    if (!sameIds(edge.patch_ids, adjacentPatches) ||
        ((edge.face_ids.length !== 2 || adjacentPatches.size > 1 || adjacentParts.size > 1) && !edge.is_partition_boundary) ||
        ((edge.role === 'part_boundary' || edge.status === 'part_boundary') && adjacentParts.size < 2) ||
        (adjacentParts.size > 1 && !['part_boundary', 'nonmanifold', 'object_boundary', 'winding_conflict'].includes(edge.status))) throw invalid();
    if (seamEdges.has(key) && edge.role !== 'manual_seam') throw invalid();
    reportedEdgeKeys.add(key);
    edges.set(edge.id, edge);
  }
  if (reportedEdgeKeys.size !== meshEdges.size) throw invalid();
  for (const patch of patches.values()) {
    const boundaryEdges = new Set([...edges.values()].filter((edge) => edge.is_partition_boundary && edge.patch_ids.includes(patch.id)).map((edge) => edge.id));
    const loopEdges = new Set<number>();
    for (const loop of patch.boundary_loops) {
      if (!loop || !Array.isArray(loop.vertex_ids) || !Array.isArray(loop.edge_ids) || !loop.edge_ids.length ||
          loop.vertex_ids.length !== loop.edge_ids.length + 1 || loop.vertex_ids[0] !== loop.vertex_ids[loop.vertex_ids.length - 1] ||
          !Number.isFinite(loop.length_mm) || loop.length_mm <= 0 || !['outer', 'hole', 'unknown'].includes(loop.planar_role)) throw invalid();
      for (let i = 0; i < loop.edge_ids.length; i++) {
        const edge = edges.get(loop.edge_ids[i]);
        if (!nonnegativeId(loop.vertex_ids[i]) || !nonnegativeId(loop.edge_ids[i]) || !edge || !edge.patch_ids.includes(patch.id) ||
            !edge.is_partition_boundary || loopEdges.has(edge.id) ||
            originalEdgeKey(loop.vertex_ids[i], loop.vertex_ids[i + 1]) !== originalEdgeKey(...edge.vertex_ids)) throw invalid();
        loopEdges.add(edge.id);
      }
    }
    if (!sameIds([...loopEdges], boundaryEdges)) throw invalid();
    if (new Set(patch.guide_edge_ids).size !== patch.guide_edge_ids.length || patch.guide_edge_ids.some((id) => {
      const edge = edges.get(id);
      return !nonnegativeId(id) || !edge || edge.is_partition_boundary || !edge.patch_ids.includes(patch.id);
    })) throw invalid();
  }
  return { facePatches, objManufacturing: manufacturing };
}

export interface ParsedModelResult {
  name: string;
  originalFaceCount: number;
  originalVertexCount: number;
  dimensionsMm: { x: number; y: number; z: number };
  faces: FaceData[];
  rawOriginalFaces?: FaceData[];
  islands: IslandData[];
  parts: PartInfo[];
  segaDiagnostics?: SegaDiagnostics;
  objPatchReport?: ObjPatchRecognitionReport;
  objManufacturing?: ObjManufacturingData;
  wasmSimplificationReport?: WasmQemSimplificationReport;
  topologyPreprocessing?: MeshTopologyPreprocessingReport;
}

/**
 * Dihedral angle threshold for coplanar / flat quad faces strictly aligned with addam/Export-Paper-Model-from-Blender.
 * Industrial standard: 5° ~ 8° (here 7.0° = ~0.122 rad). Dihedral angles under this threshold are recognized
 * as internal diagonals of planar quads, locked from cutting, and hidden in 2D rendering.
 */
export const COPLANAR_THRESHOLD_DEG = 7.0;
export const COPLANAR_THRESHOLD_RAD = (COPLANAR_THRESHOLD_DEG * Math.PI) / 180;

// High-contrast vivid categorical palette for SEGA segmented parts
const SEGA_PART_PALETTE = [
  '#3B82F6', // Part 001: Vivid Royal Blue (主体/第一部件)
  '#F59E0B', // Part 002: Bright Amber Gold (头部/第二部件)
  '#10B981', // Part 003: Vivid Emerald Green (前左肢/第三部件)
  '#EF4444', // Part 004: Crimson Coral Red (前右肢/第四部件)
  '#A855F7', // Part 005: Vivid Amethyst Purple (尾部/第五部件)
  '#06B6D4', // Part 006: Electric Cyan (后左肢/第六部件)
  '#F97316', // Part 007: Bright Tangerine Orange (后右肢/第七部件)
  '#EC4899', // Part 008: Hot Magenta Pink
  '#84CC16', // Part 009: Lime Chartreuse
  '#EAB308', // Part 010: Sun Yellow
  '#6366F1', // Part 011: Bright Indigo
  '#14B8A6', // Part 012: Vivid Teal
];

/**
 * Flattens a 3D triangle (v0, v1, v2) into 2D coordinates preserving edge lengths.
 */
function flattenTriangleTo2D(
  v0: [number, number, number],
  v1: [number, number, number],
  v2: [number, number, number],
  originX: number,
  originY: number,
  scale = 35
): [[number, number], [number, number], [number, number]] {
  const p0 = new THREE.Vector3(...v0);
  const p1 = new THREE.Vector3(...v1);
  const p2 = new THREE.Vector3(...v2);

  const e01 = p1.clone().sub(p0);
  const e02 = p2.clone().sub(p0);

  const l01 = e01.length() * scale;
  const l02 = e02.length() * scale;

  const dot = e01.clone().normalize().dot(e02.clone().normalize());
  const angle = Math.acos(Math.max(-1, Math.min(1, dot)));

  const uv0: [number, number] = [originX, originY];
  const uv1: [number, number] = [originX + l01, originY];
  const uv2: [number, number] = [
    originX + l02 * Math.cos(angle),
    originY + l02 * Math.sin(angle),
  ];

  return [uv0, uv1, uv2];
}

function flattenPolygonTo2D(
  points: [number, number, number][],
  originX: number,
  originY: number,
  scale = 35
): [number, number][] {
  if (points.length === 3) {
    return flattenTriangleTo2D(points[0], points[1], points[2], originX, originY, scale);
  }
  const count = points.length;
  if (count === 0) return [];
  const p0 = new THREE.Vector3(...points[0]);
  const p1 = new THREE.Vector3(...points[1]);
  const u = p1.clone().sub(p0).normalize();

  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % count];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const n = new THREE.Vector3(nx, ny, nz).normalize();
  const w = new THREE.Vector3().crossVectors(n, u).normalize();

  return points.map((pt) => {
    const v = new THREE.Vector3(...pt).sub(p0);
    return [
      originX + v.dot(u) * scale,
      originY + v.dot(w) * scale,
    ];
  });
}

type Vec2 = [number, number];
type Vec3 = [number, number, number];
type TriUV = [Vec2, Vec2, Vec2];

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: Vec3): Vec3 => {
  const l = len3(a);
  return l < 1e-9 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
};

const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const add2 = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const mul2 = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const cross2 = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const len2 = (a: Vec2): number => Math.hypot(a[0], a[1]);

/**
 * Analyzes all 3D triangular faces of a model using computational geometry metrics
 * (3D triangle area, inscribed circle radius `inradius = 2A/P`, minimum altitude `2A/e_max`,
 * and physical edge length in mm calculated from model dimensions)
 * to detect fine/tiny triangles and narrow sliver faces ("小面" and "<4mm 碎面") that hinder papercraft unfolding.
 */
export function analyzeSmallFaces(
  faces: FaceData[],
  dimensionsMm?: { x: number; y: number; z: number },
  minPhysicalThresholdMm = 4.0,
  protectedHoles?: Array<{ center: [number, number, number]; radiusMm: number }>
): {
  smallFaceIds: number[];
  under4mmFaceIds: number[];
  ratioPercent: number;
  minPhysicalEdgeMm: number;
} {
  if (!faces || faces.length === 0) {
    return { smallFaceIds: [], under4mmFaceIds: [], ratioPercent: 0, minPhysicalEdgeMm: 0 };
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const f of faces) {
    for (const [x, y, z] of f.vertices) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }

  const spanX = Math.max(maxX - minX, 1e-4);
  const spanY = Math.max(maxY - minY, 1e-4);
  const spanZ = Math.max(maxZ - minZ, 1e-4);
  const dims = dimensionsMm || { x: 248, y: 315, z: 162 };
  const mmPerX = dims.x / spanX;
  const mmPerY = dims.y / spanY;
  const mmPerZ = dims.z / spanZ;

  const edgeLenMm = (p1: Vec3, p2: Vec3): number => {
    const dx = (p2[0] - p1[0]) * mmPerX;
    const dy = (p2[1] - p1[1]) * mmPerY;
    const dz = (p2[2] - p1[2]) * mmPerZ;
    return Math.hypot(dx, dy, dz);
  };

  const isFaceInProtectedHole = (f: FaceData): boolean => {
    if (!protectedHoles || protectedHoles.length === 0) return false;
    const [v0, v1, v2] = f.vertices;
    const fc: Vec3 = [(v0[0] + v1[0] + v2[0]) / 3, (v0[1] + v1[1] + v2[1]) / 3, (v0[2] + v1[2] + v2[2]) / 3];
    for (const h of protectedHoles) {
      if (
        edgeLenMm(fc, h.center) <= h.radiusMm ||
        edgeLenMm(v0, h.center) <= h.radiusMm ||
        edgeLenMm(v1, h.center) <= h.radiusMm ||
        edgeLenMm(v2, h.center) <= h.radiusMm
      ) {
        return true;
      }
    }
    return false;
  };

  let globalMinEdgeMm = Infinity;
  const under4mmFaceIds: number[] = [];

  const metrics = faces.map((f) => {
    const [v0, v1, v2] = f.vertices;
    const l0Mm = edgeLenMm(v0, v1);
    const l1Mm = edgeLenMm(v1, v2);
    const l2Mm = edgeLenMm(v2, v0);
    const minEdgeMm = Math.min(l0Mm, l1Mm, l2Mm);
    const isProtected = isFaceInProtectedHole(f);
    if (minEdgeMm < globalMinEdgeMm) {
      globalMinEdgeMm = minEdgeMm;
    }
    const isUnderPhysical = !isProtected && minEdgeMm < minPhysicalThresholdMm;
    if (isUnderPhysical) {
      under4mmFaceIds.push(f.id);
    }

    const e01 = sub3(v1, v0);
    const e12 = sub3(v2, v1);
    const e20 = sub3(v0, v2);
    const l0 = len3(e01);
    const l1 = len3(e12);
    const l2 = len3(e20);
    const perimeter = l0 + l1 + l2;
    const maxEdge = Math.max(l0, l1, l2, 1e-9);
    const area = 0.5 * len3(cross3(e01, sub3(v2, v0)));
    const inradius = perimeter > 1e-9 ? (2 * area) / perimeter : 0;
    const minAltitude = (2 * area) / maxEdge;

    return {
      id: f.id,
      area,
      inradius,
      minAltitude,
      minEdgeMm,
      isUnderPhysical,
      isProtected,
    };
  });

  const modelSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-3);
  const absTinyAreaThreshold = modelSpan * modelSpan * 0.0003;

  const sortedAreas = [...metrics].map((m) => m.area).sort((a, b) => a - b);
  const sortedInradii = [...metrics].map((m) => m.inradius).sort((a, b) => a - b);
  const sortedAltitudes = [...metrics].map((m) => m.minAltitude).sort((a, b) => a - b);

  const mid = Math.floor(metrics.length / 2);
  const medianArea = sortedAreas[mid] || 1e-6;
  const medianInradius = sortedInradii[mid] || 1e-6;
  const medianAltitude = sortedAltitudes[mid] || 1e-6;

  const smallFaceIds: number[] = [];
  for (const m of metrics) {
    if (m.isProtected) continue;
    const isSmallArea = m.area < medianArea * 0.28 || m.area < absTinyAreaThreshold;
    const isSmallInradius = m.inradius < medianInradius * 0.45;
    const isNarrowSliver = m.minAltitude < medianAltitude * 0.4;

    if (m.isUnderPhysical || isSmallArea || isSmallInradius || isNarrowSliver) {
      smallFaceIds.push(m.id);
    }
  }

  const ratioPercent = Math.round((smallFaceIds.length / faces.length) * 1000) / 10;
  return {
    smallFaceIds,
    under4mmFaceIds,
    ratioPercent,
    minPhysicalEdgeMm: Number.isFinite(globalMinEdgeMm) ? globalMinEdgeMm : 0,
  };
}

class Rigid2D {
  c: number;
  s: number;
  tx: number;
  ty: number;

  constructor(angle = 0, tx = 0, ty = 0) {
    this.c = Math.cos(angle);
    this.s = Math.sin(angle);
    this.tx = tx;
    this.ty = ty;
  }

  apply(p: Vec2): Vec2 {
    return [
      p[0] * this.c - p[1] * this.s + this.tx,
      p[0] * this.s + p[1] * this.c + this.ty,
    ];
  }

  static alignSegment(srcA: Vec2, srcB: Vec2, dstA: Vec2, dstB: Vec2): Rigid2D {
    const ds = sub2(srcB, srcA);
    const dd = sub2(dstB, dstA);
    const angle = Math.atan2(dd[1], dd[0]) - Math.atan2(ds[1], ds[0]);
    const t = new Rigid2D(angle);
    const ra = t.apply(srcA);
    t.tx = dstA[0] - ra[0];
    t.ty = dstA[1] - ra[1];
    return t;
  }
}

function bbox2D(poly: Vec2[]): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function bboxOverlap2D(
  a: [number, number, number, number],
  b: [number, number, number, number],
  eps: number
): boolean {
  return a[0] < b[2] - eps && b[0] < a[2] - eps && a[1] < b[3] - eps && b[1] < a[3] - eps;
}

function orient2D(a: Vec2, b: Vec2, c: Vec2): number {
  return cross2(sub2(b, a), sub2(c, a));
}

function convexHull2D(points: Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  if (pts.length <= 2) return pts;
  const buildHalf = (seq: Vec2[]) => {
    const out: Vec2[] = [];
    for (const p of seq) {
      while (out.length >= 2 && orient2D(out[out.length - 2], out[out.length - 1], p) <= 0) {
        out.pop();
      }
      out.push(p);
    }
    return out;
  };
  const lower = buildHalf(pts);
  const upper = buildHalf([...pts].reverse());
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function minAreaRectAngle2D(points: Vec2[]): number {
  const hull = convexHull2D(points);
  if (hull.length < 3) return 0;
  let bestAngle = 0;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const e = sub2(hull[(i + 1) % hull.length], hull[i]);
    if (len2(e) < 1e-9) continue;
    const angle = -Math.atan2(e[1], e[0]);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const rotated: Vec2[] = hull.map((p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c]);
    const b = bbox2D(rotated);
    const area = (b[2] - b[0]) * (b[3] - b[1]);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      bestAngle = angle;
    }
  }
  return bestAngle;
}

interface KruskalPartUnfoldResult {
  uvs: TriUV[];
  edgeTypes: [FoldEdgeKind, FoldEdgeKind, FoldEdgeKind][];
  flaps: {
    edgeId: string;
    points: Vec2[];
    label: string;
    targetIslandId?: number;
  }[];
}

/**
 * Unfolds a list of 3D triangles belonging to a single part into flat, non-overlapping 2D islands
 * using greedy Kruskal edge merging (dual priority 'long'/'flat' + valley bias + small-piece rescue),
 * rotating-calipers minimum-area orientation, shelf packing, and collision-checked glue tab generation.
 */
function unfoldPartKruskal(
  tris: {
    v0: Vec3;
    v1: Vec3;
    v2: Vec3;
    keys: [string, string, string];
  }[],
  targetWidth = 170,
  targetHeight = 135,
  partIndex = 0,
  customSeamKeys?: Set<string>
): KruskalPartUnfoldResult {
  const n = tris.length;
  if (n === 0) {
    return { uvs: [], edgeTypes: [], flaps: [] };
  }

  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // 1. Local 2D frame and outward normal per triangle
  const localTris: {
    normal: Vec3;
    local: TriUV;
    verts: [Vec3, Vec3, Vec3];
    keys: [string, string, string];
  }[] = tris.map((t) => {
    const e01 = sub3(t.v1, t.v0);
    const e02 = sub3(t.v2, t.v0);
    const normal = norm3(cross3(e01, e02));
    const u = norm3(e01);
    const w = cross3(normal, u);
    const local: TriUV = [
      [0, 0],
      [dot3(e01, u), dot3(e01, w)],
      [dot3(e02, u), dot3(e02, w)],
    ];
    return { normal, local, verts: [t.v0, t.v1, t.v2], keys: t.keys };
  });

  // 2. Build edge adjacency map
  interface EdgeUse {
    face: number;
    corner: number;
  }
  interface InternalEdge {
    key: string;
    uses: EdgeUse[];
    angle: number;
    length: number;
    consistent: boolean;
  }

  const edges = new Map<string, InternalEdge>();
  for (let f = 0; f < n; f++) {
    const ks = localTris[f].keys;
    for (let k = 0; k < 3; k++) {
      const ek = edgeKey(ks[k], ks[(k + 1) % 3]);
      let info = edges.get(ek);
      if (!info) {
        info = { key: ek, uses: [], angle: 0, length: 0, consistent: false };
        edges.set(ek, info);
      }
      info.uses.push({ face: f, corner: k });
    }
  }

  const VALLEY_MIN = (0.5 * Math.PI) / 180;
  const valleyBias = 0.5;

  edges.forEach((info) => {
    if (info.uses.length !== 2) return;
    const uA = info.uses[0];
    const uB = info.uses[1];
    const A = localTris[uA.face];
    const B = localTris[uB.face];
    const ai = A.keys[uA.corner];
    const aj = A.keys[(uA.corner + 1) % 3];
    const bi = B.keys[uB.corner];
    const bj = B.keys[(uB.corner + 1) % 3];
    if (ai === bj && aj === bi) {
      info.consistent = true;
      const pAi = A.verts[uA.corner];
      const pAj = A.verts[(uA.corner + 1) % 3];
      const diff = sub3(pAj, pAi);
      info.length = len3(diff);
      const d = norm3(diff);
      info.angle = Math.atan2(dot3(cross3(A.normal, B.normal), d), dot3(A.normal, B.normal));
    }
  });

  const epsLen = 1e-6;
  const epsCross = 1e-10;

  interface SubIsland {
    id: number;
    faces: Map<number, TriUV>;
    bboxes: Map<number, [number, number, number, number]>;
    bbox: [number, number, number, number];
  }

  const runSinglePass = (priority: 'long' | 'flat', boost: Set<string>) => {
    const islandOf: SubIsland[] = new Array(n);
    for (let f = 0; f < n; f++) {
      const pts: TriUV = [
        [...localTris[f].local[0]],
        [...localTris[f].local[1]],
        [...localTris[f].local[2]],
      ];
      const bb = bbox2D(pts);
      const facesMap = new Map<number, TriUV>([[f, pts]]);
      const bboxesMap = new Map<number, [number, number, number, number]>([[f, bb]]);
      islandOf[f] = { id: f, faces: facesMap, bboxes: bboxesMap, bbox: bb };
    }

    const candidates: { forced: number; w1: number; w2: number; key: string }[] = [];
    edges.forEach((info, key) => {
      if (info.uses.length !== 2 || !info.consistent) return;
      if (customSeamKeys && customSeamKeys.has(key)) return; // Forced cut seam!
      const isCoplanar = Math.abs(info.angle) < COPLANAR_THRESHOLD_RAD;
      const isValley = info.angle < -VALLEY_MIN;
      if (isCoplanar) {
        // Aligned with addam/Export-Paper-Model-from-Blender:
        // Highest lock priority (forced = -1, w1 = -1e6): coplanar edges are merged first, never cut into seams
        candidates.push({ forced: -1, w1: -1e6, w2: -info.length, key });
      } else {
        const forced = boost.has(key) ? 0 : 1;
        if (priority === 'long') {
          const effLen = isValley ? info.length * (1 - 0.5 * valleyBias) : info.length;
          candidates.push({ forced, w1: -effLen, w2: Math.abs(info.angle), key });
        } else {
          const eff = Math.abs(info.angle) * (isValley ? 1 + valleyBias : 1);
          candidates.push({
            forced,
            w1: Math.round(eff * 1e4) / 1e4,
            w2: -info.length,
            key,
          });
        }
      }
    });

    candidates.sort((a, b) =>
      a.forced !== b.forced ? a.forced - b.forced : a.w1 !== b.w1 ? a.w1 - b.w1 : a.w2 - b.w2
    );

    const foldedKeys = new Set<string>();

    for (const cand of candidates) {
      const info = edges.get(cand.key)!;
      let uA = info.uses[0];
      let uB = info.uses[1];
      let IA = islandOf[uA.face];
      let IB = islandOf[uB.face];
      if (IA === IB) continue;

      if (IB.faces.size > IA.faces.size) {
        const tmpU = uA;
        uA = uB;
        uB = tmpU;
        const tmpI = IA;
        IA = IB;
        IB = tmpI;
      }

      const pa = IA.faces.get(uA.face)!;
      const pb = IB.faces.get(uB.face)!;
      const a_i = pa[uA.corner];
      const a_j = pa[(uA.corner + 1) % 3];
      const b_j = pb[uB.corner];
      const b_i = pb[(uB.corner + 1) % 3];
      const t = Rigid2D.alignSegment(b_i, b_j, a_i, a_j);

      // Overlap check
      const moved = new Map<number, TriUV>();
      const movedBoxes = new Map<number, [number, number, number, number]>();
      let allMinX = Infinity, allMinY = Infinity, allMaxX = -Infinity, allMaxY = -Infinity;
      IB.faces.forEach((pts, fIdx) => {
        const mPts: TriUV = [t.apply(pts[0]), t.apply(pts[1]), t.apply(pts[2])];
        const bb = bbox2D(mPts);
        moved.set(fIdx, mPts);
        movedBoxes.set(fIdx, bb);
        if (bb[0] < allMinX) allMinX = bb[0];
        if (bb[1] < allMinY) allMinY = bb[1];
        if (bb[2] > allMaxX) allMaxX = bb[2];
        if (bb[3] > allMaxY) allMaxY = bb[3];
      });
      const allB: [number, number, number, number] = [allMinX, allMinY, allMaxX, allMaxY];

      let overlaps = false;
      if (bboxOverlap2D(IA.bbox, allB, epsLen)) {
        const aItems: [number, [number, number, number, number]][] = [];
        IA.bboxes.forEach((ba, fa) => {
          if (bboxOverlap2D(ba, allB, epsLen)) aItems.push([fa, ba]);
        });
        for (const [fb, pbMoved] of Array.from(moved.entries())) {
          const bb = movedBoxes.get(fb)!;
          for (const [fa, ba] of aItems) {
            if (bboxOverlap2D(ba, bb, epsLen) && polygonsOverlap2D(IA.faces.get(fa)!, pbMoved, epsCross)) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) break;
        }
      }

      if (overlaps) continue;

      moved.forEach((mPts, fIdx) => {
        IA.faces.set(fIdx, mPts);
        IA.bboxes.set(fIdx, movedBoxes.get(fIdx)!);
        islandOf[fIdx] = IA;
      });
      IA.bbox = [
        Math.min(IA.bbox[0], allB[0]),
        Math.min(IA.bbox[1], allB[1]),
        Math.max(IA.bbox[2], allB[2]),
        Math.max(IA.bbox[3], allB[3]),
      ];
      foldedKeys.add(cand.key);
    }

    const unique: SubIsland[] = [];
    const seen = new Set<SubIsland>();
    for (let f = 0; f < n; f++) {
      const isl = islandOf[f];
      if (!seen.has(isl)) {
        seen.add(isl);
        unique.push(isl);
      }
    }
    unique.sort((a, b) => b.faces.size - a.faces.size);
    return { islands: unique, foldedKeys };
  };

  // Run 'long' and 'flat' with small-piece rescue passes
  const runWithRescue = (priority: 'long' | 'flat') => {
    const boost = new Set<string>();
    let best = runSinglePass(priority, boost);
    const maxRescue = n <= 350 ? 3 : 1;
    for (let pass = 0; pass < maxRescue; pass++) {
      const stranded = new Set<string>();
      for (const isl of best.islands) {
        if (isl.faces.size <= 3) {
          isl.faces.forEach((_, f) => {
            const ks = localTris[f].keys;
            for (let k = 0; k < 3; k++) {
              stranded.add(edgeKey(ks[k], ks[(k + 1) % 3]));
            }
          });
        }
      }
      let added = false;
      stranded.forEach((k) => {
        if (!boost.has(k)) {
          boost.add(k);
          added = true;
        }
      });
      if (!added) break;
      const cur = runSinglePass(priority, boost);
      if (cur.islands.length < best.islands.length) {
        best = cur;
      }
    }
    return best;
  };

  const resLong = runWithRescue('long');
  const resFlat = runWithRescue('flat');
  const bestRes = resFlat.islands.length < resLong.islands.length ? resFlat : resLong;

  // 2b. Automatically split bottlenecks & sprawling octopus islands into compact printable sub-islands
  const edgeUsesMap = new Map<string, Array<{ face: number; corner: number }>>();
  edges.forEach((info, key) => edgeUsesMap.set(key, info.uses));

  const coplanarKeys = new Set<string>();
  edges.forEach((info, key) => {
    if (Math.abs(info.angle) < COPLANAR_THRESHOLD_RAD) {
      coplanarKeys.add(key);
    }
  });

  const compactIslands: SubIsland[] = [];
  for (const isl of bestRes.islands) {
    const splitSubs = splitIslandBottlenecks(isl as any, bestRes.foldedKeys, edgeUsesMap, coplanarKeys);
    compactIslands.push(...(splitSubs as any[]));
  }

  // 3. Orient each sub-island by rotating calipers (min-area bounding box) and shelf-pack
  const orientedIslands = compactIslands.map((isl) => {
    const allPts: Vec2[] = [];
    isl.faces.forEach((pts) => allPts.push(...pts));
    const angle = minAreaRectAngle2D(allPts);
    const rot = new Rigid2D(angle);
    const rotFaces = new Map<number, TriUV>();
    const rotPts: Vec2[] = [];
    isl.faces.forEach((pts, f) => {
      const r: TriUV = [rot.apply(pts[0]), rot.apply(pts[1]), rot.apply(pts[2])];
      rotFaces.set(f, r);
      rotPts.push(...r);
    });
    const b = bbox2D(rotPts);
    return {
      faces: rotFaces,
      bbox: b,
      w: Math.max(b[2] - b[0], 1e-4),
      h: Math.max(b[3] - b[1], 1e-4),
    };
  });

  const totalArea = orientedIslands.reduce((s, item) => s + item.w * item.h, 0);
  const maxRowWidth = Math.max(
    Math.sqrt(totalArea) * 1.35,
    ...orientedIslands.map((i) => i.w)
  );
  const gap = Math.max(maxRowWidth * 0.04, 1e-3);

  let cursorX = 0;
  let cursorY = 0;
  let rowH = 0;
  const rawUVs: TriUV[] = new Array(n);

  for (const item of orientedIslands) {
    if (cursorX > 0 && cursorX + item.w > maxRowWidth) {
      cursorX = 0;
      cursorY += rowH + gap;
      rowH = 0;
    }
    const dx = cursorX - item.bbox[0];
    const dy = cursorY - item.bbox[1];
    item.faces.forEach((pts, f) => {
      rawUVs[f] = [
        [pts[0][0] + dx, pts[0][1] + dy],
        [pts[1][0] + dx, pts[1][1] + dy],
        [pts[2][0] + dx, pts[2][1] + dy],
      ];
    });
    cursorX += item.w + gap;
    if (item.h > rowH) rowH = item.h;
  }

  // 4. Classify edges ('cut' | 'mountain' | 'valley' | 'flat') and build perimeter glue tabs
  const edgeTypes: [FoldEdgeKind, FoldEdgeKind, FoldEdgeKind][] = new Array(n);
  const rawFlaps: {
    edgeId: string;
    points: Vec2[];
    label: string;
    targetIslandId?: number;
  }[] = [];

  const allFaceBoxes = rawUVs.map((pts) => ({ pts, bb: bbox2D(pts) }));
  const cutSeen = new Set<string>();
  let tabCounter = 0;

  for (let f = 0; f < n; f++) {
    const ks = localTris[f].keys;
    const pts = rawUVs[f];
    const fTypes: [FoldEdgeKind, FoldEdgeKind, FoldEdgeKind] = ['cut', 'cut', 'cut'];

    for (let k = 0; k < 3; k++) {
      const ek = edgeKey(ks[k], ks[(k + 1) % 3]);
      const info = edges.get(ek)!;
      if (bestRes.foldedKeys.has(ek)) {
        if (Math.abs(info.angle) < COPLANAR_THRESHOLD_RAD) {
          fTypes[k] = 'flat';
        } else {
          fTypes[k] = info.angle > 0 ? 'mountain' : 'valley';
        }
      } else {
        fTypes[k] = 'cut';
        // Build collision-checked trapezoid glue tab on cut edges
        if (!cutSeen.has(ek) && rawFlaps.length < 18) {
          cutSeen.add(ek);
          const a = pts[k];
          const b = pts[(k + 1) % 3];
          const opp = pts[(k + 2) % 3];
          const d = sub2(b, a);
          const len = len2(d);
          if (len > 1e-5) {
            const dn = mul2(d, 1 / len);
            let out: Vec2 = [dn[1], -dn[0]];
            if (dot2(sub2(opp, a), out) > 0) {
              out = [-out[0], -out[1]];
            }
            const baseTabH = maxRowWidth * 0.045;
            const maxGeoH = len * 0.42;
            const idealH = Math.min(baseTabH, maxGeoH);
            const shrinkLadder = [1.0, 0.78, 0.55, 0.38];
            let chosenTrap: Vec2[] | null = null;

            for (const shrink of shrinkLadder) {
              const curH = idealH * shrink;
              const inset = Math.min(curH * 0.85, len * 0.32);
              const trap: Vec2[] = [
                a,
                add2(add2(a, mul2(dn, inset)), mul2(out, curH)),
                add2(sub2(b, mul2(dn, inset)), mul2(out, curH)),
                b,
              ];
              const trapBB = bbox2D(trap);
              let collides = false;
              for (let o = 0; o < allFaceBoxes.length; o++) {
                if (o === f) continue;
                if (
                  bboxOverlap2D(trapBB, allFaceBoxes[o].bb, 1e-6) &&
                  polygonsOverlap2D(trap, allFaceBoxes[o].pts, 1e-9)
                ) {
                  collides = true;
                  break;
                }
              }
              if (!collides) {
                chosenTrap = trap;
                break;
              }
            }

            if (chosenTrap) {
              tabCounter++;
              rawFlaps.push({
                edgeId: `part_${partIndex + 1}_tab_${tabCounter}`,
                points: chosenTrap,
                label: `#${tabCounter}`,
                targetIslandId: partIndex + 1,
              });
            }
          }
        }
      }
    }
    edgeTypes[f] = fTypes;
  }

  // 5. Normalize all points (faces + flaps) into [8, targetWidth - 8] x [8, targetHeight - 8]
  let allMinX = Infinity, allMinY = Infinity, allMaxX = -Infinity, allMaxY = -Infinity;
  for (let i = 0; i < n; i++) {
    for (const [x, y] of rawUVs[i]) {
      if (x < allMinX) allMinX = x;
      if (y < allMinY) allMinY = y;
      if (x > allMaxX) allMaxX = x;
      if (y > allMaxY) allMaxY = y;
    }
  }
  for (const flap of rawFlaps) {
    for (const [x, y] of flap.points) {
      if (x < allMinX) allMinX = x;
      if (y < allMinY) allMinY = y;
      if (x > allMaxX) allMaxX = x;
      if (y > allMaxY) allMaxY = y;
    }
  }

  const spanX = allMaxX - allMinX || 1;
  const spanY = allMaxY - allMinY || 1;
  const scale = Math.min((targetWidth - 18) / spanX, (targetHeight - 18) / spanY);
  const padX = (targetWidth - spanX * scale) / 2;
  const padY = (targetHeight - spanY * scale) / 2;

  const toCanvas = ([x, y]: Vec2): Vec2 => [
    Math.round(((x - allMinX) * scale + padX) * 100) / 100,
    Math.round(((allMaxY - y) * scale + padY) * 100) / 100,
  ];

  const normUVs: TriUV[] = rawUVs.map(
    (tri) => [toCanvas(tri[0]), toCanvas(tri[1]), toCanvas(tri[2])] as TriUV
  );
  const normFlaps = rawFlaps.map((f) => ({
    ...f,
    points: f.points.map(toCanvas),
  }));

  return { uvs: normUVs, edgeTypes, flaps: normFlaps };
}

/**
 * Re-unfolds the current model's faces & parts using a variant Kruskal strategy
 * while preserving coplanar polygon faces and unified physical scale across all parts.
 */
export function recomputeModelUnfold(
  faces: FaceData[],
  parts: PartInfo[],
  variantIndex: number,
  customSeamKeys?: Set<string>,
  protectedIslands?: IslandData[],
  objRegionToleranceMm = 0,
): {
  faces: FaceData[];
  islands: IslandData[];
  strategyLabel: string;
  objRegionReport?: ObjRegionReport;
} {
  const objRegionReport: ObjRegionReport = {
    toleranceMm: objRegionToleranceMm, proposedRegions: 0, rigidRegions: 0, boundedRegions: 0,
    rejectedRegions: 0, ambiguousBoundaries: 0, restoredCertificates: 0, maxPairErrorMm: 0,
  };
  const originalFaces = faces;
  let cannotPreserveLayout = false;
  faces = prepareObjPatchFaces(faces, customSeamKeys);
  const isObjModel = faces.some((face) => face.objSourceFaceId !== undefined);
  const strategies: {
    priority: 'long' | 'flat';
    valleyBias: number;
    tieSign: 1 | -1;
    extraAngleDeg: number;
    label: string;
  }[] = [
    { priority: 'flat', valleyBias: 0.5, tieSign: 1, extraAngleDeg: 0, label: '平角优先 · 紧凑树展开' },
    { priority: 'long', valleyBias: -0.4, tieSign: -1, extraAngleDeg: 0, label: '长边优先 · 备选切口方案' },
    { priority: 'flat', valleyBias: -0.35, tieSign: -1, extraAngleDeg: 90, label: '山折偏置 · 正交排布方案' },
    { priority: 'long', valleyBias: 0.5, tieSign: 1, extraAngleDeg: 0, label: '标准长边 · 谷折优先方案' },
  ];
  const strat = strategies[((variantIndex % strategies.length) + strategies.length) % strategies.length];

  // Compute global 3D span for unified physical scale
  let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity;
  let gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;
  for (const f of faces) {
    for (const [x, y, z] of f.vertices) {
      if (x < gMinX) gMinX = x;
      if (y < gMinY) gMinY = y;
      if (z < gMinZ) gMinZ = z;
      if (x > gMaxX) gMaxX = x;
      if (y > gMaxY) gMaxY = y;
      if (z > gMaxZ) gMaxZ = z;
    }
  }
  const modelSpan = Math.max(gMaxX - gMinX, gMaxY - gMinY, gMaxZ - gMinZ, 1e-3);
  const adaptiveSpanPx = isObjModel
    ? modelSpan * OBJ_MM_PER_WORLD_UNIT * OBJ_CANVAS_PX_PER_MM
    : Math.min(520.0, Math.max(160.0, 160.0 * Math.sqrt(Math.max(faces.length, 1) / 60.0)));
  const unitScale = adaptiveSpanPx / modelSpan;

  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const VALLEY_MIN = (0.5 * Math.PI) / 180;
  const epsLen = 1e-6;
  const overlapEpsLen = isObjModel ? 0 : epsLen;
  const epsCross = isObjModel ? 1e-12 : 1e-10;

  const newFacesMap = new Map<
    number,
    {
      uv2D: Vec2[];
      edgeTypes: FoldEdgeKind[];
      edgeAngles: number[];
      edgeLabels?: (string | null)[];
      foldLineHidden?: boolean[];
      unfoldCutReasons?: (ObjUnfoldCutReason | null)[];
      islandId: number;
    }
  >();
  const newIslands: IslandData[] = [];
  const objEdgeUses = new Map<string, { face: FaceData; corner: number }[]>();
  if (isObjModel) {
    for (const face of faces) {
      face.vertices.forEach((_, corner) => {
        const a = topologyVertexKey(face, corner), b = topologyVertexKey(face, (corner + 1) % face.vertices.length);
        const key = edgeKey(a, b);
        const uses = objEdgeUses.get(key);
        const use = { face, corner };
        if (uses) uses.push(use);
        else objEdgeUses.set(key, [use]);
      });
    }
  }
  const objCutLabels = new Map<string, string>();

  parts.forEach((part, partIdx) => {
    const partFaces = faces.filter((f) => f.partId === part.id);
    const n = partFaces.length;
    if (n === 0) return;

    const patchMembers = new Map<number, FaceData[]>();
    for (const face of partFaces) {
      if (face.patchId === undefined || face.objSourceFaceId === undefined) continue;
      const members = patchMembers.get(face.patchId);
      if (members) members.push(face);
      else patchMembers.set(face.patchId, [face]);
    }
    const patchFrames = new Map(Array.from(patchMembers)
      .filter(([, members]) => canProjectObjPatch(members, faces, customSeamKeys, objEdgeUses))
      .map(([id, members]) => [id, patchFrame(members)]));
    const localPolys = partFaces.map((f) => {
      const verts = f.vertices;
      const numV = verts.length;
      const v0 = verts[0], v1 = verts[1], v2 = verts[2];
      const e01 = sub3(v1, v0);
      const e02 = sub3(v2, v0);
      let normal = norm3(cross3(e01, e02));
      if (f.normal && (Math.abs(f.normal[0]) > 1e-4 || Math.abs(f.normal[1]) > 1e-4 || Math.abs(f.normal[2]) > 1e-4)) {
        normal = norm3(f.normal);
      }
      const u = norm3(e01);
      const w = cross3(normal, u);
      const frame = f.patchId !== undefined ? patchFrames.get(f.patchId) : undefined;
      const local: Vec2[] = frame ? verts.map(frame.project) : verts.map((v) => {
        const ev = sub3(v, v0);
        return [dot3(ev, u), dot3(ev, w)];
      });
      const keys = verts.map((_, corner) => topologyVertexKey(f, corner));
      const lengths = verts.map((point, corner) => len3(sub3(point, verts[(corner + 1) % numV])));
      // Bound projection error by half a serialized 0.01 px coordinate step.
      const geometryTolerance = Math.max(1e-8 * Math.max(1, ...lengths), 0.005 / unitScale);
      const geometryValid = !isObjModel || !!frame || verts.every((point, corner) =>
        verts.every((other, next) => Math.abs(len3(sub3(point, other)) - len2(sub2(local[corner], local[next]))) <= geometryTolerance)
      );
      return { faceId: f.id, patchId: f.patchId, normal, local, verts, keys, geometryValid };
    });

    interface EdgeUse {
      face: number;
      corner: number;
    }
    interface InternalEdge {
      key: string;
      seamKey: string;
      orderIdx: number;
      uses: EdgeUse[];
      angle: number;
      length: number;
      consistent: boolean;
    }

    const edges = new Map<string, InternalEdge>();
    let edgeOrderCounter = 0;
    for (let f = 0; f < n; f++) {
      const ks = localPolys[f].keys;
      const numV = ks.length;
      for (let k = 0; k < numV; k++) {
        const ek = edgeKey(ks[k], ks[(k + 1) % numV]);
        let info = edges.get(ek);
        if (!info) {
          info = {
            key: ek,
            seamKey: spatialEdgeKey(localPolys[f].verts[k], localPolys[f].verts[(k + 1) % numV]),
            orderIdx: edgeOrderCounter++,
            uses: [],
            angle: 0,
            length: 0,
            consistent: false,
          };
          edges.set(ek, info);
        }
        info.uses.push({ face: f, corner: k });
      }
    }

    edges.forEach((info) => {
      if (info.uses.length !== 2) return;
      const uA = info.uses[0];
      const uB = info.uses[1];
      const A = localPolys[uA.face];
      const B = localPolys[uB.face];
      const nA = A.keys.length;
      const nB = B.keys.length;
      const ai = A.keys[uA.corner];
      const aj = A.keys[(uA.corner + 1) % nA];
      const bi = B.keys[uB.corner];
      const bj = B.keys[(uB.corner + 1) % nB];
      if (ai === bj && aj === bi && (!isObjModel || legalObjEdge(objEdgeUses.get(info.key) || []))) {
        info.consistent = true;
        const pAi = A.verts[uA.corner];
        const pAj = A.verts[(uA.corner + 1) % nA];
        const diff = sub3(pAj, pAi);
        info.length = len3(diff);
        const d = norm3(diff);
        info.angle = Math.atan2(dot3(cross3(A.normal, B.normal), d), dot3(A.normal, B.normal));
      }
    });

    interface SubIsland {
      id: number;
      faces: Map<number, Vec2[]>;
      bboxes: Map<number, [number, number, number, number]>;
      bbox: [number, number, number, number];
      certificate?: ObjRegionCertificate;
    }

    const regionGeometry = partFaces.map((face, index) => ({
      face, local: localPolys[index].local.map((p) => p.map((v) => v * OBJ_MM_PER_WORLD_UNIT) as Vec2),
    }));
    const regionHinges = [...edges.values()].filter((edge) => edge.consistent && !customSeamKeys?.has(edge.seamKey)).map((edge) => ({
      key: edge.key, uses: edge.uses.map((use) => ({ faceId: partFaces[use.face].id, corner: use.corner })),
      angle: edge.angle, length: edge.length,
    }));
    const localRegions = isObjModel ? findObjLocalRegions(regionGeometry, regionHinges, objRegionToleranceMm) : [];
    const localRegionKeys = new Set(localRegions.flatMap((region) => [...region.retainedEdges]));
    const indexById = new Map(partFaces.map((face, index) => [face.id, index]));
    const fromRegionSeed = (seed: ObjRegionSeed): SubIsland => {
      const polygons = new Map([...seed.polygons].map(([id, points]) => [indexById.get(id)!, points.map((p) => p.map((v) => v / OBJ_MM_PER_WORLD_UNIT) as Vec2)]));
      return {
        id: indexById.get(seed.id)!, faces: polygons, bboxes: new Map([...polygons].map(([index, points]) => [index, bbox2D(points)])),
        bbox: bbox2D([...polygons.values()].flat()), certificate: seed.certificate,
      };
    };

    const internalPatchKeys = new Set<string>();
    edges.forEach((info, key) => {
      if (info.uses.length !== 2 || !info.consistent || customSeamKeys?.has(info.seamKey)) return;
      const a = localPolys[info.uses[0].face], b = localPolys[info.uses[1].face];
      if (a.patchId !== undefined && a.patchId === b.patchId && patchFrames.has(a.patchId)) internalPatchKeys.add(key);
    });

    interface UnfoldPass {
      uniqueSubIslands: SubIsland[];
      foldedKeys: Set<string>;
      islandOf: SubIsland[];
      cutReasons: Map<string, ObjUnfoldCutReason>;
    }

    const runKruskalPass = (
      boostKeys: Set<string>, patchOnly = false, seeds?: UnfoldPass, ordering = strat,
      growth?: { seed: 'first' | 'last'; order: 'flat' | 'long' | 'reverse' },
    ): UnfoldPass => {
      const islandOf: SubIsland[] = new Array(n);
      const seededPatches = new Map<number, SubIsland>();
      if (seeds) {
        for (const seed of seeds.uniqueSubIslands) {
          const island: SubIsland = { id: seed.id, faces: new Map(seed.faces), bboxes: new Map(seed.bboxes), bbox: [...seed.bbox], certificate: seed.certificate };
          for (const f of island.faces.keys()) islandOf[f] = island;
        }
      } else {
        for (const region of localRegions) {
          const island = fromRegionSeed(region);
          for (const f of island.faces.keys()) islandOf[f] = island;
        }
      }
      for (let f = 0; f < n; f++) {
        if (islandOf[f]) continue;
        const pts: Vec2[] = localPolys[f].local.map((p) => [...p] as Vec2);
        const bb = bbox2D(pts);
        const patchId = localPolys[f].patchId;
        const existing = patchId !== undefined && patchFrames.has(patchId) ? seededPatches.get(patchId) : undefined;
        if (existing) {
          existing.faces.set(f, pts);
          existing.bboxes.set(f, bb);
          existing.bbox = [Math.min(existing.bbox[0], bb[0]), Math.min(existing.bbox[1], bb[1]), Math.max(existing.bbox[2], bb[2]), Math.max(existing.bbox[3], bb[3])];
          islandOf[f] = existing;
        } else {
          islandOf[f] = { id: f, faces: new Map([[f, pts]]), bboxes: new Map([[f, bb]]), bbox: bb };
          if (patchId !== undefined && patchFrames.has(patchId)) seededPatches.set(patchId, islandOf[f]);
        }
      }

      const cutReasons = new Map<string, ObjUnfoldCutReason>(seeds?.cutReasons);
      const foldedKeys = new Set<string>(seeds?.foldedKeys ?? [...internalPatchKeys].filter((key) => {
        const uses = edges.get(key)!.uses;
        return islandOf[uses[0].face] === islandOf[uses[1].face];
      }));
      if (!seeds) for (const key of localRegionKeys) foldedKeys.add(key);
      const candidates: { forced: number; w1: number; w2: number; tie: number; key: string }[] = [];
      edges.forEach((info, key) => {
        const globalUses = objEdgeUses.get(key) || [];
        if (!cutReasons.has(key)) {
          if (customSeamKeys?.has(info.seamKey)) cutReasons.set(key, 'manual_seam');
          else if (isObjModel && globalUses.length === 1) cutReasons.set(key, 'boundary');
          else if (isObjModel && !legalObjEdge(globalUses)) cutReasons.set(key, 'topology_barrier');
          else if (info.uses.length !== 2) cutReasons.set(key, isObjModel ? 'part_boundary' : 'boundary');
          else cutReasons.set(key, 'cycle_opening');
        }
        if (info.uses.length !== 2 || !info.consistent) return;
        if (customSeamKeys?.has(info.seamKey) || foldedKeys.has(key)) return;
        const a = localPolys[info.uses[0].face], b = localPolys[info.uses[1].face];
        const withinPatch = isObjModel && a.patchId !== undefined && a.patchId === b.patchId;
        if (patchOnly ? !withinPatch : seeds && withinPatch) return;
        if (!a.geometryValid || !b.geometryValid) {
          cutReasons.set(key, 'geometry_mismatch');
          return;
        }
        const isCoplanar = Math.abs(info.angle) < (isObjModel ? 1e-8 : COPLANAR_THRESHOLD_RAD);
        const isValley = info.angle < -VALLEY_MIN;
        const tie = info.orderIdx * ordering.tieSign;
        if (isCoplanar) {
          candidates.push({
            forced: localRegionKeys.has(key) ? -3 : withinPatch ? -2 : -1,
            w1: -1e6,
            w2: -info.length,
            tie,
            key,
          });
        } else {
          const effLen = isValley ? info.length * (1 - 0.5 * ordering.valleyBias) : info.length;
          const eff = Math.abs(info.angle) * (isValley ? 1 + ordering.valleyBias : 1);
          const forced = localRegionKeys.has(key) ? -3 : withinPatch ? -2 : boostKeys.has(key) ? 0 : 1;
          if (ordering.priority === 'long') {
            candidates.push({
              forced,
              w1: Math.round(-effLen * 1e4) / 1e4,
              w2: Math.round(Math.abs(info.angle) * 1e3) / 1e3,
              tie,
              key,
            });
          } else {
            candidates.push({
              forced,
              w1: Math.round(eff * 1e3) / 1e3,
              w2: Math.round(-info.length * 1e3) / 1e3,
              tie,
              key,
            });
          }
        }
      });

      if (growth) {
        for (const candidate of candidates) {
          const info = edges.get(candidate.key)!;
          candidate.w1 = growth.order === 'long' ? -info.length :
            Math.abs(info.angle) * (growth.order === 'reverse' ? -1 : 1);
          candidate.w2 = 0;
        }
      }
      candidates.sort((a, b) =>
        a.forced !== b.forced
          ? a.forced - b.forced
          : a.w1 !== b.w1
          ? a.w1 - b.w1
          : a.w2 !== b.w2
          ? a.w2 - b.w2
          : a.tie - b.tie
      );

      function* growingCandidates() {
        const roots = new Map<number, number>();
        localPolys.forEach((face, index) => {
          if (face.patchId !== undefined && (growth!.seed === 'last' || !roots.has(face.patchId))) roots.set(face.patchId, index);
        });
        const pending = candidates.slice();
        while (pending.length) {
          const next = pending.findIndex((candidate) => {
            const [a, b] = edges.get(candidate.key)!.uses;
            const root = roots.get(localPolys[a.face].patchId!);
            return root !== undefined && (islandOf[a.face] === islandOf[root] || islandOf[b.face] === islandOf[root]);
          });
          if (next < 0) {
            yield* pending;
            return;
          }
          yield pending.splice(next, 1)[0];
        }
      }
      for (const cand of growth ? growingCandidates() : candidates) {
        const info = edges.get(cand.key)!;
        let uA = info.uses[0];
        let uB = info.uses[1];
        let IA = islandOf[uA.face];
        let IB = islandOf[uB.face];
        if (IA === IB) {
          const a = IA.faces.get(uA.face)!, b = IB.faces.get(uB.face)!;
          const ai = a[uA.corner], aj = a[(uA.corner + 1) % a.length];
          const bj = b[uB.corner], bi = b[(uB.corner + 1) % b.length];
          if (isObjModel && len2(sub2(ai, bi)) <= epsLen && len2(sub2(aj, bj)) <= epsLen) foldedKeys.add(cand.key);
          else cutReasons.set(cand.key, 'cycle_opening');
          continue;
        }

        // Certified cores may only acquire attachments through a whole-core joint validation.
        if (IA.certificate || IB.certificate) continue;
        if (IB.faces.size > IA.faces.size) {
          const tmpU = uA;
          uA = uB;
          uB = tmpU;
          const tmpI = IA;
          IA = IB;
          IB = tmpI;
        }

        const pa = IA.faces.get(uA.face)!;
        const pb = IB.faces.get(uB.face)!;
        const nA = pa.length;
        const nB = pb.length;
        const a_i = pa[uA.corner];
        const a_j = pa[(uA.corner + 1) % nA];
        const b_j = pb[uB.corner];
        const b_i = pb[(uB.corner + 1) % nB];
        const t = Rigid2D.alignSegment(b_i, b_j, a_i, a_j);
        const hingeTolerance = Math.max(1e-8 * Math.max(info.length, 1), 0.005 / unitScale);
        if (isObjModel && (
          len2(sub2(t.apply(b_i), a_i)) > hingeTolerance ||
          len2(sub2(t.apply(b_j), a_j)) > hingeTolerance
        )) {
          cutReasons.set(cand.key, 'geometry_mismatch');
          continue;
        }

        const moved = new Map<number, Vec2[]>();
        const movedBoxes = new Map<number, [number, number, number, number]>();
        let allMinX = Infinity, allMinY = Infinity, allMaxX = -Infinity, allMaxY = -Infinity;
        IB.faces.forEach((pts, fIdx) => {
          const mPts: Vec2[] = pts.map((p) => t.apply(p));
          const bb = bbox2D(mPts);
          moved.set(fIdx, mPts);
          movedBoxes.set(fIdx, bb);
          if (bb[0] < allMinX) allMinX = bb[0];
          if (bb[1] < allMinY) allMinY = bb[1];
          if (bb[2] > allMaxX) allMaxX = bb[2];
          if (bb[3] > allMaxY) allMaxY = bb[3];
        });
        const allB: [number, number, number, number] = [allMinX, allMinY, allMaxX, allMaxY];

        let overlaps = false;
        if (bboxOverlap2D(IA.bbox, allB, overlapEpsLen)) {
          const aItems: [number, [number, number, number, number]][] = [];
          IA.bboxes.forEach((ba, fa) => {
            if (bboxOverlap2D(ba, allB, overlapEpsLen)) aItems.push([fa, ba]);
          });
          for (const [fb, pbMoved] of Array.from(moved.entries())) {
            const bb = movedBoxes.get(fb)!;
            for (const [fa, ba] of aItems) {
              if (
                bboxOverlap2D(ba, bb, overlapEpsLen) &&
                polygonsOverlap2D(IA.faces.get(fa)!, pbMoved, epsCross)
              ) {
                overlaps = true;
                break;
              }
            }
            if (overlaps) break;
          }
        }
        if (overlaps) {
          cutReasons.set(cand.key, 'overlap');
          continue;
        }

        moved.forEach((mPts, fIdx) => {
          IA.faces.set(fIdx, mPts);
          IA.bboxes.set(fIdx, movedBoxes.get(fIdx)!);
          islandOf[fIdx] = IA;
        });
        IA.bbox = [
          Math.min(IA.bbox[0], allB[0]),
          Math.min(IA.bbox[1], allB[1]),
          Math.max(IA.bbox[2], allB[2]),
          Math.max(IA.bbox[3], allB[3]),
        ];
        foldedKeys.add(cand.key);
      }

      const uniqueSubIslands: SubIsland[] = [];
      const seen = new Set<SubIsland>();
      for (let f = 0; f < n; f++) {
        const isl = islandOf[f];
        if (!seen.has(isl)) {
          seen.add(isl);
          uniqueSubIslands.push(isl);
        }
      }
      uniqueSubIslands.sort((a, b) => b.faces.size - a.faces.size);
      return { uniqueSubIslands, foldedKeys, islandOf, cutReasons };
    };

    const runUnfoldPass = (primaryOrdering = strat): UnfoldPass & { preSplitIslandCount: number } => {
      let patchPass: UnfoldPass | undefined;
      if (isObjModel && patchMembers.size) {
        const attempts = [runKruskalPass(new Set<string>(), true, undefined, primaryOrdering)];
        const group = localPolys.map((_, index) => index);
        const root = (index: number): number => group[index] === index ? index : (group[index] = root(group[index]));
        const firstByPatch = new Map<number, number>();
        localPolys.forEach((face, index) => {
          if (face.patchId === undefined) return;
          const first = firstByPatch.get(face.patchId);
          if (first === undefined) firstByPatch.set(face.patchId, index);
          else group[root(index)] = root(first);
        });
        for (const region of localRegions) {
          const indices = [...region.polygons.keys()].map((id) => indexById.get(id)!);
          for (const index of indices) group[root(index)] = root(indices[0]);
        }
        const indicesByPatch = new Map<number, number[]>();
        localPolys.forEach((_, index) => {
          const id = root(index), indices = indicesByPatch.get(id) ?? [];
          indices.push(index);
          indicesByPatch.set(id, indices);
        });
        const componentCount = (pass: UnfoldPass, indices: number[]) => new Set(indices.map((index) => pass.islandOf[index])).size;
        if (Array.from(indicesByPatch.values()).some((indices) => componentCount(attempts[0], indices) > 1)) {
          for (const ordering of strategies) {
            if (ordering !== primaryOrdering) attempts.push(runKruskalPass(new Set<string>(), true, undefined, ordering));
          }
        }
        if (Array.from(indicesByPatch.values()).some((indices) => attempts.every((attempt) => componentCount(attempt, indices) > 1))) {
          const growthOrders = [
            { seed: 'first', order: 'flat' }, { seed: 'last', order: 'long' },
            { seed: 'first', order: 'reverse' }, { seed: 'last', order: 'flat' },
          ] as const;
          for (const growth of growthOrders) attempts.push(runKruskalPass(new Set<string>(), true, undefined, primaryOrdering, growth));
        }
        const selected = new Map<number, UnfoldPass>();
        for (const [id, indices] of indicesByPatch) {
          let best = attempts[0];
          for (const attempt of attempts.slice(1)) {
            if (componentCount(attempt, indices) < componentCount(best, indices)) best = attempt;
          }
          selected.set(id, best);
        }
        const islandOf = localPolys.map((_, index) => selected.get(root(index))!.islandOf[index]);
        const foldedKeys = new Set<string>();
        const cutReasons = new Map<string, ObjUnfoldCutReason>();
        edges.forEach((info, key) => {
          const pass = selected.get(root(info.uses[0].face))!;
          if (pass.foldedKeys.has(key)) foldedKeys.add(key);
          cutReasons.set(key, pass.cutReasons.get(key)!);
        });
        patchPass = { islandOf, foldedKeys, cutReasons, uniqueSubIslands: Array.from(new Set(islandOf)) };
      }

      // Rescue cross-patch pieces without changing independently validated interiors.
      let bestPass = runKruskalPass(new Set<string>(), false, patchPass, primaryOrdering);
      const boostKeys = new Set<string>();
      for (let pass = 0; pass < 3; pass++) {
        const stranded = bestPass.uniqueSubIslands.filter((isl) => isl.faces.size <= 2);
        if (stranded.length === 0) break;
        let added = false;
        stranded.forEach((isl) => {
          isl.faces.forEach((_, f) => {
            const ks = localPolys[f].keys;
            const numV = ks.length;
            for (let k = 0; k < numV; k++) {
              const ek = edgeKey(ks[k], ks[(k + 1) % numV]);
              if (!boostKeys.has(ek)) {
                boostKeys.add(ek);
                added = true;
              }
            }
          });
        });
        if (!added) break;
        const nextPass = runKruskalPass(boostKeys, false, patchPass, primaryOrdering);
        const prevSingle = bestPass.uniqueSubIslands.filter((isl) => isl.faces.size === 1).length;
        const nextSingle = nextPass.uniqueSubIslands.filter((isl) => isl.faces.size === 1).length;
        if (nextSingle < prevSingle || nextPass.uniqueSubIslands.length < bestPass.uniqueSubIslands.length) {
          bestPass = nextPass;
        }
      }

      // Industrial Orphan Absorption (Zero Single-Face Island Guarantee)
      // If any single-polygon island still remains, attach it to its best neighboring island
      const uniqueSubIslands = bestPass.uniqueSubIslands;
      const foldedKeys = bestPass.foldedKeys;

      for (let i = uniqueSubIslands.length - 1; i >= 0; i--) {
        const smallIsl = uniqueSubIslands[i];
        if (smallIsl.faces.size > 1 || isObjModel) continue;
        const smallF = Array.from(smallIsl.faces.keys())[0];
        const ks = localPolys[smallF].keys;
        const numV = ks.length;

        // Find an incident edge that connects to an adjacent larger island in the same part
        let bestHost: { island: SubIsland; edgeKey: string; uSmall: EdgeUse; uHost: EdgeUse } | null = null;
        let longestEdge = -1;

        for (let k = 0; k < numV; k++) {
          const ek = edgeKey(ks[k], ks[(k + 1) % numV]);
          const info = edges.get(ek);
          if (!info || info.uses.length !== 2) continue;
          const u0 = info.uses[0];
          const u1 = info.uses[1];
          const otherF = u0.face === smallF ? u1.face : u0.face;
          const hostIsl = uniqueSubIslands.find((isl) => isl !== smallIsl && isl.faces.has(otherF));
          if (hostIsl && info.length > longestEdge) {
            longestEdge = info.length;
            bestHost = {
              island: hostIsl,
              edgeKey: ek,
              uSmall: u0.face === smallF ? u0 : u1,
              uHost: u0.face === smallF ? u1 : u0,
            };
          }
        }

        if (bestHost) {
          // Fold smallF directly into bestHost.island
          const IA = bestHost.island;
          const pa = IA.faces.get(bestHost.uHost.face)!;
          const pb = smallIsl.faces.get(smallF)!;
          const nA = pa.length;
          const nB = pb.length;
          const a_i = pa[bestHost.uHost.corner];
          const a_j = pa[(bestHost.uHost.corner + 1) % nA];
          const b_j = pb[bestHost.uSmall.corner];
          const b_i = pb[(bestHost.uSmall.corner + 1) % nB];
          const t = Rigid2D.alignSegment(b_i, b_j, a_i, a_j);
          const mPts: Vec2[] = pb.map((p) => t.apply(p));
          const bb = bbox2D(mPts);

          IA.faces.set(smallF, mPts);
          IA.bboxes.set(smallF, bb);
          IA.bbox = [
            Math.min(IA.bbox[0], bb[0]),
            Math.min(IA.bbox[1], bb[1]),
            Math.max(IA.bbox[2], bb[2]),
            Math.max(IA.bbox[3], bb[3]),
          ];
          foldedKeys.add(bestHost.edgeKey);
          uniqueSubIslands.splice(i, 1);
        }
      }

      // 2b. Automatically split bottlenecks & sprawling octopus islands into compact printable sub-islands
      const edgeUsesMap = new Map<string, Array<{ face: number; corner: number }>>();
      edges.forEach((info, key) => edgeUsesMap.set(key, info.uses));

      const coplanarKeys = new Set<string>(patchPass?.foldedKeys);
      edges.forEach((info, key) => {
        if (isObjModel ? internalPatchKeys.has(key) || localRegionKeys.has(key) || (info.consistent && Math.abs(info.angle) < 1e-8) : Math.abs(info.angle) < COPLANAR_THRESHOLD_RAD) {
          coplanarKeys.add(key);
        }
      });

      const beforeSplitKeys = new Set(foldedKeys);
      const finalSubIslands: SubIsland[] = [];
      for (const subIsl of uniqueSubIslands) {
        const splitSubs = splitIslandBottlenecks(subIsl as any, foldedKeys, edgeUsesMap, coplanarKeys);
        finalSubIslands.push(...(splitSubs as any[]));
      }
      finalSubIslands.sort((a, b) => b.faces.size - a.faces.size);
      for (const key of beforeSplitKeys) {
        if (!foldedKeys.has(key)) bestPass.cutReasons.set(key, 'bottleneck_split');
      }
      for (const island of finalSubIslands) {
        for (const index of island.faces.keys()) bestPass.islandOf[index] = island;
      }
      return { ...bestPass, uniqueSubIslands: finalSubIslands, preSplitIslandCount: uniqueSubIslands.length };
    };

    let bestPass = runUnfoldPass();
    if (isObjModel && (patchMembers.size || protectedIslands) && (bestPass.uniqueSubIslands.length > 1 || protectedIslands)) {
      const attempts = [bestPass, ...strategies.filter((ordering) => ordering !== strat).map((ordering) => runUnfoldPass(ordering))];
      if (protectedIslands) {
        const indexById = new Map(partFaces.map((face, index) => [face.id, index]));
        const protectedPass: UnfoldPass = {
          uniqueSubIslands: [], foldedKeys: new Set(), islandOf: new Array(n), cutReasons: new Map(bestPass.cutReasons),
        };
        for (const previous of protectedIslands.filter((island) => island.partId === part.id)) {
          const indices = previous.faceIds.map((id) => indexById.get(id)!);
          const members = new Set(indices);
          const retainedKeys = Array.from(edges).filter(([, edge]) =>
            edge.uses.length === 2 && edge.uses.every((use) => members.has(use.face) && partFaces[use.face].edgeTypes?.[use.corner] !== 'cut')
          ).map(([key]) => key);
          // Rounded canvas UVs are not a substitute for a revalidated raw embedding.
          const geometry = indices.map((index) => regionGeometry[index]);
          const retained = new Set(retainedKeys);
          const restored = previous.objRegion && restoreObjRegionCertificate(geometry, regionHinges, retained, previous.objRegion);
          let source = restored ? undefined : attempts.flatMap((attempt) => attempt.uniqueSubIslands.map((island) => ({ attempt, island }))).find(({ attempt, island }) =>
            indices.every((index) => island.faces.has(index)) && retainedKeys.every((key) => attempt.foldedKeys.has(key))
          );
          const sourceRegion = source?.island.certificate && buildObjRegionSeed(geometry, [{
            id: partFaces[indices[0]].id,
            polygons: new Map(indices.map((index) => [partFaces[index].id, source!.island.faces.get(index)!.map((p) => p.map((v) => v * OBJ_MM_PER_WORLD_UNIT) as Vec2)])),
            retainedEdges: retained, certificate: source.island.certificate,
          }], regionHinges.filter((hinge) => retained.has(hinge.key)), 0, retained);
          if (source?.island.certificate && !sourceRegion) source = undefined;
          const reconstructed = restored || source ? undefined : buildObjRegionSeed(
            geometry, geometry.map(({ face, local }) => ({ id: face.id, polygons: new Map([[face.id, local]]), retainedEdges: new Set<string>() })),
            regionHinges.filter((hinge) => retained.has(hinge.key)), objRegionToleranceMm, retained,
          );
          if (!restored && !source && !reconstructed) {
            cannotPreserveLayout = true;
            return;
          }
          if (restored) objRegionReport.restoredCertificates++;
          const verified = restored || sourceRegion || reconstructed;
          const island: SubIsland = verified ? fromRegionSeed(verified) : {
            id: indices[0],
            faces: new Map(indices.map((index) => [index, source!.island.faces.get(index)!])),
            bboxes: new Map(indices.map((index) => [index, source!.island.bboxes.get(index)!])),
            bbox: bbox2D(indices.flatMap((index) => source!.island.faces.get(index)!)),
          };
          protectedPass.uniqueSubIslands.push(island);
          for (const index of indices) protectedPass.islandOf[index] = island;
          for (const key of retainedKeys) protectedPass.foldedKeys.add(key);
        }
        bestPass = { ...protectedPass, preSplitIslandCount: protectedPass.uniqueSubIslands.length };
      }
      for (const attempt of attempts) {
        for (const candidate of attempt.uniqueSubIslands) {
          const previous = new Set(Array.from(candidate.faces.keys(), (index) => bestPass.islandOf[index]));
          if (previous.size < 2 || Array.from(previous).some((island) => Array.from(island.faces.keys()).some((index) => !candidate.faces.has(index)))) continue;
          const interior = Array.from(edges).filter(([, edge]) => edge.uses.every((use) => candidate.faces.has(use.face)));
          // A lower island count must not trade an existing fold for a cut elsewhere.
          if (interior.some(([key]) => bestPass.foldedKeys.has(key) && !attempt.foldedKeys.has(key))) continue;
          for (const index of candidate.faces.keys()) bestPass.islandOf[index] = candidate;
          bestPass.uniqueSubIslands = bestPass.uniqueSubIslands.filter((island) => !previous.has(island));
          bestPass.uniqueSubIslands.push(candidate);
          for (const [key] of interior) {
            if (attempt.foldedKeys.has(key)) bestPass.foldedKeys.add(key);
            if (attempt.cutReasons.has(key)) bestPass.cutReasons.set(key, attempt.cutReasons.get(key)!);
          }
        }
      }
    }
    if (isObjModel) {
      const seeds: ObjRegionSeed[] = bestPass.uniqueSubIslands.map((island) => ({
        id: partFaces[island.faces.keys().next().value!].id,
        polygons: new Map([...island.faces].map(([index, points]) => [partFaces[index].id, points.map((p) => p.map((v) => v * OBJ_MM_PER_WORLD_UNIT) as Vec2)])),
        retainedEdges: new Set([...edges].filter(([key, edge]) => bestPass.foldedKeys.has(key) && edge.uses.every((use) => island.faces.has(use.face))).map(([key]) => key)),
        certificate: island.certificate,
      }));
      const regions = absorbObjRegions(regionGeometry, seeds, regionHinges, objRegionToleranceMm, objRegionReport, localRegions);
      bestPass.uniqueSubIslands = regions.map(fromRegionSeed);
      for (const region of regions) for (const key of region.retainedEdges) bestPass.foldedKeys.add(key);
      for (const island of bestPass.uniqueSubIslands) for (const index of island.faces.keys()) bestPass.islandOf[index] = island;
    }
    const uniqueSubIslands = bestPass.uniqueSubIslands;
    const foldedKeys = bestPass.foldedKeys;
    const finalSubIslands = uniqueSubIslands;
    finalSubIslands.sort((a, b) => b.faces.size - a.faces.size);

    finalSubIslands.forEach((subIsl, sIdx) => {
      const allPts: Vec2[] = [];
      subIsl.faces.forEach((pts) => allPts.push(...pts));
      const baseAngle = minAreaRectAngle2D(allPts) + (strat.extraAngleDeg * Math.PI) / 180;
      const rot = new Rigid2D(baseAngle);

      const rotFaces = new Map<number, Vec2[]>();
      const rotPts: Vec2[] = [];
      subIsl.faces.forEach((pts, f) => {
        const r: Vec2[] = pts.map((p) => rot.apply(p));
        rotFaces.set(f, r);
        rotPts.push(...r);
      });

      const subFaceBoxes = Array.from(rotFaces.entries()).map(([fIdx, pts]) => ({
        fIdx,
        pts,
        bb: bbox2D(pts),
      }));
      const subBBox = bbox2D(rotPts);
      const subSpan = Math.max(subBBox[2] - subBBox[0], subBBox[3] - subBBox[1], 1e-4);

      const rawFlaps: {
        edgeId: string;
        points: Vec2[];
        label: string;
        targetIslandId?: number;
        faceId?: number;
        edgeIdx?: number;
        targetFaceId?: number;
        targetEdgeIdx?: number;
      }[] = [];
      const cutSeen = new Set<string>();
      let tabCounter = 0;

      const subEdgeTypes = new Map<number, FoldEdgeKind[]>();
      const subEdgeAngles = new Map<number, number[]>();
      const subEdgeLabels = new Map<number, (string | null)[]>();
      const subFoldLineHidden = new Map<number, boolean[]>();
      const subCutReasons = new Map<number, (ObjUnfoldCutReason | null)[]>();

      rotFaces.forEach((pts, f) => {
        const ks = localPolys[f].keys;
        const numV = ks.length;
        const fTypes: FoldEdgeKind[] = new Array(numV).fill('cut');
        const fAngles: number[] = new Array(numV).fill(0);
        const fLabels: (string | null)[] = new Array(numV).fill(null);
        const fHidden: boolean[] = new Array(numV).fill(false);
        const fCutReasons: (ObjUnfoldCutReason | null)[] = new Array(numV).fill(null);
        for (let k = 0; k < numV; k++) {
          const ek = edgeKey(ks[k], ks[(k + 1) % numV]);
          const info = edges.get(ek);
          const angleDeg = info ? Math.round(Math.abs(info.angle) * (180 / Math.PI) * 10) / 10 : 0;
          fAngles[k] = angleDeg;
          if (foldedKeys.has(ek)) {
            fHidden[k] = internalPatchKeys.has(ek);
            if (Math.abs(info?.angle ?? 0) < (isObjModel ? 1e-8 : COPLANAR_THRESHOLD_RAD)) {
              fTypes[k] = 'flat';
            } else {
              fTypes[k] = (info?.angle ?? 0) > 0 ? 'mountain' : 'valley';
            }
          } else {
            fTypes[k] = 'cut';
            fCutReasons[k] = bestPass.cutReasons.get(ek) || 'boundary';
            const uses = objEdgeUses.get(ek);
            const sourceFaceId = localPolys[f].faceId;
            const partner = uses?.find((use) => use.face.id !== sourceFaceId);
            if (isObjModel && uses?.length === 2 && partner) {
              if (!objCutLabels.has(ek)) objCutLabels.set(ek, `#${String(objCutLabels.size + 1).padStart(2, '0')}`);
              fLabels[k] = objCutLabels.get(ek)!;
            }
            const canPlaceObjFlap = uses?.length === 2 && partner && sourceFaceId < partner.face.id;
            if (!cutSeen.has(ek) && (isObjModel ? canPlaceObjFlap : rawFlaps.length < 24)) {
              cutSeen.add(ek);
              const a = pts[k];
              const b = pts[(k + 1) % numV];
              const opp = pts[(k + Math.floor(numV / 2)) % numV];
              const d = sub2(b, a);
              const len = len2(d);
              if (len > 1e-5) {
                const dn = mul2(d, 1 / len);
                let out: Vec2 = [dn[1], -dn[0]];
                if (dot2(sub2(opp, a), out) > 0) {
                  out = [-out[0], -out[1]];
                }
                // Global physical flap height (approx 8.0px canvas height, ~5.5mm papercraft standard)
                const baseTabH = 8.0 / Math.max(unitScale, 1e-4);
                // Geometric safety clamping: prevent trapezoid self-intersection on short edges
                const maxGeoH = len * 0.42;
                const idealH = Math.min(baseTabH, maxGeoH);
                // Industry standard collision-shrink ladder (1.0 -> 0.78 -> 0.55 -> 0.38)
                const shrinkLadder = [1.0, 0.78, 0.55, 0.38];
                let chosenTrap: Vec2[] | null = null;

                for (const shrink of shrinkLadder) {
                  const curH = idealH * shrink;
                  const inset = Math.min(curH * 0.85, len * 0.32);
                  const trap: Vec2[] = [
                    a,
                    add2(add2(a, mul2(dn, inset)), mul2(out, curH)),
                    add2(sub2(b, mul2(dn, inset)), mul2(out, curH)),
                    b,
                  ];
                  const trapBB = bbox2D(trap);
                  let collides = false;
                  for (const item of subFaceBoxes) {
                    if (item.fIdx === f) continue;
                    if (
                      bboxOverlap2D(trapBB, item.bb, 1e-6) &&
                      polygonsOverlap2D(trap, item.pts, 1e-9)
                    ) {
                      collides = true;
                      break;
                    }
                  }
                  if (!collides) {
                    chosenTrap = trap;
                    break;
                  }
                }

                if (chosenTrap) {
                  tabCounter++;
                  rawFlaps.push({
                    edgeId: `part_${partIdx + 1}_sub_${sIdx + 1}_tab_${tabCounter}`,
                    points: chosenTrap,
                    label: isObjModel ? fLabels[k]! : `#${tabCounter}`,
                    targetIslandId: partIdx + 1,
                    ...(isObjModel ? {
                      faceId: sourceFaceId,
                      edgeIdx: k,
                      targetFaceId: partner?.face.id,
                      targetEdgeIdx: partner?.corner,
                    } : {}),
                  });
                }
              }
            }
          }
        }
        subEdgeTypes.set(f, fTypes);
        subEdgeAngles.set(f, fAngles);
        subEdgeLabels.set(f, fLabels);
        subFoldLineHidden.set(f, fHidden);
        subCutReasons.set(f, fCutReasons);
      });

      let allMinX = subBBox[0],
        allMinY = subBBox[1],
        allMaxX = subBBox[2],
        allMaxY = subBBox[3];
      for (const fl of rawFlaps) {
        for (const [x, y] of fl.points) {
          if (x < allMinX) allMinX = x;
          if (y < allMinY) allMinY = y;
          if (x > allMaxX) allMaxX = x;
          if (y > allMaxY) allMaxY = y;
        }
      }

      const pad = 6;
      const toLocalCanvas = ([x, y]: Vec2): Vec2 => [
        Math.round(((x - allMinX) * unitScale + pad) * 100) / 100,
        Math.round(((allMaxY - y) * unitScale + pad) * 100) / 100,
      ];

      const islandId = newIslands.length + 1;
      const subFaceIds: number[] = [];

      rotFaces.forEach((pts, f) => {
        const globalFaceId = localPolys[f].faceId;
        subFaceIds.push(globalFaceId);
        newFacesMap.set(globalFaceId, {
          uv2D: pts.map(toLocalCanvas),
          edgeTypes: subEdgeTypes.get(f) || new Array(pts.length).fill('cut'),
          edgeAngles: subEdgeAngles.get(f) || new Array(pts.length).fill(0),
          edgeLabels: isObjModel ? subEdgeLabels.get(f) : undefined,
          foldLineHidden: isObjModel ? subFoldLineHidden.get(f) : undefined,
          unfoldCutReasons: isObjModel ? subCutReasons.get(f) : undefined,
          islandId,
        });
      });

      const normFlaps = rawFlaps.map((fl) => ({
        ...fl,
        points: fl.points.map(toLocalCanvas),
      }));

      const widthPx = Math.round((allMaxX - allMinX) * unitScale + 2 * pad);
      const heightPx = Math.round((allMaxY - allMinY) * unitScale + 2 * pad);

      newIslands.push({
        id: islandId,
        partId: part.id,
        name: bestPass.preSplitIslandCount > 1 ? `${part.name} #${sIdx + 1}` : part.name,
        faceIds: subFaceIds,
        color: part.color,
        pageIndex: partIdx,
        position: { x: 70, y: 105 },
        rotation: 0,
        scale: 1,
        bounds: { width: Math.max(widthPx, 40), height: Math.max(heightPx, 40) },
        flaps: normFlaps,
        ...(subIsl.certificate ? { objRegion: subIsl.certificate } : {}),
      });
    });
  });

  if (cannotPreserveLayout && protectedIslands) {
    return { faces: originalFaces, islands: protectedIslands, strategyLabel: '保留现有纸样 · 未找到不撕裂的替代布局' };
  }

  // Shelf-pack all new islands cleanly on the infinite canvas
  const startX = 70;
  const startY = 105;
  const maxRowW = Math.max(560, Math.round(adaptiveSpanPx * 1.65));
  const gap = 28;
  let curX = startX;
  let curY = startY;
  let rowH = 0;

  for (const isl of newIslands) {
    const w = Math.max(isl.bounds.width, 45);
    const h = Math.max(isl.bounds.height, 45);
    if (curX > startX && curX + w > startX + maxRowW) {
      curX = startX;
      curY += rowH + gap;
      rowH = 0;
    }
    isl.position = { x: Math.round(curX), y: Math.round(curY) };
    curX += w + gap;
    if (h > rowH) rowH = h;
  }

  const updatedFaces: FaceData[] = faces.map((f) => {
    const updated = newFacesMap.get(f.id);
    if (!updated) return f;
    return {
      ...f,
      uv2D: updated.uv2D,
      edgeTypes: updated.edgeTypes,
      edgeAngles: updated.edgeAngles,
      edgeLabels: updated.edgeLabels ?? f.edgeLabels,
      foldLineHidden: updated.foldLineHidden ?? f.foldLineHidden,
      unfoldCutReasons: updated.unfoldCutReasons,
      islandId: updated.islandId,
    };
  });
  if (isObjModel) {
    const faceIslands = new Map(updatedFaces.map((face) => [face.id, face.islandId]));
    for (const island of newIslands) {
      for (const flap of island.flaps) {
        if (flap.targetFaceId !== undefined && flap.targetFaceId !== null) {
          flap.targetIslandId = faceIslands.get(flap.targetFaceId);
        }
      }
    }
  }

  return {
    faces: updatedFaces,
    islands: autoLayoutIslandsDraft(newIslands, updatedFaces),
    strategyLabel: strat.label,
    ...(isObjModel ? { objRegionReport: {
      ...objRegionReport,
      rigidRegions: newIslands.filter((island) => island.objRegion?.mode === 'rigid').length,
      boundedRegions: newIslands.filter((island) => island.objRegion?.mode === 'bounded').length,
      maxPairErrorMm: Math.max(0, ...newIslands.map((island) => island.objRegion?.maxPairErrorMm ?? 0)),
    } } : {}),
  };
}

/**
 * Automatically computes the exact geometric bounding box of every island (including all faces and flaps),
 * and shelf-packs them side-by-side with generous safety margins on the infinite drafting canvas.
 * Guarantees ZERO overlap between islands in Step 2 / Step 3 drafting mode.
 */
export function autoLayoutIslandsDraft(islands: IslandData[], faces: FaceData[]): IslandData[] {
  if (!islands || islands.length === 0) return [];

  const startX = 60;
  const startY = 85;
  const gap = 36; // Generous physical gap between islands

  // 1. Calculate exact 2D bounds for each island from its actual face UVs and flap points
  const islandMetrics = islands.map((isl) => {
    const islFaces = faces.filter((f) => isl.faceIds.includes(f.id));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    for (const f of islFaces) {
      if (!f.uv2D) continue;
      for (const [x, y] of f.uv2D) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    for (const fl of isl.flaps || []) {
      for (const [x, y] of fl.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    const calculatedW = Number.isFinite(maxX - minX) ? Math.ceil(maxX - minX + 16) : 120;
    const calculatedH = Number.isFinite(maxY - minY) ? Math.ceil(maxY - minY + 16) : 100;
    const width = Math.max(isl.bounds?.width || 0, calculatedW, 45);
    const height = Math.max(isl.bounds?.height || 0, calculatedH, 45);

    return {
      isl,
      width,
      height,
    };
  });

  // 2. Determine optimal row width based on total island span
  const totalW = islandMetrics.reduce((sum, item) => sum + item.width + gap, 0);
  const maxRowW = Math.max(750, Math.min(1600, Math.round(Math.sqrt(totalW) * 32)));

  let curX = startX;
  let curY = startY;
  let rowH = 0;

  return islandMetrics.map(({ isl, width, height }) => {
    if (curX > startX && curX + width > startX + maxRowW) {
      curX = startX;
      curY += rowH + gap;
      rowH = 0;
    }

    const posX = Math.round(curX);
    const posY = Math.round(curY);

    curX += width + gap;
    if (height > rowH) rowH = height;

    return {
      ...isl,
      bounds: { width, height },
      position: { x: posX, y: posY },
    };
  });
}

/**
 * Deduces a descriptive spatial label for a SEGA region based on its 3D centroid relative to the main body.
 */
function inferSpatialPartName(
  regionId: number,
  codeName: string,
  isMainBody: boolean,
  centroid: [number, number, number],
  bodyCentroid: [number, number, number],
  totalRegions: number,
  hasProtrusionCandidates = true
): string {
  if (!hasProtrusionCandidates) {
    if (totalRegions === 1) {
      return `完整主体 (${codeName})`;
    }
    if (totalRegions === 2) {
      return centroid[1] > bodyCentroid[1]
        ? `上部组件/盒盖 (${codeName})`
        : `下部组件/盒身 (${codeName})`;
    }
    return `独立组件 #${regionId + 1} (${codeName})`;
  }

  if (isMainBody) {
    return totalRegions === 1 ? `完整主体 (${codeName})` : `中心躯干 (${codeName})`;
  }
  const dx = centroid[0] - bodyCentroid[0];
  const dy = centroid[1] - bodyCentroid[1];
  const dz = centroid[2] - bodyCentroid[2];

  // Upper protrusions (Head / Tail / Ears)
  if (dy > 0.08) {
    if (dz > 0.1) return `头部与双耳 (${codeName})`;
    if (dz < -0.1) return `卷尾 (${codeName})`;
    return `上部凸出分支 (${codeName})`;
  }

  // Lower protrusions (Limbs / Supports)
  if (dy < -0.08) {
    const frontBack = dz >= 0 ? '前' : '后';
    const leftRight = dx >= 0 ? '左肢' : '右肢';
    return `${frontBack}${leftRight} (${codeName})`;
  }

  if (totalRegions <= 2) {
    return `凸出部件 (${codeName})`;
  }
  return `凸出分支 #${regionId} (${codeName})`;
}

/**
 * Converts the JSON payload returned by the backend SEGA Python bridge into frontend store structures.
 */
export function convertSegaResponseToModel(data: any, fallbackName = 'SEGA-Model'): ParsedModelResult {
  const rawVertices: [number, number, number][] = data.vertices || [];
  const rawFaces: number[][] = data.faces || [];
  const rawNormals: [number, number, number][] = data.normals || [];
  const topologyPreprocessing: MeshTopologyPreprocessingReport | undefined = data.topology_preprocessing;
  const preparedFaces: number[][] | undefined = data.topology_faces;
  if (topologyPreprocessing || preparedFaces) {
    if (topologyPreprocessing?.schema_version !== 1 || topologyPreprocessing.policy !== 'exact_boundary_edges' ||
        !Array.isArray(preparedFaces) || preparedFaces.length !== rawFaces.length ||
        preparedFaces.some((face, index) => !Array.isArray(face) || face.length !== rawFaces[index].length ||
          face.some((vertex, corner) => !Number.isSafeInteger(vertex) || vertex < 0 || vertex >= rawVertices.length ||
            rawVertices[vertex].some((value, axis) => value !== rawVertices[rawFaces[index][corner]]?.[axis])))) {
      throw new Error('模型前置拓扑数据无效');
    }
  }
  const report = data.report || {};
  const skelSummary = data.skeleton_summary || { nodes: 0, edges: 0 };

  if (rawVertices.length === 0 || rawFaces.length === 0) {
    throw new Error('SEGA 返回的网格顶点或三角面为空');
  }

  // 1. Compute bounding box & normalize vertices into viewport [-1.2, 1.2]
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const [x, y, z] of rawVertices) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const sizeX = data.obj_patch_report ? maxX - minX : maxX - minX || 1;
  const sizeY = data.obj_patch_report ? maxY - minY : maxY - minY || 1;
  const sizeZ = data.obj_patch_report ? maxZ - minZ : maxZ - minZ || 1;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const centerZ = (minZ + maxZ) / 2;

  const maxDim = Math.max(sizeX, sizeY, sizeZ) || 1;
  const modelSpanMm = data.obj_patch_report?.model_span_mm ?? 250;
  const targetScale = (2.4 / maxDim) * (modelSpanMm / 250);

  const normVertices: [number, number, number][] = rawVertices.map(([x, y, z]) => [
    (x - centerX) * targetScale,
    (y - centerY) * targetScale,
    (z - centerZ) * targetScale,
  ]);

  const dimMm = {
    x: Math.round(sizeX * (modelSpanMm / maxDim)),
    y: Math.round(sizeY * (modelSpanMm / maxDim)),
    z: Math.round(sizeZ * (modelSpanMm / maxDim)),
  };

  // 2. Build locked seam edge lookup set for fast face marking
  const lockedEdges: [number, number][] = report.locked_region_edges || [];
  const seamVertexSet = new Set<string>();
  for (const [a, b] of lockedEdges) {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    seamVertexSet.add(key);
  }

  // 3. Map candidate metadata by group_index (or matching face set)
  const candidates: any[] = report.candidates || [];
  const candidateByGroupIndex = new Map<number, any>();
  candidates.forEach((cand, idx) => {
    const gIdx = typeof cand.group_index === 'number' ? cand.group_index : idx + 1;
    candidateByGroupIndex.set(gIdx, cand);
  });

  // 4. Compute centroids per region for intelligent spatial naming
  const regions: any[] = report.regions || [];
  const faceCentroids: [number, number, number][] = rawFaces.map((fIndices: any) => {
    const indices: number[] = Array.isArray(fIndices) ? fIndices : [0, 0, 0];
    let sx = 0, sy = 0, sz = 0;
    for (const idx of indices) {
      const v = normVertices[idx] || [0, 0, 0];
      sx += v[0]; sy += v[1]; sz += v[2];
    }
    const count = Math.max(indices.length, 1);
    return [sx / count, sy / count, sz / count];
  });

  const regionCentroids = new Map<number, [number, number, number]>();
  for (const reg of regions) {
    const fIds: number[] = reg.source_face_ids || [];
    if (fIds.length === 0) {
      regionCentroids.set(reg.id, [0, 0, 0]);
      continue;
    }
    let sx = 0, sy = 0, sz = 0;
    for (const fid of fIds) {
      const c = faceCentroids[fid] || [0, 0, 0];
      sx += c[0];
      sy += c[1];
      sz += c[2];
    }
    regionCentroids.set(reg.id, [sx / fIds.length, sy / fIds.length, sz / fIds.length]);
  }

  const bodyCentroid = regionCentroids.get(0) || [0, 0, 0];

  // 5. Build PartInfo list
  const parts: PartInfo[] = [];

  regions.forEach((reg, idx) => {
    const regId = Number(reg.id);
    const partId = `part_${String(regId + 1).padStart(3, '0')}`;
    const codeName = reg.name || `Part ${String(regId + 1).padStart(3, '0')}`;
    const isMainBody = regId === 0;
    const color = SEGA_PART_PALETTE[idx % SEGA_PART_PALETTE.length];
    const centroid = regionCentroids.get(regId) || [0, 0, 0];

    const readableName = inferSpatialPartName(
      regId,
      codeName,
      isMainBody,
      centroid,
      bodyCentroid,
      regions.length,
      candidates.length > 0
    );

    const cand = candidateByGroupIndex.get(regId);
    const rawBoundaryEdges: [number, number][] = cand?.boundary_edges || [];
    const boundaryEdges3D: [[number, number, number], [number, number, number]][] = rawBoundaryEdges
      .filter(([u, v]) => normVertices[u] && normVertices[v])
      .map(([u, v]) => [normVertices[u], normVertices[v]]);

    parts.push({
      id: partId,
      name: readableName,
      codeName,
      color,
      faceCount: (reg.source_face_ids || []).length,
      visible: true,
      confidence: cand?.confidence,
      isMainBody,
      boundaryEdges: boundaryEdges3D,
    });
  });

  // 6. Unfold each part's triangles into non-overlapping 2D nets with fold/cut edges & glue tabs
  const backendUnfolded = data.unfolded || null;
  const backendFaceUVs: Record<string, [number, number][]> =
    backendUnfolded?.face_uvs || {};
  const backendFaceEdgeTypes: Record<string, FoldEdgeKind[]> =
    backendUnfolded?.face_edge_types || {};
  const backendFaceEdgeLabels: Record<string, (string | null)[]> =
    backendUnfolded?.face_edge_labels || {};
  const backendParts: any[] = backendUnfolded?.parts || [];
  const rawFaceTexUVs: ((([number, number])[]) | null)[] = data.face_tex_uvs || [];
  const rawFaceMaterials: (string | null)[] = data.face_materials || [];
  const objPatchReport: ObjPatchRecognitionReport | undefined = data.obj_patch_report;
  const objManufacturing: ObjManufacturingData | undefined = data.obj_manufacturing;
  if (objManufacturing && (objManufacturing.schema_version !== 1 || objManufacturing.status !== 'experimental_pending_network_review')) {
    throw new Error('OBJ 制造面片报告协议或实验状态无效');
  }
  const objPatchByFace = new Map<number, number>();
  const objPatchKindByFace = new Map<number, ObjPatchKind>();
  for (const patch of data.obj_patches || []) {
    if (objManufacturing && patch.kind !== 'planar' && patch.kind !== 'curved') throw new Error('OBJ 制造面片缺少合法平面/曲面类型');
    for (const faceIndex of patch.face_ids) {
      if (!Number.isSafeInteger(faceIndex) || faceIndex < 0 || faceIndex >= rawFaces.length || objPatchByFace.has(faceIndex)) {
        throw new Error('OBJ 面片工作面归属重复或越界');
      }
      objPatchByFace.set(faceIndex, patch.id);
      objPatchKindByFace.set(faceIndex, patch.kind || 'planar');
    }
  }
  if (objPatchReport && objPatchByFace.size !== rawFaces.length) throw new Error('OBJ 面片未完整覆盖工作面');
  const objFaceSources: number[] = data.obj_face_sources || [];
  const faceFoldLineHidden: boolean[][] = data.face_fold_line_hidden || [];
  const faceCutReasons: (ObjUnfoldCutReason | null)[][] = data.face_unfold_cut_reasons || [];

  const faceRegionIds: number[] = report.face_region_ids || [];
  const partFaceIndices: number[][] = parts.map(() => []);

  for (let i = 0; i < rawFaces.length; i++) {
    const regId = faceRegionIds[i] !== undefined ? Number(faceRegionIds[i]) : 0;
    const partIndex = regions.findIndex((r) => Number(r.id) === regId);
    const resolvedIdx = partIndex >= 0 ? partIndex : 0;
    partFaceIndices[resolvedIdx].push(i);
  }

  const faceUVMap = new Map<number, [number, number][]>();
  const faceEdgeTypeMap = new Map<number, FoldEdgeKind[]>();
  const faceEdgeLabelMap = new Map<number, (string | null)[]>();
  const faceToIslandId = new Map<number, number>();
  const islands: IslandData[] = [];

  partFaceIndices.forEach((fIndices, partIdx) => {
    const part = parts[partIdx];
    const backendPart = backendParts[partIdx];

    if (backendPart && Object.keys(backendFaceUVs).length > 0) {
      fIndices.forEach((fIdx) => {
        const uv = backendFaceUVs[String(fIdx)];
        if (uv) faceUVMap.set(fIdx, uv);
        const et = backendFaceEdgeTypes[String(fIdx)];
        if (et) faceEdgeTypeMap.set(fIdx, et);
        const el = backendFaceEdgeLabels[String(fIdx)];
        if (el) faceEdgeLabelMap.set(fIdx, el);
      });

      const subIslands: any[] = Array.isArray(backendPart.sub_islands) ? backendPart.sub_islands : [];
      if (subIslands.length > 0) {
        subIslands.forEach((subIsl, sIdx) => {
          const islandId = islands.length + 1;
          const subName =
            subIslands.length > 1 ? `${part.name} #${sIdx + 1}` : part.name;
          const subFaceIds: number[] = (subIsl.face_ids || []).map((fIdx: number) => fIdx + 1);
          (subIsl.face_ids || []).forEach((fIdx: number) => {
            faceToIslandId.set(fIdx, islandId);
          });
          islands.push({
            id: islandId,
            partId: part.id,
            name: subName,
            faceIds: subFaceIds,
            color: part.color,
            pageIndex: partIdx,
            position: { x: 65, y: 100 },
            rotation: 0,
            scale: 1,
            bounds: subIsl.bounds || { width: 170, height: 135 },
            flaps: Array.isArray(subIsl.flaps) ? subIsl.flaps : [],
          });
        });
        return;
      }

      const islandId = islands.length + 1;
      fIndices.forEach((fIdx) => faceToIslandId.set(fIdx, islandId));
      islands.push({
        id: islandId,
        partId: part.id,
        name: part.name,
        faceIds: fIndices.map((fIdx) => fIdx + 1),
        color: part.color,
        pageIndex: partIdx,
        position: { x: 65, y: 100 },
        rotation: 0,
        scale: 1,
        bounds: backendPart.bounds || { width: 170, height: 135 },
        flaps: Array.isArray(backendPart.flaps) ? backendPart.flaps : [],
      });
      return;
    }

    const tris = fIndices.map((fIdx) => {
      const [i0, i1, i2] = rawFaces[fIdx];
      const topology = preparedFaces?.[fIdx] || rawFaces[fIdx];
      return {
        v0: normVertices[i0],
        v1: normVertices[i1],
        v2: normVertices[i2],
        keys: topology.slice(0, 3).map(String) as [string, string, string],
      };
    });
    const kruskalRes = unfoldPartKruskal(tris, 170, 135, partIdx);
    const islandId = islands.length + 1;
    fIndices.forEach((fIdx, localIdx) => {
      faceUVMap.set(fIdx, kruskalRes.uvs[localIdx]);
      faceEdgeTypeMap.set(fIdx, kruskalRes.edgeTypes[localIdx]);
      faceToIslandId.set(fIdx, islandId);
    });
    islands.push({
      id: islandId,
      partId: part.id,
      name: part.name,
      faceIds: fIndices.map((fIdx) => fIdx + 1),
      color: part.color,
      pageIndex: partIdx,
      position: { x: 65, y: 100 },
      rotation: 0,
      scale: 1,
      bounds: { width: 170, height: 135 },
      flaps: kruskalRes.flaps,
    });
  });

  // 6b. Shelf-pack all islands on the infinite 2D drafting canvas so none overlap
  {
    const startX = 70;
    const startY = 105;
    const adaptiveRowSpan = Math.min(
      520.0,
      Math.max(160.0, 160.0 * Math.sqrt(Math.max(rawFaces.length, 1) / 60.0))
    );
    const maxRowW = Math.max(560, Math.round(adaptiveRowSpan * 1.65));
    const gap = 28;
    let curX = startX;
    let curY = startY;
    let rowH = 0;

    for (const isl of islands) {
      const w = Math.max(isl.bounds?.width || 150, 45);
      const h = Math.max(isl.bounds?.height || 120, 45);
      if (curX > startX && curX + w > startX + maxRowW) {
        curX = startX;
        curY += rowH + gap;
        rowH = 0;
      }
      isl.position = { x: Math.round(curX), y: Math.round(curY) };
      curX += w + gap;
      if (h > rowH) rowH = h;
    }
  }

  const faces: FaceData[] = [];

  for (let i = 0; i < rawFaces.length; i++) {
    const fIndices: number[] = Array.isArray(rawFaces[i]) ? rawFaces[i] : [];
    const vs: [number, number, number][] = fIndices.map(
      (idx) => normVertices[idx] || [0, 0, 0]
    );

    const regId = faceRegionIds[i] !== undefined ? Number(faceRegionIds[i]) : 0;
    const partIndex = regions.findIndex((r) => Number(r.id) === regId);
    const resolvedIdx = partIndex >= 0 ? partIndex : 0;

    const part = parts[resolvedIdx];
    const assignedIslandId = faceToIslandId.get(i) || islands[0]?.id || 1;
    const uv = faceUVMap.get(i) || flattenPolygonTo2D(vs, 10, 10, 22);
    const edgeTypes = faceEdgeTypeMap.get(i);

    let isSeam = false;
    const numEdges = fIndices.length;
    for (let eIdx = 0; eIdx < numEdges; eIdx++) {
      const u = fIndices[eIdx];
      const v = fIndices[(eIdx + 1) % numEdges];
      const ek = u < v ? `${u}_${v}` : `${v}_${u}`;
      if (seamVertexSet.has(ek)) {
        isSeam = true;
        break;
      }
    }

    const normal: [number, number, number] = rawNormals[i] || [0, 1, 0];
    const faceId = i + 1;
    const rawTexUV = rawFaceTexUVs[i];
    const texUV =
      Array.isArray(rawTexUV) && rawTexUV.length >= 3
        ? rawTexUV
        : undefined;
    const materialName = rawFaceMaterials[i] || undefined;
    const edgeLabels = faceEdgeLabelMap.get(i);

    faces.push({
      id: faceId,
      ...(objPatchReport ? {
        objSourceFaceId: objFaceSources[i],
        objMetadata: data.obj_face_metadata[i],
        patchId: objPatchByFace.get(i),
        patchKind: objPatchKindByFace.get(i),
        patchToleranceMm: objPatchReport.planar_tolerance_mm,
        foldLineHidden: faceFoldLineHidden[i],
        unfoldCutReasons: faceCutReasons[i],
      } : {}),
      partId: part ? part.id : 'part_001',
      islandId: assignedIslandId,
      vertexIndices: preparedFaces?.[i] || fIndices,
      ...(preparedFaces ? { topologyVertexIndices: preparedFaces[i].slice() } : {}),
      vertices: vs,
      uv2D: uv,
      texUV,
      materialName,
      edgeTypes,
      edgeLabels,
      normal,
      color: part ? part.color : '#3B82F6',
      isSeam,
    });
  }

  const rawFileName = (data.fileName || report.input_file || fallbackName).replace(/\.[^/.]+$/, '');

  const segaDiagnostics: SegaDiagnostics = {
    algorithm: report.algorithm || report.diagnostics?.method || 'skeleton_attachment_v2',
    branchCount: report.diagnostics?.branch_count ?? candidates.length,
    prunedSpurCount: report.diagnostics?.pruned_spur_count ?? 0,
    candidateCount: candidates.length,
    groupCount: regions.length,
    cutPolicy: report.cut_policy || 'open',
    meshHash: report.mesh_hash,
    skeletonNodes: skelSummary.nodes,
    skeletonEdges: skelSummary.edges,
  };

  let rawOriginalFaces: FaceData[] | undefined;
  if (objPatchReport && Array.isArray(data.obj_source_faces)) {
    const sourceRepresentatives = new Map<number, FaceData>();
    for (const face of faces) {
      if (face.objSourceFaceId !== undefined && !sourceRepresentatives.has(face.objSourceFaceId)) {
        sourceRepresentatives.set(face.objSourceFaceId, face);
      }
    }
    const originalSourceFaces = data.obj_original_source_faces || data.obj_source_faces;
    rawOriginalFaces = originalSourceFaces.map((indices: number[], index: number): FaceData => {
      const representative = sourceRepresentatives.get(index)!;
      const vertices = indices.map((vertex) => normVertices[vertex]);
      return {
        ...representative,
        id: index + 1,
        objSourceFaceId: index,
        patchId: undefined,
        patchKind: undefined,
        foldLineHidden: undefined,
        unfoldCutReasons: undefined,
        vertexIndices: indices,
        topologyVertexIndices: undefined,
        vertices,
        uv2D: flattenPolygonTo2D(vertices, 0, 0),
        normal: norm3(polygonAreaNormal(vertices)),
        texUV: data.obj_source_face_tex_uvs?.[index] || undefined,
        materialName: data.obj_source_face_materials?.[index] || representative.materialName,
        edgeTypes: undefined,
        edgeLabels: undefined,
      };
    });
  }
  return {
    name: rawFileName,
    originalFaceCount: objPatchReport?.source_face_count ?? rawFaces.length,
    originalVertexCount: rawVertices.length,
    dimensionsMm: dimMm,
    faces,
    rawOriginalFaces,
    islands: autoLayoutIslandsDraft(islands, faces),
    parts,
    segaDiagnostics: objPatchReport ? undefined : segaDiagnostics,
    topologyPreprocessing,
    objPatchReport,
    objManufacturing,
  };
}

/**
 * Fetches the SEGA-segmented active or default model from the backend API.
 */
export async function fetchSegaSampleModel(
  forceRealtime = false,
  resetToSample = false
): Promise<ParsedModelResult> {
  const response = await fetch('/api/papercraft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'sega_segment',
      payload: {
        forceRealtime,
        resetToSample,
        fileName: '柴犬 SHIBA-SEGA.obj',
      },
    }),
  });

  const data = await response.json();
  if (!response.ok || data.error) {
    throw new Error(data.error || '调用 SEGA 分割服务失败');
  }

  return convertSegaResponseToModel(data, data.fileName || '柴犬 SHIBA-SEGA');
}

export async function parseUploadedFile(file: File): Promise<ParsedModelResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (!['obj', 'stl', 'glb', 'gltf'].includes(ext)) {
    throw new Error(`不支持的文件格式 .${ext}，请上传 OBJ / STL / GLB / GLTF 格式`);
  }

  const preSimp = ext === 'obj'
    ? { file, report: null, rawFaces: undefined }
    : await autoPreSimplifyUploadedFileIfHighPoly(file, HIGH_POLY_FACE_THRESHOLD);
  const workingFile = preSimp.file;
  const workingExt = workingFile.name.split('.').pop()?.toLowerCase() || ext;
  let wasmReport: WasmQemSimplificationReport | undefined = preSimp.report?.triggered
    ? preSimp.report
    : undefined;

  const finalizeHighPolyGuard = async (res: ParsedModelResult): Promise<ParsedModelResult> => {
    if (ext === 'obj') return res;
    // Retain untouched original faces from preSimp if available
    if (preSimp.rawFaces && (!res.rawOriginalFaces || res.rawOriginalFaces.length === 0)) {
      res.rawOriginalFaces = preSimp.rawFaces;
    }

    if (res.faces.length > HIGH_POLY_FACE_THRESHOLD) {
      const postSimp = await simplifyFaceDataArrayWasmIfHighPoly(
        res.faces,
        res.parts,
        HIGH_POLY_FACE_THRESHOLD
      );
      if (postSimp.report.triggered) {
        if (!res.rawOriginalFaces) {
          res.rawOriginalFaces = postSimp.rawFaces || res.faces;
        }
        const unfolded = recomputeModelUnfold(postSimp.faces, postSimp.parts, 0);
        wasmReport = {
          ...postSimp.report,
          inputFaces: wasmReport?.inputFaces ?? postSimp.report.inputFaces,
        };
        res = {
          ...res,
          faces: unfolded.faces,
          islands: unfolded.islands,
          parts: postSimp.parts,
          topologyPreprocessing: postSimp.topologyPreprocessing,
        };
      }
    }

    // If model was not decimated by high-poly guard, record raw un-decimated faces
    if (!res.rawOriginalFaces || res.rawOriginalFaces.length === 0) {
      res.rawOriginalFaces = JSON.parse(JSON.stringify(res.faces));
    }

    if (wasmReport?.triggered) {
      res.originalFaceCount = wasmReport.inputFaces;
      res.wasmSimplificationReport = wasmReport;
    } else if (res.rawOriginalFaces) {
      res.originalFaceCount = res.rawOriginalFaces.length;
    }
    return res;
  };

  // 1. Primary path: Run backend SEGA CGAL Mean-Curvature-Flow Skeleton Segmentation
  try {
    const formData = new FormData();
    formData.append('file', workingFile);

    const response = await fetch('/api/papercraft', {
      method: 'POST',
      body: formData,
    });

    const data = await response.json();
    if (response.ok && data.status === 'success' && data.report) {
      if (ext === 'obj' && !data.obj_patch_report) {
        throw new Error('后端未返回 OBJ 面片识别结果，请确认后端已更新并启动');
      }
      const parsed = convertSegaResponseToModel(data, file.name);
      return await finalizeHighPolyGuard(parsed);
    }
    if (ext === 'obj') throw new Error(data.error || data.detail || 'OBJ 面片识别失败');
    console.warn('[SEGA Fallback] Backend segmentation returned warning:', data.error);
  } catch (err) {
    if (ext === 'obj') {
      throw new Error(`OBJ 面片识别失败：${err instanceof Error ? err.message : '无法连接几何后端'}`);
    }
    console.warn('[SEGA Fallback] Backend unreachable, using local parser:', err);
  }

  // 2. Fallback path: Local browser parser for non-closed meshes when CGAL rejects input
  const fallbackResult = await new Promise<ParsedModelResult>((resolve, reject) => {
    const reader = new FileReader();

    if (workingExt === 'obj') {
      reader.readAsText(workingFile);
      reader.onload = (e) => {
        try {
          const text = e.target?.result as string;
          const loader = new OBJLoader();
          const obj = loader.parse(text);
          resolve(processLoadedObjectFallback(obj, file.name));
        } catch (err) {
          reject(new Error('OBJ 文件解析失败: ' + (err as Error).message));
        }
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
    } else if (workingExt === 'stl') {
      reader.readAsArrayBuffer(workingFile);
      reader.onload = (e) => {
        try {
          const buffer = e.target?.result as ArrayBuffer;
          const loader = new STLLoader();
          const geometry = loader.parse(buffer);
          const mesh = new THREE.Mesh(geometry);
          const group = new THREE.Group();
          group.add(mesh);
          resolve(processLoadedObjectFallback(group, file.name));
        } catch (err) {
          reject(new Error('STL 文件解析失败: ' + (err as Error).message));
        }
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
    } else if (workingExt === 'gltf' || workingExt === 'glb') {
      reader.readAsArrayBuffer(workingFile);
      reader.onload = (e) => {
        try {
          const buffer = e.target?.result as ArrayBuffer;
          const loader = new GLTFLoader();
          loader.parse(
            buffer,
            '',
            (gltf) => {
              resolve(processLoadedObjectFallback(gltf.scene, file.name, (object) => {
                for (let node: THREE.Object3D | null = object; node; node = node.parent) {
                  const reference = gltf.parser.associations.get(node);
                  if (reference?.nodes !== undefined) return node.uuid;
                }
                return object.uuid;
              }));
            },
            (err) => reject(new Error('GLTF/GLB 解析失败: ' + err.message))
          );
        } catch (err) {
          reject(new Error('读取 GLTF/GLB 文件异常: ' + (err as Error).message));
        }
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
    }
  });

  return await finalizeHighPolyGuard(fallbackResult);
}

export function processLoadedObjectFallback(
  root: THREE.Object3D, fileName: string,
  scopeForObject: (object: THREE.Object3D) => string = (object) => object.uuid,
): ParsedModelResult {
  root.updateWorldMatrix(true, true);
  const vertices: [number, number, number][] = [];
  const sourceFaces: number[][] = [];
  const scopes: string[] = [];
  const sourceNormals: [number, number, number][] = [];
  const sourceUVs: ([number, number][] | undefined)[] = [];
  const sourceMaterials: (string | undefined)[] = [];
  const box = new THREE.Box3();
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.getAttribute('position')) return;
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    const index = geometry.getIndex();
    const instanced = mesh as THREE.InstancedMesh;
    const count = instanced.isInstancedMesh ? instanced.count : 1;
    for (let instance = 0; instance < count; instance++) {
      const matrix = mesh.matrixWorld.clone();
      if (instanced.isInstancedMesh) {
        const transform = new THREE.Matrix4();
        instanced.getMatrixAt(instance, transform);
        matrix.multiply(transform);
      }
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
      const scope = scopeForObject(child) + (instanced.isInstancedMesh ? `:instance:${instance}` : '');
      const offset = vertices.length;
      const normals: THREE.Vector3[] = [];
      for (let vertex = 0; vertex < position.count; vertex++) {
        const point = new THREE.Vector3().fromBufferAttribute(position, vertex).applyMatrix4(matrix);
        vertices.push([point.x, point.y, point.z]);
        box.expandByPoint(point);
        if (normal) normals.push(new THREE.Vector3().fromBufferAttribute(normal, vertex).applyNormalMatrix(normalMatrix));
      }
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const cornerCount = index ? index.count : position.count;
      for (let corner = 0; corner + 2 < cornerCount; corner += 3) {
        const local = [0, 1, 2].map((k) => index ? index.getX(corner + k) : corner + k);
        const face = local.map((vertex) => offset + vertex);
        sourceFaces.push(face);
        scopes.push(scope);
        const averaged = normal
          ? local.reduce((sum, vertex) => sum.add(normals[vertex]), new THREE.Vector3()).multiplyScalar(1 / 3)
          : new THREE.Vector3().subVectors(new THREE.Vector3(...vertices[face[1]]), new THREE.Vector3(...vertices[face[0]]))
            .cross(new THREE.Vector3().subVectors(new THREE.Vector3(...vertices[face[2]]), new THREE.Vector3(...vertices[face[0]]))).normalize();
        sourceNormals.push([averaged.x, averaged.y, averaged.z]);
        sourceUVs.push(uv ? local.map((vertex) => [uv.getX(vertex), uv.getY(vertex)] as [number, number]) : undefined);
        const group = geometry.groups.find((entry) => corner >= entry.start && corner < entry.start + entry.count);
        sourceMaterials.push(materials[group?.materialIndex || 0]?.name || undefined);
      }
    }
  });
  if (!sourceFaces.length) throw new Error('未在模型中找到有效的网格几何数据');
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const targetScale = 2.4 / maxDim;
  const dimMm = {
    x: Math.round(size.x * (250 / maxDim)),
    y: Math.round(size.y * (250 / maxDim)),
    z: Math.round(size.z * (250 / maxDim)),
  };
  const totalRawFaces = sourceFaces.length;
  const totalVertexCount = vertices.length;
  const maxRawParseFaces = 200000;
  const step = totalRawFaces > maxRawParseFaces ? Math.ceil(totalRawFaces / maxRawParseFaces) : 1;
  const selected = sourceFaces.map((_, index) => index).filter((index) => index % step === 0).slice(0, maxRawParseFaces);
  const selectedFaces = selected.map((index) => sourceFaces[index]);
  const selectedScopes = selected.map((index) => scopes[index]);
  const prepared = prepareMeshTopology(vertices, selectedFaces, selectedScopes);
  const normalized = vertices.map(([x, y, z]): [number, number, number] => [
    (x - center.x) * targetScale, (y - center.y) * targetScale, (z - center.z) * targetScale,
  ]);
  const rawTriangles = prepared.faces.map((indices, index) => ({
    v0: normalized[indices[0]], v1: normalized[indices[1]], v2: normalized[indices[2]],
    normal: sourceNormals[selected[index]],
    vKeys: indices.map((vertex) => `v${vertex}`) as [string, string, string],
  }));
  const edgeFaces = new Map<string, number[]>();
  const faceEdges = prepared.faces.map((face, fid) => face.map((u, corner) => {
    const v = face[(corner + 1) % face.length];
    const key = JSON.stringify([selectedScopes[fid], Math.min(u, v), Math.max(u, v)]);
    if (!edgeFaces.has(key)) edgeFaces.set(key, []);
    edgeFaces.get(key)!.push(fid);
    return key;
  }));
  const visited = new Uint8Array(rawTriangles.length);
  const compFaceLists: number[][] = [];
  for (let i = 0; i < rawTriangles.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const comp = [i];
    const queue = [i];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const key of faceEdges[cur]) for (const nb of edgeFaces.get(key)!) {
        if (!visited[nb]) {
          visited[nb] = 1;
          comp.push(nb);
          queue.push(nb);
        }
      }
    }
    compFaceLists.push(comp);
  }

  const faceCompIndex = new Int32Array(rawTriangles.length);
  compFaceLists.forEach((list, cIdx) => {
    for (const fIdx of list) faceCompIndex[fIdx] = cIdx;
  });

  const parts: PartInfo[] = compFaceLists.map((list, idx) => {
    const partId = `part_${String(idx + 1).padStart(3, '0')}`;
    const codeName = `Part ${String(idx + 1).padStart(3, '0')}`;
    const color = SEGA_PART_PALETTE[idx % SEGA_PART_PALETTE.length];
    const name =
      compFaceLists.length === 1
        ? `完整主体 (${codeName})`
        : `独立组件 #${idx + 1} (${codeName})`;
    return {
      id: partId,
      name,
      codeName,
      color,
      faceCount: list.length,
      visible: true,
      isMainBody: idx === 0,
    };
  });

  const islands: IslandData[] = parts.map((p, idx) => ({
    id: idx + 1,
    partId: p.id,
    name: p.name,
    faceIds: [],
    color: p.color,
    pageIndex: idx,
    position: { x: 80 + (idx % 2) * 200, y: 100 + (idx % 3) * 120 },
    rotation: 0,
    scale: 1,
    bounds: { width: 170, height: 135 },
    flaps: [],
  }));

  const fallbackUVMap = new Map<number, [[number, number], [number, number], [number, number]]>();
  const fallbackEdgeTypeMap = new Map<number, [FoldEdgeKind, FoldEdgeKind, FoldEdgeKind]>();
  if (rawTriangles.length <= HIGH_POLY_FACE_THRESHOLD) {
    compFaceLists.forEach((fIndices, partIdx) => {
      const tris = fIndices.map((fIdx) => ({
        v0: rawTriangles[fIdx].v0,
        v1: rawTriangles[fIdx].v1,
        v2: rawTriangles[fIdx].v2,
        keys: rawTriangles[fIdx].vKeys,
      }));
      const kruskalRes = unfoldPartKruskal(tris, 170, 135, partIdx);
      if (kruskalRes.flaps.length > 0) {
        islands[partIdx].flaps = kruskalRes.flaps;
      }
      fIndices.forEach((fIdx, localIdx) => {
        fallbackUVMap.set(fIdx, kruskalRes.uvs[localIdx]);
        fallbackEdgeTypeMap.set(fIdx, kruskalRes.edgeTypes[localIdx]);
      });
    });
  }

  const faces: FaceData[] = rawTriangles.map((tri, idx) => {
    const cIdx = faceCompIndex[idx];
    const part = parts[cIdx];
    const island = islands[cIdx];
    const uv = fallbackUVMap.get(idx) || flattenTriangleTo2D(tri.v0, tri.v1, tri.v2, 10, 10, 18);
    const edgeTypes = fallbackEdgeTypeMap.get(idx);
    const fId = idx + 1;
    island.faceIds.push(fId);
    return {
      id: fId,
      partId: part.id,
      islandId: island.id,
      vertexIndices: prepared.faces[idx].slice(),
      topologyVertexIndices: prepared.faces[idx].slice(),
      vertices: [tri.v0, tri.v1, tri.v2],
      uv2D: uv,
      texUV: sourceUVs[selected[idx]],
      materialName: sourceMaterials[selected[idx]],
      edgeTypes,
      normal: tri.normal,
      color: part.color,
    };
  });

  return {
    name: fileName.replace(/\.[^/.]+$/, ''),
    originalFaceCount: Math.round(totalRawFaces),
    originalVertexCount: totalVertexCount,
    dimensionsMm: dimMm,
    faces,
    rawOriginalFaces: faces.map((face, index) => ({
      ...face, vertexIndices: selectedFaces[index].slice(), topologyVertexIndices: undefined,
    })),
    topologyPreprocessing: prepared.report,
    islands,
    parts,
    segaDiagnostics: {
      algorithm: compFaceLists.length > 1 ? 'connected_assembly_components' : 'single_unsplit_body',
      branchCount: 0,
      prunedSpurCount: 0,
      candidateCount: 0,
      groupCount: parts.length,
      cutPolicy: 'open',
    },
  };
}
