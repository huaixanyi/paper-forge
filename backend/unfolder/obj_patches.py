from __future__ import annotations

import math
from collections import defaultdict, deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from rtree.index import Index

from . import geom as g


def _polygon_normal(points):
    local = np.asarray(points, dtype=np.float64) - points[0]
    cross = np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)
    length = float(np.linalg.norm(cross))
    return cross / length if length > 0 else np.zeros(3)


def _frame(normal, origin, points):
    n = np.asarray(normal, dtype=np.float64)
    axis = np.eye(3)[int(np.argmin(np.abs(n)))]
    u = np.cross(axis, n)
    u /= np.linalg.norm(u)
    w = np.cross(n, u)
    return (np.asarray(points, dtype=np.float64) - origin) @ np.column_stack((u, w))


def _strict_inside(point, poly, eps):
    for i, a in enumerate(poly):
        b = poly[(i + 1) % len(poly)]
        if abs(g._orient(a, b, point)) <= eps:
            if min(a[0], b[0]) - eps <= point[0] <= max(a[0], b[0]) + eps and min(a[1], b[1]) - eps <= point[1] <= max(a[1], b[1]) + eps:
                return False
    return g.point_in_polygon(point, poly)


def _overlap(a, b, eps):
    for i, p in enumerate(a):
        for j, q in enumerate(b):
            if g.segments_cross(p, a[(i + 1) % len(a)], q, b[(j + 1) % len(b)], eps):
                return True
    for poly, other in ((a, b), (b, a)):
        for tri in triangulate_polygon(poly, eps):
            p = np.mean([poly[k] for k in tri], axis=0)
            if _strict_inside(p, other, eps):
                return True
    return False


def triangulate_polygon(poly, eps=1e-12):
    count = len(poly)
    if count == 3:
        return [(0, 1, 2)]
    sign = 1 if g.polygon_area(poly) > 0 else -1
    active = list(range(count))
    triangles = []
    while len(active) > 3:
        for k, b in enumerate(active):
            a, c = active[k - 1], active[(k + 1) % len(active)]
            if sign * g._orient(poly[a], poly[b], poly[c]) <= eps:
                continue
            blocked = False
            for p in active:
                if p in (a, b, c):
                    continue
                signs = [sign * g._orient(poly[x], poly[y], poly[p]) for x, y in ((a, b), (b, c), (c, a))]
                if min(signs) >= -eps:
                    blocked = True
                    break
            if not blocked:
                triangles.append((a, b, c))
                active.pop(k)
                break
        else:
            raise ValueError("polygon cannot be triangulated without degenerate or intersecting triangles")
    if sign * g._orient(*(poly[k] for k in active)) <= eps:
        raise ValueError("polygon has a degenerate final triangle")
    triangles.append(tuple(active))
    return triangles


def _validate_polygon(poly, eps):
    if abs(g.polygon_area(poly)) <= eps:
        raise ValueError("face has degenerate projected area")
    n = len(poly)
    for i, a in enumerate(poly):
        b = poly[(i + 1) % n]
        if g.len2(g.sub2(b, a)) <= math.sqrt(eps):
            raise ValueError("face contains a zero-length projected edge")
        for j in range(i + 1, n):
            if j == i + 1 or (i == 0 and j == n - 1):
                continue
            c, d = poly[j], poly[(j + 1) % n]
            if g.segments_cross(a, b, c, d, eps):
                raise ValueError("face boundary self-intersects")
            for p, x, y in ((a, c, d), (b, c, d), (c, a, b), (d, a, b)):
                if abs(g._orient(x, y, p)) <= eps and min(x[0], y[0]) - eps <= p[0] <= max(x[0], y[0]) + eps and min(x[1], y[1]) - eps <= p[1] <= max(x[1], y[1]) + eps:
                    raise ValueError("face has touching or overlapping nonadjacent edges")
    return triangulate_polygon(poly, eps)


@dataclass
class ObjMesh:
    vertices: list[list[float]]
    faces: list[list[int]]
    normals: list[list[float]]
    face_uvs: list[Any]
    materials: list[str | None]
    sources: list[int]
    metadata: list[dict[str, Any]]
    source_faces: list[list[int]]
    source_uvs: list[list[Any]]
    warnings: list[str]
    span: float
    part_ids: list[str] | None = None


