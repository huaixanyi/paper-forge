const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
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
const THREE = require('three');
const { prepareMeshTopology } = require('./meshPreprocessing.ts');
const { topologyVertexKey } = require('./objPatches.ts');
const { convertSegaResponseToModel, processLoadedObjectFallback, recomputeModelUnfold, parseUploadedFile } = require('./modelLoader.ts');
const { simplifyFaceDataArrayWasmIfHighPoly, autoPreSimplifyUploadedFileIfHighPoly, eliminateSmallFacesLocalQem } = require('./qemSimplifier.ts');
const { MeshoptSimplifier } = require('meshoptimizer');
const { useEditorStore } = require('../store/useEditorStore.ts');

const plane = (offset = 0) => ({
  vertices: [[offset, 0, 0], [offset + 1, 0, 0], [offset + 1, 1, 0], [offset, 0, 0], [offset + 1, 1, 0], [offset, 1, 0]],
  faces: [[0, 1, 2], [3, 4, 5]],
});
const cube = () => ({
  vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
});
const soup = (mesh) => {
  const vertices = [], faces = [];
  for (const face of mesh.faces) for (let i = 1; i + 1 < face.length; i++) {
    faces.push([vertices.length, vertices.length + 1, vertices.length + 2]);
    vertices.push(...[face[0], face[i], face[i + 1]].map((vertex) => [...mesh.vertices[vertex]]));
  }
  return { vertices, faces };
};
const join = (...meshes) => {
  const vertices = [], faces = [];
  for (const mesh of meshes) {
    faces.push(...mesh.faces.map((face) => face.map((vertex) => vertex + vertices.length)));
    vertices.push(...mesh.vertices.map((point) => [...point]));
  }
  return { vertices, faces };
};
const prepare = (mesh) => prepareMeshTopology(mesh.vertices, mesh.faces, mesh.scopes);
const fixtures = [];
const fixture = (name, mesh) => { fixtures.push({ name, ...mesh }); return mesh; };
fixture('indexed cube', cube());
fixture('soup plane', plane());
fixture('soup cube', soup(cube()));
fixture('empty', { vertices: [], faces: [] });
fixture('distinct scopes', { ...plane(), scopes: ['left', 'right'] });
fixture('independent coincident scopes', { ...join(plane(), plane()), scopes: [0, 0, 1, 1] });
fixture('int and string scopes', { ...plane(), scopes: [0, '0'] });
fixture('native polygons', {
  vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [1, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0]],
  faces: [[0, 1, 2, 3], [4, 5, 6, 7]],
});
const near = plane(); near.vertices[3][0] += 1e-12;
fixture('near coordinates', near);
const signedZero = plane(); signedZero.vertices[3] = [-0, -0, -0];
fixture('signed zero', signedZero);
const winding = plane(); winding.faces[1].reverse();
fixture('winding conflict', winding);
fixture('point contact', {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0], [-1, 0, 0], [0, -1, 0]], faces: [[0, 1, 2], [3, 4, 5]],
});
for (const reverse of [false, true]) {
  const duplicate = { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2], reverse ? [5, 4, 3] : [3, 4, 5]] };
  fixture(`duplicate faces ${reverse}`, duplicate);
}
fixture('ambiguous edge', {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0], [0, -1, 0], [0, 0, 0], [1, 0, 0], [0, 0, 1]],
  faces: [[0, 1, 2], [3, 4, 5], [6, 7, 8]],
});
fixture('existing shared edge', {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 0], [1, 0, 0], [0, 0, 1]],
  faces: [[0, 1, 2], [1, 0, 3], [4, 5, 6]],
});
fixture('transitive shared edge', {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], [-1, 0, 1], [0, -1, 0], [2, 0, 1]],
  faces: [[0, 1, 2], [1, 0, 3], [4, 5, 6], [4, 7, 8], [5, 9, 10]],
});
fixture('degenerate face', {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0], [2, 0, 0]], faces: [[0, 1, 2], [3, 4, 5]],
});
const badFan = plane(); badFan.vertices.push([-1, 0, 1], [0, -1, 1]); badFan.faces.push([0, 6, 7]);
fixture('disconnected vertex fan', badFan);
fixture('cross scope shared vertex', { ...badFan, scopes: [0, 0, 1] });
fixture('safe and unsafe components', join(badFan, plane(10)));
fixture('coincident closed shells', join(cube(), cube()));
for (const scale of [1e-200, 1e-12, 1, 1e12, 1e200]) {
  const mesh = plane(); mesh.vertices = mesh.vertices.map((point) => point.map((value) => value * scale));
  fixture(`scale ${scale}`, mesh);
}
for (const unsafe of [false, true]) for (const reverse of [false, true]) {
  const mesh = {
    vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, -1, 0], [1, -1, 0], [0, 1, 0], [1, 1, 0], [0.5, 2, 0], [1, -1, 0], [0, -1, 0], [0.5, -2, 0]],
    faces: [[0, 1, 2, 3], [1, 0, 4, 5], [6, 7, 8], [9, 10, 11]],
  };
  if (unsafe) { mesh.vertices.push([-1, 1, 1], [-1, 1, 2]); mesh.faces.push([6, 12, 13]); }
  if (reverse) mesh.faces.reverse();
  fixture(`shared unchanged edge unsafe=${unsafe} reverse=${reverse}`, mesh);
}

