from copy import deepcopy
import json

import pytest

from unfolder.mesh_preprocessing import prepare_mesh_topology


def _plane(offset=0.0):
    vertices = [[offset, 0, 0], [offset + 1, 0, 0], [offset + 1, 1, 0],
                [offset, 0, 0], [offset + 1, 1, 0], [offset, 1, 0]]
    return vertices, [[0, 1, 2], [3, 4, 5]]


def _cube():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
                [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
    faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
             [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    return vertices, faces


def _soup(vertices, faces):
    points, triangles = [], []
    for face in faces:
        for corner in range(1, len(face) - 1):
            triangles.append(list(range(len(points), len(points) + 3)))
            points.extend([list(vertices[face[0]]), list(vertices[face[corner]]), list(vertices[face[corner + 1]])])
    return points, triangles


def _join_meshes(*meshes):
    vertices, faces = [], []
    for points, polygons in meshes:
        faces.extend([[vertex + len(vertices) for vertex in face] for face in polygons])
        vertices.extend(deepcopy(points))
    return vertices, faces


def _assert_report_consistent(result):
    report = result["report"]
    assert report["candidate_edge_pairs"] == report["repaired_edge_pairs"] + report["rejected_edge_pairs"]
    assert sum(report["rejected_reasons"].values()) == report["rejected_edge_pairs"]
    assert report["schema_version"] == 1
    assert report["policy"] == "exact_boundary_edges"
    json.dumps(result)


def test_indexed_cube_is_an_exact_identity_operation():
    vertices, faces = _cube()
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["vertex_map"] == list(range(8))
    assert result["report"]["changed"] is False
    assert result["report"]["boundary_edges_before"] == 0
    assert result["report"]["candidate_edge_pairs"] == 0
    _assert_report_consistent(result)


def test_triangle_soup_plane_repairs_only_the_shared_edge_without_mutation():
    vertices, faces = _plane()
    before = deepcopy((vertices, faces))
    result = prepare_mesh_topology(vertices, faces)
    assert (vertices, faces) == before
    assert result["faces"] == [[0, 1, 2], [0, 2, 5]]
    assert result["vertex_map"] == [0, 1, 2, 0, 2, 5]
    assert result["report"]["merged_vertex_count"] == 2
    assert result["report"]["repaired_edge_pairs"] == 1
    assert result["report"]["boundary_edges_before"] == 6
    assert result["report"]["boundary_edges_after"] == 4
    for original, working in zip(faces, result["faces"]):
        assert [vertices[v] for v in original] == [vertices[v] for v in working]
    _assert_report_consistent(result)


def test_native_polygon_corners_and_face_order_are_not_triangulated_or_merged():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
                [1, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0]]
    faces = [[0, 1, 2, 3], [4, 5, 6, 7]]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] == [[0, 1, 2, 3], [1, 5, 6, 2]]
    assert [len(face) for face in result["faces"]] == [4, 4]
    assert result["report"]["repaired_edge_pairs"] == 1
    assert result["report"]["boundary_edges_after"] == 6
    _assert_report_consistent(result)


def test_triangle_soup_cube_recovers_a_closed_mesh_and_is_idempotent():
    vertices, faces = _soup(*_cube())
    result = prepare_mesh_topology(vertices, faces)
    assert len(set(v for face in result["faces"] for v in face)) == 8
    assert result["report"]["repaired_edge_pairs"] == 18
    assert result["report"]["boundary_edges_before"] == 36
    assert result["report"]["boundary_edges_after"] == 0
    second = prepare_mesh_topology(vertices, result["faces"])
    assert second["faces"] is result["faces"]
    assert second["report"]["changed"] is False
    assert result == prepare_mesh_topology(vertices, faces)
    _assert_report_consistent(result)
    _assert_report_consistent(second)


def test_object_scopes_prevent_new_connections():
    vertices, faces = _plane()
    result = prepare_mesh_topology(vertices, faces, ["left", "right"])
    assert result["faces"] is faces
    assert result["report"]["changed"] is False


