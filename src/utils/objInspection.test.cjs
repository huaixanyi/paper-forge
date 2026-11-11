const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (name, ...args) {
  return originalResolve.call(this, name.startsWith('@/') ? path.resolve(__dirname, '..', name.slice(2)) : name, ...args);
};
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, filename);
};

const {
  getObjInspectionEdges, objInspectionEdgeVisible, getObjPatchInspection,
  OBJ_CUT_REASON_LABELS, OBJ_EDGE_ROLE_LABELS,
} = require('./objInspection.ts');
const { useEditorStore } = require('../store/useEditorStore.ts');
const { spatialEdgeKey } = require('./objPatches.ts');

const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [2, 1, 0]];
const face = (id, indices, overrides = {}) => ({
  id, objSourceFaceId: id - 1, patchId: 7, patchKind: 'curved',
  partId: 'shell', islandId: 1, vertexIndices: indices,
  vertices: indices.map((index) => [...points[index]]),
  uv2D: indices.map(() => [0, 0]), normal: [0, 0, 1], color: '#888888',
  objMetadata: { object_id: 0, object_name: 'shell', groups: [], smoothing_group: 'off' },
  ...overrides,
});
const edge = (overrides = {}) => ({
  id: 10, vertex_ids: [1, 2], face_ids: [0, 1], status: 'manifold',
  role: 'structure_guide', confidence: 0.6, patch_ids: [7], is_partition_boundary: false,
  ...overrides,
});
const manifest = (edges = [edge()]) => ({
  schema_version: 1, status: 'experimental_pending_network_review', model_span_mm: 250,
  parameters: {}, network_summary: {}, patches: [], edges, summary: {},
});
const pair = () => [face(1, [0, 1, 2]), face(2, [2, 1, 3], { islandId: 4 })];
const emptySelection = { members: [], islandIds: [], sourceFaceIds: [], cutCounts: {} };
const storeObj = (name = 'inspection.obj') => ({
  name, faces: pair(), parts: [{ id: 'shell', name: 'Shell', color: '#888888', faceCount: 2, visible: true }],
  islands: [], dimensionsMm: { x: 100, y: 100, z: 100 }, originalFaceCount: 2, originalVertexCount: 4,
  objPatchReport: { source_face_count: 2, working_face_count: 2, patch_count: 1, model_span_mm: 100, planar_tolerance_mm: 0.1, warnings: [] },
  objManufacturing: {
    ...manifest(), model_span_mm: 100,
    patches: [{ id: 7, face_ids: [0, 1], source_face_ids: [0, 1], object_ids: [0], kind: 'curved', confidence: 0.6, boundary_loops: [], guide_edge_ids: [10], diagnostics: { unfold_validation: 'not_run' } }],
    summary: { kind_counts: { planar: 0, curved: 1 } },
  },
});
function withStore(run) {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(storeObj());
    run();
  } finally {
    useEditorStore.setState(previous, true);
  }
}

test('inspection maps backend zero-based working faces to current one-based IDs and preserves edge orientation', () => {
  const faces = pair();
  faces[0].objSourceFaceId = 100;
  faces[1].objSourceFaceId = 100;
  const before = JSON.stringify(faces);
  const data = manifest([edge({ vertex_ids: [2, 1] })]);
  const inspected = getObjInspectionEdges(faces, data);
  assert.equal(inspected.length, 1);
  assert.equal(inspected[0].edge, data.edges[0]);
  assert.deepEqual(inspected[0].uses.map(({ face, corner }) => [face.id, corner]), [[1, 1], [2, 0]]);
  assert.deepEqual(inspected[0].vertices, [points[2], points[1]]);
  assert.equal(JSON.stringify(faces), before);
});

test('inspection never includes unrelated faces that happen to share original endpoint IDs', () => {
  const faces = pair();
  const inspected = getObjInspectionEdges(faces, manifest([edge({ face_ids: [1] })]));
  assert.deepEqual(inspected[0].uses.map(({ face }) => face.id), [2]);
  assert.deepEqual(getObjInspectionEdges(faces, manifest([edge({ face_ids: [2] })])), []);
});

