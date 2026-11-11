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

from unfolder.obj_patches import parse_obj
from unfolder import obj_structure
from unfolder.obj_structure import (
    StructureParameters,
    compare_structure_references,
    trace_obj_structure,
)


FIXTURE_DIR = Path(__file__).parent / 'fixtures' / 'qem_v1'
FIXTURE_SHA256 = 'c430e66eabc840ed13e4297bc6118fc3c37dae4281bd3c3cdd215f37a2434a4e'
LEGAL = {'boundary', 'manifold'}
STOP_REASONS = {
    'no_aligned_edge', 'ambiguous_continuation', 'non_reciprocal_continuation',
    'high_valence', 'unstable_tangent',
}


def _obj_text(vertices, faces, object_groups=None):
    lines = ['v ' + ' '.join(format(float(x), '.17g') for x in v) for v in vertices]
    previous = None
    for fid, face in enumerate(faces):
        if object_groups is not None and object_groups[fid] != previous:
            # Deliberately reuse the name: distinct OBJ o records are distinct objects.
            lines.append('o shell')
            previous = object_groups[fid]
        lines.append('f ' + ' '.join(str(v + 1) for v in face))
    return '\n'.join(lines)


def _grid(size=8, other_diagonal=False):
    vertices = [[x, y, 0] for y in range(size + 1) for x in range(size + 1)]
    faces = []
    for y in range(size):
        for x in range(size):
            a = y * (size + 1) + x
            b, c, d = a + 1, a + size + 1, a + size + 2
            faces.extend(([a, b, c], [b, d, c]) if other_diagonal else ([a, b, d], [a, d, c]))
    return vertices, faces


def _cylinder(triangulated=True, segments=16, steps=8):
    # Equal spacing avoids accidental near-collinearity with triangulation diagonals.
    dz = 2 * math.sin(math.pi / segments)
    vertices = [
        [math.cos(2 * math.pi * i / segments), math.sin(2 * math.pi * i / segments), j * dz]
        for j in range(steps + 1) for i in range(segments)
    ]
    faces = []
    for j in range(steps):
        for i in range(segments):
            a, b = j * segments + i, j * segments + (i + 1) % segments
            c, d = a + segments, b + segments
            faces.extend(([a, b, d], [a, d, c]) if triangulated else ([a, b, d, c],))
    return vertices, faces


def _bow_tie():
    left, left_faces = _grid(3)
    right, right_faces = _grid(3)
    left = [[x - 3, y, z] for x, y, z in left]
    right = [[x, y - 3, z] for x, y, z in right]
    # Collinear directions must not connect two fans sharing only the origin.
    vertices = left[:]
    mapping = {}
    for i, point in enumerate(right):
        mapping[i] = 3 if point == [0, 0, 0] else len(vertices)
        if mapping[i] != 3:
            vertices.append(point)
    faces = left_faces + [[mapping[v] for v in face] for face in right_faces]
    return vertices, faces, set(range(16)), set(mapping.values())


def _incidence(mesh):
    uses = defaultdict(list)
    vertex_faces = defaultdict(set)
    for fid, face in enumerate(mesh.faces):
        for u, v in zip(face, face[1:] + face[:1]):
            uses[tuple(sorted((u, v)))].append((fid, u, v))
            vertex_faces[u].add(fid)
    source_edges = {tuple(sorted((u, v))) for face in mesh.source_faces for u, v in zip(face, face[1:] + face[:1])}
    statuses = {}
    neighbors = defaultdict(set)
    for key, halfedges in uses.items():
        objects = {mesh.metadata[fid]['object_id'] for fid, _, _ in halfedges}
        if len(halfedges) > 2:
            status = 'nonmanifold'
        elif len(objects) > 1:
            status = 'object_boundary'
        elif len(halfedges) == 2 and halfedges[0][1:] != halfedges[1][1:][::-1]:
            status = 'winding_conflict'
        else:
            status = 'manifold' if len(halfedges) == 2 else 'boundary'
            if key not in source_edges:
                status = 'tessellation_diagonal'
        statuses[key] = status
        if status in ('manifold', 'tessellation_diagonal') and len(halfedges) == 2:
            a, b = (item[0] for item in halfedges)
            for vertex in key:
                neighbors[vertex, a].add(b)
                neighbors[vertex, b].add(a)
    fans = {}
    for vertex, incident in vertex_faces.items():
        unseen = set(incident)
        while unseen:
            root = min(unseen)
            pending = [root]
            unseen.remove(root)
            while pending:
                fid = pending.pop()
                fans[vertex, fid] = root
                for other in neighbors[vertex, fid] & unseen:
                    unseen.remove(other)
                    pending.append(other)
    return uses, statuses, fans


