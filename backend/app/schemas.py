"""Pydantic schemas for PAPERFORGE Backend API."""
from __future__ import annotations

from typing import Any
from pydantic import BaseModel, Field


class ActionRequest(BaseModel):
    action: str = Field(..., description="Operation name: sega_segment, segment_current, recognize_part_patches, remesh, unfold, quality_check, export_pdf")
    payload: dict[str, Any] = Field(default_factory=dict)


class SkeletonSummary(BaseModel):
    nodes: int
    edges: int


class SegaSegmentationResponse(BaseModel):
    status: str = "success"
    fileName: str
    vertices: list[list[float]]
    faces: list[list[int]]
    normals: list[list[float]]
    report: dict[str, Any]
    skeleton_summary: SkeletonSummary