test('coincident coordinates with distinct OBJ vertex IDs do not create inspection edges', () => {
  const faces = pair();
  faces.forEach((face) => { face.vertexIndices = face.vertexIndices.map((id) => id + 10); });
  assert.deepEqual(getObjInspectionEdges(faces, manifest()), []);
});

test('missing provenance, mismatched loops and degenerate edge identities are not inspected', () => {
  const faces = pair();
  faces[0].objSourceFaceId = undefined;
  faces[1].vertexIndices = [2, 1];
  assert.deepEqual(getObjInspectionEdges(faces, manifest()), []);
  assert.deepEqual(getObjInspectionEdges(pair(), manifest([edge({ vertex_ids: [1, 1] })])), []);
});

test('absent and invalidated reports yield no current-geometry overlay', () => {
  assert.deepEqual(getObjInspectionEdges(pair(), null), []);
  assert.deepEqual(getObjInspectionEdges(pair(), { ...manifest(), status: 'invalidated', invalidation_reason: 'faces_deleted' }), []);
});

test('boundary and topology barrier evidence remains inspectable without inventing adjacent uses', () => {
  const faces = pair();
  faces[1].objMetadata.object_id = 2;
  const data = manifest([
    edge({ id: 1, vertex_ids: [0, 1], face_ids: [0], status: 'boundary', role: 'topology_barrier', is_partition_boundary: true }),
    edge({ id: 2, status: 'object_barrier', role: 'topology_barrier', is_partition_boundary: true }),
  ]);
  const inspected = getObjInspectionEdges(faces, data);
  assert.deepEqual(inspected.map(({ uses }) => uses.length), [1, 2]);
  assert.equal(inspected[1].uses[0].face.objMetadata.object_id, 0);
  assert.equal(inspected[1].uses[1].face.objMetadata.object_id, 2);
  assert.equal(objInspectionEdgeVisible(data.edges[1], 'structure'), false);
  assert.equal(objInspectionEdgeVisible(data.edges[1], 'patches'), true);
});

test('original mesh mode excludes calculation-only tessellation diagonals and absent N-gon diagonals', () => {
  const diagonal = edge({ vertex_ids: [0, 2], face_ids: [0], role: 'tessellation', status: 'tessellation_diagonal' });
  const quad = face(1, [0, 1, 3, 2]);
  const absentDiagonal = edge({ vertex_ids: [0, 3], face_ids: [0], role: 'tessellation', status: 'tessellation_diagonal' });
  assert.equal(objInspectionEdgeVisible(diagonal, 'mesh'), false);
  assert.equal(objInspectionEdgeVisible({ ...diagonal, role: 'neutral' }, 'mesh'), false);
  assert.deepEqual(getObjInspectionEdges([quad], manifest([absentDiagonal])), []);
  assert.equal(objInspectionEdgeVisible(edge({ role: 'neutral' }), 'mesh'), true);
});

test('each overlay mode uses evidence roles without converting guides to partition boundaries', () => {
  const guide = edge();
  const boundary = edge({ role: 'structural_boundary', is_partition_boundary: true });
  const ordinaryBoundary = edge({ role: 'neutral', is_partition_boundary: true });
  assert.equal(objInspectionEdgeVisible(guide, 'off'), false);
  assert.equal(objInspectionEdgeVisible(guide, 'structure'), true);
  assert.equal(objInspectionEdgeVisible(guide, 'patches'), false);
  assert.equal(objInspectionEdgeVisible(boundary, 'structure'), true);
  assert.equal(objInspectionEdgeVisible(boundary, 'patches'), true);
  assert.equal(objInspectionEdgeVisible(ordinaryBoundary, 'structure'), false);
  assert.equal(objInspectionEdgeVisible(ordinaryBoundary, 'patches'), true);
});

