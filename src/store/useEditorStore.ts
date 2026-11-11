import { create } from 'zustand';
import { FaceData, IslandData, MtlMaterialDef, PartInfo, PartId, QualityReport, HistorySnapshot, PaperConfig, SegaDiagnostics, UnfoldHistoryItem, DiskProjectData, CarvedHoleRecord, ImportedModelSnapshot, EditorHistoryStep, PdoMeta, PdoImportedProjectPayload, ObjManufacturingData, ObjRegionReport } from '@/types/model';
import { SHIBA_FACES, SHIBA_ISLANDS, INITIAL_PARTS, INITIAL_QUALITY_REPORT, INITIAL_SNAPSHOTS } from '@/data/shibaModel';
import { ParsedModelResult, analyzeSmallFaces, fetchSegaSampleModel, segmentCurrentModel, recognizePartPatches, getPartPatchRecognitionDisabledReason, recomputeModelUnfold, autoLayoutIslandsDraft } from '@/utils/modelLoader';
import { eliminateSmallFacesLocalQem } from '@/utils/qemSimplifier';
import { detectSpineAndBellySeams, detectAllPartsNaturalSeams, PartSeamInfo } from '@/utils/seamDetector';
import { inspectModelQuality, executeAutoQualityRepair } from '@/utils/qualityInspector';
import { HardwareSocket, SocketType, BEAD_PRESETS, CarveMode } from '@/types/hardwareFitting';
import { OBJ_MM_PER_WORLD_UNIT, invalidateObjManufacturing, spatialEdgeKey } from '@/utils/objPatches';
import { ObjInspectionMode, getObjInspectionEdges } from '@/utils/objInspection';
import { OBJ_REGION_DEFAULT_TOLERANCE_MM, OBJ_REGION_MAX_TOLERANCE_MM, scaleObjRegionCertificate } from '@/utils/objManufacturingRegions';

export type RailToolType = 'import' | 'model' | 'parts' | 'seam' | 'unfold' | 'layout' | 'texture' | 'history' | 'settings' | 'hardware';

interface EditorState {
  // Current active step 1-6
  activeStep: number;
  activeRailTool: RailToolType;
  
  // Selection & Bidirectional linkage
  selectedFaceId: number | null;
  selectedIslandId: number | null;
  selectedPartId: PartId | null;
  hoveredFaceId: number | null;
  hoveredIslandId: number | null;
  
  // Viewport display modes
  wireframe: boolean;
  colorMode: 'parts' | 'material';
  highlightSmallFaces: boolean;
  smallFaceIds: number[];
  showFlaps: boolean;
  showFoldLines: boolean;
  showPairNumbers: boolean;
  smoothThresholdDeg: number;
  setSmoothThresholdDeg: (val: number) => void;
  activePage: number; // 0, 1, 2
  zoomLevel: number;
  isPreviewingOriginalModel: boolean;
  isPartTreeOpen: boolean;
  togglePartTree: () => void;
  setIsPartTreeOpen: (open: boolean) => void;
  
  // Model Data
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
  objManufacturing: ObjManufacturingData | null;
  objRegionToleranceMm: number;
  objRegionReport: ObjRegionReport | null;
  setObjRegionToleranceMm: (value: number) => void;
  objInspectionMode: ObjInspectionMode;
  objInspectionEdgeId: number | null;
  setObjInspectionMode: (mode: ObjInspectionMode) => void;
  selectObjInspectionEdge: (id: number | null) => void;
  pdoMeta: PdoMeta | null;
  quality: QualityReport;
  hasAutoRepaired: boolean;
  snapshots: HistorySnapshot[];
  unfoldHistory: UnfoldHistoryItem[];
  unfoldVariant: number;
  currentStrategyLabel: string;
  activeHistoryId: string | null;
  paperConfig: PaperConfig;
  
  // Material / Textures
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

  // Assembly Guide
  assembly: {
    currentStep: number;
    totalSteps: number;
    isPlaying: boolean;
    speed: number;
  };

  // 3D Folding Animation
  foldingProgress: number; // 0.0 (fully unfolded 2D) ~ 1.0 (fully folded 3D)
  isFoldingPlaying: boolean;
  foldingMode: 'all' | 'selected';
  foldingSpeed: number;

  // Status & Notifications
  statusMessage: string;
  isProcessing: boolean;

  // Seam Slicing & Islands Protection
  customSeamKeys: string[];
  customSeamSegments: [[number, number, number], [number, number, number]][];
  autoNaturalSeams: boolean;
  partSeamBreakdown: PartSeamInfo[];

  // Project & Local Storage State
  currentProjectId: string | null;
  projectTitle: string;
  projectCode: string;
  isHydrated: boolean;
  isDiskSynced: boolean;
  isDiskSaving: boolean;
  lastSavedAt: string | null;
  setCurrentProjectId: (id: string | null) => void;
  setProjectTitle: (title: string) => void;
  loadProjectData: (data: DiskProjectData) => void;
  getProjectData: () => DiskProjectData;
  saveCurrentProjectToDisk: () => Promise<boolean>;

  // Actions
  setActiveStep: (step: number) => void;
  setActiveRailTool: (tool: RailToolType) => void;
  selectFace: (id: number | null) => void;
  selectIsland: (id: number | null) => void;
  selectPart: (id: PartId | null) => void;
  setHoveredFace: (id: number | null) => void;
  setHoveredIsland: (id: number | null) => void;
  setWireframe: (val: boolean) => void;
  setColorMode: (mode: 'parts' | 'material') => void;
  toggleColorMode: () => void;
  toggleHighlightSmallFaces: () => void;
  eliminateSmallFaces: (options?: { onlyUnder4mm?: boolean; thresholdMm?: number }) => void;
  setShowFlaps: (val: boolean) => void;
  setShowFoldLines: (val: boolean) => void;
  setShowPairNumbers: (val: boolean) => void;
  setActivePage: (page: number) => void;
  setZoomLevel: (zoom: number) => void;
  setIsPreviewingOriginalModel: (val: boolean) => void;
  
  // Manipulations
  moveIsland: (id: number, dx: number, dy: number) => void;
  rotateIsland: (id: number, deltaDeg: number) => void;
  togglePartVisibility: (partId: PartId) => void;
  runQualityInspection: () => void;
  applyAutoRepair: () => void;
  saveSnapshot: (desc: string) => void;
  setAssemblyStep: (step: number) => void;
  togglePlayAssembly: () => void;
  setAssemblySpeed: (speed: number) => void;
  setFoldingProgress: (progress: number) => void;
  toggleFoldingPlay: () => void;
  setFoldingMode: (mode: 'all' | 'selected') => void;
  setFoldingSpeed: (speed: number) => void;
  updateMaterial: (key: keyof EditorState['materials'], color: string) => void;
  setTextureUrl: (url: string | null) => void;
  setTexturePreset: (preset: string) => void;
  setMaterialFileName: (name: string | null) => void;
  setMtlMaterials: (mats: Record<string, MtlMaterialDef>) => void;
  packIslandsToPaper: () => void;
  autoAlignIslands: () => void;
  setIslandPage: (id: number, pageIndex: number) => void;
  updatePaperConfig: (cfg: Partial<PaperConfig>) => void;
  setStatusMessage: (msg: string) => void;
  resetAll: () => void;
  resetToImportedModel: () => void;
  undo: () => void;
  historyStack: EditorHistoryStep[];
  importedModelSnapshot: ImportedModelSnapshot | null;
  loadModel: (name?: string) => void;
  loadUploadedModel: (result: ParsedModelResult) => void;
  loadImportedPdoProject: (data: PdoImportedProjectPayload) => void;
  unfoldModel: () => void;
  reunfoldModel: () => void;
  applyTorsoSeamCut: (mode: 'spine' | 'belly' | 'both') => void;
  applyAutoNaturalSeams: (torsoMode?: 'spine' | 'belly' | 'both') => void;
  toggleAutoNaturalSeams: () => void;
  clearCustomSeams: () => void;
  restoreUnfoldHistory: (historyId: string) => void;
  deleteUnfoldHistory: (historyId: string) => void;
  runSegaSegmentation: () => Promise<void>;
  runPartPatchRecognition: () => Promise<void>;
  setModelDimensions: (dims: { x: number; y: number; z: number }, uniformAxis?: 'x' | 'y' | 'z') => void;
  resetModelDimensions: () => void;

  // Hardware Socket & Physical Eye Fitting Tool
  hardwareSockets: HardwareSocket[];
  isHardwareToolActive: boolean;
  selectedSocketId: string | null;
  activeHardwareConfig: {
    diameterMm: number;
    socketType: SocketType;
    depthMm: number;
    beadMaterial: 'glass' | 'amber' | 'cyber' | 'emerald' | 'ruby';
    beadColor: string;
    showBeadPreview: boolean;
  };
  setIsHardwareToolActive: (active: boolean) => void;
  addHardwareSocket: (socket: HardwareSocket) => void;
  updateHardwareSocket: (id: string, patch: Partial<HardwareSocket>) => void;
  removeHardwareSocket: (id: string) => void;
  clearAllHardwareSockets: () => void;
  addSymmetricSocket: (socketId: string) => void;
  setSelectedSocketId: (id: string | null) => void;
  setActiveHardwareConfig: (cfg: Partial<EditorState['activeHardwareConfig']>) => void;

  // Eye Face Elimination / Carving State & Actions
  isEyeCarvingActive: boolean;
  carveMode: CarveMode;
  carveRadiusMm: number;
  symmetricCarve: boolean;
  deletedEyeFaceIds: number[];
  carvedHoles: CarvedHoleRecord[];
  deletedFacesBackup: { timestamp: number; faces: FaceData[]; description: string; carvedHoleIds?: string[] }[];
  hoveredDeletedFaceId: number | null;

  setIsEyeCarvingActive: (active: boolean) => void;
  setCarveMode: (mode: CarveMode) => void;
  setCarveRadiusMm: (r: number) => void;
  setSymmetricCarve: (val: boolean) => void;
  setHoveredDeletedFaceId: (id: number | null) => void;
  deleteEyeFaces: (targetFaceId: number, radiusMm?: number) => void;
  undoDeleteEyeFaces: () => void;
  restoreSingleDeletedFace: (faceId: number) => void;
  restoreAllDeletedFaces: () => void;
}

function readObjRegionToleranceMm(value?: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= OBJ_REGION_MAX_TOLERANCE_MM
    ? value
    : OBJ_REGION_DEFAULT_TOLERANCE_MM;
}

// Lazy initial unfolded helper so module import does not synchronously freeze the main JS thread
let _cachedInitialUnfolded: ReturnType<typeof recomputeModelUnfold> | null = null;
function getInitialUnfolded() {
  if (!_cachedInitialUnfolded) {
    _cachedInitialUnfolded = recomputeModelUnfold(SHIBA_FACES, INITIAL_PARTS, 0, new Set(), undefined, 0);
  }
  return _cachedInitialUnfolded;
}

const INITIAL_IMPORTED_SNAPSHOT: ImportedModelSnapshot = {
  modelName: '柴犬 SHIBA-01',
  modelStats: {
    originalFaces: 1994,
    vertices: 999,
    dimensions: '24.8×16.2×31.5 cm',
    dimensionsMm: { x: 248, y: 315, z: 162 },
    initialDimensionsMm: { x: 248, y: 315, z: 162 },
  },
  faces: SHIBA_FACES,
  rawOriginalFaces: SHIBA_FACES,
  parts: INITIAL_PARTS,
  islands: [],
  segaDiagnostics: null,
  objManufacturing: null,
  objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
  objRegionReport: null,
  textureUrl: null,
  texturePreset: 'default',
  materialFileName: null,
  mtlMaterials: {},
  materials: {
    furMain: '#C19D76',
    earInner: '#D1A2A0',
    eye: '#283847',
    nose: '#4E575F',
  },
  quality: INITIAL_QUALITY_REPORT,
};

