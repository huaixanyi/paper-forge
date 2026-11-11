from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import platform
import subprocess
import sys
from time import perf_counter

import numpy as np

BACKEND = Path(__file__).resolve().parents[1]
ROOT = BACKEND.parent
FIXTURE_DIR = Path(__file__).resolve().parent / 'fixtures' / 'qem_v1'
FIXTURE = FIXTURE_DIR / 'original.obj'
BASELINE = FIXTURE_DIR / 'baseline.json'
FIXTURE_SHA256 = 'c430e66eabc840ed13e4297bc6118fc3c37dae4281bd3c3cdd215f37a2434a4e'
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app import service
from unfolder.obj_patches import recognize_obj_patches


def _digest(value):
    return sha256(json.dumps(value, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()


def _coverage(groups, face_count):
    counts = Counter(fid for group in groups for fid in group)
    return {
        'missing_source_face_ids_0_based': [fid for fid in range(face_count) if fid not in counts],
        'duplicate_source_face_ids_0_based': sorted(fid for fid, count in counts.items() if count != 1),
        'unexpected_source_face_ids_0_based': sorted(fid for fid in counts if not 0 <= fid < face_count),
    }


def generate_baseline():
    total_started = perf_counter()
    raw = FIXTURE.read_bytes()
    actual_sha = sha256(raw).hexdigest()
    if actual_sha != FIXTURE_SHA256:
        raise ValueError(f'Frozen OBJ checksum differs: {actual_sha}')
    timings = {}
    started = perf_counter()
    obj = recognize_obj_patches(raw)
    timings['backend_parse_and_strict_recognition'] = round(perf_counter() - started, 6)
    vertices = np.asarray(obj['vertices'])
    native_dimensions = np.ptp(vertices, axis=0)
    span = float(native_dimensions.max())
    model_span_mm = obj['obj_patch_report']['model_span_mm']
    face_count = len(obj['faces'])
    groups = [patch['face_ids'] for patch in obj['obj_patches']]
    membership = sorted((sorted(group) for group in groups), key=lambda ids: ids[0])
    started = perf_counter()
    report, skeleton = service._build_polyhedral_component_report(
        obj['faces'], 'qem-v1.obj', actual_sha, 'obj_planar_patch_recognition',
        object_ids=[meta['object_id'] for meta in obj['obj_face_metadata']],
    )
    timings['backend_component_report'] = round(perf_counter() - started, 6)
    started = perf_counter()
    payload = service._format_segmentation_payload(
        'qem-v1.obj', None, report, skeleton, FIXTURE,
        face_tex_uvs=obj['face_tex_uvs'], face_materials=obj['face_materials'],
        custom_vertices=obj['vertices'], custom_faces=obj['faces'],
        custom_normals=obj['normals'], obj_data=obj,
    )
    timings['backend_initial_unfold_and_payload'] = round(perf_counter() - started, 6)
    started = perf_counter()
    completed = subprocess.run(
        ['rtk', 'proxy', 'node', str(ROOT / 'src' / 'utils' / 'objStructureBaseline.cjs')],
        input=json.dumps(payload), capture_output=True, text=True, encoding='utf-8',
        cwd=ROOT, timeout=180, check=False,
    )
    timings['frontend_process_including_json_and_module_load'] = round(perf_counter() - started, 6)
    if completed.returncode:
        raise RuntimeError(f'Frontend baseline failed:\n{completed.stderr}')
    frontend = json.loads(completed.stdout)
    frontend_observations = frontend.pop('observations')
    split_diagnostics = frontend.pop('split_diagnostics')
    sub_islands = [island for part in payload['unfolded']['parts'] for island in part['sub_islands']]
    initial_groups = [island['face_ids'] for island in sub_islands]
    initial_coverage = _coverage(initial_groups, face_count)
    files = [
        'backend/unfolder/obj_patches.py',
        'backend/app/service.py',
        'backend/unfolder/part_unfolder.py',
        'backend/unfolder/unfold.py',
        'src/utils/modelLoader.ts',
        'src/utils/objPatches.ts',
    ]
    timings['total_end_to_end_diagnostic'] = round(perf_counter() - total_started, 6)
    return {
        'schema_version': 1,
        'fixture': {
            'file': 'original.obj',
            'sha256': actual_sha,
            'bytes': len(raw),
            'obj_native_units': 'unspecified; use model_span_mm assumption, not a claim that OBJ units are mm',
            'vertex_indexing': 'OBJ f indices are 1-based; all JSON source face and vertex indices are 0-based unless explicitly named otherwise',
        },
        'parameters': {
            'model_span_mm': model_span_mm,
            'planar_tolerance_mm': obj['obj_patch_report']['planar_tolerance_mm'],
            'angle_tolerance_deg': obj['obj_patch_report']['angle_tolerance_deg'],
            'frontend_variant_index': 0,
            'manual_seam_count': 0,
            'automatic_anatomy_seams': False,
        },
        'metrics': {
            'mesh': {
                'vertices': len(vertices),
                'source_faces': len(obj['obj_source_faces']),
                'working_faces': face_count,
                'native_bbox_min': vertices.min(axis=0).round(12).tolist(),
                'native_bbox_max': vertices.max(axis=0).round(12).tolist(),
                'native_dimensions_xyz': native_dimensions.round(12).tolist(),
                'native_max_span': round(span, 12),
                'dimensions_mm_xyz': (native_dimensions * model_span_mm / span).round(9).tolist(),
                'working_faces_sha256': _digest(obj['faces']),
                'source_faces_sha256': _digest(obj['obj_source_faces']),
                'source_face_ids_sha256': _digest(obj['obj_face_sources']),
                'nonmanifold_edge_count': obj['obj_patch_report']['nonmanifold_edge_count'],
            },
            'backend_strict_planar_recognition': {
                'patch_count': len(groups),
                'membership_sha256': _digest(membership),
                'patch_size_histogram': {str(size): count for size, count in sorted(Counter(map(len, groups)).items())},
                **_coverage(groups, face_count),
                'warnings': obj['obj_patch_report']['warnings'],
            },
            'backend_initial_unfold': {
                'island_count': len(sub_islands),
                'part_count': len(payload['unfolded']['parts']),
                **initial_coverage,
            },
            'frontend': frontend,
        },
        'frontend_split_diagnostics': split_diagnostics,
        'counting_rules': {
            'structure_line_count': 'Not evaluated in P0 strict-planar baseline; reference annotations are separate and require user confirmation.',
            'manufacturing_patch_count': 'No structural manufacturing patches exist yet. Current patch counts describe the strict planar algorithm, not the target approximately 200 manufacturing patches.',
            'backend_patch_count': 'Count obj_patches before frontend coordinate normalization or revalidation.',
            'frontend_import_patch_count': 'Count patch IDs after the real convertSegaResponseToModel; this is not a re-unfold.',
            'frontend_revalidated_patch_count': 'Call real prepareObjPatchFaces with no manual seams, then count patch IDs.',
            'island_count': 'Count actual unfolded connected 2D sub-islands, not patch count, paper count or rendered triangles.',
            'frontend_reunfold': 'Call real recomputeModelUnfold, variant 0, empty manual seams; no store, network request, user project or automatic anatomy seam actions.',
            'split_diagnostics': 'Computed diagnostic distances/angles explain actual production-function splits; they do not replace the actual frontend function call.',
        },
        'observations': {
            'python_version': platform.python_version(),
            'numpy_version': np.__version__,
            'node_version': frontend_observations['node_version'],
            'timings_seconds': {**timings, **frontend_observations['timings_seconds']},
            'source_code_sha256': {name: sha256((ROOT / name).read_bytes()).hexdigest() for name in files},
            'benchmark_scope': 'Real parser, strict recognition, backend first unfold, JSON exchange and frontend TS functions; excludes HTTP server, browser rendering and manual reference review.',
        },
    }


def stable_metrics(report):
    return {key: value for key, value in report.items() if key != 'observations'}


def check_baseline(actual, expected):
    if stable_metrics(actual) != stable_metrics(expected):
        changed = [key for key in stable_metrics(actual) if actual[key] != expected.get(key)]
        raise AssertionError(f'Frozen baseline differs in: {", ".join(changed)}; inspect actual output before explicitly updating the golden file')


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--write-baseline', action='store_true', help='Explicitly replace baseline.json with this run; default only verifies')
    mode.add_argument('--compare-current', action='store_true', help='Report current differences from the frozen baseline without verifying or writing it')
    args = parser.parse_args()
    actual = generate_baseline()
    comparison = {}
    if args.write_baseline:
        BASELINE.write_text(json.dumps(actual, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        output_mode = 'write_baseline'
    else:
        expected = json.loads(BASELINE.read_text(encoding='utf-8'))
        if args.compare_current:
            current_stable, frozen_stable = stable_metrics(actual), stable_metrics(expected)
            comparison = {
                'matches_frozen_baseline': current_stable == frozen_stable,
                'changed_sections': sorted(key for key in current_stable.keys() | frozen_stable.keys()
                                           if current_stable.get(key) != frozen_stable.get(key)),
            }
            output_mode = 'compared_current_without_writing'
        else:
            check_baseline(actual, expected)
            output_mode = 'verified_without_writing'
    print(json.dumps({
        'mode': output_mode,
        **comparison,
        'fixture_sha256': actual['fixture']['sha256'],
        'metrics': actual['metrics'],
        'frontend_split_diagnostics': actual['frontend_split_diagnostics'],
        'observations': actual['observations'],
    }, indent=2, ensure_ascii=True))


if __name__ == '__main__':
    main()