test('candidate inspection follows all islands while excluding equally numbered candidates in other parts', () => {
  const faces = pair();
  faces[1].objSourceFaceId = faces[0].objSourceFaceId;
  faces.push(face(3, [0, 1, 2], { partId: 'other', islandId: 8 }));
  faces.push(face(4, [0, 1, 2], { patchId: 9, islandId: 9 }));
  const inspection = getObjPatchInspection(faces, 1);
  assert.deepEqual(inspection.members.map(({ id }) => id), [1, 2]);
  assert.deepEqual(inspection.islandIds, [1, 4]);
  assert.deepEqual(inspection.sourceFaceIds, [0]);
  assert.deepEqual(getObjPatchInspection(faces, 2), inspection);
});

test('cut diagnostics count unique original edges rather than both polygon corners', () => {
  const faces = pair();
  faces[0].edgeTypes = ['cut', 'cut', 'mountain'];
  faces[0].unfoldCutReasons = ['boundary', 'overlap', 'cycle_opening'];
  faces[1].edgeTypes = ['cut', 'flat', 'cut'];
  faces[1].unfoldCutReasons = ['overlap', 'manual_seam', null];
  const before = JSON.stringify(faces);
  assert.deepEqual(getObjPatchInspection(faces, 1).cutCounts, { boundary: 1, overlap: 1 });
  assert.equal(JSON.stringify(faces), before);
});

test('different cut reasons on the same original edge survive regardless of face order', () => {
  const faces = pair();
  faces[0].edgeTypes = ['flat', 'cut', 'flat'];
  faces[0].unfoldCutReasons = [null, 'overlap', null];
  faces[1].edgeTypes = ['cut', 'flat', 'flat'];
  faces[1].unfoldCutReasons = ['cycle_opening', null, null];
  const expected = { overlap: 1, cycle_opening: 1 };
  assert.deepEqual(getObjPatchInspection(faces, 1).cutCounts, expected);
  assert.deepEqual(getObjPatchInspection([...faces].reverse(), 1).cutCounts, expected);
});

test('distinct original edges at identical coordinates remain distinct cuts', () => {
  const faces = pair();
  faces[1].vertexIndices = [12, 11, 13];
  faces[0].edgeTypes = ['flat', 'cut', 'flat'];
  faces[0].unfoldCutReasons = [null, 'manual_seam', null];
  faces[1].edgeTypes = ['cut', 'flat', 'flat'];
  faces[1].unfoldCutReasons = ['manual_seam', null, null];
  assert.deepEqual(getObjPatchInspection(faces, 1).cutCounts, { manual_seam: 2 });
});

test('unselected, missing and unrecognized faces yield empty candidate details', () => {
  const faces = pair();
  assert.deepEqual(getObjPatchInspection(faces, null), emptySelection);
  assert.deepEqual(getObjPatchInspection(faces, 99), emptySelection);
  assert.deepEqual(getObjPatchInspection([{ ...faces[0], objSourceFaceId: undefined }], 1), emptySelection);
  assert.deepEqual(getObjPatchInspection([{ ...faces[0], patchId: undefined }], 1), emptySelection);
});

test('inspection mode switches are temporary and do not mutate geometry, reports or manual seams', () => withStore(() => {
  const seamKeys = [spatialEdgeKey(points[1], points[2])];
  const seamSegments = [[points[1], points[2]]];
  useEditorStore.setState({ customSeamKeys: seamKeys, customSeamSegments: seamSegments, isPreviewingOriginalModel: true, selectedPartId: 'shell' });
  const before = useEditorStore.getState();
  const original = JSON.stringify({ faces: before.faces, manifest: before.objManufacturing, seamKeys, seamSegments });
  for (const mode of ['mesh', 'structure', 'patches', 'off']) {
    useEditorStore.getState().selectObjInspectionEdge(10);
    useEditorStore.getState().setObjInspectionMode(mode);
    const state = useEditorStore.getState();
    assert.equal(state.objInspectionMode, mode);
    assert.equal(state.objInspectionEdgeId, null);
    assert.equal(state.faces, before.faces);
    assert.equal(state.objManufacturing, before.objManufacturing);
    assert.equal(state.customSeamKeys, seamKeys);
    assert.equal(state.customSeamSegments, seamSegments);
    assert.equal(JSON.stringify({ faces: state.faces, manifest: state.objManufacturing, seamKeys, seamSegments }), original);
    if (mode !== 'off') {
      assert.equal(state.isPreviewingOriginalModel, false);
      assert.equal(state.selectedPartId, null);
    }
    const saved = state.getProjectData();
    assert.equal(Object.hasOwn(saved, 'objInspectionMode'), false);
    assert.equal(Object.hasOwn(saved, 'objInspectionEdgeId'), false);
    assert.equal(Object.hasOwn(saved.importedModelSnapshot, 'objInspectionMode'), false);
    assert.equal(Object.hasOwn(saved.importedModelSnapshot, 'objInspectionEdgeId'), false);
  }
}));

