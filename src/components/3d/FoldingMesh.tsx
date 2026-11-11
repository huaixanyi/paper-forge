'use client';

import React, { useMemo, useRef, useEffect } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useEditorStore } from '@/store/useEditorStore';
import { FoldEdgeKind } from '@/types/model';

interface RigidFaceFrame {
  faceId: number;
  islandId: number;
  partId: string;
  color: string;
  // Local vertices relative to flat centroid
  localVerts: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  vertsFlat: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  verts3D: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  // 3D & Flat centers
  centerFlat: THREE.Vector3;
  center3D: THREE.Vector3;
  // Relative rotation quaternion from flat to 3D
  qRel: THREE.Quaternion;
  // Normal in 3D
  normal3D: THREE.Vector3;
  // Texture UVs if available
  uvs?: [[number, number], [number, number], [number, number]];
  // Edge kinds
  edgeTypes?: FoldEdgeKind[];
}

function computeTriangleBasis(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
  const o = new THREE.Vector3().add(a).add(b).add(c).divideScalar(3);
  const ex = new THREE.Vector3().subVectors(b, a).normalize();
  if (ex.lengthSq() < 1e-10) ex.set(1, 0, 0);

  const rawNormal = new THREE.Vector3().crossVectors(
    new THREE.Vector3().subVectors(b, a),
    new THREE.Vector3().subVectors(c, a)
  );
  let ez = rawNormal.normalize();
  if (ez.lengthSq() < 1e-10) ez.set(0, 0, 1);

  const ey = new THREE.Vector3().crossVectors(ez, ex).normalize();
  const rot = new THREE.Matrix4().makeBasis(ex, ey, ez);
  const q = new THREE.Quaternion().setFromRotationMatrix(rot);
  return { o, q, ez };
}

