"""Strict OBJ input and geometry-preserving open-cut exports."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import tempfile

import numpy as np
import trimesh


def load_obj(path, *, require_closed=True):
    """Keep OBJ vertex/triangle order, including models with separate UV indices."""
    vertices, faces = [], []
    with Path(path).open('r', encoding='utf-8-sig') as source:
        for line_number, line in enumerate(source, 1):
            fields = line.split('#', 1)[0].split()
            if not fields:
                continue
            if fields[0] == 'v':
                if len(fields) < 4:
                    raise ValueError(f'OBJ line {line_number}: vertex needs three finite coordinates')
                xyz = [float(value) for value in fields[1:4]]
                if not np.isfinite(xyz).all():
                    raise ValueError(f'OBJ line {line_number}: non-finite vertex')
                vertices.append(xyz)
            elif fields[0] == 'f':
                if len(fields) != 4:
                    raise ValueError(f'OBJ line {line_number}: input must be triangulated')
                face = []
                for field in fields[1:]:
                    index = int(field.split('/', 1)[0])
                    resolved = index - 1 if index > 0 else len(vertices) + index
                    if index == 0 or resolved < 0 or resolved >= len(vertices):
                        raise ValueError(f'OBJ line {line_number}: face index outside vertex range')
                    face.append(resolved)
                faces.append(face)
    if not vertices or not faces:
        raise ValueError('Input mesh is empty')
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    if (mesh.area_faces <= 0).any():
        raise ValueError('Input mesh contains degenerate triangles')
    if require_closed:
        if not mesh.is_watertight or not mesh.is_winding_consistent:
            raise ValueError('Input must be a closed, consistently oriented manifold mesh')
        if len(np.unique(mesh.faces)) != len(mesh.vertices):
            raise ValueError('Input mesh contains isolated vertices')
        if len(trimesh.graph.connected_components(mesh.face_adjacency, nodes=np.arange(len(mesh.faces)))) != 1:
            raise ValueError('Input mesh must be connected')
    return mesh


def _write_obj(path, vertices, faces, labels=None):
    with Path(path).open('w', encoding='utf-8', newline='\n') as output:
        output.write('# SEGA: original coordinates; open cuts, no cap faces\n')
        for x, y, z in vertices:
            output.write(f'v {x:.17g} {y:.17g} {z:.17g}\n')
        active = None
        for index, face in enumerate(faces):
            if labels is not None and labels[index] != active:
                active = labels[index]
                output.write(f'g part_{active+1:03d}\n')
            a, b, c = face + 1
            output.write(f'f {a} {b} {c}\n')


def export_result(mesh, report, output_dir, *, skeleton=None):
    """Publish a complete new directory; never overwrite an existing result."""
    target = Path(output_dir).resolve()
    if target.exists():
        raise FileExistsError(f'Output already exists; choose a new directory: {target}')
    labels = np.asarray(report['face_region_ids'], dtype=np.int64)
    if labels.shape != (len(mesh.faces),):
        raise ValueError('Face labels do not match source face count')
    source_ids = [fid for region in report['regions'] for fid in region['source_face_ids']]
    if sorted(source_ids) != list(range(len(mesh.faces))):
        raise ValueError('Groups must cover each source triangle exactly once')
    for region in report['regions']:
        if not np.all(labels[region['source_face_ids']] == region['id']):
            raise ValueError('Group source IDs disagree with face labels')
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.sega-', dir=target.parent) as temporary:
        staging = Path(temporary) / 'result'
        (staging / 'parts').mkdir(parents=True)
        _write_obj(staging / 'grouped.obj', mesh.vertices, mesh.faces, labels)
        delivered = deepcopy(report)
        for region in delivered['regions']:
            # Generate paths from trusted numeric IDs, never use a supplied path.
            name = f'parts/part_{int(region["id"])+1:03d}.obj'
            region['file'] = name
            faces = np.asarray(mesh.faces)[region['source_face_ids']]
            vertices, inverse = np.unique(faces, return_inverse=True)
            _write_obj(staging / name, np.asarray(mesh.vertices)[vertices], inverse.reshape(-1, 3))
        (staging / 'result.json').write_text(json.dumps(delivered, ensure_ascii=False, allow_nan=False, indent=2), encoding='utf-8')
        if skeleton is not None:
            data = {'mesh_hash': report.get('mesh_hash'), **skeleton}
            (staging / 'skeleton.json').write_text(json.dumps(data, allow_nan=False), encoding='utf-8')
        if target.exists():
            raise FileExistsError(f'Output already exists: {target}')
        staging.rename(target)
    return target