for (const activeStep of [1, 2, 3, 4, 5]) {
  test(`inspection selection in step ${activeStep} ${activeStep < 4 ? 'reveals all model parts' : 'preserves the current paper page'}`, () => withStore(() => {
    useEditorStore.setState({ activeStep, activePage: 0, selectedPartId: 'shell' });
    useEditorStore.getState().setObjInspectionMode('patches');
    const expectedPage = activeStep < 4 ? -1 : 0;
    assert.equal(useEditorStore.getState().activePage, expectedPage);
    assert.equal(useEditorStore.getState().selectedPartId, null);
    useEditorStore.setState({ activePage: 0, selectedPartId: 'shell' });
    useEditorStore.getState().selectFace(1);
    assert.equal(useEditorStore.getState().activePage, expectedPage);
    assert.equal(useEditorStore.getState().selectedPartId, null);
    useEditorStore.setState({ activePage: 0, selectedPartId: 'shell' });
    useEditorStore.getState().selectObjInspectionEdge(10);
    assert.equal(useEditorStore.getState().activePage, expectedPage);
    assert.equal(useEditorStore.getState().selectedPartId, null);
    useEditorStore.setState({ activePage: 0 });
    useEditorStore.getState().setObjInspectionMode('off');
    useEditorStore.getState().selectFace(1);
    assert.equal(useEditorStore.getState().activePage, 0);
    assert.equal(useEditorStore.getState().selectedPartId, 'shell');
  }));
}

test('store edge selection maps backend face index plus one rather than source face identity', () => withStore(() => {
  const data = JSON.parse(JSON.stringify(useEditorStore.getState().objManufacturing));
  data.edges[0].face_ids = [1, 0];
  const faces = useEditorStore.getState().faces.map((face) => ({ ...face, objSourceFaceId: 50 }));
  useEditorStore.setState({ faces, objManufacturing: data });
  useEditorStore.getState().setObjInspectionMode('structure');
  useEditorStore.getState().selectObjInspectionEdge(10);
  let state = useEditorStore.getState();
  assert.equal(state.objInspectionEdgeId, 10);
  assert.equal(state.selectedFaceId, 2);
  assert.equal(state.selectedIslandId, 4);
  assert.equal(state.selectedPartId, null);
  state.selectObjInspectionEdge(999);
  state = useEditorStore.getState();
  assert.equal(state.objInspectionEdgeId, null);
  assert.equal(state.selectedFaceId, 2);
  state.selectObjInspectionEdge(10);
  state.selectObjInspectionEdge(null);
  assert.equal(useEditorStore.getState().objInspectionEdgeId, null);
}));

test('selecting a face clears selected structure evidence while retaining normal island linkage', () => withStore(() => {
  useEditorStore.getState().setObjInspectionMode('patches');
  for (const id of [2, null]) {
    useEditorStore.getState().selectObjInspectionEdge(10);
    assert.equal(useEditorStore.getState().objInspectionEdgeId, 10);
    useEditorStore.getState().selectFace(id);
    const state = useEditorStore.getState();
    assert.equal(state.objInspectionEdgeId, null);
    assert.equal(state.selectedFaceId, id);
    if (id !== null) {
      assert.equal(state.selectedIslandId, 4);
      assert.equal(state.selectedPartId, null);
    }
  }
  useEditorStore.getState().setObjInspectionMode('off');
  useEditorStore.getState().selectFace(1);
  assert.equal(useEditorStore.getState().selectedPartId, 'shell');
}));

