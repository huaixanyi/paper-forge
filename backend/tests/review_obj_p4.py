import argparse
import json
import math
import re
import struct
import zlib
from pathlib import Path

from playwright.sync_api import sync_playwright


def texture_png():
    def chunk(kind, content):
        return struct.pack('>I', len(content)) + kind + content + struct.pack('>I', zlib.crc32(kind + content))
    gold, blue = bytes([243, 202, 139, 255]), bytes([72, 150, 230, 255])
    scanlines = b'\x00' + gold + blue + b'\x00' + blue + gold
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 2, 2, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(scanlines)) + chunk(b'IEND', b'')


def expose_reader(page):
    page.evaluate('''() => {
        let require;
        window.webpackChunk_N_E.push([[`p4-inspect-${Date.now()}`], {}, r => { require = r; }]);
        const id = Object.keys(require.m).find(id => id.includes('/src/store/useEditorStore.ts'));
        if (!id) throw new Error('Editor store module not found');
        window.__P4_READ_STATE__ = () => require(id).useEditorStore.getState();
    }''')


def snapshot(page):
    return page.evaluate('''() => {
        const s = window.__P4_READ_STATE__();
        return JSON.parse(JSON.stringify({faces:s.faces, islands:s.islands, parts:s.parts,
          objManufacturing:s.objManufacturing, modelStats:s.modelStats,
          customSeamKeys:s.customSeamKeys, customSeamSegments:s.customSeamSegments,
          unfoldHistory:s.unfoldHistory, textureUrl:s.textureUrl, materialFileName:s.materialFileName,
          isUnfolded:s.isUnfolded, statusMessage:s.statusMessage, activeStep:s.activeStep,
          rawOriginalFaces:s.importedModelSnapshot?.rawOriginalFaces}));
    }''')


def geometry_checks(state):
    faces, islands = state['faces'], state['islands']
    assigned = [face_id for island in islands for face_id in island['faceIds']]
    assert len(assigned) == len(faces) == len(set(assigned))
    assert set(assigned) == {face['id'] for face in faces}
    assert all(len(face['uv2D']) == len(face['vertices']) for face in faces)
    assert all(math.isfinite(n) for face in faces for uv in face['uv2D'] for n in uv)
    curved_errors = []
    for face in faces:
        if face.get('patchKind') != 'curved':
            continue
        for i, point in enumerate(face['vertices']):
            j = (i + 1) % len(face['vertices'])
            expected = math.dist(point, face['vertices'][j]) * (250 / 2.4)
            actual = math.dist(face['uv2D'][i], face['uv2D'][j]) / 1.48
            curved_errors.append(abs(expected - actual))
    max_error = max(curved_errors, default=0)
    assert max_error < 0.011, max_error
    return {'working_faces': len(faces), 'candidate_count': len({(f['partId'], f.get('patchId')) for f in faces}),
            'island_count': len(islands), 'max_curved_edge_error_mm': max_error,
            'cut_reason_counts': {reason: sum(face.get('unfoldCutReasons', []).count(reason) for face in faces)
                                 for reason in ['manual_seam', 'cycle_opening', 'overlap', 'bottleneck_split']}}


def save(page):
    page.wait_for_function('!window.__P4_READ_STATE__().isDiskSaving', timeout=180000)
    with page.expect_response(lambda response: '/api/workspace/' in response.url and response.request.method == 'PUT', timeout=180000) as pending:
        page.get_by_role('button', name='保存工程', exact=True).click()
    assert pending.value.ok, pending.value.status
    page.wait_for_function('window.__P4_READ_STATE__().isDiskSynced && !window.__P4_READ_STATE__().isDiskSaving', timeout=180000)


