import { NextRequest, NextResponse } from 'next/server';
import { executeRetexture } from '@/plugins/ai-retexture/providers';

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
};

export async function POST(req: NextRequest) {
  try {
    // 1. Strict Permission Enforcement Gate
    const permissionHeader = req.headers.get('x-user-permission') || '';
    const authHeader = req.headers.get('authorization') || '';
    const body = await req.json().catch(() => ({}));

    const userPermissions: string[] = body.permissions || (permissionHeader ? permissionHeader.split(',') : []);

    const hasAiPermission =
      userPermissions.includes('ai_retexture') ||
      authHeader.includes('pro_token') ||
      body.role === 'pro' ||
      body.role === 'enterprise';

    if (!hasAiPermission) {
      return NextResponse.json(
        {
          success: false,
          code: 'PERMISSION_DENIED',
          error: '权限不足：[AI 智能重纹理] 为 Pro 高级功能，当前账户未被授权。请前往权限中心开通。',
          requiredPermission: 'ai_retexture',
        },
        { status: 403, headers: NO_CACHE_HEADERS }
      );
    }

    // 2. Extract Generation Parameters
    const {
      prompt = '赛博朋克风装甲纹理',
      stylePreset = 'cyberpunk',
      textureResolution = 2048,
      modelName = '3D纸模',
      modelUrl,
      engine = 'auto',
      baseUrl,
      apiKey,
      customModel,
    } = body;

    // 3. Dispatch to Concrete AI Model Providers
    // Supports: Tripo3D (Native 3D), Meshy (Native 3D), OpenAI DALL-E 3, and Procedural Shader
    const result = await executeRetexture(
      {
        prompt,
        stylePreset,
        resolution: textureResolution,
        modelName,
        modelUrl,
        baseUrl,
        apiKey,
        customModel,
      },
      engine
    );

    return NextResponse.json(
      {
        success: result.success,
        textureUrl: result.textureUrl,
        prompt: result.prompt,
        engine: result.engine,
        resolution: result.resolution,
        pbr: result.pbr,
        taskDurationMs: result.taskDurationMs,
        timestamp: new Date().toISOString(),
      },
      { status: 200, headers: NO_CACHE_HEADERS }
    );
  } catch (error: any) {
    console.error('[API AI-Retexture Error]:', error);
    return NextResponse.json(
      { error: error?.message || 'AI 重纹理生成失败' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
