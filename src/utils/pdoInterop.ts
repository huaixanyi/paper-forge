import { PdoImportedProjectPayload } from '@/types/model';
import { useEditorStore } from '@/store/useEditorStore';

/**
 * Uploads an official Pepakura Designer (.pdo) binary file to `/api/papercraft/pdo/import`
 * and returns PaperForge's restored 3D polygon mesh, 2D part layout, flaps, and textures.
 */
export async function importPdoFile(file: File): Promise<PdoImportedProjectPayload> {
  const formData = new FormData();
  formData.append('file', file);

  const response = await fetch('/api/papercraft/pdo/import', {
    method: 'POST',
    body: formData,
  });

  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.error) {
    throw new Error(data?.error || data?.detail || `解析 Pepakura (.pdo) 文件失败 (${response.status})`);
  }

  return data as PdoImportedProjectPayload;
}

/**
 * Converts a browser `blob:` or relative image URL into a self-contained Base64 Data URL
 * so the Python backend can embed the texture bitmap into the exported `.pdo` binary.
 */
async function ensureDataUrlTexture(textureUrl: string | null): Promise<string | null> {
  if (!textureUrl) return null;
  if (textureUrl.startsWith('data:')) return textureUrl;

  try {
    const res = await fetch(textureUrl);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(typeof reader.result === 'string' ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function parseContentDispositionFilename(headerVal: string | null, fallbackName: string): string {
  if (!headerVal) return fallbackName;
  const utf8Match = headerVal.match(/filename\*=UTF-8''([^;\s]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // fall through
    }
  }
  const asciiMatch = headerVal.match(/filename="?([^";]+)"?/i);
  if (asciiMatch?.[1]) {
    return asciiMatch[1];
  }
  return fallbackName;
}

/**
 * Packages PaperForge's current 3D mesh, 2D unfolded islands, flaps, and textures into
 * a standard Pepakura Designer 6 binary (`.pdo`) file and triggers browser download.
 */
export async function exportCurrentProjectToPdo(): Promise<{ fileName: string; byteSize: number }> {
  const state = useEditorStore.getState();
  if (!state.hasModel || state.faces.length === 0) {
    throw new Error('当前工作区尚未载入可导出的模型');
  }

  state.setStatusMessage('● 正在打包标准 Pepakura 6 (.pdo) 二进制工程流（含 81B 顶点结构、2D 排版与贴图）...');

  const resolvedTextureDataUrl = await ensureDataUrlTexture(state.textureUrl);
  const safeBaseName = (state.modelName || 'PaperForge_Model').replace(/\.pdo$/i, '');

  const payload = {
    modelName: safeBaseName,
    modelStats: state.modelStats,
    faces: state.faces,
    islands: state.islands,
    parts: state.parts,
    paperConfig: state.paperConfig,
    flapWidthMm: state.paperConfig.flapWidthMm || 5.0,
    smoothThresholdDeg: state.smoothThresholdDeg,
    textureUrl: resolvedTextureDataUrl,
    mtlMaterials: state.mtlMaterials,
    pdoMeta: state.pdoMeta,
  };

  const response = await fetch('/api/papercraft/pdo/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => null);
    const msg = errData?.error || errData?.detail || `导出 Pepakura (.pdo) 失败 (${response.status})`;
    state.setStatusMessage(`⚠ ${msg}`);
    throw new Error(msg);
  }

  const blob = await response.blob();
  const fallbackFileName = `${safeBaseName}.pdo`;
  const downloadFileName = parseContentDispositionFilename(
    response.headers.get('content-disposition'),
    fallbackFileName
  );

  const downloadUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = downloadFileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);
  }

  const sizeKb = (blob.size / 1024).toFixed(1);
  state.setStatusMessage(
    `✓ 已成功导出标准 Pepakura 文件 ${downloadFileName} (${sizeKb} KB · ${state.faces.length.toLocaleString()} 面 / ${state.islands.length} 个 2D 零件)`
  );

  return { fileName: downloadFileName, byteSize: blob.size };
}
