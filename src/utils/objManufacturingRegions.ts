import { FaceData, ObjRegionCertificate, ObjRegionReport } from '@/types/model';
import { OBJ_CANVAS_PX_PER_MM, OBJ_MM_PER_WORLD_UNIT, patchFrame, polygonAreaNormal, topologyEdgeKey } from './objPatches';
import { RegionEmbeddingFace, RegionVec2, solveObjRegionEmbedding } from './objRegionEmbedding';

export const OBJ_REGION_RELATIVE_STRAIN_LIMIT = 0.001;
export const OBJ_REGION_DEFAULT_TOLERANCE_MM = 0.005;
export const OBJ_REGION_MAX_TOLERANCE_MM = 0.05;

export interface ObjRegionGeometry {
  face: FaceData;
  local: RegionVec2[];
}

export interface ObjRegionHinge {
  key: string;
  uses: { faceId: number; corner: number }[];
  angle: number;
  length: number;
}

export interface ObjRegionSeed {
  id: number;
  polygons: Map<number, RegionVec2[]>;
  retainedEdges: Set<string>;
  certificate?: ObjRegionCertificate;
}

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((n, i) => n - b[i]));
const numericalBudget = (face: FaceData) => Math.max(
  1e-8 * Math.max(1, ...face.vertices.map((v, k) => distance(v, face.vertices[(k + 1) % face.vertices.length]))) * OBJ_MM_PER_WORLD_UNIT,
  0.005 / OBJ_CANVAS_PX_PER_MM,
);

function embeddingFaces(geometry: ObjRegionGeometry[], polygons: Map<number, RegionVec2[]>, hinges: ObjRegionHinge[]): RegionEmbeddingFace[] | null {
  const parent: number[] = [];
  const corners = new Map<number, number[]>();
  for (const { face } of geometry) {
    corners.set(face.id, face.vertices.map(() => { const id = parent.length; parent.push(id); return id; }));
  }
  const root = (id: number): number => {
    while (parent[id] !== id) { parent[id] = parent[parent[id]]; id = parent[id]; }
    return id;
  };
  const byId = new Map(geometry.map(({ face }) => [face.id, face]));
  for (const hinge of hinges) {
    if (hinge.uses.length !== 2) return null;
    const [a, b] = hinge.uses;
    const fa = byId.get(a.faceId), fb = byId.get(b.faceId);
    if (!fa || !fb) return null;
    const an = (a.corner + 1) % fa.vertices.length, bn = (b.corner + 1) % fb.vertices.length;
    if (fa.vertexIndices?.[a.corner] !== fb.vertexIndices?.[bn] || fa.vertexIndices?.[an] !== fb.vertexIndices?.[b.corner]) return null;
    const ca = corners.get(fa.id)!, cb = corners.get(fb.id)!;
    parent[root(ca[a.corner])] = root(cb[bn]);
    parent[root(ca[an])] = root(cb[b.corner]);
  }
  return geometry.map(({ face }) => ({
    id: face.id,
    vertices: face.vertices.map((p) => p.map((n) => n * OBJ_MM_PER_WORLD_UNIT) as [number, number, number]),
    points: polygons.get(face.id)!,
    corners: corners.get(face.id)!.map(root),
  }));
}

function shapeMetrics(geometry: ObjRegionGeometry[], polygons: Map<number, RegionVec2[]>) {
  let maxShapeChangeMm = 0, maxPairErrorMm = 0, maxRelativeStrain = 0;
  let numerical = true;
  for (const { face, local } of geometry) {
    const points = polygons.get(face.id)!;
    if (!Array.isArray(points) || points.length !== face.vertices.length || points.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))) return null;
    for (let a = 0; a < points.length; a++) for (let b = 0; b < a; b++) {
      const source = distance(face.vertices[a], face.vertices[b]) * OBJ_MM_PER_WORLD_UNIT;
      const error = Math.abs(source - distance(points[a], points[b]));
      maxPairErrorMm = Math.max(maxPairErrorMm, error);
      maxRelativeStrain = Math.max(maxRelativeStrain, source > 0 ? error / source : error === 0 ? 0 : Infinity);
      maxShapeChangeMm = Math.max(maxShapeChangeMm, Math.abs(distance(local[a], local[b]) - distance(points[a], points[b])));
      if (error > numericalBudget(face)) numerical = false;
    }
  }
  return { maxShapeChangeMm, maxPairErrorMm, maxRelativeStrain, numerical };
}

