import math

import numpy as np
import pytest
import trimesh

from app import service
from unfolder import geom as g
from unfolder.obj_patches import parse_obj, recognize_obj_patches, triangulate_polygon
from unfolder.part_unfolder import unfold_segmented_parts
from unfolder.unfold import KIND_CUT, KIND_FOLD, unfold


def obj_text(vertices, faces):
    return "\n".join([*("v " + " ".join(map(str, v)) for v in vertices), *("f " + " ".join(str(i + 1) for i in face) for face in faces)])


def cube_faces():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
    faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    return vertices, faces


def grid(width, height, missing=()):
    vertices = [[x, y, 0] for y in range(height + 1) for x in range(width + 1)]
    faces = []
    for y in range(height):
        for x in range(width):
            if (x, y) in missing:
                continue
            a, b = y * (width + 1) + x, y * (width + 1) + x + 1
            c, d = a + width + 1, b + width + 1
            faces.extend([[a, b, d], [a, d, c]])
    return vertices, faces


def assert_partition(data):
    ids = [fid for patch in data["obj_patches"] for fid in patch["face_ids"]]
    assert sorted(ids) == list(range(len(data["faces"])))
    assert all(p["max_error_mm"] <= 0.100000001 for p in data["obj_patches"])
    assert all(p["max_edge_error_mm"] <= 0.100000001 for p in data["obj_patches"])


def atomic_result(data):
    return unfold(data["vertices"], data["faces"], face_groups=data["obj_patches"])


def test_native_cube_keeps_six_quads_and_source_identity():
    vertices, faces = cube_faces()
    data = recognize_obj_patches(obj_text(vertices, faces))
    assert data["vertices"] == vertices
    assert data["faces"] == faces
    assert data["obj_source_faces"] == faces
    assert data["obj_face_sources"] == list(range(6))
    assert len(data["obj_patches"]) == 6
    assert_partition(data)


def test_triangulated_cube_has_six_patches_without_destroying_twelve_faces():
    vertices, native = cube_faces()
    faces = [tri for f in native for tri in ([f[0], f[1], f[2]], [f[0], f[2], f[3]])]
    data = recognize_obj_patches(obj_text(vertices, faces))
    assert data["faces"] == faces
    assert len(data["obj_patches"]) == 6
    assert sorted(len(p["face_ids"]) for p in data["obj_patches"]) == [2] * 6
    res = atomic_result(data)
    assert all(res.edges[tuple(edge)].kind == KIND_FOLD for p in data["obj_patches"] for edge in p["internal_edges"])
    assert_partition(data)


def test_mixed_quad_and_triangles_all_participate_in_recognition():
    vertices, native = cube_faces()
    faces = [native[0], *[tri for f in native[1:] for tri in ([f[0], f[1], f[2]], [f[0], f[2], f[3]])]]
    data = recognize_obj_patches(obj_text(vertices, faces))
    assert len(data["faces"]) == 11
    assert len(data["obj_patches"]) == 6
    assert_partition(data)


def test_dense_plane_is_one_atomic_patch_including_internal_cycles():
    vertices, faces = grid(8, 8)
    data = recognize_obj_patches(obj_text(vertices, faces))
    assert len(data["obj_patches"]) == 1
    assert len(data["obj_patches"][0]["boundary_loops"]) == 1
    assert len(data["obj_patches"][0]["internal_edges"]) > len(faces) - 1
    res = atomic_result(data)
    assert len(res.islands) == 1
    assert len(res.islands[0].order) == len(faces)
    assert not any(edge.kind == KIND_CUT for edge in res.edges.values())
    assert res.glue_count == 0
    report, _ = service._build_polyhedral_component_report(faces, "plane.obj", "test")
    output = unfold_segmented_parts(vertices, faces, report, obj_patches=data["obj_patches"], model_span_mm=250)
    assert len(output["face_uvs"]) == len(faces)
    assert len(output["parts"][0]["sub_islands"]) == 1
    assert output["parts"][0]["flaps"] == []
    assert sum(sum(flags) for flags in output["face_fold_line_hidden"].values()) == 2 * len(data["obj_patches"][0]["internal_edges"])
    assert_partition(data)


