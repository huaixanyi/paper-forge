from copy import deepcopy

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import main, service
from unfolder.obj_manufacturing_patches import PartitionParameters, partition_obj_manufacturing_patches
from unfolder.obj_patches import parse_obj
from unfolder.obj_structure import _Topology
from unfolder.obj_structure_network import build_obj_structure_network


STRIP = """v 0 0 0
v 1 0 0
v 2 0 0
v 0 1 0
v 1 1 0
v 2 1 0
o shell
f 1 2 5 4
f 2 3 6 5
"""


def payload(parts=("body", "leg")):
    mesh = parse_obj(STRIP)
    ids = [101, 250, 900, 1300, 1990, 3000]
    return {
        "faces": [{"id": fid, "partId": part, "objSourceFaceId": source,
                   "objMetadata": {"object_id": 7},
                   "vertexIndices": [ids[v] for v in polygon],
                   "vertices": [mesh.vertices[v] for v in polygon]}
                  for fid, source, part, polygon in zip((11, 37), (83, 91), parts, mesh.faces)],
        "mmPerWorldUnit": 100.0,
        "planarToleranceMm": 0.1,
        "seamEdges": [],
    }


def test_part_boundary_blocks_fans_structure_and_both_partitions():
    mesh = parse_obj(STRIP)
    loose = PartitionParameters(target_patch_count=1, boundary_confidence=1)
    baseline = partition_obj_manufacturing_patches(mesh, loose)
    assert len(baseline["structured"]["patches"]) == 1
    mesh.part_ids = ["body", "leg"]
    topology = _Topology(mesh)
    eid = topology.edge_ids[(1, 4)]
    assert topology.edges[eid]["status"] == "part_boundary"
    assert topology.sectors[1, 0] != topology.sectors[1, 1]
    network = build_obj_structure_network(mesh)
    assert network["edges"][eid]["status"] == "part_boundary"
    assert network["summary"]["edge_status_counts"]["part_boundary"] == 1
    result = partition_obj_manufacturing_patches(mesh, loose)
    for variant in ("structured", "control"):
        patches = result[variant]["patches"]
        assert len(patches) == 2
        assert {p["part_id"] for p in patches} == {"body", "leg"}
        edge = result[variant]["edges"][eid]
        assert edge["role"] == "part_boundary" and edge["is_partition_boundary"]
        assert len(edge["patch_ids"]) == 2
        assert all(len({mesh.part_ids[fid] for fid in p["face_ids"]}) == 1 for p in patches)


def test_current_geometry_mapping_scale_and_payload_are_preserved(monkeypatch):
    request = payload()
    before = deepcopy(request)

    def forbidden(*args, **kwargs):
        raise AssertionError("Patch recognition must not run shape segmentation or reimport")

    monkeypatch.setattr(service, "segment_current_model", forbidden)
    monkeypatch.setattr(service, "segment_uploaded_file", forbidden)
    monkeypatch.setattr(service, "recognize_obj_manufacturing_patches", forbidden)
    result = service.recognize_current_part_patches(request)
    assert request == before
    assert result["status"] == "success"
    assert "vertices" not in result and "faces" not in result and "parts" not in result
    assignments = {entry["faceId"]: entry for entry in result["assignments"]}
    assert set(assignments) == {11, 37}
    report = result["objManufacturing"]
    assert report["model_span_mm"] == 200
    assert report["summary"]["recognition_scope"] == "current_parts"
    assert report["summary"]["part_count"] == 2
    assert report["summary"]["part_boundary_edge_count"] == 1
    patches = {p["id"]: p for p in report["patches"]}
    assert len(patches) == len(report["patches"])
    for face in request["faces"]:
        assignment = assignments[face["id"]]
        patch = patches[assignment["patchId"]]
        assert patch["part_id"] == face["partId"]
        assert patch["face_ids"] == [face["id"] - 1]
        assert patch["source_face_ids"] == [face["objSourceFaceId"]]
        assert assignment["patchKind"] == patch["kind"]
        assert assignment["patchToleranceMm"] == 0.1
        for loop in patch["boundary_loops"]:
            assert set(loop["vertex_ids"]) <= set(face["vertexIndices"])
            assert loop["length_mm"] == pytest.approx(400)
            assert loop["vertex_ids"][0] == loop["vertex_ids"][-1]
    edge = next(edge for edge in report["edges"] if edge["role"] == "part_boundary")
    assert edge["vertex_ids"] == [250, 1990]
    assert edge["face_ids"] == [10, 36]
    assert {row[0] for row in edge["halfedges"]} == {10, 36}
    assert all(set(row[1:]) == {250, 1990} for row in edge["halfedges"])


def test_one_part_requires_no_prior_segmentation_and_manual_seams_survive():
    request = payload(("shell", "shell"))
    request["seamEdges"] = [[250, 1990]]
    result = service.recognize_current_part_patches(request)
    assert {p["part_id"] for p in result["objManufacturing"]["patches"]} == {"shell"}
    seam = next(edge for edge in result["objManufacturing"]["edges"] if edge["vertex_ids"] == [250, 1990])
    assert seam["role"] == "manual_seam"
    assert seam["is_partition_boundary"]
    assert result["objManufacturing"]["summary"]["part_count"] == 1


