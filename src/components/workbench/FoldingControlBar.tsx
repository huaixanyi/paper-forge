'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { 
  Play, Pause, RotateCcw, Box, Layers, 
  Sparkles, FastForward, ChevronRight, Sliders, Eye
} from 'lucide-react';

interface FoldingControlBarProps {
  className?: string;
  compact?: boolean;
}

export const FoldingControlBar: React.FC<FoldingControlBarProps> = ({ 
  className = '', 
  compact = false 
}) => {
  const foldingProgress = useEditorStore((s) => s.foldingProgress);
  const isFoldingPlaying = useEditorStore((s) => s.isFoldingPlaying);
  const foldingMode = useEditorStore((s) => s.foldingMode);
  const foldingSpeed = useEditorStore((s) => s.foldingSpeed);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const setFoldingProgress = useEditorStore((s) => s.setFoldingProgress);
  const toggleFoldingPlay = useEditorStore((s) => s.toggleFoldingPlay);
  const setFoldingMode = useEditorStore((s) => s.setFoldingMode);
  const setFoldingSpeed = useEditorStore((s) => s.setFoldingSpeed);

  const percent = Math.round(foldingProgress * 100);

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value) / 100;
    setFoldingProgress(val);
  };

  const getStatusLabel = () => {
    if (percent === 0) return '完全展开平摊 (0%)';
    if (percent === 100) return '完全折叠闭合 (100%)';
    return `岛面折叠中 · ${percent}%`;
  };

  if (compact) {
    return (
      <div 
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className={`flex items-center gap-2 bg-[#13192B]/95 backdrop-blur-md px-2.5 py-1.5 rounded-xl border border-[#222E4D] text-xs shadow-xl select-none ${className}`}
      >
        {/* Play/Pause Toggle */}
        <button
          onClick={toggleFoldingPlay}
          title={isFoldingPlaying ? '暂停折叠动画' : '自动播放岛面折叠动画'}
          className={`p-1.5 rounded-lg flex items-center justify-center transition-all ${
            isFoldingPlaying
              ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white shadow-md shadow-[#8B5CF6]/30 animate-pulse'
              : 'bg-[#1C253D] text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#28375C]'
          }`}
        >
          {isFoldingPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
        </button>

        {/* Flat 0% button */}
        <button
          onClick={() => setFoldingProgress(0)}
          className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
            percent === 0 ? 'bg-[#38BDF8] text-[#0B0F19] font-bold' : 'text-[#94A3B8] hover:text-[#EFF5FF]'
          }`}
          title="完全展开为 2D 纸样"
        >
          0% 展开
        </button>

        {/* Range Slider */}
        <div 
          className="flex items-center gap-1.5 w-28 sm:w-36"
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <input
            type="range"
            min="0"
            max="100"
            value={percent}
            onChange={handleSliderChange}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="w-full h-1.5 bg-[#1C253D] rounded-lg appearance-none cursor-pointer accent-[#A855F7] focus:outline-none"
          />
        </div>

        {/* Fold 100% button */}
        <button
          onClick={() => setFoldingProgress(1)}
          className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
            percent === 100 ? 'bg-[#10B981] text-[#0B0F19] font-bold' : 'text-[#94A3B8] hover:text-[#EFF5FF]'
          }`}
          title="沿山/谷折线完全折合"
        >
          100% 折合
        </button>

        <span className="font-mono text-[11px] font-bold text-[#A855F7] min-w-[32px] text-right">
          {percent}%
        </span>

        {/* Mode Toggle in compact bar */}
        <button
          onClick={() => setFoldingMode(foldingMode === 'all' ? 'selected' : 'all')}
          className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
            foldingMode === 'selected'
              ? 'bg-[#2A1745] text-[#C084FC] border-[#58258A] font-bold'
              : 'text-[#94A3B8] border-[#222E4D] hover:text-[#EFF5FF]'
          }`}
          title={foldingMode === 'all' ? '当前：全部岛面联动折叠（点击切换为仅选中岛面）' : '当前：仅选中岛面折叠（点击切换为全岛面联动）'}
        >
          {foldingMode === 'all' ? '全岛联动' : `单岛 #${selectedIslandId ?? '1'}`}
        </button>
      </div>
    );
  }

  return (
    <div 
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={`bg-[#161D31] backdrop-blur-md p-3.5 rounded-xl border border-[#222E4D] text-xs text-[#EFF5FF] shadow-2xl space-y-2.5 select-none ${className}`}
    >
      {/* Top Header & Mode Toggles */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#A855F7] animate-ping" />
          <span className="font-bold text-[#EFF5FF] flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-[#C084FC]" />
            纸模动态折叠仿真
          </span>
          <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#1C253D] text-[#94A3B8] font-mono border border-[#28375C]">
            {getStatusLabel()}
          </span>
        </div>

        {/* Mode Selector */}
        <div className="flex items-center bg-[#111726] p-0.5 rounded-lg border border-[#222E4D]">
          <button
            onClick={() => setFoldingMode('all')}
            className={`px-2 py-0.5 rounded-md text-[10px] font-medium transition-colors ${
              foldingMode === 'all'
                ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow'
                : 'text-[#94A3B8] hover:text-[#EFF5FF]'
            }`}
          >
            全模型装配
          </button>
          <button
            onClick={() => setFoldingMode('selected')}
            className={`px-2 py-0.5 rounded-md text-[10px] font-medium transition-colors ${
              foldingMode === 'selected'
                ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white font-bold shadow'
                : 'text-[#94A3B8] hover:text-[#EFF5FF]'
            }`}
          >
            聚焦单岛 {selectedIslandId ? `#${selectedIslandId}` : ''}
          </button>
        </div>
      </div>

      {/* Main Slider Area */}
      <div className="flex items-center gap-3">
        {/* Play/Pause Button */}
        <button
          onClick={toggleFoldingPlay}
          className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 font-bold transition-all ${
            isFoldingPlaying
              ? 'bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] text-white shadow-lg shadow-[#8B5CF6]/30 animate-pulse'
              : 'bg-[#1C253D] text-[#EFF5FF] hover:bg-[#28375C] border border-[#28375C]'
          }`}
        >
          {isFoldingPlaying ? (
            <>
              <Pause className="w-3.5 h-3.5 fill-current" />
              <span>暂停</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>自动折叠</span>
            </>
          )}
        </button>

        {/* 0% Flat Anchor */}
        <button
          onClick={() => setFoldingProgress(0)}
          className={`px-2 py-1 rounded-lg text-[11px] font-mono transition-colors flex items-center gap-1 ${
            percent === 0
              ? 'bg-[#38BDF8]/20 text-[#38BDF8] border border-[#38BDF8]/40 font-bold'
              : 'text-[#94A3B8] hover:text-[#EFF5FF] bg-[#1C253D] border border-[#28375C]'
          }`}
          title="完全展开为 2D 平面"
        >
          <Layers className="w-3 h-3 text-[#38BDF8]" />
          <span>0% 平摊</span>
        </button>

        {/* Interactive Slider Track */}
        <div 
          className="flex-1 relative flex items-center"
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <input
            type="range"
            min="0"
            max="100"
            value={percent}
            onChange={handleSliderChange}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="w-full h-2 bg-[#111726] rounded-lg appearance-none cursor-pointer accent-[#A855F7] focus:outline-none border border-[#222E4D]"
          />
        </div>

        {/* 100% Folded Anchor */}
        <button
          onClick={() => setFoldingProgress(1)}
          className={`px-2 py-1 rounded-lg text-[11px] font-mono transition-colors flex items-center gap-1 ${
            percent === 100
              ? 'bg-[#10B981]/20 text-[#34D399] border border-[#10B981]/40 font-bold'
              : 'text-[#94A3B8] hover:text-[#EFF5FF] bg-[#1C253D] border border-[#28375C]'
          }`}
          title="完全折叠为 3D 模型"
        >
          <Box className="w-3 h-3 text-[#34D399]" />
          <span>100% 立体</span>
        </button>

        {/* Percentage Display */}
        <span className="font-mono text-sm font-bold text-[#A855F7] min-w-[42px] text-right">
          {percent}%
        </span>
      </div>

      {/* Footer Info & Fold Line Legend */}
      <div className="flex items-center justify-between text-[11px] text-[#94A3B8] pt-0.5 border-t border-[#222E4D]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-0.5 bg-[#A855F7] rounded-full inline-block" />
            <span className="text-[#C084FC] font-mono">山折线 (Mountain)</span>
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-0.5 bg-[#38BDF8] rounded-full inline-block" />
            <span className="text-[#38BDF8] font-mono">谷折线 (Valley)</span>
          </span>
        </div>

        {/* Speed controls */}
        <div className="flex items-center gap-1 text-[10px] font-mono">
          <span>速度:</span>
          {[0.5, 1.0, 2.0].map((s) => (
            <button
              key={s}
              onClick={() => setFoldingSpeed(s)}
              className={`px-1.5 py-0.5 rounded ${
                foldingSpeed === s
                  ? 'bg-[#2A1745] text-[#C084FC] border border-[#58258A] font-bold'
                  : 'text-[#94A3B8] hover:text-[#EFF5FF]'
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
