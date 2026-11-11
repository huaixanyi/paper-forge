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

const { recomputeModelUnfold, convertSegaResponseToModel } = require('./modelLoader.ts');
const { canProjectObjPatch, polygonsOverlap2D, spatialEdgeKey, topologyEdgeKey, OBJ_MM_PER_WORLD_UNIT, OBJ_CANVAS_PX_PER_MM } = require('./objPatches.ts');
const { triangulatePolygon3D } = require('./meshTriangulation.ts');
const parts = [{ id: 'shell', name: 'Shell', color: '#888888', faceCount: 0, visible: true }];
const distance = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));
const mesh = (points, loops, kind = 'curved') => loops.map((indices, i) => ({
  id: i + 1, objSourceFaceId: i, patchId: 7, patchKind: kind, patchToleranceMm: 0.1,
  partId: 'shell', islandId: 1, vertexIndices: indices, vertices: indices.map((id) => [...points[id]]),
  uv2D: indices.map(() => [0, 0]), normal: [0, 0, 0], color: '#888888',
  texUV: indices.map((_, corner) => [corner / indices.length, i / loops.length]), materialName: 'shell-material',
  objMetadata: { object_id: 0, object_name: 'shell', groups: ['surface'], smoothing_group: 'off' },
}));
function cylinder() {
  const count = 12;
  const points = Array.from({ length: count * 2 }, (_, i) => [0.2 * Math.cos(2 * Math.PI * (i % count) / count), 0.2 * Math.sin(2 * Math.PI * (i % count) / count), i < count ? 0 : 0.3]);
  const loops = [];
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    loops.push([i, j, j + count], [i, j + count, i + count]);
  }
  return mesh(points, loops);
}
function cone() {
  const count = 12;
  const points = Array.from({ length: count }, (_, i) => [0.2 * Math.cos(2 * Math.PI * i / count), 0.2 * Math.sin(2 * Math.PI * i / count), 0]);
  points.push([0, 0, 0.3]);
  return mesh(points, Array.from({ length: count }, (_, i) => [i, (i + 1) % count, count]));
}
function sphere() {
  return mesh([[0.2, 0, 0], [0, 0.2, 0], [-0.2, 0, 0], [0, -0.2, 0], [0, 0, 0.2], [0, 0, -0.2]],
    [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4], [1, 0, 5], [2, 1, 5], [3, 2, 5], [0, 3, 5]]);
}
function intersectionArea(a, b) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const area = (polygon) => polygon.reduce((sum, p, i) => sum + p[0] * polygon[(i + 1) % polygon.length][1] - p[1] * polygon[(i + 1) % polygon.length][0], 0) / 2;
  let polygon = a;
  const sign = Math.sign(area(b));
  for (let i = 0; i < b.length && polygon.length; i++) {
    const clipped = [];
    for (let j = 0; j < polygon.length; j++) {
      const point = polygon[j], previous = polygon[(j + polygon.length - 1) % polygon.length];
      const now = sign * orient(b[i], b[(i + 1) % b.length], point);
      const before = sign * orient(b[i], b[(i + 1) % b.length], previous);
      if ((now >= 0) !== (before >= 0)) {
        const fraction = before / (before - now);
        clipped.push(previous.map((n, axis) => n + fraction * (point[axis] - n)));
      }
      if (now >= 0) clipped.push(point);
    }
    polygon = clipped;
  }
  return polygon.length ? Math.abs(area(polygon)) : 0;
}
function validateGeometry(input, result) {
  assert.equal(result.faces.length, input.length);
  assert.deepEqual(result.islands.flatMap((island) => island.faceIds).sort((a, b) => a - b), input.map((face) => face.id).sort((a, b) => a - b));
  const scale = OBJ_MM_PER_WORLD_UNIT * OBJ_CANVAS_PX_PER_MM;
  for (const face of result.faces) {
    const source = input.find((item) => item.id === face.id);
    for (const key of ['vertices', 'vertexIndices', 'objSourceFaceId', 'texUV', 'materialName', 'objMetadata']) assert.deepEqual(face[key], source[key]);
    assert(result.islands.find((island) => island.id === face.islandId).faceIds.includes(face.id));
    for (let i = 0; i < face.vertices.length; i++) {
      const next = (i + 1) % face.vertices.length;
      assert(Math.abs(distance(face.vertices[i], face.vertices[next]) * scale - distance(face.uv2D[i], face.uv2D[next])) < 0.015, `edge length changed on face ${face.id}`);
      assert.equal(face.unfoldCutReasons[i] !== null, face.edgeTypes[i] === 'cut');
    }
  }
  for (const island of result.islands) {
    const members = result.faces.filter((face) => face.islandId === island.id);
    for (let i = 0; i < members.length; i++) {
      for (let j = 0; j < i; j++) {
        const triangles = (face) => triangulatePolygon3D(face.uv2D.map(([x, y]) => [x, y, 0])).map((indices) => indices.map((k) => face.uv2D[k]));
        for (const a of triangles(members[i])) for (const b of triangles(members[j])) {
          const perimeter = (poly) => poly.reduce((sum, point, k) => sum + distance(point, poly[(k + 1) % poly.length]), 0);
          // Canvas serialization rounds each coordinate to 0.01 px.
          assert(intersectionArea(a, b) <= 0.008 * (perimeter(a) + perimeter(b)), `overlap: ${members[i].id}/${members[j].id}`);
        }
      }
    }
  }
}
for (const [name, build] of [['cylinder', cylinder], ['cone', cone], ['sphere', sphere]]) {
  for (const variant of [0, 1, 2, 3]) {
    test(`${name} variant ${variant} preserves curved candidates and edge lengths with explicit openings`, () => {
      const input = build();
      const before = JSON.stringify(input);
      assert.equal(canProjectObjPatch(input), false);
      const result = recomputeModelUnfold(input, parts, variant, new Set());
      validateGeometry(input, result);
      assert.equal(new Set(result.faces.map((face) => face.patchId)).size, 1);
      assert(result.faces.every((face) => face.patchKind === 'curved' && face.foldLineHidden.every((hidden) => !hidden)));
      assert(result.faces.some((face) => face.unfoldCutReasons.some((reason) => ['cycle_opening', 'overlap', 'bottleneck_split'].includes(reason))));
      assert.equal(JSON.stringify(input), before);
    });
  }
}

test('curved manual seams remain cut with reasons and matching edge labels', () => {
  const input = cylinder();
  const seam = spatialEdgeKey(input[0].vertices[0], input[0].vertices[2]);
  const result = recomputeModelUnfold(input, parts, 0, new Set([seam]));
  const uses = result.faces.flatMap((face) => face.vertices.flatMap((point, corner) => spatialEdgeKey(point, face.vertices[(corner + 1) % face.vertices.length]) === seam ? [{ face, corner }] : []));
  assert.equal(uses.length, 2);
  for (const { face, corner } of uses) {
    assert.equal(face.edgeTypes[corner], 'cut');
    assert.equal(face.unfoldCutReasons[corner], 'manual_seam');
    assert.equal(face.foldLineHidden[corner], false);
  }
  assert.equal(uses[0].face.edgeLabels[uses[0].corner], uses[1].face.edgeLabels[uses[1].corner]);
  validateGeometry(input, result);
});

