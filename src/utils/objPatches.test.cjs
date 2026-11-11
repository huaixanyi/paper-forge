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

const { OBJ_MM_PER_WORLD_UNIT, prepareObjPatchFaces, samePatch, patchFrame, topologyVertexKey, topologyEdgeKey, spatialEdgeKey } = require('./objPatches.ts');
const { triangulatePolygon3D } = require('./meshTriangulation.ts');
const { recomputeModelUnfold, parseUploadedFile } = require('./modelLoader.ts');
const { useEditorStore } = require('../store/useEditorStore.ts');

const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0.5, 0.5, 0]];
const face = (id, indices, patchId = 1) => ({
  id, objSourceFaceId: id - 1, patchId, patchToleranceMm: 0.1,
  vertexIndices: indices, vertices: indices.map((i) => [...points[i]]),
  partId: 'p', islandId: 1, uv2D: indices.map(() => [0, 0]),
  normal: [0, 0, 1], color: '#888888',
});
const fan = () => [face(1, [0, 1, 4]), face(2, [1, 2, 4]), face(3, [2, 3, 4]), face(4, [3, 0, 4])];
const parts = [{ id: 'p', name: 'Plane', color: '#888888', faceCount: 4, visible: true }];
const manufacturing = () => ({
  schema_version: 1, status: 'experimental_pending_network_review', model_span_mm: 100,
  parameters: { planar_tolerance_mm: 0.1 }, network_summary: { review: { approved: false } },
  patches: [{ id: 1, face_ids: [1, 2, 3, 4], source_face_ids: [0, 1, 2, 3], object_ids: [1], kind: 'curved', confidence: 0.7, boundary_loops: [{ vertex_ids: [0, 1, 2, 3], edge_ids: [1, 2, 3, 4], length_mm: 100, planar_role: 'unknown' }], guide_edge_ids: [5], diagnostics: { unfold_validation: 'not_run' } }],
  edges: [{ id: 5, vertex_ids: [1, 4], face_ids: [1, 2], status: 'candidate', role: 'guide', confidence: 0.7, patch_ids: [1], is_partition_boundary: false }],
  summary: { kind_counts: { planar: 0, curved: 1 } },
});
const uploadedObj = (faces = fan()) => ({
  name: 'lifecycle.obj', faces, parts, islands: [], dimensionsMm: { x: 100, y: 100, z: 100 },
  originalFaceCount: faces.length, originalVertexCount: 5, objManufacturing: manufacturing(),
  objPatchReport: { source_face_count: faces.length, working_face_count: faces.length, patch_count: 1, model_span_mm: 100, planar_tolerance_mm: 0.1, warnings: [] },
});
const area = (poly) => poly.reduce((sum, p, i) => {
  const q = poly[(i + 1) % poly.length];
  return sum + p[0] * q[1] - p[1] * q[0];
}, 0) / 2;

for (const reverse of [false, true]) {
  test(`concave polygon triangulation preserves area and winding (reverse=${reverse})`, () => {
    const polygon = [[0, 0, 0], [3, 0, 0], [3, 3, 0], [1, 1, 0], [0, 3, 0]];
    if (reverse) polygon.reverse();
    const triangles = triangulatePolygon3D(polygon);
    assert.equal(triangles.length, 3);
    const areas = triangles.map((tri) => area(tri.map((i) => polygon[i])));
    assert(areas.every((a) => Math.sign(a) === Math.sign(area(polygon))));
    assert(Math.abs(areas.reduce((a, b) => a + b) - area(polygon)) < 1e-10);
  });
}

test('shared frame projects identical vertices identically without mutating faces', () => {
  const faces = fan();
  const before = JSON.stringify(faces);
  const updated = prepareObjPatchFaces(faces);
  assert.equal(new Set(updated.map((f) => f.patchId)).size, 1);
  const frame = patchFrame(updated);
  assert.deepEqual(frame.project(updated[0].vertices[2]), frame.project(updated[1].vertices[2]));
  assert.equal(JSON.stringify(faces), before);
});

test('deletion splits disconnected remnants and retains stable patch identity', () => {
  const faces = prepareObjPatchFaces([fan()[0], fan()[2]]);
  assert.equal(new Set(faces.map((f) => f.patchId)).size, 2);
  assert.equal(faces[0].patchId, 1);
  assert.deepEqual(prepareObjPatchFaces(faces), faces);
});

