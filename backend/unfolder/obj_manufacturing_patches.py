from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
import heapq
import math

import numpy as np

from .geom import Rigid2D, bbox, bbox_overlap, polygons_overlap
from .obj_structure import _Topology, _transport, _unit
from .obj_structure_network import build_obj_structure_network


@dataclass(frozen=True)
class PartitionParameters:
    target_patch_count: int = 200
    boundary_confidence: float = 0.8
    max_normal_deviation_deg: float = 55.0
    max_total_abs_defect_deg: float = 25.0
    planar_tolerance_mm: float = 0.1
    planar_angle_deg: float = 1.0


class _Partitioner:
    def __init__(self, mesh, network, parameters, model_span_mm, seam_edges):
        self.mesh, self.parameters = mesh, parameters
        self.topology = topology = _Topology(mesh)
        self.points, self.normals = topology.points, np.asarray(topology.normals)
        self.to_mm = model_span_mm / float(np.ptp(self.points, axis=0).max())
        self.lengths = np.asarray([np.linalg.norm(self.points[v] - self.points[u]) for u, v in topology.keys])
        self.areas, self.centers, self.angles = [], [], {}
        for fid, face in enumerate(mesh.faces):
            local = self.points[face] - self.points[face[0]]
            self.areas.append(float(np.linalg.norm(np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0))) / 2)
            self.centers.append(self.points[face].mean(axis=0))
            for k, vertex in enumerate(face):
                a = _unit(self.points[face[k - 1]] - self.points[vertex])
                b = _unit(self.points[face[(k + 1) % len(face)]] - self.points[vertex])
                angle = math.acos(float(np.clip(a @ b, -1, 1)))
                self.angles[vertex, fid] = 2 * math.pi - angle if np.cross(a, b) @ self.normals[fid] > 1e-12 else angle
        self.areas, self.centers = np.asarray(self.areas), np.asarray(self.centers)
        self.target_area = float(self.areas.sum()) / parameters.target_patch_count
        self.face_defects = np.zeros(len(mesh.faces))
        self.unknown_curvature_faces = set()
        sectors = defaultdict(list)
        for (vertex, fid), sector in topology.sectors.items():
            sectors[sector].append(fid)
        self.closed_fans = []
        self.face_closed_fans = defaultdict(set)
        for (vertex, _), faces in sectors.items():
            angle_sum = sum(self.angles[vertex, fid] for fid in faces)
            incident = {eid for fid in faces for eid in topology.face_edges[fid] if vertex in topology.keys[eid]}
            closed = all(topology.edges[eid]['status'] in ('manifold', 'tessellation_diagonal') for eid in incident)
            if closed:
                defect = abs(2 * math.pi - angle_sum)
                fan_id = len(self.closed_fans)
                self.closed_fans.append((frozenset(faces), defect))
                for fid in faces:
                    self.face_closed_fans[fid].add(fan_id)
                    self.face_defects[fid] += defect * self.angles[vertex, fid] / angle_sum
            else:
                self.unknown_curvature_faces.update(faces)
        self.field = {(sample['vertex_id'], sample['fan_root_face_id']): sample for sample in network['field']}
        self.strength = np.zeros(len(topology.edges))
        self.hard_structure = set()
        for chain in network['chains']:
            if chain['classification'] != 'structure_candidate':
                continue
            for eid in chain['edge_ids']:
                strength = min(chain['confidence'], network['edges'][eid]['confidence'])
                self.strength[eid] = strength
                if len(chain['edge_ids']) >= 3 and strength >= parameters.boundary_confidence:
                    self.hard_structure.add(eid)
        self.seams = set()
        for key in seam_edges:
            if len(key) != 2 or any(type(v) is not int for v in key):
                raise ValueError('Manual seams must use pairs of original vertex indices')
            key = tuple(sorted(key))
            if key not in topology.edge_ids or topology.edges[topology.edge_ids[key]]['status'] == 'tessellation_diagonal':
                raise ValueError('Manual seam is not an original mesh edge')
            self.seams.add(topology.edge_ids[key])
        self._unfold_cache = {}
        self._flat_source_cache = {}
        self._flat_face_cache = {}
        self._source_planarity_cache = {}

    def numerically_planar_source(self, source):
        if source not in self._source_planarity_cache:
            points = self.points[self.mesh.source_faces[source]]
            local = points - points[0]
            normal = _unit(np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0))
            tolerance = 1e-8 * max(float(np.linalg.norm(local, axis=1).max()), 1.)
            self._source_planarity_cache[source] = normal @ normal >= .5 and float(np.abs(local @ normal).max()) <= tolerance
        return self._source_planarity_cache[source]

    def local_projection(self, points, normal=None):
        local = points - points[0]
        if normal is None:
            normal = _unit(np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0))
        if normal @ normal < .5:
            return None
        u = _unit(local[1])
        v = np.cross(normal, u)
        projected = np.column_stack((local @ u, local @ v))
        edge_lengths = np.linalg.norm(np.roll(points, -1, axis=0) - points, axis=1)
        # Match half of the frontend's serialized 0.01 px coordinate step.
        tolerance = max(1e-8 * max(float(edge_lengths.max()), 1.), .005 / (1.48 * self.to_mm))
        original_distances = np.linalg.norm(local[:, None] - local[None, :], axis=2)
        flat_distances = np.linalg.norm(projected[:, None] - projected[None, :], axis=2)
        if float(np.abs(flat_distances - original_distances).max()) > tolerance:
            return None
        return [tuple(point) for point in projected]

    def flat_face(self, fid):
        if fid in self._flat_face_cache:
            return self._flat_face_cache[fid]
        source = self.mesh.sources[fid]
        if source not in self._flat_source_cache:
            self._flat_source_cache[source] = self.local_projection(self.points[self.mesh.source_faces[source]]) is not None
        result = None
        if self._flat_source_cache[source]:
            result = self.local_projection(self.points[self.mesh.faces[fid]], self.normals[fid])
        self._flat_face_cache[fid] = result
        return result

    def can_unfold_region(self, faces, structured):
        faces = frozenset(faces)
        blocked = frozenset(self.seams | (self.hard_structure if structured else set()))
        key = faces, blocked
        if key in self._unfold_cache:
            return self._unfold_cache[key]
        self._unfold_cache[key] = False
        local = {fid: self.flat_face(fid) for fid in sorted(faces)}
        if not local or any(points is None for points in local.values()):
            return False
        adjacency = defaultdict(list)
        for eid in sorted({eid for fid in faces for eid in self.topology.face_edges[fid]}):
            edge = self.topology.edges[eid]
            internal = [fid for fid in edge['face_ids'] if fid in faces]
            if len(internal) < 2:
                continue
            if eid in blocked or edge['status'] not in ('manifold', 'tessellation_diagonal') or len(internal) != 2:
                return False
            a, b = internal
            turn = math.acos(float(np.clip(self.normals[a] @ self.normals[b], -1, 1)))
            adjacency[a].append((b, eid, turn))
            adjacency[b].append((a, eid, turn))
        for seed, order in ((min(faces), 'flat'), (max(faces), 'long'), (min(faces), 'reverse'), (max(faces), 'flat')):
            placed = {seed: local[seed]}
            boxes = {seed: bbox(local[seed])}
            frontier = []

            def enqueue(fid):
                for other, eid, turn in adjacency[fid]:
                    if other not in placed:
                        priority = -self.lengths[eid] if order == 'long' else -turn if order == 'reverse' else turn
                        heapq.heappush(frontier, (round(priority, 10), eid, fid, other))

            enqueue(seed)
            while frontier:
                _, eid, host, other = heapq.heappop(frontier)
                if other in placed:
                    continue
                a = self.topology.face_edges[host].index(eid)
                b = self.topology.face_edges[other].index(eid)
                host_points, source = placed[host], local[other]
                target_a, target_b = host_points[a], host_points[(a + 1) % len(host_points)]
                transform = Rigid2D.align_segment(source[(b + 1) % len(source)], source[b], target_a, target_b)
                moved = [transform.apply(point) for point in source]
                tolerance = max(1e-8 * max(self.lengths[eid], 1.), .005 / (1.48 * self.to_mm))
                if math.dist(moved[(b + 1) % len(moved)], target_a) > tolerance or math.dist(moved[b], target_b) > tolerance:
                    continue
                box = bbox(moved)
                if any(bbox_overlap(box, boxes[fid], 0.) and polygons_overlap(moved, polygon, 1e-10)
                       for fid, polygon in placed.items()):
                    continue
                placed[other], boxes[other] = moved, box
                enqueue(other)
            if len(placed) == len(faces):
                self._unfold_cache[key] = True
                return True
        return False

    def metrics(self, faces, boundary):
        ids = sorted(faces)
        area = float(self.areas[ids].sum())
        normal = _unit((self.normals[ids] * self.areas[ids, None]).sum(axis=0))
        deviation = math.degrees(math.acos(float(np.clip((self.normals[ids] @ normal).min(), -1, 1)))) if normal @ normal > .5 else 180.0
        perimeter = float(self.lengths[list(boundary)].sum())
        compactness = perimeter * perimeter / (4 * math.pi * area)
        fan_ids = set().union(*(self.face_closed_fans[fid] for fid in ids))
        interior = [self.closed_fans[i][1] for i in sorted(fan_ids) if self.closed_fans[i][0] <= faces]
        return {'area': area, 'normal': normal, 'normal_deviation': deviation,
                'defect_deg': math.degrees(sum(interior)), 'interior_vertex_count': len(interior),
                'context_defect_deg': math.degrees(float(self.face_defects[ids].sum())),
                'perimeter': perimeter, 'compactness': compactness}

    def dispersion(self, faces, normal):
        if normal @ normal < .5:
            return 1.0, 0.0
        seed = min(faces)
        face = self.mesh.faces[seed]
        u = self.points[face[1]] - self.points[face[0]]
        u = _unit(u - normal * (u @ normal))
        if u @ u < .5:
            return 1.0, 0.0
        v = np.cross(normal, u)
        phases, weights = [], []
        for fid in sorted(faces):
            for vertex in self.mesh.faces[fid]:
                sample = self.field.get(self.topology.sectors[vertex, fid])
                if sample is None or sample['status'] != 'supported':
                    continue
                direction = _transport(np.asarray(sample['directions'][0]), np.asarray(sample['normal']), normal)
                direction = _unit(direction - normal * (direction @ normal))
                if direction @ direction > .5:
                    phases.append(complex(float(direction @ u), float(direction @ v)) ** 4)
                    weights.append(self.areas[fid] * sample['confidence'] / len(self.mesh.faces[fid]))
        support = float(sum(weights))
        return (max(0.0, 1 - abs(sum(z * w for z, w in zip(phases, weights))) / support), support) if support else (0.0, 0.0)

    def partition(self, structured):
        topology, params = self.topology, self.parameters
        count = len(self.mesh.faces)
        parent = list(range(count))
        members = {fid: {fid} for fid in range(count)}
        boundary = {fid: set(topology.face_edges[fid]) for fid in range(count)}
        forbidden = defaultdict(set)
        adjacency = defaultdict(dict)
        hard = self.seams | (self.hard_structure if structured else set())
        for edge in topology.edges:
            eid, faces = edge['id'], edge['face_ids']
            blocked = eid in hard or edge['status'] not in ('manifold', 'tessellation_diagonal')
            if blocked:
                for fid in faces:
                    forbidden[fid].update(other for other in faces if other != fid)
            elif len(faces) == 2:
                a, b = faces
                adjacency[a].setdefault(b, set()).add(eid)
                adjacency[b].setdefault(a, set()).add(eid)
        versions = [0] * count

        def root(fid):
            while fid != parent[fid]:
                parent[fid] = parent[parent[fid]]
                fid = parent[fid]
            return fid

        def combine(a, b):
            a, b = sorted((a, b))
            parent[b] = a
            members[a].update(members.pop(b))
            boundary[a] ^= boundary.pop(b)
            forbidden[a].update(forbidden.pop(b, set()))
            old = adjacency.pop(b, {})
            adjacency[a].pop(b, None)
            for other, edge_ids in old.items():
                other = root(other)
                if other == a:
                    continue
                adjacency[other].pop(b, None)
                adjacency[other].setdefault(a, set()).update(edge_ids)
                adjacency[a].setdefault(other, set()).update(edge_ids)
            versions[a] += 1
            return a

        # Inserted tessellation diagonals are not manufacturing structure boundaries.
        for edge in topology.edges:
            if edge['status'] == 'tessellation_diagonal' and len(edge['face_ids']) == 2:
                a, b = map(root, edge['face_ids'])
                if a != b:
                    combine(a, b)
        atomic_count = len(members)
        queue = []

        def proposal(a, b):
            a, b = sorted((a, b))
            if a == b or b not in adjacency[a]:
                return 'not_adjacent', None
            if any(root(fid) == b for fid in forbidden[a]):
                return 'protected_boundary', None
            faces, edges = members[a] | members[b], boundary[a] ^ boundary[b]
            stats = self.metrics(faces, edges)
            if stats['defect_deg'] > params.max_total_abs_defect_deg + 1e-7:
                return 'angle_defect_budget', None
            normal_cost = stats['normal_deviation'] / params.max_normal_deviation_deg
            if stats['normal_deviation'] > params.max_normal_deviation_deg + 1e-7:
                if require_numerical_planarity and any(not self.numerically_planar_source(source) for source in {self.mesh.sources[fid] for fid in faces}):
                    return 'normal_deviation', None
                if not self.can_unfold_region(faces, structured):
                    return 'normal_deviation', None
                normal_cost = 1.
            shared = adjacency[a][b]
            strength = float(np.average(self.strength[list(shared)], weights=self.lengths[list(shared)])) if structured else 0.0
            dispersion, _ = self.dispersion(faces, stats['normal']) if structured else (0.0, 0.0)
            score = (.65 * (stats['area'] / self.target_area) ** 2
                     + .20 * normal_cost ** 2
                     + .15 * stats['defect_deg'] / params.max_total_abs_defect_deg
                     + .05 * min(1, stats['context_defect_deg'] / params.max_total_abs_defect_deg)
                     + .10 * max(0, stats['compactness'] - 2) / 4
                     + .10 * dispersion + .70 * strength ** 2)
            return ('soft_cost' if score > 1 + 1e-8 else 'accepted'), score

        def enqueue(a, b):
            a, b = sorted((a, b))
            reason, score = proposal(a, b)
            if reason == 'accepted':
                heapq.heappush(queue, (round(score, 8), a, b, versions[a], versions[b]))

        merge_count = 0
        # Bounded-error evidence may extend established cores, not compete for their individual members.
        for require_numerical_planarity in (True, False):
            for a in sorted(members):
                for b in sorted(adjacency[a]):
                    if a < b:
                        enqueue(a, b)
            while queue:
                _, a, b, va, vb = heapq.heappop(queue)
                if root(a) != a or root(b) != b or versions[a] != va or versions[b] != vb:
                    continue
                a = combine(a, b)
                merge_count += 1
                for other in sorted(adjacency[a]):
                    enqueue(a, other)
            if require_numerical_planarity:
                core_count = len(members)
        stopped = Counter()
        for a in sorted(members):
            for b in sorted(adjacency[a]):
                if a < b:
                    reason, _ = proposal(a, b)
                    stopped[reason] += 1
        patches, assignment = [], [-1] * count
        for pid, faces in enumerate(sorted(members.values(), key=min)):
            for fid in faces:
                assignment[fid] = pid
            patches.append(self.describe(pid, faces, structured))
        edges = []
        for edge in topology.edges:
            eid = edge['id']
            role = ('manual_seam' if eid in self.seams else
                    'part_boundary' if edge['status'] == 'part_boundary' else
                    'topology_barrier' if edge['status'] not in ('manifold', 'tessellation_diagonal') else
                    'structural_boundary' if structured and eid in self.hard_structure else
                    'structure_guide' if structured and self.strength[eid] else
                    'tessellation' if edge['status'] == 'tessellation_diagonal' else 'neutral')
            patch_ids = sorted({assignment[fid] for fid in edge['face_ids']})
            edges.append({**edge, 'role': role, 'confidence': float(self.strength[eid]) if structured else 0.0,
                          'patch_ids': patch_ids, 'is_partition_boundary': len(edge['face_ids']) != 2 or len(patch_ids) > 1 or role == 'topology_barrier'})
        return {'patches': patches, 'face_patch_ids': assignment, 'edges': edges,
                'summary': {'patch_count': len(patches), 'working_face_count': count,
                            'atomic_region_count': atomic_count, 'accepted_merge_count': merge_count,
                            'geometric_core_count': core_count, 'bounded_extension_merge_count': core_count - len(patches),
                            'kind_counts': dict(Counter(patch['kind'] for patch in patches)),
                            'protected_structure_edge_count': len(self.hard_structure) if structured else 0,
                            'manual_seam_edge_count': len(self.seams), 'remaining_merge_reasons': dict(stopped),
                            'needs_review_count': sum(bool(p['diagnostics']['topology_warnings']) for p in patches),
                            'unfold_validation': 'not_run'}}

    def describe(self, pid, faces, structured):
        topology, mesh = self.topology, self.mesh
        internal = {eid for fid in faces for eid in topology.face_edges[fid]
                    if topology.edges[eid]['status'] in ('manifold', 'tessellation_diagonal')
                    and all(other in faces for other in topology.edges[eid]['face_ids'])}
        halfedges = {(fid, k): (u, face[(k + 1) % len(face)], topology.face_edges[fid][k])
                     for fid in sorted(faces) for face in [mesh.faces[fid]] for k, u in enumerate(face)
                     if topology.face_edges[fid][k] not in internal}
        stats = self.metrics(faces, {entry[2] for entry in halfedges.values()})
        normal = stats['normal']
        ids = sorted(faces)
        vertex_ids = sorted({vertex for fid in faces for vertex in mesh.faces[fid]})
        origin = np.average(self.centers[ids], axis=0, weights=self.areas[ids])
        distance_mm = float(np.abs((self.points[vertex_ids] - origin) @ normal).max()) * self.to_mm
        planar = normal @ normal > .5 and distance_mm <= self.parameters.planar_tolerance_mm + 1e-8 and stats['normal_deviation'] <= self.parameters.planar_angle_deg + 1e-7
        remaining, loops = set(halfedges), []
        warnings = []
        while remaining:
            start = current = min(remaining)
            vertices, edge_ids = [], []
            while current in remaining:
                remaining.remove(current)
                fid, k = current
                u, v, eid = halfedges[current]
                vertices.append(u)
                edge_ids.append(eid)
                next_halfedge = (fid, (k + 1) % len(mesh.faces[fid]))
                seen = set()
                while next_halfedge not in halfedges:
                    if next_halfedge in seen:
                        raise ValueError('Invalid region boundary rotation')
                    seen.add(next_halfedge)
                    other_fid, corner = next_halfedge
                    other_eid = topology.face_edges[other_fid][corner]
                    opposite = next(use[0] for use in topology.edges[other_eid]['halfedges'] if use[0] != other_fid)
                    opposite_corner = topology.face_edges[opposite].index(other_eid)
                    next_halfedge = (opposite, (opposite_corner + 1) % len(mesh.faces[opposite]))
                current = next_halfedge
            if current != start:
                raise ValueError('Region boundary did not close')
            vertices.append(vertices[0])
            local = self.points[vertices[:-1]] - origin
            signed_area = float(np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0) @ normal)
            loops.append({'vertex_ids': vertices, 'edge_ids': edge_ids,
                          'length_mm': float(self.lengths[edge_ids].sum()) * self.to_mm,
                          'planar_role': ('outer' if signed_area > 0 else 'hole') if planar else 'unknown'})
        incidence = Counter(u for u, _, _ in halfedges.values())
        branches = sorted(vertex for vertex, degree in incidence.items() if degree > 1)
        if branches:
            warnings.append('boundary_touches_itself_at_vertex')
        if not loops:
            warnings.append('closed_surface_requires_opening')
        vertex_fans = defaultdict(set)
        for fid in faces:
            for vertex in mesh.faces[fid]:
                vertex_fans[vertex].add(topology.sectors[vertex, fid])
        multiple_fans = any(len(fans) > 1 for fans in vertex_fans.values())
        if multiple_fans:
            warnings.append('multiple_surface_fans_at_vertex')
        chi = len(vertex_ids) - len(internal | {entry[2] for entry in halfedges.values()}) + len(faces)
        genus_value = (2 - len(loops) - chi) / 2
        genus = int(genus_value) if not branches and not multiple_fans and genus_value >= 0 and genus_value.is_integer() else None
        if genus is None:
            warnings.append('topology_not_certified_as_orientable_manifold')
        normal_evidence = None
        if stats['normal_deviation'] > self.parameters.max_normal_deviation_deg + 1e-7:
            if self.can_unfold_region(faces, structured):
                normal_evidence = 'rigid_region_unfold'
            else:
                warnings.append('atomic_source_face_exceeds_normal_budget')
        if stats['defect_deg'] > self.parameters.max_total_abs_defect_deg + 1e-7:
            warnings.append('atomic_source_face_exceeds_curvature_budget')
        dispersion, field_support = self.dispersion(faces, normal) if structured else (0.0, 0.0)
        guide_edges = sorted(eid for eid in internal if structured and self.strength[eid] > 0)
        confidence = max(0.0, min(1.0, 1 - .3 * stats['normal_deviation'] / 180 - .3 * min(1, stats['defect_deg'] / self.parameters.max_total_abs_defect_deg) - .2 * dispersion - .1 * bool(warnings)))
        diagnostics = {'area_mm2': stats['area'] * self.to_mm ** 2, 'perimeter_mm': stats['perimeter'] * self.to_mm,
                       'compactness': stats['compactness'], 'max_normal_deviation_deg': stats['normal_deviation'],
                       'normal_budget_evidence': normal_evidence,
                       'total_abs_angle_defect_deg': stats['defect_deg'], 'interior_vertex_count': stats['interior_vertex_count'],
                       'context_abs_angle_defect_deg': stats['context_defect_deg'], 'field_dispersion': dispersion,
                       'field_support_area_mm2': field_support * self.to_mm ** 2,
                       'curvature_unknown_face_count': len(faces & self.unknown_curvature_faces),
                       'planarity_max_distance_mm': distance_mm, 'planarity_max_normal_angle_deg': stats['normal_deviation'],
                       'planar_hole_count': sum(loop['planar_role'] == 'hole' for loop in loops) if planar and not branches else None,
                       'boundary_component_count': len(loops), 'euler_characteristic': chi, 'genus_estimate': genus,
                       'boundary_branch_vertex_ids': branches, 'topology_warnings': warnings,
                       'unfold_validation': 'not_run', 'requires_opening_check': not loops or len(loops) > 1 or bool(warnings)}
        return {'id': pid, 'face_ids': ids, 'source_face_ids': sorted({mesh.sources[fid] for fid in faces}),
                **({'part_id': mesh.part_ids[ids[0]]} if mesh.part_ids is not None else {}),
                'object_ids': sorted({mesh.metadata[fid]['object_id'] for fid in faces}),
                'kind': 'planar' if planar else 'curved', 'confidence': confidence,
                'boundary_loops': loops, 'guide_edge_ids': guide_edges, 'diagnostics': diagnostics}


