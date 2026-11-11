import type { FaceData, ObjManufacturingData, ObjManufacturingEdge, ObjUnfoldCutReason } from '@/types/model';
import { samePatch, topologyEdgeKey } from '@/utils/objPatches';

type Vec3 = [number, number, number];

export type ObjInspectionMode = 'off' | 'mesh' | 'structure' | 'patches';

export interface ObjInspectionEdge {
  edge: ObjManufacturingEdge;
  uses: { face: FaceData; corner: number }[];
  vertices: [Vec3, Vec3];
}

export const OBJ_CUT_REASON_LABELS: Record<ObjUnfoldCutReason, string> = {
  boundary: '模型边界',
  manual_seam: '手动切缝',
  topology_barrier: '拓扑屏障',
  cycle_opening: '环路追加开口',
  overlap: '二维重叠避让',
  geometry_mismatch: '局部保长或共边校验失败',
  size_limit: '尺寸限制',
  part_boundary: '部件边界',
  bottleneck_split: '狭窄连接重切',
};

export const OBJ_EDGE_ROLE_LABELS: Record<string, string> = {
  part_boundary: '部件边界',
  manual_seam: '手动切缝',
  topology_barrier: '拓扑屏障',
  structural_boundary: '结构保护边界',
  structure_guide: '结构引导边',
  tessellation: '计算三角化边',
  neutral: '普通原网格边',
};

export function getObjInspectionEdges(faces: FaceData[], data: ObjManufacturingData | null): ObjInspectionEdge[] {
  if (!data || data.status !== 'experimental_pending_network_review') return [];
  const byId = new Map(faces.map((face) => [face.id, face]));
  const result: ObjInspectionEdge[] = [];
  for (const edge of data.edges) {
    const [u, v] = edge.vertex_ids;
    if (u === v) continue;
    const uses: ObjInspectionEdge['uses'] = [];
    for (const id of new Set(edge.face_ids)) {
      const face = byId.get(id + 1);
      if (face?.objSourceFaceId === undefined || !face.vertexIndices || face.vertexIndices.length !== face.vertices.length) continue;
      for (let corner = 0; corner < face.vertexIndices.length; corner++) {
        const a = face.vertexIndices[corner];
        const b = face.vertexIndices[(corner + 1) % face.vertexIndices.length];
        if ((a === u && b === v) || (a === v && b === u)) uses.push({ face, corner });
      }
    }
    if (!uses.length) continue;
    const { face, corner } = uses[0];
    const next = (corner + 1) % face.vertices.length;
    const forward = face.vertexIndices![corner] === u;
    result.push({
      edge,
      uses,
      vertices: [face.vertices[forward ? corner : next], face.vertices[forward ? next : corner]],
    });
  }
  return result;
}

export function objInspectionEdgeVisible(edge: ObjManufacturingEdge, mode: ObjInspectionMode): boolean {
  switch (mode) {
    case 'mesh': return edge.role !== 'tessellation' && edge.status !== 'tessellation_diagonal';
    case 'structure': return edge.role === 'structural_boundary' || edge.role === 'structure_guide';
    case 'patches': return edge.is_partition_boundary;
    default: return false;
  }
}

export function getObjPatchInspection(faces: FaceData[], selectedFaceId: number | null): {
  members: FaceData[];
  islandIds: number[];
  sourceFaceIds: number[];
  cutCounts: Partial<Record<ObjUnfoldCutReason, number>>;
} {
  const selected = selectedFaceId === null ? undefined : faces.find((face) => face.id === selectedFaceId);
  const members = selected?.objSourceFaceId !== undefined && selected.patchId !== undefined
    ? faces.filter((face) => samePatch(selected, face))
    : [];
  const islandIds = [...new Set(members.map((face) => face.islandId))].sort((a, b) => a - b);
  const sourceFaceIds = [...new Set(members.map((face) => face.objSourceFaceId!))].sort((a, b) => a - b);
  const cutCounts: Partial<Record<ObjUnfoldCutReason, number>> = {};
  const counted = new Set<string>();
  for (const face of members) {
    if (!face.vertexIndices) continue;
    for (let corner = 0; corner < face.vertices.length; corner++) {
      const reason = face.unfoldCutReasons?.[corner];
      if (face.edgeTypes?.[corner] !== 'cut' || !reason) continue;
      const key = `${reason}:${topologyEdgeKey(face, corner)}`;
      if (counted.has(key)) continue;
      counted.add(key);
      cutCounts[reason] = (cutCounts[reason] || 0) + 1;
    }
  }
  return { members, islandIds, sourceFaceIds, cutCounts };
}
