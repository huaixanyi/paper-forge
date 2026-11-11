import { PluginManifest, PermissionKey } from '@/types/permission';
import { AI_RETEXTURE_MANIFEST } from './ai-retexture/manifest';

export const REGISTERED_PLUGINS: PluginManifest[] = [
  AI_RETEXTURE_MANIFEST,
];

export function getPluginManifest(id: string): PluginManifest | undefined {
  return REGISTERED_PLUGINS.find((p) => p.id === id);
}

export function isPluginPermissionGranted(
  manifest: PluginManifest,
  userPermissions: PermissionKey[]
): boolean {
  if (!manifest.requiredPermission) return true;
  return userPermissions.includes(manifest.requiredPermission);
}
