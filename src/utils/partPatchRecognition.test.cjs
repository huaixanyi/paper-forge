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
const { useEditorStore } = require('../store/useEditorStore.ts');
const { recognizePartPatches, getPartPatchRecognitionDisabledReason } = require('./modelLoader.ts');
const { spatialEdgeKey, OBJ_MM_PER_WORLD_UNIT } = require('./objPatches.ts');
const { getObjInspectionEdges, OBJ_EDGE_ROLE_LABELS } = require('./objInspection.ts');
const clone = (value) => JSON.parse(JSON.stringify(value));
const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [2, 0, 0]];
const key = (a, b) => a < b ? `${a}:${b}` : `${b}:${a}`;

function fixture(split = true) {
  const faces = [[0, 1, 2], [2, 1, 3], [3, 1, 4]].map((indices, index) => ({
    id: (index + 1) * 11, partId: split && index === 2 ? 'leg' : 'body', islandId: split && index === 2 ? 2 : 1,
    objSourceFaceId: index + 20, objMetadata: { object_id: 3, object_name: 'animal', groups: [], smoothing_group: 'off' },
    patchId: 7, patchKind: 'curved', patchToleranceMm: 0.1,
    vertexIndices: indices, vertices: indices.map((id) => [...points[id]]),
    normal: [0, 0, 1], uv2D: indices.map((id) => points[id].slice(0, 2)), texUV: indices.map(() => [0, 0]),
    materialName: 'paper', color: '#123456', edgeTypes: indices.map(() => 'cut'), edgeLabels: indices.map(() => 'old'),
    foldLineHidden: indices.map(() => true), unfoldCutReasons: indices.map(() => 'cycle_opening'),
  }));
  const parts = [...new Set(faces.map((face) => face.partId))].map((id) => ({ id, name: id, visible: true, color: '#123456', faceCount: faces.filter((face) => face.partId === id).length }));
  const islands = parts.map((part, index) => ({
    id: index + 1, partId: part.id, name: part.name, color: part.color,
    faceIds: faces.filter((face) => face.partId === part.id).map((face) => face.id),
    pageIndex: 0, position: { x: 19 + index, y: 30 }, rotation: 17, scale: 1, bounds: { width: 15, height: 20 }, flaps: [],
  }));
  return {
    name: 'current.obj', originalFaceCount: 3, originalVertexCount: 5, dimensionsMm: { x: 200, y: 100, z: 1 },
    faces, parts, islands,
    objPatchReport: { source_face_count: 3, working_face_count: 3, patch_count: 1, model_span_mm: 200, planar_tolerance_mm: 0.1, warnings: [] },
    objManufacturing: { ...reply(faces).objManufacturing, status: 'invalidated', invalidation_reason: 'faces_deleted' },
  };
}

