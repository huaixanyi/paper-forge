from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
import math

import numpy as np

from .obj_patches import ObjMesh


@dataclass(frozen=True)
class StructureParameters:
    max_turn_deg: float = 40.0
    ambiguity_deg: float = 5.0
    min_chain_edges: int = 3
    min_confidence: float = 0.65
    max_sector_valence: int = 64


def _unit(vector):
    length = float(np.linalg.norm(vector))
    return vector / length if length > 1e-12 else np.zeros(3)


def _transport(vector, source_normal, target_normal):
    axis = np.cross(source_normal, target_normal)
    cosine = float(np.clip(source_normal @ target_normal, -1, 1))
    if cosine < -0.999999:
        return np.zeros(3)
    return vector + np.cross(axis, vector) + np.cross(axis, np.cross(axis, vector)) / (1 + cosine)


class _Topology:
    def __init__(self, mesh):
        raw = np.asarray(mesh.vertices, dtype=float)
        self.uses = defaultdict(list)
        vertex_faces = defaultdict(set)
        for fid, face in enumerate(mesh.faces):
            for u, v in zip(face, face[1:] + face[:1]):
                self.uses[tuple(sorted((u, v)))].append((fid, u, v))
                vertex_faces[u].add(fid)
        self.keys = sorted(self.uses)
        self.edge_ids = {key: eid for eid, key in enumerate(self.keys)}
        lengths = np.array([np.linalg.norm(raw[v] - raw[u]) for u, v in self.keys])
        self.points = (raw - raw.mean(axis=0)) / float(np.median(lengths))
        self.normals = []
        for face in mesh.faces:
            local = self.points[face] - self.points[face[0]]
            self.normals.append(_unit(np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)))
        self.edges = []
        source_edges = {tuple(sorted((u, v))) for face in mesh.source_faces for u, v in zip(face, face[1:] + face[:1])}
        fan_neighbors = defaultdict(lambda: defaultdict(set))
        for eid, key in enumerate(self.keys):
            uses = self.uses[key]
            objects = {mesh.metadata[fid]['object_id'] for fid, _, _ in uses}
            if len(uses) > 2:
                status = 'nonmanifold'
            elif len(objects) > 1:
                status = 'object_boundary'
            elif len(uses) == 2 and uses[0][1:] != uses[1][1:][::-1]:
                status = 'winding_conflict'
            elif mesh.part_ids is not None and len({mesh.part_ids[fid] for fid, _, _ in uses}) > 1:
                status = 'part_boundary'
            else:
                status = 'boundary' if len(uses) == 1 else 'manifold'
                if key not in source_edges:
                    status = 'tessellation_diagonal'
            self.edges.append({
                'id': eid, 'vertex_ids': list(key),
                'face_ids': [use[0] for use in uses],
                'halfedges': [list(use) for use in uses],
                'object_ids': sorted(objects), 'status': status,
            })
            # Tessellation connects the surface fan without creating a traceable source edge.
            if status in ('manifold', 'tessellation_diagonal') and len(uses) == 2:
                a, b = uses[0][0], uses[1][0]
                for vertex in key:
                    fan_neighbors[vertex][a].add(b)
                    fan_neighbors[vertex][b].add(a)
        self.sectors = {}
        self.sector_normals = {}
        self.sector_edges = defaultdict(list)
        for vertex, incident in sorted(vertex_faces.items()):
            remaining = set(incident)
            while remaining:
                root = min(remaining)
                sector = (vertex, root)
                stack, members = [root], []
                remaining.remove(root)
                while stack:
                    fid = stack.pop()
                    members.append(fid)
                    self.sectors[vertex, fid] = sector
                    for other in sorted(fan_neighbors[vertex][fid]):
                        if other in remaining:
                            remaining.remove(other)
                            stack.append(other)
                normal = np.zeros(3)
                for fid in members:
                    face = mesh.faces[fid]
                    corner = face.index(vertex)
                    a = _unit(self.points[face[corner - 1]] - self.points[vertex])
                    b = _unit(self.points[face[(corner + 1) % len(face)]] - self.points[vertex])
                    angle = math.acos(float(np.clip(a @ b, -1, 1)))
                    normal += angle * self.normals[fid]
                self.sector_normals[sector] = _unit(normal)
        self.tangents = {}
        self.edge_normals = {}
        for edge in self.edges:
            eid = edge['id']
            self.edge_normals[eid] = _unit(sum((self.normals[f] for f in edge['face_ids']), np.zeros(3)))
            if edge['status'] not in ('manifold', 'boundary'):
                continue
            u, v = edge['vertex_ids']
            for vertex, other in ((u, v), (v, u)):
                sector = self.sectors[vertex, edge['face_ids'][0]]
                self.sector_edges[sector].append(eid)
                n = self.sector_normals[sector]
                direction = self.points[other] - self.points[vertex]
                self.tangents[vertex, eid] = _unit(direction - n * (direction @ n)) if n @ n > 0.5 else np.zeros(3)
        self.vertex_faces = vertex_faces
        self.face_edges = [[self.edge_ids[tuple(sorted((u, v)))] for u, v in zip(face, face[1:] + face[:1])] for face in mesh.faces]


