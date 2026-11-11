"""Geometric attachment cuts using the skeleton's original vertex ownership."""
from __future__ import annotations

from hashlib import sha256
import numpy as np
import trimesh


def has_surface_correspondence(mesh, graph):
    groups = graph.get("vertex_sources")
    if not isinstance(groups, list) or len(groups) != len(graph["vertices"]):
        return False
    flat = [index for group in groups for index in group]
    return len(flat) == len(mesh.vertices) and sorted(flat) == list(range(len(mesh.vertices)))


def _components(mask, adjacency):
    remaining = set(np.flatnonzero(mask).tolist())
    groups = []
    while remaining:
        first = remaining.pop()
        group, queue = {first}, [first]
        while queue:
            for other in adjacency[queue.pop()]:
                if other in remaining:
                    remaining.remove(other); group.add(other); queue.append(other)
        groups.append(group)
    return groups


def _prune_spurs(points, neighbors, radius, owners, diagonal):
    removed = []
    while True:
        changed = False
        for tip in sorted(neighbors):
            if len(neighbors[tip]) != 1:
                continue
            path, before = [tip], tip
            node = next(iter(neighbors[tip]))
            while len(neighbors[node]) == 2:
                path.append(node)
                before, node = node, next(i for i in neighbors[node] if i != before)
            length = sum(float(np.linalg.norm(points[a] - points[b])) for a, b in zip(path, path[1:] + [node]))
            threshold = max(diagonal * .015, float(np.median(radius[path])))
            if len(neighbors[node]) < 3 or length >= threshold:
                continue
            for index in path:
                for other in list(neighbors[index]):
                    neighbors[other].discard(index)
                neighbors[index].clear()
                owners[owners == index] = node
            removed.append(tip)
            changed = True
            break
        if not changed:
            return removed