export function restoreObjRegionCertificate(
  geometry: ObjRegionGeometry[], hinges: ObjRegionHinge[], retainedEdges: Set<string>, certificate: ObjRegionCertificate,
): ObjRegionSeed | null {
  if (certificate.schemaVersion !== 1 || !['rigid', 'bounded'].includes(certificate.mode) ||
    !Number.isFinite(certificate.toleranceMm) || certificate.toleranceMm < 0 || certificate.toleranceMm > OBJ_REGION_MAX_TOLERANCE_MM ||
    certificate.relativeStrainLimit !== OBJ_REGION_RELATIVE_STRAIN_LIMIT || !Array.isArray(certificate.polygons) || !Array.isArray(certificate.retainedEdges)) return null;
  const ids = new Set(geometry.map(({ face }) => face.id));
  if (certificate.polygons.some((polygon) => !polygon || !ids.has(polygon.faceId))) return null;
  const polygons = new Map(certificate.polygons.map(({ faceId, points }) => [faceId, points]));
  if (polygons.size !== geometry.length || certificate.polygons.length !== geometry.length || [...polygons.keys()].some((id) => !ids.has(id)) ||
    certificate.retainedEdges.length !== retainedEdges.size || certificate.retainedEdges.some((key) => !retainedEdges.has(key))) return null;
  const kept = hinges.filter((h) => retainedEdges.has(h.key));
  if (kept.length !== retainedEdges.size) return null;
  const connected = new Set<number>();
  const queue = [geometry[0]?.face.id];
  for (let q = 0; q < queue.length; q++) {
    const id = queue[q];
    if (id === undefined || connected.has(id)) continue;
    connected.add(id);
    for (const hinge of kept) if (hinge.uses.some((use) => use.faceId === id)) queue.push(...hinge.uses.map((use) => use.faceId));
  }
  if (connected.size !== ids.size) return null;
  const metrics = shapeMetrics(geometry, polygons);
  if (!metrics) return null;
  if (certificate.mode === 'rigid' ? !metrics.numerical || metrics.maxShapeChangeMm > 1e-9 :
    metrics.maxPairErrorMm > certificate.toleranceMm || metrics.maxShapeChangeMm > certificate.toleranceMm || metrics.maxRelativeStrain > OBJ_REGION_RELATIVE_STRAIN_LIMIT) return null;
  const inputs = embeddingFaces(geometry, polygons, kept);
  if (!inputs) return null;
  const budget = certificate.mode === 'bounded' ? certificate.toleranceMm : Math.max(...geometry.map(({ face }) => numericalBudget(face)));
  const validated = solveObjRegionEmbedding(inputs, 0, OBJ_REGION_RELATIVE_STRAIN_LIMIT, budget);
  if (!validated || inputs.some((face) => face.points.some((point, k) => distance(point, validated.polygons.get(face.id)![k]) > 1e-11))) return null;
  return { id: Math.min(...ids), polygons, retainedEdges: new Set(retainedEdges), certificate: {
    ...certificate, maxPairErrorMm: metrics.maxPairErrorMm, maxRelativeStrain: metrics.maxRelativeStrain, maxShapeChangeMm: metrics.maxShapeChangeMm,
  } };
}

