"""Thick materials: card, greyboard and corrugated board bend allowance and V-groove helpers."""

import math

from . import geom as g
from .unfold import KIND_CUT, KIND_FOLD, edge_key

MAX_ANGLE = math.radians(170.0)

PRESETS = {
    "CARDSTOCK": ("Cardstock", 0.3, "CREASE", 0.0, "TABS", False,
                  "Card and paper (up to ~0.4 mm): crease folds, glue tabs"),
    "CARDBOARD": ("Cardboard", 1.5, "CREASE", 1.5, "TABS", False,
                  "Greyboard / chipboard (~1.5 mm): creased folds round a radius, "
                  "pieces shortened to suit"),
    "FLUTE3": ("Corrugated 3 mm", 3.0, "VGROOVE", 0.0, "MITRE", True,
               "3 mm flute (E/B): V-grooved folds, mitred joins, no tabs"),
    "FLUTE5": ("Corrugated 5 mm", 5.0, "VGROOVE", 0.0, "MITRE", True,
               "5 mm flute (C): V-grooved folds, mitred joins, no tabs"),
    "FLUTE10": ("Corrugated 10 mm", 10.0, "VGROOVE", 0.0, "MITRE", True,
                "10 mm double wall: V-grooved folds, mitred joins, no tabs"),
}


def _clamp(angle):
    return max(-MAX_ANGLE, min(MAX_ANGLE, angle))


def groove_width(thickness, angle):
    """Width of the V at the grooved face for a fold of `angle` radians."""
    return 2.0 * thickness * math.tan(abs(_clamp(angle)) / 2.0)


def mitre_inset(thickness, angle):
    """How far the back is bevelled away from the edge of an outside corner."""
    return thickness * math.tan(abs(_clamp(angle)) / 2.0)


def bend_shortening(radius, angle):
    """How much shorter the printed surface is round a fold of `radius`."""
    a = abs(_clamp(angle))
    return max(0.0, radius * (2.0 * math.tan(a / 2.0) - a))


def apply_bend_allowance(res, scale, radius_mm, thickness_mm, min_angle=0.0):
    """Shorten every piece at its creased folds (CREASE style)."""
    original = getattr(res, "flat_original", None)
    if original is None:
        original = res.flat_original = {
            isl.index: {f: list(pts) for f, pts in isl.faces.items()} for isl in res.islands
        }
    for isl in res.islands:
        base = original.get(isl.index)
        if base is None:
            continue
        offset = {isl.root: (0.0, 0.0)}
        for f in isl.order:
            if f == isl.root:
                continue
            p, i, j, angle = isl.parent[f]
            ox, oy = offset[p]
            shift = 0.0
            if radius_mm > 0.0 and scale > 0.0 and abs(angle) > min_angle:
                front_r = radius_mm if angle > 0 else max(radius_mm - thickness_mm, 0.0)
                shift = bend_shortening(front_r, angle) / scale
            if shift:
                P = res.faces[p]
                a = base[p][P.loop.index(i)]
                b = base[p][P.loop.index(j)]
                d = g.sub2(b, a)
                ln = g.len2(d)
                if ln > 1e-12:
                    n = (-d[1] / ln, d[0] / ln)
                    c = g.polygon_centroid(base[f])
                    if g.dot2(g.sub2(c, a), n) < 0:
                        n = (-n[0], -n[1])
                    ox, oy = ox - n[0] * shift, oy - n[1] * shift
            offset[f] = (ox, oy)
        for f, pts in base.items():
            dx, dy = offset.get(f, (0.0, 0.0))
            moved = [(x + dx, y + dy) for x, y in pts]
            isl.faces[f] = moved
            isl.bboxes[f] = g.bbox(moved)
        isl._update_bbox()


def clear_bend_allowance(res):
    """Put the exact (model-sized) flat shapes back."""
    if getattr(res, "flat_original", None) is not None:
        apply_bend_allowance(res, 1.0, 0.0, 0.0)


def _clip_line(poly, p, d):
    """Part of the infinite line p + s*d inside convex polygon `poly`."""
    n = len(poly)
    area = sum(poly[k][0] * poly[(k + 1) % n][1] - poly[(k + 1) % n][0] * poly[k][1]
               for k in range(n))
    lo, hi = -1e18, 1e18
    for k in range(n):
        a, b = poly[k], poly[(k + 1) % n]
        e = g.sub2(b, a)
        inward = (-e[1], e[0]) if area > 0 else (e[1], -e[0])
        num = g.dot2(g.sub2(p, a), inward)
        den = g.dot2(d, inward)
        if abs(den) < 1e-12:
            if num < 0:
                return None
            continue
        s = -num / den
        if den > 0:
            lo = max(lo, s)
        else:
            hi = min(hi, s)
    if hi - lo < 1e-9:
        return None
    return (g.add2(p, g.mul2(d, lo)), g.add2(p, g.mul2(d, hi)))


def _inset_line(face_pts, a, b, dist):
    """The line `dist` inside the face, parallel to its edge a->b, clipped to the face."""
    d = g.sub2(b, a)
    ln = g.len2(d)
    if ln < 1e-9:
        return None
    n = (-d[1] / ln, d[0] / ln)
    c = g.polygon_centroid(face_pts)
    if g.dot2(g.sub2(c, a), n) < 0:
        n = (-n[0], -n[1])
    return _clip_line(face_pts, g.add2(a, g.mul2(n, dist)), g.mul2(d, 1.0 / ln))


def board_marks(res, lay, thickness, fold_style, join_style, min_angle=0.0):
    """Compute V-groove and mitre bevel marks per page."""
    pages = [{"groove_back": [], "groove_centre": [], "bevel_back": [], "valley_folds": 0}
             for _ in range(max(lay.page_count, 1))]
    if thickness <= 0.0:
        return pages
    t_mm = thickness
    for isl in res.islands:
        page = pages[lay.placements[isl.index].page]
        pts_of = {f: lay.face_points(res, isl, f) for f in isl.faces}
        done = set()
        for f in isl.order:
            face = res.faces[f]
            pts = pts_of[f]
            n = len(pts)
            for k in range(n):
                key = edge_key(face.loop[k], face.loop[(k + 1) % n])
                info = res.edges[key]
                a, b = pts[k], pts[(k + 1) % n]
                if abs(info.angle) <= min_angle:
                    continue
                if info.kind == KIND_FOLD and fold_style == "VGROOVE":
                    if info.angle < 0:
                        if key not in done:
                            done.add(key)
                            page["valley_folds"] += 1
                        continue
                    half = groove_width(t_mm, info.angle) / 2.0
                    seg = _inset_line(pts, a, b, half)
                    if seg is not None:
                        page["groove_back"].append(seg)
                    if key not in done:
                        done.add(key)
                        page["groove_centre"].append((a, b))
                elif (info.kind == KIND_CUT and join_style == "MITRE"
                      and len(info.uses) == 2 and info.angle > 0):
                    seg = _inset_line(pts, a, b, mitre_inset(t_mm, info.angle))
                    if seg is not None:
                        page["bevel_back"].append(seg)
    return pages
