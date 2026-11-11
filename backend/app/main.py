"""PAPERFORGE FastAPI Backend Server with integrated SEGA Protrusion Segmentation."""
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from sega.protrusion_worker import ProtrusionSkeletonWorker
from .pdo_service import export_pdo_bytes, import_pdo_bytes
from .schemas import ActionRequest
from . import workspace_service
from .service import (
    BACKEND_ROOT,
    DEFAULT_DOG_OBJ,
    clear_active_upload,
    segment_sample_model,
    segment_current_model,
    recognize_current_part_patches,
    segment_uploaded_file,
)

app = FastAPI(
    title="PAPERFORGE Backend Service",
    description="3D Papercraft Generation & SEGA CGAL Mean-Curvature-Flow Protrusion Segmentation API",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    worker = ProtrusionSkeletonWorker()
    return {
        "status": "ok",
        "service": "paperforge-backend",
        "backend_root": str(BACKEND_ROOT),
        "cgal_worker_path": str(worker.executable),
        "cgal_worker_exists": worker.executable.is_file(),
        "sample_model_exists": DEFAULT_DOG_OBJ.is_file(),
    }


@app.post("/api/segment/upload")
async def upload_and_segment(file: UploadFile = File(...)) -> dict[str, Any]:
    if not file.filename:
        raise HTTPException(status_code=400, detail="未收到有效模型文件名")

    suffix = Path(file.filename).suffix or ".obj"
    with tempfile.TemporaryDirectory(prefix="paperforge_upload_") as tmp:
        temp_path = Path(tmp) / f"upload{suffix}"
        with temp_path.open("wb") as buffer:
            shutil.copyfileobj(file.file, buffer)
        try:
            return segment_uploaded_file(temp_path, file.filename)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/papercraft")
async def papercraft_dispatch(request: Request) -> dict[str, Any]:
    content_type = request.headers.get("content-type", "")

    # 1. Multipart file upload
    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "filename"):
            raise HTTPException(status_code=400, detail="未收到上传的模型文件")
        filename = str(getattr(upload, "filename", "model.obj") or "model.obj")
        suffix = Path(filename).suffix or ".obj"
        with tempfile.TemporaryDirectory(prefix="paperforge_upload_") as tmp:
            temp_path = Path(tmp) / f"upload{suffix}"
            content = await upload.read()
            temp_path.write_bytes(content)
            try:
                return segment_uploaded_file(temp_path, filename)
            except Exception as exc:
                raise HTTPException(status_code=500, detail=str(exc)) from exc

    # 2. JSON action dispatch
    try:
        raw_body = await request.json()
        body = ActionRequest(**raw_body)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效的 JSON 请求体: {exc}") from exc

    action = body.action
    payload = body.payload

    if action in ("segment_current", "recognize_part_patches"):
        try:
            return segment_current_model(payload) if action == "segment_current" else recognize_current_part_patches(payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    if action == "sega_segment":
        force_realtime = bool(payload.get("forceRealtime", False))
        reset_to_sample = bool(payload.get("resetToSample", False))
        if reset_to_sample:
            clear_active_upload()
        file_name = str(payload.get("fileName", "柴犬 SHIBA-SEGA.obj"))
        try:
            return segment_sample_model(
                force_realtime=force_realtime,
                file_name=file_name,
                prefer_active_upload=not reset_to_sample,
            )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    if action == "remesh":
        target_faces = int(payload.get("targetFaces", 1994))
        return {
            "status": "success",
            "action": "remesh",
            "data": {
                "originalFaces": 49678,
                "resultFaces": target_faces,
                "featureAnglePreserved": 35.0,
                "manifoldStatus": "valid_2_manifold",
            },
        }

    if action == "unfold":
        return {
            "status": "success",
            "action": "unfold",
            "data": {
                "islandCount": 7,
                "totalSheetCount": 3,
                "paperSize": payload.get("paperSize", "A3"),
                "averageDistortion": 0.012,
                "edgePairsGenerated": 96,
            },
        }

    if action == "quality_check":
        return {
            "status": "success",
            "action": "quality_check",
            "data": {
                "score": 96,
                "grade": "A",
                "acuteAngleWarnings": 0,
                "flapOverlapWarnings": 0,
                "fatalErrors": 0,
            },
        }

    if action == "export_pdf":
        return {
            "status": "success",
            "action": "export_pdf",
            "data": {
                "fileUrl": "/mock/shiba-01-a3-print.pdf",
                "pageCount": 3,
                "paperFormat": "A3 Landscape",
                "cutLineColor": "#000000",
                "mountainLineColor": "#E63946",
                "valleyLineColor": "#457B9D",
            },
        }

    raise HTTPException(status_code=400, detail=f"未知的操作类型: {action}")


@app.post("/api/papercraft/pdo/import")
async def papercraft_pdo_import(request: Request) -> dict[str, Any]:
    """Import an official Pepakura Designer (.pdo) binary file (multipart `file` or raw octet-stream)
    and return PaperForge's standard JSON project object with native 3D polygons, 2D parts, and textures.
    """
    content_type = request.headers.get("content-type", "")
    filename = request.headers.get("x-file-name") or "model.pdo"
    raw_bytes = b""

    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=400, detail="未收到上传的 .pdo 文件")
        filename = str(getattr(upload, "filename", filename) or filename)
        raw_bytes = await upload.read()
    else:
        raw_bytes = await request.body()

    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的 .pdo 二进制内容为空")

    try:
        return import_pdo_bytes(raw_bytes, filename=filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"PDO 解析失败: {exc}") from exc