def _assert_integrity(mesh, result):
    uses, statuses, fans = _incidence(mesh)
    edges = {edge['id']: edge for edge in result['edges']}
    assert len(edges) == len(result['edges']) == len(uses)
    assert {tuple(e['vertex_ids']) for e in edges.values()} == set(uses)
    assert len({c['id'] for c in result['chains']}) == len(result['chains'])
    for eid, edge in edges.items():
        key = tuple(edge['vertex_ids'])
        assert edge['status'] == statuses[key], (key, edge)
        assert sorted(map(tuple, edge['halfedges'])) == sorted(uses[key])
        assert sorted(edge['face_ids']) == sorted(fid for fid, _, _ in uses[key])
        assert edge['object_ids'] == sorted({mesh.metadata[fid]['object_id'] for fid, _, _ in uses[key]})
        if statuses[key] not in LEGAL:
            assert edge['chain_id'] is None, (key, edge)
            assert edge['confidence'] == edge['parallel_support'] == edge['diagonal_support'] == 0
    covered = Counter(eid for chain in result['chains'] for eid in chain['edge_ids'])
    legal_ids = {eid for eid, edge in edges.items() if edge['status'] in LEGAL}
    assert covered == Counter({eid: 1 for eid in legal_ids}), covered
    for chain in result['chains']:
        ids, path = chain['edge_ids'], chain['vertex_ids']
        assert ids and len(path) == len(ids) + 1, chain
        for eid, u, v in zip(ids, path, path[1:]):
            assert tuple(sorted((u, v))) == tuple(edges[eid]['vertex_ids']), chain
            assert tuple(sorted((u, v))) in uses, chain
            assert edges[eid]['chain_id'] == chain['id'], chain
        objects = {obj for eid in ids for obj in edges[eid]['object_ids']}
        assert len(objects) == 1, ('crossed OBJ objects', chain)
        junctions = [(path[i], ids[i - 1], ids[i]) for i in range(1, len(ids))]
        if chain['closed']:
            assert path[0] == path[-1], chain
            assert chain['termination_reasons'] == ['closed_loop', 'closed_loop'], chain
            junctions.append((path[0], ids[-1], ids[0]))
        else:
            assert len(chain['termination_reasons']) == 2, chain
            assert set(chain['termination_reasons']) <= STOP_REASONS, chain
        for vertex, before, after in junctions:
            incoming_fans = {fans[vertex, fid] for fid in edges[before]['face_ids']}
            outgoing_fans = {fans[vertex, fid] for fid in edges[after]['face_ids']}
            assert len(incoming_fans) == len(outgoing_fans) == 1
            assert incoming_fans == outgoing_fans, ('crossed disconnected local fans', vertex, chain)
        counts = Counter(path[:-1] if chain['closed'] else path)
        assert chain['self_intersection_vertex_ids'] == sorted(v for v, count in counts.items() if count > 1)
        for name, value in {**chain['features'], 'confidence': chain['confidence']}.items():
            assert math.isfinite(value) and 0 <= value <= 1, (name, value, chain)
    summary = result['summary']
    assert summary['vertex_count'] == len(mesh.vertices)
    assert summary['working_face_count'] == len(mesh.faces)
    assert summary['edge_count'] == len(uses)
    assert summary['halfedge_count'] == sum(map(len, uses.values()))
    assert summary['chain_count'] == len(result['chains'])
    assert summary['edge_status_counts'] == dict(Counter(statuses.values()))
    assert summary['chain_classification_counts'] == dict(Counter(c['classification'] for c in result['chains']))
    assert summary['termination_counts'] == dict(Counter(r for c in result['chains'] for r in c['termination_reasons']))
    assert summary['branch_count'] == len(result['branches'])


def _canonical_path(path, closed=False):
    path = tuple(path)
    if not closed:
        return min(path, path[::-1])
    ring = path[:-1]
    return min(direction[i:] + direction[:i] for direction in (ring, ring[::-1]) for i in range(len(ring)))


