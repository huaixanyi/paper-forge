'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { ObjInspectionPanel } from './ObjInspectionPanel';
import { ManualSegmentationCard } from './ManualSegmentationCard';
import {
  ArrowRight,
  RefreshCw,
  History,
  RotateCcw,
  Scissors,
  Split,
  ShieldCheck,
} from 'lucide-react';

export const Step02Seams: React.FC = () => {
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const unfoldModel = useEditorStore((s) => s.unfoldModel);
  const reunfoldModel = useEditorStore((s) => s.reunfoldModel);
  const restoreUnfoldHistory = useEditorStore((s) => s.restoreUnfoldHistory);
  const unfoldHistory = useEditorStore((s) => s.unfoldHistory);
  const activeHistoryId = useEditorStore((s) => s.activeHistoryId);
  const currentStrategyLabel = useEditorStore((s) => s.currentStrategyLabel);
  const paperConfig = useEditorStore((s) => s.paperConfig);
  const updatePaperConfig = useEditorStore((s) => s.updatePaperConfig);
  const customSeamKeys = useEditorStore((s) => s.customSeamKeys);
  const autoNaturalSeams = useEditorStore((s) => s.autoNaturalSeams);
  const partSeamBreakdown = useEditorStore((s) => s.partSeamBreakdown);
  const applyAutoNaturalSeams = useEditorStore((s) => s.applyAutoNaturalSeams);
  const toggleAutoNaturalSeams = useEditorStore((s) => s.toggleAutoNaturalSeams);
  const applyTorsoSeamCut = useEditorStore((s) => s.applyTorsoSeamCut);
  const clearCustomSeams = useEditorStore((s) => s.clearCustomSeams);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const islands = useEditorStore((s) => s.islands);

  const handleReunfold = () => {
    if (!isUnfolded) {
      unfoldModel();
    } else {
      reunfoldModel();
    }
  };

  return (
    <div className="h-full flex flex-col justify-between p-4 text-xs text-[#EFF5FF] overflow-y-auto">
      <div className="space-y-4">
        <ObjInspectionPanel />
        <ManualSegmentationCard />
        {/* Header */}
        <div className="border-b border-[#1C2640] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <span className="text-base font-mono text-[#A855F7]">02</span>
              切缝剖分与展开控制
            </span>
            <span className="text-[10px] font-mono text-[#38BDF8] bg-[#0C2438] px-2 py-0.5 rounded-full border border-[#0369A1]/40">
              {islands.length} 个独立展开岛面
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] mt-1 leading-relaxed">
            治理圆筒躯干“细颈/八爪鱼”畸形展岛，沿脊椎/腹底剖开，并调整胶粘片宽度。
          </p>
        </div>

        {/* 方案 1 & 方案 2: 畸形岛面治理与智能剖缝 */}
        <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <Scissors className="w-4 h-4 text-[#C084FC]" />
              畸形岛面治理与智能剖缝
            </span>
            <span className="text-[10px] bg-[#064E3B]/40 text-[#34D399] px-2 py-0.5 rounded-full border border-[#059669]/50 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-[#34D399]" />
              紧凑度守护
            </span>
          </div>

          <p className="text-[11px] text-[#94A3B8] leading-relaxed">
            针对管状身体容易展开成多爪串连、长窄颈畸形纸样的问题，已同时支持两种治理方案：
          </p>

          {/* 方案 1 状态卡片 */}
          <div className="p-2.5 rounded-lg bg-[#1C253D] border border-[#28375C] text-[11px] space-y-1">
            <div className="flex items-center justify-between text-[#C084FC] font-semibold">
              <span className="flex items-center gap-1">
                <span>方案 1 · 自动窄颈切断与紧凑度分裂</span>
              </span>
              <span className="text-[10px] text-[#34D399]">常驻生效</span>
            </div>
            <div className="text-[10px] text-[#94A3B8] leading-normal">
              跨大块的细窄单面颈部或高长宽比深凹陷岛屿，会在展开时自动断开并补全编号胶片，无需手工修剪。
            </div>
          </div>

          {/* 方案 2 剖切操作按钮组 */}
          <div className="p-2.5 rounded-lg bg-[#1C253D] border border-[#28375C] space-y-2">
            <div className="flex items-center justify-between text-[#38BDF8] font-semibold text-[11px]">
              <span className="flex items-center gap-1">
                <Split className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>方案 2 · 全模型自然隐蔽剖缝 (全自动智能识别)</span>
              </span>
              <button
                type="button"
                onClick={toggleAutoNaturalSeams}
                className={`text-[10px] px-2 py-0.5 rounded-md border transition-colors ${
                  autoNaturalSeams && customSeamKeys.length > 0
                    ? 'bg-[#064E3B]/40 text-[#34D399] border-[#059669]/50 font-bold'
                    : 'bg-[#161D31] text-[#94A3B8] border-[#222E4D]'
                }`}
              >
                {autoNaturalSeams && customSeamKeys.length > 0 ? '✓ 自动识别已应用' : '未应用'}
              </button>
            </div>
            <div className="text-[10px] text-[#94A3B8] leading-normal">
              自动分析各部位三维对称与朝向：躯干沿背脊正中剖开、四肢沿内侧阴影缝（Inseam）剖开、尾巴沿腹底剖开，拼装缝全面隐形。
            </div>

            {/* 自动识别到的各部位剖缝统计 */}
            {partSeamBreakdown.length > 0 && (
              <div className="space-y-1 py-1 px-2 rounded-lg bg-[#111726] border border-[#1C2640] text-[10px]">
                <div className="text-[#C084FC] font-semibold flex items-center justify-between">
                  <span>已自动识别切缝 ({customSeamKeys.length} 棱边)：</span>
                  <span className="text-[#38BDF8] font-mono">{partSeamBreakdown.length} 个部件</span>
                </div>
                <div className="space-y-0.5 text-[#94A3B8]">
                  {partSeamBreakdown.map((ps) => (
                    <div key={ps.partId} className="flex items-center justify-between">
                      <span className="truncate max-w-[170px]">• {ps.partName} ({ps.seamLabel})</span>
                      <span className="font-mono text-[#EFF5FF]">{ps.edgeKeys.length} 边</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 一键全自动剖缝应用按钮 */}
            <button
              type="button"
              onClick={() => applyAutoNaturalSeams('spine')}
              disabled={isProcessing}
              className="w-full p-2 rounded-lg bg-[#10B981]/20 hover:bg-[#10B981]/30 border border-[#10B981]/40 text-[#34D399] text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all active:scale-95 disabled:opacity-40"
            >
              <Split className="w-3.5 h-3.5 text-[#34D399]" />
              <span>⚡ 一键全模型自动识别剖切 (躯干中轴 + 四肢内侧 + 尾巴底侧)</span>
            </button>

            {/* 微调备选方案 */}
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => applyTorsoSeamCut('belly')}
                disabled={isProcessing}
                className="p-1.5 rounded-lg bg-[#161D31] hover:bg-[#28375C] border border-[#28375C] text-[#EFF5FF] text-[10px] font-medium flex items-center justify-center gap-1 transition-all active:scale-95 disabled:opacity-40"
              >
                <Scissors className="w-3 h-3 text-[#38BDF8]" />
                <span>微调：改用腹底中缝</span>
              </button>

              <button
                type="button"
                onClick={() => applyTorsoSeamCut('both')}
                disabled={isProcessing}
                className="p-1.5 rounded-lg bg-[#161D31] hover:bg-[#28375C] border border-[#28375C] text-[#EFF5FF] text-[10px] font-medium flex items-center justify-center gap-1 transition-all active:scale-95 disabled:opacity-40"
              >
                <Split className="w-3 h-3 text-[#C084FC]" />
                <span>微调：躯干对称双剖</span>
              </button>
            </div>

            {customSeamKeys.length > 0 && (
              <button
                type="button"
                onClick={clearCustomSeams}
                disabled={isProcessing}
                className="w-full py-1.5 rounded-lg bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 text-[#FCA5A5] text-[10px] font-medium flex items-center justify-center gap-1.5 transition-colors"
              >
                <RotateCcw className="w-3 h-3 text-[#F87171]" />
                <span>清除全部剖缝并恢复默认展开</span>
              </button>
            )}
          </div>
        </div>

        {/* 1. 折边 / 胶粘片宽度 (mm) */}
        <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-2.5">
          <div className="flex justify-between items-center text-[11px]">
            <span className="text-[#94A3B8] font-medium">折边 / 胶粘片宽度 (mm)</span>
            <span className="text-[#A855F7] font-mono font-bold">
              {paperConfig.flapWidthMm.toFixed(1)} mm
            </span>
          </div>
          <input
            type="range"
            min="3"
            max="12"
            step="0.5"
            value={paperConfig.flapWidthMm}
            onChange={(e) =>
              updatePaperConfig({ flapWidthMm: parseFloat(e.target.value) })
            }
            className="w-full accent-[#8B5CF6] bg-[#111726] h-1.5 rounded-lg cursor-pointer"
          />
        </div>

        {/* Saved Unfold History (Preserved when clicking 重新展开) */}
        {unfoldHistory.length > 0 && (
          <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-[#94A3B8]">
              <span className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-[#C084FC]" />
                <span>展开历史版本 (点击恢复效果)</span>
              </span>
              <span className="text-[10px] font-mono text-[#38BDF8]">
                已保留 {unfoldHistory.length} 版
              </span>
            </div>

            <div className="space-y-1.5 max-h-[220px] overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {unfoldHistory.map((item) => {
                const isRestored = activeHistoryId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => restoreUnfoldHistory(item.id)}
                    className={`w-full text-left p-2 rounded-lg border transition-all flex items-center justify-between gap-2 ${
                      isRestored
                        ? 'bg-[#1E1C38] border-[#A855F7]/70 text-[#EFF5FF] shadow-[0_0_10px_rgba(168,85,247,0.2)]'
                        : 'bg-[#1C253D] border-[#28375C] text-[#94A3B8] hover:text-[#EFF5FF] hover:border-[#382B60]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-mono text-[11px]">
                        <span className="font-bold text-[#C084FC]">{item.version}</span>
                        <span className="text-[10px] text-[#64748B]">{item.timestamp}</span>
                      </div>
                      <div className="text-[10px] text-[#94A3B8] truncate mt-0.5">
                        {item.strategyLabel} · {item.islandCount} 岛面 · {item.flapWidthMm.toFixed(1)}mm
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] flex items-center gap-1 flex-shrink-0 ${
                        isRestored
                          ? 'bg-[#2A1745] text-[#C084FC] border border-[#58258A] font-bold'
                          : 'bg-[#161D31] text-[#38BDF8] border border-[#222E4D]'
                      }`}
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{isRestored ? '当前展示' : '恢复此版'}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Actions: 重新展开按钮 + 进入下一步按钮 */}
      <div className="pt-3 border-t border-[#1C2640] space-y-2">
        <button
          type="button"
          onClick={handleReunfold}
          className="w-full py-2.5 rounded-xl bg-[#1C253D] border border-[#28375C] hover:bg-[#232F4C] text-[#EFF5FF] font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
        >
          <RefreshCw className="w-4 h-4 text-[#C084FC]" />
          <span>{isUnfolded ? '重新展开 (保留上一版展开历史)' : '立即生成 2D 展开纸样'}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveStep(3)}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.4)]"
        >
          <span>进入下一步：质量检测</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