export function scaleObjRegionCertificate(
  faces: FaceData[], certificate: ObjRegionCertificate, factor: number,
): ObjRegionCertificate | undefined {
  const scaled: ObjRegionCertificate = {
    ...certificate,
    polygons: certificate.polygons.map((polygon) => ({
      ...polygon, points: polygon.points.map(([x, y]) => [x * factor, y * factor]),
    })),
    maxPairErrorMm: certificate.maxPairErrorMm * factor,
    maxShapeChangeMm: certificate.maxShapeChangeMm * factor,
  };
  const retained = new Set(certificate.retainedEdges);
  const hinges = new Map<string, ObjRegionHinge>();
  const geometry = faces.map((face) => {
    const frame = patchFrame([face]);
    face.vertices.forEach((point, corner) => {
      const key = topologyEdgeKey(face, corner);
      if (!retained.has(key)) return;
      let hinge = hinges.get(key);
      if (!hinge) {
        hinge = { key, uses: [], angle: (face.edgeAngles?.[corner] ?? 0) * Math.PI / 180,
          length: distance(point, face.vertices[(corner + 1) % face.vertices.length]) * OBJ_MM_PER_WORLD_UNIT };
        hinges.set(key, hinge);
      }
      hinge.uses.push({ faceId: face.id, corner });
    });
    return { face, local: face.vertices.map((point) => frame.project(point).map((n) => n * OBJ_MM_PER_WORLD_UNIT) as RegionVec2) };
  });
  return restoreObjRegionCertificate(geometry, [...hinges.values()], retained, scaled)?.certificate;
}

