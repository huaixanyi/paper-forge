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

from unfolder import obj_manufacturing_patches as manufacturing
from unfolder import obj_structure, obj_structure_network
from unfolder.obj_manufacturing_patches import (
    PartitionParameters,
    partition_obj_manufacturing_patches,
)
from unfolder.obj_patches import ObjMesh, parse_obj

from test_obj_structure import (
    FIXTURE_DIR,
    FIXTURE_SHA256,
    _bow_tie,
    _cylinder,
    _grid,
    _obj_text,
    _transform,
)


JOINABLE = {'manifold', 'tessellation_diagonal'}
PROTECTED_ROLES = {'manual_seam', 'topology_barrier', 'structural_boundary'}
LOOSE = PartitionParameters(target_patch_count=1, boundary_confidence=1)


def _mesh_topology(mesh):
    uses = defaultdict(list)
    corners = {}
    for fid, face in enumerate(mesh.faces):
        for k, u in enumerate(face):
            v = face[(k + 1) % len(face)]
            key = tuple(sorted((u, v)))
            uses[key].append((fid, k, u, v))
            corners[fid, k] = (key, u, v)
    original = {
        tuple(sorted((u, v)))
        for face in mesh.source_faces
        for u, v in zip(face, face[1:] + face[:1])
    }
    statuses = {}
    adjacency = defaultdict(set)
    fan_adjacency = defaultdict(set)
    vertex_faces = defaultdict(set)
    for key, halfedges in uses.items():
        objects = {mesh.metadata[fid]['object_id'] for fid, _, _, _ in halfedges}
        if len(halfedges) > 2:
            status = 'nonmanifold'
        elif len(objects) > 1:
            status = 'object_boundary'
        elif len(halfedges) == 2 and halfedges[0][2:] != halfedges[1][2:][::-1]:
            status = 'winding_conflict'
        elif key not in original:
            status = 'tessellation_diagonal'
        else:
            status = 'manifold' if len(halfedges) == 2 else 'boundary'
        statuses[key] = status
        for fid, _, u, _ in halfedges:
            vertex_faces[u].add(fid)
        if len(halfedges) == 2 and status in JOINABLE:
            a, b = (entry[0] for entry in halfedges)
            adjacency[a].add(b)
            adjacency[b].add(a)
            for vertex in key:
                fan_adjacency[vertex, a].add(b)
                fan_adjacency[vertex, b].add(a)
    fans = {}
    for vertex, incident in vertex_faces.items():
        remaining = set(incident)
        while remaining:
            seed = min(remaining)
            pending = [seed]
            remaining.remove(seed)
            while pending:
                fid = pending.pop()
                fans[vertex, fid] = seed
                for other in fan_adjacency[vertex, fid] & remaining:
                    remaining.remove(other)
                    pending.append(other)
    return uses, corners, original, statuses, adjacency, fans


def _reachable(seed, adjacency, allowed):
    reached, pending = {seed}, [seed]
    while pending:
        fid = pending.pop()
        for other in adjacency[fid] & allowed - reached:
            reached.add(other)
            pending.append(other)
    return reached


def _assert_finite(value):
    if isinstance(value, dict):
        for item in value.values():
            _assert_finite(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _assert_finite(item)
    elif isinstance(value, (float, np.floating)):
        assert math.isfinite(value), value


def _assert_patch_boundaries(mesh, candidate, patch, topology):
    uses, corners, _, statuses, _, fans = topology
    members = set(patch['face_ids'])
    edges = {edge['id']: edge for edge in candidate['edges']}
    edge_ids = {tuple(edge['vertex_ids']): edge['id'] for edge in edges.values()}
    internal = {
        key for key, halfedges in uses.items()
        if len(halfedges) == 2 and statuses[key] in JOINABLE
        and all(entry[0] in members for entry in halfedges)
    }
    expected = {
        (fid, k) for fid in members for k in range(len(mesh.faces[fid]))
        if corners[fid, k][0] not in internal
    }
    by_directed_edge = defaultdict(list)
    for fid, k in expected:
        key, u, v = corners[fid, k]
        by_directed_edge[u, v, edge_ids[key]].append((fid, k))

    # Vertex-only joins could silently switch surface fans.
    successors = {}
    for start in expected:
        fid, k = start
        endpoint = corners[start][2]
        cursor = (fid, (k + 1) % len(mesh.faces[fid]))
        visited = set()
        while cursor not in expected:
            assert cursor not in visited, ('oracle found a nonclosing face fan', start)
            visited.add(cursor)
            key, u, v = corners[cursor]
            assert key in internal and u == endpoint
            opposite = [entry for entry in uses[key] if entry[0] != cursor[0]]
            assert len(opposite) == 1
            other, corner, x, y = opposite[0]
            assert (x, y) == (v, u)
            cursor = other, (corner + 1) % len(mesh.faces[other])
        assert corners[cursor][1] == endpoint
        assert fans[endpoint, start[0]] == fans[endpoint, cursor[0]]
        successors[start] = cursor

    covered = Counter()
    for loop in patch['boundary_loops']:
        vertices, ids = loop['vertex_ids'], loop['edge_ids']
        assert ids and len(vertices) == len(ids) + 1
        assert vertices[0] == vertices[-1], ('open reported boundary', patch, loop)
        halfedges = []
        for u, v, eid in zip(vertices, vertices[1:], ids):
            assert eid in edges
            assert tuple(sorted((u, v))) == tuple(edges[eid]['vertex_ids'])
            matches = by_directed_edge[u, v, eid]
            assert len(matches) == 1, ('not a unique actual region boundary halfedge', patch['id'], u, v, eid, matches)
            halfedges.append(matches[0])
            covered[matches[0]] += 1
        for before, after in zip(halfedges, halfedges[1:] + halfedges[:1]):
            assert successors[before] == after, ('boundary left the oriented face fan', patch['id'], loop)
        assert loop['planar_role'] in ({'outer', 'hole'} if patch['kind'] == 'planar' else {'unknown'})
        assert loop['length_mm'] > 0
    assert covered == Counter({halfedge: 1 for halfedge in expected}), ('missing or repeated boundary halfedges', patch)
    diagnostics = patch['diagnostics']
    assert diagnostics['boundary_component_count'] == len(patch['boundary_loops'])
    if patch['kind'] == 'planar' and not diagnostics['boundary_branch_vertex_ids']:
        assert diagnostics['planar_hole_count'] == sum(loop['planar_role'] == 'hole' for loop in patch['boundary_loops'])
    for eid in patch['guide_edge_ids']:
        edge = edges[eid]
        key = tuple(edge['vertex_ids'])
        assert key in topology[2] and key in internal
        assert len(uses[key]) == 2
        assert {entry[0] for entry in uses[key]} <= members
        assert edge['status'] == 'manifold' and not edge['is_partition_boundary']
        assert edge['patch_ids'] == [patch['id']]
        assert edge['role'] == 'structure_guide'


def _curvature_oracle(mesh, topology):
    uses, _, _, statuses, _, fans = topology
    points = np.asarray(mesh.vertices, dtype=float)
    points = (points - points.mean(axis=0)) / float(np.ptp(points, axis=0).max())
    angles = {}
    for fid, face in enumerate(mesh.faces):
        local = points[face] - points[face[0]]
        normal = np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)
        normal /= np.linalg.norm(normal)
        for k, vertex in enumerate(face):
            incoming = points[vertex] - points[face[k - 1]]
            outgoing = points[face[(k + 1) % len(face)]] - points[vertex]
            turn = math.atan2(float(normal @ np.cross(incoming, outgoing)), float(incoming @ outgoing))
            angles[vertex, fid] = math.pi - turn
    groups = defaultdict(set)
    for (vertex, fid), root in fans.items():
        groups[vertex, root].add(fid)
    closed, unknown = [], set()
    for (vertex, _), faces in groups.items():
        incident = {key for key, halfedges in uses.items() if vertex in key and any(entry[0] in faces for entry in halfedges)}
        if all(statuses[key] in JOINABLE and len(uses[key]) == 2 for key in incident):
            total = sum(angles[vertex, fid] for fid in faces)
            closed.append((faces, math.degrees(abs(2 * math.pi - total)), {fid: angles[vertex, fid] / total for fid in faces}))
        else:
            unknown.update(faces)
    return closed, unknown


