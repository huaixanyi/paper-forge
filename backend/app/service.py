"""Core segmentation and geometry processing service powered by the local SEGA package."""
from __future__ import annotations

from collections import deque
from hashlib import sha256
import json
import math
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
import trimesh

from sega.mesh_io import load_obj
from sega.segmentation import group_candidates, segment_file
from unfolder import (
    merge_coplanar_triangles,
    unfold_segmented_parts,
)
from unfolder.obj_patches import ObjMesh, parse_obj, recognize_obj_manufacturing_patches, _validate_polygon
from unfolder.mesh_preprocessing import prepare_mesh_topology
from unfolder.obj_manufacturing_patches import PartitionParameters, partition_obj_manufacturing_patches

BACKEND_ROOT = Path(__file__).resolve().parents[1]
ASSETS_DIR = BACKEND_ROOT / "assets"
DEFAULT_DOG_OBJ = ASSETS_DIR / "shiba_dog.obj"
DEFAULT_DOG_RESULT = ASSETS_DIR / "shiba_result.json"
DEFAULT_DOG_SKELETON = ASSETS_DIR / "shiba_skeleton.json"

ACTIVE_UPLOAD_DIR = ASSETS_DIR / "active_upload"
ACTIVE_META_FILE = ACTIVE_UPLOAD_DIR / "meta.json"

# In Windows 11, SEGA executes natively in pure Python without requiring WSL.


def clear_active_upload() -> None:
    """Clear the cached active uploaded model when resetting to default sample."""
    if ACTIVE_UPLOAD_DIR.exists():
        shutil.rmtree(ACTIVE_UPLOAD_DIR, ignore_errors=True)


def _gltf_mesh_nodes(src_path: Path) -> set[str]:
    raw = src_path.read_bytes()
    if src_path.suffix.lower() == '.glb':
        length = int.from_bytes(raw[12:16], 'little')
        raw = raw[20:20 + length]
    header = json.loads(raw.decode('utf-8-sig'))
    names, counts = {}, {}
    for index, node in enumerate(header.get('nodes', [])):
        name = trimesh.util.unique_name(node.get('name', str(index)), names, counts=counts)
        names[name] = node
    if 'world' in names:
        names[trimesh.util.unique_name('world', set(names))] = names.pop('world')
    return {name for name, node in names.items() if 'mesh' in node}


def _load_any_mesh(src_path: Path) -> trimesh.Trimesh:
    loaded = trimesh.load(src_path, process=False)
    if not isinstance(loaded, trimesh.Scene):
        return loaded

    mesh_nodes = _gltf_mesh_nodes(src_path) if src_path.suffix.lower() in ('.glb', '.gltf') else set()
    parents = loaded.graph.transforms.parents
    vertices, faces, scopes, face_uvs, face_materials = [], [], [], [], []
    for node in loaded.graph.nodes_geometry:
        transform, geometry_name = loaded.graph[node]
        geometry = loaded.geometry[geometry_name]
        if not isinstance(geometry, trimesh.Trimesh):
            continue
        parent = parents.get(node)
        # GLTF material primitives are synthetic children of one source mesh node.
        scope = parent if node not in mesh_nodes and parent in mesh_nodes else node
        offset = len(vertices)
        vertices.extend(trimesh.transform_points(geometry.vertices, transform).tolist())
        faces.extend((geometry.faces + offset).tolist())
        scopes.extend([str(scope)] * len(geometry.faces))
        visual = geometry.visual
        uv = getattr(visual, 'uv', None)
        material = getattr(visual, 'material', None)
        material_indices = getattr(visual, 'face_materials', None)
        for fid, face in enumerate(geometry.faces):
            face_uvs.append(uv[face].tolist() if uv is not None else None)
            current = material
            if material_indices is not None and hasattr(material, 'materials'):
                current = material.materials[int(material_indices[fid])]
            face_materials.append(getattr(current, 'name', None))
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.metadata.update(import_scopes=scopes, import_face_uvs=face_uvs, import_face_materials=face_materials)
    return mesh


def _write_clean_obj(mesh: trimesh.Trimesh, dst_path: Path) -> Path:
    with dst_path.open("w", encoding="utf-8", newline="\n") as f:
        for v in mesh.vertices:
            f.write(f"v {float(v[0]):.17g} {float(v[1]):.17g} {float(v[2]):.17g}\n")
        for face in mesh.faces:
            f.write(f"f {int(face[0]) + 1} {int(face[1]) + 1} {int(face[2]) + 1}\n")
    return dst_path


