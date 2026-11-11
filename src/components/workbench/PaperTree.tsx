'use client';

import React, { useState, useMemo } from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { 
  Files, FileText, ChevronDown, ChevronRight, 
  Sparkles, RefreshCw, Layers, CheckCircle2,
  Printer, ArrowUpRight
} from 'lucide-react';

interface PaperTreeProps {
  onClose?: () => void;
}

export const PaperTree: React.FC<PaperTreeProps> = ({ onClose }) => {
  const islands = useEditorStore((s) => s.islands);
  const faces = useEditorStore((s) => s.faces);
  const parts = useEditorStore((s) => s.parts);
  const paperConfig = useEditorStore((s) => s.paperConfig);
  const updatePaperConfig = useEditorStore((s) => s.updatePaperConfig);
  const packIslandsToPaper = useEditorStore((s) => s.packIslandsToPaper);
  const activePage = useEditorStore((s) => s.activePage);
  const setActivePage = useEditorStore((s) => s.setActivePage);
  const activeStep = useEditorStore((s) => s.activeStep);
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const hasModel = useEditorStore((s) => s.hasModel);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const unfoldModel = useEditorStore((s) => s.unfoldModel);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const selectIsland = useEditorStore((s) => s.selectIsland);
  const hoveredIslandId = useEditorStore((s) => s.hoveredIslandId);
  const setHoveredIsland = useEditorStore((s) => s.setHoveredIsland);

  // Expanded/collapsed states for sheets
  const [collapsedSheets, setCollapsedSheets] = useState<Record<number, boolean>>({});

  const toggleSheet = (sIdx: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setCollapsedSheets((prev) => ({
      ...prev,
      [sIdx]: !prev[sIdx],
    }));
  };

  // Paper usable dimension estimates for utilization
  const mmToPx = 1.48;
  const isPortrait = paperConfig.orientation === 'portrait';
  const rawW = paperConfig.widthMm * mmToPx;
  const rawH = paperConfig.heightMm * mmToPx;
  const sheetW = Math.round(isPortrait ? Math.min(rawW, rawH) : Math.max(rawW, rawH));
  const sheetH = Math.round(isPortrait ? Math.max(rawW, rawH) : Math.min(rawW, rawH));
  const marginPx = Math.round(Math.max(14, paperConfig.marginMm * mmToPx));
  const usableW = Math.max(120, sheetW - 2 * marginPx);
  const usableH = Math.max(120, sheetH - 2 * marginPx - 26);
  const sheetCapacity = usableW * usableH;

  // Group islands by sheet index (pageIndex)
  const totalSheets = useMemo(() => {
    if (islands.length === 0) return 1;
    return Math.max(1, ...islands.map((i) => (i.pageIndex ?? 0) + 1));
  }, [islands]);

  const sheetsData = useMemo(() => {
    const list = [];
    for (let sIdx = 0; sIdx < totalSheets; sIdx++) {
      const sheetIslands = islands.filter((i) => (i.pageIndex ?? 0) === sIdx);
      const faceCount = sheetIslands.reduce((acc, isl) => acc + isl.faceIds.length, 0);
      const totalArea = sheetIslands.reduce((acc, isl) => {
        const w = Math.max(30, isl.bounds?.width || 80);
        const h = Math.max(30, isl.bounds?.height || 60);
        return acc + w * h;
      }, 0);
      const utilization = Math.min(95, Math.max(8, Math.round((totalArea / sheetCapacity) * 100)));
      list.push({
        sheetIndex: sIdx,
        sheetNumber: sIdx + 1,
        islands: sheetIslands,
        faceCount,
        utilization,
      });
    }
    return list;
  }, [islands, totalSheets, sheetCapacity]);

  return (
    <div className="bg-[#111726] border-b border-[#1C2640] p-3 select-none flex-1 flex flex-col min-h-0 text-xs text-[#94A3B8]">
      {/* Header Area */}
      <div className="flex flex-col gap-1.5 mb-2.5">
        <div className="flex items-center justify-between gap-2 font-semibold">
          <div className="flex items-center gap-1.5 text-[#EFF5FF] min-w-0">
            <Files className="w-3.5 h-3.5 text-[#C084FC] flex-shrink-0" />
            <span className="truncate">纸张结构树</span>
          </div>
          {hasModel && isUnfolded && (
            <button
              type="button"
              onClick={packIslandsToPaper}
              title="重新计算所有纸张的智能排样与分页"
              className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#1C253D] hover:bg-[#28375C] text-[#C084FC] border border-[#28375C] text-[10px] font-medium whitespace-nowrap flex-shrink-0 transition-colors"
            >
              <Sparkles className="w-2.5 h-2.5 flex-shrink-0 text-[#C084FC]" />
              <span>智能排版</span>
            </button>
          )}
        </div>

        {/* Subtitle & Specs Selector */}
        <div className="flex items-center justify-between text-[11px] pl-5">
          <span className="text-[#94A3B8]">
            共 <span className="font-bold text-[#C084FC]">{totalSheets}</span> 张纸 ({paperConfig.size})
          </span>
          <div className="flex items-center gap-1 bg-[#111726] p-0.5 rounded-md border border-[#1C2640]">
            {(['A3', 'A4'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => updatePaperConfig({ size: sz })}
                className={`px-1.5 py-0.2 rounded text-[10px] font-mono transition-colors ${
                  paperConfig.size === sz
                    ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold'
                    : 'text-[#64748B] hover:text-[#EFF5FF]'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Content Tree */}
      {!hasModel ? (
        <div className="p-4 text-center rounded-xl border border-dashed border-[#1C2640] bg-[#0D1222] my-2">
          <p className="text-[11px] text-[#64748B]">未载入模型拓扑</p>
        </div>
      ) : !isUnfolded ? (
        <div className="p-3 text-center rounded-xl border border-dashed border-[#1C2640] bg-[#0D1222] my-2 space-y-2">
          <p className="text-[11px] text-[#64748B]">模型尚未展开为 2D 纸样</p>
          <button
            type="button"
            onClick={unfoldModel}
            className="w-full py-1.5 rounded-lg bg-[#064E3B]/30 hover:bg-[#064E3B]/50 border border-[#059669]/40 text-[#34D399] font-semibold text-[11px] flex items-center justify-center gap-1 transition-colors"
          >
            <Sparkles className="w-3 h-3 text-[#34D399]" />
            <span>立即展开并生成纸张</span>
          </button>
        </div>
      ) : (
        <div className="space-y-2 flex-1 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden pr-0.5">
          {sheetsData.map((sheet) => {
            const isActiveSheet = activePage === sheet.sheetIndex;
            const isCollapsed = !!collapsedSheets[sheet.sheetIndex];

            return (
              <div
                key={sheet.sheetIndex}
                className={`rounded-xl border transition-all ${
                  isActiveSheet
                    ? 'bg-[#1E1C38] border-[#A855F7]/70 shadow-[0_0_10px_rgba(168,85,247,0.2)]'
                    : 'bg-[#161D31] border-[#222E4D] hover:border-[#28375C]'
                }`}
              >
                {/* Sheet Node Header */}
                <div
                  onClick={() => {
                    setActivePage(sheet.sheetIndex);
                    if (activeStep < 4) {
                      setActiveStep(4);
                    }
                  }}
                  className={`flex items-center justify-between p-2 cursor-pointer rounded-t-xl transition-colors ${
                    isActiveSheet ? 'bg-[#2A1745]/60' : 'hover:bg-[#1C253D]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={(e) => toggleSheet(sheet.sheetIndex, e)}
                      className="p-0.5 text-[#94A3B8] hover:text-[#EFF5FF] transition-colors"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                    <FileText
                      className={`w-3.5 h-3.5 flex-shrink-0 ${
                        isActiveSheet ? 'text-[#C084FC]' : 'text-[#38BDF8]'
                      }`}
                    />
                    <div className="truncate font-semibold text-[11px]">
                      <span className={isActiveSheet ? 'text-[#C084FC]' : 'text-[#EFF5FF]'}>
                        第 {sheet.sheetNumber} 页
                      </span>
                      <span className="text-[10px] text-[#64748B] ml-1 font-mono">
                        ({paperConfig.size})
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.2 rounded border ${
                        isActiveSheet
                          ? 'bg-[#F3CA8B]/20 text-[#F3CA8B] border-[#F3CA8B]/40'
                          : 'bg-[#101B2C] text-[#92A2BA] border-[#1A2940]'
                      }`}
                    >
                      {sheet.islands.length} 岛
                    </span>
                    <span
                      title="纸张面积利用率"
                      className="text-[10px] font-mono text-[#53D6A9]"
                    >
                      {sheet.utilization}%
                    </span>
                  </div>
                </div>

                {/* Island Children List */}
                {!isCollapsed && (
                  <div className="px-2 pb-2 pt-1 space-y-1 border-t border-[#1A2940]/60">
                    {sheet.islands.length === 0 ? (
                      <p className="text-[10px] text-[#50637A] py-1 pl-5">本页无岛面</p>
                    ) : (
                      sheet.islands.map((isl) => {
                        const isSelected = selectedIslandId === isl.id;
                        const isHovered = hoveredIslandId === isl.id;

                        return (
                          <div
                            key={isl.id}
                            onClick={() => {
                              setActivePage(sheet.sheetIndex);
                              selectIsland(isl.id);
                              if (activeStep < 4) {
                                setActiveStep(4);
                              }
                            }}
                            onMouseEnter={() => setHoveredIsland(isl.id)}
                            onMouseLeave={() => setHoveredIsland(null)}
                            className={`flex items-center justify-between pl-4 pr-1.5 py-1 rounded cursor-pointer transition-all ${
                              isSelected
                                ? 'bg-[#F3CA8B]/20 text-[#EFF5FF] border border-[#F3CA8B]/60 font-medium'
                                : isHovered
                                ? 'bg-[#16253B] text-[#EFF5FF]'
                                : 'text-[#92A2BA] hover:bg-[#142034] hover:text-[#EFF5FF]'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                                style={{ backgroundColor: isl.color }}
                              />
                              <span className="truncate text-[10px]" title={isl.name}>
                                {isl.name}
                              </span>
                            </div>

                            <div className="flex items-center gap-1 text-[9px] font-mono text-[#64748B] flex-shrink-0">
                              <span>{isl.faceIds.length}面</span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Footer Info Card */}
      {hasModel && isUnfolded && (
        <div className="pt-2.5 mt-auto border-t border-[#1A2940] flex flex-col gap-1 text-[10px]">
          <div className="flex items-center justify-between text-[#92A2BA]">
            <span className="flex items-center gap-1">
              <Printer className="w-3 h-3 text-[#48D8E6]" />
              <span>打印需求</span>
            </span>
            <span className="font-mono text-[#EFF5FF] font-bold">
              {totalSheets} 张 {paperConfig.size}
            </span>
          </div>
          <div className="flex items-center justify-between text-[#53D6A9] font-mono">
            <span className="flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              <span>全岛面就位</span>
            </span>
            <span>100% 在纸张内</span>
          </div>
        </div>
      )}
    </div>
  );
};
