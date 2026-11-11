"""Bridge between SEGA 3D part segmentation and the Kruskal 2D unfolder + glue tab layout engine."""

from __future__ import annotations

import math
from typing import Any

from . import geom as g
from .layout import (
    _corner_map,
    _free_angle,
    _island_mm,
    _make_tab,
    _overlaps_any,
    build_tabs,
    fold_kind,
)
from .unfold import KIND_BOUNDARY, KIND_CUT, KIND_FOLD, edge_key, unfold


def _build_boundary_tabs_for_island(
    res,
    isl,
    mm_faces: dict[int, list[tuple[float, float]]],
    existing_tabs: list[Any],
    locked_local_keys: set[tuple[int, int]],
    part_index: int,
    tab_height: float = 7.0,
    tab_angle_deg: float = 45.0,
) -> list[dict[str, Any]]:
    """Build collision-checked trapezoid glue tabs along inter-part boundary edges."""
    if not locked_local_keys:
        return []

    angle = math.radians(max(15.0, min(89.0, tab_angle_deg)))
    eps = 1e-9
    flaps: list[dict[str, Any]] = []

    obstacles = [(pts, g.bbox(pts)) for pts in mm_faces.values()]
    for tab in existing_tabs:
        obstacles.append((tab.points, g.bbox(tab.points)))
    cmap = _corner_map(res, isl, mm_faces)

    boundary_seq = 0
    for f in isl.order:
        face = res.faces[f]
        pts = mm_faces[f]
        count = len(face.loop)
        for k in range(count):
            va = face.loop[k]
            vb = face.loop[(k + 1) % count]
            key = edge_key(va, vb)
            info = res.edges.get(key)
            if info is None or info.kind != KIND_BOUNDARY or key not in locked_local_keys:
                continue

            a, b = pts[k], pts[(k + 1) % count]
            tol = max(g.len2(g.sub2(b, a)) * 1e-6, 1e-9)
            free_a = _free_angle(cmap, va, a, g.sub2(b, a), True, tol)
            free_b = _free_angle(cmap, vb, b, g.sub2(a, b), False, tol)
            ang_a = max(math.radians(3.0), min(angle, free_a * 0.8))
            ang_b = max(math.radians(3.0), min(angle, free_b * 0.8))

            # Mitered Flaps (角分线自适应倒角)
            p_prev = pts[(k - 1) % count]
            p_next = pts[(k + 2) % count]
            d_ab = g.sub2(b, a)
            d_ap = g.sub2(p_prev, a)
            d_ba = g.sub2(a, b)
            d_bn = g.sub2(p_next, b)
            len_ab = g.len2(d_ab)
            len_ap = g.len2(d_ap)
            len_bn = g.len2(d_bn)
            if len_ab > 1e-9 and len_ap > 1e-9:
                cos_a = max(-1.0, min(1.0, g.dot2(d_ab, d_ap) / (len_ab * len_ap)))
                alpha_a = math.acos(cos_a)
                if alpha_a < math.radians(90.0):
                    ang_a = min(ang_a, max(math.radians(3.0), alpha_a * 0.5))

            if len_ab > 1e-9 and len_bn > 1e-9:
                cos_b = max(-1.0, min(1.0, g.dot2(d_ba, d_bn) / (len_ab * len_bn)))
                alpha_b = math.acos(cos_b)
                if alpha_b < math.radians(90.0):
                    ang_b = min(ang_b, max(math.radians(3.0), alpha_b * 0.5))

            placed_poly = None
            for shrink in (1.0, 0.75, 0.5, 0.35):
                poly = _make_tab(a, b, tab_height * shrink, ang_a, ang_b)
                if poly is not None and not _overlaps_any(poly, obstacles, eps):
                    placed_poly = poly
                    break

            if placed_poly is not None:
                obstacles.append((placed_poly, g.bbox(placed_poly)))
                boundary_seq += 1
                flaps.append(
                    {
                        "edgeId": f"part_{part_index + 1}_isl_{isl.index}_bnd_{boundary_seq}",
                        "points": placed_poly,
                        "label": f"S{boundary_seq}",
                        "targetIslandId": 1 if part_index > 0 else 2,
                    }
                )
    return flaps


