from __future__ import annotations

from collections import Counter, defaultdict, deque
from dataclasses import asdict, dataclass
import math

import networkx as nx
import numpy as np

from .obj_structure import _Topology, _transport, _unit, compare_structure_references, trace_obj_structure


@dataclass(frozen=True)
class NetworkParameters:
    smoothing_steps: int = 24
    min_field_confidence: float = 0.25
    max_alignment_deg: float = 28.0
    max_turn_deg: float = 60.0
    pairing_margin: float = 0.035
    max_sector_valence: int = 64


def _phase(vector, basis):
    return complex(float(vector @ basis[0]), float(vector @ basis[1])) ** 4


def _field(topology, source, parameters):
    sectors = sorted(topology.sector_edges)
    ids = {sector: i for i, sector in enumerate(sectors)}
    bases = []
    for sector in sectors:
        normal = topology.sector_normals[sector]
        tangent = topology.tangents[sector[0], min(topology.sector_edges[sector])]
        bases.append((tangent, np.cross(normal, tangent)))
    neighbors = defaultdict(list)
    for edge in topology.edges:
        if edge['status'] not in ('manifold', 'boundary'):
            continue
        u, v = edge['vertex_ids']
        a, b = (ids[topology.sectors[w, edge['face_ids'][0]]] for w in (u, v))
        for i, j in ((a, b), (b, a)):
            transported = _transport(bases[j][0], topology.sector_normals[sectors[j]], topology.sector_normals[sectors[i]])
            rotation = _phase(transported, bases[i])
            if abs(rotation) > 0.5:
                neighbors[i].append((j, rotation / abs(rotation)))
    trusted = {eid for chain in source['chains'] if chain['classification'] == 'structure_candidate' for eid in chain['edge_ids']}
    rhs = np.zeros(len(sectors), dtype=complex)
    weights = np.zeros(len(sectors))
    evidence = []
    for i, sector in enumerate(sectors):
        vertex = sector[0]
        incident = topology.sector_edges[sector]
        normal = topology.sector_normals[sector]
        valid = normal @ normal > 0.5 and 2 <= len(incident) <= parameters.max_sector_valence and bases[i][0] @ bases[i][0] > 0.5
        constraints = []
        chain_value = sum((source['edges'][eid]['confidence'] * _phase(topology.tangents[vertex, eid], bases[i]) for eid in incident if eid in trusted), 0j)
        chain_weight = sum(source['edges'][eid]['confidence'] for eid in incident if eid in trusted)
        if chain_weight:
            constraints.append((chain_value / chain_weight, 2.0 * min(1.0, chain_weight / 2)))
        rows, targets, offsets = [], [], []
        for j, _ in neighbors[i]:
            other = sectors[j][0]
            offset = topology.points[other] - topology.points[vertex]
            xy = np.array([offset @ axis for axis in bases[i]])
            dn = topology.sector_normals[sectors[j]] - normal
            length = float(np.linalg.norm(xy))
            if length <= 1e-10:
                continue
            x, y = xy / length
            rows.extend(([x, y, 0], [0, x, y]))
            targets.extend((float(dn @ bases[i][0]) / length, float(dn @ bases[i][1]) / length))
            offsets.append(xy)
        curvature_weight = axis_weight = 0.0
        if valid and len(offsets) >= 3:
            matrix = np.asarray(rows)
            shape, _, rank, _ = np.linalg.lstsq(matrix, targets, rcond=1e-8)
            if rank == 3:
                values, vectors = np.linalg.eigh([[shape[0], shape[1]], [shape[1], shape[2]]])
                anisotropy = abs(float(values[1] - values[0])) / (abs(float(values[1])) + abs(float(values[0])) + 0.05)
                residual = float(np.linalg.norm(matrix @ shape - targets)) / (float(np.linalg.norm(targets)) + 1e-8)
                curvature_weight = 0.65 * anisotropy * max(0.0, 1 - residual)
                constraints.append((complex(*vectors[:, 0]) ** 4, curvature_weight))
            # Two-hop offsets estimate the local shape axis without using a global XYZ frame.
            nearby = {j for j, _ in neighbors[i]}
            nearby.update(k for j in list(nearby) for k, _ in neighbors[j])
            local = np.array([[float((topology.points[sectors[j][0]] - topology.points[vertex]) @ axis) for axis in bases[i]] for j in sorted(nearby)])
            values, vectors = np.linalg.eigh(local.T @ local)
            axis_weight = 0.25 * float((values[1] - values[0]) / (values[1] + values[0] + 1e-10))
            constraints.append((complex(*vectors[:, 1]) ** 4, axis_weight))
        if valid:
            rhs[i] = sum(value * weight for value, weight in constraints)
            weights[i] = sum(weight for _, weight in constraints)
        evidence.append({'chain_weight': round(chain_weight, 6), 'curvature_weight': round(curvature_weight, 6), 'axis_weight': round(axis_weight, 6), 'valid': bool(valid)})
    values = rhs / (weights + 1e-12)
    for _ in range(parameters.smoothing_steps):
        updated = np.zeros(len(sectors), dtype=complex)
        for i in range(len(sectors)):
            if not evidence[i]['valid']:
                continue
            adjacent = [(j, rotation) for j, rotation in neighbors[i] if evidence[j]['valid']]
            smooth = sum(rotation * values[j] for j, rotation in adjacent) / len(adjacent) if adjacent else 0j
            updated[i] = (rhs[i] + 0.8 * smooth) / (weights[i] + 0.8 + 0.03)
        values = updated
    output, directions = [], []
    for i, sector in enumerate(sectors):
        angle = math.atan2(values[i].imag, values[i].real) / 4
        a = math.cos(angle) * bases[i][0] + math.sin(angle) * bases[i][1]
        b = np.cross(topology.sector_normals[sector], a)
        confidence = min(1.0, abs(values[i])) if evidence[i]['valid'] else 0.0
        directions.append((a, b))
        output.append({
            'id': i, 'vertex_id': sector[0], 'fan_root_face_id': sector[1],
            'normal': topology.sector_normals[sector].tolist(),
            'directions': [a.tolist(), b.tolist()], 'confidence': round(confidence, 6),
            'status': 'supported' if confidence >= parameters.min_field_confidence else 'uncertain',
            'evidence': evidence[i],
        })
    return sectors, ids, directions, output, neighbors