def _continuations(topology, parameters):
    links, stops, turns, margins, branches = {}, {}, {}, {}, []
    for sector, incident in sorted(topology.sector_edges.items()):
        vertex = sector[0]
        if len(incident) > parameters.max_sector_valence:
            for eid in incident:
                stops[vertex, eid] = 'high_valence'
            continue
        candidates = defaultdict(list)
        for i, a in enumerate(incident):
            x = topology.tangents[vertex, a]
            if x @ x < 0.5:
                stops[vertex, a] = 'unstable_tangent'
                continue
            for b in incident[i + 1:]:
                y = topology.tangents[vertex, b]
                if y @ y < 0.5:
                    continue
                turn = math.degrees(math.acos(float(np.clip(-x @ y, -1, 1))))
                if turn <= parameters.max_turn_deg + 1e-8:
                    candidates[a].append((round(turn, 8), b))
                    candidates[b].append((round(turn, 8), a))
        choices = {}
        for eid in incident:
            options = sorted(candidates[eid])
            if len(options) > 1:
                branches.append({'vertex_id': vertex, 'incoming_edge_id': eid, 'candidate_edge_ids': [other for _, other in options], 'turns_deg': [angle for angle, _ in options]})
            if not options:
                stops.setdefault((vertex, eid), 'no_aligned_edge')
            elif len(options) > 1 and options[1][0] - options[0][0] < parameters.ambiguity_deg:
                stops[vertex, eid] = 'ambiguous_continuation'
            else:
                choices[eid] = options[0][1]
                margins[vertex, eid] = min(1.0, (options[1][0] - options[0][0]) / parameters.max_turn_deg) if len(options) > 1 else 1.0
        for a, b in sorted(choices.items()):
            if choices.get(b) == a:
                links[vertex, a] = b
                x, y = -topology.tangents[vertex, a], topology.tangents[vertex, b]
                normal = topology.sector_normals[sector]
                turns[vertex, a] = math.atan2(float(normal @ np.cross(x, y)), float(x @ y))
            else:
                stops[vertex, a] = 'non_reciprocal_continuation'
    return links, stops, turns, margins, branches