test('planar annulus retains its hole and closes legal cycles across nominal patch boundaries', () => {
  const points = [[-0.2, -0.2, 0], [0.2, -0.2, 0], [0.2, 0.2, 0], [-0.2, 0.2, 0], [-0.1, -0.1, 0], [0.1, -0.1, 0], [0.1, 0.1, 0], [-0.1, 0.1, 0]];
  const input = mesh(points, [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]], 'planar');
  input.forEach((face, i) => { face.patchId = i + 1; });
  const result = recomputeModelUnfold(input, parts, 0, new Set());
  assert.equal(result.islands.length, 1);
  assert.equal(result.islands[0].flaps.length, 0);
  const edges = new Map();
  for (const face of result.faces) face.vertices.forEach((_, corner) => {
    const key = topologyEdgeKey(face, corner);
    if (!edges.has(key)) edges.set(key, []);
    edges.get(key).push({ face, corner });
  });
  assert.equal([...edges.values()].filter((uses) => uses.length === 1).length, 8);
  for (const uses of edges.values()) for (const { face, corner } of uses) assert.equal(face.edgeTypes[corner] === 'cut', uses.length === 1);
  validateGeometry(input, result);
});

for (const barrier of ['object', 'winding', 'nonmanifold', 'unwelded']) {
  test(`${barrier} topology barrier is never joined by candidate priority`, () => {
    const input = mesh([[0, 0, 0], [0.2, 0, 0], [0.2, 0.2, 0], [0, 0.2, 0]], [[0, 1, 2], [0, 2, 3]], 'planar');
    if (barrier === 'object') input[1].objMetadata.object_id = 1;
    if (barrier === 'winding') { input[1].vertexIndices.reverse(); input[1].vertices.reverse(); }
    if (barrier === 'nonmanifold') input.push({ ...structuredClone(input[1]), id: 3, objSourceFaceId: 2 });
    if (barrier === 'unwelded') input[1].vertexIndices = [4, 5, 6];
    assert.equal(canProjectObjPatch(input), false);
    const result = recomputeModelUnfold(input, parts, 0, new Set());
    assert.equal(result.islands.length, input.length);
    assert(result.faces.every((face) => face.edgeTypes.every((kind) => kind === 'cut')));
  });
}

test('declared planar cylinder is reclassified rather than shrunk or fragmented into single-face candidates', () => {
  const input = cylinder().map((face) => ({ ...face, patchKind: 'planar' }));
  assert.equal(canProjectObjPatch(input), false);
  const result = recomputeModelUnfold(input, parts, 0, new Set());
  validateGeometry(input, result);
  assert.equal(new Set(result.faces.map((face) => face.patchId)).size, 1);
  assert(result.faces.every((face) => face.patchKind === 'curved'));
});

for (const spanMm of [100, 250, 600]) {
  test(`OBJ ${spanMm} mm import and re-unfold use the same physical scale`, () => {
    const patch = { id: 7, kind: 'curved', face_ids: [0, 1] };
    const model = convertSegaResponseToModel({
      vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], faces: [[0, 1, 2], [0, 2, 3]],
      report: { regions: [{ id: 0, source_face_ids: [0, 1] }] }, obj_patches: [patch], obj_face_sources: [0, 1],
      obj_face_metadata: [0, 1].map(() => ({ object_id: 0, object_name: 'plane', groups: [], smoothing_group: 'off' })),
      obj_patch_report: { source_face_count: 2, working_face_count: 2, patch_count: 1, model_span_mm: spanMm, planar_tolerance_mm: 0.1, warnings: [] },
      obj_manufacturing: { schema_version: 1, status: 'experimental_pending_network_review', patches: [patch] },
    });
    assert.deepEqual(model.dimensionsMm, { x: spanMm, y: spanMm, z: 0 });
    assert(Math.abs(distance(model.faces[0].vertices[0], model.faces[0].vertices[1]) * OBJ_MM_PER_WORLD_UNIT - spanMm) < 1e-9);
    validateGeometry(model.faces, recomputeModelUnfold(model.faces, model.parts, 0, new Set()));
  });
}

const robotTeeth = require('../../backend/tests/fixtures/robot-teeth.json');
const loaderPath = path.join(__dirname, 'modelLoader.ts');
const unroundedLoader = new Module(loaderPath, module);
unroundedLoader.filename = loaderPath;
unroundedLoader.paths = Module._nodeModulePaths(__dirname);
const loaderSource = fs.readFileSync(loaderPath, 'utf8');
const unroundedSource = loaderSource
  .replace('Math.round(((x - allMinX) * unitScale + pad) * 100) / 100', '(x - allMinX) * unitScale + pad')
  .replace('Math.round(((allMaxY - y) * unitScale + pad) * 100) / 100', '(allMaxY - y) * unitScale + pad');
