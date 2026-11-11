from __future__ import annotations

from collections import Counter, defaultdict
import math


class _DisjointSet:
    def __init__(self, values):
        self.parents = {value: value for value in values}

    def root(self, value):
        parent = self.parents[value]
        while parent != self.parents[parent]:
            self.parents[parent] = self.parents[self.parents[parent]]
            parent = self.parents[parent]
        self.parents[value] = parent
        return parent

    def join(self, a, b):
        a, b = self.root(a), self.root(b)
        if a != b:
            self.parents[max(a, b)] = min(a, b)


def _edge_key(u, v):
    return (u, v) if u <= v else (v, u)


def _degenerate(points):
    if len(points) < 3 or len(set(points)) != len(points):
        return True
    scale = max(abs(value) for point in points for value in point)
    if scale == 0:
        return True
    points = [tuple(value / scale for value in point) for point in points]
    origin = points[0]
    local = [tuple(point[k] - origin[k] for k in range(3)) for point in points]
    scale = max(abs(value) for point in local for value in point)
    if scale == 0:
        return True
    local = [tuple(value / scale for value in point) for point in local]
    normal = [0.0, 0.0, 0.0]
    for a, b in zip(local, local[1:] + local[:1]):
        normal[0] += a[1] * b[2] - a[2] * b[1]
        normal[1] += a[2] * b[0] - a[0] * b[2]
        normal[2] += a[0] * b[1] - a[1] * b[0]
    return not any(normal)


def _validate_batch(batch, candidates, faces, edges, vertex_faces, vertex_scopes):
    vertices = {vertex for index in batch for use in candidates[index] for vertex in use[2:]}
    sets = _DisjointSet(vertices)
    for index in batch:
        a, b = candidates[index]
        sets.join(a[2], b[3])
        sets.join(a[3], b[2])
    groups = defaultdict(list)
    for vertex in sorted(vertices):
        groups[sets.root(vertex)].append(vertex)
    merged = {root: members for root, members in groups.items() if len(members) > 1}
    for members in merged.values():
        domains = {scope for vertex in members for scope in vertex_scopes[vertex]}
        if len(domains) != 1:
            return None, "scope_boundary"

    affected = {fid for vertex in vertices for fid in vertex_faces[vertex]}
    local_edges = defaultdict(list)
    for fid in sorted(affected):
        face = faces[fid]
        mapped = [sets.root(vertex) if vertex in vertices else vertex for vertex in face]
        if len(set(mapped)) != len(mapped) and len(set(face)) == len(face):
            return None, "degenerate_face"
        for corner, u in enumerate(mapped):
            v = mapped[(corner + 1) % len(mapped)]
            local_edges[_edge_key(u, v)].append((fid, corner, u, v))

    # Unchanged neighbors complete the edge counts at the validation region's boundary.
    for key, uses in local_edges.items():
        uses.extend(use for use in edges.get(key, ()) if use[0] not in affected)
    old_keys = {_edge_key(u, face[(k + 1) % len(face)]) for fid in affected
                for face in (faces[fid],) for k, u in enumerate(face)}
    for key in sorted(old_keys):
        old_uses = edges[key]
        if len(old_uses) < 2:
            continue
        mapped_key = _edge_key(*(sets.root(v) if v in vertices else v for v in key))
        new_uses = local_edges[mapped_key]
        if {(u[0], u[1]) for u in old_uses} != {(u[0], u[1]) for u in new_uses}:
            return None, "existing_edge_changed"

    vertex_edges = defaultdict(list)
    for key, uses in local_edges.items():
        old_uses = edges.get(key, ())
        unchanged = {(u[0], u[1]) for u in uses} == {(u[0], u[1]) for u in old_uses}
        if len(uses) > 2 and not unchanged:
            return None, "nonmanifold_edge"
        if len(uses) == 2 and uses[0][2:] != uses[1][2:][::-1] and not unchanged:
            return None, "winding_conflict"
        for vertex in key:
            if vertex in merged:
                vertex_edges[vertex].append(uses)

    for root, members in merged.items():
        incident = {fid for member in members for fid in vertex_faces[member]}
        neighbors = {fid: set() for fid in incident}
        for uses in vertex_edges[root]:
            if len(uses) == 2 and uses[0][2:] == uses[1][2:][::-1]:
                a, b = uses[0][0], uses[1][0]
                neighbors[a].add(b)
                neighbors[b].add(a)
        remaining = set(incident)
        stack = [min(remaining)]
        remaining.remove(stack[0])
        while stack:
            for other in neighbors[stack.pop()]:
                if other in remaining:
                    remaining.remove(other)
                    stack.append(other)
        if remaining:
            return None, "disconnected_vertex_fan"
    return {vertex: sets.root(vertex) for vertex in vertices}, None


