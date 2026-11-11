import base64
from copy import deepcopy
import json
import struct

import numpy as np
import pytest
import trimesh

from app import service
from unfolder.obj_patches import parse_obj, recognize_obj_manufacturing_patches


def _plane():
    return [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2], [3, 4, 5]]


def _obj(vertices, faces):
    return '\n'.join(['v ' + ' '.join(map(str, vertex)) for vertex in vertices] +
                     ['f ' + ' '.join(str(vertex + 1) for vertex in face) for face in faces])


def _write_gltf(path, instances=False):
    vertices, faces = _plane()
    binary = bytearray()
    views, accessors, primitives = [], [], []
    for fid, face in enumerate(faces):
        attributes = {}
        arrays = [('POSITION', np.asarray([vertices[v] for v in face], dtype='<f4'), 5126, 'VEC3'),
                  ('TEXCOORD_0', np.asarray([[0, 0], [1, 0], [1, 1]], dtype='<f4'), 5126, 'VEC2'),
                  ('indices', np.asarray([0, 1, 2], dtype='<u4'), 5125, 'SCALAR')]
        for name, array, kind, shape in arrays:
            data = array.tobytes()
            views.append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(data)})
            binary.extend(data)
            accessors.append({'bufferView': len(views) - 1, 'componentType': kind, 'count': 3, 'type': shape})
            attributes[name] = len(accessors) - 1
        primitives.append({'attributes': {key: value for key, value in attributes.items() if key != 'indices'},
                           'indices': attributes['indices'], 'material': fid})
    nodes = [{'name': 'panel', 'mesh': 0, 'translation': [3, 4, 5]}]
    if instances:
        nodes.append({'name': 'other', 'mesh': 0, 'translation': [3, 4, 5]})
    header = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': list(range(len(nodes)))}],
              'nodes': nodes, 'meshes': [{'primitives': primitives}],
              'materials': [{'name': 'left'}, {'name': 'right'}],
              'buffers': [{'byteLength': len(binary)}], 'bufferViews': views, 'accessors': accessors}
    if path.suffix == '.gltf':
        header['buffers'][0]['uri'] = 'data:application/octet-stream;base64,' + base64.b64encode(binary).decode()
        path.write_text(json.dumps(header), encoding='utf-8')
    else:
        data = json.dumps(header).encode()
        data += b' ' * (-len(data) % 4)
        binary.extend(b'\0' * (-len(binary) % 4))
        chunks = struct.pack('<II', len(data), 0x4E4F534A) + data + struct.pack('<II', len(binary), 0x004E4942) + binary
        path.write_bytes(struct.pack('<III', 0x46546C67, 2, 12 + len(chunks)) + chunks)


def test_obj_import_repairs_before_components_and_first_unfold_preserving_source_attributes(tmp_path, monkeypatch):
    vertices, faces = _plane()
    text = '\n'.join(['v ' + ' '.join(map(str, vertex)) for vertex in vertices] +
                     ['vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0.2 0.3', 'vt 0.7 0.8', 'vt 0 1',
                      'g first', 'usemtl left', 'f 1/1 2/2 3/3',
                      'g second', 'usemtl right', 'f 4/4 5/5 6/6'])
    path = tmp_path / 'soup.obj'
    path.write_text(text, encoding='utf-8')
    raw = parse_obj(text)
    original = deepcopy(raw)
    calls = []
    actual = service.unfold_segmented_parts

    def observe(v, f, report, **kwargs):
        calls.append(deepcopy((v, f, report)))
        return actual(v, f, report, **kwargs)

    monkeypatch.setattr(service, 'unfold_segmented_parts', observe)
    payload = service._segment_mesh_strict_sega(path, path.name)
    assert len(calls) == 1
    assert calls[0][1] == [[0, 1, 2], [0, 2, 5]]
    assert len(calls[0][2]['regions']) == 1
    assert payload['vertices'] == vertices
    assert payload['faces'] == payload['topology_faces'] == payload['obj_source_faces']
    assert payload['obj_original_source_faces'] == faces
    assert payload['obj_face_sources'] == [0, 1]
    assert payload['face_tex_uvs'] == original.face_uvs
    assert payload['face_materials'] == ['left', 'right']
    assert payload['obj_face_metadata'] == original.metadata
    assert payload['topology_preprocessing']['repaired_edge_pairs'] == 1
    assert len(recognize_obj_manufacturing_patches(text)['obj_patches']) == 2
    assert path.read_text(encoding='utf-8') == text