assert.notEqual(unroundedSource, loaderSource);
unroundedLoader._compile(ts.transpileModule(unroundedSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText, loaderPath);

function robotInput(scale = 1) {
  return robotTeeth.faces.map((face) => ({
    ...structuredClone(face), islandId: 0,
    vertices: face.vertices.map((point) => point.map((n) => n * scale)),
    uv2D: face.vertices.map(() => [0, 0]),
  }));
}
function assertVerifiedPatchInteriors(input, result, variant, seams = new Set()) {
  const groups = new Map();
  for (const face of input) {
    const key = `${face.partId}:${face.patchId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(face);
  }
  const byId = new Map(result.faces.map((face) => [face.id, face]));
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    const isolated = recomputeModelUnfold(members, robotTeeth.parts, variant, seams);
    for (const island of isolated.islands) {
      assert.equal(new Set(island.faceIds.map((id) => byId.get(id).islandId)).size, 1, `split verified interior ${key}`);
    }
    const ids = new Set(members.map((face) => face.id));
    const edges = new Map();
    for (const member of members) for (let k = 0; k < member.vertices.length; k++) {
      const edge = topologyEdgeKey(member, k);
      if (!edges.has(edge)) edges.set(edge, []);
      edges.get(edge).push({ face: byId.get(member.id), corner: k });
    }
    for (const uses of edges.values()) if (uses.length === 2 && uses.every(({ face }) => ids.has(face.id))) {
      assert(uses.every(({ face, corner }) => face.unfoldCutReasons[corner] !== 'bottleneck_split'), `arbitrary internal split ${key}`);
    }
  }
}
function assertAttachmentCutReasons(result, excluded = new Set()) {
  const byId = new Map(result.faces.map((face) => [face.id, face]));
  for (const attachment of robotTeeth.attachments) {
    if (excluded.has(attachment.key)) continue;
    const face = byId.get(attachment.id);
    const corner = face.vertexIndices.findIndex((_, k) => topologyEdgeKey(face, k) === attachment.key);
    const host = result.faces.find((other) => other.id !== face.id && other.vertexIndices.some((_, k) => topologyEdgeKey(other, k) === attachment.key));
    if (face.edgeTypes[corner] !== 'cut') assert.equal(face.islandId, host.islandId);
    else if (face.unfoldCutReasons[corner] === 'geometry_mismatch') {
      assert([face, host].some((member) => {
        const tolerance = 1e-8 * Math.max(1, ...member.vertices.map((point, k) => distance(point, member.vertices[(k + 1) % member.vertices.length])));
        return member.vertices.some((point) => Math.abs(point.reduce((sum, n, axis) => sum + (n - member.vertices[0][axis]) * member.normal[axis], 0)) > tolerance);
      }), `geometry rejection lacks a nonplanar source: ${attachment.key}`);
    } else assert.equal(face.unfoldCutReasons[corner], 'overlap');
  }
}
function assertNoUnroundedOverlap(result) {
  for (const island of result.islands) {
    const polygons = island.faceIds.map((id) => {
      const face = result.faces.find((f) => f.id === id);
      return { id, triangles: triangulatePolygon3D(face.uv2D.map(([x, y]) => [x, y, 0])).map((indices) => indices.map((k) => face.uv2D[k])) };
    });
    for (let i = 0; i < polygons.length; i++) for (let j = 0; j < i; j++) {
      for (const a of polygons[i].triangles) for (const b of polygons[j].triangles) {
        assert(intersectionArea(a, b) < 1e-7, `unrounded overlap: ${polygons[i].id}/${polygons[j].id}`);
      }
    }
  }
}
test('an independently unfoldable curved candidate is not split to accommodate adjacent candidates', () => {
  const input = robotInput(250 / 400);
  const groups = new Map();
  for (const face of input) {
    const key = `${face.partId}:${face.patchId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(face);
  }
  const result = recomputeModelUnfold(input, robotTeeth.parts, 0, new Set());
  for (const [key, candidate] of groups) {
    if (candidate.length < 2 || recomputeModelUnfold(candidate, robotTeeth.parts, 0, new Set()).islands.length !== 1) continue;
    assert.equal(new Set(result.faces.filter((face) => candidate.some((member) => member.id === face.id)).map((face) => face.islandId)).size, 1, `split verified candidate ${key}`);
  }
});

for (const scale of [1, 250 / 400]) for (const variant of [0, 1, 2, 3]) {
  test(`robot verified candidates stay intact without overlap, variant ${variant}, scale ${scale}`, () => {
    const input = robotInput(scale);
    const before = JSON.stringify(input);
    const result = recomputeModelUnfold(input, robotTeeth.parts, variant, new Set());
    assertVerifiedPatchInteriors(input, result, variant);
    assertAttachmentCutReasons(result);
    validateGeometry(input, result);
    const unrounded = unroundedLoader.exports.recomputeModelUnfold(input, robotTeeth.parts, variant, new Set());
    assert.deepEqual(unrounded.islands.map((island) => island.faceIds), result.islands.map((island) => island.faceIds));
    assertNoUnroundedOverlap(unrounded);
    assert.equal(JSON.stringify(input), before);
  });
}
const cutContinuity = require('../../backend/tests/fixtures/robot-cut-continuity.json');
for (const baseline of cutContinuity.baseline) {
  test(`alternative layouts only coarsen complete islands without transferring cuts, variant ${baseline.variant}`, () => {
    const input = structuredClone(cutContinuity.faces);
    const before = JSON.stringify(input);
    const result = recomputeModelUnfold(input, cutContinuity.parts, baseline.variant, new Set());
    const byId = new Map(result.faces.map((face) => [face.id, face]));
    for (const ids of baseline.islands) {
      assert.equal(new Set(ids.map((id) => byId.get(id).islandId)).size, 1, `split existing island ${ids}`);
    }
    for (const { id, corners } of baseline.retainedEdges) {
      for (const corner of corners) assert.notEqual(byId.get(id).edgeTypes[corner], 'cut', `transferred cut ${id}:${corner}`);
    }
    const previousSingles = new Set(baseline.islands.filter((ids) => ids.length === 1).flat());
    for (const island of result.islands.filter((item) => item.faceIds.length === 1)) {
      assert(previousSingles.has(island.faceIds[0]), `new singleton ${island.faceIds[0]}`);
    }
    if (baseline.variant === 0) {
      assert.equal(result.islands.length, baseline.islands.length - 4);
      for (const id of cutContinuity.joined_face_ids) {
        assert(result.islands.find((island) => island.id === byId.get(id).islandId).faceIds.length > 1);
      }
    }
    validateGeometry(input, result);
    const raw = unroundedLoader.exports.recomputeModelUnfold(input, cutContinuity.parts, baseline.variant, new Set());
    assert.deepEqual(raw.islands.map((island) => island.faceIds), result.islands.map((island) => island.faceIds));
    assertNoUnroundedOverlap(raw);
    assert.equal(JSON.stringify(input), before);
  });
}

test('switching strategies preserves the displayed islands and every retained edge through JSON roundtrips', () => {
  let previous = recomputeModelUnfold(cutContinuity.faces, cutContinuity.parts, 0, new Set());
  for (const variant of [1, 2, 3, 0, 1]) {
    previous = JSON.parse(JSON.stringify(previous));
    const before = JSON.stringify(previous);
    const result = recomputeModelUnfold(previous.faces, cutContinuity.parts, variant, new Set(), previous.islands);
    assert.doesNotMatch(result.strategyLabel, /未找到/);
    const byId = new Map(result.faces.map((face) => [face.id, face]));
    for (const island of previous.islands) {
      assert.equal(new Set(island.faceIds.map((id) => byId.get(id).islandId)).size, 1, `strategy ${variant} split ${island.faceIds}`);
    }
    for (const face of previous.faces) {
      face.edgeTypes.forEach((kind, corner) => {
        if (kind !== 'cut') assert.notEqual(byId.get(face.id).edgeTypes[corner], 'cut', `strategy ${variant} cut ${face.id}:${corner}`);
      });
    }
    const oldSingles = new Set(previous.islands.filter((island) => island.faceIds.length === 1).map((island) => island.faceIds[0]));
    assert(result.islands.filter((island) => island.faceIds.length === 1).every((island) => oldSingles.has(island.faceIds[0])));
    const raw = unroundedLoader.exports.recomputeModelUnfold(previous.faces, cutContinuity.parts, variant, new Set(), previous.islands);
    assert.deepEqual(raw.islands.map((island) => island.faceIds), result.islands.map((island) => island.faceIds));
    assertNoUnroundedOverlap(raw);
    validateGeometry(previous.faces, result);
    assert.equal(JSON.stringify(previous), before);
    previous = result;
  }
});

test('whole-island coarsening never overrides a manual seam on a feasible joint', () => {
  const input = structuredClone(cutContinuity.faces);
  const face = input.find((item) => item.id === 845);
  const corner = face.vertexIndices.findIndex((_, k) => input.some((other) => other.id !== face.id &&
    other.vertexIndices.some((_, j) => topologyEdgeKey(other, j) === topologyEdgeKey(face, k))));
  assert(corner >= 0);
  const seam = spatialEdgeKey(face.vertices[corner], face.vertices[(corner + 1) % face.vertices.length]);
  const result = recomputeModelUnfold(input, cutContinuity.parts, 0, new Set([seam]));
  const updated = result.faces.find((item) => item.id === face.id);
  assert.equal(updated.edgeTypes[corner], 'cut');
  assert.equal(updated.unfoldCutReasons[corner], 'manual_seam');
  assert.equal(result.islands.find((island) => island.id === updated.islandId).faceIds.length, 1);
  validateGeometry(input, result);
  assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, cutContinuity.parts, 0, new Set([seam])));
  const next = recomputeModelUnfold(result.faces, cutContinuity.parts, 1, new Set([seam]), result.islands);
  assert.doesNotMatch(next.strategyLabel, /未找到/);
  const preserved = next.faces.find((item) => item.id === face.id);
  assert.equal(preserved.edgeTypes[corner], 'cut');
  assert.equal(preserved.unfoldCutReasons[corner], 'manual_seam');
  assert.equal(next.islands.find((island) => island.id === preserved.islandId).faceIds.length, 1);
  assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(result.faces, cutContinuity.parts, 1, new Set([seam]), result.islands));
});