export function buildObjRegionSeed(
  geometry: ObjRegionGeometry[], seeds: ObjRegionSeed[], hinges: ObjRegionHinge[], toleranceMm: number,
  requiredEdges: ReadonlySet<string> = new Set(),
): ObjRegionSeed | null {
  if (!seeds.length || !Number.isFinite(toleranceMm) || toleranceMm < 0 || toleranceMm > OBJ_REGION_MAX_TOLERANCE_MM) return null;
  const owner = new Map<number, number>();
  seeds.forEach((seed, index) => seed.polygons.forEach((_, id) => owner.set(id, index)));
  if (owner.size !== geometry.length) return null;
  const tree = seeds.map(() => [] as { neighbor: number; hinge: ObjRegionHinge }[]);
  const parent = seeds.map((_, i) => i);
  const root = (i: number): number => parent[i] === i ? i : (parent[i] = root(parent[i]));
  const retainedEdges = new Set([...seeds.flatMap((s) => [...s.retainedEdges]), ...requiredEdges]);
  const ordered = [...hinges].sort((a, b) => Math.abs(a.angle) - Math.abs(b.angle) || b.length - a.length || a.key.localeCompare(b.key));
  for (const hinge of ordered) {
    const [a, b] = hinge.uses.map((use) => owner.get(use.faceId));
    if (a === undefined || b === undefined || root(a) === root(b)) continue;
    parent[root(a)] = root(b);
    tree[a].push({ neighbor: b, hinge }); tree[b].push({ neighbor: a, hinge });
    retainedEdges.add(hinge.key);
  }
  if (parent.some((_, i) => root(i) !== root(0))) return null;
  const rootIndex = seeds.reduce((best, seed, i) => seed.polygons.size > seeds[best].polygons.size ? i : best, 0);
  const placed = new Set([rootIndex]);
  const polygons = new Map<number, RegionVec2[]>([...seeds[rootIndex].polygons].map(([id, points]) => [id, points.map((p) => [...p] as RegionVec2)]));
  const queue = [rootIndex];
  const byId = new Map(geometry.map(({ face }) => [face.id, face]));
  for (let q = 0; q < queue.length; q++) {
    for (const { neighbor, hinge } of tree[queue[q]]) {
      if (placed.has(neighbor)) continue;
      const a = hinge.uses.find((use) => owner.get(use.faceId) === queue[q])!;
      const b = hinge.uses.find((use) => owner.get(use.faceId) === neighbor)!;
      const ap = polygons.get(a.faceId)!, bp = seeds[neighbor].polygons.get(b.faceId)!;
      const a0 = ap[a.corner], a1 = ap[(a.corner + 1) % ap.length];
      const b0 = bp[(b.corner + 1) % bp.length], b1 = bp[b.corner];
      const theta = Math.atan2(a1[1] - a0[1], a1[0] - a0[0]) - Math.atan2(b1[1] - b0[1], b1[0] - b0[0]);
      const c = Math.cos(theta), s = Math.sin(theta);
      for (const [id, points] of seeds[neighbor].polygons) polygons.set(id, points.map(([x, y]) => [a0[0] + c * (x - b0[0]) - s * (y - b0[1]), a0[1] + s * (x - b0[0]) + c * (y - b0[1])]));
      placed.add(neighbor); queue.push(neighbor);
    }
  }
  for (const hinge of hinges) {
    if (retainedEdges.has(hinge.key)) continue;
    const [a, b] = hinge.uses, ap = polygons.get(a.faceId)!, bp = polygons.get(b.faceId)!;
    if (distance(ap[a.corner], bp[(b.corner + 1) % bp.length]) <= 1e-11 &&
      distance(ap[(a.corner + 1) % ap.length], bp[b.corner]) <= 1e-11) retainedEdges.add(hinge.key);
  }
  const kept = hinges.filter((hinge) => retainedEdges.has(hinge.key));
  if (kept.length !== retainedEdges.size) return null;
  const inputs = embeddingFaces(geometry, polygons, kept);
  if (!inputs) return null;
  const numericalToleranceMm = Math.max(...geometry.map(({ face }) => numericalBudget(face)));
  const strict = solveObjRegionEmbedding(inputs, 0, OBJ_REGION_RELATIVE_STRAIN_LIMIT, numericalToleranceMm);
  const solved = strict ?? (toleranceMm > 0 ? solveObjRegionEmbedding(inputs, toleranceMm, OBJ_REGION_RELATIVE_STRAIN_LIMIT, numericalToleranceMm) : null);
  if (!solved) return null;
  const metrics = shapeMetrics(geometry, solved.polygons);
  if (!metrics) return null;
  const inheritedTolerance = Math.max(0, ...seeds.map((s) => s.certificate?.mode === 'bounded' ? s.certificate.toleranceMm : 0));
  const mode = solved.mode === 'bounded' || seeds.some((s) => s.certificate?.mode === 'bounded') ? 'bounded' : 'rigid';
  const budget = Math.max(toleranceMm, inheritedTolerance);
  if (mode === 'rigid' ? !metrics.numerical || metrics.maxShapeChangeMm > 1e-9 :
    metrics.maxPairErrorMm > budget || metrics.maxShapeChangeMm > budget || metrics.maxRelativeStrain > OBJ_REGION_RELATIVE_STRAIN_LIMIT) return null;
  const certificate: ObjRegionCertificate = {
    schemaVersion: 1, mode, toleranceMm: mode === 'bounded' ? budget : 0,
    relativeStrainLimit: OBJ_REGION_RELATIVE_STRAIN_LIMIT,
    maxPairErrorMm: metrics.maxPairErrorMm, maxRelativeStrain: metrics.maxRelativeStrain, maxShapeChangeMm: metrics.maxShapeChangeMm,
    sourcePatchIds: [...new Set(geometry.map(({ face }) => face.patchId).filter((id): id is number => id !== undefined))].sort((a, b) => a - b),
    polygons: [...solved.polygons].map(([faceId, points]) => ({ faceId, points })), retainedEdges: [...retainedEdges].sort(),
  };
  return { id: Math.min(...byId.keys()), polygons: solved.polygons, retainedEdges, certificate };
}

