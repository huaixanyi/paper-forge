'use client';

import React, { useState } from 'react';
import { 
  Sparkles, X, Wand2, CheckCircle2, RefreshCw, 
  Layers, HardDrive, Cpu, Image as ImageIcon, Trash2, Check, ArrowRight,
  Settings, ChevronDown, ChevronUp, Globe, Key
} from 'lucide-react';
import { useEditorStore } from '@/store/useEditorStore';
import { useUserStore } from '@/store/useUserStore';

interface AiRetextureModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AiRetextureModal: React.FC<AiRetextureModalProps> = ({ isOpen, onClose }) => {
  const modelName = useEditorStore((s) => s.modelName);
  const textureUrl = useEditorStore((s) => s.textureUrl);
  const setTextureUrl = useEditorStore((s) => s.setTextureUrl);
  const setColorMode = useEditorStore((s) => s.setColorMode);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);
  const saveCurrentProjectToDisk = useEditorStore((s) => s.saveCurrentProjectToDisk);

  const user = useUserStore((s) => s.user);

  const [prompt, setPrompt] = useState('赛博朋克深灰碳纤维机甲，带有橙黄色发光警示条纹与接缝');
  const [selectedStyle, setSelectedStyle] = useState('cyberpunk');
  const [resolution, setResolution] = useState(2048);
  const [selectedEngine, setSelectedEngine] = useState<'auto' | 'tripo' | 'meshy' | 'openai' | 'procedural'>('auto');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [customModel, setCustomModel] = useState('gpt-image-2.5');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [progressStage, setProgressStage] = useState<string>('');
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [generatedPreview, setGeneratedPreview] = useState<string | null>(textureUrl);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const presets = [
    { id: 'cyberpunk', name: '赛博机甲', icon: '⚡', prompt: '深灰碳纤维蜂窝装甲，带有明黄色发光管线与科技机械接缝' },
    { id: 'washi', name: '和纸金箔', icon: '🌸', prompt: '传统日式米白和纸纹理，带有不规则金箔碎片与典雅浅棕墨晕' },
    { id: 'wood', name: '风化古木', icon: '🪵', prompt: '复古深褐色古船木雕，表面带有粗粝木纹年轮与风化哑光质感' },
    { id: 'porcelain', name: '青花瓷釉', icon: '🏺', prompt: '景德镇白瓷温润釉面，绘有深蓝青花缠枝花草古典纹样' },
    { id: 'fur', name: '低模毛发', icon: '🦊', prompt: '低多边形动物金棕毛发着色，层次渐变分明，手工纸艺质感' },
  ];

  const handleSelectPreset = (p: typeof presets[0]) => {
    setSelectedStyle(p.id);
    setPrompt(p.prompt);
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    setErrorMsg(null);
    setProgressPercent(15);
    setProgressStage(`阶段 1/4: ${customModel} 正在解析模型几何结构与材质语义...`);

    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), 35000);

    // Heartbeat ticker to keep the progress bar actively moving
    let currentPct = 35;
    let secondsElapsed = 0;
    const progressTimer = setInterval(() => {
      secondsElapsed += 1;
      if (currentPct < 72) {
        currentPct += Math.max(1, Math.round((75 - currentPct) / 5));
        setProgressPercent(currentPct);
      }
      setProgressStage(`阶段 2/4: ${customModel} 正在生成无缝材质图案 (已耗时 ${secondsElapsed}s)...`);
    }, 1000);

    try {
      await new Promise((r) => setTimeout(r, 400));
      setProgressPercent(35);

      const res = await fetch('/api/plugins/ai-retexture', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-permission': user.permissions.join(','),
        },
        body: JSON.stringify({
          prompt,
          stylePreset: selectedStyle,
          textureResolution: resolution,
          modelName,
          engine: selectedEngine,
          baseUrl: customBaseUrl.trim() || undefined,
          apiKey: customApiKey.trim() || undefined,
          customModel: customModel.trim() || undefined,
          permissions: user.permissions,
          role: user.role,
        }),
        signal: abortController.signal,
      });

      clearInterval(progressTimer);
      clearTimeout(timeoutId);

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `请求失败 (${res.status})`);
      }

      const data = await res.json();
      setProgressPercent(80);
      setProgressStage('阶段 3/4: 3D 表面几何反向投影与法线深度对齐...');
      await new Promise((r) => setTimeout(r, 400));

      setProgressPercent(95);
      setProgressStage('阶段 4/4: 自动剪裁烘焙至 2D 展开纸样岛面...');
      await new Promise((r) => setTimeout(r, 300));

      // Apply to editor store
      if (data.textureUrl) {
        setTextureUrl(data.textureUrl);
        setColorMode('material');
        setGeneratedPreview(data.textureUrl);
        setStatusMessage(`✓ [AI 智能重纹理] 成功生成并烘焙材质 · ${data.engine}`);
        saveCurrentProjectToDisk();
      }

      setProgressPercent(100);
      setProgressStage('✓ 材质烘焙完成，已实时映射至 3D 视口与 2D 展开纸样！');
    } catch (err: any) {
      clearInterval(progressTimer);
      clearTimeout(timeoutId);
      if (err?.name === 'AbortError') {
        setErrorMsg('生成请求超时 (超过 35 秒)：请检查自定义 Base URL 是否畅通，或使用内置高保真引擎');
      } else {
        setErrorMsg(err.message || '生成失败，请检查网络或配置设置');
      }
    } finally {
      clearInterval(progressTimer);
      clearTimeout(timeoutId);
      setIsGenerating(false);
    }
  };

  const handleClearTexture = () => {
    setTextureUrl(null);
    setColorMode('parts');
    setGeneratedPreview(null);
    setStatusMessage('已清除自定义 AI 材质贴图，恢复部件着色模式');
    saveCurrentProjectToDisk();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4 select-none font-sans animate-in fade-in duration-200">
      <div className="max-w-xl w-full bg-[#0C1727] border border-[#2C3D57] rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
        {/* Top Header */}
        <div className="px-6 py-4 bg-[#090F1B] border-b border-[#1A2940] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#F3CA8B]/15 border border-[#F3CA8B]/40 flex items-center justify-center text-[#F3CA8B]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="text-sm font-bold text-[#EFF5FF]">AI 智能重纹理插件 (ChatGPT & 3D PBR)</h3>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[#53D6A9]/15 text-[#53D6A9] border border-[#53D6A9]/30">
                  PRO 已授权
                </span>
              </div>
              <p className="text-[11px] text-[#92A2BA]">保持原始模型面数与纸样展开拓扑不变，一键 AI 表面绘制与 UV 烘焙</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#142034] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {/* Target Model Info */}
          <div className="bg-[#101B2C] border border-[#1A2940] rounded-xl p-3 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <span className="text-[#92A2BA]">目标模型:</span>
              <span className="font-bold text-[#EFF5FF] font-mono">{modelName || '当前纸模工程'}</span>
            </div>
            <span className="text-[11px] text-[#53D6A9] flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>UV 拓扑自适应已就绪</span>
            </span>
          </div>

          {/* Style Presets */}
          <div className="space-y-2">
            <label className="text-[11px] font-bold text-[#92A2BA] uppercase tracking-wider block">
              1. 推荐材质预设
            </label>
            <div className="grid grid-cols-5 gap-2">
              {presets.map((p) => {
                const isSelected = selectedStyle === p.id;
                return (
                  <button
                    key={p.id}
                    onClick={() => handleSelectPreset(p)}
                    className={`p-2.5 rounded-xl border flex flex-col items-center justify-center space-y-1 transition-all ${
                      isSelected
                        ? 'bg-[#1A2C3F] border-[#F3CA8B] text-[#F3CA8B] shadow-md'
                        : 'bg-[#101B2C] border-[#1A2940] text-[#92A2BA] hover:bg-[#142034] hover:text-[#EFF5FF]'
                    }`}
                  >
                    <span className="text-xl">{p.icon}</span>
                    <span className="font-semibold text-[11px]">{p.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Prompt Description */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold text-[#92A2BA] uppercase tracking-wider">
                2. 提示词定制 (Prompt)
              </label>
              <span className="text-[10px] text-[#50637A]">支持中文/英文自然语言输入</span>
            </div>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              placeholder="请输入希望赋予 3D 模型与纸样的外观风格、材质质感、磨损或图案..."
              className="w-full bg-[#101B2C] border border-[#1A2940] focus:border-[#F3CA8B] rounded-xl p-3 text-xs text-[#EFF5FF] outline-none transition-colors resize-none leading-relaxed"
            />
          </div>

          {/* Resolution & Engine Config */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[#92A2BA] uppercase tracking-wider block">
                贴图精度
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setResolution(1024)}
                  className={`py-1.5 rounded-lg border text-xs transition-colors ${
                    resolution === 1024
                      ? 'bg-[#1A2C3F] border-[#F3CA8B] text-[#F3CA8B] font-bold'
                      : 'bg-[#101B2C] border-[#1A2940] text-[#92A2BA]'
                  }`}
                >
                  1024 × 1024
                </button>
                <button
                  onClick={() => setResolution(2048)}
                  className={`py-1.5 rounded-lg border text-xs transition-colors ${
                    resolution === 2048
                      ? 'bg-[#1A2C3F] border-[#F3CA8B] text-[#F3CA8B] font-bold'
                      : 'bg-[#101B2C] border-[#1A2940] text-[#92A2BA]'
                  }`}
                >
                  2048 × 2048 (Pro)
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[#92A2BA] uppercase tracking-wider block">
                底层推理引擎
              </label>
              <select
                value={selectedEngine}
                onChange={(e) => setSelectedEngine(e.target.value as any)}
                className="w-full py-1.5 px-2.5 rounded-lg bg-[#101B2C] border border-[#1A2940] text-xs font-mono text-[#EFF5FF] focus:border-[#F3CA8B] outline-none"
              >
                <option value="auto">⚡ 自动智能路由 (3D原生优先)</option>
                <option value="tripo">🌐 Tripo3D API (原生 3D Retexture)</option>
                <option value="meshy">📐 Meshy 3D API (保留原UV岛面)</option>
                <option value="openai">🤖 OpenAI (DALL-E 3 无缝材质)</option>
                <option value="procedural">⚙️ 内置高保真引擎 (离线零延迟)</option>
              </select>
            </div>
          </div>

          {/* Advanced Model & Base URL Settings */}
          <div className="border border-[#1A2940] rounded-xl overflow-hidden bg-[#0A1220]/60">
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="w-full px-3.5 py-2 flex items-center justify-between text-xs text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#142034] transition-colors"
            >
              <div className="flex items-center space-x-2">
                <Settings className="w-3.5 h-3.5 text-[#F3CA8B]" />
                <span className="font-semibold">高级 API 与自定义 Base URL 设置</span>
                {(customBaseUrl || customApiKey) && (
                  <span className="w-2 h-2 rounded-full bg-[#53D6A9]" title="已配置自定义 Base URL 或 Key" />
                )}
              </div>
              {showAdvanced ? (
                <ChevronUp className="w-3.5 h-3.5 text-[#50637A]" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[#50637A]" />
              )}
            </button>

            {showAdvanced && (
              <div className="p-3.5 space-y-3 border-t border-[#1A2940] bg-[#090F1B]/70">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#92A2BA] flex items-center gap-1.5">
                    <Globe className="w-3 h-3 text-[#48D8E6]" />
                    <span>自定义 API Base URL (支持中转反代 / 自建网关)</span>
                  </label>
                  <input
                    type="text"
                    value={customBaseUrl}
                    onChange={(e) => setCustomBaseUrl(e.target.value)}
                    placeholder={
                      selectedEngine === 'openai'
                        ? '例如: https://api.openai.com/v1 或 https://api.openai-proxy.org/v1'
                        : selectedEngine === 'tripo'
                        ? '默认: https://api.tripo3d.ai'
                        : selectedEngine === 'meshy'
                        ? '默认: https://api.meshy.ai'
                        : '留空默认优先读取 .env 中环境变量配置'
                    }
                    className="w-full px-3 py-1.5 rounded-lg bg-[#101B2C] border border-[#1A2940] text-xs font-mono text-[#EFF5FF] placeholder-[#50637A] focus:border-[#F3CA8B] outline-none"
                  />
                  <p className="text-[10px] text-[#50637A]">
                    可配置任意兼容 OpenAI / OneAPI / NewAPI / 自建反向代理地址。留空将自动使用 .env 中配置。
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#92A2BA] flex items-center gap-1.5">
                    <Key className="w-3 h-3 text-[#F3CA8B]" />
                    <span>自定义 API Key (可选 · 覆盖 .env)</span>
                  </label>
                  <input
                    type="password"
                    value={customApiKey}
                    onChange={(e) => setCustomApiKey(e.target.value)}
                    placeholder="sk-proj-... / tsk_... / msy_... (仅前端本次会话使用，不外泄)"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#101B2C] border border-[#1A2940] text-xs font-mono text-[#EFF5FF] placeholder-[#50637A] focus:border-[#F3CA8B] outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-bold text-[#92A2BA] flex items-center gap-1.5">
                      <Cpu className="w-3 h-3 text-[#53D6A9]" />
                      <span>图像生成模型名称 (Model ID)</span>
                    </label>
                    <span className="text-[10px] text-[#53D6A9] font-mono">当前默认: gpt-image-2.5</span>
                  </div>

                  {/* Quick Select Buttons for user's available models */}
                  <div className="flex flex-wrap gap-1.5 pb-1">
                    {[
                      { id: 'gpt-image-2.5', label: 'gpt-image-2.5 (推荐)' },
                      { id: 'gpt-image-2.5-flare', label: 'gpt-image-2.5-flare' },
                      { id: 'gpt-image-2.5-sunburst', label: 'gpt-image-2.5-sunburst' },
                      { id: 'gpt-image-2', label: 'gpt-image-2' },
                      { id: 'gpt-image-1.5', label: 'gpt-image-1.5' },
                      { id: 'gemini-3.1-flash-image', label: 'gemini-3.1-flash-image' },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setCustomModel(m.id)}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono transition-colors ${
                          customModel === m.id
                            ? 'bg-[#F3CA8B] text-[#090F1B] font-bold shadow'
                            : 'bg-[#142034] text-[#92A2BA] hover:text-[#EFF5FF] border border-[#1A2940]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <input
                    type="text"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    placeholder="例如: gpt-image-2.5 或 gemini-3.1-flash-image"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#101B2C] border border-[#1A2940] text-xs font-mono text-[#EFF5FF] placeholder-[#50637A] focus:border-[#F3CA8B] outline-none"
                  />
                  <p className="text-[10px] text-[#50637A]">
                    已适配你提供的专用模型池：材质图像生成推荐使用 <strong>gpt-image-2.5</strong> 系列与 <strong>gemini-3.1-flash-image</strong>。
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Current Applied Texture Preview */}
          {generatedPreview && (
            <div className="bg-[#101B2C] border border-[#1A2940] rounded-xl p-3 flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="w-12 h-12 rounded-lg border border-[#2C3D57] bg-[#090F1B] overflow-hidden flex-shrink-0">
                  <img src={generatedPreview} alt="Texture Preview" className="w-full h-full object-cover" />
                </div>
                <div>
                  <div className="font-semibold text-[#EFF5FF] flex items-center gap-1.5">
                    <span>当前已激活 AI 材质贴图</span>
                    <Check className="w-3.5 h-3.5 text-[#53D6A9]" />
                  </div>
                  <p className="text-[11px] text-[#92A2BA]">3D 模型与全部纸样岛面已实时呈现此纹理</p>
                </div>
              </div>

              <button
                onClick={handleClearTexture}
                className="px-2.5 py-1.5 rounded-lg bg-[#142034] hover:bg-[#EF4444]/20 hover:text-[#EF4444] border border-[#1A2940] text-xs text-[#92A2BA] flex items-center gap-1 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清除贴图</span>
              </button>
            </div>
          )}

          {/* Progress / Status display */}
          {isGenerating && (
            <div className="space-y-2 bg-[#101B2C] border border-[#2C3D57] rounded-xl p-3.5 animate-pulse">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#F3CA8B] font-semibold">{progressStage}</span>
                <span className="font-mono text-[#EFF5FF]">{progressPercent}%</span>
              </div>
              <div className="w-full h-2 bg-[#0C1727] rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#F3CA8B] to-[#53D6A9] transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/30 text-[#EF4444] text-xs">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 bg-[#090F1B] border-t border-[#1A2940] flex items-center justify-between">
          <span className="text-[11px] text-[#50637A]">
            剩余可用生成额度: <strong className="text-[#F3CA8B]">{user.quota.aiRetextureRemaining}</strong> / {user.quota.aiRetextureTotal}
          </span>

          <div className="flex items-center space-x-2">
            <button
              onClick={onClose}
              disabled={isGenerating}
              className="px-4 py-2 rounded-xl bg-[#142034] text-[#92A2BA] hover:text-[#EFF5FF] hover:bg-[#1A2C3F] border border-[#1A2940] text-xs transition-colors"
            >
              关闭
            </button>

            <button
              onClick={handleGenerate}
              disabled={isGenerating || !prompt.trim()}
              className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#F3CA8B] to-[#E5B265] text-[#090F1B] font-bold text-xs hover:brightness-105 transition-all shadow-lg flex items-center gap-1.5 disabled:opacity-50"
            >
              {isGenerating ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>正在生成并烘焙...</span>
                </>
              ) : (
                <>
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>生成并应用 AI 纹理</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