for (const input of fixtures) test(`pure preprocessing preserves geometry and is deterministic: ${input.name}`, () => {
  const before = JSON.stringify(input);
  const result = prepare(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(prepare(input), result);
  assert.equal(result.faces.length, input.faces.length);
  input.faces.forEach((face, fid) => {
    face.forEach((vertex, corner) => input.vertices[vertex].forEach((value, axis) => {
      assert(value === input.vertices[result.faces[fid][corner]][axis]);
    }));
  });
  const second = prepareMeshTopology(input.vertices, result.faces, input.scopes);
  assert.strictEqual(second.faces, result.faces);
  assert.equal(second.report.changed, false);
  if (!result.report.changed) assert.strictEqual(result.faces, input.faces);
  assert.equal(result.report.candidate_edge_pairs, result.report.repaired_edge_pairs + result.report.rejected_edge_pairs);
  assert.equal(Object.values(result.report.rejected_reasons).reduce((sum, count) => sum + count, 0), result.report.rejected_edge_pairs);
});

test('shared plane edge uses minimum source indices; complete soup cube closes', () => {
  assert.deepEqual(prepare(plane()).faces, [[0, 1, 2], [0, 2, 5]]);
  const result = prepare(soup(cube()));
  assert.equal(result.report.repaired_edge_pairs, 18);
  assert.equal(result.report.boundary_edges_after, 0);
  assert.equal(new Set(result.faces.flat()).size, 8);
});

test('TypeScript and Python produce identical topology and reports for all fixtures', (t) => {
  const script = 'import json,runpy,sys; prepare=runpy.run_path(sys.argv[1])["prepare_mesh_topology"]; print(json.dumps([prepare(m["vertices"],m["faces"],m.get("scopes")) for m in json.load(sys.stdin)]))';
  const result = spawnSync('python', ['-I', '-c', script, path.resolve(__dirname, '../..', 'backend/unfolder/mesh_preprocessing.py')], { input: JSON.stringify(fixtures), encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') return t.skip('Python is not installed');
  assert.equal(result.status, 0, result.stderr);
  const python = JSON.parse(result.stdout);
  fixtures.forEach((input, index) => {
    const actual = prepare(input);
    assert.deepEqual({ faces: actual.faces, vertex_map: actual.vertexMap, report: actual.report }, python[index], input.name);
  });
});

for (const input of [
  { vertices: [[0, 0, NaN]], faces: [] }, { vertices: [[0, 0, Infinity]], faces: [] },
  { vertices: [[0, 0]], faces: [] }, { vertices: [[0, 0, 0]], faces: [[-1]] },
  { vertices: [[0, 0, 0]], faces: [[1]] }, { vertices: [[0, 0, 0]], faces: [[0]], scopes: [] },
  { vertices: [[0, 0, 0]], faces: [[0]], scopes: [null] },
]) test(`reject invalid preprocessing contract ${JSON.stringify(input)}`, () => assert.throws(() => prepare(input)));

function geometry(mesh, indexed = true) {
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(mesh.vertices.flat(), 3));
  if (indexed) result.setIndex(mesh.faces.flat());
  result.computeVertexNormals();
  return result;
}
const scene = (...meshes) => new THREE.Group().add(...meshes);

test('fallback repairs nonindexed STL without rounded point adjacency', () => {
  const result = processLoadedObjectFallback(scene(new THREE.Mesh(geometry(plane(), false))), 'plane.stl');
  assert.equal(result.parts.length, 1);
  assert.equal(result.topologyPreprocessing.repaired_edge_pairs, 1);
  assert.deepEqual(result.faces.map((face) => face.topologyVertexIndices), [[0, 1, 2], [0, 2, 5]]);
  assert.deepEqual(result.rawOriginalFaces.map((face) => face.vertexIndices), [[0, 1, 2], [3, 4, 5]]);
  const pointsOnly = fixtures.find((mesh) => mesh.name === 'point contact');
  assert.equal(processLoadedObjectFallback(scene(new THREE.Mesh(geometry(pointsOnly))), 'point.stl').parts.length, 2);
});

test('fallback preserves indexed geometry, corner UVs, material groups, normals and transforms', () => {
  const data = { vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], faces: [[0, 1, 2], [0, 2, 3]] };
  const geo = geometry(data);
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geo.addGroup(0, 3, 0); geo.addGroup(3, 3, 1);
  const materials = ['front', 'back'].map((name) => new THREE.MeshBasicMaterial({ name }));
  const mesh = new THREE.Mesh(geo, materials);
  mesh.rotation.x = Math.PI / 2; mesh.scale.set(2, 1, 1); mesh.position.set(5, 2, 3);
  const result = processLoadedObjectFallback(scene(mesh), 'plane.glb');
  assert.equal(result.originalVertexCount, 4);
  assert.equal(result.topologyPreprocessing.changed, false);
  assert.deepEqual(result.faces.map((face) => face.texUV), [[[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]]]);
  assert.deepEqual(result.faces.map((face) => face.materialName), ['front', 'back']);
  assert(Math.abs(result.faces[0].normal[1] + 1) < 1e-10);
  assert.deepEqual(result.dimensionsMm, { x: 250, y: 0, z: 125 });
});

test('GLTF material primitives in one source node repair, while coincident instances stay separate', () => {
  const data = plane();
  const first = new THREE.Mesh(geometry({ vertices: data.vertices.slice(0, 3), faces: [[0, 1, 2]] }));
  const second = new THREE.Mesh(geometry({ vertices: data.vertices.slice(3), faces: [[0, 1, 2]] }));
  const node = scene(first, second);
  const grouped = processLoadedObjectFallback(node, 'materials.gltf', () => node.uuid);
  assert.equal(grouped.parts.length, 1);
  assert.equal(grouped.topologyPreprocessing.repaired_edge_pairs, 1);
  const separate = processLoadedObjectFallback(node, 'instances.glb');
  assert.equal(separate.parts.length, 2);
  assert.equal(separate.topologyPreprocessing.changed, false);
  const instanced = new THREE.InstancedMesh(geometry(plane()), new THREE.MeshBasicMaterial(), 2);
  const instances = processLoadedObjectFallback(scene(instanced), 'instances.glb');
  assert.equal(instances.parts.length, 2);
  assert.equal(instances.topologyPreprocessing.repaired_edge_pairs, 2);
});

test('real GLTFLoader fallback separates cloned source nodes with shared association records', async () => {
  const binary = Buffer.from(new Float32Array(plane().vertices.flat()).buffer);
  const header = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0 }, { mesh: 0 }],
    meshes: [{ primitives: [0, 1].map((index) => ({ attributes: { POSITION: index }, material: index })) }],
    materials: [{ name: 'left' }, { name: 'right' }],
    buffers: [{ byteLength: binary.length }], bufferViews: [{ buffer: 0, byteLength: binary.length }],
    accessors: [0, 1].map((index) => ({ bufferView: 0, byteOffset: index * 36, componentType: 5126,
      count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] })),
  };
  const json = Buffer.from(JSON.stringify(header));
  const padded = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]);
  const prefix = Buffer.alloc(20), binaryPrefix = Buffer.alloc(8);
  [0x46546c67, 2, 28 + padded.length + binary.length, padded.length, 0x4e4f534a].forEach((value, index) => prefix.writeUInt32LE(value, index * 4));
  binaryPrefix.writeUInt32LE(binary.length, 0); binaryPrefix.writeUInt32LE(0x004e4942, 4);
  const file = new File([Buffer.concat([prefix, padded, binaryPrefix, binary])], 'cloned-instances.glb');
  const previousFetch = globalThis.fetch, previousReader = globalThis.FileReader;
  globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: 'test browser fallback' }) });
  globalThis.FileReader = class {
    readAsArrayBuffer(input) { input.arrayBuffer().then((result) => this.onload({ target: { result } })); }
  };
  try {
    const result = await parseUploadedFile(file);
    assert.equal(result.faces.length, 4);
    assert.equal(result.parts.length, 2);
    assert.equal(result.topologyPreprocessing.repaired_edge_pairs, 2);
    assert.deepEqual(result.faces.map((face) => face.materialName).sort(), ['left', 'left', 'right', 'right']);
    const first = new Set(result.faces.filter((face) => face.partId === result.parts[0].id).flatMap((face) => face.topologyVertexIndices));
    const second = result.faces.filter((face) => face.partId !== result.parts[0].id).flatMap((face) => face.topologyVertexIndices);
    assert(second.every((vertex) => !first.has(vertex)));
  } finally {
    globalThis.fetch = previousFetch;
    if (previousReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = previousReader;
  }
});