def _find_chain(result, path, closed=False):
    expected = _canonical_path(path, closed)
    found = [c for c in result['chains'] if c['closed'] == closed and _canonical_path(c['vertex_ids'], closed) == expected]
    assert len(found) == 1, f'Expected original-vertex path {list(path)}, closed={closed}; got {found}'
    return found[0]


def _topology_signature(result):
    # Ignore numerical noise and orientation, but preserve classifications and membership.
    return (
        sorted((tuple(e['vertex_ids']), e['status']) for e in result['edges']),
        sorted((c['closed'], _canonical_path(c['vertex_ids'], c['closed']), c['classification'],
                tuple(sorted(c['termination_reasons']))) for c in result['chains']),
        sorted((b['vertex_id'], b['incoming_edge_id'], tuple(b['candidate_edge_ids'])) for b in result['branches']),
    )


@pytest.fixture(scope='module')
def meshes():
    raw = (FIXTURE_DIR / 'original.obj').read_bytes()
    assert sha256(raw).hexdigest() == FIXTURE_SHA256
    return {
        'grid': parse_obj(_obj_text(*_grid())),
        'cylinder': parse_obj(_obj_text(*_cylinder())),
        'qem_v1': parse_obj(raw),
    }


@pytest.fixture(scope='module')
def traced(meshes):
    return {name: trace_obj_structure(mesh, StructureParameters()) for name, mesh in meshes.items()}


@pytest.mark.parametrize('other_diagonal', [False, True], ids=['southwest-northeast', 'southeast-northwest'])
def test_square_triangle_grid_tracks_full_rows_columns_and_suppresses_split_diagonals(other_diagonal):
    size = 8
    mesh = parse_obj(_obj_text(*_grid(size, other_diagonal)))
    result = trace_obj_structure(mesh, StructureParameters())
    _assert_integrity(mesh, result)
    principal = []
    for k in range(size + 1):
        for path in ([k * (size + 1) + i for i in range(size + 1)],
                     [i * (size + 1) + k for i in range(size + 1)]):
            chain = _find_chain(result, path)
            assert chain['classification'] == 'structure_candidate', chain
            assert chain['termination_reasons'] == ['no_aligned_edge', 'no_aligned_edge'], chain
            principal.append(chain)
    main_diagonal = [i * (size + 1) + (size - i if other_diagonal else i) for i in range(size + 1)]
    diagonal = _find_chain(result, main_diagonal)
    assert diagonal['classification'] == 'diagonal_like', diagonal
    assert diagonal['features']['diagonal_support'] >= 0.6, diagonal
    assert diagonal['features']['diagonal_support'] > max(c['features']['diagonal_support'] for c in principal) + 0.25
    assert diagonal['confidence'] < min(c['confidence'] for c in principal)
    split_edges, axis_edges = [], []
    for edge in result['edges']:
        u, v = (mesh.vertices[i] for i in edge['vertex_ids'])
        (split_edges if u[0] != v[0] and u[1] != v[1] else axis_edges).append(edge)
    assert min(e['diagonal_support'] for e in split_edges) > max(e['diagonal_support'] for e in axis_edges) + 0.25
    # Short chains near the grid corners must not inherit the long diagonal's label.
    short = [c for c in result['chains'] if len(c['edge_ids']) < 3]
    assert short and all(c['classification'] == 'short_fragment' for c in short)


@pytest.mark.parametrize('minimum', [3, 5])
def test_short_fragments_are_not_promoted_even_with_zero_confidence_threshold(minimum):
    mesh = parse_obj(_obj_text(*_grid(2)))
    result = trace_obj_structure(mesh, StructureParameters(min_chain_edges=minimum, min_confidence=0))
    _assert_integrity(mesh, result)
    assert result['chains']
    assert all(len(c['edge_ids']) < minimum and c['classification'] == 'short_fragment' for c in result['chains'])


