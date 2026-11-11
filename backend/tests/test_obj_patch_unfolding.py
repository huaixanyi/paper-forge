import copy
import json
import math
import subprocess
from hashlib import sha256
from itertools import combinations
from pathlib import Path

import numpy as np
import pytest
import trimesh

from app import service
from unfolder import geom as g
from unfolder.obj_patches import recognize_obj_manufacturing_patches, triangulate_polygon
from unfolder.part_unfolder import unfold_segmented_parts
from unfolder.unfold import KIND_CUT, KIND_FOLD, unfold


def obj_text(vertices, faces):
    return '\n'.join([*('v ' + ' '.join(map(str, point)) for point in vertices),
                      *('f ' + ' '.join(str(vertex + 1) for vertex in face) for face in faces)])


def group(faces, kind='curved', pid=1):
    return {'id': pid, 'kind': kind, 'face_ids': list(range(len(faces)))}


def cylinder(sections=12):
    vertices = [[math.cos(i * math.tau / sections), math.sin(i * math.tau / sections), z]
                for z in (0, 2) for i in range(sections)]
    faces = [[i, (i + 1) % sections, (i + 1) % sections + sections, i + sections]
             for i in range(sections)]
    return vertices, faces


def plane_fan():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]]
    return vertices, [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]]


def assert_lengths(res):
    for island in res.islands:
        for fid, points in island.faces.items():
            face = res.faces[fid]
            for corner, vertex in enumerate(face.loop):
                other = (corner + 1) % len(face.loop)
                expected = math.dist(res.verts[vertex], res.verts[face.loop[other]])
                assert math.dist(points[corner], points[other]) == pytest.approx(expected, rel=1e-10, abs=1e-10)


def triangle_intersection_area(a, b):
    polygon = list(a)
    sign = 1 if g.polygon_area(b) > 0 else -1
    for i, start in enumerate(b):
        end = b[(i + 1) % len(b)]
        clipped = []
        for j, point in enumerate(polygon):
            previous = polygon[j - 1]
            now = sign * g._orient(start, end, point)
            before = sign * g._orient(start, end, previous)
            if (now >= 0) != (before >= 0):
                fraction = before / (before - now)
                clipped.append(tuple(previous[k] + fraction * (point[k] - previous[k]) for k in range(2)))
            if now >= 0:
                clipped.append(point)
        polygon = clipped
        if not polygon:
            return 0
    return abs(g.polygon_area(polygon))


def assert_nonoverlap(res):
    for island in res.islands:
        for a, b in combinations(island.faces.values(), 2):
            for ta in triangulate_polygon(a):
                for tb in triangulate_polygon(b):
                    assert triangle_intersection_area([a[k] for k in ta], [b[k] for k in tb]) < 1e-9


@pytest.mark.parametrize('scale', [1e-6, 1, 1e6])
@pytest.mark.parametrize('reverse', [False, True])
@pytest.mark.parametrize('a,b,expected', [
    ([(0, 0), (2, 0), (2, 2), (0, 2)], [(1.5, 0), (3.5, 0), (3.5, 2), (1.5, 2)], True),
    ([(0, 0), (2, 0), (2, 2), (0, 2)], [(2, 0), (4, 0), (4, 2), (2, 2)], False),
    ([(0, 0), (2, 0), (2, 2), (0, 2)], [(2, 2), (4, 2), (4, 4), (2, 4)], False),
    ([(0, 0), (2, 0), (2, 2), (0, 2)], [(0, 0), (2, 0), (2, 2), (0, 2)], True),
    ([(0, 0), (4, 0), (4, 4), (3, 4), (3, 1), (1, 1), (1, 4), (0, 4)],
     [(1.25, 2), (2.75, 2), (2.75, 3), (1.25, 3)], False),
    ([(0, 0), (4, 0), (4, 4), (3, 4), (3, 1), (1, 1), (1, 4), (0, 4)],
     [(1, 1), (3, 1), (3, 3), (1, 3)], False),
    ([(0, 0), (4, 0), (4, 4), (3, 4), (3, 1), (1, 1), (1, 4), (0, 4)],
     [(.5, 2), (3.5, 2), (3.5, 3), (.5, 3)], True),
])
def test_positive_area_overlap_handles_collinear_edges_and_concave_notches(a, b, expected, reverse, scale):
    a = [(x * scale, y * scale) for x, y in a]
    b = [(x * scale, y * scale) for x, y in b]
    if reverse:
        a = list(reversed(a))
    eps = 1e-12 * scale * scale
    assert g.polygons_overlap(a, b, eps) is expected
    assert g.polygons_overlap(b, a, eps) is expected


