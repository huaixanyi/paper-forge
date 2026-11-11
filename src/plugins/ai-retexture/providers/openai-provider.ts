import { RetextureRequest, RetextureResponse } from './types';

/**
 * Normalizes OpenAI Base URL and appends /images/generations
 * Supports:
 * - https://api.openai.com
 * - https://api.openai.com/v1
 * - Custom relays: https://my-proxy.com/v1
 */
function resolveOpenAiEndpoint(rawBaseUrl?: string): string {
  let base = (rawBaseUrl || process.env.OPENAI_BASE_URL || process.env.OPENAI_API_BASE || 'https://api.openai.com/v1').trim();
  base = base.replace(/\/+$/, '');
  
  if (base.endsWith('/images/generations')) {
    return base;
  }
  
  if (!base.endsWith('/v1')) {
    base = `${base}/v1`;
  }
  return `${base}/images/generations`;
}

/**
 * Supported/Recommended Image Models in current environment:
 * - gpt-image-2.5 (Default standard high-fidelity PBR texture)
 * - gpt-image-2.5-flare (High dynamic detail)
 * - gpt-image-2.5-sunburst (Vibrant lighting)
 * - gpt-image-2
 * - gpt-image-1.5 (Fast generation)
 * - gemini-3.1-flash-image (Gemini native image model)
 */
export async function runOpenAiTexture(
  req: RetextureRequest,
  apiKey: string
): Promise<RetextureResponse | null> {
  const startTime = Date.now();
  const { prompt, modelName = 'Papercraft 3D Model', stylePreset = 'cyberpunk', baseUrl, customModel } = req;
  
  // Default to user's available gpt-image-2.5 model
  const imageModel = (customModel || process.env.OPENAI_MODEL || process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.5').trim();

  // Engineered prompt to force top-down flat texture tile with no 3D perspective distortion
  const engineeredPrompt = `Seamless repeatable top-down orthographic PBR material texture tile for 3D model '${modelName}': ${prompt}. Macro surface details, completely flat 2D pattern, neutral diffuse lighting, zero perspective angle, zero shadow cast, highly detailed 8K papercraft texture.`;

  const endpoint = resolveOpenAiEndpoint(baseUrl);

  // Set 25-second strict timeout to guarantee user is never hung indefinitely
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 25000);

  try {
    const payload: Record<string, any> = {
      model: imageModel,
      prompt: engineeredPrompt,
      n: 1,
      size: '1024x1024',
    };

    // Include quality only if standard dall-e or if supported
    if (!imageModel.includes('gemini')) {
      payload.quality = 'standard';
    }

    console.log(`[OpenAI/Proxy Call] Invoking ${endpoint} with model ${imageModel}...`);

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[OpenAI/Proxy Retexture Error ${response.status}] [Endpoint: ${endpoint}] [Model: ${imageModel}]:`, errText);
      return null;
    }

    const data = await response.json();
    
    // Extract generated image URL or Base64 (supporting diverse relay formats)
    let generatedUrl: string | null = null;

    if (data?.data?.[0]?.url) {
      generatedUrl = data.data[0].url;
    } else if (data?.data?.[0]?.b64_json) {
      const b64 = data.data[0].b64_json;
      generatedUrl = b64.startsWith('data:image') ? b64 : `data:image/png;base64,${b64}`;
    } else if (typeof data?.data?.[0] === 'string') {
      generatedUrl = data.data[0];
    } else if (data?.images?.[0]) {
      const img = data.images[0];
      generatedUrl = img.startsWith('http') || img.startsWith('data:') ? img : `data:image/png;base64,${img}`;
    } else if (data?.choices?.[0]?.message?.content) {
      const content = data.choices[0].message.content;
      const match = content.match(/https?:\/\/[^\s\)\"']+\.(?:png|jpg|jpeg|webp)/i);
      if (match) {
        generatedUrl = match[0];
      }
    }

    if (!generatedUrl) {
      console.error('[OpenAI/Proxy Retexture Error]: No valid image url or b64 in response', JSON.stringify(data).slice(0, 300));
      return null;
    }

    const duration = Date.now() - startTime;
    const isCyber = stylePreset === 'cyberpunk' || prompt.includes('机甲');

    let host = 'proxy';
    try {
      host = new URL(endpoint).host;
    } catch {}

    return {
      success: true,
      textureUrl: generatedUrl,
      engine: `${imageModel} 材质引擎 [${host}]`,
      taskDurationMs: duration,
      prompt,
      resolution: 1024,
      pbr: {
        diffuseUrl: generatedUrl,
        roughness: isCyber ? 0.35 : 0.75,
        metallic: isCyber ? 0.8 : 0.05,
      },
    };
  } catch (error: any) {
    clearTimeout(timeoutId);
    if (error?.name === 'AbortError') {
      console.warn(`[OpenAI/Proxy Timeout]: Request to ${endpoint} exceeded 25 seconds. Falling back to local procedural engine.`);
    } else {
      console.error(`[OpenAI/Proxy Network Error] [Endpoint: ${endpoint}]:`, error);
    }
    return null;
  }
}