def _families(sectors, field, directions, neighbors, topology):
    labels, charts, seams = {}, {}, set()
    chart = 0
    for seed in range(len(sectors)):
        if seed in labels or field[seed]['status'] != 'supported':
            continue
        labels[seed], charts[seed] = 0, chart
        pending = deque([seed])
        while pending:
            i = pending.popleft()
            for j, _ in neighbors[i]:
                if field[j]['status'] != 'supported':
                    continue
                transported = _transport(directions[j][0], topology.sector_normals[sectors[j]], topology.sector_normals[sectors[i]])
                match = [abs(float(transported @ direction)) for direction in directions[i]]
                if round(abs(match[0] - match[1]), 8) < 0.1:
                    seams.add(tuple(sorted((i, j))))
                    continue
                parity = int(match[1] > match[0])
                expected = labels[i] ^ parity
                if j not in labels:
                    labels[j], charts[j] = expected, chart
                    pending.append(j)
                elif labels[j] != expected or charts[j] != chart:
                    seams.add(tuple(sorted((i, j))))
        chart += 1
    for i, sample in enumerate(field):
        sample['chart_id'] = charts.get(i)
        sample['axis_a_index'] = labels.get(i)
    return labels, charts, sorted(seams)


def _select_edges(topology, source, parameters, ids, directions, field, labels, charts, seams):
    trusted = {eid for chain in source['chains'] if chain['classification'] == 'structure_candidate' for eid in chain['edge_ids']}
    seam_set = set(seams)
    selected, diagnostics = set(), []
    for edge in source['edges']:
        eid = edge['id']
        record = dict(edge, p1_chain_id=edge['chain_id'], p1_confidence=edge['confidence'], chain_id=None)
        if edge['status'] not in ('manifold', 'boundary'):
            record.update(selection='blocked', field_alignment_deg=None, field_confidence=0.0, family=None)
            diagnostics.append(record)
            continue
        samples = [ids[topology.sectors[v, edge['face_ids'][0]]] for v in edge['vertex_ids']]
        angles, axes = [], []
        for vertex, i in zip(edge['vertex_ids'], samples):
            matches = [abs(float(topology.tangents[vertex, eid] @ direction)) for direction in directions[i]]
            axis = int(matches[1] > matches[0])
            axes.append(axis)
            angles.append(math.degrees(math.acos(float(np.clip(matches[axis], 0, 1)))))
        confidence = min(field[i]['confidence'] for i in samples)
        alignment = max(angles)
        family = None
        a, b = samples
        if a in labels and b in labels and charts[a] == charts[b] and (axes[0] ^ labels[a]) == (axes[1] ^ labels[b]) and tuple(sorted(samples)) not in seam_set:
            family = f"chart-{charts[a]}:{'A' if axes[0] == labels[a] else 'B'}"
        reason = 'p1_seed' if eid in trusted else 'field_completion'
        if eid not in trusted:
            if confidence < parameters.min_field_confidence:
                reason = 'unsupported_field'
            elif alignment > parameters.max_alignment_deg + 1e-7:
                reason = 'off_field'
            elif edge['diagonal_support'] >= 0.6:
                reason = 'diagonal_like'
            elif family is None:
                reason = 'family_seam'
        if reason in ('p1_seed', 'field_completion'):
            selected.add(eid)
        evidence = confidence * max(0.0, 1 - alignment / 45)
        record.update(selection=reason, field_alignment_deg=round(alignment, 6), field_confidence=confidence, family=family, confidence=round(max(edge['confidence'] if eid in trusted else 0.0, evidence), 6))
        diagnostics.append(record)
    return selected, diagnostics


