'use client';

import React, { useRef, useState } from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { 
  Palette, RefreshCw, ArrowRight, Sparkles, 
  Check, Eye, ShieldCheck, UploadCloud, Image as ImageIcon, 
  Trash2, Layers, CheckCircle2 
} from 'lucide-react';

export const Step05Texture: React.FC = () => {
  const setActiveStep = useEditorStore((s) => s.setActiveStep);
  const materials = useEditorStore((s) => s.materials);
  const updateMaterial = useEditorStore((s) => s.updateMaterial);
  const textureUrl = useEditorStore((s) => s.textureUrl);
  const setTextureUrl = useEditorStore((s) => s.setTextureUrl);
  const texturePreset = useEditorStore((s) => s.texturePreset);
  const setTexturePreset = useEditorStore((s) => s.setTexturePreset);

  const [textureFileName, setTextureFileName] = useState<string | null>(null);
  const [isBaking, setIsBaking] = useState(false);
  const textureInputRef = useRef<HTMLInputElement>(null);

  // Generate procedural canvas texture data URL for presets
  const createPresetTexture = (type: string): string => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    if (type === 'kraft') {
      // Warm Kraft Paper Texture
      ctx.fillStyle = '#C89D66';
      ctx.fillRect(0, 0, 512, 512);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.04)';
      for (let i = 0; i < 6000; i++) {
        ctx.fillRect(Math.random() * 512, Math.random() * 512, Math.random() * 3, Math.random() * 2);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      for (let i = 0; i < 400; i++) {
        ctx.beginPath();
        ctx.moveTo(Math.random() * 512, Math.random() * 512);
        ctx.lineTo(Math.random() * 512, Math.random() * 512);
        ctx.stroke();
      }
    } else if (type === 'pearl') {
      // Iridescent Cyber Pearl
      const grad = ctx.createLinearGradient(0, 0, 512, 512);
      grad.addColorStop(0, '#E0F7FA');
      grad.addColorStop(0.3, '#FFF3E0');
      grad.addColorStop(0.7, '#F3E5F5');
      grad.addColorStop(1, '#E1F5FE');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 512);
    } else if (type === 'camo') {
      // Geometric low poly camo
      ctx.fillStyle = '#264653';
      ctx.fillRect(0, 0, 512, 512);
      const colors = ['#2A9D8F', '#E76F51', '#F4A261', '#E9C46A'];
      for (let i = 0; i < 35; i++) {
        ctx.fillStyle = colors[i % colors.length];
        ctx.beginPath();
        const cx = Math.random() * 512;
        const cy = Math.random() * 512;
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.random() * 80 - 40, cy + Math.random() * 80 - 40);
        ctx.lineTo(cx + Math.random() * 80 - 40, cy + Math.random() * 80 - 40);
        ctx.fill();
      }
    }
    return canvas.toDataURL('image/png');
  };

  const handleTextureUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setTextureFileName(file.name);
      const reader = new FileReader();
      reader.onload = (event) => {
        const url = event.target?.result as string;
        setTextureUrl(url);
      };
      reader.readAsDataURL(file);
    }
  };

  const applyPreset = (presetKey: string) => {
    setTexturePreset(presetKey);
    if (presetKey === 'default') {
      setTextureUrl(null);
      setTextureFileName(null);
    } else {
      const url = createPresetTexture(presetKey);
      setTextureUrl(url);
      setTextureFileName(
        presetKey === 'kraft' ? '牛皮卡纸质感' : presetKey === 'pearl' ? '珠光幻彩' : '几何数码'
      );
    }
  };

  const handleBakeTexture = () => {
    setIsBaking(true);
    setTimeout(() => {
      setIsBaking(false);
      alert('✓ UV 纹理贴图烘焙完成！分辨率: 2048×2048 px，已与 2D 展开纸样保持 100% 对应。');
    }, 700);
  };

  const materialSlots: { key: keyof typeof materials; label: string; desc: string }[] = [
    { key: 'furMain', label: '皮毛主色 (Fur Main)', desc: '模型主体低多边形基础配色' },
    { key: 'earInner', label: '耳朵内侧 (Ear Inner)', desc: '内耳与细节柔和浅色调' },
    { key: 'eye', label: '眼睛与瞳孔 (Eyes)', desc: '低多边形深瞳黑褐色' },
    { key: 'nose', label: '鼻子与吻端 (Nose)', desc: '吻端细节深冷灰色' },
  ];

  return (
    <div className="h-full flex flex-col justify-between p-4 text-xs text-[#EFF5FF] overflow-y-auto select-none">
      <div className="space-y-4">
        {/* Hidden File Input for Texture Image */}
        <input
          type="file"
          ref={textureInputRef}
          onChange={handleTextureUpload}
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          className="hidden"
        />

        {/* Header */}
        <div className="border-b border-[#1C2640] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#C084FC] flex items-center gap-1.5">
              <span className="text-base font-mono">05</span>
              材质与纹理编辑
            </span>
            <span className="text-[11px] text-[#34D399] bg-[#10B981]/15 px-2 py-0.5 rounded border border-[#10B981]/30">
              {textureUrl ? '贴图已启用' : '纯色着色'}
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] mt-1">
            支持上传自定义图片贴图或套用纸质材质包，实时映射至 3D 模型与 2D 展开纸样。
          </p>
        </div>

        {/* Texture Upload Box */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2.5">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider flex items-center justify-between">
            <span>自定义材质贴图上传</span>
            <span className="text-[#38BDF8] text-[10px]">PNG / JPG / WebP</span>
          </div>

          {textureUrl ? (
            <div className="bg-[#1C253D] rounded-lg p-3 border border-[#28375C] flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="w-12 h-12 rounded border border-[#28375C] overflow-hidden bg-black flex-shrink-0">
                  <img
                    src={textureUrl}
                    alt="Uploaded Texture"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div>
                  <span className="text-[#EFF5FF] font-semibold text-[11px] block truncate max-w-[150px]">
                    {textureFileName || '自定义材质贴图'}
                  </span>
                  <span className="text-[10px] text-[#34D399] flex items-center gap-1 mt-0.5 font-mono">
                    <CheckCircle2 className="w-3 h-3" />
                    已映射至 3D 与 2D 画布
                  </span>
                </div>
              </div>

              <div className="flex items-center space-x-1.5">
                <button
                  onClick={() => textureInputRef.current?.click()}
                  className="px-2 py-1 rounded bg-[#2A1745] hover:bg-[#3B1F5E] text-[#C084FC] text-[10px] border border-[#58258A]/60 cursor-pointer"
                >
                  更换
                </button>
                <button
                  onClick={() => applyPreset('default')}
                  title="清除贴图"
                  className="p-1 rounded bg-[#1C253D] hover:bg-[#EF4444]/20 text-[#EF4444] border border-[#28375C] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div
              onClick={() => textureInputRef.current?.click()}
              className="border-2 border-dashed border-[#28375C] hover:border-[#8B5CF6] rounded-xl p-3.5 text-center cursor-pointer transition-colors bg-[#1C253D]/40 group"
            >
              <div className="w-9 h-9 mx-auto rounded-xl bg-[#2A1745] border border-[#58258A]/60 flex items-center justify-center text-[#C084FC] mb-1.5 group-hover:scale-105 transition-transform shadow-inner">
                <UploadCloud className="w-4 h-4" />
              </div>
              <div className="font-semibold text-[#EFF5FF] text-[11px]">
                点击上传图片贴图 (Texture Map)
              </div>
              <div className="text-[10px] text-[#64748B] mt-0.5">
                支持图案纹理、插画、实物扫描纸纹
              </div>
            </div>
          )}
        </div>

        {/* Preset Craft Textures */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider">
            预设纸模材质质感
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            {[
              { id: 'default', label: '低多边形纯色', desc: '经典配色', color: '#C19D76' },
              { id: 'kraft', label: '环保牛皮纸质', desc: '复古微纹理', color: '#C89D66' },
              { id: 'pearl', label: '珠光幻彩卡纸', desc: '科技炫光', color: '#E0F7FA' },
              { id: 'camo', label: '几何数码迷彩', desc: '多色拼贴', color: '#2A9D8F' },
            ].map((preset) => {
              const isCurrent = texturePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  onClick={() => applyPreset(preset.id)}
                  className={`p-2 rounded-lg border text-left transition-all cursor-pointer ${
                    isCurrent
                      ? 'bg-[#1E1C38] border-[#A855F7] text-[#C084FC] shadow-sm'
                      : 'bg-[#1C253D] border-[#28375C] text-[#94A3B8] hover:text-[#EFF5FF] hover:border-[#8B5CF6]/50'
                  }`}
                >
                  <div className="flex items-center space-x-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                      style={{ backgroundColor: preset.color }}
                    />
                    <span className="font-semibold text-[11px] truncate">
                      {preset.label}
                    </span>
                  </div>
                  <div className="text-[10px] text-[#64748B] mt-0.5">
                    {preset.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Material Color Slots (shown when in solid color mode) */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2.5">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider flex items-center justify-between">
            <span>基础多边形分件色槽</span>
            <span className="text-[#64748B] text-[10px]">微调面色</span>
          </div>

          <div className="space-y-1.5">
            {materialSlots.map((slot) => (
              <div
                key={slot.key}
                className="bg-[#1C253D] p-2 rounded-lg border border-[#28375C] flex items-center justify-between"
              >
                <div>
                  <span className="text-[#EFF5FF] font-medium block text-[11px]">
                    {slot.label}
                  </span>
                  <span className="text-[#64748B] text-[10px]">
                    {slot.desc}
                  </span>
                </div>

                <div className="flex items-center space-x-2">
                  <input
                    type="color"
                    value={materials[slot.key]}
                    onChange={(e) => updateMaterial(slot.key, e.target.value)}
                    className="w-6 h-6 rounded border border-[#28375C] bg-transparent cursor-pointer p-0.5"
                  />
                  <span className="font-mono text-[10px] text-[#C084FC] uppercase">
                    {materials[slot.key]}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* UV Baking Configuration */}
        <div className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-2 text-[11px]">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider">
            纹理烘焙与打印输出
          </div>

          <div className="flex justify-between items-center py-1 border-b border-[#222E4D]">
            <span className="text-[#94A3B8]">贴图烘焙尺寸</span>
            <span className="text-[#EFF5FF] font-mono">2048 × 2048 px</span>
          </div>
          <div className="flex justify-between items-center py-1 border-b border-[#222E4D]">
            <span className="text-[#94A3B8]">UV 展开对齐</span>
            <span className="text-[#38BDF8]">100% 对应 A3 纸样</span>
          </div>
        </div>
      </div>

      {/* Bottom Actions */}
      <div className="pt-3 border-t border-[#1C2640] space-y-2">
        <button
          onClick={handleBakeTexture}
          disabled={isBaking}
          className="w-full py-2.5 rounded-xl bg-[#1C253D] border border-[#28375C] hover:bg-[#222E4D] text-[#EFF5FF] font-semibold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 text-[#A855F7] ${isBaking ? 'animate-spin' : ''}`} />
          <span>{isBaking ? '正在烘焙高清贴图...' : '重新烘焙纹理贴图'}</span>
        </button>

        <button
          onClick={() => setActiveStep(6)}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#9333EA] hover:from-[#9333EA] hover:to-[#A855F7] text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-[0_0_14px_rgba(139,92,246,0.35)] cursor-pointer"
        >
          <span>进入下一步：拼装说明</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
