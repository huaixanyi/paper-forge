'use client';

import React, { useState, useRef } from 'react';
import { useEditorStore, RailToolType } from '@/store/useEditorStore';
import { useUserStore } from '@/store/useUserStore';
import { usePluginStore } from '@/store/usePluginStore';
import { 
  Crosshair, Box, PenTool, GitBranch, 
  LayoutTemplate, Palette, History, Settings2, 
  HelpCircle, Compass, Sparkles, Lock, Scissors, RotateCcw, Layers
} from 'lucide-react';

export const LeftToolRail: React.FC = () => {
  const activeRailTool = useEditorStore((s) => s.activeRailTool);
  const setActiveRailTool = useEditorStore((s) => s.setActiveRailTool);
  const isPartTreeOpen = useEditorStore((s) => s.isPartTreeOpen);
  const togglePartTree = useEditorStore((s) => s.togglePartTree);
  const isEyeCarvingActive = useEditorStore((s) => s.isEyeCarvingActive);
  const setIsEyeCarvingActive = useEditorStore((s) => s.setIsEyeCarvingActive);
  const setCarveMode = useEditorStore((s) => s.setCarveMode);
  const deletedEyeFaceIds = useEditorStore((s) => s.deletedEyeFaceIds);
  const deletedFacesBackup = useEditorStore((s) => s.deletedFacesBackup);
  const importedModelSnapshot = useEditorStore((s) => s.importedModelSnapshot);
  const parts = useEditorStore((s) => s.parts);
  const hoveredDeletedFaceId = useEditorStore((s) => s.hoveredDeletedFaceId);
  const setHoveredDeletedFaceId = useEditorStore((s) => s.setHoveredDeletedFaceId);
  const restoreSingleDeletedFace = useEditorStore((s) => s.restoreSingleDeletedFace);
  const restoreAllDeletedFaces = useEditorStore((s) => s.restoreAllDeletedFaces);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);

  const hasAiPermission = useUserStore((s) => s.hasPermission('ai_retexture'));
  const openPlugin = usePluginStore((s) => s.openPlugin);

  const [isScissorsHovered, setIsScissorsHovered] = useState(false);
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const handleMouseEnter = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    setIsScissorsHovered(true);
  };

  const handleMouseLeave = () => {
    hoverTimeoutRef.current = setTimeout(() => {
      setIsScissorsHovered(false);
      setHoveredDeletedFaceId(null);
    }, 180);
  };

  const getPartName = (faceId: number) => {
    for (const rec of deletedFacesBackup) {
      const f = rec.faces.find((face) => face.id === faceId);
      if (f) {
        const part = parts.find((p) => p.id === f.partId);
        return part ? part.name : `部件 ${f.partId}`;
      }
    }
    if (importedModelSnapshot) {
      const f = importedModelSnapshot.faces.find((face) => face.id === faceId);
      if (f) {
        const part = parts.find((p) => p.id === f.partId);
        return part ? part.name : `部件 ${f.partId}`;
      }
    }
    return null;
  };

  const standardTools: { id: RailToolType; label: string; icon: string; LucideIcon: any }[] = [
    { id: 'import', label: '模型与材质导入 (Step 1)', icon: '⌖', LucideIcon: Crosshair },
    { id: 'model', label: '3D拓扑与面结构', icon: '◈', LucideIcon: Box },
    { id: 'seam', label: '切缝与双向联动 (Step 2)', icon: '✎', LucideIcon: PenTool },
    { id: 'unfold', label: '质量检测与修复 (Step 3)', icon: '⤧', LucideIcon: GitBranch },
    { id: 'layout', label: '纸张排版与预检 (Step 4)', icon: '▱', LucideIcon: LayoutTemplate },
    { id: 'history', label: '拼装说明与版本 (Step 5)', icon: '◷', LucideIcon: History },
  ];

  return (
    <aside className="w-[52px] bg-[#0D111F] border-r border-[#1C2640] flex flex-col items-center justify-between py-3 select-none z-20">
      {/* Top Tool Icons */}
      <div className="flex flex-col items-center space-y-1.5 w-full">
        {standardTools.slice(0, 2).map((t) => {
          const isActive = activeRailTool === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveRailTool(t.id)}
              title={t.label}
              className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-all ${
                isActive
                  ? 'bg-[#1E1C38] text-[#C084FC] border border-[#58258A]/60 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                  : 'text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF]'
              }`}
            >
              {isActive && (
                <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-[#A855F7] rounded-r shadow-[0_0_8px_rgba(168,85,247,0.7)]" />
              )}
              <span className="text-base font-mono">{t.icon}</span>
            </button>
          );
        })}

        {/* Dedicated Scissors Tool (Triangle Face Elimination) with Hover Popover */}
        <div
          className="relative"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <button
            onClick={() => {
              const next = !isEyeCarvingActive;
              setIsEyeCarvingActive(next);
              if (next) {
                setCarveMode('single');
                setStatusMessage('✂ 已开启三角面消除模式：在3D模型上点击任意面即可直接剔除');
              } else {
                setStatusMessage('✂ 已关闭三角面消除模式');
              }
            }}
            title={
              isEyeCarvingActive
                ? '三角面消除模式 (运行中 · 点击关闭)'
                : '三角面消除模式 (点击开启 · 在3D模型直接点选剔除面片)'
            }
            className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
              isEyeCarvingActive
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/60 shadow-lg shadow-rose-950/40'
                : 'text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF]'
            }`}
          >
            {isEyeCarvingActive && (
              <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-rose-500 rounded-r shadow-sm" />
            )}
            <Scissors className={`w-4 h-4 ${isEyeCarvingActive ? 'text-rose-400' : ''}`} />

            {/* Badge showing deleted face count if any */}
            {deletedEyeFaceIds.length > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-0.5 rounded-full bg-rose-500 text-white text-[9px] font-mono font-bold flex items-center justify-center shadow">
                {deletedEyeFaceIds.length}
              </span>
            )}
          </button>

          {/* Hover Popover: Deleted Faces List on the Right */}
          {isScissorsHovered && (
            <div className="absolute left-[54px] top-0 z-50 w-72 bg-[#111726]/95 backdrop-blur-xl border border-[#222E4D] rounded-xl shadow-2xl p-3 text-xs pointer-events-auto animate-in fade-in slide-in-from-left-2 duration-150">
              {/* Header */}
              <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#1C2640]">
                <div className="flex items-center gap-1.5 font-semibold text-[#EFF5FF]">
                  <Scissors className="w-3.5 h-3.5 text-rose-400" />
                  <span>已剔除面列表</span>
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-rose-500/20 text-rose-300 font-mono">
                    {deletedEyeFaceIds.length}
                  </span>
                </div>
                {deletedEyeFaceIds.length > 0 && (
                  <button
                    onClick={() => restoreAllDeletedFaces()}
                    title="全部恢复被删面片"
                    className="text-[11px] text-[#94A3B8] hover:text-[#10B981] transition-colors flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>全部恢复</span>
                  </button>
                )}
              </div>

              {/* List */}
              {deletedEyeFaceIds.length === 0 ? (
                <div className="py-5 text-center text-[#64748B] text-xs">
                  <p className="text-[#94A3B8] font-medium">暂无已剔除的面片</p>
                  <p className="text-[11px] text-[#64748B] mt-1 leading-relaxed">
                    点击剪刀开启消除模式<br />在 3D 模型上点击任意面即可直接剔除
                  </p>
                </div>
              ) : (
                <>
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
                    {deletedEyeFaceIds.map((fid) => {
                      const partName = getPartName(fid);
                      const isHovered = hoveredDeletedFaceId === fid;
                      return (
                        <div
                          key={fid}
                          onMouseEnter={() => setHoveredDeletedFaceId(fid)}
                          onMouseLeave={() => setHoveredDeletedFaceId(null)}
                          className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs transition-all ${
                            isHovered
                              ? 'bg-amber-500/20 border-amber-500/70 text-amber-200 shadow-md ring-1 ring-amber-500/50'
                              : 'bg-[#161D31] border-[#222E4D] text-[#CBD5E1] hover:border-amber-500/40 hover:bg-[#1E2742]'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 font-mono">
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                isHovered ? 'bg-amber-400 animate-ping' : 'bg-rose-400'
                              }`}
                            />
                            <span className="font-semibold text-[11px]">#{fid}</span>
                            {partName && (
                              <span className="text-[10px] text-[#64748B] ml-1 font-sans truncate max-w-[100px]">
                                {partName}
                              </span>
                            )}
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              restoreSingleDeletedFace(fid);
                            }}
                            title={`恢复面片 #${fid} 回到 3D 模型`}
                            className="p-1 rounded hover:bg-rose-500/20 text-[#64748B] hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-2 pt-2 border-t border-[#1C2640] text-[10px] text-[#64748B] flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                      悬浮面号：右侧3D高亮历史位置
                    </span>
                    <span>点击 ↺ 恢复</span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* 位于左侧剪刀图标正下方的“部件结构树”图标工具 */}
        <button
          onClick={() => togglePartTree()}
          title={isPartTreeOpen ? '部件结构树 (已展开 · 点击收起)' : '部件结构树 (已收起 · 点击展开)'}
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
            isPartTreeOpen
              ? 'bg-[#1E1C38] text-[#C084FC] border border-[#58258A]/60 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
              : 'text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF]'
          }`}
        >
          {isPartTreeOpen && (
            <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-[#A855F7] rounded-r shadow-[0_0_8px_rgba(168,85,247,0.7)]" />
          )}
          <Layers className="w-4 h-4" />
        </button>

        {standardTools.slice(2).map((t) => {
          const isActive = activeRailTool === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveRailTool(t.id)}
              title={t.label}
              className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-all ${
                isActive
                  ? 'bg-[#1E1C38] text-[#C084FC] border border-[#58258A]/60 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                  : 'text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF]'
              }`}
            >
              {isActive && (
                <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-[#A855F7] rounded-r shadow-[0_0_8px_rgba(168,85,247,0.7)]" />
              )}
              <span className="text-base font-mono">{t.icon}</span>
            </button>
          );
        })}

        {/* Plugin Section Divider */}
        <div className="w-5 h-[1px] bg-[#1C2640] my-2" />

        {/* AI Retexture Plugin Button */}
        <button
          onClick={() => openPlugin('ai-retexture')}
          title={
            hasAiPermission
              ? 'AI 智能重纹理插件 (ChatGPT & 3D PBR) · 已授权'
              : 'AI 智能重纹理插件 (未开通权限 · 点击查看)'
          }
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-all group ${
            hasAiPermission
              ? 'bg-[#2A1745] hover:bg-[#381F5E] text-[#C084FC] border border-[#58258A] shadow-[0_0_10px_rgba(168,85,247,0.25)]'
              : 'text-[#64748B] hover:bg-[#161D31] hover:text-[#94A3B8]'
          }`}
        >
          <Sparkles className="w-4 h-4" />
          {!hasAiPermission && (
            <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[#EF4444] text-white flex items-center justify-center text-[7px] font-bold shadow">
              <Lock className="w-2 h-2" />
            </span>
          )}
        </button>
      </div>

      {/* Bottom Settings & Help */}
      <div className="flex flex-col items-center space-y-2 border-t border-[#1C2640] pt-2 w-full">
        <button
          onClick={() => setActiveRailTool('settings')}
          title="系统设置"
          className="w-9 h-9 rounded-lg flex items-center justify-center text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF] transition-colors"
        >
          <Settings2 className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
};
