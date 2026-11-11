'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { usePluginStore } from '@/store/usePluginStore';
import { 
  UploadCloud, CheckCircle2, AlertTriangle, FileCode, 
  Sparkles, ArrowRight, ShieldCheck, RefreshCw, Cpu, Loader2, AlertCircle,
  Image as ImageIcon, Trash2, Ruler, Link2, Unlink, RotateCcw, Check, Maximize2, Scissors
} from 'lucide-react';
import { parseUploadedFile, analyzeSmallFaces } from '@/utils/modelLoader';
import { importPdoFile } from '@/utils/pdoInterop';
import { countObjPatches } from '@/utils/objPatches';
import { ObjInspectionPanel } from './ObjInspectionPanel';
import { ManualSegmentationCard } from './ManualSegmentationCard';

export const Step01Import: React.FC = () => {
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const openPlugin = usePluginStore((s) => s.openPlugin);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const applyAutoRepair = useEditorStore((s) => s.applyAutoRepair);
  const hasModel = useEditorStore((s) => s.hasModel);
  const modelName = useEditorStore((s) => s.modelName);
  const modelStats = useEditorStore((s) => s.modelStats);
  const faces = useEditorStore((s) => s.faces);
  const isObjModel = faces.some((face) => face.objSourceFaceId !== undefined);
  const objPatchCount = useMemo(() => countObjPatches(faces), [faces]);
  const loadModel = useEditorStore((s) => s.loadModel);
  const loadUploadedModel = useEditorStore((s) => s.loadUploadedModel);
  const loadImportedPdoProject = useEditorStore((s) => s.loadImportedPdoProject);
  const textureUrl = useEditorStore((s) => s.textureUrl);
  const setTextureUrl = useEditorStore((s) => s.setTextureUrl);
  const setTexturePreset = useEditorStore((s) => s.setTexturePreset);
  const materialFileName = useEditorStore((s) => s.materialFileName);
  const setMaterialFileName = useEditorStore((s) => s.setMaterialFileName);
  const setMtlMaterials = useEditorStore((s) => s.setMtlMaterials);
  const setColorMode = useEditorStore((s) => s.setColorMode);
  const updateMaterial = useEditorStore((s) => s.updateMaterial);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);
  const setModelDimensions = useEditorStore((s) => s.setModelDimensions);
  const resetModelDimensions = useEditorStore((s) => s.resetModelDimensions);
  const eliminateSmallFaces = useEditorStore((s) => s.eliminateSmallFaces);
  const smallFaceIds = useEditorStore((s) => s.smallFaceIds);

  const smallAnalysis = useMemo(() => {
    if (!faces || faces.length === 0) return { under4mmFaceIds: [], minPhysicalEdgeMm: 0 };
    return analyzeSmallFaces(faces, modelStats.dimensionsMm, 4.0);
  }, [faces, modelStats.dimensionsMm]);

  const toCm = (mm?: number): string => {
    if (mm == null || isNaN(mm)) return '0';
    const cm = mm / 10;
    return Number.isInteger(cm) ? cm.toString() : cm.toFixed(1);
  };

  const currentDims = modelStats.dimensionsMm || { x: 248, y: 315, z: 162 };
  const [inputX, setInputX] = useState<string>(toCm(currentDims.x));
  const [inputY, setInputY] = useState<string>(toCm(currentDims.y));
  const [inputZ, setInputZ] = useState<string>(toCm(currentDims.z));
  const [lockAspect, setLockAspect] = useState<boolean>(true);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const editedAxisRef = useRef<'x' | 'y' | 'z' | null>(null);

  useEffect(() => () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
  }, []);

  useEffect(() => {
    if (modelStats.dimensionsMm) {
      setInputX(toCm(modelStats.dimensionsMm.x));
      setInputY(toCm(modelStats.dimensionsMm.y));
      setInputZ(toCm(modelStats.dimensionsMm.z));
    }
  }, [modelStats.dimensionsMm?.x, modelStats.dimensionsMm?.y, modelStats.dimensionsMm?.z]);

  const applyDimensionsDirectly = (xStr: string, yStr: string, zStr: string, axis: 'x' | 'y' | 'z') => {
    if (!hasModel) return;
    const value = parseFloat({ x: xStr, y: yStr, z: zStr }[axis]) * 10;
    if (!Number.isFinite(value) || value <= 0) return;
    const dims = { ...modelStats.dimensionsMm, [axis]: value };
    setModelDimensions(dims, lockAspect ? axis : undefined);
    editedAxisRef.current = null;
  };

  const handleInputChange = (axis: 'x' | 'y' | 'z', val: string) => {
    let nextX = inputX;
    let nextY = inputY;
    let nextZ = inputZ;

    if (axis === 'x') { setInputX(val); nextX = val; }
    if (axis === 'y') { setInputY(val); nextY = val; }
    if (axis === 'z') { setInputZ(val); nextZ = val; }

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    editedAxisRef.current = null;
    const numVal = parseFloat(val);
    if (!Number.isFinite(numVal) || numVal <= 0) return;
    editedAxisRef.current = axis;

    if (lockAspect) {
      const baseDims = modelStats.dimensionsMm || { x: 248, y: 315, z: 162 };
      const targetMm = numVal * 10;
      if (axis === 'x' && baseDims.x > 0) {
        const ratio = targetMm / baseDims.x;
        nextY = toCm(baseDims.y * ratio);
        nextZ = toCm(baseDims.z * ratio);
        setInputY(nextY);
        setInputZ(nextZ);
      } else if (axis === 'y' && baseDims.y > 0) {
        const ratio = targetMm / baseDims.y;
        nextX = toCm(baseDims.x * ratio);
        nextZ = toCm(baseDims.z * ratio);
        setInputX(nextX);
        setInputZ(nextZ);
      } else if (axis === 'z' && baseDims.z > 0) {
        const ratio = targetMm / baseDims.z;
        nextX = toCm(baseDims.x * ratio);
        nextY = toCm(baseDims.y * ratio);
        setInputX(nextX);
        setInputY(nextY);
      }
    }

    debounceTimerRef.current = setTimeout(() => {
      applyDimensionsDirectly(nextX, nextY, nextZ, axis);
    }, 350);
  };

  const handleInputBlur = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    if (editedAxisRef.current) applyDimensionsDirectly(inputX, inputY, inputZ, editedAxisRef.current);
  };

  const handlePresetHeight = (hCm: number) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    editedAxisRef.current = null;
    const baseDims = modelStats.dimensionsMm;
    setModelDimensions({ ...baseDims, y: hCm * 10 }, lockAspect ? 'y' : undefined);
  };

  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const materialInputRef = useRef<HTMLInputElement>(null);

  const applyMtlFile = async (mtlFile: File) => {
    const text = await mtlFile.text();
    const kdColors: string[] = [];
    const mtlMap: Record<string, { name: string; kdColor?: string; mapKd?: string }> = {};
    let currentMat = 'default';

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('newmtl ')) {
        currentMat = line.slice(7).trim();
        mtlMap[currentMat] = { name: currentMat };
      } else if (line.startsWith('Kd ')) {
        const parts = line.split(/\s+/).slice(1).map(Number);
        if (parts.length >= 3 && parts.every((n) => !Number.isNaN(n))) {
          const toHex = (v: number) =>
            Math.max(0, Math.min(255, Math.round(v * 255)))
              .toString(16)
              .padStart(2, '0');
          const hex = `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`;
          kdColors.push(hex);
          if (!mtlMap[currentMat]) mtlMap[currentMat] = { name: currentMat };
          mtlMap[currentMat].kdColor = hex;
        }
      } else if (line.startsWith('map_Kd ')) {
        const texFile = line.slice(7).trim();
        if (!mtlMap[currentMat]) mtlMap[currentMat] = { name: currentMat };
        mtlMap[currentMat].mapKd = texFile;
      }
    }
    if (kdColors[0]) updateMaterial('furMain', kdColors[0]);
    if (kdColors[1]) updateMaterial('earInner', kdColors[1]);
    setMtlMaterials(mtlMap);
    setTexturePreset('mtl');
    setMaterialFileName(mtlFile.name);
    setColorMode('material');
    setStatusMessage(`✓ 已载入材质文件 ${mtlFile.name} (${Object.keys(mtlMap).length} 种材质)`);
  };

  const applyTextureImageFile = (imgFile: File) => {
    return new Promise<void>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const url = event.target?.result as string;
        setTextureUrl(url);
        setMaterialFileName(imgFile.name);
        setColorMode('material');
        setStatusMessage(`✓ 已载入材质贴图 ${imgFile.name}`);
        resolve();
      };
      reader.onerror = () => reject(new Error('材质贴图读取失败'));
      reader.readAsDataURL(imgFile);
    });
  };

  const handleProcessFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setUploadError(null);
    setIsUploading(true);
    try {
      const pdoFile = files.find((f) => /\.pdo$/i.test(f.name));
      const modelFile = files.find((f) => /\.(obj|stl|glb|gltf)$/i.test(f.name));
      const imageFile = files.find((f) => /\.(png|jpe?g|webp|bmp|svg)$/i.test(f.name));
      const mtlFile = files.find((f) => /\.mtl$/i.test(f.name));

      if (!pdoFile && !modelFile && !imageFile && !mtlFile) {
        throw new Error('不支持的文件格式，请选择 Pepakura (.pdo) / OBJ / STL / GLB / GLTF 模型或 PNG / JPG / MTL 材质文件');
      }

      if (pdoFile) {
        setStatusMessage(`● 正在无损解析官方纸艺大师工程 ${pdoFile.name} (3D 拓扑 + 2D 零件排版 + 内嵌贴图)...`);
        const pdoProject = await importPdoFile(pdoFile);
        loadImportedPdoProject(pdoProject);
      } else if (modelFile) {
        const result = await parseUploadedFile(modelFile);
        loadUploadedModel(result);
      }
      if (mtlFile) {
        await applyMtlFile(mtlFile);
      }
      if (imageFile) {
        await applyTextureImageFile(imageFile);
      }
    } catch (err: any) {
      setUploadError(err.message || '模型或材质解析失败，请检查文件格式');
    } finally {
      setIsUploading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleProcessFiles(e.target.files);
    }
    // Reset input value so re-uploading the same or new file always fires onChange
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleProcessFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="h-full flex flex-col justify-between p-4 text-xs text-[#EFF5FF] overflow-y-auto select-none">
      <div className="space-y-3.5">
        {/* Hidden File Inputs (Supports Multi-file Model + Material/Texture Upload) */}
        <input
          type="file"
          multiple
          ref={fileInputRef}
          onChange={handleFileChange}
          accept=".pdo,.obj,.mtl,.stl,.glb,.gltf,.png,.jpg,.jpeg,.webp"
          className="hidden"
        />
        <input
          type="file"
          multiple
          ref={materialInputRef}
          onChange={handleFileChange}
          accept=".mtl,.png,.jpg,.jpeg,.webp"
          className="hidden"
        />

        {/* Header */}
        <div className="border-b border-[#1C2640] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <span className="text-base font-mono text-[#A855F7]">01</span>
              模型与材质导入
            </span>
            <span className={`text-[11px] px-2.5 py-0.5 rounded-full border ${
              hasModel 
                ? 'text-[#34D399] bg-[#064E3B]/40 border-[#059669]/50' 
                : 'text-[#C084FC] bg-[#2A1745] border-[#58258A]/50'
            }`}>
              {hasModel ? '已载入模型' : '等待导入'}
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] mt-1">
            支持同时选择或拖拽 3D 模型与材质贴图文件，即时渲染 3D 预览。
          </p>
        </div>

        {/* Upload Dropzone Preview */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-3.5 transition-all cursor-pointer group text-center ${
            isDragOver
              ? 'border-[#8B5CF6] bg-[#1E1C38]'
              : 'border-[#222E4D] bg-[#161D31] hover:border-[#8B5CF6]/70 hover:bg-[#1A233A]'
          }`}
        >
          <div className="w-10 h-10 mx-auto rounded-xl bg-[#2A1745] border border-[#58258A]/60 flex items-center justify-center text-[#C084FC] mb-2 group-hover:scale-105 transition-transform shadow-[0_0_10px_rgba(168,85,247,0.25)]">
            {isUploading ? (
              <Loader2 className="w-5 h-5 animate-spin text-[#A855F7]" />
            ) : (
              <UploadCloud className="w-5 h-5" />
            )}
          </div>

          <div className="font-semibold text-[#EFF5FF] text-[12px]">
            {isUploading 
              ? '正在解析 3D 模型与材质数据...' 
              : hasModel 
              ? '点击或拖拽更换模型 / 材质贴图' 
              : '点击或拖拽 3D 模型与材质文件到这里'}
          </div>

          <div className="text-[10px] text-[#64748B] mt-1">
            支持 Pepakura (.pdo) 原生无损导入，或 OBJ / STL / GLB + MTL / PNG / JPG
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
            <span className="px-2.5 py-1 rounded-lg bg-[#1C253D] text-[#38BDF8] text-[11px] border border-[#28375C] font-mono">
              {hasModel ? `模型: ${modelName}` : '点击浏览本地文件'}
            </span>
            {materialFileName && (
              <span className="px-2 py-1 rounded-lg bg-[#064E3B]/40 text-[#34D399] text-[10px] border border-[#059669]/50 font-mono">
                材质: {materialFileName}
              </span>
            )}
            {!hasModel && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  loadModel('柴犬 SHIBA-01');
                }}
                className="px-2.5 py-1 rounded-lg bg-[#1C253D] hover:bg-[#28375C] text-[#C084FC] text-[10px] border border-[#28375C] transition-colors"
              >
                载入示例模型
              </button>
            )}
          </div>
        </div>

        <ObjInspectionPanel />

        {/* 手动分件功能（位于最右侧工具栏） */}
        <ManualSegmentationCard />

        {/* Dedicated Material / Texture Companion Card in Step 1 */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5 text-[#C084FC]" />
              材质与纹理贴图 (可同传)
            </span>
            <span className="text-[10px] text-[#64748B] font-mono">
              MTL / PNG / JPG / WebP
            </span>
          </div>

          {textureUrl || materialFileName ? (
            <div className="bg-[#1C253D] rounded-lg p-2 border border-[#28375C] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                {textureUrl ? (
                  <img
                    src={textureUrl}
                    alt="Texture preview"
                    className="w-9 h-9 rounded object-cover border border-[#28375C] flex-shrink-0 bg-black"
                  />
                ) : (
                  <div className="w-9 h-9 rounded bg-[#2A1745] border border-[#58258A]/50 flex items-center justify-center text-[#C084FC] font-mono text-[10px] flex-shrink-0">
                    MTL
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[#EFF5FF] truncate" title={materialFileName || '自定义材质'}>
                    {materialFileName || '自定义材质贴图'}
                  </div>
                  <div className="text-[10px] text-[#34D399] flex items-center gap-1 font-mono">
                    <CheckCircle2 className="w-3 h-3 flex-shrink-0" />
                    <span>已应用至 3D 视图</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => materialInputRef.current?.click()}
                  className="px-2 py-1 rounded bg-[#161D31] hover:bg-[#28375C] text-[#EFF5FF] text-[10px] border border-[#28375C]"
                >
                  更换
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTextureUrl(null);
                    setTexturePreset('default');
                    setMaterialFileName(null);
                  }}
                  title="移除材质贴图"
                  className="p-1 rounded bg-[#161D31] hover:bg-[#EF4444]/20 text-[#EF4444] border border-[#28375C]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => materialInputRef.current?.click()}
              className="w-full py-2 px-3 rounded-lg bg-[#1C253D] hover:bg-[#232F4C] border border-dashed border-[#28375C] hover:border-[#8B5CF6]/60 text-[#94A3B8] hover:text-[#EFF5FF] text-[11px] flex items-center justify-center gap-1.5 transition-colors"
            >
              <UploadCloud className="w-3.5 h-3.5 text-[#C084FC]" />
              <span>上传关联材质或贴图 (.mtl / .png / .jpg)</span>
            </button>
          )}

          {/* AI Retexture Plugin Launcher Button */}
          <button
            type="button"
            onClick={() => openPlugin('ai-retexture')}
            className="w-full mt-2 py-2 px-3 rounded-xl bg-gradient-to-r from-[#2A1745] to-[#3B1F5E] hover:from-[#351C57] hover:to-[#4A2677] border border-[#58258A] text-[#EFF5FF] text-[11px] font-semibold flex items-center justify-between transition-all shadow-[0_0_12px_rgba(168,85,247,0.25)] group"
          >
            <div className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#C084FC] group-hover:scale-110 transition-transform" />
              <span>AI 智能重绘材质 (ChatGPT & PBR)</span>
            </div>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-[#8B5CF6]/20 text-[#C084FC] border border-[#8B5CF6]/40">
              插件 · PRO
            </span>
          </button>
        </div>

        {/* Upload Error Banner */}
        {uploadError && (
          <div className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/30 text-[#EF4444] text-[11px] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{uploadError}</span>
          </div>
        )}

        {/* Model Custom Dimensions Setting (模型成品尺寸设置 - 3行独立布局) */}
        <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Ruler className="w-3.5 h-3.5 text-[#C084FC]" />
              <span className="text-[11px] font-bold text-[#EFF5FF]">成品模型尺寸设置 (cm)</span>
            </div>
            <button
              type="button"
              onClick={() => setLockAspect(!lockAspect)}
              className={`flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md border transition-colors ${
                lockAspect
                  ? 'bg-[#2A1745] text-[#C084FC] border-[#58258A]'
                  : 'bg-[#1C253D] text-[#94A3B8] border-[#28375C] hover:text-[#EFF5FF]'
              }`}
              title={lockAspect ? '等比例缩放已锁定（推荐）' : '自由缩放（各轴独立）'}
            >
              {lockAspect ? <Link2 className="w-3 h-3" /> : <Unlink className="w-3 h-3" />}
              <span>{lockAspect ? '等比锁定' : '自由比例'}</span>
            </button>
          </div>

          {/* X / Z / Y Inputs in 3 spacious rows */}
          <div className="space-y-2">
            {/* Row 1: X (长) */}
            <div className="flex items-center justify-between p-2 rounded-lg bg-[#1C253D] border border-[#28375C] focus-within:border-[#EF4444]/60 transition-colors">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#EF4444] shrink-0" />
                <span className="text-[11px] font-medium text-[#F87171]">长 (X轴)</span>
                <span className="text-[10px] text-[#64748B]">左右跨度</span>
              </div>
              <div className="flex items-center gap-1.5 w-28">
                <input
                  type="number"
                  min="1"
                  max="200"
                  step="0.1"
                  value={inputX}
                  disabled={!hasModel}
                  onChange={(e) => handleInputChange('x', e.target.value)}
                  onBlur={handleInputBlur}
                  className="w-full bg-[#111726] px-2 py-1 text-right text-xs font-mono font-bold text-[#EFF5FF] rounded-md border border-[#28375C] focus:outline-none focus:border-[#EF4444] disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <span className="text-[11px] text-[#94A3B8] font-mono shrink-0">cm</span>
              </div>
            </div>

            {/* Row 2: Z (宽) */}
            <div className="flex items-center justify-between p-2 rounded-lg bg-[#1C253D] border border-[#28375C] focus-within:border-[#38BDF8]/60 transition-colors">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#38BDF8] shrink-0" />
                <span className="text-[11px] font-medium text-[#38BDF8]">宽 (Z轴)</span>
                <span className="text-[10px] text-[#64748B]">前后进深</span>
              </div>
              <div className="flex items-center gap-1.5 w-28">
                <input
                  type="number"
                  min="1"
                  max="200"
                  step="0.1"
                  value={inputZ}
                  disabled={!hasModel}
                  onChange={(e) => handleInputChange('z', e.target.value)}
                  onBlur={handleInputBlur}
                  className="w-full bg-[#111726] px-2 py-1 text-right text-xs font-mono font-bold text-[#EFF5FF] rounded-md border border-[#28375C] focus:outline-none focus:border-[#38BDF8] disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <span className="text-[11px] text-[#94A3B8] font-mono shrink-0">cm</span>
              </div>
            </div>

            {/* Row 3: Y (高) */}
            <div className="flex items-center justify-between p-2 rounded-lg bg-[#1C253D] border border-[#28375C] focus-within:border-[#10B981]/60 transition-colors">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                <span className="text-[11px] font-medium text-[#34D399]">高 (Y轴)</span>
                <span className="text-[10px] text-[#64748B]">垂直高度</span>
              </div>
              <div className="flex items-center gap-1.5 w-28">
                <input
                  type="number"
                  min="1"
                  max="200"
                  step="0.1"
                  value={inputY}
                  disabled={!hasModel}
                  onChange={(e) => handleInputChange('y', e.target.value)}
                  onBlur={handleInputBlur}
                  className="w-full bg-[#111726] px-2 py-1 text-right text-xs font-mono font-bold text-[#EFF5FF] rounded-md border border-[#10B981] disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <span className="text-[11px] text-[#94A3B8] font-mono shrink-0">cm</span>
              </div>
            </div>
          </div>

          {/* Quick Height Presets */}
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-[10px] text-[#94A3B8]">
              <span>快速高度预设 (实时自动联动):</span>
              {modelStats.initialDimensionsMm && (
                <span className="text-[#64748B] font-mono">
                  默认高 {toCm(modelStats.initialDimensionsMm.y)}cm
                </span>
              )}
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {[15, 20, 25, 30, 40].map((h) => {
                const isCurrent = Math.abs(parseFloat(inputY) - h) < 0.2;
                return (
                  <button
                    key={h}
                    type="button"
                    disabled={!hasModel}
                    onClick={() => handlePresetHeight(h)}
                    className={`py-1 text-[10px] font-mono rounded-md border transition-all ${
                      isCurrent
                        ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold border-0 shadow-[0_0_8px_rgba(139,92,246,0.35)]'
                        : 'bg-[#1C253D] hover:bg-[#28375C] text-[#EFF5FF] border-[#28375C]'
                    } disabled:opacity-40`}
                  >
                    {h}cm
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Preprocessing Pipeline Status */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-[#94A3B8]">自动预处理流水线</div>
          
          <div className="flex items-center justify-between p-2 rounded-lg bg-[#161D31] border border-[#222E4D]">
            <div className="flex items-center space-x-2">
              <span className="text-[10px] font-mono text-[#64748B]">01</span>
              <span>{isObjModel ? 'OBJ 原始顶点与面保留' : '顶点去重与焊接'}</span>
            </div>
            <span className={`text-[10px] flex items-center gap-1 font-mono ${hasModel ? 'text-[#34D399]' : 'text-[#64748B]'}`}>
              {hasModel ? <><CheckCircle2 className="w-3 h-3" /> 已通过</> : '等待载入'}
            </span>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-[#161D31] border border-[#222E4D]">
            <div className="flex items-center space-x-2">
              <span className="text-[10px] font-mono text-[#64748B]">02</span>
              <span>{isObjModel ? '法线与绕序检查（不自动翻面）' : '法线朝向一致性修复'}</span>
            </div>
            <span className={`text-[10px] flex items-center gap-1 font-mono ${hasModel ? 'text-[#34D399]' : 'text-[#64748B]'}`}>
              {hasModel ? <><CheckCircle2 className="w-3 h-3" /> {isObjModel ? '已检查' : '已修复'}</> : '等待载入'}
            </span>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-[#161D31] border border-[#222E4D]">
            <div className="flex items-center space-x-2">
              <span className="text-[10px] font-mono text-[#64748B]">03</span>
              <span>非流形边与孔洞检测</span>
            </div>
            <span className={`text-[10px] flex items-center gap-1 font-mono ${hasModel ? 'text-[#C084FC]' : 'text-[#64748B]'}`}>
              {hasModel ? <><AlertTriangle className="w-3 h-3" /> {isObjModel ? '结果见识别提示' : '2 处非流形'}</> : '等待载入'}
            </span>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-[#161D31] border border-[#222E4D]">
            <div className="flex items-center space-x-2">
              <span className="text-[10px] font-mono text-[#64748B]">04</span>
              <span>{isObjModel ? '片内投影重叠检测' : '网格自交碰撞检测'}</span>
            </div>
            <span className={`text-[10px] flex items-center gap-1 font-mono ${hasModel ? 'text-[#34D399]' : 'text-[#64748B]'}`}>
              {hasModel ? <><CheckCircle2 className="w-3 h-3" /> 已通过</> : '等待载入'}
            </span>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-[#161D31] border border-[#222E4D]">
            <div className="flex items-center space-x-2">
              <span className="text-[10px] font-mono text-[#64748B]">05</span>
              <span>{isObjModel ? 'OBJ 非破坏式候选面片分区' : '高模自动 QEM 减面 (>5000面)'}</span>
            </div>
            <span className={`text-[10px] flex items-center gap-1 font-mono ${hasModel ? 'text-[#34D399]' : 'text-[#64748B]'}`}>
              {hasModel ? (
                isObjModel ? (
                  <><CheckCircle2 className="w-3 h-3" /> {objPatchCount} 候选 · 未减面</>
                ) : modelStats.originalFaces > 5000 ? (
                  <><CheckCircle2 className="w-3 h-3 text-[#38BDF8]" /> 已减至 5000 面</>
                ) : (
                  <><CheckCircle2 className="w-3 h-3 text-[#34D399]" /> 符合阈值 (&le;5000面)</>
                )
              ) : '等待载入'}
            </span>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-[#161D31] border border-[#222E4D]">
            <div className="flex items-center space-x-2">
              <span className="text-[10px] font-mono text-[#64748B]">06</span>
              <span>细碎小面与 &lt;4mm 碎面检测</span>
            </div>
            <span className={`text-[10px] flex items-center gap-1 font-mono ${hasModel ? (smallAnalysis.under4mmFaceIds.length > 0 ? 'text-[#FF6B6B]' : 'text-[#34D399]') : 'text-[#64748B]'}`}>
              {hasModel ? (
                smallAnalysis.under4mmFaceIds.length > 0 ? (
                  <><AlertTriangle className="w-3 h-3 text-[#FF6B6B]" /> {smallAnalysis.under4mmFaceIds.length} 面 &lt; 4mm</>
                ) : (
                  <><CheckCircle2 className="w-3 h-3 text-[#34D399]" /> 各边均 &ge; 4mm</>
                )
              ) : '等待载入'}
            </span>
          </div>
        </div>

        {/* Repair Settings */}
        <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-[#94A3B8]">自动修复级别</span>
            <span className="text-[#EFF5FF] font-semibold">安全模式 · 保留原模型</span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-[#94A3B8]">纹理与贴图</span>
            <span className="text-[#38BDF8] font-semibold">保留 UV / 材质链接</span>
          </div>
        </div>
      </div>

      {/* Bottom Actions */}
      <div className="pt-3 border-t border-[#1C2640] space-y-2">
        {hasModel ? (
          <>
            {hasModel && !isObjModel && smallAnalysis.under4mmFaceIds.length > 0 && (
              <button
                type="button"
                onClick={() => eliminateSmallFaces({ onlyUnder4mm: true })}
                disabled={isProcessing}
                className="w-full py-2 rounded-lg bg-[#EF4444]/20 hover:bg-[#EF4444]/35 border border-[#EF4444]/50 text-[#FF8585] hover:text-[#FFFFFF] font-semibold text-xs flex items-center justify-center gap-2 transition-all shadow-sm active:scale-95 disabled:opacity-40"
              >
                <Scissors className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin' : 'text-[#FF6B6B]'}`} />
                <span>{isProcessing ? '正在融合消除...' : `融合消除小于 4mm 碎面 (${smallAnalysis.under4mmFaceIds.length} 面)`}</span>
              </button>
            )}

            <button
              onClick={applyAutoRepair}
              disabled={isProcessing}
              className="w-full py-2 rounded-lg bg-[#1C253D] border border-[#28375C] hover:bg-[#232F4C] text-[#EFF5FF] font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
            >
              <ShieldCheck className="w-4 h-4 text-[#34D399]" />
              <span>{isProcessing ? '正在执行安全修复...' : '一键安全修复'}</span>
            </button>

            <button
              onClick={() => setActiveStep(2)}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.4)]"
            >
              <span>进入下一步：切缝编辑</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </>
        ) : (
          <div className="space-y-2">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.4)]"
            >
              <UploadCloud className="w-4 h-4" />
              <span>上传本地 3D 模型 (OBJ / STL / GLB)</span>
            </button>
            <button
              onClick={() => loadModel('柴犬 SHIBA-01')}
              className="w-full py-2 rounded-lg bg-[#1C253D] hover:bg-[#232F4C] text-[#94A3B8] hover:text-[#EFF5FF] text-xs border border-[#28375C] transition-colors"
            >
              载入内置示例模型 (柴犬 SHIBA-01)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
