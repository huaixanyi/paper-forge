import builtins
from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import asdict
from hashlib import sha256
import io
import json
import math
import os
from pathlib import Path

import numpy as np
import pytest

from unfolder import obj_structure
from unfolder.obj_patches import parse_obj
from unfolder.obj_structure import compare_structure_references
from unfolder.obj_structure_network import NetworkParameters, build_obj_structure_network

from test_obj_structure import (
    FIXTURE_DIR,
    FIXTURE_SHA256,
    LEGAL,
    _assert_sparse_accounting,
    _bow_tie,
    _canonical_path,
    _cylinder,
    _find_chain,
    _grid,
    _incidence,
    _obj_text,
    _transform,
)


def _candidate_ids(result):
    return {eid for chain in result['chains'] if chain['classification'] == 'structure_candidate' for eid in chain['edge_ids']}


def _assert_finite(value):
    if isinstance(value, dict):
        for item in value.values():
            _assert_finite(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _assert_finite(item)
    elif isinstance(value, (float, complex)):
        assert math.isfinite(value.real) and math.isfinite(value.imag), value


def _assert_network_integrity(mesh, result):
    uses, statuses, fans = _incidence(mesh)
    assert result['stage'] == 'P2'
    _assert_finite(result)
    edges = {edge['id']: edge for edge in result['edges']}
    chains = {chain['id']: chain for chain in result['chains']}
    assert len(edges) == len(result['edges']) == len(uses)
    assert len(chains) == len(result['chains'])
    assert {tuple(edge['vertex_ids']) for edge in edges.values()} == set(uses)
    selected = {eid for eid, edge in edges.items() if edge['selection'] in ('p1_seed', 'field_completion')}
    covered = Counter(eid for chain in chains.values() for eid in chain['edge_ids'])
    assert covered == Counter({eid: 1 for eid in selected})
    for eid, edge in edges.items():
        key = tuple(edge['vertex_ids'])
        assert edge['status'] == statuses[key]
        assert sorted(map(tuple, edge['halfedges'])) == sorted(uses[key])
        assert edge['face_ids'] == [fid for fid, _, _ in uses[key]]
        assert edge['object_ids'] == sorted({mesh.metadata[fid]['object_id'] for fid, _, _ in uses[key]})
        assert 0 <= edge['confidence'] <= 1 and 0 <= edge['field_confidence'] <= 1
        if edge['status'] not in LEGAL:
            assert edge['selection'] == 'blocked' and edge['chain_id'] is None
            assert edge['field_alignment_deg'] is None and eid not in selected
        elif eid not in selected:
            assert edge['chain_id'] is None
        else:
            assert edge['chain_id'] in chains
            assert 0 <= edge['field_alignment_deg'] <= 90
    for chain in chains.values():
        path, vertices = chain['edge_ids'], chain['vertex_ids']
        assert path and len(path) == len(set(path))
        assert len(vertices) == len(path) + 1
        assert 0 <= chain['confidence'] <= 1
        assert chain['classification'] in ('structure_candidate', 'uncertain')
        for eid, u, v in zip(path, vertices, vertices[1:]):
            edge = edges[eid]
            assert tuple(sorted((u, v))) == tuple(edge['vertex_ids'])
            assert edge['status'] in LEGAL and edge['chain_id'] == chain['id']
        assert len({obj for eid in path for obj in edges[eid]['object_ids']}) == 1
        turns = [(vertices[k], path[k - 1], path[k]) for k in range(1, len(path))]
        if chain['closed']:
            assert vertices[0] == vertices[-1]
            assert chain['termination_reasons'] == ['closed_loop', 'closed_loop']
            turns.append((vertices[0], path[-1], path[0]))
        else:
            assert len(chain['termination_reasons']) == 2
        for vertex, before, after in turns:
            incoming = {fans[vertex, fid] for fid in edges[before]['face_ids']}
            outgoing = {fans[vertex, fid] for fid in edges[after]['face_ids']}
            assert len(incoming) == len(outgoing) == 1 and incoming == outgoing, ('crossed surface fan', chain)
        counts = Counter(vertices[:-1] if chain['closed'] else vertices)
        assert chain['self_intersection_vertex_ids'] == sorted(vertex for vertex, count in counts.items() if count > 1)
        if chain['classification'] == 'structure_candidate':
            assert not chain['self_intersection_vertex_ids']
        assert chain['features']['completion_edge_count'] == sum(edges[eid]['selection'] == 'field_completion' for eid in path)
        geometry = chain['path_geometry']
        assert geometry['representation'] == 'original_mesh_edges'
        assert geometry['continuous_curve_fitted'] is False
        assert geometry['snap_deviation_mm'] is None
    field = {sample['id']: sample for sample in result['field']}
    assert len(field) == len(result['field'])
    assert len({(sample['vertex_id'], sample['fan_root_face_id']) for sample in field.values()}) == len(field)
    legal_sectors = {(v, fans[v, edge['face_ids'][0]]) for edge in edges.values() if edge['status'] in LEGAL for v in edge['vertex_ids']}
    assert {(sample['vertex_id'], sample['fan_root_face_id']) for sample in field.values()} == legal_sectors
    for sample in field.values():
        assert 0 <= sample['confidence'] <= 1
        assert sample['status'] in ('supported', 'uncertain')
        normal = np.asarray(sample['normal'])
        directions = np.asarray(sample['directions'])
        assert directions.shape == (2, 3) and normal.shape == (3,)
        if sample['status'] == 'supported':
            assert np.linalg.norm(normal) == pytest.approx(1, abs=1e-9)
            assert np.linalg.norm(directions[0]) == pytest.approx(1, abs=1e-9)
            assert np.linalg.norm(directions[1]) == pytest.approx(1, abs=1e-9)
            assert directions[0] @ directions[1] == pytest.approx(0, abs=1e-9)
            assert directions @ normal == pytest.approx([0, 0], abs=1e-9)
    for seam in result['family_seams']:
        a, b = seam['field_ids']
        assert a in field and b in field and a != b
        assert seam['vertex_ids'] == [field[a]['vertex_id'], field[b]['vertex_id']]
    for singularity in result['singularities']:
        fid = singularity['face_id']
        assert singularity['vertex_ids'] == mesh.faces[fid]
        assert singularity['cross_index'] != 0 and (4 * singularity['cross_index']).is_integer()
        assert 0 <= singularity['confidence'] <= 1
    summary = result['summary']
    assert summary['vertex_count'] == len(mesh.vertices)
    assert summary['working_face_count'] == len(mesh.faces)
    assert summary['edge_count'] == len(edges)
    assert summary['edge_status_counts'] == dict(Counter(statuses.values()))
    assert summary['chain_count'] == len(chains)
    assert summary['chain_classification_counts'] == dict(Counter(chain['classification'] for chain in chains.values()))
    assert summary['edge_selection_counts'] == dict(Counter(edge['selection'] for edge in edges.values()))
    assert summary['field_sample_count'] == len(field)
    assert summary['uncertain_field_count'] == sum(sample['status'] == 'uncertain' for sample in field.values())
    assert summary['candidate_edge_count'] == len(_candidate_ids(result))
    assert summary['completion_candidate_edge_count'] == sum(edges[eid]['selection'] == 'field_completion' for eid in _candidate_ids(result))


def _assert_graph_integrity(mesh, result):
    _, _, fans = _incidence(mesh)
    edges = {edge['id']: edge for edge in result['edges']}
    chains = {chain['id']: chain for chain in result['chains']}
    candidate_ids = _candidate_ids(result)
    graph = result['graph']
    nodes = {node['id']: node for node in graph['nodes']}
    assert len(nodes) == len(graph['nodes'])
    incidence = defaultdict(set)
    for eid in candidate_ids:
        for vertex in edges[eid]['vertex_ids']:
            incidence[vertex, fans[vertex, edges[eid]['face_ids'][0]]].add(eid)
    for node in nodes.values():
        sector = (node['vertex_id'], node['fan_root_face_id'])
        assert set(node['edge_ids']) == incidence[sector]
        assert node['degree'] == len(incidence[sector])
    assert len({segment['id'] for segment in graph['segments']}) == len(graph['segments'])
    coverage = Counter(eid for segment in graph['segments'] for eid in segment['edge_ids'])
    assert coverage == Counter({eid: 1 for eid in candidate_ids})
    for segment in graph['segments']:
        path, vertices = segment['edge_ids'], segment['vertex_ids']
        assert path and len(vertices) == len(path) + 1
        chain = chains[segment['chain_id']]
        assert chain['classification'] == 'structure_candidate'
        assert set(path) <= set(chain['edge_ids'])
        for eid, u, v in zip(path, vertices, vertices[1:]):
            assert tuple(sorted((u, v))) == tuple(edges[eid]['vertex_ids'])
        assert len(segment['node_ids']) == 2
        for nid, vertex, eid in zip(segment['node_ids'], [vertices[0], vertices[-1]], [path[0], path[-1]]):
            assert nid in nodes, ('missing graph endpoint node', segment)
            node = nodes[nid]
            assert node['vertex_id'] == vertex
            assert node['fan_root_face_id'] == fans[vertex, edges[eid]['face_ids'][0]]
    loop_ids = {loop['chain_id'] for loop in graph['loops']}
    assert loop_ids == {chain['id'] for chain in chains.values() if chain['classification'] == 'structure_candidate' and chain['closed']}
    for loop in graph['loops']:
        chain = chains[loop['chain_id']]
        assert loop['edge_ids'] == chain['edge_ids'] and loop['family'] == chain['family']
    for junction in graph['junctions']:
        sector = junction['vertex_id'], junction['fan_root_face_id']
        assert len(junction['edge_ids']) >= 3
        assert set(junction['edge_ids']) == incidence[sector], ('junction contains noncandidate edges', junction)
        paired = [eid for pair in junction['pairs'] for eid in pair]
        assert len(paired) == len(set(paired))
        assert set(paired) <= set(junction['edge_ids'])
        for a, b in junction['pairs']:
            assert edges[a]['chain_id'] == edges[b]['chain_id']
    family_ids = {family['id'] for family in graph['families']}
    assert family_ids == {chain['family'] for chain in chains.values() if chain['classification'] == 'structure_candidate' and chain['family'] is not None}
    for family in graph['families']:
        assert set(family['chain_ids']) == {chain['id'] for chain in chains.values() if chain['classification'] == 'structure_candidate' and chain['family'] == family['id']}
    for summary_key, member in [('graph_node_count', 'nodes'), ('graph_segment_count', 'segments'), ('loop_count', 'loops'), ('junction_count', 'junctions'), ('family_count', 'families')]:
        assert result['summary'][summary_key] == len(graph[member])


def _signature(result):
    return (
        sorted((tuple(edge['vertex_ids']), edge['status'], edge['selection']) for edge in result['edges']),
        sorted((chain['closed'], _canonical_path(chain['vertex_ids'], chain['closed']), chain['classification'], tuple(sorted(chain['termination_reasons']))) for chain in result['chains']),
        sorted((node['vertex_id'], node['fan_root_face_id'], tuple(sorted(node['edge_ids'])), node['kind']) for node in result['graph']['nodes']),
        sorted((junction['vertex_id'], junction['fan_root_face_id'], tuple(sorted(junction['edge_ids'])), tuple(sorted(tuple(sorted(pair)) for pair in junction['pairs'])), junction['kind']) for junction in result['graph']['junctions']),
        sorted((singularity['face_id'], singularity['cross_index']) for singularity in result['singularities']),
    )


@pytest.fixture(scope='module')
def network_meshes():
    raw = (FIXTURE_DIR / 'original.obj').read_bytes()
    assert sha256(raw).hexdigest() == FIXTURE_SHA256
    return {
        'grid': parse_obj(_obj_text(*_grid())),
        'cylinder': parse_obj(_obj_text(*_cylinder())),
        'qem_v1': parse_obj(raw),
    }


@pytest.fixture(scope='module')
def networks(network_meshes):
    return {name: build_obj_structure_network(mesh, NetworkParameters()) for name, mesh in network_meshes.items()}


@pytest.mark.parametrize('other_diagonal', [False, True])
def test_grid_preserves_full_rows_columns_without_promoting_split_diagonals(other_diagonal):
    size = 8
    mesh = parse_obj(_obj_text(*_grid(size, other_diagonal)))
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    candidates = _candidate_ids(result)
    for k in range(size + 1):
        for path in ([k * (size + 1) + i for i in range(size + 1)], [i * (size + 1) + k for i in range(size + 1)]):
            assert _find_chain(result, path)['classification'] == 'structure_candidate'
    for edge in result['edges']:
        u, v = (mesh.vertices[vertex] for vertex in edge['vertex_ids'])
        diagonal = u[0] != v[0] and u[1] != v[1]
        assert (edge['id'] in candidates) is not diagonal
    assert any(junction['kind'] == 'crossing' for junction in result['graph']['junctions'])
    assert any(junction['kind'] == 't_junction' for junction in result['graph']['junctions'])
    assert result['singularities'] == []


@pytest.mark.parametrize('triangulated', [False, True])
def test_cylinder_keeps_all_axial_paths_and_closed_rings(triangulated):
    segments, steps = 16, 8
    mesh = parse_obj(_obj_text(*_cylinder(triangulated, segments, steps)))
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    for i in range(segments):
        assert _find_chain(result, [j * segments + i for j in range(steps + 1)])['classification'] == 'structure_candidate'
    for j in range(steps + 1):
        ring = _find_chain(result, [j * segments + i for i in range(segments)] + [j * segments], closed=True)
        assert ring['classification'] == 'structure_candidate'
        assert not ring['self_intersection_vertex_ids']
    assert result['summary']['loop_count'] == steps + 1


def test_field_fuses_chain_curvature_and_local_shape_evidence_without_planar_curvature(networks):
    grid, cylinder = networks['grid'], networks['cylinder']
    assert all(sample['evidence']['curvature_weight'] == 0 for sample in grid['field'])
    assert any(sample['evidence']['curvature_weight'] > 0.1 for sample in cylinder['field'])
    assert any(sample['evidence']['chain_weight'] > 0 for sample in cylinder['field'])
    assert any(sample['evidence']['axis_weight'] > 0 for sample in cylinder['field'])
    assert all(sample['status'] == 'supported' for sample in cylinder['field'])


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_network_contains_only_original_edges_and_valid_separate_surface_fans(name, network_meshes, networks):
    _assert_network_integrity(network_meshes[name], networks[name])


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_graph_segments_cover_candidate_edges_once_with_valid_nodes_loops_and_junctions(name, network_meshes, networks):
    _assert_graph_integrity(network_meshes[name], networks[name])


@pytest.mark.parametrize('barrier', ['object_boundary', 'nonmanifold', 'winding_conflict'])
def test_topology_barriers_are_never_selected_or_crossed(barrier):
    vertices = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]]
    faces = [[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4]]
    groups = None
    if barrier == 'object_boundary':
        groups = [0, 0, 1, 1]
    elif barrier == 'nonmanifold':
        vertices.append([1, .5, 1])
        faces.append([1, 4, 6])
    else:
        faces[3].reverse()
    mesh = parse_obj(_obj_text(vertices, faces, groups))
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    forbidden = [edge for edge in result['edges'] if edge['status'] == barrier]
    assert forbidden
    assert all(edge['selection'] == 'blocked' and edge['chain_id'] is None for edge in forbidden)
    for vertex in [1, 4]:
        assert len({sample['fan_root_face_id'] for sample in result['field'] if sample['vertex_id'] == vertex}) >= 2