def _assert_partition_integrity(mesh, result, seam_edges=()):
    topology = _mesh_topology(mesh)
    uses, _, original, statuses, _, _ = topology
    closed_fans, unknown_curvature_faces = _curvature_oracle(mesh, topology)
    seams = {tuple(sorted(edge)) for edge in seam_edges}
    _assert_finite(result)
    # Reject NaN/Infinity even if a nested value was converted to an unusual scalar.
    json.dumps(result, allow_nan=False)
    assert result['stage'] == 'P3'
    assert result['status'] == 'experimental_pending_network_review'
    assert result['summary']['working_face_count'] == len(mesh.faces)
    assert result['summary']['source_face_count'] == len(mesh.source_faces)
    assert result['summary']['unfold_validation'] == 'not_run'
    assert 'not a calibrated' in result['confidence_semantics'].lower()
    assert 'no projection' in result['unfold_semantics'].lower()
    for name in ('structured', 'control'):
        candidate = result[name]
        patches = {patch['id']: patch for patch in candidate['patches']}
        assert len(patches) == len(candidate['patches']) > 0
        assignment = candidate['face_patch_ids']
        assert len(assignment) == len(mesh.faces) and all(type(pid) is int and pid in patches for pid in assignment)
        coverage = Counter(fid for patch in patches.values() for fid in patch['face_ids'])
        assert coverage == Counter({fid: 1 for fid in range(len(mesh.faces))})
        edges = {edge['id']: edge for edge in candidate['edges']}
        assert len(edges) == len(candidate['edges']) == len(uses)
        assert {tuple(edge['vertex_ids']) for edge in edges.values()} == set(uses)
        allowed_neighbors = defaultdict(set)
        for eid, edge in edges.items():
            key = tuple(edge['vertex_ids'])
            incident = [entry[0] for entry in uses[key]]
            assert edge['status'] == statuses[key]
            assert sorted(edge['face_ids']) == sorted(incident)
            assert sorted(map(tuple, edge['halfedges'])) == sorted((fid, u, v) for fid, _, u, v in uses[key])
            expected_patches = sorted({assignment[fid] for fid in incident})
            assert edge['patch_ids'] == expected_patches
            assert edge['object_ids'] == sorted({mesh.metadata[fid]['object_id'] for fid in incident})
            assert 0 <= edge['confidence'] <= 1
            if key in seams:
                assert edge['role'] == 'manual_seam'
            elif statuses[key] not in JOINABLE:
                assert edge['role'] == 'topology_barrier'
            elif statuses[key] == 'tessellation_diagonal':
                assert edge['role'] == 'tessellation'
                assert key not in original and len(expected_patches) == 1
            if edge['role'] in PROTECTED_ROLES:
                # An alternate route must not bypass a protected edge.
                assert len(expected_patches) == len(incident), ('protected edge bypassed', name, edge)
            else:
                assert statuses[key] in JOINABLE
                if len(incident) == 2:
                    a, b = incident
                    allowed_neighbors[a].add(b)
                    allowed_neighbors[b].add(a)
            boundary = len(incident) != 2 or len(expected_patches) > 1 or statuses[key] not in JOINABLE
            assert edge['is_partition_boundary'] is boundary, (name, edge)
            if name == 'control':
                assert edge['role'] not in {'structural_boundary', 'structure_guide'}
                assert edge['confidence'] == 0
        for pid, patch in patches.items():
            members = set(patch['face_ids'])
            assert patch['face_ids'] == sorted(members)
            assert all(assignment[fid] == pid for fid in members)
            assert members == {fid for fid, owner in enumerate(assignment) if owner == pid}
            assert _reachable(min(members), allowed_neighbors, members) == members, ('disconnected region', name, patch)
            assert patch['source_face_ids'] == sorted({mesh.sources[fid] for fid in members})
            assert patch['object_ids'] == sorted({mesh.metadata[fid]['object_id'] for fid in members})
            assert len(patch['object_ids']) == 1
            assert patch['kind'] in {'planar', 'curved'} and 0 <= patch['confidence'] <= 1
            diagnostics = patch['diagnostics']
            assert diagnostics['area_mm2'] > 0
            assert diagnostics['perimeter_mm'] >= 0
            assert diagnostics['unfold_validation'] == 'not_run'
            assert diagnostics['curvature_unknown_face_count'] == len(members & unknown_curvature_faces)
            interior = [defect for fan, defect, _ in closed_fans if fan <= members]
            context = sum(defect * sum(weights[fid] for fid in fan & members) for fan, defect, weights in closed_fans)
            assert diagnostics['total_abs_angle_defect_deg'] == pytest.approx(sum(interior), abs=2e-6, rel=1e-6)
            assert diagnostics['interior_vertex_count'] == len(interior)
            assert diagnostics['context_abs_angle_defect_deg'] == pytest.approx(context, abs=2e-6, rel=1e-6)
            if diagnostics['total_abs_angle_defect_deg'] > result['parameters']['max_total_abs_defect_deg'] + 1e-6:
                assert 'atomic_source_face_exceeds_curvature_budget' in diagnostics['topology_warnings']
            if name == 'control':
                assert patch['guide_edge_ids'] == []
                assert diagnostics['field_dispersion'] == diagnostics['field_support_area_mm2'] == 0
            _assert_patch_boundaries(mesh, candidate, patch, topology)
        summary = candidate['summary']
        assert summary['patch_count'] == len(patches)
        assert result['summary'][name + '_patch_count'] == len(patches)
        assert summary['working_face_count'] == len(mesh.faces)
        assert summary['kind_counts'] == dict(Counter(patch['kind'] for patch in patches.values()))
        assert summary['manual_seam_edge_count'] == len(seams)
        visible_structure = sum(edge['role'] == 'structural_boundary' for edge in edges.values())
        # Manual/topology roles take precedence and can hide a P2 hard label.
        assert visible_structure <= summary['protected_structure_edge_count'] <= sum(
            edge['role'] in PROTECTED_ROLES for edge in edges.values()
        )
        assert summary['unfold_validation'] == 'not_run'
        if name == 'control':
            assert summary['protected_structure_edge_count'] == 0
    structured, control = result['structured']['edges'], result['control']['edges']
    assert [edge['vertex_ids'] for edge in structured] == [edge['vertex_ids'] for edge in control]
    a = {edge['id'] for edge in structured if edge['is_partition_boundary']}
    b = {edge['id'] for edge in control if edge['is_partition_boundary']}
    assert result['comparison']['boundary_edge_jaccard'] == pytest.approx(len(a & b) / len(a | b) if a | b else 1)
    assert result['comparison']['changed_adjacency_count'] == len(a ^ b)