@pytest.mark.parametrize('triangulated', [False, True], ids=['quads', 'triangles'])
def test_cylinder_has_complete_axial_chains_and_closed_circumferential_rings(triangulated):
    segments, steps = 16, 8
    mesh = parse_obj(_obj_text(*_cylinder(triangulated, segments, steps)))
    result = trace_obj_structure(mesh, StructureParameters())
    _assert_integrity(mesh, result)
    for i in range(segments):
        axial = _find_chain(result, [j * segments + i for j in range(steps + 1)])
        assert axial['classification'] == 'structure_candidate', axial
        assert axial['termination_reasons'] == ['no_aligned_edge', 'no_aligned_edge'], axial
    for j in range(steps + 1):
        path = [j * segments + i for i in range(segments)] + [j * segments]
        ring = _find_chain(result, path, closed=True)
        assert ring['classification'] == 'structure_candidate', ring
        assert len(ring['edge_ids']) == segments
        assert ring['self_intersection_vertex_ids'] == []


@pytest.mark.parametrize('barrier', ['object_boundary', 'nonmanifold', 'winding_conflict'])
def test_forbidden_shared_edges_are_reported_but_never_traversed(barrier):
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]]
    faces = [[0, 1, 2], [1, 0, 3]]
    groups = None
    if barrier == 'object_boundary':
        groups = [0, 1]
    elif barrier == 'nonmanifold':
        faces.append([0, 1, 4])
    else:
        faces[1].reverse()
    mesh = parse_obj(_obj_text(vertices, faces, groups))
    result = trace_obj_structure(mesh, StructureParameters())
    _assert_integrity(mesh, result)
    edge = next(e for e in result['edges'] if e['vertex_ids'] == [0, 1])
    assert edge['status'] == barrier
    assert edge['chain_id'] is None


@pytest.mark.parametrize('barrier', ['object_boundary', 'nonmanifold', 'winding_conflict'])
def test_manifold_neighbors_of_topology_barriers_remain_traceable(barrier):
    # A legal diagonal can border edges excluded by topology barriers.
    vertices = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]]
    faces = [[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4]]
    groups = None
    if barrier == 'object_boundary':
        groups = [0, 0, 1, 1]
    elif barrier == 'nonmanifold':
        vertices.append([1, 0.5, 1])
        faces.append([1, 4, 6])
    else:
        faces[3].reverse()
    source = _obj_text(vertices, faces, groups)
    mesh = parse_obj(source)
    try:
        result = trace_obj_structure(mesh, StructureParameters())
    except Exception as exc:
        pytest.fail(f'{barrier}: legal neighbors must survive; {type(exc).__name__}: {exc}\nOBJ input:\n{source}')
    _assert_integrity(mesh, result)
    assert any(e['status'] == barrier for e in result['edges'])
    assert any(e['status'] == 'manifold' and e['chain_id'] is not None for e in result['edges'])


def test_parser_generated_ngon_diagonals_are_not_original_structure_edges():
    mesh = parse_obj(_obj_text([[0, 0, 0], [1, 0, 0], [1, 1, .2], [0, 1, 0]], [[0, 1, 2, 3]]))
    assert len(mesh.source_faces) == 1 and len(mesh.faces) == 2
    result = trace_obj_structure(mesh)
    _assert_integrity(mesh, result)
    inserted = [edge for edge in result['edges'] if edge['status'] == 'tessellation_diagonal']
    assert len(inserted) == 1 and inserted[0]['chain_id'] is None
    assert result['summary']['edge_status_counts'] == {'boundary': 4, 'tessellation_diagonal': 1}
    assert {tuple(sorted(edge)) for chain in result['chains'] for edge in zip(chain['vertex_ids'], chain['vertex_ids'][1:])} == {(0, 1), (1, 2), (2, 3), (0, 3)}


def test_coincident_coordinates_with_distinct_indices_are_not_welded():
    vertices, faces = _grid(3)
    right = [[x + 3, y, z] for x, y, z in vertices]
    count = len(vertices)
    mesh = parse_obj(_obj_text(vertices + right, faces + [[v + count for v in f] for f in faces]))
    assert mesh.vertices[3] == mesh.vertices[count]
    result = trace_obj_structure(mesh, StructureParameters())
    _assert_integrity(mesh, result)
    for chain in result['chains']:
        assert all(v < count for v in chain['vertex_ids']) or all(v >= count for v in chain['vertex_ids']), chain
    _find_chain(result, [0, 1, 2, 3])
    _find_chain(result, [count, count + 1, count + 2, count + 3])