function reply(faces) {
  const partIds = [...new Set(faces.map((face) => face.partId))];
  const assignments = faces.map((face) => ({ faceId: face.id, patchId: 100 + partIds.indexOf(face.partId), patchKind: 'planar', patchToleranceMm: 0.1 }));
  const byFace = new Map(faces.map((face) => [face.id - 1, face]));
  const byAssignment = new Map(assignments.map((assignment) => [assignment.faceId - 1, assignment]));
  const uses = new Map();
  for (const face of faces) {
    face.vertexIndices.forEach((u, corner) => {
      const v = face.vertexIndices[(corner + 1) % face.vertexIndices.length];
      const edgeKey = key(u, v);
      if (!uses.has(edgeKey)) uses.set(edgeKey, []);
      uses.get(edgeKey).push({ fid: face.id - 1, u, v });
    });
  }
  const edges = [...uses].map(([edgeKey, edgeUses], id) => {
    const patchIds = [...new Set(edgeUses.map(({ fid }) => byAssignment.get(fid).patchId))];
    const boundary = edgeUses.length !== 2 || patchIds.length > 1;
    return { id, vertex_ids: edgeKey.split(':').map(Number), face_ids: edgeUses.map(({ fid }) => fid),
      status: edgeUses.length === 1 ? 'boundary' : patchIds.length > 1 ? 'part_boundary' : 'manifold',
      role: edgeUses.length === 1 ? 'topology_barrier' : patchIds.length > 1 ? 'part_boundary' : 'neutral',
      confidence: 0, patch_ids: patchIds, is_partition_boundary: boundary };
  });
  const patches = partIds.map((partId, index) => {
    const id = index + 100;
    const members = faces.filter((face) => face.partId === partId);
    const boundary = edges.filter((edge) => edge.is_partition_boundary && edge.patch_ids.includes(id));
    const directed = boundary.map((edge) => {
      const use = uses.get(key(...edge.vertex_ids)).find(({ fid }) => byFace.get(fid).partId === partId);
      return { ...use, edgeId: edge.id };
    });
    const loops = [];
    const remaining = new Set(directed);
    while (remaining.size) {
      const start = [...remaining][0];
      const vertices = [start.u], edgeIds = [];
      let current = start;
      do {
        remaining.delete(current);
        vertices.push(current.v);
        edgeIds.push(current.edgeId);
        current = [...remaining].find((use) => use.u === current.v);
      } while (vertices[vertices.length - 1] !== vertices[0] && current);
      loops.push({ vertex_ids: vertices, edge_ids: edgeIds, length_mm: edgeIds.length * 50, planar_role: 'outer' });
    }
    return { id, part_id: partId, face_ids: members.map((face) => face.id - 1), source_face_ids: members.map((face) => face.objSourceFaceId),
      object_ids: [3], kind: 'planar', confidence: 0.8, boundary_loops: loops, guide_edge_ids: [], diagnostics: { unfold_validation: 'not_run' } };
  });
  return { status: 'success', assignments, objManufacturing: {
    schema_version: 1, status: 'experimental_pending_network_review', model_span_mm: 200,
    parameters: { planar_tolerance_mm: 0.1 }, network_summary: {}, summary: { patch_count: patches.length }, patches, edges,
  } };
}

async function withStore(run, model = fixture()) {
  const previous = useEditorStore.getState(), previousFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => reply(model.faces) };
  };
  try {
    useEditorStore.setState({ autoNaturalSeams: false });
    useEditorStore.getState().loadUploadedModel(model);
    useEditorStore.setState({ currentProjectId: 'recognition-check', faces: model.faces, parts: model.parts, islands: model.islands,
      isProcessing: false, isUnfolded: false, activeStep: 1, objRegionReport: null });
    await run(calls);
  } finally {
    global.fetch = previousFetch;
    useEditorStore.setState(previous, true);
  }
}

const stateData = () => {
  const state = useEditorStore.getState();
  return clone({ faces: state.faces, parts: state.parts, islands: state.islands, objManufacturing: state.objManufacturing,
    objRegionReport: state.objRegionReport, importedModelSnapshot: state.importedModelSnapshot, unfoldHistory: state.unfoldHistory,
    customSeamKeys: state.customSeamKeys, customSeamSegments: state.customSeamSegments, isUnfolded: state.isUnfolded });
};

test('import does not call recognition; one part may explicitly recognize without segmentation or automatic unfolding', async () => {
  await withStore(async (calls) => {
    assert.equal(calls.length, 0);
    assert.equal(useEditorStore.getState().parts.length, 1);
    await useEditorStore.getState().runPartPatchRecognition();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.action, 'recognize_part_patches');
    assert.equal(useEditorStore.getState().isUnfolded, false);
    assert.equal(useEditorStore.getState().parts.length, 1);
    assert.equal(useEditorStore.getState().objManufacturing.patches.length, 1);
  }, fixture(false));
  const ui = fs.readFileSync(path.join(__dirname, '../components/workbench/PartTree.tsx'), 'utf8');
  assert.ok(ui.includes('onClick={() => runPartPatchRecognition()}'));
  assert.ok(ui.includes('分件与重新识别均为可选'));
  assert.ok(!ui.includes('useEffect'));
});

