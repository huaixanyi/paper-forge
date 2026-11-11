"""Mesh unfolding: split a closed (or open) polygon mesh into flat,
non-overlapping islands connected by fold hinges.

Method (greedy Kruskal approach with small-piece rescue):
  1. Flatten every face into its own 2D frame (outside / printed side up).
  2. Sort candidate fold edges (longest-first and flattest-first with valley bias).
  3. Kruskal-style merging: joining two islands across an edge rotates the
     smaller island into place; the join is refused if any faces overlap.
  4. Refused / cyclic edges become cuts (glued with tabs on the model).
  5. Small-piece rescue: stranded tiny pieces (<= 3 faces) get their edges
     boosted in up to 5 extra passes, keeping the result with fewest pieces.
  6. Each island gets a hinge tree (parent face, hinge edge, fold angle).
"""

import math
from collections import deque

from . import geom as g

KIND_FOLD = "fold"
KIND_CUT = "cut"  # glued to a partner edge somewhere else
KIND_BOUNDARY = "boundary"  # open mesh edge
VALLEY_MIN = math.radians(0.5)  # flatter than this is neither mountain nor valley
# Industrial standard coplanar threshold from addam/Export-Paper-Model-from-Blender: 5° ~ 8°
COPLANAR_THRESHOLD_RAD = math.radians(7.0)


class Face:
    __slots__ = (
        "index", "loop", "normal", "centroid", "local", "area", "material", "source", "corners",
    )

    def __init__(self, index, loop, verts, material=0, source=None, corners=None):
        self.index = index
        self.loop = list(loop)
        self.material = material
        self.source = index if source is None else source
        self.corners = list(range(len(loop))) if corners is None else list(corners)
        pts = [verts[i] for i in loop]
        self.normal = g.newell_normal(pts)
        count = len(pts)
        self.centroid = (
            sum(p[0] for p in pts) / count,
            sum(p[1] for p in pts) / count,
            sum(p[2] for p in pts) / count,
        )
        # Local 2D frame: x along the first non-degenerate edge, y = n x u.
        u = (0.0, 0.0, 0.0)
        for k in range(count):
            u = g.norm3(g.sub3(pts[(k + 1) % count], pts[k]))
            if g.len3(u) > 0.5:
                break
        w = g.cross3(self.normal, u)
        origin = pts[0]
        self.local = [
            (g.dot3(g.sub3(p, origin), u), g.dot3(g.sub3(p, origin), w)) for p in pts
        ]
        self.area = g.polygon_area(self.local)

    def corner_of(self, a, b):
        """Index k such that loop[k] -> loop[k+1] is the edge {a, b}."""
        count = len(self.loop)
        for k in range(count):
            i, j = self.loop[k], self.loop[(k + 1) % count]
            if (i == a and j == b) or (i == b and j == a):
                return k
        raise KeyError((a, b))


class EdgeInfo:
    __slots__ = ("key", "uses", "kind", "angle", "number", "forced_cut", "cut_reason")

    def __init__(self, key):
        self.key = key
        self.uses = []  # [(face_index, corner)]
        self.kind = KIND_BOUNDARY
        self.angle = 0.0  # signed fold angle, + = mountain (convex)
        self.number = 0  # glue number for cut pairs
        self.forced_cut = False
        self.cut_reason = "boundary"


class Island:
    __slots__ = ("index", "faces", "bboxes", "bbox", "fold_keys", "root", "parent", "order")

    def __init__(self, index, face, coords):
        self.index = index
        self.faces = {face: coords}
        self.bboxes = {face: g.bbox(coords)}
        self.bbox = self.bboxes[face]
        self.fold_keys = []
        self.root = face
        # parent[f] = (parent_face, hinge_from_vertex, hinge_to_vertex, angle)
        self.parent = {}
        self.order = [face]  # faces in tree (BFS) order, root first

    def transform(self, t):
        for f, pts in self.faces.items():
            new = [t.apply(p) for p in pts]
            self.faces[f] = new
            self.bboxes[f] = g.bbox(new)
        self._update_bbox()

    def _update_bbox(self):
        boxes = list(self.bboxes.values())
        self.bbox = (
            min(b[0] for b in boxes),
            min(b[1] for b in boxes),
            max(b[2] for b in boxes),
            max(b[3] for b in boxes),
        )

    def absorb(self, other):
        self.faces.update(other.faces)
        self.bboxes.update(other.bboxes)
        self.fold_keys.extend(other.fold_keys)
        self._update_bbox()