def test_manual_seam_on_part_boundary_keeps_both_meanings():
    request = payload()
    request["seamEdges"] = [[250, 1990]]
    report = service.recognize_current_part_patches(request)["objManufacturing"]
    edge = next(edge for edge in report["edges"] if edge["vertex_ids"] == [250, 1990])
    assert edge["status"] == "part_boundary"
    assert edge["role"] == "manual_seam" and edge["is_partition_boundary"]
    assert len(edge["patch_ids"]) == 2


def test_coincident_distinct_vertices_do_not_weld():
    request = payload(("shell", "shell"))
    request["faces"][1]["vertexIndices"] = [v + 4000 for v in request["faces"][1]["vertexIndices"]]
    result = service.recognize_current_part_patches(request)
    assert len(result["objManufacturing"]["edges"]) == 8
    assert all(edge["status"] == "boundary" for edge in result["objManufacturing"]["edges"])
    assert len(result["objManufacturing"]["patches"]) == 2


def test_nonplanar_source_triangulation_keeps_original_source_and_atomicity():
    mesh = parse_obj("v 0 0 0\nv 1 0 0\nv 1 1 0.4\nv 0 1 0\nf 1 2 3 4\n")
    assert len(mesh.faces) == 2
    request = {"faces": [{"id": 19 + i * 13, "partId": "shell", "objSourceFaceId": 999,
                           "objMetadata": {"object_id": 0}, "vertexIndices": face,
                           "vertices": [mesh.vertices[v] for v in face]}
                          for i, face in enumerate(mesh.faces)], "mmPerWorldUnit": 100}
    result = service.recognize_current_part_patches(request)
    assert len({a["patchId"] for a in result["assignments"]}) == 1
    patch = result["objManufacturing"]["patches"][0]
    assert patch["source_face_ids"] == [999]
    assert patch["face_ids"] == [18, 31]
    diagonal = next(e for e in result["objManufacturing"]["edges"] if e["status"] == "tessellation_diagonal")
    assert not diagonal["is_partition_boundary"]
    request["faces"][1]["partId"] = "other"
    with pytest.raises(ValueError, match="source face cannot cross parts"):
        service.recognize_current_part_patches(request)
    mesh.part_ids = ["body", "leg"]
    with pytest.raises(ValueError, match="source face cannot cross parts"):
        partition_obj_manufacturing_patches(mesh)


@pytest.mark.parametrize("mutate", [
    lambda p: p.update(faces=[]),
    lambda p: p.update(mmPerWorldUnit=0),
    lambda p: p.update(planarToleranceMm=float("inf")),
    lambda p: p["faces"][1].update(id=11),
    lambda p: p["faces"][0].update(partId=""),
    lambda p: p["faces"][0].pop("objSourceFaceId"),
    lambda p: p["faces"][0].update(vertexIndices=[1, 2]),
    lambda p: p["faces"][0].update(vertexIndices=[101, 101, 1990, 1300]),
    lambda p: p["faces"][0]["vertices"][1].__setitem__(0, float("nan")),
    lambda p: p["faces"][1]["vertices"].__setitem__(0, [9, 9, 9]),
    lambda p: p.update(seamEdges=[[101, 3000]]),
    lambda p: p.update(seamEdges=[[101, 99999]]),
    lambda p: p["faces"][0].update(objMetadata={"object_id": True}),
])
def test_invalid_input_never_changes_payload(mutate):
    request = payload()
    mutate(request)
    before = deepcopy(request)
    with pytest.raises(ValueError):
        service.recognize_current_part_patches(request)
    for current, previous in zip(request.get("faces", []), before.get("faces", [])):
        if "vertices" in current:
            assert np.array_equal(current["vertices"], previous["vertices"], equal_nan=True)


@pytest.mark.parametrize("value", [None, [], "invalid", 0])
def test_payload_requires_an_object(value):
    with pytest.raises(ValueError, match="payload must be an object"):
        service.recognize_current_part_patches(value)


def test_part_boundaries_do_not_hide_topology_conflicts():
    mesh = parse_obj(STRIP)
    mesh.faces[1].reverse()
    mesh.part_ids = ["body", "leg"]
    topology = _Topology(mesh)
    assert topology.edges[topology.edge_ids[(1, 4)]]["status"] == "winding_conflict"
    mesh.faces.append(mesh.faces[0][:])
    mesh.metadata.append(dict(mesh.metadata[0]))
    mesh.part_ids.append("third")
    topology = _Topology(mesh)
    assert topology.edges[topology.edge_ids[(1, 4)]]["status"] == "nonmanifold"


def test_dispatch_and_validation_errors():
    client = TestClient(main.app)
    response = client.post("/api/papercraft", json={"action": "recognize_part_patches", "payload": payload()})
    assert response.status_code == 200
    assert response.json()["status"] == "success"
    invalid = client.post("/api/papercraft", json={"action": "recognize_part_patches", "payload": {"faces": []}})
    assert invalid.status_code == 400
    assert "faces" in invalid.json()["detail"]