function createHistoryStep(state: EditorState, description: string): EditorHistoryStep {
  return {
    id: `hist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    description,
    timestamp: Date.now(),
    faces: JSON.parse(JSON.stringify(state.faces)),
    islands: JSON.parse(JSON.stringify(state.islands)),
    parts: JSON.parse(JSON.stringify(state.parts)),
    segaDiagnostics: state.segaDiagnostics ? { ...state.segaDiagnostics } : null,
    objManufacturing: JSON.parse(JSON.stringify(state.objManufacturing ?? null)),
    objRegionToleranceMm: state.objRegionToleranceMm,
    objRegionReport: JSON.parse(JSON.stringify(state.objRegionReport)),
    modelStats: JSON.parse(JSON.stringify(state.modelStats)),
    customSeamKeys: [...state.customSeamKeys],
    customSeamSegments: JSON.parse(JSON.stringify(state.customSeamSegments)),
    deletedEyeFaceIds: [...state.deletedEyeFaceIds],
    carvedHoles: JSON.parse(JSON.stringify(state.carvedHoles)),
    deletedFacesBackup: JSON.parse(JSON.stringify(state.deletedFacesBackup)),
    unfoldVariant: state.unfoldVariant,
    isUnfolded: state.isUnfolded,
    activeStep: state.activeStep,
    quality: state.quality ? JSON.parse(JSON.stringify(state.quality)) : undefined,
    hardwareSockets: JSON.parse(JSON.stringify(state.hardwareSockets || [])),
  };
}

function pushHistory(currentStack: EditorHistoryStep[], step: EditorHistoryStep): EditorHistoryStep[] {
  const maxSteps = 25;
  const next = [...currentStack, step];
  if (next.length > maxSteps) {
    return next.slice(next.length - maxSteps);
  }
  return next;
}

let activeSegmentationRequest: symbol | null = null;
let activePartPatchRequest: symbol | null = null;

export const useEditorStore = create<EditorState>((set, get) => ({
  // Project & Local Storage State
  currentProjectId: null,
  projectTitle: '柴犬 SHIBA-01',
  projectCode: 'SHIBA-01',
  isHydrated: false,
  isDiskSynced: true,
  isDiskSaving: false,
  lastSavedAt: null,
  importedModelSnapshot: null,
  historyStack: [],

  activeStep: 1, // Start in Step 1 (纯 3D 模型导入与渲染视图)
  activeRailTool: 'import',
  
  selectedFaceId: null,
  selectedIslandId: null,
  selectedPartId: null,
  hoveredFaceId: null,
  hoveredIslandId: null,
  
  wireframe: false,
  colorMode: 'parts',
  highlightSmallFaces: false,
  smallFaceIds: [],
  showFlaps: true,
  showFoldLines: true,
  showPairNumbers: true,
  smoothThresholdDeg: 15.0,
  activePage: 0,
  zoomLevel: 100,
  isPreviewingOriginalModel: false,
  isPartTreeOpen: false,
  togglePartTree: () =>
    set((state) => {
      const next = !state.isPartTreeOpen;
      return {
        isPartTreeOpen: next,
        activeRailTool: next ? 'parts' : state.activeRailTool === 'parts' ? 'model' : state.activeRailTool,
      };
    }),
  setIsPartTreeOpen: (open: boolean) => set({ isPartTreeOpen: open }),
  
  hasModel: false,
  isUnfolded: false,
  modelName: '待导入 3D 模型',
  modelStats: {
    originalFaces: 0,
    vertices: 0,
    dimensions: '--',
    dimensionsMm: { x: 0, y: 0, z: 0 },
    initialDimensionsMm: { x: 0, y: 0, z: 0 },
  },
  faces: [],
  islands: [],
  parts: INITIAL_PARTS,
  segaDiagnostics: null,
  objManufacturing: null,
  objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
  objRegionReport: null,
  objInspectionMode: 'off',
  objInspectionEdgeId: null,
  pdoMeta: null,
  quality: INITIAL_QUALITY_REPORT,
  hasAutoRepaired: false,
  snapshots: INITIAL_SNAPSHOTS,
  unfoldHistory: [],
  unfoldVariant: 0,
  currentStrategyLabel: 'standard',
  activeHistoryId: null,
  customSeamKeys: [],
  customSeamSegments: [],
  autoNaturalSeams: true,
  partSeamBreakdown: [],
  
  paperConfig: {
    size: 'A3',
    widthMm: 420,
    heightMm: 297,
    orientation: 'landscape',
    thicknessGsm: 200,
    flapWidthMm: 6.0,
    scalePercent: 100,
    marginMm: 12
  },
  
  materials: {
    furMain: '#C19D76',
    earInner: '#D1A2A0',
    eye: '#283847',
    nose: '#4E575F'
  },
  textureUrl: null,
  texturePreset: 'default',
  materialFileName: null,
  mtlMaterials: {},
  
  assembly: {
    currentStep: 3,
    totalSteps: 12,
    isPlaying: false,
    speed: 1.0
  },

  foldingProgress: 1.0,
  isFoldingPlaying: false,
  foldingMode: 'all',
  foldingSpeed: 1.0,

  statusMessage: '● 引擎在线 · SHIBA-01 · 168 faces · 8 islands · 100% zoom',
  isProcessing: false,

  // Hardware Socket & Physical Eye Fitting Tool
  hardwareSockets: [],
  isHardwareToolActive: false,
  selectedSocketId: null,
  activeHardwareConfig: {
    diameterMm: 8,
    socketType: 'sink' as SocketType,
    depthMm: 2.5,
    beadMaterial: 'amber' as const,
    beadColor: '#D97706',
    showBeadPreview: true,
  },

  // Triangle Face Deletion & Carving State
  isEyeCarvingActive: false,
  carveMode: 'single' as CarveMode,
  carveRadiusMm: 8.0,
  symmetricCarve: false,
  deletedEyeFaceIds: [],
  carvedHoles: [],
  deletedFacesBackup: [],
  hoveredDeletedFaceId: null,

  setActiveStep: (step) => {
    set({ activeStep: step });
    // Map to 5-step workflow rail tool
    const toolMap: Record<number, RailToolType> = {
      1: 'import',
      2: 'seam',
      3: 'unfold',
      4: 'layout',
      5: 'history'
    };
    if (toolMap[step]) {
      set({ activeRailTool: toolMap[step] });
    }
    if (step === 3) {
      get().runQualityInspection();
    }
    if (step === 4) {
      if (get().hasModel && !get().isUnfolded) {
        set({ isUnfolded: true });
      }
      get().packIslandsToPaper();
    }
  },

  setActiveRailTool: (tool) => {
    set({ activeRailTool: tool });
    const stepMap: Record<RailToolType, number> = {
      import: 1,
      model: 1,
      parts: 1,
      seam: 2,
      unfold: 3,
      layout: 4,
      texture: 1,
      history: 5,
      settings: 5,
      hardware: 1,
    };
    if (stepMap[tool]) {
      set({ activeStep: stepMap[tool] });
    }
    if (tool === 'hardware') {
      set({ isEyeCarvingActive: true, isHardwareToolActive: false });
    }
  },

  setObjRegionToleranceMm: (value) => {
    if (!Number.isFinite(value) || value < 0 || value > OBJ_REGION_MAX_TOLERANCE_MM) return;
    set({ objRegionToleranceMm: value });
  },

  setObjInspectionMode: (mode) => {
    const state = get();
    const hasObj = state.faces.some((face) => face.objSourceFaceId !== undefined);
    const validReport = state.objManufacturing?.status === 'experimental_pending_network_review';
    const nextMode = !hasObj ? 'off' : (mode === 'structure' || mode === 'patches') && !validReport ? 'mesh' : mode;
    set({
      objInspectionMode: nextMode,
      objInspectionEdgeId: null,
      ...(nextMode !== 'off' ? { isPreviewingOriginalModel: false, selectedPartId: null, ...(state.activeStep < 4 ? { activePage: -1 } : {}) } : {}),
    });
  },

  selectObjInspectionEdge: (id) => {
    const state = get();
    const selected = id === null ? undefined : getObjInspectionEdges(state.faces, state.objManufacturing).find(({ edge }) => edge.id === id);
    if (!selected) {
      set({ objInspectionEdgeId: null });
      return;
    }
    get().selectFace(selected.uses[0].face.id);
    set({ objInspectionEdgeId: selected.edge.id, selectedPartId: null });
  },

  // 3D/2D bidirectional link
  selectFace: (id) => {
    if (id === null) {
      set({ selectedFaceId: null, objInspectionEdgeId: null });
      return;
    }
    const state = get();
    const face = state.faces.find(f => f.id === id);
    if (face) {
      set({
        selectedFaceId: id,
        objInspectionEdgeId: null,
        selectedIslandId: face.islandId,
        selectedPartId: state.objInspectionMode === 'off' ? face.partId : null,
        ...(state.objInspectionMode !== 'off' && state.activeStep < 4 ? { activePage: -1 } : {}),
        statusMessage: `选中 Face #${id.toString().padStart(4, '0')} · Island #${face.islandId.toString().padStart(2, '0')}`
      });
    } else {
      set({ selectedFaceId: id, objInspectionEdgeId: null });
    }
  },

  selectIsland: (id) => {
    if (id === null) {
      set({ selectedIslandId: null, objInspectionEdgeId: null });
      return;
    }
    const island = get().islands.find(i => i.id === id);
    if (island) {
      // Pick first face or keep existing if belongs to island
      const curFace = get().faces.find(f => f.id === get().selectedFaceId);
      const newFaceId = (curFace && curFace.islandId === id) ? curFace.id : island.faceIds[0] || null;
      set({
        selectedIslandId: id,
        objInspectionEdgeId: null,
        selectedPartId: get().objInspectionMode === 'off' ? island.partId : null,
        selectedFaceId: newFaceId,
        statusMessage: `选中 Island #${id.toString().padStart(2, '0')} (${island.name})`
      });
    } else {
      set({ selectedIslandId: id, objInspectionEdgeId: null });
    }
  },

  selectPart: (id) => {
    if (id === null) {
      set({ selectedPartId: null });
      return;
    }
    const state = get();
    const part = state.parts.find((p) => p.id === id);
    const island = state.islands.find((i) => i.partId === id);
    const firstFace = state.faces.find((f) => f.partId === id);
    const loopCount = part?.boundaryEdges?.length || 0;
    const confStr = part?.confidence ? ` · 置信度 ${Math.round(part.confidence * 100)}%` : '';
    const seamStr = loopCount > 0 ? ` · 单闭环切口 ${loopCount} 边` : ' · 基底主区域';

    set({
      selectedPartId: id,
      objInspectionEdgeId: null,
      selectedIslandId: island ? island.id : state.selectedIslandId,
      selectedFaceId: firstFace ? firstFace.id : state.selectedFaceId,
      activePage: island ? island.pageIndex : state.activePage,
      statusMessage: part
        ? `选中部件 ${part.name} · ${part.faceCount} 面${confStr}${seamStr}`
        : `选中部件 ${id}`,
    });
  },

  setHoveredFace: (id) => set({ hoveredFaceId: id }),
  setHoveredIsland: (id) => set({ hoveredIslandId: id }),
  setWireframe: (val) => set({ wireframe: val }),
  setColorMode: (mode) =>
    set({
      colorMode: mode,
      statusMessage: mode === 'parts' ? '● 已切换至【部件分色】视图' : '● 已切换至【材质外观】视图',
    }),
  toggleColorMode: () =>
    set((state) => {
      const next = state.colorMode === 'parts' ? 'material' : 'parts';
      return {
        colorMode: next,
        statusMessage: next === 'parts' ? '● 已切换至【部件分色】视图' : '● 已切换至【材质外观】视图',
      };
    }),
  toggleHighlightSmallFaces: () =>
    set((state) => {
      const next = !state.highlightSmallFaces;
      const { smallFaceIds, under4mmFaceIds, ratioPercent, minPhysicalEdgeMm } = analyzeSmallFaces(
        state.faces,
        state.modelStats.dimensionsMm,
        4.0,
        state.carvedHoles
      );
      return {
        highlightSmallFaces: next,
        smallFaceIds,
        statusMessage: next
          ? `● 小面检测开启：检测到 ${smallFaceIds.length} 个小面 (含 ${under4mmFaceIds.length} 个物理最短边<4mm碎面，全局最小边长 ${minPhysicalEdgeMm.toFixed(2)}mm，已剔除 ${state.carvedHoles.length} 处受保护孔洞)，已高亮显示并暗化其余面`
          : `● 已关闭小面高亮模式，恢复正常模型渲染`,
      };
    }),
  eliminateSmallFaces: (options?: { onlyUnder4mm?: boolean; thresholdMm?: number }) => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0) return;
    if (state.faces.some((face) => face.objSourceFaceId !== undefined)) {
      set({ statusMessage: 'OBJ 面片保留模式不执行全局 QEM；片内工作面不代表独立纸片，可直接按面片展开。' });
      return;
    }

    const threshold = options?.thresholdMm ?? 4.0;
    const currentAnalysis = analyzeSmallFaces(
      state.faces,
      state.modelStats.dimensionsMm,
      threshold,
      state.carvedHoles
    );
    const targetIds = options?.onlyUnder4mm
      ? currentAnalysis.under4mmFaceIds
      : (state.smallFaceIds.length > 0 ? state.smallFaceIds : currentAnalysis.smallFaceIds);

    if (targetIds.length === 0) {
      set({ statusMessage: `当前模型未检测到小于 ${threshold}mm 的细碎面或需要消除的小面 (已保护 ${state.carvedHoles.length} 处挖空孔洞)` });
      return;
    }

    const actionDesc = options?.onlyUnder4mm
      ? `融合消除小于 ${threshold}mm 碎面 (${targetIds.length} 面)`
      : `消除小面 (含 ${currentAnalysis.under4mmFaceIds.length} 个小于 ${threshold}mm 碎面)`;

    const histStep = createHistoryStep(state, actionDesc);

    set({
      isProcessing: true,
      statusMessage: `● 正在执行局部边坍缩 (QEM 顶点定位 + 流形拓扑守卫 + 孔洞拓扑锁保护) ${actionDesc}...`,
    });

    const res = eliminateSmallFacesLocalQem(
      state.faces,
      state.parts,
      targetIds,
      state.modelStats.dimensionsMm,
      threshold,
      state.carvedHoles
    );

    const unfolded = recomputeModelUnfold(
      res.faces,
      res.parts,
      state.unfoldVariant,
      new Set(state.customSeamKeys),
      undefined,
      res.faces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0
    );

    const newAnalysis = analyzeSmallFaces(
      res.faces,
      state.modelStats.dimensionsMm,
      threshold,
      state.carvedHoles
    );

    const holeMsg = (state.carvedHoles && state.carvedHoles.length > 0)
      ? ` · 已锁死保护 ${state.carvedHoles.length} 处挖空孔洞`
      : '';

    const cylMsg = (res.report.detectedCylindersCount && res.report.detectedCylindersCount > 0)
      ? ` · 已自动保护 ${res.report.detectedCylindersCount} 处圆筒截面 (${res.report.axialCollapsesCount || 0} 处轴向无损减面)`
      : '';

    set({
      faces: unfolded.faces,
      objRegionReport: unfolded.objRegionReport ?? null,
      islands: unfolded.islands,
      parts: res.parts,
      objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'small_face_qem_changed_geometry'),
      objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
      objInspectionEdgeId: null,
      smallFaceIds: newAnalysis.smallFaceIds,
      highlightSmallFaces: false,
      selectedFaceId: null,
      isProcessing: false,
      historyStack: pushHistory(state.historyStack, histStep),
      modelStats: {
        ...state.modelStats,
        originalFaces: res.faces.length,
      },
      statusMessage: `✓ 局部边坍缩 + QEM 融合消除完成：已坍缩 ${res.report.collapsedEdgeCount} 条短边，成功消除 ${res.report.removedFaceCount} 个碎面 (其中融合消除 <${threshold}mm 碎面 ${res.report.removedUnder4mmCount || 0} 个，剩余 ${newAnalysis.under4mmFaceIds.length} 面${holeMsg}${cylMsg}，流形拓扑与 UV 边界已保护)`,
    });
  },
  setShowFlaps: (val) => set({ showFlaps: val }),
  setShowFoldLines: (val) => set({ showFoldLines: val }),
  setShowPairNumbers: (val) => set({ showPairNumbers: val }),
  setSmoothThresholdDeg: (val) => set({ smoothThresholdDeg: val }),
  setActivePage: (page) => set({ activePage: page }),
  setZoomLevel: (zoom) => set({ zoomLevel: zoom }),
  setIsPreviewingOriginalModel: (val) => set({ isPreviewingOriginalModel: val }),

  moveIsland: (id, dx, dy) => {
    set((state) => ({
      islands: state.islands.map(isl =>
        isl.id === id
          ? { ...isl, position: { x: Number((isl.position.x + dx).toFixed(2)), y: Number((isl.position.y + dy).toFixed(2)) } }
          : isl
      )
    }));
  },

  rotateIsland: (id, deltaDeg) => {
    set((state) => ({
      islands: state.islands.map(isl =>
        isl.id === id
          ? { ...isl, rotation: (((isl.rotation + deltaDeg) % 360) + 360) % 360 }
          : isl
      )
    }));
  },

  togglePartVisibility: (partId) => {
    set((state) => ({
      parts: state.parts.map(p => p.id === partId ? { ...p, visible: !p.visible } : p)
    }));
  },

  runQualityInspection: () => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0) return;
    const report = inspectModelQuality(
      state.faces,
      state.islands,
      state.modelStats.dimensionsMm,
      state.paperConfig,
      {},
      state.hasAutoRepaired
    );
    set({
      quality: report,
      statusMessage: state.hasAutoRepaired
        ? `✓ 实时质检重测完成：当前模型处于智能修复优化状态，综合可制作性 ${report.score} 分 (${report.grade} 级优秀)`
        : `✓ 实时质检重测完成：可制作性评分 ${report.score} 分 (${report.grade} 级) · 检测到 ${report.issues.filter(i => !i.fixed).length} 项需关注`,
    });
  },

  applyAutoRepair: () => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0) return;
    const histStep = createHistoryStep(state, '自动质量修复');
    set({
      isProcessing: true,
      statusMessage: '● 正在执行真实质量检测自动修复 (QEM 边坍缩碎面融合 + 胶粘舌碰撞避让)...',
    });

    setTimeout(() => {
      try {
        const repairRes = executeAutoQualityRepair(
          state.faces,
          state.islands,
          state.parts,
          state.modelStats.dimensionsMm,
          state.paperConfig,
          state.unfoldVariant,
          new Set(state.customSeamKeys),
          state.carvedHoles
        );

        const newSmallAnalysis = analyzeSmallFaces(
          repairRes.faces,
          state.modelStats.dimensionsMm,
          4.0,
          state.carvedHoles
        );

        set({
          isProcessing: false,
          hasAutoRepaired: true,
          faces: repairRes.faces,
          islands: repairRes.islands,
          parts: repairRes.parts,
          objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'auto_quality_repair_requires_structure_revalidation'),
          objRegionReport: null,
          objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
          objInspectionEdgeId: null,
          quality: repairRes.quality,
          smallFaceIds: newSmallAnalysis.smallFaceIds,
          historyStack: pushHistory(state.historyStack, histStep),
          modelStats: {
            ...state.modelStats,
            originalFaces: repairRes.faces.length,
          },
          statusMessage: repairRes.message,
        });

        if (get().activeStep >= 4) {
          get().packIslandsToPaper();
        }
      } catch (err: any) {
        set({
          isProcessing: false,
          statusMessage: `⚠ 自动修复异常: ${err.message || '请检查模型网格'}`,
        });
      }
    }, 150);
  },

  saveSnapshot: (desc) => {
    const nextVer = `v1.${get().snapshots.length + 1}`;
    const newSnap: HistorySnapshot = {
      id: nextVer,
      version: nextVer,
      description: `${desc} · 当前`,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      faceCount: get().faces.length,
      islandCount: get().islands.length,
      isCurrent: true
    };
    set((state) => ({
      snapshots: [newSnap, ...state.snapshots.map(s => ({ ...s, isCurrent: false }))],
      statusMessage: `已保存快照版本 ${nextVer}`
    }));
  },

  setAssemblyStep: (step) => {
    set((state) => ({
      assembly: {
        ...state.assembly,
        currentStep: Math.max(1, Math.min(state.assembly.totalSteps, step))
      }
    }));
  },

  togglePlayAssembly: () => {
    set((state) => ({
      assembly: {
        ...state.assembly,
        isPlaying: !state.assembly.isPlaying
      }
    }));
  },

  setAssemblySpeed: (speed) => {
    set((state) => ({
      assembly: { ...state.assembly, speed }
    }));
  },

  setFoldingProgress: (progress) => {
    set({ foldingProgress: Math.max(0, Math.min(1, progress)) });
  },

  toggleFoldingPlay: () => {
    set((state) => ({ isFoldingPlaying: !state.isFoldingPlaying }));
  },

  setFoldingMode: (mode) => {
    set({ foldingMode: mode });
  },

  setFoldingSpeed: (speed) => {
    set({ foldingSpeed: speed });
  },

  updateMaterial: (key, color) => {
    set((state) => ({
      materials: { ...state.materials, [key]: color }
    }));
  },

  setTextureUrl: (url) => {
    set({
      textureUrl: url,
      texturePreset: url ? 'custom' : 'default',
      colorMode: url ? 'material' : 'parts',
    });
  },

  setTexturePreset: (preset) => {
    set({
      texturePreset: preset,
      colorMode: preset !== 'default' ? 'material' : 'parts',
    });
  },

  setMaterialFileName: (name) => {
    set({ materialFileName: name });
  },

  setMtlMaterials: (mats) => {
    set({
      mtlMaterials: mats,
      colorMode: Object.keys(mats).length > 0 ? 'material' : get().colorMode,
    });
  },

  packIslandsToPaper: () => {
    const state = get();
    const { paperConfig, islands } = state;
    if (islands.length === 0) return;

    // Paper sheet dimensions in canvas units (1 mm ≈ 1.48 canvas px)
    const mmToPx = 1.48;
    const isPortrait = paperConfig.orientation === 'portrait';
    const rawW = paperConfig.widthMm * mmToPx;
    const rawH = paperConfig.heightMm * mmToPx;
    const sheetW = Math.round(isPortrait ? Math.min(rawW, rawH) : Math.max(rawW, rawH));
    const sheetH = Math.round(isPortrait ? Math.max(rawW, rawH) : Math.min(rawW, rawH));
    const marginPx = Math.round(Math.max(14, paperConfig.marginMm * mmToPx));
    const sheetX = 40;
    const sheetY = 70;
    const headerReserved = 26; // Reserve space for printable sheet title
    const usableW = Math.max(120, sheetW - 2 * marginPx);
    const usableH = Math.max(120, sheetH - 2 * marginPx - headerReserved);
    const gap = 16;

    // Bin-pack islands cleanly inside sheets (100% on paper, zero outside)
    let curX = 0;
    let curY = 0;
    let rowH = 0;
    let sheetIdx = 0;

    const packed = islands.map((isl) => {
      let w = Math.max(30, isl.bounds?.width || 120);
      let h = Math.max(30, isl.bounds?.height || 100);

      // Clamp if single island exceeds printable bounds on this paper size
      if (w > usableW) {
        w = usableW - gap;
      }
      if (h > usableH) {
        h = usableH - gap;
      }

      // Check row overflow
      if (curX > 0 && curX + w > usableW) {
        curX = 0;
        curY += rowH + gap;
        rowH = 0;
      }

      // Check page height overflow -> Advance to next sheet
      if (curY > 0 && curY + h > usableH) {
        sheetIdx += 1;
        curX = 0;
        curY = 0;
        rowH = 0;
      }

      // Place strictly within THIS sheet's printable area
      const posX = Math.round(sheetX + marginPx + curX);
      const posY = Math.round(sheetY + marginPx + headerReserved + curY);

      curX += w + gap;
      if (h > rowH) rowH = h;

      return {
        ...isl,
        pageIndex: sheetIdx,
        position: { x: posX, y: posY },
      };
    });

    const totalSheets = sheetIdx + 1;
    const curActive = get().activePage;
    const validActivePage = curActive >= 0 && curActive < totalSheets ? curActive : 0;

    set({
      islands: packed,
      activePage: validActivePage,
      statusMessage: `✓ 已将 ${packed.length} 个展开岛面自动排入 ${totalSheets} 张 ${paperConfig.size} (${isPortrait ? '纵向' : '横向'}) 纸张中`,
    });
  },

  autoAlignIslands: () => {
    const state = get();
    if (!state.hasModel || state.islands.length === 0) return;
    const laidOut = autoLayoutIslandsDraft(state.islands, state.faces);
    set({
      islands: laidOut,
      statusMessage: `✓ 已对全图 ${laidOut.length} 个展开展岛执行自动整齐重排（零重叠）`,
    });
  },

  setIslandPage: (id, pageIndex) => {
    set((state) => ({
      islands: state.islands.map((isl) =>
        isl.id === id ? { ...isl, pageIndex } : isl
      ),
    }));
  },

  updatePaperConfig: (cfg) => {
    let sizeDims: Partial<PaperConfig> = {};
    if (cfg.size === 'A3') sizeDims = { widthMm: 420, heightMm: 297 };
    else if (cfg.size === 'A4') sizeDims = { widthMm: 297, heightMm: 210 };
    else if (cfg.size === 'Letter') sizeDims = { widthMm: 279, heightMm: 216 };

    set((state) => ({
      paperConfig: { ...state.paperConfig, ...sizeDims, ...cfg }
    }));
    if (get().activeStep >= 4 || get().isUnfolded) {
      get().packIslandsToPaper();
    }
  },

  resetToImportedModel: () => {
    const state = get();
    if (!state.hasModel || !state.importedModelSnapshot) {
      set({ statusMessage: '⚠ 未导入模型，无法执行重置' });
      return;
    }

    const histStep = createHistoryStep(state, '重做(初始化重置)');

    // Auto-save current progress to snapshots first so user never loses work
    try {
      get().saveSnapshot('重做前自动备份');
    } catch (_) {}

    const snap = state.importedModelSnapshot;
    const smallAnalysis = analyzeSmallFaces(snap.faces, snap.modelStats.dimensionsMm, 4.0);
    const wasPdoUnfolded = Boolean(snap.isUnfolded);

    set({
      hasModel: true,
      isUnfolded: wasPdoUnfolded,
      modelName: snap.modelName,
      modelStats: {
        ...snap.modelStats,
        dimensionsMm: { ...(snap.modelStats.initialDimensionsMm || snap.modelStats.dimensionsMm) },
        dimensions: snap.modelStats.dimensions,
      },
      activeStep: wasPdoUnfolded ? 2 : 1,
      activeRailTool: wasPdoUnfolded ? 'seam' : 'import',
      selectedFaceId: null,
      selectedIslandId: null,
      selectedPartId: null,
      hoveredFaceId: null,
      hoveredIslandId: null,
      wireframe: false,
      colorMode: wasPdoUnfolded && snap.textureUrl ? 'material' : 'parts',
      highlightSmallFaces: false,
      smallFaceIds: smallAnalysis.smallFaceIds,
      activePage: wasPdoUnfolded ? -1 : 0,
      zoomLevel: 100,
      faces: JSON.parse(JSON.stringify(snap.faces)),
      islands: JSON.parse(JSON.stringify(snap.islands)),
      parts: JSON.parse(JSON.stringify(snap.parts)),
      segaDiagnostics: snap.segaDiagnostics ? { ...snap.segaDiagnostics } : null,
      objManufacturing: JSON.parse(JSON.stringify(snap.objManufacturing ?? null)),
      objRegionToleranceMm: readObjRegionToleranceMm(snap.objRegionToleranceMm),
      objRegionReport: JSON.parse(JSON.stringify(snap.objRegionReport ?? null)),
      objInspectionMode: 'off',
      objInspectionEdgeId: null,
      pdoMeta: snap.pdoMeta ? JSON.parse(JSON.stringify(snap.pdoMeta)) : null,
      quality: snap.quality ? JSON.parse(JSON.stringify(snap.quality)) : { score: 96, grade: 'A', warningCount: 0, errorCount: 0, issues: [] },
      hasAutoRepaired: false,
      textureUrl: snap.textureUrl,
      texturePreset: snap.texturePreset,
      materialFileName: snap.materialFileName,
      mtlMaterials: { ...snap.mtlMaterials },
      materials: { ...snap.materials },
      customSeamKeys: [],
      customSeamSegments: [],
      unfoldHistory: [],
      unfoldVariant: 0,
      currentStrategyLabel: '标准长边 · 谷折优先方案',
      activeHistoryId: null,
      hardwareSockets: [],
      selectedSocketId: null,
      isHardwareToolActive: false,
      isEyeCarvingActive: false,
      deletedEyeFaceIds: [],
      carvedHoles: [],
      deletedFacesBackup: [],
      historyStack: pushHistory(state.historyStack, histStep),
      statusMessage: `✓ 已重做初始化：已撤销所有操作，完全恢复至刚完成导入时的初始模型 (${snap.faces.length} 面，${snap.parts.length} 个部件)`,
    });
  },

  resetAll: () => {
    get().resetToImportedModel();
  },

  loadModel: (name = '柴犬 SHIBA-SEGA') => {
    set({
      isProcessing: true,
      statusMessage: `● 正在通过 SEGA 曲率骨架引擎加载 ${name}...`,
    });
    fetchSegaSampleModel(false, true)
      .then((result) => {
        get().loadUploadedModel(result);
      })
      .catch(() => {
        set({
          hasModel: true,
          isUnfolded: false,
          modelName: name,
          faces: SHIBA_FACES,
          islands: SHIBA_ISLANDS,
          parts: INITIAL_PARTS,
          objManufacturing: null,
          objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
          objRegionReport: null,
          objInspectionMode: 'off',
          objInspectionEdgeId: null,
          customSeamKeys: [],
          customSeamSegments: [],
          historyStack: [],
          importedModelSnapshot: {
            ...INITIAL_IMPORTED_SNAPSHOT,
            modelName: name,
          },
        });
      })
      .finally(() => {
        set({ isProcessing: false });
      });
  },

  loadUploadedModel: (result) => {
    const topologyReport = result.topologyPreprocessing;
    const diag = topologyReport
      ? { ...(result.segaDiagnostics ?? {
          algorithm: 'exact_boundary_edges', branchCount: 0, prunedSpurCount: 0,
          candidateCount: 0, groupCount: result.parts.length, cutPolicy: 'manual_shape_segmentation_only',
        }), topologyPreprocessing: JSON.parse(JSON.stringify(topologyReport)) }
      : result.segaDiagnostics;
    const topologyTag = topologyReport
      ? ` · 精确拓扑修复 ${topologyReport.repaired_edge_pairs} 对边${topologyReport.rejected_edge_pairs ? ` / 保守跳过 ${topologyReport.rejected_edge_pairs} 对` : ''}`
      : '';
    const wasmTag = result.wasmSimplificationReport?.triggered
      ? ` · WASM 自动减面 (${result.wasmSimplificationReport.inputFaces} → ${result.wasmSimplificationReport.outputFaces} 面)`
      : '';
    const objReport = result.objPatchReport;
    const objManufacturing = result.objManufacturing ?? null;
    const patchKinds = new Map(result.faces.filter((face) => face.patchId !== undefined).map((face) => [face.patchId!, face.patchKind ?? 'planar']));
    const planarPatchCount = [...patchKinds.values()].filter((kind) => kind === 'planar').length;
    const curvedPatchCount = [...patchKinds.values()].filter((kind) => kind === 'curved').length;
    const engineTag = objReport
      ? `OBJ ${objManufacturing ? '实验性候选制造片' : '平面片'}识别 · ${objReport.source_face_count} 原始面 → ${objReport.working_face_count} 工作面 / ${objReport.patch_count} 候选片（平面 ${planarPatchCount} / 曲面 ${curvedPatchCount}）${objManufacturing ? ' · 尚待结构线网人工核对，不等同最终岛面' : ''}`
      : `自然组件识别 · ${result.parts.length} 部件 · 未自动分件`;
    const smallAnalysis = analyzeSmallFaces(result.faces, result.dimensionsMm);

    const wasmIssue = result.wasmSimplificationReport?.triggered
      ? [
          {
            id: 'wasm-qem-1',
            type: 'small_face' as const,
            severity: 'warning' as const,
            title: '高模自动 QEM 减面完成 (WASM)',
            description: `检测到原始模型面数超过 2500 面 (${result.wasmSimplificationReport.inputFaces} 面)，已通过前端 meshoptimizer WASM 自动减面至 ${result.wasmSimplificationReport.outputFaces} 面 (误差 ${result.wasmSimplificationReport.simplifiedError})。`,
            fixed: true,
          },
        ]
      : [];

    const formatCm = (mm: number) => {
      const cm = mm / 10;
      return Number.isInteger(cm) ? cm.toString() : cm.toFixed(1);
    };

    const initialStats = {
      originalFaces: result.originalFaceCount,
      vertices: result.originalVertexCount,
      dimensions: `${formatCm(result.dimensionsMm.x)}×${formatCm(result.dimensionsMm.z)}×${formatCm(result.dimensionsMm.y)} cm`,
      dimensionsMm: { ...result.dimensionsMm },
      initialDimensionsMm: { ...result.dimensionsMm },
    };
    const initialIslands = autoLayoutIslandsDraft(result.islands, result.faces);
    const initialQuality: QualityReport = {
      score: 96,
      grade: 'A',
      warningCount: objReport?.warnings.length ?? 0,
      errorCount: 0,
      issues: [
        ...(objReport?.warnings ?? []).map((warning, index) => ({
          id: `obj-patch-${index}`,
          type: 'non_manifold' as const,
          severity: 'warning' as const,
          title: 'OBJ 几何识别提示',
          description: warning,
          fixed: false,
        })),
        ...wasmIssue,
        {
          id: 'sega-1',
          type: 'acute_angle',
          severity: 'warning',
          title: objReport ? `OBJ 非破坏式${objManufacturing ? '实验性候选制造片' : '平面片'}识别完成` : '模型导入完成 · 未自动分件',
          description: objReport
            ? `保留 ${objReport.source_face_count} 个原始面，生成 ${objReport.working_face_count} 个工作面、${objReport.patch_count} 个候选制造片（平面 ${planarPatchCount} / 曲面 ${curvedPatchCount}）；最大尺寸 ${objReport.model_span_mm}mm，平面误差 ${objReport.planar_tolerance_mm}mm。${objManufacturing ? '实验结果尚待结构线网人工核对，不代表制造适用性已验收，也不等同最终展开岛面。' : ''}`
            : `模型 ${result.name} 保留 ${result.parts.length} 个自然组件（共 ${result.faces.length} 面），未执行形体分件；如需拆分，请点击部件结构树中的“手动分件”。`,
          faceId: result.faces[0]?.id,
          islandId: 1,
          fixed: !objManufacturing
        }
      ]
    };

    const importedSnapshot: ImportedModelSnapshot = {
      modelName: result.name,
      modelStats: { ...initialStats },
      faces: JSON.parse(JSON.stringify(result.faces)),
      rawOriginalFaces: result.rawOriginalFaces
        ? JSON.parse(JSON.stringify(result.rawOriginalFaces))
        : JSON.parse(JSON.stringify(result.faces)),
      parts: JSON.parse(JSON.stringify(result.parts)),
      islands: JSON.parse(JSON.stringify(initialIslands)),
      segaDiagnostics: diag ? { ...diag } : null,
      objManufacturing: JSON.parse(JSON.stringify(objManufacturing)),
      objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
      objRegionReport: null,
      textureUrl: null,
      texturePreset: 'default',
      materialFileName: null,
      mtlMaterials: {},
      materials: {
        furMain: '#C19D76',
        earInner: '#D1A2A0',
        eye: '#283847',
        nose: '#4E575F',
      },
      quality: initialQuality,
    };

    set({
      hasModel: true,
      isUnfolded: false, // 导入模型后默认不自动展开
      modelName: result.name,
      modelStats: { ...initialStats },
      importedModelSnapshot: importedSnapshot,
      faces: JSON.parse(JSON.stringify(result.faces)),
      islands: JSON.parse(JSON.stringify(initialIslands)),
      parts: JSON.parse(JSON.stringify(result.parts)),
      segaDiagnostics: diag || null,
      objManufacturing: JSON.parse(JSON.stringify(objManufacturing)),
      objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
      objRegionReport: null,
      objInspectionMode: 'off',
      objInspectionEdgeId: null,
      autoNaturalSeams: objReport ? false : get().autoNaturalSeams,
      pdoMeta: null,
      highlightSmallFaces: false,
      smallFaceIds: smallAnalysis.smallFaceIds,
      deletedEyeFaceIds: [],
      carvedHoles: [],
      deletedFacesBackup: [],
      historyStack: [],
      customSeamKeys: [],
      customSeamSegments: [],
      unfoldHistory: [],
      unfoldVariant: 0,
      currentStrategyLabel: '标准长边 · 谷折优先方案',
      activeHistoryId: null,
      selectedFaceId: null,
      selectedIslandId: null,
      selectedPartId: null, // Show all parts in full vivid colors on newly loaded model
      hoveredFaceId: null,
      hoveredIslandId: null,
      activePage: 0,
      hasAutoRepaired: false,
      quality: initialQuality,
      statusMessage: `✓ 已载入 ${result.name} · ${result.faces.length.toLocaleString()} 面 · ${engineTag}${topologyTag}${wasmTag}`
    });

    if (get().autoNaturalSeams) {
      get().applyAutoNaturalSeams('spine');
    }
  },

  loadImportedPdoProject: (data) => {
    const dimsMm = data.modelStats?.dimensionsMm || { x: 248, y: 315, z: 162 };
    const dimsStr = `${(dimsMm.x / 10).toFixed(1)}×${(dimsMm.z / 10).toFixed(1)}×${(dimsMm.y / 10).toFixed(1)} cm`;
    const initialStats = {
      originalFaces: data.modelStats?.originalFaces || data.faces.length,
      vertices: data.modelStats?.vertices || 0,
      dimensions: dimsStr,
      dimensionsMm: { ...dimsMm },
      initialDimensionsMm: { ...dimsMm },
    };

    const curPaper = get().paperConfig;
    const nextPaper: PaperConfig = {
      ...curPaper,
      ...(data.paperConfig || {}),
      flapWidthMm: data.flapWidthMm ?? curPaper.flapWidthMm,
    };

    const smallAnalysis = analyzeSmallFaces(data.faces, dimsMm, 4.0);
    const initialQuality = inspectModelQuality(data.faces, data.islands, dimsMm, nextPaper);
    const hasTexture = Boolean(data.textureUrl);

    const importedSnapshot: ImportedModelSnapshot = {
      modelName: data.modelName,
      isUnfolded: true,
      pdoMeta: data.pdoMeta ? JSON.parse(JSON.stringify(data.pdoMeta)) : null,
      modelStats: { ...initialStats },
      faces: JSON.parse(JSON.stringify(data.faces)),
      rawOriginalFaces: JSON.parse(JSON.stringify(data.faces)),
      parts: JSON.parse(JSON.stringify(data.parts)),
      islands: JSON.parse(JSON.stringify(data.islands)),
      segaDiagnostics: data.segaDiagnostics || null,
      objManufacturing: null,
      objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
      objRegionReport: null,
      textureUrl: data.textureUrl || null,
      texturePreset: hasTexture ? 'pdo_embedded' : 'default',
      materialFileName: hasTexture ? `${data.modelName}_pdo_tex.png` : null,
      mtlMaterials: data.mtlMaterials ? { ...data.mtlMaterials } : {},
      materials: {
        furMain: '#C19D76',
        earInner: '#D1A2A0',
        eye: '#283847',
        nose: '#4E575F',
      },
      quality: initialQuality,
    };

    const quadCount = data.pdoMeta?.quadCount ?? 0;
    const polyBadge = quadCount > 0 ? ` · 保留 ${quadCount} 个原生四边面` : '';

    set({
      hasModel: true,
      isUnfolded: true,
      activeStep: 2, // Switch to 3D + 2D Split View so user immediately sees restored 3D model + 2D parts!
      activeRailTool: 'seam',
      activePage: -1, // Display all PDO parts simultaneously on the 2D drafting canvas
      projectTitle: data.modelName,
      modelName: data.modelName,
      modelStats: { ...initialStats },
      importedModelSnapshot: importedSnapshot,
      faces: data.faces,
      islands: data.islands,
      parts: data.parts,
      segaDiagnostics: data.segaDiagnostics || null,
      objManufacturing: null,
      objRegionToleranceMm: OBJ_REGION_DEFAULT_TOLERANCE_MM,
      objRegionReport: null,
      objInspectionMode: 'off',
      objInspectionEdgeId: null,
      pdoMeta: data.pdoMeta || null,
      paperConfig: nextPaper,
      smoothThresholdDeg: data.smoothThresholdDeg ?? 15.0,
      textureUrl: data.textureUrl || null,
      texturePreset: hasTexture ? 'pdo_embedded' : 'default',
      materialFileName: hasTexture ? `${data.modelName}_pdo_tex.png` : null,
      mtlMaterials: data.mtlMaterials || {},
      colorMode: hasTexture ? 'material' : 'parts',
      autoNaturalSeams: false, // Preserve original Pepakura author's exact seams and 2D layout!
      partSeamBreakdown: [],
      highlightSmallFaces: false,
      smallFaceIds: smallAnalysis.smallFaceIds,
      deletedEyeFaceIds: [],
      carvedHoles: [],
      deletedFacesBackup: [],
      historyStack: [],
      customSeamKeys: [],
      customSeamSegments: [],
      unfoldHistory: [],
      unfoldVariant: 0,
      currentStrategyLabel: 'Pepakura (.pdo) 原生无损刀版',
      activeHistoryId: null,
      selectedFaceId: null,
      selectedIslandId: null,
      selectedPartId: null,
      hoveredFaceId: null,
      hoveredIslandId: null,
      hasAutoRepaired: false,
      quality: initialQuality,
      statusMessage: `✓ 已无损导入 Pepakura 工程 ${data.modelName}.pdo · ${data.faces.length.toLocaleString()} 面 / ${
        initialStats.vertices.toLocaleString()
      } 顶点 / ${data.islands.length} 个 2D 零件${polyBadge}`,
    });
  },

  setModelDimensions: (targetDims, uniformAxis) => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0 || !Object.values(targetDims).every(Number.isFinite)) return;

    const cur = state.modelStats.dimensionsMm;
    const axes = ['x', 'y', 'z'] as const;
    if (uniformAxis && cur[uniformAxis] <= 0) return;
    if (axes.every((axis) => Math.abs(targetDims[axis] - cur[axis]) <= 1e-10 * Math.max(1, cur[axis]))) return;
    const requested = { x: Math.max(targetDims.x, 5), y: Math.max(targetDims.y, 5), z: Math.max(targetDims.z, 5) };
    axes.forEach((axis) => { if (cur[axis] === 0 && targetDims[axis] === 0) requested[axis] = 0; });
    const ratios = axes.filter((axis) => cur[axis] > 0).map((axis) => targetDims[axis] / cur[axis]);
    const uniform = uniformAxis !== undefined || axes.every((axis) => cur[axis] > 0 || targetDims[axis] === 0) &&
      ratios.every((ratio) => ratio > 0 && Math.abs(ratio - ratios[0]) <= 1e-10 * Math.max(1, ratios[0]));
    const factor = uniformAxis ? requested[uniformAxis] / cur[uniformAxis] : ratios[0] ?? 1;
    const dims = uniform ? { x: cur.x * factor, y: cur.y * factor, z: cur.z * factor } : requested;
    if (uniform && Math.abs(factor - 1) <= 1e-10) return;
    const { x: tgtX, y: tgtY, z: tgtZ } = dims;
    const { x: curX, y: curY, z: curZ } = cur;
    const histStep = createHistoryStep(state, `调整尺寸至 ${tgtX.toFixed(2)}×${tgtY.toFixed(2)}×${tgtZ.toFixed(2)}mm`);
    const scaleX = uniform ? factor : tgtX / (curX || 1);
    const scaleY = uniform ? factor : tgtY / (curY || 1);
    const scaleZ = uniform ? factor : tgtZ / (curZ || 1);
    const preserveLayout = uniform && state.islands.length > 0;

    const newFaces: FaceData[] = state.faces.map((f) => {
      const normal = uniform ? f.normal : [f.normal[0] / scaleX, f.normal[1] / scaleY, f.normal[2] / scaleZ];
      const normalLength = Math.hypot(...normal);
      return {
        ...f,
        vertices: f.vertices.map((v) => [v[0] * scaleX, v[1] * scaleY, v[2] * scaleZ]),
        normal: uniform ? f.normal : normal.map((value) => normalLength ? value / normalLength : 0) as [number, number, number],
        uv2D: preserveLayout ? f.uv2D.map(([x, y]) => [x * factor, y * factor]) : f.uv2D,
      };
    });

    // Rescale custom seam segments if any
    const newCustomSegments: [[number, number, number], [number, number, number]][] = state.customSeamSegments.map((s) => [
      [s[0][0] * scaleX, s[0][1] * scaleY, s[0][2] * scaleZ] as [number, number, number],
      [s[1][0] * scaleX, s[1][1] * scaleY, s[1][2] * scaleZ] as [number, number, number],
    ]);

    // Rescale parts boundaryEdges (分件缝合闭环白线，确保随模型同步缩放)
    const newParts: PartInfo[] = state.parts.map((p) => {
      if (!p.boundaryEdges || p.boundaryEdges.length === 0) return p;
      return {
        ...p,
        boundaryEdges: p.boundaryEdges.map((edge) => [
          [edge[0][0] * scaleX, edge[0][1] * scaleY, edge[0][2] * scaleZ] as [number, number, number],
          [edge[1][0] * scaleX, edge[1][1] * scaleY, edge[1][2] * scaleZ] as [number, number, number],
        ]),
      };
    });

    // Rescale partSeamBreakdown if any (各部件自动剖缝线段)
    const newPartSeamBreakdown: PartSeamInfo[] = (state.partSeamBreakdown || []).map((ps) => ({
      ...ps,
      segments: ps.segments.map((seg) => [
        [seg[0][0] * scaleX, seg[0][1] * scaleY, seg[0][2] * scaleZ] as [number, number, number],
        [seg[1][0] * scaleX, seg[1][1] * scaleY, seg[1][2] * scaleZ] as [number, number, number],
      ]),
    }));

    const scaledSeamKeys = new Map<string, string>();
    state.faces.forEach((face, index) => {
      face.vertices.forEach((point, corner) => {
        const next = (corner + 1) % face.vertices.length;
        scaledSeamKeys.set(
          spatialEdgeKey(point, face.vertices[next]),
          spatialEdgeKey(newFaces[index].vertices[corner], newFaces[index].vertices[next])
        );
      });
    });
    const newCustomSeamKeys = state.customSeamKeys.map((key) => scaledSeamKeys.get(key) ?? key);
    const facesById = new Map(newFaces.map((face) => [face.id, face]));
    const scaledIslands = preserveLayout ? state.islands.map((island) => ({
      ...island,
      position: { x: island.position.x * factor, y: island.position.y * factor },
      bounds: { width: island.bounds.width * factor, height: island.bounds.height * factor },
      objRegion: island.objRegion ? scaleObjRegionCertificate(
        island.faceIds.map((id) => facesById.get(id)!), island.objRegion, factor,
      ) : undefined,
      flaps: island.flaps.map((flap) => {
        const a = flap.points[0], b = flap.points[flap.points.length - 1];
        const length = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
        if (length === 0) return { ...flap, points: flap.points.map(([x, y]) => [x * factor, y * factor] as [number, number]) };
        const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length;
        // Reference depths prevent repeated size changes from progressively shrinking tabs.
        const resizeReference = flap.resizeReference ?? {
          edgeLength: length,
          depths: flap.points.map(([x, y]) => (y - a[1]) * ux - (x - a[0]) * uy),
        };
        const depthScale = Math.min(1, length * factor / resizeReference.edgeLength);
        return { ...flap, resizeReference, points: flap.points.map(([x, y], index) => {
          const along = (x - a[0]) * ux + (y - a[1]) * uy;
          const depth = resizeReference.depths[index] * depthScale;
          return [a[0] * factor + along * factor * ux - depth * uy,
            a[1] * factor + along * factor * uy + depth * ux] as [number, number];
        }) };
      }),
    })) : [];
    const invalidatedCertificates = preserveLayout ? state.islands.filter((island, index) => island.objRegion && !scaledIslands[index].objRegion).length : 0;
    const unfolded = preserveLayout ? {
      faces: newFaces, islands: scaledIslands,
      objRegionReport: state.objRegionReport ? {
        ...state.objRegionReport,
        rigidRegions: scaledIslands.filter((island) => island.objRegion?.mode === 'rigid').length,
        boundedRegions: scaledIslands.filter((island) => island.objRegion?.mode === 'bounded').length,
        restoredCertificates: scaledIslands.filter((island) => island.objRegion).length,
        rejectedRegions: state.objRegionReport.rejectedRegions + invalidatedCertificates,
        maxPairErrorMm: state.objRegionReport.maxPairErrorMm * factor,
      } : null,
    } : recomputeModelUnfold(
      newFaces, newParts, state.unfoldVariant, new Set(newCustomSeamKeys), undefined,
      newFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0,
    );

    const formatCm = (mm: number) => {
      const cm = mm / 10;
      return Number.isInteger(cm) ? cm.toString() : cm.toFixed(1);
    };
    const updatedDimensions = `${formatCm(tgtX)}×${formatCm(tgtZ)}×${formatCm(tgtY)} cm`;

    set({
      faces: unfolded.faces,
      objRegionReport: unfolded.objRegionReport ?? null,
      islands: unfolded.islands,
      parts: newParts,
      quality: inspectModelQuality(unfolded.faces, unfolded.islands, dims, state.paperConfig),
      hasAutoRepaired: false,
      objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'model_dimensions_changed'),
      objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
      objInspectionEdgeId: null,
      partSeamBreakdown: newPartSeamBreakdown,
      customSeamKeys: newCustomSeamKeys,
      customSeamSegments: newCustomSegments,
      historyStack: pushHistory(state.historyStack, histStep),
      modelStats: {
        ...state.modelStats,
        dimensions: updatedDimensions,
        dimensionsMm: { x: tgtX, y: tgtY, z: tgtZ },
        initialDimensionsMm: state.modelStats.initialDimensionsMm || { x: curX, y: curY, z: curZ },
      },
      statusMessage: `✓ 已更新模型成品尺寸：长(X) ${formatCm(tgtX)}cm × 宽(Z) ${formatCm(tgtZ)}cm × 高(Y) ${formatCm(tgtY)}cm${preserveLayout ? ` · 保留 ${scaledIslands.length} 个岛及现有切缝` : ''}${invalidatedCertificates ? ` · ${invalidatedCertificates} 个区域超出原校验条件，已撤销证书` : ''}`,
    });
  },

  resetModelDimensions: () => {
    const state = get();
    const init = state.modelStats.initialDimensionsMm;
    if (init) {
      get().setModelDimensions(init);
    }
  },

  setIsHardwareToolActive: (active) => set({ isHardwareToolActive: active }),
  addHardwareSocket: (socket) =>
    set((state) => ({
      hardwareSockets: [...state.hardwareSockets, socket],
      selectedSocketId: socket.id,
      statusMessage: `✓ 已添加实体配件孔位 [${socket.name}] (直径 ${socket.diameterMm}mm)`,
    })),
  updateHardwareSocket: (id, patch) =>
    set((state) => ({
      hardwareSockets: state.hardwareSockets.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    })),
  removeHardwareSocket: (id) =>
    set((state) => ({
      hardwareSockets: state.hardwareSockets.filter((s) => s.id !== id),
      selectedSocketId: state.selectedSocketId === id ? null : state.selectedSocketId,
      statusMessage: `✕ 已删除指定配件孔位`,
    })),
  clearAllHardwareSockets: () =>
    set({
      hardwareSockets: [],
      selectedSocketId: null,
      statusMessage: `✕ 已清空所有实体配件孔位`,
    }),
  addSymmetricSocket: (socketId) => {
    const state = get();
    const src = state.hardwareSockets.find((s) => s.id === socketId);
    if (!src) return;

    // Mirrored point across X=0 sagittal symmetry plane
    const mirroredPos: [number, number, number] = [-src.position[0], src.position[1], src.position[2]];
    const mirroredNormal: [number, number, number] = [-src.normal[0], src.normal[1], src.normal[2]];

    // Find the face closest to the mirrored position
    let bestFace = state.faces[0];
    let minD = Infinity;
    for (const f of state.faces) {
      const cx = (f.vertices[0][0] + f.vertices[1][0] + f.vertices[2][0]) / 3;
      const cy = (f.vertices[0][1] + f.vertices[1][1] + f.vertices[2][1]) / 3;
      const cz = (f.vertices[0][2] + f.vertices[1][2] + f.vertices[2][2]) / 3;
      const d = Math.hypot(cx - mirroredPos[0], cy - mirroredPos[1], cz - mirroredPos[2]);
      if (d < minD) {
        minD = d;
        bestFace = f;
      }
    }

    const newName = src.name.includes('左')
      ? src.name.replace('左', '右')
      : src.name.includes('右')
      ? src.name.replace('右', '左')
      : `${src.name} (对称镜像)`;

    const mirroredSocket: HardwareSocket = {
      id: `socket_${Date.now()}`,
      name: newName,
      faceId: bestFace ? bestFace.id : src.faceId,
      partId: bestFace ? bestFace.partId : src.partId,
      position: mirroredPos,
      normal: mirroredNormal,
      diameterMm: src.diameterMm,
      socketType: src.socketType,
      depthMm: src.depthMm,
      beadColor: src.beadColor,
      beadMaterial: src.beadMaterial,
      showBeadPreview: src.showBeadPreview,
      barycentric: [src.barycentric[0], src.barycentric[2], src.barycentric[1]],
      createdAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };

    set({
      hardwareSockets: [...state.hardwareSockets, mirroredSocket],
      selectedSocketId: mirroredSocket.id,
      statusMessage: `✨ 沿矢状面对称生成 [${mirroredSocket.name}] (直径 ${mirroredSocket.diameterMm}mm)`,
    });
  },
  setSelectedSocketId: (id) => set({ selectedSocketId: id }),
  setActiveHardwareConfig: (cfg) =>
    set((state) => ({
      activeHardwareConfig: { ...state.activeHardwareConfig, ...cfg },
    })),

  // Eye Face Elimination / Carving Actions
  setIsEyeCarvingActive: (active) => set({ isEyeCarvingActive: active }),
  setCarveMode: (mode) => set({ carveMode: mode }),
  setCarveRadiusMm: (r) => set({ carveRadiusMm: r }),
  setSymmetricCarve: (val) => set({ symmetricCarve: val }),
  setHoveredDeletedFaceId: (id) => set({ hoveredDeletedFaceId: id }),

  deleteEyeFaces: (targetFaceId, radiusMm) => {
    const state = get();
    const targetFace = state.faces.find((f) => f.id === targetFaceId);
    if (!targetFace) return;

    const idsToDelete = new Set<number>();
    idsToDelete.add(targetFaceId);

    // Calculate face center in 3D
    const c0 = targetFace.vertices[0];
    const c1 = targetFace.vertices[1];
    const c2 = targetFace.vertices[2];
    const targetCenter: [number, number, number] = [
      (c0[0] + c1[0] + c2[0]) / 3,
      (c0[1] + c1[1] + c2[1]) / 3,
      (c0[2] + c1[2] + c2[2]) / 3,
    ];
    const targetNormal = targetFace.normal || [0, 1, 0];

    // If user explicitly enabled radius mode:
    if (state.carveMode === 'radius') {
      let minX = Infinity, maxX = -Infinity;
      for (const f of state.faces) {
        for (const v of f.vertices) {
          if (v[0] < minX) minX = v[0];
          if (v[0] > maxX) maxX = v[0];
        }
      }
      const width3D = Math.max(maxX - minX, 0.001);
      const widthMm = Math.max(state.modelStats.dimensionsMm?.x || 248, 1);
      const mmToWorld3D = width3D / widthMm;
      const rMm = radiusMm ?? state.carveRadiusMm;
      const r3D = (rMm / 2) * mmToWorld3D;

      for (const f of state.faces) {
        if (f.id === targetFaceId) continue;
        const fc: [number, number, number] = [
          (f.vertices[0][0] + f.vertices[1][0] + f.vertices[2][0]) / 3,
          (f.vertices[0][1] + f.vertices[1][1] + f.vertices[2][1]) / 3,
          (f.vertices[0][2] + f.vertices[1][2] + f.vertices[2][2]) / 3,
        ];
        const dist = Math.hypot(fc[0] - targetCenter[0], fc[1] - targetCenter[1], fc[2] - targetCenter[2]);
        if (dist <= r3D * 1.25) {
          idsToDelete.add(f.id);
        }
      }
    }

    // Mirrored symmetry deletion across X=0 sagittal plane (if enabled)
    const mirroredDeletedIds = new Set<number>();
    let mirroredTargetCenter: [number, number, number] | null = null;
    if (state.symmetricCarve) {
      mirroredTargetCenter = [
        -targetCenter[0],
        targetCenter[1],
        targetCenter[2],
      ];
      let bestSymFace: FaceData | null = null;
      let minSymDist = Infinity;
      for (const f of state.faces) {
        if (idsToDelete.has(f.id)) continue;
        const fc: [number, number, number] = [
          (f.vertices[0][0] + f.vertices[1][0] + f.vertices[2][0]) / 3,
          (f.vertices[0][1] + f.vertices[1][1] + f.vertices[2][1]) / 3,
          (f.vertices[0][2] + f.vertices[1][2] + f.vertices[2][2]) / 3,
        ];
        const dist = Math.hypot(fc[0] - mirroredTargetCenter[0], fc[1] - mirroredTargetCenter[1], fc[2] - mirroredTargetCenter[2]);
        if (dist < minSymDist) {
          minSymDist = dist;
          bestSymFace = f;
        }
      }
      if (bestSymFace && minSymDist < 0.25) {
        idsToDelete.add(bestSymFace.id);
        mirroredDeletedIds.add(bestSymFace.id);
      }
    }

    // Collect backup for undo & construct Topological Hole Lock Records
    const deletedFaces = state.faces.filter((f) => idsToDelete.has(f.id));

    // Calculate physical mm scaling factors
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const f of state.faces) {
      for (const [x, y, z] of f.vertices) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    const spanX = Math.max(maxX - minX, 1e-4);
    const spanY = Math.max(maxY - minY, 1e-4);
    const spanZ = Math.max(maxZ - minZ, 1e-4);
    const dims = state.modelStats.dimensionsMm || { x: 248, y: 315, z: 162 };
    const mmPerX = dims.x / spanX;
    const mmPerY = dims.y / spanY;
    const mmPerZ = dims.z / spanZ;

    const distMm = (p1: [number, number, number], p2: [number, number, number]) => {
      return Math.hypot(
        (p1[0] - p2[0]) * mmPerX,
        (p1[1] - p2[1]) * mmPerY,
        (p1[2] - p2[2]) * mmPerZ
      );
    };

    const primaryFaces = deletedFaces.filter((f) => !mirroredDeletedIds.has(f.id));
    let maxExtentMm = 0;
    primaryFaces.forEach((f) => {
      f.vertices.forEach((v) => {
        const d = distMm(v, targetCenter);
        if (d > maxExtentMm) maxExtentMm = d;
      });
    });

    const protectionRadiusMm = Math.max(
      maxExtentMm + 8.0,
      (radiusMm ?? state.carveRadiusMm) + 6.0,
      14.0
    );

    const newHoleRecords: CarvedHoleRecord[] = [
      {
        id: `hole_${Date.now()}_main`,
        center: targetCenter,
        radiusMm: protectionRadiusMm,
        deletedFaceIds: primaryFaces.map((f) => f.id),
        boundaryVertices: primaryFaces.flatMap((f) => f.vertices),
      },
    ];

    if (mirroredTargetCenter && mirroredDeletedIds.size > 0) {
      const symFaces = deletedFaces.filter((f) => mirroredDeletedIds.has(f.id));
      newHoleRecords.push({
        id: `hole_${Date.now()}_sym`,
        center: mirroredTargetCenter,
        radiusMm: protectionRadiusMm,
        deletedFaceIds: symFaces.map((f) => f.id),
        boundaryVertices: symFaces.flatMap((f) => f.vertices),
      });
    }

    const newBackup = [
      ...state.deletedFacesBackup,
      {
        timestamp: Date.now(),
        faces: deletedFaces,
        description: `删除三角面 #${Array.from(idsToDelete).join(', #')}`,
        carvedHoleIds: newHoleRecords.map((h) => h.id),
      },
    ];

    // Filter out deleted faces directly (no beads or fake sockets)
    const newFaces = state.faces.filter((f) => !idsToDelete.has(f.id));
    const newParts = state.parts.map((p) => ({
      ...p,
      faceCount: newFaces.filter((f) => f.partId === p.id).length,
    }));

    const histStep = createHistoryStep(state, `删除三角面 #${Array.from(idsToDelete).join(', #')}`);

    // Recompute 2D unfolding without deleted faces
    const combinedSeamKeys = new Set([...state.customSeamKeys]);
    const res = recomputeModelUnfold(newFaces, newParts, state.unfoldVariant, combinedSeamKeys, undefined,
      newFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0);
    const freshQuality = inspectModelQuality(res.faces, res.islands, state.modelStats.dimensionsMm, state.paperConfig, {}, false);

    set({
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: res.islands,
      parts: newParts,
      objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'faces_deleted'),
      objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
      objInspectionEdgeId: null,
      hardwareSockets: [], // Clear any simulated bead sockets completely
      deletedEyeFaceIds: [...state.deletedEyeFaceIds, ...Array.from(idsToDelete)],
      carvedHoles: [...state.carvedHoles, ...newHoleRecords],
      deletedFacesBackup: newBackup,
      historyStack: pushHistory(state.historyStack, histStep),
      quality: freshQuality,
      modelStats: {
        ...state.modelStats,
        originalFaces: res.faces.length,
      },
      statusMessage: `✓ 已直接删除三角面 #${Array.from(idsToDelete).join(', #')} (已建立孔洞拓扑锁与 ${protectionRadiusMm.toFixed(1)}mm 几何保护区，后续小面融合绝不回填，剩余 ${res.faces.length} 面)`,
    });
  },

  undoDeleteEyeFaces: () => {
    const state = get();
    if (state.deletedFacesBackup.length === 0) return;

    const newBackup = [...state.deletedFacesBackup];
    const lastRecord = newBackup.pop()!;
    const restoredIds = new Set(lastRecord.faces.map((f) => f.id));
    const removedHoleIds = new Set(lastRecord.carvedHoleIds || []);

    // Merge restored faces back into faces
    const restoredFaces = [...state.faces, ...lastRecord.faces].sort((a, b) => a.id - b.id);
    const newParts = state.parts.map((p) => ({
      ...p,
      faceCount: restoredFaces.filter((f) => f.partId === p.id).length,
    }));

    const combinedSeamKeys = new Set([...state.customSeamKeys]);
    const res = recomputeModelUnfold(restoredFaces, newParts, state.unfoldVariant, combinedSeamKeys, undefined,
      restoredFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0);
    const freshQuality = inspectModelQuality(res.faces, res.islands, state.modelStats.dimensionsMm, state.paperConfig, {}, false);

    set({
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: res.islands,
      parts: newParts,
      objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'deleted_faces_restored_requires_structure_revalidation'),
      objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
      objInspectionEdgeId: null,
      carvedHoles: state.carvedHoles.filter((h) => !removedHoleIds.has(h.id)),
      deletedFacesBackup: newBackup,
      deletedEyeFaceIds: state.deletedEyeFaceIds.filter((id) => !restoredIds.has(id)),
      quality: freshQuality,
      modelStats: {
        ...state.modelStats,
        originalFaces: res.faces.length,
      },
      statusMessage: `↺ 撤销成功：已恢复 ${lastRecord.faces.length} 个被消除的三角面片并解除孔洞保护锁`,
    });
  },

  undo: () => {
    const state = get();
    if (state.historyStack.length === 0) {
      if (state.deletedFacesBackup && state.deletedFacesBackup.length > 0) {
        state.undoDeleteEyeFaces();
      } else {
        set({ statusMessage: '⚠ 没有可撤销的上一步操作' });
      }
      return;
    }

    const stack = [...state.historyStack];
    const prevStep = stack.pop()!;

    set({
      faces: prevStep.faces,
      islands: prevStep.islands,
      parts: prevStep.parts,
      segaDiagnostics: prevStep.segaDiagnostics ?? null,
      unfoldHistory: prevStep.unfoldHistory ?? state.unfoldHistory,
      objManufacturing: JSON.parse(JSON.stringify(prevStep.objManufacturing ?? null)),
      objRegionToleranceMm: readObjRegionToleranceMm(prevStep.objRegionToleranceMm),
      objRegionReport: JSON.parse(JSON.stringify(prevStep.objRegionReport ?? null)),
      objInspectionMode: 'off',
      objInspectionEdgeId: null,
      modelStats: prevStep.modelStats,
      customSeamKeys: prevStep.customSeamKeys,
      customSeamSegments: prevStep.customSeamSegments,
      deletedEyeFaceIds: prevStep.deletedEyeFaceIds,
      carvedHoles: prevStep.carvedHoles,
      deletedFacesBackup: prevStep.deletedFacesBackup,
      unfoldVariant: prevStep.unfoldVariant,
      isUnfolded: prevStep.isUnfolded,
      activeStep: prevStep.activeStep,
      quality: prevStep.quality || state.quality,
      hardwareSockets: prevStep.hardwareSockets || state.hardwareSockets,
      historyStack: stack,
      selectedFaceId: null,
      selectedIslandId: null,
      statusMessage: `↩ 已撤销到上一步：${prevStep.description}${stack.length > 0 ? ` (还可撤销 ${stack.length} 步)` : ' (已撤销至最初状态)'}`,
    });

    if (state.activeStep >= 4) {
      get().packIslandsToPaper();
    }
  },

  restoreSingleDeletedFace: (faceId: number) => {
    const state = get();
    // Find the face data across backups
    let targetFace: FaceData | null = null;
    for (let i = state.deletedFacesBackup.length - 1; i >= 0; i--) {
      const rec = state.deletedFacesBackup[i];
      const found = rec.faces.find((f) => f.id === faceId);
      if (found) {
        targetFace = found;
        break;
      }
    }

    // Fallback: look up in initial imported model snapshot if backup was cleared/not persisted
    if (!targetFace && state.importedModelSnapshot) {
      targetFace = state.importedModelSnapshot.faces.find((f) => f.id === faceId) || null;
    }

    if (!targetFace) {
      set({ statusMessage: `⚠ 未在历史记录中找到三角面 #${faceId} 的几何数据` });
      return;
    }

    const histStep = createHistoryStep(state, `恢复三角面 #${faceId}`);

    // Merge restored face back into faces
    const restoredFaces = [...state.faces, targetFace].sort((a, b) => a.id - b.id);
    const newParts = state.parts.map((p) => ({
      ...p,
      faceCount: restoredFaces.filter((f) => f.partId === p.id).length,
    }));

    const combinedSeamKeys = new Set([...state.customSeamKeys]);
    const res = recomputeModelUnfold(restoredFaces, newParts, state.unfoldVariant, combinedSeamKeys, undefined,
      restoredFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0);
    const freshQuality = inspectModelQuality(res.faces, res.islands, state.modelStats.dimensionsMm, state.paperConfig, {}, false);

    // Remove face from deletedEyeFaceIds
    const newDeletedIds = state.deletedEyeFaceIds.filter((id) => id !== faceId);

    // Update carvedHoles: remove faceId from holes, and drop hole if empty
    const newCarvedHoles = state.carvedHoles
      .map((h) => ({
        ...h,
        deletedFaceIds: h.deletedFaceIds.filter((id) => id !== faceId),
      }))
      .filter((h) => h.deletedFaceIds.length > 0);

    // Update deletedFacesBackup: remove this face
    const newBackup = state.deletedFacesBackup
      .map((rec) => ({
        ...rec,
        faces: rec.faces.filter((f) => f.id !== faceId),
      }))
      .filter((rec) => rec.faces.length > 0);

    set({
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: res.islands,
      parts: newParts,
      objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'single_face_restored_requires_structure_revalidation'),
      objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
      objInspectionEdgeId: null,
      carvedHoles: newCarvedHoles,
      deletedEyeFaceIds: newDeletedIds,
      deletedFacesBackup: newBackup,
      hoveredDeletedFaceId: state.hoveredDeletedFaceId === faceId ? null : state.hoveredDeletedFaceId,
      quality: freshQuality,
      historyStack: pushHistory(state.historyStack, histStep),
      modelStats: {
        ...state.modelStats,
        originalFaces: res.faces.length,
      },
      statusMessage: `↺ 已恢复三角面 #${faceId} 至 3D 模型 (当前剩余 ${res.faces.length} 面)`,
    });

    if (state.activeStep >= 4) {
      get().packIslandsToPaper();
    }
  },

  restoreAllDeletedFaces: () => {
    const state = get();
    if (state.deletedEyeFaceIds.length === 0 && state.deletedFacesBackup.length === 0) return;

    const histStep = createHistoryStep(state, '恢复全部被删面片');

    // Collect all faces from all backups
    const allFacesMap = new Map<number, FaceData>();
    state.faces.forEach((f) => allFacesMap.set(f.id, f));
    state.deletedFacesBackup.forEach((rec) => {
      rec.faces.forEach((f) => allFacesMap.set(f.id, f));
    });
    if (state.importedModelSnapshot) {
      const deletedSet = new Set(state.deletedEyeFaceIds);
      state.importedModelSnapshot.faces.forEach((f) => {
        if (deletedSet.has(f.id)) {
          allFacesMap.set(f.id, f);
        }
      });
    }

    const allRestored = Array.from(allFacesMap.values()).sort((a, b) => a.id - b.id);
    const newParts = state.parts.map((p) => ({
      ...p,
      faceCount: allRestored.filter((f) => f.partId === p.id).length,
    }));

    const combinedSeamKeys = new Set([...state.customSeamKeys]);
    const res = recomputeModelUnfold(allRestored, newParts, state.unfoldVariant, combinedSeamKeys, undefined,
      allRestored.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0);
    const freshQuality = inspectModelQuality(res.faces, res.islands, state.modelStats.dimensionsMm, state.paperConfig, {}, false);

    set({
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: res.islands,
      parts: newParts,
      objManufacturing: invalidateObjManufacturing(state.objManufacturing, 'all_deleted_faces_restored_requires_structure_revalidation'),
      objInspectionMode: state.objInspectionMode === 'off' ? 'off' : 'mesh',
      objInspectionEdgeId: null,
      carvedHoles: [],
      deletedFacesBackup: [],
      deletedEyeFaceIds: [],
      hoveredDeletedFaceId: null,
      historyStack: pushHistory(state.historyStack, histStep),
      quality: freshQuality,
      modelStats: {
        ...state.modelStats,
        originalFaces: res.faces.length,
      },
      statusMessage: `↺ 已重置复原：全部被消除的面片已重新恢复至 3D 模型拓扑 (孔洞保护锁已全部释放)`,
    });
  },

  unfoldModel: () => {
    const state = get();
    if (!state.hasModel) return;
    const isObjModel = state.faces.some((face) => face.objSourceFaceId !== undefined);
    const seamRes = isObjModel
      ? { allSeamKeys: new Set<string>(), allSegments: state.customSeamSegments, partSeams: state.partSeamBreakdown }
      : detectAllPartsNaturalSeams(state.faces, state.parts, 'spine');
    const combinedSeamKeys = new Set([...state.customSeamKeys, ...seamRes.allSeamKeys]);
    const res = recomputeModelUnfold(
      state.faces,
      state.parts,
      state.unfoldVariant,
      combinedSeamKeys,
      isObjModel && state.islands.length > 0 ? state.islands : undefined,
      isObjModel ? state.objRegionToleranceMm : 0
    );
    set({
      isUnfolded: true,
      autoNaturalSeams: isObjModel ? state.autoNaturalSeams : true,
      customSeamKeys: Array.from(combinedSeamKeys),
      customSeamSegments: seamRes.allSegments,
      partSeamBreakdown: seamRes.partSeams,
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: res.islands,
      currentStrategyLabel: res.strategyLabel,
      selectedIslandId: null,
      selectedFaceId: null,
      objInspectionEdgeId: null,
      statusMessage: isObjModel
        ? `OBJ 面片展开完成 · 保留手动切缝 ${combinedSeamKeys.size} 边 · ${res.islands.length} 个岛 / ${res.faces.length} 个工作面`
        : `✓ 已完成 2D 纸样展开 · 自动应用智能隐蔽剖缝 (${combinedSeamKeys.size} 边) · 共 ${res.islands.length} 个独立纸样岛屿 (${res.faces.length.toLocaleString()} 面)`
    });
    get().packIslandsToPaper();
  },

  reunfoldModel: () => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0) return;

    // 1. Preserve the current/previous unfolded layout in `unfoldHistory`
    const updatedHistory = [...state.unfoldHistory];
    if (state.isUnfolded && state.islands.length > 0) {
      const verNum = updatedHistory.length + 1;
      const clonedFaces: FaceData[] = JSON.parse(JSON.stringify(state.faces));
      const clonedIslands: IslandData[] = JSON.parse(JSON.stringify(state.islands));

      updatedHistory.unshift({
        id: `unfold_v${verNum}_${Date.now()}`,
        version: `V${verNum}.0`,
        timestamp: new Date().toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        strategyLabel: state.currentStrategyLabel,
        flapWidthMm: state.paperConfig.flapWidthMm,
        islandCount: state.islands.length,
        faces: clonedFaces,
        islands: clonedIslands,
        parts: JSON.parse(JSON.stringify(state.parts)),
        segaDiagnostics: state.segaDiagnostics ? { ...state.segaDiagnostics } : null,
        objManufacturing: JSON.parse(JSON.stringify(state.objManufacturing ?? null)),
        objRegionToleranceMm: state.objRegionToleranceMm,
        objRegionReport: JSON.parse(JSON.stringify(state.objRegionReport)),
        modelStats: JSON.parse(JSON.stringify(state.modelStats)),
        customSeamKeys: [...state.customSeamKeys],
        customSeamSegments: JSON.parse(JSON.stringify(state.customSeamSegments)),
      });
    }

    // 2. Automatically compute and apply smart natural seams (躯干脊柱/腹底 + 四肢内侧 + 尾巴底侧)
    const isObjModel = state.faces.some((face) => face.objSourceFaceId !== undefined);
    const seamRes = isObjModel
      ? { allSeamKeys: new Set<string>(), allSegments: state.customSeamSegments, partSeams: state.partSeamBreakdown }
      : detectAllPartsNaturalSeams(state.faces, state.parts, 'spine');
    const affectedFaceIds = new Set<number>();
    seamRes.partSeams.forEach((ps) => ps.faceIds.forEach((fid) => affectedFaceIds.add(fid)));

    const updatedFaces = state.faces.map((f) =>
      affectedFaceIds.has(f.id) ? { ...f, isSeam: true } : f
    );

    const combinedSeamKeys = new Set([...state.customSeamKeys, ...seamRes.allSeamKeys]);

    // 3. Compute new unfolded layout using the next Kruskal strategy variant
    const nextVariant = state.unfoldVariant + 1;
    const res = recomputeModelUnfold(
      updatedFaces,
      state.parts,
      nextVariant,
      combinedSeamKeys,
      isObjModel && state.isUnfolded ? state.islands : undefined,
      isObjModel ? state.objRegionToleranceMm : 0
    );

    // Also add a snapshot to global snapshots
    const nextSnapVer = `v1.${state.snapshots.length + 1}`;
    const newSnap: HistorySnapshot = {
      id: nextSnapVer,
      version: nextSnapVer,
      description: `重新展开 (智能剖缝自愈 · ${res.strategyLabel})`,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      faceCount: res.faces.length,
      islandCount: res.islands.length,
      isCurrent: true,
    };

    const freshQuality = inspectModelQuality(
      res.faces,
      res.islands,
      state.modelStats.dimensionsMm,
      state.paperConfig
    );

    const laidOutIslands = autoLayoutIslandsDraft(res.islands, res.faces);
    const histStep = createHistoryStep(state, `重新展开 (${res.strategyLabel})`);
    set({
      isUnfolded: true,
      autoNaturalSeams: isObjModel ? state.autoNaturalSeams : true,
      customSeamKeys: Array.from(combinedSeamKeys),
      customSeamSegments: seamRes.allSegments,
      partSeamBreakdown: seamRes.partSeams,
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: laidOutIslands,
      quality: freshQuality,
      hasAutoRepaired: false,
      unfoldHistory: updatedHistory,
      unfoldVariant: nextVariant,
      currentStrategyLabel: res.strategyLabel,
      activeHistoryId: null,
      selectedIslandId: null,
      selectedFaceId: null,
      objInspectionEdgeId: null,
      historyStack: pushHistory(state.historyStack, histStep),
      snapshots: [newSnap, ...state.snapshots.map((s) => ({ ...s, isCurrent: false }))],
      statusMessage: isObjModel
        ? `OBJ 面片重新展开完成（${res.strategyLabel}）· 保留手动切缝 ${combinedSeamKeys.size} 边 · 已保留 ${updatedHistory.length} 个历史版本`
        : `✓ 已重新展开 (${res.strategyLabel} · 自动应用智能剖缝 ${combinedSeamKeys.size} 边) · 已保留上一版展开历史 (共 ${updatedHistory.length} 个历史版本)`,
    });
    if (get().activeStep >= 4) {
      get().packIslandsToPaper();
    }
  },

  applyTorsoSeamCut: (mode: 'spine' | 'belly' | 'both') => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0) return;

    set({ isProcessing: true, statusMessage: '● 正在计算躯干几何中轴线并生成剖缝...' });

    const targetPartId = state.selectedPartId || undefined;
    const detected = detectSpineAndBellySeams(state.faces, state.parts, targetPartId);

    let addedKeys: string[] = [];
    let addedSegments: [number, number, number][][] = [];
    let seamLabel = '';

    if (mode === 'spine') {
      addedKeys = Array.from(detected.spineEdgeKeys);
      addedSegments = detected.spineSegments;
      seamLabel = '背部脊椎剖缝 (背缝展开)';
    } else if (mode === 'belly') {
      addedKeys = Array.from(detected.bellyEdgeKeys);
      addedSegments = detected.bellySegments;
      seamLabel = '腹底中缝剖切 (腹缝展开)';
    } else {
      addedKeys = Array.from(new Set([...detected.spineEdgeKeys, ...detected.bellyEdgeKeys]));
      addedSegments = [...detected.spineSegments, ...detected.bellySegments];
      seamLabel = '脊椎 + 腹底对称双剖';
    }

    if (addedKeys.length === 0) {
      set({
        isProcessing: false,
        statusMessage: '未在所选部件上检测到可剖分的内部流形棱边，请选中主躯干部件再试',
      });
      return;
    }

    const mergedKeys = Array.from(new Set([...state.customSeamKeys, ...addedKeys]));
    const mergedSegments = [...state.customSeamSegments, ...(addedSegments as [[number, number, number], [number, number, number]][])];

    const affectedFaceIds = new Set(
      mode === 'spine'
        ? detected.spineFaceIds
        : mode === 'belly'
        ? detected.bellyFaceIds
        : [...detected.spineFaceIds, ...detected.bellyFaceIds]
    );

    const updatedFaces = state.faces.map((f) =>
      affectedFaceIds.has(f.id) ? { ...f, isSeam: true } : f
    );

    // Save previous unfold into unfoldHistory if unfolded
    const updatedHistory = [...state.unfoldHistory];
    if (state.isUnfolded && state.islands.length > 0) {
      const verNum = updatedHistory.length + 1;
      const clonedFaces: FaceData[] = JSON.parse(JSON.stringify(state.faces));
      const clonedIslands: IslandData[] = JSON.parse(JSON.stringify(state.islands));

      updatedHistory.unshift({
        id: `seam_v${verNum}_${Date.now()}`,
        version: `V${verNum}.0`,
        timestamp: new Date().toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        strategyLabel: state.currentStrategyLabel,
        flapWidthMm: state.paperConfig.flapWidthMm,
        islandCount: state.islands.length,
        faces: clonedFaces,
        islands: clonedIslands,
        parts: JSON.parse(JSON.stringify(state.parts)),
        segaDiagnostics: state.segaDiagnostics ? { ...state.segaDiagnostics } : null,
        objManufacturing: JSON.parse(JSON.stringify(state.objManufacturing ?? null)),
        objRegionToleranceMm: state.objRegionToleranceMm,
        objRegionReport: JSON.parse(JSON.stringify(state.objRegionReport)),
        modelStats: JSON.parse(JSON.stringify(state.modelStats)),
        customSeamKeys: [...state.customSeamKeys],
        customSeamSegments: JSON.parse(JSON.stringify(state.customSeamSegments)),
      });
    }

    const res = recomputeModelUnfold(
      updatedFaces,
      state.parts,
      state.unfoldVariant,
      new Set(mergedKeys),
      undefined,
      updatedFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0
    );

    const nextSnapVer = `v1.${state.snapshots.length + 1}`;
    const newSnap: HistorySnapshot = {
      id: nextSnapVer,
      version: nextSnapVer,
      description: `躯干剖切 (${seamLabel})`,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      faceCount: res.faces.length,
      islandCount: res.islands.length,
      isCurrent: true,
    };

    const freshQuality = inspectModelQuality(
      res.faces,
      res.islands,
      state.modelStats.dimensionsMm,
      state.paperConfig,
      {},
      false
    );

    const laidOutIslands = autoLayoutIslandsDraft(res.islands, res.faces);
    const histStep = createHistoryStep(state, `躯干剖切 (${seamLabel})`);
    set({
      isUnfolded: true,
      customSeamKeys: mergedKeys,
      customSeamSegments: mergedSegments,
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: laidOutIslands,
      quality: freshQuality,
      hasAutoRepaired: false,
      unfoldHistory: updatedHistory,
      snapshots: [newSnap, ...state.snapshots.map((s) => ({ ...s, isCurrent: false }))],
      isProcessing: false,
      selectedFaceId: null,
      selectedIslandId: null,
      objInspectionEdgeId: null,
      historyStack: pushHistory(state.historyStack, histStep),
      statusMessage: `✓ 已应用【${seamLabel}】：剖开 ${addedKeys.length} 条棱边，展开为 ${res.islands.length} 个平整紧凑岛面 (奇形怪状八爪鱼/窄颈已自动切断)`,
    });
    if (get().activeStep >= 4) {
      get().packIslandsToPaper();
    }
  },

  clearCustomSeams: () => {
    const state = get();
    if (!state.hasModel) return;

    set({ isProcessing: true, statusMessage: '● 正在重置自定义剖缝...' });

    const clearedFaces = state.faces.map((f) => ({ ...f, isSeam: false }));
    const res = recomputeModelUnfold(clearedFaces, state.parts, state.unfoldVariant, new Set(), undefined,
      clearedFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0);
    const freshQuality = inspectModelQuality(
      res.faces,
      res.islands,
      state.modelStats.dimensionsMm,
      state.paperConfig,
      {},
      false
    );

    const laidOutIslands = autoLayoutIslandsDraft(res.islands, res.faces);
    const histStep = createHistoryStep(state, '清除所有剖缝');
    set({
      customSeamKeys: [],
      customSeamSegments: [],
      partSeamBreakdown: [],
      autoNaturalSeams: false,
      faces: res.faces,
      objRegionReport: res.objRegionReport ?? null,
      islands: laidOutIslands,
      quality: freshQuality,
      hasAutoRepaired: false,
      isProcessing: false,
      historyStack: pushHistory(state.historyStack, histStep),
      statusMessage: '✓ 已清除所有剖缝，恢复默认连通展开',
    });
    if (get().activeStep >= 4) {
      get().packIslandsToPaper();
    }
  },

  applyAutoNaturalSeams: (torsoMode = 'spine') => {
    const state = get();
    if (!state.hasModel || state.faces.length === 0) return;

    set({ isProcessing: true, statusMessage: '● 正在全自动识别所有部件并应用自然/隐蔽剖缝...' });

    const res = detectAllPartsNaturalSeams(state.faces, state.parts, torsoMode);
    const affectedFaceIds = new Set<number>();
    res.partSeams.forEach((ps) => ps.faceIds.forEach((fid) => affectedFaceIds.add(fid)));

    const updatedFaces = state.faces.map((f) =>
      affectedFaceIds.has(f.id) ? { ...f, isSeam: true } : { ...f, isSeam: false }
    );

    // Save previous unfold into unfoldHistory if unfolded
    const updatedHistory = [...state.unfoldHistory];
    if (state.isUnfolded && state.islands.length > 0) {
      const verNum = updatedHistory.length + 1;
      const clonedFaces: FaceData[] = JSON.parse(JSON.stringify(state.faces));
      const clonedIslands: IslandData[] = JSON.parse(JSON.stringify(state.islands));

      updatedHistory.unshift({
        id: `auto_seam_v${verNum}_${Date.now()}`,
        version: `V${verNum}.0`,
        timestamp: new Date().toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        strategyLabel: state.currentStrategyLabel,
        flapWidthMm: state.paperConfig.flapWidthMm,
        islandCount: state.islands.length,
        faces: clonedFaces,
        islands: clonedIslands,
        parts: JSON.parse(JSON.stringify(state.parts)),
        segaDiagnostics: state.segaDiagnostics ? { ...state.segaDiagnostics } : null,
        objManufacturing: JSON.parse(JSON.stringify(state.objManufacturing ?? null)),
        objRegionToleranceMm: state.objRegionToleranceMm,
        objRegionReport: JSON.parse(JSON.stringify(state.objRegionReport)),
        modelStats: JSON.parse(JSON.stringify(state.modelStats)),
        customSeamKeys: [...state.customSeamKeys],
        customSeamSegments: JSON.parse(JSON.stringify(state.customSeamSegments)),
      });
    }

    const unfolded = recomputeModelUnfold(
      updatedFaces,
      state.parts,
      state.unfoldVariant,
      res.allSeamKeys,
      undefined,
      updatedFaces.some((face) => face.objSourceFaceId !== undefined) ? state.objRegionToleranceMm : 0
    );

    const nextSnapVer = `v1.${state.snapshots.length + 1}`;
    const newSnap: HistorySnapshot = {
      id: nextSnapVer,
      version: nextSnapVer,
      description: `全模型智能剖缝 (${res.totalCutEdges}边)`,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      faceCount: unfolded.faces.length,
      islandCount: unfolded.islands.length,
      isCurrent: true,
    };

    const freshQuality = inspectModelQuality(
      unfolded.faces,
      unfolded.islands,
      state.modelStats.dimensionsMm,
      state.paperConfig
    );

    const laidOutIslands = autoLayoutIslandsDraft(unfolded.islands, unfolded.faces);
    const histStep = createHistoryStep(state, `全模型智能剖缝 (${res.totalCutEdges}条)`);
    set({
      isUnfolded: true,
      autoNaturalSeams: true,
      hasAutoRepaired: false,
      customSeamKeys: Array.from(res.allSeamKeys),
      customSeamSegments: res.allSegments,
      partSeamBreakdown: res.partSeams,
      faces: unfolded.faces,
      objRegionReport: unfolded.objRegionReport ?? null,
      islands: laidOutIslands,
      quality: freshQuality,
      unfoldHistory: updatedHistory,
      snapshots: [newSnap, ...state.snapshots.map((s) => ({ ...s, isCurrent: false }))],
      isProcessing: false,
      historyStack: pushHistory(state.historyStack, histStep),
      statusMessage: `✓ 全模型智能剖缝已自动应用：自动识别 ${res.partSeams.length} 个部件并剖开 ${res.totalCutEdges} 条自然中缝/隐蔽缝`,
    });
    if (get().activeStep >= 4) {
      get().packIslandsToPaper();
    }
  },

  toggleAutoNaturalSeams: () => {
    const state = get();
    if (state.autoNaturalSeams && state.customSeamKeys.length > 0) {
      get().clearCustomSeams();
      set({ autoNaturalSeams: false, partSeamBreakdown: [] });
    } else {
      get().applyAutoNaturalSeams('spine');
    }
  },

  restoreUnfoldHistory: (historyId) => {
    const state = get();
    const target = state.unfoldHistory.find((h) => h.id === historyId);
    if (!target) return;

    const restoredFaces: FaceData[] = JSON.parse(JSON.stringify(target.faces));
    const restoredIslands: IslandData[] = JSON.parse(JSON.stringify(target.islands));
    let restoredStats = JSON.parse(JSON.stringify(target.modelStats ?? state.modelStats)) as EditorState['modelStats'];
    if (!target.modelStats && restoredFaces.some((face) => face.objSourceFaceId !== undefined)) {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      const vertexKeys = new Set<string>();
      for (const face of restoredFaces) {
        face.vertices.forEach((vertex, corner) => {
          vertexKeys.add(face.vertexIndices ? `id:${face.vertexIndices[corner]}` : `position:${vertex.join(',')}`);
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], vertex[axis]);
            max[axis] = Math.max(max[axis], vertex[axis]);
          }
        });
      }
      const dims = {
        x: (max[0] - min[0]) * OBJ_MM_PER_WORLD_UNIT,
        y: (max[1] - min[1]) * OBJ_MM_PER_WORLD_UNIT,
        z: (max[2] - min[2]) * OBJ_MM_PER_WORLD_UNIT,
      };
      const formatCm = (mm: number) => Number.isInteger(mm / 10) ? String(mm / 10) : (mm / 10).toFixed(1);
      restoredStats = {
        originalFaces: restoredFaces.length,
        vertices: vertexKeys.size,
        dimensions: `${formatCm(dims.x)}×${formatCm(dims.z)}×${formatCm(dims.y)} cm`,
        dimensionsMm: dims,
        initialDimensionsMm: { ...dims },
      };
    }
    const restoredManufacturing = JSON.parse(JSON.stringify(target.objManufacturing ?? null));

    set({
      isUnfolded: true,
      faces: restoredFaces,
      islands: restoredIslands,
      parts: target.parts ? JSON.parse(JSON.stringify(target.parts)) : state.parts,
      segaDiagnostics: target.segaDiagnostics === undefined ? state.segaDiagnostics : target.segaDiagnostics,
      modelStats: restoredStats,
      customSeamKeys: [...(target.customSeamKeys ?? [])],
      customSeamSegments: JSON.parse(JSON.stringify(target.customSeamSegments ?? [])),
      partSeamBreakdown: [],
      objManufacturing: target.modelStats
        ? restoredManufacturing
        : invalidateObjManufacturing(restoredManufacturing, 'legacy_unfold_history_missing_model_stats'),
      objRegionToleranceMm: readObjRegionToleranceMm(target.objRegionToleranceMm),
      objRegionReport: JSON.parse(JSON.stringify(target.objRegionReport ?? null)),
      objInspectionMode: 'off',
      objInspectionEdgeId: null,
      activeHistoryId: target.id,
      currentStrategyLabel: target.strategyLabel,
      paperConfig: {
        ...state.paperConfig,
        flapWidthMm: target.flapWidthMm,
      },
      selectedIslandId: null,
      selectedFaceId: null,
      statusMessage: `↺ 已恢复历史展开版本 ${target.version} (${target.strategyLabel} · 折边 ${target.flapWidthMm.toFixed(1)}mm)`,
    });
  },

  deleteUnfoldHistory: (historyId) => {
    const state = get();
    const target = state.unfoldHistory.find((h) => h.id === historyId);
    const nextHistory = state.unfoldHistory.filter((h) => h.id !== historyId);
    set({
      unfoldHistory: nextHistory,
      activeHistoryId: state.activeHistoryId === historyId ? null : state.activeHistoryId,
      statusMessage: target
        ? `✕ 已删除历史展开版本 ${target.version} (剩余 ${nextHistory.length} 个历史版本)`
        : `✕ 已删除指定展开历史版本`,
    });
  },

  runPartPatchRecognition: async () => {
    const state = get();
    if (!state.hasModel || state.isProcessing) return;
    const disabledReason = getPartPatchRecognitionDisabledReason(state.faces, state.parts, state.islands, state.isUnfolded);
    if (disabledReason) { set({ statusMessage: disabledReason }); return; }
    const request = Symbol();
    const segmentationRequest = activeSegmentationRequest;
    activePartPatchRequest = request;
    const stillCurrent = () => {
      const current = get();
      return activePartPatchRequest === request && current.currentProjectId === state.currentProjectId &&
        current.faces === state.faces && current.parts === state.parts && current.islands === state.islands &&
        current.objManufacturing === state.objManufacturing && current.isUnfolded === state.isUnfolded &&
        current.customSeamKeys === state.customSeamKeys && current.customSeamSegments === state.customSeamSegments;
    };
    set({ isProcessing: true, statusMessage: '正在按当前部件重新识别制造面片，部件边界不会被跨越…' });
    try {
      const result = await recognizePartPatches(
        state.faces, state.parts, state.customSeamKeys, state.customSeamSegments,
        state.objManufacturing?.parameters?.planar_tolerance_mm ?? 0.1,
      );
      if (!stillCurrent()) return;
      const nextFaces = state.faces.map((face) => {
        const nextFace = { ...face, ...result.facePatches.get(face.id)! };
        delete nextFace.foldLineHidden;
        delete nextFace.unfoldCutReasons;
        return nextFace;
      });
      const current = get();
      set({
        faces: nextFaces, objManufacturing: result.objManufacturing, objRegionReport: null,
        objInspectionMode: 'patches', objInspectionEdgeId: null,
        selectedPartId: null, selectedFaceId: null, selectedIslandId: null,
        hoveredFaceId: null, hoveredIslandId: null,
        historyStack: pushHistory(current.historyStack, createHistoryStep(current, '按部件重新识别面片')),
        statusMessage: `按部件重新识别完成：${state.parts.length} 个部件 / ${result.objManufacturing.patches.length} 个候选制造面片；部件与原几何保持不变，可继续展开`,
      });
    } catch (err: any) {
      if (stillCurrent()) set({ statusMessage: `按部件重新识别失败，当前工程未改动：${err.message || '请检查后端服务'}` });
    } finally {
      if (activePartPatchRequest === request) {
        activePartPatchRequest = null;
        if (get().currentProjectId === state.currentProjectId && activeSegmentationRequest === segmentationRequest) set({ isProcessing: false });
      }
    }
  },

  runSegaSegmentation: async () => {
    const state = get();
    if (!state.hasModel || !state.faces.length || state.isProcessing) return;
    const request = Symbol();
    activeSegmentationRequest = request;
    const stillCurrent = () => {
      const current = get();
      return activeSegmentationRequest === request && current.currentProjectId === state.currentProjectId && current.faces === state.faces &&
        current.islands === state.islands && current.parts === state.parts &&
        current.customSeamKeys === state.customSeamKeys && current.customSeamSegments === state.customSeamSegments &&
        current.isUnfolded === state.isUnfolded;
    };
    const lockedFaceGroups = state.islands
      .filter((island) => state.isUnfolded || island.objRegion || island.flaps.some((flap) => flap.faceId === undefined))
      .map((island) => island.faceIds);
    set({ isProcessing: true, statusMessage: '正在对当前工程手动分件，保护原始面与已有展开区域；候选制造面片不锁定部件边界…' });
    try {
      const result = await segmentCurrentModel(state.faces, state.parts, lockedFaceGroups);
      if (!stillCurrent()) return;
      const changed = state.faces.some((face) => result.facePartIds.get(face.id) !== face.partId);
      if (!changed) {
        set({
          segaDiagnostics: result.diagnostics,
          statusMessage: result.skipped.length
            ? `未新增分件，原模型保持不变：${result.skipped.map(({ reason }) => reason).join('；')}`
            : '手动分件完成：未发现可在保护约束下分离的新部件，原模型保持不变',
        });
        return;
      }
      const nextFaces = state.faces.map((face) => ({ ...face, partId: result.facePartIds.get(face.id)! }));
      const byId = new Map(nextFaces.map((face) => [face.id, face]));
      const partsById = new Map(result.parts.map((part) => [part.id, part]));
      let nextIslandId = state.islands.reduce((max, island) => Math.max(max, island.id), 0) + 1;
      const nextIslands = state.islands.flatMap((island) => {
        const members = new Map<PartId, number[]>();
        for (const id of island.faceIds) {
          const partId = byId.get(id)?.partId;
          if (partId === undefined) throw new Error('原展开岛包含无效面');
          const ids = members.get(partId) || [];
          ids.push(id);
          members.set(partId, ids);
        }
        if (!members.size) return [island];
        return Array.from(members, ([partId, faceIds], index) => {
          const part = partsById.get(partId)!;
          if (members.size === 1) return { ...island, partId, color: part.color };
          const id = index === 0 ? island.id : nextIslandId++;
          faceIds.forEach((faceId) => { byId.get(faceId)!.islandId = id; });
          const memberIds = new Set(faceIds);
          return {
            ...island, id, partId, faceIds, name: part.name, color: part.color,
            flaps: island.flaps.filter((flap) => flap.faceId !== undefined && memberIds.has(flap.faceId)),
          };
        });
      });
      const current = get();
      set({
        faces: nextFaces, islands: nextIslands, parts: result.parts, segaDiagnostics: result.diagnostics,
        unfoldHistory: current.unfoldHistory.map((item) => ({
          ...item, parts: item.parts ?? state.parts, segaDiagnostics: item.segaDiagnostics === undefined ? state.segaDiagnostics : item.segaDiagnostics,
        })),
        historyStack: pushHistory(current.historyStack, { ...createHistoryStep(current, '手动分件'), unfoldHistory: current.unfoldHistory }),
        selectedPartId: null, selectedFaceId: null, selectedIslandId: null,
        statusMessage: `手动分件完成：${state.parts.length} → ${result.parts.length} 个部件；原几何、制造面片和切缝已保留${result.skipped.length ? `；部分区域未分件：${result.skipped.map(({ reason }) => reason).join('；')}` : ''}`,
      });
    } catch (err: any) {
      if (stillCurrent()) set({ statusMessage: `手动分件失败，当前工程未改动：${err.message || '请检查后端服务'}` });
    } finally {
      if (activeSegmentationRequest === request) {
        activeSegmentationRequest = null;
        if (get().currentProjectId === state.currentProjectId) set({ isProcessing: false });
      }
    }
  },

  setCurrentProjectId: (id) => set({ currentProjectId: id }),

  setProjectTitle: (title) => set({ projectTitle: title }),

  loadProjectData: (data: DiskProjectData) => {
    data = JSON.parse(JSON.stringify(data));
    const formatCm = (mm: number) => {
      const cm = mm / 10;
      return Number.isInteger(cm) ? cm.toString() : cm.toFixed(1);
    };

    const dimsMm = data.modelStats?.dimensionsMm || { x: 100, y: 100, z: 100 };
    const dimsStr = data.modelStats?.dimensions || `${formatCm(dimsMm.x)}×${formatCm(dimsMm.z)}×${formatCm(dimsMm.y)} cm`;

    set({
      currentProjectId: data.id,
      isProcessing: false,
      projectTitle: data.title || '纸模工程',
      projectCode: data.code || 'WORK-01',
      hasModel: data.hasModel ?? (data.faces && data.faces.length > 0),
      isUnfolded: data.isUnfolded ?? (data.islands && data.islands.length > 0),
      modelName: data.modelName || data.title,
      modelStats: {
        originalFaces: data.modelStats?.originalFaces || data.faces?.length || 0,
        vertices: data.modelStats?.vertices || 0,
        dimensions: dimsStr,
        dimensionsMm: dimsMm,
        initialDimensionsMm: data.modelStats?.initialDimensionsMm || dimsMm,
      },
      faces: data.faces || [],
      islands: data.islands || [],
      parts: data.parts || [],
      segaDiagnostics: data.segaDiagnostics || null,
      objManufacturing: JSON.parse(JSON.stringify(data.objManufacturing ?? null)),
      objRegionToleranceMm: readObjRegionToleranceMm(data.objRegionToleranceMm),
      objRegionReport: JSON.parse(JSON.stringify(data.objRegionReport ?? null)),
      objInspectionMode: 'off',
      objInspectionEdgeId: null,
      selectedFaceId: null,
      selectedIslandId: null,
      selectedPartId: null,
      quality: data.quality || { score: 100, grade: 'A', warningCount: 0, errorCount: 0, issues: [] },
      hasAutoRepaired: data.hasAutoRepaired || false,
      activeStep: data.activeStep || 1,
      paperConfig: data.paperConfig || {
        size: 'A3',
        widthMm: 420,
        heightMm: 297,
        orientation: 'landscape',
        thicknessGsm: 200,
        flapWidthMm: 6.0,
        scalePercent: 100,
        marginMm: 12,
      },
      materials: data.materials || {
        furMain: '#C19D76',
        earInner: '#D1A2A0',
        eye: '#283847',
        nose: '#4E575F',
      },
      textureUrl: data.textureUrl || null,
      texturePreset: data.texturePreset || 'default',
      materialFileName: data.materialFileName || null,
      mtlMaterials: data.mtlMaterials || {},
      customSeamKeys: data.customSeamKeys || [],
      customSeamSegments: data.customSeamSegments || [],
      autoNaturalSeams: data.autoNaturalSeams ?? true,
      foldingProgress: data.foldingProgress ?? 1.0,
      unfoldHistory: data.unfoldHistory || [],
      snapshots: data.snapshots || [],
      hardwareSockets: data.hardwareSockets || [],
      deletedEyeFaceIds: data.deletedEyeFaceIds || [],
      carvedHoles: data.carvedHoles || [],
      pdoMeta: data.pdoMeta || null,
      historyStack: data.historyStack || [],
      importedModelSnapshot: data.importedModelSnapshot || (data.faces && data.faces.length > 0 ? {
        modelName: data.modelName || data.title || '导入模型',
        modelStats: {
          originalFaces: data.modelStats?.originalFaces || data.faces.length,
          vertices: data.modelStats?.vertices || 0,
          dimensions: dimsStr,
          dimensionsMm: dimsMm,
          initialDimensionsMm: data.modelStats?.initialDimensionsMm || dimsMm,
        },
        faces: JSON.parse(JSON.stringify(data.faces)),
        parts: JSON.parse(JSON.stringify(data.parts || [])),
        islands: JSON.parse(JSON.stringify(data.islands || [])),
        segaDiagnostics: data.segaDiagnostics ? { ...data.segaDiagnostics } : null,
        objManufacturing: JSON.parse(JSON.stringify(data.objManufacturing ?? null)),
        objRegionToleranceMm: readObjRegionToleranceMm(data.objRegionToleranceMm),
        objRegionReport: JSON.parse(JSON.stringify(data.objRegionReport ?? null)),
        textureUrl: data.textureUrl || null,
        texturePreset: data.texturePreset || 'default',
        materialFileName: data.materialFileName || null,
        mtlMaterials: data.mtlMaterials || {},
        materials: data.materials || {
          furMain: '#C19D76',
          earInner: '#D1A2A0',
          eye: '#283847',
          nose: '#4E575F',
        },
        quality: data.quality,
      } : null),
      statusMessage: data.statusMessage || `● 本地存储工程已加载 [${data.id}]`,
      isHydrated: true,
      isDiskSynced: true,
      lastSavedAt: data.updatedAt || new Date().toISOString(),
    });
  },

  getProjectData: (): DiskProjectData => {
    const s = get();
    return {
      id: s.currentProjectId || 'work_' + Date.now(),
      title: s.projectTitle || s.modelName,
      code: s.projectCode || 'WORK-01',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      activeStep: s.activeStep,
      hasModel: s.hasModel,
      isUnfolded: s.isUnfolded,
      modelName: s.modelName,
      modelStats: s.modelStats,
      faces: s.faces,
      islands: s.islands,
      parts: s.parts,
      segaDiagnostics: s.segaDiagnostics,
      objManufacturing: JSON.parse(JSON.stringify(s.objManufacturing ?? null)),
      objRegionToleranceMm: s.objRegionToleranceMm,
      objRegionReport: JSON.parse(JSON.stringify(s.objRegionReport)),
      pdoMeta: s.pdoMeta,
      quality: s.quality,
      hasAutoRepaired: s.hasAutoRepaired,
      paperConfig: s.paperConfig,
      materials: s.materials,
      textureUrl: s.textureUrl,
      texturePreset: s.texturePreset,
      materialFileName: s.materialFileName,
      mtlMaterials: s.mtlMaterials,
      customSeamKeys: s.customSeamKeys,
      customSeamSegments: s.customSeamSegments,
      autoNaturalSeams: s.autoNaturalSeams,
      foldingProgress: s.foldingProgress,
      unfoldHistory: s.unfoldHistory,
      snapshots: s.snapshots,
      hardwareSockets: s.hardwareSockets,
      deletedEyeFaceIds: s.deletedEyeFaceIds,
      carvedHoles: s.carvedHoles,
      importedModelSnapshot: s.importedModelSnapshot,
      historyStack: s.historyStack,
      statusMessage: s.statusMessage,
    };
  },

  saveCurrentProjectToDisk: async () => {
    const s = get();
    const pid = s.currentProjectId;
    if (!pid) return false;

    set({ isDiskSaving: true });
    try {
      const payload = s.getProjectData();
      const res = await fetch(`/api/workspace/${pid}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'Pragma': 'no-cache',
        },
        body: JSON.stringify(payload),
        cache: 'no-store',
      });
      // Unread full-project responses can exhaust the browser's connection pool.
      await res.body?.cancel();
      if (res.ok) {
        const nowIso = new Date().toISOString();
        set({
          isDiskSaving: false,
          isDiskSynced: true,
          lastSavedAt: nowIso,
          statusMessage: `✓ 已持久化至本地存储 [${pid.slice(0, 8)}] (${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`,
        });
        return true;
      }
    } catch {
      // ignore
    } finally {
      set({ isDiskSaving: false });
    }
    return false;
  },

  setStatusMessage: (msg) => set({ statusMessage: msg })
}));

// Initialize initial islands clean non-overlapping layout
try {
  const s = useEditorStore.getState();
  if (s.islands.length > 0) {
    useEditorStore.setState({ islands: autoLayoutIslandsDraft(s.islands, s.faces) });
  }
} catch (e) {
  // ignore in SSR
}

if (typeof window !== 'undefined') {
  (window as any).__USE_EDITOR_STORE__ = useEditorStore;
}