def unfold_single_part(
    global_vertices: list[list[float]],
    global_faces: list[list[int]],
    part_face_ids: list[int],
    locked_global_edges: set[tuple[int, int]],
    part_index: int,
    unit_scale: float,
    target_width: float = 170.0,
    target_height: float = 135.0,
    obj_patches: list[dict[str, Any]] | None = None,
    seam_global_edges=(),
    barrier_global_edges=(),
    planar_tolerance_mm: float = 0.1,
) -> dict[str, Any]:
    """Unfold the triangles belonging to a single segmented part at a unified physical scale
    `unit_scale` (canvas pixels per 3D model unit), returning both the combined part layout
    and each independently draggable sub-island.
    """
    if not part_face_ids:
        return {
            "face_uvs": {},
            "face_edge_types": {},
            "face_fold_line_hidden": {},
            "face_unfold_cut_reasons": {},
            "patch_unfold_diagnostics": [],
            "flaps": [],
            "bounds": {"width": target_width, "height": target_height},
            "sub_islands": [],
            "sub_island_count": 0,
            "priority": "auto",
            "glue_count": 0,
        }

    # 1. Build compact local mesh for this part
    global_to_local_vert: dict[int, int] = {}
    local_verts: list[tuple[float, float, float]] = []
    local_polygons: list[list[int]] = []
    local_to_global_face: list[int] = []

    for gf_idx in part_face_ids:
        if gf_idx < 0 or gf_idx >= len(global_faces):
            continue
        tri = global_faces[gf_idx]
        local_loop: list[int] = []
        for gv_idx in tri:
            lv_idx = global_to_local_vert.get(gv_idx)
            if lv_idx is None:
                lv_idx = len(local_verts)
                global_to_local_vert[gv_idx] = lv_idx
                v = global_vertices[gv_idx]
                local_verts.append((float(v[0]), float(v[1]), float(v[2])))
            local_loop.append(lv_idx)
        local_polygons.append(local_loop)
        local_to_global_face.append(gf_idx)

    locked_local_keys: set[tuple[int, int]] = set()
    for ga, gb in locked_global_edges:
        la = global_to_local_vert.get(ga)
        lb = global_to_local_vert.get(gb)
        if la is not None and lb is not None:
            locked_local_keys.add(edge_key(la, lb))

    local_groups = None
    patch_by_local_face = {}
    global_to_local_face = {gf: lf for lf, gf in enumerate(local_to_global_face)}
    if obj_patches is not None:
        local_groups = []
        for patch in obj_patches:
            members = [global_to_local_face[fid] for fid in patch['face_ids'] if fid in global_to_local_face]
            if not members:
                continue
            local_groups.append({'face_ids': members, 'kind': patch.get('kind', 'planar')})
            for fid in members:
                patch_by_local_face[fid] = patch['id']
        axes = list(zip(*local_verts))
        local_span = max(max(axis) - min(axis) for axis in axes)
        origin = local_verts[0]
        local_verts = [tuple((v[k] - origin[k]) / local_span for k in range(3)) for v in local_verts]
        unit_scale *= local_span
    local_seams = {edge_key(global_to_local_vert[a], global_to_local_vert[b]) for a, b in seam_global_edges
                   if a in global_to_local_vert and b in global_to_local_vert}
    local_barriers = {edge_key(global_to_local_vert[a], global_to_local_vert[b]) for a, b in barrier_global_edges
                      if a in global_to_local_vert and b in global_to_local_vert}

    # 2. Run Kruskal greedy unfolder with coplanar priority, valley bias, and small-piece rescue
    res = unfold(
        local_verts,
        local_polygons,
        priority="auto",
        valley_bias=0.5,
        rescue_passes=5,
        tiny=3,
        face_groups=local_groups,
        seams=local_seams,
        barriers=local_barriers,
        projection_tolerance=planar_tolerance_mm * 1.48 / unit_scale,
    )

    # 3. Build collision-checked glue tabs at unified physical scale
    tab_height = max(4.5, min(8.0, 6.0 * (160.0 / max(target_width, 160.0)) + 2.0))
    tabs = build_tabs(res, unit_scale, tab_height, 45.0)
    tabs_by_island: dict[int, list[Any]] = {}
    for t in tabs:
        tabs_by_island.setdefault(t.island, []).append(t)

    face_uvs: dict[str, list[list[float]]] = {}
    face_edge_types: dict[str, list[str]] = {}
    face_edge_labels: dict[str, list[str | None]] = {}
    face_fold_line_hidden: dict[str, list[bool]] = {}
    face_unfold_cut_reasons: dict[str, list[str | None]] = {}
    sub_islands_out: list[dict[str, Any]] = []
    combined_flaps: list[dict[str, Any]] = []

    # 4. Orient each sub-island by rotating calipers (min-area bounding box) in local coordinates
    cursor_x = 0.0
    cursor_y = 0.0
    row_h = 0.0
    max_row_w = 420.0

    for isl in res.islands:
        mm_faces = _island_mm(isl, unit_scale)
        isl_tabs = tabs_by_island.get(isl.index, [])
        bnd_flaps = _build_boundary_tabs_for_island(
            res, isl, mm_faces, isl_tabs, locked_local_keys, part_index, tab_height=tab_height
        )

        # Collect all points in this sub-island (faces + tabs) to find best orientation angle
        outline_pts: list[tuple[float, float]] = []
        for pts in mm_faces.values():
            outline_pts.extend(pts)
        for t in isl_tabs:
            outline_pts.extend(t.points)
        for bf in bnd_flaps:
            outline_pts.extend(bf["points"])

        angle = g.min_area_rect_angle(outline_pts) if outline_pts else 0.0
        rot = g.Rigid2D(angle)

        rot_faces: dict[int, list[tuple[float, float]]] = {}
        all_rot_pts: list[tuple[float, float]] = []
        for f, pts in mm_faces.items():
            r_pts = [rot.apply(p) for p in pts]
            rot_faces[f] = r_pts
            all_rot_pts.extend(r_pts)

        rot_flaps: list[dict[str, Any]] = []
        for t in isl_tabs:
            r_pts = [rot.apply(p) for p in t.points]
            all_rot_pts.extend(r_pts)
            partner_f, partner_k = (t.partner if t.partner else (None, None))
            target_gf = local_to_global_face[partner_f] if (partner_f is not None and 0 <= partner_f < len(local_to_global_face)) else None
            source_gf = local_to_global_face[t.face] if (0 <= t.face < len(local_to_global_face)) else t.face
            rot_flaps.append(
                {
                    "edgeId": f"part_{part_index + 1}_isl_{isl.index}_cut_{t.number}",
                    "points": r_pts,
                    "label": f"#{t.number:02d}",
                    "pairId": t.number,
                    "faceId": source_gf,
                    "edgeIdx": t.corner,
                    "targetFaceId": target_gf,
                    "targetEdgeIdx": partner_k,
                    "targetIslandId": part_index + 1,
                }
            )
        for bf in bnd_flaps:
            r_pts = [rot.apply(p) for p in bf["points"]]
            all_rot_pts.extend(r_pts)
            rot_flaps.append(
                {
                    "edgeId": bf["edgeId"],
                    "points": r_pts,
                    "label": bf["label"],
                    "targetIslandId": bf["targetIslandId"],
                }
            )

        if all_rot_pts:
            min_x, min_y, max_x, max_y = g.bbox(all_rot_pts)
        else:
            min_x = min_y = 0.0
            max_x = max_y = 40.0

        w = max(max_x - min_x, 12.0)
        h = max(max_y - min_y, 12.0)
        pad = 6.0

        if cursor_x > 0 and cursor_x + w > max_row_w:
            cursor_x = 0.0
            cursor_y += row_h + 28.0
            row_h = 0.0

        # Local coordinates within this sub-island: [pad .. pad + w] x [pad .. pad + h]
        # Flip Y (max_y - y) so SVG y-down matches outward winding without mirror reflection
        def to_isl_local(pt: tuple[float, float]) -> list[float]:
            return [
                round(pt[0] - min_x + pad, 2),
                round(max_y - pt[1] + pad, 2),
            ]

        isl_global_face_ids: list[int] = []
        for local_f, pts in rot_faces.items():
            face_obj = res.faces[local_f]
            if face_obj is None:
                continue
            gf_idx = local_to_global_face[face_obj.source]
            isl_global_face_ids.append(gf_idx)
            face_uvs[str(gf_idx)] = [to_isl_local(p) for p in pts]

            edge_types: list[str] = []
            edge_labels: list[str | None] = []
            hidden_lines: list[bool] = []
            cut_reasons: list[str | None] = []
            count = len(face_obj.loop)
            for k in range(count):
                key = edge_key(face_obj.loop[k], face_obj.loop[(k + 1) % count])
                info = res.edges.get(key)
                hidden_lines.append(bool(info is not None and info.kind == KIND_FOLD and len(info.uses) == 2
                                         and local_f in patch_by_local_face
                                         and all(f in res.validated_planar_faces and patch_by_local_face.get(f) == patch_by_local_face[local_f] for f, _ in info.uses)))
                cut_reasons.append(info.cut_reason if info is not None and info.kind != KIND_FOLD else None)
                if info is None or info.kind in (KIND_CUT, KIND_BOUNDARY):
                    edge_types.append("cut")
                    if info is not None and info.kind == KIND_CUT and info.number > 0:
                        edge_labels.append(f"#{info.number:02d}")
                    else:
                        edge_labels.append(None)
                else:
                    fk = fold_kind(info) or "flat"
                    edge_types.append(fk)
                    edge_labels.append(None)
            face_edge_types[str(gf_idx)] = edge_types
            face_edge_labels[str(gf_idx)] = edge_labels
            face_fold_line_hidden[str(gf_idx)] = hidden_lines
            face_unfold_cut_reasons[str(gf_idx)] = cut_reasons

        isl_flaps_local: list[dict[str, Any]] = []
        for rf in rot_flaps:
            flap_entry = {
                "edgeId": rf["edgeId"],
                "points": [to_isl_local(p) for p in rf["points"]],
                "label": rf["label"],
                "pairId": rf.get("pairId"),
                "faceId": rf.get("faceId"),
                "edgeIdx": rf.get("edgeIdx"),
                "targetFaceId": rf.get("targetFaceId"),
                "targetEdgeIdx": rf.get("targetEdgeIdx"),
                "targetIslandId": rf["targetIslandId"],
            }
            isl_flaps_local.append(flap_entry)
            combined_flaps.append(flap_entry)

        sub_islands_out.append(
            {
                "sub_index": isl.index,
                "face_ids": isl_global_face_ids,
                "flaps": isl_flaps_local,
                "bounds": {
                    "width": round(w + 2 * pad, 1),
                    "height": round(h + 2 * pad, 1),
                },
                "local_offset": {
                    "x": round(cursor_x, 1),
                    "y": round(cursor_y, 1),
                },
            }
        )

        cursor_x += w + 2 * pad + 24.0
        if h + 2 * pad > row_h:
            row_h = h + 2 * pad

    first_bounds = (
        sub_islands_out[0]["bounds"]
        if sub_islands_out
        else {"width": target_width, "height": target_height}
    )

    where = {fid: island.index for island in res.islands for fid in island.faces}
    local_to_global_vert = {local: global_id for global_id, local in global_to_local_vert.items()}
    patch_diagnostics = []
    for patch in obj_patches or []:
        members = {global_to_local_face[fid] for fid in patch['face_ids'] if fid in global_to_local_face}
        if not members:
            continue
        cuts = []
        for key, info in res.edges.items():
            if info.kind == KIND_FOLD or sum(fid in members for fid, _ in info.uses) < 2:
                continue
            cuts.append({'vertex_ids': sorted(local_to_global_vert[vertex] for vertex in key),
                         'face_ids': sorted(local_to_global_face[fid] for fid, _ in info.uses),
                         'reason': info.cut_reason})
        patch_diagnostics.append({
            'patch_id': patch['id'], 'kind': patch.get('kind', 'planar'),
            'face_ids': sorted(local_to_global_face[fid] for fid in members),
            'island_refs': [{'part_index': part_index, 'sub_index': index} for index in sorted({where[fid] for fid in members})],
            'additional_cuts': cuts, 'planar_projection_validated': members <= res.validated_planar_faces,
        })
    return {
        "face_uvs": face_uvs,
        "face_edge_types": face_edge_types,
        "face_edge_labels": face_edge_labels,
        "face_fold_line_hidden": face_fold_line_hidden,
        "face_unfold_cut_reasons": face_unfold_cut_reasons,
        "patch_unfold_diagnostics": patch_diagnostics,
        "flaps": combined_flaps,
        "bounds": first_bounds,
        "sub_islands": sub_islands_out,
        "sub_island_count": len(sub_islands_out),
        "priority": res.priority or "long",
        "glue_count": res.glue_count,
    }