def _membership(candidate):
    return {tuple(patch['face_ids']) for patch in candidate['patches']}


@pytest.fixture(scope='module')
def partition_meshes():
    raw = (FIXTURE_DIR / 'original.obj').read_bytes()
    assert sha256(raw).hexdigest() == FIXTURE_SHA256
    return {
        'grid': parse_obj(_obj_text(*_grid(6))),
        'cylinder': parse_obj(_obj_text(*_cylinder(segments=16, steps=4))),
        'qem_v1': parse_obj(raw),
    }


@pytest.fixture(scope='module')
def partitions(partition_meshes):
    return {name: partition_obj_manufacturing_patches(mesh) for name, mesh in partition_meshes.items()}


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_complete_unique_connected_partition_with_exact_oriented_boundaries(name, partition_meshes, partitions):
    _assert_partition_integrity(partition_meshes[name], partitions[name])


def test_defaults_are_soft_granularity_not_a_required_patch_count(partition_meshes, partitions):
    assert asdict(PartitionParameters()) == {
        'target_patch_count': 200,
        'boundary_confidence': .8,
        'max_normal_deviation_deg': 55.,
        'max_total_abs_defect_deg': 25.,
        'planar_tolerance_mm': .1,
        'planar_angle_deg': 1.,
    }
    for name, mesh in partition_meshes.items():
        result = partitions[name]
        assert result['summary']['target_patch_count'] == 200
        for mode in ('structured', 'control'):
            assert 1 <= len(result[mode]['patches']) <= len(mesh.source_faces)
    # A requested count larger than the mesh cannot manufacture missing faces.
    assert len(partitions['grid']['structured']['patches']) < 200


@pytest.mark.parametrize('barrier', ['object_boundary', 'nonmanifold', 'winding_conflict'])
@pytest.mark.parametrize('manual', [False, True], ids=['topology-role', 'manual-role-precedence'])
def test_topology_barriers_separate_every_incident_face(barrier, manual):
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
    seams = [(0, 1)] if manual else []
    result = partition_obj_manufacturing_patches(mesh, LOOSE, seam_edges=seams)
    _assert_partition_integrity(mesh, result, seams)
    for mode in ('structured', 'control'):
        edge = next(edge for edge in result[mode]['edges'] if edge['vertex_ids'] == [0, 1])
        assert edge['status'] == barrier and edge['role'] == ('manual_seam' if manual else 'topology_barrier')
        assert len(edge['patch_ids']) == len(faces)


def test_nonmanifold_barrier_cannot_be_bypassed_via_other_planar_faces():
    vertices, faces = _grid(3)
    key = (5, 6)
    vertices.append([1.5, 1, 1])
    faces.append([5, 6, len(vertices) - 1])
    mesh = parse_obj(_obj_text(vertices, faces))
    uses, _, _, statuses, adjacency, _ = _mesh_topology(mesh)
    assert statuses[key] == 'nonmanifold'
    a, b = [entry[0] for entry in uses[key]][:2]
    assert b in _reachable(a, adjacency, set(range(len(faces) - 1))), 'fixture must offer a genuine alternate route'
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        assert result[mode]['face_patch_ids'][a] != result[mode]['face_patch_ids'][b]


def test_winding_barrier_cannot_be_bypassed_through_an_overlapping_planar_strip():
    # Equal +Z normals prevent the normal budget from masking a barrier bypass.
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [3.5, 3, 0], [2, 2, 0]]
    faces = [[0, 1, 3], [0, 3, 2], [2, 3, 5], [2, 5, 4], [4, 5, 0], [4, 0, 1]]
    mesh = parse_obj(_obj_text(vertices, faces))
    assert np.asarray(mesh.normals) == pytest.approx(np.tile([0, 0, 1], (len(faces), 1)))
    uses, _, _, statuses, adjacency, _ = _mesh_topology(mesh)
    assert statuses[0, 1] == 'winding_conflict'
    a, b = [entry[0] for entry in uses[0, 1]]
    assert b in _reachable(a, adjacency, set(range(len(faces))))
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        assert result[mode]['face_patch_ids'][a] != result[mode]['face_patch_ids'][b]