export function findObjLocalRegions(
  geometry: ObjRegionGeometry[], hinges: ObjRegionHinge[], toleranceMm: number,
): ObjRegionSeed[] {
  const byId = new Map(geometry.map((item) => [item.face.id, item]));
  const neighbors = new Map(geometry.map(({ face }) => [face.id, [] as number[]]));
  for (const hinge of hinges) {
    const [a, b] = hinge.uses;
    neighbors.get(a.faceId)!.push(b.faceId); neighbors.get(b.faceId)!.push(a.faceId);
  }
  const assigned = new Set<number>(), attempted = new Set<string>(), regions: ObjRegionSeed[] = [];
  for (const first of [...geometry].sort((a, b) => a.face.id - b.face.id)) {
    if (assigned.has(first.face.id)) continue;
    const frame = patchFrame([first.face]);
    const fits = ({ face }: ObjRegionGeometry) => {
      const normal = polygonAreaNormal(face.vertices), length = Math.hypot(...normal);
      if (!(length > 0) || normal.reduce((sum, n, axis) => sum + n * frame.normal[axis], 0) / length < Math.cos(Math.PI / 180)) return false;
      const budget = Math.max(numericalBudget(face), toleranceMm);
      return face.vertices.every((point) => Math.abs(point.reduce((sum, n, axis) => sum + (n - frame.origin[axis]) * frame.normal[axis], 0)) * OBJ_MM_PER_WORLD_UNIT <= budget);
    };
    const members: ObjRegionGeometry[] = [], visited = new Set<number>(), queue = [first.face.id];
    for (let q = 0; q < queue.length; q++) {
      const id = queue[q];
      if (visited.has(id) || assigned.has(id)) continue;
      visited.add(id);
      const item = byId.get(id)!;
      // Compare every face to one fixed plane, not a drifting chain of small dihedral angles.
      if (!fits(item)) continue;
      members.push(item);
      queue.push(...neighbors.get(id)!);
    }
    if (members.length < 2) continue;
    members.sort((a, b) => a.face.id - b.face.id);
    const signature = members.map(({ face }) => face.id).join(',');
    if (attempted.has(signature)) continue;
    attempted.add(signature);
    const ids = new Set(members.map(({ face }) => face.id));
    const internal = hinges.filter((hinge) => hinge.uses.every((use) => ids.has(use.faceId)));
    const seeds = members.map(({ face, local }) => ({ id: face.id, polygons: new Map([[face.id, local]]), retainedEdges: new Set<string>() }));
    const region = buildObjRegionSeed(members, seeds, internal, toleranceMm, new Set(internal.map((hinge) => hinge.key)));
    if (!region) continue;
    regions.push(region);
    for (const id of ids) assigned.add(id);
  }
  return regions;
}

export function repairObjLocalRegions(
  geometry: ObjRegionGeometry[], initialSeeds: ObjRegionSeed[], hinges: ObjRegionHinge[], localRegions: ObjRegionSeed[],
  toleranceMm: number, report: ObjRegionReport,
): ObjRegionSeed[] {
  let seeds = [...initialSeeds];
  const byId = new Map(geometry.map((item) => [item.face.id, item]));
  for (const region of localRegions) {
    const owner = new Map(seeds.flatMap((seed) => [...seed.polygons.keys()].map((id) => [id, seed] as const)));
    const members = [...new Set([...region.polygons.keys()].map((id) => owner.get(id)!))];
    const required = new Set([...members.flatMap((seed) => [...seed.retainedEdges]), ...region.retainedEdges]);
    if ([...region.retainedEdges].every((key) => members.some((seed) => seed.retainedEdges.has(key)))) continue;
    const ids = new Set(members.flatMap((seed) => [...seed.polygons.keys()]));
    const wholeGeometry = [...ids].map((id) => byId.get(id)!);
    const kept = hinges.filter((hinge) => required.has(hinge.key));
    report.proposedRegions++;
    let repaired = buildObjRegionSeed(wholeGeometry, members, kept, toleranceMm, required);
    if (!repaired && (region.certificate?.mode !== 'bounded' || region.certificate.toleranceMm <= toleranceMm)) {
      // Reassemble the entire old core; an already separated fragment cannot move within a tiny displacement box.
      const rebuilt = [region, ...wholeGeometry.filter(({ face }) => !region.polygons.has(face.id)).map(({ face, local }) => ({
        id: face.id, polygons: new Map([[face.id, local]]), retainedEdges: new Set<string>(),
      }))];
      repaired = buildObjRegionSeed(wholeGeometry, rebuilt, kept, toleranceMm, required);
    }
    if (!repaired) { report.rejectedRegions++; continue; }
    const replaced = new Set(members);
    seeds = seeds.filter((seed) => !replaced.has(seed)); seeds.push(repaired);
    if (repaired.certificate!.mode === 'bounded') report.boundedRegions++; else report.rigidRegions++;
    report.maxPairErrorMm = Math.max(report.maxPairErrorMm, repaired.certificate!.maxPairErrorMm);
  }
  return seeds;
}

