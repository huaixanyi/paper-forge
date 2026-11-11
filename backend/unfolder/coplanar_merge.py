"""
Coplanar Triangle Merge & Native Polyhedral Mesh Processing Engine.
Preserves native quads (Quad) and n-gons (N-gon) from OBJ/FBX files,
and performs coplanar dihedral angle clustering (theta < 1.0 deg) and boundary loop
reconstruction (Tris-to-Quads Merge) for triangulated formats like STL.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np

from . import geom as g


def parse_obj_polyhedral(
    source: Union[str, bytes, Path]
) -> Tuple[
    List[List[float]],          # vertices
    List[List[int]],            # faces (loops of vertex indices, 3, 4, 5+ vertices)
    List[List[float]],          # face normals
    List[Optional[List[List[float]]]],  # face_tex_uvs (per-face UV corners)
    List[Optional[str]],        # face_materials (usemtl)
]:
    """
    Native lightweight polyhedral Wavefront OBJ parser.
    Preserves exact vertex positions (v) and arbitrary-sided polygon faces (f),
    retaining Quads and N-gons without mandatory triangulation.
    """
    if isinstance(source, Path):
        text = source.read_text(encoding="utf-8-sig", errors="replace")
    elif isinstance(source, bytes):
        text = ""
        for enc in ("utf-8-sig", "utf-8", "gbk", "shift_jis", "latin-1"):
            try:
                text = source.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if not text:
            text = source.decode("utf-8", errors="replace")
    else:
        text = source

    vertices: List[List[float]] = []
    uv_coords: List[List[float]] = []
    faces: List[List[int]] = []
    face_normals: List[List[float]] = []
    face_tex_uvs: List[Optional[List[List[float]]]] = []
    face_materials: List[Optional[str]] = []

    current_mtl: Optional[str] = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if not parts:
            continue
        cmd = parts[0].lower()

        if cmd == "v" and len(parts) >= 4:
            try:
                vertices.append([float(parts[1]), float(parts[2]), float(parts[3])])
            except ValueError:
                continue

        elif cmd == "vt" and len(parts) >= 3:
            try:
                u = round(float(parts[1]), 6)
                v = round(float(parts[2]), 6)
                uv_coords.append([u, v])
            except ValueError:
                continue

        elif cmd == "usemtl" and len(parts) >= 2:
            current_mtl = " ".join(parts[1:]).strip()

        elif cmd == "f" and len(parts) >= 4:
            tokens = parts[1:]
            v_loop: List[int] = []
            uv_loop: List[List[float]] = []
            has_valid_uvs = True

            for token in tokens:
                sub_parts = token.split("/")
                v_raw = int(sub_parts[0])
                v_idx = (len(vertices) + v_raw) if v_raw < 0 else (v_raw - 1)
                if 0 <= v_idx < len(vertices):
                    v_loop.append(v_idx)
                else:
                    break

                if len(sub_parts) > 1 and sub_parts[1]:
                    vt_raw = int(sub_parts[1])
                    vt_idx = (len(uv_coords) + vt_raw) if vt_raw < 0 else (vt_raw - 1)
                    if 0 <= vt_idx < len(uv_coords):
                        uv_loop.append(uv_coords[vt_idx])
                    else:
                        has_valid_uvs = False
                else:
                    has_valid_uvs = False

            if len(v_loop) >= 3:
                faces.append(v_loop)
                # Compute face normal via Newell method
                pts = [vertices[i] for i in v_loop]
                n = g.newell_normal(pts)
                face_normals.append([round(n[0], 5), round(n[1], 5), round(n[2], 5)])
                face_tex_uvs.append(uv_loop if (has_valid_uvs and len(uv_loop) == len(v_loop)) else None)
                face_materials.append(current_mtl)

    return vertices, faces, face_normals, face_tex_uvs, face_materials


def merge_coplanar_triangles(
    vertices: Union[List[List[float]], np.ndarray],
    faces: Union[List[List[int]], np.ndarray],
    face_normals: Optional[Union[List[List[float]], np.ndarray]] = None,
    face_materials: Optional[List[Optional[str]]] = None,
    face_tex_uvs: Optional[List[Optional[List[List[float]]]]] = None,
    threshold_deg: float = 1.0,
    weld_vertices: bool = True,
) -> Tuple[
    List[List[int]],                      # merged faces (quads and remaining tris)
    List[List[float]],                    # merged normals
    List[Optional[str]],                  # merged materials
    List[Optional[List[List[float]]]],    # merged tex UVs
]:
    """
    Tris-to-Quads Merge:
    Takes a triangulated surface (e.g. from STL format), detects shared edges between
    adjacent coplanar triangles (dihedral angle theta < threshold_deg, default 1.0 deg),
    and reconstructs native 4-vertex Quad polygons by dissolving internal diagonals.

    Guarantees:
    - Zero self-intersection or bow-tie artifacts (strict planar convexity check).
    - Preserves material boundaries (triangles of different materials are never merged).
    - Non-destructive: curved regions (theta >= threshold_deg) stay as clean triangles.
    """
    verts_arr = np.asarray(vertices, dtype=np.float64)
    faces_arr = [list(f) for f in faces]
    n_faces = len(faces_arr)

    if n_faces == 0:
        return [], [], [], []

    if weld_vertices:
        unique_map: Dict[Tuple[float, float, float], int] = {}
        remap: Dict[int, int] = {}
        clean_verts: List[List[float]] = []
        for v_idx, v in enumerate(verts_arr):
            key = (round(float(v[0]), 5), round(float(v[1]), 5), round(float(v[2]), 5))
            if key not in unique_map:
                new_id = len(clean_verts)
                unique_map[key] = new_id
                clean_verts.append([float(v[0]), float(v[1]), float(v[2])])
            remap[v_idx] = unique_map[key]
        if len(clean_verts) < len(verts_arr):
            verts_arr = np.asarray(clean_verts, dtype=np.float64)
            faces_arr = [[remap[idx] for idx in f] for f in faces_arr]

    # Compute or validate normals
    if face_normals is None or len(face_normals) != n_faces:
        normals_list: List[List[float]] = []
        for f in faces_arr:
            pts = [verts_arr[i] for i in f]
            n = g.newell_normal(pts)
            normals_list.append([n[0], n[1], n[2]])
        normals_arr = np.asarray(normals_list, dtype=np.float64)
    else:
        normals_arr = np.asarray(face_normals, dtype=np.float64)

    cos_threshold = math.cos(math.radians(max(0.01, threshold_deg)))

    # Step 1: Map undirected edges to adjacent faces: (min(u, v), max(u, v)) -> list of (face_idx, pos_u, pos_v)
    edge_map: Dict[Tuple[int, int], List[Tuple[int, int, int]]] = {}
    for f_idx, f in enumerate(faces_arr):
        k = len(f)
        for i in range(k):
            u = f[i]
            v = f[(i + 1) % k]
            e_key = (u, v) if u < v else (v, u)
            if e_key not in edge_map:
                edge_map[e_key] = []
            edge_map[e_key].append((f_idx, u, v))

    # Step 2: Identify candidate coplanar triangle pairs
    candidates: List[Tuple[float, int, int, List[int], Optional[List[List[float]]]]] = []

    for e_key, uses in edge_map.items():
        if len(uses) != 2:
            continue
        (f1, u1, v1), (f2, u2, v2) = uses
        # Only merge 3-vertex triangles
        if len(faces_arr[f1]) != 3 or len(faces_arr[f2]) != 3:
            continue

        # Check material consistency
        if face_materials is not None:
            m1 = face_materials[f1] if f1 < len(face_materials) else None
            m2 = face_materials[f2] if f2 < len(face_materials) else None
            if m1 != m2:
                continue

        # Check dihedral angle between face normals
        n1 = normals_arr[f1]
        n2 = normals_arr[f2]
        dot_n = float(np.dot(n1, n2))
        if dot_n < cos_threshold:
            continue

        # Geometric reconstruction of the 4-vertex quad
        # Triangle 1 has vertices (u, v, w1) in cyclic order
        loop1 = faces_arr[f1]
        k1 = loop1.index(u1)
        # Verify directed order: is v1 the next vertex?
        if loop1[(k1 + 1) % 3] == v1:
            u_shared, v_shared = u1, v1
            w1 = loop1[(k1 + 2) % 3]
        else:
            u_shared, v_shared = v1, u1
            w1 = loop1[(k1 + 1) % 3]

        loop2 = faces_arr[f2]
        # In a consistently oriented 2-manifold, triangle 2 should traverse shared edge as (v_shared -> u_shared)
        if v_shared in loop2 and u_shared in loop2:
            k2 = loop2.index(v_shared)
            if loop2[(k2 + 1) % 3] == u_shared:
                w2 = loop2[(k2 + 2) % 3]
            else:
                w2 = loop2[(k2 + 1) % 3]
        else:
            continue

        # Combined perimeter in counter-clockwise order:
        # loop1: u_shared -> v_shared -> w1 -> u_shared
        # loop2: v_shared -> u_shared -> w2 -> v_shared
        # Unified quad: (u_shared, w2, v_shared, w1)
        quad_indices = [u_shared, w2, v_shared, w1]

        # Convexity & planarity verification
        p0 = verts_arr[quad_indices[0]]
        p1 = verts_arr[quad_indices[1]]
        p2 = verts_arr[quad_indices[2]]
        p3 = verts_arr[quad_indices[3]]
        quad_pts = [p0, p1, p2, p3]

        avg_n = n1 + n2
        len_avg_n = float(np.linalg.norm(avg_n))
        if len_avg_n < 1e-9:
            continue
        avg_n /= len_avg_n

        # Check strict convexity: all 4 consecutive cross products must agree with avg_n
        is_convex = True
        for ci in range(4):
            e_a = quad_pts[(ci + 1) % 4] - quad_pts[ci]
            e_b = quad_pts[(ci + 2) % 4] - quad_pts[(ci + 1) % 4]
            cp = np.cross(e_a, e_b)
            if np.dot(cp, avg_n) <= 1e-7:
                is_convex = False
                break
        if not is_convex:
            continue

        # Check planarity: max distance from best-fit plane
        c_quad = (p0 + p1 + p2 + p3) / 4.0
        max_dist = max(abs(float(np.dot(p - c_quad, avg_n))) for p in quad_pts)
        diag1 = float(np.linalg.norm(p2 - p0))
        diag2 = float(np.linalg.norm(p3 - p1))
        scale = max(diag1, diag2, 1e-6)
        if (max_dist / scale) > 0.02:
            continue

        # Quality score: squareness penalty (angles close to 90 deg = 0 penalty)
        penalty = abs(1.0 - dot_n)
        for ci in range(4):
            v_prev = quad_pts[(ci + 3) % 4] - quad_pts[ci]
            v_next = quad_pts[(ci + 1) % 4] - quad_pts[ci]
            len_prev = np.linalg.norm(v_prev)
            len_next = np.linalg.norm(v_next)
            if len_prev > 1e-9 and len_next > 1e-9:
                cos_ang = np.dot(v_prev, v_next) / (len_prev * len_next)
                penalty += abs(cos_ang)  # cos(90°) = 0, so closer to 0 is better

        # UV handling if provided
        merged_uv: Optional[List[List[float]]] = None
        if face_tex_uvs is not None and face_tex_uvs[f1] and face_tex_uvs[f2]:
            uv1 = face_tex_uvs[f1]
            uv2 = face_tex_uvs[f2]
            # Map vertex to UV
            v_to_uv = {}
            for idx_v, v_id in enumerate(loop1):
                if idx_v < len(uv1):
                    v_to_uv[v_id] = uv1[idx_v]
            for idx_v, v_id in enumerate(loop2):
                if idx_v < len(uv2):
                    v_to_uv[v_id] = uv2[idx_v]
            if all(v_id in v_to_uv for v_id in quad_indices):
                merged_uv = [v_to_uv[v_id] for v_id in quad_indices]

        candidates.append((penalty, f1, f2, quad_indices, merged_uv))

    # Step 3: Greedily merge non-conflicting pairs (best squareness first)
    candidates.sort(key=lambda c: c[0])
    used_faces = set()
    merged_quads: List[Tuple[List[int], List[float], Optional[str], Optional[List[List[float]]]]] = []

    for _, f1, f2, quad_indices, merged_uv in candidates:
        if f1 in used_faces or f2 in used_faces:
            continue
        used_faces.add(f1)
        used_faces.add(f2)

        avg_n = (normals_arr[f1] + normals_arr[f2]) * 0.5
        n_len = float(np.linalg.norm(avg_n))
        n_unit = (avg_n / n_len).tolist() if n_len > 1e-9 else [0.0, 1.0, 0.0]

        mat = face_materials[f1] if face_materials and f1 < len(face_materials) else None
        merged_quads.append((quad_indices, n_unit, mat, merged_uv))

    # Step 4: Assemble final faces (merged quads + untouched triangles)
    result_faces: List[List[int]] = []
    result_normals: List[List[float]] = []
    result_materials: List[Optional[str]] = []
    result_tex_uvs: List[Optional[List[List[float]]]] = []

    # Keep original triangle order where possible, or append quads
    for f_idx, f in enumerate(faces_arr):
        if f_idx in used_faces:
            continue
        result_faces.append(f)
        result_normals.append(normals_arr[f_idx].tolist())
        result_materials.append(face_materials[f_idx] if face_materials and f_idx < len(face_materials) else None)
        result_tex_uvs.append(face_tex_uvs[f_idx] if face_tex_uvs and f_idx < len(face_tex_uvs) else None)

    for quad_indices, n_unit, mat, merged_uv in merged_quads:
        result_faces.append(quad_indices)
        result_normals.append(n_unit)
        result_materials.append(mat)
        result_tex_uvs.append(merged_uv)

    return result_faces, result_normals, result_materials, result_tex_uvs