function payload(mesh, prepared = true) {
  const result = prepare(mesh);
  return {
    vertices: mesh.vertices, faces: result.faces, normals: mesh.faces.map(() => [0, 0, 1]),
    ...(prepared ? { topology_faces: result.faces, topology_preprocessing: result.report } : {}),
    report: { regions: [{ id: 0, source_face_ids: mesh.faces.map((_, i) => i) }], face_region_ids: mesh.faces.map(() => 0) },
  };
}

test('backend conversion retains prepared identity through JSON and re-unfold without OBJ provenance', () => {
  const result = convertSegaResponseToModel(payload(plane()), 'plane.stl');
  assert.equal(result.topologyPreprocessing.repaired_edge_pairs, 1);
  assert(result.faces.every((face) => face.objSourceFaceId === undefined));
  const reloaded = JSON.parse(JSON.stringify(result));
  assert.equal(topologyVertexKey(reloaded.faces[0], 0), topologyVertexKey(reloaded.faces[1], 0));
  const unfolded = recomputeModelUnfold(reloaded.faces, reloaded.parts, 0);
  assert.deepEqual(unfolded.faces.map((face) => face.topologyVertexIndices), result.faces.map((face) => face.topologyVertexIndices));
  assert(unfolded.faces.some((face) => face.edgeTypes?.some((edge) => edge !== 'cut')));
});