def test_obj_objects_remain_separate_even_when_boundary_positions_match(tmp_path):
    vertices, faces = _plane()
    text = _obj(vertices, []).splitlines() + ['o first', 'f 1 2 3', 'o second', 'f 4 5 6']
    path = tmp_path / 'objects.obj'
    path.write_text('\n'.join(text), encoding='utf-8')
    result = service._segment_mesh_strict_sega(path, path.name)
    assert result['faces'] == faces
    assert len(result['report']['regions']) == 2
    assert result['topology_preprocessing']['changed'] is False


def test_normal_indexed_obj_is_not_rewritten(tmp_path):
    vertices, _ = _plane()
    faces = [[0, 1, 2], [0, 2, 5]]
    path = tmp_path / 'indexed.obj'
    path.write_text(_obj(vertices, faces), encoding='utf-8')
    result = service._segment_mesh_strict_sega(path, path.name)
    assert result['vertices'] == vertices
    assert result['faces'] == faces
    assert result['obj_original_source_faces'] == faces
    assert result['topology_preprocessing']['changed'] is False
    assert len(result['report']['regions']) == 1


def test_stl_keeps_existing_quad_conversion_without_a_second_implicit_weld(tmp_path):
    vertices, faces = _plane()
    path = tmp_path / 'plane.stl'
    path.write_bytes(trimesh.Trimesh(vertices=vertices, faces=faces, process=False).export(file_type='stl'))
    result = service._segment_mesh_strict_sega(path, path.name)
    assert len(result['faces']) == 1 and len(result['faces'][0]) == 4
    points = {tuple(result['vertices'][i]) for i in result['faces'][0]}
    assert points == {(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)}
    assert result['topology_preprocessing']['repaired_edge_pairs'] == 1
    assert result['topology_faces'] == result['faces']


def test_stl_nearby_but_distinct_boundaries_are_not_joined_by_quad_conversion(tmp_path):
    vertices, faces = _plane()
    for vertex in vertices[3:]:
        vertex[2] = 1e-6
    path = tmp_path / 'nearby.stl'
    path.write_bytes(trimesh.Trimesh(vertices=vertices, faces=faces, process=False).export(file_type='stl'))
    result = service._segment_mesh_strict_sega(path, path.name)
    assert len(result['faces']) == 2
    assert len(result['report']['regions']) == 2
    assert result['topology_preprocessing']['changed'] is False
    assert any(vertex[2] > 0 for vertex in result['vertices'])


@pytest.mark.parametrize('extension', ['glb', 'gltf'])
@pytest.mark.parametrize('instances', [False, True])
def test_gltf_primitives_share_one_scope_but_coincident_instances_do_not(tmp_path, extension, instances):
    path = tmp_path / ('panel.' + extension)
    _write_gltf(path, instances)
    result = service._segment_mesh_strict_sega(path, path.name)
    count = 2 if instances else 1
    assert len(result['faces']) == 2 * count
    assert len(result['report']['regions']) == count
    assert result['topology_preprocessing']['repaired_edge_pairs'] == count
    assert result['topology_faces'] == result['faces']
    assert len(result['face_tex_uvs']) == 2 * count
    assert all(len(uv) == 3 for uv in result['face_tex_uvs'])
    assert sorted(result['face_materials']) == sorted(['left', 'right'] * count)
    assert min(vertex[0] for vertex in result['vertices']) == 3
    assert min(vertex[1] for vertex in result['vertices']) == 4
    assert all(vertex[2] == 5 for vertex in result['vertices'])
    if instances:
        owners = [set(vertex for fid in region['source_face_ids'] for vertex in result['faces'][fid])
                  for region in result['report']['regions']]
        assert owners[0].isdisjoint(owners[1])


def test_non_obj_exact_coordinates_are_not_rounded_before_first_unfold(tmp_path, monkeypatch):
    vertices, faces = _plane()
    vertices[3][2] = 1e-8
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    path = tmp_path / 'precision.glb'
    path.write_bytes(b'mock input')
    monkeypatch.setattr(service, '_load_any_mesh', lambda _: mesh)
    result = service._segment_mesh_strict_sega(path, path.name)
    assert result['vertices'][3][2] == 1e-8
    assert result['faces'] == faces
    assert len(result['report']['regions']) == 2
    assert result['topology_preprocessing']['changed'] is False
