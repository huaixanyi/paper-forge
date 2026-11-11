import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

const execFileAsync = promisify(execFile);

const FASTAPI_BASE_URL = process.env.PAPERFORGE_BACKEND_URL || 'http://127.0.0.1:8000';
const LOCAL_BACKEND_DIR = path.join(process.cwd(), 'backend');

async function resolvePythonExecutable(): Promise<string> {
  const candidates = [
    process.env.PAPERFORGE_PYTHON,
    path.join(LOCAL_BACKEND_DIR, '.venv', 'Scripts', 'python.exe'),
    path.join(LOCAL_BACKEND_DIR, '.venv', 'bin', 'python'),
    'python',
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    if (candidate === 'python') return candidate;
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  return 'python';
}

const LOCAL_FALLBACK_SCRIPT = `
import sys
import json
from pathlib import Path

backend_dir = Path(sys.argv[1]).resolve()
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from app.service import recognize_current_part_patches, segment_current_model, segment_sample_model, segment_uploaded_file

mode = sys.argv[2]
target = sys.argv[3]
orig_name = sys.argv[4] if len(sys.argv) > 4 else "柴犬 SHIBA-SEGA.obj"

if mode == "sample_cached":
    res = segment_sample_model(force_realtime=False, file_name=orig_name)
elif mode == "sample_realtime":
    res = segment_sample_model(force_realtime=True, file_name=orig_name)
elif mode in ("segment_current", "recognize_part_patches"):
    try:
        operation = segment_current_model if mode == "segment_current" else recognize_current_part_patches
        res = operation(json.loads(Path(target).read_text(encoding="utf-8")))
    except ValueError as exc:
        res = {"error": str(exc), "httpStatus": 400}
else:
    res = segment_uploaded_file(Path(target), orig_name)

print(json.dumps(res))
`;

async function runLocalBackendService(
  mode: 'sample_cached' | 'sample_realtime' | 'upload' | 'segment_current' | 'recognize_part_patches',
  targetPath: string,
  origName = '柴犬 SHIBA-SEGA.obj'
) {
  const pythonExe = await resolvePythonExecutable();
  const env = {
    ...process.env,
    PYTHONPATH: LOCAL_BACKEND_DIR,
    PYTHONIOENCODING: 'utf-8',
  };

  const { stdout } = await execFileAsync(
    pythonExe,
    ['-I', '-c', LOCAL_FALLBACK_SCRIPT, LOCAL_BACKEND_DIR, mode, targetPath, origName],
    {
      env,
      maxBuffer: 50 * 1024 * 1024,
      timeout: 130000,
    }
  );

  return JSON.parse(stdout.trim());
}

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type') || '';

    // 1. Try forwarding to standalone FastAPI backend server (http://127.0.0.1:8000/api/papercraft)
    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file') as File | null;
      if (!file) {
        return NextResponse.json({ error: '未收到模型文件' }, { status: 400 });
      }

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      try {
        const proxyForm = new FormData();
        proxyForm.append('file', new Blob([buffer]), file.name);
        const fastApiRes = await fetch(`${FASTAPI_BASE_URL}/api/segment/upload`, {
          method: 'POST',
          body: proxyForm,
        });
        if (fastApiRes.ok) {
          const data = await fastApiRes.json();
          return NextResponse.json(data);
        }
        if (path.extname(file.name).toLowerCase() === '.obj') {
          const data = await fastApiRes.json();
          return NextResponse.json({ error: data.detail || data.error || 'OBJ 面片识别失败' }, { status: fastApiRes.status });
        }
      } catch {
        // FastAPI server not reachable; fall back to direct execution of ./backend/app/service.py
      }

      const ext = path.extname(file.name) || '.obj';
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'paperforge-sega-'));
      const tempFilePath = path.join(tempDir, `upload${ext}`);
      try {
        await fs.writeFile(tempFilePath, buffer);
        const data = await runLocalBackendService('upload', tempFilePath, file.name);
        return NextResponse.json(data);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    // 2. JSON action request
    const body = await req.json();
    const { action, payload } = body;

    try {
      const fastApiRes = await fetch(`${FASTAPI_BASE_URL}/api/papercraft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (fastApiRes.ok || action === 'segment_current' || action === 'recognize_part_patches') {
        const data = await fastApiRes.json();
        return NextResponse.json(data, { status: fastApiRes.status });
      }
    } catch {
      // Fallback to local ./backend execution if FastAPI daemon is not yet running
    }

    if (action === 'segment_current' || action === 'recognize_part_patches') {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'paperforge-current-model-'));
      try {
        const payloadPath = path.join(tempDir, 'current-model.json');
        await fs.writeFile(payloadPath, JSON.stringify(payload ?? null));
        const data = await runLocalBackendService(action, payloadPath);
        return NextResponse.json(data, { status: data.httpStatus || 200 });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    if (action === 'sega_segment') {
      const forceRealtime = Boolean(payload?.forceRealtime);
      const fileName = payload?.fileName || '柴犬 SHIBA-SEGA.obj';
      const mode = forceRealtime ? 'sample_realtime' : 'sample_cached';
      const data = await runLocalBackendService(mode, '', fileName);
      return NextResponse.json(data);
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (error: any) {
    console.error('[PAPERFORGE Backend Error]:', error);
    return NextResponse.json(
      { error: error.message || 'SEGA 后端分割执行异常' },
      { status: 500 }
    );
  }
}