test('new patches, report and caches update atomically while geometry, seams, islands and history survive undo/save/load', async () => {
  await withStore(async () => {
    const state = useEditorStore.getState();
    useEditorStore.setState({ selectedFaceId: 11, selectedPartId: 'body', selectedIslandId: 1, objInspectionEdgeId: 9,
      objRegionReport: { toleranceMm: 0.1, proposedRegions: 0, rigidRegions: 0, boundedRegions: 0, rejectedRegions: 0, ambiguousBoundaries: 0, restoredCertificates: 0, maxPairErrorMm: 0 },
      unfoldHistory: [{ id: 'old', faces: clone(state.faces), islands: clone(state.islands), objManufacturing: clone(state.objManufacturing) }] });
    const before = stateData();
    const beforeRefs = useEditorStore.getState();
    await beforeRefs.runPartPatchRecognition();
    const after = useEditorStore.getState();
    assert.deepEqual(after.faces.map((face) => face.patchId), [100, 100, 101]);
    assert.equal(after.objManufacturing.status, 'experimental_pending_network_review');
    assert.equal(after.objRegionReport, null);
    for (const field of ['selectedFaceId', 'selectedPartId', 'selectedIslandId', 'objInspectionEdgeId']) assert.equal(after[field], null, field);
    for (const field of ['parts', 'islands', 'importedModelSnapshot', 'unfoldHistory', 'customSeamKeys', 'customSeamSegments']) assert.equal(after[field], beforeRefs[field], field);
    for (let index = 0; index < after.faces.length; index++) {
      const actual = after.faces[index], old = before.faces[index];
      assert.ok(!('foldLineHidden' in actual));
      assert.ok(!('unfoldCutReasons' in actual));
      for (const field of ['id', 'vertices', 'vertexIndices', 'objSourceFaceId', 'objMetadata', 'texUV', 'uv2D', 'materialName', 'partId', 'islandId', 'edgeTypes', 'edgeLabels']) assert.deepEqual(actual[field], old[field], field);
    }
    assert.equal(after.historyStack.length, 1);
    const saved = clone(after.getProjectData());
    after.undo();
    assert.deepEqual(stateData(), before);
    useEditorStore.getState().loadProjectData(saved);
    assert.deepEqual(useEditorStore.getState().objManufacturing, saved.objManufacturing);
    assert.deepEqual(useEditorStore.getState().faces, saved.faces);
    assert.equal(useEditorStore.getState().isUnfolded, false);
  });
});

test('request sends current source identity, physical scale and only user seams matched to original mesh edges', async () => {
  await withStore(async (calls) => {
    const segment = [points[0], points[1]];
    const otherSegment = [points[2], points[0]];
    useEditorStore.setState({ customSeamKeys: [spatialEdgeKey(...segment)], customSeamSegments: [otherSegment] });
    global.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      const result = reply(useEditorStore.getState().faces);
      for (const edge of result.objManufacturing.edges) {
        if (body.payload.seamEdges.some(([u, v]) => key(u, v) === key(...edge.vertex_ids))) edge.role = 'manual_seam';
      }
      return { ok: true, json: async () => result };
    };
    await useEditorStore.getState().runPartPatchRecognition();
    const request = calls[0].body.payload;
    assert.equal(request.mmPerWorldUnit, OBJ_MM_PER_WORLD_UNIT);
    assert.equal(request.planarToleranceMm, 0.1);
    assert.deepEqual(new Set(request.seamEdges.map(([u, v]) => key(u, v))), new Set(['0:1', '0:2']));
    assert.ok(!request.seamEdges.some(([u, v]) => key(u, v) === '1:3'));
    assert.deepEqual(request.faces.map((face) => face.id), [11, 22, 33]);
    assert.deepEqual(Object.keys(request.faces[0]).sort(), ['id', 'partId', 'vertices', 'vertexIndices', 'objSourceFaceId', 'objMetadata'].sort());
  });
});

test('report uses original sparse face and vertex IDs and inspection can resolve part boundaries', async () => {
  const model = fixture();
  const beforeFetch = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => reply(model.faces) });
  try {
    const result = await recognizePartPatches(model.faces, model.parts, [], []);
    assert.deepEqual(result.objManufacturing.patches.flatMap((patch) => patch.face_ids), [10, 21, 32]);
    const inspected = getObjInspectionEdges(model.faces, result.objManufacturing);
    assert.equal(inspected.length, result.objManufacturing.edges.length);
    const boundary = inspected.find(({ edge }) => edge.role === 'part_boundary');
    assert.deepEqual(boundary.edge.vertex_ids, [1, 3]);
    assert.deepEqual(boundary.uses.map(({ face }) => face.id), [22, 33]);
    assert.equal(OBJ_EDGE_ROLE_LABELS.part_boundary, '部件边界');
  } finally { global.fetch = beforeFetch; }
});