class UnfoldResult:
    def __init__(self):
        self.verts = []
        self.faces = []  # list[Face | None] indexed like the source polygons
        self.edges = {}  # key -> EdgeInfo
        self.islands = []
        self.warnings = []
        self.glue_count = 0
        self.priority = None  # which order was used ('long' / 'flat')
        self.score = 0.0
        self.validated_planar_faces = set()

    def island_outline_points(self, island):
        pts = []
        for coords in island.faces.values():
            pts.extend(coords)
        return pts


def edge_key(a, b):
    return (a, b) if a < b else (b, a)


def nonplanarity(points):
    """Largest distance from the best-fit plane, relative to face size."""
    n = g.newell_normal(points)
    count = len(points)
    c = (
        sum(p[0] for p in points) / count,
        sum(p[1] for p in points) / count,
        sum(p[2] for p in points) / count,
    )
    size = max(g.len3(g.sub3(p, c)) for p in points) or 1.0
    return max(abs(g.dot3(g.sub3(p, c), n)) for p in points) / size


def _triangulate(points):
    """Corner-index triangles for a (possibly concave) polygon: ear clipping
    in its own plane; quads use the shorter diagonal."""
    count = len(points)
    if count == 4:
        d02 = g.len3(g.sub3(points[0], points[2]))
        d13 = g.len3(g.sub3(points[1], points[3]))
        return [(0, 1, 2), (0, 2, 3)] if d02 <= d13 else [(1, 2, 3), (1, 3, 0)]
    n = g.newell_normal(points)
    u = g.norm3(g.sub3(points[1], points[0]))
    w = g.cross3(n, u)
    flat = [(g.dot3(p, u), g.dot3(p, w)) for p in points]
    idx = list(range(count))
    tris = []
    guard = 0
    while len(idx) > 3 and guard < count * count:
        guard += 1
        m = len(idx)
        for k in range(m):
            a, b, c = idx[k - 1], idx[k], idx[(k + 1) % m]
            if g.cross2(g.sub2(flat[b], flat[a]), g.sub2(flat[c], flat[a])) <= 0:
                continue  # reflex corner
            tri = [flat[a], flat[b], flat[c]]
            if any(
                g.point_in_polygon(flat[o], tri) for o in idx if o not in (a, b, c)
            ):
                continue
            tris.append((a, b, c))
            idx.pop(k)
            break
        else:
            break
    if len(idx) >= 3:
        for k in range(1, len(idx) - 1):
            tris.append((idx[0], idx[k], idx[k + 1]))
    return tris


def unfold(
    verts, polygons, seams=(), materials=None, priority="auto", max_faces=0,
    planar_tolerance=0.002, joins=(), valley_bias=0.5, rescue_passes=5, tiny=3,
    cut_valleys=None, face_groups=None, projection_tolerance=None, barriers=(),
):
    """Unfold with small-piece rescue."""
    if priority == "auto":
        best = None
        for p in ("long", "flat"):
            res = unfold(
                verts, polygons, seams, materials, p, max_faces, planar_tolerance,
                joins, valley_bias, rescue_passes, tiny, cut_valleys, face_groups,
                projection_tolerance, barriers,
            )
            res.score = len(res.islands) + 0.2 * tight_seams(res)
            res.priority = p
            if best is None or res.score < best.score:
                best = res
        return best

    user_joins = {edge_key(a, b) for a, b in joins}
    boost = set()
    best = None
    for _ in range(max(0, rescue_passes) + 1):
        res = _unfold_once(
            verts, polygons, seams, materials, priority, max_faces,
            planar_tolerance, user_joins, valley_bias, boost, cut_valleys, face_groups,
            projection_tolerance, barriers,
        )
        if best is None or len(res.islands) < len(best.islands):
            best = res
        stranded = set()
        for isl in res.islands:
            if len(isl.faces) <= tiny:
                for f in isl.faces:
                    face = res.faces[f]
                    n = len(face.loop)
                    for k in range(n):
                        stranded.add(edge_key(face.loop[k], face.loop[(k + 1) % n]))
        if stranded <= boost:
            break
        boost |= stranded
    best.priority = priority
    return best