const curvedRegion = require('../../backend/tests/fixtures/robot-curved-region.json');
for (const variant of [0, 1, 2, 3]) {
  test(`a connected curved region is not split solely by global edge ordering, variant ${variant}`, () => {
    const input = structuredClone(curvedRegion.faces).map((face) => ({
      ...face, patchId: 7, patchKind: 'curved', islandId: 0, normal: [0, 0, 0],
      uv2D: face.vertices.map(() => [0, 0]),
    }));
    assert.equal(input.length, 23);
    const before = JSON.stringify(input);
    const result = recomputeModelUnfold(input, curvedRegion.parts, variant, new Set());
    assert.equal(result.islands.length, 1);
    validateGeometry(input, result);
    assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, curvedRegion.parts, variant, new Set()));
    assert.equal(JSON.stringify(input), before);
  });
  test(`matching face IDs from different geometry cannot bypass collision checks, variant ${variant}`, () => {
    const ids = new Set(curvedRegion.faces.map((face) => face.id));
    const input = robotInput(250 / 400).filter((face) => ids.has(face.id))
      .map((face) => ({ ...face, patchId: 7, patchKind: 'curved' }));
    assert.equal(input.length, curvedRegion.faces.length);
    assert.notDeepEqual(input.map((face) => face.vertices), curvedRegion.faces.map((face) => face.vertices));
    const before = JSON.stringify(input);
    validateGeometry(input, recomputeModelUnfold(input, robotTeeth.parts, variant, new Set()));
    assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, robotTeeth.parts, variant, new Set()));
    assert.equal(JSON.stringify(input), before);
  });
}

test('robot candidate protection never overrides an explicit manual seam', () => {
  const input = robotInput();
  const attachment = robotTeeth.attachments[0];
  const tooth = input.find((face) => face.id === attachment.id);
  const corner = tooth.vertexIndices.findIndex((_, k) => topologyEdgeKey(tooth, k) === attachment.key);
  const seam = spatialEdgeKey(tooth.vertices[corner], tooth.vertices[(corner + 1) % tooth.vertices.length]);
  const result = recomputeModelUnfold(input, robotTeeth.parts, 0, new Set([seam]));
  assertVerifiedPatchInteriors(input, result, 0, new Set([seam]));
  assertAttachmentCutReasons(result, new Set([attachment.key]));
  const uses = result.faces.flatMap((face) => face.vertexIndices.flatMap((_, k) => topologyEdgeKey(face, k) === attachment.key ? [{ face, corner: k }] : []));
  assert.equal(uses.length, 2);
  for (const { face, corner } of uses) {
    assert.equal(face.edgeTypes[corner], 'cut');
    assert.equal(face.unfoldCutReasons[corner], 'manual_seam');
  }
  validateGeometry(input, result);
});

for (const slant of [5e-7, 5e-11]) test(`OBJ collision checks retain narrow positive overlaps at slant ${slant}`, () => {
  const input = mesh([[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [0, 1, 0],
    [1, 1, 1], [0, 1, 1], [2 - slant, 1, 1], [1 - slant, 1, 1]],
    [[0, 1, 2, 3, 4], [4, 3, 5, 6], [3, 2, 7, 8]]);
  input.forEach((face, i) => { face.patchId = i + 1; });
  const result = recomputeModelUnfold(input, parts, 0, new Set());
  assert.equal(result.islands.length, 2);
  assert(result.faces.some((face) => face.unfoldCutReasons.includes('overlap')));
  assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, parts, 0, new Set()));
  validateGeometry(input, result);
});

test('candidate merging rejects a leaf that unfolds through a concave host', () => {
  const input = mesh([[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 3, 0], [0, 3, 0], [1, 0, 2], [1, 2, 2]],
    [[0, 1, 2, 3, 4, 5], [4, 3, 6, 7]]);
  input.forEach((face, i) => { face.patchId = i + 1; });
  const result = recomputeModelUnfold(input, parts, 0, new Set());
  assert.equal(result.islands.length, 2);
  for (const face of result.faces) {
    const corner = face.vertexIndices.findIndex((_, k) => topologyEdgeKey(face, k) === 'v3|v4');
    assert.equal(face.edgeTypes[corner], 'cut');
    assert.equal(face.unfoldCutReasons[corner], 'overlap');
  }
  validateGeometry(input, result);
});

for (const variant of [0, 1, 2, 3]) {
  test(`nonplanar source polygons cannot seed a validated hinge, variant ${variant}`, () => {
    const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0.3], [0, 1, 0], [2, 0.5, 0.15]];
    const input = mesh(points, [[0, 1, 2, 3], [2, 1, 4]]);
    const before = JSON.stringify(input);
    const result = recomputeModelUnfold(input, parts, variant, new Set());
    assert.equal(result.islands.length, 2);
    for (const face of result.faces) {
      const corner = face.vertexIndices.findIndex((_, k) => topologyEdgeKey(face, k) === 'v1|v2');
      assert.equal(face.edgeTypes[corner], 'cut');
      assert.equal(face.unfoldCutReasons[corner], 'geometry_mismatch');
      assert.deepEqual(face.vertices, input.find((source) => source.id === face.id).vertices);
    }
    for (const depth of [0, 1e-4]) {
      const bounded = mesh(points.map(([x, y, z]) => [x, y, z * depth]), [[0, 1, 2, 3], [2, 1, 4]]);
      const flat = recomputeModelUnfold(bounded, parts, variant, new Set());
      assert.equal(flat.islands.length, 1);
      validateGeometry(bounded, flat);
    }
    assert.equal(JSON.stringify(input), before);
  });
}

test('a curved developable vertex keeps a geometrically closed fold cycle', () => {
  const input = mesh([[0, 0, 0], [-1, 0, 0], [0, 1, 0], [1, 0, 0], [0, -0.5, Math.sqrt(3) / 2]],
    [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]]);
  const result = recomputeModelUnfold(input, parts, 0, new Set());
  assert.equal(result.islands.length, 1);
  for (const face of result.faces) for (let k = 0; k < face.vertices.length; k++) {
    if (face.vertexIndices[k] === 0 || face.vertexIndices[(k + 1) % face.vertices.length] === 0) {
      assert.notEqual(face.edgeTypes[k], 'cut');
      assert.equal(face.unfoldCutReasons[k], null);
    }
  }
  validateGeometry(input, result);
  assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, parts, 0, new Set()));
});