for (const [name, modify] of [
  ['missing assignment', (r) => r.assignments.pop()],
  ['duplicate assignment', (r) => r.assignments.push(clone(r.assignments[0]))],
  ['unknown assignment', (r) => { r.assignments[0].faceId = 999; }],
  ['cross-part evidence', (r) => { r.objManufacturing.patches[0].face_ids.push(32); }],
  ['patch assignment mismatch', (r) => { r.assignments[0].patchId = 101; }],
  ['patch kind mismatch', (r) => { r.assignments[0].patchKind = 'curved'; }],
  ['patch tolerance mismatch', (r) => { r.assignments[0].patchToleranceMm = 1; }],
  ['missing patch evidence', (r) => r.objManufacturing.patches.pop()],
  ['duplicate patch ID', (r) => { r.objManufacturing.patches[1].id = 100; }],
  ['wrong source identity', (r) => { r.objManufacturing.patches[0].source_face_ids = [900]; }],
  ['wrong edge face mapping', (r) => { r.objManufacturing.edges[0].face_ids = [0]; }],
  ['missing edge', (r) => r.objManufacturing.edges.pop()],
  ['duplicate edge', (r) => r.objManufacturing.edges.push(clone(r.objManufacturing.edges[0]))],
  ['unknown edge vertex', (r) => { r.objManufacturing.edges[0].vertex_ids[0] = 900; }],
  ['wrong edge patch identity', (r) => { r.objManufacturing.edges[0].patch_ids = [101]; }],
  ['part boundary omitted', (r) => { const edge = r.objManufacturing.edges.find((edge) => edge.role === 'part_boundary'); edge.is_partition_boundary = false; }],
  ['part boundary treated as manifold', (r) => { r.objManufacturing.edges.find((edge) => edge.role === 'part_boundary').status = 'manifold'; }],
  ['missing boundary loops', (r) => { r.objManufacturing.patches[0].boundary_loops = []; }],
  ['duplicated boundary loop', (r) => { r.objManufacturing.patches[0].boundary_loops.push(clone(r.objManufacturing.patches[0].boundary_loops[0])); }],
  ['unclosed boundary loop', (r) => { r.objManufacturing.patches[0].boundary_loops[0].vertex_ids.pop(); }],
  ['unknown boundary reference', (r) => { r.objManufacturing.patches[0].boundary_loops[0].edge_ids[0] = 999; }],
  ['boundary vertex mismatch', (r) => { r.objManufacturing.patches[0].boundary_loops[0].vertex_ids[1] = 999; }],
  ['unknown guide edge', (r) => { r.objManufacturing.patches[0].guide_edge_ids = [999]; }],
]) test(`invalid ${name} rejects the entire result without adding undo state`, async () => {
  await withStore(async () => {
    const before = stateData(), beforeHistory = useEditorStore.getState().historyStack;
    const response = reply(useEditorStore.getState().faces);
    modify(response);
    global.fetch = async () => ({ ok: true, json: async () => response });
    await useEditorStore.getState().runPartPatchRecognition();
    assert.deepEqual(stateData(), before);
    assert.equal(useEditorStore.getState().historyStack, beforeHistory);
    assert.equal(useEditorStore.getState().isProcessing, false);
    assert.match(useEditorStore.getState().statusMessage, /失败/);
  });
});

for (const [name, modify] of [
  ['non-OBJ mesh', (state) => ({ faces: state.faces.map(({ objSourceFaceId, objMetadata, ...face }) => face) })],
  ['mixed provenance', (state) => ({ faces: state.faces.map((face, index) => index ? face : { ...face, objSourceFaceId: undefined }) })],
  ['missing vertex indices', (state) => ({ faces: state.faces.map((face, index) => index ? face : { ...face, vertexIndices: undefined }) })],
  ['vertex coordinate conflict', (state) => ({ faces: state.faces.map((face, index) => index ? face : { ...face, vertices: face.vertices.map((v) => v.map((value) => value + 1)) }) })],
  ['already unfolded', () => ({ isUnfolded: true })],
  ['protected certificate', (state) => ({ islands: state.islands.map((island, index) => index ? island : { ...island, objRegion: { schemaVersion: 1 } }) })],
  ['legacy protected flap', (state) => ({ islands: state.islands.map((island, index) => index ? island : { ...island, flaps: [{ edgeId: 'old', points: [], label: '' }] }) })],
]) test(`${name} disables recognition without blocking the remaining workflow`, async () => {
  await withStore(async (calls) => {
    useEditorStore.setState(modify(useEditorStore.getState()));
    const before = stateData();
    const state = useEditorStore.getState();
    assert.ok(getPartPatchRecognitionDisabledReason(state.faces, state.parts, state.islands, state.isUnfolded));
    await state.runPartPatchRecognition();
    assert.equal(calls.length, 0);
    assert.deepEqual(stateData(), before);
    assert.equal(useEditorStore.getState().isProcessing, false);
  });
});