def _chains(topology, links, stops, turns, margins, parameters):
    remaining = {edge['id'] for edge in topology.edges if edge['status'] in ('manifold', 'boundary')}
    chains = []
    while remaining:
        seed = min(remaining)
        component, stack = set(), [seed]
        while stack:
            eid = stack.pop()
            if eid in component:
                continue
            component.add(eid)
            stack.extend(links[v, eid] for v in topology.keys[eid] if (v, eid) in links)
        endpoints = sorted((v, eid) for eid in component for v in topology.keys[eid] if (v, eid) not in links)
        vertex, eid = endpoints[0] if endpoints else (topology.keys[seed][0], seed)
        start = (vertex, eid)
        vertices, edge_ids, signed_turns, junction_margins = [vertex], [], [], []
        visited = set()
        while eid not in visited:
            visited.add(eid)
            edge_ids.append(eid)
            u, v = topology.keys[eid]
            vertex = v if vertex == u else u
            vertices.append(vertex)
            next_edge = links.get((vertex, eid))
            if next_edge is None or next_edge in visited:
                break
            signed_turns.append(turns[vertex, eid])
            junction_margins.append(min(margins[vertex, eid], margins[vertex, next_edge]))
            eid = next_edge
        closed = not endpoints
        if closed:
            signed_turns.append(turns[vertex, eid])
            junction_margins.append(min(margins[vertex, eid], margins[vertex, edge_ids[0]]))
        continuity = float(np.mean([max(0.0, 1 - abs(t) / math.radians(parameters.max_turn_deg)) for t in signed_turns])) if signed_turns else 0.0
        window = min(4, len(signed_turns))
        extended = signed_turns + signed_turns[:window - 1] if closed and window else signed_turns
        long_range = float(np.mean([max(0.0, math.cos(sum(extended[i:i + window]))) for i in range(len(extended) - window + 1)])) if window else 0.0
        counts = Counter(vertices[:-1] if closed else vertices)
        chains.append({
            'id': len(chains), 'vertex_ids': vertices, 'edge_ids': edge_ids,
            'closed': closed, 'self_intersection_vertex_ids': sorted(v for v, count in counts.items() if count > 1),
            'termination_reasons': ['closed_loop', 'closed_loop'] if closed else [stops[start], stops[vertex, eid]],
            'features': {
                'continuity': continuity, 'long_range_consistency': long_range,
                'extent_support': 1 - math.exp(-(len(edge_ids) - 1) / 4),
                'continuation_margin': float(np.mean(junction_margins)) if junction_margins else 0.0,
            },
        })
        remaining.difference_update(component)
    return chains


def _parallel_support(topology, eid):
    u, v = topology.keys[eid]
    normal = topology.edge_normals[eid]
    direction = _unit(topology.points[v] - topology.points[u])
    direction = _unit(direction - normal * (direction @ normal))
    transverse = np.cross(normal, direction)
    center = (topology.points[u] + topology.points[v]) / 2
    nearby = {other for fid in topology.vertex_faces[u] | topology.vertex_faces[v] for other in topology.face_edges[fid]}
    support = [0.0, 0.0]
    for other in sorted(nearby):
        a, b = topology.keys[other]
        if u in (a, b) or v in (a, b) or topology.edges[other]['status'] not in ('manifold', 'boundary'):
            continue
        if topology.edges[other]['object_ids'] != topology.edges[eid]['object_ids']:
            continue
        # Only compare edges in the same local surface fan, not touching sheets.
        if not any(topology.sectors.get((endpoint, fid)) == topology.sectors.get((endpoint, topology.edges[eid]['face_ids'][0])) for endpoint in (u, v) for fid in topology.edges[other]['face_ids']):
            continue
        other_normal = topology.edge_normals[other]
        tangent = topology.points[b] - topology.points[a]
        tangent = _unit(tangent - other_normal * (tangent @ other_normal))
        tangent = _transport(tangent, other_normal, normal)
        alignment = abs(float(direction @ tangent))
        value = max(0.0, (alignment - math.cos(math.radians(25))) / (1 - math.cos(math.radians(25))))
        offset = float(((topology.points[a] + topology.points[b]) / 2 - center) @ transverse)
        if abs(offset) > 1e-8:
            side = int(offset > 0)
            support[side] = max(support[side], value)
    return max(support) if topology.edges[eid]['status'] == 'boundary' else sum(support) / 2