def tight_seams(res):
    """Glue edges whose two sides sit right next to each other within one
    piece (the teeth of a comb-shaped piece)."""
    where = {}
    for isl in res.islands:
        for f, pts in isl.faces.items():
            where[f] = (isl.index, pts)
    count = 0
    for e in res.edges.values():
        if e.kind != KIND_CUT or len(e.uses) != 2:
            continue
        (fa, ka), (fb, kb) = e.uses
        ia, pa = where.get(fa, (None, None))
        ib, pb = where.get(fb, (None, None))
        if ia is None or ia != ib:
            continue
        a0, a1 = pa[ka], pa[(ka + 1) % len(pa)]
        b0, b1 = pb[kb], pb[(kb + 1) % len(pb)]
        mid_a = ((a0[0] + a1[0]) / 2, (a0[1] + a1[1]) / 2)
        mid_b = ((b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2)
        if g.len2(g.sub2(mid_a, mid_b)) < 1.5 * g.len2(g.sub2(a1, a0)):
            count += 1
    return count


def _planar_group_projection(res, members, tolerance, eps_len, eps_cross):
    members = set(members)
    adjacency = {fid: [] for fid in members}
    for info in res.edges.values():
        inside = [fid for fid, _ in info.uses if fid in members]
        if len(inside) < 2:
            continue
        if len(info.uses) != 2 or info.forced_cut:
            return None
        a, b = inside
        adjacency[a].append(b)
        adjacency[b].append(a)
    reached = {min(members)}
    queue = list(reached)
    for fid in queue:
        for other in adjacency[fid]:
            if other not in reached:
                reached.add(other)
                queue.append(other)
    if reached != members:
        return None
    area = sum(abs(res.faces[fid].area) for fid in members)
    normal = g.norm3(tuple(sum(res.faces[fid].normal[k] * abs(res.faces[fid].area) for fid in members) for k in range(3)))
    if g.len3(normal) < .5:
        return None
    origin = tuple(sum(res.faces[fid].centroid[k] * abs(res.faces[fid].area) for fid in members) / area for k in range(3))
    axis = min(range(3), key=lambda k: abs(normal[k]))
    ref = tuple(1.0 if k == axis else 0.0 for k in range(3))
    u = g.norm3(g.cross3(ref, normal))
    w = g.cross3(normal, u)
    projected, boxes = {}, {}
    for fid in sorted(members):
        face = res.faces[fid]
        if g.dot3(face.normal, normal) < math.cos(math.pi / 180) - 1e-12:
            return None
        points = [res.verts[vertex] for vertex in face.loop]
        if any(abs(g.dot3(g.sub3(point, origin), normal)) > tolerance + eps_len * 1e-3 for point in points):
            return None
        coords = [(g.dot3(g.sub3(point, origin), u), g.dot3(g.sub3(point, origin), w)) for point in points]
        if g.polygon_area(coords) <= eps_cross:
            return None
        for k, point in enumerate(points):
            other = (k + 1) % len(points)
            error = abs(g.len3(g.sub3(point, points[other])) - g.len2(g.sub2(coords[k], coords[other])))
            if error > tolerance + eps_len * 1e-3:
                return None
        box = g.bbox(coords)
        if any(g.bbox_overlap(box, boxes[other], eps_len) and g.polygons_overlap(coords, polygon, eps_cross) for other, polygon in projected.items()):
            return None
        projected[fid], boxes[fid] = coords, box
    return projected


def _unfold_once(
    verts, polygons, seams=(), materials=None, priority="long", max_faces=0,
    planar_tolerance=0.002, joins=(), valley_bias=0.5, boost=frozenset(),
    cut_valleys=None, face_groups=None, projection_tolerance=None, barriers=(),
):
    """Unfold a mesh in a single pass."""
    res = UnfoldResult()
    res.verts = list(verts)
    seam_keys = {edge_key(a, b) for a, b in seams}
    barrier_keys = {edge_key(a, b) for a, b in barriers}
    join_keys = {edge_key(a, b) for a, b in joins} - seam_keys - barrier_keys
    boost_keys = set(boost) - seam_keys - barrier_keys
    group_of = {fid: gid for gid, group in enumerate(face_groups or []) for fid in group['face_ids']}

    if verts:
        xs, ys, zs = zip(*verts)
        size = max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs), 1e-6)
    else:
        size = 1.0
    eps_len = size * 1e-7
    eps_cross = (size * 1e-6) ** 2
    projection_tolerance = size * .0004 if projection_tolerance is None else projection_tolerance

    # 1. Faces (non-planar ones split into triangles)
    degenerate = split = 0
    for src_idx, loop in enumerate(polygons):
        mat = materials[src_idx] if materials else 0
        pieces = [list(range(len(loop)))]
        if len(loop) > 3 and face_groups is None:
            pts = [res.verts[i] for i in loop]
            if nonplanarity(pts) > planar_tolerance:
                pieces = [list(t) for t in _triangulate(pts)]
                split += 1
        for corners in pieces:
            sub_loop = [loop[c] for c in corners]
            face = Face(len(res.faces), sub_loop, res.verts, mat, src_idx, corners)
            if len(sub_loop) < 3 or abs(face.area) < eps_len * eps_len:
                res.faces.append(None)
                degenerate += 1
                continue
            res.faces.append(face)
    if degenerate:
        res.warnings.append(f"{degenerate} zero-area face(s) skipped")
    if split:
        res.warnings.append(f"{split} non-flat face(s) split into triangles")

    # 2. Edges
    for face in res.faces:
        if face is None:
            continue
        count = len(face.loop)
        for k in range(count):
            key = edge_key(face.loop[k], face.loop[(k + 1) % count])
            info = res.edges.get(key)
            if info is None:
                info = res.edges[key] = EdgeInfo(key)
            info.uses.append((face.index, k))

    candidates = []
    flipped = nonmanifold = 0
    for key, info in res.edges.items():
        if key in seam_keys:
            info.forced_cut = True
            info.cut_reason = "manual_seam"
        elif key in barrier_keys:
            info.forced_cut = True
            info.cut_reason = "topology_barrier"
        if len(info.uses) != 2:
            if len(info.uses) > 2:
                nonmanifold += 1
                info.kind = KIND_CUT
                info.forced_cut = True
                if key not in seam_keys:
                    info.cut_reason = "topology_barrier"
            continue
        (fa, ka), (fb, kb) = info.uses
        A, B = res.faces[fa], res.faces[fb]
        ai, aj = A.loop[ka], A.loop[(ka + 1) % len(A.loop)]
        bi, bj = B.loop[kb], B.loop[(kb + 1) % len(B.loop)]
        info.kind = KIND_CUT
        if not (ai == bj and aj == bi):
            flipped += 1
            info.forced_cut = True
            if key not in seam_keys:
                info.cut_reason = "topology_barrier"
            continue
        d = g.norm3(g.sub3(res.verts[aj], res.verts[ai]))
        info.angle = math.atan2(
            g.dot3(g.cross3(A.normal, B.normal), d), g.dot3(A.normal, B.normal)
        )
        if info.forced_cut:
            continue
        if (cut_valleys is not None and info.angle < -cut_valleys
                and key not in join_keys):
            info.forced_cut = True
            info.cut_reason = "valley_policy"
            continue
        info.cut_reason = None
        length = g.len3(g.sub3(res.verts[aj], res.verts[ai]))
        is_coplanar = abs(info.angle) < COPLANAR_THRESHOLD_RAD
        if fa in group_of and group_of[fa] == group_of.get(fb):
            weight = (-2, -length, abs(info.angle))
        elif is_coplanar:
            forced = -1
            weight = (forced, -1e6, -length)
        elif key in join_keys:
            forced = 0
            weight = (forced, -length, abs(info.angle))
        elif key in boost_keys:
            forced = 1
            weight = (forced, -length, abs(info.angle))
        else:
            forced = 2
            is_valley = info.angle < -VALLEY_MIN
            if priority == "long":
                eff_len = length * (1.0 - 0.5 * valley_bias) if is_valley else length
                weight = (forced, -eff_len, abs(info.angle))
            else:
                eff = abs(info.angle) * (1.0 + valley_bias if is_valley else 1.0)
                weight = (forced, round(eff, 4), -length)
        candidates.append((weight, key))
    if flipped:
        res.warnings.append(f"{flipped} edge(s) between faces with flipped normals were cut")
    if nonmanifold:
        res.warnings.append(f"{nonmanifold} non-manifold edge(s) were cut")

    # 3. Join faces into pieces
    island_of = {}
    for face in res.faces:
        if face is None:
            continue
        island_of[face.index] = Island(face.index, face.index, list(face.local))
    if face_groups is not None:
        planar_group_of = {}
        for group_id, group in enumerate(face_groups):
            if group.get('kind', 'planar') != 'planar':
                continue
            members = [f for f in group['face_ids'] if f in island_of]
            if not members:
                continue
            projected = _planar_group_projection(res, members, projection_tolerance, eps_len, eps_cross)
            if projected is None:
                continue
            island = island_of[members[0]]
            island.faces = projected
            island.bboxes = {fid: g.bbox(coords) for fid, coords in projected.items()}
            for fid in members:
                island_of[fid] = island
                planar_group_of[fid] = group_id
            res.validated_planar_faces.update(members)
            island._update_bbox()
        for key, info in res.edges.items():
            if len(info.uses) != 2 or info.forced_cut:
                continue
            (fa, _), (fb, _) = info.uses
            if fa in planar_group_of and planar_group_of[fa] == planar_group_of.get(fb):
                info.kind = KIND_FOLD
                info.cut_reason = None
                island_of[fa].fold_keys.append(key)

    candidates.sort()

    for _, key in candidates:
        _try_merge(res, key, island_of, max_faces, eps_len, eps_cross)

    refused = sum(
        1 for k in join_keys if k in res.edges and res.edges[k].kind != KIND_FOLD
    )
    if refused:
        res.warnings.append(f"{refused} joined edge(s) had to stay cut (pieces would overlap)")

    # 4. Hinge trees
    unique = []
    seen = set()
    for isl in island_of.values():
        if id(isl) not in seen:
            seen.add(id(isl))
            unique.append(isl)
    unique.sort(key=lambda i: -len(i.faces))
    for n, isl in enumerate(unique):
        isl.index = n
        _build_tree(res, isl)
    res.islands = unique

    # 5. Glue numbers for cut pairs
    number = 0
    for isl in unique:
        for f in isl.order:
            face = res.faces[f]
            count = len(face.loop)
            for k in range(count):
                info = res.edges[edge_key(face.loop[k], face.loop[(k + 1) % count])]
                if info.kind == KIND_CUT and len(info.uses) == 2 and info.number == 0:
                    number += 1
                    info.number = number
    res.glue_count = number
    return res


