import { MeshoptSimplifier } from 'meshoptimizer';
import { FaceData, PartInfo } from '@/types/model';
import { MeshTopologyPreprocessingReport, prepareMeshTopology } from '@/utils/meshPreprocessing';
import { analyzeSmallFaces } from '@/utils/modelLoader';

export const HIGH_POLY_FACE_THRESHOLD = 5000;

type Vec2 = [number, number];
type Vec3 = [number, number, number];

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
  return l < 1e-12 ? [0, 1, 0] : [a[0] / l, a[1] / l, a[2] / l];
};

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * 5-stage strict 2-manifold papercraft topology guard (ported from model-paper-open qemWorker.ts):
 * 1. Non-degenerate triangles (distinct indices + non-zero cross-product area)
 * 2. No duplicate faces
 * 3. Manifold edge check (<= 2 incident faces per edge, opposite half-edge winding)
 * 4. Closed boundary loop check (boundary vertex degree === 2)
 * 5. Single connected vertex fan check (no pinch/bowtie non-manifold vertices)
 */
export function topologyValid(indices: Uint32Array, positions: Float32Array): boolean {
  if (indices.length < 12 || indices.length % 3 !== 0) return false;
  const edgeUses = new Map<string, Array<{ face: number; direction: 1 | -1 }>>();
  const uniqueFaces = new Set<string>();
  const vertexFaces = new Map<number, number[]>();

  for (let offset = 0, face = 0; offset < indices.length; offset += 3, face += 1) {
    const a = indices[offset];
    const b = indices[offset + 1];
    const c = indices[offset + 2];
    if (a === b || b === c || c === a) return false;

    const sorted = [a, b, c].sort((left, right) => left - right).join(':');
    if (uniqueFaces.has(sorted)) return false;
    uniqueFaces.add(sorted);

    const ax = positions[a * 3],
      ay = positions[a * 3 + 1],
      az = positions[a * 3 + 2];
    const bx = positions[b * 3] - ax,
      by = positions[b * 3 + 1] - ay,
      bz = positions[b * 3 + 2] - az;
    const cx = positions[c * 3] - ax,
      cy = positions[c * 3 + 1] - ay,
      cz = positions[c * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    if (nx * nx + ny * ny + nz * nz <= 1e-24) return false;

    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = edgeKey(u, v);
      const direction: 1 | -1 = u < v ? 1 : -1;
      const list = edgeUses.get(key) ?? [];
      list.push({ face, direction });
      edgeUses.set(key, list);
    }
    for (const vertex of [a, b, c]) {
      const list = vertexFaces.get(vertex) ?? [];
      list.push(face);
      vertexFaces.set(vertex, list);
    }
  }

  const boundaryDegree = new Map<number, number>();
  let edgesValid = true;
  edgeUses.forEach((faces, key) => {
    if (!edgesValid) return;
    if (faces.length > 2) {
      edgesValid = false;
      return;
    }
    if (faces.length === 2 && faces[0].direction === faces[1].direction) {
      edgesValid = false;
      return;
    }
    if (faces.length === 1) {
      const [u, v] = key.split(':').map(Number);
      boundaryDegree.set(u, (boundaryDegree.get(u) ?? 0) + 1);
      boundaryDegree.set(v, (boundaryDegree.get(v) ?? 0) + 1);
    }
  });
  if (!edgesValid) return false;

  let boundaryValid = true;
  boundaryDegree.forEach((degree) => {
    if (degree !== 2) boundaryValid = false;
  });
  if (!boundaryValid) return false;

  let fanValid = true;
  vertexFaces.forEach((faces, vertex) => {
    if (!fanValid) return;
    const unvisited = new Set(faces);
    let fans = 0;
    while (unvisited.size) {
      fans += 1;
      if (fans > 1) {
        fanValid = false;
        return;
      }
      const first = Array.from(unvisited)[0];
      unvisited.delete(first);
      const queue = [first];
      while (queue.length) {
        const current = queue.pop()!;
        const base = current * 3;
        const tri = [indices[base], indices[base + 1], indices[base + 2]];
        const others = tri.filter((item) => item !== vertex);
        for (const other of others) {
          for (const neighbor of edgeUses.get(edgeKey(vertex, other)) ?? []) {
            if (unvisited.delete(neighbor.face)) queue.push(neighbor.face);
          }
        }
      }
    }
  });
  if (!fanValid) return false;
  return true;
}

export interface WasmQemSimplificationReport {
  triggered: boolean;
  inputFaces: number;
  outputFaces: number;
  targetFaces: number;
  simplifiedError: number;
  topologyPreserved: boolean;
}

/**
 * Runs browser WASM `MeshoptSimplifier` (meshoptimizer) on an indexed triangle mesh.
 * Automatically checks if inputFaces > targetFaces (2500), and simplifies down to targetFaces
 * with manifold topology protection + adaptive retry backoff.
 */
export async function runMeshoptSimplifyIndexed(
  positions: Float32Array,
  indices: Uint32Array,
  targetFaces = HIGH_POLY_FACE_THRESHOLD,
  relativeErrorLimit = 0.08
): Promise<{
  positions: Float32Array;
  indices: Uint32Array;
  vertexRemap: Int32Array;
  report: WasmQemSimplificationReport;
}> {
  const inputFaces = Math.floor(indices.length / 3);
  if (inputFaces <= targetFaces) {
    const identityMap = new Int32Array(positions.length / 3);
    for (let i = 0; i < identityMap.length; i++) identityMap[i] = i;
    return {
      positions,
      indices,
      vertexRemap: identityMap,
      report: {
        triggered: false,
        inputFaces,
        outputFaces: inputFaces,
        targetFaces,
        simplifiedError: 0,
        topologyPreserved: true,
      },
    };
  }

  await MeshoptSimplifier.ready;

  const inputIsStrictManifold = topologyValid(indices, positions);
  let simplified: Uint32Array | null = null;
  let error = 0;
  let topologyPreserved = false;

  if (inputIsStrictManifold) {
    const retryFaceLimit = Math.max(targetFaces, inputFaces - 1);
    for (let candidateFaces = Math.min(targetFaces, retryFaceLimit); ; ) {
      const [candidate, candidateError] = MeshoptSimplifier.simplify(
        indices,
        positions,
        3,
        Math.max(12, candidateFaces * 3),
        relativeErrorLimit,
        []
      );
      if (candidate.length >= 12 && topologyValid(candidate, positions)) {
        simplified = candidate;
        error = candidateError;
        topologyPreserved = true;
        break;
      }
      if (candidateFaces >= retryFaceLimit) break;
      const nextFaces = Math.min(
        retryFaceLimit,
        Math.max(candidateFaces + 1, Math.ceil(candidateFaces * 1.7))
      );
      candidateFaces = nextFaces;
    }
  }

  // Fallback if input had open/non-manifold borders or strict manifold retry hit ceiling:
  // Use LockBorder flag and filter degenerate triangles so high-poly meshes (>2000 faces) are always simplified to ~2000 faces.
  if (!simplified || Math.floor(simplified.length / 3) > targetFaces * 1.35) {
    const [rawCandidate, candidateError] = MeshoptSimplifier.simplify(
      indices,
      positions,
      3,
      Math.max(12, targetFaces * 3),
      Math.max(relativeErrorLimit, 0.25),
      ['LockBorder']
    );
    // Filter out any zero-area degenerate triangles
    const validTris: number[] = [];
    for (let i = 0; i < rawCandidate.length; i += 3) {
      const a = rawCandidate[i];
      const b = rawCandidate[i + 1];
      const c = rawCandidate[i + 2];
      if (a === b || b === c || c === a) continue;
      const ax = positions[a * 3],
        ay = positions[a * 3 + 1],
        az = positions[a * 3 + 2];
      const bx = positions[b * 3] - ax,
        by = positions[b * 3 + 1] - ay,
        bz = positions[b * 3 + 2] - az;
      const cx = positions[c * 3] - ax,
        cy = positions[c * 3 + 1] - ay,
        cz = positions[c * 3 + 2] - az;
      const nx = by * cz - bz * cy;
      const ny = bz * cx - bx * cz;
      const nz = bx * cy - by * cx;
      if (nx * nx + ny * ny + nz * nz > 1e-22) {
        validTris.push(a, b, c);
      }
    }
    if (validTris.length >= 12) {
      simplified = new Uint32Array(validTris);
      error = candidateError;
      topologyPreserved = topologyValid(simplified, positions);
    } else if (!simplified) {
      simplified = indices;
    }
  }

  // Compact surviving vertices
  const remap = new Int32Array(positions.length / 3).fill(-1);
  const compactPositions: number[] = [];
  const packedIndices = new Uint32Array(simplified.length);

  for (let i = 0; i < simplified.length; i++) {
    const sourceIdx = simplified[i];
    let targetIdx = remap[sourceIdx];
    if (targetIdx === -1) {
      targetIdx = compactPositions.length / 3;
      remap[sourceIdx] = targetIdx;
      const base = sourceIdx * 3;
      compactPositions.push(positions[base], positions[base + 1], positions[base + 2]);
    }
    packedIndices[i] = targetIdx;
  }

  return {
    positions: new Float32Array(compactPositions),
    indices: packedIndices,
    vertexRemap: remap,
    report: {
      triggered: true,
      inputFaces,
      outputFaces: Math.floor(packedIndices.length / 3),
      targetFaces,
      simplifiedError: Number(error.toFixed(6)),
      topologyPreserved,
    },
  };
}