export function absorbObjRegions(
  geometry: ObjRegionGeometry[], initialSeeds: ObjRegionSeed[], hinges: ObjRegionHinge[], toleranceMm: number, report: ObjRegionReport,
  localRegions: ObjRegionSeed[] = [],
): ObjRegionSeed[] {
  let seeds = repairObjLocalRegions(geometry, initialSeeds, hinges, localRegions, toleranceMm, report);
  const cores = [...seeds];
  const byFace = new Map(geometry.map((g) => [g.face.id, g]));
  const owner = new Map<number, ObjRegionSeed>();
  const updateOwners = () => { owner.clear(); seeds.forEach((seed) => seed.polygons.forEach((_, id) => owner.set(id, seed))); };
  updateOwners();
  const neighbors = new Map(seeds.map((seed) => [seed, new Set<ObjRegionSeed>()]));
  for (const h of hinges) {
    const [a, b] = h.uses.map((use) => owner.get(use.faceId)!);
    if (a !== b) { neighbors.get(a)!.add(b); neighbors.get(b)!.add(a); }
  }
  const visited = new Set<ObjRegionSeed>();
  const merge = (members: ObjRegionSeed[]) => {
    const ids = new Set(members.flatMap((seed) => [...seed.polygons.keys()]));
    const localHinges = hinges.filter((h) => h.uses.every((use) => ids.has(use.faceId)));
    report.proposedRegions++;
    const merged = buildObjRegionSeed([...ids].map((id) => byFace.get(id)!), members, localHinges, toleranceMm);
    if (!merged) { report.rejectedRegions++; return false; }
    const replaced = new Set(members);
    seeds = seeds.filter((seed) => !replaced.has(seed)); seeds.push(merged); updateOwners();
    if (merged.certificate!.mode === 'bounded') report.boundedRegions++; else report.rigidRegions++;
    report.maxPairErrorMm = Math.max(report.maxPairErrorMm, merged.certificate!.maxPairErrorMm);
    return true;
  };
  for (const first of cores) {
    if (visited.has(first)) continue;
    const component = [first]; visited.add(first);
    for (let q = 0; q < component.length; q++) for (const neighbor of neighbors.get(component[q])!) {
      if (!visited.has(neighbor)) { visited.add(neighbor); component.push(neighbor); }
    }
    if (component.length < 2 || merge(component)) continue;
    const entered = new Map<ObjRegionSeed, number>(), low = new Map<ObjRegionSeed, number>();
    const bridges: [ObjRegionSeed, ObjRegionSeed][] = [];
    let clock = 0;
    const visit = (a: ObjRegionSeed, parent?: ObjRegionSeed) => {
      entered.set(a, ++clock); low.set(a, clock);
      for (const b of neighbors.get(a)!) {
        if (b === parent) continue;
        if (!entered.has(b)) {
          visit(b, a); low.set(a, Math.min(low.get(a)!, low.get(b)!));
          if (low.get(b)! > entered.get(a)!) bridges.push([a, b]);
        } else low.set(a, Math.min(low.get(a)!, entered.get(b)!));
      }
    };
    visit(first);
    const boundaryCount = component.reduce((sum, seed) => sum + neighbors.get(seed)!.size, 0) / 2;
    report.ambiguousBoundaries += boundaryCount - bridges.length;
    // Failed whole-region proposals do not authorize taking members from another validated island.
    for (const [a, b] of bridges) {
      const currentA = owner.get(a.polygons.keys().next().value!)!, currentB = owner.get(b.polygons.keys().next().value!)!;
      if (currentA !== currentB) merge([currentA, currentB]);
    }
  }
  return seeds;
}
