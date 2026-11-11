from hashlib import sha256
import json
from pathlib import Path

from unfolder.obj_patches import parse_obj


FIXTURE_DIR = Path(__file__).parent / 'fixtures' / 'qem_v1'


def test_reference_paths_belong_to_exact_frozen_mesh():
    raw = (FIXTURE_DIR / 'original.obj').read_bytes()
    references = json.loads((FIXTURE_DIR / 'references.json').read_text(encoding='utf-8'))
    assert references['model_sha256'] == sha256(raw).hexdigest()
    assert references['vertex_index_base'] == 0
    mesh = parse_obj(raw)
    edges = {
        tuple(sorted((a, b)))
        for face in mesh.faces
        for a, b in zip(face, face[1:] + face[:1])
    }
    paths = references['paths']
    assert len(paths) == 8
    assert len({path['id'] for path in paths}) == len(paths)
    assert {path['region'] for path in paths} == {'torso', 'front_leg', 'rear_leg', 'tail'}
    for path in paths:
        ids = path['vertex_ids']
        assert len(ids) >= 2
        assert all(isinstance(index, int) and 0 <= index < len(mesh.vertices) for index in ids)
        assert all(tuple(sorted((a, b))) in edges for a, b in zip(ids, ids[1:]))
        assert path['preferred_view'] in references['views']
        assert path['review_status'] == 'confirmed'
        assert path['reviewed_by'] == 'user'
        assert path['review_method'] == 'conversation'
    ring = next(path for path in paths if path['family'] == 'circumferential')
    assert ring['closed'] and ring['vertex_ids'][0] == ring['vertex_ids'][-1]
    assert len(set(ring['vertex_ids'][:-1])) == len(ring['vertex_ids']) - 1
    assert references['annotation_status'] == 'reviewed'
    approved_paths = [{'id': path['id'], 'vertex_ids': path['vertex_ids']} for path in paths]
    digest = sha256(json.dumps(approved_paths, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()
    assert references['approval']['paths_sha256'] == digest
    assert references['approval']['confirmed_path_count'] == len(paths)
    assert references['approval']['method'] == 'conversation'
    assert references['approval']['edited_export_received'] is False
    assert references['identity_check']['active_upload_used'] is False


def test_fixed_views_have_valid_directions_and_physical_scale():
    references = json.loads((FIXTURE_DIR / 'references.json').read_text(encoding='utf-8'))
    assert set(references['views']) == {'top', 'side', 'rear_oblique'}
    for view in references['views'].values():
        direction, up = view['direction'], view['up']
        cross = [direction[1] * up[2] - direction[2] * up[1], direction[2] * up[0] - direction[0] * up[2], direction[0] * up[1] - direction[1] * up[0]]
        assert sum(value ** 2 for value in cross) > 0
        assert view['span_mm'] > 250
