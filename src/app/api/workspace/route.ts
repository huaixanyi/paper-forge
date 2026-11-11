import { NextRequest, NextResponse } from 'next/server';
import { listDiskProjects, getLastActiveProjectId, createDiskProject } from '@/lib/projectStorage';

const FASTAPI_BASE_URL = process.env.PAPERFORGE_BACKEND_URL || 'http://127.0.0.1:8000';

// Standard response headers to strictly disable browser caching
const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Surrogate-Control': 'no-store',
};

export async function GET() {
  // 1. Try Python FastAPI backend
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`${FASTAPI_BASE_URL}/api/workspace`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, {
        status: 200,
        headers: NO_CACHE_HEADERS,
      });
    }
  } catch {
    // Python backend unreachable; seamlessly fall back to local SQLite index
  }

  // 2. Local fallback using SQLite index (< 1ms)
  try {
    const projects = await listDiskProjects();
    const lastActiveId = await getLastActiveProjectId();

    return NextResponse.json(
      {
        success: true,
        projects,
        lastActiveId,
      },
      {
        status: 200,
        headers: NO_CACHE_HEADERS,
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || '读取本地存储项目列表失败' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(req: NextRequest) {
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // empty body is fine
  }

  // 1. Try Python FastAPI backend
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${FASTAPI_BASE_URL}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, {
        status: 201,
        headers: NO_CACHE_HEADERS,
      });
    }
  } catch {
    // Python backend unreachable; fall back to local SQLite engine
  }

  // 2. Local fallback
  try {
    const newProject = await createDiskProject(body);
    return NextResponse.json(
      {
        success: true,
        id: newProject.id,
        project: newProject,
      },
      {
        status: 201,
        headers: NO_CACHE_HEADERS,
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || '创建本地项目工程失败' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
