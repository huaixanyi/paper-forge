"""Workspace project storage service for PAPERFORGE using SQLite index + disk JSON."""
from __future__ import annotations

import json
import os
import re
import secrets
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Path resolution
BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_DIR.parent
STORAGE_DIR = PROJECT_ROOT / "storage" / "projects"
DB_PATH = PROJECT_ROOT / "storage" / "paperforge.db"
LAST_ACTIVE_FILE = STORAGE_DIR / "last_active.txt"


def ensure_storage_dirs() -> None:
    """Ensures storage and projects directories exist."""
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)


def get_db_connection() -> sqlite3.Connection:
    """Returns a SQLite connection configured with Row factory."""
    ensure_storage_dirs()
    conn = sqlite3.connect(str(DB_PATH), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def init_db() -> None:
    """Initializes the projects table and indexes if not existing."""
    ensure_storage_dirs()
    with get_db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                code TEXT,
                model_name TEXT,
                category TEXT,
                face_count INTEGER DEFAULT 0,
                island_count INTEGER DEFAULT 0,
                sheet_count INTEGER DEFAULT 1,
                sheet_size TEXT DEFAULT 'A3',
                tags TEXT,
                status TEXT DEFAULT 'pending',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC)")
        conn.commit()


def sanitize_id(raw_id: str) -> str:
    """Sanitizes project ID for safe filesystem and DB usage."""
    return re.sub(r"[^a-zA-Z0-9_-]", "", raw_id)[:64]


def generate_16char_id() -> str:
    """Generates a random 16-hex-character project ID."""
    return secrets.token_hex(8)