@pytest.mark.parametrize("scale", [1e-12, 1e-6, 1e6])
def test_obj_units_do_not_change_physical_size_or_drop_small_faces(scale):
    vertices, faces = grid(2, 2)
    vertices = [[value * scale for value in vertex] for vertex in vertices]
    data = recognize_obj_patches(obj_text(vertices, faces))
    report, _ = service._build_polyhedral_component_report(faces, "scaled.obj", "test")
    output = unfold_segmented_parts(vertices, faces, report, obj_patches=data["obj_patches"], model_span_mm=250)
    assert len(output["face_uvs"]) == len(faces)
    assert len(output["parts"][0]["sub_islands"]) == 1
    assert output["parts"][0]["flaps"] == []
    coords = [p for poly in output["face_uvs"].values() for p in poly]
    assert max(p[0] for p in coords) - min(p[0] for p in coords) == pytest.approx(370)


def test_planar_hole_keeps_two_boundary_loops_and_stays_open():
    vertices, faces = grid(3, 3, missing={(1, 1)})
    data = recognize_obj_patches(obj_text(vertices, faces))
    assert len(data["obj_patches"]) == 1
    assert len(data["obj_patches"][0]["boundary_loops"]) == 2
    res = atomic_result(data)
    assert len(res.islands) == 1
    assert res.glue_count == 0
    area = sum(abs(g.polygon_area(poly)) for poly in res.islands[0].faces.values())
    assert area == pytest.approx(8)


@pytest.mark.parametrize("reverse", [False, True])
def test_concave_polygon_and_concave_quad_triangulate_without_fan_artifacts(reverse):
    for polygon in ([[0, 0], [2, 0], [0.5, 0.4], [0, 2]], [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]]):
        poly = list(reversed(polygon)) if reverse else polygon
        triangles = triangulate_polygon(poly)
        area = sum(abs(g.polygon_area([poly[k] for k in tri])) for tri in triangles)
        assert area == pytest.approx(abs(g.polygon_area(poly)))
        vertices = [[x, y, 0] for x, y in poly]
        data = recognize_obj_patches(obj_text(vertices, [list(range(len(poly)))]))
        assert data["faces"] == [list(range(len(poly)))]
        assert len(data["obj_patches"]) == 1


def test_nonplanar_native_quad_splits_but_keeps_source_and_corner_uvs():
    text = "v 0 0 0\nv 1 0 0\nv 1 1 0.2\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl fabric\nf 1/1 2/2 3/3 4/4"
    data = recognize_obj_patches(text)
    assert data["obj_source_faces"] == [[0, 1, 2, 3]]
    assert data["obj_face_sources"] == [0, 0]
    assert all(len(f) == 3 for f in data["faces"])
    assert data["obj_source_face_tex_uvs"] == [[[0, 0], [1, 0], [1, 1], [0, 1]]]
    assert data["obj_source_face_materials"] == ["fabric"]
    assert data["obj_patch_report"]["warnings"]
    assert len(atomic_result(data).faces) == len(data["faces"])
    assert_partition(data)


def test_uv_and_material_boundaries_remain_intact_without_forcing_a_cut():
    text = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 4 4\nvt 5 5\nvt 4 5\nusemtl left\nf 1/1 2/2 3/3\nusemtl right\nf 1/4 3/5 4/6"
    data = recognize_obj_patches(text)
    assert len(data["obj_patches"]) == 1
    assert data["face_materials"] == ["left", "right"]
    assert data["face_tex_uvs"][0][0] == [0, 0]
    assert data["face_tex_uvs"][1][0] == [4, 4]
    assert atomic_result(data).edges[(0, 2)].kind == KIND_FOLD


def test_negative_indices_inline_comments_and_metadata_survive():
    text = "v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nvn 0 0 1\no shell\ng first second\ns 2\nusemtl blue material\nf -3/-3/-1 -2/-2/-1 -1/-1/-1 # triangle"
    data = recognize_obj_patches(text)
    assert data["faces"] == [[0, 1, 2]]
    assert data["face_materials"] == ["blue material"]
    assert data["obj_face_metadata"] == [{"object_name": "shell", "object_id": 1, "groups": ["first", "second"], "smoothing_group": "2"}]
    assert data["face_tex_uvs"] == [[[0, 0], [1, 0], [0, 1]]]


@pytest.mark.parametrize("tail", ["f 1 2 99", "f 1 2 0", "f 1 2 -4", "f 1/99 2 3", "f 1//3 2 3", "f 1 1 3", "f 1 2 3/invalid", "f 1 2"])
def test_invalid_faces_are_rejected_with_line_number_not_truncated(tail):
    with pytest.raises(ValueError, match="OBJ line 4"):
        parse_obj("v 0 0 0\nv 1 0 0\nv 0 1 0\n" + tail)


