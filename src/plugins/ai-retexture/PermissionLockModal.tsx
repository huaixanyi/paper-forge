'use client';

import React from 'react';
import { Lock, Sparkles, CheckCircle2, X, ShieldAlert, ArrowRight, Zap } from 'lucide-react';
import { useUserStore } from '@/store/useUserStore';

interface PermissionLockModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUnlocked?: () => void;
}

export const PermissionLockModal: React.FC<PermissionLockModalProps> = ({
  isOpen,
  onClose,
  onUnlocked,
}) => {
  const grantPermission = useUserStore((s) => s.grantPermission);
  const setRole = useUserStore((s) => s.setRole);

  if (!isOpen) return null;

  const handleQuickUnlock = () => {
    grantPermission('ai_retexture');
    setRole('pro');
    if (onUnlocked) onUnlocked();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4 select-none font-sans animate-in fade-in duration-200">
      <div className="max-w-md w-full bg-[#0C1727] border border-[#2C3D57] rounded-2xl overflow-hidden shadow-2xl relative">
        {/* Glow Header Accent */}
        <div className="h-1.5 bg-gradient-to-r from-[#F3CA8B] via-[#EF4444] to-[#48D8E6]" />

        {/* Close Button */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-1 rounded-lg text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#142034] transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="p-6 space-y-5 text-center">
          {/* Lock Icon with Pulse Ring */}
          <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
            <div className="w-16 h-16 rounded-2xl bg-[#1A2C3F] border border-[#2C3D57] flex items-center justify-center text-[#F3CA8B] shadow-inner">
              <Lock className="w-8 h-8" />
            </div>
            <div className="absolute -top-1 -right-1 w-6 h-6 rounded-full bg-[#EF4444] text-white flex items-center justify-center text-[10px] font-bold shadow">
              PRO
            </div>
          </div>

          <div>
            <h3 className="text-lg font-extrabold text-[#EFF5FF] flex items-center justify-center gap-1.5">
              <span>功能权限未解锁</span>
            </h3>
            <p className="text-xs text-[#92A2BA] mt-1.5 leading-relaxed">
              <strong className="text-[#F3CA8B]">「AI 智能重纹理插件 (ChatGPT & 3D PBR)」</strong> 属于 Pro 创作者高级权限功能。
            </p>
          </div>

          {/* Feature highlights */}
          <div className="bg-[#101B2C] border border-[#1A2940] rounded-xl p-3.5 text-left space-y-2 text-xs">
            <div className="text-[11px] font-bold text-[#50637A] uppercase tracking-wider mb-1">
              开通后您将获得：
            </div>
            <div className="flex items-start gap-2 text-[#EFF5FF]">
              <Sparkles className="w-3.5 h-3.5 text-[#F3CA8B] flex-shrink-0 mt-0.5" />
              <span>基于 ChatGPT (DALL-E 3) 一键由文本描述重绘 3D 材质</span>
            </div>
            <div className="flex items-start gap-2 text-[#EFF5FF]">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#53D6A9] flex-shrink-0 mt-0.5" />
              <span>3D 表面几何反向投影，自动将纹理精确裁剪并烘焙入 2D 纸样岛面</span>
            </div>
            <div className="flex items-start gap-2 text-[#EFF5FF]">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#53D6A9] flex-shrink-0 mt-0.5" />
              <span>支持和纸、赛博机甲、古木雕、青花瓷等多套工业级材质预设</span>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pt-2 space-y-2">
            <button
              onClick={handleQuickUnlock}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#F3CA8B] to-[#E5B265] text-[#090F1B] font-bold text-xs hover:brightness-105 transition-all shadow-lg flex items-center justify-center gap-2 group"
            >
              <Zap className="w-4 h-4 fill-current text-[#090F1B]" />
              <span>一键获取 Pro 权限并解锁 (即刻体验)</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>

            <button
              onClick={onClose}
              className="w-full py-2 rounded-xl text-xs text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#142034] transition-colors"
            >
              暂不开通，返回工作区
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