def partition_obj_manufacturing_patches(mesh, parameters: PartitionParameters | None = None, *, model_span_mm=250.0, seam_edges=()):
    parameters = parameters or PartitionParameters()
    if (type(parameters.target_patch_count) is not int or parameters.target_patch_count < 1
            or not all(math.isfinite(v) for v in asdict(parameters).values())
            or not 0 < parameters.boundary_confidence <= 1
            or not 0 < parameters.max_normal_deviation_deg < 90
            or not 0 < parameters.max_total_abs_defect_deg <= 360
            or parameters.planar_tolerance_mm <= 0 or not 0 < parameters.planar_angle_deg < 90
            or not math.isfinite(model_span_mm) or model_span_mm <= 0):
        raise ValueError('Invalid manufacturing partition parameters')
    if mesh.part_ids is not None:
        if len(mesh.part_ids) != len(mesh.faces) or any(not isinstance(part, str) or not part for part in mesh.part_ids):
            raise ValueError('Part assignments must cover every working face')
        source_parts = defaultdict(set)
        for source, part in zip(mesh.sources, mesh.part_ids):
            source_parts[source].add(part)
        if any(len(parts) != 1 for parts in source_parts.values()):
            raise ValueError('An original source face cannot cross parts')
    network = build_obj_structure_network(mesh)
    engine = _Partitioner(mesh, network, parameters, model_span_mm, seam_edges)
    structured, control = engine.partition(True), engine.partition(False)
    a = {edge['id'] for edge in structured['edges'] if edge['is_partition_boundary']}
    b = {edge['id'] for edge in control['edges'] if edge['is_partition_boundary']}
    changed = sum(x['is_partition_boundary'] != y['is_partition_boundary'] for x, y in zip(structured['edges'], control['edges']))
    candidates = {edge['id'] for edge in structured['edges'] if engine.strength[edge['id']] > 0}
    return {'schema_version': 1, 'stage': 'P3', 'status': 'experimental_pending_network_review',
            'parameters': asdict(parameters), 'model_span_mm': model_span_mm,
            'confidence_semantics': 'Heuristic geometric evidence, not a calibrated probability or manufacturing approval.',
            'unfold_semantics': 'No projection or edge locking is implied. Local rigid unfolding uses all-pairs projection and hinge-length error budgets of max(relative numerical tolerance, 0.005 / 1.48 mm) before collision checks. This bounded evidence supports normal-budget exemptions only; candidates are not islands or cut seams, and final unfolding validation has not run.',
            'curvature_semantics': 'Only complete interior fans contribute to the intrinsic angle-defect budget. Full-fan curvature apportioned to boundary corners is a soft context signal, not an intrinsic obstruction. Open or blocked mesh fans are unknown; low defect is not a successful unfolding certificate.',
            'granularity_semantics': 'Total surface area divided by target count is only a soft merge cost; no loop stops at a requested count and no region crosses a protected edge to meet it.',
            'optimization_semantics': 'Two-stage greedy adjacent merging: establish cores using normal-budget or numerically planar-source rigid evidence, then allow bounded-projection evidence to merge whole cores only. Not a global optimum or proof that another target count is infeasible.',
            'size_semantics': 'model_span_mm is the maximum XYZ bounding-box extent at import, matching the OBJ parser. Renormalizing a rotated bounding box to the same span resizes the model; keep physical scale explicit when comparing rotations.',
            'network_summary': network['summary'], 'structured': structured, 'control': control,
            'comparison': {'boundary_edge_jaccard': len(a & b) / len(a | b) if a | b else 1.0,
                           'changed_adjacency_count': changed,
                           'candidate_edge_count': len(candidates),
                           'structured_candidate_boundary_count': len(candidates & a),
                           'control_candidate_boundary_count': len(candidates & b)},
            'summary': {'working_face_count': len(mesh.faces), 'source_face_count': len(mesh.source_faces),
                        'structured_patch_count': len(structured['patches']), 'control_patch_count': len(control['patches']),
                        'target_patch_count': parameters.target_patch_count, 'unfold_validation': 'not_run'}}
