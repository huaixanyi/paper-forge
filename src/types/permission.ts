export type PermissionKey = 
  | 'ai_retexture'        // AI 智能重纹理 (ChatGPT / 3D Texture)
  | 'batch_export'         // 批量排版导出
  | 'pro_wasm_simplify'    // 高阶 WASM 减面优化
  | 'custom_watermark';    // 自定义纸样水印与页眉

export type UserRole = 'free' | 'pro' | 'enterprise';

export interface UserProfile {
  id: string;
  name: string;
  avatar?: string;
  role: UserRole;
  permissions: PermissionKey[];
  quota: {
    aiRetextureRemaining: number;
    aiRetextureTotal: number;
  };
}

export interface PluginManifest {
  id: string;
  name: string;
  shortName: string;
  version: string;
  author: string;
  description: string;
  iconName: string;
  category: 'ai' | 'geometry' | 'layout' | 'export';
  requiredPermission: PermissionKey;
  enabled: boolean;
  minAppVersion?: string;
}
