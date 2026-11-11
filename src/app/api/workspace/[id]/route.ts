import { NextRequest, NextResponse } from 'next/server';
import { getDiskProject, saveDiskProject, deleteDiskProject } from '@/lib/projectStorage';
import { DiskProjectData } from '@/types/model';

const FASTAPI_BASE_URL = process.env.PAPERFORGE_BACKEND_URL || 'http://127.0.0.1:8000';

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Surrogate-Control': 'no-store',
};

interface RouteContext {
  params: {
    id: string;
  };
}

export async function GET(req: NextRequest, { params }: RouteContext) {
  const id = params.id;
  if (!id) {
    return NextResponse.json({ error: '缺少工程索引 ID' }, { status: 400, headers: NO_CACHE_HEADERS });
  }

  // 1. Try Python FastAPI backend
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s for large project files
    const res = await fetch(`${FASTAPI_BASE_URL}/api/workspace/${id}`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, { status: 200, headers: NO_CACHE_HEADERS });
    } else if (res.status === 404) {
      return NextResponse.json(
        { error: `本地存储中未找到索引为 [${id}] 的工程文件` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }
  } catch {
    // Python backend offline; fall back to local disk read
  }

  // 2. Local fallback
  try {
    const project = await getDiskProject(id);
    if (!project) {
      return NextResponse.json(
        { error: `本地存储中未找到索引为 [${id}] 的工程文件` },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        project,
      },
      {
        status: 200,
        headers: NO_CACHE_HEADERS,
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || '读取本地存储工程失败' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function PUT(req: NextRequest, { params }: RouteContext) {
  const id = params.id;
  if (!id) {
    return NextResponse.json({ error: '缺少工程索引 ID' }, { status: 400, headers: NO_CACHE_HEADERS });
  }

  let body: DiskProjectData;
  try {
    body = await req.json();
    body.id = id;
  } catch (err: any) {
    return NextResponse.json({ error: `无效的请求体: ${err?.message}` }, { status: 400, headers: NO_CACHE_HEADERS });
  }

  // 1. Try Python FastAPI backend
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(`${FASTAPI_BASE_URL}/api/workspace/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, { status: 200, headers: NO_CACHE_HEADERS });
    }
  } catch {
    // Python backend offline; fall back to local save
  }

  // 2. Local fallback
  try {
    const saved = await saveDiskProject(body);
    return NextResponse.json(
      {
        success: true,
        project: saved,
      },
      {
        status: 200,
        headers: NO_CACHE_HEADERS,
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || '保存本地存储工程失败' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  return PUT(req, context);
}

export async function DELETE(req: NextRequest, { params }: RouteContext) {
  const id = params.id;
  if (!id) {
    return NextResponse.json({ error: '缺少工程索引 ID' }, { status: 400, headers: NO_CACHE_HEADERS });
  }

  // 1. Try Python FastAPI backend
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${FASTAPI_BASE_URL}/api/workspace/${id}`, {
      method: 'DELETE',
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, { status: 200, headers: NO_CACHE_HEADERS });
    }
  } catch {
    // Python backend offline; fall back to local delete
  }

  // 2. Local fallback
  try {
    const success = await deleteDiskProject(id);
    return NextResponse.json(
      {
        success,
        message: success ? `已从磁盘删除工程 [${id}]` : `工程 [${id}] 不存在`,
      },
      {
        status: 200,
        headers: NO_CACHE_HEADERS,
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || '删除本地存储工程失败' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
