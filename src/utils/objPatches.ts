import type { FaceData, ObjManufacturingData } from '@/types/model';
import { triangulatePolygon3D } from '@/utils/meshTriangulation';

type Vec2 = [number, number];
type Vec3 = [number, number, number];

export const OBJ_MM_PER_WORLD_UNIT = 250 / 2.4;
export const OBJ_CANVAS_PX_PER_MM = 1.48;

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(...a);
const normalize = (a: Vec3): Vec3 => {
  const len = length(a);
  return len > 0 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 0];
};

export function polygonAreaNormal(vertices: Vec3[]): Vec3 {
  const normal: Vec3 = [0, 0, 0];
  for (let k = 1; k < vertices.length - 1; k++) {
    const area = cross(subtract(vertices[k], vertices[0]), subtract(vertices[k + 1], vertices[0]));
    normal[0] += area[0];
    normal[1] += area[1];
    normal[2] += area[2];
  }
  return normal;
}

export function spatialEdgeKey(a: Vec3, b: Vec3): string {
  const key = (v: Vec3) => v.map((n) => Math.round(n * 1e4)).join('_');
  const ka = key(a), kb = key(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

export function topologyVertexKey(face: FaceData, corner: number): string {
  if (face.topologyVertexIndices) return `v${face.topologyVertexIndices[corner]}`;
  if (face.objSourceFaceId !== undefined && face.vertexIndices) {
    return `v${face.vertexIndices[corner]}`;
  }
  return face.vertices[corner].map((n) => Math.round(n * 1e4)).join('_');
}

export function topologyEdgeKey(face: FaceData, corner: number): string {
  const a = topologyVertexKey(face, corner), b = topologyVertexKey(face, (corner + 1) % face.vertices.length);
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export interface ObjEdgeUse {
  face: FaceData;
  corner: number;
}

export function legalObjEdge(uses: ObjEdgeUse[]): boolean {
  if (uses.length !== 2) return false;
  const [a, b] = uses;
  const an = (a.corner + 1) % a.face.vertices.length, bn = (b.corner + 1) % b.face.vertices.length;
  if (topologyVertexKey(a.face, a.corner) !== topologyVertexKey(b.face, bn) ||
      topologyVertexKey(a.face, an) !== topologyVertexKey(b.face, b.corner)) return false;
  if (a.face.objMetadata?.object_id !== b.face.objMetadata?.object_id) return false;
  const scale = length(subtract(a.face.vertices[a.corner], a.face.vertices[an]));
  return length(subtract(a.face.vertices[a.corner], b.face.vertices[bn])) <= scale * 1e-7 &&
    length(subtract(a.face.vertices[an], b.face.vertices[b.corner])) <= scale * 1e-7;
}

function collectEdges(faces: FaceData[]): Map<string, ObjEdgeUse[]> {
  const edges = new Map<string, ObjEdgeUse[]>();
  for (const face of faces) {
    face.vertices.forEach((_, corner) => {
      const key = topologyEdgeKey(face, corner);
      const use = { face, corner };
      const uses = edges.get(key);
      if (uses) uses.push(use);
      else edges.set(key, [use]);
    });
  }
  return edges;
}

export function samePatch(a: FaceData | undefined, b: FaceData | undefined): boolean {
  return Boolean(a && b && (a.id === b.id || (
    a.objSourceFaceId !== undefined && b.objSourceFaceId !== undefined &&
    a.patchId !== undefined && a.patchId === b.patchId && a.partId === b.partId
  )));
}

export function countObjPatches(faces: FaceData[]): number {
  return new Set(faces.filter((f) => f.objSourceFaceId !== undefined && f.patchId !== undefined)
    .map((f) => `${f.partId}:${f.patchId}`)).size;
}

export function patchFrame(faces: FaceData[]) {
  const normalSum: Vec3 = [0, 0, 0];
  const origin: Vec3 = [0, 0, 0];
  let count = 0;
  for (const face of faces) {
    const n = polygonAreaNormal(face.vertices);
    for (let axis = 0; axis < 3; axis++) normalSum[axis] += n[axis];
    for (const vertex of face.vertices) {
      for (let axis = 0; axis < 3; axis++) origin[axis] += vertex[axis];
      count++;
    }
  }
  for (let axis = 0; axis < 3; axis++) origin[axis] /= Math.max(count, 1);
  const normal = normalize(normalSum);
  const axis: Vec3 = Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(axis, normal));
  const v = cross(normal, u);
  return {
    normal, origin, u, v,
    project: (point: Vec3): Vec2 => {
      const relative = subtract(point, origin);
      return [dot(relative, u), dot(relative, v)];
    },
  };
}

export function polygonsOverlap2D(a: Vec2[], b: Vec2[], eps: number): boolean {
  const triangles = (poly: Vec2[]): Vec2[][] => poly.length === 3 ? [poly] :
    triangulatePolygon3D(poly.map(([x, y]): Vec3 => [x, y, 0])).map((indices) => indices.map((i) => poly[i]));
  for (const ta of triangles(a)) {
    for (const tb of triangles(b)) {
      let separated = false;
      for (const tri of [ta, tb]) {
        for (let k = 0; k < 3; k++) {
          const p = tri[k], q = tri[(k + 1) % 3];
          const projection = ([x, y]: Vec2) => x * (q[1] - p[1]) - y * (q[0] - p[0]);
          const pa = ta.map(projection), pb = tb.map(projection);
          if (Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)) <= eps) {
            separated = true;
            break;
          }
        }
        if (separated) break;
      }
      if (!separated) return true;
    }
  }
  return false;
}