@pytest.mark.parametrize('seam', [(6, 7), (6, 12)], ids=['axis-structure-edge', 'weak-triangle-diagonal'])
def test_manual_seams_win_in_both_candidates_even_with_an_alternate_route(seam):
    mesh = parse_obj(_obj_text(*_grid(4)))
    uses, _, _, statuses, adjacency, _ = _mesh_topology(mesh)
    assert statuses[seam] == 'manifold'
    a, b = [entry[0] for entry in uses[seam]]
    adjacency[a].remove(b)
    adjacency[b].remove(a)
    assert b in _reachable(a, adjacency, set(range(len(mesh.faces))))
    baseline = partition_obj_manufacturing_patches(mesh, LOOSE)
    assert baseline['control']['face_patch_ids'][a] == baseline['control']['face_patch_ids'][b]
    seams = [list(seam), list(reversed(seam)), list(seam)]
    before = deepcopy(seams)
    result = partition_obj_manufacturing_patches(mesh, LOOSE, seam_edges=seams)
    assert seams == before
    _assert_partition_integrity(mesh, result, seams)
    for mode in ('structured', 'control'):
        edge = next(edge for edge in result[mode]['edges'] if edge['vertex_ids'] == list(seam))
        assert edge['role'] == 'manual_seam' and edge['is_partition_boundary']
        assert len(edge['patch_ids']) == 2
        assert result[mode]['summary']['manual_seam_edge_count'] == 1


def test_manual_label_takes_precedence_over_a_high_confidence_structure_boundary():
    mesh = parse_obj(_obj_text(*_grid(6)))
    parameters = PartitionParameters(target_patch_count=1)
    baseline = partition_obj_manufacturing_patches(mesh, parameters)
    chosen = next(edge for edge in baseline['structured']['edges'] if edge['role'] == 'structural_boundary' and len(edge['face_ids']) == 2)
    seam = chosen['vertex_ids']
    result = partition_obj_manufacturing_patches(mesh, parameters, seam_edges=[seam])
    _assert_partition_integrity(mesh, result, [seam])
    assert all(next(edge for edge in result[mode]['edges'] if edge['vertex_ids'] == seam)['role'] == 'manual_seam' for mode in ('structured', 'control'))


def test_duplicate_coordinates_are_not_welded_or_used_as_region_identity():
    left, faces = _grid(3)
    right = [[x + 3, y, z] for x, y, z in left]
    count, left_face_count = len(left), len(faces)
    mesh = parse_obj(_obj_text(left + right, faces + [[v + count for v in face] for face in faces]))
    assert mesh.vertices[3] == mesh.vertices[count]
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        for patch in result[mode]['patches']:
            assert all(fid < left_face_count for fid in patch['face_ids']) or all(fid >= left_face_count for fid in patch['face_ids'])


def test_bow_tie_vertex_never_joins_disconnected_surface_fans():
    vertices, faces, left, right = _bow_tie()
    mesh = parse_obj(_obj_text(vertices, faces))
    assert left & right == {3}
    fans = _mesh_topology(mesh)[5]
    assert len({fan for (vertex, _), fan in fans.items() if vertex == 3}) == 2
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        for patch in result[mode]['patches']:
            used = {vertex for fid in patch['face_ids'] for vertex in mesh.faces[fid]}
            assert used <= left or used <= right
            assert len({fans[3, fid] for fid in patch['face_ids'] if 3 in mesh.faces[fid]}) <= 1