test('part boundaries retain candidate identity through preparation, unfolding and selection', () => {
  const input = fan().map((face, index) => ({ ...face, partId: index < 2 ? 'p' : 'other' }));
  const before = JSON.stringify(input);
  const segmentedParts = [{ ...parts[0], faceCount: 2 }, { ...parts[0], id: 'other', faceCount: 2 }];
  let current = prepareObjPatchFaces(input);
  for (let variant = 0; variant < 4; variant++) {
    const result = recomputeModelUnfold(current, segmentedParts, variant);
    assert.deepEqual(result.faces.map((face) => face.patchId), [1, 1, 1, 1]);
    assert(samePatch(result.faces[0], result.faces[1]));
    assert(!samePatch(result.faces[0], result.faces[2]));
    for (const island of result.islands) {
      assert(island.faceIds.every((id) => result.faces.find((face) => face.id === id).partId === island.partId));
    }
    const edges = new Map();
    for (const face of result.faces) face.vertices.forEach((_, corner) => {
      const key = topologyEdgeKey(face, corner);
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push({ face, corner });
    });
    const boundaries = [...edges.values()].filter((uses) => uses.length === 2 && uses[0].face.partId !== uses[1].face.partId);
    assert(boundaries.length > 0);
    for (const uses of boundaries) for (const { face, corner } of uses) {
      assert.equal(face.edgeTypes[corner], 'cut');
      assert.equal(face.unfoldCutReasons[corner], 'part_boundary');
      assert.equal(face.foldLineHidden[corner], false);
    }
    assert(result.faces.every((face) => manufacturing().patches.some((patch) => patch.id === face.patchId && patch.face_ids.includes(face.id))));
    current = JSON.parse(JSON.stringify(result.faces));
  }
  assert.equal(JSON.stringify(input), before);
});

test('disconnected remnants split within a part without renumbering the same candidate in another part', () => {
  const input = [fan()[0], fan()[2], { ...fan()[1], partId: 'other' }];
  const prepared = prepareObjPatchFaces(input);
  assert.equal(new Set(prepared.filter((face) => face.partId === 'p').map((face) => face.patchId)).size, 2);
  assert.equal(prepared.find((face) => face.partId === 'other').patchId, 1);
  assert.deepEqual(prepareObjPatchFaces(prepared), prepared);
});

test('manual cuts preserve candidate identity independently of unfolded island connectivity', () => {
  const seam = spatialEdgeKey(points[1], points[4]);
  const faces = prepareObjPatchFaces(fan(), new Set([seam]));
  assert.equal(new Set(faces.map((f) => f.patchId)).size, 1);
});

test('out-of-plane edits turn the candidate curved without splitting or mutating it', () => {
  const faces = fan();
  faces[0].vertices[0][2] = 0.1;
  const before = JSON.stringify(faces);
  const prepared = prepareObjPatchFaces(faces);
  assert.equal(new Set(prepared.map((f) => f.patchId)).size, 1);
  assert(prepared.every((f) => f.patchKind === 'curved'));
  assert.equal(JSON.stringify(faces), before);
});

test('OBJ adjacency uses vertex identity, not coincident coordinates', () => {
  const a = face(1, [0, 1, 4]);
  const b = face(2, [0, 1, 4]);
  b.vertexIndices = [10, 11, 14];
  assert.notEqual(topologyVertexKey(a, 0), topologyVertexKey(b, 0));
  assert.equal(new Set(prepareObjPatchFaces([a, b]).map((f) => f.patchId)).size, 2);
});

test('same patch selection remains restricted to recognized OBJ and part identity', () => {
  const [a, b] = fan();
  assert(samePatch(a, b));
  assert(!samePatch(a, { ...b, partId: 'another' }));
  assert(!samePatch(a, { ...b, objSourceFaceId: undefined }));
  assert.deepEqual(prepareObjPatchFaces([{ ...a, objSourceFaceId: undefined }]), [{ ...a, objSourceFaceId: undefined }]);
});

test('re-unfold preserves every cyclic internal connection and creates no exterior tabs', () => {
  for (let variant = 0; variant < 4; variant++) {
    const result = recomputeModelUnfold(fan(), parts, variant);
    assert.equal(result.islands.length, 1);
    assert.equal(result.islands[0].flaps.length, 0);
    for (const f of result.faces) {
      assert.equal(f.edgeTypes.filter((e) => e === 'cut').length, 1);
      assert.equal(f.foldLineHidden.filter(Boolean).length, 2);
    }
  }
});

test('explicit manual seam remains cut even when alternate paths connect its faces', () => {
  const result = recomputeModelUnfold(fan(), parts, 0, new Set([spatialEdgeKey(points[1], points[4])]));
  assert.equal(result.faces[0].edgeTypes[1], 'cut');
  assert.equal(result.faces[1].edgeTypes[2], 'cut');
  assert.equal(result.faces[0].foldLineHidden[1], false);
  assert.equal(result.faces[0].edgeLabels[1], result.faces[1].edgeLabels[2]);
});

test('JSON project roundtrip retains source provenance, UV and patch identity', () => {
  const faces = fan().map((f) => ({ ...f, texUV: [[0, 0], [1, 0], [0.5, 1]], objMetadata: { object_id: 1, object_name: 'box', groups: ['shell'], smoothing_group: 'off' } }));
  const restored = JSON.parse(JSON.stringify(recomputeModelUnfold(faces, parts, 0).faces));
  const result = recomputeModelUnfold(restored, parts, 1);
  assert.deepEqual(result.faces.map((f) => f.objMetadata), faces.map((f) => f.objMetadata));
  assert.deepEqual(result.faces.map((f) => f.texUV), faces.map((f) => f.texUV));
  assert.equal(new Set(result.faces.map((f) => f.patchId)).size, 1);
});