def _pair_edges(topology, selected, edges, field, ids, parameters, source):
    links, stops, junctions = {}, {}, []
    seed_pairs = defaultdict(list)
    for chain in source['chains']:
        if chain['classification'] != 'structure_candidate':
            continue
        path, vertices = chain['edge_ids'], chain['vertex_ids']
        for k in range(1, len(path)):
            seed_pairs[vertices[k]].append((path[k - 1], path[k]))
        if chain['closed']:
            seed_pairs[vertices[0]].append((path[-1], path[0]))
    for sector, incident in sorted(topology.sector_edges.items()):
        vertex = sector[0]
        active = sorted(set(incident) & selected)
        sample = field[ids[sector]]
        locked = sorted((a, b) for a, b in seed_pairs[vertex] if a in active and b in active) if len(incident) <= parameters.max_sector_valence else []
        for a, b in locked:
            links[vertex, a], links[vertex, b] = b, a
        available = [eid for eid in active if (vertex, eid) not in links]
        reason = 'high_valence' if len(incident) > parameters.max_sector_valence else 'unsupported_field' if sample['status'] == 'uncertain' else 'network_endpoint'
        for eid in active:
            stops[vertex, eid] = reason
        if reason != 'network_endpoint':
            if len(active) >= 3:
                junctions.append({'vertex_id': vertex, 'fan_root_face_id': sector[1], 'edge_ids': active, 'pairs': [list(pair) for pair in locked], 'kind': 'uncertain_junction', 'confidence': sample['confidence']})
            continue
        options = defaultdict(list)
        scores = {}
        for index, a in enumerate(available):
            for b in available[index + 1:]:
                x, y = topology.tangents[vertex, a], topology.tangents[vertex, b]
                turn = math.degrees(math.acos(float(np.clip(-x @ y, -1, 1))))
                if turn > parameters.max_turn_deg + 1e-7:
                    continue
                fa, fb = edges[a]['family'], edges[b]['family']
                if fa is not None and fb is not None and fa != fb:
                    continue
                alignment = (edges[a]['field_alignment_deg'] + edges[b]['field_alignment_deg']) / 2
                score = round(0.60 * (1 - turn / parameters.max_turn_deg) + 0.25 * max(0.0, 1 - alignment / 45) + 0.15 * min(edges[a]['p1_confidence'], edges[b]['p1_confidence']), 8)
                scores[a, b] = score
                options[a].append(score)
                options[b].append(score)
        ambiguous = {eid for eid, choices in options.items() if len(choices) > 1 and sorted(choices, reverse=True)[0] - sorted(choices, reverse=True)[1] < parameters.pairing_margin}
        graph = nx.Graph()
        graph.add_nodes_from(active)
        for (a, b), score in sorted(scores.items()):
            if a not in ambiguous and b not in ambiguous:
                graph.add_edge(a, b, weight=round(score * 1000000))
        pairs = locked + sorted(tuple(sorted(pair)) for pair in nx.max_weight_matching(graph))
        for a, b in pairs:
            links[vertex, a], links[vertex, b] = b, a
        for eid in active:
            stops[vertex, eid] = 'ambiguous_pairing' if eid in ambiguous else reason
        if len(active) >= 3:
            junctions.append({'vertex_id': vertex, 'fan_root_face_id': sector[1], 'edge_ids': active, 'pairs': [list(pair) for pair in pairs], 'kind': 't_junction' if len(active) == 3 and len(pairs) == 1 else 'crossing' if len(active) == 4 and len(pairs) == 2 else 'branch', 'confidence': sample['confidence']})
    return links, stops, junctions


