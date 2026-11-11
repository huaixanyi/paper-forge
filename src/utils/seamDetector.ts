import { FaceData, PartInfo } from '@/types/model';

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

export function makeEdgeKey(a: string | number, b: string | number): string {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? `${sa}|${sb}` : `${sb}|${sa}`;
}

export interface DetectedSeamsResult {
  spineEdgeKeys: Set<string>;
  bellyEdgeKeys: Set<string>;
  bodyPartId: string;
  spineFaceIds: number[];
  bellyFaceIds: number[];
  spineSegments: [Vec3, Vec3][];
  bellySegments: [Vec3, Vec3][];
}

/**
 * Automatically detects the dorsal Spine Seam (背部脊椎剖缝) and ventral Belly Seam (腹底剖缝)
 * on tubular body/torso parts (e.g. animal trunk or human torso).
 * Slicing along the spine/belly unrolls the hollow cylinder into flat, clean, symmetrical panels.
 */
export function detectSpineAndBellySeams(
  faces: FaceData[],
  parts: PartInfo[],
  targetPartId?: string
): DetectedSeamsResult {
  const spineEdgeKeys = new Set<string>();
  const bellyEdgeKeys = new Set<string>();
  const spineFaceIds: number[] = [];
  const bellyFaceIds: number[] = [];
  const spineSegments: [Vec3, Vec3][] = [];
  const bellySegments: [Vec3, Vec3][] = [];

  if (!faces || faces.length === 0) {
    return {
      spineEdgeKeys,
      bellyEdgeKeys,
      bodyPartId: '',
      spineFaceIds,
      bellyFaceIds,
      spineSegments,
      bellySegments,
    };
  }

  // 1. Identify the target body part (main body or largest part)
  let bodyPart = parts.find((p) => p.isMainBody);
  if (!bodyPart && targetPartId) {
    bodyPart = parts.find((p) => p.id === targetPartId);
  }
  if (!bodyPart && parts.length > 0) {
    bodyPart = [...parts].sort((a, b) => b.faceCount - a.faceCount)[0];
  }
  const resolvedPartId = bodyPart?.id || parts[0]?.id || '';

  const bodyFaces = faces.filter((f) => f.partId === resolvedPartId);
  if (bodyFaces.length < 6) {
    return {
      spineEdgeKeys,
      bellyEdgeKeys,
      bodyPartId: resolvedPartId,
      spineFaceIds,
      bellyFaceIds,
      spineSegments,
      bellySegments,
    };
  }

  // 2. Compute bounding box and spatial centroid of the body part
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const f of bodyFaces) {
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

  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;

  // Determine principal orientation:
  // Usually body length is Z (or X if oriented sideways)
  const isZLengthwise = spanZ >= spanX;
  const lateralSpan = isZLengthwise ? spanX : spanZ;

  // 3. Build vertex coordinates map and edge adjacency
  const quant = 1e4;
  const vKey = (p: Vec3) =>
    `${Math.round(p[0] * quant)}_${Math.round(p[1] * quant)}_${Math.round(p[2] * quant)}`;

  interface EdgeCandidate {
    key: string;
    v0: Vec3;
    v1: Vec3;
    mid: Vec3;
    length: number;
    dir: Vec3;
    faceA: number;
    faceB: number;
    lateralDist: number;
    maxLat: number;
    height: number;
    z0: number;
    z1: number;
    score?: number;
  }

  const edgeMap = new Map<string, { fIdx: number; corner: number; v0: Vec3; v1: Vec3 }[]>();

  for (let fIdx = 0; fIdx < bodyFaces.length; fIdx++) {
    const f = bodyFaces[fIdx];
    const ks = f.vertices.map(vKey);
    const numV = ks.length;
    for (let k = 0; k < numV; k++) {
      const ek = makeEdgeKey(ks[k], ks[(k + 1) % numV]);
      const list = edgeMap.get(ek) ?? [];
      list.push({
        fIdx,
        corner: k,
        v0: f.vertices[k],
        v1: f.vertices[(k + 1) % numV],
      });
      edgeMap.set(ek, list);
    }
  }

  const spineCandidates: EdgeCandidate[] = [];
  const bellyCandidates: EdgeCandidate[] = [];
  const torsoInternalCountPerFace = new Map<number, number>();

  edgeMap.forEach((uses, ek) => {
    // Only internal manifold edges within this part can be slit
    if (uses.length !== 2) return;
    torsoInternalCountPerFace.set(uses[0].fIdx, (torsoInternalCountPerFace.get(uses[0].fIdx) || 0) + 1);
    torsoInternalCountPerFace.set(uses[1].fIdx, (torsoInternalCountPerFace.get(uses[1].fIdx) || 0) + 1);
    const { v0, v1 } = uses[0];
    const diff = sub3(v1, v0);
    const length = len3(diff);
    if (length < 1e-6) return;
    const dir: Vec3 = [diff[0] / length, diff[1] / length, diff[2] / length];
    const mid: Vec3 = [(v0[0] + v1[0]) * 0.5, (v0[1] + v1[1]) * 0.5, (v0[2] + v1[2]) * 0.5];

    const latDist = isZLengthwise ? Math.abs(mid[0] - centerX) : Math.abs(mid[2] - centerZ);
    const maxLat = isZLengthwise
      ? Math.max(Math.abs(v0[0] - centerX), Math.abs(v1[0] - centerX))
      : Math.max(Math.abs(v0[2] - centerZ), Math.abs(v1[2] - centerZ));
    const height = mid[1];

    // Check if edge is roughly aligned with the longitudinal axis
    const longitudinalAlign = isZLengthwise ? Math.abs(dir[2]) : Math.abs(dir[0]);
    if (longitudinalAlign < 0.28) return; // Disallow purely circumferential rings

    // Disallow diagonal edges straying far from symmetry midline
    if (maxLat > lateralSpan * 0.22) return;

    const z0 = isZLengthwise ? Math.min(v0[2], v1[2]) : Math.min(v0[0], v1[0]);
    const z1 = isZLengthwise ? Math.max(v0[2], v1[2]) : Math.max(v0[0], v1[0]);

    const cand: EdgeCandidate = {
      key: ek,
      v0,
      v1,
      mid,
      length,
      dir,
      faceA: uses[0].fIdx,
      faceB: uses[1].fIdx,
      lateralDist: latDist,
      maxLat,
      height,
      z0,
      z1,
    };

    // Spine: upper half (Y >= centerY)
    if (height >= centerY) {
      spineCandidates.push(cand);
    }
    // Belly: lower half (Y <= centerY)
    if (height <= centerY) {
      bellyCandidates.push(cand);
    }
  });

  const spanLong = isZLengthwise ? spanZ : spanX;
  const minLong = isZLengthwise ? minZ : minX;
  const maxLong = isZLengthwise ? maxZ : maxX;
  const gridSpan = Math.max(maxLong - minLong, 1e-4);
  const gridCount = 32;

  // 1. Spine edge selection (Ridge following with strict Anti-Isolation constraint)
  spineCandidates.forEach((c) => {
    const normH = (c.height - centerY) / spanY;
    const normLat = c.maxLat / (lateralSpan * 0.22);
    c.score = normH * 1.5 - normLat * 6.0 + (c.length / spanLong) * 2.0;
  });
  spineCandidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  const spineFaceCutCounts = new Map<number, number>();
  const spineCoveredBins = new Set<number>();

  for (const c of spineCandidates) {
    const countA = spineFaceCutCounts.get(c.faceA) || 0;
    const countB = spineFaceCutCounts.get(c.faceB) || 0;
    // Strict Anti-Isolation: Never cut multiple edges of the same triangle, and never cut the sole internal edge!
    if (countA >= 1 || countB >= 1) continue;
    if ((torsoInternalCountPerFace.get(c.faceA) || 0) <= 1 || (torsoInternalCountPerFace.get(c.faceB) || 0) <= 1) continue;

    const bStart = Math.max(0, Math.min(gridCount - 1, Math.floor(((c.z0 - minLong) / gridSpan) * gridCount)));
    const bEnd = Math.max(0, Math.min(gridCount - 1, Math.floor(((c.z1 - minLong) / gridSpan) * gridCount)));

    let newBins = 0;
    for (let b = bStart; b <= bEnd; b++) {
      if (!spineCoveredBins.has(b)) newBins++;
    }

    if (newBins > 0 || spineCoveredBins.size === 0) {
      spineEdgeKeys.add(c.key);
      spineFaceIds.push(bodyFaces[c.faceA].id, bodyFaces[c.faceB].id);
      spineSegments.push([c.v0, c.v1]);
      spineFaceCutCounts.set(c.faceA, countA + 1);
      spineFaceCutCounts.set(c.faceB, countB + 1);
      for (let b = bStart; b <= bEnd; b++) spineCoveredBins.add(b);
    }
  }

  // 2. Belly edge selection (Groove following with strict Anti-Isolation constraint)
  bellyCandidates.forEach((c) => {
    const normH = (centerY - c.height) / spanY;
    const normLat = c.maxLat / (lateralSpan * 0.22);
    c.score = normH * 1.5 - normLat * 6.0 + (c.length / spanLong) * 2.0;
  });
  bellyCandidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  const bellyFaceCutCounts = new Map<number, number>();
  const bellyCoveredBins = new Set<number>();

  for (const c of bellyCandidates) {
    const countA = bellyFaceCutCounts.get(c.faceA) || 0;
    const countB = bellyFaceCutCounts.get(c.faceB) || 0;
    // Strict Anti-Isolation: Never cut multiple edges of the same triangle, and never cut the sole internal edge!
    if (countA >= 1 || countB >= 1) continue;
    if ((torsoInternalCountPerFace.get(c.faceA) || 0) <= 1 || (torsoInternalCountPerFace.get(c.faceB) || 0) <= 1) continue;

    const bStart = Math.max(0, Math.min(gridCount - 1, Math.floor(((c.z0 - minLong) / gridSpan) * gridCount)));
    const bEnd = Math.max(0, Math.min(gridCount - 1, Math.floor(((c.z1 - minLong) / gridSpan) * gridCount)));

    let newBins = 0;
    for (let b = bStart; b <= bEnd; b++) {
      if (!bellyCoveredBins.has(b)) newBins++;
    }

    if (newBins > 0 || bellyCoveredBins.size === 0) {
      bellyEdgeKeys.add(c.key);
      bellyFaceIds.push(bodyFaces[c.faceA].id, bodyFaces[c.faceB].id);
      bellySegments.push([c.v0, c.v1]);
      bellyFaceCutCounts.set(c.faceA, countA + 1);
      bellyFaceCutCounts.set(c.faceB, countB + 1);
      for (let b = bStart; b <= bEnd; b++) bellyCoveredBins.add(b);
    }
  }

  return {
    spineEdgeKeys,
    bellyEdgeKeys,
    bodyPartId: resolvedPartId,
    spineFaceIds: Array.from(new Set(spineFaceIds)),
    bellyFaceIds: Array.from(new Set(bellyFaceIds)),
    spineSegments,
    bellySegments,
  };
}