def review_native_uv(page, context, url, isolated, fixture, result):
    created = context.request.post(url + '/api/workspace', data={'title': 'P4 native polygon UV validation'})
    assert created.status == 201
    project_id = created.json()['id']
    page.goto(url + '/workspace/' + project_id, wait_until='networkidle')
    page.locator('input[accept^=".pdo,.obj"]').wait_for(state='attached')
    expose_reader(page)
    obj = '''o uv-polygons
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
v 3 0 0
v 4 0 0
v 4.5 0.8 0
v 3.5 1.5 0
v 2.5 0.8 0
vt 0 0
vt 1 0
vt 1 1
vt 0 1
vt 0.1 0.2
vt 0.9 0.2
vt 1 0.8
vt 0.5 1
vt 0 0.8
usemtl quad-material
f 1/1 2/2 3/3 4/4
usemtl pent-material
f 5/5 6/6 7/7 8/8 9/9
'''
    page.locator('input[accept^=".pdo,.obj"]').set_input_files({'name': 'p4-native-uv.obj', 'mimeType': 'text/plain', 'buffer': obj.encode('utf-8')})
    page.wait_for_function('window.__P4_READ_STATE__().faces.length === 2 && window.__P4_READ_STATE__().modelName === "p4-native-uv"')
    imported = snapshot(page)
    expected_uv = [[[0, 0], [1, 0], [1, 1], [0, 1]], [[0.1, 0.2], [0.9, 0.2], [1, 0.8], [0.5, 1], [0, 0.8]]]
    assert [f['texUV'] for f in imported['faces']] == expected_uv
    assert [f['materialName'] for f in imported['faces']] == ['quad-material', 'pent-material']
    assert [f['vertexIndices'] for f in imported['faces']] == [[0, 1, 2, 3], [4, 5, 6, 7, 8]]
    assert [len(f['vertices']) for f in imported['rawOriginalFaces']] == [4, 5]
    assert [f['texUV'] for f in imported['rawOriginalFaces']] == expected_uv
    identity = [{key: face.get(key) for key in ['id', 'vertices', 'vertexIndices', 'objSourceFaceId', 'objMetadata', 'texUV', 'materialName', 'patchId', 'patchKind']} for face in imported['faces']]
    page.get_by_role('button', name='进入下一步：切缝编辑', exact=True).click()
    page.get_by_role('button', name=re.compile(r'生成 2D 展开纸样')).click()
    page.wait_for_function('window.__P4_READ_STATE__().isUnfolded')
    unfolded = snapshot(page)
    assert [{key: face.get(key) for key in identity[0]} for face in unfolded['faces']] == identity
    result['stages']['native_quad_pentagon_unfold'] = geometry_checks(unfolded)
    page.get_by_title('模型与材质导入 (Step 1)', exact=True).click()
    page.locator('input[accept=".mtl,.png,.jpg,.jpeg,.webp"]').set_input_files({'name': 'p4-native-checker.png', 'mimeType': 'image/png', 'buffer': texture_png()})
    page.wait_for_function('window.__P4_READ_STATE__().materialFileName === "p4-native-checker.png"')
    save(page)
    before_reload = snapshot(page)
    disk = json.loads((isolated / 'storage' / 'projects' / f'{project_id}.json').read_text(encoding='utf-8'))
    assert disk['faces'] == before_reload['faces']
    assert disk['importedModelSnapshot']['rawOriginalFaces'] == imported['rawOriginalFaces']
    page.reload(wait_until='networkidle')
    page.locator('input[accept^=".pdo,.obj"]').wait_for(state='attached')
    expose_reader(page)
    loaded = snapshot(page)
    for key in ['faces', 'islands', 'objManufacturing', 'textureUrl', 'rawOriginalFaces']:
        assert loaded[key] == before_reload[key], key
    assert [f['texUV'] for f in loaded['faces']] == expected_uv
    assert [f['materialName'] for f in loaded['faces']] == ['quad-material', 'pent-material']
    assert loaded['rawOriginalFaces'] == imported['rawOriginalFaces']
    page.get_by_title('切缝与双向联动 (Step 2)', exact=True).click()
    page.get_by_role('button', name=re.compile(r'^全部\s*\(')).click()
    page.get_by_role('button', name='部件颜色', exact=True).click()
    page.get_by_role('button', name='原始模型', exact=True).hover()
    page.mouse.down()
    try:
        page.wait_for_function('window.__P4_READ_STATE__().isPreviewingOriginalModel && window.__P4_READ_STATE__().colorMode === "material" && window.__P4_READ_STATE__().selectedPartId === null && document.querySelectorAll(\'pattern[id^="face_tex_"]\').length === 5')
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        page.screenshot(path=str(fixture / 'p4-native-uv.png'))
        result['stages']['native_texture_render'] = {'visible_uv_triangle_patterns': 5, 'original_model_mode': True, 'material_mode': True, 'all_parts_selected': True}
        result['checks']['native_original_model_and_both_unfolded_polygons_render_with_all_uv_patterns_in_material_mode'] = True
    finally:
        page.mouse.up()
    result['native_uv_isolated_project_id'] = project_id
    result['checks']['native_quad_pentagon_all_uv_corners_materials_and_source_rings_survive_ui_unfold_texture_disk_reload'] = True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default='http://127.0.0.1:3104')
    parser.add_argument('--isolated-app', required=True)
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[2]
    isolated = Path(args.isolated_app).resolve()
    assert isolated != repo and isolated.name == 'app'
    assert 'paperforge-p4-browser-' in str(isolated)
    fixture = repo / 'backend' / 'tests' / 'fixtures' / 'qem_v1'
    result = {'page_errors': [], 'console_errors': [], 'checks': {}, 'stages': {}, 'workspace_responses': [],
              'previous_run_isolation_incident': {
                  'project_ids': ['e9ab011f6d704bfa', 'cd707c026ecae41a'],
                  'cause': 'TEMP Next launcher omitted subprocess cwd; workspace storage depended on inherited cwd.',
                  'temporary_project_storage_existed': False,
                  'real_project_content_read_for_verification': False,
                  'rollback_or_cleanup_performed': False,
                  'previous_isolation_claim_retracted': True,
                  'coordinator_confirmed_both_known_test_files_exist_in_repo_storage': True,
                  'last_active_risk': 'createDiskProject and saveDiskProject write last_active.txt; original value was not snapshotted and was not rolled back.'}}
    page = None
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True, args=['--enable-unsafe-swiftshader'])
            context = browser.new_context(viewport={'width': 1680, 'height': 1050}, device_scale_factor=1)
            preflight_response = context.request.get(args.url + '/api/p4-preflight')
            assert preflight_response.ok, preflight_response.status
            preflight = preflight_response.json()
            assert Path(preflight['cwd']).resolve() == isolated, preflight
            assert Path(preflight['storage']).resolve() == isolated / 'storage' / 'projects', preflight
            assert preflight['backend'] == 'http://127.0.0.1:8004', preflight
            result['isolation_preflight'] = preflight
            result['checks']['runtime_cwd_and_storage_preflight_passed_before_workspace_requests'] = True
            page = context.new_page()
            page.set_default_timeout(90000)
            page.on('pageerror', lambda error: result['page_errors'].append(str(error)))
            page.on('console', lambda message: result['console_errors'].append(message.text) if message.type == 'error' else None)
            page.on('response', lambda response: result['workspace_responses'].append({'method': response.request.method, 'url': response.url, 'status': response.status}) if '/api/workspace/' in response.url else None)
            page.on('requestfailed', lambda request: result.setdefault('failed_requests', []).append({'method': request.method, 'url': request.url, 'failure': request.failure}))
            created = context.request.post(args.url + '/api/workspace', data={'title': 'P4 isolated Chromium validation'})
            assert created.status == 201, created.text()
            project_id = created.json()['id']
            result['isolated_project_id'] = project_id
            assert (isolated / 'storage' / 'projects' / f'{project_id}.json').is_file()
            result['checks']['created_project_file_exists_in_verified_temp_storage'] = True
            page.goto(args.url + '/workspace/' + project_id, wait_until='networkidle', timeout=120000)
            page.locator('input[accept^=".pdo,.obj"]').wait_for(state='attached')
            expose_reader(page)
            with page.expect_response(lambda response: '/api/papercraft' in response.url and response.request.method == 'POST', timeout=120000) as pending:
                page.locator('input[accept^=".pdo,.obj"]').set_input_files(str(fixture / 'original.obj'))
            response = pending.value
            assert response.ok, response.text()
            backend = response.json()
            page.wait_for_function('window.__P4_READ_STATE__().faces.length === 1998 && !window.__P4_READ_STATE__().isProcessing')
            imported = snapshot(page)
            manifest = imported['objManufacturing']
            assert manifest['status'] == 'experimental_pending_network_review'
            assert len(manifest['patches']) == 364
            assert manifest['summary']['kind_counts'] == {'curved': 328, 'planar': 36}
            assert not imported['isUnfolded']
            assert page.get_by_text('OBJ 非破坏式候选面片分区', exact=True).is_visible()
            result['checks']['upload_preserves_working_geometry_and_experimental_candidates'] = True
            result['stages']['backend_first_unfold'] = geometry_checks(imported)
            original_identity = [{key: face.get(key) for key in ['id', 'vertices', 'vertexIndices', 'objSourceFaceId', 'objMetadata', 'texUV', 'materialName', 'patchId', 'patchKind']} for face in imported['faces']]
            page.screenshot(path=str(fixture / 'p4-import.png'))
            page.get_by_role('button', name='进入下一步：切缝编辑', exact=True).click()
            page.get_by_role('button', name=re.compile(r'生成 2D 展开纸样')).click()
            page.wait_for_function('window.__P4_READ_STATE__().isUnfolded')
            first = snapshot(page)
            result['stages']['frontend_unfold'] = geometry_checks(first)
            assert [{key: face.get(key) for key in original_identity[0]} for face in first['faces']] == original_identity
            assert first['objManufacturing'] == manifest
            result['checks']['frontend_unfold_preserves_candidate_identity_and_sources'] = True
            page.screenshot(path=str(fixture / 'p4-unfold.png'))
            page.get_by_role('button', name='重新展开', exact=True).click()
            page.wait_for_function('window.__P4_READ_STATE__().unfoldHistory.length === 1')
            renewed = snapshot(page)
            result['stages']['frontend_reunfold'] = geometry_checks(renewed)
            assert renewed['objManufacturing'] == manifest
            result['checks']['reunfold_records_history_without_losing_manifest'] = True
            result['not_tested'] = ['Manual seam UI: Step02Seams is not mounted in the actual Step 2 workspace; no reachable edge drawing or belly-seam button.']
            page.get_by_title('模型与材质导入 (Step 1)', exact=True).click()
            page.get_by_role('button', name='30cm', exact=True).click()
            page.wait_for_function('window.__P4_READ_STATE__().objManufacturing.status === "invalidated"')
            resized = snapshot(page)
            assert resized['objManufacturing']['invalidation_reason'] == 'model_dimensions_changed'
            assert len(resized['customSeamKeys']) == len(renewed['customSeamKeys'])
            result['checks']['size_change_invalidates_old_diagnostics'] = True
            page.locator('button[title^="撤销到上一步"]').click()
            restored = snapshot(page)
            assert restored['modelStats'] == renewed['modelStats']
            assert restored['customSeamKeys'] == renewed['customSeamKeys']
            assert restored['objManufacturing'] == manifest
            result['checks']['undo_restores_size_and_diagnostics'] = True
            page.get_by_title('模型与材质导入 (Step 1)', exact=True).click()
            page.get_by_role('button', name='40cm', exact=True).click()
            page.wait_for_function('window.__P4_READ_STATE__().modelStats.dimensionsMm.y === 400')
            page.get_by_title('切缝与双向联动 (Step 2)', exact=True).click()
            historical = snapshot(page)['unfoldHistory'][0]
            page.get_by_role('button', name=re.compile(r'^历史版本')).click()
            page.get_by_text(historical['version'], exact=True).click()
            recovered_history = snapshot(page)
            assert recovered_history['modelStats'] == historical['modelStats']
            assert recovered_history['customSeamKeys'] == historical['customSeamKeys']
            assert recovered_history['objManufacturing'] == historical['objManufacturing']
            result['checks']['history_restore_recovers_corresponding_size_and_seams'] = True
            page.get_by_title('模型与材质导入 (Step 1)', exact=True).click()
            png = texture_png()
            page.locator('input[accept=".mtl,.png,.jpg,.jpeg,.webp"]').set_input_files({'name': 'p4-texture.png', 'mimeType': 'image/png', 'buffer': png})
            page.wait_for_function('window.__P4_READ_STATE__().materialFileName === "p4-texture.png"')
            textured = snapshot(page)
            assert textured['textureUrl'].startswith('data:image/png;base64,')
            assert textured['objManufacturing'] == recovered_history['objManufacturing']
            save(page)
            before_reload = snapshot(page)
            disk_path = isolated / 'storage' / 'projects' / f'{project_id}.json'
            disk = json.loads(disk_path.read_text(encoding='utf-8'))
            for key in ['faces', 'islands', 'objManufacturing', 'customSeamKeys', 'customSeamSegments', 'modelStats', 'textureUrl']:
                assert disk[key] == before_reload[key], key
            page.reload(wait_until='networkidle')
            page.locator('input[accept^=".pdo,.obj"]').wait_for(state='attached')
            expose_reader(page)
            loaded = snapshot(page)
            for key in ['faces', 'islands', 'objManufacturing', 'customSeamKeys', 'customSeamSegments', 'modelStats', 'textureUrl']:
                assert loaded[key] == before_reload[key], key
            result['checks']['texture_and_project_disk_save_reload_preserve_all_candidate_data'] = True
            page.get_by_title('切缝与双向联动 (Step 2)', exact=True).click()
            page.screenshot(path=str(fixture / 'p4-reloaded.png'))
            result['backend_patch_diagnostics_count'] = len(backend.get('unfolded', {}).get('patch_unfold_diagnostics', []))
            review_native_uv(page, context, args.url, isolated, fixture, result)
            result['checks']['no_page_errors'] = not result['page_errors']
            result['checks']['no_console_errors'] = not result['console_errors']
            browser.close()
    except Exception as error:
        result['failure'] = {'type': type(error).__name__, 'message': str(error)}
        raise
    finally:
        result['isolation'] = {'project_storage': str(isolated / 'storage' / 'projects'),
                               'project_storage_exists': (isolated / 'storage' / 'projects').is_dir(),
                               'real_user_directories_read_for_hash': False,
                               'real_directory_before_after_hash_verified': False}
        result['expected_checks'] = ['runtime_cwd_and_storage_preflight_passed_before_workspace_requests',
            'created_project_file_exists_in_verified_temp_storage',
            'upload_preserves_working_geometry_and_experimental_candidates',
            'frontend_unfold_preserves_candidate_identity_and_sources',
            'reunfold_records_history_without_losing_manifest', 'size_change_invalidates_old_diagnostics',
            'undo_restores_size_and_diagnostics', 'history_restore_recovers_corresponding_size_and_seams',
            'texture_and_project_disk_save_reload_preserve_all_candidate_data',
            'native_quad_pentagon_all_uv_corners_materials_and_source_rings_survive_ui_unfold_texture_disk_reload',
            'no_page_errors', 'no_console_errors']
        if result.get('failed_requests'):
            result['response_body_cancellation_note'] = 'PUT net::ERR_ABORTED notifications may follow successful HTTP 200 responses when response.body.cancel() releases unused full-project bodies; inspect workspace_responses and independently verified disk/reload checks.'
        result['completed'] = 'failure' not in result and all(result['checks'].get(key) is True for key in result['expected_checks'])
        (fixture / 'p4-browser-result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    assert result['completed'], result
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