def now_iso() -> str:
    """Returns current UTC ISO timestamp."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def safe_parse_project_json(file_path: Path) -> dict[str, Any] | None:
    """Safely reads and parses a project json file, handling trailing extra data."""
    try:
        text = file_path.read_text(encoding="utf-8")
        try:
            return json.loads(text)
        except json.JSONDecodeError as err:
            # If extra data exists at the tail, slice valid json prefix
            if "Extra data" in str(err) and err.pos > 0:
                try:
                    return json.loads(text[: err.pos])
                except Exception:
                    pass
    except Exception:
        pass
    return None


def auto_migrate_if_needed() -> None:
    """Checks if SQLite index needs to be populated from storage/projects/*.json."""
    init_db()
    json_files = list(STORAGE_DIR.glob("*.json"))
    if not json_files:
        return

    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) FROM projects")
        db_count = cur.fetchone()[0]

        # If DB is empty or file count is significantly different, sync files
        if db_count == 0 or db_count < len(json_files):
            records = []
            for f in json_files:
                data = safe_parse_project_json(f)
                if not data:
                    continue
                pid = data.get("id") or f.stem
                title = data.get("title") or "未命名项目"
                code = data.get("code") or f"WORK-{pid[:4].upper()}"
                model_name = data.get("modelName") or "未知模型"
                category = data.get("category") or "纸模工程"
                faces = data.get("faces") or []
                islands = data.get("islands") or []
                face_count = len(faces)
                island_count = len(islands)
                sheet_count = (
                    max([i.get("pageIndex", 0) + 1 for i in islands], default=1)
                    if islands
                    else 1
                )
                sheet_size = (data.get("paperConfig") or {}).get("size") or "A3"
                tags = json.dumps(data.get("tags") or [], ensure_ascii=False)
                status = (
                    "completed"
                    if island_count > 0
                    else ("in_progress" if data.get("hasModel") else "pending")
                )
                created_at = data.get("createdAt") or now_iso()
                updated_at = data.get("updatedAt") or now_iso()

                records.append(
                    (
                        pid,
                        title,
                        code,
                        model_name,
                        category,
                        face_count,
                        island_count,
                        sheet_count,
                        sheet_size,
                        tags,
                        status,
                        created_at,
                        updated_at,
                    )
                )

            if records:
                cur.executemany(
                    """
                    INSERT OR REPLACE INTO projects (
                        id, title, code, model_name, category, face_count, island_count,
                        sheet_count, sheet_size, tags, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    records,
                )
                conn.commit()


def list_disk_projects() -> list[dict[str, Any]]:
    """Returns summaries of all projects stored in SQLite index (< 1ms)."""
    auto_migrate_if_needed()
    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT * FROM projects ORDER BY updated_at DESC")
        rows = cur.fetchall()

        results: list[dict[str, Any]] = []
        for r in rows:
            tag_list = []
            if r["tags"]:
                try:
                    tag_list = json.loads(r["tags"])
                except Exception:
                    tag_list = []

            results.append(
                {
                    "id": r["id"],
                    "title": r["title"],
                    "code": r["code"] or f"WORK-{r['id'][:4].upper()}",
                    "modelName": r["model_name"] or "未知模型",
                    "category": r["category"] or "纸模制作",
                    "faceCount": r["face_count"] or 0,
                    "islandCount": r["island_count"] or 0,
                    "sheetCount": r["sheet_count"] or 1,
                    "sheetSize": r["sheet_size"] or "A3",
                    "createdAt": r["created_at"],
                    "updatedAt": r["updated_at"],
                    "status": r["status"] or "pending",
                    "tags": tag_list,
                }
            )
        return results


def get_disk_project(project_id: str) -> dict[str, Any] | None:
    """Reads full project data by ID from local disk file."""
    safe_id = sanitize_id(project_id)
    if not safe_id:
        return None

    target_file = STORAGE_DIR / f"{safe_id}.json"
    if not target_file.is_file():
        return None

    return safe_parse_project_json(target_file)


def save_disk_project(project_id: str, data: dict[str, Any]) -> dict[str, Any]:
    """Saves project to disk file and updates SQLite index."""
    safe_id = sanitize_id(project_id) or generate_16char_id()
    ensure_storage_dirs()
    init_db()

    updated_at = now_iso()
    updated_project = dict(data)
    updated_project["id"] = safe_id
    updated_project["updatedAt"] = updated_at

    target_file = STORAGE_DIR / f"{safe_id}.json"
    target_file.write_text(json.dumps(updated_project, ensure_ascii=False, indent=2), encoding="utf-8")

    # Update SQLite index
    title = updated_project.get("title") or "未命名项目"
    code = updated_project.get("code") or f"WORK-{safe_id[:4].upper()}"
    model_name = updated_project.get("modelName") or "未知模型"
    category = updated_project.get("category") or "纸模工程"
    faces = updated_project.get("faces") or []
    islands = updated_project.get("islands") or []
    face_count = len(faces)
    island_count = len(islands)
    sheet_count = (
        max([i.get("pageIndex", 0) + 1 for i in islands], default=1) if islands else 1
    )
    sheet_size = (updated_project.get("paperConfig") or {}).get("size") or "A3"
    tags = json.dumps(updated_project.get("tags") or [], ensure_ascii=False)
    status = (
        "completed"
        if island_count > 0
        else ("in_progress" if updated_project.get("hasModel") else "pending")
    )
    created_at = updated_project.get("createdAt") or updated_at

    with get_db_connection() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO projects (
                id, title, code, model_name, category, face_count, island_count,
                sheet_count, sheet_size, tags, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                safe_id,
                title,
                code,
                model_name,
                category,
                face_count,
                island_count,
                sheet_count,
                sheet_size,
                tags,
                status,
                created_at,
                updated_at,
            ),
        )
        conn.commit()

    # Update last active pointer
    try:
        LAST_ACTIVE_FILE.write_text(safe_id, encoding="utf-8")
    except Exception:
        pass

    return updated_project


def create_disk_project(template: dict[str, Any] | None = None) -> dict[str, Any]:
    """Creates a new project on disk and inserts into SQLite index."""
    ensure_storage_dirs()
    init_db()

    new_id = generate_16char_id()
    now_time = now_iso()
    t = template or {}

    new_project = {
        "id": new_id,
        "title": t.get("title") or f"新纸模工程 {new_id[:6]}",
        "code": t.get("code") or f"WORK-{new_id[:4].upper()}",
        "category": t.get("category") or "纸模工程",
        "createdAt": now_time,
        "updatedAt": now_time,
        "activeStep": t.get("activeStep") or 1,
        "hasModel": t.get("hasModel", False),
        "isUnfolded": t.get("isUnfolded", False),
        "modelName": t.get("modelName") or "待导入 3D 模型",
        "modelStats": t.get("modelStats")
        or {
            "originalFaces": 0,
            "vertices": 0,
            "dimensions": "--",
            "dimensionsMm": {"x": 0, "y": 0, "z": 0},
        },
        "faces": t.get("faces") or [],
        "islands": t.get("islands") or [],
        "parts": t.get("parts") or [],
        "segaDiagnostics": t.get("segaDiagnostics") or None,
        "quality": t.get("quality")
        or {
            "score": 100,
            "grade": "A",
            "warningCount": 0,
            "errorCount": 0,
            "issues": [],
        },
        "hasAutoRepaired": False,
        "paperConfig": t.get("paperConfig")
        or {
            "size": "A3",
            "widthMm": 420,
            "heightMm": 297,
            "orientation": "landscape",
            "thicknessGsm": 200,
            "flapWidthMm": 6.0,
            "scalePercent": 100,
            "marginMm": 12,
        },
        "materials": t.get("materials")
        or {
            "furMain": "#C19D76",
            "earInner": "#D1A2A0",
            "eye": "#283847",
            "nose": "#4E575F",
        },
        "textureUrl": t.get("textureUrl") or None,
        "texturePreset": t.get("texturePreset") or "default",
        "materialFileName": t.get("materialFileName") or None,
        "mtlMaterials": t.get("mtlMaterials") or {},
        "customSeamKeys": t.get("customSeamKeys") or [],
        "customSeamSegments": t.get("customSeamSegments") or [],
        "autoNaturalSeams": t.get("autoNaturalSeams", True),
        "foldingProgress": 1.0,
        "unfoldHistory": [],
        "snapshots": [],
        "statusMessage": f"● 新项目已创建 [{new_id}] · 等待导入 3D 模型",
        "tags": t.get("tags") or ["新项目"],
    }

    return save_disk_project(new_id, new_project)


def delete_disk_project(project_id: str) -> bool:
    """Deletes a project from disk and removes from SQLite index."""
    safe_id = sanitize_id(project_id)
    if not safe_id:
        return False

    target_file = STORAGE_DIR / f"{safe_id}.json"
    deleted = False
    if target_file.is_file():
        target_file.unlink()
        deleted = True

    init_db()
    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM projects WHERE id = ?", (safe_id,))
        if cur.rowcount > 0:
            deleted = True
        conn.commit()

    # Re-point last active file if needed
    try:
        active_id = ""
        if LAST_ACTIVE_FILE.is_file():
            active_id = LAST_ACTIVE_FILE.read_text(encoding="utf-8").strip()
        if not active_id or active_id == safe_id:
            remaining = list_disk_projects()
            if remaining:
                LAST_ACTIVE_FILE.write_text(remaining[0]["id"], encoding="utf-8")
            else:
                if LAST_ACTIVE_FILE.is_file():
                    LAST_ACTIVE_FILE.unlink()
    except Exception:
        pass

    return deleted


def get_last_active_project_id() -> str:
    """Returns the ID of the last active project, or latest in SQLite."""
    if LAST_ACTIVE_FILE.is_file():
        try:
            val = LAST_ACTIVE_FILE.read_text(encoding="utf-8").strip()
            safe_val = sanitize_id(val)
            if safe_val and (STORAGE_DIR / f"{safe_val}.json").is_file():
                return safe_val
        except Exception:
            pass

    projects = list_disk_projects()
    if projects:
        chosen_id = projects[0]["id"]
        try:
            LAST_ACTIVE_FILE.write_text(chosen_id, encoding="utf-8")
        except Exception:
            pass
        return chosen_id

    seeded = create_disk_project()
    return seeded["id"]
