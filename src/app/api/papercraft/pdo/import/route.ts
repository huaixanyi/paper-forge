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

const LOCAL_PDO_IMPORT_SCRIPT = `
import sys
import json
from pathlib import Path

backend_dir = Path(sys.argv[1]).resolve()
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from app.pdo_service import import_pdo_bytes

pdo_path = Path(sys.argv[2])
orig_name = sys.argv[3]
out_json_path = Path(sys.argv[4])

res = import_pdo_bytes(pdo_path.read_bytes(), filename=orig_name)
out_json_path.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
`;

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type') || '';
    let buffer: Buffer;
    let fileName = req.headers.get('x-file-name') || 'model.pdo';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file') as File | null;
      if (!file) {
        return NextResponse.json({ error: '未收到上传的 .pdo 文件' }, { status: 400 });
      }
      fileName = file.name || fileName;
      buffer = Buffer.from(await file.arrayBuffer());
    } else {
      buffer = Buffer.from(await req.arrayBuffer());
    }

    if (!buffer || buffer.length === 0) {
      return NextResponse.json({ error: '上传的 .pdo 二进制内容为空' }, { status: 400 });
    }

    // 1. Primary path: Forward to FastAPI backend (`POST /api/papercraft/pdo/import`)
    try {
      const proxyForm = new FormData();
      proxyForm.append('file', new Blob([new Uint8Array(buffer)]), fileName);
      const fastApiRes = await fetch(`${FASTAPI_BASE_URL}/api/papercraft/pdo/import`, {
        method: 'POST',
        body: proxyForm,
      });
      if (fastApiRes.ok) {
        const data = await fastApiRes.json();
        return NextResponse.json(data);
      }
      if (fastApiRes.status >= 400 && fastApiRes.status < 500) {
        const errBody = await fastApiRes.json().catch(() => ({}));
        return NextResponse.json(
          { error: errBody.detail || errBody.error || 'PDO 文件解析失败' },
          { status: fastApiRes.status }
        );
      }
    } catch {
      // FastAPI daemon not running -> fall back to local Python execution
    }

    // 2. Fallback path: Run `backend/app/pdo_service.py` directly via local Python
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'paperforge-pdo-in-'));
    const tempPdoPath = path.join(tempDir, 'input.pdo');
    const tempOutJsonPath = path.join(tempDir, 'output.json');

    try {
      await fs.writeFile(tempPdoPath, buffer);
      const pythonExe = await resolvePythonExecutable();
      await execFileAsync(
        pythonExe,
        ['-c', LOCAL_PDO_IMPORT_SCRIPT, LOCAL_BACKEND_DIR, tempPdoPath, fileName, tempOutJsonPath],
        {
          env: {
            ...process.env,
            PYTHONPATH: LOCAL_BACKEND_DIR,
            PYTHONIOENCODING: 'utf-8',
          },
          maxBuffer: 32 * 1024 * 1024,
          timeout: 120000,
        }
      );
      const jsonText = await fs.readFile(tempOutJsonPath, 'utf-8');
      return NextResponse.json(JSON.parse(jsonText));
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'PDO 导入服务内部错误';
    console.error('[PDO Import Route Error]:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
