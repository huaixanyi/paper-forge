export interface MeshTopologyPreprocessingReport {
  schema_version: 1;
  policy: 'exact_boundary_edges';
  changed: boolean;
  vertex_count: number;
  face_count: number;
  merged_vertex_count: number;
  candidate_edge_pairs: number;
  repaired_edge_pairs: number;
  rejected_edge_pairs: number;
  boundary_edges_before: number;
  boundary_edges_after: number;
  rejected_reasons: Record<string, number>;
}

type EdgeUse = [face: number, corner: number, from: number, to: number];
type Candidate = [EdgeUse, EdgeUse];
type Scope = number | string;

class DisjointSet {
  private parents = new Map<number, number>();

  constructor(values: Iterable<number>) {
    for (const value of values) this.parents.set(value, value);
  }

  root(value: number): number {
    let parent = this.parents.get(value)!;
    while (parent !== this.parents.get(parent)) {
      this.parents.set(parent, this.parents.get(this.parents.get(parent)!)!);
      parent = this.parents.get(parent)!;
    }
    this.parents.set(value, parent);
    return parent;
  }

  join(a: number, b: number) {
    a = this.root(a);
    b = this.root(b);
    if (a !== b) this.parents.set(Math.max(a, b), Math.min(a, b));
  }
}

const edgeKey = (a: number, b: number) => a <= b ? `${a}:${b}` : `${b}:${a}`;
const reversed = (a: EdgeUse, b: EdgeUse) => a[2] === b[3] && a[3] === b[2];
const sameUses = (a: EdgeUse[], b: EdgeUse[]) => {
  const keys = new Set(a.map((use) => `${use[0]}:${use[1]}`));
  return keys.size === new Set(b.map((use) => `${use[0]}:${use[1]}`)).size &&
    b.every((use) => keys.has(`${use[0]}:${use[1]}`));
};

function degenerate(points: number[][]): boolean {
  if (points.length < 3 || new Set(points.map((point) => JSON.stringify(point))).size !== points.length) return true;
  let scale = 0;
  for (const point of points) for (const value of point) scale = Math.max(scale, Math.abs(value));
  if (!scale) return true;
  const normalized = points.map((point) => point.map((value) => value / scale));
  const origin = normalized[0];
  const local = normalized.map((point) => point.map((value, axis) => value - origin[axis]));
  scale = 0;
  for (const point of local) for (const value of point) scale = Math.max(scale, Math.abs(value));
  if (!scale) return true;
  const vertices = local.map((point) => point.map((value) => value / scale));
  const normal = [0, 0, 0];
  vertices.forEach((a, index) => {
    const b = vertices[(index + 1) % vertices.length];
    normal[0] += a[1] * b[2] - a[2] * b[1];
    normal[1] += a[2] * b[0] - a[0] * b[2];
    normal[2] += a[0] * b[1] - a[1] * b[0];
  });
  return !normal.some(Boolean);
}

