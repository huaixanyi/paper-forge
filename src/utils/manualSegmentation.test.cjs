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
const { segmentCurrentModel } = require('./modelLoader.ts');
const diagnostics = { algorithm: 'sega_manual', branchCount: 1, prunedSpurCount: 0, candidateCount: 1, groupCount: 2, cutPolicy: 'open' };
const face = (id) => ({
  id, partId: 'shell', islandId: 1, objSourceFaceId: id, patchId: id, patchKind: 'planar',
  vertexIndices: [id * 3, id * 3 + 1, id * 3 + 2], vertices: [[0, 0, id], [1, 0, id], [0, 1, id]],
  normal: [0, 0, 1], uv2D: [[0, 0], [1, 0], [0, 1]], texUV: [[0, 0], [1, 0], [0, 1]],
  materialName: 'paper', objMetadata: { object_id: 0, object_name: 'shell', groups: [], smoothing_group: 'off' },
  edgeTypes: ['cut', 'cut', 'cut'], color: '#123456',
});
const model = () => ({
  name: 'current.obj', originalFaceCount: 3, originalVertexCount: 9, dimensionsMm: { x: 100, y: 100, z: 100 },
  faces: [face(11), face(22), face(33)],
  parts: [{ id: 'shell', name: 'Shell', faceCount: 3, color: '#123456', visible: true }],
  islands: [{ id: 1, partId: 'shell', name: 'Shell', faceIds: [11, 22, 33], color: '#123456', pageIndex: 0, position: { x: 0, y: 0 }, rotation: 0, scale: 1, bounds: { width: 1, height: 1 }, flaps: [] }],
});
const reply = (groups = [
  { parentPartId: 'shell', faceIds: [11, 22], isMainBody: true },
  { parentPartId: 'shell', faceIds: [33], isMainBody: false, confidence: 0.8 },
]) => ({ status: 'success', groups, diagnostics, skipped: [] });
async function withStore(run, response = reply()) {
  const previous = useEditorStore.getState();
  const fetchBefore = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => response };
  };
  try {
    useEditorStore.setState({ autoNaturalSeams: false });
    useEditorStore.getState().loadUploadedModel(model());
    useEditorStore.setState({ currentProjectId: 'current', isProcessing: false, isUnfolded: false, activeStep: 1, faces: model().faces, islands: model().islands });
    await run(calls);
  } finally {
    global.fetch = fetchBefore;
    useEditorStore.setState(previous, true);
  }
}
const clone = (value) => JSON.parse(JSON.stringify(value));

test('import does not request segmentation; every format retains a manual entry', async () => {
  await withStore(async (calls) => assert.equal(calls.length, 0));
  const source = fs.readFileSync(path.join(__dirname, '../components/workbench/PartTree.tsx'), 'utf8');
  assert.ok(!source.includes('useEffect'));
  assert.ok(!source.includes('isObjModel'));
  assert.ok(source.includes('onClick={() => runSegaSegmentation()}'));
});

test('import diagnostics describe natural components, not automatic shape segmentation', async () => {
  await withStore(async (calls) => {
    useEditorStore.getState().loadUploadedModel({ ...model(), name: 'current.glb', segaDiagnostics: diagnostics });
    const state = useEditorStore.getState();
    assert.equal(calls.length, 0);
    assert.match(state.statusMessage, /自然组件识别.*未自动分件/);
    const issue = state.quality.issues.find((issue) => issue.id === 'sega-1');
    assert.equal(issue.title, '模型导入完成 · 未自动分件');
    assert.match(issue.description, /手动分件/);
    assert.doesNotMatch(issue.description, /开放切口/);
  });
});

test('manual segmentation sends current source identities, not a global upload or sample', async () => {
  await withStore(async (calls) => {
    await useEditorStore.getState().runSegaSegmentation();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.action, 'segment_current');
    const sent = calls[0].body.payload.faces;
    assert.deepEqual(sent.map((f) => f.id), [11, 22, 33]);
    assert.deepEqual(Object.keys(sent[0]).sort(), ['id', 'partId', 'vertices', 'vertexIndices', 'objMetadata', 'objSourceFaceId', 'patchId'].sort());
    assert.ok(!('fileName' in calls[0].body.payload));
  });
});

