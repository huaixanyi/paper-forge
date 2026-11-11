import numpy as np
import pytest
import trimesh

from sega.protrusion_candidates import detect_protrusion_candidates, validate_separator


def neck_mesh():
    vertices, faces = [], []
    count = 16
    for z, radius in [(-3, .3), (-2, 2), (0, 2), (.5, .65), (1, .5), (3, .5), (4, .1)]:
        vertices.extend([[radius * np.cos(a), radius * np.sin(a), z]
                         for a in np.arange(count) * 2 * np.pi / count])
    for ring in range(6):
        for i in range(count):
            a, b = ring * count + i, ring * count + (i + 1) % count
            faces.extend([[a, b, b + count], [a, b + count, a + count]])
    for base in [0, 6 * count]:
        for i in range(1, count - 1):
            faces.append([base, base + i, base + i + 1])
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.fix_normals()
    return mesh


def test_closed_separator_keeps_faces_and_rejects_disconnected_patch():
    mesh = neck_mesh()
    selected = np.flatnonzero(mesh.triangles_center[:, 2] > .7).tolist()
    result = validate_separator(mesh, selected)
    assert result["valid"]
    assert len(result["boundary_edges"]) >= 3
    assert not validate_separator(mesh, list(range(len(mesh.faces))))["valid"]
    assert not validate_separator(mesh, [0, len(mesh.faces) - 1])["valid"]


def test_neck_candidates_are_repeatable_and_do_not_change_geometry():
    mesh = neck_mesh()
    original = mesh.faces.copy()
    graph = {"vertices": [[0, 0, 0], [0, 0, 4], [.1, 0, 0], [-.1, 0, 0]],
             "edges": [[0, 1], [0, 2], [0, 3]], "vertex_sources": [[], [], [], []]}
    result = detect_protrusion_candidates(mesh, graph)
    assert len(result["candidates"]) == 1
    candidate = result["candidates"][0]
    assert candidate["group_index"] == 1
    assert validate_separator(mesh, candidate["face_ids"])["valid"]
    assert np.mean(mesh.triangles_center[candidate["face_ids"], 2]) > 1
    assert detect_protrusion_candidates(mesh, graph) == result
    np.testing.assert_array_equal(mesh.faces, original)


def test_skeleton_without_branch_returns_reason_and_open_input_is_rejected():
    sphere = trimesh.creation.icosphere(subdivisions=1)
    graph = {"vertices": [[0, 0, 0], [0, 0, 1]], "edges": [[0, 1]]}
    result = detect_protrusion_candidates(sphere, graph)
    assert result["candidates"] == []
    assert result["rejected"][0]["code"] == "NO_STABLE_BRANCH"
    sphere.update_faces(np.arange(len(sphere.faces)) != 0)
    with pytest.raises(ValueError, match="CLOSED_MANIFOLD"):
        detect_protrusion_candidates(sphere, graph)


def test_monotonic_taper_is_not_a_stable_root_neck():
    mesh = neck_mesh()
    old = np.array([.3, 2, 2, .65, .5, .5, .1])
    new = np.array([2, 2, 2, 1.8, 1.6, .8, .1])
    mesh.vertices[:, :2] *= np.repeat(new / old, 16)[:, None]
    graph = {"vertices": [[0, 0, 0], [0, 0, 4], [.1, 0, 0], [-.1, 0, 0]],
             "edges": [[0, 1], [0, 2], [0, 3]]}
    assert detect_protrusion_candidates(mesh, graph)["candidates"] == []
