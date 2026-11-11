import { FaceData } from '@/types/model';

export interface AnimatedFaceGeometry {
  faceId: number;
  uv2D: [[number, number], [number, number], [number, number]];
  depth: number;
  isFolding: boolean;
  creaseKind?: 'mountain' | 'valley' | 'flat' | 'cut';
}

export interface AnimatedFlapGeometry {
  edgeId: string;
  points: [number, number][];
  label: string;
  targetIslandId?: number;
}

export interface IslandFoldResult {
  faceMap: Map<number, AnimatedFaceGeometry>;
  flaps: AnimatedFlapGeometry[];
}

/**
 * Computes 2D folding kinematics for SVG paper islands.
 * Instead of swapping the canvas for a 3D Three.js viewport,
 * the 2D SVG island folds along its mountain/valley creases in real time.
 */
export function computeFoldedIsland2D(
  islandFaces: FaceData[],
  islandFlaps: AnimatedFlapGeometry[],
  foldingProgress: number,
  isIslandActive: boolean = true
): IslandFoldResult {
  const faceMap = new Map<number, AnimatedFaceGeometry>();

  // If folding is inactive or near 0, return exact flat 2D coordinates immediately
  if (!isIslandActive || foldingProgress <= 0.001 || islandFaces.length === 0) {
    islandFaces.forEach((f) => {
      faceMap.set(f.id, {
        faceId: f.id,
        uv2D: f.uv2D as any,
        depth: 0,
        isFolding: false,
      });
    });
    return {
      faceMap,
      flaps: islandFlaps,
    };
  }

  const t = Math.max(0, Math.min(1, foldingProgress));

  // 1. Find root face (largest area in 2D) as the static foundation on the paper
  let rootFace = islandFaces[0];
  let maxArea = -1;
  for (const f of islandFaces) {
    const [p0, p1, p2] = f.uv2D;
    const area = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1])) * 0.5;
    if (area > maxArea) {
      maxArea = area;
      rootFace = f;
    }
  }

  // 2. Vertex hashing and 2D edge adjacency
  const vKey = (pt: [number, number]) => `${Math.round(pt[0] * 3)},${Math.round(pt[1] * 3)}`;
  const edgeKey = (pA: [number, number], pB: [number, number]) => {
    const kA = vKey(pA);
    const kB = vKey(pB);
    return kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
  };

  const edgeFaceMap = new Map<
    string,
    { faceId: number; edgeIdx: number; pA: [number, number]; pB: [number, number]; kind: string }[]
  >();

  for (const f of islandFaces) {
    const eTypes = f.edgeTypes || ['cut', 'mountain', 'valley'];
    for (let eIdx = 0; eIdx < 3; eIdx++) {
      const pA = f.uv2D[eIdx];
      const pB = f.uv2D[(eIdx + 1) % 3];
      const ek = edgeKey(pA, pB);
      if (!edgeFaceMap.has(ek)) edgeFaceMap.set(ek, []);
      edgeFaceMap.get(ek)!.push({
        faceId: f.id,
        edgeIdx: eIdx,
        pA,
        pB,
        kind: eTypes[eIdx] || 'mountain',
      });
    }
  }

  // 3. BFS Spanning Tree to determine hierarchy and fold hinge per face
  interface FaceNode {
    faceId: number;
    parentFaceId: number | null;
    creaseEdge: { pA: [number, number]; pB: [number, number]; kind: string } | null;
    depth: number;
  }

  const faceTree = new Map<number, FaceNode>();
  faceTree.set(rootFace.id, {
    faceId: rootFace.id,
    parentFaceId: null,
    creaseEdge: null,
    depth: 0,
  });

  const queue: number[] = [rootFace.id];
  while (queue.length > 0) {
    const curId = queue.shift()!;
    const curFace = islandFaces.find((f) => f.id === curId);
    if (!curFace) continue;
    const curDepth = faceTree.get(curId)!.depth;

    for (let eIdx = 0; eIdx < 3; eIdx++) {
      const pA = curFace.uv2D[eIdx];
      const pB = curFace.uv2D[(eIdx + 1) % 3];
      const ek = edgeKey(pA, pB);
      const uses = edgeFaceMap.get(ek) || [];
      for (const u of uses) {
        if (!faceTree.has(u.faceId)) {
          faceTree.set(u.faceId, {
            faceId: u.faceId,
            parentFaceId: curId,
            creaseEdge: { pA, pB, kind: u.kind },
            depth: curDepth + 1,
          });
          queue.push(u.faceId);
        }
      }
    }
  }

  // 4. Calculate Folded 2D coordinates for each face
  for (const f of islandFaces) {
    const node = faceTree.get(f.id);

    // Foundation root face stays completely flat on paper
    if (!node || !node.creaseEdge || node.depth === 0) {
      faceMap.set(f.id, {
        faceId: f.id,
        uv2D: f.uv2D as any,
        depth: 0,
        isFolding: false,
      });
      continue;
    }

    const { pA, pB, kind } = node.creaseEdge;
    const ex = pB[0] - pA[0];
    const ey = pB[1] - pA[1];
    const eLen = Math.hypot(ex, ey);

    if (eLen < 1e-4) {
      faceMap.set(f.id, {
        faceId: f.id,
        uv2D: f.uv2D as any,
        depth: node.depth,
        isFolding: false,
      });
      continue;
    }

    const ux = ex / eLen;
    const uy = ey / eLen;
    let nx = -uy;
    let ny = ux;

    // Direct normal towards face centroid
    const [p0, p1, p2] = f.uv2D;
    const fcx = (p0[0] + p1[0] + p2[0]) / 3;
    const fcy = (p0[1] + p1[1] + p2[1]) / 3;
    const midX = (pA[0] + pB[0]) / 2;
    const midY = (pA[1] + pB[1]) / 2;
    if ((fcx - midX) * nx + (fcy - midY) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    // Fold angle calculation:
    // First tier side walls fold up to ~85° upright.
    // Higher depth tiers fold up to 135° to close box lids / tuck over.
    const maxFoldAngle = Math.min(Math.PI * 0.75, (Math.PI * 0.48) * (1 + (node.depth - 1) * 0.35));
    const foldAngle = maxFoldAngle * t;

    const cosVal = Math.cos(foldAngle);
    const sinVal = Math.sin(foldAngle);

    // 2.5D axonometric papercraft depth projection vector
    const isValley = kind === 'valley';
    const elevSign = isValley ? -1 : 1;
    const isoTiltX = 0.12 * elevSign;
    const isoTiltY = -0.32 * elevSign;

    const transformedPts = f.uv2D.map(([vx, vy]) => {
      const vdx = vx - pA[0];
      const vdy = vy - pA[1];
      const along = vdx * ux + vdy * uy;
      const perp = vdx * nx + vdy * ny;

      // Points lying along the crease hinge stay 100% attached!
      if (Math.abs(perp) < 1.0) {
        return [
          Math.round((pA[0] + along * ux) * 100) / 100,
          Math.round((pA[1] + along * uy) * 100) / 100,
        ] as [number, number];
      }

      const newPerp = perp * cosVal;
      const elevation = Math.abs(perp) * sinVal;

      const rx = pA[0] + along * ux + newPerp * nx + elevation * isoTiltX;
      const ry = pA[1] + along * uy + newPerp * ny + elevation * isoTiltY;

      return [
        Math.round(rx * 100) / 100,
        Math.round(ry * 100) / 100,
      ] as [number, number];
    }) as [[number, number], [number, number], [number, number]];

    faceMap.set(f.id, {
      faceId: f.id,
      uv2D: transformedPts,
      depth: node.depth,
      creaseKind: kind as any,
      isFolding: true,
    });
  }

  // 5. Flaps tucking under the seams during folding
  const animatedFlaps: AnimatedFlapGeometry[] = islandFlaps.map((flap) => {
    if (flap.points.length < 4) return flap;
    const [p0, p1, p2, p3] = flap.points;
    const tuckFactor = Math.pow(Math.max(0, 1 - t), 1.4);

    return {
      ...flap,
      points: [
        p0,
        [
          Math.round((p0[0] + (p1[0] - p0[0]) * tuckFactor) * 100) / 100,
          Math.round((p0[1] + (p1[1] - p0[1]) * tuckFactor) * 100) / 100,
        ],
        [
          Math.round((p3[0] + (p2[0] - p3[0]) * tuckFactor) * 100) / 100,
          Math.round((p3[1] + (p2[1] - p3[1]) * tuckFactor) * 100) / 100,
        ],
        p3,
      ],
    };
  });

  return {
    faceMap,
    flaps: animatedFlaps,
  };
}