test('prepared coincident distinct faces remain separate while legacy payload semantics stay unchanged', () => {
  const mesh = fixtures.find((input) => input.name === 'duplicate faces true');
  const result = convertSegaResponseToModel(payload(mesh), 'separate.glb');
  assert.notEqual(topologyVertexKey(result.faces[0], 0), topologyVertexKey(result.faces[1], 2));
  const legacy = convertSegaResponseToModel(payload(mesh, false), 'legacy.glb');
  assert(legacy.faces.every((face) => face.topologyVertexIndices === undefined));
  assert.equal(topologyVertexKey(legacy.faces[0], 0), topologyVertexKey(legacy.faces[1], 2));
});

test('OBJ source polygons retain their original indices independently of prepared working loops', () => {
  const mesh = plane();
  const data = {
    ...payload(mesh), obj_original_source_faces: mesh.faces,
    obj_source_faces: prepare(mesh).faces, obj_face_sources: [0, 1],
    obj_face_metadata: [{ object_id: 0 }, { object_id: 0 }],
    obj_patch_report: { source_face_count: 2, working_face_count: 2, patch_count: 1, model_span_mm: 250, planar_tolerance_mm: 0.1, warnings: [] },
    obj_patches: [{ id: 1, face_ids: [0, 1] }],
    face_tex_uvs: [[[0, 0], [1, 0], [1, 1]], [[0.2, 0], [0.8, 1], [0, 1]]],
    obj_source_face_tex_uvs: [[[0, 0], [1, 0], [1, 1]], [[0.2, 0], [0.8, 1], [0, 1]]],
  };
  const result = convertSegaResponseToModel(data, 'plane.obj');
  assert.deepEqual(result.faces.map((face) => face.vertexIndices), [[0, 1, 2], [0, 2, 5]]);
  assert.deepEqual(result.rawOriginalFaces.map((face) => face.vertexIndices), mesh.faces);
  assert(result.rawOriginalFaces.every((face) => face.topologyVertexIndices === undefined));
  assert.deepEqual(result.faces[1].texUV, data.face_tex_uvs[1]);
});

