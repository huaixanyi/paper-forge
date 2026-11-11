'use client';

import React, { useState, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { WorkbenchNavbar } from '@/components/layout/WorkbenchNavbar';
import { LeftToolRail } from '@/components/layout/LeftToolRail';
import { StatusBar } from '@/components/layout/StatusBar';
import { PartTree } from '@/components/workbench/PartTree';
import { PaperTree } from '@/components/workbench/PaperTree';
import { UnfoldedCanvas } from '@/components/2d/UnfoldedCanvas';
import { Step01Import } from '@/components/workbench/Step01Import';
import { Step02Seams } from '@/components/workbench/Step02Seams';
import { Step03Quality } from '@/components/workbench/Step03Quality';
import { Step04Layout } from '@/components/workbench/Step04Layout';
import { Step06Assembly } from '@/components/workbench/Step06Assembly';
import { HardwareFittingDrawer } from '@/components/workbench/HardwareFittingDrawer';
import { useEditorStore } from '@/store/useEditorStore';
import { usePluginStore } from '@/store/usePluginStore';
import { PermissionLockModal } from '@/plugins/ai-retexture/PermissionLockModal';
import { AiRetextureModal } from '@/plugins/ai-retexture/AiRetextureModal';
import { 
  Columns, Box, Layers, HardDrive, RefreshCw, AlertCircle, PlusCircle, ArrowLeft, UploadCloud, Loader2
} from 'lucide-react';
import Link from 'next/link';
import { importPdoFile } from '@/utils/pdoInterop';
import { parseUploadedFile } from '@/utils/modelLoader';

// Dynamic import ThreeCanvas to avoid SSR issues with WebGL canvas
const ThreeCanvas = dynamic(
  () => import('@/components/3d/ThreeCanvas').then((mod) => mod.ThreeCanvas),
  { ssr: false }
);

interface WorkspaceViewProps {
  projectId: string;
}

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({ projectId }) => {
  const activeStep = useEditorStore((s) => s.activeStep);
  const activeRailTool = useEditorStore((s) => s.activeRailTool);
  const setActiveRailTool = useEditorStore((s) => s.setActiveRailTool);
  const isPartTreeOpen = useEditorStore((s) => s.isPartTreeOpen);
  const currentProjectId = useEditorStore((s) => s.currentProjectId);
  const isHydrated = useEditorStore((s) => s.isHydrated);
  const loadProjectData = useEditorStore((s) => s.loadProjectData);
  const saveCurrentProjectToDisk = useEditorStore((s) => s.saveCurrentProjectToDisk);
  const loadImportedPdoProject = useEditorStore((s) => s.loadImportedPdoProject);
  const loadUploadedModel = useEditorStore((s) => s.loadUploadedModel);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);

  const activePluginModal = usePluginStore((s) => s.activeModal);
  const closePluginModal = usePluginStore((s) => s.closeModal);
  const openPlugin = usePluginStore((s) => s.openPlugin);

  const [viewMode, setViewMode] = useState<'split' | '3d' | '2d'>('split');
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    const store = useEditorStore.getState();
    if (store.currentProjectId === projectId && store.isHydrated) {
      return false;
    }
    if (typeof window !== 'undefined') {
      const cached = sessionStorage.getItem(`paperforge_project_${projectId}`);
      if (cached) return false;
    }
    return true;
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isViewportDragOver, setIsViewportDragOver] = useState<boolean>(false);
  const [isImportingDrop, setIsImportingDrop] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);

  const handleViewportDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsViewportDragOver(true);
  };

  const handleViewportDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!isViewportDragOver) {
      setIsViewportDragOver(true);
    }
  };

  const handleViewportDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsViewportDragOver(false);
    }
  };

  const handleViewportDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    dragDepthRef.current = 0;
    setIsViewportDragOver(false);
    if (e.defaultPrevented) return;
    if (!e.dataTransfer.files || e.dataTransfer.files.length === 0) return;

    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    const pdoFile = files.find((f) => /\.pdo$/i.test(f.name));
    const modelFile = files.find((f) => /\.(obj|stl|glb|gltf)$/i.test(f.name));

    if (!pdoFile && !modelFile) {
      setStatusMessage('⚠ 请拖入 Pepakura (.pdo) 纸艺工程文件或 OBJ / STL / GLB 模型文件');
      return;
    }

    setIsImportingDrop(true);
    try {
      if (pdoFile) {
        setStatusMessage(`● 正在无损解析拖入的 Pepakura 工程 ${pdoFile.name}...`);
        const pdoProject = await importPdoFile(pdoFile);
        loadImportedPdoProject(pdoProject);
        setViewMode('split');
      } else if (modelFile) {
        setStatusMessage(`● 正在解析拖入的 3D 模型 ${modelFile.name}...`);
        const parsed = await parseUploadedFile(modelFile);
        loadUploadedModel(parsed);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '拖入文件解析失败';
      setStatusMessage(`⚠ ${msg}`);
    } finally {
      setIsImportingDrop(false);
    }
  };

  // 1. Fetch exact project from local disk storage with NO BROWSER CACHE
  useEffect(() => {
    let isCancelled = false;

    async function fetchProjectFromDisk() {
      // Fast path 1: store already holds this project
      const store = useEditorStore.getState();
      if (store.currentProjectId === projectId && store.isHydrated) {
        setIsLoading(false);
        return;
      }

      // Fast path 2: instant handshake from sessionStorage (zero-latency creation)
      if (typeof window !== 'undefined') {
        const cached = sessionStorage.getItem(`paperforge_project_${projectId}`);
        if (cached) {
          try {
            const project = JSON.parse(cached);
            sessionStorage.removeItem(`paperforge_project_${projectId}`);
            loadProjectData(project);
            setIsLoading(false);
            return;
          } catch {
            // fallback to disk read
          }
        }
      }

      setIsLoading(true);
      setLoadError(null);
      try {
        // Strict cache-busting timestamp + cache: 'no-store' to guarantee zero browser caching
        const res = await fetch(`/api/workspace/${encodeURIComponent(projectId)}?_t=${Date.now()}`, {
          cache: 'no-store',
          headers: {
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
          },
        });

        if (isCancelled) return;

        if (!res.ok) {
          if (res.status === 404) {
            setLoadError(`本地存储中未检索到工程索引 [${projectId}]`);
          } else {
            const errJson = await res.json().catch(() => ({}));
            setLoadError(errJson.error || `从本地磁盘读取工程失败 (${res.status})`);
          }
          setIsLoading(false);
          return;
        }

        const data = await res.json();
        if (data.project) {
          loadProjectData(data.project);
        }
      } catch (err: any) {
        if (!isCancelled) {
          setLoadError(err.message || '连接本地存储服务失败');
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    fetchProjectFromDisk();

    return () => {
      isCancelled = true;
    };
  }, [projectId, loadProjectData]);

  // 2. Debounced auto-save to disk storage when project state changes
  useEffect(() => {
    if (!currentProjectId || currentProjectId !== projectId || !isHydrated) return;

    let timer: NodeJS.Timeout | null = null;
    const unsub = useEditorStore.subscribe((state, prevState) => {
      if (!state.isHydrated || state.currentProjectId !== projectId) return;

      const hasStateChanged =
        state.faces !== prevState.faces ||
        state.islands !== prevState.islands ||
        state.activeStep !== prevState.activeStep ||
        state.paperConfig !== prevState.paperConfig ||
        state.customSeamKeys !== prevState.customSeamKeys ||
        state.modelStats !== prevState.modelStats ||
        state.modelName !== prevState.modelName ||
        state.materials !== prevState.materials ||
        state.textureUrl !== prevState.textureUrl ||
        state.pdoMeta !== prevState.pdoMeta ||
        state.objManufacturing !== prevState.objManufacturing ||
        state.hardwareSockets !== prevState.hardwareSockets ||
        state.quality !== prevState.quality;

      if (hasStateChanged) {
        useEditorStore.setState({ isDiskSynced: false });
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          saveCurrentProjectToDisk();
        }, 1200);
      }
    });

    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [projectId, currentProjectId, isHydrated, saveCurrentProjectToDisk]);

  // Step 1 always renders in pure 3D view mode; Step 4 always renders in pure 2D view mode
  const effectiveViewMode =
    activeStep === 1 ? '3d' : activeStep === 4 ? '2d' : viewMode;

  const renderStepPanel = () => {
    switch (activeStep) {
      case 1:
        return <Step01Import />;
      case 2:
        return <Step02Seams />;
      case 3:
        return <Step03Quality />;
      case 4:
        return <Step04Layout />;
      case 5:
        return <Step06Assembly />;
      default:
        return <Step01Import />;
    }
  };

  // Loading state overlay while reading from local disk storage
  // Trigger resize event to update WebGL aspect and SVG pan/zoom on view mode switch
  useEffect(() => {
    const timer = setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 60);
    return () => clearTimeout(timer);
  }, [effectiveViewMode, isPartTreeOpen]);

  if (isLoading) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#090F1B] text-[#EFF5FF] select-none font-sans">
        <div className="flex flex-col items-center space-y-4">
          <div className="relative flex items-center justify-center">
            <div className="w-16 h-16 rounded-2xl bg-[#142034] border border-[#2C3D57] flex items-center justify-center">
              <HardDrive className="w-8 h-8 text-[#F3CA8B] animate-pulse" />
            </div>
            <div className="absolute -inset-1 rounded-2xl border-2 border-[#F3CA8B]/40 animate-ping opacity-25" />
          </div>
          <div className="text-center space-y-1">
            <h2 className="text-base font-bold text-[#EFF5FF]">正在从本地存储读取工作区...</h2>
            <p className="text-xs text-[#92A2BA] font-mono">
              工程唯一索引: <span className="text-[#F3CA8B] font-bold">{projectId}</span>
            </p>
            <p className="text-[11px] text-[#50637A]">不经过浏览器缓存 · 直接读取磁盘持久化数据</p>
          </div>
        </div>
      </div>
    );
  }

  // Error state if project does not exist on disk
  if (loadError) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#090F1B] text-[#EFF5FF] select-none font-sans p-6">
        <div className="max-w-md w-full bg-[#101B2C] border border-[#1A2940] rounded-2xl p-6 text-center space-y-5 shadow-2xl">
          <div className="w-14 h-14 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/30 flex items-center justify-center mx-auto text-[#EF4444]">
            <AlertCircle className="w-7 h-7" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-[#EFF5FF]">未找到指定工程</h3>
            <p className="text-xs text-[#92A2BA] mt-1.5">{loadError}</p>
            <div className="mt-3 bg-[#090F1B] px-3 py-2 rounded-lg border border-[#1A2940] text-xs font-mono text-[#F3CA8B]">
              ID: {projectId}
            </div>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <Link
              href="/projects"
              className="px-4 py-2 rounded-lg bg-[#142034] hover:bg-[#1A2C3F] border border-[#2C3D57] text-xs text-[#EFF5FF] font-semibold flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回作品列表</span>
            </Link>
            <button
              onClick={async () => {
                setIsLoading(true);
                try {
                  const res = await fetch('/api/workspace', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: projectId, title: `工程 ${projectId.slice(0, 6)}` }),
                  });
                  if (res.ok) {
                    window.location.reload();
                  }
                } catch {
                  setIsLoading(false);
                }
              }}
              className="px-4 py-2 rounded-lg bg-[#F3CA8B] hover:bg-[#F0CA93] text-[#090F1B] text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>以此索引创建新工程</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      onDragEnter={handleViewportDragEnter}
      onDragOver={handleViewportDragOver}
      onDragLeave={handleViewportDragLeave}
      onDrop={handleViewportDrop}
      className="h-screen w-screen flex flex-col bg-[#0B0F19] text-[#EFF5FF] overflow-hidden select-none font-sans relative"
    >
      {/* Global Viewport Drag-and-Drop Overlay for Pepakura (.pdo) & 3D Models */}
      {isViewportDragOver && (
        <div className="absolute inset-0 z-50 bg-[#0B0F19]/85 backdrop-blur-sm border-2 border-dashed border-[#8B5CF6] m-2 rounded-2xl flex flex-col items-center justify-center pointer-events-none animate-in fade-in duration-150">
          <div className="w-16 h-16 rounded-2xl bg-[#161D31] border border-[#58258A]/50 flex items-center justify-center text-[#C084FC] mb-3 shadow-2xl">
            <UploadCloud className="w-8 h-8 animate-bounce" />
          </div>
          <div className="text-base font-extrabold text-[#EFF5FF] tracking-wide">
            释放文件以无损导入 Pepakura (.pdo) 纸艺工程
          </div>
          <div className="text-xs text-[#94A3B8] mt-1 font-mono">
            1:1 还原 3D 四边面/三角面拓扑 · 2D 零件图纸坐标 · 粘合边 · 内嵌材质贴图
          </div>
        </div>
      )}

      {/* Global PDO Binary Parsing Progress Banner */}
      {isImportingDrop && (
        <div className="absolute top-[68px] left-1/2 -translate-x-1/2 z-50 bg-[#13192B]/95 border border-[#8B5CF6]/60 px-4 py-2 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs text-[#EFF5FF]">
          <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" />
          <span className="font-semibold">正在解析 Pepakura (.pdo) 二进制结构与纹理贴图...</span>
        </div>
      )}

      {/* Top Header Navbar */}
      <WorkbenchNavbar />

      {/* Main Workspace Body */}
      <div className="flex-1 flex overflow-hidden">
        {/* Leftmost Tool Rail (52px) */}
        <LeftToolRail />

        {/* Left Parts Tree Sidebar (210px) */}
        {isPartTreeOpen && (
          <aside className="w-[210px] bg-[#111726] border-r border-[#1C2640] flex flex-col overflow-hidden flex-shrink-0 animate-in fade-in duration-150">
            <PartTree />

            {/* View Mode Switcher */}
            <div className="p-3 border-t border-[#1C2640] mt-auto">
              <span className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider block mb-2">
                {activeStep === 1
                  ? '视口布局模式 (纯3D)'
                  : activeStep === 4
                  ? '视口布局模式 (纯2D)'
                  : '视口布局模式'}
              </span>
              <div className="grid grid-cols-3 gap-1 bg-[#161D31] p-1 rounded-lg border border-[#222E4D] text-xs">
                <button
                  onClick={() => activeStep !== 1 && activeStep !== 4 && setViewMode('split')}
                  disabled={activeStep === 1 || activeStep === 4}
                  title={
                    activeStep === 1
                      ? '步骤 1 固定为纯 3D 模型渲染视图'
                      : activeStep === 4
                      ? '步骤 4 固定为纯 2D 展开排版画布'
                      : '分屏视图 (3D + 2D)'
                  }
                  className={`py-1 rounded-md flex items-center justify-center transition-all ${
                    effectiveViewMode === 'split'
                      ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-[0_0_8px_rgba(139,92,246,0.35)]'
                      : 'text-[#94A3B8] hover:text-[#EFF5FF] disabled:opacity-35 disabled:cursor-not-allowed'
                  }`}
                >
                  <Columns className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => activeStep !== 4 && setViewMode('3d')}
                  disabled={activeStep === 4}
                  title={activeStep === 4 ? '步骤 4 固定为纯 2D 展开排版画布' : '纯 3D 视图'}
                  className={`py-1 rounded-md flex items-center justify-center transition-all ${
                    effectiveViewMode === '3d'
                      ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-[0_0_8px_rgba(139,92,246,0.35)]'
                      : 'text-[#94A3B8] hover:text-[#EFF5FF] disabled:opacity-35 disabled:cursor-not-allowed'
                  }`}
                >
                  <Box className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => activeStep !== 1 && setViewMode('2d')}
                  disabled={activeStep === 1}
                  title={activeStep === 1 ? '步骤 1 固定为纯 3D 模型渲染视图' : '纯 2D 展开画布'}
                  className={`py-1 rounded-md flex items-center justify-center transition-all ${
                    effectiveViewMode === '2d'
                      ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-[0_0_8px_rgba(139,92,246,0.35)]'
                      : 'text-[#94A3B8] hover:text-[#EFF5FF] disabled:opacity-35 disabled:cursor-not-allowed'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </aside>
        )}

        {/* Paper Tree Sidebar (纸张结构树) (210px) - Located immediately to the right of PartTree, visible ONLY in Step 4 (展开排版) */}
        {activeStep === 4 && (
          <aside className="w-[210px] bg-[#111726] border-r border-[#1C2640] flex flex-col overflow-hidden flex-shrink-0 animate-in fade-in duration-150">
            <PaperTree />
          </aside>
        )}

        {/* Center Main Work Canvas Area */}
        <main className="flex-1 flex overflow-hidden relative">
          {/* 3D Canvas Viewport - Kept permanently mounted to preserve WebGL context & avoid browser context loss */}
          <div
            style={{ display: effectiveViewMode === '2d' ? 'none' : 'block' }}
            className={`h-full relative ${
              effectiveViewMode === 'split'
                ? 'w-1/2 border-r border-[#1C2640]'
                : 'w-full'
            }`}
          >
            <ThreeCanvas />
          </div>

          {/* 2D Unfolded Canvas Viewport - Kept permanently mounted to preserve SVG state & avoid re-render cost */}
          <div
            style={{ display: effectiveViewMode === '3d' ? 'none' : 'block' }}
            className={`h-full relative ${
              effectiveViewMode === 'split' ? 'w-1/2' : 'w-full'
            }`}
          >
            <UnfoldedCanvas />
          </div>
        </main>

        <aside className="w-[320px] bg-[#111726] border-l border-[#1C2640] flex flex-col z-20 flex-shrink-0">
          {renderStepPanel()}
        </aside>
      </div>

      {/* Bottom Status Bar */}
      <StatusBar />

      {/* Plugin Modals */}
      <PermissionLockModal
        isOpen={activePluginModal === 'permission-lock'}
        onClose={closePluginModal}
        onUnlocked={() => {
          openPlugin('ai-retexture');
        }}
      />
      <AiRetextureModal
        isOpen={activePluginModal === 'ai-retexture'}
        onClose={closePluginModal}
      />
    </div>
  );
};