def test_planar_annulus_preserves_inner_and_outer_boundary_loops():
    vertices = [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0],
                [-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]]
    faces = [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    mesh = parse_obj(_obj_text(vertices, faces))
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        assert len(result[mode]['patches']) == 1
        patch = result[mode]['patches'][0]
        assert patch['kind'] == 'planar'
        assert sorted(loop['planar_role'] for loop in patch['boundary_loops']) == ['hole', 'outer']
        assert {frozenset(loop['vertex_ids'][:-1]) for loop in patch['boundary_loops']} == {frozenset(range(4)), frozenset(range(4, 8))}
        diagnostics = patch['diagnostics']
        assert diagnostics['planar_hole_count'] == 1
        assert diagnostics['euler_characteristic'] == 0 and diagnostics['genus_estimate'] == 0
        assert diagnostics['requires_opening_check'] is True
        assert diagnostics['area_mm2'] == pytest.approx(12 * (250 / 4) ** 2)
        assert diagnostics['perimeter_mm'] == pytest.approx(24 * 250 / 4)
        assert sum(loop['length_mm'] for loop in patch['boundary_loops']) == pytest.approx(diagnostics['perimeter_mm'])


def test_concave_planar_ngon_keeps_its_reflex_corner_and_zero_closed_fan_defect():
    vertices = [[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0], [2, 2, 0]]
    faces = [[0, 1, 2, 3, 4, 5], [2, 6, 4, 3]]
    mesh = parse_obj(_obj_text(vertices, faces))
    assert mesh.faces == faces and mesh.source_faces == faces
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        assert len(result[mode]['patches']) == 1
        patch = result[mode]['patches'][0]
        assert patch['source_face_ids'] == [0, 1] and patch['kind'] == 'planar'
        assert patch['diagnostics']['interior_vertex_count'] == 1
        assert patch['diagnostics']['total_abs_angle_defect_deg'] == pytest.approx(0, abs=1e-8)
        assert patch['diagnostics']['context_abs_angle_defect_deg'] == pytest.approx(0, abs=1e-8)


def test_small_cylinder_has_genuinely_curved_multi_face_candidates_not_unfold_guarantees():
    mesh = parse_obj(_obj_text(*_cylinder(segments=16, steps=2)))
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        curved = [patch for patch in result[mode]['patches'] if patch['kind'] == 'curved' and len(patch['face_ids']) >= 4]
        assert curved, 'this cylinder sample should allow a multi-normal curved region'
        assert any(patch['diagnostics']['max_normal_deviation_deg'] > 1 for patch in curved)
        assert all(patch['diagnostics']['unfold_validation'] == 'not_run' for patch in curved)
    assert any(patch['guide_edge_ids'] for patch in result['structured']['patches']), 'the guide-edge oracle must exercise actual internal guides'
    assert 'not islands' in result['unfold_semantics'].lower()


def _folded_strip():
    vertices, x, z = [], 0., 0.
    for i in range(5):
        vertices.extend(([x, 0., z], [x, 1., z]))
        if i < 4:
            x += math.cos(i * math.pi / 3)
            z += math.sin(i * math.pi / 3)
    return vertices, [[2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1] for i in range(4)]


@pytest.mark.parametrize('shape', ['folded_strip', 'cylinder'])
@pytest.mark.parametrize('transform', [None, 'rotation', 'tiny_scale', 'large_scale', 'similarity'])
def test_large_normal_turn_uses_rigid_unfolding_evidence_not_a_larger_budget(shape, transform, monkeypatch):
    vertices, faces = _folded_strip() if shape == 'folded_strip' else _cylinder(triangulated=False, segments=8, steps=1)
    mesh = parse_obj(_obj_text(vertices, faces))
    if transform:
        mesh = _transformed_mesh(mesh, transform)
    before = deepcopy(asdict(mesh))
    monkeypatch.setattr(manufacturing, 'build_obj_structure_network', lambda _: {'field': [], 'chains': [], 'summary': {}})
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        assert len(result[mode]['patches']) == 1
        patch = result[mode]['patches'][0]
        assert patch['kind'] == 'curved'
        assert patch['diagnostics']['max_normal_deviation_deg'] > 55
        assert patch['diagnostics']['normal_budget_evidence'] == 'rigid_region_unfold'
        assert 'atomic_source_face_exceeds_normal_budget' not in patch['diagnostics']['topology_warnings']
        assert patch['diagnostics']['unfold_validation'] == 'not_run'
    assert result['parameters']['max_normal_deviation_deg'] == 55
    assert asdict(mesh) == before


@pytest.mark.parametrize('transform', [None, 'rotation', 'tiny_scale', 'large_scale', 'similarity'])
def test_shallow_source_nonplanarity_uses_bounded_pairwise_lengths_before_region_unfold(transform, monkeypatch):
    vertices, faces = _folded_strip()
    vertices[3][2] += 1e-6
    mesh = parse_obj(_obj_text(vertices, faces))
    if transform:
        mesh = _transformed_mesh(mesh, transform)
    before = deepcopy(asdict(mesh))
    engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, LOOSE, 250, ())
    for fid, indices in enumerate(mesh.faces):
        flat = engine.flat_face(fid)
        assert flat is not None, 'sub-serialization projection error must reach the rigid unfolding check'
        original = engine.points[indices]
        projected = np.asarray(flat)
        errors = np.abs(np.linalg.norm(original[:, None] - original[None, :], axis=2)
                        - np.linalg.norm(projected[:, None] - projected[None, :], axis=2))
        assert float(errors.max()) * engine.to_mm < .005 / 1.48
    assert engine.can_unfold_region(frozenset(range(len(mesh.faces))), False)
    assert any(not engine.numerically_planar_source(source) for source in set(mesh.sources))
    monkeypatch.setattr(manufacturing, 'build_obj_structure_network', lambda _: {'field': [], 'chains': [], 'summary': {}})
    result = partition_obj_manufacturing_patches(mesh, LOOSE)
    for mode in ('structured', 'control'):
        assert len(result[mode]['patches']) == 1
        assert result[mode]['patches'][0]['diagnostics']['normal_budget_evidence'] == 'rigid_region_unfold'
        assert result[mode]['patches'][0]['diagnostics']['unfold_validation'] == 'not_run'
        assert result[mode]['summary']['bounded_extension_merge_count'] > 0
    assert result['parameters']['max_normal_deviation_deg'] == 55
    assert asdict(mesh) == before


@pytest.mark.parametrize('transform', [None, 'rotation', 'tiny_scale', 'large_scale', 'similarity'])
def test_bounded_extensions_do_not_reassign_a_numerically_planar_core(transform):
    fixture = json.loads((FIXTURE_DIR.parent / 'robot-competing-region.json').read_text(encoding='utf-8'))
    mesh = ObjMesh(**fixture['mesh'])
    if transform:
        mesh = _transformed_mesh(mesh, transform)
    before = deepcopy(asdict(mesh))
    for structured in (True, False):
        engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, LOOSE, fixture['model_span_mm'], ())
        # Preserve the surrounding model's area cost when testing this small crop.
        engine.target_area = fixture['target_area_mm2'] / engine.to_mm ** 2
        core = frozenset(fixture['precise_core_face_ids'])
        assert engine.can_unfold_region(core, structured)
        result = engine.partition(structured)
        assert len({result['face_patch_ids'][fid] for fid in core}) == 1
    assert asdict(mesh) == before


def test_large_normal_turn_does_not_exempt_a_region_with_real_internal_overlap(monkeypatch):
    vertices = [[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0],
                [1, 3, 0], [0, 3, 0], [1, 0, 2], [1, 2, 2]]
    mesh = parse_obj(_obj_text(vertices, [[0, 1, 2, 3, 4, 5], [4, 3, 6, 7]]))
    monkeypatch.setattr(manufacturing, 'build_obj_structure_network', lambda _: {'field': [], 'chains': [], 'summary': {}})
    parameters = PartitionParameters(target_patch_count=1, boundary_confidence=1, max_normal_deviation_deg=30)
    result = partition_obj_manufacturing_patches(mesh, parameters)
    _assert_partition_integrity(mesh, result)
    assert all(len(result[mode]['patches']) == 2 for mode in ('structured', 'control'))
    engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, parameters, 250, ())
    assert not engine.can_unfold_region(frozenset(range(len(mesh.faces))), False)