@pytest.mark.parametrize("coordinate", ["nan", "inf", "1e999"])
def test_nonfinite_vertex_is_rejected(coordinate):
    with pytest.raises(ValueError, match="OBJ line 1"):
        parse_obj(f"v {coordinate} 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3")


def test_self_intersecting_and_zero_area_polygons_are_rejected():
    for vertices, face in (([[0, 0, 0], [1, 1, 0], [0, 1, 0], [1, 0, 0]], [0, 1, 2, 3]), ([[0, 0, 0], [1, 0, 0], [2, 0, 0]], [0, 1, 2])):
        with pytest.raises(ValueError, match="OBJ line"):
            parse_obj(obj_text(vertices, [face]))


def test_numerically_zero_area_triangle_is_rejected_instead_of_losing_patch_membership():
    text = "v 0 0 0\nv 1 0 0\nv 0.5 1e-22 0\nf 1 2 3"
    with pytest.raises(ValueError, match="OBJ line 4.*degenerate projected area"):
        recognize_obj_patches(text)


def test_identical_coordinates_in_different_shells_are_not_welded():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0], [1, 1, 0], [0, 1, 0]]
    data = recognize_obj_patches(obj_text(vertices, [[0, 1, 2], [3, 4, 5]]))
    assert data["vertices"] == vertices
    assert len(data["obj_patches"]) == 2


def test_object_boundaries_do_not_merge_even_with_shared_vertex_indices():
    text = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\no shell\nf 1 2 3\no shell\nf 1 3 4"
    data = recognize_obj_patches(text)
    assert len(data["obj_patches"]) == 2


def test_nonmanifold_and_flipped_edges_do_not_grow_a_patch():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 2, 0]]
    data = recognize_obj_patches(obj_text(vertices, [[0, 1, 2], [1, 0, 3], [0, 1, 4]]))
    assert len(data["obj_patches"]) == 3
    assert data["obj_patch_report"]["nonmanifold_edge_count"] == 1
    flipped = recognize_obj_patches(obj_text(vertices, [[0, 1, 2], [0, 1, 3]]))
    assert len(flipped["obj_patches"]) == 2


def test_sphere_and_dense_cylinder_cannot_chain_into_one_planar_patch():
    for mesh in (trimesh.creation.icosphere(subdivisions=2), trimesh.creation.cylinder(radius=1, height=2, sections=720)):
        data = recognize_obj_patches(obj_text(mesh.vertices.tolist(), mesh.faces.tolist()))
        assert len(data["obj_patches"]) > 3
        assert max(len(p["face_ids"]) for p in data["obj_patches"]) < len(data["faces"])
        assert_partition(data)


def test_overlapping_planar_fan_does_not_get_one_patch():
    angles = np.arange(9) * math.pi / 2
    vertices = [[0, 0, 0], *[[float(math.cos(a)), float(math.sin(a)), 0] for a in angles]]
    faces = [[0, i + 1, i + 2] for i in range(8)]
    data = recognize_obj_patches(obj_text(vertices, faces))
    assert len(data["obj_patches"]) > 1
    assert max(len(p["face_ids"]) for p in data["obj_patches"]) <= 4


def test_uploaded_obj_response_contains_patches_sources_and_hidden_edges(tmp_path, monkeypatch):
    vertices, faces = grid(2, 2)
    path = tmp_path / "grid.obj"
    path.write_text(obj_text(vertices, faces), encoding="utf-8")
    monkeypatch.setattr(service, "ACTIVE_UPLOAD_DIR", tmp_path / "active")
    monkeypatch.setattr(service, "ACTIVE_META_FILE", tmp_path / "active" / "meta.json")
    data = service.segment_uploaded_file(path, "grid.obj")
    assert data["status"] == "success"
    assert data["faces"] == faces
    assert sorted(fid for patch in data["obj_patches"] for fid in patch["face_ids"]) == list(range(len(faces)))
    assert all(patch['kind'] == 'planar' for patch in data['obj_patches'])
    assert data['obj_manufacturing']['patches'] == data['obj_patches']
    assert data["obj_face_sources"] == list(range(len(faces)))
    assert len(data["face_fold_line_hidden"]) == len(faces)
    assert data["obj_patch_report"]["model_span_mm"] == 250
    assert len(data["unfolded"]["parts"][0]["sub_islands"]) == 1
    assert data["unfolded"]["parts"][0]["flaps"] == []
    coords = [p for polygon in data["unfolded"]["face_uvs"].values() for p in polygon]
    assert max(p[0] for p in coords) - min(p[0] for p in coords) == pytest.approx(250 * 1.48)