def test_nonplanar_ngon_tessellation_diagonal_never_becomes_a_structure_path():
    mesh = parse_obj(_obj_text([[0, 0, 0], [1, 0, 0], [1, 1, .2], [0, 1, 0]], [[0, 1, 2, 3]]))
    assert len(mesh.source_faces) == 1 and len(mesh.faces) == 2
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    inserted = [edge for edge in result['edges'] if edge['status'] == 'tessellation_diagonal']
    assert len(inserted) == 1
    assert inserted[0]['selection'] == 'blocked' and inserted[0]['chain_id'] is None


def test_duplicate_coordinates_do_not_weld_paths_or_field_charts():
    left, faces = _grid(4)
    right = [[x + 4, y, z] for x, y, z in left]
    count = len(left)
    mesh = parse_obj(_obj_text(left + right, faces + [[v + count for v in face] for face in faces]))
    assert mesh.vertices[4] == mesh.vertices[count]
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    for chain in result['chains']:
        assert all(v < count for v in chain['vertex_ids']) or all(v >= count for v in chain['vertex_ids'])
    charts = [{sample['chart_id'] for sample in result['field'] if sample['chart_id'] is not None and (sample['vertex_id'] < count) == side} for side in (True, False)]
    assert charts[0] and charts[1] and charts[0].isdisjoint(charts[1])


