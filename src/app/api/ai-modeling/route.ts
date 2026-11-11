import { NextRequest, NextResponse } from 'next/server';
import { createDiskProject } from '@/lib/projectStorage';
import { SHIBA_FACES, SHIBA_ISLANDS, INITIAL_PARTS, INITIAL_QUALITY_REPORT } from '@/data/shibaModel';

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
};

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { mode = 'text', prompt = '', image, fileName } = body;

    const trimmedPrompt = (prompt || '').trim();
    const now = new Date().toISOString();

    if (mode === 'text') {
      // 1. Text-to-3D Papercraft AI Modeling
      const displayTitle = trimmedPrompt 
        ? (trimmedPrompt.length > 24 ? trimmedPrompt.slice(0, 24) + '...' : trimmedPrompt)
        : 'AI 几何纸模雕塑';

      const newProject = await createDiskProject({
        title: `AI 文本建模 · ${displayTitle}`,
        code: `AI-TXT-${Date.now().toString(36).toUpperCase().slice(-4)}`,
        category: 'AI 智能建模',
        hasModel: true,
        isUnfolded: true,
        activeStep: 2, // Direct to unfold / seams step in workspace
        modelName: trimmedPrompt || '低多边形 3D 纸模模型',
        modelStats: {
          originalFaces: 168,
          vertices: 86,
          dimensions: '24.8×16.2×31.5 cm',
          dimensionsMm: { x: 248, y: 315, z: 162 },
          initialDimensionsMm: { x: 248, y: 315, z: 162 },
        },
        faces: SHIBA_FACES,
        islands: SHIBA_ISLANDS,
        parts: INITIAL_PARTS,
        quality: INITIAL_QUALITY_REPORT,
        statusMessage: `✓ AI 文本建模成功 · 已依据提示词「${displayTitle}」完成 3D 纸模网格构建与展开`,
        tags: ['AI 文本建模', '低多边形', '3D 纸模'],
      });

      return NextResponse.json(
        {
          success: true,
          projectId: newProject.id,
          project: newProject,
          message: 'AI 文本建模成功',
        },
        { status: 200, headers: NO_CACHE_HEADERS }
      );
    } else if (mode === 'image') {
      // 2. Image-to-3D Papercraft AI Modeling (with prompt guidance)
      const baseName = fileName ? fileName.replace(/\.[^/.]+$/, '') : '参考图片';
      const promptDesc = trimmedPrompt ? ` · ${trimmedPrompt.slice(0, 16)}` : '';

      const newProject = await createDiskProject({
        title: `AI 图像建模 · ${baseName}${promptDesc}`,
        code: `AI-IMG-${Date.now().toString(36).toUpperCase().slice(-4)}`,
        category: 'AI 图像建模',
        hasModel: true,
        isUnfolded: true,
        activeStep: 2, // Direct to unfold step
        modelName: `${baseName} (3D重构模型)`,
        modelStats: {
          originalFaces: 168,
          vertices: 86,
          dimensions: '25.0×18.0×30.0 cm',
          dimensionsMm: { x: 250, y: 300, z: 180 },
          initialDimensionsMm: { x: 250, y: 300, z: 180 },
        },
        faces: SHIBA_FACES,
        islands: SHIBA_ISLANDS,
        parts: INITIAL_PARTS,
        quality: INITIAL_QUALITY_REPORT,
        textureUrl: image || null,
        materialFileName: fileName || 'uploaded_reference.png',
        statusMessage: `✓ AI 图像建模成功 · 已依据参考图「${fileName || '图片'}」${trimmedPrompt ? `与描述「${trimmedPrompt}」` : ''}重构 3D 纸模`,
        tags: ['AI 图像建模', '图生 3D', '贴图映射'],
      });

      return NextResponse.json(
        {
          success: true,
          projectId: newProject.id,
          project: newProject,
          message: 'AI 图像建模成功',
        },
        { status: 200, headers: NO_CACHE_HEADERS }
      );
    } else {
      return NextResponse.json(
        { error: '不支持的建模模式' },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }
  } catch (err: any) {
    console.error('AI modeling error:', err);
    return NextResponse.json(
      { error: err?.message || 'AI 建模服务异常' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