for (const variant of [0, 1, 2, 3]) {
  test(`validated curved interiors survive narrow-neck compaction, variant ${variant}`, () => {
    const input = mesh([
      [-3, -1, 0.1], [-1, -1, 0.1], [-1, -0.02, 0.1], [-1, 0.02, 0.1], [-1, 1, 0.1], [-3, 1, 0.1],
      [1, -0.02, 0], [1, 0.02, 0], [1, -1, 0], [3, -1, 0], [3, 1, 0], [1, 1, 0],
    ], [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5], [3, 2, 6, 7], [9, 10, 11], [9, 11, 7], [9, 7, 6], [9, 6, 8]]);
    const before = JSON.stringify(input);
    const result = recomputeModelUnfold(input, parts, variant, new Set());
    assert.equal(result.islands.length, 1);
    assert(result.faces.every((face) => !face.unfoldCutReasons.includes('bottleneck_split')));
    validateGeometry(input, result);
    assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, parts, variant, new Set()));
    assert.equal(JSON.stringify(input), before);
  });
}

test('non-OBJ bottleneck splitting preserves the original island naming rule', () => {
  const input = structuredClone(cutContinuity.faces);
  for (const face of input) {
    for (const key of ['objSourceFaceId', 'patchId', 'patchKind', 'patchToleranceMm', 'objMetadata']) delete face[key];
  }
  const before = JSON.stringify(input);
  const result = recomputeModelUnfold(input, cutContinuity.parts, 0, new Set());
  assert.equal(result.islands.length, 5);
  assert(result.islands.every((island) => island.name === cutContinuity.parts.find((part) => part.id === island.partId).name));
  assert.deepEqual(result.islands.flatMap((island) => island.faceIds).sort((a, b) => a - b), input.map((face) => face.id).sort((a, b) => a - b));
  assert.equal(JSON.stringify(input), before);
});

test('concave positive-area overlap is detected while shared edges and the notch stay empty', () => {
  const concave = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
  assert(polygonsOverlap2D(concave, [[0.2, 2], [0.8, 2], [0.5, 2.8]], 1e-12));
  assert(!polygonsOverlap2D(concave, [[1.2, 1.2], [2.8, 1.2], [2, 2.8]], 1e-12));
  assert(!polygonsOverlap2D([[0, 0], [1, 0], [0, 1]], [[1, 0], [1, 1], [0, 1]], 1e-12));
});