@pytest.mark.parametrize('split_groups', [False, True])
def test_planar_fan_cycles_survive_even_across_nominal_patch_boundaries(split_groups):
    vertices, faces = plane_fan()
    patches = [{'id': i + 1, 'kind': 'planar', 'face_ids': [i]} for i in range(len(faces))] if split_groups else [group(faces, 'planar')]
    res = unfold(vertices, faces, face_groups=patches)
    assert len(res.islands) == 1
    assert not any(edge.kind == KIND_CUT for edge in res.edges.values())
    assert res.glue_count == 0
    assert res.validated_planar_faces == set(range(len(faces)))
    assert_lengths(res)
    assert_nonoverlap(res)


def test_planar_annulus_keeps_hole_without_a_radial_cut():
    vertices = [[x, y, 0] for x, y in ((-2, -2), (2, -2), (2, 2), (-2, 2), (-1, -1), (1, -1), (1, 1), (-1, 1))]
    faces = [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    res = unfold(vertices, faces, face_groups=[group(faces, 'planar')])
    assert len(res.islands) == 1
    assert res.glue_count == 0
    assert sum(abs(g.polygon_area(points)) for points in res.islands[0].faces.values()) == pytest.approx(12)
    assert_nonoverlap(res)


@pytest.mark.parametrize('claimed_kind', ['curved', 'planar'])
def test_cylinder_is_rigidly_unrolled_with_explicit_cycle_opening(claimed_kind):
    vertices, faces = cylinder()
    patch = group(faces, claimed_kind)
    before = copy.deepcopy((vertices, faces, patch))
    res = unfold(vertices, faces, face_groups=[patch])
    assert len(res.islands) == 1
    assert not res.validated_planar_faces
    cuts = [edge for edge in res.edges.values() if edge.kind == KIND_CUT]
    assert len(cuts) == 1
    assert cuts[0].cut_reason == 'cycle_opening'
    assert_lengths(res)
    assert_nonoverlap(res)
    assert (vertices, faces, patch) == before


@pytest.mark.parametrize('shape', ['sphere', 'cone'])
def test_closed_curved_patch_is_not_locked_or_projected(shape):
    mesh = trimesh.creation.icosphere(subdivisions=1) if shape == 'sphere' else trimesh.creation.cone(radius=1, height=2, sections=16)
    vertices, faces = mesh.vertices.tolist(), mesh.faces.tolist()
    res = unfold(vertices, faces, face_groups=[group(faces)])
    assert not res.validated_planar_faces
    assert any(edge.kind == KIND_CUT for edge in res.edges.values())
    assert all(edge.cut_reason is not None for edge in res.edges.values() if edge.kind == KIND_CUT)
    assert_lengths(res)
    assert_nonoverlap(res)


def test_wrong_planar_label_is_revalidated_not_flattened():
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
    faces = [[0, 1, 2], [1, 0, 3]]
    patch = {**group(faces, 'planar'), 'normal': [0, 0, 1], 'origin': [0, 0, 0]}
    res = unfold(vertices, faces, face_groups=[patch])
    assert not res.validated_planar_faces
    assert_lengths(res)
    assert_nonoverlap(res)


def test_public_plane_projection_requires_physical_distance_tolerance():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, .001], [2, 0, .003]]
    faces = [[0, 1, 2], [2, 1, 3]]
    patch = group(faces, 'planar')
    strict = unfold(vertices, faces, face_groups=[patch], projection_tolerance=1e-6)
    permissive = unfold(vertices, faces, face_groups=[patch], projection_tolerance=.01)
    assert not strict.validated_planar_faces
    assert permissive.validated_planar_faces == {0, 1}
    assert_lengths(strict)


def test_overlapping_planar_fan_cannot_be_prelocked():
    angles = np.arange(9) * math.pi / 2
    vertices = [[0, 0, 0], *[[float(math.cos(a)), float(math.sin(a)), 0] for a in angles]]
    faces = [[0, i + 1, i + 2] for i in range(8)]
    res = unfold(vertices, faces, face_groups=[group(faces, 'planar')])
    assert not res.validated_planar_faces
    assert len(res.islands) >= 2
    assert any(edge.cut_reason == 'overlap' for edge in res.edges.values())
    assert_lengths(res)
    assert_nonoverlap(res)


