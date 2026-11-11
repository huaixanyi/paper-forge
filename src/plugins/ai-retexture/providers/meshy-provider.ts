import { RetextureRequest, RetextureResponse } from './types';

function resolveMeshyBaseUrl(rawBaseUrl?: string): string {
  let base = (rawBaseUrl || process.env.MESHY_BASE_URL || 'https://api.meshy.ai').trim();
  return base.replace(/\/+$/, '');
}

/**
 * Meshy 3D Text-to-Texture Provider
 * Native 3D mesh UV retexturing API with 'enable_original_uv' support.
 */
export async function runMeshyTexture(
  req: RetextureRequest,
  apiKey: string
): Promise<RetextureResponse | null> {
  const startTime = Date.now();
  const { prompt, resolution = 2048, modelUrl, negativePrompt, baseUrl } = req;
  const base = resolveMeshyBaseUrl(baseUrl);

  try {
    const payload: Record<string, any> = {
      model_url: modelUrl || 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/master/2.0/Box/glTF-Binary/Box.glb',
      prompt: prompt,
      art_style: 'realistic',
      negative_prompt: negativePrompt || 'low quality, blurry, distorted',
      enable_original_uv: true, // Crucial for Papercraft: preserves unwrapped UV islands!
      enable_pbr: true,
      resolution: resolution === 4096 ? '4096' : resolution === 2048 ? '2048' : '1024',
    };

    const submitRes = await fetch(`${base}/v1/text-to-texture`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
    });

    if (!submitRes.ok) {
      const errText = await submitRes.text();
      console.error('[Meshy Submit Error]:', submitRes.status, errText);
      return null;
    }

    const submitData = await submitRes.json();
    const taskId = submitData?.result;

    if (!taskId) {
      console.error('[Meshy Submit Error]: No task ID in response', submitData);
      return null;
    }

    // Poll status until SUCCEEDED
    const maxAttempts = 15;
    const intervalMs = 3000;

    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, intervalMs));

      const pollRes = await fetch(`${base}/v1/text-to-texture/${taskId}`, {
        headers: {
          'Authorization': `Bearer ${apiKey.trim()}`,
        },
      });

      if (!pollRes.ok) continue;

      const pollData = await pollRes.json();
      const status = pollData?.status;

      if (status === 'SUCCEEDED') {
        const duration = Date.now() - startTime;
        const diffuse = pollData.diffuse_url || pollData.texture_urls?.[0]?.diffuse;

        if (diffuse) {
          return {
            success: true,
            textureUrl: diffuse,
            engine: `Meshy 3D 原生 UV 纹理重绘 [${new URL(base).host}]`,
            taskDurationMs: duration,
            prompt,
            resolution,
            pbr: {
              diffuseUrl: diffuse,
              normalUrl: pollData.normal_url,
              roughnessUrl: pollData.roughness_url,
              metallicUrl: pollData.metallic_url,
              roughness: 0.5,
              metallic: 0.1,
            },
          };
        }
      } else if (status === 'FAILED') {
        console.error('[Meshy Task Failed]:', pollData?.task_error);
        return null;
      }
    }

    return null;
  } catch (error) {
    console.error('[Meshy Network Error]:', error);
    return null;
  }
}