function validateBatch(
  batch: number[], candidates: Candidate[], faces: number[][],
  edges: Map<string, EdgeUse[]>, vertexFaces: Map<number, Set<number>>,
  vertexScopes: Map<number, Set<Scope>>
): { mapping?: Map<number, number>; reason?: string } {
  const vertices = new Set<number>();
  for (const index of batch) for (const use of candidates[index]) {
    vertices.add(use[2]);
    vertices.add(use[3]);
  }
  const sets = new DisjointSet(vertices);
  for (const index of batch) {
    const [a, b] = candidates[index];
    sets.join(a[2], b[3]);
    sets.join(a[3], b[2]);
  }
  const groups = new Map<number, number[]>();
  for (const vertex of Array.from(vertices).sort((a, b) => a - b)) {
    const root = sets.root(vertex);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(vertex);
  }
  const merged = new Map(Array.from(groups).filter(([, members]) => members.length > 1));
  for (const members of merged.values()) {
    const domains = new Set<Scope>();
    for (const vertex of members) for (const scope of vertexScopes.get(vertex)!) domains.add(scope);
    if (domains.size !== 1) return { reason: 'scope_boundary' };
  }
  const affected = new Set<number>();
  for (const vertex of vertices) for (const fid of vertexFaces.get(vertex)!) affected.add(fid);
  const localEdges = new Map<string, EdgeUse[]>();
  const mapVertex = (vertex: number) => vertices.has(vertex) ? sets.root(vertex) : vertex;
  for (const fid of Array.from(affected).sort((a, b) => a - b)) {
    const face = faces[fid];
    const mapped = face.map(mapVertex);
    if (new Set(mapped).size !== mapped.length && new Set(face).size === face.length) return { reason: 'degenerate_face' };
    mapped.forEach((u, corner) => {
      const v = mapped[(corner + 1) % mapped.length];
      const key = edgeKey(u, v);
      if (!localEdges.has(key)) localEdges.set(key, []);
      localEdges.get(key)!.push([fid, corner, u, v]);
    });
  }
  for (const [key, uses] of localEdges) {
    uses.push(...(edges.get(key) || []).filter((use) => !affected.has(use[0])));
  }
  const oldKeys = new Set<string>();
  for (const fid of affected) faces[fid].forEach((u, corner, face) => oldKeys.add(edgeKey(u, face[(corner + 1) % face.length])));
  const orderedKeys = Array.from(oldKeys).sort((a, b) => {
    const aa = a.split(':').map(Number), bb = b.split(':').map(Number);
    return aa[0] - bb[0] || aa[1] - bb[1];
  });
  for (const key of orderedKeys) {
    const oldUses = edges.get(key)!;
    if (oldUses.length < 2) continue;
    const [u, v] = key.split(':').map(Number);
    if (!sameUses(oldUses, localEdges.get(edgeKey(mapVertex(u), mapVertex(v))) || [])) return { reason: 'existing_edge_changed' };
  }
  const vertexEdges = new Map<number, EdgeUse[][]>();
  for (const [key, uses] of localEdges) {
    const unchanged = sameUses(uses, edges.get(key) || []);
    if (uses.length > 2 && !unchanged) return { reason: 'nonmanifold_edge' };
    if (uses.length === 2 && !reversed(uses[0], uses[1]) && !unchanged) return { reason: 'winding_conflict' };
    for (const vertex of key.split(':').map(Number)) if (merged.has(vertex)) {
      if (!vertexEdges.has(vertex)) vertexEdges.set(vertex, []);
      vertexEdges.get(vertex)!.push(uses);
    }
  }
  for (const [root, members] of merged) {
    const incident = new Set<number>();
    for (const member of members) for (const fid of vertexFaces.get(member)!) incident.add(fid);
    const neighbors = new Map(Array.from(incident, (fid) => [fid, new Set<number>()]));
    for (const uses of vertexEdges.get(root) || []) if (uses.length === 2 && reversed(uses[0], uses[1])) {
      const a = uses[0][0], b = uses[1][0];
      neighbors.get(a)!.add(b);
      neighbors.get(b)!.add(a);
    }
    const remaining = new Set(incident);
    const first = remaining.values().next().value!;
    const stack = [first];
    remaining.delete(first);
    while (stack.length) for (const other of neighbors.get(stack.pop()!)!) {
      if (remaining.delete(other)) stack.push(other);
    }
    if (remaining.size) return { reason: 'disconnected_vertex_fan' };
  }
  return { mapping: new Map(Array.from(vertices, (vertex) => [vertex, sets.root(vertex)])) };
}