@pytest.mark.parametrize('kind', ['planar', 'curved'])
def test_manual_seam_wins_over_same_patch_and_join_request(kind):
    vertices, faces = plane_fan()
    res = unfold(vertices, faces, seams=[(0, 1)], joins=[(0, 1)], face_groups=[group(faces, kind)])
    assert res.edges[(0, 1)].kind == KIND_CUT
    assert res.edges[(0, 1)].cut_reason == 'manual_seam'
    assert not res.validated_planar_faces
    assert_lengths(res)
    assert_nonoverlap(res)


def test_external_object_barrier_wins_over_patch_and_joins():
    vertices, faces = plane_fan()
    res = unfold(vertices, faces, barriers=[(0, 1)], joins=[(0, 1)], face_groups=[group(faces, 'planar')])
    assert res.edges[(0, 1)].kind == KIND_CUT
    assert res.edges[(0, 1)].cut_reason == 'topology_barrier'
    assert not res.validated_planar_faces


@pytest.mark.parametrize('faces', [[[0, 1, 2], [0, 1, 3]], [[0, 1, 2], [1, 0, 3], [0, 1, 4]]])
def test_winding_and_nonmanifold_barriers_cannot_be_prelocked(faces):
    vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 2, 0]]
    res = unfold(vertices, faces, face_groups=[group(faces, 'planar')])
    assert res.edges[(0, 1)].kind == KIND_CUT
    assert res.edges[(0, 1)].cut_reason == 'topology_barrier'
    assert not res.validated_planar_faces
    assert_lengths(res)


def test_bridge_preserves_patch_membership_and_reports_curved_cuts_without_hiding_folds():
    vertices, faces = cylinder()
    patches = [group(faces)]
    before = copy.deepcopy((vertices, faces, patches))
    report, _ = service._build_polyhedral_component_report(faces, 'cylinder.obj', 'test')
    output = unfold_segmented_parts(vertices, faces, report, obj_patches=patches, model_span_mm=250)
    diagnostic, = output['patch_unfold_diagnostics']
    assert diagnostic['patch_id'] == 1
    assert diagnostic['face_ids'] == list(range(len(faces)))
    assert diagnostic['kind'] == 'curved'
    assert diagnostic['planar_projection_validated'] is False
    assert diagnostic['island_refs'] == [{'part_index': 0, 'sub_index': 0}]
    cut, = diagnostic['additional_cuts']
    assert cut['reason'] == 'cycle_opening'
    assert len(cut['face_ids']) == 2
    assert not any(any(flags) for flags in output['face_fold_line_hidden'].values())
    assert any('mountain' in types or 'valley' in types for types in output['face_edge_types'].values())
    scale = 250 * 1.48 / 2
    for fid, face in enumerate(faces):
        coords = output['face_uvs'][str(fid)]
        for corner, vertex in enumerate(face):
            other = (corner + 1) % len(face)
            assert math.dist(coords[corner], coords[other]) == pytest.approx(math.dist(vertices[vertex], vertices[face[other]]) * scale, abs=.015)
        assert len(output['face_unfold_cut_reasons'][str(fid)]) == len(face)
    assert (vertices, faces, patches) == before


def test_manual_cut_and_cross_part_cut_are_in_patch_diagnostics():
    vertices, faces = plane_fan()
    patches = [group(faces, 'planar')]
    report = {'regions': [{'id': 0, 'source_face_ids': [0, 1]}, {'id': 1, 'source_face_ids': [2, 3]}]}
    output = unfold_segmented_parts(vertices, faces, report, obj_patches=patches, model_span_mm=250, seams=[(0, 1)])
    diagnostic, = output['patch_unfold_diagnostics']
    assert len(diagnostic['island_refs']) == 2
    cuts = {tuple(cut['vertex_ids']): cut['reason'] for cut in diagnostic['additional_cuts']}
    assert cuts == {(0, 1): 'manual_seam', (0, 3): 'part_boundary'}
    for fid, corner in ((0, 0), (3, 2)):
        assert output['face_unfold_cut_reasons'][str(fid)][corner] == 'manual_seam'