def parse_obj(source: str | bytes | Path, model_span_mm=250.0, planar_tolerance_mm=0.1) -> ObjMesh:
    if isinstance(source, Path):
        source = source.read_bytes()
    if isinstance(source, bytes):
        for encoding in ("utf-8-sig", "gbk", "shift_jis", "latin1"):
            try:
                source = source.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
    text = str(source).lstrip("﻿")
    vertices, uvs, vertex_normals, native = [], [], [], []
    material, object_name, object_id, groups, smoothing = None, None, 0, [], None
    pending = ""
    first_line = 1
    for lineno, raw in enumerate(text.splitlines(), 1):
        line = raw.split("#", 1)[0].strip()
        if not pending:
            first_line = lineno
        if line.endswith("\\"):
            pending += line[:-1] + " "
            continue
        line = pending + line
        pending = ""
        if not line:
            continue
        values = line.split()
        cmd, fields = values[0].lower(), values[1:]
        try:
            if cmd in ("v", "vn", "vt"):
                required = 1 if cmd == "vt" else 3
                if len(fields) < required:
                    raise ValueError(f"{cmd} requires at least {required} coordinates")
                coords = [float(x) for x in fields[:3]]
                if not all(math.isfinite(x) for x in coords):
                    raise ValueError("coordinates must be finite")
                if cmd == "v":
                    vertices.append(coords[:3])
                elif cmd == "vn":
                    vertex_normals.append(coords[:3])
                else:
                    uvs.append([coords[0], coords[1] if len(coords) > 1 else 0.0])
            elif cmd == "usemtl":
                material = " ".join(fields) or None
            elif cmd == "o":
                object_name = " ".join(fields) or None
                object_id += 1
            elif cmd == "g":
                groups = list(fields)
            elif cmd == "s":
                smoothing = " ".join(fields) or None
            elif cmd == "f":
                if len(fields) < 3:
                    raise ValueError("face requires at least three corners")
                loop, tex = [], []
                for corner in fields:
                    parts = corner.split("/")
                    if len(parts) > 3 or not parts[0]:
                        raise ValueError(f"invalid face corner {corner!r}")
                    refs = []
                    for token, data, label in zip(parts, (vertices, uvs, vertex_normals), ("vertex", "texture", "normal")):
                        if not token:
                            refs.append(None)
                            continue
                        index = int(token)
                        resolved = index - 1 if index > 0 else len(data) + index
                        if index == 0 or not 0 <= resolved < len(data):
                            raise ValueError(f"{label} index {index} is outside the available range")
                        refs.append(resolved)
                    loop.append(refs[0])
                    tex.append(uvs[refs[1]][:] if len(refs) > 1 and refs[1] is not None else None)
                if len(set(loop)) != len(loop):
                    raise ValueError("face repeats a vertex index")
                native.append((loop, tex, material, {"object_name": object_name, "object_id": object_id, "groups": groups[:], "smoothing_group": smoothing}, first_line))
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"OBJ line {first_line}: {exc}") from exc
    if pending:
        raise ValueError(f"OBJ line {first_line}: unfinished continuation")
    if not vertices or not native:
        raise ValueError("OBJ contains no usable vertices or faces")
    arr = np.asarray(vertices, dtype=np.float64)
    span = float(np.ptp(arr, axis=0).max())
    if not math.isfinite(span) or span <= 0:
        raise ValueError("OBJ has zero or non-finite spatial extent")
    scale = model_span_mm / span
    eps = (span * 1e-10) ** 2
    faces, normals, face_uvs, materials, sources, metadata, source_faces, source_uvs, warnings = [], [], [], [], [], [], [], [], []
    for source_id, (loop, tex, mat, meta, line_no) in enumerate(native):
        points = arr[loop]
        normal = _polygon_normal(points / span)
        if g.len3(normal) < 0.5:
            raise ValueError(f"OBJ line {line_no}: face is degenerate or self-intersecting")
        origin = points.mean(axis=0)
        projected = _frame(normal, origin, points)
        try:
            tris = _validate_polygon(projected.tolist(), eps)
        except ValueError as exc:
            raise ValueError(f"OBJ line {line_no}: {exc}") from exc
        error = float(np.abs((points - origin) @ normal).max()) * scale
        lengths = np.linalg.norm(np.roll(points, -1, axis=0) - points, axis=1)
        flat_lengths = np.linalg.norm(np.roll(projected, -1, axis=0) - projected, axis=1)
        edge_error = float(np.abs(lengths - flat_lengths).max()) * scale
        pieces = [list(range(len(loop)))]
        if len(loop) > 3 and (error > planar_tolerance_mm or edge_error > planar_tolerance_mm):
            pieces = [list(t) for t in tris]
            warnings.append(f"OBJ line {line_no}: nonplanar source face {source_id + 1} split into {len(pieces)} working triangles")
        source_faces.append(loop[:])
        source_uvs.append(tex)
        for corners in pieces:
            work_loop = [loop[k] for k in corners]
            faces.append(work_loop)
            normals.append(_polygon_normal(arr[work_loop] / span).tolist())
            corner_uvs = [tex[k] for k in corners]
            face_uvs.append(corner_uvs if all(uv is not None for uv in corner_uvs) else None)
            materials.append(mat)
            sources.append(source_id)
            metadata.append(dict(meta))
    return ObjMesh(vertices, faces, normals, face_uvs, materials, sources, metadata, source_faces, source_uvs, warnings, span)