def _diagonal_support(topology, mesh, eid, edge_chain):
    edge = topology.edges[eid]
    if edge['status'] != 'manifold' or any(len(mesh.faces[f]) != 3 for f in edge['face_ids']):
        return 0.0
    u, v = topology.keys[eid]
    c, d = [next(vertex for vertex in mesh.faces[f] if vertex not in (u, v)) for f in edge['face_ids']]
    if c == d:
        return 0.0
    loop = [u, c, v, d]
    normal = topology.edge_normals[eid]
    directions, support = [], []
    for a, b in zip(loop, loop[1:] + loop[:1]):
        vector = topology.points[b] - topology.points[a]
        directions.append(_unit(vector - normal * (vector @ normal)))
        side_id = topology.edge_ids[tuple(sorted((a, b)))]
        if side_id not in edge_chain:
            return 0.0
        chain = edge_chain[side_id]
        support.append((chain['features']['continuity'] + chain['features']['extent_support']) / 2)
    corners = [float(normal @ np.cross(directions[i], directions[(i + 1) % 4])) for i in range(4)]
    if not (min(corners) > 1e-8 or max(corners) < -1e-8):
        return 0.0
    opposite = sum(max(0.0, -float(directions[i] @ directions[i + 2])) for i in range(2)) / 2
    separation = sum(1 - abs(float(directions[i] @ directions[(i + 1) % 4])) for i in range(4)) / 4
    return opposite ** 4 * separation * float(np.mean(support))


def trace_obj_structure(mesh: ObjMesh, parameters: StructureParameters | None = None):
    parameters = parameters or StructureParameters()
    if not (0 < parameters.max_turn_deg < 90 and 0 <= parameters.ambiguity_deg < parameters.max_turn_deg and parameters.min_chain_edges >= 2 and 0 <= parameters.min_confidence <= 1 and parameters.max_sector_valence >= 2):
        raise ValueError('Invalid structure tracing parameters')
    topology = _Topology(mesh)
    links, stops, turns, margins, branches = _continuations(topology, parameters)
    chains = _chains(topology, links, stops, turns, margins, parameters)
    edge_chain = {eid: chain for chain in chains for eid in chain['edge_ids']}
    for edge in topology.edges:
        eid = edge['id']
        if eid not in edge_chain:
            edge.update(confidence=0.0, parallel_support=0.0, diagonal_support=0.0, chain_id=None)
            continue
        edge['parallel_support'] = _parallel_support(topology, eid)
        edge['diagonal_support'] = _diagonal_support(topology, mesh, eid, edge_chain)
        edge['chain_id'] = edge_chain[eid]['id']
    for chain in chains:
        features = chain['features']
        features['parallel_support'] = float(np.mean([topology.edges[e]['parallel_support'] for e in chain['edge_ids']]))
        features['diagonal_support'] = float(np.mean([topology.edges[e]['diagonal_support'] for e in chain['edge_ids']]))
        base = 0.30 * features['continuity'] + 0.20 * features['long_range_consistency'] + 0.20 * features['parallel_support'] + 0.20 * features['extent_support'] + 0.10 * features['continuation_margin']
        confidence = base * (1 - 0.85 * features['diagonal_support'])
        if chain['self_intersection_vertex_ids']:
            confidence *= 0.5
        chain['confidence'] = round(confidence, 6)
        if len(chain['edge_ids']) < parameters.min_chain_edges:
            classification = 'short_fragment'
        elif features['diagonal_support'] >= 0.6:
            classification = 'diagonal_like'
        elif confidence >= parameters.min_confidence:
            classification = 'structure_candidate'
        else:
            classification = 'uncertain'
        chain['classification'] = classification
        chain['features'] = {key: round(value, 6) for key, value in features.items()}
        for eid in chain['edge_ids']:
            edge = topology.edges[eid]
            edge['confidence'] = round(base * (1 - 0.85 * edge['diagonal_support']), 6)
    for edge in topology.edges:
        for feature in ('parallel_support', 'diagonal_support'):
            edge[feature] = round(edge[feature], 6)
    return {
        'schema_version': 1, 'parameters': asdict(parameters),
        'confidence_semantics': 'Heuristic evidence score, not a calibrated probability or manufacturing boundary decision.',
        'edges': topology.edges, 'chains': chains, 'branches': branches,
        'summary': {
            'vertex_count': len(mesh.vertices), 'working_face_count': len(mesh.faces),
            'edge_count': len(topology.edges), 'halfedge_count': sum(map(len, topology.uses.values())),
            'edge_status_counts': dict(sorted(Counter(edge['status'] for edge in topology.edges).items())),
            'chain_count': len(chains), 'chain_classification_counts': dict(sorted(Counter(chain['classification'] for chain in chains).items())),
            'branch_count': len(branches),
            'termination_counts': dict(sorted(Counter(reason for chain in chains for reason in chain['termination_reasons']).items())),
        },
    }