for (const reportState of ['invalidated', 'absent']) {
  test(`${reportState} reports cannot enable structure or candidate overlays or retain selected evidence`, () => withStore(() => {
    const data = useEditorStore.getState().objManufacturing;
    useEditorStore.getState().setObjInspectionMode('structure');
    useEditorStore.getState().selectObjInspectionEdge(10);
    useEditorStore.setState({ objManufacturing: reportState === 'invalidated' ? { ...data, status: 'invalidated', invalidation_reason: 'model_dimensions_changed' } : null });
    for (const mode of ['structure', 'patches']) {
      useEditorStore.getState().setObjInspectionMode(mode);
      assert.equal(useEditorStore.getState().objInspectionMode, 'mesh');
      assert.equal(useEditorStore.getState().objInspectionEdgeId, null);
      useEditorStore.getState().selectObjInspectionEdge(10);
      assert.equal(useEditorStore.getState().objInspectionEdgeId, null);
    }
    if (reportState === 'invalidated') assert.equal(useEditorStore.getState().objManufacturing.status, 'invalidated');
  }));
}

test('non-OBJ models cannot enable any OBJ inspection overlay', () => withStore(() => {
  const input = storeObj('other.stl');
  input.faces = input.faces.map((face) => ({ ...face, objSourceFaceId: undefined, patchId: undefined }));
  delete input.objManufacturing;
  delete input.objPatchReport;
  useEditorStore.getState().loadUploadedModel(input);
  for (const mode of ['mesh', 'structure', 'patches']) {
    useEditorStore.getState().setObjInspectionMode(mode);
    assert.equal(useEditorStore.getState().objInspectionMode, 'off');
    assert.equal(useEditorStore.getState().objInspectionEdgeId, null);
  }
}));

test('importing a replacement model with the same edge numbers never carries an old inspection selection', () => withStore(() => {
  useEditorStore.getState().setObjInspectionMode('structure');
  useEditorStore.getState().selectObjInspectionEdge(10);
  const replacement = storeObj('replacement.obj');
  replacement.faces = replacement.faces.map((face) => ({ ...face, vertices: face.vertices.map(([x, y, z]) => [x + 5, y, z]) }));
  useEditorStore.getState().loadUploadedModel(replacement);
  const state = useEditorStore.getState();
  assert.equal(state.modelName, 'replacement.obj');
  assert.equal(state.objInspectionMode, 'off');
  assert.equal(state.objInspectionEdgeId, null);
  assert.equal(state.selectedFaceId, null);
  assert.deepEqual(state.faces, replacement.faces);
}));

test('project loading ignores transient inspection fields even when supplied by an old payload', () => withStore(() => {
  useEditorStore.getState().setObjInspectionMode('structure');
  useEditorStore.getState().selectObjInspectionEdge(10);
  const saved = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
  saved.objInspectionMode = 'patches';
  saved.objInspectionEdgeId = 10;
  useEditorStore.getState().loadProjectData(saved);
  const state = useEditorStore.getState();
  assert.equal(state.objInspectionMode, 'off');
  assert.equal(state.objInspectionEdgeId, null);
  assert.equal(state.selectedFaceId, null);
  assert.deepEqual(state.objManufacturing, saved.objManufacturing);
  assert.equal(Object.hasOwn(state.getProjectData(), 'objInspectionMode'), false);
  assert.equal(Object.hasOwn(state.getProjectData(), 'objInspectionEdgeId'), false);
}));

for (const action of ['resetToImportedModel', 'resetAll']) {
  test(`${action} clears transient selection rather than reusing an edge reference from the previous model state`, () => withStore(() => {
    const original = JSON.parse(JSON.stringify(useEditorStore.getState().faces));
    useEditorStore.getState().setObjInspectionMode('structure');
    useEditorStore.getState().selectObjInspectionEdge(10);
    useEditorStore.getState()[action]();
    const state = useEditorStore.getState();
    assert.equal(state.objInspectionMode, 'off');
    assert.equal(state.objInspectionEdgeId, null);
    assert.equal(state.selectedFaceId, null);
    assert.deepEqual(state.faces, original);
    assert.equal(Object.hasOwn(state.historyStack.at(-1), 'objInspectionMode'), false);
    assert.equal(Object.hasOwn(state.historyStack.at(-1), 'objInspectionEdgeId'), false);
  }));
}