def detect_branch_attachments(mesh, graph, validate_separator):
    points = np.asarray(graph["vertices"], dtype=float)
    owners = np.empty(len(mesh.vertices), dtype=np.int64)
    for node, vertices in enumerate(graph["vertex_sources"]):
        owners[vertices] = node
    neighbors = {i: set() for i in range(len(points))}
    for a, b in graph["edges"]:
        neighbors[a].add(b); neighbors[b].add(a)
    diagonal = float(np.linalg.norm(mesh.extents))
    # Distance to triangles is stable along a straight limb; nearest-vertex
    # distances oscillate with tessellation and misclassify narrow appendages.
    _, radius, _ = trimesh.proximity.closest_point(mesh, points)
    pruned = _prune_spurs(points, neighbors, radius, owners, diagonal)
    diagnostics = {"method": "skeleton_attachment_v3", "pruned_spur_count": len(pruned), "branch_count": 0}
    rejected = [{"code": "SHORT_SKELETON_SPUR", "tip_id": tip} for tip in pruned]
    if not any(len(row) >= 3 for row in neighbors.values()):
        return {"candidates": [], "rejected": rejected + [{"code": "NO_STABLE_BRANCH"}], "diagnostics": diagnostics}
    active = [node for node, row in neighbors.items() if row]
    root = max(active, key=lambda node: (float(radius[node]), -node))
    parent, order = {root: None}, [root]
    for node in order:
        for other in sorted(neighbors[node]):
            if other not in parent:
                parent[other] = node; order.append(other)
    children = {node: [] for node in order}
    for node, ancestor in parent.items():
        if ancestor is not None:
            children[ancestor].append(node)
    descendants, leaves = {}, {}
    for node in reversed(order):
        descendants[node] = {node} | set().union(*(descendants[child] for child in children[node]))
        leaves[node] = ([node] if len(neighbors[node]) == 1 and node != root else [])
        leaves[node] += [tip for child in children[node] for tip in leaves[child]]
    terminals = set(leaves[root])
    support = {}
    for tip in terminals:
        source = np.flatnonzero(owners == tip)
        if not len(source):
            source = np.asarray([int(np.argmin(np.linalg.norm(mesh.vertices - points[tip], axis=1)))])
        support[tip] = set(map(int, source))
    adjacency = [[] for _ in mesh.faces]
    for a, b in mesh.face_adjacency:
        adjacency[a].append(int(b)); adjacency[b].append(int(a))
    source_component_count = len(_components(np.ones(len(mesh.faces), bool), adjacency))
    proposals = []
    for start in order:
        if start != root and len(children[start]) == 1:
            continue
        for first in children[start]:
            line, end = [start, first], first
            while len(children[end]) == 1:
                end = children[end][0]; line.append(end)
            tips = leaves[first]
            if not tips:
                continue
            diagnostics["branch_count"] += 1
            length = float(np.linalg.norm(np.diff(points[line], axis=0), axis=1).sum())
            branch_radius = max(float(np.median(radius[line[1:]])), diagonal * 1e-6)
            salience = length / branch_radius
            compact = True
            if len(tips) > 1:
                tips_xyz = points[tips]
                spread = float(np.linalg.norm(tips_xyz[:, None] - tips_xyz[None, :], axis=2).max())
                compact = spread <= length * 1.2
            if length < diagonal * .035 or salience < (2.5 if len(tips) > 1 else 3.) or not compact:
                rejected.append({"code": "BRANCH_NOT_PROTRUDING", "tip_ids": tips})
                continue
            inside = np.isin(owners, list(descendants[first]))
            votes = inside[np.asarray(mesh.faces)].sum(axis=1)
            desired_support = set().union(*(support[tip] for tip in tips))
            direction = points[first] - points[start]
            direction /= max(float(np.linalg.norm(direction)), diagonal * 1e-12)
            face_masks = [votes >= minimum for minimum in (3, 2, 1)]
            distances = np.r_[0., np.cumsum(np.linalg.norm(np.diff(points[line], axis=0), axis=1))]
            for distance in np.linspace(0, length * .45, 10):
                segment = min(len(line) - 2, int(np.searchsorted(distances, distance, side="right") - 1))
                a, b = points[line[segment]], points[line[segment + 1]]
                tangent = b - a
                extent = float(np.linalg.norm(tangent))
                if extent <= diagonal * 1e-12:
                    continue
                tangent /= extent
                center = a + tangent * (distance - distances[segment])
                face_masks.append((mesh.triangles_center - center) @ tangent >= -diagonal * 1e-10)
            trials, seen = [], set()
            failure = "NO_CLOSED_ATTACHMENT_SEPARATOR"
            for mask in face_masks:
                components = _components(mask, adjacency)
                if not components:
                    continue
                selected = max(components, key=lambda group: (
                    len(desired_support.intersection(np.unique(mesh.faces[sorted(group)]))), len(group)))
                rest = np.ones(len(mesh.faces), bool)
                rest[list(selected)] = False
                complement = _components(rest, adjacency)
                if len(complement) > 1:
                    body = max(complement, key=len)
                    for component in complement:
                        if component is not body and float(inside[mesh.faces[sorted(component)]].mean()) >= .5:
                            selected.update(component)
                ids = sorted(selected)
                signature = tuple(ids)
                if signature in seen:
                    continue
                seen.add(signature)
                check = validate_separator(mesh, ids)
                if not check["valid"] or len(ids) < 4:
                    continue
                region_vertices = set(map(int, np.unique(mesh.faces[ids])))
                coverage = len(desired_support & region_vertices) / max(1, len(desired_support))
                purity = float(inside[mesh.faces[ids]].mean())
                if coverage < .9 or purity < .75:
                    failure = "ATTACHMENT_CROSSES_BRANCHES"
                    continue
                area = mesh.area_faces[ids]
                area_vector = (area[:, None] * mesh.face_normals[ids]).sum(axis=0)
                cap_area = float(np.linalg.norm(area_vector))
                normal_ratio = cap_area / float(area.sum())
                boundary = np.asarray(check["boundary_edges"])
                segments = mesh.vertices[boundary]
                lengths = np.linalg.norm(segments[:, 1] - segments[:, 0], axis=1)
                center = np.average(segments.mean(axis=1), axis=0, weights=lengths)
                depth = float(((mesh.vertices[sorted(region_vertices)] - center) @ direction).max())
                depth_radius = depth / max(float(np.sqrt(cap_area / np.pi)), diagonal * 1e-6)
                if normal_ratio > .55 or depth_radius < 1.5:
                    failure = "SURFACE_PATCH_NOT_PROTRUDING"
                    continue
                evidence = {"normal_ratio": normal_ratio, "depth_radius_ratio": depth_radius,
                            "root_offset_radius": abs(float((center - points[start]) @ direction)) / branch_radius,
                            "ownership_purity": purity, "root_node_id": start}
                trials.append({"face_ids": ids, "vertices": region_vertices, "boundary": check["boundary_edges"],
                               "evidence": evidence})
            if trials:
                proposals.append({"tips": tips, "salience": salience, "trials": trials})
            else:
                rejected.append({"code": failure, "tip_ids": tips})

    # Surface-only pseudo terminals must not block a real appendage's collar.
    supported_tips = {tip for proposal in proposals for tip in proposal["tips"]}
    claimed, candidates = set(), []
    for proposal in proposals:
        tips = proposal["tips"]
        foreign = supported_tips - set(tips)
        failure = None
        trials = sorted(proposal["trials"], key=lambda trial: (
            round(trial["evidence"]["root_offset_radius"], 9), -len(trial["face_ids"])))
        for trial in trials:
            ids, region_vertices = trial["face_ids"], trial["vertices"]
            if claimed.intersection(ids):
                continue
            if any(len(support[tip] & region_vertices) / max(1, len(support[tip])) > .1 for tip in foreign):
                failure = "ATTACHMENT_CROSSES_BRANCHES"
                continue
            remainder = np.ones(len(mesh.faces), bool)
            remainder[list(claimed | set(ids))] = False
            if len(_components(remainder, adjacency)) != source_component_count:
                failure = "ATTACHMENT_DISCONNECTS_BODY"
                continue
            claimed.update(ids)
            candidates.append({
                "candidate_id": sha256(np.asarray(ids, dtype="<i8").tobytes()).hexdigest()[:20],
                "group_index": len(candidates) + 1, "face_ids": ids, "boundary_edges": trial["boundary"],
                "confidence": round(float((proposal["salience"] / (1 + proposal["salience"])) *
                                          trial["evidence"]["ownership_purity"]), 4),
                "detection_method": "skeleton_attachment", "source_tip_ids": tips,
                "attachment_evidence": trial["evidence"],
            })
            break
        else:
            if failure:
                rejected.append({"code": failure, "tip_ids": tips})
    return {"candidates": candidates, "rejected": rejected, "diagnostics": diagnostics}
