import { triangulatePolygon3D } from '@/utils/meshTriangulation';

export type RegionVec2 = [number, number];

export interface RegionEmbeddingFace {
  id: number;
  vertices: [number, number, number][];
  points: RegionVec2[];
  corners: number[];
}

export interface RegionEmbeddingResult {
  polygons: Map<number, RegionVec2[]>;
  maxPairErrorMm: number;
  maxRelativeStrain: number;
  maxDisplacementMm: number;
  mode: 'rigid' | 'bounded';
}

type Triangle = [number, number, number];
type PreparedFace = RegionEmbeddingFace & { variables: number[]; triangles: Triangle[]; winding: number };
interface Halfspace { a: number; b: number; nx: number; ny: number; limit: number; dual: number }
interface DistanceBall { a: number; b: number; radius: number; qx: number; qy: number }

const bits = new DataView(new ArrayBuffer(8));
const zero = BigInt(0);

function dyadic(value: number): { mantissa: bigint; exponent: number } {
  bits.setFloat64(0, value);
  const hi = bits.getUint32(0), lo = bits.getUint32(4), exponent = (hi >>> 20) & 2047;
  let mantissa = BigInt(hi & 1048575) * BigInt(4294967296) + BigInt(lo);
  if (exponent) mantissa += BigInt(4503599627370496);
  return { mantissa: hi >>> 31 ? -mantissa : mantissa, exponent: exponent ? exponent - 1075 : -1074 };
}

function orientation(a: RegionVec2, b: RegionVec2, c: RegionVec2): number {
  const left = (b[0] - a[0]) * (c[1] - a[1]);
  const right = (b[1] - a[1]) * (c[0] - a[0]);
  const determinant = left - right;
  if (Math.abs(determinant) > 3.3306690738754716e-16 * (Math.abs(left) + Math.abs(right))) return Math.sign(determinant);
  // Shared hinges need exact contact predicates, not a positive collision tolerance.
  const values = [...a, ...b, ...c].map(dyadic);
  const exponent = Math.min(...values.filter((v) => v.mantissa !== zero).map((v) => v.exponent));
  if (!Number.isFinite(exponent)) return 0;
  const ints = values.map((v) => v.mantissa === zero ? zero : v.mantissa << BigInt(v.exponent - exponent));
  const exact = (ints[2] - ints[0]) * (ints[5] - ints[1]) - (ints[3] - ints[1]) * (ints[4] - ints[0]);
  return exact > zero ? 1 : exact < zero ? -1 : 0;
}

function intersects(a: RegionVec2, b: RegionVec2, c: RegionVec2, d: RegionVec2): boolean {
  const abC = orientation(a, b, c), abD = orientation(a, b, d);
  const cdA = orientation(c, d, a), cdB = orientation(c, d, b);
  const on = (p: RegionVec2, q: RegionVec2, r: RegionVec2) =>
    r[0] >= Math.min(p[0], q[0]) && r[0] <= Math.max(p[0], q[0]) &&
    r[1] >= Math.min(p[1], q[1]) && r[1] <= Math.max(p[1], q[1]);
  return (abC * abD < 0 && cdA * cdB < 0) ||
    (abC === 0 && on(a, b, c)) || (abD === 0 && on(a, b, d)) ||
    (cdA === 0 && on(c, d, a)) || (cdB === 0 && on(c, d, b));
}

function simplePolygon(points: RegionVec2[]): boolean {
  for (let i = 0; i < points.length; i++) {
    const next = (i + 1) % points.length, previous = (i + points.length - 1) % points.length;
    if (points[i][0] === points[next][0] && points[i][1] === points[next][1]) return false;
    if (orientation(points[previous], points[i], points[next]) === 0 &&
      (points[previous][0] - points[i][0]) * (points[next][0] - points[i][0]) +
      (points[previous][1] - points[i][1]) * (points[next][1] - points[i][1]) > 0) return false;
    for (let j = 0; j < i; j++) {
      const jNext = (j + 1) % points.length;
      if (jNext === i || next === j) continue;
      if (intersects(points[i], points[next], points[j], points[jNext])) return false;
    }
  }
  return true;
}