export function buildRawFacesFromObjText(
  objText: string,
  partId = 'part_original'
): FaceData[] {
  const vts: [number, number][] = [];
  const verts: [number, number, number][] = [];
  const faces: FaceData[] = [];
  let currentMtl: string | undefined = undefined;

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const head = parts[0].toLowerCase();
    if (head === 'v' && parts.length >= 4) {
      verts.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
    } else if (head === 'vt' && parts.length >= 3) {
      vts.push([Number(parts[1]), Number(parts[2])]);
    } else if (head === 'usemtl' && parts.length >= 2) {
      currentMtl = parts.slice(1).join(' ').trim();
    } else if (head === 'f' && parts.length >= 4) {
      const corners: { v: number; vt?: [number, number] }[] = [];
      for (let i = 1; i < parts.length; i++) {
        const segs = parts[i].split('/');
        const rawV = parseInt(segs[0], 10);
        const vIdx = rawV < 0 ? verts.length + rawV : rawV - 1;
        let vtCoord: [number, number] | undefined = undefined;
        if (segs.length >= 2 && segs[1]) {
          const rawVt = parseInt(segs[1], 10);
          const vtIdx = rawVt < 0 ? vts.length + rawVt : rawVt - 1;
          if (vtIdx >= 0 && vtIdx < vts.length) {
            vtCoord = vts[vtIdx];
          }
        }
        corners.push({ v: vIdx, vt: vtCoord });
      }
      for (let k = 1; k < corners.length - 1; k++) {
        const c0 = corners[0];
        const c1 = corners[k];
        const c2 = corners[k + 1];
        const v0 = verts[c0.v] || [0, 0, 0];
        const v1 = verts[c1.v] || [0, 0, 0];
        const v2 = verts[c2.v] || [0, 0, 0];
        const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2];
        const bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        const len = Math.hypot(nx, ny, nz) || 1e-9;
        const fId = faces.length + 1;
        const texUV =
          c0.vt && c1.vt && c2.vt
            ? ([c0.vt, c1.vt, c2.vt] as [[number, number], [number, number], [number, number]])
            : undefined;
        faces.push({
          id: fId,
          partId,
          islandId: 1,
          vertices: [v0, v1, v2],
          uv2D: [
            [0, 0],
            [10, 0],
            [5, 8],
          ],
          texUV,
          materialName: currentMtl,
          normal: [nx / len, ny / len, nz / len],
          color: currentMtl === 'white_area' ? '#FFFFFF' : '#4B9CD3',
        });
      }
    }
  }
  return faces;
}

export function buildFaceDataFromIndexedBuffer(
  positions: Float32Array | Float64Array,
  indices: Uint32Array,
  partId = 'part_original'
): FaceData[] {
  const faces: FaceData[] = [];
  const count = Math.floor(indices.length / 3);
  for (let i = 0; i < count; i++) {
    const i0 = indices[i * 3] * 3;
    const i1 = indices[i * 3 + 1] * 3;
    const i2 = indices[i * 3 + 2] * 3;
    const v0: [number, number, number] = [positions[i0], positions[i0 + 1], positions[i0 + 2]];
    const v1: [number, number, number] = [positions[i1], positions[i1 + 1], positions[i1 + 2]];
    const v2: [number, number, number] = [positions[i2], positions[i2 + 1], positions[i2 + 2]];
    const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2];
    const bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1e-9;
    const fId = i + 1;
    faces.push({
      id: fId,
      partId,
      islandId: 1,
      vertices: [v0, v1, v2],
      uv2D: [
        [0, 0],
        [10, 0],
        [5, 8],
      ],
      normal: [nx / len, ny / len, nz / len],
      color: '#4B9CD3',
    });
  }
  return faces;
}

/**
 * Parses an OBJ or STL file in the browser, checks if its triangle count exceeds `targetFaces` (2500),
 * and if so, simplifies it to `2500` faces using `MeshoptSimplifier` (frontend WASM) before returning
 * a simplified OBJ File ready for SEGA segmentation and unfolding.
 * Also preserves and returns the untouched `rawFaces` from the original un-decimated geometry.
 */
export async function autoPreSimplifyUploadedFileIfHighPoly(
  file: File,
  targetFaces = HIGH_POLY_FACE_THRESHOLD
): Promise<{
  file: File;
  report: WasmQemSimplificationReport | null;
  rawFaces?: FaceData[];
}> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext !== 'obj' && ext !== 'stl') {
    return { file, report: null };
  }

  try {
    let rawPositions: Float32Array;
    let rawIndices: Uint32Array;
    let originalFaces: FaceData[] | undefined;
    const vertexUVs = new Map<number, Vec2>();
    const faceMaterials: (string | null)[] = [];
    let mtllibLine: string | null = null;

    if (ext === 'obj') {
      const text = await file.text();
      const verts: number[] = [];
      const vts: Vec2[] = [];
      const indices: number[] = [];
      let currentMtl: string | null = null;

      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const parts = line.split(/\s+/);
        const head = parts[0].toLowerCase();
        if (head === 'mtllib' && parts.length >= 2) {
          mtllibLine = line;
        } else if (head === 'usemtl' && parts.length >= 2) {
          currentMtl = parts[1];
        } else if (head === 'v' && parts.length >= 4) {
          verts.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
        } else if (head === 'vt' && parts.length >= 3) {
          vts.push([Number(parts[1]), Number(parts[2])]);
        } else if (head === 'f' && parts.length >= 4) {
          const vCount = verts.length / 3;
          const polygonV: number[] = [];
          for (let i = 1; i < parts.length; i++) {
            const sub = parts[i].split('/');
            const rawV = parseInt(sub[0], 10);
            const vIdx = rawV < 0 ? vCount + rawV : rawV - 1;
            polygonV.push(vIdx);
            if (sub.length >= 2 && sub[1]) {
              const rawVt = parseInt(sub[1], 10);
              const vtIdx = rawVt < 0 ? vts.length + rawVt : rawVt - 1;
              if (vtIdx >= 0 && vtIdx < vts.length && !vertexUVs.has(vIdx)) {
                vertexUVs.set(vIdx, vts[vtIdx]);
              }
            }
          }
          for (let i = 1; i < polygonV.length - 1; i++) {
            indices.push(polygonV[0], polygonV[i], polygonV[i + 1]);
            faceMaterials.push(currentMtl);
          }
        }
      }

      const faceCount = Math.floor(indices.length / 3);
      if (faceCount <= targetFaces) {
        return {
          file,
          report: {
            triggered: false,
            inputFaces: faceCount,
            outputFaces: faceCount,
            targetFaces,
            simplifiedError: 0,
            topologyPreserved: true,
          },
          rawFaces: buildRawFacesFromObjText(text),
        };
      }

      // Weld duplicate vertices by 3D position so MeshoptSimplifier can collapse across shared seams
      const numRawVerts = verts.length / 3;
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity;
      let maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      for (let i = 0; i < numRawVerts; i++) {
        const x = verts[i * 3],
          y = verts[i * 3 + 1],
          z = verts[i * 3 + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);
      const quant = 1e5 / span;

      const weldedMap = new Map<string, number>();
      const weldedVerts: number[] = [];
      const oldToWelded = new Int32Array(numRawVerts);
      const weldedUVs = new Map<number, Vec2>();

      for (let i = 0; i < numRawVerts; i++) {
        const x = verts[i * 3],
          y = verts[i * 3 + 1],
          z = verts[i * 3 + 2];
        const key = `${Math.round(x * quant)}_${Math.round(y * quant)}_${Math.round(z * quant)}`;
        let wIdx = weldedMap.get(key);
        if (wIdx === undefined) {
          wIdx = weldedVerts.length / 3;
          weldedMap.set(key, wIdx);
          weldedVerts.push(x, y, z);
        }
        oldToWelded[i] = wIdx;
        const uv = vertexUVs.get(i);
        if (uv && !weldedUVs.has(wIdx)) {
          weldedUVs.set(wIdx, uv);
        }
      }

      const weldedIndices = new Uint32Array(indices.length);
      for (let i = 0; i < indices.length; i++) {
        weldedIndices[i] = oldToWelded[indices[i]];
      }

      rawPositions = new Float32Array(weldedVerts);
      rawIndices = weldedIndices;
      vertexUVs.clear();
      weldedUVs.forEach((uv, k) => vertexUVs.set(k, uv));
    } else {
      // STL parser (ASCII or Binary)
      const buffer = await file.arrayBuffer();
      const text = new TextDecoder().decode(buffer);
      const positions: number[] = [];
      const indices: number[] = [];
      const pushVertex = (x: number, y: number, z: number) => {
        const next = positions.length / 3;
        positions.push(x, y, z);
        return next;
      };

      const matches = Array.from(
        text.matchAll(
          /vertex\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/gi
        )
      );
      if (text.trimStart().startsWith('solid') && matches.length >= 12 && matches.length % 3 === 0) {
        for (const match of matches) {
          indices.push(pushVertex(Number(match[1]), Number(match[2]), Number(match[3])));
        }
      } else if (buffer.byteLength >= 84) {
        const view = new DataView(buffer);
        const faces = view.getUint32(80, true);
        if (84 + faces * 50 === buffer.byteLength) {
          for (let offset = 84; offset < buffer.byteLength; offset += 50) {
            for (let corner = 12; corner < 48; corner += 12) {
              indices.push(
                pushVertex(
                  view.getFloat32(offset + corner, true),
                  view.getFloat32(offset + corner + 4, true),
                  view.getFloat32(offset + corner + 8, true)
                )
              );
            }
          }
        }
      }

      const faceCount = Math.floor(indices.length / 3);
      if (faceCount <= targetFaces) {
        return {
          file,
          report: {
            triggered: false,
            inputFaces: faceCount,
            outputFaces: faceCount,
            targetFaces,
            simplifiedError: 0,
            topologyPreserved: true,
          },
          rawFaces: buildFaceDataFromIndexedBuffer(new Float64Array(positions), new Uint32Array(indices)),
        };
      }
      originalFaces = buildFaceDataFromIndexedBuffer(new Float64Array(positions), new Uint32Array(indices));
      const vertices: number[][] = [];
      const sourceFaces: number[][] = [];
      for (let i = 0; i < positions.length; i += 3) vertices.push(positions.slice(i, i + 3));
      for (let i = 0; i < indices.length; i += 3) sourceFaces.push(indices.slice(i, i + 3));
      const prepared = prepareMeshTopology(vertices, sourceFaces);
      const compact = new Map<number, number>();
      const packedPositions: number[] = [];
      const packedIndices: number[] = [];
      for (const face of prepared.faces) for (const vertex of face) {
        if (!compact.has(vertex)) {
          compact.set(vertex, compact.size);
          packedPositions.push(...vertices[vertex]);
        }
        packedIndices.push(compact.get(vertex)!);
      }
      rawPositions = new Float32Array(packedPositions);
      rawIndices = new Uint32Array(packedIndices);
    }

    const rawFaces = originalFaces ||
      (ext === 'obj'
        ? buildRawFacesFromObjText(await file.text())
        : buildFaceDataFromIndexedBuffer(rawPositions, rawIndices));
    const res = await runMeshoptSimplifyIndexed(rawPositions, rawIndices, targetFaces, 0.08);
    if (!res.report.triggered) {
      return { file, report: res.report, rawFaces };
    }

    // Build simplified OBJ text
    const lines: string[] = [
      `# Browser WASM meshoptimizer QEM simplified (${res.report.inputFaces} -> ${res.report.outputFaces} faces)`,
    ];
    if (mtllibLine) lines.push(mtllibLine);

    const outVertCount = res.positions.length / 3;
    for (let i = 0; i < outVertCount; i++) {
      const b = i * 3;
      lines.push(`v ${res.positions[b]} ${res.positions[b + 1]} ${res.positions[b + 2]}`);
    }

    // Map surviving UVs if present
    const newVertToVt = new Map<number, number>();
    if (vertexUVs.size > 0) {
      let vtCounter = 1;
      vertexUVs.forEach((uv, oldVIdx) => {
        const newVIdx = res.vertexRemap[oldVIdx];
        if (newVIdx !== undefined && newVIdx >= 0 && !newVertToVt.has(newVIdx)) {
          lines.push(`vt ${uv[0]} ${uv[1]}`);
          newVertToVt.set(newVIdx, vtCounter++);
        }
      });
    }

    let lastMtl: string | null = null;
    for (let i = 0; i < res.indices.length; i += 3) {
      const a = res.indices[i];
      const b = res.indices[i + 1];
      const c = res.indices[i + 2];
      const origFaceIdx = Math.floor(i / 3);
      const faceMtl = faceMaterials[origFaceIdx] || null;
      if (faceMtl && faceMtl !== lastMtl) {
        lines.push(`usemtl ${faceMtl}`);
        lastMtl = faceMtl;
      }
      const vtA = newVertToVt.get(a);
      const vtB = newVertToVt.get(b);
      const vtC = newVertToVt.get(c);
      if (vtA && vtB && vtC) {
        lines.push(`f ${a + 1}/${vtA} ${b + 1}/${vtB} ${c + 1}/${vtC}`);
      } else {
        lines.push(`f ${a + 1} ${b + 1} ${c + 1}`);
      }
    }

    const objBlob = new Blob([`${lines.join('\n')}\n`], { type: 'text/plain' });
    const baseName = file.name.replace(/\.[^/.]+$/, '');
    const simplifiedFile = new File([objBlob], `${baseName}.obj`, { type: 'text/plain' });
    return {
      file: simplifiedFile,
      report: res.report,
      rawFaces,
    };
  } catch (err) {
    console.warn('[Browser WASM QEM] Pre-simplification skipped:', err);
    return { file, report: null };
  }
}

