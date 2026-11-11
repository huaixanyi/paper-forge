from copy import deepcopy
import json
import os
import subprocess
import sys

import pytest
import trimesh
from fastapi.testclient import TestClient

from app import main, service
from sega.mesh_io import load_obj


def cube(part="original", object_id=0, offset=0, quads=False):
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
                [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
    polygons = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
                [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    if not quads:
        polygons = [tri for p in polygons for tri in ([p[0], p[1], p[2]], [p[0], p[2], p[3]])]
    return [{"id": offset + i + 10, "partId": part,
             "vertices": [vertices[v] for v in polygon],
             "vertexIndices": [offset + v for v in polygon],
             "objMetadata": {"object_id": object_id}, "objSourceFaceId": offset + i}
            for i, polygon in enumerate(polygons)]


def fake_worker(monkeypatch, labels=None, error=None):
    calls = []

    def run(path, *, timeout_seconds):
        mesh = load_obj(path)
        calls.append((deepcopy(mesh), timeout_seconds))
        if error:
            raise error
        assigned = labels(mesh) if labels else [0] * (len(mesh.faces) - 2) + [1, 1]
        return mesh, {"face_region_ids": assigned, "candidates": [{"candidate_id": "branch"}],
                      "diagnostics": {"branch_count": 3, "pruned_spur_count": 1}}, {
                          "vertices": [[0, 0, 0], [0, 0, 1]], "edges": [[0, 1]]}

    monkeypatch.setattr(service, "_segment_current_component", run)
    return calls


def assert_coverage(result, faces):
    ids = [fid for group in result["groups"] for fid in group["faceIds"]]
    assert sorted(ids) == sorted(face["id"] for face in faces)
    assert len(ids) == len(set(ids))
    assert sum(group["isMainBody"] for group in result["groups"]) == len({f["partId"] for f in faces})
    owners = {f["id"]: f["partId"] for f in faces}
    assert all(owners[fid] == group["parentPartId"] for group in result["groups"] for fid in group["faceIds"])
    assert "faces" not in result and "vertices" not in result


def test_import_never_calls_shape_segmentation(tmp_path, monkeypatch):
    path = tmp_path / "current.glb"
    path.write_bytes(b"mock input")
    mesh = trimesh.creation.icosphere(subdivisions=1)
    monkeypatch.setattr(service, "_load_any_mesh", lambda _: mesh)
    monkeypatch.setattr(service, "_format_segmentation_payload", lambda name, mesh, report, *args: report)
    calls = fake_worker(monkeypatch)
    def forbidden(*args, **kwargs):
        raise AssertionError("import ran automatic shape segmentation")
    monkeypatch.setattr(service, "segment_file", forbidden)
    report = service._segment_mesh_strict_sega(path, "current.glb")
    assert not calls
    assert report["candidates"] == []
    assert len(report["regions"]) == 1
    assert report["rejected"] == [{"code": "MANUAL_SHAPE_SEGMENTATION_ONLY"}]


def test_manual_uses_current_geometry_only_and_never_reimports(monkeypatch):
    faces = cube()
    before = deepcopy(faces)
    calls = fake_worker(monkeypatch)

    class ForbiddenActive:
        def __getattr__(self, key):
            raise AssertionError("manual segmentation touched active_upload")

    monkeypatch.setattr(service, "ACTIVE_META_FILE", ForbiddenActive())
    monkeypatch.setattr(service, "ACTIVE_UPLOAD_DIR", ForbiddenActive())
    result = service.segment_current_model({"faces": faces})
    assert faces == before
    assert len(calls) == 1
    assert len(result["groups"]) == 2
    assert result["skipped"] == []
    assert result["diagnostics"] == {
        "algorithm": "manual_sega_current_mesh", "branchCount": 3, "prunedSpurCount": 1,
        "candidateCount": 1, "groupCount": 2, "cutPolicy": "open", "skeletonNodes": 2, "skeletonEdges": 1}
    assert 0 < calls[0][1] <= 120
    assert_coverage(result, faces)


def test_quad_analysis_preserves_original_face_ids_and_input(monkeypatch):
    faces = cube(quads=True)
    before = deepcopy(faces)
    calls = fake_worker(monkeypatch)
    result = service.segment_current_model({"faces": faces})
    assert len(calls[0][0].faces) == 12
    assert len(result["groups"]) == 2
    assert faces == before
    assert_coverage(result, faces)


def test_one_polygon_cannot_be_split_by_analysis_triangles(monkeypatch):
    faces = cube(quads=True)
    fake_worker(monkeypatch, lambda mesh: [i % 2 for i in range(len(mesh.faces))])
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 1
    assert result["skipped"][0]["reason"] == "ATOMIC_REGIONS_KEPT_INTACT"
    assert_coverage(result, faces)


@pytest.mark.parametrize("atom", ["objSourceFaceId", "lockedFaceGroups"])
def test_atomic_regions_merge_all_crossed_labels(monkeypatch, atom):
    faces = cube()
    fake_worker(monkeypatch)
    payload = {"faces": faces}
    if atom == "lockedFaceGroups":
        payload[atom] = [[faces[0]["id"], faces[-1]["id"]]]
    else:
        faces[0][atom] = faces[-1][atom] = 777
    result = service.segment_current_model(payload)
    assert len(result["groups"]) == 1
    assert_coverage(result, faces)


def test_candidate_patches_do_not_merge_shape_regions_transitively(monkeypatch):
    faces = cube()
    fake_worker(monkeypatch, lambda mesh: [0] * 4 + [1] * 4 + [2] * 4)
    for start, stop in ((0, 4), (5, 8)):
        faces[start]["patchId"] = faces[stop]["patchId"] = start + 100
    before = deepcopy(faces)
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 3
    assert result["skipped"] == []
    assert faces == before
    assert_coverage(result, faces)
    locked = service.segment_current_model({"faces": faces, "lockedFaceGroups": [[10, 14], [15, 18]]})
    assert len(locked["groups"]) == 1
    assert locked["skipped"][0]["reason"] == "ATOMIC_REGIONS_KEPT_INTACT"
    assert_coverage(locked, faces)


def test_lock_merges_transitively(monkeypatch):
    faces = cube()
    fake_worker(monkeypatch, lambda mesh: [0] * 4 + [1] * 4 + [2] * 4)
    result = service.segment_current_model({"faces": faces, "lockedFaceGroups": [[10, 14], [14, 18]]})
    assert len(result["groups"]) == 1
    assert_coverage(result, faces)


def test_parts_and_obj_objects_are_analyzed_separately(monkeypatch):
    a, b = cube(), cube(part="other", object_id=1, offset=100)
    for face in a + b:
        face["patchId"] = face["objSourceFaceId"] = 42
    calls = fake_worker(monkeypatch)
    result = service.segment_current_model({"faces": a + b})
    assert len(calls) == 2
    assert len(result["groups"]) == 2
    assert_coverage(result, a + b)
    b = cube(object_id=1, offset=100)
    a = cube()
    for face in a + b:
        face["patchId"] = face["objSourceFaceId"]
    a[0]["patchId"] = b[-1]["patchId"] = 999
    result = service.segment_current_model({"faces": a + b})
    assert len(calls) == 4
    assert len(result["groups"]) == 3
    assert_coverage(result, a + b)


@pytest.mark.parametrize("kind", ["open", "winding", "nonmanifold", "worker", "no_candidates"])
def test_unsupported_part_remains_intact_with_real_reason(monkeypatch, kind):
    faces = cube()
    calls = fake_worker(monkeypatch, error=RuntimeError("worker unavailable") if kind == "worker" else None)
    if kind == "open":
        faces.pop()
    elif kind == "winding":
        faces[0]["vertices"].reverse()
        faces[0]["vertexIndices"].reverse()
    elif kind == "nonmanifold":
        duplicate = deepcopy(faces[0])
        duplicate["id"] = 999
        faces.append(duplicate)
    elif kind == "no_candidates":
        fake_worker(monkeypatch, lambda mesh: [0] * len(mesh.faces))
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 1
    assert len(result["skipped"]) == 1
    if kind == "worker":
        assert "worker unavailable" in result["skipped"][0]["reason"]
    if kind in ("open", "winding", "nonmanifold"):
        assert not calls
    assert_coverage(result, faces)


def test_failure_in_one_component_does_not_create_natural_component_parts(monkeypatch):
    faces = cube() + cube(offset=100)
    faces.pop()
    fake_worker(monkeypatch)
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 1
    assert "OPEN_OR_NONMANIFOLD" in result["skipped"][0]["reason"]
    assert_coverage(result, faces)


def test_non_obj_exact_coordinate_identity_does_not_weld_nearby_vertices(monkeypatch):
    faces = cube()
    for face in faces:
        for key in ("objMetadata", "objSourceFaceId", "vertexIndices"):
            face.pop(key)
    calls = fake_worker(monkeypatch)
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 2
    faces[0]["vertices"] = deepcopy(faces[0]["vertices"])
    faces[0]["vertices"][0][0] += 1e-10
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 1
    assert len(calls) == 1
    assert "OPEN_OR_NONMANIFOLD" in result["skipped"][0]["reason"]


def test_obj_coincident_distinct_vertex_ids_are_not_welded(monkeypatch):
    faces = cube()
    for face in faces:
        face["vertexIndices"] = [1000 + face["id"] * 3 + i for i in range(3)]
    calls = fake_worker(monkeypatch)
    result = service.segment_current_model({"faces": faces})
    assert not calls
    assert len(result["groups"]) == 1
    assert result["skipped"]


@pytest.mark.parametrize("bad", ["duplicate_face", "missing_indices", "index_count", "negative_index",
                                 "conflicting_vertex", "nan", "bool", "huge", "unknown_lock", "cross_part_lock"])
def test_rejects_invalid_boundary_input(monkeypatch, bad):
    faces = cube()
    payload = {"faces": faces}
    if bad == "duplicate_face":
        faces[-1]["id"] = faces[0]["id"]
    elif bad == "missing_indices":
        faces[0].pop("vertexIndices")
    elif bad == "index_count":
        faces[0]["vertexIndices"].pop()
    elif bad == "negative_index":
        faces[0]["vertexIndices"][0] = -1
    elif bad == "conflicting_vertex":
        faces[0]["vertices"] = deepcopy(faces[0]["vertices"])
        faces[0]["vertices"][0][0] += 0.1
    elif bad in ("nan", "bool", "huge"):
        faces[0]["vertices"] = deepcopy(faces[0]["vertices"])
        faces[0]["vertices"][0][0] = {"nan": float("nan"), "bool": True, "huge": 10 ** 1000}[bad]
    elif bad == "unknown_lock":
        payload["lockedFaceGroups"] = [[999999]]
    elif bad == "cross_part_lock":
        faces[-1]["partId"] = "other"
        payload["lockedFaceGroups"] = [[faces[0]["id"], faces[-1]["id"]]]
    calls = fake_worker(monkeypatch)
    with pytest.raises(ValueError):
        service.segment_current_model(payload)
    assert not calls


def test_triangle_correspondence_mismatch_is_not_applied(monkeypatch):
    faces = cube()
    fake_worker(monkeypatch, lambda mesh: [0, 1])
    result = service.segment_current_model({"faces": faces})
    assert len(result["groups"]) == 1
    assert "correspondence" in result["skipped"][0]["reason"]
    assert_coverage(result, faces)


def test_request_timeout_budget_is_shared_between_components(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(service.time, "monotonic", lambda: clock[0])
    calls = []

    def run(path, *, timeout_seconds):
        mesh = load_obj(path)
        calls.append(timeout_seconds)
        clock[0] += 20
        return mesh, {"face_region_ids": [0] * 10 + [1, 1], "candidates": [{}]}, {}

    monkeypatch.setattr(service, "_segment_current_component", run)
    result = service.segment_current_model({"faces": cube() + cube(offset=100)})
    assert calls == [120.0, 100.0]
    assert not result["skipped"]
    assert len(result["groups"]) == 3


def test_expired_budget_keeps_whole_part(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(service.time, "monotonic", lambda: clock[0])

    def run(path, *, timeout_seconds):
        mesh = load_obj(path)
        clock[0] += 121
        return mesh, {"face_region_ids": [0] * 10 + [1, 1], "candidates": [{}]}, {}

    monkeypatch.setattr(service, "_segment_current_component", run)
    result = service.segment_current_model({"faces": cube()})
    assert len(result["groups"]) == 1
    assert result["skipped"][0]["reason"] == "REQUEST_TIME_BUDGET_EXHAUSTED"


def test_analysis_subprocess_is_isolated_and_has_hard_timeout(tmp_path, monkeypatch):
    path = tmp_path / "current geometry.obj"
    service._write_clean_obj(trimesh.creation.icosphere(subdivisions=0), path)
    calls = []
    class Process:
        returncode = 0
        def __init__(self, command, **kwargs):
            calls.append((command, kwargs))
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def communicate(self, *, timeout):
            calls.append(timeout)
            return json.dumps({"report": {}, "skeleton": {}}), ""
    monkeypatch.setattr(service.subprocess, "Popen", Process)
    service._segment_current_component(path, 37.5)
    command, kwargs = calls[0]
    assert command[:3] == [sys.executable, "-I", "-c"]
    assert command[-3:] == [str(service.BACKEND_ROOT), str(path), "37.5"]
    assert calls[1] == 37.5
    assert kwargs["start_new_session"] == (service.os.name != "nt")


@pytest.mark.skipif(os.name != "nt", reason="Windows process-tree cleanup integration")
def test_hard_deadline_stops_only_its_analysis_process_tree(tmp_path, monkeypatch):
    pid_path = tmp_path / "child.pid"
    real_popen = subprocess.Popen
    primary = []
    script = (
        "import subprocess,sys,time; from pathlib import Path; "
        "child=subprocess.Popen([sys.executable,'-I','-c','import time;time.sleep(60)']); "
        "Path(sys.argv[1]).write_text(str(child.pid)); time.sleep(60)"
    )
    def spawn(command, **kwargs):
        if command[:3] == [sys.executable, "-I", "-c"]:
            process = real_popen([sys.executable, "-I", "-c", script, str(pid_path)], **kwargs)
            primary.append(process)
            return process
        return real_popen(command, **kwargs)
    monkeypatch.setattr(service.subprocess, "Popen", spawn)
    with pytest.raises(RuntimeError, match="REQUEST_TIME_BUDGET_EXHAUSTED"):
        service._segment_current_component(tmp_path / "unused.obj", 1.0)
    assert primary[0].poll() is not None
    child_pid = int(pid_path.read_text())
    listed = subprocess.run(["tasklist", "/FI", f"PID eq {child_pid}", "/FO", "CSV", "/NH"], capture_output=True, timeout=10)
    assert f'"{child_pid}"'.encode() not in listed.stdout


def test_api_dispatch_current_success_and_errors(monkeypatch):
    client = TestClient(main.app)
    payload = {"faces": cube(), "lockedFaceGroups": []}
    received = []
    monkeypatch.setattr(main, "segment_current_model", lambda data: received.append(data) or {"status": "success"})
    response = client.post("/api/papercraft", json={"action": "segment_current", "payload": payload})
    assert response.status_code == 200
    assert received == [payload]
    for error, status in [(ValueError("invalid IDs"), 400), (RuntimeError("service failed"), 500)]:
        def fail(data):
            raise error
        monkeypatch.setattr(main, "segment_current_model", fail)
        response = client.post("/api/papercraft", json={"action": "segment_current", "payload": payload})
        assert response.status_code == status
        assert response.json()["detail"] == str(error)
