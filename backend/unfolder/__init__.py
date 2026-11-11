"""Pure Python 2D/3D mesh unfolding, glue tab generation, and page layout engine."""

from .geom import Rigid2D, bbox, polygons_overlap
from .unfold import (
    KIND_BOUNDARY,
    KIND_CUT,
    KIND_FOLD,
    EdgeInfo,
    Face,
    Island,
    UnfoldResult,
    edge_key,
    unfold,
)
from .layout import Layout, Placement, Tab, build_tabs, compute_layout, fold_kind
from .part_unfolder import unfold_segmented_parts
from .coplanar_merge import merge_coplanar_triangles, parse_obj_polyhedral

__all__ = [
    "KIND_BOUNDARY",
    "KIND_CUT",
    "KIND_FOLD",
    "EdgeInfo",
    "Face",
    "Island",
    "Layout",
    "Placement",
    "Rigid2D",
    "Tab",
    "UnfoldResult",
    "bbox",
    "build_tabs",
    "compute_layout",
    "edge_key",
    "fold_kind",
    "polygons_overlap",
    "unfold",
    "unfold_segmented_parts",
    "merge_coplanar_triangles",
    "parse_obj_polyhedral",
]
