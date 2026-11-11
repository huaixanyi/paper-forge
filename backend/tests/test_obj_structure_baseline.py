from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import pytest

from obj_structure_baseline import (
    BASELINE, FIXTURE, FIXTURE_SHA256, ROOT, check_baseline, generate_baseline, main,
)


@pytest.fixture(scope='module')
def actual_baseline():
    with pytest.MonkeyPatch.context() as patch:
        from app import service

        def forbidden(*args, **kwargs):
            pytest.fail('Frozen baseline must not use or mutate active uploads or user projects')

        for name in ['segment_uploaded_file', 'segment_sample_model', 'clear_active_upload']:
            patch.setattr(service, name, forbidden)
        return generate_baseline()


@pytest.fixture(scope='module')
def golden():
    return json.loads(BASELINE.read_text(encoding='utf-8'))


def test_qem_fixture_is_original_exact_bytes_and_native_scale(actual_baseline):
    assert sha256(FIXTURE.read_bytes()).hexdigest() == FIXTURE_SHA256
    assert FIXTURE.stat().st_size == 63780
    mesh = actual_baseline['metrics']['mesh']
    assert (mesh['vertices'], mesh['source_faces'], mesh['working_faces']) == (1001, 1998, 1998)
    assert mesh['working_faces_sha256'] == mesh['source_faces_sha256']
    assert mesh['native_dimensions_xyz'] == [0.25743428, 0.74006999, 0.99993631]
    assert np.allclose(mesh['dimensions_mm_xyz'], [64.362669258, 185.029282015, 250], atol=1e-9, rtol=0)
    assert actual_baseline['parameters'] == {
        'model_span_mm': 250.0,
        'planar_tolerance_mm': 0.1,
        'angle_tolerance_deg': 1.0,
        'frontend_variant_index': 0,
        'manual_seam_count': 0,
        'automatic_anatomy_seams': False,
    }


def test_backend_strict_partition_and_actual_first_unfold_cover_all_faces(actual_baseline):
    metrics = actual_baseline['metrics']
    recognition = metrics['backend_strict_planar_recognition']
    assert recognition['patch_count'] == 1919
    assert recognition['patch_size_histogram'] == {'1': 1844, '2': 71, '3': 4}
    for stage in [recognition, metrics['backend_initial_unfold']]:
        assert stage['missing_source_face_ids_0_based'] == []
        assert stage['duplicate_source_face_ids_0_based'] == []
        assert stage['unexpected_source_face_ids_0_based'] == []
    assert metrics['backend_initial_unfold']['island_count'] > 0


def test_real_frontend_revalidation_preserves_candidate_identity_and_complete_unfold(actual_baseline):
    frontend = actual_baseline['metrics']['frontend']
    recognition = actual_baseline['metrics']['backend_strict_planar_recognition']
    for stage in frontend.values():
        assert stage['patch_count'] == recognition['patch_count']
        assert stage['membership_sha256'] == recognition['membership_sha256']
    assert frontend['import']['island_count'] == actual_baseline['metrics']['backend_initial_unfold']['island_count']
    assert frontend['reunfold_variant_0_no_manual_seams']['island_count'] > 0
    for stage in frontend.values():
        assert stage['working_face_count'] == 1998
        assert stage['missing_source_face_ids'] == []
        assert stage['duplicate_source_face_ids'] == []
    assert frontend['revalidation']['input_not_mutated']
    assert frontend['revalidation']['geometry_and_metadata_unchanged']
    assert frontend['reunfold_variant_0_no_manual_seams']['geometry_and_metadata_unchanged']
    assert frontend['revalidation']['membership_sha256'] == frontend['reunfold_variant_0_no_manual_seams']['membership_sha256']
    assert frontend['import']['membership_sha256'] == actual_baseline['metrics']['backend_strict_planar_recognition']['membership_sha256']
    for stage in [frontend['import'], frontend['reunfold_variant_0_no_manual_seams']]:
        assert stage['missing_working_face_ids_1_based'] == []
        assert stage['duplicate_working_face_ids_1_based'] == []


def test_current_revalidation_does_not_split_curved_candidates_into_single_faces(actual_baseline):
    assert actual_baseline['frontend_split_diagnostics'] == []


def test_frozen_p0_counts_and_split_reason_remain_historical_evidence(golden):
    metrics = golden['metrics']
    assert metrics['backend_strict_planar_recognition']['patch_count'] == 1919
    assert metrics['backend_initial_unfold']['island_count'] == 33
    assert metrics['frontend']['import']['patch_count'] == 1919
    assert metrics['frontend']['import']['island_count'] == 33
    assert metrics['frontend']['revalidation']['patch_count'] == 1921
    assert metrics['frontend']['reunfold_variant_0_no_manual_seams']['patch_count'] == 1921
    assert metrics['frontend']['reunfold_variant_0_no_manual_seams']['island_count'] == 185
    diagnostics = golden['frontend_split_diagnostics']
    assert len(diagnostics) == 1
    split = diagnostics[0]
    assert split['backend_patch_id'] == 1239
    assert split['source_face_ids_0_based'] == [1286, 1288, 1791]
    assert split['frontend_patch_ids'] == [1239, 1920, 1921]
    assert split['max_angle_to_frontend_area_weighted_frame_deg'] > 1
    assert split['max_distance_to_frontend_frame_mm'] < split['tolerance_mm']
    assert split['max_projected_edge_error_mm'] < split['tolerance_mm']
    assert split['reason'] == 'frontend_area_weighted_frame_normal_deviation_exceeds_1_degree'


def test_frozen_golden_checks_stable_metrics_not_timings(actual_baseline, golden):
    check_baseline(deepcopy(golden), golden)
    changed_observations = deepcopy(golden)
    changed_observations['observations']['timings_seconds'] = {'arbitrary_platform_timing': 9999}
    changed_observations['observations']['node_version'] = 'another-runtime-version'
    check_baseline(changed_observations, golden)
    changed_count = deepcopy(golden)
    changed_count['metrics']['frontend']['revalidation']['patch_count'] -= 1
    with pytest.raises(AssertionError, match='metrics'):
        check_baseline(changed_count, golden)
    with pytest.raises(AssertionError, match='metrics'):
        check_baseline(actual_baseline, golden)


def test_default_command_still_rejects_drift_without_overwriting_golden(actual_baseline, monkeypatch):
    before_bytes = BASELINE.read_bytes()
    before_mtime = BASELINE.stat().st_mtime_ns
    monkeypatch.setattr('obj_structure_baseline.generate_baseline', lambda: actual_baseline)
    monkeypatch.setattr(sys, 'argv', ['obj_structure_baseline.py'])
    with pytest.raises(AssertionError, match='Frozen baseline differs'):
        main()
    assert BASELINE.read_bytes() == before_bytes
    assert BASELINE.stat().st_mtime_ns == before_mtime


def test_compare_current_command_reports_drift_without_overwriting_golden():
    before_bytes = BASELINE.read_bytes()
    before_mtime = BASELINE.stat().st_mtime_ns
    completed = subprocess.run(
        ['rtk', 'proxy', sys.executable, '-I', str(Path(__file__).with_name('obj_structure_baseline.py')), '--compare-current'],
        cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=240,
    )
    assert completed.returncode == 0, completed.stderr
    result = json.loads(completed.stdout)
    assert result['mode'] == 'compared_current_without_writing'
    assert result['matches_frozen_baseline'] is False
    assert result['changed_sections'] == ['frontend_split_diagnostics', 'metrics']
    assert BASELINE.read_bytes() == before_bytes
    assert BASELINE.stat().st_mtime_ns == before_mtime