def test_rigid_region_evidence_never_bypasses_a_seam_structure_or_topology_barrier():
    mesh = parse_obj(_obj_text(*_folded_strip()))
    seam = (4, 5)
    engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, LOOSE, 250, [seam])
    members = frozenset(range(len(mesh.faces)))
    assert not engine.can_unfold_region(members, False)
    engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, LOOSE, 250, ())
    assert engine.can_unfold_region(members, False)
    engine.hard_structure.add(engine.topology.edge_ids[seam])
    assert not engine.can_unfold_region(members, True)
    assert engine.can_unfold_region(members, False)
    mesh.metadata[2]['object_id'] = 99
    engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, LOOSE, 250, ())
    assert not engine.can_unfold_region(members, False)


def test_nonplanar_source_face_is_not_certified_by_flattening_its_working_triangles():
    mesh = parse_obj(_obj_text([[0, 0, 0], [1, 0, 0], [1, 1, .3], [0, 1, 0]], [[0, 1, 2, 3]]))
    engine = manufacturing._Partitioner(mesh, {'field': [], 'chains': []}, LOOSE, 250, ())
    assert len(mesh.faces) == 2
    assert not engine.can_unfold_region(frozenset(range(len(mesh.faces))), False)


def test_nonzero_intrinsic_curvature_is_not_a_developability_certificate():
    count = 8
    vertices = [[0, 0, .3]] + [[math.cos(2 * math.pi * i / count), math.sin(2 * math.pi * i / count), 0] for i in range(count)]
    faces = [[0, i + 1, (i + 1) % count + 1] for i in range(count)]
    mesh = parse_obj(_obj_text(vertices, faces))
    parameters = PartitionParameters(target_patch_count=1, boundary_confidence=1, max_total_abs_defect_deg=360)
    result = partition_obj_manufacturing_patches(mesh, parameters)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        curved = [patch for patch in result[mode]['patches'] if patch['kind'] == 'curved']
        assert curved and any(patch['diagnostics']['total_abs_angle_defect_deg'] > .1 for patch in curved)
        assert all(patch['diagnostics']['unfold_validation'] == 'not_run' for patch in curved)
        assert not any(patch.get(key) is True for patch in curved for key in ('developable', 'unfold_validated', 'manufacturing_approved'))


def test_two_adjacent_triangles_merge_despite_large_surrounding_vertex_curvature():
    # Large tetrahedron vertex defects must not become two-face intrinsic defects.
    vertices = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]
    faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
    mesh = parse_obj(_obj_text(vertices, faces))
    parameters = PartitionParameters(target_patch_count=1, boundary_confidence=1,
                                     max_total_abs_defect_deg=1)
    result = partition_obj_manufacturing_patches(mesh, parameters)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        pairs = [patch for patch in result[mode]['patches'] if len(patch['face_ids']) == 2]
        assert pairs, 'boundary context must not prohibit a two-triangle region'
        for patch in pairs:
            diagnostics = patch['diagnostics']
            assert diagnostics['interior_vertex_count'] == 0
            assert diagnostics['total_abs_angle_defect_deg'] == pytest.approx(0, abs=1e-8)
            assert diagnostics['context_abs_angle_defect_deg'] > 100
            assert diagnostics['unfold_validation'] == 'not_run'


def test_full_interior_cone_fan_still_obeys_the_intrinsic_curvature_hard_budget():
    count = 8
    vertices = [[0, 0, .3]] + [[math.cos(2 * math.pi * i / count), math.sin(2 * math.pi * i / count), 0] for i in range(count)]
    faces = [[0, i + 1, (i + 1) % count + 1] for i in range(count)]
    mesh = parse_obj(_obj_text(vertices, faces))
    low = partition_obj_manufacturing_patches(mesh, PartitionParameters(target_patch_count=1, boundary_confidence=1, max_total_abs_defect_deg=1))
    high = partition_obj_manufacturing_patches(mesh, PartitionParameters(target_patch_count=1, boundary_confidence=1, max_total_abs_defect_deg=360))
    _assert_partition_integrity(mesh, low)
    _assert_partition_integrity(mesh, high)
    assert len(high['control']['patches']) == 1
    complete = high['control']['patches'][0]['diagnostics']
    assert complete['interior_vertex_count'] == 1 and complete['total_abs_angle_defect_deg'] > 1
    assert len(low['control']['patches']) > 1
    for patch in low['control']['patches']:
        assert patch['diagnostics']['interior_vertex_count'] == 0
        assert patch['diagnostics']['total_abs_angle_defect_deg'] == pytest.approx(0, abs=1e-8)
    assert low['control']['summary']['remaining_merge_reasons'].get('angle_defect_budget', 0) > 0


def test_nonplanar_source_ngons_remain_atomic_and_inserted_diagonals_are_not_structure():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, .3], [0, 1, 0], [3, 0, 0], [4, 0, 0], [3, 1, 0]]
    mesh = parse_obj(_obj_text(vertices, [[0, 1, 2, 3], [4, 5, 6]]))
    assert len(mesh.source_faces) == 2 and len(mesh.faces) == 3
    parameters = PartitionParameters(target_patch_count=200, max_normal_deviation_deg=1)
    result = partition_obj_manufacturing_patches(mesh, parameters)
    _assert_partition_integrity(mesh, result)
    for mode in ('structured', 'control'):
        for source in range(len(mesh.source_faces)):
            work = {fid for fid, origin in enumerate(mesh.sources) if origin == source}
            assert len({result[mode]['face_patch_ids'][fid] for fid in work}) == 1
        inserted = [edge for edge in result[mode]['edges'] if edge['status'] == 'tessellation_diagonal']
        assert inserted and all(edge['role'] == 'tessellation' and not edge['is_partition_boundary'] for edge in inserted)
        atomic = next(patch for patch in result[mode]['patches'] if patch['source_face_ids'] == [0])
        assert len(atomic['face_ids']) == 2
        assert 'atomic_source_face_exceeds_normal_budget' in atomic['diagnostics']['topology_warnings']


def test_inserted_ngon_diagonal_cannot_be_requested_as_a_manual_seam():
    mesh = parse_obj(_obj_text([[0, 0, 0], [1, 0, 0], [1, 1, .2], [0, 1, 0]], [[0, 1, 2, 3]]))
    uses, _, original, statuses, _, _ = _mesh_topology(mesh)
    inserted = next(key for key in uses if statuses[key] == 'tessellation_diagonal')
    assert inserted not in original
    with pytest.raises(ValueError, match='original.*edge'):
        partition_obj_manufacturing_patches(mesh, seam_edges=[inserted])