def _try_merge(res, key, island_of, max_faces, eps_len, eps_cross):
    """Join the two pieces either side of `key` if they don't overlap."""
    info = res.edges[key]
    if info.kind == KIND_FOLD or info.forced_cut:
        return False
    (fa, ka), (fb, kb) = info.uses
    IA, IB = island_of[fa], island_of[fb]
    if IA is IB:
        pa, pb = IA.faces[fa], IA.faces[fb]
        if (abs(info.angle) < 1e-8
                and g.len2(g.sub2(pa[ka], pb[(kb + 1) % len(pb)])) <= eps_len
                and g.len2(g.sub2(pa[(ka + 1) % len(pa)], pb[kb])) <= eps_len):
            IA.fold_keys.append(key)
            info.kind = KIND_FOLD
            info.cut_reason = None
            return True
        info.cut_reason = "cycle_opening"
        return False
    if max_faces and len(IA.faces) + len(IB.faces) > max_faces:
        info.cut_reason = "size_limit"
        return False
    # Move the smaller island onto the larger one.
    if len(IB.faces) > len(IA.faces):
        fa, ka, fb, kb = fb, kb, fa, ka
        IA, IB = IB, IA
    A, B = res.faces[fa], res.faces[fb]
    pa = IA.faces[fa]
    pb = IB.faces[fb]
    na, nb = len(A.loop), len(B.loop)
    # A traverses i->j at corner ka; B traverses j->i at corner kb.
    a_i, a_j = pa[ka], pa[(ka + 1) % na]
    b_j, b_i = pb[kb], pb[(kb + 1) % nb]
    t = g.Rigid2D.align_segment(b_i, b_j, a_i, a_j)
    if _would_overlap(IA, IB, t, eps_len, eps_cross):
        info.cut_reason = "overlap"
        return False
    IB.transform(t)
    IA.absorb(IB)
    IA.fold_keys.append(key)
    for f in IB.faces:
        island_of[f] = IA
    info.kind = KIND_FOLD
    info.cut_reason = None
    return True