def test_production_recognition_keeps_attributes_and_experimental_status():
    text = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 4 4\nvt 5 5\nvt 4 5\no shell\ng first\ns 2\nusemtl left\nf 1/1 2/2 3/3\nusemtl right\nf 1/4 3/5 4/6'
    data = recognize_obj_manufacturing_patches(text)
    assert data['faces'] == [[0, 1, 2], [0, 2, 3]]
    assert data['obj_source_faces'] == data['faces']
    assert data['obj_face_sources'] == [0, 1]
    assert data['face_materials'] == ['left', 'right']
    assert data['face_tex_uvs'] == [[[0, 0], [1, 0], [1, 1]], [[4, 4], [5, 5], [4, 5]]]
    assert data['obj_face_metadata'] == [{'object_id': 1, 'object_name': 'shell', 'groups': ['first'], 'smoothing_group': '2'}] * 2
    assert data['obj_patch_report']['method'] == 'obj_structure_manufacturing'
    assert data['obj_manufacturing']['status'] == 'experimental_pending_network_review'
    assert data['obj_manufacturing']['patches'] == data['obj_patches']
    assert 'control' not in data['obj_manufacturing']
    assert sorted(fid for patch in data['obj_patches'] for fid in patch['face_ids']) == [0, 1]


def test_service_payload_has_manifest_hash_reasons_and_patch_to_island_mapping(tmp_path, monkeypatch):
    vertices, faces = cylinder()
    text = obj_text(vertices, faces)
    path = tmp_path / 'cylinder.obj'
    path.write_text(text, encoding='utf-8')
    monkeypatch.setattr(service, 'ACTIVE_UPLOAD_DIR', tmp_path / 'active')
    monkeypatch.setattr(service, 'ACTIVE_META_FILE', tmp_path / 'active' / 'meta.json')
    output = service.segment_uploaded_file(path, 'cylinder.obj')
    assert output['report']['algorithm'] == 'obj_structure_manufacturing'
    assert output['obj_manufacturing']['model_sha256'] == sha256(path.read_bytes()).hexdigest()
    assert output['obj_manufacturing']['status'] == 'experimental_pending_network_review'
    assert len(output['face_unfold_cut_reasons']) == len(faces)
    assert output['vertices'] == vertices
    assert output['faces'] == faces
    diagnostics = output['unfolded']['patch_unfold_diagnostics']
    assert {d['patch_id'] for d in diagnostics} == {p['id'] for p in output['obj_patches']}
    for diagnostic in diagnostics:
        members = set(diagnostic['face_ids'])
        covered = set()
        for ref in diagnostic['island_refs']:
            part = output['unfolded']['parts'][ref['part_index']]
            island = next(island for island in part['sub_islands'] if island['sub_index'] == ref['sub_index'])
            covered.update(set(island['face_ids']) & members)
        assert covered == members


def test_service_does_not_convert_structure_partition_boundaries_to_seams():
    vertices, faces = plane_fan()
    data = recognize_obj_manufacturing_patches(obj_text(vertices, faces))
    internal = next(edge for edge in data['obj_manufacturing']['edges'] if len(edge['face_ids']) == 2)
    internal['role'] = 'structural_boundary'
    report, skeleton = service._build_polyhedral_component_report(faces, 'plane.obj', 'test')
    output = service._format_segmentation_payload('plane.obj', None, report, skeleton, custom_vertices=vertices,
                                                 custom_faces=faces, custom_normals=data['normals'], obj_data=data)
    assert output['unfolded']['parts'][0]['sub_island_count'] == 1
    assert not any(reason is not None and reason != 'boundary' for reasons in output['face_unfold_cut_reasons'] for reason in reasons)
    assert output['unfolded']['parts'][0]['flaps'] == []


@pytest.mark.parametrize('role,reason', [('manual_seam', 'manual_seam'), ('topology_barrier', 'topology_barrier')])
def test_service_passes_real_seams_and_topology_barriers(role, reason):
    vertices, faces = plane_fan()
    data = recognize_obj_manufacturing_patches(obj_text(vertices, faces))
    edge = next(edge for edge in data['obj_manufacturing']['edges'] if edge['vertex_ids'] == [0, 1])
    edge['role'] = role
    report, skeleton = service._build_polyhedral_component_report(faces, 'plane.obj', 'test')
    output = service._format_segmentation_payload('plane.obj', None, report, skeleton, custom_vertices=vertices,
                                                 custom_faces=faces, custom_normals=data['normals'], obj_data=data)
    assert output['face_unfold_cut_reasons'][0][0] == reason
    assert output['face_unfold_cut_reasons'][3][2] == reason
    assert output['unfolded']['face_edge_types']['0'][0] == 'cut'