test('prepared indices and reports survive store import, undo, unfold history and disk JSON', () => {
  const previous = useEditorStore.getState();
  try {
    const model = convertSegaResponseToModel(payload(plane()), 'lifecycle.stl');
    useEditorStore.getState().loadUploadedModel(model);
    let state = useEditorStore.getState();
    assert.deepEqual(state.segaDiagnostics.topologyPreprocessing, model.topologyPreprocessing);
    assert.notStrictEqual(state.segaDiagnostics.topologyPreprocessing, model.topologyPreprocessing);
    assert.deepEqual(state.importedModelSnapshot.faces.map((face) => face.topologyVertexIndices), [[0, 1, 2], [0, 2, 5]]);
    useEditorStore.setState({ activeStep: 2, autoNaturalSeams: false });
    useEditorStore.getState().unfoldModel();
    useEditorStore.getState().reunfoldModel();
    state = useEditorStore.getState();
    const history = state.unfoldHistory[0];
    assert(history.faces.every((face) => face.topologyVertexIndices));
    state.restoreUnfoldHistory(history.id);
    state = useEditorStore.getState();
    const saved = JSON.parse(JSON.stringify(state.getProjectData()));
    state.loadProjectData(saved);
    state = useEditorStore.getState();
    assert.deepEqual(state.segaDiagnostics.topologyPreprocessing, model.topologyPreprocessing);
    assert.deepEqual(state.faces.map((face) => face.topologyVertexIndices), [[0, 1, 2], [0, 2, 5]]);
    state.setModelDimensions({ x: 500, y: 500, z: 500 });
    useEditorStore.getState().undo();
    state = useEditorStore.getState();
    assert.deepEqual(state.faces.map((face) => face.topologyVertexIndices), [[0, 1, 2], [0, 2, 5]]);
    assert.deepEqual(state.segaDiagnostics.topologyPreprocessing, model.topologyPreprocessing);
  } finally {
    useEditorStore.setState(previous, true);
  }
});

test('invalid backend prepared topology cannot silently replace valid geometry', () => {
  const data = payload(plane());
  data.topology_faces = [[5, 1, 2], [0, 2, 5]];
  assert.throws(() => convertSegaResponseToModel(data), /前置拓扑数据无效/);
});

