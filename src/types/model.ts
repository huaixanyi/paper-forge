import { HardwareSocket } from './hardwareFitting';
import type { MeshTopologyPreprocessingReport } from '@/utils/meshPreprocessing';

export type PartId = string;

export interface SegaDiagnostics {
  topologyPreprocessing?: MeshTopologyPreprocessingReport;
  algorithm: string;
  branchCount: number;
  prunedSpurCount: number;
  candidateCount: number;
  groupCount: number;
  cutPolicy: string;
  meshHash?: string;
  skeletonNodes?: number;
  skeletonEdges?: number;
}

export type FoldEdgeKind = 'cut' | 'mountain' | 'valley' | 'flat';

export interface CarvedHoleRecord {
  id: string;
  center: [number, number, number];
  radiusMm: number;
  deletedFaceIds: number[];
  boundaryVertices?: [number, number, number][];
}

export interface PdoMaterialMeta {
  index: number;
  name: string;
  safeName: string;
  ambient: number[];
  diffuse: number[];
  specular: number[];
  rawFloats?: number[];
  hasImage: boolean;
  imageWidth?: number;
  imageHeight?: number;
  imageBase64?: string | null;
}

export interface PdoMeta {
  formatVersion: number;
  subVersion: number;
  creator?: string;
  center3D?: [number, number, number];
  worldScale?: number;
  pdoScale?: number;
  quadCount?: number;
  triCount?: number;
  ngonCount?: number;
  materials?: PdoMaterialMeta[];
}

export interface PdoImportedProjectPayload {
  status: string;
  modelName: string;
  modelStats: {
    originalFaces: number;
    simplifiedFaces?: number;
    vertices: number;
    parts: number;
    sheets: number;
    dimensionsMm: { x: number; y: number; z: number };
  };
  faces: FaceData[];
  islands: IslandData[];
  parts: PartInfo[];
  paperConfig: {
    size: 'A4' | 'A3' | 'Letter';
    orientation: 'landscape' | 'portrait';
    marginMm: number;
    widthMm: number;
    heightMm: number;
  };
  flapWidthMm?: number;
  smoothThresholdDeg?: number;
  textureUrl: string | null;
  mtlMaterials: Record<string, MtlMaterialDef>;
  segaDiagnostics?: SegaDiagnostics | null;
  pdoMeta?: PdoMeta | null;
}

export interface ImportedModelSnapshot {
  modelName: string;
  isUnfolded?: boolean;
  pdoMeta?: PdoMeta | null;
  modelStats: {
    originalFaces: number;
    vertices: number;
    dimensions: string;
    dimensionsMm: { x: number; y: number; z: number };
    initialDimensionsMm?: { x: number; y: number; z: number };
  };
  faces: FaceData[];
  rawOriginalFaces?: FaceData[];
  parts: PartInfo[];
  islands: IslandData[];
  segaDiagnostics: SegaDiagnostics | null;
  objManufacturing?: ObjManufacturingData | null;
  objRegionToleranceMm?: number;
  objRegionReport?: ObjRegionReport | null;
  textureUrl: string | null;
  texturePreset: string;
  materialFileName: string | null;
  mtlMaterials: Record<string, MtlMaterialDef>;
  materials: {
    furMain: string;
    earInner: string;
    eye: string;
    nose: string;
  };
  quality?: QualityReport;
}

export interface EditorHistoryStep {
  id: string;
  description: string;
  timestamp: number;
  faces: FaceData[];
  islands: IslandData[];
  parts: PartInfo[];
  segaDiagnostics?: SegaDiagnostics | null;
  unfoldHistory?: UnfoldHistoryItem[];
  modelStats: {
    originalFaces: number;
    vertices: number;
    dimensions: string;
    dimensionsMm: { x: number; y: number; z: number };
    initialDimensionsMm?: { x: number; y: number; z: number };
  };
  customSeamKeys: string[];
  customSeamSegments: [[number, number, number], [number, number, number]][];
  deletedEyeFaceIds: number[];
  carvedHoles: CarvedHoleRecord[];
  deletedFacesBackup: { timestamp: number; faces: FaceData[]; description: string; carvedHoleIds?: string[] }[];
  unfoldVariant: number;
  isUnfolded: boolean;
  activeStep: number;
  objManufacturing?: ObjManufacturingData | null;
  objRegionToleranceMm?: number;
  objRegionReport?: ObjRegionReport | null;
  quality?: QualityReport;
  hardwareSockets?: HardwareSocket[];
}

export interface MtlMaterialDef {
  name: string;
  kdColor?: string; // hex color from Kd r g b
  mapKd?: string;   // texture filename from map_Kd
}

export type ObjPatchKind = 'planar' | 'curved';

