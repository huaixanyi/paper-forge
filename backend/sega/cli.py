"""Command-line entry point for the extracted algorithm."""
import argparse
import json
from pathlib import Path
import sys


def main(argv=None):
    parser = argparse.ArgumentParser(description='Geometry-only protrusion segmentation; open cuts, numbered parts.')
    parser.add_argument('input', type=Path, help='closed, connected triangulated OBJ')
    parser.add_argument('-o', '--output', type=Path, help='new output directory (must not exist)')
    parser.add_argument('--worker', type=Path, help='native Windows/Linux CGAL skeleton executable')
    parser.add_argument('--timeout', type=float, default=120., help='skeleton worker timeout in seconds (default: 120)')
    options = parser.parse_args(argv)
    from .mesh_io import export_result
    from .segmentation import segment_file
    try:
        output = options.output or options.input.with_name(options.input.stem + '_sega')
        if output.exists():
            raise FileExistsError(f'Output already exists; choose a new directory: {output.resolve()}')
        mesh, report, graph = segment_file(options.input, executable=options.worker, timeout_seconds=options.timeout)
        folder = export_result(mesh, report, output, skeleton=graph)
        print(json.dumps({'output': str(folder), 'source_faces': report['face_count'],
                          'candidates': len(report['candidates']), 'groups': len(report['regions']),
                          'cut_policy': report['cut_policy']}, ensure_ascii=False))
        return 0
    except (ValueError, RuntimeError, OSError) as error:
        print(f'sega: {error}', file=sys.stderr)
        return 2