export function canProjectObjPatch(
  members: FaceData[], allFaces: FaceData[] = members, seams: ReadonlySet<string> = new Set(),
  edges: ReadonlyMap<string, ObjEdgeUse[]> = collectEdges(allFaces),
): boolean {
  if (!members.length || members.some((face) => face.patchKind === 'curved')) return false;
  const frame = patchFrame(members);
  if (length(frame.normal) < 0.5) return false;
  const tolerance = Math.min(...members.map((face) => face.patchToleranceMm ?? 0.1)) / OBJ_MM_PER_WORLD_UNIT;
  const projected = members.map((face) => face.vertices.map(frame.project));
  for (let index = 0; index < members.length; index++) {
    const face = members[index];
    if (dot(normalize(polygonAreaNormal(face.vertices)), frame.normal) < Math.cos(Math.PI / 180)) return false;
    for (let corner = 0; corner < face.vertices.length; corner++) {
      const point = face.vertices[corner], next = (corner + 1) % face.vertices.length;
      if (Math.abs(dot(subtract(point, frame.origin), frame.normal)) > tolerance + 1e-10) return false;
      const edge3D = length(subtract(point, face.vertices[next]));
      const edge2D = Math.hypot(projected[index][corner][0] - projected[index][next][0], projected[index][corner][1] - projected[index][next][1]);
      if (Math.abs(edge3D - edge2D) > tolerance + 1e-10) return false;
    }
  }
  const ids = new Set(members.map((face) => face.id));
  const adjacency = new Map(members.map((face) => [face.id, [] as number[]]));
  for (const uses of edges.values()) {
    const internal = uses.filter((use) => ids.has(use.face.id));
    if (internal.length < 2) continue;
    if (!legalObjEdge(uses)) return false;
    const [a, b] = uses;
    if (seams.has(spatialEdgeKey(a.face.vertices[a.corner], a.face.vertices[(a.corner + 1) % a.face.vertices.length]))) return false;
    adjacency.get(a.face.id)!.push(b.face.id);
    adjacency.get(b.face.id)!.push(a.face.id);
  }
  const visited = new Set([members[0].id]);
  const queue = [members[0].id];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    for (const neighbor of adjacency.get(queue[cursor])!) {
      if (!visited.has(neighbor)) { visited.add(neighbor); queue.push(neighbor); }
    }
  }
  if (visited.size !== members.length) return false;
  for (let i = 0; i < projected.length; i++) {
    for (let j = 0; j < i; j++) {
      if (polygonsOverlap2D(projected[i], projected[j], 1e-12)) return false;
    }
  }
  return true;
}

export function prepareObjPatchFaces(faces: FaceData[], seams: ReadonlySet<string> = new Set()): FaceData[] {
  const candidates = new Map<string, number[]>();
  let nextId = 1;
  faces.forEach((face, index) => {
    if (face.objSourceFaceId === undefined || face.patchId === undefined) return;
    nextId = Math.max(nextId, face.patchId + 1);
    const key = `${face.partId}:${face.patchId}`;
    const group = candidates.get(key);
    if (group) group.push(index);
    else candidates.set(key, [index]);
  });
  if (candidates.size === 0) return faces;

  const edges = collectEdges(faces);
  const faceIndex = new Map(faces.map((face, index) => [face.id, index]));
  const adjacency = new Map(faces.map((_, index) => [index, [] as number[]]));
  for (const uses of edges.values()) {
    if (!legalObjEdge(uses)) continue;
    const a = faceIndex.get(uses[0].face.id)!, b = faceIndex.get(uses[1].face.id)!;
    if (!samePatch(faces[a], faces[b])) continue;
    adjacency.get(a)!.push(b);
    adjacency.get(b)!.push(a);
  }
  const updated = [...faces];
  const usedPatchKeys = new Set<string>();
  for (const indices of candidates.values()) {
    const remaining = new Set(indices);
    while (remaining.size) {
      const start = remaining.values().next().value as number;
      const component = [start];
      remaining.delete(start);
      for (let cursor = 0; cursor < component.length; cursor++) {
        for (const neighbor of adjacency.get(component[cursor])!) {
          if (remaining.delete(neighbor)) component.push(neighbor);
        }
      }
      const members = component.map((index) => faces[index]);
      const kind = canProjectObjPatch(members, faces, new Set(), edges) ? 'planar' : 'curved';
      const clearHidden = kind === 'curved' || (seams.size > 0 && !canProjectObjPatch(members, faces, seams, edges));
      const oldId = faces[start].patchId!;
      const partId = faces[start].partId;
      const patchId = !usedPatchKeys.has(`${partId}:${oldId}`) ? oldId : nextId++;
      usedPatchKeys.add(`${partId}:${patchId}`);
      for (const index of component) {
        updated[index] = {
          ...faces[index], patchId, patchKind: kind,
          normal: normalize(polygonAreaNormal(faces[index].vertices)),
          ...(clearHidden ? { foldLineHidden: faces[index].vertices.map(() => false) } : {}),
        };
      }
    }
  }
  return updated;
}

export function invalidateObjManufacturing(data: ObjManufacturingData | null | undefined, reason: string): ObjManufacturingData | null {
  return data ? { ...data, status: 'invalidated', invalidation_reason: reason } : null;
}
