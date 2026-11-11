const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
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

const started = performance.now();
const { convertSegaResponseToModel, recomputeModelUnfold } = require('./modelLoader.ts');
const { prepareObjPatchFaces, patchFrame, polygonAreaNormal, countObjPatches } = require('./objPatches.ts');
const moduleSeconds = (performance.now() - started) / 1000;
const data = JSON.parse(fs.readFileSync(0, 'utf8'));
const expectedFaceCount = data.faces.length;
const seconds = (time) => Math.round(time * 1e6) / 1e6;
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function partition(faces) {
  const groups = new Map();
  for (const face of faces) {
    const key = `${face.partId}:${face.patchId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(face.objSourceFaceId);
  }
  const membership = [...groups.values()].map((ids) => ids.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
  const ids = faces.map((face) => face.objSourceFaceId);
  const counts = new Map();
  ids.forEach((id) => counts.set(id, (counts.get(id) || 0) + 1));
  return {
    working_face_count: faces.length,
    patch_count: countObjPatches(faces),
    membership_sha256: digest(membership),
    missing_source_face_ids: Array.from({ length: expectedFaceCount }, (_, i) => i).filter((id) => !counts.has(id)),
    duplicate_source_face_ids: [...counts].filter(([, count]) => count !== 1).map(([id]) => id).sort((a, b) => a - b),
  };
}

function islandCoverage(islands) {
  const counts = new Map();
  for (const island of islands) {
    for (const id of island.faceIds) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return {
    island_count: islands.length,
    missing_working_face_ids_1_based: Array.from({ length: expectedFaceCount }, (_, i) => i + 1).filter((id) => !counts.has(id)),
    duplicate_working_face_ids_1_based: [...counts].filter(([, count]) => count !== 1).map(([id]) => id).sort((a, b) => a - b),
  };
}

function geometryDigest(faces) {
  return digest(faces.map((face) => ({
    source: face.objSourceFaceId,
    indices: face.vertexIndices,
    vertices: face.vertices,
    metadata: face.objMetadata,
    uv: face.texUV,
    material: face.materialName,
  })));
}

let time = performance.now();
const model = convertSegaResponseToModel(data, 'qem-v1.obj');
const conversionSeconds = (performance.now() - time) / 1000;
const beforePreparation = JSON.stringify(model.faces);
time = performance.now();
const prepared = prepareObjPatchFaces(model.faces, new Set());
const preparationSeconds = (performance.now() - time) / 1000;
const sourceUnmutated = beforePreparation === JSON.stringify(model.faces);
const splitDiagnostics = [];
for (const patch of data.obj_patches) {
  const members = model.faces.filter((face) => face.patchId === patch.id);
  const preparedIds = [...new Set(prepared.filter((face) => patch.face_ids.includes(face.objSourceFaceId)).map((face) => face.patchId))].sort((a, b) => a - b);
  if (preparedIds.length <= 1) continue;
  const frame = patchFrame(members);
  let maxAngle = 0, maxDistance = 0, maxEdgeError = 0;
  for (const face of members) {
    const normal = polygonAreaNormal(face.vertices);
    const norm = Math.hypot(...normal);
    const cosine = normal.reduce((sum, n, axis) => sum + n / norm * frame.normal[axis], 0);
    maxAngle = Math.max(maxAngle, Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI);
    const projected = face.vertices.map(frame.project);
    face.vertices.forEach((vertex, i) => {
      const distance = Math.abs(vertex.reduce((sum, n, axis) => sum + (n - frame.origin[axis]) * frame.normal[axis], 0));
      maxDistance = Math.max(maxDistance, distance * 250 / 2.4);
      const next = (i + 1) % face.vertices.length;
      const length3D = Math.hypot(...vertex.map((n, axis) => n - face.vertices[next][axis]));
      const length2D = Math.hypot(...projected[i].map((n, axis) => n - projected[next][axis]));
      maxEdgeError = Math.max(maxEdgeError, Math.abs(length3D - length2D) * 250 / 2.4);
    });
  }
  splitDiagnostics.push({
    backend_patch_id: patch.id,
    source_face_ids_0_based: [...patch.face_ids].sort((a, b) => a - b),
    frontend_patch_ids: preparedIds,
    max_angle_to_frontend_area_weighted_frame_deg: seconds(maxAngle),
    max_distance_to_frontend_frame_mm: seconds(maxDistance),
    max_projected_edge_error_mm: seconds(maxEdgeError),
    tolerance_mm: Math.min(...members.map((face) => face.patchToleranceMm)),
    reason: maxAngle > 1 ? 'frontend_area_weighted_frame_normal_deviation_exceeds_1_degree' : 'frontend_frame_planarity_or_connectivity_revalidation',
  });
}

time = performance.now();
const reunited = recomputeModelUnfold(model.faces, model.parts, 0, new Set());
const reunfoldSeconds = (performance.now() - time) / 1000;
const geometryBefore = geometryDigest(model.faces);
const result = {
  import: { ...partition(model.faces), ...islandCoverage(model.islands), dimensions_mm_rounded: model.dimensionsMm },
  revalidation: { ...partition(prepared), input_not_mutated: sourceUnmutated, geometry_and_metadata_unchanged: geometryBefore === geometryDigest(prepared) },
  reunfold_variant_0_no_manual_seams: { ...partition(reunited.faces), ...islandCoverage(reunited.islands), geometry_and_metadata_unchanged: geometryBefore === geometryDigest(reunited.faces) },
  split_diagnostics: splitDiagnostics,
  observations: {
    node_version: process.versions.node,
    timings_seconds: {
      typescript_module_load: seconds(moduleSeconds),
      backend_payload_conversion: seconds(conversionSeconds),
      patch_revalidation: seconds(preparationSeconds),
      frontend_reunfold: seconds(reunfoldSeconds),
    },
  },
};
if (data.obj_manufacturing) {
  const edgeErrors = { planar: 0, curved: 0 };
  const kindByPatch = new Map(data.obj_manufacturing.patches.map((patch) => [patch.id, patch.kind]));
  for (const face of reunited.faces) {
    const kind = face.patchKind;
    if (!Object.hasOwn(edgeErrors, kind)) throw new Error('Missing candidate kind');
    for (let i = 0; i < face.vertices.length; i++) {
      const next = (i + 1) % face.vertices.length;
      const length3D = Math.hypot(...face.vertices[i].map((n, axis) => n - face.vertices[next][axis])) * 250 / 2.4;
      const length2D = Math.hypot(...face.uv2D[i].map((n, axis) => n - face.uv2D[next][axis])) / 1.48;
      edgeErrors[kind] = Math.max(edgeErrors[kind], Math.abs(length3D - length2D));
      if ((face.edgeTypes[i] === 'cut') !== (face.unfoldCutReasons[i] !== null)) throw new Error('Missing or stale cut reason');
    }
    if (kind === 'curved' && face.foldLineHidden.some(Boolean)) throw new Error('Curved internal edge was hidden');
    if (kindByPatch.get(face.patchId) === 'curved' && kind !== 'curved') throw new Error('Curved candidate became a planar projection');
  }
  result.manufacturing = {
    status: model.objManufacturing.status,
    manifest_preserved: JSON.stringify(model.objManufacturing) === JSON.stringify(data.obj_manufacturing),
    max_edge_error_mm: edgeErrors,
    candidate_kind_counts: Object.fromEntries(['planar', 'curved'].map((kind) => [kind, new Set(reunited.faces.filter((face) => face.patchKind === kind).map((face) => `${face.partId}:${face.patchId}`)).size])),
    cut_reason_counts: reunited.faces.flatMap((face) => face.unfoldCutReasons).filter(Boolean).reduce((counts, reason) => ({ ...counts, [reason]: (counts[reason] || 0) + 1 }), {}),
  };
}
process.stdout.write(JSON.stringify(result));
