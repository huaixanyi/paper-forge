"""File-to-numbered-groups API without application stores or job services."""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path

import numpy as np
import trimesh

from .protrusion_candidates import detect_protrusion_candidates, validate_separator
from .protrusion_worker import ProtrusionSkeletonWorker


def group_candidates(mesh, candidates, *, candidate_ids=None):
    """Assign every source triangle once; cuts follow existing mesh edges."""
    lookup = {row['candidate_id']: row for row in candidates}
    if len(lookup) != len(candidates):
        raise ValueError('duplicate candidate IDs')
    chosen = list(lookup) if candidate_ids is None else list(candidate_ids)
    if len(set(chosen)) != len(chosen) or any(key not in lookup for key in chosen):
        raise ValueError('unknown or duplicate candidate IDs')
    labels = np.zeros(len(mesh.faces), dtype=np.int64)
    components = trimesh.graph.connected_components(mesh.face_adjacency, nodes=np.arange(len(mesh.faces)))
    for index, component in enumerate(components):
        labels[component] = index
    used = set()
    for key in chosen:
        faces = lookup[key]['face_ids']
        if used.intersection(faces):
            raise ValueError('selected candidates overlap')
        check = validate_separator(mesh, faces)
        if not check['valid']:
            raise ValueError(f'invalid candidate separator: {check["code"]}')
        used.update(faces)
        labels[faces] = int(labels.max()) + 1
    labels = np.searchsorted(np.unique(labels), labels)
    regions = []
    for index in np.unique(labels):
        source_ids = np.flatnonzero(labels == index).tolist()
        regions.append({'id': int(index), 'name': f'Part {index+1:03d}',
                        'source_face_ids': source_ids,
                        'file': f'parts/part_{index+1:03d}.obj'})
    locked = [edge.tolist() for pair, edge in zip(mesh.face_adjacency, mesh.face_adjacency_edges)
              if labels[pair[0]] != labels[pair[1]]]
    return {'schema_version': 1, 'cut_policy': 'open', 'face_count': len(mesh.faces),
            'vertex_count': len(mesh.vertices), 'face_region_ids': labels.tolist(),
            'regions': regions, 'candidate_ids': chosen, 'locked_region_edges': locked}


def segment_file(mesh_path, *, worker=None, executable=None, timeout_seconds=120.):
    """Detect and group one closed triangulated OBJ; never modify its geometry."""
    from .mesh_io import load_obj
    path = Path(mesh_path).resolve()
    if not path.is_file():
        raise FileNotFoundError(f'Input mesh does not exist: {path}')
    if worker is not None and executable is not None:
        raise ValueError('pass worker or executable, not both')
    signature = sha256(path.read_bytes()).hexdigest()
    mesh = load_obj(path)
    runner = worker if worker is not None else ProtrusionSkeletonWorker(executable, timeout_seconds)
    graph = runner.skeletonize_mesh(path)
    graph = ProtrusionSkeletonWorker._validate_graph(graph, len(mesh.vertices))
    detected = detect_protrusion_candidates(mesh, graph)
    groups = group_candidates(mesh, detected['candidates'])
    if sha256(path.read_bytes()).hexdigest() != signature:
        raise ValueError('Source mesh changed during detection; no result exported')
    report = {**groups, **detected, 'mesh_hash': signature,
              'algorithm': detected.get('diagnostics', {}).get('method', 'branch_neck_separator'),
              'input_file': path.name}
    return mesh, report, graph
