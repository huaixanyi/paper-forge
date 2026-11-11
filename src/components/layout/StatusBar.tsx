'use client';

import React from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { Activity, Layers, Maximize2, Cpu } from 'lucide-react';

export const StatusBar: React.FC = () => {
  const statusMessage = useEditorStore((s) => s.statusMessage);
  const selectedFaceId = useEditorStore((s) => s.selectedFaceId);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const isProcessing = useEditorStore((s) => s.isProcessing);
  const modelStats = useEditorStore((s) => s.modelStats);

  return (
    <footer className="h-[28px] bg-[#0A0E1A] border-t border-[#1C2640] px-3 flex items-center justify-between text-[11px] text-[#94A3B8] select-none z-20">
      {/* Left: Engine & Selection Status */}
      <div className="flex items-center space-x-3">
        <div className="flex items-center space-x-1.5">
          <span className={`w-2 h-2 rounded-full ${isProcessing ? 'bg-[#A855F7] animate-ping' : 'bg-[#10B981]'}`} />
          <span className="text-[#EFF5FF]">
            {isProcessing ? '算法运算中...' : statusMessage}
          </span>
        </div>
      </div>

      {/* Right: Technical Metadata */}
      <div className="flex items-center space-x-4 font-mono text-[10px]">
        <span>拓扑流形: <span className="text-[#34D399]">2-Manifold</span></span>
        <span className="text-[#28375C]">|</span>
        <span>尺寸: <span className="text-[#EFF5FF]">{modelStats.dimensions || '24.8 × 16.2 × 31.5 cm'}</span></span>
        <span className="text-[#28375C]">|</span>
        <span>纸张: <span className="text-[#C084FC]">A3 × 3 Sheets</span></span>
        <span className="text-[#28375C]">|</span>
        <span>WebAssembly 展开加速: <span className="text-[#38BDF8]">Active</span></span>
      </div>
    </footer>
  );
};