test('dimension changes downgrade the overlay to mesh and undo restores diagnostics without reviving UI selection', () => withStore(() => {
  const before = useEditorStore.getState();
  const originalFaces = JSON.parse(JSON.stringify(before.faces));
  const originalReport = JSON.parse(JSON.stringify(before.objManufacturing));
  const seamKeys = [spatialEdgeKey(points[1], points[2])];
  const seamSegments = [[points[1], points[2]]];
  useEditorStore.setState({ customSeamKeys: seamKeys, customSeamSegments: seamSegments, activeStep: 2 });
  useEditorStore.getState().setObjInspectionMode('structure');
  useEditorStore.getState().selectObjInspectionEdge(10);
  useEditorStore.getState().setModelDimensions({ x: 200, y: 200, z: 200 });
  let state = useEditorStore.getState();
  assert.equal(state.objManufacturing.status, 'invalidated');
  assert.equal(state.objManufacturing.invalidation_reason, 'model_dimensions_changed');
  assert.equal(state.objInspectionMode, 'mesh');
  assert.equal(state.objInspectionEdgeId, null);
  assert.equal(Object.hasOwn(state.historyStack.at(-1), 'objInspectionMode'), false);
  assert.equal(Object.hasOwn(state.historyStack.at(-1), 'objInspectionEdgeId'), false);
  state.undo();
  state = useEditorStore.getState();
  assert.deepEqual(state.faces, originalFaces);
  assert.deepEqual(state.objManufacturing, originalReport);
  assert.deepEqual(state.modelStats.dimensionsMm, { x: 100, y: 100, z: 100 });
  assert.deepEqual(state.customSeamKeys, seamKeys);
  assert.deepEqual(state.customSeamSegments, seamSegments);
  assert.equal(state.objInspectionMode, 'off');
  assert.equal(state.objInspectionEdgeId, null);
  assert.equal(state.selectedFaceId, null);
  state.setObjInspectionMode('patches');
  assert.equal(useEditorStore.getState().objInspectionMode, 'patches');
  assert.equal(useEditorStore.getState().objInspectionEdgeId, null);
}));

for (const action of ['unfoldModel', 'reunfoldModel']) {
  test(`${action} clears selected edge evidence without dropping or invalidating the manufacturing report`, () => withStore(() => {
    useEditorStore.setState({ activeStep: 2 });
    if (action === 'reunfoldModel') useEditorStore.getState().unfoldModel();
    useEditorStore.getState().setObjInspectionMode('structure');
    useEditorStore.getState().selectObjInspectionEdge(10);
    assert.equal(useEditorStore.getState().objInspectionEdgeId, 10);
    const report = JSON.parse(JSON.stringify(useEditorStore.getState().objManufacturing));
    useEditorStore.getState()[action]();
    const state = useEditorStore.getState();
    assert.equal(state.objInspectionEdgeId, null);
    assert.equal(state.selectedFaceId, null);
    assert.deepEqual(state.objManufacturing, report);
    assert.equal(state.objManufacturing.status, 'experimental_pending_network_review');
  }));
}

test('unfold-history restore clears inspection mode and selection and histories do not persist them', () => withStore(() => {
  useEditorStore.setState({ activeStep: 2 });
  useEditorStore.getState().unfoldModel();
  useEditorStore.getState().setObjInspectionMode('structure');
  useEditorStore.getState().selectObjInspectionEdge(10);
  useEditorStore.getState().reunfoldModel();
  const history = useEditorStore.getState().unfoldHistory[0];
  assert(history);
  assert.equal(Object.hasOwn(history, 'objInspectionMode'), false);
  assert.equal(Object.hasOwn(history, 'objInspectionEdgeId'), false);
  useEditorStore.getState().setObjInspectionMode('patches');
  useEditorStore.getState().selectObjInspectionEdge(10);
  assert.equal(useEditorStore.getState().objInspectionEdgeId, 10);
  useEditorStore.getState().restoreUnfoldHistory(history.id);
  const state = useEditorStore.getState();
  assert.equal(state.objInspectionMode, 'off');
  assert.equal(state.objInspectionEdgeId, null);
  assert.equal(state.selectedFaceId, null);
  assert.deepEqual(state.faces, history.faces);
  assert.deepEqual(state.objManufacturing, history.objManufacturing);
}));