@pytest.mark.parametrize('seams', [[(0, 8)], [(-1, 1)], [(0, 99)], [(0, 0)], [(0,)], [(0, 1, 2)], [(0., 1)], [(False, 1)], [('0', 1)]])
def test_manual_seams_reject_non_original_edges_and_non_vertex_index_pairs(seams):
    mesh = parse_obj(_obj_text(*_grid(2)))
    with pytest.raises((TypeError, ValueError)):
        partition_obj_manufacturing_patches(mesh, seam_edges=seams)


def test_p2_is_built_independently_and_control_ignores_field_and_structure(monkeypatch):
    mesh = parse_obj(_obj_text(*_grid(6)))
    real_builder = manufacturing.build_obj_structure_network
    network = real_builder(mesh)
    blank = deepcopy(network)
    blank['field'] = []
    blank['chains'] = []
    seen = []
    supplied = [network, blank]

    def build(actual_mesh):
        assert actual_mesh is mesh
        seen.append(actual_mesh)
        return deepcopy(supplied[len(seen) - 1])

    monkeypatch.setattr(manufacturing, 'build_obj_structure_network', build)
    parameters = PartitionParameters(target_patch_count=1)
    first = partition_obj_manufacturing_patches(mesh, parameters, seam_edges=[(8, 16)])
    second = partition_obj_manufacturing_patches(mesh, parameters, seam_edges=[(8, 16)])
    assert len(seen) == 2, 'each P3 run must obtain its own P2 network'
    assert first['control'] == second['control'], 'P2 fields/structural constraints must not influence the control candidate'
    assert _membership(first['structured']) != _membership(second['structured']), 'the perturbation must actually affect structured partitioning'
    _assert_partition_integrity(mesh, first, [(8, 16)])
    _assert_partition_integrity(mesh, second, [(8, 16)])


@pytest.mark.parametrize('name', ['grid', 'cylinder', 'qem_v1'])
def test_repeatable_no_file_io_no_reference_evaluation_and_no_input_mutation(name, partition_meshes, partitions, monkeypatch):
    mesh = partition_meshes[name]
    before = deepcopy(asdict(mesh))
    parameters = PartitionParameters()
    parameter_values = asdict(parameters)

    def forbidden(*args, **kwargs):
        pytest.fail(f'P3 must use only the supplied mesh/parameters, never reference evaluation or file IO: {args!r}')

    with monkeypatch.context() as patch:
        for module in (builtins, io, os):
            patch.setattr(module, 'open', forbidden)
        for method in ('open', 'read_text', 'read_bytes'):
            patch.setattr(Path, method, forbidden)
        patch.setattr(obj_structure, 'compare_structure_references', forbidden)
        patch.setattr(obj_structure_network, 'compare_structure_references', forbidden)
        patch.setattr(obj_structure_network, 'compare_network_references', forbidden)
        result = partition_obj_manufacturing_patches(mesh, parameters)
    assert result == partitions[name]
    assert asdict(mesh) == before and asdict(parameters) == parameter_values
    # Mutating returned nested containers must not mutate the input OBJ model.
    result['structured']['edges'][0]['vertex_ids'][0] = -999
    result['structured']['edges'][0]['halfedges'][0][0] = -999
    result['structured']['patches'][0]['face_ids'][0] = -999
    result['control']['patches'][0]['source_face_ids'][0] = -999
    assert asdict(mesh) == before


def test_uv_materials_source_uvs_and_nested_metadata_are_untouched():
    mesh = parse_obj('''v 0 0 0
v 1 0 0
v 1 1 .2
v 0 1 0
vt 0 0
vt 1 0
vt 1 1
vt 0 1
o shell
g panel exterior
s 2
usemtl paper
f 1/1 2/2 3/3 4/4
''')
    before = deepcopy(asdict(mesh))
    assert mesh.source_uvs[0] == [[0, 0], [1, 0], [1, 1], [0, 1]]
    assert mesh.face_uvs and all(mesh.face_uvs)
    result = partition_obj_manufacturing_patches(mesh)
    _assert_partition_integrity(mesh, result)
    assert asdict(mesh) == before
    result['structured']['patches'][0]['object_ids'].append(-999)
    result['control']['patches'][0]['boundary_loops'][0]['vertex_ids'][0] = -999
    assert asdict(mesh) == before


def _transformed_mesh(mesh, kind):
    transformed = deepcopy(mesh)
    transformed.vertices = _transform(mesh.vertices, kind).tolist()
    points = np.asarray(transformed.vertices)
    transformed.span = float(np.ptp(points, axis=0).max())
    transformed.normals = []
    for face in transformed.faces:
        local = (points[face] - points[face[0]]) / transformed.span
        normal = np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)
        transformed.normals.append((normal / np.linalg.norm(normal)).tolist())
    return transformed


TRANSFORMS = [('grid', kind) for kind in ('rotation', 'translation', 'tiny_scale', 'large_scale', 'similarity')] + [
    ('cylinder', 'rotation'), ('cylinder', 'similarity'),
    ('qem_v1', 'rotation'), ('qem_v1', 'similarity'),
]


@pytest.fixture(scope='module', params=TRANSFORMS, ids=lambda value: '-'.join(value))
def transformed_partition(request, partition_meshes):
    name, kind = request.param
    original = partition_meshes[name]
    mesh = _transformed_mesh(original, kind)
    u, v = original.faces[0][:2]
    uniform_scale = float(np.linalg.norm(np.subtract(mesh.vertices[v], mesh.vertices[u])) / np.linalg.norm(np.subtract(original.vertices[v], original.vertices[u])))
    preserved_span_mm = 250. * mesh.span / (original.span * uniform_scale)
    fixed_size_length_ratio = uniform_scale * original.span / mesh.span
    real_builder = manufacturing.build_obj_structure_network
    cached_network = []

    def capture_network(actual_mesh):
        assert actual_mesh is mesh
        network = real_builder(actual_mesh)
        cached_network.append(deepcopy(network))
        return network

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(manufacturing, 'build_obj_structure_network', capture_network)
        fixed_aabb = partition_obj_manufacturing_patches(mesh, model_span_mm=250.)
        assert len(cached_network) == 1
        # Reuse unit-independent P2 here; independent rebuilding is tested separately.
        patch.setattr(manufacturing, 'build_obj_structure_network', lambda actual_mesh: deepcopy(cached_network[0]))
        preserved_size = partition_obj_manufacturing_patches(mesh, model_span_mm=preserved_span_mm)
    return name, kind, mesh, fixed_aabb, preserved_size, fixed_size_length_ratio