def _paths(topology, selected, edges, links, stops):
    remaining, chains = set(selected), []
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
        vertices, path, visited = [vertex], [], set()
        while eid not in visited:
            visited.add(eid)
            path.append(eid)
            u, v = topology.keys[eid]
            vertex = v if vertex == u else u
            vertices.append(vertex)
            next_edge = links.get((vertex, eid))
            if next_edge is None or next_edge in visited:
                break
            eid = next_edge
        closed = not endpoints
        repeats = sorted(v for v, count in Counter(vertices[:-1] if closed else vertices).items() if count > 1)
        turns = []
        for k in range(1, len(vertices) - 1):
            x = topology.tangents[vertices[k], path[k - 1]]
            y = topology.tangents[vertices[k], path[k]]
            turns.append(math.degrees(math.acos(float(np.clip(-x @ y, -1, 1)))))
        if closed:
            turns.append(math.degrees(math.acos(float(np.clip(-topology.tangents[vertices[0], path[-1]] @ topology.tangents[vertices[0], path[0]], -1, 1)))))
        mean_alignment = float(np.mean([edges[e]['field_alignment_deg'] for e in path]))
        confidence = float(np.mean([max(edges[e]['p1_confidence'] if edges[e]['selection'] == 'p1_seed' else 0, edges[e]['field_confidence'] * max(0.0, 1 - edges[e]['field_alignment_deg'] / 45)) for e in path]))
        if repeats:
            confidence *= 0.5
        families = sorted({edges[e]['family'] for e in path if edges[e]['family'] is not None})
        consistent_family = len(families) == 1 and all(edges[e]['family'] for e in path)
        chains.append({
            'id': len(chains), 'vertex_ids': vertices, 'edge_ids': path, 'closed': closed,
            'self_intersection_vertex_ids': repeats,
            'family': families[0] if consistent_family else None,
            'family_status': 'consistent' if consistent_family else 'uncertain',
            'confidence': round(confidence, 6),
            'classification': 'structure_candidate' if len(path) >= 2 and not repeats and confidence >= 0.3 else 'uncertain',
            'termination_reasons': ['closed_loop'] * 2 if closed else [stops[start], stops[vertex, eid]],
            'features': {
                'continuity': round(float(np.mean([max(0, 1 - t / 60) for t in turns])) if turns else 0, 6),
                'mean_field_alignment_deg': round(mean_alignment, 6),
                'max_field_alignment_deg': max(edges[e]['field_alignment_deg'] for e in path),
                'max_turn_deg': round(max(turns, default=0), 6),
                'total_turn_deg': round(sum(turns), 6),
                'completion_edge_count': sum(edges[e]['selection'] == 'field_completion' for e in path),
            },
            'path_geometry': {
                'representation': 'original_mesh_edges', 'continuous_curve_fitted': False,
                'snap_deviation_mm': None,
                'note': 'No continuous curve is fitted or snapped; alignment and turning diagnose edge-following zigzag, not a measured continuous-curve deviation.',
            },
        })
        remaining.difference_update(component)
    for chain in chains:
        for eid in chain['edge_ids']:
            edges[eid]['chain_id'] = chain['id']
    return chains