export interface PartSeamInfo {
  partId: string;
  partName: string;
  category: 'torso' | 'limb' | 'tail' | 'head' | 'generic';
  seamLabel: string;
  edgeKeys: string[];
  segments: [Vec3, Vec3][];
  faceIds: number[];
}

export interface AllPartsSeamsResult {
  allSeamKeys: Set<string>;
  allSegments: [Vec3, Vec3][];
  partSeams: PartSeamInfo[];
  totalCutEdges: number;
}

/**
 * Automatically recognizes all tubular & symmetric body parts (torso, limbs/legs, tail, head)
 * across the 3D model, and calculates their optimal natural/hidden seam cuts:
 * - Torso: Dorsal spine ridge or ventral belly midline
 * - Limbs: Medial Inseam (内侧隐蔽缝) facing body centerline, hiding glue tabs inside
 * - Tail: Ventral underside shadow line (腹底阴影缝)
 * - Head: Posterior nape / occipital midline (后脑/枕骨中缝)
 */
export function detectAllPartsNaturalSeams(
  faces: FaceData[],
  parts: PartInfo[],
  torsoMode: 'spine' | 'belly' | 'both' = 'spine'
): AllPartsSeamsResult {
  const allSeamKeys = new Set<string>();
  const allSegments: [Vec3, Vec3][] = [];
  const partSeams: PartSeamInfo[] = [];

  if (!faces || faces.length === 0 || !parts || parts.length === 0) {
    return { allSeamKeys, allSegments, partSeams, totalCutEdges: 0 };
  }

  // 1. Compute global model bounding box and center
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

  const gSpanX = Math.max(gMaxX - gMinX, 1e-4);
  const gSpanY = Math.max(gMaxY - gMinY, 1e-4);
  const gSpanZ = Math.max(gMaxZ - gMinZ, 1e-4);
  const gCenterX = (gMinX + gMaxX) * 0.5;
  const gCenterY = (gMinY + gMaxY) * 0.5;
  const gCenterZ = (gMinZ + gMaxZ) * 0.5;

  const quant = 1e4;
  const vKey = (p: Vec3) =>
    `${Math.round(p[0] * quant)}_${Math.round(p[1] * quant)}_${Math.round(p[2] * quant)}`;

  // Find torso part (largest face count or main body)
  let torsoPart = parts.find((p) => p.isMainBody);
  if (!torsoPart && parts.length > 0) {
    torsoPart = [...parts].sort((a, b) => b.faceCount - a.faceCount)[0];
  }

  // 2. Process each part according to anatomical category
  for (const p of parts) {
    const pFaces = faces.filter((f) => f.partId === p.id);
    if (pFaces.length < 6) continue;

    let pMinX = Infinity, pMinY = Infinity, pMinZ = Infinity;
    let pMaxX = -Infinity, pMaxY = -Infinity, pMaxZ = -Infinity;
    for (const f of pFaces) {
      for (const [x, y, z] of f.vertices) {
        if (x < pMinX) pMinX = x;
        if (y < pMinY) pMinY = y;
        if (z < pMinZ) pMinZ = z;
        if (x > pMaxX) pMaxX = x;
        if (y > pMaxY) pMaxY = y;
        if (z > pMaxZ) pMaxZ = z;
      }
    }

    const pCenterX = (pMinX + pMaxX) * 0.5;
    const pCenterY = (pMinY + pMaxY) * 0.5;
    const pCenterZ = (pMinZ + pMaxZ) * 0.5;
    const pSpanY = Math.max(pMaxY - pMinY, 1e-4);

    // Build internal manifold edges for this part
    const edgeMap = new Map<string, { fIdx: number; corner: number; v0: Vec3; v1: Vec3 }[]>();
    for (let fIdx = 0; fIdx < pFaces.length; fIdx++) {
      const f = pFaces[fIdx];
      const ks = f.vertices.map(vKey);
      const numV = ks.length;
      for (let k = 0; k < numV; k++) {
        const ek = makeEdgeKey(ks[k], ks[(k + 1) % numV]);
        const list = edgeMap.get(ek) ?? [];
        list.push({ fIdx, corner: k, v0: f.vertices[k], v1: f.vertices[(k + 1) % numV] });
        edgeMap.set(ek, list);
      }
    }

    const internalEdges: {
      key: string;
      v0: Vec3;
      v1: Vec3;
      mid: Vec3;
      length: number;
      dir: Vec3;
      fA: number;
      fB: number;
    }[] = [];

    const partInternalCountPerFace = new Map<number, number>();
    edgeMap.forEach((uses, ek) => {
      if (uses.length !== 2) return;
      partInternalCountPerFace.set(uses[0].fIdx, (partInternalCountPerFace.get(uses[0].fIdx) || 0) + 1);
      partInternalCountPerFace.set(uses[1].fIdx, (partInternalCountPerFace.get(uses[1].fIdx) || 0) + 1);
      const { v0, v1 } = uses[0];
      const diff = sub3(v1, v0);
      const length = len3(diff);
      if (length < 1e-6) return;
      const dir: Vec3 = [diff[0] / length, diff[1] / length, diff[2] / length];
      const mid: Vec3 = [(v0[0] + v1[0]) * 0.5, (v0[1] + v1[1]) * 0.5, (v0[2] + v1[2]) * 0.5];
      internalEdges.push({ key: ek, v0, v1, mid, length, dir, fA: uses[0].fIdx, fB: uses[1].fIdx });
    });

    if (internalEdges.length === 0) continue;

    // Detect category
    const isTorso = p.id === torsoPart?.id;
    const pName = p.name.toLowerCase();
    const isLimb =
      !isTorso &&
      (pName.includes('肢') ||
        pName.includes('leg') ||
        pName.includes('arm') ||
        (pCenterY < gCenterY && Math.abs(pCenterX - gCenterX) > gSpanX * 0.04));
    const isTail =
      !isTorso &&
      !isLimb &&
      (pName.includes('尾') ||
        pName.includes('tail') ||
        (Math.abs(pCenterZ - gCenterZ) > gSpanZ * 0.25 && pFaces.length < (torsoPart?.faceCount || 100) * 0.3));
    const isHead =
      !isTorso &&
      !isLimb &&
      !isTail &&
      (pName.includes('头') ||
        pName.includes('head') ||
        (pCenterY > gCenterY && Math.abs(pCenterZ - gCenterZ) > gSpanZ * 0.15));

    if (isTorso) {
      // Use detectSpineAndBellySeams for torso
      const tRes = detectSpineAndBellySeams(faces, parts, p.id);
      let selKeys: string[] = [];
      let selSegs: [Vec3, Vec3][] = [];
      let selFaceIds: number[] = [];
      let label = '';

      if (torsoMode === 'spine') {
        selKeys = Array.from(tRes.spineEdgeKeys);
        selSegs = tRes.spineSegments;
        selFaceIds = tRes.spineFaceIds;
        label = '背部正中脊椎缝';
      } else if (torsoMode === 'belly') {
        selKeys = Array.from(tRes.bellyEdgeKeys);
        selSegs = tRes.bellySegments;
        selFaceIds = tRes.bellyFaceIds;
        label = '腹底正中缝';
      } else {
        selKeys = Array.from(new Set([...tRes.spineEdgeKeys, ...tRes.bellyEdgeKeys]));
        selSegs = [...tRes.spineSegments, ...tRes.bellySegments];
        selFaceIds = Array.from(new Set([...tRes.spineFaceIds, ...tRes.bellyFaceIds]));
        label = '脊椎 + 腹底对称双剖';
      }

      selKeys.forEach((k) => allSeamKeys.add(k));
      allSegments.push(...selSegs);
      partSeams.push({
        partId: p.id,
        partName: p.name,
        category: 'torso',
        seamLabel: label,
        edgeKeys: selKeys,
        segments: selSegs,
        faceIds: selFaceIds,
      });
    } else if (isLimb) {
      // Medial Inseam (内侧隐蔽缝)
      // Pick edges aligned vertically (|dir[1]| >= 0.25) and closest to gCenterX (the inner side of the limb)
      const limbCandidates = internalEdges.filter((e) => Math.abs(e.dir[1]) >= 0.25);
      if (limbCandidates.length > 0) {
        // Bin by height Y
        const binCount = Math.max(3, Math.min(8, Math.floor(pFaces.length / 4)));
        const binSize = pSpanY / binCount;
        const bins: typeof internalEdges[] = Array.from({ length: binCount }, () => []);

        limbCandidates.forEach((e) => {
          const bIdx = Math.max(0, Math.min(binCount - 1, Math.floor((e.mid[1] - pMinY) / binSize)));
          bins[bIdx].push(e);
        });

        const limbKeys: string[] = [];
        const limbSegs: [Vec3, Vec3][] = [];
        const limbFaceIds: number[] = [];
        const limbFaceCuts = new Map<number, number>();

        bins.forEach((bin) => {
          if (bin.length === 0) return;
          // Sort by distance to global centerline gCenterX (closest to medial inside)
          bin.sort((a, b) => {
            const distA = Math.abs(a.mid[0] - gCenterX);
            const distB = Math.abs(b.mid[0] - gCenterX);
            return distA - distB;
          });
          for (const best of bin) {
            const cA = limbFaceCuts.get(best.fA) || 0;
            const cB = limbFaceCuts.get(best.fB) || 0;
            if (cA >= 1 || cB >= 1) continue;
            if ((partInternalCountPerFace.get(best.fA) || 0) <= 1 || (partInternalCountPerFace.get(best.fB) || 0) <= 1) continue;
            limbKeys.push(best.key);
            limbSegs.push([best.v0, best.v1]);
            limbFaceIds.push(pFaces[best.fA].id, pFaces[best.fB].id);
            limbFaceCuts.set(best.fA, cA + 1);
            limbFaceCuts.set(best.fB, cB + 1);
            break;
          }
        });

        limbKeys.forEach((k) => allSeamKeys.add(k));
        allSegments.push(...limbSegs);
        partSeams.push({
          partId: p.id,
          partName: p.name,
          category: 'limb',
          seamLabel: '肢体内侧隐蔽缝 (Inseam)',
          edgeKeys: limbKeys,
          segments: limbSegs,
          faceIds: Array.from(new Set(limbFaceIds)),
        });
      }
    } else if (isTail) {
      // Tail underside seam: lowest Y
      const tailCandidates = internalEdges.filter((e) => e.mid[1] <= pCenterY + pSpanY * 0.2);
      if (tailCandidates.length > 0) {
        const binCount = Math.max(3, Math.min(6, Math.floor(pFaces.length / 3)));
        const minZ = pMinZ, maxZ = pMaxZ;
        const spanZ = Math.max(maxZ - minZ, 1e-4);
        const binSize = spanZ / binCount;
        const bins: typeof internalEdges[] = Array.from({ length: binCount }, () => []);

        tailCandidates.forEach((e) => {
          const bIdx = Math.max(0, Math.min(binCount - 1, Math.floor((e.mid[2] - minZ) / binSize)));
          bins[bIdx].push(e);
        });

        const tailKeys: string[] = [];
        const tailSegs: [Vec3, Vec3][] = [];
        const tailFaceIds: number[] = [];
        const tailFaceCuts = new Map<number, number>();

        bins.forEach((bin) => {
          if (bin.length === 0) return;
          // Lowest Y
          bin.sort((a, b) => a.mid[1] - b.mid[1]);
          for (const best of bin) {
            const cA = tailFaceCuts.get(best.fA) || 0;
            const cB = tailFaceCuts.get(best.fB) || 0;
            if (cA >= 1 || cB >= 1) continue;
            if ((partInternalCountPerFace.get(best.fA) || 0) <= 1 || (partInternalCountPerFace.get(best.fB) || 0) <= 1) continue;
            tailKeys.push(best.key);
            tailSegs.push([best.v0, best.v1]);
            tailFaceIds.push(pFaces[best.fA].id, pFaces[best.fB].id);
            tailFaceCuts.set(best.fA, cA + 1);
            tailFaceCuts.set(best.fB, cB + 1);
            break;
          }
        });

        tailKeys.forEach((k) => allSeamKeys.add(k));
        allSegments.push(...tailSegs);
        partSeams.push({
          partId: p.id,
          partName: p.name,
          category: 'tail',
          seamLabel: '尾部腹侧阴影缝',
          edgeKeys: tailKeys,
          segments: tailSegs,
          faceIds: Array.from(new Set(tailFaceIds)),
        });
      }
    } else if (isHead) {
      // Head: nape / posterior midline
      const headCandidates = internalEdges.filter(
        (e) => Math.abs(e.mid[0] - gCenterX) <= gSpanX * 0.2
      );
      if (headCandidates.length > 0) {
        const binCount = Math.max(3, Math.min(6, Math.floor(pFaces.length / 6)));
        const binSize = pSpanY / binCount;
        const bins: typeof internalEdges[] = Array.from({ length: binCount }, () => []);

        headCandidates.forEach((e) => {
          const bIdx = Math.max(0, Math.min(binCount - 1, Math.floor((e.mid[1] - pMinY) / binSize)));
          bins[bIdx].push(e);
        });

        const headKeys: string[] = [];
        const headSegs: [Vec3, Vec3][] = [];
        const headFaceIds: number[] = [];
        const headFaceCuts = new Map<number, number>();

        bins.forEach((bin) => {
          if (bin.length === 0) return;
          // Pick posterior side (towards torso center gCenterZ)
          bin.sort((a, b) => {
            const distZa = Math.abs(a.mid[2] - gCenterZ);
            const distZb = Math.abs(b.mid[2] - gCenterZ);
            return distZa - distZb;
          });
          for (const best of bin) {
            const cA = headFaceCuts.get(best.fA) || 0;
            const cB = headFaceCuts.get(best.fB) || 0;
            if (cA >= 1 || cB >= 1) continue;
            if ((partInternalCountPerFace.get(best.fA) || 0) <= 1 || (partInternalCountPerFace.get(best.fB) || 0) <= 1) continue;
            headKeys.push(best.key);
            headSegs.push([best.v0, best.v1]);
            headFaceIds.push(pFaces[best.fA].id, pFaces[best.fB].id);
            headFaceCuts.set(best.fA, cA + 1);
            headFaceCuts.set(best.fB, cB + 1);
            break;
          }
        });

        headKeys.forEach((k) => allSeamKeys.add(k));
        allSegments.push(...headSegs);
        partSeams.push({
          partId: p.id,
          partName: p.name,
          category: 'head',
          seamLabel: '后脑/枕骨中缝',
          edgeKeys: headKeys,
          segments: headSegs,
          faceIds: Array.from(new Set(headFaceIds)),
        });
      }
    }
  }

  // Double safety net: Never allow all edges of any face to be cut!
  for (const f of faces) {
    const ks = f.vertices.map(vKey);
    const numV = ks.length;
    let allCut = true;
    let firstEdgeKey = '';
    for (let k = 0; k < numV; k++) {
      const ek = makeEdgeKey(ks[k], ks[(k + 1) % numV]);
      if (k === 0) firstEdgeKey = ek;
      if (!allSeamKeys.has(ek)) {
        allCut = false;
        break;
      }
    }
    if (allCut && firstEdgeKey) {
      allSeamKeys.delete(firstEdgeKey);
    }
  }

  return {
    allSeamKeys,
    allSegments,
    partSeams,
    totalCutEdges: allSeamKeys.size,
  };
}

