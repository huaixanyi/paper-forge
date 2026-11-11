import { RetextureRequest, RetextureResponse } from './types';
import { runOpenAiTexture } from './openai-provider';
import { runTripoTexture } from './tripo-provider';
import { runMeshyTexture } from './meshy-provider';
import { runProceduralEngine } from './procedural-provider';

export * from './types';

/**
 * Unified Multi-Provider Retexture Dispatcher
 * Automatically detects configured API keys and BaseURLs or dispatches to the requested engine.
 */
export async function executeRetexture(
  req: RetextureRequest,
  preferredEngine?: 'auto' | 'tripo' | 'meshy' | 'openai' | 'procedural'
): Promise<RetextureResponse> {
  const customKey = req.apiKey?.trim();
  const tripoEnvKey = process.env.TRIPO_API_KEY?.trim();
  const meshyEnvKey = process.env.MESHY_API_KEY?.trim();
  const openaiEnvKey = process.env.OPENAI_API_KEY?.trim();

  // Determine if this is an OpenAI/GPT/Gemini-targeted request:
  // 1. User selected a model like 'gpt-*', 'gemini-*', 'dall-e-*'
  // 2. User supplied a custom BaseURL (typical for OpenAI-compatible proxies)
  // 3. User supplied a custom Key (usually sk-* or proxy key)
  const isGptTargeted =
    preferredEngine === 'openai' ||
    req.customModel?.startsWith('gpt-') ||
    req.customModel?.startsWith('gemini-') ||
    req.customModel?.startsWith('dall-e') ||
    Boolean(req.baseUrl) ||
    Boolean(customKey);

  // 1. Explicit Engine Selection
  if (preferredEngine === 'procedural') {
    return runProceduralEngine(req);
  }

  if (preferredEngine === 'tripo') {
    const key = customKey || tripoEnvKey;
    if (key) {
      const res = await runTripoTexture(req, key);
      if (res) return res;
    }
    return runProceduralEngine(req);
  }

  if (preferredEngine === 'meshy') {
    const key = customKey || meshyEnvKey;
    if (key) {
      const res = await runMeshyTexture(req, key);
      if (res) return res;
    }
    return runProceduralEngine(req);
  }

  if (isGptTargeted) {
    const key = customKey || openaiEnvKey || 'sk-proxy-default';
    const res = await runOpenAiTexture(req, key);
    if (res) return res;
    // Graceful fallback to procedural shader if proxy call timed out or failed
    return runProceduralEngine(req);
  }

  // 2. Auto-Priority Cascade:
  // Only try Tripo/Meshy if environmental keys specifically exist
  if (tripoEnvKey) {
    const res = await runTripoTexture(req, tripoEnvKey);
    if (res) return res;
  }

  if (meshyEnvKey) {
    const res = await runMeshyTexture(req, meshyEnvKey);
    if (res) return res;
  }

  if (openaiEnvKey) {
    const res = await runOpenAiTexture(req, openaiEnvKey);
    if (res) return res;
  }

  // 3. High-Fidelity Local Procedural Engine Fallback (Zero external dependency)
  return runProceduralEngine(req);
}