export function prepareMeshTopology(vertices: number[][], faces: number[][], scopes: Scope[] = faces.map(() => 0)) {
  if (scopes.length !== faces.length) throw new Error('Mesh scopes must match the face count');
  if (vertices.some((point) => point.length !== 3 || point.some((value) => !Number.isFinite(value)))) throw new Error('Mesh vertices must contain three finite coordinates');
  if (scopes.some((scope) => typeof scope !== 'string' && (typeof scope !== 'number' || !Number.isSafeInteger(scope)))) throw new Error('Mesh scopes must be integer or string identities');
  if (faces.some((face) => face.some((vertex) => !Number.isSafeInteger(vertex) || vertex < 0 || vertex >= vertices.length))) throw new Error('Mesh face vertex indices are invalid');
  const vertexMap = vertices.map((_, index) => index);
  const pointKeys = vertices.map((point) => JSON.stringify(point));
  const edges = new Map<string, EdgeUse[]>();
  const spatialEdges = new Map<string, EdgeUse[]>();
  const vertexFaces = new Map<number, Set<number>>();
  const vertexScopes = new Map<number, Set<Scope>>();
  const signatures = new Map<string, number[]>();
  const degenerateFaces = new Set<number>();
  faces.forEach((face, fid) => {
    const coordinates = face.map((vertex) => vertices[vertex]);
    const signature = JSON.stringify([scopes[fid], coordinates.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])]);
    if (!signatures.has(signature)) signatures.set(signature, []);
    signatures.get(signature)!.push(fid);
    if (degenerate(coordinates)) degenerateFaces.add(fid);
    face.forEach((u, corner) => {
      const v = face[(corner + 1) % face.length];
      const use: EdgeUse = [fid, corner, u, v];
      const key = edgeKey(u, v);
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key)!.push(use);
      const spatial = JSON.stringify([scopes[fid], [pointKeys[u], pointKeys[v]].sort()]);
      if (!spatialEdges.has(spatial)) spatialEdges.set(spatial, []);
      spatialEdges.get(spatial)!.push(use);
      if (!vertexFaces.has(u)) vertexFaces.set(u, new Set());
      if (!vertexScopes.has(u)) vertexScopes.set(u, new Set());
      vertexFaces.get(u)!.add(fid);
      vertexScopes.get(u)!.add(scopes[fid]);
    });
  });
  const duplicates = new Set(Array.from(signatures.values()).filter((members) => members.length > 1).flat());
  const boundaryBefore = Array.from(edges.values()).filter((uses) => uses.length === 1).length;
  const rejected: Record<string, number> = {};
  const reject = (reason: string, count: number) => { rejected[reason] = (rejected[reason] || 0) + count; };
  let candidateCount = 0;
  const candidates: Candidate[] = [];
  for (const uses of spatialEdges.values()) {
    const boundary = uses.filter((use) => edges.get(edgeKey(use[2], use[3]))!.length === 1);
    if (boundary.length < 2) continue;
    const count = boundary.length * (boundary.length - 1) / 2;
    candidateCount += count;
    let reason: string | undefined;
    if (uses.length !== 2) reason = 'ambiguous_edge';
    else {
      const [a, b] = uses;
      if (a[0] === b[0]) reason = 'same_face';
      else if (degenerateFaces.has(a[0]) || degenerateFaces.has(b[0])) reason = 'degenerate_face';
      else if (duplicates.has(a[0]) || duplicates.has(b[0])) reason = 'duplicate_face';
      else if (pointKeys[a[2]] === pointKeys[a[3]]) reason = 'zero_length_edge';
      else if (pointKeys[a[2]] !== pointKeys[b[3]] || pointKeys[a[3]] !== pointKeys[b[2]]) reason = 'winding_conflict';
    }
    if (reason) reject(reason, count);
    else candidates.push(uses as Candidate);
  }
  const batches = new DisjointSet(candidates.keys());
  const vertexCandidate = new Map<number, number>();
  candidates.forEach((pair, index) => {
    for (const use of pair) for (const vertex of use.slice(2)) {
      if (vertexCandidate.has(vertex)) batches.join(index, vertexCandidate.get(vertex)!);
      else vertexCandidate.set(vertex, index);
    }
  });
  for (const face of faces) {
    const indices = face.filter((vertex) => vertexCandidate.has(vertex)).map((vertex) => vertexCandidate.get(vertex)!);
    for (const index of indices.slice(1)) batches.join(indices[0], index);
  }
  const grouped = new Map<number, number[]>();
  candidates.forEach((_, index) => {
    const root = batches.root(index);
    if (!grouped.has(root)) grouped.set(root, []);
    grouped.get(root)!.push(index);
  });
  let repaired = 0;
  for (const batch of grouped.values()) {
    const result = validateBatch(batch, candidates, faces, edges, vertexFaces, vertexScopes);
    if (result.reason) reject(result.reason, batch.length);
    else {
      for (const [vertex, root] of result.mapping!) vertexMap[vertex] = root;
      repaired += batch.length;
    }
  }
  const changed = vertexMap.some((root, vertex) => root !== vertex);
  const workingFaces = changed ? faces.map((face) => face.map((vertex) => vertexMap[vertex])) : faces;
  const finalCounts = new Map<string, number>();
  if (changed) for (const face of workingFaces) face.forEach((u, corner) => {
    const key = edgeKey(u, face[(corner + 1) % face.length]);
    finalCounts.set(key, (finalCounts.get(key) || 0) + 1);
  });
  const report: MeshTopologyPreprocessingReport = {
    schema_version: 1, policy: 'exact_boundary_edges', changed,
    vertex_count: vertices.length, face_count: faces.length,
    merged_vertex_count: vertexMap.filter((root, vertex) => root !== vertex).length,
    candidate_edge_pairs: candidateCount, repaired_edge_pairs: repaired,
    rejected_edge_pairs: candidateCount - repaired,
    boundary_edges_before: boundaryBefore,
    boundary_edges_after: changed ? Array.from(finalCounts.values()).filter((count) => count === 1).length : boundaryBefore,
    rejected_reasons: Object.fromEntries(Object.entries(rejected).sort(([a], [b]) => a.localeCompare(b))),
  };
  return { faces: workingFaces, vertexMap, report };
}