@app.post("/api/papercraft/pdo/export")
async def papercraft_pdo_export(request: Request) -> Response:
    """Export PaperForge's current 3D topology, 2D unfolded layout, flaps, and textures
    as a standard Pepakura Designer 6 binary (.pdo) file stream.
    """
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效的项目 JSON 数据: {exc}") from exc

    try:
        pdo_bytes, download_name = export_pdo_bytes(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"PDO 打包导出失败: {exc}") from exc

    ascii_fallback = "".join(ch if 32 <= ord(ch) < 127 and ch not in '"\\' else "_" for ch in download_name)
    if not ascii_fallback.lower().endswith(".pdo"):
        ascii_fallback = "model.pdo"
    encoded_utf8 = quote(download_name)

    return Response(
        content=pdo_bytes,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded_utf8}",
            "Content-Length": str(len(pdo_bytes)),
        },
    )


# ---------------------------------------------------------------------------
# Workspace Project Storage & SQLite Index APIs (Option B)
# ---------------------------------------------------------------------------

@app.get("/api/workspace")
def list_workspace_projects() -> dict[str, Any]:
    """Returns all project summaries from SQLite index (< 1ms) and last active ID."""
    projects = workspace_service.list_disk_projects()
    last_active_id = workspace_service.get_last_active_project_id()
    return {
        "success": True,
        "projects": projects,
        "lastActiveId": last_active_id,
    }


@app.post("/api/workspace")
async def create_workspace_project(request: Request) -> dict[str, Any]:
    """Creates a new project on disk and updates SQLite index."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    new_project = workspace_service.create_disk_project(body)
    return {
        "success": True,
        "id": new_project["id"],
        "project": new_project,
    }


@app.get("/api/workspace/{project_id}")
def get_workspace_project(project_id: str) -> dict[str, Any]:
    """Fetches full project data by ID from disk."""
    project = workspace_service.get_disk_project(project_id)
    if not project:
        raise HTTPException(
            status_code=404,
            detail=f"本地存储中未找到索引为 [{project_id}] 的工程文件",
        )
    return {
        "success": True,
        "project": project,
    }


@app.put("/api/workspace/{project_id}")
async def save_workspace_project(project_id: str, request: Request) -> dict[str, Any]:
    """Saves full project data to disk and updates SQLite index."""
    try:
        body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效的 JSON 数据: {exc}") from exc

    body["id"] = project_id
    saved = workspace_service.save_disk_project(project_id, body)
    return {
        "success": True,
        "project": saved,
    }


@app.post("/api/workspace/{project_id}")
async def save_workspace_project_post(project_id: str, request: Request) -> dict[str, Any]:
    """POST alias for updating a project."""
    return await save_workspace_project(project_id, request)


@app.delete("/api/workspace/{project_id}")
def delete_workspace_project(project_id: str) -> dict[str, Any]:
    """Deletes project from disk and SQLite index."""
    success = workspace_service.delete_disk_project(project_id)
    return {
        "success": success,
        "message": f"已从磁盘删除工程 [{project_id}]" if success else f"工程 [{project_id}] 不存在",
    }