function trianglesOverlap(a: RegionVec2[], b: RegionVec2[], windingA: number, windingB: number): boolean {
  for (const [triangle, other, winding] of [[a, b, windingA], [b, a, windingB]] as const) {
    for (let i = 0; i < 3; i++) {
      if (other.every((p) => orientation(triangle[i], triangle[(i + 1) % 3], p) * winding <= 0)) return false;
    }
  }
  return true;
}

function pointAt(coordinates: Float64Array, index: number): RegionVec2 {
  return [coordinates[2 * index], coordinates[2 * index + 1]];
}

function validate(
  faces: PreparedFace[], coordinates: Float64Array, toleranceMm: number, relativeStrainLimit: number,
  mode: 'rigid' | 'bounded', numericalToleranceMm: number,
): RegionEmbeddingResult | null {
  const polygons = new Map<number, RegionVec2[]>();
  const outputTriangles = new Map<number, Triangle[]>();
  let maxPairErrorMm = 0, maxRelativeStrain = 0, maxDisplacementMm = 0;
  for (const face of faces) {
    const points = face.variables.map((v) => pointAt(coordinates, v));
    if (points.some((p) => !p.every(Number.isFinite)) || !simplePolygon(points)) return null;
    if (face.triangles.some((tri) => orientation(points[tri[0]], points[tri[1]], points[tri[2]]) !== face.winding)) return null;
    const triangles = triangulatePolygon3D(points.map(([x, y]) => [x, y, 0])).map((tri) => tri as Triangle);
    if (!triangles.length || triangles.some((tri) => orientation(points[tri[0]], points[tri[1]], points[tri[2]]) !== face.winding)) return null;
    outputTriangles.set(face.id, triangles);
    for (let a = 0; a < points.length; a++) {
      maxDisplacementMm = Math.max(maxDisplacementMm, Math.hypot(points[a][0] - face.points[a][0], points[a][1] - face.points[a][1]));
      for (let b = 0; b < a; b++) {
        const source = Math.hypot(...face.vertices[a].map((v, k) => v - face.vertices[b][k]));
        if (!(source > 0) || !Number.isFinite(source)) return null;
        const actual = Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]);
        const error = Math.abs(source - actual), strain = source > 0 ? error / source : actual > 0 ? Infinity : 0;
        const original = Math.hypot(face.points[a][0] - face.points[b][0], face.points[a][1] - face.points[b][1]);
        const shapeError = Math.abs(original - actual);
        if (mode === 'rigid' ? error > numericalToleranceMm || shapeError > 1e-11 :
          error > toleranceMm || strain > relativeStrainLimit || shapeError > toleranceMm) return null;
        maxPairErrorMm = Math.max(maxPairErrorMm, error);
        maxRelativeStrain = Math.max(maxRelativeStrain, strain);
      }
    }
    polygons.set(face.id, points);
  }
  for (let a = 0; a < faces.length; a++) {
    const fa = faces[a], pa = polygons.get(fa.id)!;
    for (let b = 0; b < a; b++) {
      const fb = faces[b], pb = polygons.get(fb.id)!;
      for (const ta of outputTriangles.get(fa.id)!) for (const tb of outputTriangles.get(fb.id)!) {
        if (trianglesOverlap(ta.map((k) => pa[k]), tb.map((k) => pb[k]), fa.winding, fb.winding)) return null;
      }
    }
  }
  return { polygons, maxPairErrorMm, maxRelativeStrain, maxDisplacementMm, mode };
}

