'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { Eye, EyeOff, Layers, Palette, ChevronLeft } from 'lucide-react';

export const PartTree: React.FC = () => {
  const parts = useEditorStore((s) => s.parts);
  const faces = useEditorStore((s) => s.faces);
  const selectedPartId = useEditorStore((s) => s.selectedPartId);
  const selectPart = useEditorStore((s) => s.selectPart);
  const togglePartVisibility = useEditorStore((s) => s.togglePartVisibility);
  const hasModel = useEditorStore((s) => s.hasModel);
  const colorMode = useEditorStore((s) => s.colorMode);
  const toggleColorMode = useEditorStore((s) => s.toggleColorMode);
  const togglePartTree = useEditorStore((s) => s.togglePartTree);

  return (
    <div className="bg-[#111726] border-b border-[#1C2640] p-3 select-none flex-1 flex flex-col min-h-0">
      {/* Header Area */}
      <div className="flex flex-col gap-1.5 text-xs text-[#94A3B8] mb-2.5 pb-2.5 border-b border-[#1C2640]">
        <div className="flex items-center justify-between font-semibold">
          <div className="flex items-center gap-1.5 text-[#EFF5FF] min-w-0">
            <Layers className="w-3.5 h-3.5 text-[#C084FC] flex-shrink-0" />
            <span className="truncate">部件结构树</span>
          </div>
          <div className="flex items-center gap-1">
            {hasModel && (
              <button
                type="button"
                onClick={toggleColorMode}
                title="切换【部件分色】与【材质外观】"
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] border transition-colors cursor-pointer ${
                  colorMode === 'parts'
                    ? 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/40'
                    : 'bg-[#A855F7]/15 text-[#C084FC] border-[#A855F7]/40'
                }`}
              >
                <Palette className="w-2.5 h-2.5" />
                <span>{colorMode === 'parts' ? '部件色' : '材质'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => togglePartTree()}
              title="收起部件结构树"
              className="p-1 rounded-md hover:bg-[#161D31] text-[#94A3B8] hover:text-[#EFF5FF] transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[#94A3B8]">共 {parts.length} 个部件</span>
          <span className="text-[#38BDF8] font-mono font-medium">
            {hasModel ? `${faces.length.toLocaleString()} 面` : '0 面'}
          </span>
        </div>
      </div>

      {!hasModel ? (
        <div className="p-4 text-center rounded-xl border border-dashed border-[#1C2640] bg-[#0D1222] my-2">
          <p className="text-[11px] text-[#64748B]">未载入模型拓扑</p>
        </div>
      ) : (
        <div className="space-y-1 flex-1 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
          {parts.map((p) => {
            const isSelected = selectedPartId === p.id;
            const loopEdgeCount = p.boundaryEdges?.length || 0;

            return (
              <div
                key={p.id}
                onClick={() => selectPart(isSelected ? null : p.id)}
                className={`flex flex-col gap-0.5 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-all ${
                  isSelected
                    ? 'bg-[#1E1C38] border border-[#A855F7]/60 text-[#EFF5FF] shadow-[0_0_10px_rgba(168,85,247,0.2)]'
                    : 'text-[#94A3B8] hover:bg-[#161D31] hover:text-[#EFF5FF] border border-transparent'
                }`}
              >
                {/* Row 1: Color Dot + Full Part Name + Visibility Button */}
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full flex-shrink-0 shadow-sm"
                      style={{ backgroundColor: p.color }}
                    />
                    <span className="font-medium text-[12px] leading-snug break-words" title={p.name}>
                      {p.name}
                    </span>
                  </div>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePartVisibility(p.id);
                    }}
                    className="text-[#64748B] hover:text-[#EFF5FF] p-0.5 flex-shrink-0"
                    title={p.visible ? '隐藏部件' : '显示部件'}
                  >
                    {p.visible ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 text-[#EF4444]" />
                    )}
                  </button>
                </div>

                {/* Row 2: Role/Confidence Badge + Face Count */}
                <div className="flex items-center justify-between pl-4 text-[10px]">
                  <div className="flex items-center gap-1.5">
                    {p.isMainBody ? (
                      <span className="px-1.5 py-0.2 rounded bg-[#1C253D] text-[#94A3B8] text-[9px] font-mono border border-[#28375C]">
                        主体
                      </span>
                    ) : p.confidence !== undefined ? (
                      <span
                        className="px-1.5 py-0.2 rounded bg-[#2A1745] text-[#C084FC] text-[9px] font-mono border border-[#58258A]/50"
                        title={`SEGA 凸出显著性置信度 ${(p.confidence * 100).toFixed(1)}% · 切口 ${loopEdgeCount} 边`}
                      >
                        显著度 {Math.round(p.confidence * 100)}%
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.2 rounded bg-[#161D31] text-[#64748B] text-[9px] font-mono border border-[#222E4D]">
                        组件
                      </span>
                    )}
                    {loopEdgeCount > 0 && (
                      <span className="text-[9px] text-[#64748B] font-mono">
                        切缝 {loopEdgeCount} 边
                      </span>
                    )}
                  </div>

                  <span className="text-[10px] text-[#38BDF8] font-mono whitespace-nowrap">
                    {p.faceCount} 面
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