def unfold_segmented_parts(
    vertices: list[list[float]],
    faces: list[list[int]],
    report: dict[str, Any],
    target_width: float = 170.0,
    target_height: float = 135.0,
    obj_patches: list[dict[str, Any]] | None = None,
    model_span_mm: float | None = None,
    seams=(),
    barriers=(),
    planar_tolerance_mm: float = 0.1,
) -> dict[str, Any]:
    """Unfold every segmented part in `report['regions']` at a unified physical scale
    and return per-part and per-sub-island 2D nets, edge classifications, and glue flaps.
    """
    regions = report.get("regions") or []
    locked_raw = report.get("locked_region_edges") or []
    locked_global_edges = {edge_key(int(a), int(b)) for a, b in locked_raw}

    if vertices:
        xs = [float(v[0]) for v in vertices]
        ys = [float(v[1]) for v in vertices]
        zs = [float(v[2]) for v in vertices]
        model_span = max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))
        if model_span_mm is None:
            model_span = max(model_span, 1e-6)
    else:
        model_span = 1.0

    # Adaptive unified physical scale:
    # Low-poly models (<=60 faces) map model_span -> 160px; denser models scale up with sqrt(face_count / 60) up to 520px
    face_count = max(len(faces), 1)
    adaptive_span_px = min(520.0, max(160.0, 160.0 * math.sqrt(face_count / 60.0)))
    unit_scale = (model_span_mm * 1.48 if model_span_mm is not None else adaptive_span_px) / model_span

    parts_unfolded: list[dict[str, Any]] = []
    all_face_uvs: dict[str, list[list[float]]] = {}
    all_face_edge_types: dict[str, list[str]] = {}
    all_face_edge_labels: dict[str, list[str | None]] = {}
    all_hidden_lines: dict[str, list[bool]] = {}
    all_cut_reasons: dict[str, list[str | None]] = {}
    patch_diagnostics = {}
    patches_by_face = {fid: patch for patch in (obj_patches or []) for fid in patch["face_ids"]}

    for idx, reg in enumerate(regions):
        part_face_ids = [int(fid) for fid in (reg.get("source_face_ids") or [])]
        part_patches = {patches_by_face[fid]["id"]: patches_by_face[fid] for fid in part_face_ids if fid in patches_by_face}
        part_res = unfold_single_part(
            vertices,
            faces,
            part_face_ids,
            locked_global_edges,
            part_index=idx,
            unit_scale=unit_scale,
            target_width=target_width,
            target_height=target_height,
            obj_patches=list(part_patches.values()) if obj_patches is not None else None,
            seam_global_edges=seams,
            barrier_global_edges=barriers,
            planar_tolerance_mm=planar_tolerance_mm,
        )
        all_face_uvs.update(part_res["face_uvs"])
        all_cut_reasons.update(part_res['face_unfold_cut_reasons'])
        for diagnostic in part_res['patch_unfold_diagnostics']:
            pid = diagnostic['patch_id']
            if pid not in patch_diagnostics:
                patch_diagnostics[pid] = diagnostic
            else:
                previous = patch_diagnostics[pid]
                previous['face_ids'] = sorted(set(previous['face_ids']) | set(diagnostic['face_ids']))
                previous['island_refs'].extend(diagnostic['island_refs'])
                previous['additional_cuts'].extend(diagnostic['additional_cuts'])
                previous['planar_projection_validated'] &= diagnostic['planar_projection_validated']
        all_hidden_lines.update(part_res["face_fold_line_hidden"])
        all_face_edge_types.update(part_res["face_edge_types"])
        all_face_edge_labels.update(part_res.get("face_edge_labels", {}))
        parts_unfolded.append(
            {
                "region_id": int(reg.get("id", idx)),
                "part_index": idx,
                "flaps": part_res["flaps"],
                "bounds": part_res["bounds"],
                "sub_islands": part_res["sub_islands"],
                "sub_island_count": part_res["sub_island_count"],
                "priority": part_res["priority"],
                "glue_count": part_res["glue_count"],
            }
        )

    edge_uses = {}
    for fid, face in enumerate(faces):
        for corner, vertex in enumerate(face):
            edge_uses.setdefault(edge_key(vertex, face[(corner + 1) % len(face)]), []).append((fid, corner))
    for key, uses in edge_uses.items():
        if len(uses) < 2:
            continue
        for fid, corner in uses:
            reasons = all_cut_reasons.get(str(fid))
            if reasons is not None and reasons[corner] == 'boundary':
                reasons[corner] = 'part_boundary'
    for diagnostic in patch_diagnostics.values():
        members = set(diagnostic['face_ids'])
        diagnostic['additional_cuts'] = []
        for key, uses in edge_uses.items():
            inside = [(fid, corner) for fid, corner in uses if fid in members]
            if len(inside) < 2:
                continue
            reasons = [all_cut_reasons[str(fid)][corner] for fid, corner in inside]
            reason = next((reason for reason in reasons if reason is not None), None)
            if reason is not None:
                diagnostic['additional_cuts'].append({'vertex_ids': list(key),
                                                     'face_ids': sorted(fid for fid, _ in uses),
                                                     'reason': reason})
    return {
        "face_uvs": all_face_uvs,
        "face_edge_types": all_face_edge_types,
        "face_edge_labels": all_face_edge_labels,
        "face_fold_line_hidden": all_hidden_lines,
        "face_unfold_cut_reasons": all_cut_reasons,
        "patch_unfold_diagnostics": list(patch_diagnostics.values()),
        "parts": parts_unfolded,
    }