export type ObjUnfoldCutReason = 'boundary' | 'manual_seam' | 'topology_barrier' | 'cycle_opening' | 'overlap' | 'geometry_mismatch' | 'size_limit' | 'part_boundary' | 'bottleneck_split';

export interface ObjManufacturingPatch {
  id: number;
  part_id?: PartId;
  face_ids: number[];
  source_face_ids: number[];
  object_ids: number[];
  kind: ObjPatchKind;
  confidence: number;
  boundary_loops: {
    vertex_ids: number[];
    edge_ids: number[];
    length_mm: number;
    planar_role: 'outer' | 'hole' | 'unknown';
  }[];
  guide_edge_ids: number[];
  diagnostics: Record<string, unknown>;
}

export interface ObjManufacturingEdge {
  id: number;
  vertex_ids: [number, number];
  face_ids: number[];
  status: string;
  role: string;
  confidence: number;
  patch_ids: number[];
  is_partition_boundary: boolean;
}

export interface ObjManufacturingData {
  schema_version: 1;
  status: 'experimental_pending_network_review' | 'invalidated';
  invalidation_reason?: string;
  model_span_mm: number;
  model_sha256?: string;
  parameters: Record<string, number>;
  network_summary: Record<string, unknown>;
  patches: ObjManufacturingPatch[];
  edges: ObjManufacturingEdge[];
  summary: Record<string, unknown>;
}

export interface ObjPatchRecognitionReport {
  method?: string;
  status?: string;
  kind_counts?: Partial<Record<ObjPatchKind, number>>;
  source_face_count: number;
  working_face_count: number;
  patch_count: number;
  model_span_mm: number;
  planar_tolerance_mm: number;
  warnings: string[];
}

export interface ObjFaceMetadata {
  object_id: number;
  object_name: string | null;
  groups: string[];
  smoothing_group: string | null;
}

export interface PolygonFaceData {
  id: number;
  objSourceFaceId?: number;
  objMetadata?: ObjFaceMetadata;
  patchId?: number;
  patchKind?: ObjPatchKind;
  patchToleranceMm?: number;
  foldLineHidden?: boolean[];
  unfoldCutReasons?: (ObjUnfoldCutReason | null)[];
  partId: PartId;
  islandId: number;
  vertexIndices?: number[]; // Global vertex indices in 3D mesh (supports 3, 4, 5+ vertices)
  topologyVertexIndices?: number[];
  vertices: [number, number, number][]; // 3D coordinates (supports 3, 4, 5+ for Quads/N-gons)
  uv2D: [number, number][]; // 2D unfolded coordinates (supports 3, 4, 5+)
  texUV?: [number, number][]; // 3D texture UV coordinates from OBJ vt
  materialName?: string; // OBJ usemtl material name
  edgeTypes?: FoldEdgeKind[]; // Per-edge fold/cut classification (length = N)
  edgeAngles?: number[]; // Dihedral angle in degrees for the N edges (0°~180°)
  edgeLabels?: (string | null)[]; // Global pair ID stamps (e.g. '#01', '#12')
  normal: [number, number, number];
  color: string;
  isSeam?: boolean;
}

export type FaceData = PolygonFaceData;

export interface EdgeData {
  id: string; // e.g. "f1_v0_v1"
  faceA: number;
  faceB?: number;
  isSeam: boolean;
  foldType: 'mountain' | 'valley' | 'cut' | 'flat';
  angle: number; // dihedral angle
  pairCode?: string; // e.g. "A3" <-> "B7"
}

export interface IslandFlap {
  edgeId: string;
  points: [number, number][];
  resizeReference?: { edgeLength: number; depths: number[] };
  label: string;
  pairId?: number;
  faceId?: number;
  edgeIdx?: number;
  targetFaceId?: number | null;
  targetEdgeIdx?: number | null;
  targetIslandId?: number;
}

export interface ObjRegionCertificate {
  schemaVersion: 1;
  mode: 'rigid' | 'bounded';
  toleranceMm: number;
  relativeStrainLimit: number;
  maxPairErrorMm: number;
  maxRelativeStrain: number;
  maxShapeChangeMm: number;
  sourcePatchIds: number[];
  polygons: { faceId: number; points: [number, number][] }[];
  retainedEdges: string[];
}

export interface ObjRegionReport {
  toleranceMm: number;
  proposedRegions: number;
  rigidRegions: number;
  boundedRegions: number;
  rejectedRegions: number;
  ambiguousBoundaries: number;
  restoredCertificates: number;
  maxPairErrorMm: number;
}

export interface IslandData {
  objRegion?: ObjRegionCertificate;
  id: number;
  partId: PartId;
  name: string;
  faceIds: number[];
  color: string;
  pageIndex: number;
  position: { x: number; y: number };
  rotation: number; // degrees
  scale: number;
  bounds: { width: number; height: number };
  flaps: IslandFlap[];
}