test('first OBJ unfold preserves imported complete islands even when isUnfolded is false', () => withStore(() => {
  const fixture = require('../../backend/tests/fixtures/robot-initial-layout-continuity.json');
  useEditorStore.getState().loadUploadedModel({
    ...storeObj('initial-layout.obj'), faces: structuredClone(fixture.faces), parts: structuredClone(fixture.parts),
    islands: structuredClone(fixture.islands), dimensionsMm: fixture.dimensionsMm, originalFaceCount: fixture.faces.length,
  });
  const before = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
  assert.equal(fixture.isUnfolded, false);
  assert.equal(before.isUnfolded, false);
  assert.equal(before.islands.length, 1);
  assert.equal(before.islands[0].faceIds.length, 49);
  useEditorStore.getState().unfoldModel();
  const after = useEditorStore.getState();
  assert.doesNotMatch(after.currentStrategyLabel, /未找到/);
  const byId = new Map(after.faces.map((face) => [face.id, face]));
  for (const island of before.islands) {
    assert.equal(new Set(island.faceIds.map((id) => byId.get(id).islandId)).size, 1, `split imported island ${island.id}`);
  }
  for (const face of before.faces) {
    for (const field of ['vertices', 'vertexIndices', 'objSourceFaceId', 'objMetadata', 'texUV', 'materialName', 'partId', 'patchId']) {
      assert.deepEqual(byId.get(face.id)[field], face[field]);
    }
    face.edgeTypes.forEach((kind, corner) => {
      if (kind !== 'cut') assert.notEqual(byId.get(face.id).edgeTypes[corner], 'cut', `lost connection ${face.id}:${corner}`);
    });
  }
  assert.equal(after.isUnfolded, true);
  assert.equal(after.islands.length, 1);
  assert.equal(after.islands[0].objRegion?.mode, 'bounded');
}));

test('manufacturing tolerance validates finite physical bounds without unfolding or altering geometry', () => withStore(() => {
  assert.equal(useEditorStore.getState().objRegionToleranceMm, 0.005);
  const before = useEditorStore.getState();
  for (const value of [0, 0.003, 0.05]) {
    useEditorStore.getState().setObjRegionToleranceMm(value);
    assert.equal(useEditorStore.getState().objRegionToleranceMm, value);
    for (const invalid of [NaN, Infinity, -Infinity, -1, 0.050001]) {
      useEditorStore.getState().setObjRegionToleranceMm(invalid);
      assert.equal(useEditorStore.getState().objRegionToleranceMm, value);
    }
  }
  const after = useEditorStore.getState();
  for (const field of ['faces', 'islands', 'objRegionReport', 'unfoldHistory', 'historyStack', 'isUnfolded']) {
    assert.equal(after[field], before[field]);
  }
}));

test('zero manufacturing tolerance survives project roundtrips while missing and invalid legacy values use the default', () => withStore(() => {
  useEditorStore.getState().setObjRegionToleranceMm(0);
  useEditorStore.getState().unfoldModel();
  const saved = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
  assert.equal(saved.objRegionToleranceMm, 0);
  assert.equal(saved.objRegionReport.toleranceMm, 0);
  useEditorStore.getState().setObjRegionToleranceMm(0.05);
  useEditorStore.getState().loadProjectData(saved);
  assert.equal(useEditorStore.getState().objRegionToleranceMm, 0);
  assert.deepEqual(useEditorStore.getState().objRegionReport, saved.objRegionReport);
  assert.deepEqual(useEditorStore.getState().islands, saved.islands);
  for (const value of [undefined, null, -1, 0.050001, '0']) {
    const legacy = { ...saved, objRegionToleranceMm: value };
    delete legacy.objRegionReport;
    delete legacy.importedModelSnapshot;
    useEditorStore.getState().loadProjectData(legacy);
    assert.equal(useEditorStore.getState().objRegionToleranceMm, 0.005);
    assert.equal(useEditorStore.getState().objRegionReport, null);
    assert.equal(useEditorStore.getState().importedModelSnapshot.objRegionToleranceMm, 0.005);
    assert.equal(useEditorStore.getState().importedModelSnapshot.objRegionReport, null);
  }
}));