def test_fixed_250mm_aabb_similarity_transforms_preserve_original_index_membership(transformed_partition, partitions):
    name, kind, mesh, actual, _, _ = transformed_partition
    _assert_partition_integrity(mesh, actual)
    for mode in ('structured', 'control'):
        expected = partitions[name][mode]
        assert _membership(actual[mode]) == _membership(expected), (name, kind, mode)
        assert actual[mode]['face_patch_ids'] == expected['face_patch_ids'], (name, kind, mode)
        assert [(edge['vertex_ids'], edge['status'], edge['role'], edge['patch_ids']) for edge in actual[mode]['edges']] == [
            (edge['vertex_ids'], edge['status'], edge['role'], edge['patch_ids']) for edge in expected['edges']
        ], (name, kind, mode)


def _assert_diagnostic_scaling(expected, actual, length_ratio, context):
    powers = {'area_mm2': 2, 'field_support_area_mm2': 2, 'perimeter_mm': 1, 'planarity_max_distance_mm': 1}
    for mode in ('structured', 'control'):
        before = {tuple(patch['face_ids']): patch for patch in expected[mode]['patches']}
        after = {tuple(patch['face_ids']): patch for patch in actual[mode]['patches']}
        assert before.keys() == after.keys(), (*context, mode, 'membership changed')
        for faces, patch in after.items():
            original = before[faces]
            for key, value in original['diagnostics'].items():
                measured = patch['diagnostics'][key]
                if isinstance(value, float):
                    scaled = value * length_ratio ** powers.get(key, 0)
                    assert measured == pytest.approx(scaled, rel=2e-5, abs=3e-6), (*context, mode, faces, key)
                else:
                    assert measured == value, (*context, mode, faces, key)
            assert sorted(loop['length_mm'] for loop in patch['boundary_loops']) == pytest.approx(
                sorted(loop['length_mm'] * length_ratio for loop in original['boundary_loops']), rel=2e-5, abs=3e-6
            ), (*context, mode, faces, 'loop physical lengths')


def test_fixed_250mm_aabb_resizing_scales_physical_diagnostics_by_the_actual_length_ratio(transformed_partition, partitions):
    name, kind, _, fixed_aabb, _, length_ratio = transformed_partition
    # Resetting the rotated AABB to 250mm also resizes the model.
    _assert_diagnostic_scaling(partitions[name], fixed_aabb, length_ratio, (name, kind, 'fixed-AABB-resizing'))


def test_preserved_physical_size_similarity_transforms_leave_diagnostics_invariant(transformed_partition, partitions):
    name, kind, mesh, _, preserved_size, _ = transformed_partition
    _assert_partition_integrity(mesh, preserved_size)
    _assert_diagnostic_scaling(partitions[name], preserved_size, 1., (name, kind, 'physical-size-preserved'))
    for mode in ('structured', 'control'):
        before = {tuple(patch['face_ids']): patch['kind'] for patch in partitions[name][mode]['patches']}
        assert {tuple(patch['face_ids']): patch['kind'] for patch in preserved_size[mode]['patches']} == before


INVALID_PARAMETERS = [
    {'target_patch_count': 0}, {'target_patch_count': -1}, {'target_patch_count': 1.5},
    {'target_patch_count': True}, {'target_patch_count': False}, {'target_patch_count': '200'},
    {'target_patch_count': None}, {'target_patch_count': math.nan}, {'target_patch_count': math.inf},
    {'boundary_confidence': 0}, {'boundary_confidence': -.1}, {'boundary_confidence': 1.01},
    {'max_normal_deviation_deg': 0}, {'max_normal_deviation_deg': -1}, {'max_normal_deviation_deg': 90},
    {'max_total_abs_defect_deg': 0}, {'max_total_abs_defect_deg': -1}, {'max_total_abs_defect_deg': 360.1},
    {'planar_tolerance_mm': 0}, {'planar_tolerance_mm': -.1},
    {'planar_angle_deg': 0}, {'planar_angle_deg': -1}, {'planar_angle_deg': 90},
] + [
    {name: value}
    for name in ('boundary_confidence', 'max_normal_deviation_deg', 'max_total_abs_defect_deg', 'planar_tolerance_mm', 'planar_angle_deg')
    for value in (math.nan, math.inf, -math.inf, None, 'invalid', [], 1j)
]


@pytest.mark.parametrize('changes', INVALID_PARAMETERS, ids=lambda values: repr(values))
def test_invalid_parameter_types_ranges_and_nonfinite_values_are_rejected(changes):
    mesh = parse_obj(_obj_text(*_grid(1)))
    with pytest.raises((ValueError, TypeError)):
        partition_obj_manufacturing_patches(mesh, PartitionParameters(**changes))


@pytest.mark.parametrize('span', [0, -1, math.nan, math.inf, -math.inf, None, '250', [], 1j])
def test_model_span_must_be_a_positive_finite_real_number(span):
    mesh = parse_obj(_obj_text(*_grid(1)))
    with pytest.raises((ValueError, TypeError)):
        partition_obj_manufacturing_patches(mesh, model_span_mm=span)


def test_valid_parameter_endpoints_produce_finite_complete_partitions():
    mesh = parse_obj(_obj_text(*_grid(2)))
    parameters = PartitionParameters(target_patch_count=1, boundary_confidence=1,
                                     max_normal_deviation_deg=89.9, max_total_abs_defect_deg=360,
                                     planar_tolerance_mm=1e-9, planar_angle_deg=89.9)
    result = partition_obj_manufacturing_patches(mesh, parameters, model_span_mm=1e-6)
    _assert_partition_integrity(mesh, result)
    assert result['parameters'] == asdict(parameters)
