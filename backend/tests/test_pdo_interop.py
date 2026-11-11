"""Integration & binary protocol tests for Pepakura Designer (.pdo) bidirectional interoperability."""
from __future__ import annotations

import struct
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.pdo_service import _extract_v6_point_flaps_and_tail, parse_pdo_file

SAMPLES_DIR = Path(r"D:\01\PDO文件转OBJ、STL带上材质\samples")
SAMURAI_RED_PDO = SAMPLES_DIR / "samurai_helmet_red.pdo"
DICE_PDO = SAMPLES_DIR / "dice.pdo"


@pytest.mark.skipif(not SAMURAI_RED_PDO.is_file(), reason="Sample samurai_helmet_red.pdo not present")
def test_samurai_helmet_red_import_and_export_roundtrip() -> None:
    client = TestClient(app)
    raw_pdo = SAMURAI_RED_PDO.read_bytes()

    # 1. POST /api/papercraft/pdo/import
    res_in = client.post(
        "/api/papercraft/pdo/import",
        files={"file": ("samurai_helmet_red.pdo", raw_pdo, "application/octet-stream")},
    )
    assert res_in.status_code == 200
    project = res_in.json()

    assert project["status"] == "success"
    assert project["modelName"] == "samurai_helmet_red"
    assert project["modelStats"]["vertices"] == 1611
    assert project["modelStats"]["originalFaces"] == 1139
    assert project["modelStats"]["parts"] == 85
    assert len(project["faces"]) == 1139
    assert len(project["islands"]) == 85
    assert len(project["parts"]) == 85

    # Verify native quad preservation (1,115 quads + 24 triangles = 1,139 faces)
    quad_faces = [f for f in project["faces"] if len(f["vertices"]) == 4]
    tri_faces = [f for f in project["faces"] if len(f["vertices"]) == 3]
    assert len(quad_faces) == 1115
    assert len(tri_faces) == 24
    assert project["textureUrl"].startswith("data:image/png;base64,")

    # Simulate user dragging Island #0 by (+29.6px, +14.8px) == (+20mm, +10mm) in PaperForge 2D canvas
    orig_pos_x = project["islands"][0]["position"]["x"]
    orig_pos_y = project["islands"][0]["position"]["y"]
    project["islands"][0]["position"]["x"] = orig_pos_x + 29.6
    project["islands"][0]["position"]["y"] = orig_pos_y + 14.8

    # 2. POST /api/papercraft/pdo/export
    res_out = client.post("/api/papercraft/pdo/export", json=project)
    assert res_out.status_code == 200
    assert res_out.headers["content-type"] == "application/octet-stream"
    assert "samurai_helmet_red.pdo" in res_out.headers["content-disposition"]

    exported_pdo = res_out.content
    assert exported_pdo[:10] == b"version 3\n"
    eof_sentinel = struct.unpack_from("<I", exported_pdo, len(exported_pdo) - 4)[0]
    assert eof_sentinel == 9999  # 0x0000270f Pepakura EOF sentinel

    # 3. Validate exported binary via reverse-engineered PDOParser + tail validator
    parsed_doc = parse_pdo_file(exported_pdo)
    assert parsed_doc.format_version == 6
    assert parsed_doc.total_vertices == 1611
    assert parsed_doc.total_faces == 1139
    assert len(parsed_doc.materials) == 1
    assert parsed_doc.materials[0].has_image is True
    assert parsed_doc.materials[0].image_width == 4096
    assert parsed_doc.materials[0].image_height == 4096

    # 4. Re-import exported .pdo and verify exact topology & updated 2D coordinates
    res_reimport = client.post(
        "/api/papercraft/pdo/import",
        files={"file": ("samurai_helmet_red_edited.pdo", exported_pdo, "application/octet-stream")},
    )
    assert res_reimport.status_code == 200
    reimported = res_reimport.json()
    assert reimported["modelStats"]["vertices"] == 1611
    assert len(reimported["faces"]) == 1139
    assert len(reimported["islands"]) == 85
    assert abs(reimported["islands"][0]["position"]["x"] - (orig_pos_x + 29.6)) < 0.05
    assert abs(reimported["islands"][0]["position"]["y"] - (orig_pos_y + 14.8)) < 0.05