test('high-poly GLB simplification input never rewelds prepared coincident instances', async () => {
  const source = new THREE.IcosahedronGeometry(1, 16);
  const model = processLoadedObjectFallback(scene(new THREE.Mesh(source), new THREE.Mesh(source)), 'coincident.glb');
  assert(model.faces.length > 5000);
  assert.equal(model.parts.length, 2);
  const expectedVertices = new Set(model.faces.flatMap((face) => face.topologyVertexIndices.map((vertex) => `${face.partId}:${vertex}`))).size;
  const original = MeshoptSimplifier.simplify;
  let captured;
  MeshoptSimplifier.simplify = (indices, positions, ...args) => {
    captured ||= { vertexCount: positions.length / 3, indices: Array.from(indices) };
    return original(indices, positions, ...args);
  };
  try {
    const simplified = await simplifyFaceDataArrayWasmIfHighPoly(model.faces, model.parts);
    assert.equal(simplified.report.triggered, true);
    assert.equal(captured.vertexCount, expectedVertices);
    const halfway = model.faces.length * 3 / 2;
    const first = new Set(captured.indices.slice(0, halfway));
    assert(captured.indices.slice(halfway).every((vertex) => !first.has(vertex)));
  } finally {
    MeshoptSimplifier.simplify = original;
  }
});

test('high-poly STL preprocessing does not globally weld ambiguous coincident shells before QEM', async () => {
  const input = join(...Array.from({ length: 420 }, () => soup(cube())));
  assert(input.faces.length > 5000);
  const text = ['solid duplicate', ...input.faces.flatMap((face) => [
    'facet normal 0 0 1', 'outer loop', ...face.map((vertex) => `vertex ${input.vertices[vertex].join(' ')}`), 'endloop', 'endfacet',
  ]), 'endsolid duplicate'].join('\n');
  const file = new File([text], 'duplicate.stl');
  const original = MeshoptSimplifier.simplify;
  let vertexCount;
  MeshoptSimplifier.simplify = (indices, positions, ...args) => {
    vertexCount ??= positions.length / 3;
    return original(indices, positions, ...args);
  };
  try {
    const result = await autoPreSimplifyUploadedFileIfHighPoly(file);
    assert.equal(result.report.triggered, true);
    assert.equal(vertexCount, input.vertices.length);
    assert.equal(result.rawFaces.length, input.faces.length);
    assert.deepEqual(result.rawFaces[0].vertices, input.faces[0].map((vertex) => input.vertices[vertex]));
  } finally {
    MeshoptSimplifier.simplify = original;
  }
});

test('manual small-face reduction retains prepared identity without joining coincident components', () => {
  const initial = processLoadedObjectFallback(scene(new THREE.Mesh(new THREE.BoxGeometry()), new THREE.Mesh(new THREE.BoxGeometry())), 'boxes.glb');
  assert.equal(initial.faces.length, 24);
  const result = eliminateSmallFacesLocalQem(initial.faces, initial.parts, [initial.faces[0].id], initial.dimensionsMm);
  assert(result.faces.every((face) => face.topologyVertexIndices && face.vertexIndices));
  const owners = new Map();
  for (const face of result.faces) for (const vertex of face.topologyVertexIndices) {
    if (owners.has(vertex)) assert.equal(owners.get(vertex), face.partId);
    owners.set(vertex, face.partId);
  }
  const unfolded = recomputeModelUnfold(result.faces, result.parts, 0);
  assert.equal(unfolded.faces.length, result.faces.length);
  assert.equal(result.parts.filter((part) => part.faceCount > 0).length, 2);
});

test('simplified output has refreshed prepared identities before subsequent unfolding', async () => {
  const initial = processLoadedObjectFallback(scene(new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1))), 'sphere.glb');
  const result = await simplifyFaceDataArrayWasmIfHighPoly(initial.faces, initial.parts, 20);
  assert.equal(result.report.triggered, true);
  assert.strictEqual(result.rawFaces, initial.faces);
  assert(result.faces.every((face) => face.topologyVertexIndices && face.vertexIndices));
  for (const face of result.faces) assert.deepEqual(face.topologyVertexIndices, face.vertexIndices);
  const identityPositions = new Map();
  for (const face of result.faces) face.topologyVertexIndices.forEach((vertex, corner) => {
    if (identityPositions.has(vertex)) assert.deepEqual(identityPositions.get(vertex), face.vertices[corner]);
    identityPositions.set(vertex, face.vertices[corner]);
  });
  const unfolded = recomputeModelUnfold(result.faces, result.parts, 0);
  assert.equal(unfolded.faces.length, result.faces.length);
});