def test_each_object_can_repair_its_own_coincident_soup_independently():
    vertices, faces = _join_meshes(_plane(), _plane())
    result = prepare_mesh_topology(vertices, faces, [0, 0, 1, 1])
    assert result["report"]["repaired_edge_pairs"] == 2
    assert result["faces"][:2] == [[0, 1, 2], [0, 2, 5]]
    assert result["faces"][2:] == [[6, 7, 8], [6, 8, 11]]


def test_existing_cross_object_shared_vertices_cannot_leak_a_new_merge():
    vertices, faces = _plane()
    vertices.extend([[0, 0, 1], [-1, 0, 1]])
    faces.append([0, 6, 7])
    result = prepare_mesh_topology(vertices, faces, [0, 0, 1])
    assert result["faces"] is faces
    assert result["report"]["rejected_reasons"] == {"scope_boundary": 1}
    _assert_report_consistent(result)


def test_nearby_positions_are_never_rounded_or_snapped():
    vertices, faces = _plane()
    vertices[3][0] += 1e-12
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["vertex_map"] == list(range(6))


def test_signed_zero_coordinates_match_exactly():
    vertices, faces = _plane()
    vertices[3] = [-0.0, -0.0, -0.0]
    result = prepare_mesh_topology(vertices, faces)
    assert result["report"]["repaired_edge_pairs"] == 1


def test_point_contacts_do_not_weld_surface_fans():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0], [-1, 0, 0], [0, -1, 0]]
    faces = [[0, 1, 2], [3, 4, 5]]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["candidate_edge_pairs"] == 0


def test_same_direction_edges_are_not_welded():
    vertices, faces = _plane()
    faces[1].reverse()
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["rejected_reasons"] == {"winding_conflict": 1}
    _assert_report_consistent(result)


@pytest.mark.parametrize("reverse", [False, True])
def test_identical_and_back_to_back_faces_are_preserved(reverse):
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0]] * 2
    faces = [[0, 1, 2], [3, 4, 5]]
    if reverse:
        faces[1].reverse()
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["repaired_edge_pairs"] == 0
    _assert_report_consistent(result)


def test_three_geometric_edge_uses_are_ambiguous():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0],
                [1, 0, 0], [0, 0, 0], [0, -1, 0],
                [0, 0, 0], [1, 0, 0], [0, 0, 1]]
    faces = [[0, 1, 2], [3, 4, 5], [6, 7, 8]]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["rejected_reasons"] == {"ambiguous_edge": 3}
    _assert_report_consistent(result)


def test_existing_shared_edge_is_not_expanded_to_a_third_face():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0],
                [0, 0, 0], [1, 0, 0], [0, 0, 1]]
    faces = [[0, 1, 2], [1, 0, 3], [4, 5, 6]]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["repaired_edge_pairs"] == 0


def test_transitive_vertex_merges_cannot_expand_an_existing_shared_edge():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0],
                [0, 0, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], [-1, 0, 1],
                [0, -1, 0], [2, 0, 1]]
    faces = [[0, 1, 2], [1, 0, 3], [4, 5, 6], [4, 7, 8], [5, 9, 10]]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["candidate_edge_pairs"] == 2
    assert result["report"]["rejected_reasons"] == {"existing_edge_changed": 2}
    _assert_report_consistent(result)