export interface CompactSubIsland {
  id: number;
  faces: Map<number, Vec2[]>;
  bboxes: Map<number, [number, number, number, number]>;
  bbox: [number, number, number, number];
}

function computeIslandAreaAndCentroid(faces: Map<number, Vec2[]>): {
  area: number;
  centroid: Vec2;
} {
  let totalArea = 0;
  let sumX = 0;
  let sumY = 0;
  faces.forEach((pts) => {
    let a = 0, sx = 0, sy = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const cross = pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
      a += cross;
      sx += (pts[i][0] + pts[j][0]) * cross;
      sy += (pts[i][1] + pts[j][1]) * cross;
    }
    const faceArea = Math.abs(a) * 0.5;
    totalArea += faceArea;
    if (Math.abs(a) > 1e-9) {
      sumX += (sx / (3 * a)) * faceArea;
      sumY += (sy / (3 * a)) * faceArea;
    }
  });
  const cx = totalArea > 1e-9 ? sumX / totalArea : 0;
  const cy = totalArea > 1e-9 ? sumY / totalArea : 0;
  return { area: totalArea, centroid: [cx, cy] };
}

/**
 * 方案 1：算法层自动“窄颈切断与紧凑度分裂（Bottleneck Neck Splitting & Compactness Splitting）”
 * Detects narrow corridors, single-face bottlenecks, and sprawling octopus tentacles in an unfolded 2D island.
 * Cuts the narrow bottleneck hinge edge, splitting the awkward sprawling monster into 2+ clean,
 * compact, printable sub-islands, and converts the cut hinge edge into a tabbed seam.
 */