@pytest.mark.skipif(not DICE_PDO.is_file(), reason="Sample dice.pdo not present")
def test_multi_material_dice_pdo_roundtrip() -> None:
    client = TestClient(app)
    res_in = client.post(
        "/api/papercraft/pdo/import",
        files={"file": ("dice.pdo", DICE_PDO.read_bytes(), "application/octet-stream")},
    )
    assert res_in.status_code == 200
    project = res_in.json()
    assert project["textureUrl"].startswith("data:image/png;base64,")
    assert len(project["pdoMeta"]["materials"]) == 6

    res_out = client.post("/api/papercraft/pdo/export", json=project)
    assert res_out.status_code == 200
    doc_out = parse_pdo_file(res_out.content)
    assert len(doc_out.materials) == 6
    assert all(m.has_image for m in doc_out.materials)


def test_native_paperforge_project_export_to_pdo() -> None:
    """Verify exporting a pure PaperForge model (without prior pdoMeta) produces a valid Pepakura 6 .pdo."""
    client = TestClient(app)
    payload = {
        "modelName": "PaperForge_Tetra",
        "modelStats": {
            "originalFaces": 4,
            "vertices": 4,
            "dimensionsMm": {"x": 100, "y": 100, "z": 100},
        },
        "faces": [
            {
                "id": 1,
                "partId": "part_001",
                "islandId": 1,
                "vertices": [[0, 0, 0], [1, 0, 0], [0.5, 0.866, 0]],
                "uv2D": [[10, 10], [80, 10], [45, 70]],
                "edgeTypes": ["cut", "mountain", "cut"],
                "normal": [0, 0, -1],
                "color": "#3B82F6",
            },
            {
                "id": 2,
                "partId": "part_001",
                "islandId": 1,
                "vertices": [[1, 0, 0], [0.5, 0.288, 0.816], [0.5, 0.866, 0]],
                "uv2D": [[80, 10], [115, 70], [45, 70]],
                "edgeTypes": ["cut", "cut", "mountain"],
                "normal": [0.816, 0.471, 0.333],
                "color": "#3B82F6",
            },
        ],
        "islands": [
            {
                "id": 1,
                "partId": "part_001",
                "name": "Tetra Net",
                "faceIds": [1, 2],
                "color": "#3B82F6",
                "pageIndex": 0,
                "position": {"x": 60, "y": 90},
                "rotation": 0,
                "scale": 1,
                "bounds": {"width": 120, "height": 80},
                "flaps": [
                    {
                        "edgeId": "f1_e0",
                        "points": [[10, 10], [16, 2], [74, 2], [80, 10]],
                        "label": "#1",
                    }
                ],
            }
        ],
        "parts": [
            {
                "id": "part_001",
                "name": "Tetra Net",
                "color": "#3B82F6",
                "faceCount": 2,
                "visible": True,
            }
        ],
        "paperConfig": {
            "size": "A4",
            "orientation": "portrait",
            "marginMm": 12,
            "widthMm": 297,
            "heightMm": 210,
        },
        "flapWidthMm": 5.0,
        "smoothThresholdDeg": 15,
        "textureUrl": None,
        "mtlMaterials": {},
    }

    res = client.post("/api/papercraft/pdo/export", json=payload)
    assert res.status_code == 200
    doc = parse_pdo_file(res.content)
    assert doc.total_faces == 2
    assert doc.total_vertices == 4
    tail = _extract_v6_point_flaps_and_tail(res.content, doc, 0)
    assert len(tail["face_flaps"]) == 2