@pytest.mark.parametrize("unsafe_upper", [False, True])
@pytest.mark.parametrize("reverse_order", [False, True])
def test_independent_batches_can_share_an_unchanged_edge(unsafe_upper, reverse_order):
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
                [0, -1, 0], [1, -1, 0], [0, 1, 0], [1, 1, 0], [0.5, 2, 0],
                [1, -1, 0], [0, -1, 0], [0.5, -2, 0]]
    faces = [[0, 1, 2, 3], [1, 0, 4, 5], [6, 7, 8], [9, 10, 11]]
    expected = [[0, 1, 2, 3], [1, 0, 4, 5], [3, 2, 8], [5, 4, 11]]
    if unsafe_upper:
        vertices.extend([[-1, 1, 1], [-1, 1, 2]])
        faces.append([6, 12, 13])
        expected[2] = [6, 7, 8]
        expected.append([6, 12, 13])
    if reverse_order:
        faces.reverse()
        expected.reverse()
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] == expected
    assert result["report"]["repaired_edge_pairs"] == (1 if unsafe_upper else 2)
    assert result["report"]["rejected_reasons"] == ({"disconnected_vertex_fan": 1} if unsafe_upper else {})
    assert result["report"]["boundary_edges_after"] == (13 if unsafe_upper else 8)
    assert len({tuple(sorted(face)) for face in result["faces"]}) == len(faces)
    shared = [(fid, corner) for fid, face in enumerate(faces) for corner, u in enumerate(face)
              if {u, face[(corner + 1) % len(face)]} == {0, 1}]
    for fid, corner in shared:
        working = result["faces"][fid]
        assert (working[corner], working[(corner + 1) % len(working)]) == (
            faces[fid][corner], faces[fid][(corner + 1) % len(faces[fid])])
    assert len(shared) == 2
    _assert_report_consistent(result)


def test_degenerate_faces_are_preserved_but_not_used_for_repair():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0], [2, 0, 0]]
    faces = [[0, 1, 2], [3, 4, 5]]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["rejected_reasons"] == {"degenerate_face": 1}
    _assert_report_consistent(result)


def test_unsafe_vertex_fan_batch_does_not_block_an_independent_safe_mesh():
    vertices, faces = _plane()
    vertices.extend([[-1, 0, 1], [0, -1, 1]])
    faces.append([0, 6, 7])
    unsafe = (vertices, faces)
    vertices, faces = _join_meshes(unsafe, _plane(10))
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"][:3] == faces[:3]
    assert result["faces"][3:] == [[8, 9, 10], [8, 10, 13]]
    assert result["report"]["repaired_edge_pairs"] == 1
    assert result["report"]["rejected_reasons"] == {"disconnected_vertex_fan": 1}
    _assert_report_consistent(result)


def test_preexisting_nonmanifold_mesh_is_preserved_while_another_mesh_repairs():
    bad = ([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]],
           [[0, 1, 2], [1, 0, 3], [0, 1, 4]])
    vertices, faces = _join_meshes(bad, _plane(10))
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"][:3] == faces[:3]
    assert result["faces"][3:] == [[5, 6, 7], [5, 7, 10]]
    assert result["report"]["repaired_edge_pairs"] == 1
    _assert_report_consistent(result)


def test_coincident_independent_closed_shells_are_never_welded():
    vertices, faces = _join_meshes(_cube(), _cube())
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["report"]["changed"] is False


@pytest.mark.parametrize("scale", [1e-200, 1e-12, 1, 1e12, 1e200])
def test_exact_repair_is_invariant_to_model_units(scale):
    vertices, faces = _plane()
    vertices = [[value * scale for value in point] for point in vertices]
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] == [[0, 1, 2], [0, 2, 5]]
    assert result["report"]["repaired_edge_pairs"] == 1
    _assert_report_consistent(result)


def test_empty_mesh_is_unchanged():
    vertices, faces = [], []
    result = prepare_mesh_topology(vertices, faces)
    assert result["faces"] is faces
    assert result["vertex_map"] == []
    assert result["report"]["changed"] is False
    _assert_report_consistent(result)


@pytest.mark.parametrize("vertices, faces, scopes", [
    ([[0, 0, float("nan")]], [], None),
    ([[0, 0, float("inf")]], [], None),
    ([[0, 0]], [], None),
    ([[0, 0, 0]], [[-1]], None),
    ([[0, 0, 0]], [[1]], None),
    ([[0, 0, 0]], [[0]], []),
    ([[0, 0, 0]], [[0]], [None]),
])
def test_invalid_geometry_contract_is_rejected(vertices, faces, scopes):
    with pytest.raises(ValueError):
        prepare_mesh_topology(vertices, faces, scopes)