def _boundary_loops(face_ids, faces, edges):
    members = set(face_ids)
    boundary, internal = [], []
    for fid in face_ids:
        loop = faces[fid]
        for k, u in enumerate(loop):
            v = loop[(k + 1) % len(loop)]
            key = (min(u, v), max(u, v))
            uses = edges[key]
            if len(uses) == 2 and all(f in members for f, _, _ in uses) and uses[0][1:] == uses[1][1:][::-1]:
                if fid == uses[0][0]:
                    internal.append(list(key))
            else:
                boundary.append((u, v))
    outgoing, incoming = {}, {}
    for u, v in boundary:
        if u in outgoing or v in incoming:
            return None, []
        outgoing[u] = v
        incoming[v] = u
    if outgoing.keys() != incoming.keys() or not outgoing:
        return None, []
    remaining, loops = set(outgoing), []
    while remaining:
        start = min(remaining)
        current, ring = start, []
        while current in remaining:
            remaining.remove(current)
            ring.append(current)
            current = outgoing[current]
        if current != start or len(ring) < 3:
            return None, []
        loops.append(ring)
    return loops, internal


def identify_planar_patches(mesh: ObjMesh, model_span_mm=250.0, planar_tolerance_mm=0.1, angle_tolerance_deg=1.0):
    points = np.asarray(mesh.vertices, dtype=np.float64)
    normals = np.asarray(mesh.normals, dtype=np.float64)
    scale = model_span_mm / mesh.span
    tolerance = planar_tolerance_mm / scale
    cos_limit = math.cos(math.radians(angle_tolerance_deg))
    eps = (mesh.span * 1e-10) ** 2
    edges = defaultdict(list)
    neighbors = [[] for _ in mesh.faces]
    for fid, loop in enumerate(mesh.faces):
        for k, u in enumerate(loop):
            v = loop[(k + 1) % len(loop)]
            edges[(min(u, v), max(u, v))].append((fid, u, v))
    nonmanifold = sum(len(uses) > 2 for uses in edges.values())
    flipped = 0
    for uses in edges.values():
        if len(uses) != 2:
            continue
        (a, u, v), (b, x, y) = uses
        if (u, v) != (y, x):
            flipped += 1
            continue
        if mesh.metadata[a]["object_id"] != mesh.metadata[b]["object_id"]:
            continue
        neighbors[a].append(b)
        neighbors[b].append(a)
    assigned = [-1] * len(mesh.faces)
    patches = []
    warnings = list(mesh.warnings)

    def make_patch(ids, normal, origin, max_error, edge_error):
        loops, internal = _boundary_loops(ids, mesh.faces, edges)
        if loops is None:
            return None
        return {"id": len(patches) + 1, "kind": "planar", "face_ids": ids, "normal": list(map(float, normal)), "origin": list(map(float, origin)), "boundary_loops": loops, "internal_edges": internal, "max_error_mm": max_error * scale, "max_edge_error_mm": edge_error * scale}

    for seed in range(len(mesh.faces)):
        if assigned[seed] >= 0:
            continue
        normal = normals[seed]
        origin = points[mesh.faces[seed]].mean(axis=0)
        axis = np.eye(3)[int(np.argmin(np.abs(normal)))]
        u = np.cross(axis, normal)
        u /= np.linalg.norm(u)
        basis = np.column_stack((u, np.cross(normal, u)))
        queue, seen, accepted, projected = deque([seed]), {seed}, [], {}
        max_error = edge_error = 0.0
        index = None
        try:
            while queue:
                fid = queue.popleft()
                if assigned[fid] >= 0:
                    continue
                verts = points[mesh.faces[fid]]
                if float(np.dot(normal, normals[fid])) < cos_limit:
                    continue
                distances = np.abs((verts - origin) @ normal)
                err = float(distances.max())
                if err > tolerance + mesh.span * 1e-12:
                    continue
                flat = (verts - origin) @ basis
                lengths = np.linalg.norm(np.roll(verts, -1, axis=0) - verts, axis=1)
                flat_lengths = np.linalg.norm(np.roll(flat, -1, axis=0) - flat, axis=1)
                eerr = float(np.abs(lengths - flat_lengths).max())
                if eerr > tolerance or g.polygon_area(flat) <= eps:
                    continue
                poly = flat.tolist()
                bb = g.bbox(poly)
                candidates = list(index.intersection(bb)) if index is not None else accepted
                if any(g.bbox_overlap(g.bbox(projected[other]), bb, mesh.span * 1e-12) and _overlap(projected[other], poly, eps) for other in candidates):
                    continue
                if index is None and accepted:
                    index = Index()
                    for other in accepted:
                        index.insert(other, g.bbox(projected[other]))
                if index is not None:
                    index.insert(fid, bb)
                accepted.append(fid)
                projected[fid] = poly
                assigned[fid] = len(patches)
                max_error, edge_error = max(max_error, err), max(edge_error, eerr)
                for other in neighbors[fid]:
                    if other not in seen and assigned[other] < 0:
                        seen.add(other)
                        queue.append(other)
        finally:
            if index is not None:
                index.close()
        patch = make_patch(accepted, normal, origin, max_error, edge_error)
        if patch is not None:
            patches.append(patch)
        else:
            warnings.append(f"Region starting at working face {seed + 1} has an ambiguous boundary; kept as individual patches")
            for fid in accepted:
                assigned[fid] = len(patches)
                verts = points[mesh.faces[fid]]
                n = normals[fid]
                c = verts.mean(axis=0)
                flat = _frame(n, c, verts)
                err = float(np.abs((verts - c) @ n).max())
                eerr = float(np.abs(np.linalg.norm(np.roll(verts, -1, axis=0) - verts, axis=1) - np.linalg.norm(np.roll(flat, -1, axis=0) - flat, axis=1)).max())
                single = make_patch([fid], n, c, err, eerr)
                if single is None:
                    raise ValueError(f"Working face {fid + 1} has no valid boundary")
                patches.append(single)
    if nonmanifold:
        warnings.append(f"{nonmanifold} non-manifold edges excluded from patch growth")
    if flipped:
        warnings.append(f"{flipped} inconsistently oriented edges excluded from patch growth")
    return patches, {"source_face_count": len(mesh.source_faces), "working_face_count": len(mesh.faces), "patch_count": len(patches), "model_span_mm": model_span_mm, "planar_tolerance_mm": planar_tolerance_mm, "angle_tolerance_deg": angle_tolerance_deg, "warnings": warnings, "nonmanifold_edge_count": nonmanifold}