test('part updates preserve geometry, source metadata, UV, seams, manufacturing data and draft placement', async () => {
  await withStore(async () => {
    useEditorStore.setState({ customSeamKeys: ['manual'], customSeamSegments: [[[0, 0, 0], [1, 0, 0]]], objManufacturing: { schema_version: 1, status: 'experimental_pending_network_review', edges: [], patches: [] } });
    const before = useEditorStore.getState();
    const fields = ['vertices', 'vertexIndices', 'objSourceFaceId', 'objMetadata', 'texUV', 'materialName', 'patchId', 'patchKind', 'uv2D', 'edgeTypes'];
    await before.runSegaSegmentation();
    const after = useEditorStore.getState();
    assert.equal(after.parts.length, 2);
    assert.equal(after.faces.length, 3);
    after.faces.forEach((f, i) => fields.forEach((key) => assert.deepEqual(f[key], before.faces[i][key], key)));
    for (const key of ['customSeamKeys', 'customSeamSegments', 'objManufacturing', 'importedModelSnapshot', 'isUnfolded']) assert.deepEqual(after[key], before[key], key);
    assert.deepEqual(after.islands.map((i) => i.faceIds), [[11, 22], [33]]);
    for (const island of after.islands) {
      assert.deepEqual(island.position, before.islands[0].position);
      for (const id of island.faceIds) {
        const f = after.faces.find((f) => f.id === id);
        assert.equal(f.islandId, island.id);
        assert.equal(f.partId, island.partId);
      }
    }
    assert.equal(after.historyStack.length, 1);
    after.undo();
    const undone = useEditorStore.getState();
    assert.deepEqual(undone.faces, before.faces);
    assert.deepEqual(undone.parts, before.parts);
    assert.deepEqual(undone.islands, before.islands);
    assert.deepEqual(undone.segaDiagnostics, before.segaDiagnostics);
  });
});

for (const [name, groups] of [
  ['missing', [{ parentPartId: 'shell', faceIds: [11, 22], isMainBody: true }]],
  ['duplicate', [{ parentPartId: 'shell', faceIds: [11, 22, 33, 33], isMainBody: true }]],
  ['unknown face', [{ parentPartId: 'shell', faceIds: [11, 22, 99], isMainBody: true }]],
  ['wrong parent', [{ parentPartId: 'other', faceIds: [11, 22, 33], isMainBody: true }]],
]) test(`invalid ${name} response cannot change the model`, async () => {
  await withStore(async () => {
    const before = useEditorStore.getState();
    await before.runSegaSegmentation();
    const after = useEditorStore.getState();
    for (const key of ['faces', 'parts', 'islands', 'historyStack']) assert.deepEqual(after[key], before[key]);
    assert.match(after.statusMessage, /失败/);
    assert.equal(after.isProcessing, false);
  }, reply(groups));
});

test('unfolded islands and certificates are locked and an illegal split is rejected', async () => {
  await withStore(async (calls) => {
    useEditorStore.setState({ isUnfolded: true });
    const before = useEditorStore.getState();
    await before.runSegaSegmentation();
    assert.deepEqual(calls[0].body.payload.lockedFaceGroups, [[11, 22, 33]]);
    assert.equal(useEditorStore.getState().faces, before.faces);
    assert.match(useEditorStore.getState().statusMessage, /受保护/);
  });
  await withStore(async (calls) => {
    const islands = clone(useEditorStore.getState().islands);
    islands[0].objRegion = { schemaVersion: 1, mode: 'rigid', polygons: [] };
    useEditorStore.setState({ islands });
    await useEditorStore.getState().runSegaSegmentation();
    assert.deepEqual(calls[0].body.payload.lockedFaceGroups, [[11, 22, 33]]);
    assert.match(useEditorStore.getState().statusMessage, /受保护/);
  });
});

test('source faces remain atomic even with an invalid backend result', async () => {
  await withStore(async () => {
    const faces = clone(useEditorStore.getState().faces);
    faces[1].objSourceFaceId = faces[2].objSourceFaceId;
    useEditorStore.setState({ faces });
    await useEditorStore.getState().runSegaSegmentation();
    assert.equal(useEditorStore.getState().faces, faces);
    assert.match(useEditorStore.getState().statusMessage, /受保护/);
  });
});

test('candidate patches can cross parts without losing recognition evidence and undo restores ownership', async () => {
  await withStore(async () => {
    const faces = clone(useEditorStore.getState().faces);
    faces.forEach((face) => { face.patchId = 7; });
    const objManufacturing = { schema_version: 1, status: 'experimental_pending_network_review', patches: [{ id: 7, face_ids: [11, 22, 33] }], edges: [] };
    useEditorStore.setState({ faces, objManufacturing });
    const before = useEditorStore.getState();
    await before.runSegaSegmentation();
    const after = useEditorStore.getState();
    assert.equal(after.parts.length, 2);
    assert.deepEqual(after.faces.map((face) => face.patchId), [7, 7, 7]);
    assert.equal(new Set(after.faces.map((face) => face.partId)).size, 2);
    assert.deepEqual(after.objManufacturing, before.objManufacturing);
    assert.deepEqual(after.faces.map(({ partId, islandId, ...face }) => face), before.faces.map(({ partId, islandId, ...face }) => face));
    const saved = clone(after.getProjectData());
    after.undo();
    const undone = useEditorStore.getState();
    for (const key of ['faces', 'parts', 'islands', 'objManufacturing', 'importedModelSnapshot']) assert.deepEqual(undone[key], before[key], key);
    undone.loadProjectData(saved);
    const loaded = useEditorStore.getState();
    assert.equal(loaded.parts.length, 2);
    assert.deepEqual(loaded.faces.map((face) => face.patchId), [7, 7, 7]);
    assert.deepEqual(loaded.objManufacturing, objManufacturing);
  });
});