def test_disconnected_bow_tie_fans_do_not_join_aligned_chains_at_shared_vertex():
    vertices, faces, left, right = _bow_tie()
    mesh = parse_obj(_obj_text(vertices, faces))
    result = trace_obj_structure(mesh, StructureParameters())
    _assert_integrity(mesh, result)
    assert left & right == {3}
    assert len({fan for (vertex, _), fan in _incidence(mesh)[2].items() if vertex == 3}) == 2
    for chain in result['chains']:
        path = set(chain['vertex_ids'])
        assert path <= left or path <= right, ('bow-tie fan crossing', chain)
    left_path = [i for i, point in enumerate(vertices) if point[1] == 0 and -3 <= point[0] <= 0]
    right_path = sorted((i for i, point in enumerate(vertices) if point[1] == 0 and 0 <= point[0] <= 3), key=lambda i: vertices[i][0])
    _find_chain(result, left_path)
    _find_chain(result, right_path)


def test_high_valence_terminates_instead_of_guessing_continuations():
    mesh = parse_obj(_obj_text(*_grid(4)))
    result = trace_obj_structure(mesh, StructureParameters(max_sector_valence=2))
    _assert_integrity(mesh, result)
    center = 2 * 5 + 2
    incident = {e['id'] for e in result['edges'] if center in e['vertex_ids']}
    stopped = set()
    for chain in result['chains']:
        path = chain['vertex_ids']
        for index, vertex in ((0, path[0]), (-1, path[-1])):
            if vertex == center:
                assert chain['termination_reasons'][index] == 'high_valence', chain
                stopped.add(chain['edge_ids'][index])
        assert center not in path[1:-1], chain
    assert stopped == incident


@pytest.mark.parametrize(
    'angles, expected',
    [
        ([0, 160, 200, 300], {0: 'ambiguous_continuation', 1: 'non_reciprocal_continuation',
                                2: 'non_reciprocal_continuation', 3: 'non_reciprocal_continuation'}),
        ([0, 165, 210, 300], {2: 'non_reciprocal_continuation', 3: 'no_aligned_edge'}),
    ],
    ids=['equal-best-directions-stop', 'only-mutual-best-directions-join'],
)
def test_ambiguous_and_nonreciprocal_directions_have_honest_stop_reasons(angles, expected):
    vertices = [[0, 0, 0]] + [[math.cos(math.radians(a)), math.sin(math.radians(a)), 0] for a in angles]
    faces = [[0, i + 1, (i + 1) % len(angles) + 1] for i in range(len(angles))]
    mesh = parse_obj(_obj_text(vertices, faces))
    result = trace_obj_structure(mesh, StructureParameters())
    _assert_integrity(mesh, result)
    spokes = {i: next(e['id'] for e in result['edges'] if e['vertex_ids'] == [0, i + 1]) for i in range(len(angles))}
    stopped = {}
    through_center = []
    for chain in result['chains']:
        path = chain['vertex_ids']
        for index, vertex in ((0, path[0]), (-1, path[-1])):
            if vertex == 0:
                stopped[chain['edge_ids'][index]] = chain['termination_reasons'][index]
        for index in range(1, len(path) - 1):
            if path[index] == 0:
                through_center.append({chain['edge_ids'][index - 1], chain['edge_ids'][index]})
    assert stopped == {spokes[i]: reason for i, reason in expected.items()}
    if len(expected) == len(angles):
        assert through_center == []
        branch = next(b for b in result['branches'] if b['vertex_id'] == 0 and b['incoming_edge_id'] == spokes[0])
        assert set(branch['candidate_edge_ids']) == {spokes[1], spokes[2]}
        assert branch['turns_deg'] == pytest.approx([20, 20])
    else:
        assert through_center == [{spokes[0], spokes[1]}]


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_every_legal_edge_has_one_chain_and_input_is_unchanged(name, meshes, traced):
    mesh = meshes[name]
    before = deepcopy(asdict(mesh))
    parameters = StructureParameters()
    parameter_values = asdict(parameters)
    result = trace_obj_structure(mesh, parameters)
    assert asdict(mesh) == before
    assert asdict(parameters) == parameter_values
    assert result == traced[name], 'Tracing the same input must be deterministic'
    _assert_integrity(mesh, result)
    # Returned IDs/halfedges must not alias the mesh's nested containers either.
    result['edges'][0]['vertex_ids'][0] = -999
    result['edges'][0]['halfedges'][0][0] = -999
    result['chains'][0]['vertex_ids'][0] = -999
    assert asdict(mesh) == before


