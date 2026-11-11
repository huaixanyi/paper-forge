"""Unit tests for the pure-Python 2D Kruskal unfolder, glue tab generator, and layout engine."""

import math
import trimesh

from unfolder import (
    KIND_CUT,
    KIND_FOLD,
    compute_layout,
    polygons_overlap,
    unfold,
    unfold_segmented_parts,
)


def test_unfold_cube_single_non_overlapping_island():
    box = trimesh.creation.box()
    verts = box.vertices.tolist()
    faces = box.faces.tolist()

    res = unfold(verts, faces, priority="auto")
    assert len(res.islands) == 1
    isl = res.islands[0]
    assert len(isl.faces) == 12

    # Verify zero 2D overlap between any pair of unfolded triangles
    coords = list(isl.faces.values())
    for i in range(len(coords)):
        for j in range(i + 1, len(coords)):
            assert not polygons_overlap(coords[i], coords[j], 1e-9)

    lay = compute_layout(res, page_w=210.0, page_h=297.0, max_pages=1, use_tabs=True)
    assert lay.fits
    assert len(lay.tabs) == 7


def test_unfold_segmented_parts_structure():
    box = trimesh.creation.box()
    verts = box.vertices.tolist()
    faces = box.faces.tolist()
    report = {
        "regions": [
            {"id": 0, "name": "Part 001", "source_face_ids": list(range(len(faces)))},
        ],
        "locked_region_edges": [],
    }

    out = unfold_segmented_parts(verts, faces, report, target_width=170.0, target_height=135.0)
    assert len(out["face_uvs"]) == 12
    assert len(out["face_edge_types"]) == 12
    assert len(out["parts"]) == 1
    part0 = out["parts"][0]
    assert part0["sub_island_count"] == 1
    assert len(part0["flaps"]) == 7

    for f_idx_str, edge_types in out["face_edge_types"].items():
        assert len(edge_types) == 3
        for et in edge_types:
            assert et in ("cut", "mountain", "valley", "flat")