test('unchanged and skipped results retain exact model objects and report why', async () => {
  await withStore(async () => {
    const before = useEditorStore.getState();
    await before.runSegaSegmentation();
    const after = useEditorStore.getState();
    for (const key of ['faces', 'parts', 'islands', 'historyStack']) assert.equal(after[key], before[key]);
    assert.match(after.statusMessage, /open mesh/);
  }, { ...reply([{ parentPartId: 'shell', faceIds: [11, 22, 33], isMainBody: true }]), skipped: [{ partId: 'shell', reason: 'open mesh' }] });
});

test('network failure preserves the current project', async () => {
  await withStore(async () => {
    global.fetch = async () => { throw new Error('offline'); };
    const before = useEditorStore.getState();
    await before.runSegaSegmentation();
    assert.equal(useEditorStore.getState().faces, before.faces);
    assert.match(useEditorStore.getState().statusMessage, /offline/);
  });
});

test('responses cannot overwrite a switched project or edited geometry', async () => {
  for (const switchProject of [false, true]) await withStore(async () => {
    let resolve;
    global.fetch = () => new Promise((done) => { resolve = done; });
    const pending = useEditorStore.getState().runSegaSegmentation();
    const faces = [face(77)];
    useEditorStore.setState({ faces, currentProjectId: switchProject ? 'different' : 'current', statusMessage: 'new state', isProcessing: false });
    resolve({ ok: true, json: async () => reply() });
    await pending;
    assert.equal(useEditorStore.getState().faces, faces);
    assert.equal(useEditorStore.getState().statusMessage, 'new state');
  });
});

test('historical unfold restoration keeps matching historical part ownership and undo restores history', async () => {
  await withStore(async () => {
    const before = useEditorStore.getState();
    const item = { id: 'old', version: 'V1', faces: clone(before.faces), islands: clone(before.islands), flapWidthMm: 5, strategyLabel: 'old', islandCount: 1, timestamp: '' };
    useEditorStore.setState({ unfoldHistory: [item] });
    await useEditorStore.getState().runSegaSegmentation();
    const segmented = useEditorStore.getState();
    assert.deepEqual(segmented.unfoldHistory[0].parts, before.parts);
    segmented.restoreUnfoldHistory('old');
    assert.deepEqual(useEditorStore.getState().parts, before.parts);
    assert.deepEqual(useEditorStore.getState().faces, before.faces);
    segmented.undo();
    assert.deepEqual(useEditorStore.getState().unfoldHistory, [item]);
  });
});

test('switching projects clears the old busy state and stale completion cannot release a newer request', async () => {
  await withStore(async () => {
    const resolvers = [];
    global.fetch = () => new Promise((done) => resolvers.push(done));
    const oldRequest = useEditorStore.getState().runSegaSegmentation();
    const project = useEditorStore.getState().getProjectData();
    useEditorStore.getState().loadProjectData({ ...project, id: 'other' });
    assert.equal(useEditorStore.getState().isProcessing, false);
    const newRequest = useEditorStore.getState().runSegaSegmentation();
    assert.equal(useEditorStore.getState().isProcessing, true);
    resolvers[0]({ ok: true, json: async () => reply() });
    await oldRequest;
    assert.equal(useEditorStore.getState().isProcessing, true);
    resolvers[1]({ ok: true, json: async () => reply() });
    await newRequest;
    assert.equal(useEditorStore.getState().isProcessing, false);
    assert.equal(useEditorStore.getState().currentProjectId, 'other');
    assert.equal(useEditorStore.getState().parts.length, 2);
  });
});

test('non-OBJ current-model requests need no OBJ provenance', async () => {
  await withStore(async () => {
    const faces = model().faces.map(({ objMetadata, objSourceFaceId, patchId, patchKind, vertexIndices, ...rest }) => rest);
    useEditorStore.setState({ faces });
    await useEditorStore.getState().runSegaSegmentation();
    assert.equal(useEditorStore.getState().parts.length, 2);
    assert.deepEqual(useEditorStore.getState().faces.map((f) => f.vertices), faces.map((f) => f.vertices));
  });
});

test('HTTP rejection is surfaced without accepting labels', async () => {
  const previous = global.fetch;
  global.fetch = async () => ({ ok: false, json: async () => ({ detail: 'invalid mesh' }) });
  try { await assert.rejects(segmentCurrentModel(model().faces, model().parts, []), /invalid mesh/); }
  finally { global.fetch = previous; }
});