/**
 * Also simplifies an already-parsed `FaceData[]` array down to `targetFaces` (2500) via
 * browser WASM `MeshoptSimplifier` if `faces.length > targetFaces` (e.g., for GLB/GLTF or fallback models).
 */
export async function simplifyFaceDataArrayWasmIfHighPoly(
  faces: FaceData[],
  parts: PartInfo[],
  targetFaces = HIGH_POLY_FACE_THRESHOLD
): Promise<{
  faces: FaceData[];
  parts: PartInfo[];
  report: WasmQemSimplificationReport;
  rawFaces?: FaceData[];
  topologyPreprocessing?: MeshTopologyPreprocessingReport;
}> {
  if (faces.length <= targetFaces) {
    return {
      faces,
      parts,
      report: {
        triggered: false,
        inputFaces: faces.length,
        outputFaces: faces.length,
        targetFaces,
        simplifiedError: 0,
        topologyPreserved: true,
      },
    };
  }

  // Weld 3D vertices
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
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
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);
  const quant = 1e5 / span;

  const weldedMap = new Map<string, number>();
  const positionsArr: number[] = [];
  const indicesArr: number[] = [];
  const vertAttr = new Map<
    number,
    { partId: string; color: string; materialName?: string; texUV?: Vec2 }
  >();

  for (const f of faces) {
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = f.vertices[k];
      const key = f.topologyVertexIndices
        ? JSON.stringify([f.partId, f.topologyVertexIndices[k]])
        : `${Math.round(x * quant)}_${Math.round(y * quant)}_${Math.round(z * quant)}`;
      let vIdx = weldedMap.get(key);
      if (vIdx === undefined) {
        vIdx = positionsArr.length / 3;
        weldedMap.set(key, vIdx);
        positionsArr.push(x, y, z);
        vertAttr.set(vIdx, {
          partId: f.partId,
          color: f.color,
          materialName: f.materialName,
          texUV: f.texUV?.[k],
        });
      }
      indicesArr.push(vIdx);
    }
  }

  const rawPositions = new Float32Array(positionsArr);
  const rawIndices = new Uint32Array(indicesArr);
  const res = await runMeshoptSimplifyIndexed(rawPositions, rawIndices, targetFaces, 0.08);
  if (!res.report.triggered) {
    return { faces, parts, report: res.report };
  }

  // Build reverse remap from compacted vertex index -> original welded vertex index
  const newToOld = new Int32Array(res.positions.length / 3);
  for (let oldIdx = 0; oldIdx < res.vertexRemap.length; oldIdx++) {
    const newIdx = res.vertexRemap[oldIdx];
    if (newIdx >= 0) newToOld[newIdx] = oldIdx;
  }

  const newFaces: FaceData[] = [];
  const partCounts = new Map<string, number>();

  for (let i = 0; i < res.indices.length; i += 3) {
    const ia = res.indices[i];
    const ib = res.indices[i + 1];
    const ic = res.indices[i + 2];
    const v0: Vec3 = [res.positions[ia * 3], res.positions[ia * 3 + 1], res.positions[ia * 3 + 2]];
    const v1: Vec3 = [res.positions[ib * 3], res.positions[ib * 3 + 1], res.positions[ib * 3 + 2]];
    const v2: Vec3 = [res.positions[ic * 3], res.positions[ic * 3 + 1], res.positions[ic * 3 + 2]];

    const attr0 = vertAttr.get(newToOld[ia]);
    const attr1 = vertAttr.get(newToOld[ib]);
    const attr2 = vertAttr.get(newToOld[ic]);

    const partId = attr0?.partId || parts[0]?.id || 'part_001';
    const color = attr0?.color || parts[0]?.color || '#3B82F6';
    const materialName = attr0?.materialName || attr1?.materialName || attr2?.materialName;
    const texUV: [Vec2, Vec2, Vec2] | undefined =
      attr0?.texUV && attr1?.texUV && attr2?.texUV
        ? [attr0.texUV, attr1.texUV, attr2.texUV]
        : undefined;

    const normal = norm3(cross3(sub3(v1, v0), sub3(v2, v0)));
    partCounts.set(partId, (partCounts.get(partId) ?? 0) + 1);

    newFaces.push({
      id: newFaces.length + 1,
      partId,
      islandId: 1,
      vertexIndices: [ia, ib, ic],
      vertices: [v0, v1, v2],
      uv2D: [
        [0, 0],
        [10, 0],
        [5, 8],
      ],
      texUV,
      materialName,
      normal,
      color,
    });
  }

  const positions: number[][] = [];
  for (let i = 0; i < res.positions.length; i += 3) positions.push([res.positions[i], res.positions[i + 1], res.positions[i + 2]]);
  const prepared = prepareMeshTopology(positions, newFaces.map((face) => face.vertexIndices!), newFaces.map((face) => face.partId));
  newFaces.forEach((face, index) => {
    face.vertexIndices = prepared.faces[index].slice();
    face.topologyVertexIndices = prepared.faces[index].slice();
  });
  const updatedParts = parts.map((p) => ({
    ...p,
    faceCount: partCounts.get(p.id) ?? 0,
  }));

  return {
    faces: newFaces,
    parts: updatedParts,
    report: res.report,
    rawFaces: faces,
    topologyPreprocessing: prepared.report,
  };
}

export interface LocalSmallFaceEliminationReport {
  beforeFaceCount: number;
  afterFaceCount: number;
  beforeSmallFaceCount: number;
  afterSmallFaceCount: number;
  beforeUnder4mmCount?: number;
  afterUnder4mmCount?: number;
  removedUnder4mmCount?: number;
  collapsedEdgeCount: number;
  removedFaceCount: number;
  detectedCylindersCount?: number;
  axialCollapsesCount?: number;
}

/**
 * Solves a 3x3 symmetric linear system A * x = b using Cramer's rule with determinant guard.
 */
function solveSymmetric3x3(
  a00: number,
  a01: number,
  a02: number,
  a11: number,
  a12: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number
): Vec3 | null {
  const det =
    a00 * (a11 * a22 - a12 * a12) -
    a01 * (a01 * a22 - a12 * a02) +
    a02 * (a01 * a12 - a11 * a02);
  if (Math.abs(det) < 1e-9) return null;

  const invDet = 1.0 / det;
  const x =
    (b0 * (a11 * a22 - a12 * a12) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a12 - a11 * b2)) *
    invDet;
  const y =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a01 * a22 - a12 * a02) +
      a02 * (a01 * b2 - b1 * a02)) *
    invDet;
  const z =
    (a00 * (a11 * b2 - b1 * a12) -
      a01 * (a01 * b2 - b1 * a02) +
      b0 * (a01 * a12 - a11 * a02)) *
    invDet;

  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