def test_disconnected_fans_at_bow_tie_vertex_keep_separate_paths_and_fields():
    vertices, faces, left, right = _bow_tie()
    mesh = parse_obj(_obj_text(vertices, faces))
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    assert len([sample for sample in result['field'] if sample['vertex_id'] == 3]) == 2
    for chain in result['chains']:
        path = set(chain['vertex_ids'])
        assert path <= left or path <= right
    charts = [{sample['chart_id'] for sample in result['field'] if sample['chart_id'] is not None and sample['vertex_id'] in side - {3}} for side in (left, right)]
    assert charts[0] and charts[1] and charts[0].isdisjoint(charts[1])


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_network_is_reproducible_and_does_not_mutate_input_parameters_or_annotations(name, network_meshes, networks):
    mesh = network_meshes[name]
    before = deepcopy(asdict(mesh))
    annotations = (FIXTURE_DIR / 'references.json').read_bytes()
    parameters = NetworkParameters()
    parameters_before = asdict(parameters)
    result = build_obj_structure_network(mesh, parameters)
    assert result == networks[name]
    assert asdict(mesh) == before and asdict(parameters) == parameters_before
    result['edges'][0]['vertex_ids'][0] = -999
    result['edges'][0]['halfedges'][0][0] = -999
    if result['chains']:
        result['chains'][0]['vertex_ids'][0] = -999
    result['field'][0]['directions'][0][0] = -999
    assert asdict(mesh) == before
    assert (FIXTURE_DIR / 'references.json').read_bytes() == annotations


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_network_detection_performs_no_file_io_or_reference_evaluation(name, network_meshes, networks, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail(f'P2 detection may use only mesh/parameters, not annotations or file IO: {args!r}')

    with monkeypatch.context() as patch:
        patch.setattr(builtins, 'open', forbidden)
        patch.setattr(io, 'open', forbidden)
        patch.setattr(os, 'open', forbidden)
        for method in ('open', 'read_text', 'read_bytes'):
            patch.setattr(Path, method, forbidden)
        patch.setattr(obj_structure, 'compare_structure_references', forbidden)
        result = build_obj_structure_network(network_meshes[name], NetworkParameters())
    assert result == networks[name]


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
@pytest.mark.parametrize('kind', ['rotation', 'translation', 'tiny_scale', 'large_scale', 'similarity'])
def test_similarity_transforms_preserve_original_edge_paths_classifications_and_junction_topology(name, kind, network_meshes, networks):
    original = network_meshes[name]
    transformed = parse_obj(_obj_text(_transform(original.vertices, kind), original.faces))
    result = build_obj_structure_network(transformed, NetworkParameters())
    _assert_network_integrity(transformed, result)
    assert _signature(result) == _signature(networks[name]), (name, kind)
    original_field = {(sample['vertex_id'], sample['fan_root_face_id']): sample for sample in networks[name]['field']}
    for sample in result['field']:
        expected = original_field[sample['vertex_id'], sample['fan_root_face_id']]
        assert sample['status'] == expected['status']
        assert sample['confidence'] == pytest.approx(expected['confidence'], abs=3e-6)
        if expected['status'] != 'supported':
            continue
        directions = np.asarray(expected['directions'])
        if kind in ('rotation', 'similarity'):
            directions = _transform(directions, 'rotation')
        actual = np.asarray(sample['directions'])
        similarities = np.abs(actual @ directions.T)
        assert np.max(similarities, axis=0) == pytest.approx([1, 1], abs=1e-6)
        assert np.max(similarities, axis=1) == pytest.approx([1, 1], abs=1e-6)


def test_unconstrained_single_triangle_stays_uncertain_instead_of_inventing_a_loop():
    mesh = parse_obj(_obj_text([[0, 0, 0], [1, 0, 0], [.5, math.sqrt(3) / 2, 0]], [[0, 1, 2]]))
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    _assert_graph_integrity(mesh, result)
    assert all(sample['status'] == 'uncertain' for sample in result['field'])
    assert not _candidate_ids(result)
    assert result['graph']['loops'] == []
    assert all(edge['selection'] == 'unsupported_field' for edge in result['edges'])


def test_high_valence_surface_sector_stops_instead_of_guessing_a_cross_field():
    segments = 80
    vertices = [[0, 0, 0]] + [[math.cos(2 * math.pi * i / segments), math.sin(2 * math.pi * i / segments), 0] for i in range(segments)]
    faces = [[0, i + 1, (i + 1) % segments + 1] for i in range(segments)]
    mesh = parse_obj(_obj_text(vertices, faces))
    result = build_obj_structure_network(mesh, NetworkParameters())
    _assert_network_integrity(mesh, result)
    center = [sample for sample in result['field'] if sample['vertex_id'] == 0]
    assert len(center) == 1 and center[0]['status'] == 'uncertain'
    assert center[0]['confidence'] == 0 and not center[0]['evidence']['valid']
    for chain in result['chains']:
        assert 0 not in chain['vertex_ids'][1:-1]


def test_real_references_are_only_post_detection_sparse_positive_evaluation(network_meshes, networks):
    annotation_bytes = (FIXTURE_DIR / 'references.json').read_bytes()
    annotations = json.loads(annotation_bytes)
    assert annotations['model_sha256'] == FIXTURE_SHA256
    result = networks['qem_v1']
    original_result = deepcopy(result)
    original_mesh = deepcopy(asdict(network_meshes['qem_v1']))
    paths = deepcopy(annotations['paths'])
    evaluation = compare_structure_references(result, paths)
    _assert_sparse_accounting(result, paths, evaluation)
    assert len(evaluation['references']) == 8
    assert result == original_result and paths == annotations['paths']
    assert asdict(network_meshes['qem_v1']) == original_mesh
    assert (FIXTURE_DIR / 'references.json').read_bytes() == annotation_bytes
    assert 'evaluation' not in result


def test_p1_trusted_candidates_are_preserved_while_field_additions_remain_distinct(network_meshes, networks):
    source = obj_structure.trace_obj_structure(network_meshes['qem_v1'])
    expected = _candidate_ids(source)
    result = networks['qem_v1']
    assert expected <= _candidate_ids(result)
    assert all(result['edges'][eid]['selection'] == 'p1_seed' for eid in expected)
    additions = _candidate_ids(result) - expected
    assert additions and all(result['edges'][eid]['selection'] == 'field_completion' for eid in additions)


def test_lower_network_valence_limit_overrides_p1_seed_continuations():
    mesh = parse_obj(_obj_text(*_grid(4)))
    result = build_obj_structure_network(mesh, NetworkParameters(max_sector_valence=4))
    _, _, fans = _incidence(mesh)
    incidence = defaultdict(set)
    for edge in result['edges']:
        if edge['status'] in LEGAL:
            for vertex in edge['vertex_ids']:
                incidence[vertex, fans[vertex, edge['face_ids'][0]]].add(edge['id'])
    for chain in result['chains']:
        for k in range(1, len(chain['vertex_ids']) - 1):
            vertex = chain['vertex_ids'][k]
            edge = result['edges'][chain['edge_ids'][k]]
            assert len(incidence[vertex, fans[vertex, edge['face_ids'][0]]]) <= 4


def test_nonorthogonal_original_edge_families_are_not_forced_to_ninety_degrees():
    vertices, faces = _grid(6)
    vertices = [[x + .4 * y, y, z] for x, y, z in vertices]
    mesh = parse_obj(_obj_text(vertices, faces))
    before = deepcopy(asdict(mesh))
    result = build_obj_structure_network(mesh)
    for k in range(7):
        assert _find_chain(result, [k * 7 + i for i in range(7)])['classification'] == 'structure_candidate'
        assert _find_chain(result, [i * 7 + k for i in range(7)])['classification'] == 'structure_candidate'
    assert asdict(mesh) == before


@pytest.mark.parametrize('changes', [
    {'smoothing_steps': 0},
    {'smoothing_steps': 201},
    {'smoothing_steps': .5},
    {'min_field_confidence': 0},
    {'min_field_confidence': 1.1},
    {'min_field_confidence': math.nan},
    {'max_alignment_deg': 0},
    {'max_alignment_deg': 45},
    {'max_alignment_deg': math.inf},
    {'max_turn_deg': 0},
    {'max_turn_deg': 90},
    {'max_turn_deg': math.nan},
    {'pairing_margin': -.01},
    {'pairing_margin': 1.01},
    {'pairing_margin': math.inf},
    {'max_sector_valence': 1},
    {'max_sector_valence': 2.5},
    {'max_sector_valence': math.inf},
])
def test_invalid_network_parameters_are_rejected(changes):
    mesh = parse_obj(_obj_text(*_grid(2)))
    with pytest.raises(ValueError, match='Invalid structure network parameters'):
        build_obj_structure_network(mesh, NetworkParameters(**changes))
