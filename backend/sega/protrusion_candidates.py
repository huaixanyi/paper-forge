"""Geometry-only branch-root separators on the unchanged source triangles."""
from __future__ import annotations

from collections import defaultdict
from hashlib import sha256

import numpy as np
from scipy.spatial import cKDTree

from .topology import edge_map


def _connected(nodes, adjacency):
    if not nodes:
        return False
    remaining = set(nodes)
    queue = [remaining.pop()]
    while queue:
        for other in adjacency[queue.pop()]:
            if other in remaining:
                remaining.remove(other)
                queue.append(other)
    return not remaining


def validate_separator(mesh, face_ids):
    """A region must split one connected source component along one loop."""
    rejected = lambda code: {"valid": False, "code": code, "boundary_edges": []}
    if not face_ids or any(type(i) not in (int, np.int64, np.int32) for i in face_ids):
        return rejected("INVALID_FACE_IDS")
    selected = set(map(int, face_ids))
    if len(selected) != len(face_ids) or min(selected) < 0 or max(selected) >= len(mesh.faces):
        return rejected("INVALID_FACE_IDS")
    adjacency = [[] for _ in mesh.faces]
    for a, b in mesh.face_adjacency:
        adjacency[a].append(int(b))
        adjacency[b].append(int(a))
    if not _connected(selected, adjacency):
        return rejected("DISCONNECTED_SELECTION")
    host = {next(iter(selected))}
    queue = list(host)
    while queue:
        for other in adjacency[queue.pop()]:
            if other not in host:
                host.add(other)
                queue.append(other)
    if not _connected(host - selected, adjacency):
        return rejected("EMPTY_OR_DISCONNECTED_REMAINDER")
    boundary = []
    for edge, attached in edge_map(mesh.faces).items():
        inside = sum(face in selected for face in attached)
        if len(attached) == 1 and inside:
            return rejected("OPEN_SOURCE_BOUNDARY")
        if inside and inside != len(attached):
            boundary.append(edge)
    graph = defaultdict(list)
    for a, b in boundary:
        graph[a].append(b)
        graph[b].append(a)
    if len(boundary) < 3 or any(len(v) != 2 for v in graph.values()) or not _connected(set(graph), graph):
        return rejected("SEPARATOR_NOT_SINGLE_CLOSED_LOOP")
    return {"valid": True, "code": "OK", "boundary_edges": [list(e) for e in sorted(boundary)]}


def _branches(points, edges):
    adjacency = [[] for _ in points]
    for a, b in edges:
        adjacency[a].append(b)
        adjacency[b].append(a)
    paths = []
    for tip in range(len(points)):
        if len(adjacency[tip]) != 1:
            continue
        path, previous, node = [tip], tip, adjacency[tip][0]
        while len(adjacency[node]) == 2:
            path.append(node)
            previous, node = node, next(i for i in adjacency[node] if i != previous)
        if len(adjacency[node]) >= 3:
            paths.append(list(reversed(path + [node])))
    return paths


def detect_protrusion_candidates(mesh, skeleton_graph, *, scale=None):
    if not mesh.is_watertight or not mesh.is_winding_consistent:
        raise ValueError("PROTRUSION_REQUIRES_CLOSED_MANIFOLD: 凸出检测需要闭合且方向一致的网格。")
    from .protrusion_branches import has_surface_correspondence, detect_branch_attachments
    if has_surface_correspondence(mesh, skeleton_graph):
        return detect_branch_attachments(mesh, skeleton_graph, validate_separator)
    points = np.asarray(skeleton_graph["vertices"], dtype=float)
    edges = skeleton_graph["edges"]
    diagonal = float(np.linalg.norm(mesh.extents))
    vertices = cKDTree(np.asarray(mesh.vertices))
    centers = np.asarray(mesh.triangles_center)
    adjacency = [[] for _ in mesh.faces]
    for a, b in mesh.face_adjacency:
        adjacency[a].append(int(b)); adjacency[b].append(int(a))
    candidates, rejected = [], []
    for branch_index, path in enumerate(_branches(points, edges)):
        line = points[path]
        distances = np.r_[0., np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
        length = float(distances[-1])
        if length <= diagonal * .035:
            continue
        def sample(t):
            target = length * t
            index = min(len(line) - 2, max(0, int(np.searchsorted(distances, target, side="right") - 1)))
            direction = line[index + 1] - line[index]
            segment = float(np.linalg.norm(direction))
            if segment <= 1e-12:
                return line[index], np.zeros(3)
            return line[index] + direction * ((target - distances[index]) / segment), direction / segment
        middle, _ = sample(.55)
        radius = float(vertices.query(middle)[0])
        if length < max(radius * 1.7, diagonal * .035):
            continue
        trials = []
        tip = line[-1]
        for t in np.linspace(.08, .55, 17):
            center, direction = sample(float(t))
            mask = (centers - center) @ direction >= 0
            allowed = np.flatnonzero(mask)
            if len(allowed) < 4:
                continue
            seed = int(allowed[np.argmin(np.linalg.norm(centers[allowed] - tip, axis=1))])
            selected, queue = {seed}, [seed]
            while queue:
                for other in adjacency[queue.pop()]:
                    if mask[other] and other not in selected:
                        selected.add(other); queue.append(other)
            ids = sorted(selected)
            validation = validate_separator(mesh, ids)
            if not validation["valid"] or len(ids) < 4:
                continue
            section = mesh.section(plane_normal=direction, plane_origin=center)
            contours = section.discrete if section is not None else []
            if not len(contours):
                continue
            contour = min(contours, key=lambda ring: float(np.linalg.norm(np.mean(ring, axis=0) - center)))
            perimeter = float(np.linalg.norm(np.diff(contour, axis=0), axis=1).sum())
            trials.append((float(t), perimeter, ids, validation["boundary_edges"]))
        if not trials:
            rejected.append({"branch_index": branch_index, "code": "NO_CLOSED_NECK_SEPARATOR"})
            continue
        root_perimeter = trials[0][1]
        minimum = min(row[1] for row in trials)
        if minimum >= root_perimeter * .92:
            rejected.append({"branch_index": branch_index, "code": "NO_STABLE_NECK"})
            continue
        # A stable attachment band must remain narrow over a finite interval.
        # A continuously tapering cone has no such neck, even if its tip is thin.
        stable = [row for i, row in enumerate(trials[:-4]) if row[1] <= root_perimeter * .92
                  and min(other[1] for other in trials[i + 1:i + 5]) >= row[1] * .95]
        if not stable:
            rejected.append({"branch_index": branch_index, "code": "NO_STABLE_NECK"})
            continue
        minimum = min(row[1] for row in stable)
        neck = next(row for row in stable if row[1] <= minimum * 1.08)
        _, _, ids, boundary = neck
        if any(set(ids) & set(other["face_ids"]) for other in candidates):
            rejected.append({"branch_index": branch_index, "code": "OVERLAPPING_CANDIDATE"})
            continue
        candidates.append({"candidate_id": sha256(np.asarray(ids, dtype="<i8").tobytes()).hexdigest()[:20],
                           "group_index": len(candidates) + 1, "face_ids": ids, "boundary_edges": boundary,
                           "confidence": round(float(np.clip(1 - minimum / root_perimeter, 0, 1)), 4)})
    if not candidates and not rejected:
        rejected.append({"code": "NO_STABLE_BRANCH"})
    return {"candidates": candidates, "rejected": rejected}