def _would_overlap(IA, IB, t, eps_len, eps_cross):
    moved = {f: [t.apply(p) for p in pts] for f, pts in IB.faces.items()}
    boxes = {f: g.bbox(pts) for f, pts in moved.items()}
    all_b = (
        min(b[0] for b in boxes.values()),
        min(b[1] for b in boxes.values()),
        max(b[2] for b in boxes.values()),
        max(b[3] for b in boxes.values()),
    )
    if not g.bbox_overlap(IA.bbox, all_b, eps_len):
        return False
    a_items = [
        (f, IA.bboxes[f]) for f in IA.faces if g.bbox_overlap(IA.bboxes[f], all_b, eps_len)
    ]
    for fb, pb in moved.items():
        bb = boxes[fb]
        for fa, ba in a_items:
            if g.bbox_overlap(ba, bb, eps_len) and g.polygons_overlap(
                IA.faces[fa], pb, eps_cross
            ):
                return True
    return False


def _build_tree(res, isl):
    """BFS over fold edges from the largest face; records hinge + angle."""
    adjacency = {f: [] for f in isl.faces}
    for key in isl.fold_keys:
        (fa, _), (fb, _) = res.edges[key].uses
        adjacency[fa].append((fb, key))
        adjacency[fb].append((fa, key))
    root = max(isl.faces, key=lambda f: abs(res.faces[f].area))
    isl.root = root
    isl.parent = {}
    isl.order = [root]
    queue = deque([root])
    visited = {root}
    while queue:
        p = queue.popleft()
        P = res.faces[p]
        for c, key in adjacency[p]:
            if c in visited:
                continue
            visited.add(c)
            k = P.corner_of(*key)
            i, j = P.loop[k], P.loop[(k + 1) % len(P.loop)]
            isl.parent[c] = (p, i, j, res.edges[key].angle)
            isl.order.append(c)
            queue.append(c)


def face_corner_edges(res, face_index):
    """Yield (corner, EdgeInfo) for a face."""
    face = res.faces[face_index]
    count = len(face.loop)
    for k in range(count):
        yield k, res.edges[edge_key(face.loop[k], face.loop[(k + 1) % count])]