export interface PartInfo {
  id: PartId;
  name: string;
  codeName?: string; // e.g. "Part 001"
  color: string;
  faceCount: number;
  visible: boolean;
  confidence?: number;
  isMainBody?: boolean;
  boundaryEdges?: [[number, number, number], [number, number, number]][];
}

export interface QualityIssue {
  id: string;
  type: 'acute_angle' | 'overlap' | 'small_face' | 'non_manifold';
  severity: 'warning' | 'error';
  title: string;
  description: string;
  faceId?: number;
  islandId?: number;
  fixed: boolean;
}

export interface QualityStats {
  smallFaceCount: number;
  under4mmFaceCount: number;
  minPhysicalEdgeMm: number;
  acuteAngleCount: number;
  minAngleDeg: number;
  overlapCount: number;
  totalFaces: number;
  totalIslands: number;
}

export interface QualityReport {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  warningCount: number;
  errorCount: number;
  issues: QualityIssue[];
  stats?: QualityStats;
}

export interface ProjectItem {
  id: string;
  title: string;
  code: string;
  category: string;
  faceCount: number;
  sheetCount: number;
  sheetSize: string;
  version: string;
  status: 'completed' | 'in_progress' | 'pending';
  lastModified: string;
  thumbnailUrl?: string;
  tags: string[];
}

export interface HistorySnapshot {
  id: string;
  version: string;
  description: string;
  timestamp: string;
  faceCount: number;
  islandCount: number;
  isCurrent?: boolean;
}

export interface UnfoldHistoryItem {
  parts?: PartInfo[];
  segaDiagnostics?: SegaDiagnostics | null;
  id: string;
  version: string;
  timestamp: string;
  strategyLabel: string;
  flapWidthMm: number;
  islandCount: number;
  objManufacturing?: ObjManufacturingData | null;
  objRegionToleranceMm?: number;
  objRegionReport?: ObjRegionReport | null;
  modelStats?: EditorHistoryStep['modelStats'];
  customSeamKeys?: string[];
  customSeamSegments?: [[number, number, number], [number, number, number]][];
  faces: FaceData[];
  islands: IslandData[];
}

export interface PaperConfig {
  size: 'A4' | 'A3' | 'Letter';
  widthMm: number;
  heightMm: number;
  orientation: 'landscape' | 'portrait';
  thicknessGsm: number;
  flapWidthMm: number;
  scalePercent: number;
  marginMm: number;
}

export interface DiskProjectData {
  id: string; // 16-character unique work index, e.g. "4a3e1b1ae2976bbc"
  title: string;
  code: string;
  createdAt: string;
  updatedAt: string;
  activeStep: number;
  hasModel: boolean;
  isUnfolded: boolean;
  modelName: string;
  modelStats: {
    originalFaces: number;
    vertices: number;
    dimensions: string;
    dimensionsMm: { x: number; y: number; z: number };
    initialDimensionsMm?: { x: number; y: number; z: number };
  };
  faces: FaceData[];
  islands: IslandData[];
  parts: PartInfo[];
  segaDiagnostics: SegaDiagnostics | null;
  objManufacturing?: ObjManufacturingData | null;
  objRegionToleranceMm?: number;
  objRegionReport?: ObjRegionReport | null;
  quality: QualityReport;
  hasAutoRepaired: boolean;
  paperConfig: PaperConfig;
  materials: {
    furMain: string;
    earInner: string;
    eye: string;
    nose: string;
  };
  textureUrl: string | null;
  texturePreset: string;
  materialFileName: string | null;
  mtlMaterials: Record<string, MtlMaterialDef>;
  customSeamKeys: string[];
  customSeamSegments: [[number, number, number], [number, number, number]][];
  autoNaturalSeams: boolean;
  foldingProgress: number;
  unfoldHistory: UnfoldHistoryItem[];
  snapshots: HistorySnapshot[];
  hardwareSockets?: HardwareSocket[];
  deletedEyeFaceIds?: number[];
  carvedHoles?: CarvedHoleRecord[];
  importedModelSnapshot?: ImportedModelSnapshot | null;
  pdoMeta?: PdoMeta | null;
  historyStack?: EditorHistoryStep[];
  statusMessage?: string;
  category?: string;
  tags?: string[];
}

export interface DiskProjectSummary {
  id: string; // 16-char index
  title: string;
  code: string;
  modelName: string;
  category: string;
  faceCount: number;
  islandCount: number;
  sheetCount: number;
  sheetSize: string;
  createdAt: string;
  updatedAt: string;
  status: 'completed' | 'in_progress' | 'pending';
  tags: string[];
}

