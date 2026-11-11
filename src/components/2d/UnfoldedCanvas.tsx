'use client';

import React, { useState, useRef, useMemo, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useEditorStore } from '@/store/useEditorStore';
import { FaceData, IslandData } from '@/types/model';
import { HardwareSocket } from '@/types/hardwareFitting';
import {
  ZoomIn,
  ZoomOut,
  RotateCw,
  Move,
  Layers,
  Sparkles,
  LayoutGrid,
  MousePointerClick,
  RefreshCw,
  History,
  ChevronDown,
  Trash2,
  ArrowRight,
  RotateCcw,
  Split,
  AlertTriangle,
  CheckCircle2,
  Scissors,
  Box,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Search,
  Check,
  X,
  Hash,
} from 'lucide-react';
import { FoldingControlBar } from '@/components/workbench/FoldingControlBar';

import { computeFoldedIsland2D, type AnimatedFaceGeometry, type AnimatedFlapGeometry } from '@/utils/folding2dKinematics';
import { countObjPatches, samePatch } from '@/utils/objPatches';
import { getObjInspectionEdges } from '@/utils/objInspection';
import { triangulatePolygon3D } from '@/utils/meshTriangulation';

/**
 * Computes the SVG 2x3 affine matrix `matrix(a b c d e f)` that maps a triangle's
 * normalized texture UV coordinates `[uv0, uv1, uv2]` in unit image space
 * onto its 2D unfolded triangle coordinates `[p0, p1, p2]`.
 */
function computeTriTextureMatrix(
  uv0: [number, number],
  uv1: [number, number],
  uv2: [number, number],
  p0: [number, number],
  p1: [number, number],
  p2: [number, number]
): string | null {
  // Convert OBJ bottom-left UV (u, v) to SVG top-left image coordinates (s, t) = (u, 1 - v)
  const s0 = uv0[0];
  const t0 = 1 - uv0[1];
  const s1 = uv1[0];
  const t1 = 1 - uv1[1];
  const s2 = uv2[0];
  const t2 = 1 - uv2[1];

  const [x0, y0] = p0;
  const [x1, y1] = p1;
  const [x2, y2] = p2;

  const ds1 = s1 - s0;
  const dt1 = t1 - t0;
  const ds2 = s2 - s0;
  const dt2 = t2 - t0;
  const det = ds1 * dt2 - ds2 * dt1;
  if (Math.abs(det) < 1e-8) return null;

  const invDet = 1 / det;
  const dx1 = x1 - x0;
  const dy1 = y1 - y0;
  const dx2 = x2 - x0;
  const dy2 = y2 - y0;

  const a = (dx1 * dt2 - dx2 * dt1) * invDet;
  const c = (-dx1 * ds2 + dx2 * ds1) * invDet;
  const e = x0 - a * s0 - c * t0;

  const b = (dy1 * dt2 - dy2 * dt1) * invDet;
  const d = (-dy1 * ds2 + dy2 * ds1) * invDet;
  const f = y0 - b * s0 - d * t0;

  return `matrix(${a.toFixed(4)} ${b.toFixed(4)} ${c.toFixed(4)} ${d.toFixed(4)} ${e.toFixed(4)} ${f.toFixed(4)})`;
}

const SvgTexturePatterns = React.memo(function SvgTexturePatterns({ faces }: { faces: FaceData[] }) {
  return (
    <>
      {faces.map((face) => {
        if (!face.texUV || !face.uv2D) return null;
        const count = Math.min(face.texUV.length, face.uv2D.length);
        if (count < 3) return null;

        if (count === 3) {
          const matStr = computeTriTextureMatrix(
            face.texUV[0],
            face.texUV[1],
            face.texUV[2],
            face.uv2D[0],
            face.uv2D[1],
            face.uv2D[2]
          );
          if (!matStr) return null;
          return (
            <pattern
              key={`tex_pat_${face.id}`}
              id={`face_tex_${face.id}`}
              patternUnits="userSpaceOnUse"
              width="1"
              height="1"
              patternTransform={matStr}
            >
              <use href="#globalSvgTextureImg" />
            </pattern>
          );
        }

        const subPatterns: React.ReactNode[] = [];
        for (const [index, [a, b, c]] of triangulatePolygon3D(face.vertices).entries()) {
          if (a >= count || b >= count || c >= count) continue;
          const k = index + 1;
          const matStr = computeTriTextureMatrix(
            face.texUV[a],
            face.texUV[b],
            face.texUV[c],
            face.uv2D[a],
            face.uv2D[b],
            face.uv2D[c]
          );
          if (!matStr) continue;
          subPatterns.push(
            <pattern
              key={`tex_pat_${face.id}_${k}`}
              id={`face_tex_${face.id}_${k}`}
              patternUnits="userSpaceOnUse"
              width="1"
              height="1"
              patternTransform={matStr}
            >
              <use href="#globalSvgTextureImg" />
            </pattern>
          );
        }
        return subPatterns.length > 0 ? <React.Fragment key={`tex_fg_${face.id}`}>{subPatterns}</React.Fragment> : null;
      })}
    </>
  );
});

