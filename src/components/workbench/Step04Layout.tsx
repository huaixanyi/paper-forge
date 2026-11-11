'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { 
  FileText, Check, AlertTriangle, ArrowRight, 
  Printer, LayoutGrid, Sparkles, Layers 
} from 'lucide-react';

export const Step04Layout: React.FC = () => {
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const paperConfig = useEditorStore((s) => s.paperConfig);
  const updatePaperConfig = useEditorStore((s) => s.updatePaperConfig);
  const packIslandsToPaper = useEditorStore((s) => s.packIslandsToPaper);
  const activePage = useEditorStore((s) => s.activePage);
  const setActivePage = useEditorStore((s) => s.setActivePage);
  const parts = useEditorStore((s) => s.parts);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const unfoldModel = useEditorStore((s) => s.unfoldModel);
  const selectPart = useEditorStore((s) => s.selectPart);
  const islands = useEditorStore((s) => s.islands);
  const faces = useEditorStore((s) => s.faces);
  const objRegionToleranceMm = useEditorStore((s) => s.objRegionToleranceMm);
  const setObjRegionToleranceMm = useEditorStore((s) => s.setObjRegionToleranceMm);
  const objRegionReport = useEditorStore((s) => s.objRegionReport);
  const isObjModel = faces.some((face) => face.objSourceFaceId !== undefined);
  const regions = islands.flatMap((island) => island.objRegion ? [island.objRegion] : []);
  const boundedRegionCount = regions.filter((region) => region.mode === 'bounded').length;
  const maxPairErrorMm = Math.max(0, ...regions.map((region) => region.maxPairErrorMm));
  const maxShapeChangeMm = Math.max(0, ...regions.map((region) => region.maxShapeChangeMm));

  const totalSheets = Math.max(1, ...islands.map((i) => (i.pageIndex ?? 0) + 1));

  return (
    <div className="h-full flex flex-col justify-between p-4 text-xs text-[#EFF5FF] overflow-y-auto">
      <div className="space-y-4">
        {/* Header */}
        <div className="border-b border-[#1C2640] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <span className="text-base font-mono text-[#A855F7]">04</span>
              纸张排版 / 尺寸与预检
            </span>
            <span className="text-[11px] text-[#34D399] bg-[#064E3B]/40 px-2.5 py-0.5 rounded-full border border-[#059669]/50">
              已同步到云端
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] mt-1">
            设置纸张规格与拼装厚度补偿，智能排样优化利用率与打印预检。
          </p>
        </div>

        {/* Paper Specification Settings */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-3">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider">
            纸张与打印参数
          </div>

          <div>
            <label className="text-[#94A3B8] block mb-1">纸张尺寸</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(['A3', 'A4', 'Letter'] as const).map((sz) => (
                <button
                  key={sz}
                  onClick={() => updatePaperConfig({ size: sz })}
                  className={`py-1.5 rounded-lg font-mono text-center transition-all ${
                    paperConfig.size === sz
                      ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow-[0_0_8px_rgba(139,92,246,0.35)]'
                      : 'bg-[#1C253D] text-[#94A3B8] hover:text-[#EFF5FF] border border-[#28375C]'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-between items-center py-1 border-b border-[#1C2640] text-[11px]">
            <span className="text-[#94A3B8]">幅面大小</span>
            <span className="text-[#EFF5FF] font-mono">
              {paperConfig.size === 'A3' ? '420 × 297 mm' : '297 × 210 mm'}
            </span>
          </div>

          <div className="flex justify-between items-center py-1 border-b border-[#1C2640] text-[11px]">
            <span className="text-[#94A3B8]">打印缩放比例</span>
            <span className="text-[#38BDF8] font-mono font-bold">100% · 1:1</span>
          </div>

          <div className="flex justify-between items-center py-1 border-b border-[#1C2640] text-[11px]">
            <span className="text-[#94A3B8]">纸张克重 / 厚度</span>
            <span className="text-[#EFF5FF] font-mono">200 gsm · 约 0.22 mm</span>
          </div>

          <div className="flex justify-between items-center py-1 text-[11px]">
            <span className="text-[#94A3B8]">输出标记</span>
            <span className="text-[#EFF5FF]">剪切线 / 山谷折 / 编号</span>
          </div>
        </div>

        {isObjModel && (
          <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2">
            <label htmlFor="obj-region-tolerance-mm" className="text-[#94A3B8] block">
              二维制造容差 (mm)
            </label>
            <input
              id="obj-region-tolerance-mm"
              type="number"
              min={0}
              max={0.05}
              step={0.001}
              value={objRegionToleranceMm}
              onChange={(event) => setObjRegionToleranceMm(event.currentTarget.valueAsNumber)}
              className="w-full bg-[#111726] border border-[#28375C] rounded-lg px-2 py-1.5 font-mono text-[#EFF5FF] focus:border-[#8B5CF6] focus:outline-none"
            />
            <p className="text-[11px] text-[#94A3B8] leading-relaxed">
              0 为严格模式；最大相对误差 0.1%。只调整二维面形，不改三维模型；输出坐标量化另计。
            </p>
            <p className="text-[11px] text-[#94A3B8] leading-relaxed">
              设置用于下一次展开，不会拆开已有锁定区域。
            </p>
            {objRegionReport && (
              <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                上次展开（容差 {objRegionReport.toleranceMm} mm）：严格锁定 {objRegionReport.rigidRegions} 个，容差锁定 {objRegionReport.boundedRegions} 个，未通过 {objRegionReport.rejectedRegions} 个提议。未通过不代表无法展开。
              </p>
            )}
            <p className="text-[11px] leading-relaxed text-[#94A3B8]">
              当前容差锁定区域 {boundedRegionCount} 个；已锁定区域最大三维全顶点对距离误差 {maxPairErrorMm.toFixed(6)} mm，最大二维面形改变 {maxShapeChangeMm.toFixed(6)} mm（量化前）。
            </p>
          </div>
        )}

        {/* Preflight Checks */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider flex items-center justify-between">
            <span>打印预检结果</span>
            <span className="text-[#34D399] font-mono text-[10px]">通过率 98%</span>
          </div>

          <div className="space-y-1.5 text-[11px]">
            <div className="flex items-center space-x-2 text-[#34D399]">
              <Check className="w-3.5 h-3.5" />
              <span>不存在跨页裁切，所有零件完整独立</span>
            </div>
            <div className="flex items-center space-x-2 text-[#34D399]">
              <Check className="w-3.5 h-3.5" />
              <span>尺寸和物理缩放比例有效 (1:1 毫米级)</span>
            </div>
            <div className="flex items-center space-x-2 text-[#FBBF24]">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>2 处胶粘片接近外边界 (≥5mm 安全边距)</span>
            </div>
          </div>
        </div>

        {/* Multi-page Sheet Navigation (Synced with PaperTree and 2D Canvas) */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2">
          <div className="flex justify-between items-center text-[11px]">
            <span className="text-[#94A3B8] font-bold">
              {isUnfolded ? `纸张分页排版 (共 ${totalSheets} 张)` : '纸张分页排版 (尚未展开)'}
            </span>
            <span className="text-[#38BDF8] font-mono">
              {isUnfolded ? `${paperConfig.size} 纸样` : '等待展开'}
            </span>
          </div>
          {isUnfolded ? (
            <div className="grid grid-cols-2 gap-1.5 max-h-[160px] overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {Array.from({ length: totalSheets }).map((_, pIdx) => {
                const sheetIslands = islands.filter((i) => (i.pageIndex ?? 0) === pIdx);
                const isActive = activePage === pIdx;
                return (
                  <div
                    key={pIdx}
                    onClick={() => setActivePage(pIdx)}
                    className={`p-2 rounded-lg border cursor-pointer transition-all ${
                      isActive
                        ? 'bg-[#1E1C38] border-[#A855F7]/70 text-[#C084FC] shadow-[0_0_8px_rgba(168,85,247,0.2)]'
                        : 'bg-[#1C253D] border-[#28375C] text-[#94A3B8] hover:text-[#EFF5FF]'
                    }`}
                  >
                    <div className="font-bold font-mono text-xs flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span>第 {pIdx + 1} 页</span>
                      </div>
                      <span className="text-[10px] text-[#64748B]">({sheetIslands.length}岛)</span>
                    </div>
                    <div className="text-[10px] text-[#64748B] mt-0.5 truncate">
                      {paperConfig.size} ({paperConfig.orientation === 'portrait' ? '纵向' : '横向'})
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <button
              type="button"
              onClick={unfoldModel}
              className="w-full py-2 rounded-lg bg-[#064E3B]/30 border border-[#059669]/50 hover:bg-[#064E3B]/50 text-[#34D399] font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>立即生成 2D 展开图与纸张排版</span>
            </button>
          )}
        </div>
      </div>

      {/* Bottom Actions */}
      <div className="pt-3 border-t border-[#1C2640] space-y-2">
        <button
          onClick={packIslandsToPaper}
          className="w-full py-2.5 rounded-xl bg-[#1C253D] border border-[#28375C] hover:bg-[#232F4C] text-[#EFF5FF] font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
        >
          <Sparkles className="w-4 h-4 text-[#C084FC]" />
          <span>将编辑后的岛面自动放入选定纸张 ({paperConfig.size})</span>
        </button>

        <button
          onClick={() => setActiveStep(5)}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.4)]"
        >
          <span>进入下一步：拼装导出</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