const regionFixture = require('../../backend/tests/fixtures/robot-region-absorption.json');
const { absorbObjRegions, buildObjRegionSeed, findObjLocalRegions, repairObjLocalRegions, restoreObjRegionCertificate } = require('./objManufacturingRegions.ts');
const { solveObjRegionEmbedding } = require('./objRegionEmbedding.ts');
function assertContinuity(previous, result) {
  assert.doesNotMatch(result.strategyLabel, /未找到/);
  const byId = new Map(result.faces.map((face) => [face.id, face]));
  for (const island of previous.islands) assert.equal(new Set(island.faceIds.map((id) => byId.get(id).islandId)).size, 1);
  for (const face of previous.faces) face.edgeTypes.forEach((kind, corner) => {
    if (kind !== 'cut') assert.notEqual(byId.get(face.id).edgeTypes[corner], 'cut', `${face.id}:${corner}`);
  });
  const oldSingles = new Set(previous.islands.filter((i) => i.faceIds.length === 1).flatMap((i) => i.faceIds));
  assert(result.islands.filter((i) => i.faceIds.length === 1).every((i) => oldSingles.has(i.faceIds[0])));
}
function assertRegionCertificates(input, result) {
  const source = new Map(input.map((face) => [face.id, face]));
  for (const island of result.islands) {
    const certificate = island.objRegion;
    if (!certificate) continue;
    assert.deepEqual(certificate.polygons.map((p) => p.faceId).sort((a, b) => a - b), [...island.faceIds].sort((a, b) => a - b));
    const points = new Map(certificate.polygons.map((p) => [p.faceId, p.points]));
    const uses = new Map();
    let worst = 0;
    for (const id of island.faceIds) {
      const face = source.get(id), uv = points.get(id);
      for (let a = 0; a < uv.length; a++) {
        for (let b = 0; b < a; b++) {
          const length = distance(face.vertices[a], face.vertices[b]) * OBJ_MM_PER_WORLD_UNIT;
          const error = Math.abs(length - distance(uv[a], uv[b]));
          worst = Math.max(worst, error);
          const numerical = Math.max(1e-8 * Math.max(1, ...face.vertices.map((p, k) => distance(p, face.vertices[(k + 1) % uv.length]))) * OBJ_MM_PER_WORLD_UNIT, 0.005 / OBJ_CANVAS_PX_PER_MM);
          assert(error <= (certificate.mode === 'bounded' ? certificate.toleranceMm : numerical));
          if (certificate.mode === 'bounded') assert(error <= length * 0.001);
        }
        const key = topologyEdgeKey(face, a);
        if (!uses.has(key)) uses.set(key, []);
        uses.get(key).push({ id, corner: a });
      }
    }
    assert(Math.abs(worst - certificate.maxPairErrorMm) < 1e-10);
    for (const key of certificate.retainedEdges) {
      const edge = uses.get(key);
      assert.equal(edge.length, 2);
      const [a, b] = edge, ap = points.get(a.id), bp = points.get(b.id);
      assert.deepEqual(ap[a.corner], bp[(b.corner + 1) % bp.length]);
      assert.deepEqual(ap[(a.corner + 1) % ap.length], bp[b.corner]);
    }
    const polygons = certificate.polygons.map(({ faceId, points: uv }) => ({
      id: faceId, triangles: triangulatePolygon3D(uv.map(([x, y]) => [x, y, 0])).map((tri) => tri.map((k) => uv[k])),
    }));
    for (let a = 0; a < polygons.length; a++) for (let b = 0; b < a; b++) {
      for (const ta of polygons[a].triangles) for (const tb of polygons[b].triangles) assert(intersectionArea(ta, tb) < 1e-10, `raw region overlap ${polygons[a].id}/${polygons[b].id}`);
    }
  }
}
function regionInput(baseline) {
  const retained = new Map(baseline.retained.map((face) => [face.id, face.edgeTypes]));
  return { faces: structuredClone(regionFixture.faces).map((face) => ({ ...face, edgeTypes: [...retained.get(face.id)] })), islands: structuredClone(baseline.islands) };
}
for (const name of ['screenshot', 'current']) {
  test(`complete manufacturing regions absorb all nineteen targets without transferring cuts: ${name}`, () => {
    let previous = regionInput(regionFixture.baselines[name]);
    const identity = previous.faces.map((face) => [face.id, face.vertices, face.vertexIndices, face.patchId, face.objMetadata, face.texUV]);
    for (const variant of [0, 1, 2, 3, 0]) {
      previous = JSON.parse(JSON.stringify(previous));
      const before = JSON.stringify(previous);
      const result = recomputeModelUnfold(previous.faces, regionFixture.parts, variant, new Set(), previous.islands, 0.005);
      assertContinuity(previous, result);
      assert.equal(result.islands.length, 3);
      for (const target of regionFixture.targets) assert.equal(result.islands.find((island) => island.faceIds.includes(target)).faceIds.length, 30);
      assertRegionCertificates(previous.faces, result);
      assert.deepEqual(result.faces.map((face) => [face.id, face.vertices, face.vertexIndices, face.patchId, face.objMetadata, face.texUV]), identity);
      if (variant !== 0) assert.equal(result.objRegionReport.restoredCertificates, 3);
      assert.equal(JSON.stringify(previous), before);
      previous = result;
    }
  });
}
test('uniform dimension edits revalidate bounded certificates without relaxing physical tolerances', () => {
  const { useEditorStore } = require('../store/useEditorStore.ts');
  const previous = useEditorStore.getState();
  try {
    const input = regionInput(regionFixture.baselines.screenshot);
    const unfolded = recomputeModelUnfold(input.faces, regionFixture.parts, 0, new Set(), input.islands, 0.005);
    assert.equal(unfolded.islands.length, 3);
    useEditorStore.setState({ hasModel: true, isUnfolded: true, faces: unfolded.faces, islands: unfolded.islands,
      parts: regionFixture.parts, objRegionReport: unfolded.objRegionReport, objRegionToleranceMm: 0.005,
      modelStats: { originalFaces: input.faces.length, vertices: 100, dimensionsMm: { x: 100, y: 100, z: 100 } },
      customSeamKeys: [], customSeamSegments: [], partSeamBreakdown: [], historyStack: [],
    });
    useEditorStore.getState().setModelDimensions({ x: 150, y: 150, z: 150 });
    let state = useEditorStore.getState();
    assert.equal(state.islands.length, 3);
    assert(state.islands.every((island) => island.objRegion));
    assertRegionCertificates(state.faces, state);
    state.islands.forEach((island, index) => {
      const old = unfolded.islands[index].objRegion;
      assert.equal(island.objRegion.toleranceMm, old.toleranceMm);
      assert.equal(island.objRegion.relativeStrainLimit, old.relativeStrainLimit);
      assert.deepEqual(island.objRegion.polygons, old.polygons.map((p) => ({ ...p, points: p.points.map((v) => v.map((n) => n * 1.5)) })));
    });
    const saved = JSON.parse(JSON.stringify(state.getProjectData()));
    state.loadProjectData(saved);
    state = useEditorStore.getState();
    state.reunfoldModel();
    state = useEditorStore.getState();
    assert.equal(state.islands.length, 3);
    assert.equal(state.objRegionReport.restoredCertificates, 3);
    assertRegionCertificates(state.faces, state);
    const bounded = state.islands.find((island) => island.objRegion?.mode === 'bounded');
    assert(bounded.objRegion.maxPairErrorMm > 0);
    const factor = 2 * bounded.objRegion.toleranceMm / bounded.objRegion.maxPairErrorMm;
    const dims = state.modelStats.dimensionsMm;
    const oldLayout = state.islands.map((island) => [island.id, island.faceIds]);
    state.setModelDimensions({ x: dims.x * factor, y: dims.y * factor, z: dims.z * factor });
    state = useEditorStore.getState();
    assert.deepEqual(state.islands.map((island) => [island.id, island.faceIds]), oldLayout);
    assert.equal(state.islands.find((island) => island.id === bounded.id).objRegion, undefined);
    assert.equal(state.objRegionToleranceMm, 0.005);
    assert.match(state.statusMessage, /已撤销证书/);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('strict and sub-budget modes do not silently apply manufacturing deformation', () => {
  for (const tolerance of [0, 1e-8]) {
    const previous = regionInput(regionFixture.baselines.screenshot);
    const result = recomputeModelUnfold(previous.faces, regionFixture.parts, 0, new Set(), previous.islands, tolerance);
    assertContinuity(previous, result);
    assert(result.islands.length > 3);
    for (const island of result.islands) if (island.objRegion?.mode === 'bounded') assert(island.objRegion.maxPairErrorMm <= tolerance);
    assertRegionCertificates(previous.faces, result);
  }
});
test('manual seams remain authoritative during bounded whole-region absorption', () => {
  const previous = regionInput(regionFixture.baselines.screenshot);
  const face = previous.faces.find((face) => face.id === 15);
  const corner = face.vertexIndices.findIndex((_, k) => previous.faces.some((other) => other.id !== face.id && other.vertexIndices.some((_, j) => topologyEdgeKey(other, j) === topologyEdgeKey(face, k))));
  const seam = spatialEdgeKey(face.vertices[corner], face.vertices[(corner + 1) % face.vertices.length]);
  const result = recomputeModelUnfold(previous.faces, regionFixture.parts, 0, new Set([seam]), previous.islands, 0.005);
  assertContinuity(previous, result);
  const updated = result.faces.find((f) => f.id === face.id);
  assert.equal(updated.edgeTypes[corner], 'cut');
  assert.equal(updated.unfoldCutReasons[corner], 'manual_seam');
  assert.equal(result.islands.find((i) => i.faceIds.includes(face.id)).faceIds.length, 1);
  assertRegionCertificates(previous.faces, result);
});
function regionGraph(input) {
  const geometry = input.map((face) => {
    const [o, a, b] = face.vertices;
    const u = a.map((n, k) => n - o[k]), v = b.map((n, k) => n - o[k]);
    const len = Math.hypot(...u), x = u.reduce((sum, n, k) => sum + n * v[k], 0) / len;
    return { face, local: [[0, 0], [len * OBJ_MM_PER_WORLD_UNIT, 0], [x * OBJ_MM_PER_WORLD_UNIT, Math.sqrt(Math.max(0, v.reduce((sum, n) => sum + n * n, 0) - x * x)) * OBJ_MM_PER_WORLD_UNIT]] };
  });
  const uses = new Map();
  for (const face of input) for (let corner = 0; corner < face.vertices.length; corner++) {
    const key = topologyEdgeKey(face, corner);
    if (!uses.has(key)) uses.set(key, []);
    uses.get(key).push({ faceId: face.id, corner });
  }
  const hinges = [...uses].filter(([, uses]) => uses.length === 2).map(([key, uses]) => ({ key, uses, angle: 0, length: 1 }));
  const seeds = geometry.map(({ face, local }) => ({ id: face.id, polygons: new Map([[face.id, local]]), retainedEdges: new Set() }));
  return { geometry, hinges, seeds };
}
function emptyRegionReport(toleranceMm) {
  return { toleranceMm, proposedRegions: 0, rigidRegions: 0, boundedRegions: 0, rejectedRegions: 0, ambiguousBoundaries: 0, restoredCertificates: 0, maxPairErrorMm: 0 };
}
test('whole-region recognition joins equal-sized scalene faces, not only small leaves or rectangles', () => {
  const input = mesh([[0, 0, 0], [3, 0, 0], [1, 2, 0], [4, 3, 0], [5, 0, 0]], [[0, 1, 2], [2, 1, 3], [1, 4, 3]]).map((face, i) => ({ ...face, patchId: i + 1 }));
  const { geometry, hinges, seeds } = regionGraph(input);
  const before = JSON.stringify(input), report = emptyRegionReport(0);
  const result = absorbObjRegions(geometry, seeds, hinges, 0, report);
  assert.equal(result.length, 1);
  assert.equal(result[0].certificate.mode, 'rigid');
  assert.deepEqual(result[0].certificate.sourcePatchIds, [1, 2, 3]);
  assert.equal(report.proposedRegions, 1);
  assert.equal(JSON.stringify(input), before);
});
test('an infeasible cyclic ownership proposal does not steal members from validated cores', () => {
  const input = mesh([[0, 0, 0], [1, 0, 0.8], [0, 1, -0.8], [-1, 0, 0.8], [0, -1, -0.8]], [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]]);
  const { geometry, hinges, seeds } = regionGraph(input);
  const report = emptyRegionReport(0.005);
  const result = absorbObjRegions(geometry, seeds, hinges, 0.005, report);
  assert.deepEqual(result, seeds);
  assert.equal(report.rejectedRegions, 1);
  assert.equal(report.ambiguousBoundaries, 4);
});
test('raw certificates are revalidated against current source geometry and legal retained hinges', () => {
  const input = mesh([[0, 0, 0], [3, 0, 0], [1, 2, 0], [4, 3, 0]], [[0, 1, 2], [2, 1, 3]]);
  const { geometry, hinges, seeds } = regionGraph(input);
  const merged = buildObjRegionSeed(geometry, seeds, hinges, 0.005);
  assert(merged);
  const certificate = JSON.parse(JSON.stringify(merged.certificate));
  assert(restoreObjRegionCertificate(geometry, hinges, merged.retainedEdges, certificate));
  const changed = structuredClone(geometry);
  changed[0].face.vertices[0][2] += 1;
  assert.equal(restoreObjRegionCertificate(changed, hinges, merged.retainedEdges, certificate), null);
  assert.equal(restoreObjRegionCertificate(geometry, [], merged.retainedEdges, certificate), null);
  certificate.polygons[0].points[0][0] += 1;
  assert.equal(restoreObjRegionCertificate(geometry, hinges, merged.retainedEdges, certificate), null);
});
const localCap = require('../../backend/tests/fixtures/robot-local-cap.json');
function assertLocalInteriors(input, result, ids) {
  const selected = new Set(ids), uses = new Map();
  for (const face of input.filter((face) => selected.has(face.id))) face.vertices.forEach((_, corner) => {
    const key = topologyEdgeKey(face, corner);
    if (!uses.has(key)) uses.set(key, []);
    uses.get(key).push({ id: face.id, corner });
  });
  const byId = new Map(result.faces.map((face) => [face.id, face]));
  for (const edge of uses.values()) if (edge.length === 2) for (const { id, corner } of edge) {
    assert.notEqual(byId.get(id).edgeTypes[corner], 'cut', `local interior ${id}:${corner}`);
  }
}
for (const variant of [0, 1, 2, 3]) test(`new layouts protect a complete local cap before attaching its wall, variant ${variant}`, () => {
  const input = structuredClone(localCap.faces);
  const result = recomputeModelUnfold(input, localCap.parts, variant, new Set(), undefined, 0.005);
  assertLocalInteriors(input, result, localCap.targets);
  validateGeometry(input, result);
  assertRegionCertificates(input, result);
  assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, localCap.parts, variant, new Set(), undefined, 0.005));
});
test('separate old cap sectors reunite without taking faces from their wall or opposite cap', () => {
  const baseline = localCap.baselines.separateIslands;
  const retained = new Map(baseline.retained.map((face) => [face.id, face.edgeTypes]));
  let previous = { faces: structuredClone(localCap.faces).map((face) => ({ ...face, edgeTypes: retained.get(face.id) })), islands: structuredClone(baseline.islands) };
  for (const variant of [0, 1, 2, 3, 0]) {
    previous = JSON.parse(JSON.stringify(previous));
    const result = recomputeModelUnfold(previous.faces, localCap.parts, variant, new Set(), previous.islands, 0.005);
    assertContinuity(previous, result);
    assertLocalInteriors(previous.faces, result, localCap.targets);
    assertRegionCertificates(previous.faces, result);
    validateGeometry(previous.faces, result);
    assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(previous.faces, localCap.parts, variant, new Set(), previous.islands, 0.005));
    previous = result;
  }
});
test('a manual radial seam remains open while the other local cap connections are retained', () => {
  const input = structuredClone(localCap.faces).filter((face) => localCap.targets.includes(face.id));
  const face = input[0], corner = face.vertexIndices.findIndex((id) => id === 3364);
  const seam = spatialEdgeKey(face.vertices[corner], face.vertices[(corner + 1) % face.vertices.length]);
  const key = topologyEdgeKey(face, corner);
  const result = recomputeModelUnfold(input, localCap.parts, 0, new Set([seam]), undefined, 0.005);
  const uses = new Map();
  for (const updated of result.faces) updated.vertices.forEach((_, k) => {
    const edge = topologyEdgeKey(updated, k);
    if (!uses.has(edge)) uses.set(edge, []);
    uses.get(edge).push({ face: updated, corner: k });
  });
  for (const [edge, members] of uses) if (members.length === 2) for (const use of members) {
    assert.equal(use.face.edgeTypes[use.corner] === 'cut', edge === key);
    assert.equal(use.face.unfoldCutReasons[use.corner], edge === key ? 'manual_seam' : null);
  }
  validateGeometry(input, result);
  assertRegionCertificates(input, result);
});
for (const variant of [0, 1, 2, 3]) test(`a genuinely raised conical cap remains one sector with one necessary radial opening, variant ${variant}`, () => {
  const input = cone();
  input.forEach((face, i) => { face.patchId = i + 1; });
  const result = recomputeModelUnfold(input, parts, variant, new Set(), undefined, 0.005);
  assert.equal(result.islands.length, 1);
  const radial = result.faces.flatMap((face) => face.vertexIndices.flatMap((id, k) =>
    id === 12 || face.vertexIndices[(k + 1) % face.vertexIndices.length] === 12 ? [{ key: topologyEdgeKey(face, k), kind: face.edgeTypes[k] }] : []));
  assert.equal(new Set(radial.filter((edge) => edge.kind === 'cut').map((edge) => edge.key)).size, 1);
  validateGeometry(input, result);
  assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, parts, variant, new Set(), undefined, 0.005));
});
test('local closure never sacrifices a retained wall or a second rim attachment', () => {
  const baseline = localCap.baselines.withinIsland;
  const retained = new Map(baseline.retained.map((face) => [face.id, face.edgeTypes]));
  const input = structuredClone(localCap.faces).map((face) => ({ ...face, edgeTypes: retained.get(face.id) }));
  const previous = { faces: input, islands: structuredClone(baseline.islands) };
  const result = recomputeModelUnfold(input, localCap.parts, 1, new Set(), previous.islands, 0.005);
  assertContinuity(previous, result);
  assertRegionCertificates(input, result);
  validateGeometry(input, result);
});
test('local planar recognition crosses patch labels without identifying a circle or swallowing a cone', () => {
  const input = mesh([[0, 0, 0], [2, 0, 0], [3, 1, 0], [1, 3, 0], [-1, 1, 0]], [[0, 1, 2], [0, 2, 3], [0, 3, 4]]);
  input.forEach((face, i) => { face.patchId = i + 1; });
  const graph = regionGraph(input);
  const regions = findObjLocalRegions(graph.geometry, graph.hinges, 0);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].polygons.size, 3);
  assert.equal(regions[0].retainedEdges.size, 2);
  const curved = regionGraph(cone());
  assert.equal(findObjLocalRegions(curved.geometry, curved.hinges, 0.005).length, 0);
});
for (const height of [1e-6, 1e-5]) for (const separatePatches of [false, true]) test(`verified bounded cap coordinates are locked before wall attachments: ${height}, separate patches ${separatePatches}`, () => {
  const count = 12, ring = Array.from({ length: count }, (_, i) => [0.2 * Math.cos(2 * Math.PI * i / count), 0.2 * Math.sin(2 * Math.PI * i / count), (i % 2 ? 1 : -1) * height]);
  const points = [[0, 0, 0], ...ring, ...ring.map(([x, y, z]) => [x, y, z - 0.2])];
  const input = mesh(points, [
    ...Array.from({ length: count }, (_, i) => [0, i + 1, (i + 1) % count + 1]),
    ...Array.from({ length: count }, (_, i) => [(i + 1) % count + 1, i + 1, i + count + 1, (i + 1) % count + count + 1]),
  ]);
  if (separatePatches) input.forEach((face, i) => { face.patchId = i + 1; });
  const capIds = input.slice(0, count).map((face) => face.id);
  const graph = regionGraph(input.slice(0, count));
  const candidate = findObjLocalRegions(graph.geometry, graph.hinges, 0.005);
  assert.equal(candidate.length, 1);
  assert.equal(candidate[0].certificate.mode, 'bounded');
  assert.equal(candidate[0].retainedEdges.size, count);
  for (const variant of [0, 1, 2, 3]) {
    const result = recomputeModelUnfold(input, parts, variant, new Set(), undefined, 0.005);
    assertLocalInteriors(input, result, capIds);
    assert(result.islands.some((island) => island.objRegion?.mode === 'bounded' && capIds.every((id) => island.faceIds.includes(id))));
    assertRegionCertificates(input, result);
    validateGeometry(input, result);
    assertNoUnroundedOverlap(unroundedLoader.exports.recomputeModelUnfold(input, parts, variant, new Set(), undefined, 0.005));
  }
});
test('extracting a protected core from bounded candidate coordinates keeps a revalidated certificate', () => {
  const count = 12, points = [[0, 0, 0], ...Array.from({ length: count }, (_, i) => [0.2 * Math.cos(2 * Math.PI * i / count), 0.2 * Math.sin(2 * Math.PI * i / count), (i % 2 ? 1 : -1) * 1e-5])];
  const input = mesh(points, Array.from({ length: count }, (_, i) => [0, i + 1, (i + 1) % count + 1]));
  const previous = recomputeModelUnfold(input, parts, 0, new Set(), undefined, 0.005);
  assert.equal(previous.islands.length, 1);
  const legacy = previous.islands.map(({ objRegion, ...island }) => island);
  const result = recomputeModelUnfold(previous.faces, parts, 1, new Set(), legacy, 0.005);
  assertContinuity({ ...previous, islands: legacy }, result);
  assert.equal(result.islands[0].objRegion?.mode, 'bounded');
  assertRegionCertificates(input, result);
});
test('partial bounded cores keep certificates when outside attachments prevent full local repair', () => {
  const count = 12, ring = Array.from({ length: count }, (_, i) => [0.2 * Math.cos(2 * Math.PI * i / count), 0.2 * Math.sin(2 * Math.PI * i / count), (i % 2 ? 1 : -1) * 1e-5]);
  const input = mesh([[0, 0, 0], ...ring, ...ring.map(([x, y, z]) => [x, y, z - 0.2])], [
    ...Array.from({ length: count }, (_, i) => [0, i + 1, (i + 1) % count + 1]),
    ...Array.from({ length: count }, (_, i) => [(i + 1) % count + 1, i + 1, i + count + 1, (i + 1) % count + count + 1]),
  ]);
  const groups = [[2, 3, 4, 5, 6], [8, 9, 10, 11, 12], [1, 7, ...Array.from({ length: count }, (_, i) => i + 13)]];
  const owner = new Map(groups.flatMap((ids, index) => ids.map((id) => [id, index]))), uses = new Map();
  for (const face of input) {
    face.edgeTypes = face.vertices.map(() => 'cut');
    face.vertices.forEach((_, corner) => {
      const key = topologyEdgeKey(face, corner);
      if (!uses.has(key)) uses.set(key, []);
      uses.get(key).push({ face, corner });
    });
  }
  for (const edge of uses.values()) if (edge.length === 2 && owner.get(edge[0].face.id) === owner.get(edge[1].face.id) &&
    !edge.every(({ face }) => face.id === 13 || face.id === 24)) {
    for (const { face, corner } of edge) face.edgeTypes[corner] = 'flat';
  }
  const islands = groups.map((faceIds, index) => ({ id: index + 1, partId: 'shell', name: 'Legacy core', faceIds }));
  const result = recomputeModelUnfold(input, parts, 0, new Set(), islands, 0.005);
  assertContinuity({ faces: input, islands }, result);
  for (const island of result.islands) assert(island.objRegion, `missing certificate on protected core ${island.id}`);
  assertRegionCertificates(input, result);
});
test('the same rejected local membership is solved only once, not once per face', () => {
  const count = 200, points = [[0, 0, 1e-5], ...Array.from({ length: count }, (_, i) => [0.2 * Math.cos(2 * Math.PI * i / count), 0.2 * Math.sin(2 * Math.PI * i / count), 0])];
  const input = mesh(points, Array.from({ length: count }, (_, i) => [0, i + 1, (i + 1) % count + 1]));
  const { geometry, hinges } = regionGraph(input);
  const embedding = require('./objRegionEmbedding.ts'), original = embedding.solveObjRegionEmbedding;
  let calls = 0;
  embedding.solveObjRegionEmbedding = (...args) => { calls++; return original(...args); };
  try {
    assert.deepEqual(findObjLocalRegions(geometry, hinges, 0.005), []);
    assert.equal(calls, 2);
  } finally {
    embedding.solveObjRegionEmbedding = original;
  }
});
test('a single existing core can close a local cycle without losing any of its retained edges', () => {
  const count = 12, points = [[0, 0, 1e-5], ...Array.from({ length: count }, (_, i) => [0.2 * Math.cos(2 * Math.PI * i / count), 0.2 * Math.sin(2 * Math.PI * i / count), 0])];
  const input = mesh(points, Array.from({ length: count }, (_, i) => [0, i + 1, (i + 1) % count + 1]));
  const { geometry, hinges, seeds } = regionGraph(input);
  const open = buildObjRegionSeed(geometry, seeds, hinges, 0.005);
  assert(open);
  assert.equal(open.retainedEdges.size, count - 1);
  const regions = findObjLocalRegions(geometry, hinges, 0.005);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].retainedEdges.size, count);
  const closed = repairObjLocalRegions(geometry, [open], hinges, regions, 0.005, emptyRegionReport(0.005));
  assert.equal(closed.length, 1);
  assert.equal(closed[0].retainedEdges.size, count);
  for (const key of open.retainedEdges) assert(closed[0].retainedEdges.has(key));
  assertRegionCertificates(input, { islands: [{ faceIds: input.map((face) => face.id), objRegion: closed[0].certificate }] });
  const strict = repairObjLocalRegions(geometry, [open], hinges, regions, 0, emptyRegionReport(0));
  assert.deepEqual(strict, [open]);
});

test('strict embedding rejects a real sliver and bounded embedding rejects over-budget source mismatch', () => {
  const a = [[0, 0], [1, 0], [0, 1]], b = [[1 - 1e-10, 0], [1, 1], [0, 1]];
  const faces = [a, b].map((points, i) => ({ id: i + 1, points, vertices: points.map(([x, y]) => [x, y, 0]), corners: points.map((_, k) => i * 3 + k) }));
  assert.equal(solveObjRegionEmbedding(faces, 0, 0.001), null);
  faces[0].vertices[1][0] = 2;
  assert.equal(solveObjRegionEmbedding(faces, 0.005, 0.001), null);
});
