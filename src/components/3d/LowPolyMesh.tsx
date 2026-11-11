'use client';

import React, { useMemo, useRef, useState, useEffect } from 'react';
import * as THREE from 'three';
import { ThreeEvent } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { getObjInspectionEdges, objInspectionEdgeVisible } from '@/utils/objInspection';
import { useEditorStore } from '@/store/useEditorStore';
import { FaceData, PartInfo } from '@/types/model';
import { samePatch, topologyVertexKey } from '@/utils/objPatches';
import { triangulatePolygon3D } from '@/utils/meshTriangulation';

function computeBarycentric(
  p: [number, number, number],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number]
): [number, number, number] {
  const v0 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const v2 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const d00 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2];
  const d01 = v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2];
  const d11 = v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2];
  const d20 = v2[0] * v0[0] + v2[1] * v0[1] + v2[2] * v0[2];
  const d21 = v2[0] * v1[0] + v2[1] * v1[1] + v2[2] * v1[2];
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) < 1e-9) return [0.333, 0.333, 0.334];
  const v = (d11 * d20 - d01 * d21) / denom;
  const w = (d00 * d21 - d01 * d20) / denom;
  const u = 1 - v - w;
  return [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v)), Math.max(0, Math.min(1, w))];
}

export const LowPolyMesh: React.FC = () => {
  const modelName = useEditorStore((s) => s.modelName);
  const faces = useEditorStore((s) => s.faces);
  const parts = useEditorStore((s) => s.parts);
  const activeStep = useEditorStore((s) => s.activeStep);
  const selectedFaceId = useEditorStore((s) => s.selectedFaceId);
  const selectedPartId = useEditorStore((s) => s.selectedPartId);
  const wireframe = useEditorStore((s) => s.wireframe);
  const colorMode = useEditorStore((s) => s.colorMode);
  const highlightSmallFaces = useEditorStore((s) => s.highlightSmallFaces);
  const smallFaceIds = useEditorStore((s) => s.smallFaceIds);
  const materials = useEditorStore((s) => s.materials);
  const mtlMaterials = useEditorStore((s) => s.mtlMaterials);
  const textureUrl = useEditorStore((s) => s.textureUrl);
  const texturePreset = useEditorStore((s) => s.texturePreset);
  const customSeamSegments = useEditorStore((s) => s.customSeamSegments);
  const selectFace = useEditorStore((s) => s.selectFace);
  const setHoveredFace = useEditorStore((s) => s.setHoveredFace);
  const modelStats = useEditorStore((s) => s.modelStats);

  // Hardware Socket & Physical Eye Fitting Tool
  const hardwareSockets = useEditorStore((s) => s.hardwareSockets);
  const isHardwareToolActive = useEditorStore((s) => s.isHardwareToolActive);
  const selectedSocketId = useEditorStore((s) => s.selectedSocketId);
  const setSelectedSocketId = useEditorStore((s) => s.setSelectedSocketId);
  const activeHardwareConfig = useEditorStore((s) => s.activeHardwareConfig);
  const addHardwareSocket = useEditorStore((s) => s.addHardwareSocket);

  // Eye Face Elimination / Carving Tool
  const isEyeCarvingActive = useEditorStore((s) => s.isEyeCarvingActive);
  const carveRadiusMm = useEditorStore((s) => s.carveRadiusMm);
  const symmetricCarve = useEditorStore((s) => s.symmetricCarve);
  const deleteEyeFaces = useEditorStore((s) => s.deleteEyeFaces);
  const hoveredFaceId = useEditorStore((s) => s.hoveredFaceId);
  const hoveredDeletedFaceId = useEditorStore((s) => s.hoveredDeletedFaceId);
  const deletedFacesBackup = useEditorStore((s) => s.deletedFacesBackup);
  const importedModelSnapshot = useEditorStore((s) => s.importedModelSnapshot);
  const isPreviewingOriginalModel = useEditorStore((s) => s.isPreviewingOriginalModel);
  const objManufacturing = useEditorStore((s) => s.objManufacturing);
  const objInspectionMode = useEditorStore((s) => s.objInspectionMode);
  const objInspectionEdgeId = useEditorStore((s) => s.objInspectionEdgeId);
  const selectObjInspectionEdge = useEditorStore((s) => s.selectObjInspectionEdge);
  const inspectionActive = objInspectionMode !== 'off' && !isPreviewingOriginalModel && !isEyeCarvingActive && !isHardwareToolActive;
  const inspectionEdges = useMemo(() => getObjInspectionEdges(faces, objManufacturing), [faces, objManufacturing]);

  // Effective faces and parts: switches to original un-decimated imported snapshot in preview mode
  const effectiveFaces = useMemo(() => {
    if (isPreviewingOriginalModel && importedModelSnapshot) {
      if (importedModelSnapshot.rawOriginalFaces && importedModelSnapshot.rawOriginalFaces.length > 0) {
        return importedModelSnapshot.rawOriginalFaces;
      }
      if (importedModelSnapshot.faces && importedModelSnapshot.faces.length > 0) {
        return importedModelSnapshot.faces;
      }
    }
    return faces;
  }, [isPreviewingOriginalModel, importedModelSnapshot, faces]);

  const effectiveParts = useMemo(() => {
    let baseParts = parts;
    if (isPreviewingOriginalModel && importedModelSnapshot?.parts && importedModelSnapshot.parts.length > 0) {
      baseParts = importedModelSnapshot.parts;
    }
    // Ensure all partIds in effectiveFaces are included and visible
    const existingIds = new Set(baseParts.map((p) => p.id));
    const missingPartIds = new Set<string>();
    effectiveFaces.forEach((f) => {
      if (!existingIds.has(f.partId)) {
        missingPartIds.add(f.partId);
      }
    });
    if (missingPartIds.size > 0) {
      const extraParts: PartInfo[] = Array.from(missingPartIds).map((pId) => ({
        id: pId,
        name: '原始模型主体',
        color: '#4B9CD3',
        visible: true,
        faceCount: 0,
      }));
      return [...baseParts, ...extraParts];
    }
    return baseParts;
  }, [isPreviewingOriginalModel, importedModelSnapshot, parts, effectiveFaces]);

  const meshRef = useRef<THREE.Mesh>(null);
  const [texture, setTexture] = useState<THREE.Texture | null>(null);

  // Load uploaded custom texture with auto-dispose cleanup
  useEffect(() => {
    if (!textureUrl) {
      setTexture((prev) => {
        if (prev) prev.dispose();
        return null;
      });
      return;
    }
    let isCurrent = true;
    const loader = new THREE.TextureLoader();
    let createdTex: THREE.Texture | null = null;
    loader.load(
      textureUrl,
      (tex) => {
        if (!isCurrent) {
          tex.dispose();
          return;
        }
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        createdTex = tex;
        setTexture((prev) => {
          if (prev && prev !== tex) prev.dispose();
          return tex;
        });
      },
      undefined,
      (err) => console.error('[LowPolyMesh] Error loading texture:', err)
    );
    return () => {
      isCurrent = false;
      if (createdTex) {
        createdTex.dispose();
      }
    };
  }, [textureUrl]);

  // Visible part IDs lookup
  const visibleParts = useMemo(() => {
    return new Set(effectiveParts.filter((p) => p.visible).map((p) => p.id));
  }, [effectiveParts]);

  // Part color lookup map
  const partColorMap = useMemo(() => {
    const map = new Map<string, string>();
    effectiveParts.forEach((p) => map.set(p.id, p.color));
    return map;
  }, [effectiveParts]);

  const smallFaceSet = useMemo(() => new Set(smallFaceIds), [smallFaceIds]);
  const hasObjPatches = useMemo(() => effectiveFaces.some((face) =>
    face.objSourceFaceId !== undefined && face.patchId !== undefined
  ), [effectiveFaces]);

  // Construct BufferGeometry from faces data (splitting textured vs solid faces when needed)
  const { solidGeo, solidFaceMap, texturedGeo, texturedFaceMap, wireframeGeo, smallFacesGeo } = useMemo(() => {
    const sGeo = new THREE.BufferGeometry();
    const sPositions: number[] = [];
    const sColors: number[] = [];
    const sNormals: number[] = [];
    const sUvs: number[] = [];
    const sFaceMap: number[] = [];

    const tGeo = new THREE.BufferGeometry();
    const tPositions: number[] = [];
    const tColors: number[] = [];
    const tNormals: number[] = [];
    const tUvs: number[] = [];
    const tFaceMap: number[] = [];

    const wGeo = new THREE.BufferGeometry();
    const wPositions: number[] = [];

    const smGeo = new THREE.BufferGeometry();
    const smPositions: number[] = [];

    const colorHelper = new THREE.Color();
    const isMaterialMode = colorMode === 'material';
    const hasMtlDefs = Object.keys(mtlMaterials).length > 0;

    const edgeSet = new Set<string>();
    const objEdges = new Map<string, { face: FaceData; corner: number; a: string; b: string }[]>();

    effectiveFaces.forEach((f) => {
      if (!visibleParts.has(f.partId)) return;

      const vs = f.vertices;
      const count = vs ? vs.length : 0;
      if (count < 3) return;

      const normal: [number, number, number] =
        Array.isArray(f.normal) && f.normal.length === 3 ? f.normal : [0, 1, 0];

      for (let k = 0; k < count; k++) {
        const pA = vs[k];
        const pB = vs[(k + 1) % count];
        if (f.objSourceFaceId !== undefined && f.vertexIndices) {
          const a = topologyVertexKey(f, k);
          const b = topologyVertexKey(f, (k + 1) % count);
          const key = a < b ? `${a}|${b}` : `${b}|${a}`;
          const use = { face: f, corner: k, a, b };
          const uses = objEdges.get(key);
          if (uses) uses.push(use);
          else objEdges.set(key, [use]);
          continue;
        }
        const key =
          pA[0] < pB[0] ||
          (pA[0] === pB[0] &&
            (pA[1] < pB[1] || (pA[1] === pB[1] && pA[2] < pB[2])))
            ? `${pA[0].toFixed(3)}_${pA[1].toFixed(3)}_${pA[2].toFixed(3)}|${pB[0].toFixed(3)}_${pB[1].toFixed(3)}_${pB[2].toFixed(3)}`
            : `${pB[0].toFixed(3)}_${pB[1].toFixed(3)}_${pB[2].toFixed(3)}|${pA[0].toFixed(3)}_${pA[1].toFixed(3)}_${pA[2].toFixed(3)}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          wPositions.push(...pA, ...pB);
        }
      }

      const isSmall = smallFaceSet.has(f.id);

      // Helper to compute UV coordinate for vertex
      const getVertexUV = (
        vert: [number, number, number],
        vertIdx: number
      ): [number, number] => {
        const uv = f.texUV?.[vertIdx];
        if (uv) return uv;
        const absX = Math.abs(normal[0]);
        const absY = Math.abs(normal[1]);
        const absZ = Math.abs(normal[2]);
        if (absX >= absY && absX >= absZ) {
          return [vert[2], vert[1]];
        } else if (absY >= absX && absY >= absZ) {
          return [vert[0], vert[2]];
        } else {
          return [vert[0], vert[1]];
        }
      };

      const mtlDef = f.materialName ? mtlMaterials[f.materialName] : undefined;
      const isExplicitWhiteOrSolid =
        !mtlDef?.mapKd &&
        (f.materialName === 'white_area' ||
          Boolean(f.materialName && /white|blank|solid/i.test(f.materialName)) ||
          Boolean(f.texUV && f.texUV[0] && f.texUV[0][0] < 0));

      const useTextureForFace =
        isMaterialMode &&
        Boolean(texture) &&
        !isExplicitWhiteOrSolid &&
        (mtlDef ? Boolean(mtlDef.mapKd) : Boolean(f.texUV));

      let hexColor = partColorMap.get(f.partId) || f.color;
      if (isMaterialMode) {
        if (isExplicitWhiteOrSolid || mtlDef?.kdColor?.toLowerCase() === '#ffffff') {
          hexColor = '#FFFFFF';
        } else if (mtlDef?.kdColor) {
          hexColor = mtlDef.kdColor;
        } else if (f.partId === 'ears' || f.partId === 'part_002') {
          hexColor = materials.earInner || materials.furMain;
        } else {
          hexColor = materials.furMain || '#C19D76';
        }
      }

      for (const [a, b, c] of triangulatePolygon3D(vs)) {
        const v0 = vs[a];
        const v1 = vs[b];
        const v2 = vs[c];

        if (highlightSmallFaces && isSmall) {
          smPositions.push(...v0, ...v1, ...v2);
        }

        const uv0 = getVertexUV(v0, a);
        const uv1 = getVertexUV(v1, b);
        const uv2 = getVertexUV(v2, c);

        if (useTextureForFace && !highlightSmallFaces) {
          tPositions.push(...v0, ...v1, ...v2);
          tUvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
          colorHelper.set('#FFFFFF');
          if (activeStep !== 1 && selectedPartId && f.partId !== selectedPartId) {
            colorHelper.multiplyScalar(0.65);
          }
          tColors.push(colorHelper.r, colorHelper.g, colorHelper.b);
          tColors.push(colorHelper.r, colorHelper.g, colorHelper.b);
          tColors.push(colorHelper.r, colorHelper.g, colorHelper.b);
          tNormals.push(...normal, ...normal, ...normal);
          tFaceMap.push(f.id);
        } else {
          sPositions.push(...v0, ...v1, ...v2);
          sUvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);

          if (highlightSmallFaces) {
            if (isSmall) {
              colorHelper.set('#FF4D4F');
            } else {
              colorHelper.set(hexColor);
              colorHelper.multiplyScalar(0.16);
            }
          } else {
            colorHelper.set(hexColor);
            if (selectedPartId && f.partId !== selectedPartId) {
              colorHelper.multiplyScalar(0.3);
            } else if (selectedPartId && f.partId === selectedPartId) {
              colorHelper.offsetHSL(0, 0.08, 0.08);
            }
          }

          sColors.push(colorHelper.r, colorHelper.g, colorHelper.b);
          sColors.push(colorHelper.r, colorHelper.g, colorHelper.b);
          sColors.push(colorHelper.r, colorHelper.g, colorHelper.b);
          sNormals.push(...normal, ...normal, ...normal);
          sFaceMap.push(f.id);
        }
      }
    });

    for (const uses of objEdges.values()) {
      if (uses.length === 2 && uses[0].a === uses[1].b && uses[0].b === uses[1].a &&
          samePatch(uses[0].face, uses[1].face) &&
          uses.every(({ face, corner }) => face.patchKind === 'planar' && face.foldLineHidden?.[corner] && face.edgeTypes?.[corner] !== 'cut')) continue;
      const { face, corner } = uses[0];
      wPositions.push(...face.vertices[corner], ...face.vertices[(corner + 1) % face.vertices.length]);
    }

    sGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPositions, 3));
    sGeo.setAttribute('color', new THREE.Float32BufferAttribute(sColors, 3));
    sGeo.setAttribute('normal', new THREE.Float32BufferAttribute(sNormals, 3));
    sGeo.setAttribute('uv', new THREE.Float32BufferAttribute(sUvs, 2));

    tGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPositions, 3));
    tGeo.setAttribute('color', new THREE.Float32BufferAttribute(tColors, 3));
    tGeo.setAttribute('normal', new THREE.Float32BufferAttribute(tNormals, 3));
    tGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tUvs, 2));

    wGeo.setAttribute('position', new THREE.Float32BufferAttribute(wPositions, 3));

    if (smPositions.length > 0) {
      smGeo.setAttribute('position', new THREE.Float32BufferAttribute(smPositions, 3));
      smGeo.computeVertexNormals();
    }

    return {
      solidGeo: sGeo,
      solidFaceMap: sFaceMap,
      texturedGeo: tGeo,
      texturedFaceMap: tFaceMap,
      wireframeGeo: wGeo,
      smallFacesGeo: smPositions.length > 0 ? smGeo : null,
    };
  }, [effectiveFaces, visibleParts, partColorMap, smallFaceSet, highlightSmallFaces, materials, mtlMaterials, texture, activeStep, texturePreset, selectedPartId, colorMode]);

  // Build 3D closed-loop attachment seam lines from SEGA boundaryEdges
  const { allSeamLinesGeo, activePartSeamLinesGeo } = useMemo(() => {
    const allPos: number[] = [];
    const activePos: number[] = [];

    parts.forEach((p) => {
      if (!p.visible || !p.boundaryEdges || p.boundaryEdges.length === 0) return;
      for (const [pA, pB] of p.boundaryEdges) {
        allPos.push(...pA, ...pB);
        if (selectedPartId && p.id === selectedPartId) {
          activePos.push(...pA, ...pB);
        }
      }
    });

    const allGeo =
      allPos.length > 0
        ? new THREE.BufferGeometry().setAttribute(
            'position',
            new THREE.Float32BufferAttribute(allPos, 3)
          )
        : null;

    const activeGeo =
      activePos.length > 0
        ? new THREE.BufferGeometry().setAttribute(
            'position',
            new THREE.Float32BufferAttribute(activePos, 3)
          )
        : null;

    return { allSeamLinesGeo: allGeo, activePartSeamLinesGeo: activeGeo };
  }, [parts, selectedPartId]);

  // Custom User-Applied Seam Cuts (Spine / Belly natural seamlines)
  const customSeamLinesGeo = useMemo(() => {
    if (!customSeamSegments || customSeamSegments.length === 0) return null;
    const pos: number[] = [];
    for (const [pA, pB] of customSeamSegments) {
      pos.push(...pA, ...pB);
    }
    return new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(pos, 3)
    );
  }, [customSeamSegments]);

  const inspectionLines = useMemo(() => {
    const boundary: [number, number, number][] = [];
    const guide: [number, number, number][] = [];
    const mesh: [number, number, number][] = [];
    if (!inspectionActive) return { boundary, guide, mesh };
    if (objInspectionMode === 'mesh') {
      if (objManufacturing?.status === 'experimental_pending_network_review') {
        for (const item of inspectionEdges) {
          if (objInspectionEdgeVisible(item.edge, 'mesh') && item.uses.some(({ face }) => visibleParts.has(face.partId))) mesh.push(...item.vertices);
        }
      } else {
        for (const face of effectiveFaces) {
          if (!visibleParts.has(face.partId)) continue;
          face.vertices.forEach((v, k) => mesh.push(v, face.vertices[(k + 1) % face.vertices.length]));
        }
      }
    } else {
      for (const item of inspectionEdges) {
        if (!objInspectionEdgeVisible(item.edge, objInspectionMode) || !item.uses.some(({ face }) => visibleParts.has(face.partId))) continue;
        (objInspectionMode === 'structure' && item.edge.role === 'structure_guide' ? guide : boundary).push(...item.vertices);
      }
    }
    return { boundary, guide, mesh };
  }, [inspectionActive, objInspectionMode, objManufacturing, inspectionEdges, effectiveFaces, visibleParts]);

  const selectedInspectionEdge = inspectionActive && objInspectionMode === 'structure'
    ? inspectionEdges.find(({ edge }) => edge.id === objInspectionEdgeId)
    : undefined;

  const inspectFace = (faceId: number, e: ThreeEvent<MouseEvent>) => {
    if (inspectionActive && objInspectionMode === 'structure') {
      const point = e.object.worldToLocal(e.point.clone());
      let nearest: number | null = null;
      let distance = Infinity;
      for (const item of inspectionEdges) {
        if (!objInspectionEdgeVisible(item.edge, 'structure') || !item.uses.some(({ face }) => face.id === faceId)) continue;
        const segment = new THREE.Line3(new THREE.Vector3(...item.vertices[0]), new THREE.Vector3(...item.vertices[1]));
        const d = point.distanceTo(segment.closestPointToPoint(point, true, new THREE.Vector3()));
        if (d < distance && d < Math.min(0.05, segment.distance() * 0.35)) {
          distance = d;
          nearest = item.edge.id;
        }
      }
      if (nearest !== null) {
        selectObjInspectionEdge(nearest);
        return;
      }
    }
    selectFace(faceId);
  };

  const selectedFace = useMemo(() => {
    return effectiveFaces.find((f) => f.id === selectedFaceId);
  }, [effectiveFaces, selectedFaceId]);

  const selectedGeometry = useMemo(() => {
    if (!selectedFace || !visibleParts.has(selectedFace.partId)) return null;
    const pos: number[] = [];
    for (const face of effectiveFaces) {
      if (!visibleParts.has(face.partId) || !samePatch(selectedFace, face)) continue;
      for (const [a, b, c] of triangulatePolygon3D(face.vertices)) {
        pos.push(...face.vertices[a], ...face.vertices[b], ...face.vertices[c]);
      }
    }
    if (pos.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    return geo;
  }, [selectedFace, effectiveFaces, visibleParts]);

  const mmToWorld3D = useMemo(() => {
    if (!effectiveFaces || effectiveFaces.length === 0) return 0.008;
    let minX = Infinity, maxX = -Infinity;
    for (const f of effectiveFaces) {
      for (const v of f.vertices) {
        if (v[0] < minX) minX = v[0];
        if (v[0] > maxX) maxX = v[0];
      }
    }
    const width3D = Math.max(maxX - minX, 0.001);
    const widthMm = Math.max(modelStats.dimensionsMm?.x || 248, 1);
    return width3D / widthMm;
  }, [effectiveFaces, modelStats.dimensionsMm]);

  const handleHardwarePlacement = (e: ThreeEvent<MouseEvent>, faceId: number) => {
    const targetFace = faces.find((f) => f.id === faceId);
    if (!targetFace) return;

    // Local coordinates in model space (accounting for [0, -0.15, 0] offset)
    const localX = e.point.x;
    const localY = e.point.y + 0.15;
    const localZ = e.point.z;

    const [u, v, w] = computeBarycentric(
      [localX, localY, localZ],
      targetFace.vertices[0],
      targetFace.vertices[1],
      targetFace.vertices[2]
    );

    const normal: [number, number, number] = e.face?.normal
      ? [e.face.normal.x, e.face.normal.y, e.face.normal.z]
      : targetFace.normal || [0, 1, 0];

    const sideName = localX > 0 ? '右侧眼珠' : '左侧眼珠';
    const socketCount = hardwareSockets.length + 1;

    const newSocket = {
      id: `socket_${Date.now()}`,
      name: `${sideName} #${socketCount}`,
      faceId: targetFace.id,
      partId: targetFace.partId,
      position: [localX, localY, localZ] as [number, number, number],
      normal,
      diameterMm: activeHardwareConfig.diameterMm,
      socketType: activeHardwareConfig.socketType,
      depthMm: activeHardwareConfig.depthMm,
      beadColor: activeHardwareConfig.beadColor,
      beadMaterial: activeHardwareConfig.beadMaterial,
      showBeadPreview: activeHardwareConfig.showBeadPreview,
      barycentric: [u, v, w] as [number, number, number],
      createdAt: new Date().toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    };

    addHardwareSocket(newSocket);
  };

  const carvingHighlightGeo = useMemo(() => {
    if (!isEyeCarvingActive || hoveredFaceId === null) return null;
    const hFace = effectiveFaces.find((f) => f.id === hoveredFaceId);
    if (!hFace) return null;

    const geo = new THREE.BufferGeometry();
    const positions: number[] = [];
    for (const [a, b, c] of triangulatePolygon3D(hFace.vertices)) {
      positions.push(...hFace.vertices[a], ...hFace.vertices[b], ...hFace.vertices[c]);
    }

    if (symmetricCarve) {
      const hc = [
        -(hFace.vertices[0][0] + hFace.vertices[1][0] + hFace.vertices[2][0]) / 3,
        (hFace.vertices[0][1] + hFace.vertices[1][1] + hFace.vertices[2][1]) / 3,
        (hFace.vertices[0][2] + hFace.vertices[1][2] + hFace.vertices[2][2]) / 3,
      ];
      let bestSym = effectiveFaces[0];
      let minD = Infinity;
      for (const f of effectiveFaces) {
        if (f.id === hoveredFaceId) continue;
        const fc = [
          (f.vertices[0][0] + f.vertices[1][0] + f.vertices[2][0]) / 3,
          (f.vertices[0][1] + f.vertices[1][1] + f.vertices[2][1]) / 3,
          (f.vertices[0][2] + f.vertices[1][2] + f.vertices[2][2]) / 3,
        ];
        const d = Math.hypot(fc[0] - hc[0], fc[1] - hc[1], fc[2] - hc[2]);
        if (d < minD) {
          minD = d;
          bestSym = f;
        }
      }
      if (bestSym && minD < 0.25) {
        for (const [a, b, c] of triangulatePolygon3D(bestSym.vertices)) {
          positions.push(...bestSym.vertices[a], ...bestSym.vertices[b], ...bestSym.vertices[c]);
        }
      }
    }

    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return geo;
  }, [isEyeCarvingActive, hoveredFaceId, effectiveFaces, symmetricCarve]);

  // 3D Historical Position Highlight for Deleted Face hovered in the Scissors popover list
  const hoveredDeletedFace = useMemo(() => {
    if (hoveredDeletedFaceId === null) return null;
    for (let i = deletedFacesBackup.length - 1; i >= 0; i--) {
      const found = deletedFacesBackup[i].faces.find((f) => f.id === hoveredDeletedFaceId);
      if (found) return found;
    }
    if (importedModelSnapshot) {
      const found = importedModelSnapshot.faces.find((f) => f.id === hoveredDeletedFaceId);
      if (found) return found;
    }
    return null;
  }, [hoveredDeletedFaceId, deletedFacesBackup, importedModelSnapshot]);

  const hoveredDeletedFaceGeo = useMemo(() => {
    if (!hoveredDeletedFace) return null;
    const vs = hoveredDeletedFace.vertices;
    if (!vs || vs.length < 3) return null;
    const positions: number[] = [];
    for (const [a, b, c] of triangulatePolygon3D(vs)) {
      positions.push(...vs[a], ...vs[b], ...vs[c]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return geo;
  }, [hoveredDeletedFace]);

  // Auto-dispose BufferGeometries when replaced or unmounted to prevent GPU VBO leaks
  useEffect(() => {
    return () => {
      solidGeo.dispose();
      texturedGeo.dispose();
      wireframeGeo.dispose();
      if (smallFacesGeo) smallFacesGeo.dispose();
    };
  }, [solidGeo, texturedGeo, wireframeGeo, smallFacesGeo]);

  useEffect(() => {
    return () => {
      allSeamLinesGeo?.dispose();
      activePartSeamLinesGeo?.dispose();
    };
  }, [allSeamLinesGeo, activePartSeamLinesGeo]);

  useEffect(() => {
    return () => {
      customSeamLinesGeo?.dispose();
    };
  }, [customSeamLinesGeo]);

  useEffect(() => {
    return () => {
      selectedGeometry?.dispose();
    };
  }, [selectedGeometry]);

  useEffect(() => {
    return () => {
      carvingHighlightGeo?.dispose();
    };
  }, [carvingHighlightGeo]);

  useEffect(() => {
    return () => {
      hoveredDeletedFaceGeo?.dispose();
    };
  }, [hoveredDeletedFaceGeo]);

  // Click & hover raycast handlers
  const handleSolidClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (isPreviewingOriginalModel) return;
    if (typeof e.faceIndex === 'number' && solidFaceMap[e.faceIndex] !== undefined) {
      const faceId = solidFaceMap[e.faceIndex];
      if (isEyeCarvingActive) {
        deleteEyeFaces(faceId, carveRadiusMm);
        return;
      }
      if (isHardwareToolActive) {
        handleHardwarePlacement(e, faceId);
        return;
      }
      if (activeStep !== 1 || inspectionActive) {
        inspectFace(faceId, e);
      }
    }
  };

  const handleTexturedClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (isPreviewingOriginalModel) return;
    if (typeof e.faceIndex === 'number' && texturedFaceMap[e.faceIndex] !== undefined) {
      const faceId = texturedFaceMap[e.faceIndex];
      if (isEyeCarvingActive) {
        deleteEyeFaces(faceId, carveRadiusMm);
        return;
      }
      if (isHardwareToolActive) {
        handleHardwarePlacement(e, faceId);
        return;
      }
      if (activeStep !== 1 || inspectionActive) {
        inspectFace(faceId, e);
      }
    }
  };

  const handleSolidPointerMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (typeof e.faceIndex === 'number' && solidFaceMap[e.faceIndex] !== undefined) {
      if (activeStep !== 1 || inspectionActive || isEyeCarvingActive || isHardwareToolActive) {
        setHoveredFace(solidFaceMap[e.faceIndex]);
      }
    }
  };

  const handleTexturedPointerMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (typeof e.faceIndex === 'number' && texturedFaceMap[e.faceIndex] !== undefined) {
      if (activeStep !== 1 || inspectionActive || isEyeCarvingActive || isHardwareToolActive) {
        setHoveredFace(texturedFaceMap[e.faceIndex]);
      }
    }
  };

  const handlePointerOut = () => {
    setHoveredFace(null);
  };

  const meshRevisionKey = useMemo(() => {
    const firstV = effectiveFaces[0]?.vertices?.[0] || [0, 0, 0];
    return `${modelName}_${effectiveFaces.length}_${firstV[0].toFixed(3)}_${selectedPartId || 'all'}_${activeStep}_${colorMode}_${highlightSmallFaces}_${Object.keys(mtlMaterials).length}_${isPreviewingOriginalModel ? 'orig' : 'edit'}`;
  }, [modelName, effectiveFaces, selectedPartId, activeStep, colorMode, highlightSmallFaces, mtlMaterials, isPreviewingOriginalModel]);

  return (
    <group key={meshRevisionKey} position={[0, -0.15, 0]}>
      {/* Solid / Vertex-Colored Mesh */}
      {solidFaceMap.length > 0 && (
        <mesh
          ref={meshRef}
          geometry={solidGeo}
          onClick={handleSolidClick}
          onPointerMove={handleSolidPointerMove}
          onPointerOut={handlePointerOut}
        >
          <meshStandardMaterial
            vertexColors
            roughness={0.55}
            metalness={0.08}
            flatShading
            wireframe={wireframe && !hasObjPatches && !inspectionActive}
            polygonOffset={inspectionActive}
            polygonOffsetFactor={1}
            polygonOffsetUnits={1}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {/* UV-Textured Mesh */}
      {texturedFaceMap.length > 0 && texture && (
        <mesh
          geometry={texturedGeo}
          onClick={handleTexturedClick}
          onPointerMove={handleTexturedPointerMove}
          onPointerOut={handlePointerOut}
        >
          <meshStandardMaterial
            map={texture}
            vertexColors
            roughness={0.4}
            metalness={0.12}
            flatShading={false}
            wireframe={wireframe && !hasObjPatches && !inspectionActive}
            polygonOffset={inspectionActive}
            polygonOffsetFactor={1}
            polygonOffsetUnits={1}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {/* Wireframe Outline for Low Poly Aesthetic (Only in 'parts' mode or when wireframe toggle is on) */}
      {!inspectionActive && (colorMode === 'parts' || wireframe) && (
        <lineSegments geometry={wireframeGeo}>
          <lineBasicMaterial
            color="#0F1929"
            transparent
            opacity={0.32}
            depthTest
          />
        </lineSegments>
      )}

      {/* SEGA Single-Closed-Loop Attachment Seam Lines (Only in 'parts' color mode) */}
      {!inspectionActive && colorMode === 'parts' && allSeamLinesGeo && (
        <lineSegments geometry={allSeamLinesGeo}>
          <lineBasicMaterial
            color="#FFFFFF"
            linewidth={2}
            transparent
            opacity={0.85}
            depthTest={false}
          />
        </lineSegments>
      )}

      {/* Highlighted Attachment Seam Loop for Currently Selected Part (Only in 'parts' color mode) */}
      {!inspectionActive && colorMode === 'parts' && !highlightSmallFaces && activePartSeamLinesGeo && (
        <lineSegments geometry={activePartSeamLinesGeo}>
          <lineBasicMaterial color="#F3CA8B" linewidth={3} depthTest={false} />
        </lineSegments>
      )}

      {/* Custom User-Applied Seam Cuts (Spine / Belly natural seamlines) in Vibrant Cyan */}
      {customSeamLinesGeo && (
        <lineSegments geometry={customSeamLinesGeo}>
          <lineBasicMaterial
            color="#48D8E6"
            linewidth={4}
            depthTest={false}
          />
        </lineSegments>
      )}

      {inspectionLines.mesh.length > 0 && (
        <Line segments points={inspectionLines.mesh} color="#92A2BA" lineWidth={1} depthTest />
      )}
      {inspectionLines.boundary.length > 0 && (
        <group>
          <Line segments points={inspectionLines.boundary} color="#101B2C" lineWidth={4} depthTest renderOrder={1} />
          <Line segments points={inspectionLines.boundary} color="#3987e5" lineWidth={2} depthTest renderOrder={2} />
        </group>
      )}
      {inspectionLines.guide.length > 0 && (
        <Line segments points={inspectionLines.guide} color="#d95926" lineWidth={2} dashed dashSize={0.018} gapSize={0.012} depthTest />
      )}
      {selectedInspectionEdge && (
        <group>
          <Line points={selectedInspectionEdge.vertices} color="#101B2C" lineWidth={6} depthTest={false} renderOrder={3} />
          <Line points={selectedInspectionEdge.vertices} color="#FFFFFF" lineWidth={3} depthTest={false} renderOrder={4} />
          {selectedInspectionEdge.vertices.map((point, i) => (
            <mesh key={i} position={point} renderOrder={4}>
              <sphereGeometry args={[0.02, 8, 8]} />
              <meshBasicMaterial color="#FFFFFF" depthTest={false} />
            </mesh>
          ))}
        </group>
      )}

      {/* Emissive Overlay & Crisp Wireframe for Detected Small / Sliver Faces */}
      {highlightSmallFaces && smallFacesGeo && (
        <>
          <mesh geometry={smallFacesGeo}>
            <meshBasicMaterial
              color="#FF4D4F"
              side={THREE.DoubleSide}
              transparent
              opacity={0.78}
              polygonOffset
              polygonOffsetFactor={-1}
            />
          </mesh>
          <mesh geometry={smallFacesGeo}>
            <meshBasicMaterial
              color="#FFE58F"
              wireframe
              transparent
              opacity={0.95}
              depthTest
            />
          </mesh>
        </>
      )}

      {/* Selected face or manufacturing patch (Step 2+ only) */}
      {!isPreviewingOriginalModel && (activeStep !== 1 || inspectionActive) && selectedGeometry && (
        <mesh geometry={selectedGeometry}>
          <meshBasicMaterial
            color="#F3CA8B"
            side={THREE.DoubleSide}
            depthTest={inspectionActive}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-2}
            transparent
            opacity={inspectionActive ? 0.28 : 0.85}
          />
        </mesh>
      )}

      {/* Highlight boundary edges for selected face (Step 2+ only) */}
      {!isPreviewingOriginalModel && (activeStep !== 1 || inspectionActive) && selectedGeometry && (
        <lineSegments>
          <edgesGeometry attach="geometry" args={[selectedGeometry]} />
          <lineBasicMaterial attach="material" color="#48D8E6" linewidth={3} depthTest={false} />
        </lineSegments>
      )}

      {/* 3D Physical Eye Beads & Mounting Sockets */}
      {hardwareSockets.map((s) => {
        const r3D = (s.diameterMm / 2) * mmToWorld3D;
        const px = s.position[0] + s.normal[0] * (r3D * 0.35);
        const py = s.position[1] + s.normal[1] * (r3D * 0.35);
        const pz = s.position[2] + s.normal[2] * (r3D * 0.35);
        const isSelected = selectedSocketId === s.id;

        const normalVec = new THREE.Vector3(s.normal[0], s.normal[1], s.normal[2]).normalize();
        const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normalVec);

        return (
          <group key={s.id}>
            {/* Physical Eye Bead Preview */}
            {s.showBeadPreview && (
              <mesh
                position={[px, py, pz]}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedSocketId(s.id);
                }}
              >
                <sphereGeometry args={[r3D, 32, 32]} />
                <meshPhysicalMaterial
                  color={s.beadColor}
                  roughness={s.beadMaterial === 'glass' ? 0.05 : 0.15}
                  metalness={s.beadMaterial === 'cyber' ? 0.35 : 0.08}
                  clearcoat={1.0}
                  clearcoatRoughness={0.06}
                  transmission={s.beadMaterial === 'amber' ? 0.45 : s.beadMaterial === 'glass' ? 0.82 : 0}
                  ior={1.52}
                  emissive={s.beadMaterial === 'cyber' ? s.beadColor : '#000000'}
                  emissiveIntensity={s.beadMaterial === 'cyber' ? 0.28 : 0}
                />
              </mesh>
            )}

            {/* Socket Hole Rim Ring on Paper Surface */}
            <mesh
              position={[s.position[0], s.position[1], s.position[2]]}
              quaternion={quat}
            >
              <ringGeometry args={[r3D * 0.94, r3D * 1.08, 32]} />
              <meshBasicMaterial
                color={isSelected ? '#F3CA8B' : '#EF4444'}
                side={THREE.DoubleSide}
                transparent
                opacity={0.85}
              />
            </mesh>
          </group>
        );
      })}

      {/* Dynamic Face Highlight when in Eye Carving / Elimination Mode */}
      {isEyeCarvingActive && carvingHighlightGeo && (
        <group>
          <mesh geometry={carvingHighlightGeo}>
            <meshBasicMaterial
              color="#EF4444"
              side={THREE.DoubleSide}
              transparent
              opacity={0.78}
              depthTest={false}
            />
          </mesh>
          <lineSegments>
            <edgesGeometry attach="geometry" args={[carvingHighlightGeo]} />
            <lineBasicMaterial attach="material" color="#FCA5A5" linewidth={3} depthTest={false} />
          </lineSegments>
        </group>
      )}

      {/* 3D Historical Position Highlight for Deleted Face hovered in the Scissors popover */}
      {hoveredDeletedFaceGeo && (
        <group>
          <mesh geometry={hoveredDeletedFaceGeo}>
            <meshBasicMaterial
              color="#F59E0B"
              side={THREE.DoubleSide}
              transparent
              opacity={0.88}
              depthTest={false}
            />
          </mesh>
          <lineSegments>
            <edgesGeometry attach="geometry" args={[hoveredDeletedFaceGeo]} />
            <lineBasicMaterial attach="material" color="#FEF08A" linewidth={4} depthTest={false} />
          </lineSegments>
        </group>
      )}
    </group>
  );
};
