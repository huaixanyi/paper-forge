'use client';

import React, { useState } from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { 
  ShieldCheck, AlertTriangle, CheckCircle2, 
  ArrowRight, Sparkles, Crosshair, 
  Layers, Gauge, Activity, Scissors, AlertOctagon, RotateCcw
} from 'lucide-react';

export const Step03Quality: React.FC = () => {
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const quality = useEditorStore((s) => s.quality);
  const selectFace = useEditorStore((s) => s.selectFace);
  const applyAutoRepair = useEditorStore((s) => s.applyAutoRepair);
  const runQualityInspection = useEditorStore((s) => s.runQualityInspection);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const faces = useEditorStore((s) => s.faces);
  const islands = useEditorStore((s) => s.islands);

  const [issueFilter, setIssueFilter] = useState<'all' | 'unfixed' | 'fixed'>('all');

  const stats = quality.stats;
  const issues = quality.issues || [];
  const unfixedCount = issues.filter((i) => !i.fixed).length;
  const fixedCount = issues.filter((i) => i.fixed).length;

  const filteredIssues = issues.filter((iss) => {
    if (issueFilter === 'unfixed') return !iss.fixed;
    if (issueFilter === 'fixed') return iss.fixed;
    return true;
  });

  const getGradeStyle = (grade: string) => {
    switch (grade) {
      case 'A':
        return {
          textColor: 'text-[#53D6A9]',
          bgBadge: 'bg-[#10B981]/20 text-[#53D6A9] border-[#10B981]/40',
          desc: '优秀 · 极易手工拼装',
        };
      case 'B':
        return {
          textColor: 'text-[#38BDF8]',
          bgBadge: 'bg-[#06B6D4]/20 text-[#38BDF8] border-[#06B6D4]/40',
          desc: '良好 · 结构适中',
        };
      case 'C':
        return {
          textColor: 'text-[#FBBF24]',
          bgBadge: 'bg-[#F59E0B]/20 text-[#FBBF24] border-[#F59E0B]/40',
          desc: '中等 · 需注意细小件',
        };
      default:
        return {
          textColor: 'text-[#F87171]',
          bgBadge: 'bg-[#EF4444]/20 text-[#F87171] border-[#EF4444]/40',
          desc: '较差 · 存在拼接干涉',
        };
    }
  };

  const gradeInfo = getGradeStyle(quality.grade);

  return (
    <div className="h-full flex flex-col justify-between p-4 text-xs text-[#EFF5FF] overflow-y-auto">
      <div className="space-y-4">
        {/* Header */}
        <div className="border-b border-[#1C2640] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#EFF5FF] flex items-center gap-1.5">
              <span className="text-base font-mono text-[#A855F7]">03</span>
              质量检测与修复
            </span>
            <button
              onClick={runQualityInspection}
              disabled={isProcessing}
              title="重新执行全模型质量检测"
              className="text-[11px] text-[#38BDF8] bg-[#0C2438] hover:bg-[#123652] px-2.5 py-1 rounded-lg border border-[#0369A1]/40 flex items-center gap-1 transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>实时重测</span>
            </button>
          </div>
          <p className="text-[11px] text-[#94A3B8] mt-1">
            评估 2D 展开纸样物理可制作性，检测超短边撕裂、尖锐折痕与胶粘片冲突。
          </p>
        </div>

        {/* Quality Score Hero Card */}
        <div className="bg-[#161D31] rounded-xl p-3.5 border border-[#222E4D] space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[#94A3B8] block text-[11px]">可制作性综合健康评分</span>
              <div className="flex items-baseline space-x-2 mt-0.5">
                <span className={`text-3xl font-black font-mono tracking-tight ${gradeInfo.textColor}`}>
                  {quality.score}
                </span>
                <span className="text-xs text-[#64748B]">/ 100 分</span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ml-2 ${gradeInfo.bgBadge}`}>
                  {quality.grade} 级 · {gradeInfo.desc}
                </span>
              </div>
            </div>
            <ShieldCheck className={`w-9 h-9 ${gradeInfo.textColor} opacity-80`} />
          </div>

          {/* Progress Health Meter */}
          <div className="space-y-1">
            <div className="w-full bg-[#111726] h-1.5 rounded-full overflow-hidden border border-[#1C2640]">
              <div
                className={`h-full transition-all duration-500 rounded-full ${
                  quality.score >= 90
                    ? 'bg-gradient-to-r from-[#10B981] to-[#34D399]'
                    : quality.score >= 75
                    ? 'bg-gradient-to-r from-[#0284C7] to-[#38BDF8]'
                    : 'bg-gradient-to-r from-[#8B5CF6] to-[#C084FC]'
                }`}
                style={{ width: `${quality.score}%` }}
              />
            </div>
            <div className="flex justify-between text-[10px] font-mono text-[#64748B]">
              <span>手工门槛 60分</span>
              <span>优秀标准 90分</span>
            </div>
          </div>
        </div>

        {/* 4-Metric Live Diagnostics Grid */}
        <div className="grid grid-cols-2 gap-2">
          {/* Card 1: Micro Faces */}
          <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] space-y-1">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span className="text-[10px] flex items-center gap-1">
                <Scissors className="w-3 h-3 text-[#C084FC]" />
                短边 &lt;4mm 碎面
              </span>
            </div>
            <div className="text-base font-bold font-mono text-[#EFF5FF]">
              {stats?.under4mmFaceCount ?? 0}
              <span className="text-[10px] text-[#64748B] font-normal ml-1">面</span>
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              全局最窄: {stats?.minPhysicalEdgeMm ? `${stats.minPhysicalEdgeMm.toFixed(2)}mm` : '4.0mm'}
            </div>
          </div>

          {/* Card 2: Acute Angles */}
          <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] space-y-1">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span className="text-[10px] flex items-center gap-1">
                <Activity className="w-3 h-3 text-[#38BDF8]" />
                极锐角 &lt;18°
              </span>
            </div>
            <div className="text-base font-bold font-mono text-[#EFF5FF]">
              {stats?.acuteAngleCount ?? 0}
              <span className="text-[10px] text-[#64748B] font-normal ml-1">处</span>
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              最尖内角: {stats?.minAngleDeg ? `${stats.minAngleDeg}°` : '60°'}
            </div>
          </div>

          {/* Card 3: Flap Collision */}
          <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] space-y-1">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span className="text-[10px] flex items-center gap-1">
                <AlertOctagon className="w-3 h-3 text-[#F87171]" />
                折边碰撞干涉
              </span>
            </div>
            <div className="text-base font-bold font-mono text-[#EFF5FF]">
              {stats?.overlapCount ?? 0}
              <span className="text-[10px] text-[#64748B] font-normal ml-1">处</span>
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              SAT 多边形求交
            </div>
          </div>

          {/* Card 4: Total Islands */}
          <div className="bg-[#161D31] p-3 rounded-xl border border-[#222E4D] space-y-1">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span className="text-[10px] flex items-center gap-1">
                <Layers className="w-3 h-3 text-[#34D399]" />
                独立展开展岛
              </span>
            </div>
            <div className="text-base font-bold font-mono text-[#EFF5FF]">
              {stats?.totalIslands ?? islands.length}
              <span className="text-[10px] text-[#64748B] font-normal ml-1">个</span>
            </div>
            <div className="text-[10px] text-[#94A3B8] truncate">
              模型总共 {stats?.totalFaces ?? faces.length} 面
            </div>
          </div>
        </div>

        {/* Threshold Parameters List */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2 text-[11px]">
          <div className="text-[10px] font-bold text-[#64748B] uppercase tracking-wider">
            质检控制标准与工艺阈值
          </div>
          <div className="flex justify-between items-center py-0.5 border-b border-[#1C2640]/70">
            <span className="text-[#94A3B8]">最小手工适作边长</span>
            <span className="text-[#C084FC] font-mono">4.0 mm</span>
          </div>
          <div className="flex justify-between items-center py-0.5 border-b border-[#1C2640]/70">
            <span className="text-[#94A3B8]">最小弯角健康阈值</span>
            <span className="text-[#C084FC] font-mono">18°</span>
          </div>
          <div className="flex justify-between items-center py-0.5">
            <span className="text-[#94A3B8]">胶粘片干涉避让检测</span>
            <span className="text-[#34D399] font-mono">启用 · 实时多边形求交</span>
          </div>
        </div>

        {/* Issue Warning Map */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-bold text-[#EFF5FF]">检测报告与问题清单</span>
            <div className="flex items-center gap-1 bg-[#161D31] p-0.5 rounded-lg border border-[#222E4D] text-[10px]">
              <button
                onClick={() => setIssueFilter('all')}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  issueFilter === 'all' ? 'bg-[#2A1745] text-[#C084FC] font-bold' : 'text-[#94A3B8]'
                }`}
              >
                全部 ({issues.length})
              </button>
              <button
                onClick={() => setIssueFilter('unfixed')}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  issueFilter === 'unfixed' ? 'bg-[#2A1745] text-[#C084FC] font-bold' : 'text-[#94A3B8]'
                }`}
              >
                待处理 ({unfixedCount})
              </button>
              <button
                onClick={() => setIssueFilter('fixed')}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  issueFilter === 'fixed' ? 'bg-[#064E3B]/60 text-[#34D399] font-bold' : 'text-[#94A3B8]'
                }`}
              >
                已修复 ({fixedCount})
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            {filteredIssues.length === 0 ? (
              <div className="p-3.5 rounded-xl bg-[#064E3B]/20 border border-[#059669]/40 text-center space-y-1">
                <CheckCircle2 className="w-5 h-5 text-[#34D399] mx-auto" />
                <div className="text-[11px] font-semibold text-[#34D399]">当前视图未发现制作隐患</div>
                <div className="text-[10px] text-[#94A3B8]">纸样展开平整无干涉，完全满足手工加工门槛。</div>
              </div>
            ) : (
              filteredIssues.map((issue) => (
                <div
                  key={issue.id}
                  onClick={() => issue.faceId && selectFace(issue.faceId)}
                  className={`p-2.5 rounded-xl border cursor-pointer transition-all ${
                    issue.fixed
                      ? 'bg-[#161D31]/50 border-[#1C2640] opacity-70'
                      : issue.severity === 'error'
                      ? 'bg-[#2A151B] border-[#EF4444]/40 hover:border-[#EF4444]'
                      : 'bg-[#161D31] border-[#222E4D] hover:border-[#8B5CF6]/60'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-1.5 font-semibold text-[11px]">
                      {issue.fixed ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399] flex-shrink-0" />
                      ) : issue.severity === 'error' ? (
                        <AlertOctagon className="w-3.5 h-3.5 text-[#F87171] flex-shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-[#FBBF24] flex-shrink-0" />
                      )}
                      <span className={issue.fixed ? 'text-[#94A3B8] line-through' : 'text-[#EFF5FF]'}>
                        {issue.title}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {issue.faceId && (
                        <span className="text-[10px] text-[#38BDF8] font-mono flex items-center gap-0.5">
                          <Crosshair className="w-2.5 h-2.5" />
                          #{issue.faceId}
                        </span>
                      )}
                      <span
                        className={`text-[9px] px-1.5 py-0.2 rounded-full font-mono ${
                          issue.fixed
                            ? 'bg-[#064E3B]/40 text-[#34D399]'
                            : issue.severity === 'error'
                            ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                            : 'bg-[#2A1745] text-[#C084FC]'
                        }`}
                      >
                        {issue.fixed ? '已修复' : issue.severity === 'error' ? '严重干涉' : '轻微警告'}
                      </span>
                    </div>
                  </div>
                  <p className="text-[10px] text-[#94A3B8] mt-1 leading-normal">
                    {issue.description}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Bottom Actions */}
      <div className="pt-3 border-t border-[#1C2640] space-y-2">
        <button
          onClick={applyAutoRepair}
          disabled={isProcessing || unfixedCount === 0}
          className={`w-full py-2.5 rounded-xl font-semibold text-xs flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-85 ${
            unfixedCount === 0
              ? 'bg-[#064E3B]/30 border border-[#059669]/50 text-[#34D399] cursor-default'
              : 'bg-[#1C253D] border border-[#28375C] hover:bg-[#232F4C] text-[#EFF5FF]'
          }`}
        >
          {unfixedCount === 0 ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-[#34D399]" />
              <span>✓ 智能修复已生效 (当前模型处于 A 级制作标准)</span>
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4 text-[#C084FC]" />
              <span>{isProcessing ? '正在智能优化修复...' : '⚡ 一键智能修复 (QEM消除碎面 + 避让碰撞)'}</span>
            </>
          )}
        </button>

        <button
          onClick={() => setActiveStep(4)}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.4)]"
        >
          <span>进入下一步：纸张排版</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