export function splitIslandBottlenecks(
  island: CompactSubIsland,
  foldedKeys: Set<string>,
  edgeUsesMap: Map<string, Array<{ face: number; corner: number }>>,
  lockedKeys?: Set<string>
): CompactSubIsland[] {
  // Trivial sub-islands (fewer than 6 triangles) cannot form meaningful multi-cluster bottlenecks
  if (island.faces.size <= 6) {
    return [island];
  }

  const { area: totalArea } = computeIslandAreaAndCentroid(island.faces);
  const bbox = island.bbox;
  const w = Math.max(bbox[2] - bbox[0], 1e-4);
  const h = Math.max(bbox[3] - bbox[1], 1e-4);
  const maxSpan = Math.max(w, h);
  const minSpan = Math.min(w, h);
  const aspectRatio = maxSpan / minSpan;
  const fillRate = totalArea / (w * h);

  // Sprawling screening: only evaluate islands with expansive footprints or low fill rate
  const isCandidate = aspectRatio > 2.4 || fillRate < 0.40 || island.faces.size > 28;
  if (!isCandidate) {
    return [island];
  }

  // Build dual graph of faces connected by foldedKeys within this island
  const islandFaceSet = new Set(island.faces.keys());
  const adj = new Map<number, Array<{ face: number; key: string }>>();
  islandFaceSet.forEach((f) => adj.set(f, []));

  foldedKeys.forEach((key) => {
    const uses = edgeUsesMap.get(key);
    if (!uses || uses.length !== 2) return;
    const fA = uses[0].face;
    const fB = uses[1].face;
    if (islandFaceSet.has(fA) && islandFaceSet.has(fB)) {
      adj.get(fA)!.push({ face: fB, key });
      adj.get(fB)!.push({ face: fA, key });
    }
  });

  // Evaluate candidate bridge edges to find the best bottleneck cut
  interface CutCandidate {
    key: string;
    fA: number;
    fB: number;
    compA: Set<number>;
    compB: Set<number>;
    bottleneckScore: number;
  }

  let bestCut: CutCandidate | null = null;
  let highestScore = 0;

  for (const key of Array.from(foldedKeys)) {
    if (lockedKeys && lockedKeys.has(key)) continue; // Locked coplanar quad internal diagonal: never cut!
    const uses = edgeUsesMap.get(key);
    if (!uses || uses.length !== 2) continue;
    const fA = uses[0].face;
    const fB = uses[1].face;
    if (!islandFaceSet.has(fA) || !islandFaceSet.has(fB)) continue;

    // Simulate removing edge `key`: find component from fA without traversing `key`
    const visited = new Set<number>();
    const queue = [fA];
    visited.add(fA);

    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const nb of adj.get(cur) ?? []) {
        if (nb.key === key) continue;
        if (!visited.has(nb.face)) {
          visited.add(nb.face);
          queue.push(nb.face);
        }
      }
    }

    // If removing `key` doesn't disconnect fA and fB (cycle in dual graph), skip
    if (visited.has(fB)) continue;

    const compA = visited;
    const compB = new Set<number>();
    islandFaceSet.forEach((f) => {
      if (!compA.has(f)) compB.add(f);
    });

    if (compA.size < 4 || compB.size < 4) continue;

    // Compute sub-island areas and centroids
    const facesA = new Map<number, Vec2[]>();
    const facesB = new Map<number, Vec2[]>();
    compA.forEach((f) => facesA.set(f, island.faces.get(f)!));
    compB.forEach((f) => facesB.set(f, island.faces.get(f)!));

    const statA = computeIslandAreaAndCentroid(facesA);
    const statB = computeIslandAreaAndCentroid(facesB);

    const minorRatio = Math.min(statA.area, statB.area) / Math.max(totalArea, 1e-6);
    if (minorRatio < 0.12) continue; // Must split meaningful clusters

    // Measure Euclidean distance between centroids in 2D
    const distCentroids = Math.hypot(
      statB.centroid[0] - statA.centroid[0],
      statB.centroid[1] - statA.centroid[1]
    );

    // Measure bounding boxes of CompA and CompB to determine their characteristic thickness
    let minAX = Infinity, minAY = Infinity, maxAX = -Infinity, maxAY = -Infinity;
    compA.forEach((f) => {
      const pts = island.faces.get(f)!;
      for (const [x, y] of pts) {
        if (x < minAX) minAX = x; if (y < minAY) minAY = y;
        if (x > maxAX) maxAX = x; if (y > maxAY) maxAY = y;
      }
    });
    let minBX = Infinity, minBY = Infinity, maxBX = -Infinity, maxBY = -Infinity;
    compB.forEach((f) => {
      const pts = island.faces.get(f)!;
      for (const [x, y] of pts) {
        if (x < minBX) minBX = x; if (y < minBY) minBY = y;
        if (x > maxBX) maxBX = x; if (y > maxBY) maxBY = y;
      }
    });

    const thicknessA = Math.min(maxAX - minAX, maxAY - minAY);
    const thicknessB = Math.min(maxBX - minBX, maxBY - minBY);
    const minThickness = Math.min(thicknessA, thicknessB);

    // Measure 2D length of the hinge edge
    const ptsA = island.faces.get(fA)!;
    const cA = uses[0].corner;
    const edgePt0 = ptsA[cA];
    const edgePt1 = ptsA[(cA + 1) % ptsA.length];
    const edgeLen = Math.max(Math.hypot(edgePt1[0] - edgePt0[0], edgePt1[1] - edgePt0[1]), 1e-4);

    // Topological Ribbon / Perimeter Wall Protection (NO MAGIC NUMBERS!):
    // In a papercraft strip, cylinder wall, or polygon box perimeter, every hinge edge
    // spans 100% of the cross-section (constrictionRatio ~ 1.0).
    // A genuine topological bottleneck MUST exhibit a significant constriction relative
    // to the mass on both sides (constrictionRatio < 0.55).
    const constrictionRatio = edgeLen / Math.max(minThickness, 1e-4);
    if (constrictionRatio >= 0.55) {
      continue;
    }

    // Bottleneck leverage: long distance between centers relative to narrow connecting edge
    const neckLeverage = distCentroids / edgeLen;

    // Combined score: true constriction penalty + distance leverage + balanced split ratio
    const score = (1 / Math.max(constrictionRatio, 0.05)) * neckLeverage * (minorRatio + 0.5);

    if (score > highestScore && neckLeverage > 2.5) {
      highestScore = score;
      bestCut = { key, fA, fB, compA, compB, bottleneckScore: score };
    }
  }

  if (!bestCut) {
    return [island];
  }

  // Execute the bottleneck cut: remove edge from foldedKeys
  foldedKeys.delete(bestCut.key);

  const createSub = (comp: Set<number>, newId: number): CompactSubIsland => {
    const fMap = new Map<number, Vec2[]>();
    const bMap = new Map<number, [number, number, number, number]>();
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    comp.forEach((f) => {
      const pts = island.faces.get(f)!;
      const bb = island.bboxes.get(f)!;
      fMap.set(f, pts);
      bMap.set(f, bb);
      if (bb[0] < cMinX) cMinX = bb[0];
      if (bb[1] < cMinY) cMinY = bb[1];
      if (bb[2] > cMaxX) cMaxX = bb[2];
      if (bb[3] > cMaxY) cMaxY = bb[3];
    });
    return {
      id: newId,
      faces: fMap,
      bboxes: bMap,
      bbox: [cMinX, cMinY, cMaxX, cMaxY],
    };
  };

  const subA = createSub(bestCut.compA, island.id);
  const subB = createSub(bestCut.compB, island.id + 100);

  // Recursively check sub-islands in case there's another neck (up to depth limit)
  const resultA = splitIslandBottlenecks(subA, foldedKeys, edgeUsesMap, lockedKeys);
  const resultB = splitIslandBottlenecks(subB, foldedKeys, edgeUsesMap, lockedKeys);

  return [...resultA, ...resultB];
}
