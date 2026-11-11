'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEditorStore } from '@/store/useEditorStore';
import { useUserStore } from '@/store/useUserStore';
import { 
  RotateCcw, RotateCw, Save, Download, 
  ChevronRight, CheckCircle2, FolderArchive, 
  AlertTriangle, HardDrive, Hash, Copy, Check, 
  ChevronDown, Plus, ExternalLink, Loader2, Lock, FileCode2, FileText
} from 'lucide-react';
import { DiskProjectSummary } from '@/types/model';
import { exportCurrentProjectToPdo } from '@/utils/pdoInterop';

export const WorkbenchNavbar: React.FC = () => {
  const router = useRouter();
  const activeStep = useEditorStore((s) => s.activeStep);
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const saveSnapshot = useEditorStore((s) => s.saveSnapshot);
  const resetToImportedModel = useEditorStore((s) => s.resetToImportedModel);
  const undo = useEditorStore((s) => s.undo);
  const undoDeleteEyeFaces = useEditorStore((s) => s.undoDeleteEyeFaces);
  const historyStack = useEditorStore((s) => s.historyStack);
  const deletedEyeFaceIds = useEditorStore((s) => s.deletedEyeFaceIds);
  const hasModel = useEditorStore((s) => s.hasModel);
  const modelName = useEditorStore((s) => s.modelName);
  const currentProjectId = useEditorStore((s) => s.currentProjectId);
  const isDiskSynced = useEditorStore((s) => s.isDiskSynced);
  const isDiskSaving = useEditorStore((s) => s.isDiskSaving);
  const lastSavedAt = useEditorStore((s) => s.lastSavedAt);
  const saveCurrentProjectToDisk = useEditorStore((s) => s.saveCurrentProjectToDisk);

  const hasAiPermission = useUserStore((s) => s.hasPermission('ai_retexture'));
  const togglePermission = useUserStore((s) => s.togglePermission);

  const [showSwitcher, setShowSwitcher] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [isExportingPdo, setIsExportingPdo] = useState(false);
  const [projectsList, setProjectsList] = useState<DiskProjectSummary[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [copied, setCopied] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  // Hotkey support for Undo (Cmd+Z) and Redo / Reset to initial imported model (Cmd+Shift+Z)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (hasModel) {
          resetToImportedModel();
        }
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
        if (hasModel && (historyStack.length > 0 || deletedEyeFaceIds.length > 0)) {
          e.preventDefault();
          undo();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasModel, resetToImportedModel, historyStack, deletedEyeFaceIds, undo]);

  const steps = [
    { num: 1, label: '导入修复' },
    { num: 2, label: '切缝编辑' },
    { num: 3, label: '质量检测' },
    { num: 4, label: '展开排版' },
    { num: 5, label: '拼装导出' },
  ];

  // Load project summaries when opening switcher dropdown
  useEffect(() => {
    if (!showSwitcher) return;

    let isMounted = true;
    setIsLoadingProjects(true);

    fetch(`/api/workspace?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
      },
    })
      .then((res) => res.json())
      .then((data) => {
        if (isMounted && data.projects) {
          setProjectsList(data.projects);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (isMounted) setIsLoadingProjects(false);
      });

    return () => {
      isMounted = false;
    };
  }, [showSwitcher]);

  // Click outside to close switcher & export dropdowns
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowSwitcher(false);
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setShowExportMenu(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleCopyLink = () => {
    if (!currentProjectId) return;
    const url = `${window.location.origin}/workspace/${currentProjectId}`;
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCreateNewProject = async () => {
    try {
      const res = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data.id) {
          setShowSwitcher(false);
          router.push(`/workspace/${data.id}`);
        }
      }
    } catch (err) {
      console.error('Failed to create new project:', err);
    }
  };

  const handleManualSave = async () => {
    saveSnapshot('手动保存快照');
    await saveCurrentProjectToDisk();
  };

  return (
    <header className="h-[60px] bg-[#0D111F] border-b border-[#1C2640] px-4 flex items-center justify-between select-none z-30 gap-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {/* Left: Brand Logo, Breadcrumb & Project Switcher */}
      <div className="flex items-center space-x-3 flex-shrink-0 whitespace-nowrap">
        <Link href="/" className="flex items-center space-x-2.5 text-[#EFF5FF] hover:opacity-90 transition-opacity">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#8B5CF6] to-[#6D28D9] flex items-center justify-center text-white shadow-[0_0_12px_rgba(139,92,246,0.5)] flex-shrink-0">
            <span className="text-sm font-bold">◇</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-extrabold tracking-wider text-sm text-[#EFF5FF]">
              PAPERFORGE
            </span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#2A1745] text-[#C084FC] border border-[#58258A]/60 font-medium">
              纸艺工作台
            </span>
          </div>
        </Link>
        
        <span className="text-[#2B3754]">/</span>

        <div className="flex items-center space-x-2 text-xs">
          <Link href="/projects" className="text-[#94A3B8] hover:text-[#EFF5FF] transition-colors flex items-center gap-1">
            <FolderArchive className="w-3.5 h-3.5" />
            <span>我的项目</span>
          </Link>
          <ChevronRight className="w-3 h-3 text-[#64748B]" />

          {/* Project Title with Switcher Dropdown */}
          <div className="relative" ref={dropdownRef}>
            <button
              onClick={() => setShowSwitcher(!showSwitcher)}
              className="text-[#EFF5FF] font-medium bg-[#161D31] hover:bg-[#1E2742] px-2.5 py-1.5 rounded-lg border border-[#222E4D] flex items-center gap-1.5 transition-colors"
              title="点击切换或管理本地工程"
            >
              <span className="max-w-[140px] truncate">{hasModel ? modelName : '未命名工程'}</span>
              <ChevronDown className="w-3 h-3 text-[#94A3B8]" />
            </button>

            {/* Dropdown Menu */}
            {showSwitcher && (
              <div className="absolute left-0 mt-1.5 w-72 bg-[#13192B] border border-[#28375C] rounded-xl shadow-2xl z-50 overflow-hidden text-xs">
                <div className="p-2.5 bg-[#0D1222] border-b border-[#1C2640] flex items-center justify-between">
                  <span className="font-bold text-[#EFF5FF]">本地存储工程列表</span>
                  <button
                    onClick={handleCreateNewProject}
                    className="px-2.5 py-1 rounded-md bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold text-[11px] hover:brightness-110 flex items-center gap-1 transition-all shadow-[0_0_8px_rgba(139,92,246,0.35)]"
                  >
                    <Plus className="w-3 h-3" />
                    <span>新建工程</span>
                  </button>
                </div>

                <div className="max-h-60 overflow-y-auto divide-y divide-[#1C2640]/60 p-1">
                  {isLoadingProjects ? (
                    <div className="p-4 text-center text-[#94A3B8] flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" />
                      <span>正在检索本地磁盘...</span>
                    </div>
                  ) : projectsList.length === 0 ? (
                    <div className="p-4 text-center text-[#64748B]">暂无存储工程</div>
                  ) : (
                    projectsList.map((p) => {
                      const isActive = p.id === currentProjectId;
                      return (
                        <div
                          key={p.id}
                          onClick={() => {
                            setShowSwitcher(false);
                            if (!isActive) {
                              router.push(`/workspace/${p.id}`);
                            }
                          }}
                          className={`p-2 rounded-lg cursor-pointer transition-colors flex items-center justify-between ${
                            isActive
                              ? 'bg-[#1E1C38] border border-[#A855F7]/40 text-[#EFF5FF]'
                              : 'hover:bg-[#161D31] text-[#94A3B8] hover:text-[#EFF5FF]'
                          }`}
                        >
                          <div className="space-y-0.5 overflow-hidden pr-2">
                            <div className="flex items-center gap-1.5">
                              {isActive && <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />}
                              <span className="font-semibold truncate">{p.title || p.modelName}</span>
                            </div>
                            <div className="font-mono text-[10px] text-[#64748B]">
                              {p.id} · {p.faceCount} 面
                            </div>
                          </div>
                          <span className="text-[10px] text-[#94A3B8] font-mono flex-shrink-0">
                            {p.updatedAt ? new Date(p.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : ''}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="p-2 bg-[#0B0F19] border-t border-[#1C2640] text-center">
                  <Link
                    href="/projects"
                    onClick={() => setShowSwitcher(false)}
                    className="text-[11px] text-[#94A3B8] hover:text-[#C084FC] transition-colors flex items-center justify-center gap-1"
                  >
                    <span>在项目中心查看全部</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                </div>
              </div>
            )}
          </div>

          {/* 16-Character Unique Work Index Badge */}
          {currentProjectId && (
            <button
              onClick={handleCopyLink}
              title="点击复制工作区专属访问链接 (http://localhost:3000/workspace/xxxxxxxxxxxxxxxx)"
              className="font-mono text-[11px] text-[#C084FC] bg-[#2A1745]/60 hover:bg-[#2A1745] px-2.5 py-1 rounded-lg border border-[#58258A]/60 hover:border-[#A855F7]/70 transition-colors flex items-center gap-1.5 shadow-sm"
            >
              <Hash className="w-3 h-3 text-[#A855F7]" />
              <span className="font-bold">{currentProjectId}</span>
              {copied ? (
                <Check className="w-3 h-3 text-[#10B981]" />
              ) : (
                <Copy className="w-2.5 h-2.5 text-[#94A3B8]" />
              )}
            </button>
          )}

          {/* Local Disk Storage Sync Indicator */}
          <span
            className={`text-[11px] flex items-center gap-1.5 font-mono transition-colors ${
              isDiskSaving ? 'text-[#C084FC]' : isDiskSynced ? 'text-[#10B981]' : 'text-[#94A3B8]'
            }`}
            title="数据不经过浏览器缓存，直接持久化写入本地磁盘 storage/projects/*.json"
          >
            <HardDrive className="w-3 h-3" />
            <span>
              {isDiskSaving
                ? '正在写入本地磁盘...'
                : isDiskSynced
                ? '本地存储已同步'
                : '待同步至磁盘'}
            </span>
          </span>
        </div>
      </div>

      {/* Center: 5 Stage Progress Steps */}
      <div className="flex items-center bg-[#13192B] border border-[#1C2640] rounded-xl p-1 space-x-1 flex-shrink-0 whitespace-nowrap">
        {steps.map((st) => {
          const isActive = activeStep === st.num;
          return (
            <button
              key={st.num}
              onClick={() => setActiveStep(st.num)}
              className={`px-3 py-1.5 rounded-lg text-xs flex items-center space-x-1.5 transition-all whitespace-nowrap ${
                isActive
                  ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-[0_0_12px_rgba(139,92,246,0.45)]'
                  : 'text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#1A233A]'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-mono ${
                  isActive ? 'bg-white/20 text-white font-bold' : 'bg-[#1C2640] text-[#94A3B8]'
                }`}
              >
                {st.num}
              </span>
              <span>{st.label}</span>
            </button>
          );
        })}
      </div>

      {/* Right: History & Actions */}
      <div className="flex items-center space-x-2 flex-shrink-0 whitespace-nowrap">
        <div className="flex items-center space-x-1 border-r border-[#1C2640] pr-2">
          {/* Undo to previous step button */}
          <button
            onClick={() => {
              if (historyStack.length > 0 || deletedEyeFaceIds.length > 0) {
                undo();
              }
            }}
            disabled={!hasModel || (historyStack.length === 0 && deletedEyeFaceIds.length === 0)}
            title={
              hasModel
                ? historyStack.length > 0
                  ? `撤销到上一步：${historyStack[historyStack.length - 1].description} (⌘+Z，共 ${historyStack.length} 步可撤销)`
                  : deletedEyeFaceIds.length > 0
                    ? `撤销上次删除面片 (${deletedEyeFaceIds.length} 面待撤销)`
                    : '无待撤销操作 (⌘+Z)'
                : '未导入模型 (禁用)'
            }
            className={`p-1.5 rounded-lg text-xs flex items-center gap-1 transition-colors ${
              hasModel && (historyStack.length > 0 || deletedEyeFaceIds.length > 0)
                ? 'text-[#94A3B8] hover:text-[#10B981] hover:bg-[#161D31] cursor-pointer'
                : 'opacity-30 cursor-not-allowed text-[#64748B]'
            }`}
          >
            <RotateCcw className={`w-3.5 h-3.5 ${hasModel && historyStack.length > 0 ? 'text-[#10B981]' : 'text-[#64748B]'}`} />
            <span className="text-[11px]">撤销</span>
            {hasModel && historyStack.length > 0 && (
              <span className="px-1 py-0.2 rounded-full text-[9px] bg-[#10B981]/20 text-[#34D399] font-mono leading-tight font-medium">
                {historyStack.length}
              </span>
            )}
          </button>
          <button
            onClick={() => resetToImportedModel()}
            disabled={!hasModel}
            title={
              hasModel
                ? '重做：撤销所有操作，初始化成刚完成导入的样子 (⌘+Shift+Z)'
                : '未导入模型 (禁用)'
            }
            className={`p-1.5 rounded-lg text-xs flex items-center gap-1 transition-colors ${
              hasModel
                ? 'text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#161D31] cursor-pointer'
                : 'opacity-30 cursor-not-allowed text-[#64748B]'
            }`}
          >
            <RotateCw className={`w-3.5 h-3.5 ${hasModel ? 'text-[#A855F7]' : 'text-[#64748B]'}`} />
            <span className="text-[11px]">重做</span>
          </button>
        </div>

        {/* User Permission Switcher Pill (For instant testing of Free vs Pro lock/unlock) */}
        <button
          onClick={() => togglePermission('ai_retexture')}
          title="点击切换账户权限 (用于测试与体验 [AI 智能重纹理] 权限锁定与开通效果)"
          className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono flex items-center gap-1.5 transition-all ${
            hasAiPermission
              ? 'bg-[#2A1745] text-[#C084FC] border-[#58258A] shadow-[0_0_12px_rgba(168,85,247,0.25)]'
              : 'bg-[#161D31] text-[#94A3B8] border-[#222E4D] hover:text-[#EFF5FF] hover:bg-[#1E2742]'
          }`}
        >
          {hasAiPermission ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" />
              <span className="font-bold">PRO 权限已开通</span>
            </>
          ) : (
            <>
              <Lock className="w-3 h-3 text-[#EF4444]" />
              <span>FREE (未开通AI)</span>
            </>
          )}
        </button>

        <button
          onClick={handleManualSave}
          disabled={isDiskSaving}
          className="px-3 py-1.5 rounded-lg border border-[#222E4D] bg-[#161D31] text-[#EFF5FF] text-xs hover:bg-[#1E2742] hover:border-[#2D3D66] transition-colors flex items-center gap-1.5"
          title="将当前模型与所有切缝状态写入本地磁盘持久化存储"
        >
          {isDiskSaving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A855F7]" />
          ) : (
            <Save className="w-3.5 h-3.5 text-[#A855F7]" />
          )}
          <span>保存工程</span>
        </button>

        {/* Export Dropdown Menu (Pepakura .pdo & Printable PDF) */}
        <div className="relative" ref={exportMenuRef}>
          <button
            onClick={() => setShowExportMenu((prev) => !prev)}
            disabled={!hasModel || isExportingPdo}
            className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition-all flex items-center gap-1.5 shadow-[0_0_12px_rgba(139,92,246,0.4)]"
            title="导出当前纸艺工程 (.pdo / .pdf)"
          >
            {isExportingPdo ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{isExportingPdo ? '正在打包 PDO...' : '导出'}</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-80" />
          </button>

          {showExportMenu && (
            <div className="absolute right-0 mt-1.5 w-64 bg-[#13192B] border border-[#28375C] rounded-xl shadow-2xl z-50 overflow-hidden text-xs py-1">
              <button
                type="button"
                disabled={isExportingPdo}
                onClick={async () => {
                  setShowExportMenu(false);
                  setIsExportingPdo(true);
                  try {
                    await exportCurrentProjectToPdo();
                  } catch (err) {
                    console.error('[PDO Export Failed]:', err);
                  } finally {
                    setIsExportingPdo(false);
                  }
                }}
                className="w-full px-3 py-2.5 text-left hover:bg-[#1A233A] transition-colors flex items-start gap-2.5 group"
              >
                <div className="w-7 h-7 rounded-md bg-[#38BDF8]/15 border border-[#38BDF8]/30 flex items-center justify-center text-[#38BDF8] flex-shrink-0 mt-0.5">
                  <FileCode2 className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-[#EFF5FF] group-hover:text-[#38BDF8] transition-colors">
                    导出为 Pepakura (.pdo)
                  </div>
                  <div className="text-[10px] text-[#94A3B8] mt-0.5 leading-snug">
                    标准纸艺大师 6 二进制格式 · 含 3D 网格、2D 刀版与贴图
                  </div>
                </div>
              </button>

              <div className="h-px bg-[#1C2640] mx-2 my-0.5" />

              <button
                type="button"
                onClick={() => {
                  setShowExportMenu(false);
                  alert('正在通过 Paperforge 引擎生成 A3 纸模打印 PDF 与组装文件...');
                }}
                className="w-full px-3 py-2.5 text-left hover:bg-[#1A233A] transition-colors flex items-start gap-2.5 group"
              >
                <div className="w-7 h-7 rounded-md bg-[#A855F7]/15 border border-[#A855F7]/30 flex items-center justify-center text-[#C084FC] flex-shrink-0 mt-0.5">
                  <FileText className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-[#EFF5FF] group-hover:text-[#C084FC] transition-colors">
                    导出为打印图纸 (.pdf)
                  </div>
                  <div className="text-[10px] text-[#94A3B8] mt-0.5 leading-snug">
                    矢量分色山谷折线与粘合边编号打印文档
                  </div>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