def compare_structure_references(result, paths):
    edges = result['edges']
    candidates = [chain for chain in result['chains'] if chain['classification'] == 'structure_candidate']
    candidate_ids = {eid for chain in candidates for eid in chain['edge_ids']}
    chain_lookup = {chain['id']: chain for chain in result['chains']}
    edge_lookup = {tuple(edge['vertex_ids']): edge['id'] for edge in edges}
    comparisons, annotated = [], set()
    for path in paths:
        if path['review_status'] != 'confirmed':
            continue
        expected = [edge_lookup[tuple(sorted((u, v)))] for u, v in zip(path['vertex_ids'], path['vertex_ids'][1:])]
        annotated.update(expected)
        expected_set = set(expected)
        matched = sorted(candidate_ids & expected_set)
        overlaps = [(len(set(chain['edge_ids']) & expected_set), chain['id']) for chain in candidates]
        best_count, best_id = min(overlaps, key=lambda item: (-item[0], item[1])) if overlaps else (0, None)
        longest = running = 0
        sequence = expected + expected if path.get('closed') else expected
        for eid in sequence:
            running = min(len(expected), running + 1) if eid in candidate_ids else 0
            longest = max(longest, running)
        comparisons.append({
            'reference_id': path['id'], 'reference_vertex_ids': list(path['vertex_ids']), 'reference_edge_count': len(expected),
            'matched_edge_count': len(matched), 'edge_recall': round(len(matched) / len(expected), 6),
            'longest_contiguous_match_edges': longest,
            'best_chain_id': best_id if best_count else None, 'best_chain_overlap_edges': best_count,
            'missed_edges': [edges[eid]['vertex_ids'] for eid in expected if eid not in candidate_ids],
            'missed_edge_diagnostics': [{
                'vertex_ids': edges[eid]['vertex_ids'], 'edge_status': edges[eid]['status'],
                'chain_id': edges[eid]['chain_id'],
                'classification': chain_lookup[edges[eid]['chain_id']]['classification'] if edges[eid]['chain_id'] is not None else 'blocked',
                'confidence': edges[eid]['confidence'],
                'chain_confidence': chain_lookup[edges[eid]['chain_id']]['confidence'] if edges[eid]['chain_id'] is not None else 0.0,
                'chain_termination_reasons': chain_lookup[edges[eid]['chain_id']]['termination_reasons'] if edges[eid]['chain_id'] is not None else [edges[eid]['status']],
            } for eid in expected if eid not in candidate_ids],
            'overlapping_chain_ids': [chain['id'] for chain in candidates if expected_set.intersection(chain['edge_ids'])],
        })
    return {
        'references': comparisons,
        'annotated_edge_count': len(annotated), 'matched_annotated_edge_count': len(annotated & candidate_ids),
        'unreviewed_candidate_edge_count': len(candidate_ids - annotated),
        'unreviewed_candidate_edges': [edges[eid]['vertex_ids'] for eid in sorted(candidate_ids - annotated)],
        'interpretation': 'References are sparse positive examples. Unannotated candidate edges need review and are not measured false positives; no precision or whole-model accuracy is claimed.',
    }