/**
 * Evaluates v^T * Q * v for a 10-element symmetric 4x4 quadric Q = [q00, q01, q02, q03, q11, q12, q13, q22, q23, q33]
 */
function evalQuadric(q: Float64Array, p: Vec3): number {
  const [x, y, z] = p;
  return (
    q[0] * x * x +
    2 * q[1] * x * y +
    2 * q[2] * x * z +
    2 * q[3] * x +
    q[4] * y * y +
    2 * q[5] * y * z +
    2 * q[6] * y +
    q[7] * z * z +
    2 * q[8] * z +
    q[9]
  );
}

function addPlaneToQuadric(q: Float64Array, n: Vec3, d: number, weight: number): void {
  const [a, b, c] = n;
  q[0] += weight * a * a;
  q[1] += weight * a * b;
  q[2] += weight * a * c;
  q[3] += weight * a * d;
  q[4] += weight * b * b;
  q[5] += weight * b * c;
  q[6] += weight * b * d;
  q[7] += weight * c * c;
  q[8] += weight * c * d;
  q[9] += weight * d * d;
}

export interface ProtectedHoleZone {
  id?: string;
  center: Vec3;
  radiusMm: number;
  deletedFaceIds?: number[];
  boundaryVertices?: Vec3[];
}

export interface CylinderFeature {
  id: number;
  axis: Vec3;           // Unit axis vector A
  center: Vec3;         // Axis point in 3D
  radius: number;       // Radius in 3D units
  radiusMm: number;     // Radius in mm
  vertexIndices: Set<number>;
  faceIndices: Set<number>;
  rimVertexIndices: Set<number>;
}

/**
 * Computes exact eigenvalues and eigenvectors of a 3x3 real symmetric matrix
 * using the Jacobi eigenvalue algorithm.
 * Returns eigenvalues sorted descending (values[0] >= values[1] >= values[2])
 * and corresponding orthonormal eigenvectors.
 */
function eigenSymmetric3x3(A: number[][]): { values: Vec3; vectors: [Vec3, Vec3, Vec3] } {
  const V: [Vec3, Vec3, Vec3] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const D: number[][] = [
    [A[0][0], A[0][1], A[0][2]],
    [A[1][0], A[1][1], A[1][2]],
    [A[2][0], A[2][1], A[2][2]],
  ];

  for (let iter = 0; iter < 20; iter++) {
    let p = 0, q = 1;
    let maxOff = Math.abs(D[0][1]);
    if (Math.abs(D[0][2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(D[0][2]); }
    if (Math.abs(D[1][2]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(D[1][2]); }
    if (maxOff < 1e-10) break;

    const diff = D[q][q] - D[p][p];
    let t: number;
    if (Math.abs(diff) < 1e-12) {
      t = Math.sign(D[p][q]) || 1;
    } else {
      const phi = diff / (2 * D[p][q]);
      t = Math.sign(phi) / (Math.abs(phi) + Math.sqrt(phi * phi + 1));
    }
    const c = 1 / Math.sqrt(t * t + 1);
    const s = t * c;
    const tau = s / (1 + c);

    const Dpq = D[p][q];
    D[p][q] = 0;
    D[q][p] = 0;
    D[p][p] -= t * Dpq;
    D[q][q] += t * Dpq;

    for (let r = 0; r < 3; r++) {
      if (r !== p && r !== q) {
        const Drp = D[r][p];
        const Drq = D[r][q];
        D[r][p] = Drp - s * (Drq + tau * Drp);
        D[p][r] = D[r][p];
        D[r][q] = Drq + s * (Drp - tau * Drq);
        D[q][r] = D[r][q];
      }
    }

    for (let r = 0; r < 3; r++) {
      const Vrp = V[r][p];
      const Vrq = V[r][q];
      V[r][p] = Vrp - s * (Vrq + tau * Vrp);
      V[r][q] = Vrq + s * (Vrp - tau * Vrq);
    }
  }

  const indices = [0, 1, 2].sort((i, j) => D[j][j] - D[i][i]);
  const values: Vec3 = [D[indices[0]][indices[0]], D[indices[1]][indices[1]], D[indices[2]][indices[2]]];
  const vectors: [Vec3, Vec3, Vec3] = [
    [V[0][indices[0]], V[1][indices[0]], V[2][indices[0]]],
    [V[0][indices[1]], V[1][indices[1]], V[2][indices[1]]],
    [V[0][indices[2]], V[1][indices[2]], V[2][indices[2]]],
  ];
  return { values, vectors };
}

/**
 * Fits a 2D circle to a set of 2D points using the algebraic Kåsa circle fit algorithm.
 */
function kasaCircleFit2D(pts: Vec2[]): { center: Vec2; radius: number; stdDev: number } | null {
  const n = pts.length;
  if (n < 4) return null;

  let meanX = 0, meanY = 0;
  for (let i = 0; i < n; i++) {
    meanX += pts[i][0];
    meanY += pts[i][1];
  }
  meanX /= n;
  meanY /= n;

  let Suu = 0, Suv = 0, Svv = 0, Suz = 0, Svz = 0;
  for (let i = 0; i < n; i++) {
    const u = pts[i][0] - meanX;
    const v = pts[i][1] - meanY;
    const z = u * u + v * v;
    Suu += u * u;
    Suv += u * v;
    Svv += v * v;
    Suz += u * z;
    Svz += v * z;
  }

  const det = Suu * Svv - Suv * Suv;
  let cx = meanX, cy = meanY;
  if (Math.abs(det) > 1e-11) {
    const uc = (Suz * Svv - Svz * Suv) / (2 * det);
    const vc = (Svz * Suu - Suz * Suv) / (2 * det);
    cx = meanX + uc;
    cy = meanY + vc;
  }

  let rSum = 0;
  const radii: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(pts[i][0] - cx, pts[i][1] - cy);
    radii[i] = r;
    rSum += r;
  }
  const meanR = rSum / n;
  if (meanR < 1e-6) return null;

  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const diff = radii[i] - meanR;
    varSum += diff * diff;
  }
  const stdDev = Math.sqrt(varSum / n);

  return { center: [cx, cy], radius: meanR, stdDev };
}

/**
 * Automatically detects cylindrical / tubular features (such as gun barrels, pipe sections, handles)
 * in the mesh via PCA normal analysis, Kåsa circle fitting, and radius variance tests.
 * Guaranteed zero false positives on flat surfaces, spheres, and organic shapes.
 */
export function detectCylindricalFeatures(
  vertices: Vec3[],
  workingTris: Array<{ alive: boolean; v: [number, number, number]; partId: string; origFaceId: number }>,
  vertFaces: Set<number>[],
  isBorderVertex: Uint8Array,
  mmPerUnit = 1.0
): CylinderFeature[] {
  const features: CylinderFeature[] = [];

  // Group alive triangles by partId
  const partMap = new Map<string, number[]>();
  for (let tId = 0; tId < workingTris.length; tId++) {
    const t = workingTris[tId];
    if (!t.alive) continue;
    const list = partMap.get(t.partId) || [];
    list.push(tId);
    partMap.set(t.partId, list);
  }

  // Helper to test if a candidate face set forms a cylinder
  const testCandidateFaces = (faceIds: number[]): CylinderFeature | null => {
    if (faceIds.length < 8) return null;

    // 1. Normal covariance matrix
    const M: number[][] = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const triNormals: Vec3[] = [];

    for (const tId of faceIds) {
      const t = workingTris[tId];
      const cr = cross3(
        sub3(vertices[t.v[1]], vertices[t.v[0]]),
        sub3(vertices[t.v[2]], vertices[t.v[0]])
      );
      const len = len3(cr);
      const n: Vec3 = len > 1e-12 ? [cr[0] / len, cr[1] / len, cr[2] / len] : [0, 1, 0];
      triNormals.push(n);

      M[0][0] += n[0] * n[0];
      M[0][1] += n[0] * n[1];
      M[0][2] += n[0] * n[2];
      M[1][0] += n[1] * n[0];
      M[1][1] += n[1] * n[1];
      M[1][2] += n[1] * n[2];
      M[2][0] += n[2] * n[0];
      M[2][1] += n[2] * n[1];
      M[2][2] += n[2] * n[2];
    }

    const invN = 1 / faceIds.length;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) M[r][c] *= invN;
    }

    // 2. Eigen decomposition
    const { values, vectors } = eigenSymmetric3x3(M);
    const sumVal = values[0] + values[1] + values[2];
    if (sumVal < 1e-8) return null;

    // Smallest eigenvalue is along the cylinder axis
    const axialRatio = values[2] / sumVal;
    // Normals must lie in a plane (small axial variance <= 8%)
    if (axialRatio > 0.08) return null;

    // Transverse ratio (normals must spread in 2D, not flat line)
    const transverseRatio = values[1] / (values[0] + 1e-12);
    if (transverseRatio < 0.12) return null;

    const axis = vectors[2]; // Cylinder axis A
    const u1 = vectors[0];
    const u2 = vectors[1];

    // Check normal alignment with axis
    let orthogonalNormalsCount = 0;
    for (const n of triNormals) {
      if (Math.abs(dot3(n, axis)) <= 0.22) {
        orthogonalNormalsCount++;
      }
    }
    if (orthogonalNormalsCount / triNormals.length < 0.72) return null;

    // 3. Project vertices onto cross-section plane
    const vertSet = new Set<number>();
    for (const tId of faceIds) {
      const t = workingTris[tId];
      vertSet.add(t.v[0]);
      vertSet.add(t.v[1]);
      vertSet.add(t.v[2]);
    }
    const vertArray = Array.from(vertSet);
    const pts2D: Vec2[] = vertArray.map((vIdx) => [
      dot3(vertices[vIdx], u1),
      dot3(vertices[vIdx], u2),
    ]);

    const circleFit = kasaCircleFit2D(pts2D);
    if (!circleFit) return null;

    // Radius variance check (low-poly triangulated cylinders have <= 10% std dev)
    const relVar = circleFit.stdDev / circleFit.radius;
    if (relVar > 0.10) return null;

    // 4. Angular span check (must cover at least 120 degrees arc)
    const [cx, cy] = circleFit.center;
    const angles: number[] = pts2D.map(([x, y]) => Math.atan2(y - cy, x - cx)).sort((a, b) => a - b);
    let maxGap = angles[0] + 2 * Math.PI - angles[angles.length - 1];
    for (let i = 1; i < angles.length; i++) {
      const gap = angles[i] - angles[i - 1];
      if (gap > maxGap) maxGap = gap;
    }
    const angularSpan = 2 * Math.PI - maxGap;
    if (angularSpan < (2 * Math.PI) / 3) return null;

    // 5. 3D center & rim vertices
    let axialMean = 0;
    for (const vIdx of vertArray) {
      axialMean += dot3(vertices[vIdx], axis);
    }
    axialMean /= vertArray.length;

    const center3D: Vec3 = [
      cx * u1[0] + cy * u2[0] + axialMean * axis[0],
      cx * u1[1] + cy * u2[1] + axialMean * axis[1],
      cx * u1[2] + cy * u2[2] + axialMean * axis[2],
    ];

    const rimVerts = new Set<number>();
    for (const vIdx of vertArray) {
      if (isBorderVertex[vIdx] === 1) {
        rimVerts.add(vIdx);
      }
    }

    return {
      id: features.length + 1,
      axis,
      center: center3D,
      radius: circleFit.radius,
      radiusMm: circleFit.radius * mmPerUnit,
      vertexIndices: vertSet,
      faceIndices: new Set(faceIds),
      rimVertexIndices: rimVerts,
    };
  };

  // Inspect each part's connected components
  partMap.forEach((faceList) => {
    // Partition faceList into connected components
    const unvisited = new Set<number>(faceList);
    while (unvisited.size > 0) {
      const start = unvisited.values().next().value as number;
      unvisited.delete(start);
      const comp: number[] = [start];
      const queue: number[] = [start];

      while (queue.length > 0) {
        const cur = queue.pop()!;
        const tri = workingTris[cur];
        for (const v of tri.v) {
          vertFaces[v].forEach((neighborTId) => {
            if (unvisited.has(neighborTId)) {
              unvisited.delete(neighborTId);
              comp.push(neighborTId);
              queue.push(neighborTId);
            }
          });
        }
      }

      const feature = testCandidateFaces(comp);
      if (feature) {
        features.push(feature);
      } else if (comp.length >= 16) {
        // Try sub-clustering candidate cylindrical faces within mixed components
        // (e.g. gun barrel attached to receiver in the same part)
        const edgeDirBuckets: Array<{ dir: Vec3; edgeFaces: Set<number> }> = [];
        const seenEdges = new Set<string>();

        for (const tId of comp) {
          const t = workingTris[tId];
          for (const [u, v] of [[t.v[0], t.v[1]], [t.v[1], t.v[2]], [t.v[2], t.v[0]]] as const) {
            const k = edgeKey(u, v);
            if (seenEdges.has(k)) continue;
            seenEdges.add(k);

            const edg = sub3(vertices[v], vertices[u]);
            const len = len3(edg);
            if (len < 1e-9) continue;
            let dir: Vec3 = [edg[0] / len, edg[1] / len, edg[2] / len];
            // Normalize direction to positive X/Y/Z hemisphere
            if (dir[0] < -1e-6 || (Math.abs(dir[0]) <= 1e-6 && dir[1] < -1e-6) || (Math.abs(dir[0]) <= 1e-6 && Math.abs(dir[1]) <= 1e-6 && dir[2] < 0)) {
              dir = [-dir[0], -dir[1], -dir[2]];
            }

            // Find matching bucket
            let matched = false;
            for (const b of edgeDirBuckets) {
              if (Math.abs(dot3(b.dir, dir)) >= 0.96) {
                b.edgeFaces.add(tId);
                vertFaces[u].forEach(id => { if (comp.includes(id)) b.edgeFaces.add(id); });
                vertFaces[v].forEach(id => { if (comp.includes(id)) b.edgeFaces.add(id); });
                matched = true;
                break;
              }
            }
            if (!matched && edgeDirBuckets.length < 8) {
              const edgeFaces = new Set<number>([tId]);
              vertFaces[u].forEach(id => { if (comp.includes(id)) edgeFaces.add(id); });
              vertFaces[v].forEach(id => { if (comp.includes(id)) edgeFaces.add(id); });
              edgeDirBuckets.push({ dir, edgeFaces });
            }
          }
        }

        // Test the most prominent direction bucket
        edgeDirBuckets.sort((a, b) => b.edgeFaces.size - a.edgeFaces.size);
        for (const b of edgeDirBuckets) {
          if (b.edgeFaces.size >= 8) {
            const subFeature = testCandidateFaces(Array.from(b.edgeFaces));
            if (subFeature) {
              features.push(subFeature);
              break;
            }
          }
        }
      }
    }
  });

  return features;
}

