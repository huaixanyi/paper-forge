import json
import subprocess
import os
from pathlib import Path

import pytest

from sega.protrusion_worker import ProtrusionSkeletonWorker, ProtrusionWorkerError


GRAPH = {
    "vertices": [[0, 0, 0], [1, 0, 0]],
    "edges": [[0, 1]],
    "vertex_sources": [[0, 1], [2, 3]],
}


def worker_fixture(tmp_path, monkeypatch, response=None, returncode=0, stderr=""):
    executable = tmp_path / "mmesh-protrusion-worker.exe"
    executable.touch()
    mesh = tmp_path / "input mesh.obj"
    mesh.write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\n", encoding="utf-8")
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, returncode, json.dumps(GRAPH if response is None else response), stderr)

    monkeypatch.setattr(subprocess, "run", run)
    return ProtrusionSkeletonWorker(executable, timeout_seconds=7), mesh, calls


def test_validated_graph_and_argument_boundaries(tmp_path, monkeypatch):
    worker, mesh, calls = worker_fixture(tmp_path, monkeypatch)
    assert worker.skeletonize_mesh(mesh) == GRAPH
    assert calls[0][0] == [str(worker.executable), str(mesh)]
    assert calls[0][1]["timeout"] == 7


@pytest.mark.parametrize("response", [
    [], {}, {**GRAPH, "vertices": []},
    {**GRAPH, "vertices": [[float("nan"), 0, 0], [1, 0, 0]]},
    {**GRAPH, "vertices": [[float("inf"), 0, 0], [1, 0, 0]]},
    {**GRAPH, "vertices": [[True, 0, 0], [1, 0, 0]]},
    {**GRAPH, "edges": [[0, 2]]}, {**GRAPH, "edges": [[0, -1]]},
    {**GRAPH, "edges": [[0, 0]]}, {**GRAPH, "edges": [[0.0, 1]]},
    {**GRAPH, "edges": [[0, 1], [1, 0]]},
    {**GRAPH, "vertex_sources": [[0]]},
    {**GRAPH, "vertex_sources": [[-1], [2]]},
    {**GRAPH, "vertex_sources": [[True], [2]]},
    {**GRAPH, "vertex_sources": [[0, 0], [2]]},
    {**GRAPH, "vertex_sources": [[0, 1], [1, 3]]},
    {**GRAPH, "vertex_sources": [[0, 1], [2, 99999999]]},
    {**GRAPH, "vertex_sources": [[0, 1], [2]]},
])
def test_rejects_malformed_graph(tmp_path, monkeypatch, response):
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch, response=response)
    with pytest.raises(ProtrusionWorkerError, match="invalid response"):
        worker.skeletonize_mesh(mesh)


def test_empty_source_correspondences_are_valid(tmp_path, monkeypatch):
    graph = {**GRAPH, "vertex_sources": [[], [0, 1, 2, 3]]}
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch, response=graph)
    assert worker.skeletonize_mesh(mesh) == graph


def test_missing_worker_raises_actionable_error(tmp_path):
    with pytest.raises(ProtrusionWorkerError, match="unavailable"):
        ProtrusionSkeletonWorker(tmp_path / "missing.exe").skeletonize_mesh(tmp_path / "mesh.obj")


def test_missing_input_is_not_spawned(tmp_path, monkeypatch):
    worker, mesh, calls = worker_fixture(tmp_path, monkeypatch)
    mesh.unlink()
    with pytest.raises(ProtrusionWorkerError, match="mesh.*exist"):
        worker.skeletonize_mesh(mesh)
    assert not calls


def test_failure_includes_worker_diagnostic(tmp_path, monkeypatch):
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch, returncode=2, stderr="input must be closed")
    with pytest.raises(ProtrusionWorkerError, match="input must be closed"):
        worker.skeletonize_mesh(mesh)


def test_timeout_is_reported(tmp_path, monkeypatch):
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch)

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired(args[0], kwargs["timeout"])

    monkeypatch.setattr(subprocess, "run", timeout)
    with pytest.raises(ProtrusionWorkerError, match="timed out"):
        worker.skeletonize_mesh(mesh)


def test_invalid_json_is_reported(tmp_path, monkeypatch):
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch)
    monkeypatch.setattr(subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess(a[0], 0, "not-json", ""))
    with pytest.raises(ProtrusionWorkerError, match="invalid response"):
        worker.skeletonize_mesh(mesh)


def test_startup_os_error_is_reported(tmp_path, monkeypatch):
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch)

    def fail(*args, **kwargs):
        raise OSError("loader missing")

    monkeypatch.setattr(subprocess, "run", fail)
    with pytest.raises(ProtrusionWorkerError, match="loader missing"):
        worker.skeletonize_mesh(mesh)


def test_environment_path_overrides_default(monkeypatch, tmp_path):
    path = tmp_path / "custom.exe"
    monkeypatch.setenv("MMESH_PROTRUSION_WORKER", str(path))
    assert ProtrusionSkeletonWorker().executable == path


def test_default_discovery_is_independent_of_cwd(monkeypatch, tmp_path):
    monkeypatch.delenv("MMESH_PROTRUSION_WORKER", raising=False)
    first = ProtrusionSkeletonWorker().executable
    monkeypatch.chdir(tmp_path)
    assert ProtrusionSkeletonWorker().executable == first
    assert "cgal-worker" in first.parts


