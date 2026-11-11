"""Tapered appendages must not need an artificial narrow-neck plateau."""
import numpy as np
import trimesh

from sega.protrusion_candidates import detect_protrusion_candidates, validate_separator


def tapered_star(with_spur=True):
    vertices, faces, owner, lookup = [], [], [], {}
    skeleton, edges = [[0., 0., 0.]], []
    tips = []
    def vertex(point, region=0):
        key = tuple(np.round(point, 10))
        if key not in lookup:
            lookup[key] = len(vertices)
            vertices.append(list(point)); owner.append(region)
        elif region:
            owner[lookup[key]] = region
        return lookup[key]
    def quad(points, region=0):
        a, b, c, d = [vertex(p, region) for p in points]
        faces.extend([[a, b, c], [a, c, d]])
    for axis in range(3):
        for sign in [-1, 1]:
            normal = np.eye(3)[axis] * sign
            u = np.eye(3)[(axis + 1) % 3]
            v = np.eye(3)[(axis + 2) % 3] * sign
            ids = []
            for extent in [1, 2.5, 4]:
                ids.append(len(skeleton)); skeleton.append((normal * extent).tolist())
            edges.extend([[0, ids[0]], [ids[0], ids[1]], [ids[1], ids[2]]])
            ring = np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]], float)
            ticks = [-1, -.35, .35, 1]
            for i in range(3):
                for j in range(3):
                    if i == j == 1:
                        continue
                    quad([normal + u * x + v * y for x, y in [
                        (ticks[i], ticks[j]), (ticks[i + 1], ticks[j]),
                        (ticks[i + 1], ticks[j + 1]), (ticks[i], ticks[j + 1])]])
            base = np.array([normal + u * x * .35 + v * y * .35 for x, y in ring])
            end = np.array([normal * 4 + u * x * .12 + v * y * .12 for x, y in ring])
            for point in base:
                vertex(point, ids[0])
            for point in end:
                vertex(point, ids[-1])
            for j in range(4):
                quad([base[j], base[(j + 1) % 4], end[(j + 1) % 4], end[j]])
            quad(end)
            tips.append([lookup[tuple(np.round(point, 10))] for point in end])
    if with_spur:
        skeleton.append((np.asarray(skeleton[2]) + [.003, 0, 0]).tolist())
        edges.append([2, len(skeleton) - 1])
    source_ids = [[] for _ in skeleton]
    for i, node in enumerate(owner):
        source_ids[node].append(i)
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.fix_normals()
    assert mesh.is_watertight
    return mesh, {"vertices": skeleton, "edges": edges, "vertex_sources": source_ids}, tips


def assert_all_tips_isolated(mesh, result, tips):
    assert len(result["candidates"]) == len(tips)
    claimed = set()
    for candidate in result["candidates"]:
        faces = candidate["face_ids"]
        assert validate_separator(mesh, faces)["valid"]
        assert not claimed.intersection(faces)
        claimed.update(faces)
    remainder = np.ones(len(mesh.faces), bool)
    remainder[list(claimed)] = False
    edges = mesh.face_adjacency[np.all(remainder[mesh.face_adjacency], axis=1)]
    assert len(trimesh.graph.connected_components(edges, nodes=np.flatnonzero(remainder))) == 1
    for tip in tips:
        matches = [candidate for candidate in result["candidates"]
                   if set(tip).issubset(set(mesh.faces[candidate["face_ids"]].ravel()))]
        assert len(matches) == 1
        other = {index for row in tips if row != tip for index in row}
        assert not other.intersection(mesh.faces[matches[0]["face_ids"]].ravel())


def test_tapered_branches_are_isolated_without_neck_plateaus_or_spur_truncation():
    mesh, graph, tips = tapered_star()
    result = detect_protrusion_candidates(mesh, graph)
    assert_all_tips_isolated(mesh, result, tips)
    assert result["diagnostics"]["pruned_spur_count"] == 1


def test_attachment_detection_is_rotation_and_scale_independent():
    mesh, graph, tips = tapered_star()
    baseline = detect_protrusion_candidates(mesh, graph)
    transform = trimesh.transformations.rotation_matrix(.73, [.3, .8, .2])
    mesh.apply_transform(transform)
    mesh.apply_scale(13)
    graph["vertices"] = (trimesh.transform_points(graph["vertices"], transform) * 13).tolist()
    result = detect_protrusion_candidates(mesh, graph)
    assert_all_tips_isolated(mesh, result, tips)
    assert {tuple(row["face_ids"]) for row in result["candidates"]} == {tuple(row["face_ids"]) for row in baseline["candidates"]}


def test_correspondence_cut_preserves_original_geometry():
    mesh, graph, _ = tapered_star()
    vertices, faces = mesh.vertices.copy(), mesh.faces.copy()
    first = detect_protrusion_candidates(mesh, graph)
    assert first == detect_protrusion_candidates(mesh, graph)
    np.testing.assert_array_equal(mesh.vertices, vertices)
    np.testing.assert_array_equal(mesh.faces, faces)


def test_unbranched_correspondence_does_not_invent_appendages():
    mesh = trimesh.creation.icosphere(subdivisions=1)
    graph = {"vertices": [[-.1, 0, 0], [.1, 0, 0]], "edges": [[0, 1]],
             "vertex_sources": [list(range(len(mesh.vertices))), []]}
    result = detect_protrusion_candidates(mesh, graph)
    assert result["candidates"] == []
    assert any(row["code"] == "NO_STABLE_BRANCH" for row in result["rejected"])
