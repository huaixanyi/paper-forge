from __future__ import annotations

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import sys
from time import perf_counter

BACKEND = Path(__file__).resolve().parents[1]
FIXTURE = Path(__file__).parent / 'fixtures' / 'qem_v1' / 'original.obj'
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from unfolder.obj_patches import parse_obj
from unfolder.obj_structure import StructureParameters, compare_structure_references, trace_obj_structure
from unfolder.obj_structure_network import build_obj_structure_network, compare_network_references
from unfolder.obj_manufacturing_patches import PartitionParameters, partition_obj_manufacturing_patches


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--obj', type=Path, default=FIXTURE)
    parser.add_argument('--references', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--model-span-mm', type=float, default=250.0)
    parser.add_argument('--max-turn-deg', type=float, default=40.0)
    parser.add_argument('--min-confidence', type=float, default=0.65)
    stage = parser.add_mutually_exclusive_group()
    stage.add_argument('--network', action='store_true', help='Build the P2 field-guided network instead of P1 chains')
    stage.add_argument('--partitions', action='store_true', help='Build experimental P3 candidate patches and an unconstrained control')
    parser.add_argument('--target-count', type=int, help='P3 soft area granularity only; does not force a patch count')
    args = parser.parse_args()
    if args.target_count is not None and (not args.partitions or args.target_count < 1):
        parser.error('--target-count requires --partitions and a positive integer')
    if args.partitions and args.references:
        parser.error('P3 does not use sparse edge references as region labels; evaluate references with --network')
    if args.partitions and (args.max_turn_deg != 40.0 or args.min_confidence != 0.65):
        parser.error('--partitions uses fixed P1/P2 parameters; P1 tuning flags are not accepted')
    if not math.isfinite(args.model_span_mm) or args.model_span_mm <= 0:
        parser.error('--model-span-mm must be finite and positive')
    inputs = {args.obj.resolve()}
    if args.references:
        inputs.add(args.references.resolve())
    if args.output and args.output.resolve() in inputs:
        parser.error('Output must not overwrite the OBJ or reference annotations')
    raw = args.obj.read_bytes()
    digest = sha256(raw).hexdigest()
    started = perf_counter()
    mesh = parse_obj(raw, model_span_mm=args.model_span_mm)
    if args.network and (args.max_turn_deg != 40.0 or args.min_confidence != 0.65):
        parser.error('--network uses fixed P1 seed parameters; P1 tuning flags are not accepted')
    if args.partitions:
        report = partition_obj_manufacturing_patches(mesh, PartitionParameters(target_patch_count=args.target_count or 200), model_span_mm=args.model_span_mm)
    else:
        report = build_obj_structure_network(mesh) if args.network else trace_obj_structure(mesh, StructureParameters(max_turn_deg=args.max_turn_deg, min_confidence=args.min_confidence))
    report.update(model_sha256=digest, vertex_index_base=0, model_span_mm=args.model_span_mm)
    report['observations'] = {'parse_and_trace_seconds': round(perf_counter() - started, 6)}
    if args.references:
        references = json.loads(args.references.read_text(encoding='utf-8'))
        if references['model_sha256'] != digest or references['vertex_index_base'] != 0:
            raise ValueError('Reference model hash or index convention differs')
        paths = [{'id': path['id'], 'vertex_ids': path['vertex_ids']} for path in references['paths']]
        paths_digest = sha256(json.dumps(paths, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()
        if references.get('approval', {}).get('paths_sha256') != paths_digest:
            raise ValueError('Reference approval does not cover these paths')
        report['reference_paths_sha256'] = paths_digest
        report['evaluation'] = (compare_network_references if args.network else compare_structure_references)(report, references['paths'])
    if args.output:
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    evaluation = report.get('evaluation', {})
    print(json.dumps({
        'summary': report['summary'], 'observations': report['observations'],
        'references': evaluation.get('references', []),
        'unreviewed_candidate_edge_count': evaluation.get('unreviewed_candidate_edge_count'),
    }, ensure_ascii=True))


if __name__ == '__main__':
    main()