export const FoldingMesh: React.FC = () => {
  const faces = useEditorStore((s) => s.faces);
  const islands = useEditorStore((s) => s.islands);
  const parts = useEditorStore((s) => s.parts);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const selectedPartId = useEditorStore((s) => s.selectedPartId);
  const foldingProgress = useEditorStore((s) => s.foldingProgress);
  const isFoldingPlaying = useEditorStore((s) => s.isFoldingPlaying);
  const foldingMode = useEditorStore((s) => s.foldingMode);
  const foldingSpeed = useEditorStore((s) => s.foldingSpeed);
  const setFoldingProgress = useEditorStore((s) => s.setFoldingProgress);
  const wireframe = useEditorStore((s) => s.wireframe);
  const colorMode = useEditorStore((s) => s.colorMode);
  const materials = useEditorStore((s) => s.materials);
  const mtlMaterials = useEditorStore((s) => s.mtlMaterials);

  const meshRef = useRef<THREE.Mesh>(null);
  const linesRef = useRef<THREE.LineSegments>(null);

  // Play animation direction ref: 1 for forward (fold), -1 for backward (unfold)
  const animDirectionRef = useRef<number>(1);
  const pauseTimerRef = useRef<number>(0);

  // Visible part IDs lookup
  const visibleParts = useMemo(() => {
    return new Set(parts.filter((p) => p.visible).map((p) => p.id));
  }, [parts]);

  // Precompute rigid kinematics frames for each face in each island
  const { rigidFrames, foldEdges } = useMemo(() => {
    if (!faces || faces.length === 0 || !islands || islands.length === 0) {
      return { rigidFrames: [], foldEdges: [] };
    }

    const frames: RigidFaceFrame[] = [];
    const edgesList: {
      faceA: number;
      faceB?: number;
      v0Idx: number;
      v1Idx: number;
      kind: 'cut' | 'mountain' | 'valley';
    }[] = [];

    // Map faces by ID
    const faceMap = new Map<number, (typeof faces)[0]>();
    faces.forEach((f) => faceMap.set(f.id, f));

    // Part color map
    const partColorMap = new Map<string, string>();
    parts.forEach((p) => partColorMap.set(p.id, p.color));

    islands.forEach((isl) => {
      const islFaces = isl.faceIds
        .map((id) => faceMap.get(id)!)
        .filter((f) => f && visibleParts.has(f.partId));

      if (islFaces.length === 0) return;

      // Find root face (largest area in 3D)
      let rootFace = islFaces[0];
      let maxArea = -1;
      islFaces.forEach((f) => {
        const v0 = new THREE.Vector3(...f.vertices[0]);
        const v1 = new THREE.Vector3(...f.vertices[1]);
        const v2 = new THREE.Vector3(...f.vertices[2]);
        const a = new THREE.Vector3().crossVectors(
          new THREE.Vector3().subVectors(v1, v0),
          new THREE.Vector3().subVectors(v2, v0)
        ).length() * 0.5;
        if (a > maxArea) {
          maxArea = a;
          rootFace = f;
        }
      });

      // Root face 3D basis
      const r3A = new THREE.Vector3(...rootFace.vertices[0]);
      const r3B = new THREE.Vector3(...rootFace.vertices[1]);
      const r3C = new THREE.Vector3(...rootFace.vertices[2]);
      const r3Basis = computeTriangleBasis(r3A, r3B, r3C);

      // Root face 2D basis
      const r2A = rootFace.uv2D[0];
      const r2B = rootFace.uv2D[1];
      const ex2d = new THREE.Vector2(r2B[0] - r2A[0], r2B[1] - r2A[1]).normalize();
      if (ex2d.lengthSq() < 1e-10) ex2d.set(1, 0);
      const ey2d = new THREE.Vector2(-ex2d.y, ex2d.x);

      // 3D tangent vectors for root face
      const ex3d = new THREE.Vector3().subVectors(r3B, r3A).normalize();
      if (ex3d.lengthSq() < 1e-10) ex3d.set(1, 0, 0);
      const ez3d = r3Basis.ez.clone();
      const ey3d = new THREE.Vector3().crossVectors(ez3d, ex3d).normalize();

      // Scale ratio from 2D pixel space to 3D unit space
      const len3D = r3A.distanceTo(r3B);
      const len2D = Math.hypot(r2B[0] - r2A[0], r2B[1] - r2A[1]);
      const scale2DTo3D = len3D / Math.max(len2D, 1e-6);

      // Mapping function from 2D coordinates to root tangent plane in 3D
      const map2DToRootPlane = (p2d: [number, number]): THREE.Vector3 => {
        const dx = (p2d[0] - r2A[0]) * scale2DTo3D;
        const dy = (p2d[1] - r2A[1]) * scale2DTo3D;
        const u = dx * ex2d.x + dy * ex2d.y;
        const v = dx * ey2d.x + dy * ey2d.y;
        return new THREE.Vector3()
          .copy(r3A)
          .addScaledVector(ex3d, u)
          .addScaledVector(ey3d, v);
      };

      // Process each face in this island
      islFaces.forEach((f) => {
        const v3A = new THREE.Vector3(...f.vertices[0]);
        const v3B = new THREE.Vector3(...f.vertices[1]);
        const v3C = new THREE.Vector3(...f.vertices[2]);
        const basis3D = computeTriangleBasis(v3A, v3B, v3C);

        const vFlatA = map2DToRootPlane(f.uv2D[0]);
        const vFlatB = map2DToRootPlane(f.uv2D[1]);
        const vFlatC = map2DToRootPlane(f.uv2D[2]);
        const basisFlat = computeTriangleBasis(vFlatA, vFlatB, vFlatC);

        // Relative quaternion from flat to 3D: qRel = q3D * (qFlat)^-1
        const qFlatInv = basisFlat.q.clone().invert();
        const qRel = basis3D.q.clone().multiply(qFlatInv);

        // Local vectors relative to flat centroid
        const localVerts: [THREE.Vector3, THREE.Vector3, THREE.Vector3] = [
          vFlatA.clone().sub(basisFlat.o),
          vFlatB.clone().sub(basisFlat.o),
          vFlatC.clone().sub(basisFlat.o),
        ];

        let col = f.color || partColorMap.get(f.partId) || '#C19D76';
        if (colorMode === 'material') {
          const mDef = f.materialName ? mtlMaterials[f.materialName] : undefined;
          if (mDef?.kdColor) {
            col = mDef.kdColor;
          } else if (materials.furMain) {
            col = materials.furMain;
          }
        }

        frames.push({
          faceId: f.id,
          islandId: isl.id,
          partId: f.partId,
          color: col,
          localVerts,
          vertsFlat: [vFlatA, vFlatB, vFlatC],
          verts3D: [v3A, v3B, v3C],
          centerFlat: basisFlat.o,
          center3D: basis3D.o,
          qRel,
          normal3D: basis3D.ez,
          uvs: f.texUV as any,
          edgeTypes: f.edgeTypes,
        });
      });
    });

    return { rigidFrames: frames, foldEdges: edgesList };
  }, [faces, islands, parts, visibleParts, colorMode, materials, mtlMaterials]);

  // BufferGeometry allocations
  const { geometry, edgesGeometry } = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const count = rigidFrames.length;
    const pos = new Float32Array(count * 9);
    const colors = new Float32Array(count * 9);
    const normals = new Float32Array(count * 9);

    const cHelper = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const f = rigidFrames[i];
      cHelper.set(f.color);
      for (let v = 0; v < 3; v++) {
        colors[i * 9 + v * 3 + 0] = cHelper.r;
        colors[i * 9 + v * 3 + 1] = cHelper.g;
        colors[i * 9 + v * 3 + 2] = cHelper.b;
      }
    }

    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));

    // Edges geometry (for mountain / valley / cut lines in 3D)
    const eGeo = new THREE.BufferGeometry();
    const ePos = new Float32Array(count * 18); // 3 edges * 2 vertices * 3 coords
    const eColors = new Float32Array(count * 18);
    eGeo.setAttribute('position', new THREE.BufferAttribute(ePos, 3));
    eGeo.setAttribute('color', new THREE.BufferAttribute(eColors, 3));

    return { geometry: geo, edgesGeometry: eGeo };
  }, [rigidFrames]);

  useEffect(() => {
    return () => {
      geometry?.dispose();
      edgesGeometry?.dispose();
    };
  }, [geometry, edgesGeometry]);

  // Update geometry vertices based on progress t
  const updateKinematics = (t: number) => {
    if (!geometry || rigidFrames.length === 0) return;

    const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
    const normAttr = geometry.getAttribute('normal') as THREE.BufferAttribute;
    const ePosAttr = edgesGeometry.getAttribute('position') as THREE.BufferAttribute;
    const eColAttr = edgesGeometry.getAttribute('color') as THREE.BufferAttribute;

    const posArray = posAttr.array as Float32Array;
    const normArray = normAttr.array as Float32Array;
    const ePosArray = ePosAttr.array as Float32Array;
    const eColArray = eColAttr.array as Float32Array;

    const curO = new THREE.Vector3();
    const curQ = new THREE.Quaternion();
    const curV = new THREE.Vector3();
    const qIdentity = new THREE.Quaternion();
    const triVerts: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

    const isFocusSingle = foldingMode === 'selected' && selectedIslandId !== null;

    // Mountain fold: Bright Orange (#F59E0B)
    // Valley fold: Electric Cyan (#38BDF8)
    // Cut edge: Dark Slate (#1E293B)
    const colorMountain = new THREE.Color('#F59E0B');
    const colorValley = new THREE.Color('#38BDF8');
    const colorCut = new THREE.Color('#1E293B');

    let edgePointer = 0;

    for (let i = 0; i < rigidFrames.length; i++) {
      const f = rigidFrames[i];
      const isTarget = !isFocusSingle || f.islandId === selectedIslandId;

      // When in single island mode, non-target islands can stay in folded state or faint
      const effectiveT = isTarget ? t : 1.0;

      // Interpolate center & quaternion
      curO.lerpVectors(f.centerFlat, f.center3D, effectiveT);
      curQ.slerpQuaternions(qIdentity, f.qRel, effectiveT);

      // Add a slight outward blossoming offset during unfold for rich spatial layering
      const blossomOffset = (1.0 - effectiveT) * effectiveT * 0.15;
      curO.addScaledVector(f.normal3D, blossomOffset);

      // Compute current 3 transformed vertices
      for (let v = 0; v < 3; v++) {
        if (effectiveT >= 0.999) {
          curV.copy(f.verts3D[v]);
        } else if (effectiveT <= 0.001) {
          curV.copy(f.vertsFlat[v]);
        } else {
          curV.copy(f.localVerts[v]).applyQuaternion(curQ).add(curO);
          curV.lerp(f.verts3D[v], effectiveT * effectiveT);
        }
        triVerts[v].copy(curV);

        const idx = i * 9 + v * 3;
        posArray[idx + 0] = curV.x;
        posArray[idx + 1] = curV.y;
        posArray[idx + 2] = curV.z;
      }

      // Compute flat face normal for crisp low-poly paper look
      const edge1 = new THREE.Vector3().subVectors(triVerts[1], triVerts[0]);
      const edge2 = new THREE.Vector3().subVectors(triVerts[2], triVerts[0]);
      const faceNorm = new THREE.Vector3().crossVectors(edge1, edge2).normalize();

      for (let v = 0; v < 3; v++) {
        const idx = i * 9 + v * 3;
        normArray[idx + 0] = faceNorm.x;
        normArray[idx + 1] = faceNorm.y;
        normArray[idx + 2] = faceNorm.z;
      }

      // Populate dynamic fold edges (Mountain / Valley / Cut lines)
      const eTypes = f.edgeTypes || ['cut', 'mountain', 'valley'];
      for (let e = 0; e < 3; e++) {
        const pA = triVerts[e];
        const pB = triVerts[(e + 1) % 3];
        const kind = eTypes[e] || 'cut';

        if (kind === 'flat') continue; // Hide coplanar diagonals

        const pCol = kind === 'mountain' ? colorMountain : kind === 'valley' ? colorValley : colorCut;

        // pA
        ePosArray[edgePointer * 3 + 0] = pA.x;
        ePosArray[edgePointer * 3 + 1] = pA.y;
        ePosArray[edgePointer * 3 + 2] = pA.z;
        eColArray[edgePointer * 3 + 0] = pCol.r;
        eColArray[edgePointer * 3 + 1] = pCol.g;
        eColArray[edgePointer * 3 + 2] = pCol.b;
        edgePointer++;

        // pB
        ePosArray[edgePointer * 3 + 0] = pB.x;
        ePosArray[edgePointer * 3 + 1] = pB.y;
        ePosArray[edgePointer * 3 + 2] = pB.z;
        eColArray[edgePointer * 3 + 0] = pCol.r;
        eColArray[edgePointer * 3 + 1] = pCol.g;
        eColArray[edgePointer * 3 + 2] = pCol.b;
        edgePointer++;
      }
    }

    // Zero out remaining edges
    for (let p = edgePointer * 3; p < ePosArray.length; p++) {
      ePosArray[p] = 0;
      eColArray[p] = 0;
    }

    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    ePosAttr.needsUpdate = true;
    eColAttr.needsUpdate = true;
  };

  // Run initial geometry update on load or frame change
  useEffect(() => {
    updateKinematics(foldingProgress);
  }, [foldingProgress, rigidFrames, foldingMode, selectedIslandId]);

  // Animation frame loop when isFoldingPlaying is active
  useFrame((_, delta) => {
    if (!isFoldingPlaying) return;

    if (pauseTimerRef.current > 0) {
      pauseTimerRef.current -= delta;
      return;
    }

    const step = delta * 0.42 * foldingSpeed;
    let nextP = foldingProgress + step * animDirectionRef.current;

    if (nextP >= 1.0) {
      nextP = 1.0;
      animDirectionRef.current = -1; // Reverse to unfold
      pauseTimerRef.current = 0.8; // Pause at folded state for 0.8s
    } else if (nextP <= 0.0) {
      nextP = 0.0;
      animDirectionRef.current = 1; // Reverse to fold
      pauseTimerRef.current = 0.5; // Pause at unfolded flat state for 0.5s
    }

    setFoldingProgress(nextP);
    updateKinematics(nextP);
  });

  return (
    <group>
      {/* Dynamic Folding Mesh with Crisp Lighting */}
      <mesh ref={meshRef} geometry={geometry} castShadow receiveShadow>
        <meshStandardMaterial
          vertexColors
          roughness={0.48}
          metalness={0.06}
          side={THREE.DoubleSide}
          wireframe={wireframe}
          flatShading
        />
      </mesh>

      {/* 3D Fold Edges Highlight (Mountain / Valley / Cut) */}
      <lineSegments ref={linesRef} geometry={edgesGeometry}>
        <lineBasicMaterial vertexColors linewidth={2} transparent opacity={0.92} />
      </lineSegments>
    </group>
  );
};