function polishContacts(
  faces: PreparedFace[], coordinates: Float64Array, low: Float64Array, high: Float64Array,
  toleranceMm: number, relativeStrainLimit: number, numericalToleranceMm: number, clearance: number,
): RegionEmbeddingResult | null {
  const x = new Float64Array(coordinates);
  let projections = 0;
  for (let sweep = 0; sweep < 160; sweep++) {
    let collisions = 0;
    for (let a = 0; a < faces.length; a++) for (let b = 0; b < a; b++) {
      for (const ta of faces[a].triangles) for (const tb of faces[b].triangles) {
        const va = ta.map((k) => faces[a].variables[k]), vb = tb.map((k) => faces[b].variables[k]);
        const pa = va.map((v) => pointAt(x, v)), pb = vb.map((v) => pointAt(x, v));
        if (!trianglesOverlap(pa, pb, faces[a].winding, faces[b].winding)) continue;
        const common = va.filter((v) => vb.includes(v));
        if (common.length >= 2) return null;
        collisions++;
        const axes: RegionVec2[] = [];
        for (const points of [pa, pb]) for (let k = 0; k < 3; k++) {
          const p = points[k], q = points[(k + 1) % 3], length = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (!(length > 0)) return null;
          const nx = -(q[1] - p[1]) / length, ny = (q[0] - p[0]) / length;
          axes.push([nx, ny], [-nx, -ny]);
        }
        if (common.length) {
          const count = axes.length;
          for (let i = 0; i < count; i++) for (let j = 0; j < i; j++) {
            const nx = axes[i][0] + axes[j][0], ny = axes[i][1] + axes[j][1], length = Math.hypot(nx, ny);
            if (length > 1e-8) axes.push([nx / length, ny / length]);
          }
        }
        let bestGap = -Infinity, bestX = 0, bestY = 0;
        const origin = pa[0];
        for (const [nx, ny] of axes) {
          const projection = ([px, py]: RegionVec2) => nx * (px - origin[0]) + ny * (py - origin[1]);
          const gap = Math.min(...pb.map(projection)) - Math.max(...pa.map(projection));
          if (gap > bestGap) { bestGap = gap; bestX = nx; bestY = ny; }
        }
        for (let pass = 0; pass < 6; pass++) for (const u of va) for (const v of vb) {
          if (u === v) continue;
          if (++projections > 200000) return null;
          const ai = 2 * u, bi = 2 * v;
          const violation = bestX * (x[ai] - x[bi]) + bestY * (x[ai + 1] - x[bi + 1]) + clearance;
          if (!(violation > 0)) continue;
          const moveA = !common.includes(u), moveB = !common.includes(v), count = Number(moveA) + Number(moveB);
          if (!count) continue;
          const step = violation / count;
          if (moveA) {
            x[ai] = Math.max(low[ai], Math.min(high[ai], x[ai] - step * bestX));
            x[ai + 1] = Math.max(low[ai + 1], Math.min(high[ai + 1], x[ai + 1] - step * bestY));
          }
          if (moveB) {
            x[bi] = Math.max(low[bi], Math.min(high[bi], x[bi] + step * bestX));
            x[bi + 1] = Math.max(low[bi + 1], Math.min(high[bi + 1], x[bi + 1] + step * bestY));
          }
        }
      }
    }
    if (!collisions) return validate(faces, x, toleranceMm, relativeStrainLimit, 'bounded', numericalToleranceMm);
  }
  return null;
}