def test_native_executable_on_path_precedes_repository_elf(monkeypatch, tmp_path):
    import shutil

    native_path = tmp_path / "mmesh-protrusion-worker.exe"
    monkeypatch.delenv("MMESH_PROTRUSION_WORKER", raising=False)
    monkeypatch.setattr(shutil, "which", lambda name: str(native_path))
    monkeypatch.setattr(Path, "is_file", lambda path: path == native_path or path.name == "mmesh-protrusion-worker")
    assert ProtrusionSkeletonWorker().executable == native_path


def test_source_vertex_count_uses_obj_vertex_records_only(tmp_path, monkeypatch):
    worker, mesh, _ = worker_fixture(tmp_path, monkeypatch)
    mesh.write_text("# v 9 9 9\n v 0 0 0\nv\t1 0 0\nv 0 1 0\nv 0 0 1\nvt 0 0\nvn 0 0 1\n", encoding="utf-8")
    assert worker.skeletonize_mesh(mesh) == GRAPH


def test_windows_to_wsl_drive_path():
    assert ProtrusionSkeletonWorker._wsl_path(Path("D:/model-paper-open/input mesh.obj")) == "/mnt/d/model-paper-open/input mesh.obj"


@pytest.mark.parametrize("timeout", [0, -1, float("inf"), float("nan")])
def test_timeout_must_be_positive_and_finite(timeout):
    with pytest.raises(ValueError, match="timeout"):
        ProtrusionSkeletonWorker(timeout_seconds=timeout)


def built_worker():
    worker = ProtrusionSkeletonWorker(timeout_seconds=120)
    if not worker.executable.is_file() and not os.environ.get("MMESH_REQUIRE_SKELETON_WORKER"):
        pytest.skip("build cgal-worker to run CGAL integration tests")
    return worker


def test_actual_worker_extracts_branch_graph_with_source_correspondence(tmp_path):
    worker = built_worker()
    import numpy as np
    import trimesh
    measure = pytest.importorskip("skimage.measure")

    # Smooth union of three capped tubes meeting in a central body.
    axis = np.linspace(-3.2, 3.2, 37)
    points = np.stack(np.meshgrid(axis, axis, axis, indexing="ij"), axis=-1)
    distances = []
    for tip in ([0, 0, -2.6], [-2.3, 0, 1.8], [2.3, 0, 1.8]):
        endpoint = np.asarray(tip)
        projection = np.clip((points @ endpoint) / (endpoint @ endpoint), 0, 1)
        distances.append(np.linalg.norm(points - projection[..., None] * endpoint, axis=-1) - 0.43)
    field = np.minimum.reduce(distances)
    vertices, faces, _, _ = measure.marching_cubes(field, level=0)
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    assert mesh.is_watertight
    path = tmp_path / "branching mesh.obj"
    mesh.export(path)
    graph = worker.skeletonize_mesh(path)
    degree = np.bincount(np.asarray(graph["edges"]).ravel(), minlength=len(graph["vertices"]))
    assert (degree >= 3).any(), "three arms must meet in a skeleton branch"
    source_ids = [index for group in graph["vertex_sources"] for index in group]
    assert sorted(source_ids) == list(range(len(mesh.vertices)))


@pytest.mark.parametrize("obj, diagnostic", [
    ("", "empty"),
    ("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "closed"),
    ("v nan 0 0\n", "finite"),
    ("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 99\n", "index"),
    ("v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 -1 0\nv 0 0 1\nf 1 2 3\nf 2 1 4\nf 1 2 5\n", "manifold"),
])
def test_actual_worker_rejects_invalid_surface(tmp_path, obj, diagnostic):
    worker = built_worker()
    path = tmp_path / "invalid.obj"
    path.write_text(obj, encoding="utf-8")
    with pytest.raises(ProtrusionWorkerError, match=diagnostic):
        worker.skeletonize_mesh(path)


@pytest.mark.skipif(os.name != "nt", reason="Windows-to-WSL subprocess contract")
def test_wsl_command_keeps_paths_separate_and_bounds_linux_process(tmp_path, monkeypatch):
    worker, mesh, calls = worker_fixture(tmp_path, monkeypatch)
    binary = tmp_path / "mmesh-protrusion-worker"
    binary.touch()
    worker.executable = binary
    monkeypatch.setenv("MMESH_PROTRUSION_WSL_DISTRO", "Ubuntu-22.04")
    assert worker.skeletonize_mesh(mesh) == GRAPH
    command, options = calls[0]
    assert command == [
        "wsl.exe", "--distribution", "Ubuntu-22.04", "--exec", "timeout",
        "--signal=TERM", "--kill-after=5", "7", worker._wsl_path(binary), worker._wsl_path(mesh),
    ]
    assert options["timeout"] == 17


@pytest.mark.skipif(os.name != "nt", reason="Windows-to-WSL timeout integration")
def test_actual_wsl_worker_timeout(tmp_path):
    worker = built_worker()
    if worker.executable.suffix.lower() == ".exe":
        pytest.skip("using native Windows worker")
    slow = tmp_path / "slow-worker"
    slow.write_bytes(b"#!/bin/sh\nsleep 20\n")
    mesh = tmp_path / "input.obj"
    mesh.write_text("v 0 0 0\n", encoding="utf-8")
    with pytest.raises(ProtrusionWorkerError, match="timed out"):
        ProtrusionSkeletonWorker(slow, timeout_seconds=0.1).skeletonize_mesh(mesh)
