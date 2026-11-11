from hashlib import sha256
import json
from pathlib import Path
import sys

import pytest

import obj_structure_trace as cli


@pytest.fixture
def inputs(tmp_path):
    model = tmp_path / 'mesh.obj'
    model.write_text('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', encoding='utf-8')
    paths = [{'id': 'synthetic-edge', 'vertex_ids': [0, 1], 'review_status': 'confirmed'}]
    digest_paths = [{'id': path['id'], 'vertex_ids': path['vertex_ids']} for path in paths]
    references = tmp_path / 'references.json'
    references.write_text(json.dumps({
        'model_sha256': sha256(model.read_bytes()).hexdigest(), 'vertex_index_base': 0,
        'paths': paths, 'approval': {'paths_sha256': sha256(json.dumps(digest_paths, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()},
    }), encoding='utf-8')
    return model, references


def test_cli_writes_separate_report_without_changing_inputs(inputs, tmp_path, monkeypatch, capsys):
    model, references = inputs
    before = [path.read_bytes() for path in inputs]
    output = tmp_path / 'structure.json'
    monkeypatch.setattr(sys, 'argv', ['trace', '--obj', str(model), '--references', str(references), '--output', str(output)])
    cli.main()
    report = json.loads(output.read_text(encoding='utf-8'))
    assert report['model_sha256'] == sha256(before[0]).hexdigest()
    assert report['vertex_index_base'] == 0
    assert report['summary']['edge_count'] == 3
    assert report['evaluation']['references'][0]['reference_vertex_ids'] == [0, 1]
    assert report['evaluation']['references'][0]['missed_edges'] == [[0, 1]]
    assert report['evaluation']['unreviewed_candidate_edge_count'] == 0
    assert 'summary' in json.loads(capsys.readouterr().out)
    assert [path.read_bytes() for path in inputs] == before


@pytest.mark.parametrize('target', [0, 1])
def test_cli_refuses_overwriting_model_or_references(inputs, target, monkeypatch):
    before = [path.read_bytes() for path in inputs]
    monkeypatch.setattr(sys, 'argv', ['trace', '--obj', str(inputs[0]), '--references', str(inputs[1]), '--output', str(inputs[target])])
    with pytest.raises(SystemExit):
        cli.main()
    assert [path.read_bytes() for path in inputs] == before


@pytest.mark.parametrize('change', ['model', 'approval'])
def test_cli_rejects_wrong_model_or_stale_approval(inputs, tmp_path, change, monkeypatch):
    model, references = inputs
    data = json.loads(references.read_text(encoding='utf-8'))
    if change == 'model':
        data['model_sha256'] = 'wrong-model'
    else:
        data['paths'][0]['vertex_ids'] = [1, 2]
    references.write_text(json.dumps(data), encoding='utf-8')
    output = tmp_path / 'structure.json'
    monkeypatch.setattr(sys, 'argv', ['trace', '--obj', str(model), '--references', str(references), '--output', str(output)])
    with pytest.raises(ValueError):
        cli.main()
    assert not output.exists()


def test_cli_can_trace_without_any_reference_annotations(inputs, tmp_path, monkeypatch):
    model, references = inputs
    references.unlink()
    output = tmp_path / 'structure.json'
    monkeypatch.setattr(sys, 'argv', ['trace', '--obj', str(model), '--output', str(output)])
    cli.main()
    report = json.loads(output.read_text(encoding='utf-8'))
    assert 'evaluation' not in report and 'reference_paths_sha256' not in report
    assert report['summary']['chain_count'] == 3


def test_cli_p2_writes_network_and_evaluates_only_after_detection(inputs, tmp_path, monkeypatch, capsys):
    model, references = inputs
    before = [path.read_bytes() for path in inputs]
    output = tmp_path / 'network.json'
    monkeypatch.setattr(sys, 'argv', ['trace', '--network', '--obj', str(model), '--references', str(references), '--output', str(output)])
    cli.main()
    report = json.loads(output.read_text(encoding='utf-8'))
    assert report['stage'] == 'P2'
    assert report['model_sha256'] == sha256(before[0]).hexdigest()
    assert report['summary']['field_sample_count'] == 3
    assert 'graph' in report and 'p1_summary' in report
    assert report['evaluation']['references'][0]['reference_vertex_ids'] == [0, 1]
    assert all('selection' in edge and 'field_confidence' in edge for edge in report['evaluation']['references'][0]['missed_edge_diagnostics'])
    assert json.loads(capsys.readouterr().out)['summary'] == report['summary']
    assert [path.read_bytes() for path in inputs] == before


@pytest.mark.parametrize('target', [0, 1])
def test_cli_p2_refuses_overwriting_inputs(inputs, target, monkeypatch):
    before = [path.read_bytes() for path in inputs]
    monkeypatch.setattr(sys, 'argv', ['trace', '--network', '--obj', str(inputs[0]), '--references', str(inputs[1]), '--output', str(inputs[target])])
    with pytest.raises(SystemExit):
        cli.main()
    assert [path.read_bytes() for path in inputs] == before


@pytest.mark.parametrize('change', ['model', 'approval'])
def test_cli_p2_rejects_reference_identity_or_approval_mismatch(inputs, tmp_path, change, monkeypatch):
    model, references = inputs
    data = json.loads(references.read_text(encoding='utf-8'))
    if change == 'model':
        data['model_sha256'] = 'wrong-model'
    else:
        data['paths'][0]['vertex_ids'] = [1, 2]
    references.write_text(json.dumps(data), encoding='utf-8')
    output = tmp_path / 'network.json'
    monkeypatch.setattr(sys, 'argv', ['trace', '--network', '--obj', str(model), '--references', str(references), '--output', str(output)])
    with pytest.raises(ValueError):
        cli.main()
    assert not output.exists()


def test_cli_p2_runs_without_reference_annotations(inputs, tmp_path, monkeypatch):
    model, references = inputs
    references.unlink()
    output = tmp_path / 'network.json'
    monkeypatch.setattr(sys, 'argv', ['trace', '--network', '--obj', str(model), '--output', str(output)])
    cli.main()
    report = json.loads(output.read_text(encoding='utf-8'))
    assert report['stage'] == 'P2' and 'evaluation' not in report
    assert 'reference_paths_sha256' not in report


@pytest.mark.parametrize('flag', ['--max-turn-deg=50', '--min-confidence=0.5'])
def test_cli_p2_refuses_ignored_p1_tuning_flags(inputs, flag, monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['trace', '--network', '--obj', str(inputs[0]), flag])
    with pytest.raises(SystemExit):
        cli.main()


def test_cli_p3_writes_candidates_and_control_without_reference_io(inputs, tmp_path, monkeypatch, capsys):
    model, references = inputs
    before = [path.read_bytes() for path in inputs]
    output = tmp_path / 'partitions.json'
    original_reader = Path.read_text

    def guarded_read(path, *args, **kwargs):
        assert path.resolve() != references.resolve()
        return original_reader(path, *args, **kwargs)

    monkeypatch.setattr(Path, 'read_text', guarded_read)
    monkeypatch.setattr(sys, 'argv', ['trace', '--partitions', '--obj', str(model), '--target-count', '5', '--output', str(output)])
    cli.main()
    report = json.loads(output.read_text(encoding='utf-8'))
    assert report['stage'] == 'P3' and report['status'] == 'experimental_pending_network_review'
    assert report['model_sha256'] == sha256(before[0]).hexdigest()
    assert report['parameters']['target_patch_count'] == 5
    assert report['structured']['face_patch_ids'] == report['control']['face_patch_ids'] == [0]
    assert report['summary']['unfold_validation'] == 'not_run'
    assert 'evaluation' not in report and 'reference_paths_sha256' not in report
    assert json.loads(capsys.readouterr().out)['summary'] == report['summary']
    assert [path.read_bytes() for path in inputs] == before


@pytest.mark.parametrize('target', [0, 1])
def test_cli_p3_refuses_overwriting_obj_or_reference_path(inputs, target, monkeypatch):
    before = [path.read_bytes() for path in inputs]
    monkeypatch.setattr(sys, 'argv', ['trace', '--partitions', '--obj', str(inputs[0]), '--references', str(inputs[1]), '--output', str(inputs[target])])
    with pytest.raises(SystemExit):
        cli.main()
    assert [path.read_bytes() for path in inputs] == before


@pytest.mark.parametrize('flags', [
    ['--partitions', '--network'], ['--partitions', '--target-count=0'],
    ['--partitions', '--target-count=-1'], ['--partitions', '--target-count=nan'],
    ['--partitions', '--max-turn-deg=50'], ['--partitions', '--min-confidence=.5'],
    ['--target-count=5'], ['--network', '--target-count=5'],
])
def test_cli_p3_refuses_conflicting_or_ignored_flags(inputs, flags, monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['trace', '--obj', str(inputs[0]), *flags])
    with pytest.raises(SystemExit):
        cli.main()


def test_cli_p3_does_not_mislabel_sparse_edge_references_as_patch_labels(inputs, monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['trace', '--partitions', '--obj', str(inputs[0]), '--references', str(inputs[1])])
    with pytest.raises(SystemExit):
        cli.main()


@pytest.mark.parametrize('value', ['0', '-1', 'nan', 'inf'])
def test_cli_rejects_invalid_physical_size(inputs, value, monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['trace', '--obj', str(inputs[0]), f'--model-span-mm={value}'])
    with pytest.raises(SystemExit):
        cli.main()