for (const obj of [true, false]) {
  test(`uniform resizing preserves exact layout, seams and attributes (OBJ=${obj})`, () => {
    const previous = useEditorStore.getState();
    try {
      const input = fan().map((f) => ({ ...f,
        objSourceFaceId: obj ? f.objSourceFaceId : undefined,
        topologyVertexIndices: [...f.vertexIndices],
        texUV: [[0, 0], [1, 0], [0.5, 1]],
      }));
      useEditorStore.getState().loadUploadedModel({ ...uploadedObj(input), dimensionsMm: { x: 103, y: 68, z: 250 } });
      useEditorStore.getState().unfoldModel();
      const island = useEditorStore.getState().islands[0];
      useEditorStore.setState({ islands: [{ ...island, position: { x: 13, y: 17 }, rotation: 23, pageIndex: 2,
        flaps: [{ edgeIndex: 0, faceId: input[0].id, label: 'tab', points: [[0, 0], [2, 6], [8, 6], [10, 0]] }],
      }], customSeamKeys: [spatialEdgeKey(points[1], points[4])], customSeamSegments: [[points[1], points[4]]] });
      const before = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
      const snapshot = JSON.stringify(useEditorStore.getState().importedModelSnapshot);
      const factor = 150 / 68;
      useEditorStore.getState().setModelDimensions({ x: 227, y: 150, z: 551 }, 'y');
      const state = useEditorStore.getState();
      assert.deepEqual(state.modelStats.dimensionsMm, { x: 103 * factor, y: 150, z: 250 * factor });
      assert.deepEqual(state.islands.map((i) => [i.id, i.faceIds, i.rotation, i.pageIndex, i.scale]),
        before.islands.map((i) => [i.id, i.faceIds, i.rotation, i.pageIndex, i.scale]));
      assert.deepEqual(state.islands[0].position, { x: 13 * factor, y: 17 * factor });
      assert.deepEqual(state.islands[0].bounds, { width: island.bounds.width * factor, height: island.bounds.height * factor });
      state.faces.forEach((f, index) => {
        const source = before.faces[index];
        assert.deepEqual(f.vertices, source.vertices.map((p) => p.map((n) => n * factor)));
        assert.deepEqual(f.uv2D, source.uv2D.map((p) => p.map((n) => n * factor)));
        for (const key of ['id', 'islandId', 'partId', 'normal', 'topologyVertexIndices', 'texUV', 'edgeTypes', 'edgeLabels', 'edgeAngles', 'foldLineHidden', 'unfoldCutReasons']) {
          assert.deepEqual(f[key], source[key], key);
        }
      });
      assert.deepEqual(state.islands[0].flaps[0].points, [[0, 0], [2 * factor, 6], [8 * factor, 6], [10 * factor, 0]]);
      assert(state.customSeamKeys.includes(spatialEdgeKey(points[1].map((n) => n * factor), points[4].map((n) => n * factor))));
      assert.equal(JSON.stringify(state.importedModelSnapshot), snapshot);
      const scaled = JSON.parse(JSON.stringify(state.getProjectData()));
      const historyLength = state.historyStack.length;
      state.setModelDimensions({ ...state.modelStats.dimensionsMm });
      assert.equal(useEditorStore.getState(), state);
      assert.equal(state.historyStack.length, historyLength);
      state.loadProjectData(JSON.parse(JSON.stringify(scaled)));
      assert.deepEqual(useEditorStore.getState().faces, scaled.faces);
      assert.deepEqual(useEditorStore.getState().islands, scaled.islands);
      useEditorStore.getState().undo();
      assert.deepEqual(useEditorStore.getState().faces, before.faces);
      assert.deepEqual(useEditorStore.getState().islands, before.islands);
      assert.deepEqual(useEditorStore.getState().modelStats.dimensionsMm, before.modelStats.dimensionsMm);
    } finally {
      useEditorStore.setState(previous, true);
    }
  });
}

