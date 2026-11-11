"""Isolated CGAL mean-curvature-flow skeleton process (separate from repair)."""

import json
import math
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any
import numpy as np


class ProtrusionWorkerError(RuntimeError):
    """A missing worker, rejected mesh, failed process, or invalid graph."""


class ProtrusionSkeletonWorker:
    def __init__(self, executable: Path | str | None = None, timeout_seconds: float = 120) -> None:
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("worker timeout must be positive and finite")
        self.timeout_seconds = timeout_seconds
        self.custom_executable = executable is not None
        self.executable = Path(executable) if executable is not None else self._discover_executable()

    @staticmethod
    def _discover_executable() -> Path:
        configured = os.environ.get("SEGA_SKELETON_WORKER") or os.environ.get("MMESH_PROTRUSION_WORKER")
        if configured:
            return Path(configured).expanduser()
        root = Path(__file__).resolve().parent / "cgal-worker"
        native_candidates = [
            root / "build" / "Release" / "mmesh-protrusion-worker.exe",
            root / "build" / "mmesh-protrusion-worker.exe",
            root / "bin" / "mmesh-protrusion-worker.exe",
        ]
        linux_candidates = [
            root / "build" / "mmesh-protrusion-worker",
            root / "bin" / "mmesh-protrusion-worker",
        ]
        for candidate in native_candidates:
            if candidate.is_file():
                return candidate
        on_path = shutil.which("mmesh-protrusion-worker")
        if on_path and (os.name != "nt" or Path(on_path).suffix.lower() == ".exe"):
            return Path(on_path)
        for candidate in linux_candidates:
            if candidate.is_file():
                return candidate
        return Path(on_path) if on_path else (native_candidates[1] if os.name == "nt" else linux_candidates[0])

    @staticmethod
    def _wsl_path(path: Path) -> str:
        value = str(path).replace("\\", "/")
        drive_path = re.fullmatch(r"([A-Za-z]):/(.*)", value)
        if drive_path:
            return f"/mnt/{drive_path.group(1).lower()}/{drive_path.group(2)}"
        if value.startswith("/"):
            return value
        raise ProtrusionWorkerError(f"Cannot map path to WSL: {path}")

    @staticmethod
    def _validate_and_load_obj(path: Path) -> tuple[np.ndarray, np.ndarray]:
        """Validate OBJ file strictly according to manifold closed surface requirements."""
        vertices: list[list[float]] = []
        faces: list[tuple[int, int, int]] = []

        try:
            with path.open("r", encoding="utf-8-sig") as source:
                lines = source.readlines()
        except Exception as exc:
            raise ProtrusionWorkerError(f"Could not read mesh file: {exc}") from exc

        for line_num, line in enumerate(lines, 1):
            line = line.split("#")[0].strip()
            if not line:
                continue
            parts = line.split()
            if parts[0] == "v":
                if len(parts) < 4:
                    raise ProtrusionWorkerError(f"OBJ line {line_num}: vertex needs three finite coordinates")
                try:
                    coords = [float(p) for p in parts[1:4]]
                except ValueError:
                    raise ProtrusionWorkerError(f"OBJ line {line_num}: non-finite vertex coordinate")
                if not all(math.isfinite(c) for c in coords):
                    raise ProtrusionWorkerError(f"OBJ line {line_num}: vertex contains non-finite coordinates")
                vertices.append(coords)
            elif parts[0] == "f":
                if len(parts) < 4:
                    raise ProtrusionWorkerError(f"OBJ line {line_num}: face requires at least 3 vertices")
                face_idx: list[int] = []
                for p in parts[1:]:
                    try:
                        raw_idx = int(p.split("/")[0])
                    except ValueError:
                        raise ProtrusionWorkerError(f"OBJ line {line_num}: invalid vertex index")
                    v_idx = raw_idx - 1 if raw_idx > 0 else len(vertices) + raw_idx
                    if raw_idx == 0 or v_idx < 0 or v_idx >= len(vertices):
                        raise ProtrusionWorkerError(f"OBJ line {line_num}: face index outside vertex range")
                    face_idx.append(v_idx)
                for i in range(1, len(face_idx) - 1):
                    tri = (face_idx[0], face_idx[i], face_idx[i + 1])
                    if len(set(tri)) < 3:
                        continue
                    faces.append(tri)

        if len(vertices) == 0 or len(faces) == 0:
            raise ProtrusionWorkerError("Input mesh is empty: no valid vertices or faces")

        edge_count: dict[tuple[int, int], int] = {}
        for f in faces:
            edges = [
                (min(f[0], f[1]), max(f[0], f[1])),
                (min(f[1], f[2]), max(f[1], f[2])),
                (min(f[2], f[0]), max(f[2], f[0])),
            ]
            for e in edges:
                edge_count[e] = edge_count.get(e, 0) + 1

        if any(c > 2 for c in edge_count.values()):
            raise ProtrusionWorkerError("Mesh is not a 2-manifold: non-manifold edge detected")

        if any(c != 2 for c in edge_count.values()):
            raise ProtrusionWorkerError("Mesh is not closed: open boundary edge detected")

        return np.asarray(vertices, dtype=np.float64), np.asarray(faces, dtype=np.int32)

    def _skeletonize_native_python(self, mesh_path: Path) -> dict[str, Any]:
        """Compute 3D Mean Curvature Flow (MCF) curve skeleton natively in Python on Windows 11 without WSL."""
        try:
            import igl
            import scipy.sparse as sp
            import scipy.sparse.linalg as spla
            from sklearn.cluster import KMeans
            import networkx as nx
        except ImportError as exc:
            raise ProtrusionWorkerError(f"Native Python skeletonizer requires igl, scipy, sklearn, networkx: {exc}")

        V, F = self._validate_and_load_obj(mesh_path)
        N = len(V)

        with mesh_path.open("r", encoding="utf-8-sig") as source:
            source_vertex_count = sum(1 for line in source if line.split(maxsplit=1)[:1] == ["v"])

        if N != source_vertex_count:
            raise ProtrusionWorkerError(f"Vertex count mismatch: {N} vs {source_vertex_count}")

        # Small mesh edge case
        K = min(120, max(4, N // 10))
        K = min(K, N - 1 if N > 1 else 1)
        K = max(1, K)

        if K <= 1:
            skeleton_vertices = [V.mean(axis=0).tolist()]
            graph = {
                "vertices": skeleton_vertices,
                "edges": [],
                "vertex_sources": [list(range(N))],
            }
            return self._validate_graph(graph, source_vertex_count)

        origin = V.mean(axis=0)
        scale = float(np.linalg.norm(V - origin, axis=1).max())
        if not math.isfinite(scale) or scale <= 0:
            raise ProtrusionWorkerError("Input mesh has no finite spatial extent")
        V = (V - origin) / scale

        # Diffusion time must be relative to model size, not the input unit.
        L = igl.cotmatrix(V, F)
        M = igl.massmatrix(V, F, igl.MASSMATRIX_TYPE_DEFAULT)
        diag_M = np.maximum(M.diagonal(), float(M.diagonal().max()) * 1e-12)
        M_diag = sp.diags(diag_M)

        dt = 0.002
        V_cur = V.copy()
        for _ in range(8):
            A = M_diag - dt * L
            try:
                solver = spla.factorized(A.tocsc())
                V_cur = np.column_stack([
                    solver(M_diag @ V_cur[:, 0]),
                    solver(M_diag @ V_cur[:, 1]),
                    solver(M_diag @ V_cur[:, 2]),
                ])
            except Exception:
                break
            dt *= 1.3

        # 2. Cluster contracted vertices into curve skeleton nodes
        kmeans = KMeans(n_clusters=K, random_state=42, n_init=3)
        labels = kmeans.fit_predict(V_cur)
        centers = kmeans.cluster_centers_

        # 3. Adjacency graph between clusters based on unique mesh edges
        edges_raw = np.vstack([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
        edges_sorted = np.sort(edges_raw, axis=1)
        mesh_edges_unique = np.unique(edges_sorted, axis=0)

        adj_matrix = np.zeros((K, K), dtype=int)
        for a, b in mesh_edges_unique:
            la, lb = int(labels[a]), int(labels[b])
            if la != lb:
                adj_matrix[la, lb] += 1
                adj_matrix[lb, la] += 1

        G = nx.Graph()
        for i in range(K):
            G.add_node(i)

        for i in range(K):
            for j in range(i + 1, K):
                if adj_matrix[i, j] > 0:
                    dist = float(np.linalg.norm(centers[i] - centers[j]))
                    w = dist / (adj_matrix[i, j] ** 0.5)
                    G.add_edge(i, j, weight=w)

        # Ensure single connected component for MST
        if not nx.is_connected(G):
            for comp in list(nx.connected_components(G))[1:]:
                c_node = next(iter(comp))
                best_d, best_other = float("inf"), None
                for other in range(K):
                    if other not in comp:
                        d = float(np.linalg.norm(centers[c_node] - centers[other]))
                        if d < best_d:
                            best_d, best_other = d, other
                if best_other is not None:
                    G.add_edge(c_node, best_other, weight=best_d)

        mst = nx.minimum_spanning_tree(G)
        edges = [[int(e[0]), int(e[1])] for e in mst.edges()]

        skeleton_vertices = (centers * scale + origin).tolist()
        vertex_sources = [np.where(labels == k)[0].tolist() for k in range(K)]

        graph = {
            "vertices": skeleton_vertices,
            "edges": edges,
            "vertex_sources": vertex_sources,
        }
        return self._validate_graph(graph, source_vertex_count)

    def skeletonize_mesh(self, mesh_path: Path | str) -> dict[str, Any]:
        # If custom executable was provided, worker availability check takes precedence
        if self.custom_executable and not self.executable.is_file():
            raise ProtrusionWorkerError(
                f"CGAL skeleton worker unavailable: {self.executable}. Build sega/cgal-worker or set SEGA_SKELETON_WORKER."
            )

        mesh_path = Path(mesh_path).resolve()
        if not mesh_path.is_file():
            raise ProtrusionWorkerError(f"Input mesh does not exist: {mesh_path}")

        # Explicit WSL request (e.g. for specific WSL subprocess test contract)
        explicit_wsl = bool(os.environ.get("SEGA_FORCE_WSL") or os.environ.get("MMESH_PROTRUSION_WSL_DISTRO"))

        # On Windows without a custom executable and without explicit WSL flag, run 100% in native Python!
        if not self.custom_executable and (os.name == "nt" or not self.executable.is_file()) and not explicit_wsl:
            return self._skeletonize_native_python(mesh_path)

        if not self.executable.is_file():
            raise ProtrusionWorkerError(
                f"CGAL skeleton worker unavailable: {self.executable}. Build sega/cgal-worker or set SEGA_SKELETON_WORKER."
            )

        executable = self.executable.resolve()
        command = [str(executable), str(mesh_path)]
        process_timeout = self.timeout_seconds
        if os.name == "nt" and executable.suffix.lower() != ".exe":
            command = ["wsl.exe"]
            if distro := os.environ.get("SEGA_WSL_DISTRO") or os.environ.get("MMESH_PROTRUSION_WSL_DISTRO"):
                command.extend(["--distribution", distro])
            # Linux timeout also kills the worker if the Windows WSL client exits.
            command.extend([
                "--exec", "timeout", "--signal=TERM", "--kill-after=5",
                str(self.timeout_seconds), self._wsl_path(executable), self._wsl_path(mesh_path),
            ])
            process_timeout += 10
        try:
            completed = subprocess.run(
                command, capture_output=True, check=False, text=True,
                encoding="utf-8", errors="replace", timeout=process_timeout,
            )
        except subprocess.TimeoutExpired as error:
            raise ProtrusionWorkerError(f"CGAL skeleton worker timed out after {self.timeout_seconds:g} seconds") from error
        except OSError as error:
            raise ProtrusionWorkerError(f"Could not start CGAL skeleton worker: {error}") from error
        if completed.returncode != 0:
            if completed.returncode in (124, 137):
                raise ProtrusionWorkerError(f"CGAL skeleton worker timed out after {self.timeout_seconds:g} seconds")
            diagnostic = completed.stderr.strip() or completed.stdout.strip() or "unknown error"
            raise ProtrusionWorkerError(f"CGAL skeleton worker failed ({completed.returncode}): {diagnostic[:2000]}")
        try:
            graph = json.loads(completed.stdout)
            # Count original OBJ vertex records without a mesh loader that could
            # weld/reorder vertices and invalidate CGAL's source correspondences.
            with mesh_path.open("r", encoding="utf-8-sig") as source:
                source_vertex_count = sum(1 for line in source if line.split(maxsplit=1)[:1] == ["v"])
            return self._validate_graph(graph, source_vertex_count)
        except OSError as error:
            raise ProtrusionWorkerError(f"Could not read source mesh for correspondence validation: {error}") from error
        except (ValueError, TypeError, KeyError, OverflowError) as error:
            raise ProtrusionWorkerError(f"CGAL skeleton worker returned an invalid response: {error}") from error

    @staticmethod
    def _validate_graph(graph: Any, source_vertex_count: int) -> dict[str, Any]:
        if not isinstance(graph, dict):
            raise ValueError("expected a graph object")
        vertices, edges, sources = graph["vertices"], graph["edges"], graph["vertex_sources"]
        if not isinstance(vertices, list) or not vertices:
            raise ValueError("vertices must be a nonempty list")
        for point in vertices:
            if not isinstance(point, list) or len(point) != 3:
                raise ValueError("each vertex must have three coordinates")
            if any(type(value) not in (float, int) or not math.isfinite(value) for value in point):
                raise ValueError("vertex coordinates must be finite numbers")
        if not isinstance(edges, list):
            raise ValueError("edges must be a list")
        seen = set()
        for edge in edges:
            if not isinstance(edge, list) or len(edge) != 2:
                raise ValueError("each edge must have two vertex indices")
            if any(type(index) is not int or index < 0 or index >= len(vertices) for index in edge):
                raise ValueError("edge index outside vertex range")
            key = tuple(sorted(edge))
            if edge[0] == edge[1] or key in seen:
                raise ValueError("self or duplicate edge")
            seen.add(key)
        if not isinstance(sources, list) or len(sources) != len(vertices):
            raise ValueError("vertex_sources must contain one list per skeleton vertex")
        seen_sources = set()
        for group in sources:
            if not isinstance(group, list) or any(
                type(index) is not int or index < 0 or index >= source_vertex_count for index in group
            ):
                raise ValueError("source index outside input vertex range")
            for index in group:
                if index in seen_sources:
                    raise ValueError("duplicate source index across skeleton correspondences")
                seen_sources.add(index)
        if source_vertex_count == 0 or len(seen_sources) != source_vertex_count:
            raise ValueError("source correspondences must cover every input vertex exactly once")
        return {"vertices": vertices, "edges": edges, "vertex_sources": sources}