def _graph(topology, edges, chains, junctions):
    candidates = [chain for chain in chains if chain['classification'] == 'structure_candidate']
    selected = {eid for chain in candidates for eid in chain['edge_ids']}
    incidence = defaultdict(list)
    for eid in sorted(selected):
        for vertex in topology.keys[eid]:
            sector = topology.sectors[vertex, topology.edges[eid]['face_ids'][0]]
            incidence[sector].append(eid)
    anchors = set()
    for chain in candidates:
        for k in (0, len(chain['edge_ids'])):
            eid = chain['edge_ids'][min(k, len(chain['edge_ids']) - 1)]
            anchors.add(topology.sectors[chain['vertex_ids'][k], topology.edges[eid]['face_ids'][0]])
    nodes = []
    for sector, incident in sorted(incidence.items()):
        if len(incident) == 2 and sector not in anchors:
            continue
        nodes.append({'id': len(nodes), 'vertex_id': sector[0], 'fan_root_face_id': sector[1], 'degree': len(incident), 'edge_ids': incident, 'kind': 'endpoint' if len(incident) == 1 else 'path_anchor' if len(incident) == 2 else 't_junction' if len(incident) == 3 else 'crossing_or_branch'})
    node_ids = {(node['vertex_id'], node['fan_root_face_id']): node['id'] for node in nodes}
    segments = []
    for chain in candidates:
        path, vertices = chain['edge_ids'], chain['vertex_ids']
        cuts = [0]
        for k in range(1, len(vertices) - 1):
            sector = topology.sectors[vertices[k], topology.edges[path[k]]['face_ids'][0]]
            if sector in node_ids:
                cuts.append(k)
        cuts.append(len(path))
        for a, b in zip(cuts, cuts[1:]):
            sectors = [topology.sectors[vertices[k], topology.edges[path[min(k, len(path) - 1)]]['face_ids'][0]] for k in (a, b)]
            segments.append({'id': len(segments), 'chain_id': chain['id'], 'vertex_ids': vertices[a:b + 1], 'edge_ids': path[a:b], 'node_ids': [node_ids.get(sector) for sector in sectors], 'family': chain['family']})
    candidate_junctions = []
    for junction in junctions:
        active = sorted(set(junction['edge_ids']) & selected)
        if len(active) < 3:
            continue
        pairs = [pair for pair in junction['pairs'] if set(pair) <= set(active)]
        kind = 't_junction' if len(active) == 3 and len(pairs) == 1 else 'crossing' if len(active) == 4 and len(pairs) == 2 else 'branch'
        candidate_junctions.append(dict(junction, edge_ids=active, pairs=pairs, kind=kind))
    return {
        'nodes': nodes, 'segments': segments, 'junctions': candidate_junctions,
        'loops': [
            {'chain_id': chain['id'], 'edge_ids': chain['edge_ids'], 'family': chain['family']}
            for chain in candidates if chain['closed']
        ],
        'families': [
            {'id': family, 'chain_ids': [chain['id'] for chain in candidates if chain['family'] == family]}
            for family in sorted({chain['family'] for chain in candidates if chain['family'] is not None})
        ],
    }


def _singularities(mesh, topology, field, ids, directions):
    output = []
    for fid, face in enumerate(mesh.faces):
        samples = [ids.get(topology.sectors[v, fid]) for v in face]
        if any(i is None or field[i]['status'] != 'supported' for i in samples):
            continue
        normal = topology.normals[fid]
        a = _unit(topology.points[face[1]] - topology.points[face[0]])
        basis = (a, np.cross(normal, a))
        phases = []
        for i in samples:
            direction = _transport(directions[i][0], np.asarray(field[i]['normal']), normal)
            value = _phase(direction, basis)
            phases.append(math.atan2(value.imag, value.real))
        differences = [math.atan2(math.sin(b - a), math.cos(b - a)) for a, b in zip(phases, phases[1:] + phases[:1])]
        winding = round(sum(differences) / (2 * math.pi))
        if winding:
            output.append({'face_id': fid, 'vertex_ids': list(face), 'cross_index': winding / 4, 'confidence': min(field[i]['confidence'] for i in samples), 'kind': 'discrete_cross_field_singularity'})
    return output


