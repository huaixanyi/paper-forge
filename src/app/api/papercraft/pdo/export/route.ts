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

const LOCAL_PDO_EXPORT_SCRIPT = `
import sys
import json
from pathlib import Path

backend_dir = Path(sys.argv[1]).resolve()
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from app.pdo_service import export_pdo_bytes

in_json_path = Path(sys.argv[2])
out_pdo_path = Path(sys.argv[3])
out_meta_path = Path(sys.argv[4])

payload = json.loads(in_json_path.read_text(encoding="utf-8"))
pdo_bytes, download_name = export_pdo_bytes(payload)
out_pdo_path.write_bytes(pdo_bytes)
out_meta_path.write_text(json.dumps({"fileName": download_name}, ensure_ascii=False), encoding="utf-8")
`;

export async function POST(req: NextRequest) {
  try {
    const rawBodyText = await req.text();
    if (!rawBodyText) {
      return NextResponse.json({ error: '请求体为空，无法打包 .pdo' }, { status: 400 });
    }

    // 1. Primary path: Forward to FastAPI backend (`POST /api/papercraft/pdo/export`)
    try {
      const fastApiRes = await fetch(`${FASTAPI_BASE_URL}/api/papercraft/pdo/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawBodyText,
      });

      if (fastApiRes.ok) {
        const pdoArrayBuffer = await fastApiRes.arrayBuffer();
        const disposition =
          fastApiRes.headers.get('content-disposition') ||
          'attachment; filename="PaperForge_Model.pdo"';
        return new NextResponse(pdoArrayBuffer, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': disposition,
            'Content-Length': String(pdoArrayBuffer.byteLength),
          },
        });
      }

      if (fastApiRes.status >= 400 && fastApiRes.status < 500) {
        const errBody = await fastApiRes.json().catch(() => ({}));
        return NextResponse.json(
          { error: errBody.detail || errBody.error || 'PDO 导出参数校验失败' },
          { status: fastApiRes.status }
        );
      }
    } catch {
      // FastAPI daemon not running -> fall back to local Python execution
    }

    // 2. Fallback path: Run `backend/app/pdo_service.py` directly via local Python
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'paperforge-pdo-out-'));
    const tempInJsonPath = path.join(tempDir, 'payload.json');
    const tempOutPdoPath = path.join(tempDir, 'exported.pdo');
    const tempOutMetaPath = path.join(tempDir, 'meta.json');

    try {
      await fs.writeFile(tempInJsonPath, rawBodyText, 'utf-8');
      const pythonExe = await resolvePythonExecutable();
      await execFileAsync(
        pythonExe,
        [
          '-c',
          LOCAL_PDO_EXPORT_SCRIPT,
          LOCAL_BACKEND_DIR,
          tempInJsonPath,
          tempOutPdoPath,
          tempOutMetaPath,
        ],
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

      const pdoBuffer = await fs.readFile(tempOutPdoPath);
      const meta = JSON.parse(await fs.readFile(tempOutMetaPath, 'utf-8'));
      const fileName: string = meta.fileName || 'PaperForge_Model.pdo';
      const asciiFallback = fileName.replace(/[^\x20-\x7E]|["\\]/g, '_') || 'model.pdo';
      const encodedUtf8 = encodeURIComponent(fileName);

      return new NextResponse(new Uint8Array(pdoBuffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
          'Content-Length': String(pdoBuffer.byteLength),
        },
      });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'PDO 导出服务内部错误';
    console.error('[PDO Export Route Error]:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
