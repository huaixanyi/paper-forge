import { PluginManifest } from '@/types/permission';

export const AI_RETEXTURE_MANIFEST: PluginManifest = {
  id: 'ai-retexture',
  name: 'AI 智能重纹理插件 (ChatGPT & 3D PBR)',
  shortName: 'AI 重纹理',
  version: '1.2.0',
  author: 'PAPERFORGE Labs',
  description: '基于 ChatGPT (GPT-4o / DALL-E 3) 与 3D 表面几何反投影算法，一键为 3D 白模生成高质量纹理，并自动烘焙剪裁至 2D 纸样岛面。',
  iconName: 'Sparkles',
  category: 'ai',
  requiredPermission: 'ai_retexture',
  enabled: true,
  minAppVersion: '1.0.0',
};