def prepare_mesh_topology(vertices, faces, scopes=None):
    if scopes is None:
        scopes = [0] * len(faces)
    if len(scopes) != len(faces):
        raise ValueError("Mesh scopes must match the face count")
    points = [tuple(point) for point in vertices]
    if any(len(point) != 3 or any(not math.isfinite(value) for value in point) for point in points):
        raise ValueError("Mesh vertices must contain three finite coordinates")
    if any(type(scope) not in (int, str) for scope in scopes):
        raise ValueError("Mesh scopes must be integer or string identities")
    if any(type(vertex) is not int or not 0 <= vertex < len(points) for face in faces for vertex in face):
        raise ValueError("Mesh face vertex indices are invalid")
    vertex_map = list(range(len(vertices)))
    edges = defaultdict(list)
    spatial_edges = defaultdict(list)
    vertex_faces = defaultdict(set)
    vertex_scopes = defaultdict(set)
    signatures = defaultdict(list)
    degenerate = set()
    for fid, face in enumerate(faces):
        coordinates = [points[vertex] for vertex in face]
        signatures[(scopes[fid], tuple(sorted(coordinates)))].append(fid)
        if _degenerate(coordinates):
            degenerate.add(fid)
        for corner, u in enumerate(face):
            v = face[(corner + 1) % len(face)]
            use = (fid, corner, u, v)
            edges[_edge_key(u, v)].append(use)
            spatial_edges[(scopes[fid], _edge_key(points[u], points[v]))].append(use)
            vertex_faces[u].add(fid)
            vertex_scopes[u].add(scopes[fid])
    duplicates = {fid for members in signatures.values() if len(members) > 1 for fid in members}
    boundary_before = sum(len(uses) == 1 for uses in edges.values())
    rejected = Counter()
    candidate_count = 0
    candidates = []
    for uses in spatial_edges.values():
        boundary = [use for use in uses if len(edges[_edge_key(use[2], use[3])]) == 1]
        if len(boundary) < 2:
            continue
        count = len(boundary) * (len(boundary) - 1) // 2
        candidate_count += count
        reason = None
        if len(uses) != 2:
            reason = "ambiguous_edge"
        else:
            a, b = uses
            if a[0] == b[0]:
                reason = "same_face"
            elif a[0] in degenerate or b[0] in degenerate:
                reason = "degenerate_face"
            elif a[0] in duplicates or b[0] in duplicates:
                reason = "duplicate_face"
            elif points[a[2]] == points[a[3]]:
                reason = "zero_length_edge"
            elif (points[a[2]], points[a[3]]) != (points[b[3]], points[b[2]]):
                reason = "winding_conflict"
        if reason:
            rejected[reason] += count
        else:
            candidates.append(tuple(uses))

    batches = _DisjointSet(range(len(candidates)))
    vertex_candidate = {}
    for index, pair in enumerate(candidates):
        for use in pair:
            for vertex in use[2:]:
                if vertex in vertex_candidate:
                    batches.join(index, vertex_candidate[vertex])
                else:
                    vertex_candidate[vertex] = index
    for face in faces:
        indices = [vertex_candidate[vertex] for vertex in face if vertex in vertex_candidate]
        for index in indices[1:]:
            batches.join(indices[0], index)
    grouped = defaultdict(list)
    for index in range(len(candidates)):
        grouped[batches.root(index)].append(index)
    repaired = 0
    for batch in grouped.values():
        mapping, reason = _validate_batch(batch, candidates, faces, edges, vertex_faces, vertex_scopes)
        if reason:
            rejected[reason] += len(batch)
            continue
        for vertex, root in mapping.items():
            vertex_map[vertex] = root
        repaired += len(batch)
    changed = any(vertex != root for vertex, root in enumerate(vertex_map))
    working_faces = [[vertex_map[vertex] for vertex in face] for face in faces] if changed else faces
    boundary_after = boundary_before
    if changed:
        counts = Counter(_edge_key(u, face[(corner + 1) % len(face)]) for face in working_faces
                         for corner, u in enumerate(face))
        boundary_after = sum(count == 1 for count in counts.values())
    return {
        "faces": working_faces,
        "vertex_map": vertex_map,
        "report": {
            "schema_version": 1,
            "policy": "exact_boundary_edges",
            "changed": changed,
            "vertex_count": len(vertices),
            "face_count": len(faces),
            "merged_vertex_count": sum(vertex != root for vertex, root in enumerate(vertex_map)),
            "candidate_edge_pairs": candidate_count,
            "repaired_edge_pairs": repaired,
            "rejected_edge_pairs": candidate_count - repaired,
            "boundary_edges_before": boundary_before,
            "boundary_edges_after": boundary_after,
            "rejected_reasons": dict(sorted(rejected.items())),
        },
    }