def _transform(vertices, kind):
    points = np.asarray(vertices, dtype=float)
    axis = np.array([1.0, 2.0, -3.0]) / math.sqrt(14)
    angle = math.radians(67)
    x, y, z = axis
    skew = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    rotation = np.eye(3) + math.sin(angle) * skew + (1 - math.cos(angle)) * (skew @ skew)
    if kind == 'rotation':
        return points @ rotation.T
    if kind == 'translation':
        return points + [31, -23, 17]
    if kind == 'tiny_scale':
        return points * 1e-12
    if kind == 'large_scale':
        return points * 1e6
    assert kind == 'similarity'
    return (points @ rotation.T + [31, -23, 17]) * 1e-6


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
@pytest.mark.parametrize('kind', ['rotation', 'translation', 'tiny_scale', 'large_scale', 'similarity'])
def test_intrinsic_paths_and_classifications_survive_similarity_transforms(name, kind, meshes, traced):
    original = meshes[name]
    # Reparse to avoid testing transformed vertices with stale normals.
    transformed = parse_obj(_obj_text(_transform(original.vertices, kind), original.faces))
    result = trace_obj_structure(transformed, StructureParameters())
    _assert_integrity(transformed, result)
    assert _topology_signature(result) == _topology_signature(traced[name]), (name, kind)


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_tracing_reads_no_reference_or_other_files_and_does_not_evaluate(name, meshes, traced, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail(f'Recognition must use only the supplied mesh/parameters, not file IO or references: {args!r}')

    with monkeypatch.context() as patch:
        patch.setattr(builtins, 'open', forbidden)
        patch.setattr(io, 'open', forbidden)
        patch.setattr(os, 'open', forbidden)
        for method in ('open', 'read_text', 'read_bytes'):
            patch.setattr(Path, method, forbidden)
        patch.setattr(obj_structure, 'compare_structure_references', forbidden)
        actual = trace_obj_structure(meshes[name], StructureParameters())
    assert actual == traced[name]


def _assert_sparse_accounting(result, paths, comparison):
    edge_lookup = {tuple(e['vertex_ids']): e['id'] for e in result['edges']}
    candidate_ids = {eid for c in result['chains'] if c['classification'] == 'structure_candidate' for eid in c['edge_ids']}
    confirmed = [p for p in paths if p['review_status'] == 'confirmed']
    annotated = {edge_lookup[tuple(sorted((u, v)))] for p in confirmed for u, v in zip(p['vertex_ids'], p['vertex_ids'][1:])}
    assert comparison['annotated_edge_count'] == len(annotated)
    assert comparison['matched_annotated_edge_count'] == len(annotated & candidate_ids)
    assert comparison['unreviewed_candidate_edge_count'] == len(candidate_ids - annotated)
    assert comparison['unreviewed_candidate_edges'] == [result['edges'][eid]['vertex_ids'] for eid in sorted(candidate_ids - annotated)]
    assert [r['reference_id'] for r in comparison['references']] == [p['id'] for p in confirmed]
    for path, measured in zip(confirmed, comparison['references']):
        expected = [edge_lookup[tuple(sorted((u, v)))] for u, v in zip(path['vertex_ids'], path['vertex_ids'][1:])]
        assert measured['reference_edge_count'] == len(expected)
        assert measured['matched_edge_count'] == len(set(expected) & candidate_ids)
        assert measured['edge_recall'] == pytest.approx(len(set(expected) & candidate_ids) / len(expected), abs=5e-7)
        assert measured['missed_edges'] == [result['edges'][eid]['vertex_ids'] for eid in expected if eid not in candidate_ids]
        assert 0 <= measured['longest_contiguous_match_edges'] <= len(expected)
        forbidden = ('precision', 'false_positive', 'accuracy')
        assert not any(word in key.lower() for word in forbidden for key in measured)
    assert not any(word in key.lower() for word in ('precision', 'false_positive', 'accuracy') for key in comparison)
    assert 'sparse positive' in comparison['interpretation'].lower()
    assert 'not measured false positives' in comparison['interpretation'].lower()


def test_sparse_references_count_unannotated_candidates_as_unreviewed_not_false_positives(traced):
    result = traced['grid']
    paths = [
        {'id': 'partial-row', 'review_status': 'confirmed', 'vertex_ids': [0, 1, 2, 3]},
        {'id': 'overlapping-reversed-row', 'review_status': 'confirmed', 'vertex_ids': [3, 2, 1]},
        {'id': 'split-diagonal-positive', 'review_status': 'confirmed', 'vertex_ids': [0, 10, 20, 30]},
        {'id': 'unreviewed-invalid-indices', 'review_status': 'draft', 'vertex_ids': [-100, 99999]},
        {'id': 'rejected-invalid-indices', 'review_status': 'rejected', 'vertex_ids': [99999, -100]},
    ]
    before_result, before_paths = deepcopy(result), deepcopy(paths)
    comparison = compare_structure_references(result, paths)
    assert result == before_result and paths == before_paths
    _assert_sparse_accounting(result, paths, comparison)
    assert comparison['annotated_edge_count'] == 6  # overlapping positives are not double-counted
    assert comparison['matched_annotated_edge_count'] == 3
    assert comparison['unreviewed_candidate_edge_count'] > 0
    row, reversed_row, diagonal = comparison['references']
    assert row['edge_recall'] == reversed_row['edge_recall'] == 1
    assert row['longest_contiguous_match_edges'] == 3
    assert reversed_row['longest_contiguous_match_edges'] == 2
    assert row['best_chain_id'] == reversed_row['best_chain_id']
    assert row['best_chain_overlap_edges'] == 3
    assert diagonal['edge_recall'] == diagonal['longest_contiguous_match_edges'] == 0
    assert diagonal['best_chain_id'] is None and diagonal['overlapping_chain_ids'] == []


def test_empty_or_unconfirmed_references_do_not_imply_zero_precision(traced):
    result = traced['grid']
    for paths in ([], [{'id': 'draft', 'review_status': 'draft', 'vertex_ids': [-1, -2]}]):
        comparison = compare_structure_references(result, paths)
        _assert_sparse_accounting(result, paths, comparison)
        assert comparison['references'] == []
        assert comparison['annotated_edge_count'] == comparison['matched_annotated_edge_count'] == 0
        assert comparison['unreviewed_candidate_edge_count'] > 0


def test_closed_reference_matching_wraps_at_the_reference_start_without_double_counting():
    # Isolate seam accounting from recognition quality using synthetic candidate labels.
    mesh = parse_obj(_obj_text([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]]))
    result = trace_obj_structure(mesh, StructureParameters())
    chosen = {e['id'] for e in result['edges'] if e['vertex_ids'] in ([0, 1], [0, 3])}
    for chain in result['chains']:
        chain['classification'] = 'structure_candidate' if set(chain['edge_ids']) <= chosen else 'uncertain'
    paths = [{'id': 'ring', 'review_status': 'confirmed', 'closed': True, 'vertex_ids': [0, 1, 2, 3, 0]}]
    comparison = compare_structure_references(result, paths)
    _assert_sparse_accounting(result, paths, comparison)
    ring = comparison['references'][0]
    assert ring['reference_edge_count'] == 4 and ring['matched_edge_count'] == 2
    assert ring['edge_recall'] == 0.5
    assert ring['longest_contiguous_match_edges'] == 2  # match spans the end/start seam
    assert ring['best_chain_overlap_edges'] == 1  # do not claim one continuous traced chain
    assert len(ring['overlapping_chain_ids']) == 2
    paths[0]['closed'] = False
    assert compare_structure_references(result, paths)['references'][0]['longest_contiguous_match_edges'] == 1


def test_real_qem_references_are_evaluated_only_after_detection_without_recall_gate(meshes, traced):
    result = traced['qem_v1']
    mesh_before, result_before = deepcopy(asdict(meshes['qem_v1'])), deepcopy(result)
    document = json.loads((FIXTURE_DIR / 'references.json').read_text(encoding='utf-8'))
    assert document['model_sha256'] == FIXTURE_SHA256
    paths = document['paths']
    assert len(paths) == 8 and all(p['review_status'] == 'confirmed' for p in paths)
    paths_before = deepcopy(paths)
    comparison = compare_structure_references(result, paths)
    _assert_sparse_accounting(result, paths, comparison)
    assert asdict(meshes['qem_v1']) == mesh_before
    assert result == result_before and paths == paths_before
    assert len(comparison['references']) == 8
