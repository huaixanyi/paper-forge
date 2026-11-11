import { RetextureRequest, RetextureResponse } from './types';

function resolveTripoBaseUrl(rawBaseUrl?: string): string {
  let base = (rawBaseUrl || process.env.TRIPO_BASE_URL || 'https://api.tripo3d.ai').trim();
  return base.replace(/\/+$/, '');
}

/**
 * Tripo3D API Retexture Provider
 * Official 3D Native Retexture Service (similar to 3D Valley's core engine).
 * Takes text prompt + 3D mesh model, performs multi-view baking directly onto UV maps.
 */
export async function runTripoTexture(
  req: RetextureRequest,
  apiKey: string
): Promise<RetextureResponse | null> {
  const startTime = Date.now();
  const { prompt, resolution = 2048, modelUrl, baseUrl } = req;
  const base = resolveTripoBaseUrl(baseUrl);

  try {
    // 1. Submit Retexture Task to Tripo3D
    const payload: Record<string, any> = {
      type: 'texture',
      prompt: prompt,
      texture_resolution: resolution,
      texture_quality: 'detailed',
      pbr: true,
    };

    if (modelUrl) {
      payload.model_url = modelUrl;
    }

    const submitRes = await fetch(`${base}/v2/openapi/task`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
    });

    if (!submitRes.ok) {
      const errText = await submitRes.text();
      console.error('[Tripo Submit Error]:', submitRes.status, errText);
      return null;
    }

    const submitData = await submitRes.json();
    const taskId = submitData?.data?.task_id;

    if (!taskId) {
      console.error('[Tripo Submit Error]: No task_id in response', submitData);
      return null;
    }

    // 2. Poll Task Progress (Timeout at 45 seconds for interactive web UI)
    const maxPollingAttempts = 15;
    const pollingIntervalMs = 3000;

    for (let i = 0; i < maxPollingAttempts; i++) {
      await new Promise((resolve) => setTimeout(resolve, pollingIntervalMs));

      const pollRes = await fetch(`${base}/v2/openapi/task/${taskId}`, {
        headers: {
          'Authorization': `Bearer ${apiKey.trim()}`,
        },
      });

      if (!pollRes.ok) continue;

      const pollData = await pollRes.json();
      const status = pollData?.data?.status;

      if (status === 'success') {
        const output = pollData.data.output || {};
        const diffuseUrl =
          output.base_color ||
          output.texture ||
          output.rendered_image ||
          output.pbr_model;

        if (diffuseUrl) {
          const duration = Date.now() - startTime;
          return {
            success: true,
            textureUrl: diffuseUrl,
            engine: `Tripo3D 工业级原生 3D Retexture [${new URL(base).host}]`,
            taskDurationMs: duration,
            prompt,
            resolution,
            pbr: {
              diffuseUrl,
              normalUrl: output.normal,
              roughnessUrl: output.roughness,
              metallicUrl: output.metallic,
              roughness: 0.5,
              metallic: 0.2,
            },
          };
        }
      } else if (status === 'failed') {
        console.error('[Tripo Task Failed]:', pollData?.data?.error);
        return null;
      }
    }

    console.warn('[Tripo Timeout]: Polling timed out waiting for Tripo generation.');
    return null;
  } catch (error) {
    console.error('[Tripo Network Error]:', error);
    return null;
  }
}