def test_qem_first_unfold_preserves_geometry_and_candidate_metadata():
    data = recognize_obj_manufacturing_patches(Path(__file__).parent / 'fixtures' / 'qem_v1' / 'original.obj')
    before = copy.deepcopy(data)
    source = data['vertices']
    span = max(max(point[k] for point in source) - min(point[k] for point in source) for k in range(3))
    origin = source[0]
    vertices = [tuple((point[k] - origin[k]) / span for k in range(3)) for point in source]
    barriers = [edge['vertex_ids'] for edge in data['obj_manufacturing']['edges']
                if edge['role'] == 'topology_barrier' and edge['status'] != 'boundary']
    res = unfold(vertices, data['faces'], face_groups=data['obj_patches'], barriers=barriers,
                 projection_tolerance=.1 / 250)
    assert sorted(fid for island in res.islands for fid in island.faces) == list(range(len(data['faces'])))
    for island in res.islands:
        for fid, points in island.faces.items():
            face = res.faces[fid]
            tolerance = .1 / 250 if fid in res.validated_planar_faces else 1e-10
            for corner, vertex in enumerate(face.loop):
                other = (corner + 1) % len(face.loop)
                assert abs(math.dist(points[corner], points[other]) - math.dist(vertices[vertex], vertices[face.loop[other]])) <= tolerance
    assert_nonoverlap(res)
    assert data == before
    assert data['obj_manufacturing']['status'] == 'experimental_pending_network_review'
    root = Path(__file__).resolve().parents[2]
    model_hash = sha256((Path(__file__).parent / 'fixtures' / 'qem_v1' / 'original.obj').read_bytes()).hexdigest()
    data['obj_manufacturing']['model_sha256'] = model_hash
    report, skeleton = service._build_polyhedral_component_report(
        data['faces'], 'qem-v1.obj', model_hash, 'obj_structure_manufacturing',
        object_ids=[meta['object_id'] for meta in data['obj_face_metadata']],
    )
    payload = service._format_segmentation_payload(
        'qem-v1.obj', None, report, skeleton,
        face_tex_uvs=data['face_tex_uvs'], face_materials=data['face_materials'],
        custom_vertices=data['vertices'], custom_faces=data['faces'], custom_normals=data['normals'], obj_data=data,
    )
    completed = subprocess.run(
        ['rtk', 'proxy', 'node', str(root / 'src' / 'utils' / 'objStructureBaseline.cjs')],
        input=json.dumps(payload), cwd=root, capture_output=True, text=True,
        encoding='utf-8', errors='replace', timeout=240,
    )
    assert completed.returncode == 0, completed.stderr
    frontend = json.loads(completed.stdout)
    for stage_name in ('import', 'revalidation', 'reunfold_variant_0_no_manual_seams'):
        stage = frontend[stage_name]
        assert stage['patch_count'] == len(data['obj_patches'])
        assert stage['working_face_count'] == 1998
        assert stage['missing_source_face_ids'] == []
        assert stage['duplicate_source_face_ids'] == []
    for stage_name in ('import', 'reunfold_variant_0_no_manual_seams'):
        assert frontend[stage_name]['missing_working_face_ids_1_based'] == []
        assert frontend[stage_name]['duplicate_working_face_ids_1_based'] == []
    assert frontend['revalidation']['input_not_mutated'] is True
    assert frontend['revalidation']['geometry_and_metadata_unchanged'] is True
    assert frontend['reunfold_variant_0_no_manual_seams']['geometry_and_metadata_unchanged'] is True
    assert frontend['revalidation']['membership_sha256'] == frontend['reunfold_variant_0_no_manual_seams']['membership_sha256']
    manufacturing = frontend['manufacturing']
    assert manufacturing['manifest_preserved'] is True
    assert manufacturing['status'] == 'experimental_pending_network_review'
    assert manufacturing['candidate_kind_counts'] == {
        kind: sum(patch['kind'] == kind for patch in data['obj_patches']) for kind in ('planar', 'curved')
    }
    assert manufacturing['max_edge_error_mm']['curved'] <= .011
    assert manufacturing['max_edge_error_mm']['planar'] <= .111
    print(json.dumps({'backend_initial_islands': sum(part['sub_island_count'] for part in payload['unfolded']['parts']),
                      'frontend_import_islands': frontend['import']['island_count'],
                      'frontend_reunfold_islands': frontend['reunfold_variant_0_no_manual_seams']['island_count'],
                      'manufacturing': manufacturing}))