export const UnfoldedCanvas: React.FC = () => {
  const islands = useEditorStore((s) => s.islands);
  const parts = useEditorStore((s) => s.parts);
  const faces = useEditorStore((s) => s.faces);
  const isObjModel = faces.some((face) => face.objSourceFaceId !== undefined);
  const objPatchCount = useMemo(() => countObjPatches(faces), [faces]);
  const activeStep = useEditorStore((s) => s.activeStep);
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const paperConfig = useEditorStore((s) => s.paperConfig);
  const updatePaperConfig = useEditorStore((s) => s.updatePaperConfig);
  const packIslandsToPaper = useEditorStore((s) => s.packIslandsToPaper);
  const selectedFaceId = useEditorStore((s) => s.selectedFaceId);
  const selectedFace = useMemo(() => faces.find((face) => face.id === selectedFaceId), [faces, selectedFaceId]);
  const objInspectionMode = useEditorStore((s) => s.objInspectionMode);
  const objInspectionEdgeId = useEditorStore((s) => s.objInspectionEdgeId);
  const objManufacturing = useEditorStore((s) => s.objManufacturing);
  const selectedEdgeCorners = useMemo(() => {
    const result = new Map<number, number[]>();
    if (objInspectionMode !== 'structure') return result;
    const item = getObjInspectionEdges(faces, objManufacturing).find(({ edge }) => edge.id === objInspectionEdgeId);
    item?.uses.forEach(({ face, corner }) => result.set(face.id, [...(result.get(face.id) || []), corner]));
    return result;
  }, [faces, objManufacturing, objInspectionMode, objInspectionEdgeId]);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const activePage = useEditorStore((s) => s.activePage);
  const setActivePage = useEditorStore((s) => s.setActivePage);
  const selectFace = useEditorStore((s) => s.selectFace);
  const selectIsland = useEditorStore((s) => s.selectIsland);
  const selectPart = useEditorStore((s) => s.selectPart);
  const moveIsland = useEditorStore((s) => s.moveIsland);
  const rotateIsland = useEditorStore((s) => s.rotateIsland);
  const showFlaps = useEditorStore((s) => s.showFlaps);
  const setShowFlaps = useEditorStore((s) => s.setShowFlaps);
  const showPairNumbers = useEditorStore((s) => s.showPairNumbers);
  const setShowPairNumbers = useEditorStore((s) => s.setShowPairNumbers);
  const showFoldLines = useEditorStore((s) => s.showFoldLines);
  const smoothThresholdDeg = useEditorStore((s) => s.smoothThresholdDeg);
  const setSmoothThresholdDeg = useEditorStore((s) => s.setSmoothThresholdDeg);
  const hasModel = useEditorStore((s) => s.hasModel);
  const modelName = useEditorStore((s) => s.modelName);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const unfoldModel = useEditorStore((s) => s.unfoldModel);
  const reunfoldModel = useEditorStore((s) => s.reunfoldModel);
  const unfoldHistory = useEditorStore((s) => s.unfoldHistory);
  const activeHistoryId = useEditorStore((s) => s.activeHistoryId);
  const restoreUnfoldHistory = useEditorStore((s) => s.restoreUnfoldHistory);
  const deleteUnfoldHistory = useEditorStore((s) => s.deleteUnfoldHistory);
  const textureUrl = useEditorStore((s) => s.textureUrl);
  const colorMode = useEditorStore((s) => s.colorMode);
  const setColorMode = useEditorStore((s) => s.setColorMode);
  const materials = useEditorStore((s) => s.materials);
  const mtlMaterials = useEditorStore((s) => s.mtlMaterials);
  const autoNaturalSeams = useEditorStore((s) => s.autoNaturalSeams);
  const customSeamKeys = useEditorStore((s) => s.customSeamKeys);
  const toggleAutoNaturalSeams = useEditorStore((s) => s.toggleAutoNaturalSeams);
  const modelStats = useEditorStore((s) => s.modelStats);
  const eliminateSmallFaces = useEditorStore((s) => s.eliminateSmallFaces);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const foldingProgress = useEditorStore((s) => s.foldingProgress);
  const isFoldingPlaying = useEditorStore((s) => s.isFoldingPlaying);
  const foldingMode = useEditorStore((s) => s.foldingMode);
  const foldingSpeed = useEditorStore((s) => s.foldingSpeed);
  const setFoldingProgress = useEditorStore((s) => s.setFoldingProgress);
  const autoAlignIslands = useEditorStore((s) => s.autoAlignIslands);
  const hardwareSockets = useEditorStore((s) => s.hardwareSockets);
  const selectedSocketId = useEditorStore((s) => s.selectedSocketId);
  const setSelectedSocketId = useEditorStore((s) => s.setSelectedSocketId);

  const [isHistoryDropdownOpen, setIsHistoryDropdownOpen] = useState(false);
  const [isPartDropdownOpen, setIsPartDropdownOpen] = useState(false);
  const [partSearchQuery, setPartSearchQuery] = useState('');
  const partDropdownRef = useRef<HTMLDivElement>(null);

  // Canvas viewport pan & zoom
  const [scale, setScale] = useState(1.0);
  const [offset, setOffset] = useState({ x: 45, y: 195 });
  const [isPanning, setIsPanning] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  // Double-click to unlock and drag island (`岛面按住可拖动排版`)
  const [unlockedIslandId, setUnlockedIslandId] = useState<number | null>(null);
  const [draggingIslandId, setDraggingIslandId] = useState<number | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const islandDragRef = useRef<{
    isDragging: boolean;
    islandId: number | null;
    lastClientX: number;
    lastClientY: number;
  }>({
    isDragging: false,
    islandId: null,
    lastClientX: 0,
    lastClientY: 0,
  });

  const lastIslandClickRef = useRef<{ time: number; islandId: number | null }>({
    time: 0,
    islandId: null,
  });

  const startIslandDrag = useCallback(
    (islandId: number, clientX: number, clientY: number) => {
      const currentIslands = useEditorStore.getState().islands;
      const island = currentIslands.find((i) => i.id === islandId);
      if (!island) return;

      const groupEl = document.getElementById(`island-group-${islandId}`) as SVGGElement | null;
      const initialPosX = island.position.x;
      const initialPosY = island.position.y;
      const rotation = island.rotation || 0;

      islandDragRef.current = {
        isDragging: true,
        islandId,
        lastClientX: clientX,
        lastClientY: clientY,
      };
      setDraggingIslandId(islandId);

      let totalDx = 0;
      let totalDy = 0;
      let rafId: number | null = null;

      const onMove = (e: MouseEvent | PointerEvent) => {
        if (!islandDragRef.current.isDragging) return;
        e.preventDefault();
        const currentScale = scaleRef.current || 1.0;
        const dx = (e.clientX - clientX) / currentScale;
        const dy = (e.clientY - clientY) / currentScale;

        totalDx = dx;
        totalDy = dy;

        if (groupEl) {
          if (!rafId) {
            rafId = requestAnimationFrame(() => {
              rafId = null;
              if (groupEl) {
                groupEl.setAttribute(
                  'transform',
                  `translate(${(initialPosX + totalDx).toFixed(1)}, ${(initialPosY + totalDy).toFixed(1)}) rotate(${rotation})`
                );
              }
            });
          }
        }
      };

      const onUp = () => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);

        islandDragRef.current.isDragging = false;
        islandDragRef.current.islandId = null;
        setDraggingIslandId(null);

        // Commit final accumulated delta to Zustand store ONCE!
        if (Math.abs(totalDx) > 0.1 || Math.abs(totalDy) > 0.1) {
          moveIsland(islandId, totalDx, totalDy);
        }
      };

      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('mousemove', onMove, { passive: false });
      window.addEventListener('mouseup', onUp);
    },
    [moveIsland]
  );

  // In Steps 1-3: Infinite canvas (`无限大小纸张`) for free editing.
  // In Steps 4-5: Show selected paper sheet (`选定纸张`) and pack islands into paper.
  const isPaperBoundMode = activeStep >= 4;

  const mmToPx = 1.48;
  const isPortrait = paperConfig.orientation === 'portrait';
  const rawW = paperConfig.widthMm * mmToPx;
  const rawH = paperConfig.heightMm * mmToPx;
  const sheetW = Math.round(isPortrait ? Math.min(rawW, rawH) : Math.max(rawW, rawH));
  const sheetH = Math.round(isPortrait ? Math.max(rawW, rawH) : Math.min(rawW, rawH));
  const marginPx = Math.round(Math.max(14, paperConfig.marginMm * mmToPx));
  const sheetX = 40;
  const sheetY = 70;
  const headerReserved = 26;
  const usableW = Math.max(120, sheetW - 2 * marginPx);
  const usableH = Math.max(120, sheetH - 2 * marginPx - headerReserved);

  const paperRect = useMemo(() => {
    return {
      x: sheetX,
      y: sheetY,
      w: sheetW,
      h: sheetH,
      label: `${paperConfig.size} · ${paperConfig.widthMm} × ${paperConfig.heightMm} mm`,
    };
  }, [sheetX, sheetY, sheetW, sheetH, paperConfig.size, paperConfig.widthMm, paperConfig.heightMm]);

  const mmToWorld3D = useMemo(() => {
    if (!faces || faces.length === 0) return 0.008;
    let minX = Infinity, maxX = -Infinity;
    for (const f of faces) {
      for (const v of f.vertices) {
        if (v[0] < minX) minX = v[0];
        if (v[0] > maxX) maxX = v[0];
      }
    }
    const width3D = Math.max(maxX - minX, 0.001);
    const widthMm = Math.max(modelStats.dimensionsMm?.x || 248, 1);
    return width3D / widthMm;
  }, [faces, modelStats.dimensionsMm]);

  // Total sheets count based on islands page assignments
  const totalSheets = useMemo(() => {
    if (islands.length === 0) return 1;
    return Math.max(1, ...islands.map((i) => (i.pageIndex ?? 0) + 1));
  }, [islands]);
  const safeActivePage = Math.max(0, Math.min(activePage, totalSheets - 1));

  // Wheel zoom
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
    setScale((prev) => Math.min(Math.max(0.1, prev * zoomFactor), 5.0));
  };

  // Pan handlers on empty canvas or middle/Alt click
  const handleMouseDown = (e: React.MouseEvent) => {
    setIsHistoryDropdownOpen(false);
    if (e.button === 1 || (e.button === 0 && e.altKey) || e.button === 0) {
      setIsPanning(true);
      setDragStart({ x: e.clientX - offset.x, y: e.clientY - offset.y });
      if (e.target === e.currentTarget || (e.target as SVGElement).tagName === 'svg') {
        setUnlockedIslandId(null);
      }
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isPanning && !islandDragRef.current.isDragging) {
      setOffset({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y,
      });
    }
  };

  const handleMouseUp = () => {
    setIsPanning(false);
  };

  // Single-click selects & directly drags island; double-click focuses & unlocks detailed edit halo
  const handleIslandMouseDown = useCallback((e: React.MouseEvent, islandId: number) => {
    e.stopPropagation();
    e.preventDefault();
    selectIsland(islandId);
    setUnlockedIslandId(islandId);

    const now = Date.now();
    const isDoubleClick =
      (now - lastIslandClickRef.current.time < 350 && lastIslandClickRef.current.islandId === islandId) ||
      e.detail >= 2;
    lastIslandClickRef.current = { time: now, islandId };

    // Any island can be directly dragged immediately with mouse down
    startIslandDrag(islandId, e.clientX, e.clientY);
  }, [selectIsland, startIslandDrag]);

  const handleIslandDoubleClick = useCallback((e: React.MouseEvent, islandId: number) => {
    e.stopPropagation();
    e.preventDefault();
    selectIsland(islandId);
    setUnlockedIslandId(islandId);
    startIslandDrag(islandId, e.clientX, e.clientY);
  }, [selectIsland, startIslandDrag]);

  const handleSelectFace = useCallback((faceId: number) => {
    selectFace(faceId);
  }, [selectFace]);

  const handleSelectSocket = useCallback((socketId: string) => {
    setSelectedSocketId(socketId);
  }, [setSelectedSocketId]);

  // 岛面区自动折叠动画播放循环 (只控制岛面区，不影响 3D 渲染区)
  React.useEffect(() => {
    if (!isFoldingPlaying) return;
    let animId: number;
    let direction = 1;
    let pauseTimer = 0;
    let lastTime = performance.now();

    const loop = (now: number) => {
      const delta = (now - lastTime) / 1000;
      lastTime = now;

      if (pauseTimer > 0) {
        pauseTimer -= delta;
      } else {
        const cur = useEditorStore.getState().foldingProgress;
        const step = delta * 0.45 * (foldingSpeed || 1.0);
        let nextP = cur + step * direction;
        if (nextP >= 1.0) {
          nextP = 1.0;
          direction = -1;
          pauseTimer = 0.8;
        } else if (nextP <= 0.0) {
          nextP = 0.0;
          direction = 1;
          pauseTimer = 0.5;
        }
        setFoldingProgress(nextP);
      }

      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animId);
  }, [isFoldingPlaying, foldingSpeed, setFoldingProgress]);

  // Click-outside listener for compact part dropdown
  React.useEffect(() => {
    if (!isPartDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (partDropdownRef.current && !partDropdownRef.current.contains(e.target as Node)) {
        setIsPartDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPartDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPartDropdownOpen]);

  const partIslandCounts = useMemo(() => {
    const map = new Map<string, number>();
    islands.forEach((isl) => {
      map.set(isl.partId, (map.get(isl.partId) || 0) + 1);
    });
    return map;
  }, [islands.length, parts]);

  const partTabs = useMemo(() => {
    return parts.map((p, idx) => {
      const shortName = p.name.replace(/\s*\(Part\s*\d+\)\s*$/i, '').trim();
      return {
        id: idx,
        partId: p.id,
        color: p.color,
        label: `P${idx + 1} ${shortName}`,
        fullName: p.name,
        faceCount: p.faceCount,
        islandCount: partIslandCounts.get(p.id) || 0,
      };
    });
  }, [parts, partIslandCounts]);

  const filteredPartTabs = useMemo(() => {
    if (!partSearchQuery.trim()) return partTabs;
    const q = partSearchQuery.trim().toLowerCase();
    return partTabs.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.fullName.toLowerCase().includes(q) ||
        String(p.id + 1).includes(q)
    );
  }, [partTabs, partSearchQuery]);

  // 展开后统计各岛面最短边（物理毫米 mm，基于三维真实尺寸）
  const smallEdgeStats = useMemo(() => {
    if (!isUnfolded || islands.length === 0 || faces.length === 0) {
      return {
        smallIslandCount: 0,
        smallFaceCount: 0,
        totalIslands: 0,
        globalMinEdgeMm: 0,
        smallIslandIds: new Set<number>(),
        firstSmallIslandId: null as number | null,
      };
    }

    // 计算三维模型全局包围盒跨度及毫米换算系数
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const f of faces) {
      for (const [x, y, z] of f.vertices) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    const spanX = Math.max(maxX - minX, 1e-4);
    const spanY = Math.max(maxY - minY, 1e-4);
    const spanZ = Math.max(maxZ - minZ, 1e-4);

    const dimsMm = modelStats.dimensionsMm || { x: 248, y: 315, z: 162 };
    const mmPerX = dimsMm.x / spanX;
    const mmPerY = dimsMm.y / spanY;
    const mmPerZ = dimsMm.z / spanZ;

    const edgeLenMm = (p1: [number, number, number], p2: [number, number, number]) => {
      const dx = (p2[0] - p1[0]) * mmPerX;
      const dy = (p2[1] - p1[1]) * mmPerY;
      const dz = (p2[2] - p1[2]) * mmPerZ;
      return Math.sqrt(dx * dx + dy * dy + dz * dz);
    };

    const faceMap = new Map<number, FaceData>();
    faces.forEach((f) => faceMap.set(f.id, f));

    let smallIslandCount = 0;
    let smallFaceCount = 0;
    let globalMinEdgeMm = Infinity;
    const smallIslandIds = new Set<number>();
    let firstSmallIslandId: number | null = null;

    for (const isl of islands) {
      let islandMin = Infinity;
      let islandHasSmallEdge = false;

      for (const fid of isl.faceIds) {
        const f = faceMap.get(fid);
        if (!f || !f.vertices || f.vertices.length < 3) continue;
        const l0 = edgeLenMm(f.vertices[0], f.vertices[1]);
        const l1 = edgeLenMm(f.vertices[1], f.vertices[2]);
        const l2 = edgeLenMm(f.vertices[2], f.vertices[0]);
        const fMin = Math.min(l0, l1, l2);

        if (fMin < islandMin) islandMin = fMin;
        if (fMin < 4.0) {
          smallFaceCount++;
          islandHasSmallEdge = true;
        }
      }

      if (islandMin < globalMinEdgeMm) {
        globalMinEdgeMm = islandMin;
      }

      if (islandHasSmallEdge || islandMin < 4.0) {
        smallIslandCount++;
        smallIslandIds.add(isl.id);
        if (firstSmallIslandId === null) {
          firstSmallIslandId = isl.id;
        }
      }
    }

    return {
      smallIslandCount,
      smallFaceCount,
      totalIslands: islands.length,
      globalMinEdgeMm: Number.isFinite(globalMinEdgeMm) ? globalMinEdgeMm : 0,
      smallIslandIds,
      firstSmallIslandId,
    };
  }, [isUnfolded, islands.length, faces, modelStats.dimensionsMm]);

  // Pre-index faces by island ID for O(1) instant lookup (eliminates 16,000,000 array scans per render)
  const facesByIsland = useMemo(() => {
    const map = new Map<number, FaceData[]>();
    for (const f of faces) {
      let list = map.get(f.islandId);
      if (!list) {
        list = [];
        map.set(f.islandId, list);
      }
      list.push(f);
    }
    return map;
  }, [faces]);

  // Pre-index hardware sockets by face ID
  const socketsByFaceId = useMemo(() => {
    if (hardwareSockets.length === 0) return null;
    const map = new Map<number, typeof hardwareSockets>();
    for (const s of hardwareSockets) {
      let list = map.get(s.faceId);
      if (!list) {
        list = [];
        map.set(s.faceId, list);
      }
      list.push(s);
    }
    return map;
  }, [hardwareSockets]);

  // Pre-calculate dihedral angle (degrees) for every edge of every face (cached O(N) lookup)
  const faceEdgeAnglesMap = useMemo(() => {
    const map = new Map<number, number[]>();
    const edgeFaceMap = new Map<string, { faceId: number; normal: [number, number, number]; k: number; edgeCount: number }[]>();
    const vKey = (p: [number, number, number]) => `${p[0].toFixed(2)}_${p[1].toFixed(2)}_${p[2].toFixed(2)}`;

    for (const f of faces) {
      if (f.edgeAngles) {
        map.set(f.id, f.edgeAngles);
        continue;
      }
      const vs = f.vertices;
      if (!vs || vs.length < 3) continue;
      const count = vs.length;
      for (let k = 0; k < count; k++) {
        const a = vKey(vs[k]);
        const b = vKey(vs[(k + 1) % count]);
        const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
        let list = edgeFaceMap.get(ek);
        if (!list) {
          list = [];
          edgeFaceMap.set(ek, list);
        }
        list.push({ faceId: f.id, normal: f.normal, k, edgeCount: count });
      }
    }

    for (const list of edgeFaceMap.values()) {
      if (list.length >= 2) {
        const fA = list[0];
        const fB = list[1];
        const dot = fA.normal[0] * fB.normal[0] + fA.normal[1] * fB.normal[1] + fA.normal[2] * fB.normal[2];
        const deg = Math.round(Math.acos(Math.max(-1.0, Math.min(1.0, dot))) * (180 / Math.PI) * 10) / 10;
        for (const item of list) {
          let angles = map.get(item.faceId);
          if (!angles) {
            angles = new Array(item.edgeCount).fill(0);
            map.set(item.faceId, angles);
          }
          angles[item.k] = deg;
        }
      }
    }
    return map;
  }, [faces]);

  const activePart = activePage >= 0 && activePage < parts.length ? parts[activePage] : null;

  // Determine islands to display:
  // In Step 4/5 (Paginated paper mode), strictly display islands belonging to the active page!
  const displayIslands = isPaperBoundMode
    ? islands.filter((i) => (i.pageIndex ?? 0) === safeActivePage)
    : activePage === -1
    ? islands
    : islands.filter((i) => (activePart ? i.partId === activePart.id : (i.pageIndex ?? 0) === safeActivePage));

  // Key identifying which set of islands are displayed (independent of island coordinates/dragging)
  const displayIslandIdsKey = useMemo(() => {
    return isPaperBoundMode
      ? `paper_${safeActivePage}_${islands.length}`
      : `page_${activePage}_${islands.length}`;
  }, [isPaperBoundMode, safeActivePage, activePage, islands.length]);

  // Faces of displayed islands that actually require affine UV pattern generation
  const visibleFacesForPatterns = useMemo(() => {
    if (colorMode !== 'material' || !textureUrl || !isUnfolded) return [];
    const list: FaceData[] = [];
    for (const isl of displayIslands) {
      const islFaces = facesByIsland.get(isl.id);
      if (islFaces) {
        for (const f of islFaces) {
          if (f.texUV && f.texUV.length >= 3) {
            list.push(f);
          }
        }
      }
    }
    return list;
  }, [colorMode, textureUrl, isUnfolded, displayIslandIdsKey, facesByIsland]);

  const hasMtlDefs = Object.keys(mtlMaterials).length > 0;
  // Adaptive inverse-zoom stroke scale so lines stay thin and crisp even at 300%+ zoom
  const strokeScale = 1 / Math.max(Math.pow(scale, 0.85), 0.55);

  // Auto-fit islands cleanly inside the visible canvas viewport below the floating toolbar
  const fitToView = () => {
    if (!containerRef.current) return;
    const currentIslands = displayIslands.length > 0 ? displayIslands : islands;
    if (currentIslands.length === 0) return;

    const containerW = containerRef.current.clientWidth || 800;
    const containerH = containerRef.current.clientHeight || 700;
    const headerH = toolbarRef.current?.clientHeight || 190;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const isl of currentIslands) {
      const x = isl.position.x;
      const y = isl.position.y;
      const w = isl.bounds?.width || 120;
      const h = isl.bounds?.height || 100;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return;

    const totalW = Math.max(maxX - minX, 40);
    const totalH = Math.max(maxY - minY, 40);
    const pad = 36;
    const availW = Math.max(80, containerW - pad * 2);
    const availH = Math.max(80, containerH - headerH - pad * 2);

    const fitScale = Math.min(1.0, Math.max(0.12, Math.min(availW / totalW, availH / totalH)));
    const fitX = Math.round(pad + (availW - totalW * fitScale) / 2 - minX * fitScale);
    const fitY = Math.round(headerH + pad + (availH - totalH * fitScale) / 2 - minY * fitScale);

    setScale(Number(fitScale.toFixed(2)));
    setOffset({ x: fitX, y: fitY });
  };

  // Auto-fit on mount or when activePage / displayIslands / modelName changes
  React.useEffect(() => {
    if (displayIslands.length > 0) {
      const timer = setTimeout(() => {
        fitToView();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [activePage, displayIslands.length, modelName, activeStep]);

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      className="relative w-full h-full overflow-hidden select-none cursor-grab active:cursor-grabbing"
      style={{
        backgroundColor: isPaperBoundMode ? '#0B1320' : hasModel && isUnfolded ? '#162234' : '#0A101D',
      }}
    >
      {/* Top Header - Floating Control Bar (`悬浮功能栏`, multi-line flex-wrap) */}
      <div 
        ref={toolbarRef}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute top-3 left-3 right-3 z-20 bg-[#0D111F]/95 backdrop-blur-md px-3.5 py-2.5 rounded-xl border border-[#1C2640] shadow-xl text-xs space-y-2 select-none pointer-events-auto cursor-default"
      >
        {/* Row 1: Title & Paper / Island Status */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-2 font-bold text-[#EFF5FF]">
            <span
              className={`w-2 h-2 rounded-full ${
                isUnfolded ? 'bg-[#10B981] animate-pulse' : 'bg-[#A855F7]'
              }`}
            />
            <span className="text-[13px]">2D 展开画布</span>
            <span className="text-[10px] text-[#38BDF8] font-normal px-2 py-0.5 rounded-full bg-[#161D31] border border-[#222E4D]">
              {!isUnfolded
                ? '未展开'
                : foldingProgress > 0.001
                ? `岛面折叠动态 · ${Math.round(foldingProgress * 100)}%`
                : isPaperBoundMode
                ? `选定纸张 (${paperConfig.size})`
                : '无限大小纸张 · 自由编辑'}
            </span>
          </div>

          {/* Synchronized selection, drag status & Next Step button */}
          <div className="flex flex-wrap items-center gap-1.5">
            {!hasModel || !isUnfolded ? (
              <span className="text-[11px] text-[#64748B]">等待执行 2D 纸样展开</span>
            ) : selectedIslandId ? (
              <>
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium border flex items-center gap-1 bg-[#064E3B]/40 text-[#34D399] border-[#059669]/50"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" />
                  按住可自由拖动排版 (#{selectedIslandId})
                </span>
                {selectedFaceId && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-[#2A1745] text-[#C084FC] border border-[#58258A]">
                    Face #{selectedFaceId}
                  </span>
                )}
              </>
            ) : (
              <span className="text-[11px] text-[#94A3B8] flex items-center gap-1">
                <MousePointerClick className="w-3.5 h-3.5 text-[#C084FC]" />
                <span>按住任意岛面自由拖动排版</span>
              </span>
            )}

            {/* 进入下一步按钮 (placed directly after Face #XX) */}
            {activeStep < 5 && (
              <button
                type="button"
                onClick={() => setActiveStep(activeStep + 1)}
                className="px-3 py-1 rounded-lg bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-[11px] flex items-center gap-1 transition-all shadow-[0_0_12px_rgba(139,92,246,0.35)] whitespace-nowrap"
              >
                <span>
                  进入下一步
                  {activeStep === 2
                    ? '：质量检测'
                    : activeStep === 3
                    ? '：展开排版'
                    : activeStep === 4
                    ? '：拼装导出'
                    : ''}
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Row 2+: Wrapping Floating Toolbar (`放不下采用换行方式`) */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#1C2640]">
          {/* Part Segmented Tabs: Inline Pills if <= 6 parts, otherwise Compact Dropdown */}
          {hasModel && isUnfolded ? (
            partTabs.length <= 6 ? (
              /* Inline pills for models with few parts (<= 6) */
              <div className="flex flex-wrap items-center gap-1 bg-[#161D31] p-0.5 rounded-lg border border-[#222E4D]">
                <button
                  type="button"
                  onClick={() => {
                    setActivePage(-1);
                    selectPart(null);
                    if (!isPaperBoundMode) {
                      let hasOverlap = false;
                      for (let i = 0; i < islands.length; i++) {
                        for (let j = i + 1; j < islands.length; j++) {
                          const a = islands[i];
                          const b = islands[j];
                          const aW = a.bounds?.width || 120;
                          const aH = a.bounds?.height || 100;
                          const bW = b.bounds?.width || 120;
                          const bH = b.bounds?.height || 100;
                          if (
                            a.position.x < b.position.x + bW - 10 &&
                            b.position.x < a.position.x + aW - 10 &&
                            a.position.y < b.position.y + bH - 10 &&
                            b.position.y < a.position.y + aH - 10
                          ) {
                            hasOverlap = true;
                            break;
                          }
                        }
                        if (hasOverlap) break;
                      }
                      if (hasOverlap) {
                        autoAlignIslands();
                      }
                    }
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all whitespace-nowrap ${
                    activePage === -1
                      ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-sm'
                      : 'text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#1C253D]'
                  }`}
                >
                  全部 ({islands.length})
                </button>
                {partTabs.map((pg) => {
                  const isActive = activePage === pg.id;
                  return (
                    <button
                      key={pg.partId}
                      type="button"
                      onClick={() => {
                        setActivePage(pg.id);
                        selectPart(pg.partId);
                      }}
                      title={pg.fullName}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-1.5 whitespace-nowrap ${
                        isActive
                          ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-sm'
                          : 'text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#1C253D]'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full flex-shrink-0"
                        style={{ backgroundColor: pg.color }}
                      />
                      <span>{pg.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              /* Compact Dropdown Selector for models with many parts (> 6) */
              <div className="relative inline-flex items-center" ref={partDropdownRef}>
                <div className="inline-flex items-center bg-[#161D31] rounded-lg border border-[#222E4D] hover:border-[#28375C] transition-colors p-0.5 shadow-sm">
                  {/* Previous part quick stepper */}
                  <button
                    type="button"
                    onClick={() => {
                      if (activePage <= 0) {
                        setActivePage(-1);
                        selectPart(null);
                      } else {
                        const nextIdx = activePage - 1;
                        setActivePage(nextIdx);
                        selectPart(parts[nextIdx]?.id || null);
                      }
                    }}
                    title="切换至上一个部件"
                    className="px-1.5 py-1 rounded-md hover:bg-[#1C253D] text-[#94A3B8] hover:text-[#EFF5FF] transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    disabled={activePage === -1}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>

                  {/* Main Dropdown Trigger */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsPartDropdownOpen(!isPartDropdownOpen);
                      setPartSearchQuery('');
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-2 ${
                      activePage === -1
                        ? 'text-[#EFF5FF] hover:bg-[#1C253D]'
                        : 'bg-[#2A1745] text-[#C084FC] border border-[#58258A] font-semibold'
                    }`}
                    title={`当前共有 ${parts.length} 个部件 · 点击展开部件快速选择与搜索`}
                  >
                    {activePage === -1 ? (
                      <>
                        <Layers className="w-3.5 h-3.5 text-[#48D8E6] flex-shrink-0" />
                        <span className="font-semibold text-[#EFF5FF]">全部部件</span>
                        <span className="text-[#92A2BA] font-mono text-[10px]">
                          ({islands.length} 岛 · 共 {parts.length} 部件)
                        </span>
                      </>
                    ) : (
                      <>
                        <span
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ backgroundColor: activePart?.color || '#F3CA8B' }}
                        />
                        <span className="max-w-[140px] truncate text-[11px]">
                          P{activePage + 1} {activePart?.name.replace(/\s*\(Part\s*\d+\)\s*$/i, '').trim()}
                        </span>
                        <span className="text-[10px] opacity-80 font-mono">
                          ({partIslandCounts.get(activePart?.id || '') || 0}岛)
                        </span>
                      </>
                    )}
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[#92A2BA] transition-transform duration-200 ${
                        isPartDropdownOpen ? 'rotate-180 text-[#EFF5FF]' : ''
                      }`}
                    />
                  </button>

                  {/* Quick clear button (✕) when a part is filtered */}
                  {activePage !== -1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActivePage(-1);
                        selectPart(null);
                      }}
                      title="清除部件过滤，展示全部岛面"
                      className="p-1 rounded hover:bg-[#1A2C3F] text-[#92A2BA] hover:text-[#EFF5FF] transition-colors"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}

                  {/* Next part quick stepper */}
                  <button
                    type="button"
                    onClick={() => {
                      if (activePage === -1) {
                        setActivePage(0);
                        selectPart(parts[0]?.id || null);
                      } else if (activePage < parts.length - 1) {
                        const nextIdx = activePage + 1;
                        setActivePage(nextIdx);
                        selectPart(parts[nextIdx]?.id || null);
                      }
                    }}
                    title="切换至下一个部件"
                    className="px-1.5 py-1 rounded hover:bg-[#1A2C3F] text-[#92A2BA] hover:text-[#EFF5FF] transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    disabled={activePage >= parts.length - 1}
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Dropdown Floating Popover */}
                {isPartDropdownOpen && (
                  <div className="absolute top-full left-0 mt-1.5 z-50 w-80 max-h-[380px] bg-[#0B1424] border border-[#1E2E48] rounded-xl shadow-2xl ring-1 ring-[#1E2E48]/80 flex flex-col text-xs animate-in fade-in slide-in-from-top-1 duration-150 overflow-hidden">
                    {/* Search bar header */}
                    <div className="p-2 border-b border-[#1A2940] bg-[#0E1A2D] flex items-center gap-2">
                      <Search className="w-3.5 h-3.5 text-[#50637A] flex-shrink-0" />
                      <input
                        type="text"
                        value={partSearchQuery}
                        onChange={(e) => setPartSearchQuery(e.target.value)}
                        placeholder={`搜索 ${parts.length} 个部件 (如 P12、名称)...`}
                        className="w-full bg-transparent text-[11px] text-[#EFF5FF] placeholder-[#50637A] outline-none"
                        autoFocus
                      />
                      {partSearchQuery && (
                        <button
                          type="button"
                          onClick={() => setPartSearchQuery('')}
                          className="text-[#50637A] hover:text-[#EFF5FF]"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* All parts option */}
                    <div className="p-1 border-b border-[#1A2940] bg-[#0B1424]">
                      <button
                        type="button"
                        onClick={() => {
                          setActivePage(-1);
                          selectPart(null);
                          setIsPartDropdownOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-left transition-colors ${
                          activePage === -1
                            ? 'bg-[#48D8E6]/20 text-[#48D8E6] font-bold border border-[#48D8E6]/40'
                            : 'text-[#EFF5FF] hover:bg-[#142034]'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Layers className="w-3.5 h-3.5 text-[#48D8E6]" />
                          <span className="text-[11px]">全部部件</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-mono text-[#92A2BA]">
                            {islands.length} 岛面
                          </span>
                          {activePage === -1 && <Check className="w-3.5 h-3.5 text-[#48D8E6]" />}
                        </div>
                      </button>
                    </div>

                    {/* Scrollable list of parts */}
                    <div className="overflow-y-auto max-h-56 p-1 space-y-0.5 divide-y divide-[#1A2940]/30 bg-[#0B1424]">
                      {filteredPartTabs.length === 0 ? (
                        <div className="py-6 text-center text-[#50637A] text-[11px]">
                          未找到匹配部件
                        </div>
                      ) : (
                        filteredPartTabs.map((pg) => {
                          const isActive = activePage === pg.id;
                          return (
                            <button
                              key={pg.partId}
                              type="button"
                              onClick={() => {
                                setActivePage(pg.id);
                                selectPart(pg.partId);
                                setIsPartDropdownOpen(false);
                              }}
                              className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-left transition-colors pt-1.5 ${
                                isActive
                                  ? 'bg-[#F3CA8B]/20 text-[#F3CA8B] font-bold border border-[#F3CA8B]/40'
                                  : 'text-[#EFF5FF] hover:bg-[#142034]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                                  style={{ backgroundColor: pg.color }}
                                />
                                <span className="text-[11px] truncate">
                                  {pg.label}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                <span className="text-[10px] font-mono text-[#50637A]">
                                  {pg.islandCount} 岛 · {pg.faceCount} 面
                                </span>
                                {isActive && <Check className="w-3.5 h-3.5 text-[#F3CA8B]" />}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    {/* Footer count */}
                    <div className="px-3 py-1.5 border-t border-[#1A2940] bg-[#0E1A2D] text-[10px] text-[#50637A] flex items-center justify-between font-mono">
                      <span>共 {parts.length} 个部件</span>
                      <span>点击快速过滤画布</span>
                    </div>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="text-[11px] text-[#50637A] font-mono">
              展开后将依据部件结构树生成 P1–P{parts.length} 部件展开岛面
            </div>
          )}

          {/* Material / Part Color Switch */}
          <button
            onClick={() => setColorMode(colorMode === 'material' ? 'parts' : 'material')}
            title="切换材质贴图 / 部件分色"
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 transition-colors whitespace-nowrap ${
              colorMode === 'material'
                ? 'bg-[#F3CA8B]/15 border-[#F3CA8B]/40 text-[#F3CA8B] font-semibold'
                : 'bg-[#142034] border-[#1A2940] text-[#92A2BA] hover:text-[#EFF5FF]'
            }`}
          >
            <span>{colorMode === 'material' ? '材质视图' : '部件分色'}</span>
          </button>

          {/* Rotate Island: Dual directions (↺ -15° and ↻ +15°) */}
          <div className="flex items-center bg-[#142034] rounded border border-[#1A2940] p-0.5">
            <button
              type="button"
              onClick={() => selectedIslandId && rotateIsland(selectedIslandId, -15)}
              disabled={!selectedIslandId}
              title="逆时针旋转当前选中岛面 15°"
              className="px-2 py-1 rounded text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#1A2C3F] disabled:opacity-30 transition-colors flex items-center gap-1 text-[11px] whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#F3CA8B]" />
              <span>逆时针 15°</span>
            </button>
            <button
              type="button"
              onClick={() => selectedIslandId && rotateIsland(selectedIslandId, 15)}
              disabled={!selectedIslandId}
              title="顺时针旋转当前选中岛面 15°"
              className="px-2 py-1 rounded text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#1A2C3F] disabled:opacity-30 transition-colors flex items-center gap-1 text-[11px] whitespace-nowrap border-l border-[#1A2940]"
            >
              <RotateCw className="w-3.5 h-3.5 text-[#F3CA8B]" />
              <span>顺时针 15°</span>
            </button>
          </div>

          {/* Toggle Glue Flaps */}
          <button
            onClick={() => setShowFlaps(!showFlaps)}
            title="显示/隐藏黏合舌"
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 transition-colors whitespace-nowrap ${
              showFlaps
                ? 'bg-[#48D8E6]/10 border-[#48D8E6]/30 text-[#48D8E6]'
                : 'bg-[#142034] border-[#1A2940] text-[#50637A]'
            }`}
          >
            <span>黏合舌</span>
          </button>

          {/* Toggle Pair ID Numbers */}
          <button
            onClick={() => setShowPairNumbers(!showPairNumbers)}
            title="切换是否在梯形舌片与缝合缝显示全局配对数字编号（照号拼装指引）"
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 transition-colors whitespace-nowrap ${
              showPairNumbers
                ? 'bg-[#48D8E6]/10 border-[#48D8E6]/30 text-[#48D8E6]'
                : 'bg-[#142034] border-[#1A2940] text-[#50637A]'
            }`}
          >
            <Hash className="w-3 h-3" />
            <span>粘合编号</span>
          </button>

          {/* 1. 折边 / 胶粘片宽度 (mm) 选项 */}
          <div
            className="flex items-center gap-1.5 bg-[#142034] px-2.5 py-1 rounded border border-[#1A2940] whitespace-nowrap"
            title="调整折边 / 胶粘片宽度 (mm)"
          >
            <span className="text-[11px] text-[#92A2BA]">折边/胶粘片宽度</span>
            <input
              type="range"
              min="3"
              max="12"
              step="0.5"
              value={paperConfig.flapWidthMm}
              onChange={(e) =>
                updatePaperConfig({ flapWidthMm: parseFloat(e.target.value) })
              }
              className="w-20 accent-[#F3CA8B] bg-[#0C1727] h-1.5 rounded-lg cursor-pointer"
            />
            <span className="text-[11px] font-mono font-bold text-[#F3CA8B] min-w-[38px] text-right">
              {paperConfig.flapWidthMm.toFixed(1)}mm
            </span>
          </div>

          {/* 2. 平滑曲面折线隐藏阈值 (Smooth Edge Fold-Line Threshold) */}
          <div
            className="flex items-center gap-1.5 bg-[#142034] px-2.5 py-1 rounded border border-[#1A2940] whitespace-nowrap"
            title="【平滑曲面折线隐藏阈值】&#10;当相邻面二面角小于该阈值时判定为光滑曲面（靠纸张柔韧性自然卷曲成型），图纸上自动隐藏折叠虚线（默认: 15°）"
          >
            <span className="text-[11px] text-[#92A2BA]">平滑折线阈值</span>
            <input
              type="range"
              min="0"
              max="35"
              step="1"
              value={smoothThresholdDeg}
              onChange={(e) => setSmoothThresholdDeg(parseFloat(e.target.value))}
              className="w-20 accent-[#48D8E6] bg-[#0C1727] h-1.5 rounded-lg cursor-pointer"
            />
            <span className="text-[11px] font-mono font-bold text-[#48D8E6] min-w-[28px] text-right">
              {smoothThresholdDeg.toFixed(0)}°
            </span>
          </div>

          {/* 3D 折叠动画联动滑块 (只控制本岛面区) */}
          <FoldingControlBar compact />

          {/* 重新展开按钮 (点击自动应用智能自然剖缝，并保留上一版展开历史效果) */}
          <button
            type="button"
            onClick={() => {
              if (!isUnfolded) {
                unfoldModel();
              } else {
                reunfoldModel();
              }
            }}
            title="重新展开纸样（自动计算全模型自然隐蔽剖缝，并自动将上一版展开效果保存至历史版本）"
            className="px-2.5 py-1 rounded bg-[#1A2C3F] hover:bg-[#2C3D57] border border-[#2C3D57] text-[#EFF5FF] font-semibold text-[11px] flex items-center gap-1 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#F3CA8B]" />
            <span>重新展开</span>
          </button>

          {/* 4. 历史版本下拉列表 (可恢复或删除指定版本) */}
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsHistoryDropdownOpen((prev) => !prev);
              }}
              className={`px-2.5 py-1 rounded border text-[11px] flex items-center gap-1 transition-colors whitespace-nowrap ${
                unfoldHistory.length > 0
                  ? 'bg-[#142034] border-[#48D8E6]/40 text-[#48D8E6] hover:bg-[#1A2C3F]'
                  : 'bg-[#142034] border-[#1A2940] text-[#92A2BA] hover:text-[#EFF5FF]'
              }`}
            >
              <History className="w-3.5 h-3.5 text-[#F3CA8B]" />
              <span>
                历史版本
                {unfoldHistory.length > 0 ? ` (${unfoldHistory.length})` : ''}
              </span>
              <ChevronDown className="w-3 h-3" />
            </button>

            {isHistoryDropdownOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-full mt-1.5 z-50 w-72 bg-[#0C1727] border border-[#2C3D57] rounded-lg shadow-2xl p-2 space-y-1.5"
              >
                <div className="flex items-center justify-between px-1 pb-1 border-b border-[#1A2940] text-[10px] text-[#92A2BA]">
                  <span className="font-bold">已保存的展开历史版本</span>
                  <span className="font-mono text-[#48D8E6]">共 {unfoldHistory.length} 版</span>
                </div>

                {unfoldHistory.length === 0 ? (
                  <div className="py-4 px-2 text-center text-[11px] text-[#50637A]">
                    暂无历史版本，点击「重新展开」时将自动保留上一版展开效果
                  </div>
                ) : (
                  <div className="max-h-56 overflow-y-auto space-y-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {unfoldHistory.map((item) => {
                      const isCurrent = activeHistoryId === item.id;
                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            restoreUnfoldHistory(item.id);
                            setIsHistoryDropdownOpen(false);
                          }}
                          className={`p-2 rounded border cursor-pointer transition-all flex items-center justify-between gap-2 ${
                            isCurrent
                              ? 'bg-[#1A2C3F] border-[#F3CA8B] text-[#EFF5FF]'
                              : 'bg-[#142034] border-[#1A2940] text-[#92A2BA] hover:text-[#EFF5FF] hover:border-[#2C3D57]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 font-mono text-[11px]">
                              <span className="font-bold text-[#F3CA8B]">{item.version}</span>
                              <span className="text-[10px] text-[#50637A]">{item.timestamp}</span>
                              {isCurrent && (
                                <span className="px-1 py-0.2 rounded bg-[#F3CA8B]/20 text-[#F3CA8B] text-[9px]">
                                  当前恢复
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#92A2BA] truncate mt-0.5">
                              {item.strategyLabel} · {item.islandCount} 岛面 · {item.flapWidthMm.toFixed(1)}mm
                            </div>
                          </div>

                          <div className="flex items-center gap-1 flex-shrink-0">
                            <span
                              title="恢复此版本展开效果"
                              className="p-1 rounded bg-[#0F1929] text-[#48D8E6] hover:bg-[#1A2940]"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </span>
                            <button
                              type="button"
                              title={`删除版本 ${item.version}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteUnfoldHistory(item.id);
                              }}
                              className="p-1 rounded bg-[#0F1929] text-[#EF4444] hover:bg-[#EF4444]/20 transition-colors"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Pack into Paper button when in Step 4+ */}
          {isPaperBoundMode && (
            <button
              onClick={packIslandsToPaper}
              title="将所有编辑后的岛面自动排入选定纸张"
              className="px-2 py-1 rounded bg-[#53D6A9]/15 border border-[#53D6A9]/40 text-[#53D6A9] hover:bg-[#53D6A9]/25 text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>排入纸张</span>
            </button>
          )}

          {/* Zoom & Fit Controls */}
          <div className="flex items-center bg-[#142034] rounded border border-[#1A2940] px-0.5 whitespace-nowrap">
            <button
              onClick={() => setScale((s) => Math.max(s - 0.15, 0.25))}
              title="缩小画布"
              className="p-1 text-[#92A2BA] hover:text-[#EFF5FF] transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                setScale(1.0);
                fitToView();
              }}
              title="复位至 100% 并居中"
              className="px-1.5 py-0.5 text-[10px] font-mono text-[#EFF5FF] hover:text-[#F3CA8B]"
            >
              {Math.round(scale * 100)}%
            </button>
            <button
              onClick={() => setScale((s) => Math.min(s + 0.15, 5.0))}
              title="放大画布"
              className="p-1 text-[#92A2BA] hover:text-[#EFF5FF] transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={fitToView}
              title="一键居中自适应视图 (适配全部展开岛面)"
              className="p-1 text-[#92A2BA] hover:text-[#48D8E6] transition-colors border-l border-[#1A2940]/80"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 展开后统计岛面最短边 < 4mm 个数 (放在工具栏百分比缩放后面) */}
          {isUnfolded && isObjModel && (
            <div className="px-2.5 py-1 rounded border border-[#53D6A9]/40 text-[#53D6A9] text-[11px]" title="工作面保留用于几何和材质计算，不代表独立纸片；不执行全局减面。">
              OBJ {objPatchCount} 候选面片 · {faces.length.toLocaleString()} 工作面保留
            </div>
          )}
          {isUnfolded && !isObjModel && islands.length > 0 && (
            <div
              onClick={() => {
                if (smallEdgeStats.firstSmallIslandId !== null) {
                  selectIsland(smallEdgeStats.firstSmallIslandId);
                }
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-mono whitespace-nowrap select-none transition-all ${
                smallEdgeStats.smallIslandCount > 0
                  ? 'bg-[#EF4444]/12 border-[#EF4444]/40 text-[#FF6B6B] hover:bg-[#EF4444]/20 cursor-pointer shadow-sm shadow-[#EF4444]/10'
                  : 'bg-[#53D6A9]/12 border-[#53D6A9]/40 text-[#53D6A9]'
              }`}
              title={
                `【展开岛面制作适手性监测】（标准手工门槛: 4.0mm）\n` +
                `• 最短边 < 4mm 的岛面数：${smallEdgeStats.smallIslandCount} / ${islands.length} 个\n` +
                `• 涉及细碎三角面总数：${smallEdgeStats.smallFaceCount} 面\n` +
                `• 当前展开全局最短边长：${smallEdgeStats.globalMinEdgeMm.toFixed(2)} mm\n` +
                (smallEdgeStats.smallIslandCount > 0
                  ? `• 提示：物理尺寸 < 4mm 的细小碎面在手工划线、剪裁与涂胶时极易撕裂或溢胶。\n  点击可快速定位选中首个包含过小短边的岛面。`
                  : `• 提示：全部岛面各边物理尺寸均 ≥ 4.0mm，手工剪裁与拼装适手性优良。`)
              }
            >
              {smallEdgeStats.smallIslandCount > 0 ? (
                <AlertTriangle className="w-3.5 h-3.5 text-[#FF6B6B] flex-shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#53D6A9] flex-shrink-0" />
              )}
              <span className="font-sans text-[#92A2BA]">最短边&lt;4mm:</span>
              <span className="font-bold">
                {smallEdgeStats.smallIslandCount}
              </span>
              <span className="font-sans text-[10px] text-[#92A2BA]">个岛面</span>
              {smallEdgeStats.smallFaceCount > 0 && (
                <span className="text-[10px] text-[#92A2BA]/80">
                  ({smallEdgeStats.smallFaceCount}面)
                </span>
              )}
            </div>
          )}

          {/* 一键融合消除 <4mm 碎面按钮 */}
          {isUnfolded && !isObjModel && smallEdgeStats.smallFaceCount > 0 && (
            <button
              onClick={() => eliminateSmallFaces({ onlyUnder4mm: true })}
              disabled={isProcessing}
              title={`一键执行局部边坍缩 (QEM 顶点定位 + 流形拓扑守卫)，快速融合消除展开图中 ${smallEdgeStats.smallFaceCount} 个最短边 < 4mm 的微小碎面，并自动重新计算展开`}
              className="px-2.5 py-1 rounded bg-[#EF4444]/20 hover:bg-[#EF4444]/35 border border-[#EF4444]/50 text-[#FF8585] hover:text-[#FFFFFF] text-[11px] font-semibold flex items-center gap-1.5 transition-all shadow-sm active:scale-95 whitespace-nowrap disabled:opacity-40"
            >
              <Scissors className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin' : 'text-[#FF6B6B]'}`} />
              <span>{isProcessing ? '融合消除中...' : `融合消除 <4mm 碎面 (${smallEdgeStats.smallFaceCount})`}</span>
            </button>
          )}
        </div>
      </div>

      {/* 2D Drafting SVG Sheet with Real-time 2D Papercraft Folding Animation */}
      <svg
        className="w-full h-full"
        style={{
          backgroundImage: isPaperBoundMode
            ? 'none'
            : hasModel && isUnfolded
            ? 'radial-gradient(circle, rgba(15, 25, 41, 0.16) 1px, transparent 1px)'
            : 'radial-gradient(circle, #1A2940 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      >
        <defs>
          {/* Drop shadow filter for physical paper in Step 4/5 */}
          <filter id="paperShadow" x="-10%" y="-10%" width="120%" height="125%">
            <feDropShadow dx="0" dy="10" stdDeviation="14" floodColor="#000000" floodOpacity="0.5" />
          </filter>

          {/* Fallback repeating texture pattern */}
          {textureUrl && (
            <pattern
              id="paperTexturePattern"
              width="160"
              height="160"
              patternUnits="userSpaceOnUse"
            >
              <image
                href={textureUrl}
                x="0"
                y="0"
                width="160"
                height="160"
                preserveAspectRatio="none"
              />
            </pattern>
          )}

          {/* Per-triangle affine UV texture patterns for exact OBJ vt mapping - Only generated in material mode for displayed faces */}
          {textureUrl && colorMode === 'material' && hasModel && isUnfolded && (
            <>
              {/* Single global SVG image reference to avoid multi-gigabyte base64 DOM duplication */}
              <image
                id="globalSvgTextureImg"
                href={textureUrl}
                x="0"
                y="0"
                width="1"
                height="1"
                preserveAspectRatio="none"
              />
              <SvgTexturePatterns faces={visibleFacesForPatterns} />
            </>
          )}
        </defs>

        <g transform={`translate(${offset.x}, ${offset.y}) scale(${scale})`}>
          {/* Step 4 & 5 ONLY: Render Clean Realistic White Paper Sheet with Margin & Printable Header */}
          {isPaperBoundMode && (
            <g>
              {/* Crisp White Physical Paper with Shadow */}
              <rect
                x={sheetX}
                y={sheetY}
                width={sheetW}
                height={sheetH}
                rx={3}
                fill="#FFFFFF"
                stroke="#94A3B8"
                strokeWidth={1}
                filter="url(#paperShadow)"
              />
              {/* Printable Safe Boundary (Dashed Margin) */}
              <rect
                x={sheetX + marginPx}
                y={sheetY + marginPx}
                width={usableW}
                height={usableH + headerReserved}
                rx={2}
                fill="none"
                stroke="#CBD5E1"
                strokeDasharray="4 4"
                strokeWidth={1}
              />
              {/* Printed Sheet Header */}
              <text
                x={sheetX + marginPx + 6}
                y={sheetY + marginPx + 16}
                fill="#334155"
                fontSize={11}
                fontFamily="monospace"
                fontWeight="bold"
              >
                {`${paperConfig.size} (${isPortrait ? '纵向' : '横向'} ${paperConfig.widthMm}×${paperConfig.heightMm}mm) · 第 ${safeActivePage + 1} / ${totalSheets} 页 · 本页共 ${displayIslands.length} 个展开岛面`}
              </text>
              {/* Printed Sheet Footer */}
              <text
                x={sheetX + marginPx + 6}
                y={sheetY + sheetH - marginPx - 4}
                fill="#94A3B8"
                fontSize={9}
                fontFamily="monospace"
              >
                {`· 安全打印边距 ${paperConfig.marginMm}mm · 1:1 毫米级物理缩放 · PaperForge CAD 工业级标准 ·`}
              </text>
            </g>
          )}

          {/* Empty State Watermark when no model is loaded */}
          {!hasModel && (
            <g transform="translate(350, 290)">
              <text
                x={0}
                y={-10}
                textAnchor="middle"
                fill="#50637A"
                fontSize={16}
                fontWeight="bold"
                fontFamily="sans-serif"
              >
                暂无展开纸样
              </text>
              <text
                x={0}
                y={15}
                textAnchor="middle"
                fill="#2C3D57"
                fontSize={12}
                fontFamily="sans-serif"
              >
                导入 3D 模型并执行展开后，将在此生成低多边形展开平面
              </text>
            </g>
          )}

          {/* Render Each Island after unfolding */}
          {hasModel &&
            isUnfolded &&
            displayIslands.map((island) => {
              const isSelected = selectedIslandId === island.id;
              const isUnlocked = unlockedIslandId === island.id;
              const islandFaces = facesByIsland.get(island.id) || [];
              const posX = island.position.x;
              const posY = island.position.y;

              // 2D 展开纸样保持纯粹 2D SVG 画布，沿山/谷折线实时执行 2D 动力学折纸动画
              const isIslandFolding =
                (foldingProgress > 0.001 || isFoldingPlaying) &&
                (foldingMode === 'all' || selectedIslandId === island.id);

              let animatedFaceMap: Map<number, AnimatedFaceGeometry> | null = null;
              let animatedFlaps = island.flaps || [];

              if (isIslandFolding) {
                const res = computeFoldedIsland2D(
                  islandFaces,
                  island.flaps,
                  foldingProgress,
                  true
                );
                animatedFaceMap = res.faceMap;
                animatedFlaps = res.flaps;
              }

              return (
                <IslandSvgItem
                  key={island.id}
                  island={island}
                  islandFaces={islandFaces}
                  isSelected={isSelected}
                  isUnlocked={isUnlocked}
                  isDragging={draggingIslandId === island.id}
                  strokeScale={strokeScale}
                  showCurrentFlaps={showFlaps}
                  flapWidthMm={paperConfig.flapWidthMm || 6.0}
                  showFoldLines={showFoldLines}
                  smoothThresholdDeg={smoothThresholdDeg}
                  showPairNumbers={showPairNumbers}
                  faceEdgeAnglesMap={faceEdgeAnglesMap}
                  colorMode={colorMode}
                  textureUrl={textureUrl}
                  hasMtlDefs={hasMtlDefs}
                  mtlMaterials={mtlMaterials}
                  materials={materials}
                  selectedFace={selectedFace}
                  selectedEdgeCorners={selectedEdgeCorners}
                  isIslandFolding={isIslandFolding}
                  animatedFaceMap={animatedFaceMap}
                  animatedFlaps={animatedFlaps}
                  socketsByFaceId={socketsByFaceId}
                  selectedSocketId={selectedSocketId}
                  mmToWorld3D={mmToWorld3D}
                  onMouseDown={handleIslandMouseDown}
                  onDoubleClick={handleIslandDoubleClick}
                  onSelectFace={handleSelectFace}
                  onSelectSocket={handleSelectSocket}
                />
              );
            })}
        </g>
      </svg>

      {/* Unfold Action Overlay when model is loaded but not yet unfolded */}
      {hasModel && !isUnfolded && (
        <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
          <div className="bg-[#101B2C]/92 backdrop-blur-md border border-[#2C3D57] rounded-xl p-6 max-w-xs w-full text-center space-y-3 pointer-events-auto shadow-2xl">
            <div className="w-12 h-12 mx-auto rounded-xl bg-[#142034] border border-[#2C3D57] flex items-center justify-center text-[#F3CA8B]">
              <Layers className="w-6 h-6" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-[#EFF5FF]">当前模型尚未展开 2D 纸样</h4>
              <p className="text-[11px] text-[#92A2BA] mt-1 leading-relaxed">
                导入模型后默认不自动展开。确认 3D 部件与切缝方案后，点击下方按钮生成 2D 展开图。
              </p>
            </div>
            <button
              type="button"
              onClick={unfoldModel}
              className="w-full py-2 rounded-lg bg-[#F3CA8B] hover:bg-[#F0CA93] text-[#090F1B] font-bold text-xs flex items-center justify-center gap-1.5 transition-colors shadow"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>生成 2D 展开纸样 ({islands.length} 个岛面)</span>
            </button>
          </div>
        </div>
      )}

      {/* Paginated Paper Controls Bar (`分页展示所有纸张`) */}
      {isPaperBoundMode && totalSheets > 0 && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 bg-[#0C1727]/95 backdrop-blur-md px-3.5 py-1.5 rounded-xl border border-[#1A2940] shadow-2xl text-xs select-none"
        >
          {/* Previous Page */}
          <button
            type="button"
            onClick={() => setActivePage(Math.max(0, safeActivePage - 1))}
            disabled={safeActivePage === 0}
            className="px-2 py-1 rounded bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-[#EFF5FF] disabled:opacity-30 disabled:cursor-not-allowed flex items-center gap-1 text-[11px] font-medium transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>上一页</span>
          </button>

          {/* Sheet Buttons */}
          <div className="flex items-center gap-1 bg-[#090F1B] p-0.5 rounded-lg border border-[#1A2940]">
            {Array.from({ length: totalSheets }).map((_, pIdx) => {
              const count = islands.filter((i) => (i.pageIndex ?? 0) === pIdx).length;
              const isActive = safeActivePage === pIdx;
              return (
                <button
                  key={pIdx}
                  type="button"
                  onClick={() => setActivePage(pIdx)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono transition-all flex items-center gap-1.5 ${
                    isActive
                      ? 'bg-[#F3CA8B] text-[#090F1B] font-bold shadow-sm'
                      : 'text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#142034]'
                  }`}
                >
                  <span>第 {pIdx + 1} 页</span>
                  <span
                    className={`text-[10px] px-1 py-0.2 rounded font-sans ${
                      isActive ? 'bg-[#090F1B]/20 text-[#090F1B]' : 'bg-[#1A2940] text-[#92A2BA]'
                    }`}
                  >
                    {count}岛
                  </span>
                </button>
              );
            })}
          </div>

          {/* Next Page */}
          <button
            type="button"
            onClick={() => setActivePage(Math.min(totalSheets - 1, safeActivePage + 1))}
            disabled={safeActivePage >= totalSheets - 1}
            className="px-2 py-1 rounded bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-[#EFF5FF] disabled:opacity-30 disabled:cursor-not-allowed flex items-center gap-1 text-[11px] font-medium transition-colors"
          >
            <span>下一页</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          {/* Fit Sheet to Viewport */}
          <button
            type="button"
            onClick={() => {
              setScale(1.0);
              setOffset({ x: 30, y: 25 });
            }}
            title="居中自适应纸张"
            className="ml-1 px-2 py-1 rounded bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-[#48D8E6] text-[11px] flex items-center gap-1 transition-colors"
          >
            <Maximize2 className="w-3 h-3" />
            <span>适配纸张</span>
          </button>
        </div>
      )}

      {/* Bottom Hint */}
      <div className="absolute bottom-3 left-3 z-10 bg-[#0C1727]/90 backdrop-blur-sm px-3 py-1.5 rounded border border-[#1A2940] text-[11px] text-[#EFF5FF] flex items-center gap-2 pointer-events-none">
        <Move className="w-3.5 h-3.5 text-[#F3CA8B]" />
        <span>
          {isPaperBoundMode
            ? `当前为选定纸张 (${paperConfig.size}) 排版模式 · 按住任意岛面可拖动调整位置`
            : '无限大小纸张模式 · 按住任意岛面自由拖动排版 · 下一步自动放入选定纸张'}
        </span>
      </div>
    </div>
  );
};

interface IslandSvgItemProps {
  island: IslandData;
  islandFaces: FaceData[];
  isSelected: boolean;
  isUnlocked: boolean;
  isDragging: boolean;
  strokeScale: number;
  showCurrentFlaps: boolean;
  flapWidthMm: number;
  showFoldLines: boolean;
  smoothThresholdDeg: number;
  showPairNumbers: boolean;
  faceEdgeAnglesMap?: Map<number, number[]>;
  colorMode: string;
  textureUrl: string | null;
  hasMtlDefs: boolean;
  mtlMaterials: Record<string, any>;
  materials: any;
  selectedFace: FaceData | undefined;
  selectedEdgeCorners: Map<number, number[]>;
  isIslandFolding: boolean;
  animatedFaceMap: Map<number, AnimatedFaceGeometry> | null;
  animatedFlaps: AnimatedFlapGeometry[];
  socketsByFaceId: Map<number, HardwareSocket[]> | null;
  selectedSocketId: string | null;
  mmToWorld3D: number;
  onMouseDown: (e: React.MouseEvent, islandId: number) => void;
  onDoubleClick: (e: React.MouseEvent, islandId: number) => void;
  onSelectFace: (faceId: number) => void;
  onSelectSocket: (socketId: string) => void;
}

const IslandSvgItem = React.memo(function IslandSvgItem({
  island,
  islandFaces,
  isSelected,
  isUnlocked,
  isDragging,
  strokeScale,
  showCurrentFlaps,
  flapWidthMm,
  showFoldLines,
  smoothThresholdDeg,
  showPairNumbers,
  faceEdgeAnglesMap,
  colorMode,
  textureUrl,
  hasMtlDefs,
  mtlMaterials,
  materials,
  selectedFace,
  selectedEdgeCorners,
  isIslandFolding,
  animatedFaceMap,
  animatedFlaps,
  socketsByFaceId,
  selectedSocketId,
  mmToWorld3D,
  onMouseDown,
  onDoubleClick,
  onSelectFace,
  onSelectSocket,
}: IslandSvgItemProps) {
  const posX = island.position.x;
  const posY = island.position.y;

  return (
    <g
      id={`island-group-${island.id}`}
      data-island-id={island.id}
      data-selected-patch-member-count={islandFaces.filter((face) => samePatch(selectedFace, face)).length}
      transform={`translate(${posX}, ${posY}) rotate(${island.rotation})`}
      onMouseDown={(e) => onMouseDown(e, island.id)}
      onDoubleClick={(e) => onDoubleClick(e, island.id)}
      className={
        isDragging
          ? 'cursor-grabbing'
          : isSelected || isUnlocked
          ? 'cursor-grab'
          : 'cursor-pointer'
      }
    >
      {/* Invisible Hit Area covering entire island bounds to guarantee immediate drag response */}
      <rect
        x={-8}
        y={-8}
        width={island.bounds.width + 16}
        height={island.bounds.height + 16}
        fill="transparent"
        pointerEvents="all"
        className="cursor-move"
      />

      {/* Drag & Selection Halo */}
      {(isSelected || isUnlocked || isDragging) && (
        <g className="pointer-events-none">
          <rect
            x={-8}
            y={-8}
            width={island.bounds.width + 16}
            height={island.bounds.height + 16}
            fill={isDragging ? '#53D6A9' : '#F3CA8B'}
            fillOpacity={isDragging ? 0.08 : 0.03}
            stroke={isDragging ? '#10B981' : '#F3CA8B'}
            strokeDasharray={`${(5 * strokeScale).toFixed(1)} ${(3 * strokeScale).toFixed(1)}`}
            strokeWidth={(isDragging ? 1.6 : 1.1) * strokeScale}
            rx={6}
          />
          <g transform="translate(-8, -24)">
            <rect
              width={94}
              height={18}
              rx={3}
              fill="#0C1727"
              stroke={isDragging ? '#10B981' : '#F3CA8B'}
              strokeWidth={1 * strokeScale}
            />
            <text
              x={47}
              y={12}
              textAnchor="middle"
              fill={isDragging ? '#53D6A9' : '#F3CA8B'}
              fontSize={10}
              fontFamily="sans-serif"
              fontWeight="bold"
            >
              {isDragging ? '拖拽排版中' : '按住可拖动排版'}
            </text>
          </g>
        </g>
      )}

      {/* Glue Flaps / Tabs */}
      {showCurrentFlaps &&
        animatedFlaps.map((flap, fIdx) => {
          const ratio = (flapWidthMm || 6.0) / 6.0;
          let scaledPts = flap.points;
          if (flap.points.length >= 4 && Math.abs(ratio - 1) > 1e-3) {
            const [p0, p1, p2, p3] = flap.points;
            const ex = p3[0] - p0[0];
            const ey = p3[1] - p0[1];
            const eLen = Math.hypot(ex, ey);
            if (eLen > 1e-4) {
              const ux = ex / eLen;
              const uy = ey / eLen;
              const nx = -uy;
              const ny = ux;

              const v1x = p1[0] - p0[0];
              const v1y = p1[1] - p0[1];
              const along1 = v1x * ux + v1y * uy;
              const perp1 = (v1x * nx + v1y * ny) * ratio;

              const v2x = p2[0] - p3[0];
              const v2y = p2[1] - p3[1];
              const along2 = v2x * ux + v2y * uy;
              const perp2 = (v2x * nx + v2y * ny) * ratio;

              scaledPts = [
                p0,
                [
                  Math.round((p0[0] + ux * along1 + nx * perp1) * 100) / 100,
                  Math.round((p0[1] + uy * along1 + ny * perp1) * 100) / 100,
                ],
                [
                  Math.round((p3[0] + ux * along2 + nx * perp2) * 100) / 100,
                  Math.round((p3[1] + uy * along2 + ny * perp2) * 100) / 100,
                ],
                p3,
              ];
            }
          }
          const ptsStr = scaledPts.map((p) => p.join(',')).join(' ');
          const outerCutPts =
            scaledPts.length >= 4
              ? scaledPts
                  .slice(0, 4)
                  .map((p) => p.join(','))
                  .join(' ')
              : ptsStr;
          return (
            <g key={flap.edgeId || fIdx}>
              <polygon
                points={ptsStr}
                fill="#FFFFFF"
                fillOpacity={0.96}
                stroke="none"
              />
              <polyline
                points={outerCutPts}
                fill="none"
                stroke="#111827"
                strokeWidth={0.95 * strokeScale}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {showPairNumbers && flap.label && scaledPts.length >= 4 && (() => {
                const [p0, p1, p2, p3] = scaledPts;
                const cx = (p0[0] + p1[0] + p2[0] + p3[0]) / 4;
                const cy = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
                const ex = p3[0] - p0[0];
                const ey = p3[1] - p0[1];
                let rotDeg = (Math.atan2(ey, ex) * 180) / Math.PI;
                if (rotDeg > 90) rotDeg -= 180;
                else if (rotDeg < -90) rotDeg += 180;
                const fontSz = Math.max(2.4, Math.min(Math.hypot(ex, ey) * 0.22, 4.5 * strokeScale));
                return (
                  <text
                    x={cx}
                    y={cy}
                    textAnchor="middle"
                    dominantBaseline="central"
                    transform={`rotate(${rotDeg.toFixed(1)}, ${cx.toFixed(1)}, ${cy.toFixed(1)})`}
                    fontSize={fontSz}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                    fontWeight="bold"
                    fill="#1F2937"
                    className="select-none pointer-events-none"
                  >
                    {flap.label}
                  </text>
                );
              })()}
            </g>
          );
        })}

      {/* Stage 1: Fill Polygonal Faces of the Island */}
      {islandFaces.map((face) => {
        const animatedFace = animatedFaceMap ? animatedFaceMap.get(face.id) : undefined;
        const uvPts = animatedFace?.uv2D || face.uv2D;
        const isFaceSelected = samePatch(selectedFace, face);
        const pts = uvPts.map((p) => p.join(',')).join(' ');

        const mtlDef = face.materialName ? mtlMaterials[face.materialName] : undefined;
        const useFaceTexture =
          colorMode === 'material' &&
          Boolean(textureUrl) &&
          (mtlDef ? Boolean(mtlDef.mapKd) : !hasMtlDefs || Boolean(face.texUV));

        const uvCornerCount = face.texUV ? Math.min(face.texUV.length, uvPts.length) : 0;
        const hasExactUVMatrix = uvCornerCount >= 3;

        if (!isFaceSelected && useFaceTexture && uvCornerCount >= 4) {
          return (
            <g
              key={`fill_${face.id}`}
              onClick={() => {
                onSelectFace(face.id);
              }}
            >
              {triangulatePolygon3D(face.vertices).map(([a, b, c], idx) => {
                if (a >= uvCornerCount || b >= uvCornerCount || c >= uvCornerCount) return null;
                const k = idx + 1;
                const triPts = `${uvPts[a].join(',')} ${uvPts[b].join(',')} ${uvPts[c].join(',')}`;
                const patFill = `url(#face_tex_${face.id}_${k})`;
                return (
                  <polygon
                    key={`sub_${face.id}_${k}`}
                    points={triPts}
                    fill={patFill}
                    fillOpacity={animatedFace?.isFolding ? 0.94 : 1}
                    stroke={patFill}
                    strokeWidth={(face.objSourceFaceId !== undefined ? 1.25 : 0.4) * strokeScale}
                    strokeLinejoin="round"
                  />
                );
              })}
            </g>
          );
        }

        let faceFill = face.color || island.color || '#F4B8D8';
        if (isFaceSelected) {
          faceFill = '#F3CA8B';
        } else if (useFaceTexture) {
          faceFill = hasExactUVMatrix
            ? `url(#face_tex_${face.id})`
            : 'url(#paperTexturePattern)';
        } else if (colorMode === 'material') {
          if (mtlDef?.kdColor) {
            faceFill = mtlDef.kdColor;
          } else {
            faceFill = materials?.furMain || '#F4B8D8';
          }
        }

        return (
          <polygon
            key={`fill_${face.id}`}
            points={pts}
            onClick={() => {
              onSelectFace(face.id);
            }}
            fill={faceFill}
            fillOpacity={animatedFace?.isFolding ? 0.94 : 1}
            stroke={isFaceSelected && face.objSourceFaceId === undefined ? '#111827' : faceFill}
            strokeWidth={(face.objSourceFaceId !== undefined || isFaceSelected ? 1.25 : 0.35) * strokeScale}
            strokeLinejoin="round"
          />
        );
      })}

      {islandFaces.map((face) => (selectedEdgeCorners.get(face.id) || []).map((corner) => {
        const uv = animatedFaceMap?.get(face.id)?.uv2D || face.uv2D;
        const a = uv[corner];
        const b = uv[(corner + 1) % uv.length];
        return (
          <line key={`inspect-${face.id}-${corner}`} data-testid="obj-selected-edge-2d"
            x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]}
            stroke="#3987e5" strokeWidth={5 * strokeScale} strokeOpacity={0.4} pointerEvents="none">
            <title>选中结构边；原切线与折线不变</title>
          </line>
        );
      }))}

      {/* Stage 2: Batched Fold & Cut Lines (Single SVG <path> per stroke style for 60FPS speed) */}
      {(() => {
        let cutD = '';
        let mountainD = '';
        let valleyD = '';
        let activeCreaseD = '';

        for (let fIdx = 0; fIdx < islandFaces.length; fIdx++) {
          const face = islandFaces[fIdx];
          const animatedFace = animatedFaceMap ? animatedFaceMap.get(face.id) : undefined;
          const uvPts = animatedFace?.uv2D || face.uv2D;
          if (!uvPts || uvPts.length < 3) continue;

          const numEdges = uvPts.length;
          const eTypes = face.edgeTypes || new Array(numEdges).fill('cut');
          const isCreaseActive = isIslandFolding && (animatedFace?.isFolding ?? false);

          for (let edgeIdx = 0; edgeIdx < numEdges; edgeIdx++) {
            const kind = eTypes[edgeIdx] || 'cut';
            if (kind === 'flat' || (kind !== 'cut' && face.foldLineHidden?.[edgeIdx])) continue;

            const pA = uvPts[edgeIdx];
            const pB = uvPts[(edgeIdx + 1) % numEdges];
            const seg = `M${pA[0].toFixed(1)},${pA[1].toFixed(1)}L${pB[0].toFixed(1)},${pB[1].toFixed(1)} `;

            if (kind === 'cut') {
              cutD += seg;
            } else if (showFoldLines) {
              // Smooth Edge Fold-Line Threshold Filtering:
              // If dihedral angle is below threshold (default 15°), treat as smooth curve and do not draw crease!
              const angles = face.edgeAngles || faceEdgeAnglesMap?.get(face.id);
              if (angles) {
                const angleDeg = angles[edgeIdx];
                if (angleDeg !== undefined && angleDeg < smoothThresholdDeg) {
                  continue; // Skip drawing fold crease on smooth edges!
                }
              }

              if (isCreaseActive) {
                activeCreaseD += seg;
              } else if (kind === 'mountain') {
                mountainD += seg;
              } else {
                valleyD += seg;
              }
            }
          }
        }

        return (
          <g className="pointer-events-none">
            {cutD && (
              <path
                d={cutD}
                fill="none"
                stroke="#111827"
                strokeWidth={1.15 * strokeScale}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {showFoldLines && mountainD && (
              <path
                d={mountainD}
                fill="none"
                stroke="#1F2937"
                strokeOpacity={0.9}
                strokeWidth={0.75 * strokeScale}
                strokeDasharray={`${(3.2 * strokeScale).toFixed(2)} ${(2.2 * strokeScale).toFixed(2)}`}
                strokeLinecap="round"
              />
            )}
            {showFoldLines && valleyD && (
              <path
                d={valleyD}
                fill="none"
                stroke="#1F2937"
                strokeOpacity={0.9}
                strokeWidth={0.75 * strokeScale}
                strokeDasharray={`${(3.2 * strokeScale).toFixed(2)} ${(2.2 * strokeScale).toFixed(2)}`}
                strokeLinecap="round"
              />
            )}
            {showFoldLines && activeCreaseD && (
              <path
                d={activeCreaseD}
                fill="none"
                stroke="#38BDF8"
                strokeWidth={1.25 * strokeScale}
                strokeDasharray={`${(3.2 * strokeScale).toFixed(2)} ${(2.2 * strokeScale).toFixed(2)}`}
                strokeLinecap="round"
              />
            )}
          </g>
        );
      })()}

      {/* Stage 2b: Global Pair ID Assembly Stamps along matching seam edges */}
      {showPairNumbers && (() => {
        const flapEdgeKeys = new Set<string>();
        if (showCurrentFlaps && animatedFlaps) {
          for (const flap of animatedFlaps) {
            if (flap.points && flap.points.length >= 4) {
              const p0 = flap.points[0];
              const p3 = flap.points[3];
              const k1 = `${Math.round(p0[0] * 2)},${Math.round(p0[1] * 2)}|${Math.round(p3[0] * 2)},${Math.round(p3[1] * 2)}`;
              const k2 = `${Math.round(p3[0] * 2)},${Math.round(p3[1] * 2)}|${Math.round(p0[0] * 2)},${Math.round(p0[1] * 2)}`;
              flapEdgeKeys.add(k1);
              flapEdgeKeys.add(k2);
            }
          }
        }

        const seamLabels: React.ReactNode[] = [];

        for (let fIdx = 0; fIdx < islandFaces.length; fIdx++) {
          const face = islandFaces[fIdx];
          const animatedFace = animatedFaceMap ? animatedFaceMap.get(face.id) : undefined;
          const uvPts = animatedFace?.uv2D || face.uv2D;
          if (!uvPts || uvPts.length < 3) continue;
          const eLabels = face.edgeLabels;
          if (!eLabels) continue;

          const numEdges = uvPts.length;
          let fCenterX = 0;
          let fCenterY = 0;
          for (let pIdx = 0; pIdx < numEdges; pIdx++) {
            fCenterX += uvPts[pIdx][0];
            fCenterY += uvPts[pIdx][1];
          }
          fCenterX /= numEdges;
          fCenterY /= numEdges;

          for (let edgeIdx = 0; edgeIdx < numEdges; edgeIdx++) {
            const label = eLabels[edgeIdx];
            if (!label) continue;

            const pA = uvPts[edgeIdx];
            const pB = uvPts[(edgeIdx + 1) % numEdges];
            const k1 = `${Math.round(pA[0] * 2)},${Math.round(pA[1] * 2)}|${Math.round(pB[0] * 2)},${Math.round(pB[1] * 2)}`;
            if (flapEdgeKeys.has(k1)) {
              // This edge has a flap attached; number is already printed inside the flap
              continue;
            }

            const dx = pB[0] - pA[0];
            const dy = pB[1] - pA[1];
            const len = Math.hypot(dx, dy);
            if (len < 1e-4) continue;

            const midX = (pA[0] + pB[0]) / 2;
            const midY = (pA[1] + pB[1]) / 2;

            let nx = -dy / len;
            let ny = dx / len;
            const toMidX = midX - fCenterX;
            const toMidY = midY - fCenterY;
            if (nx * toMidX + ny * toMidY < 0) {
              nx = -nx;
              ny = -ny;
            }

            const offsetDist = Math.max(1.8, 3.2 * strokeScale);
            const tx = midX + nx * offsetDist;
            const ty = midY + ny * offsetDist;

            let rotDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
            if (rotDeg > 90) rotDeg -= 180;
            else if (rotDeg < -90) rotDeg += 180;

            const fontSz = Math.max(2.4, Math.min(len * 0.22, 4.2 * strokeScale));

            seamLabels.push(
              <text
                key={`seam_lbl_${face.id}_${edgeIdx}`}
                x={tx}
                y={ty}
                textAnchor="middle"
                dominantBaseline="central"
                transform={`rotate(${rotDeg.toFixed(1)}, ${tx.toFixed(1)}, ${ty.toFixed(1)})`}
                fontSize={fontSz}
                fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                fontWeight="bold"
                fill="#1F2937"
                opacity={0.88}
                className="select-none pointer-events-none"
              >
                {label}
              </text>
            );
          }
        }
        return seamLabels.length > 0 ? (
          <g className="pointer-events-none select-none">{seamLabels}</g>
        ) : null;
      })()}

      {/* Stage 3: Hardware Fittings & Eye Bead Mounting Sockets */}
      {socketsByFaceId &&
        islandFaces.map((face) => {
          const faceSockets = socketsByFaceId.get(face.id);
          if (!faceSockets || faceSockets.length === 0) return null;

          const animatedFace = animatedFaceMap ? animatedFaceMap.get(face.id) : undefined;
          const uvPts = animatedFace?.uv2D || face.uv2D;
          if (!uvPts || uvPts.length < 3) return null;

          const [p0, p1, p2] = uvPts;
          const [v0, v1, v2] = face.vertices;

          const len2D = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const len3D = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]);
          const pxRatio = len3D > 1e-4 ? (len2D / len3D) * mmToWorld3D : 1.2;

          return faceSockets.map((socket) => {
            const [u, v, w] = socket.barycentric || [0.333, 0.333, 0.334];
            const cx = u * p0[0] + v * p1[0] + w * p2[0];
            const cy = u * p0[1] + v * p1[1] + w * p2[1];

            const radiusPx = Math.max(3.5, (socket.diameterMm / 2) * pxRatio);
            const isSelected = selectedSocketId === socket.id;

            const angles = [0, 45, 90, 135, 180, 225, 270, 315].map(
              (deg) => (deg * Math.PI) / 180
            );

            return (
              <g
                key={`socket_${socket.id}`}
                className="cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectSocket(socket.id);
                  onSelectFace(socket.faceId);
                }}
              >
                {/* Halo if selected */}
                {isSelected && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={radiusPx + 3}
                    fill="#F3CA8B"
                    fillOpacity={0.2}
                    stroke="#F3CA8B"
                    strokeWidth={1.5 * strokeScale}
                    strokeDasharray="3 2"
                  />
                )}

                {socket.socketType === 'sink' && (
                  <>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={radiusPx}
                      fill="#FFFBEB"
                      fillOpacity={0.7}
                      stroke="#EF4444"
                      strokeWidth={1.15 * strokeScale}
                      strokeDasharray={`${(3.5 * strokeScale).toFixed(1)} ${(2 * strokeScale).toFixed(1)}`}
                    />
                    {angles.map((rad, aIdx) => (
                      <line
                        key={aIdx}
                        x1={cx}
                        y1={cy}
                        x2={cx + radiusPx * Math.cos(rad)}
                        y2={cy + radiusPx * Math.sin(rad)}
                        stroke="#DC2626"
                        strokeWidth={0.85 * strokeScale}
                        strokeLinecap="round"
                      />
                    ))}
                    <line
                      x1={cx - 2.5}
                      y1={cy}
                      x2={cx + 2.5}
                      y2={cy}
                      stroke="#111827"
                      strokeWidth={0.9 * strokeScale}
                    />
                    <line
                      x1={cx}
                      y1={cy - 2.5}
                      x2={cx}
                      y2={cy + 2.5}
                      stroke="#111827"
                      strokeWidth={0.9 * strokeScale}
                    />
                    <text
                      x={cx}
                      y={cy - radiusPx - 2.5}
                      textAnchor="middle"
                      fontSize={6.5 * strokeScale}
                      fill="#DC2626"
                      fontWeight="bold"
                      fontFamily="sans-serif"
                    >
                      Ø{socket.diameterMm}mm 米字内折
                    </text>
                  </>
                )}

                {socket.socketType === 'pin' && (
                  <>
                    <line
                      x1={cx - radiusPx}
                      y1={cy}
                      x2={cx + radiusPx}
                      y2={cy}
                      stroke="#2563EB"
                      strokeWidth={1.1 * strokeScale}
                    />
                    <line
                      x1={cx}
                      y1={cy - radiusPx}
                      x2={cx}
                      y2={cy + radiusPx}
                      stroke="#2563EB"
                      strokeWidth={1.1 * strokeScale}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={Math.min(radiusPx * 0.45, 2.8)}
                      fill="#FFFFFF"
                      stroke="#2563EB"
                      strokeWidth={1.0 * strokeScale}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={radiusPx}
                      fill="none"
                      stroke="#64748B"
                      strokeWidth={0.75 * strokeScale}
                      strokeDasharray="2 2"
                    />
                    <text
                      x={cx}
                      y={cy - radiusPx - 2.5}
                      textAnchor="middle"
                      fontSize={6.5 * strokeScale}
                      fill="#2563EB"
                      fontWeight="bold"
                      fontFamily="sans-serif"
                    >
                      Ø{socket.diameterMm}mm 插脚冲孔
                    </text>
                  </>
                )}

                {socket.socketType === 'cutout' && (
                  <>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={radiusPx}
                      fill="#FEE2E2"
                      fillOpacity={0.65}
                      stroke="#EF4444"
                      strokeWidth={1.2 * strokeScale}
                      strokeDasharray={`${(3 * strokeScale).toFixed(1)} ${(2 * strokeScale).toFixed(1)}`}
                    />
                    <line
                      x1={cx - 2}
                      y1={cy}
                      x2={cx + 2}
                      y2={cy}
                      stroke="#EF4444"
                      strokeWidth={0.8 * strokeScale}
                    />
                    <line
                      x1={cx}
                      y1={cy - 2}
                      x2={cx}
                      y2={cy + 2}
                      stroke="#EF4444"
                      strokeWidth={0.8 * strokeScale}
                    />
                    <text
                      x={cx}
                      y={cy - radiusPx - 2.5}
                      textAnchor="middle"
                      fontSize={6.5 * strokeScale}
                      fill="#EF4444"
                      fontWeight="bold"
                      fontFamily="sans-serif"
                    >
                      ✂ Ø{socket.diameterMm}mm 冲孔
                    </text>
                  </>
                )}
              </g>
            );
          });
        })}
    </g>
  );
});
