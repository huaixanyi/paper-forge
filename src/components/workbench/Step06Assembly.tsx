'use client';

import React, { useState } from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { 
  Play, Pause, SkipBack, SkipForward, FileText, 
  CheckCircle2, Clock, History, Save, Download, 
  Sparkles, Layers, ChevronRight, FileCode2, Loader2
} from 'lucide-react';
import { FoldingControlBar } from './FoldingControlBar';
import { exportCurrentProjectToPdo } from '@/utils/pdoInterop';

export const Step06Assembly: React.FC = () => {
  const assembly = useEditorStore((s) => s.assembly);
  const setAssemblyStep = useEditorStore((s) => s.setAssemblyStep);
  const togglePlayAssembly = useEditorStore((s) => s.togglePlayAssembly);
  const snapshots = useEditorStore((s) => s.snapshots);
  const saveSnapshot = useEditorStore((s) => s.saveSnapshot);
  const [isExportingPdo, setIsExportingPdo] = useState(false);

  const stepsCatalog = [
    { num: 1, title: '准备纸片 1–3 与切割工具', status: 'completed' },
    { num: 2, title: '折叠吻部与头部面片骨架', status: 'completed' },
    { num: 3, title: '连接耳朵与头部 (对齐 A3 ↔ B7)', status: 'active' },
    { num: 4, title: '组合躯干、胸腔与腹部展开', status: 'pending' },
    { num: 5, title: '拼接四肢与尾部，最终封闭验收', status: 'pending' },
  ];

  return (
    <div className="h-full flex flex-col justify-between p-4 text-xs text-[#EFF5FF] overflow-y-auto">
      <div className="space-y-4">
        {/* Header */}
        <div className="border-b border-[#1C2640] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <span className="text-base font-mono text-[#A855F7]">05</span>
              拼装说明与版本管理
            </span>
            <span className="text-[11px] text-[#34D399] bg-[#064E3B]/40 px-2.5 py-0.5 rounded-full border border-[#059669]/50">
              已同步到云端
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] mt-1">
            自动生成 3D 爆炸图拼装步骤、零件边码对应表及版本快照。
          </p>
        </div>

        {/* 3D 纸模动态折叠仿真滑块 */}
        <FoldingControlBar />

        {/* Assembly Interactive Player */}
        <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-[#C084FC]">
              拼装指导 · Step {assembly.currentStep.toString().padStart(2, '0')} / {assembly.totalSteps.toString().padStart(2, '0')}
            </span>
            <span className="text-[10px] text-[#34D399] font-mono bg-[#064E3B]/40 px-2 py-0.5 rounded-full border border-[#059669]/40">
              A3 ↔ B7 边缘配对
            </span>
          </div>

          <div className="bg-[#1C253D] p-2.5 rounded-lg border border-[#28375C]">
            <span className="text-[11px] font-semibold text-[#EFF5FF] block">
              第三步：沿山折线折叠耳缘，并对齐 A3 ↔ B7
            </span>
            <p className="text-[10px] text-[#94A3B8] mt-1">
              先将 Island 04 梯形胶粘片涂胶，从耳尖向耳根均匀按压 10 秒固定。
            </p>
          </div>

          {/* Player controls */}
          <div className="flex items-center justify-between pt-1">
            <button
              onClick={() => setAssemblyStep(assembly.currentStep - 1)}
              disabled={assembly.currentStep <= 1}
              className="p-1.5 rounded-lg bg-[#1C253D] text-[#94A3B8] hover:text-[#EFF5FF] disabled:opacity-30 border border-[#28375C] flex items-center gap-1"
            >
              <SkipBack className="w-3.5 h-3.5" />
              <span>上一步</span>
            </button>

            <button
              onClick={togglePlayAssembly}
              className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold flex items-center gap-1.5 shadow-[0_0_10px_rgba(139,92,246,0.35)] transition-all"
            >
              {assembly.isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  <span>暂停演示</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>播放动画</span>
                </>
              )}
            </button>

            <button
              onClick={() => setAssemblyStep(assembly.currentStep + 1)}
              disabled={assembly.currentStep >= assembly.totalSteps}
              className="p-1.5 rounded-lg bg-[#1C253D] text-[#94A3B8] hover:text-[#EFF5FF] disabled:opacity-30 border border-[#28375C] flex items-center gap-1"
            >
              <span>下一步</span>
              <SkipForward className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Step Catalog */}
        <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-2">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider">
            边缘配对与步骤目录
          </div>
          <div className="space-y-1 text-[11px]">
            {stepsCatalog.map((st) => (
              <div
                key={st.num}
                onClick={() => setAssemblyStep(st.num)}
                className={`flex items-center justify-between p-2 rounded-lg cursor-pointer transition-colors ${
                  st.status === 'active'
                    ? 'bg-[#1E1C38] border border-[#A855F7]/70 text-[#C084FC] shadow-[0_0_8px_rgba(168,85,247,0.2)]'
                    : 'bg-[#1C253D] text-[#94A3B8] hover:text-[#EFF5FF]'
                }`}
              >
                <div className="flex items-center space-x-2">
                  <span className="font-mono font-bold text-[10px]">
                    0{st.num}
                  </span>
                  <span>{st.title}</span>
                </div>
                <span className="text-[10px] font-mono">
                  {st.status === 'completed' ? (
                    <span className="text-[#34D399]">完成</span>
                  ) : st.status === 'active' ? (
                    <span className="text-[#C084FC] font-bold">进行中</span>
                  ) : (
                    <span className="text-[#64748B]">待拼装</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Version Snapshots */}
        <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-[#94A3B8]">
            <span className="flex items-center gap-1">
              <History className="w-3.5 h-3.5 text-[#64748B]" />
              项目快照 / 历史版本
            </span>
            <button
              onClick={() => saveSnapshot('手动快照')}
              className="text-[#38BDF8] text-[10px] hover:underline"
            >
              + 新建版本
            </button>
          </div>

          <div className="space-y-1.5 text-[11px]">
            {snapshots.map((snap) => (
              <div
                key={snap.id}
                className={`p-2 rounded-lg flex items-center justify-between ${
                  snap.isCurrent
                    ? 'bg-[#1E1C38] border border-[#A855F7]/40 text-[#EFF5FF]'
                    : 'bg-[#1C253D] text-[#94A3B8]'
                }`}
              >
                <div>
                  <span className="font-mono font-bold text-[#EFF5FF]">
                    {snap.version}
                  </span>
                  <span className="text-[10px] text-[#64748B] ml-2">
                    {snap.description}
                  </span>
                </div>
                <span className="text-[10px] text-[#64748B] font-mono">
                  {snap.timestamp}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Actions */}
      <div className="pt-3 border-t border-[#1C2640] space-y-2">
        <button
          disabled={isExportingPdo}
          onClick={async () => {
            setIsExportingPdo(true);
            try {
              await exportCurrentProjectToPdo();
            } catch (err) {
              console.error('[Step06 PDO Export Failed]:', err);
            } finally {
              setIsExportingPdo(false);
            }
          }}
          className="w-full py-2.5 rounded-xl bg-[#1C253D] hover:bg-[#232F4C] border border-[#28375C] text-[#38BDF8] font-bold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
        >
          {isExportingPdo ? (
            <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
          ) : (
            <FileCode2 className="w-4 h-4 text-[#38BDF8]" />
          )}
          <span>{isExportingPdo ? '正在打包 Pepakura (.pdo)...' : '导出为 Pepakura (.pdo)'}</span>
        </button>

        <button
          onClick={() => alert('已生成完整 PDF 拼装说明书（包含分步分解图与边对边指引）！')}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.4)]"
        >
          <Download className="w-4 h-4" />
          <span>导出完整拼装说明书 (PDF)</span>
        </button>
      </div>
    </div>
  );
};