def compare_network_references(result, paths):
    evaluation = compare_structure_references(result, paths)
    lookup = {tuple(edge['vertex_ids']): edge for edge in result['edges']}
    for comparison in evaluation['references']:
        for diagnostic in comparison['missed_edge_diagnostics']:
            edge = lookup[tuple(diagnostic['vertex_ids'])]
            diagnostic.update(selection=edge['selection'], field_alignment_deg=edge['field_alignment_deg'], field_confidence=edge['field_confidence'])
            if edge['chain_id'] is None and edge['selection'] != 'blocked':
                diagnostic.update(classification='not_selected', chain_termination_reasons=[edge['selection']])
    return evaluation


def build_obj_structure_network(mesh, parameters: NetworkParameters | None = None):
    parameters = parameters or NetworkParameters()
    if not (
        isinstance(parameters.smoothing_steps, int) and 1 <= parameters.smoothing_steps <= 200
        and 0 < parameters.min_field_confidence <= 1
        and 0 < parameters.max_alignment_deg < 45
        and 0 < parameters.max_turn_deg < 90
        and 0 <= parameters.pairing_margin <= 1
        and isinstance(parameters.max_sector_valence, int) and parameters.max_sector_valence >= 2
    ):
        raise ValueError('Invalid structure network parameters')
    source = trace_obj_structure(mesh)
    topology = _Topology(mesh)
    sectors, ids, directions, field, neighbors = _field(topology, source, parameters)
    labels, charts, seams = _families(sectors, field, directions, neighbors, topology)
    selected, edges = _select_edges(topology, source, parameters, ids, directions, field, labels, charts, seams)
    links, stops, junctions = _pair_edges(topology, selected, edges, field, ids, parameters, source)
    chains = _paths(topology, selected, edges, links, stops)
    graph = _graph(topology, edges, chains, junctions)
    singularities = _singularities(mesh, topology, field, ids, directions)
    accepted = {eid for chain in chains if chain['classification'] == 'structure_candidate' for eid in chain['edge_ids']}
    return {
        'schema_version': 1, 'stage': 'P2', 'parameters': asdict(parameters),
        'confidence_semantics': 'Heuristic evidence, not calibrated probability. Candidate lines are not cuts, manufacturing patches or unfold islands.',
        'field_semantics': 'Fourfold tangent cross field. A/B are chart-local transported axes, not anatomical labels; seams and singularities may prevent a global two-family labeling. The orthogonal carrier guides completion but does not force original edge families to be orthogonal.',
        'edges': edges, 'chains': chains, 'field': field, 'graph': graph,
        'singularities': singularities,
        'family_seams': [
            {'field_ids': list(pair), 'vertex_ids': [sectors[i][0] for i in pair]}
            for pair in seams
        ],
        'p1_summary': source['summary'], 'p1_parameters': source['parameters'],
        'summary': {
            'vertex_count': len(mesh.vertices), 'working_face_count': len(mesh.faces),
            'edge_count': len(edges),
            'edge_status_counts': dict(sorted(Counter(edge['status'] for edge in edges).items())),
            'chain_count': len(chains),
            'chain_classification_counts': dict(sorted(Counter(chain['classification'] for chain in chains).items())),
            'field_sample_count': len(field),
            'uncertain_field_count': sum(sample['status'] == 'uncertain' for sample in field),
            'candidate_edge_count': len(accepted),
            'completion_candidate_edge_count': sum(edges[e]['selection'] == 'field_completion' for e in accepted),
            'edge_selection_counts': dict(sorted(Counter(edge['selection'] for edge in edges).items())),
            'graph_node_count': len(graph['nodes']), 'graph_segment_count': len(graph['segments']),
            'loop_count': len(graph['loops']), 'junction_count': len(graph['junctions']),
            'family_count': len(graph['families']), 'family_seam_count': len(seams),
            'singularity_count': len(singularities),
            'termination_counts': dict(sorted(Counter(reason for chain in chains for reason in chain['termination_reasons']).items())),
        },
    }