export function solveObjRegionEmbedding(
  faces: RegionEmbeddingFace[], toleranceMm: number, relativeStrainLimit: number, numericalToleranceMm = 1e-10,
): RegionEmbeddingResult | null {
  if (!faces.length || !Number.isFinite(toleranceMm) || toleranceMm < 0 ||
    !Number.isFinite(relativeStrainLimit) || relativeStrainLimit < 0 ||
    !Number.isFinite(numericalToleranceMm) || numericalToleranceMm < 0) return null;
  const variableIds = new Map<number, number>(), sums: RegionVec2[] = [], counts: number[] = [];
  const prepared: PreparedFace[] = [];
  const faceIds = new Set<number>();
  let exactSharedPoints = true;
  const firstPoints: RegionVec2[] = [];
  for (const face of faces) {
    if (faceIds.has(face.id) || face.points.length < 3 || face.points.length !== face.vertices.length ||
      face.points.length !== face.corners.length || new Set(face.corners).size !== face.corners.length ||
      face.points.some((p) => p.length !== 2 || !p.every(Number.isFinite)) ||
      face.vertices.some((p) => p.length !== 3 || !p.every(Number.isFinite)) ||
      face.corners.some((c) => !Number.isSafeInteger(c)) || !simplePolygon(face.points)) return null;
    faceIds.add(face.id);
    const triangles = triangulatePolygon3D(face.points.map(([x, y]) => [x, y, 0])).map((tri) => tri as Triangle);
    if (!triangles.length) return null;
    const winding = orientation(...triangles[0].map((k) => face.points[k]) as [RegionVec2, RegionVec2, RegionVec2]);
    if (winding === 0 || triangles.some((tri) => orientation(face.points[tri[0]], face.points[tri[1]], face.points[tri[2]]) !== winding)) return null;
    const variables = face.corners.map((id, corner) => {
      let index = variableIds.get(id);
      const point = face.points[corner];
      if (index === undefined) {
        index = variableIds.size;
        variableIds.set(id, index);
        firstPoints.push([...point]);
        sums.push([0, 0]);
        counts.push(0);
      } else if (point[0] !== firstPoints[index][0] || point[1] !== firstPoints[index][1]) exactSharedPoints = false;
      sums[index][0] += point[0]; sums[index][1] += point[1]; counts[index]++;
      return index;
    });
    prepared.push({ ...face, variables, triangles, winding });
  }
  const initial = new Float64Array(variableIds.size * 2);
  sums.forEach((sum, i) => { initial[2 * i] = sum[0] / counts[i]; initial[2 * i + 1] = sum[1] / counts[i]; });
  if (exactSharedPoints) {
    const rigidCoordinates = new Float64Array(firstPoints.flat());
    const rigid = validate(prepared, rigidCoordinates, toleranceMm, relativeStrainLimit, 'rigid', numericalToleranceMm);
    if (rigid) return rigid;
  } else {
    const rigid = validate(prepared, initial, toleranceMm, relativeStrainLimit, 'rigid', numericalToleranceMm);
    if (rigid && rigid.maxDisplacementMm <= 1e-11) return rigid;
  }
  if (toleranceMm === 0 || relativeStrainLimit === 0) return null;
  const coordinateBudget = toleranceMm / 4;
  const low = new Float64Array(initial.length).fill(-Infinity), high = new Float64Array(initial.length).fill(Infinity);
  for (const face of prepared) face.variables.forEach((v, k) => {
    for (let axis = 0; axis < 2; axis++) {
      low[2 * v + axis] = Math.max(low[2 * v + axis], face.points[k][axis] - coordinateBudget);
      high[2 * v + axis] = Math.min(high[2 * v + axis], face.points[k][axis] + coordinateBudget);
    }
  });
  if (low.some((value, i) => value > high[i])) return null;
  const rows: Halfspace[] = [], balls: DistanceBall[] = [];
  const add = (a: number, b: number, nx: number, ny: number, limit: number) => {
    if (a !== b) rows.push({ a, b, nx, ny, limit, dual: 0 });
  };
  for (const face of prepared) for (let a = 0; a < face.variables.length; a++) for (let b = 0; b < a; b++) {
    const va = face.variables[a], vb = face.variables[b];
    const dx = initial[2 * va] - initial[2 * vb], dy = initial[2 * va + 1] - initial[2 * vb + 1];
    const length = Math.hypot(dx, dy);
    const target = Math.hypot(...face.vertices[a].map((v, k) => v - face.vertices[b][k]));
    if (!(target > 0) || !(length > 0)) return null;
    const lower = Math.max(0, target - toleranceMm, target * (1 - relativeStrainLimit));
    const upper = Math.min(target + toleranceMm, target * (1 + relativeStrainLimit));
    add(va, vb, -dx / length, -dy / length, -lower);
    balls.push({ a: va, b: vb, radius: upper, qx: 0, qy: 0 });
  }
  const extent = Math.max(...initial.map(Math.abs), 1);
  const clearance = Math.min(toleranceMm * 1e-4, Math.max(1e-11, extent * Number.EPSILON * 64));
  let trianglePairs = 0;
  for (let a = 0; a < prepared.length; a++) for (let b = 0; b < a; b++) {
    for (const ta of prepared[a].triangles) for (const tb of prepared[b].triangles) {
      if (++trianglePairs > 12000) return null;
      const va = ta.map((k) => prepared[a].variables[k]), vb = tb.map((k) => prepared[b].variables[k]);
      const common = va.filter((v) => vb.includes(v));
      if (common.length >= 2) {
        if (common.length !== 2) return null;
        const p = pointAt(initial, common[0]), q = pointAt(initial, common[1]);
        const ca = pointAt(initial, va.find((v) => !common.includes(v))!);
        const cb = pointAt(initial, vb.find((v) => !common.includes(v))!);
        if (orientation(p, q, ca) * orientation(p, q, cb) >= 0) return null;
        continue;
      }
      let bestGap = -Infinity, bestX = 0, bestY = 0;
      for (const vertices of [va, vb]) for (let k = 0; k < 3; k++) {
        const p = pointAt(initial, vertices[k]), q = pointAt(initial, vertices[(k + 1) % 3]);
        const dx = q[0] - p[0], dy = q[1] - p[1], length = Math.hypot(dx, dy);
        if (!(length > 0)) return null;
        for (const sign of [-1, 1]) {
          const nx = -dy / length * sign, ny = dx / length * sign;
          const projection = (v: number) => nx * (initial[2 * v] - p[0]) + ny * (initial[2 * v + 1] - p[1]);
          const gap = Math.min(...vb.map(projection)) - Math.max(...va.map(projection));
          if (gap > bestGap) { bestGap = gap; bestX = nx; bestY = ny; }
        }
      }
      if (bestGap < -4 * coordinateBudget) return null;
      if (bestGap > 4 * coordinateBudget + clearance) continue;
      for (const u of va) for (const v of vb) add(u, v, bestX, bestY, common.length ? 0 : -clearance);
      if (rows.length > 60000) return null;
    }
  }
  const x = new Float64Array(initial);
  const boxLow = new Float64Array(x.length), boxHigh = new Float64Array(x.length);
  const maxSweeps = Math.min(6000, Math.floor(24000000 / Math.max(1, rows.length + balls.length + x.length)));
  for (let iteration = 0; iteration < maxSweeps; iteration++) {
    let maxStep = 0;
    for (const row of rows) {
      const ai = 2 * row.a, bi = 2 * row.b;
      const violation = row.nx * (x[ai] - x[bi]) + row.ny * (x[ai + 1] - x[bi + 1]) - row.limit;
      const next = Math.max(0, row.dual + violation / 2), delta = next - row.dual;
      row.dual = next;
      x[ai] -= delta * row.nx; x[ai + 1] -= delta * row.ny;
      x[bi] += delta * row.nx; x[bi + 1] += delta * row.ny;
      maxStep = Math.max(maxStep, Math.abs(delta));
    }
    for (const ball of balls) {
      const ai = 2 * ball.a, bi = 2 * ball.b;
      x[ai] += ball.qx; x[ai + 1] += ball.qy; x[bi] -= ball.qx; x[bi + 1] -= ball.qy;
      const dx = x[ai] - x[bi], dy = x[ai + 1] - x[bi + 1], length = Math.hypot(dx, dy);
      const factor = length > ball.radius ? (length - ball.radius) / (2 * length) : 0;
      const qx = dx * factor, qy = dy * factor;
      x[ai] -= qx; x[ai + 1] -= qy; x[bi] += qx; x[bi + 1] += qy;
      maxStep = Math.max(maxStep, Math.hypot(qx - ball.qx, qy - ball.qy));
      ball.qx = qx; ball.qy = qy;
    }
    for (let k = 0; k < x.length; k++) {
      const before = x[k];
      const yLow = x[k] + boxLow[k]; x[k] = Math.max(low[k], yLow); boxLow[k] = yLow - x[k];
      const yHigh = x[k] + boxHigh[k]; x[k] = Math.min(high[k], yHigh); boxHigh[k] = yHigh - x[k];
      maxStep = Math.max(maxStep, Math.abs(x[k] - before));
    }
    if (iteration % 20 === 19 || maxStep < 1e-13) {
      let violation = 0;
      for (const row of rows) violation = Math.max(violation,
        row.nx * (x[2 * row.a] - x[2 * row.b]) + row.ny * (x[2 * row.a + 1] - x[2 * row.b + 1]) - row.limit);
      if (violation < clearance / 4) {
        const result = validate(prepared, x, toleranceMm, relativeStrainLimit, 'bounded', numericalToleranceMm);
        if (result) return result;
      }
      if (maxStep < 1e-14) break;
    }
  }
  return polishContacts(prepared, x, low, high, toleranceMm, relativeStrainLimit, numericalToleranceMm, clearance);
}