def _build_unsplit_component_report(
    mesh: trimesh.Trimesh,
    input_name: str,
    mesh_hash: str,
    reason_code: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Follow SEGA rule: when a mesh has no protruding branches (e.g. a box or open shells),
    keep each connected component intact and never invent artificial cuts.
    """
    groups = group_candidates(mesh, [])
    comp_count = len(groups["regions"])
    method_name = "connected_assembly_components" if comp_count > 1 else "single_unsplit_body"

    report = {
        **groups,
        "candidates": [],
        "rejected": [{"code": reason_code}],
        "diagnostics": {
            "method": method_name,
            "pruned_spur_count": 0,
            "branch_count": 0,
        },
        "mesh_hash": mesh_hash,
        "algorithm": method_name,
        "input_file": input_name,
    }
    skeleton = {"vertices": [], "edges": []}
    return report, skeleton


def _build_polyhedral_component_report(
    faces: list[list[int]],
    input_name: str,
    mesh_hash: str,
    method_name: str = "native_polyhedral_recognition",
    object_ids: list[int] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build connected components grouping for native polyhedral meshes (Quads and N-gons)."""
    edge_to_faces: dict[tuple[int, int], list[int]] = {}
    for f_idx, f in enumerate(faces):
        k = len(f)
        for i in range(k):
            u, v = f[i], f[(i + 1) % k]
            pair = (u, v) if u < v else (v, u)
            ek = (object_ids[f_idx], *pair) if object_ids is not None else pair
            edge_to_faces.setdefault(ek, []).append(f_idx)

    adj: list[list[int]] = [[] for _ in range(len(faces))]
    for shared in edge_to_faces.values():
        for other in shared[1:]:
            adj[shared[0]].append(other)
            adj[other].append(shared[0])

    visited = [False] * len(faces)
    components: list[list[int]] = []
    for start in range(len(faces)):
        if not visited[start]:
            comp = []
            queue = deque([start])
            visited[start] = True
            while queue:
                curr = queue.popleft()
                comp.append(curr)
                for neighbor in adj[curr]:
                    if not visited[neighbor]:
                        visited[neighbor] = True
                        queue.append(neighbor)
            components.append(comp)

    components.sort(key=len, reverse=True)

    regions: list[dict[str, Any]] = []
    face_region_ids = [0] * len(faces)
    for reg_id, f_ids in enumerate(components):
        for fid in f_ids:
            face_region_ids[fid] = reg_id
        regions.append({
            "id": reg_id,
            "name": f"Part {reg_id + 1:03d}",
            "source_face_ids": f_ids,
            "face_count": len(f_ids),
        })

    quad_count = sum(1 for f in faces if len(f) == 4)
    tri_count = sum(1 for f in faces if len(f) == 3)
    ngon_count = sum(1 for f in faces if len(f) > 4)

    report = {
        "group_count": len(regions),
        "face_region_ids": face_region_ids,
        "regions": regions,
        "locked_region_edges": [],
        "candidates": [],
        "diagnostics": {
            "method": method_name,
            "quad_count": quad_count,
            "tri_count": tri_count,
            "ngon_count": ngon_count,
        },
        "mesh_hash": mesh_hash,
        "algorithm": method_name,
        "input_file": input_name,
    }
    skeleton = {"vertices": [], "edges": []}
    return report, skeleton


def _extract_obj_uvs_and_materials(src_path: Path, expected_face_count: int) -> tuple[list[Any], list[str | None]]:
    """Extract per-triangle UV coordinates (vt) and material names (usemtl) from an OBJ file."""
    if src_path.suffix.lower() != ".obj" or not src_path.is_file():
        return [], []
    try:
        vts: list[list[float]] = []
        face_uvs: list[list[list[float]] | None] = []
        face_mtls: list[str | None] = []
        current_mtl: str | None = None

        with src_path.open("r", encoding="utf-8-sig", errors="ignore") as f:
            for raw_line in f:
                line = raw_line.split("#", 1)[0].strip()
                if not line:
                    continue
                parts = line.split()
                cmd = parts[0]
                if cmd == "vt" and len(parts) >= 3:
                    vts.append([round(float(parts[1]), 6), round(float(parts[2]), 6)])
                elif cmd == "usemtl" and len(parts) >= 2:
                    current_mtl = " ".join(parts[1:]).strip()
                elif cmd == "f" and len(parts) >= 4:
                    corners = parts[1:]
                    for k in range(1, len(corners) - 1):
                        tri_specs = (corners[0], corners[k], corners[k + 1])
                        tri_uv: list[list[float]] = []
                        for spec in tri_specs:
                            segs = spec.split("/")
                            if len(segs) >= 2 and segs[1]:
                                vt_idx = int(segs[1])
                                resolved = vt_idx - 1 if vt_idx > 0 else len(vts) + vt_idx
                                if 0 <= resolved < len(vts):
                                    tri_uv.append(vts[resolved])
                        face_uvs.append(tri_uv if len(tri_uv) == 3 else None)
                        face_mtls.append(current_mtl)

        if len(face_uvs) == expected_face_count:
            return face_uvs, face_mtls
    except Exception:
        pass
    return [], []


def _load_obj_with_attributes(src_path: Path) -> tuple[trimesh.Trimesh, list[Any], list[str | None]]:
    """Parse OBJ preserving exact face order alongside per-face corner UVs and materials."""
    v_list: list[list[float]] = []
    vt_list: list[list[float]] = []
    faces_list: list[list[int]] = []
    face_tex_uvs: list[Any] = []
    face_materials: list[str | None] = []
    current_mtl: str | None = None

    with src_path.open("r", encoding="utf-8-sig", errors="ignore") as f:
        for raw_line in f:
            line = raw_line.split("#", 1)[0].strip()
            if not line:
                continue
            parts = line.split()
            cmd = parts[0].lower()
            if cmd == "v" and len(parts) >= 4:
                v_list.append([float(parts[1]), float(parts[2]), float(parts[3])])
            elif cmd == "vt" and len(parts) >= 3:
                vt_list.append([round(float(parts[1]), 6), round(float(parts[2]), 6)])
            elif cmd == "usemtl" and len(parts) >= 2:
                current_mtl = " ".join(parts[1:]).strip()
            elif cmd == "f" and len(parts) >= 4:
                corners = parts[1:]
                for k in range(1, len(corners) - 1):
                    tri_specs = (corners[0], corners[k], corners[k + 1])
                    tri_v: list[int] = []
                    tri_uv: list[list[float]] = []
                    for spec in tri_specs:
                        segs = spec.split("/")
                        v_idx = int(segs[0])
                        v_resolved = v_idx - 1 if v_idx > 0 else len(v_list) + v_idx
                        tri_v.append(v_resolved)
                        if len(segs) >= 2 and segs[1]:
                            vt_idx = int(segs[1])
                            vt_resolved = vt_idx - 1 if vt_idx > 0 else len(vt_list) + vt_idx
                            if 0 <= vt_resolved < len(vt_list):
                                tri_uv.append(vt_list[vt_resolved])
                    faces_list.append(tri_v)
                    face_tex_uvs.append(tri_uv if len(tri_uv) == 3 else None)
                    face_materials.append(current_mtl)

    mesh = trimesh.Trimesh(
        vertices=np.array(v_list, dtype=np.float64),
        faces=np.array(faces_list, dtype=np.int64),
        process=False,
    )
    return mesh, face_tex_uvs, face_materials


def _format_segmentation_payload(
    original_name: str,
    mesh: trimesh.Trimesh | None,
    report: dict[str, Any],
    skel: dict[str, Any],
    src_path: Path | None = None,
    face_tex_uvs: list[Any] | None = None,
    face_materials: list[str | None] | None = None,
    custom_vertices: list[list[float]] | None = None,
    custom_faces: list[list[int]] | None = None,
    custom_normals: list[list[float]] | None = None,
    obj_data: dict[str, Any] | None = None,
    topology_data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble response payload with 3D SEGA / polyhedral segmentation and 2D Kruskal unfolded nets."""
    if custom_vertices is not None and custom_faces is not None:
        verts_list = custom_vertices
        faces_list = custom_faces
        normals_list = custom_normals if custom_normals is not None else []
    elif mesh is not None:
        verts_list = mesh.vertices.tolist()
        faces_list = mesh.faces.tolist()
        normals_list = np.round(mesh.face_normals, 5).tolist()
    else:
        verts_list, faces_list, normals_list = [], [], []

    if topology_data is None and mesh is not None:
        topology_data = mesh.metadata.get('topology_preprocessing')
    if mesh is not None and 'import_face_uvs' in mesh.metadata:
        face_tex_uvs = mesh.metadata['import_face_uvs']
        face_materials = mesh.metadata['import_face_materials']
    manufacturing_edges = obj_data.get('obj_manufacturing', {}).get('edges', []) if obj_data is not None else []
    unfolded = unfold_segmented_parts(
        verts_list, faces_list, report,
        obj_patches=obj_data["obj_patches"] if obj_data is not None else None,
        model_span_mm=obj_data["obj_patch_report"]["model_span_mm"] if obj_data is not None else None,
        seams=[edge['vertex_ids'] for edge in manufacturing_edges if edge['role'] == 'manual_seam'],
        barriers=[edge['vertex_ids'] for edge in manufacturing_edges
                  if edge['role'] == 'topology_barrier' and edge['status'] != 'boundary'],
        planar_tolerance_mm=obj_data['obj_patch_report']['planar_tolerance_mm'] if obj_data is not None else .1,
    )
    if face_tex_uvs is None or face_materials is None:
        face_tex_uvs, face_materials = (
            _extract_obj_uvs_and_materials(src_path, len(faces_list))
            if src_path is not None
            else ([], [])
        )
    payload = {
        "status": "success",
        "fileName": original_name,
        "vertices": verts_list,
        "faces": faces_list,
        "normals": normals_list,
        "face_tex_uvs": face_tex_uvs,
        "face_materials": face_materials,
        "report": report,
        "unfolded": unfolded,
        "skeleton_summary": {
            "nodes": len(skel.get("vertices", [])),
            "edges": len(skel.get("edges", [])),
        },
    }
    if topology_data is not None:
        payload['topology_preprocessing'] = topology_data
        payload['topology_faces'] = faces_list
    if obj_data is not None:
        payload.update({key: value for key, value in obj_data.items() if key.startswith("obj_")})
        payload["face_fold_line_hidden"] = [unfolded["face_fold_line_hidden"].get(str(fid), [False] * len(face)) for fid, face in enumerate(faces_list)]
        payload["face_unfold_cut_reasons"] = [unfolded["face_unfold_cut_reasons"].get(str(fid), [None] * len(face)) for fid, face in enumerate(faces_list)]
    return payload


def _segment_mesh_strict_sega(src_path: Path, original_name: str) -> dict[str, Any]:
    """Import manufacturing faces and natural components without shape segmentation."""
    raw_bytes = src_path.read_bytes()
    mesh_hash = sha256(raw_bytes).hexdigest()
    suffix = src_path.suffix.lower()

    if suffix == ".obj":
        source = parse_obj(raw_bytes)
        original_source_faces = source.source_faces
        prepared = prepare_mesh_topology(source.vertices, source.faces,
                                         [meta['object_id'] for meta in source.metadata])
        source.faces = prepared['faces']
        source.source_faces = [[prepared['vertex_map'][vertex] for vertex in face]
                               for face in original_source_faces]
        obj_data = recognize_obj_manufacturing_patches(source)
        obj_data['obj_original_source_faces'] = original_source_faces
        obj_data['obj_manufacturing']['model_sha256'] = mesh_hash
        report, skel = _build_polyhedral_component_report(
            obj_data["faces"], original_name, mesh_hash, "obj_structure_manufacturing",
            object_ids=[meta["object_id"] for meta in obj_data["obj_face_metadata"]],
        )
        return _format_segmentation_payload(
            original_name, None, report, skel, src_path,
            face_tex_uvs=obj_data["face_tex_uvs"],
            face_materials=obj_data["face_materials"],
            custom_vertices=obj_data["vertices"], custom_faces=obj_data["faces"],
            custom_normals=obj_data["normals"], obj_data=obj_data,
            topology_data=prepared['report'],
        )

    mesh = _load_any_mesh(src_path)
    prepared = prepare_mesh_topology(mesh.vertices.tolist(), mesh.faces.tolist(),
                                     mesh.metadata.get('import_scopes'))
    mesh.faces = np.asarray(prepared['faces'], dtype=np.int64)
    mesh.metadata['topology_preprocessing'] = prepared['report']
    if suffix == ".stl":
        raw_v, raw_f, raw_n = mesh.vertices.tolist(), prepared['faces'], mesh.face_normals.tolist()
        if raw_f and all(len(face) == 3 for face in raw_f):
            merged_f, merged_n, merged_m, merged_uv = merge_coplanar_triangles(
                raw_v, raw_f, raw_n, None, None, threshold_deg=1.0, weld_vertices=False,
            )
            if any(len(face) == 4 for face in merged_f):
                report, skel = _build_polyhedral_component_report(
                    merged_f, original_name, mesh_hash, "coplanar_tris_to_quads_merge",
                )
                return _format_segmentation_payload(
                    original_name, None, report, skel, src_path,
                    face_tex_uvs=merged_uv, face_materials=merged_m,
                    custom_vertices=raw_v, custom_faces=merged_f, custom_normals=merged_n,
                    topology_data=prepared['report'],
                )

    report, skel = _build_unsplit_component_report(
        mesh, original_name, mesh_hash, "MANUAL_SHAPE_SEGMENTATION_ONLY"
    )
    return _format_segmentation_payload(original_name, mesh, report, skel, src_path)


def _segment_current_component(path: Path, timeout_seconds: float):
    # The native Python skeletonizer does not enforce its worker timeout.
    script = (
        "import json,sys; sys.path.insert(0,sys.argv[1]); "
        "from sega.segmentation import segment_file; "
        "mesh,report,skeleton=segment_file(sys.argv[2],timeout_seconds=float(sys.argv[3])); "
        "print(json.dumps({'report':report,'skeleton':skeleton},allow_nan=False))"
    )
    with subprocess.Popen(
        [sys.executable, "-I", "-c", script, str(BACKEND_ROOT), str(path), str(timeout_seconds)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
        start_new_session=os.name != "nt",
    ) as process:
        try:
            stdout, stderr = process.communicate(timeout=timeout_seconds)
        except subprocess.TimeoutExpired as exc:
            try:
                if os.name == "nt":
                    subprocess.run(
                        ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                        capture_output=True, timeout=10, check=False,
                    )
                else:
                    os.killpg(process.pid, signal.SIGKILL)
            finally:
                if process.poll() is None:
                    process.kill()
                process.communicate()
            raise RuntimeError("REQUEST_TIME_BUDGET_EXHAUSTED") from exc
        if process.returncode != 0:
            raise RuntimeError(stderr.strip()[-2000:] or "SEGA analysis process failed")
    result = json.loads(stdout)
    return load_obj(path), result["report"], result["skeleton"]


def segment_current_model(payload: dict[str, Any]) -> dict[str, Any]:
    deadline = time.monotonic() + 120.0
    faces = payload.get("faces")
    if not isinstance(faces, list) or not faces:
        raise ValueError("faces must be a nonempty list")

    def integer(value: Any) -> bool:
        return type(value) is int and abs(value) <= 9007199254740991

    by_id: dict[int, dict[str, Any]] = {}
    parts: dict[str, dict[int | None, list[dict[str, Any]]]] = {}
    indexed_positions: dict[int, tuple[float, ...]] = {}
    for face in faces:
        if not isinstance(face, dict):
            raise ValueError("each face must be an object")
        fid, part = face.get("id"), face.get("partId")
        if not integer(fid) or fid < 0 or fid in by_id:
            raise ValueError("face IDs must be unique nonnegative integers")
        if not isinstance(part, str) or not part:
            raise ValueError("each face requires a partId")
        points = face.get("vertices")
        if not isinstance(points, list) or len(points) < 3:
            raise ValueError("each face requires at least three vertices")
        for point in points:
            if not isinstance(point, list) or len(point) != 3 or any(
                type(c) not in (int, float) or abs(c) > float(np.finfo(np.float64).max) or not math.isfinite(c) for c in point
            ):
                raise ValueError("vertices must contain finite numeric 3D coordinates")
        metadata = face.get("objMetadata")
        is_obj = face.get("objSourceFaceId") is not None or metadata is not None
        object_id = None
        if metadata is not None:
            if not isinstance(metadata, dict) or not integer(metadata.get("object_id")):
                raise ValueError("OBJ metadata requires an integer object_id")
            object_id = metadata["object_id"]
        elif is_obj:
            object_id = 0
        for key in ("objSourceFaceId", "patchId"):
            if face.get(key) is not None and not integer(face[key]):
                raise ValueError(f"{key} must be an integer")
        indices = face.get("vertexIndices")
        if is_obj and indices is None:
            raise ValueError("OBJ faces require original vertexIndices")
        if indices is not None:
            if not isinstance(indices, list) or len(indices) != len(points) or any(
                not integer(index) or index < 0 for index in indices
            ):
                raise ValueError("vertexIndices must match the polygon corners")
            if len(set(indices)) != len(indices):
                raise ValueError("a face cannot repeat a vertex ID")
            for index, point in zip(indices, points):
                position = tuple(point)
                if index in indexed_positions and indexed_positions[index] != position:
                    raise ValueError("one vertex ID has conflicting coordinates")
                indexed_positions[index] = position
        by_id[fid] = face
        parts.setdefault(part, {}).setdefault(object_id, []).append(face)

    locked = payload.get("lockedFaceGroups", [])
    if not isinstance(locked, list):
        raise ValueError("lockedFaceGroups must be a list")
    for group in locked:
        if not isinstance(group, list) or any(not integer(fid) or fid not in by_id for fid in group):
            raise ValueError("lockedFaceGroups contains unknown face IDs")
        if len({by_id[fid]["partId"] for fid in group}) > 1:
            raise ValueError("lockedFaceGroups cannot cross original parts")

    diagnostics = {
        "algorithm": "manual_sega_current_mesh", "branchCount": 0,
        "prunedSpurCount": 0, "candidateCount": 0, "groupCount": 0,
        "cutPolicy": "open", "skeletonNodes": 0, "skeletonEdges": 0,
    }
    groups: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for part_id, objects in parts.items():
        part_faces = [face for rows in objects.values() for face in rows]
        parents = {face["id"]: face["id"] for face in part_faces}

        def root(fid: int) -> int:
            while parents[fid] != fid:
                parents[fid] = parents[parents[fid]]
                fid = parents[fid]
            return fid

        def join(ids: list[int]) -> None:
            if ids:
                first = root(ids[0])
                for fid in ids[1:]:
                    parents[root(fid)] = first

        main_faces: list[int] = []
        reason = None
        for object_faces in objects.values():
            if time.monotonic() >= deadline:
                reason = "REQUEST_TIME_BUDGET_EXHAUSTED"
                break
            vertices: list[list[float]] = []
            vertex_lookup: dict[tuple, int] = {}
            triangles: list[list[int]] = []
            source_ids: list[int] = []
            try:
                for face in object_faces:
                    points = np.asarray(face["vertices"], dtype=np.float64)
                    local = points - points[0]
                    scale = float(np.max(np.abs(local)))
                    if scale == 0:
                        raise ValueError("degenerate polygon")
                    local /= scale
                    normal = np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)
                    if not np.isfinite(normal).all() or np.linalg.norm(normal) <= 1e-14:
                        raise ValueError("degenerate polygon normal")
                    projected = np.delete(local, int(np.argmax(np.abs(normal))), axis=1)
                    polygon_tris = _validate_polygon(projected, 1e-14)
                    polygon = []
                    for corner, point in enumerate(face["vertices"]):
                        indices = face.get("vertexIndices")
                        identity = ("index", indices[corner]) if indices is not None else ("point", *point)
                        if identity not in vertex_lookup:
                            vertex_lookup[identity] = len(vertices)
                            vertices.append(point)
                        polygon.append(vertex_lookup[identity])
                    for tri in polygon_tris:
                        triangles.append([polygon[k] for k in tri])
                        source_ids.append(face["id"])
            except (ValueError, FloatingPointError) as exc:
                reason = f"INVALID_ANALYSIS_POLYGON: {exc}"
                break

            edge_uses: dict[tuple[int, int], list[int]] = {}
            adjacency: list[set[int]] = [set() for _ in triangles]
            for tid, triangle in enumerate(triangles):
                for a, b in zip(triangle, triangle[1:] + triangle[:1]):
                    key = (min(a, b), max(a, b))
                    edge_uses.setdefault(key, []).append(tid)
            for uses in edge_uses.values():
                for tid in uses[1:]:
                    adjacency[uses[0]].add(tid)
                    adjacency[tid].add(uses[0])
            remaining = set(range(len(triangles)))
            components = []
            while remaining:
                start = min(remaining)
                remaining.remove(start)
                queue = deque([start])
                component = []
                while queue:
                    tid = queue.popleft()
                    component.append(tid)
                    for other in sorted(adjacency[tid]):
                        if other in remaining:
                            remaining.remove(other)
                            queue.append(other)
                components.append(sorted(component))
            for component in components:
                component_tris = np.asarray([triangles[tid] for tid in component], dtype=np.int64)
                used, compact = np.unique(component_tris, return_inverse=True)
                mesh = trimesh.Trimesh(
                    vertices=np.asarray(vertices)[used], faces=compact.reshape((-1, 3)), process=False,
                )
                if not mesh.is_watertight:
                    reason = "OPEN_OR_NONMANIFOLD_COMPONENT_KEPT_INTACT"
                    break
                if not mesh.is_winding_consistent:
                    reason = "INCONSISTENT_WINDING_KEPT_INTACT"
                    break
                seconds_left = deadline - time.monotonic()
                if seconds_left <= 0:
                    reason = "REQUEST_TIME_BUDGET_EXHAUSTED"
                    break
                try:
                    with tempfile.TemporaryDirectory(prefix="paperforge_manual_sega_") as tmp:
                        path = _write_clean_obj(mesh, Path(tmp) / "current.obj")
                        seconds_left = deadline - time.monotonic()
                        if seconds_left <= 0:
                            reason = "REQUEST_TIME_BUDGET_EXHAUSTED"
                            break
                        analysed, report, skeleton = _segment_current_component(path, timeout_seconds=seconds_left)
                    if time.monotonic() >= deadline:
                        reason = "REQUEST_TIME_BUDGET_EXHAUSTED"
                        break
                    if not np.array_equal(analysed.vertices, mesh.vertices) or not np.array_equal(analysed.faces, mesh.faces):
                        raise ValueError("analysis geometry correspondence changed")
                    labels = report.get("face_region_ids")
                    if not isinstance(labels, list) or len(labels) != len(component) or any(
                        not integer(label) or label < 0 for label in labels
                    ):
                        raise ValueError("invalid triangle-to-region correspondence")
                    actual_candidates = report.get("candidates", [])
                    diagnostics["candidateCount"] += len(actual_candidates)
                    stats = report.get("diagnostics", {})
                    diagnostics["branchCount"] += int(stats.get("branch_count", 0))
                    diagnostics["prunedSpurCount"] += int(stats.get("pruned_spur_count", 0))
                    diagnostics["skeletonNodes"] += len(skeleton.get("vertices", []))
                    diagnostics["skeletonEdges"] += len(skeleton.get("edges", []))
                    if len(set(labels)) < 2 or not actual_candidates:
                        reason = "NO_SHAPE_CANDIDATES_KEPT_INTACT"
                        break
                    region_faces: dict[int, list[int]] = {}
                    for tid, label in zip(component, labels):
                        region_faces.setdefault(label, []).append(source_ids[tid])
                    for ids in region_faces.values():
                        join(ids)
                    main_faces.extend(region_faces.get(0, []))
                except Exception as exc:
                    reason = f"SEGA_ANALYSIS_FAILED: {exc}"
                    break
            if reason:
                break

        if reason:
            groups.append({"parentPartId": part_id, "faceIds": [f["id"] for f in part_faces], "isMainBody": True})
            skipped.append({"partId": part_id, "reason": reason})
            continue
        join(main_faces)
        # Candidate patches are recognition evidence, not confirmed segmentation locks.
        for object_faces in objects.values():
            atoms: dict[int, list[int]] = {}
            for face in object_faces:
                if face.get("objSourceFaceId") is not None:
                    atoms.setdefault(face["objSourceFaceId"], []).append(face["id"])
            for ids in atoms.values():
                join(ids)
        for ids in locked:
            if ids and by_id[ids[0]]["partId"] == part_id:
                join(ids)
        partitions: dict[int, list[int]] = {}
        for face in part_faces:
            partitions.setdefault(root(face["id"]), []).append(face["id"])
        main_root = root(main_faces[0]) if main_faces else max(partitions, key=lambda fid: len(partitions[fid]))
        for fid, ids in partitions.items():
            groups.append({"parentPartId": part_id, "faceIds": ids, "isMainBody": fid == main_root})
        if len(partitions) == 1:
            skipped.append({"partId": part_id, "reason": "ATOMIC_REGIONS_KEPT_INTACT"})
    diagnostics["groupCount"] = len(groups)
    return {"status": "success", "groups": groups, "diagnostics": diagnostics, "skipped": skipped}


def recognize_current_part_patches(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Patch recognition payload must be an object")
    faces = payload.get("faces")
    if not isinstance(faces, list) or not faces:
        raise ValueError("faces must be a nonempty list")

    def integer(value: Any) -> bool:
        return type(value) is int and 0 <= value <= 9007199254740991

    def positive_number(value: Any) -> bool:
        return type(value) in (int, float) and 0 < value <= float(np.finfo(np.float64).max) and math.isfinite(value)

    mm_per_unit = payload.get("mmPerWorldUnit")
    tolerance = payload.get("planarToleranceMm", 0.1)
    if not positive_number(mm_per_unit) or not positive_number(tolerance):
        raise ValueError("Physical scale and planar tolerance must be positive finite numbers")
    face_ids = set()
    positions: dict[int, list[float]] = {}
    source_groups: dict[tuple[int, int], list[dict[str, Any]]] = {}
    normals = {}
    for face in faces:
        if not isinstance(face, dict) or not integer(face.get("id")) or face["id"] in face_ids:
            raise ValueError("Face IDs must be unique nonnegative integers")
        face_ids.add(face["id"])
        if not isinstance(face.get("partId"), str) or not face["partId"]:
            raise ValueError("Each face requires a partId")
        metadata = face.get("objMetadata")
        if not isinstance(metadata, dict) or not integer(metadata.get("object_id")) or not integer(face.get("objSourceFaceId")):
            raise ValueError("Patch recognition requires complete OBJ source identities")
        points, indices = face.get("vertices"), face.get("vertexIndices")
        if not isinstance(points, list) or len(points) < 3 or not isinstance(indices, list) or len(indices) != len(points):
            raise ValueError("Each polygon requires matching vertices and original vertexIndices")
        if any(not integer(index) for index in indices) or len(set(indices)) != len(indices):
            raise ValueError("Polygon vertex IDs must be distinct nonnegative integers")
        for index, point in zip(indices, points):
            if not isinstance(point, list) or len(point) != 3 or any(
                type(c) not in (int, float) or abs(c) > float(np.finfo(np.float64).max) or not math.isfinite(c) for c in point
            ):
                raise ValueError("Vertices must contain finite numeric 3D coordinates")
            if index in positions and positions[index] != point:
                raise ValueError("One vertex ID has conflicting coordinates")
            positions[index] = point
        local = np.asarray(points, dtype=np.float64) - points[0]
        scale = float(np.max(np.abs(local)))
        if not math.isfinite(scale) or scale <= 0:
            raise ValueError("Degenerate polygon")
        local /= scale
        normal = np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)
        length = float(np.linalg.norm(normal))
        if not math.isfinite(length) or length <= 1e-14:
            raise ValueError("Degenerate polygon normal")
        _validate_polygon(np.delete(local, int(np.argmax(np.abs(normal))), axis=1).tolist(), 1e-14)
        normals[face["id"]] = (normal / length).tolist()
        source_groups.setdefault((metadata["object_id"], face["objSourceFaceId"]), []).append(face)

    ordered = sorted(faces, key=lambda face: face["id"])
    vertex_ids = sorted(positions)
    vertex_index = {vid: index for index, vid in enumerate(vertex_ids)}
    vertices = [positions[vid] for vid in vertex_ids]
    span = float(np.ptp(np.asarray(vertices, dtype=np.float64), axis=0).max())
    model_span_mm = span * mm_per_unit
    if not positive_number(model_span_mm):
        raise ValueError("Current model must have a finite nonzero physical extent")
    source_faces, source_ids, face_sources = [], [], {}
    for (_, source_id), members in sorted(source_groups.items()):
        if len({face["partId"] for face in members}) != 1:
            raise ValueError("An original source face cannot cross parts")
        uses: dict[tuple[int, int], list[tuple[int, int]]] = {}
        for face in members:
            loop = face["vertexIndices"]
            for u, v in zip(loop, loop[1:] + loop[:1]):
                uses.setdefault(tuple(sorted((u, v))), []).append((u, v))
        boundary = []
        for edge_uses in uses.values():
            if len(edge_uses) == 1:
                boundary.append(edge_uses[0])
            elif len(edge_uses) != 2 or edge_uses[0] != edge_uses[1][::-1]:
                raise ValueError("Original source face has invalid internal triangulation")
        outgoing = dict(boundary)
        if len(outgoing) != len(boundary) or len({v for _, v in boundary}) != len(boundary) or len(boundary) < 3:
            raise ValueError("Original source face must have one simple boundary")
        loop, current = [], min(outgoing)
        while current not in loop:
            loop.append(current)
            if current not in outgoing:
                raise ValueError("Original source boundary is open")
            current = outgoing[current]
        if current != loop[0] or len(loop) != len(boundary):
            raise ValueError("Original source face has disconnected boundaries")
        source_index = len(source_faces)
        source_faces.append([vertex_index[vid] for vid in loop])
        source_ids.append(source_id)
        for face in members:
            face_sources[face["id"]] = source_index

    seams = payload.get("seamEdges", [])
    if not isinstance(seams, list) or any(
        not isinstance(edge, list) or len(edge) != 2 or any(not integer(vid) or vid not in vertex_index for vid in edge)
        for edge in seams
    ):
        raise ValueError("Manual seams require pairs of original vertex IDs")
    mesh = ObjMesh(
        vertices=vertices,
        faces=[[vertex_index[vid] for vid in face["vertexIndices"]] for face in ordered],
        normals=[normals[face["id"]] for face in ordered],
        face_uvs=[None] * len(ordered), materials=[None] * len(ordered),
        sources=[face_sources[face["id"]] for face in ordered],
        metadata=[dict(face["objMetadata"]) for face in ordered],
        source_faces=source_faces, source_uvs=[[] for _ in source_faces], warnings=[], span=span,
        part_ids=[face["partId"] for face in ordered],
    )
    result = partition_obj_manufacturing_patches(
        mesh, PartitionParameters(planar_tolerance_mm=tolerance), model_span_mm=model_span_mm,
        seam_edges=[(vertex_index[u], vertex_index[v]) for u, v in seams],
    )
    structured = result["structured"]
    for patch in structured["patches"]:
        patch["face_ids"] = [ordered[index]["id"] - 1 for index in patch["face_ids"]]
        patch["source_face_ids"] = sorted({source_ids[index] for index in patch["source_face_ids"]})
        for loop in patch["boundary_loops"]:
            loop["vertex_ids"] = [vertex_ids[index] for index in loop["vertex_ids"]]
        patch["diagnostics"]["boundary_branch_vertex_ids"] = [
            vertex_ids[index] for index in patch["diagnostics"]["boundary_branch_vertex_ids"]
        ]
    for edge in structured["edges"]:
        edge["vertex_ids"] = [vertex_ids[index] for index in edge["vertex_ids"]]
        edge["face_ids"] = [ordered[index]["id"] - 1 for index in edge["face_ids"]]
        edge["halfedges"] = [[ordered[fid]["id"] - 1, vertex_ids[u], vertex_ids[v]] for fid, u, v in edge["halfedges"]]
    manufacturing = {
        "schema_version": 1, "status": result["status"], "model_span_mm": model_span_mm,
        "parameters": result["parameters"], "network_summary": result["network_summary"],
        "patches": structured["patches"], "edges": structured["edges"],
        "summary": {**structured["summary"], "recognition_scope": "current_parts",
                    "part_count": len(set(mesh.part_ids)),
                    "part_boundary_edge_count": sum(edge["status"] == "part_boundary" for edge in structured["edges"])},
    }
    patches = {patch["id"]: patch for patch in manufacturing["patches"]}
    return {
        "status": "success", "objManufacturing": manufacturing,
        "assignments": [{"faceId": face["id"], "patchId": pid, "patchKind": patches[pid]["kind"],
                         "patchToleranceMm": tolerance}
                        for face, pid in zip(ordered, structured["face_patch_ids"])],
    }


def segment_sample_model(
    force_realtime: bool = False,
    file_name: str = "柴犬 SHIBA-SEGA.obj",
    prefer_active_upload: bool = True,
) -> dict[str, Any]:
    """Run segmentation on the active uploaded model if one exists, otherwise on the bundled Shiba dog model."""
    if prefer_active_upload and ACTIVE_META_FILE.is_file():
        try:
            meta = json.loads(ACTIVE_META_FILE.read_text(encoding="utf-8"))
            active_path = ACTIVE_UPLOAD_DIR / meta["stored_file"]
            if active_path.is_file():
                return _segment_mesh_strict_sega(active_path, meta.get("original_name", file_name))
        except Exception:
            pass

    if not force_realtime and DEFAULT_DOG_OBJ.is_file() and DEFAULT_DOG_RESULT.is_file():
        mesh = load_obj(DEFAULT_DOG_OBJ, require_closed=False)
        report = json.loads(DEFAULT_DOG_RESULT.read_text(encoding="utf-8"))
        skel = (
            json.loads(DEFAULT_DOG_SKELETON.read_text(encoding="utf-8"))
            if DEFAULT_DOG_SKELETON.is_file()
            else {"vertices": [], "edges": []}
        )
        return _format_segmentation_payload(file_name, mesh, report, skel)

    mesh, report, skel = segment_file(DEFAULT_DOG_OBJ, timeout_seconds=120.0)
    return _format_segmentation_payload(file_name, mesh, report, skel)


def segment_uploaded_file(file_path: Path, original_name: str) -> dict[str, Any]:
    """Persist and import the uploaded model without automatic shape segmentation."""
    ACTIVE_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    suffix = file_path.suffix or ".obj"
    stored_name = f"current_upload{suffix}"
    stored_path = ACTIVE_UPLOAD_DIR / stored_name
    if file_path.resolve() != stored_path.resolve():
        shutil.copy2(file_path, stored_path)
    ACTIVE_META_FILE.write_text(
        json.dumps({"stored_file": stored_name, "original_name": original_name}, ensure_ascii=False),
        encoding="utf-8",
    )
    return _segment_mesh_strict_sega(stored_path, original_name)