test('uniform shrinking scales tabs safely and resetting dimensions preserves the island groups', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(uploadedObj());
    useEditorStore.getState().unfoldModel();
    const before = structuredClone(useEditorStore.getState().getProjectData());
    const island = before.islands[0];
    useEditorStore.setState({ islands: [{ ...island, flaps: [{ faceId: 1, edgeIndex: 0, points: [[0, 0], [2, 6], [8, 6], [10, 0]] }] }] });
    useEditorStore.getState().setModelDimensions({ x: 50, y: 50, z: 50 });
    assert.deepEqual(useEditorStore.getState().islands[0].flaps[0].points, [[0, 0], [1, 3], [4, 3], [5, 0]]);
    useEditorStore.getState().resetModelDimensions();
    const state = useEditorStore.getState();
    assert.deepEqual(state.modelStats.dimensionsMm, before.modelStats.dimensionsMm);
    assert.deepEqual(state.faces.map((f) => f.vertices), before.faces.map((f) => f.vertices));
    assert.deepEqual(state.islands.map((i) => [i.id, i.faceIds]), before.islands.map((i) => [i.id, i.faceIds]));
    assert.deepEqual(state.islands[0].flaps[0].points, [[0, 0], [2, 6], [8, 6], [10, 0]]);
    for (const size of [200, 50, 100, 50, 200, 100]) {
      useEditorStore.getState().setModelDimensions({ x: size, y: size, z: size });
      const saved = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
      useEditorStore.getState().loadProjectData(saved);
    }
    assert.deepEqual(useEditorStore.getState().islands[0].flaps[0].points, [[0, 0], [2, 6], [8, 6], [10, 0]]);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('thin models restore their original dimensions without clamping or re-unfolding', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel({ ...uploadedObj(), dimensionsMm: { x: 1, y: 100, z: 100 } });
    useEditorStore.getState().unfoldModel();
    const before = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
    useEditorStore.getState().setModelDimensions({ x: 1, y: 200, z: 100 }, 'y');
    assert.deepEqual(useEditorStore.getState().modelStats.dimensionsMm, { x: 2, y: 200, z: 200 });
    useEditorStore.getState().resetModelDimensions();
    assert.deepEqual(useEditorStore.getState().modelStats.dimensionsMm, before.modelStats.dimensionsMm);
    assert.deepEqual(useEditorStore.getState().faces, before.faces);
    assert.deepEqual(useEditorStore.getState().islands.map((i) => [i.id, i.faceIds]), before.islands.map((i) => [i.id, i.faceIds]));
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('flat models retain their zero axis through locked scaling and dimension reset', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel({ ...uploadedObj(), dimensionsMm: { x: 103, y: 68, z: 0 } });
    useEditorStore.getState().unfoldModel();
    const before = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
    useEditorStore.getState().setModelDimensions({ x: 227, y: 150, z: 0 }, 'y');
    assert.equal(useEditorStore.getState().modelStats.dimensionsMm.z, 0);
    useEditorStore.getState().resetModelDimensions();
    assert.deepEqual(useEditorStore.getState().modelStats.dimensionsMm, before.modelStats.dimensionsMm);
    assert.deepEqual(useEditorStore.getState().islands.map((i) => [i.id, i.faceIds]), before.islands.map((i) => [i.id, i.faceIds]));
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('nonuniform resizing recomputes the embedding and transforms normals', () => {
  const previous = useEditorStore.getState();
  try {
    const input = fan().map((f) => ({ ...f, vertices: f.vertices.map(([x, y]) => [x, y, x]), normal: [-Math.SQRT1_2, 0, Math.SQRT1_2] }));
    useEditorStore.getState().loadUploadedModel(uploadedObj(input));
    useEditorStore.getState().unfoldModel();
    const before = useEditorStore.getState();
    before.setModelDimensions({ x: 200, y: 300, z: 400 });
    const state = useEditorStore.getState();
    assert.deepEqual(state.modelStats.dimensionsMm, { x: 200, y: 300, z: 400 });
    assert.notEqual(state.islands, before.islands);
    assert(Math.abs(state.faces[0].normal[0] + 2 / Math.sqrt(5)) < 1e-12);
    assert(Math.abs(state.faces[0].normal[2] - 1 / Math.sqrt(5)) < 1e-12);
    assert.deepEqual(state.faces[1].vertices, before.faces[1].vertices.map(([x, y, z]) => [x * 2, y * 3, z * 4]));
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('dimension changes preserve manually cut OBJ edges and undo restores structure diagnostics', () => {
  const previous = useEditorStore.getState();
  const seam = spatialEdgeKey(points[1], points[4]);
  const manifest = manufacturing();
  try {
    useEditorStore.setState({ hasModel: true, faces: fan(), parts, objManufacturing: manifest, historyStack: [], activeStep: 2, customSeamKeys: [seam], customSeamSegments: [[points[1], points[4]]], modelStats: { originalFaces: 4, vertices: 5, dimensions: '', dimensionsMm: { x: 100, y: 100, z: 100 } } });
    useEditorStore.getState().setModelDimensions({ x: 200, y: 200, z: 200 });
    const state = useEditorStore.getState();
    assert(state.customSeamKeys.includes(spatialEdgeKey([2, 0, 0], [1, 1, 0])));
    assert.equal(state.faces[0].edgeTypes[1], 'cut');
    assert.equal(state.objManufacturing.status, 'invalidated');
    assert.equal(state.objManufacturing.invalidation_reason, 'model_dimensions_changed');
    assert.deepEqual(state.objManufacturing.patches, manifest.patches);
    assert.equal(manifest.status, 'experimental_pending_network_review');
    assert.notEqual(state.historyStack[0].objManufacturing.patches[0], manifest.patches[0]);
    state.undo();
    assert.deepEqual(useEditorStore.getState().objManufacturing, manifest);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

for (const corners of [[0, 1, 2, 3], [0, 1, 2, 3, 4]]) {
test(`OBJ store history and disk roundtrip deeply preserve candidate data and all ${corners.length} polygon UV corners`, () => {
  const previous = useEditorStore.getState();
  const polygon = { ...face(1, corners), patchKind: 'curved', texUV: corners.map((i) => points[i].slice(0, 2)), objMetadata: { object_id: 1, object_name: 'shell', groups: ['body'], smoothing_group: 'off' } };
  const manifest = manufacturing();
  try {
    useEditorStore.setState({
      hasModel: true, faces: [polygon], parts, islands: [], isUnfolded: false,
      objManufacturing: manifest,
      customSeamKeys: [], customSeamSegments: [], partSeamBreakdown: [],
      autoNaturalSeams: false, unfoldHistory: [], snapshots: [], historyStack: [],
      unfoldVariant: 0, activeStep: 2,
    });
    useEditorStore.getState().unfoldModel();
    const originalFaces = JSON.parse(JSON.stringify(useEditorStore.getState().faces));
    useEditorStore.getState().reunfoldModel();
    const state = useEditorStore.getState();
    const history = state.unfoldHistory[0];
    assert.equal(state.isUnfolded, true);
    assert.equal(state.autoNaturalSeams, false);
    assert.deepEqual(state.customSeamKeys, []);
    assert.equal(state.faces[0].patchId, 1);
    assert.equal(state.faces[0].patchKind, 'curved');
    assert.deepEqual(history.faces, originalFaces);
    assert.deepEqual(history.objManufacturing, manifest);
    assert.notEqual(history.faces[0].texUV, state.faces[0].texUV);
    assert.notEqual(history.faces[0].vertexIndices, state.faces[0].vertexIndices);
    assert.notEqual(history.faces[0].objMetadata.groups, state.faces[0].objMetadata.groups);
    assert.notEqual(history.faces[0].foldLineHidden, state.faces[0].foldLineHidden);
    assert.notEqual(history.faces[0].unfoldCutReasons, state.faces[0].unfoldCutReasons);
    assert.notEqual(history.objManufacturing.edges[0].vertex_ids, manifest.edges[0].vertex_ids);
    state.restoreUnfoldHistory(history.id);
    const restored = useEditorStore.getState();
    assert.deepEqual(restored.faces, originalFaces);
    assert.deepEqual(restored.objManufacturing, manifest);
    assert.notEqual(restored.faces[0].objMetadata.groups, history.faces[0].objMetadata.groups);
    assert.notEqual(restored.objManufacturing.patches[0].diagnostics, history.objManufacturing.patches[0].diagnostics);
    restored.faces[0].texUV[3][0] = 0.25;
    restored.objManufacturing.patches[0].diagnostics.unfold_validation = 'changed';
    assert.deepEqual(history.faces[0].texUV, polygon.texUV);
    assert.equal(history.objManufacturing.patches[0].diagnostics.unfold_validation, 'not_run');
    restored.restoreUnfoldHistory(history.id);
    const saved = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
    state.loadProjectData(saved);
    const loaded = useEditorStore.getState();
    assert.equal(loaded.isUnfolded, true);
    assert.deepEqual(loaded.faces[0].texUV, polygon.texUV);
    assert.equal(loaded.faces[0].patchKind, 'curved');
    assert.deepEqual(loaded.objManufacturing, manifest);
    assert.deepEqual(loaded.unfoldHistory[0].faces, originalFaces);
    saved.objManufacturing.network_summary.review.approved = true;
    assert.equal(loaded.objManufacturing.network_summary.review.approved, false);
  } finally {
    useEditorStore.setState(previous, true);
  }
});
}

test('restoring an unfold history after resizing restores exact model statistics and manual seams', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(uploadedObj());
    const seam = spatialEdgeKey(points[1], points[4]);
    const segments = [[points[1], points[4]]];
    useEditorStore.setState({ activeStep: 2, customSeamKeys: [seam], customSeamSegments: JSON.parse(JSON.stringify(segments)) });
    useEditorStore.getState().unfoldModel();
    const original = useEditorStore.getState();
    const originalStats = JSON.parse(JSON.stringify(original.modelStats));
    const originalFaces = JSON.parse(JSON.stringify(original.faces));
    original.reunfoldModel();
    const history = useEditorStore.getState().unfoldHistory[0];
    assert.deepEqual(history.modelStats, originalStats);
    assert.deepEqual(history.customSeamKeys, [seam]);
    assert.deepEqual(history.customSeamSegments, segments);
    assert.notEqual(history.modelStats.dimensionsMm, useEditorStore.getState().modelStats.dimensionsMm);
    assert.notEqual(history.customSeamKeys, useEditorStore.getState().customSeamKeys);
    assert.notEqual(history.customSeamSegments[0][0], useEditorStore.getState().customSeamSegments[0][0]);
    useEditorStore.getState().setModelDimensions({ x: 200, y: 300, z: 400 });
    assert.equal(useEditorStore.getState().objManufacturing.status, 'invalidated');
    assert.notDeepEqual(useEditorStore.getState().customSeamKeys, [seam]);
    useEditorStore.getState().restoreUnfoldHistory(history.id);
    const restored = useEditorStore.getState();
    assert.deepEqual(restored.modelStats, originalStats);
    assert.deepEqual(restored.faces, originalFaces);
    assert.deepEqual(restored.customSeamKeys, [seam]);
    assert.deepEqual(restored.customSeamSegments, segments);
    assert.equal(restored.objManufacturing.status, 'experimental_pending_network_review');
    restored.modelStats.dimensionsMm.x = 999;
    restored.customSeamKeys.push('changed');
    restored.customSeamSegments[0][0][0] = 999;
    assert.deepEqual(history.modelStats, originalStats);
    assert.deepEqual(history.customSeamKeys, [seam]);
    assert.deepEqual(history.customSeamSegments, segments);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

for (const hasManifest of [false, true]) {
  test(`legacy unfold history reconstructs OBJ dimensions and clears stale seams (manifest=${hasManifest})`, () => {
    const previous = useEditorStore.getState();
    try {
      const faces = fan().map((face) => ({ ...face, vertices: face.vertices.map(([x, y]) => [2 * x, 3 * y, x / 4]) }));
      useEditorStore.getState().loadUploadedModel(uploadedObj(faces));
      useEditorStore.setState({ activeStep: 2 });
      useEditorStore.getState().unfoldModel();
      useEditorStore.getState().reunfoldModel();
      const history = JSON.parse(JSON.stringify(useEditorStore.getState().unfoldHistory[0]));
      delete history.modelStats;
      delete history.customSeamKeys;
      delete history.customSeamSegments;
      if (!hasManifest) delete history.objManufacturing;
      useEditorStore.getState().setModelDimensions({ x: 200, y: 300, z: 400 });
      useEditorStore.setState({ unfoldHistory: [history], customSeamKeys: ['stale-scaled-seam'], customSeamSegments: [[[9, 9, 9], [10, 10, 10]]] });
      useEditorStore.getState().restoreUnfoldHistory(history.id);
      const state = useEditorStore.getState();
      assert.deepEqual(state.faces, history.faces);
      assert.deepEqual(state.modelStats.dimensionsMm, { x: 2 * OBJ_MM_PER_WORLD_UNIT, y: 3 * OBJ_MM_PER_WORLD_UNIT, z: 0.25 * OBJ_MM_PER_WORLD_UNIT });
      assert.equal(state.modelStats.dimensions, '20.8×2.6×31.3 cm');
      assert.equal(state.modelStats.originalFaces, 4);
      assert.equal(state.modelStats.vertices, 5);
      assert.deepEqual(state.customSeamKeys, []);
      assert.deepEqual(state.customSeamSegments, []);
      assert.deepEqual(state.partSeamBreakdown, []);
      if (hasManifest) {
        assert.equal(state.objManufacturing.status, 'invalidated');
        assert.equal(state.objManufacturing.invalidation_reason, 'legacy_unfold_history_missing_model_stats');
        assert.deepEqual(state.objManufacturing.patches, history.objManufacturing.patches);
        assert.equal(history.objManufacturing.status, 'experimental_pending_network_review');
      } else {
        assert.equal(state.objManufacturing, null);
      }
    } finally {
      useEditorStore.setState(previous, true);
    }
  });
}

test('OBJ import, reset and undo retain independent manifests while other import formats clear them', () => {
  const previous = useEditorStore.getState();
  const result = uploadedObj(fan().map((f) => ({ ...f, patchKind: 'curved' })));
  try {
    useEditorStore.getState().loadUploadedModel(result);
    let state = useEditorStore.getState();
    assert.deepEqual(state.objManufacturing, result.objManufacturing);
    assert.deepEqual(state.importedModelSnapshot.objManufacturing, result.objManufacturing);
    assert.notEqual(state.objManufacturing.patches[0], state.importedModelSnapshot.objManufacturing.patches[0]);
    result.objManufacturing.edges[0].vertex_ids[0] = 999;
    assert.equal(state.objManufacturing.edges[0].vertex_ids[0], 1);
    assert.equal(state.importedModelSnapshot.objManufacturing.edges[0].vertex_ids[0], 1);
    assert.match(state.statusMessage, /实验性候选制造片/);
    assert.match(state.statusMessage, /曲面 1/);
    assert.equal(state.quality.issues.find((issue) => issue.id === 'sega-1').fixed, false);
    state.setModelDimensions({ x: 200, y: 200, z: 200 });
    assert.equal(useEditorStore.getState().objManufacturing.status, 'invalidated');
    useEditorStore.getState().resetToImportedModel();
    state = useEditorStore.getState();
    assert.equal(state.objManufacturing.status, 'experimental_pending_network_review');
    state.undo();
    assert.equal(useEditorStore.getState().objManufacturing.status, 'invalidated');
    const nonObj = { ...uploadedObj(), objManufacturing: undefined, objPatchReport: undefined, faces: fan().map((f) => ({ ...f, objSourceFaceId: undefined, patchId: undefined })) };
    useEditorStore.getState().loadUploadedModel(nonObj);
    assert.equal(useEditorStore.getState().objManufacturing, null);
    assert.equal(useEditorStore.getState().importedModelSnapshot.objManufacturing, null);
    useEditorStore.setState({ objManufacturing: manufacturing() });
    useEditorStore.getState().loadImportedPdoProject({ modelName: 'test.pdo', faces: [], islands: [], parts: [], modelStats: { originalFaces: 0, vertices: 0, dimensionsMm: { x: 100, y: 100, z: 100 } }, textureUrl: null });
    assert.equal(useEditorStore.getState().objManufacturing, null);
    assert.equal(useEditorStore.getState().importedModelSnapshot.objManufacturing, null);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('legacy projects and histories without a manufacturing field clear stale diagnostics', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(uploadedObj());
    const data = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
    delete data.objManufacturing;
    delete data.importedModelSnapshot;
    useEditorStore.getState().loadProjectData(data);
    let state = useEditorStore.getState();
    assert.equal(state.objManufacturing, null);
    assert.equal(state.importedModelSnapshot.objManufacturing, null);
    useEditorStore.setState({ objManufacturing: manufacturing(), unfoldHistory: [{ id: 'legacy', version: 'V1.0', strategyLabel: 'legacy', flapWidthMm: 6, faces: data.faces, islands: [] }] });
    state.restoreUnfoldHistory('legacy');
    assert.equal(useEditorStore.getState().objManufacturing, null);
    useEditorStore.setState({ objManufacturing: manufacturing() });
    useEditorStore.getState().setModelDimensions({ x: 200, y: 200, z: 200 });
    state = useEditorStore.getState();
    const legacyStep = { ...state.historyStack.at(-1) };
    delete legacyStep.objManufacturing;
    useEditorStore.setState({ historyStack: [legacyStep], objManufacturing: manufacturing() });
    state.undo();
    assert.equal(useEditorStore.getState().objManufacturing, null);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

for (const restore of ['undoDeleteEyeFaces', 'restoreSingleDeletedFace', 'restoreAllDeletedFaces']) {
  test(`face deletion and ${restore} invalidate diagnostics without discarding source data`, () => {
    const previous = useEditorStore.getState();
    try {
      useEditorStore.getState().loadUploadedModel(uploadedObj());
      useEditorStore.setState({ carveMode: 'single', symmetricCarve: false, activeStep: 2 });
      useEditorStore.getState().deleteEyeFaces(1);
      let state = useEditorStore.getState();
      assert.equal(state.faces.length, 3);
      assert.equal(state.objManufacturing.status, 'invalidated');
      assert.equal(state.objManufacturing.invalidation_reason, 'faces_deleted');
      assert.equal(state.objManufacturing.patches[0].diagnostics.unfold_validation, 'not_run');
      state[restore](1);
      state = useEditorStore.getState();
      assert.equal(state.faces.length, 4);
      assert.equal(state.objManufacturing.status, 'invalidated');
      assert.match(state.objManufacturing.invalidation_reason, /restored_requires_structure_revalidation/);
      assert.deepEqual(state.objManufacturing.edges, manufacturing().edges);
      if (restore === 'restoreSingleDeletedFace') {
        state.undo();
        assert.equal(useEditorStore.getState().objManufacturing.invalidation_reason, 'faces_deleted');
      }
    } finally {
      useEditorStore.setState(previous, true);
    }
  });
}

test('automatic repair invalidates structure diagnostics and undo restores the original report', async () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(uploadedObj());
    useEditorStore.setState({ activeStep: 2 });
    await new Promise((resolve, reject) => {
      let unsubscribe;
      const timeout = setTimeout(() => { unsubscribe(); reject(new Error('repair did not finish')); }, 5000);
      unsubscribe = useEditorStore.subscribe((state) => {
        if (state.isProcessing) return;
        clearTimeout(timeout);
        unsubscribe();
        resolve();
      });
      useEditorStore.getState().applyAutoRepair();
    });
    const state = useEditorStore.getState();
    assert.equal(state.hasAutoRepaired, true, state.statusMessage);
    assert.equal(state.objManufacturing.status, 'invalidated');
    assert.equal(state.objManufacturing.invalidation_reason, 'auto_quality_repair_requires_structure_revalidation');
    state.undo();
    assert.deepEqual(useEditorStore.getState().objManufacturing, manufacturing());
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('automatic seam history preserves complete face metadata and independent structure diagnostics', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(uploadedObj(fan().map((f) => ({ ...f, patchKind: 'curved', objMetadata: { object_id: 1, object_name: 'shell', groups: ['body'], smoothing_group: 'off' }, texUV: [[0, 0], [1, 0], [0.5, 1]] }))));
    useEditorStore.getState().unfoldModel();
    const before = JSON.parse(JSON.stringify(useEditorStore.getState().faces));
    const manifest = useEditorStore.getState().objManufacturing;
    useEditorStore.getState().applyAutoNaturalSeams('spine');
    const state = useEditorStore.getState();
    const history = state.unfoldHistory[0];
    assert.deepEqual(history.faces, before);
    assert.deepEqual(history.objManufacturing, manifest);
    assert.equal(state.objManufacturing, manifest);
    assert.deepEqual(history.modelStats, state.modelStats);
    assert.notEqual(history.modelStats.dimensionsMm, state.modelStats.dimensionsMm);
    assert.deepEqual(history.customSeamKeys, []);
    assert.deepEqual(history.customSeamSegments, []);
    assert.notEqual(history.customSeamKeys, state.customSeamKeys);
    assert.notEqual(history.faces[0].objMetadata.groups, state.faces[0].objMetadata.groups);
    assert.notEqual(history.objManufacturing.network_summary.review, manifest.network_summary.review);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('OBJ re-unfold actions preserve displayed islands across strategy changes and project reloads', () => {
  const previousState = useEditorStore.getState();
  const fixture = require('../../backend/tests/fixtures/robot-cut-continuity.json');
  try {
    useEditorStore.getState().loadUploadedModel({ ...uploadedObj(fixture.faces), parts: fixture.parts });
    useEditorStore.getState().unfoldModel();
    for (let step = 0; step < 3; step++) {
      const before = JSON.parse(JSON.stringify(useEditorStore.getState().getProjectData()));
      useEditorStore.getState().reunfoldModel();
      const state = useEditorStore.getState();
      const byId = new Map(state.faces.map((face) => [face.id, face]));
      for (const island of before.islands) {
        assert.equal(new Set(island.faceIds.map((id) => byId.get(id).islandId)).size, 1);
      }
      for (const face of before.faces) {
        face.edgeTypes.forEach((kind, corner) => {
          if (kind !== 'cut') assert.notEqual(byId.get(face.id).edgeTypes[corner], 'cut');
        });
      }
      assert.doesNotMatch(state.currentStrategyLabel, /未找到/);
      const saved = JSON.parse(JSON.stringify(state.getProjectData()));
      state.loadProjectData(saved);
      assert.deepEqual(useEditorStore.getState().faces, saved.faces);
      assert.deepEqual(useEditorStore.getState().islands, saved.islands);
    }
  } finally {
    useEditorStore.setState(previousState, true);
  }
});

test('clearing manual seams preserves the recognition manifest', () => {
  const previous = useEditorStore.getState();
  try {
    useEditorStore.getState().loadUploadedModel(uploadedObj());
    const manifest = useEditorStore.getState().objManufacturing;
    useEditorStore.setState({ customSeamKeys: [spatialEdgeKey(points[1], points[4])], activeStep: 2 });
    useEditorStore.getState().clearCustomSeams();
    assert.equal(useEditorStore.getState().objManufacturing, manifest);
    assert.deepEqual(useEditorStore.getState().customSeamKeys, []);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

for (const status of [200, 500]) {
  test(`disk saves release unused response bodies and finish saving (status=${status})`, async () => {
    const previous = useEditorStore.getState();
    const originalFetch = global.fetch;
    const manifest = manufacturing();
    let cancelled = 0;
    let requested = 0;
    global.fetch = async (url, options) => {
      assert.equal(url, '/api/workspace/response-release-test');
      assert.equal(options.method, 'PUT');
      assert.deepEqual(JSON.parse(options.body).objManufacturing, manifest);
      requested++;
      return new Response(new ReadableStream({ cancel() { cancelled++; } }), { status });
    };
    try {
      useEditorStore.setState({ currentProjectId: 'response-release-test', objManufacturing: manifest, isDiskSaving: false, isDiskSynced: false });
      for (let i = 1; i <= 8; i++) {
        assert.equal(await useEditorStore.getState().saveCurrentProjectToDisk(), status === 200);
        assert.equal(cancelled, i);
        assert.equal(useEditorStore.getState().isDiskSaving, false);
        assert.equal(useEditorStore.getState().isDiskSynced, status === 200);
      }
      assert.equal(requested, 8);
    } finally {
      global.fetch = originalFetch;
      useEditorStore.setState(previous, true);
    }
  });
}

test('backend failure is not silently downgraded to local triangle parsing', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: false, json: async () => ({ error: 'invalid OBJ index on line 9' }) });
  try {
    await assert.rejects(parseUploadedFile(new File(['f 1 2 999'], 'invalid.obj')), /invalid OBJ index on line 9/);
  } finally {
    global.fetch = originalFetch;
  }
});
