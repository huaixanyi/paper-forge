'use client';

import React, { Suspense, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { FoldingMesh } from '@/components/3d/FoldingMesh';
import { useEditorStore } from '@/store/useEditorStore';
import { RotateCcw } from 'lucide-react';

export const IslandFolding3DView: React.FC = () => {
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const foldingProgress = useEditorStore((s) => s.foldingProgress);
  const selectedIslandId = useEditorStore((s) => s.selectedIslandId);
  const percent = Math.round(foldingProgress * 100);

  const handleResetCamera = () => {
    if (controlsRef.current) {
      controlsRef.current.reset();
    }
  };

  return (
    <div className="relative w-full h-full bg-[#0B0F19] overflow-hidden select-none">
      {/* Viewport Status Pill */}
      <div className="absolute top-16 left-3 z-10 flex items-center gap-2 bg-[#0D111F]/90 backdrop-blur-md px-3 py-1.5 rounded-xl border border-[#1C2640] text-xs shadow-lg">
        <span className="w-2 h-2 rounded-full bg-[#A855F7] animate-pulse" />
        <span className="font-bold text-[#EFF5FF]">岛面 3D 动力学折叠视口</span>
        <span className="text-[10px] text-[#38BDF8] font-mono px-1.5 py-0.5 rounded bg-[#161D31] border border-[#222E4D]">
          {percent}% {percent === 100 ? '完全折合' : percent === 0 ? '完全展开' : '折叠中'}
        </span>
        {selectedIslandId !== null && (
          <span className="text-[10px] text-[#C084FC] font-mono">
            选中岛面 #{selectedIslandId}
          </span>
        )}
      </div>

      {/* Reset Camera button */}
      <div className="absolute top-16 right-3 z-10">
        <button
          onClick={handleResetCamera}
          title="重置 3D 观察视角"
          className="px-2.5 py-1.5 rounded-xl bg-[#0D111F]/90 backdrop-blur-md border border-[#1C2640] text-[#94A3B8] hover:text-[#EFF5FF] hover:bg-[#161D31] flex items-center gap-1 text-[11px] transition-colors shadow-lg cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#A855F7]" />
          <span>视角复位</span>
        </button>
      </div>

      {/* R3F Canvas for Island 3D Kinematics Folding */}
      <Canvas
        camera={{ position: [2.5, 2.0, 3.2], fov: 42 }}
        className="w-full h-full cursor-grab active:cursor-grabbing"
        gl={{ antialias: true, alpha: true }}
      >
        <ambientLight intensity={0.7} />
        <directionalLight position={[5, 8, 5]} intensity={1.2} castShadow />
        <directionalLight position={[-5, 3, -4]} intensity={0.5} />
        <pointLight position={[0, -2, 2]} intensity={0.3} color="#8B5CF6" />

        <Suspense fallback={null}>
          <FoldingMesh />
          <gridHelper
            args={[8, 16, '#28375C', '#161D31']}
            position={[0, -0.61, 0]}
          />
        </Suspense>

        <OrbitControls
          ref={controlsRef}
          makeDefault
          enableDamping
          dampingFactor={0.05}
          minDistance={1.0}
          maxDistance={8}
        />
      </Canvas>

      {/* Bottom User Guidance Bar */}
      <div className="absolute bottom-3 left-3 z-10 bg-[#101B2C]/85 backdrop-blur-sm px-3 py-1.5 rounded-lg border border-[#1A2940] text-[11px] text-[#92A2BA] hidden md:flex items-center gap-2 shadow-lg">
        <span className="text-[#F59E0B] font-bold">◈</span>
        <span>鼠标左键旋转 · 右键平移 · 滚轮缩放查看各岛面立体折叠 · 点击上方「0% 展开」即刻切回 2D 纸样蓝图</span>
      </div>
    </div>
  );
};