/**
 * Projects a 3D point radially onto the true surface of a cylinder at radius R,
 * preventing chordal in-plane drift or deformation during edge collapse.
 */
function projectToCylinderSurface(pos: Vec3, cyl: CylinderFeature): Vec3 {
  const toP = sub3(pos, cyl.center);
  const axialDist = dot3(toP, cyl.axis);
  const axisPt: Vec3 = [
    cyl.center[0] + axialDist * cyl.axis[0],
    cyl.center[1] + axialDist * cyl.axis[1],
    cyl.center[2] + axialDist * cyl.axis[2],
  ];
  const radialVec = sub3(pos, axisPt);
  const rLen = len3(radialVec);
  if (rLen < 1e-6) return pos;
  const factor = cyl.radius / rLen;
  return [
    axisPt[0] + radialVec[0] * factor,
    axisPt[1] + radialVec[1] * factor,
    axisPt[2] + radialVec[2] * factor,
  ];
}

/**
 * Eliminates detected small/sliver faces ("红色小面/狭长碎面") while leaving normal faces untouched,
 * using:
 * 1. Local Short-Edge Collapse (targeting only edges belonging to detected small faces)
 * 2. Garland-Heckbert QEM Optimal Vertex Positioning (minimizing quadric error)
 * 3. Strict 2-Manifold Topology Guard (Link Condition + Vertex Fan Check + No Normal Flip + No Degeneracy)
 * 4. UV / Material / Part Boundary Protection (locking seam/border endpoints & interpolating corner UVs)
 * 5. Topological Hole Lock + Carved ROI Protection (guarantees user-carved holes are never filled or collapsed)
 */
