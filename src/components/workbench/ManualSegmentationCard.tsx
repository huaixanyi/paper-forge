'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { RefreshCw, ScanLine, Cpu, Split, Layers, Sparkles } from 'lucide-react';
import { getPartPatchRecognitionDisabledReason } from '@/utils/modelLoader';

export const ManualSegmentationCard: React.FC = () => {
  const hasModel = useEditorStore((s) => s.hasModel);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const parts = useEditorStore((s) => s.parts);
  const faces = useEditorStore((s) => s.faces);
  const islands = useEditorStore((s) => s.islands);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const segaDiagnostics = useEditorStore((s) => s.segaDiagnostics);
  const runSegaSegmentation = useEditorStore((s) => s.runSegaSegmentation);
  const runPartPatchRecognition = useEditorStore((s) => s.runPartPatchRecognition);

  const recognitionDisabledReason = getPartPatchRecognitionDisabledReason(
    faces,
    parts,
    islands,
    isUnfolded
  );

  return (
    <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-3 select-none">
      {/* 标题栏 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Split className="w-3.5 h-3.5 text-[#C084FC]" />
          <span className="text-[12px] font-bold text-[#EFF5FF]">手动分件与部件识别</span>
        </div>
        <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#2A1745] text-[#C084FC] border border-[#58258A]/50">
          {hasModel ? `共 ${parts.length} 个部件` : '等待模型'}
        </span>
      </div>

      <p className="text-[11px] text-[#94A3B8] leading-relaxed">
        基于 SEGA 骨骼拓扑算法，对当前 3D 工程进行智能自然组件（头、躯干、肢体等）分件，保护原始网格与已有展开区域。
      </p>

      {/* 手动分件主操作按钮 */}
      <button
        type="button"
        disabled={!hasModel || isProcessing}
        onClick={() => runSegaSegmentation()}
        title="手动对当前工程运行 SEGA 分件，保留原始面与已有展开区域；候选制造面片不阻止分件"
        className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs shadow-[0_0_12px_rgba(139,92,246,0.35)] active:scale-[0.99] transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin text-white' : ''}`} />
        <span>{isProcessing ? '正在执行 SEGA 拓扑分件...' : '运行手动分件 (SEGA 算法)'}</span>
      </button>

      {/* 辅助操作：按部件重新识别面片 */}
      {hasModel && (
        <div className="pt-2 border-t border-[#1C2640] space-y-1.5">
          <button
            type="button"
            disabled={isProcessing || recognitionDisabledReason !== null}
            onClick={() => runPartPatchRecognition()}
            title={recognitionDisabledReason || '可选：确认当前部件后重新识别，制造面片不会跨越部件边界；不会自动展开'}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-[#1C253D] hover:bg-[#232F4C] text-[#38BDF8] border border-[#28375C] hover:border-[#38BDF8]/40 text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ScanLine className="w-3.5 h-3.5 flex-shrink-0" />
            <span>按部件重新识别面片</span>
          </button>
          <div className="text-[10px] text-[#64748B] leading-relaxed">
            分件与重新识别均为可选；可直接展开，也可确认部件后重新识别再展开。
          </div>
          {recognitionDisabledReason && (
            <div className="text-[10px] text-[#F59E0B] leading-relaxed bg-[#F59E0B]/10 p-1.5 rounded-lg border border-[#F59E0B]/20">
              {recognitionDisabledReason}
            </div>
          )}
        </div>
      )}

      {/* SEGA 算法遥测指标徽章 */}
      {hasModel && segaDiagnostics && (
        <div className="px-2.5 py-2 rounded-lg bg-[#111726] border border-[#1C2640] text-[10px] font-mono space-y-1">
          <div className="flex items-center gap-1.5 text-[#10B981]">
            <Cpu className="w-3 h-3 flex-shrink-0" />
            <span className="truncate" title={segaDiagnostics.algorithm}>
              {segaDiagnostics.algorithm}
            </span>
          </div>
          <div className="flex items-center justify-between text-[#94A3B8] pl-4">
            <span>拓扑分支: {segaDiagnostics.branchCount}</span>
            <span>候选切口: {segaDiagnostics.candidateCount}</span>
          </div>
        </div>
      )}
    </div>
  );
};