test('ordinary direct unfolding remains possible without segmentation or rerecognition', async () => {
  await withStore(async (calls) => {
    useEditorStore.getState().unfoldModel();
    assert.equal(useEditorStore.getState().isUnfolded, true);
    assert.equal(calls.length, 0);
  }, fixture(false));
});

for (const split of [false, true]) test(`recognized ${split ? 'multiple parts' : 'single part'} unfold without implicit actions or mismatched evidence`, async () => {
  await withStore(async (calls) => {
    await useEditorStore.getState().runPartPatchRecognition();
    const recognized = useEditorStore.getState();
    const facePatches = recognized.faces.map(({ id, patchId }) => ({ id, patchId }));
    const parts = clone(recognized.parts);
    assert.equal(calls.length, 1);
    recognized.unfoldModel();
    const unfolded = useEditorStore.getState();
    assert.equal(unfolded.isUnfolded, true);
    assert.equal(calls.length, 1);
    assert.equal(unfolded.objManufacturing, recognized.objManufacturing);
    assert.deepEqual(unfolded.parts, parts);
    assert.deepEqual(unfolded.faces.map(({ id, patchId }) => ({ id, patchId })), facePatches);
    const byId = new Map(unfolded.faces.map((face) => [face.id, face]));
    assert.ok(unfolded.islands.length > 0);
    assert.ok(unfolded.islands.every((island) => island.faceIds.every((id) => byId.get(id).partId === island.partId)));
  }, fixture(split));
});

test('network and HTTP failures leave current model and history untouched', async () => {
  for (const http of [false, true]) await withStore(async () => {
    const before = stateData();
    global.fetch = async () => { if (http) return { ok: false, json: async () => ({ detail: 'invalid current topology' }) }; throw new Error('offline'); };
    await useEditorStore.getState().runPartPatchRecognition();
    assert.deepEqual(stateData(), before);
    assert.equal(useEditorStore.getState().historyStack.length, 0);
    assert.match(useEditorStore.getState().statusMessage, http ? /invalid current topology/ : /offline/);
  });
});

test('stale responses cannot overwrite switched projects, changed geometry, parts, seams or protected islands', async () => {
  for (const change of [
    () => ({ currentProjectId: 'different' }),
    (state) => ({ faces: clone(state.faces) }),
    (state) => ({ parts: clone(state.parts) }),
    (state) => ({ islands: clone(state.islands) }),
    () => ({ customSeamKeys: ['new'] }),
    () => ({ customSeamSegments: [[points[0], points[1]]] }),
    () => ({ isUnfolded: true }),
  ]) await withStore(async () => {
    let resolve;
    const response = reply(useEditorStore.getState().faces);
    global.fetch = () => new Promise((done) => { resolve = done; });
    const request = useEditorStore.getState().runPartPatchRecognition();
    useEditorStore.setState({ ...change(useEditorStore.getState()), statusMessage: 'new state' });
    const changed = stateData();
    resolve({ ok: true, json: async () => response });
    await request;
    assert.deepEqual(stateData(), changed);
    assert.equal(useEditorStore.getState().statusMessage, 'new state');
    assert.equal(useEditorStore.getState().historyStack.length, 0);
  });
});

test('older requests cannot release or replace a newer recognition request', async () => {
  await withStore(async () => {
    const response = reply(useEditorStore.getState().faces), resolvers = [];
    global.fetch = () => new Promise((done) => resolvers.push(done));
    const previous = useEditorStore.getState().runPartPatchRecognition();
    useEditorStore.getState().loadProjectData(useEditorStore.getState().getProjectData());
    const current = useEditorStore.getState().runPartPatchRecognition();
    resolvers[0]({ ok: true, json: async () => response });
    await previous;
    assert.equal(useEditorStore.getState().isProcessing, true);
    assert.equal(useEditorStore.getState().historyStack.length, 0);
    resolvers[1]({ ok: true, json: async () => response });
    await current;
    assert.equal(useEditorStore.getState().isProcessing, false);
    assert.equal(useEditorStore.getState().historyStack.length, 1);
  });
});