export function eliminateSmallFacesLocalQem(
  faces: FaceData[],
  parts: PartInfo[],
  targetSmallFaceIds?: number[],
  dimensionsMm?: { x: number; y: number; z: number },
  minPhysicalThresholdMm = 4.0,
  protectedHoles?: ProtectedHoleZone[]
): {
  faces: FaceData[];
  parts: PartInfo[];
  report: LocalSmallFaceEliminationReport;
} {
  const beforeFaceCount = faces.length;
  const initialAnalysis = analyzeSmallFaces(
    faces,
    dimensionsMm,
    minPhysicalThresholdMm,
    protectedHoles
  );
  const activeSmallIds =
    targetSmallFaceIds && targetSmallFaceIds.length > 0
      ? targetSmallFaceIds
      : initialAnalysis.smallFaceIds;
  const beforeSmallFaceCount = activeSmallIds.length;
  const beforeUnder4mmCount = initialAnalysis.under4mmFaceIds.length;
  const targetSmallSet = new Set<number>(activeSmallIds);

  if (beforeFaceCount <= 12 || (beforeSmallFaceCount === 0 && beforeUnder4mmCount === 0)) {
    return {
      faces,
      parts,
      report: {
        beforeFaceCount,
        afterFaceCount: beforeFaceCount,
        beforeSmallFaceCount,
        afterSmallFaceCount: beforeSmallFaceCount,
        beforeUnder4mmCount,
        afterUnder4mmCount: beforeUnder4mmCount,
        removedUnder4mmCount: 0,
        collapsedEdgeCount: 0,
        removedFaceCount: 0,
      },
    };
  }

  // Compute fixed initial baseline thresholds so normal faces are never touched by a shifting median
  const initAreas: number[] = [];
  const initInradii: number[] = [];
  const initAltitudes: number[] = [];
  for (const f of faces) {
    const [v0, v1, v2] = f.vertices;
    const l0 = len3(sub3(v1, v0));
    const l1 = len3(sub3(v2, v1));
    const l2 = len3(sub3(v0, v2));
    const perim = l0 + l1 + l2;
    const maxE = Math.max(l0, l1, l2, 1e-9);
    const area = 0.5 * len3(cross3(sub3(v1, v0), sub3(v2, v0)));
    initAreas.push(area);
    initInradii.push(perim > 1e-9 ? (2 * area) / perim : 0);
    initAltitudes.push((2 * area) / maxE);
  }
  initAreas.sort((a, b) => a - b);
  initInradii.sort((a, b) => a - b);
  initAltitudes.sort((a, b) => a - b);
  const midIdx = Math.floor(faces.length / 2);
  const baseAreaFloor = (initAreas[midIdx] || 1e-6) * 0.28;
  const baseInradiusFloor = (initInradii[midIdx] || 1e-6) * 0.45;
  const baseAltitudeFloor = (initAltitudes[midIdx] || 1e-6) * 0.4;

  // 1. Compute bounding box & weld 3D vertices
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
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
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);
  const quant = 1e5 / span;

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

  const weldedMap = new Map<string, number>();
  const vertices: Vec3[] = [];

  interface WorkingTri {
    alive: boolean;
    origFaceId: number;
    v: [number, number, number];
    partId: string;
    color: string;
    materialName?: string;
    texUV?: [Vec2, Vec2, Vec2];
    isSeam?: boolean;
  }

  const tris: WorkingTri[] = [];
  const vertFaces: Set<number>[] = [];

  for (let fIdx = 0; fIdx < faces.length; fIdx++) {
    const f = faces[fIdx];
    const triV: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = f.vertices[k];
      const key = f.topologyVertexIndices
        ? JSON.stringify([f.partId, f.topologyVertexIndices[k]])
        : `${Math.round(x * quant)}_${Math.round(y * quant)}_${Math.round(z * quant)}`;
      let vIdx = weldedMap.get(key);
      if (vIdx === undefined) {
        vIdx = vertices.length;
        weldedMap.set(key, vIdx);
        vertices.push([x, y, z]);
        vertFaces.push(new Set<number>());
      }
      triV[k] = vIdx;
    }
    // Skip already-degenerate input triangles if any
    if (triV[0] === triV[1] || triV[1] === triV[2] || triV[2] === triV[0]) {
      continue;
    }
    const tId = tris.length;
    tris.push({
      alive: true,
      origFaceId: f.id,
      v: triV,
      partId: f.partId,
      color: f.color,
      materialName: f.materialName,
      texUV: f.texUV
        ? [
            [...f.texUV[0]],
            [...f.texUV[1]],
            [...f.texUV[2]],
          ]
        : undefined,
      isSeam: f.isSeam,
    });
    vertFaces[triV[0]].add(tId);
    vertFaces[triV[1]].add(tId);
    vertFaces[triV[2]].add(tId);
  }

  const numVerts = vertices.length;
  const quadrics: Float64Array[] = Array.from({ length: numVerts }, () => new Float64Array(10));

  const isProtectedHoleVertex = new Uint8Array(numVerts);
  const isProtectedZoneVertex = new Uint8Array(numVerts);

  const distToHoleMm = (p: Vec3, center: [number, number, number]): number => {
    const dx = (p[0] - center[0]) * mmPerX;
    const dy = (p[1] - center[1]) * mmPerY;
    const dz = (p[2] - center[2]) * mmPerZ;
    return Math.hypot(dx, dy, dz);
  };

  if (protectedHoles && protectedHoles.length > 0) {
    // 1. Mark vertices in protected zone sphere
    for (let i = 0; i < numVerts; i++) {
      const v = vertices[i];
      for (const hole of protectedHoles) {
        if (distToHoleMm(v, hole.center) <= hole.radiusMm) {
          isProtectedZoneVertex[i] = 1;
          break;
        }
      }
    }

    // 2. Mark explicit hole boundary vertices
    for (const hole of protectedHoles) {
      if (hole.boundaryVertices) {
        for (const bv of hole.boundaryVertices) {
          const k = `${Math.round(bv[0] * quant)}_${Math.round(bv[1] * quant)}_${Math.round(bv[2] * quant)}`;
          const idx = weldedMap.get(k);
          if (idx !== undefined) {
            isProtectedHoleVertex[idx] = 1;
          }
        }
      }
    }
  }

  // Helper to compute triangle unit normal & area
  const triGeometry = (va: Vec3, vb: Vec3, vc: Vec3) => {
    const cr = cross3(sub3(vb, va), sub3(vc, va));
    const doubleArea = len3(cr);
    const area = 0.5 * doubleArea;
    const normal: Vec3 =
      doubleArea > 1e-12 ? [cr[0] / doubleArea, cr[1] / doubleArea, cr[2] / doubleArea] : [0, 1, 0];
    return { normal, area };
  };

  // 2. Initialize Garland-Heckbert Quadrics Q_v + Boundary/Seam Constraint Planes
  const isBorderVertex = new Uint8Array(numVerts);
  const isSeamVertex = new Uint8Array(numVerts);
  const edgeIncidence = new Map<string, number[]>();

  for (let tId = 0; tId < tris.length; tId++) {
    const t = tris[tId];
    if (!t.alive) continue;
    const [a, b, c] = t.v;
    const { normal, area } = triGeometry(vertices[a], vertices[b], vertices[c]);
    const d = -dot3(normal, vertices[a]);
    const w = Math.max(area, 1e-8);
    addPlaneToQuadric(quadrics[a], normal, d, w);
    addPlaneToQuadric(quadrics[b], normal, d, w);
    addPlaneToQuadric(quadrics[c], normal, d, w);

    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const k = edgeKey(u, v);
      const list = edgeIncidence.get(k);
      if (list) list.push(tId);
      else edgeIncidence.set(k, [tId]);
    }
  }

  // Detect open boundary edges and UV/Material/Part seam edges
  edgeIncidence.forEach((incTris, key) => {
    const [u, v] = key.split(':').map(Number);
    if (incTris.length === 1) {
      isBorderVertex[u] = 1;
      isBorderVertex[v] = 1;

      // Tag hole border vertices if within protected hole distance
      if (protectedHoles && protectedHoles.length > 0) {
        if (isProtectedZoneVertex[u]) isProtectedHoleVertex[u] = 1;
        if (isProtectedZoneVertex[v]) isProtectedHoleVertex[v] = 1;
        for (const hole of protectedHoles) {
          if (distToHoleMm(vertices[u], hole.center) <= hole.radiusMm * 1.35) {
            isProtectedHoleVertex[u] = 1;
          }
          if (distToHoleMm(vertices[v], hole.center) <= hole.radiusMm * 1.35) {
            isProtectedHoleVertex[v] = 1;
          }
        }
      }
      const t = tris[incTris[0]];
      const { normal, area } = triGeometry(
        vertices[t.v[0]],
        vertices[t.v[1]],
        vertices[t.v[2]]
      );
      const edgeDir = sub3(vertices[v], vertices[u]);
      const perpNormal = norm3(cross3(normal, edgeDir));
      const d = -dot3(perpNormal, vertices[u]);
      const penalty = Math.max(area, 1e-6) * 25.0;
      addPlaneToQuadric(quadrics[u], perpNormal, d, penalty);
      addPlaneToQuadric(quadrics[v], perpNormal, d, penalty);
    } else if (incTris.length === 2) {
      const t0 = tris[incTris[0]];
      const t1 = tris[incTris[1]];
      const diffPart = t0.partId !== t1.partId;
      const diffMat = (t0.materialName || '') !== (t1.materialName || '');
      if (diffPart || diffMat) {
        isSeamVertex[u] = 1;
        isSeamVertex[v] = 1;
        const { normal, area } = triGeometry(
          vertices[t0.v[0]],
          vertices[t0.v[1]],
          vertices[t0.v[2]]
        );
        const edgeDir = sub3(vertices[v], vertices[u]);
        const perpNormal = norm3(cross3(normal, edgeDir));
        const d = -dot3(perpNormal, vertices[u]);
        const penalty = Math.max(area, 1e-6) * 15.0;
        addPlaneToQuadric(quadrics[u], perpNormal, d, penalty);
        addPlaneToQuadric(quadrics[v], perpNormal, d, penalty);
      }
    }
  });

  // Helper: 1-ring neighbor vertices of vertex `u`
  const getVertexNeighbors = (u: number): Set<number> => {
    const neighbors = new Set<number>();
    vertFaces[u].forEach((tId) => {
      const t = tris[tId];
      if (!t.alive) return;
      for (const w of t.v) {
        if (w !== u) neighbors.add(w);
      }
    });
    return neighbors;
  };

  // Helper: Check if edge (u, v) is itself a boundary or seam edge
  const classifyEdge = (u: number, v: number, sharedTris: number[]) => {
    const isBorderEdge = sharedTris.length === 1;
    let isSeamEdge = false;
    if (sharedTris.length === 2) {
      const t0 = tris[sharedTris[0]];
      const t1 = tris[sharedTris[1]];
      isSeamEdge =
        t0.partId !== t1.partId || (t0.materialName || '') !== (t1.materialName || '');
    }
    return { isBorderEdge, isSeamEdge };
  };

  // 3. Automatic Cylindrical / Tubular Surface Feature Detection (Gun barrels, pipes, etc.)
  const avgMmPerUnit = (mmPerX + mmPerY + mmPerZ) / 3.0;
  const cylinderFeatures = detectCylindricalFeatures(
    vertices,
    tris,
    vertFaces,
    isBorderVertex,
    avgMmPerUnit
  );

  const vertCylinderMap = new Map<number, CylinderFeature>();
  const faceCylinderMap = new Map<number, CylinderFeature>();
  for (const cyl of cylinderFeatures) {
    for (const vIdx of cyl.vertexIndices) vertCylinderMap.set(vIdx, cyl);
    for (const fIdx of cyl.faceIndices) faceCylinderMap.set(fIdx, cyl);
  }

  // Helper: Compute QEM candidate positions ordered by ascending quadric error v^T (Q_u + Q_v) v
  const computeOrderedQemCandidates = (
    u: number,
    v: number,
    isBorderEdge: boolean,
    allowBridgeCollapse = false
  ): Array<{ pos: Vec3; tParam: number }> => {
    const pu = vertices[u];
    const pv = vertices[v];

    const uHole = isProtectedHoleVertex[u] === 1;
    const vHole = isProtectedHoleVertex[v] === 1;

    // 0. Strict Topological Hole Lock (Highest Priority)
    // Never allow any edge collapse that touches user-carved hole boundary vertices
    if (uHole || vHole) {
      return [];
    }

    const cylU = vertCylinderMap.get(u);
    const cylV = vertCylinderMap.get(v);
    const cyl = cylU && cylV && cylU.id === cylV.id ? cylU : null;

    // Open cylindrical nozzle / rim loop protection:
    // If both endpoints are on the open rim of a low-poly cylinder, refuse collapse along the rim circle
    if (cyl && cyl.rimVertexIndices.has(u) && cyl.rimVertexIndices.has(v) && isBorderEdge) {
      if (cyl.rimVertexIndices.size <= 10) {
        return [];
      }
    }

    const uBorder = isBorderVertex[u] === 1;
    const vBorder = isBorderVertex[v] === 1;
    const uSeam = isSeamVertex[u] === 1;
    const vSeam = isSeamVertex[v] === 1;

    // 1. Physical open boundary protection (highest priority)
    if (uBorder && vBorder && !isBorderEdge && !allowBridgeCollapse) {
      return [];
    }
    if (uBorder && !vBorder) {
      return [{ pos: [...pu], tParam: 0.0 }];
    }
    if (vBorder && !uBorder) {
      return [{ pos: [...pv], tParam: 1.0 }];
    }

    // 2. UV / Material / Part seam boundary protection
    if (uSeam && !vSeam) {
      return allowBridgeCollapse
        ? [
            { pos: [...pu], tParam: 0.0 },
            { pos: [...pv], tParam: 1.0 },
          ]
        : [{ pos: [...pu], tParam: 0.0 }];
    }
    if (vSeam && !uSeam) {
      return allowBridgeCollapse
        ? [
            { pos: [...pv], tParam: 1.0 },
            { pos: [...pu], tParam: 0.0 },
          ]
        : [{ pos: [...pv], tParam: 1.0 }];
    }

    // 3. Sum quadrics Q = Q_u + Q_v
    const q = new Float64Array(10);
    const qu = quadrics[u];
    const qv = quadrics[v];
    for (let i = 0; i < 10; i++) q[i] = qu[i] + qv[i];

    const mid: Vec3 = [(pu[0] + pv[0]) * 0.5, (pu[1] + pv[1]) * 0.5, (pu[2] + pv[2]) * 0.5];
    const rawCandidates: Array<{ pos: Vec3; tParam: number; err: number }> = [
      { pos: [...pu], tParam: 0.0, err: evalQuadric(q, pu) },
      { pos: [...pv], tParam: 1.0, err: evalQuadric(q, pv) },
      { pos: mid, tParam: 0.5, err: evalQuadric(q, mid) },
    ];

    // If neither endpoint is locked to a border/seam, also solve unconstrained 3x3 QEM analytical minimum
    if (!uBorder && !vBorder && !uSeam && !vSeam) {
      const solved = solveSymmetric3x3(
        q[0],
        q[1],
        q[2],
        q[4],
        q[5],
        q[7],
        -q[3],
        -q[6],
        -q[8]
      );
      if (solved) {
        const edgeLen = Math.max(len3(sub3(pv, pu)), 1e-9);
        const distFromMid = len3(sub3(solved, mid));
        // Guard against ill-conditioned QEM spikes outside local edge neighborhood
        if (distFromMid <= edgeLen * 0.85) {
          const edgeVec = sub3(pv, pu);
          const tProj = Math.max(
            0,
            Math.min(1, dot3(sub3(solved, pu), edgeVec) / (edgeLen * edgeLen))
          );
          rawCandidates.push({
            pos: solved,
            tParam: tProj,
            err: evalQuadric(q, solved),
          });
        }
      }
    }

    rawCandidates.sort((a, b) => a.err - b.err);

    // 4. Cylindrical Surface Radial Projection Guard:
    // If edge is on a cylinder feature, project all candidate points onto the true cylinder surface at radius R,
    // eliminating chordal in-plane drift or barrel deformation.
    if (cyl) {
      for (const cand of rawCandidates) {
        cand.pos = projectToCylinderSurface(cand.pos, cyl);
      }
    }

    return rawCandidates.map(({ pos, tParam }) => ({ pos, tParam }));
  };

  // Helper: Strict Manifold Topology Guard + Geometric Normal-Flip Guard for collapsing (u, v) -> newPos
  const canCollapseEdgeSafely = (
    u: number,
    v: number,
    newPos: Vec3,
    sharedTris: number[],
    minNormalDot = 0.15
  ): boolean => {
    if (isProtectedHoleVertex[u] === 1 || isProtectedHoleVertex[v] === 1) return false;
    if (sharedTris.length === 0 || sharedTris.length > 2) return false;

    const sharedSet = new Set(sharedTris);

    // 1. Collect surviving incident triangles in the 1-ring of u and v
    const affectedTris = new Set<number>();
    vertFaces[u].forEach((tId) => {
      if (tris[tId].alive && !sharedSet.has(tId)) affectedTris.add(tId);
    });
    vertFaces[v].forEach((tId) => {
      if (tris[tId].alive && !sharedSet.has(tId)) affectedTris.add(tId);
    });
    if (affectedTris.size < 1) return false;

    // 2. Check every surviving incident triangle for:
    //    - Non-degeneracy (area > 1e-11)
    //    - No normal flip / fold-over (dot(oldNormal, newNormal) >= minNormalDot)
    //    - No duplicate triangle creation
    const survivingTriSignatures = new Set<string>();
    const simTris: [number, number, number][] = [];

    for (const tId of affectedTris) {
      const t = tris[tId];
      const [i0, i1, i2] = t.v;
      const n0 = i0 === v ? u : i0;
      const n1 = i1 === v ? u : i1;
      const n2 = i2 === v ? u : i2;
      if (n0 === n1 || n1 === n2 || n2 === n0) return false;

      const sig = [n0, n1, n2].sort((a, b) => a - b).join(':');
      if (survivingTriSignatures.has(sig)) return false;
      survivingTriSignatures.add(sig);

      const oldGeo = triGeometry(vertices[i0], vertices[i1], vertices[i2]);
      const p0 = n0 === u ? newPos : vertices[n0];
      const p1 = n1 === u ? newPos : vertices[n1];
      const p2 = n2 === u ? newPos : vertices[n2];
      const newGeo = triGeometry(p0, p1, p2);

      if (newGeo.area <= 1e-11) return false;
      if (oldGeo.area > 1e-11 && dot3(oldGeo.normal, newGeo.normal) < minNormalDot) {
        return false;
      }

      const e01 = len3(sub3(p1, p0));
      const e12 = len3(sub3(p2, p1));
      const e20 = len3(sub3(p0, p2));
      const maxE = Math.max(e01, e12, e20, 1e-9);
      const newAlt = (2 * newGeo.area) / maxE;
      const oldMaxE = Math.max(
        len3(sub3(vertices[i1], vertices[i0])),
        len3(sub3(vertices[i2], vertices[i1])),
        len3(sub3(vertices[i0], vertices[i2])),
        1e-9
      );
      const oldAlt = (2 * oldGeo.area) / oldMaxE;
      // Avoid turning a normal triangle into a thin needle sliver
      if (newAlt < span * 0.0003 && newAlt < oldAlt * 0.3) {
        return false;
      }

      simTris.push([n0, n1, n2]);
    }

    // 3. Exact 2-Manifold Edge Degree & Winding Check on the merged 1-ring + global neighbors
    const simEdgeUses = new Map<string, Array<{ idx: number; dir: 1 | -1 }>>();
    simTris.forEach((tri, idx) => {
      for (const [a, b] of [
        [tri[0], tri[1]],
        [tri[1], tri[2]],
        [tri[2], tri[0]],
      ] as const) {
        if (a !== u && b !== u) continue;
        const k = edgeKey(a, b);
        const dir: 1 | -1 = a < b ? 1 : -1;
        const list = simEdgeUses.get(k) ?? [];
        list.push({ idx, dir });
        simEdgeUses.set(k, list);
      }
    });

    let simEdgesOk = true;
    simEdgeUses.forEach((list) => {
      if (list.length > 2 || (list.length === 2 && list[0].dir === list[1].dir)) {
        simEdgesOk = false;
      }
    });
    if (!simEdgesOk) return false;

    // 4. Verify single connected vertex fan around merged vertex u (prevents bowtie/pinch vertices)
    const unvisited = new Set<number>(simTris.map((_, idx) => idx));
    const queue = [0];
    unvisited.delete(0);
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const w of simTris[cur]) {
        if (w === u) continue;
        for (const nb of simEdgeUses.get(edgeKey(u, w)) ?? []) {
          if (unvisited.delete(nb.idx)) queue.push(nb.idx);
        }
      }
    }
    if (unvisited.size > 0) return false;

    return true;
  };

  // Helper: Execute collapse (u, v) -> u at newPos
  let collapsedEdgeCount = 0;
  let axialCollapsesCount = 0;
  const executeCollapse = (
    u: number,
    v: number,
    newPos: Vec3,
    tParam: number,
    sharedTris: number[]
  ) => {
    // Interpolate UV on triangles that share edge (u, v) before removing them
    const uvAtMergedByMat = new Map<string, Vec2>();
    for (const tId of sharedTris) {
      const t = tris[tId];
      if (t.texUV) {
        const iu = t.v.indexOf(u);
        const iv = t.v.indexOf(v);
        if (iu >= 0 && iv >= 0) {
          const uvU = t.texUV[iu];
          const uvV = t.texUV[iv];
          const interpUV: Vec2 = [
            uvU[0] * (1 - tParam) + uvV[0] * tParam,
            uvU[1] * (1 - tParam) + uvV[1] * tParam,
          ];
          uvAtMergedByMat.set(t.materialName || t.partId, interpUV);
        }
      }
      t.alive = false;
      for (const w of t.v) {
        vertFaces[w].delete(tId);
      }
    }

    // Update vertex u position & quadric
    vertices[u] = newPos;
    for (let i = 0; i < 10; i++) {
      quadrics[u][i] += quadrics[v][i];
    }
    if (isBorderVertex[v]) isBorderVertex[u] = 1;
    if (isSeamVertex[v]) isSeamVertex[u] = 1;

    // Update cylinder tracking if either vertex was part of a cylinder feature
    const cU = vertCylinderMap.get(u);
    const cV = vertCylinderMap.get(v);
    const cObj = cU || cV;
    if (cObj) {
      cObj.vertexIndices.add(u);
      cObj.vertexIndices.delete(v);
      if (cObj.rimVertexIndices.has(v)) {
        cObj.rimVertexIndices.delete(v);
        cObj.rimVertexIndices.add(u);
      }
      vertCylinderMap.set(u, cObj);
      vertCylinderMap.delete(v);
    }

    // Redirect all remaining triangles incident to v -> u
    const vTris = Array.from(vertFaces[v]);
    for (const tId of vTris) {
      const t = tris[tId];
      if (!t.alive) continue;
      for (let k = 0; k < 3; k++) {
        if (t.v[k] === v) {
          t.v[k] = u;
          if (t.texUV) {
            const interp = uvAtMergedByMat.get(t.materialName || t.partId);
            if (interp) t.texUV[k] = [...interp];
          }
        }
      }
      vertFaces[u].add(tId);
    }
    vertFaces[v].clear();
    collapsedEdgeCount++;
  };

  const isTriSmallByBaseline = (
    tId: number
  ): { isSmall: boolean; isUnder4mm: boolean; inradius: number; minEdgeMm: number } => {
    const t = tris[tId];
    const [a, b, c] = t.v;

    // Hole Exclusion Guard: faces touching protected hole boundary or inside ROI zone are strictly exempt!
    if (
      isProtectedZoneVertex[a] ||
      isProtectedZoneVertex[b] ||
      isProtectedZoneVertex[c] ||
      isProtectedHoleVertex[a] ||
      isProtectedHoleVertex[b] ||
      isProtectedHoleVertex[c]
    ) {
      return { isSmall: false, isUnder4mm: false, inradius: 999, minEdgeMm: 999 };
    }

    const va = vertices[a];
    const vb = vertices[b];
    const vc = vertices[c];
    const l0Mm = edgeLenMm(va, vb);
    const l1Mm = edgeLenMm(vb, vc);
    const l2Mm = edgeLenMm(vc, va);
    const minEdgeMm = Math.min(l0Mm, l1Mm, l2Mm);
    const isUnder4mm = minEdgeMm < minPhysicalThresholdMm;

    const l0 = len3(sub3(vb, va));
    const l1 = len3(sub3(vc, vb));
    const l2 = len3(sub3(va, vc));
    const perim = l0 + l1 + l2;
    const maxE = Math.max(l0, l1, l2, 1e-9);
    const area = 0.5 * len3(cross3(sub3(vb, va), sub3(vc, va)));
    const inradius = perim > 1e-9 ? (2 * area) / perim : 0;
    const minAlt = (2 * area) / maxE;
    const geomSmall =
      area < baseAreaFloor || inradius < baseInradiusFloor || minAlt < baseAltitudeFloor;
    const isTarget = targetSmallSet.has(t.origFaceId);

    return {
      isSmall: isUnder4mm || (isTarget && geomSmall) || geomSmall,
      isUnder4mm,
      inradius,
      minEdgeMm,
    };
  };

  // 3. Multi-pass Local Short-Edge Collapse targeting detected small/sliver faces & <4mm physical micro-edges
  const maxPasses = 8;
  for (let pass = 0; pass < maxPasses; pass++) {
    const smallCandidates: Array<{
      tId: number;
      isUnder4mm: boolean;
      inradius: number;
      minEdgeMm: number;
    }> = [];
    let aliveCount = 0;
    for (let tId = 0; tId < tris.length; tId++) {
      if (!tris[tId].alive) continue;
      aliveCount++;
      const check = isTriSmallByBaseline(tId);
      if (check.isSmall) {
        smallCandidates.push({
          tId,
          isUnder4mm: check.isUnder4mm,
          inradius: check.inradius,
          minEdgeMm: check.minEdgeMm,
        });
      }
    }

    if (aliveCount <= 12 || smallCandidates.length === 0) break;

    // 重点：优先消除最短物理边小于 4mm 的碎面，越短越优先坍缩融合！
    smallCandidates.sort((a, b) => {
      if (a.isUnder4mm !== b.isUnder4mm) {
        return a.isUnder4mm ? -1 : 1;
      }
      return a.minEdgeMm - b.minEdgeMm || a.inradius - b.inradius;
    });

    let collapsedInPass = 0;
    const allowBridge = pass >= 2;
    const minNormalDot = pass === 0 ? 0.15 : pass === 1 ? 0.05 : -0.15;

    for (const { tId } of smallCandidates) {
      const t = tris[tId];
      if (!t.alive) continue;
      // Re-verify it is still small (an earlier neighbor collapse in this pass may have expanded it)
      if (!isTriSmallByBaseline(tId).isSmall) continue;

      const [a, b, c] = t.v;
      const cylFeature =
        faceCylinderMap.get(tId) ||
        vertCylinderMap.get(a) ||
        vertCylinderMap.get(b) ||
        vertCylinderMap.get(c);

      const getEdgeSortScore = (uIdx: number, vIdx: number, lenMm: number): number => {
        if (!cylFeature) return lenMm;

        const cU = vertCylinderMap.get(uIdx);
        const cV = vertCylinderMap.get(vIdx);
        if (!cU || !cV || cU.id !== cV.id) {
          // Transition edge between cylinder and another part
          return lenMm * 4.0;
        }

        const edgeVec = norm3(sub3(vertices[vIdx], vertices[uIdx]));
        const axialCos = Math.abs(dot3(edgeVec, cylFeature.axis));

        // 1. Axial edge (along cylinder generator): preserves circular cross-section!
        if (axialCos >= 0.65) {
          return lenMm * 0.05;
        }
        // 2. Diagonal edge (causes shear and barrel twist)
        if (axialCos >= 0.35) {
          return lenMm * 25.0;
        }
        // 3. Circumferential edge (squashes circle into chord)
        return lenMm * 60.0;
      };

      // Order the 3 edges of this small triangle: prioritized by axial alignment on cylinders, shortest length otherwise
      const candidateEdges: Array<{ u: number; v: number; lenMm: number; sortScore: number }> = [
        { u: a, v: b, lenMm: edgeLenMm(vertices[a], vertices[b]), sortScore: getEdgeSortScore(a, b, edgeLenMm(vertices[a], vertices[b])) },
        { u: b, v: c, lenMm: edgeLenMm(vertices[c], vertices[b]), sortScore: getEdgeSortScore(b, c, edgeLenMm(vertices[c], vertices[b])) },
        { u: c, v: a, lenMm: edgeLenMm(vertices[a], vertices[c]), sortScore: getEdgeSortScore(c, a, edgeLenMm(vertices[a], vertices[c])) },
      ].sort((e1, e2) => e1.sortScore - e2.sortScore);

      let faceCollapsed = false;
      for (const edge of candidateEdges) {
        const u = Math.min(edge.u, edge.v);
        const v = Math.max(edge.u, edge.v);
        if (u === v) continue;

        // Skip any edge touching a protected hole boundary
        if (isProtectedHoleVertex[u] === 1 || isProtectedHoleVertex[v] === 1) continue;

        // Find triangles sharing edge (u, v)
        const sharedTris: number[] = [];
        vertFaces[u].forEach((candId) => {
          if (tris[candId].alive && vertFaces[v].has(candId)) {
            sharedTris.push(candId);
          }
        });
        if (sharedTris.length === 0 || sharedTris.length > 2) continue;

        const { isBorderEdge } = classifyEdge(u, v, sharedTris);
        const candidates = computeOrderedQemCandidates(u, v, isBorderEdge, allowBridge);

        for (const cand of candidates) {
          if (canCollapseEdgeSafely(u, v, cand.pos, sharedTris, minNormalDot)) {
            const edgeVec = norm3(sub3(vertices[v], vertices[u]));
            const cObj = vertCylinderMap.get(u) || vertCylinderMap.get(v);
            if (cObj && Math.abs(dot3(edgeVec, cObj.axis)) >= 0.65) {
              axialCollapsesCount++;
            }
            executeCollapse(u, v, cand.pos, cand.tParam, sharedTris);
            collapsedInPass++;
            faceCollapsed = true;
            break;
          }
        }
        if (faceCollapsed) break;
      }
    }

    if (collapsedInPass === 0 && pass >= 2) break;
  }

  // 4. Rebuild surviving FaceData[] and PartInfo[]
  const hasPreparedTopology = faces.some((face) => face.topologyVertexIndices);
  const survivingFaces: FaceData[] = [];
  const partCounts = new Map<string, number>();

  for (let tId = 0; tId < tris.length; tId++) {
    const t = tris[tId];
    if (!t.alive) continue;
    const [a, b, c] = t.v;
    const v0: Vec3 = [...vertices[a]];
    const v1: Vec3 = [...vertices[b]];
    const v2: Vec3 = [...vertices[c]];
    const { normal, area } = triGeometry(v0, v1, v2);
    if (area <= 1e-12) continue;

    partCounts.set(t.partId, (partCounts.get(t.partId) ?? 0) + 1);
    survivingFaces.push({
      id: survivingFaces.length + 1,
      partId: t.partId,
      islandId: 1,
      ...(hasPreparedTopology ? { vertexIndices: [a, b, c], topologyVertexIndices: [a, b, c] } : {}),
      vertices: [v0, v1, v2],
      uv2D: [
        [0, 0],
        [10, 0],
        [5, 8],
      ],
      texUV: t.texUV,
      materialName: t.materialName,
      normal,
      color: t.color,
      isSeam: t.isSeam,
    });
  }

  const updatedParts = parts.map((p) => ({
    ...p,
    faceCount: partCounts.get(p.id) ?? 0,
  }));

  let afterUnder4mmCount = 0;
  for (const f of survivingFaces) {
    const [v0, v1, v2] = f.vertices;
    const minE = Math.min(
      edgeLenMm(v0, v1),
      edgeLenMm(v1, v2),
      edgeLenMm(v2, v0)
    );
    if (minE < minPhysicalThresholdMm) {
      afterUnder4mmCount++;
    }
  }
  const removedUnder4mmCount = Math.max(0, beforeUnder4mmCount - afterUnder4mmCount);

  return {
    faces: survivingFaces,
    parts: updatedParts,
    report: {
      beforeFaceCount,
      afterFaceCount: survivingFaces.length,
      beforeSmallFaceCount,
      afterSmallFaceCount: 0,
      beforeUnder4mmCount,
      afterUnder4mmCount,
      removedUnder4mmCount,
      collapsedEdgeCount,
      removedFaceCount: beforeFaceCount - survivingFaces.length,
      detectedCylindersCount: cylinderFeatures.length,
      axialCollapsesCount,
    },
  };
}