test('bounded region certificates survive zero-tolerance re-unfold, disk roundtrip, history restore and undo', () => withStore(() => {
  const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../backend/tests/fixtures/robot-region-absorption.json'), 'utf8'));
  useEditorStore.getState().loadUploadedModel({
    ...storeObj('region-lifecycle.obj'), faces: fixture.faces, parts: fixture.parts,
    originalFaceCount: fixture.faces.length,
  });
  useEditorStore.setState({ activeStep: 2 });
  useEditorStore.getState().unfoldModel();
  const initial = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
  assert.equal(initial.islands.length, 3);
  assert(initial.islands.every((island) => island.faceIds.length === 30 && island.objRegion?.mode === 'bounded'));
  useEditorStore.getState().setObjRegionToleranceMm(0);
  useEditorStore.getState().reunfoldModel();
  let state = useEditorStore.getState();
  assert.equal(state.objRegionToleranceMm, 0);
  assert.equal(state.objRegionReport.toleranceMm, 0);
  assert.equal(state.objRegionReport.restoredCertificates, 3);
  assert.equal(state.islands.length, 3);
  for (const island of state.islands) {
    const previous = initial.islands.find((old) => old.faceIds.includes(island.faceIds[0]));
    assert.deepEqual(island.objRegion, previous.objRegion);
  }
  const saved = JSON.parse(JSON.stringify(state.getProjectData()));
  state.loadProjectData(saved);
  state = useEditorStore.getState();
  assert.equal(state.objRegionToleranceMm, 0);
  assert.deepEqual(state.objRegionReport, saved.objRegionReport);
  assert.deepEqual(state.islands, saved.islands);
  assert.deepEqual(state.unfoldHistory, saved.unfoldHistory);
  const history = state.unfoldHistory[0];
  assert.equal(history.objRegionToleranceMm, 0);
  assert.deepEqual(history.objRegionReport, initial.objRegionReport);
  assert.deepEqual(history.islands, initial.islands);
  state.setObjRegionToleranceMm(0.05);
  useEditorStore.getState().restoreUnfoldHistory(history.id);
  state = useEditorStore.getState();
  assert.equal(state.objRegionToleranceMm, 0);
  assert.deepEqual(state.objRegionReport, history.objRegionReport);
  assert.deepEqual(state.islands, history.islands);
  state.resetToImportedModel();
  state = useEditorStore.getState();
  assert.equal(state.objRegionToleranceMm, 0.005);
  assert.equal(state.objRegionReport, null);
  state.undo();
  state = useEditorStore.getState();
  assert.equal(state.objRegionToleranceMm, 0);
  assert.deepEqual(state.objRegionReport, history.objRegionReport);
  assert.deepEqual(state.islands, history.islands);
  state.loadUploadedModel(storeObj('replacement.obj'));
  assert.equal(useEditorStore.getState().objRegionToleranceMm, 0.005);
  assert.equal(useEditorStore.getState().objRegionReport, null);
  assert.equal(useEditorStore.getState().islands.some((island) => island.objRegion), false);
}));

test('UI labels cover every current cut reason and manufacturing edge role', () => {
  for (const reason of ['boundary', 'manual_seam', 'topology_barrier', 'cycle_opening', 'overlap', 'size_limit', 'part_boundary', 'bottleneck_split']) {
    assert.equal(typeof OBJ_CUT_REASON_LABELS[reason], 'string');
    assert(OBJ_CUT_REASON_LABELS[reason].length > 0);
  }
  for (const role of ['manual_seam', 'topology_barrier', 'structural_boundary', 'structure_guide', 'tessellation', 'neutral']) {
    assert.equal(typeof OBJ_EDGE_ROLE_LABELS[role], 'string');
    assert(OBJ_EDGE_ROLE_LABELS[role].length > 0);
  }
});