def _obj_payload(mesh, patches, report):
    source_materials = dict(zip(mesh.sources, mesh.materials))
    return {"vertices": mesh.vertices, "faces": mesh.faces, "normals": mesh.normals, "face_tex_uvs": mesh.face_uvs, "face_materials": mesh.materials, "obj_face_sources": mesh.sources, "obj_face_metadata": mesh.metadata, "obj_source_faces": mesh.source_faces, "obj_source_face_tex_uvs": mesh.source_uvs, "obj_source_face_materials": [source_materials[i] for i in range(len(mesh.source_faces))], "obj_patches": patches, "obj_patch_report": report}


def recognize_obj_patches(source: str | bytes | Path, model_span_mm=250.0, planar_tolerance_mm=0.1):
    mesh = parse_obj(source, model_span_mm, planar_tolerance_mm)
    patches, report = identify_planar_patches(mesh, model_span_mm, planar_tolerance_mm)
    return _obj_payload(mesh, patches, report)


def recognize_obj_manufacturing_patches(source: str | bytes | Path | ObjMesh, model_span_mm=250.0, planar_tolerance_mm=0.1):
    from .obj_manufacturing_patches import PartitionParameters, partition_obj_manufacturing_patches

    mesh = source if isinstance(source, ObjMesh) else parse_obj(source, model_span_mm, planar_tolerance_mm)
    partition = partition_obj_manufacturing_patches(
        mesh, PartitionParameters(planar_tolerance_mm=planar_tolerance_mm), model_span_mm=model_span_mm,
    )
    structured = partition['structured']
    report = {'source_face_count': len(mesh.source_faces), 'working_face_count': len(mesh.faces),
              'patch_count': len(structured['patches']), 'model_span_mm': model_span_mm,
              'planar_tolerance_mm': planar_tolerance_mm, 'warnings': list(mesh.warnings),
              'method': 'obj_structure_manufacturing', 'status': partition['status'],
              'kind_counts': structured['summary']['kind_counts']}
    payload = _obj_payload(mesh, structured['patches'], report)
    payload['obj_manufacturing'] = {
        'schema_version': 1, 'status': partition['status'], 'model_span_mm': model_span_mm,
        'parameters': partition['parameters'], 'network_summary': partition['network_summary'],
        'patches': structured['patches'], 'edges': structured['edges'], 'summary': structured['summary'],
    }
    return payload
