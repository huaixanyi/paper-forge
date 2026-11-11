'use client';

import React, { Suspense, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { LowPolyMesh } from './LowPolyMesh';
import { useEditorStore } from '@/store/useEditorStore';
import { Box, Eye, EyeOff, Layers, RotateCcw, Maximize2, Compass, UploadCloud, Loader2, Palette, Sparkles, Scissors, X } from 'lucide-react';
import { parseUploadedFile } from '@/utils/modelLoader';

export const ThreeCanvas: React.FC = () => {
  const activeStep = useEditorStore((s) => s.activeStep);
  const modelName = useEditorStore((s) => s.modelName);
  const wireframe = useEditorStore((s) => s.wireframe);
  const setWireframe = useEditorStore((s) => s.setWireframe);
  const colorMode = useEditorStore((s) => s.colorMode);
  const toggleColorMode = useEditorStore((s) => s.toggleColorMode);
  const highlightSmallFaces = useEditorStore((s) => s.highlightSmallFaces);
  const smallFaceIds = useEditorStore((s) => s.smallFaceIds);
  const toggleHighlightSmallFaces = useEditorStore((s) => s.toggleHighlightSmallFaces);
  const eliminateSmallFaces = useEditorStore((s) => s.eliminateSmallFaces);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const selectedFaceId = useEditorStore((s) => s.selectedFaceId);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const hoveredFaceId = useEditorStore((s) => s.hoveredFaceId);
  const hasModel = useEditorStore((s) => s.hasModel);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const modelStats = useEditorStore((s) => s.modelStats);
  const faces = useEditorStore((s) => s.faces);
  const isObjModel = faces.some((face) => face.objSourceFaceId !== undefined);
  const objInspectionMode = useEditorStore((s) => s.objInspectionMode);
  const objManufacturing = useEditorStore((s) => s.objManufacturing);
  const isHardwareToolActive = useEditorStore((s) => s.isHardwareToolActive);
  const parts = useEditorStore((s) => s.parts);
  const loadModel = useEditorStore((s) => s.loadModel);
  const loadUploadedModel = useEditorStore((s) => s.loadUploadedModel);
  const setTextureUrl = useEditorStore((s) => s.setTextureUrl);
  const setTexturePreset = useEditorStore((s) => s.setTexturePreset);
  const setMaterialFileName = useEditorStore((s) => s.setMaterialFileName);
  const updateMaterial = useEditorStore((s) => s.updateMaterial);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);
  const isEyeCarvingActive = useEditorStore((s) => s.isEyeCarvingActive);
  const setIsEyeCarvingActive = useEditorStore((s) => s.setIsEyeCarvingActive);
  const deletedEyeFaceIds = useEditorStore((s) => s.deletedEyeFaceIds);
  const isPreviewingOriginalModel = useEditorStore((s) => s.isPreviewingOriginalModel);
  const setIsPreviewingOriginalModel = useEditorStore((s) => s.setIsPreviewingOriginalModel);
  const importedModelSnapshot = useEditorStore((s) => s.importedModelSnapshot);

  const [canvasKey, setCanvasKey] = useState<number>(0);
  const [isContextLost, setIsContextLost] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const controlsRef = useRef<OrbitControlsImpl>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const holdTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isHoldingRef = useRef<boolean>(false);

  const handleResetCamera = () => {
    if (controlsRef.current) {
      controlsRef.current.reset();
    }
  };

  const handleProcessFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setIsUploading(true);
    try {
      const modelFile = files.find((f) => /\.(obj|stl|glb|gltf)$/i.test(f.name));
      const imageFile = files.find((f) => /\.(png|jpe?g|webp|bmp|svg)$/i.test(f.name));
      const mtlFile = files.find((f) => /\.mtl$/i.test(f.name));

      if (modelFile) {
        const result = await parseUploadedFile(modelFile);
        loadUploadedModel(result);
      }
      if (mtlFile) {
        const text = await mtlFile.text();
        const kdColors: string[] = [];
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (line.startsWith('Kd ')) {
            const parts = line.split(/\s+/).slice(1).map(Number);
            if (parts.length >= 3 && parts.every((n) => !Number.isNaN(n))) {
              const toHex = (v: number) =>
                Math.max(0, Math.min(255, Math.round(v * 255)))
                  .toString(16)
                  .padStart(2, '0');
              kdColors.push(`#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`);
            }
          }
        }
        if (kdColors[0]) updateMaterial('furMain', kdColors[0]);
        if (kdColors[1]) updateMaterial('earInner', kdColors[1]);
        setTexturePreset('mtl');
        setMaterialFileName(mtlFile.name);
        setStatusMessage(`✓ 已载入材质文件 ${mtlFile.name}`);
      }
      if (imageFile) {
        await new Promise<void>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (event) => {
            setTextureUrl(event.target?.result as string);
            setMaterialFileName(imageFile.name);
            setStatusMessage(`✓ 已载入材质贴图 ${imageFile.name}`);
            resolve();
          };
          reader.onerror = () => reject(new Error('材质贴图读取失败'));
          reader.readAsDataURL(imageFile);
        });
      }
    } catch (err: any) {
      alert(err.message || '模型或材质解析失败');
    } finally {
      setIsUploading(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleProcessFiles(e.dataTransfer.files);
    }
  };

  return (
    <div 
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      className={`relative w-full h-full bg-[#0C1727] overflow-hidden select-none transition-colors ${
        isDragOver ? 'ring-2 ring-inset ring-[#48D8E6]' : ''
      }`}
    >
      <input
        type="file"
        multiple
        ref={fileInputRef}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleProcessFiles(e.target.files);
          }
          e.target.value = '';
        }}
        accept=".obj,.mtl,.stl,.glb,.gltf,.png,.jpg,.jpeg,.webp"
        className="hidden"
      />

      {/* 3D Scene Controls Overlay */}
      <div className="absolute top-3 left-3 z-10 flex items-center space-x-1.5 bg-[#0D111F]/90 backdrop-blur-md px-3 py-1.5 rounded-xl border border-[#1C2640] text-xs text-[#EFF5FF] shadow-lg">
        <span className="font-semibold text-[#EFF5FF] flex items-center gap-1.5">
          <Box className="w-3.5 h-3.5 text-[#38BDF8]" />
          {activeStep === 1 ? '3D 模型渲染视图' : '3D 模型 / 联动选择'}
        </span>
        <span className="text-[#28375C]">|</span>
        <span className="text-[#94A3B8]">
          {!hasModel ? (
            <span className="text-[#C084FC]">未载入模型</span>
          ) : activeStep === 1 ? (
            <span className="text-[#34D399] font-medium">{modelName} · 纯 3D 视图</span>
          ) : selectedFaceId ? (
            <span className="text-[#38BDF8]">选中 Face #{selectedFaceId.toString().padStart(4, '0')}</span>
          ) : (
            '点击网格面联动 2D'
          )}
        </span>
        {activeStep !== 1 && hasModel && hoveredFaceId && hoveredFaceId !== selectedFaceId && (
          <span className="text-[#94A3B8]/70 ml-1 text-[11px]">
            (悬停 #{hoveredFaceId})
          </span>
        )}
      </div>

      {/* 3D Model HUD: Geometry Metadata & Finished Dimensions (精简几何参数 + 成品尺寸) */}
      {hasModel && (
        <div className="absolute top-12 left-3 z-10 flex flex-col gap-1.5 bg-[#0D111F]/90 backdrop-blur-md px-3 py-2 rounded-xl border border-[#1C2640] text-xs shadow-xl pointer-events-auto">
          {/* 上层：精简几何元数据参数 (放置于成品尺寸上面) */}
          <div className="flex items-center gap-2 text-[11px] pb-1.5 border-b border-[#1C2640]">
            <div className="flex items-center gap-1 text-[#94A3B8]">
              <Layers className="w-3.5 h-3.5 text-[#C084FC]" />
              <span className="text-[11px] font-medium text-[#EFF5FF]">几何参数:</span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[11px]">
              <span className="flex items-center gap-1 bg-[#161D31] px-1.5 py-0.5 rounded-md border border-[#222E4D]">
                <span className="text-[10px] text-[#94A3B8]">面数</span>
                <strong className={isPreviewingOriginalModel ? 'text-[#FBBF24] font-bold' : 'text-[#38BDF8] font-bold'}>
                  {(isPreviewingOriginalModel && importedModelSnapshot
                    ? (importedModelSnapshot.rawOriginalFaces?.length || importedModelSnapshot.faces.length)
                    : faces.length
                  ).toLocaleString()}
                </strong>
                {isPreviewingOriginalModel ? (
                  <span className="text-[9px] px-1 py-0.2 rounded bg-[#F59E0B]/20 text-[#FBBF24] border border-[#F59E0B]/40 font-normal">
                    原始未减面
                  </span>
                ) : (
                  modelStats.originalFaces > faces.length && (
                    <span className="text-[9px] text-[#64748B]" title={`原始高模面数: ${modelStats.originalFaces.toLocaleString()}`}>
                      (原{modelStats.originalFaces.toLocaleString()})
                    </span>
                  )
                )}
              </span>

              <span className="flex items-center gap-1 bg-[#161D31] px-1.5 py-0.5 rounded-md border border-[#222E4D]">
                <span className="text-[10px] text-[#94A3B8]">顶点</span>
                <strong className="text-[#34D399] font-bold">
                  {(modelStats.vertices || 0).toLocaleString()}
                </strong>
              </span>

              {parts && parts.length > 0 && (
                <span className="flex items-center gap-1 bg-[#161D31] px-1.5 py-0.5 rounded-md border border-[#222E4D]">
                  <span className="text-[10px] text-[#94A3B8]">部件</span>
                  <strong className="text-[#EFF5FF] font-semibold">
                    {parts.length}
                  </strong>
                </span>
              )}

              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[#064E3B]/40 text-[#34D399] border border-[#059669]/50">
                2-Manifold
              </span>
            </div>
          </div>

          {/* 下层：成品尺寸 (长X × 宽Z × 高Y cm) */}
          <div className="flex items-center gap-2 text-[11px]">
            <div className="flex items-center gap-1 text-[#94A3B8]">
              <Maximize2 className="w-3.5 h-3.5 text-[#C084FC]" />
              <span className="text-[11px] font-medium text-[#EFF5FF]">成品尺寸:</span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[11px]">
              <span
                className="px-1.5 py-0.5 rounded bg-[#EF4444]/15 text-[#F87171] border border-[#EF4444]/30 flex items-center gap-1"
                title="长 (X轴 / 左右跨度)"
              >
                <span className="text-[9px] font-sans text-[#FCA5A5]/70">长X</span>
                <strong className="text-[#EFF5FF] font-semibold">
                  {((modelStats.dimensionsMm?.x ?? 248) / 10).toFixed(1).replace(/\.0$/, '')}
                </strong>
                <span className="text-[10px] text-[#92A2BA]">cm</span>
              </span>
              <span className="text-[#50637A]">×</span>
              <span
                className="px-1.5 py-0.5 rounded bg-[#3B82F6]/15 text-[#60A5FA] border border-[#3B82F6]/30 flex items-center gap-1"
                title="宽 (Z轴 / 前后进深)"
              >
                <span className="text-[9px] font-sans text-[#93C5FD]/70">宽Z</span>
                <strong className="text-[#EFF5FF] font-semibold">
                  {((modelStats.dimensionsMm?.z ?? 162) / 10).toFixed(1).replace(/\.0$/, '')}
                </strong>
                <span className="text-[10px] text-[#92A2BA]">cm</span>
              </span>
              <span className="text-[#50637A]">×</span>
              <span
                className="px-1.5 py-0.5 rounded bg-[#10B981]/15 text-[#34D399] border border-[#10B981]/30 flex items-center gap-1"
                title="高 (Y轴 / 垂直高度)"
              >
                <span className="text-[9px] font-sans text-[#6EE7B7]/70">高Y</span>
                <strong className="text-[#EFF5FF] font-semibold">
                  {((modelStats.dimensionsMm?.y ?? 315) / 10).toFixed(1).replace(/\.0$/, '')}
                </strong>
                <span className="text-[10px] text-[#92A2BA]">cm</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Empty State Overlay when no model is uploaded */}
      {!hasModel && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center pointer-events-none">
          <div className="bg-[#101B2C]/90 backdrop-blur-md border border-[#2C3D57] rounded-2xl p-7 max-w-sm w-full text-center space-y-4 pointer-events-auto shadow-2xl">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-[#142034] border border-[#2C3D57] flex items-center justify-center text-[#F3CA8B]">
              {isUploading ? (
                <Loader2 className="w-8 h-8 animate-spin text-[#48D8E6]" />
              ) : (
                <UploadCloud className="w-8 h-8" />
              )}
            </div>
            <div>
              <h3 className="text-base font-bold text-[#EFF5FF]">
                {isUploading ? '正在导入并解析 3D 模型...' : '当前未载入 3D 模型'}
              </h3>
              <p className="text-xs text-[#92A2BA] mt-1 leading-relaxed">
                支持拖拽本地 OBJ / STL / GLB 文件至此处，或通过下方按钮选择。
              </p>
            </div>
            <div className="space-y-2 pt-1">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading}
                className="w-full py-2.5 rounded-lg bg-[#F3CA8B] hover:bg-[#F0CA93] text-[#090F1B] font-bold text-xs flex items-center justify-center gap-2 transition-colors shadow"
              >
                <UploadCloud className="w-4 h-4" />
                <span>选择本地 3D 模型上传</span>
              </button>
              <button
                onClick={() => loadModel('柴犬 SHIBA-01')}
                disabled={isUploading}
                className="w-full py-2 rounded-lg bg-[#142034] hover:bg-[#1A2C3F] text-[#92A2BA] hover:text-[#EFF5FF] text-xs border border-[#1A2940] transition-colors flex items-center justify-center gap-2"
              >
                <Box className="w-3.5 h-3.5" />
                <span>载入示例模型 (柴犬 SHIBA-01)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Active Badge when Triangle Face Elimination Mode is ON */}
      {isEyeCarvingActive && (
        <div className="absolute top-3.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-[#0D1526]/90 backdrop-blur-md border border-rose-500/50 text-rose-200 text-xs shadow-2xl shadow-rose-950/40 animate-in fade-in slide-in-from-top-2 duration-200">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
          </span>
          <Scissors className="w-3.5 h-3.5 text-rose-400" />
          <span className="font-semibold text-[12px] tracking-wide text-[#EFF5FF]">三角面消除模式正在运行</span>
          <span className="text-[#94A3B8] text-[11px] hidden sm:inline">
            {deletedEyeFaceIds.length > 0 ? `· 已消除 ${deletedEyeFaceIds.length} 面 (点击面片继续删除)` : '· 点击3D模型任意面直接删除'}
          </span>
          <button
            onClick={() => setIsEyeCarvingActive(false)}
            title="关闭三角面消除模式 (也可再次直接点击左侧剪刀按钮关闭)"
            className="ml-1 p-0.5 rounded-full hover:bg-rose-500/20 text-rose-300 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Original Model Peek Indicator Pill */}
      {isPreviewingOriginalModel && (
        <div className="absolute top-3.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-[#0D1526]/95 backdrop-blur-md border border-[#F59E0B]/60 text-[#FEF3C7] text-xs shadow-2xl shadow-amber-950/40 animate-in fade-in slide-in-from-top-2 duration-200 select-none">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#F59E0B] opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#F59E0B]"></span>
          </span>
          <Eye className="w-3.5 h-3.5 text-[#FBBF24]" />
          <span className="font-semibold text-[12px] tracking-wide text-[#EFF5FF]">
            未减面原始模型展示中
          </span>
          <span className="text-[#FDE68A] text-[11px] hidden sm:inline">
            · 共 {(importedModelSnapshot?.rawOriginalFaces?.length || importedModelSnapshot?.faces.length || modelStats.originalFaces).toLocaleString()} 面 (仅查看·松开或再点复原)
          </span>
          <button
            onClick={() => setIsPreviewingOriginalModel(false)}
            title="退出查看，复原为当前模型"
            className="ml-1 px-2 py-0.5 rounded-full text-[11px] bg-[#F59E0B]/25 hover:bg-[#F59E0B]/45 text-[#FFF] transition-colors flex items-center gap-1 cursor-pointer font-medium"
          >
            <X className="w-3 h-3" />
            <span>复原</span>
          </button>
        </div>
      )}

      {/* Viewport Action Buttons */}
      <div className="absolute top-3 right-3 z-10 flex items-center space-x-1.5 bg-[#0D111F]/90 backdrop-blur-md px-2 py-1 rounded-xl border border-[#1C2640] text-xs shadow-lg">
        <button
          onClick={toggleColorMode}
          title={colorMode === 'parts' ? '当前：部件颜色（点击切换为材质外观）' : '当前：材质外观（点击切换为部件颜色）'}
          className={`px-2 py-1 rounded-lg flex items-center gap-1 transition-colors border ${
            colorMode === 'parts'
              ? 'bg-[#38BDF8]/20 text-[#38BDF8] border-[#38BDF8]/40'
              : 'bg-[#2A1745] text-[#C084FC] border-[#58258A]'
          }`}
        >
          <Palette className="w-3.5 h-3.5" />
          <span className="text-[11px] font-medium">
            {colorMode === 'parts' ? '部件颜色' : '材质外观'}
          </span>
        </button>

        <button
          onClick={() => setWireframe(!wireframe)}
          title="切换线框模式"
          className={`px-2 py-1 rounded-lg flex items-center gap-1 transition-colors ${
            wireframe ? 'bg-[#38BDF8]/20 text-[#38BDF8] border border-[#38BDF8]/40' : 'text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#161D31]'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span className="text-[11px]">线框</span>
        </button>

        {/* Original Model Preview / Password-like Peek Button */}
        <button
          onMouseDown={() => {
            isHoldingRef.current = false;
            holdTimerRef.current = setTimeout(() => {
              isHoldingRef.current = true;
            }, 220);
            setIsPreviewingOriginalModel(true);
          }}
          onMouseUp={() => {
            if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
            if (isHoldingRef.current) {
              isHoldingRef.current = false;
              setIsPreviewingOriginalModel(false);
            }
          }}
          onMouseLeave={() => {
            if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
            if (isHoldingRef.current) {
              isHoldingRef.current = false;
              setIsPreviewingOriginalModel(false);
            }
          }}
          onClick={() => {
            if (!isHoldingRef.current) {
              setIsPreviewingOriginalModel(!isPreviewingOriginalModel);
            }
          }}
          disabled={!hasModel || !importedModelSnapshot}
          title="展示导入后未减面的原始模型（类似密码显示：长按查看/松开复原，或点击切换查看，不做实际修改，仅供对比）"
          className={`px-2 py-1 rounded flex items-center gap-1 transition-all border disabled:opacity-35 select-none ${
            isPreviewingOriginalModel
              ? 'bg-[#F59E0B]/25 text-[#FBBF24] border-[#F59E0B]/60 font-semibold shadow-sm ring-1 ring-[#F59E0B]/40'
              : 'text-[#92A2BA] border-transparent hover:text-[#EFF5FF] hover:bg-[#1A2C3F]'
          }`}
        >
          {isPreviewingOriginalModel ? (
            <EyeOff className="w-3.5 h-3.5 text-[#FBBF24]" />
          ) : (
            <Eye className="w-3.5 h-3.5" />
          )}
          <span className="text-[11px]">原始模型</span>
        </button>

        {/* Small Faces Highlight & Dim Others Button */}
        <button
          onClick={toggleHighlightSmallFaces}
          disabled={!hasModel}
          title="分析 3D 模型中所有细碎/狭长小面，高亮显示小面并将其他面暗化"
          className={`px-2 py-1 rounded flex items-center gap-1 transition-colors border disabled:opacity-35 ${
            highlightSmallFaces
              ? 'bg-[#EF4444]/25 text-[#FCA5A5] border-[#EF4444]/60 font-semibold shadow-sm'
              : 'text-[#92A2BA] border-transparent hover:text-[#EFF5FF] hover:bg-[#1A2C3F]'
          }`}
        >
          <Sparkles className={`w-3.5 h-3.5 ${highlightSmallFaces ? 'text-[#F87171]' : 'text-[#F3CA8B]'}`} />
          <span className="text-[11px]">
            {isObjModel ? '工作面高亮' : `小面高亮${hasModel && smallFaceIds.length > 0 ? ` (${smallFaceIds.length})` : ''}`}
          </span>
        </button>

        {/* Eliminate Small Faces Button (Appears when small faces exist) */}
        {hasModel && !isObjModel && smallFaceIds.length > 0 && (
          <button
            onClick={() => eliminateSmallFaces()}
            disabled={isProcessing}
            title="执行局部边坍缩 (QEM 顶点定位 + 流形拓扑守卫)，重点融合消除小于 4mm 难以手工制作的细碎面，保护材质接缝与模型整体外观"
            className="px-2.5 py-1 rounded flex items-center gap-1.5 transition-all bg-[#EF4444]/25 hover:bg-[#EF4444]/40 text-[#FCA5A5] hover:text-[#FFFFFF] border border-[#EF4444]/60 font-semibold shadow-sm active:scale-95 disabled:opacity-40"
          >
            <Scissors className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin' : 'text-[#F87171]'}`} />
            <span className="text-[11px]">
              {isProcessing ? '融合消除中...' : `融合消除小面 (${smallFaceIds.length})`}
            </span>
          </button>
        )}

        <button
          onClick={handleResetCamera}
          title="重置视角"
          className="px-2 py-1 rounded text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#1A2C3F] flex items-center gap-1 transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span className="text-[11px]">复位</span>
        </button>
      </div>

      {objInspectionMode !== 'off' && !isPreviewingOriginalModel && !isEyeCarvingActive && !isHardwareToolActive &&
        (objInspectionMode === 'mesh' || objManufacturing?.status === 'experimental_pending_network_review') && (
        <div data-testid="obj-inspection-legend" className="absolute bottom-12 left-3 z-10 max-w-[340px] rounded-lg border border-[#2C3D57] bg-[#101B2C]/95 p-3 text-[11px] text-[#EFF5FF] space-y-1.5 pointer-events-none">
          <strong>{objInspectionMode === 'mesh' ? '原网格检查' : objInspectionMode === 'structure' ? '结构线检查 · 逐边证据' : '候选分区检查'}</strong>
          {objInspectionMode === 'structure' ? (
            <>
              <div className="flex items-center gap-2"><span className="w-6 border-t-2 border-[#3987e5]" />结构保护边界 · 实线</div>
              <div className="flex items-center gap-2"><span className="w-6 border-t-2 border-dashed border-[#d95926]" />结构引导边 · 虚线</div>
              <p className="text-[#92A2BA]">点击线附近的模型表面可选边；白线与端点为选中边。结构证据不等于展开切缝。</p>
            </>
          ) : objInspectionMode === 'patches' ? (
            <>
              <div className="flex items-center gap-2"><span className="w-6 border-t-2 border-[#3987e5]" />候选分区边界 · 不等于切缝</div>
              <p className="text-[#92A2BA]">点击模型选择候选；浅色高亮其全部成员。普通片内边暂隐，原网格可随时对照。</p>
            </>
          ) : <p className="text-[#92A2BA]">显示当前工作几何的原编号网格边；有效报告下排除计算三角化新增边。</p>}
        </div>
      )}

      {/* Floating 3D selection hint pill at bottom left */}
      <div className="absolute bottom-3 left-3 z-10 bg-[#101B2C]/80 backdrop-blur-sm px-2.5 py-1 rounded border border-[#1A2940] text-[11px] text-[#92A2BA] hidden md:flex items-center gap-2">
        {activeStep === 1 ? (
          <>
            <span className="text-[#F3CA8B]">◈</span>
            <span>左键拖拽旋转 · 右键平移 · 滚轮缩放 3D 模型</span>
          </>
        ) : (
          <>
            <span className="text-[#48D8E6]">↔</span>
            <span>在 3D 中选面 / 边，2D 纸样自动定位并高亮</span>
          </>
        )}
      </div>

      {/* R3F Canvas with WebGL Error Boundary & Loss Guard */}
      <WebGLErrorBoundary onReset={() => setCanvasKey((k) => k + 1)}>
        {isContextLost && (
          <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-[#0C1727]/95 backdrop-blur-md p-6 text-center select-none">
            <div className="p-3 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/40 text-[#F87171] mb-3">
              <RotateCcw className="w-6 h-6 animate-spin" />
            </div>
            <h3 className="text-sm font-bold text-[#EFF5FF] mb-1">WebGL 渲染上下文恢复中...</h3>
            <p className="text-xs text-[#92A2BA] max-w-sm mb-4">
              检测到显卡驱动或浏览器中断了 GPU 渲染通道，已启动资源保护并尝试重新连接。
            </p>
            <button
              onClick={() => {
                setIsContextLost(false);
                setCanvasKey((k) => k + 1);
              }}
              className="px-4 py-1.5 rounded-lg bg-[#48D8E6] text-[#090F1B] text-xs font-bold hover:bg-[#38C5D3] transition-colors"
            >
              重新载入 3D 视口
            </button>
          </div>
        )}
        <Canvas
          key={canvasKey}
          camera={{ position: [2.5, 2.0, 3.2], fov: 42 }}
          className="w-full h-full cursor-grab active:cursor-grabbing"
          onCreated={({ gl }) => {
            const canvasEl = gl.domElement;
            const handleContextLost = (e: Event) => {
              // CRITICAL: event.preventDefault() tells the browser not to kill/block WebGL for this page!
              e.preventDefault();
              console.warn('[ThreeCanvas] WebGL context lost prevented. Standby for GPU restore.');
              setIsContextLost(true);
            };
            const handleContextRestored = () => {
              console.info('[ThreeCanvas] WebGL context restored successfully.');
              gl.resetState();
              setIsContextLost(false);
            };
            canvasEl.addEventListener('webglcontextlost', handleContextLost, false);
            canvasEl.addEventListener('webglcontextrestored', handleContextRestored, false);
          }}
          gl={{ 
            antialias: true, 
            alpha: true,
            powerPreference: 'default',
            preserveDrawingBuffer: false,
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.4,
          }}
        >
          {/* Balanced studio fill & key lighting to prevent dark/black texture crushing */}
          <ambientLight intensity={1.5} />
          <directionalLight position={[5, 8, 5]} intensity={1.8} castShadow />
          <directionalLight position={[-5, 4, -4]} intensity={1.2} />
          <directionalLight position={[0, -3, 3]} intensity={0.8} color="#CBD5E1" />
          <pointLight position={[3, 2, 4]} intensity={0.6} color="#FFFFFF" />
          <pointLight position={[-3, -1, -3]} intensity={0.5} color="#48D8E6" />

          <Suspense fallback={null}>
            {hasModel && <LowPolyMesh />}
            <gridHelper
              args={[8, 16, '#2C3D57', '#142034']}
              position={[0, -0.61, 0]}
            />
          </Suspense>

          <OrbitControls
            ref={controlsRef}
            makeDefault
            enableDamping
            dampingFactor={0.05}
            minDistance={1.2}
            maxDistance={8}
          />
        </Canvas>
      </WebGLErrorBoundary>
    </div>
  );
};

interface WebGLErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

interface WebGLErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class WebGLErrorBoundary extends React.Component<WebGLErrorBoundaryProps, WebGLErrorBoundaryState> {
  constructor(props: WebGLErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: any): WebGLErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'WebGL 渲染上下文初始化异常',
    };
  }

  componentDidCatch(error: any, errorInfo: any) {
    console.warn('[WebGLErrorBoundary] WebGL Error caught safely:', error, errorInfo);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onReset) this.props.onReset();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center bg-[#0C1727] p-6 text-center select-none">
          <div className="w-12 h-12 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 flex items-center justify-center text-[#F59E0B] mb-4">
            <RotateCcw className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-[#EFF5FF] mb-1.5">
            WebGL 渲染上下文守护生效
          </h3>
          <p className="text-xs text-[#92A2BA] max-w-md mb-4 leading-relaxed">
            浏览器显卡通道此前受到系统中断（Web page caused context loss and was blocked）。请点击下方按钮重新连接 3D 画布，或刷新页面。
          </p>
          <div className="flex items-center gap-3">
            <button
              onClick={this.handleRetry}
              className="px-4 py-2 rounded-lg bg-[#48D8E6] hover:bg-[#38C5D3] text-[#090F1B] text-xs font-bold transition-all shadow-md active:scale-95"
            >
              重新连接 3D 画布
            </button>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-[#EFF5FF] text-xs font-medium transition-colors"
            >
              刷新页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
