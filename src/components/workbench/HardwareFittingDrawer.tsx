'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import {
  Scissors,
  Trash2,
  X,
  RotateCcw,
  RefreshCw,
  Sparkles,
  Info,
  Layers,
  MousePointerClick,
  CheckCircle2,
} from 'lucide-react';

interface HardwareFittingDrawerProps {
  onClose?: () => void;
}

export const HardwareFittingDrawer: React.FC<HardwareFittingDrawerProps> = ({ onClose }) => {
  const isEyeCarvingActive = useEditorStore((s) => s.isEyeCarvingActive);
  const setIsEyeCarvingActive = useEditorStore((s) => s.setIsEyeCarvingActive);
  const carveMode = useEditorStore((s) => s.carveMode);
  const setCarveMode = useEditorStore((s) => s.setCarveMode);
  const carveRadiusMm = useEditorStore((s) => s.carveRadiusMm);
  const setCarveRadiusMm = useEditorStore((s) => s.setCarveRadiusMm);
  const symmetricCarve = useEditorStore((s) => s.symmetricCarve);
  const setSymmetricCarve = useEditorStore((s) => s.setSymmetricCarve);
  const deletedEyeFaceIds = useEditorStore((s) => s.deletedEyeFaceIds);
  const carvedHoles = useEditorStore((s) => s.carvedHoles);
  const deletedFacesBackup = useEditorStore((s) => s.deletedFacesBackup);
  const undoDeleteEyeFaces = useEditorStore((s) => s.undoDeleteEyeFaces);
  const restoreAllDeletedFaces = useEditorStore((s) => s.restoreAllDeletedFaces);

  return (
    <div className="flex flex-col h-full bg-[#0D111F] text-[#EFF5FF] select-none text-xs">
      {/* Header */}
      <div className="p-4 border-b border-[#1C2640] flex items-center justify-between bg-[#111726]">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/30 flex items-center justify-center text-[#EF4444]">
            <Trash2 className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-sm text-[#EFF5FF]">三角面直接消除与挖空</h3>
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/30 font-semibold">
                FACE DELETER
              </span>
            </div>
            <p className="text-[11px] text-[#94A3B8]">点哪个三角面就删除哪个 · 展开纸样自动扣除</p>
          </div>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-lg hover:bg-[#161D31] flex items-center justify-center text-[#94A3B8] hover:text-[#EFF5FF] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 custom-scrollbar">
        {/* Elimination Active Toggle */}
        <div className="bg-[#161D31] border border-[#EF4444]/40 rounded-xl p-3.5 space-y-3 shadow-lg ring-1 ring-[#EF4444]/20">
          <div className="flex items-center justify-between">
            <span className="font-bold text-xs text-[#EFF5FF] flex items-center gap-1.5">
              <MousePointerClick className="w-4 h-4 text-[#EF4444]" />
              面片消除模式
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                isEyeCarvingActive
                  ? 'bg-[#EF4444] text-white animate-pulse'
                  : 'bg-[#1C253D] text-[#94A3B8]'
              }`}
            >
              {isEyeCarvingActive ? '● 正在运行' : '已暂停'}
            </span>
          </div>

          <p className="text-[11px] text-[#94A3B8] leading-relaxed">
            鼠标移入 3D 视口，光标所在三角面会以<span className="text-[#FCA5A5] font-semibold">红光高亮</span>显示。点击任意三角面将<strong className="text-white">立即删除</strong>，2D 纸样图将不再生成该面并留下开孔。
          </p>

          <button
            onClick={() => setIsEyeCarvingActive(!isEyeCarvingActive)}
            className={`w-full py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-md ${
              isEyeCarvingActive
                ? 'bg-[#EF4444] hover:bg-[#DC2626] text-white ring-2 ring-[#EF4444]/50'
                : 'bg-[#1C253D] hover:bg-[#222E4D] text-[#EFF5FF] border border-[#EF4444]/40'
            }`}
          >
            <Scissors className="w-4 h-4 text-[#FCA5A5]" />
            <span>
              {isEyeCarvingActive
                ? '● 点击 3D 模型面片即可直接删除'
                : '点击开启三角面消除模式'}
            </span>
          </button>
        </div>

        {/* Symmetry Toggle Option */}
        <div className="bg-[#161D31] border border-[#222E4D] rounded-xl p-3 space-y-2">
          <label className="flex items-center justify-between cursor-pointer">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-[#EFF5FF] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#C084FC]" />
                左右对称同步删除
              </div>
              <div className="text-[11px] text-[#94A3B8]">
                点击左侧面片时，自动找到右侧对称面片一并删除
              </div>
            </div>
            <input
              type="checkbox"
              checked={symmetricCarve}
              onChange={(e) => setSymmetricCarve(e.target.checked)}
              className="accent-[#EF4444] w-4 h-4 rounded cursor-pointer ml-2"
            />
          </label>
        </div>

        {/* Scope Mode Option: Single vs Radius */}
        <div className="bg-[#161D31] border border-[#222E4D] rounded-xl p-3 space-y-2.5">
          <label className="text-xs font-bold text-[#EFF5FF] block">
            删除范围模式:
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setCarveMode('single')}
              className={`py-2 px-2.5 rounded-lg text-left transition-all border ${
                carveMode === 'single'
                  ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#EFF5FF] font-bold ring-1 ring-[#EF4444]/30'
                  : 'bg-[#1C253D] border-[#28375C] text-[#94A3B8] hover:text-[#EFF5FF]'
              }`}
            >
              <div className="text-xs">点选单面 (默认)</div>
              <div className="text-[10px] text-[#64748B] mt-0.5">点哪个三角面只删哪个</div>
            </button>

            <button
              onClick={() => setCarveMode('radius')}
              className={`py-2 px-2.5 rounded-lg text-left transition-all border ${
                carveMode === 'radius'
                  ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#EFF5FF] font-bold ring-1 ring-[#EF4444]/30'
                  : 'bg-[#1C253D] border-[#28375C] text-[#94A3B8] hover:text-[#EFF5FF]'
              }`}
            >
              <div className="text-xs">范围连带删除</div>
              <div className="text-[10px] text-[#64748B] mt-0.5">连同周围相邻碎面整片挖空</div>
            </button>
          </div>

          {carveMode === 'radius' && (
            <div className="space-y-1.5 pt-2 border-t border-[#222E4D]">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#94A3B8]">挖空半径范围:</span>
                <span className="font-mono text-[#38BDF8] font-bold">Ø {carveRadiusMm.toFixed(1)} mm</span>
              </div>
              <input
                type="range"
                min={4}
                max={20}
                step={1}
                value={carveRadiusMm}
                onChange={(e) => setCarveRadiusMm(parseFloat(e.target.value))}
                className="w-full accent-[#EF4444] cursor-pointer h-1.5 bg-[#1C253D] rounded-lg"
              />
            </div>
          )}
        </div>

        {/* Deletion History & Undo Controls */}
        <div className="bg-[#161D31] border border-[#222E4D] rounded-xl p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-xs text-[#EFF5FF] flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
              已删除面片统计
            </span>
            <span className="font-mono text-xs text-[#FCA5A5] font-bold">
              {deletedEyeFaceIds.length} 个三角面
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={undoDeleteEyeFaces}
              disabled={deletedFacesBackup.length === 0}
              className="flex-1 py-2 rounded-lg bg-[#1C253D] hover:bg-[#222E4D] text-[#EFF5FF] border border-[#28375C] flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#C084FC]" />
              <span>撤销上次删除</span>
            </button>

            <button
              onClick={restoreAllDeletedFaces}
              disabled={deletedEyeFaceIds.length === 0}
              className="flex-1 py-2 rounded-lg bg-[#1C253D] hover:bg-[#222E4D] text-[#EF4444] border border-[#28375C] flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>全部恢复</span>
            </button>
          </div>

          {deletedEyeFaceIds.length > 0 && (
            <div className="p-2.5 rounded-lg bg-[#0B0F19] border border-[#1C2640] text-[11px] text-[#94A3B8] space-y-1 max-h-36 overflow-y-auto custom-scrollbar">
              <span className="text-[#64748B] font-semibold block mb-1">已剔除的面片编号:</span>
              <div className="flex flex-wrap gap-1 font-mono">
                {deletedEyeFaceIds.map((id) => (
                  <span
                    key={id}
                    className="px-1.5 py-0.5 rounded bg-[#1C253D] text-[#FCA5A5] border border-[#EF4444]/30 text-[10px]"
                  >
                    #{id}
                  </span>
                ))}
              </div>
            </div>
          )}

          {carvedHoles.length > 0 && (
            <div className="p-2.5 rounded-lg bg-[#0F231D] border border-[#10B981]/40 text-[11px] text-[#A7F3D0] flex items-start gap-2 shadow-sm">
              <CheckCircle2 className="w-4 h-4 text-[#10B981] flex-shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <span className="font-bold text-[#E6FFFA] block">孔洞拓扑锁与防回填保护已生效</span>
                <p className="text-[10px] text-[#A7F3D0]/80 leading-normal">
                  已为 {carvedHoles.length} 处挖空孔洞建立拓扑边界锁。后续执行【融合消除小面】或【一键智能修复】时，挖空眼眶绝不会被重新缝合或填补！
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer Info Tips */}
      <div className="p-3 border-t border-[#1C2640] bg-[#0B0F19] flex items-start gap-2 text-[11px] text-[#94A3B8]">
        <Info className="w-3.5 h-3.5 text-[#38BDF8] flex-shrink-0 mt-0.5" />
        <p className="leading-tight">
          删除的三角面不会生成纸样零件，眼眶与相邻面自动闭合并形成外切裁切线，方便装配任何实物配件。
        </p>
      </div>
    </div>
  );
};
