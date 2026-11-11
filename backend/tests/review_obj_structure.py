import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright


def review_network(page, fixture, original, errors):
    expected = json.loads((fixture / 'network.json').read_text(encoding='utf-8'))
    page.reload(wait_until='networkidle')
    page.wait_for_function('window.__P0_REVIEW__ !== undefined')
    page.locator('#structurePanel > summary').click()
    page.locator('#traceStage').select_option('P2')
    assert page.evaluate('window.__P0_REVIEW__.traceReport') is None
    page.locator('#loadTrace').click()
    page.wait_for_function('window.__P0_REVIEW__.traceReport?.stage === "P2"')
    assert page.evaluate('window.__P0_REVIEW__.traceReport') == expected
    assert page.locator('#comparisonRows tr').count() == 8
    assert '未拟合连续曲线' in page.locator('#chainInfo').inner_text()
    page.locator('#showAllChains').check()
    count = expected['summary']['chain_classification_counts']['structure_candidate']
    assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.filter(object => object.isLine).length') == count
    for family in [entry['id'] for entry in expected['graph']['families']] + ['uncertain', 'all']:
        page.locator('#familyFilter').select_option(family)
        choices = [chain for chain in expected['chains'] if chain['classification'] == 'structure_candidate' and (family == 'all' or (chain['family_status'] != 'consistent' if family == 'uncertain' else chain['family'] == family and chain['family_status'] == 'consistent'))]
        assert page.locator('#chainSelect option').count() == len(choices)
        assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.filter(object => object.isLine).length') == len(choices)
    page.locator('#showField').check()
    assert page.evaluate('window.__P0_REVIEW__.fieldLayer.children[0].geometry.attributes.position.count') == 4 * sum(sample['status'] == 'supported' for sample in expected['field'])
    page.locator('[data-view="side"]').click()
    page.locator('#showAllChains').uncheck()
    page.locator('#wire').uncheck()
    page.locator('aside').evaluate('element => element.scrollTop = 0')
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    page.screenshot(path=str(fixture / 'network-field.png'))
    page.locator('#wire').check()
    page.locator('#showJunctions').check()
    page.locator('#showSingularities').check()
    assert page.evaluate('window.__P0_REVIEW__.graphLayer.children.map(object => object.geometry.attributes.position.count)') == [len(expected['graph']['junctions']), len(expected['singularities'])]
    page.locator('#networkDetails > summary').click()
    assert page.locator('#networkRows tr').count() == len(expected['graph']['junctions']) + len(expected['singularities'])
    target = page.evaluate('''() => {
        const {traceReport, points, camera} = window.__P0_REVIEW__;
        const rect = document.getElementById('view').getBoundingClientRect();
        const entry = traceReport.graph.junctions.find(entry => { const p = points[entry.vertex_id].clone().project(camera); return Math.abs(p.x) < .8 && Math.abs(p.y) < .8; });
        const p = points[entry.vertex_id].clone().project(camera);
        return {x: rect.x + (p.x + 1) * rect.width / 2, y: rect.y + (1 - p.y) * rect.height / 2};
    }''')
    page.mouse.move(target['x'], target['y'])
    assert 'P2' in page.locator('#hover').inner_text()
    page.locator('#showAllChains').uncheck()
    page.locator('#showField').uncheck()
    page.locator('#showJunctions').uncheck()
    page.locator('#showSingularities').uncheck()
    assert page.evaluate('window.__P0_REVIEW__.fieldLayer.children.length + window.__P0_REVIEW__.graphLayer.children.length') == 0
    page.locator('#pathSelect').select_option('4')
    ring = next(entry for entry in expected['evaluation']['references'] if entry['reference_id'] == 'body-transverse-ring')
    assert str(ring['best_chain_id']) == page.locator('#chainSelect').input_value()
    assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.find(object => object.isPoints).geometry.attributes.position.count') == len(ring['missed_edges'])
    page.locator('#networkDetails > summary').click()
    for name in ['top', 'side', 'rear_oblique']:
        page.locator(f'[data-view="{name}"]').click()
        page.locator('aside').evaluate('element => element.scrollTop = 0')
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        page.screenshot(path=str(fixture / f'network-{name}.png'))
    page.locator('[data-view="side"]').click()
    page.locator('#showAllChains').check()
    page.locator('#wire').uncheck()
    page.locator('aside').evaluate('element => element.scrollTop = 0')
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    page.screenshot(path=str(fixture / 'network-overview.png'))
    page.locator('#pathSelect').select_option('0')
    page.locator('#indices').fill('731, 267, 271, 524')
    page.locator('#indices').blur()
    assert '已编辑' in page.locator('#comparisonInfo').inner_text()
    page.locator('#traceStage').select_option('P1')
    assert page.evaluate('window.__P0_REVIEW__.traceReport') is None
    assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.length + window.__P0_REVIEW__.fieldLayer.children.length + window.__P0_REVIEW__.graphLayer.children.length') == 0
    assert page.locator('#familyFilter').is_disabled()
    for change in ['wrong-model', 'invalid-field', 'missing-features']:
        invalid = json.loads(json.dumps(expected))
        if change == 'wrong-model':
            invalid['model_sha256'] = 'wrong-model'
        elif change == 'invalid-field':
            invalid['field'][0]['vertex_id'] = 1001
        else:
            for chain in invalid['chains']:
                del chain['features']
        page.route('**/network.json', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(invalid)))
        page.locator('#traceStage').select_option('P2')
        page.locator('#loadTrace').click()
        page.wait_for_function('document.getElementById("traceInfo").textContent.includes("载入失败")')
        assert page.evaluate('window.__P0_REVIEW__.traceReport') is None
        assert page.locator('#chainSelect option').count() == 0
        assert page.locator('#chainSelect').is_disabled()
        assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.length + window.__P0_REVIEW__.fieldLayer.children.length + window.__P0_REVIEW__.graphLayer.children.length') == 0
        page.unroute('**/network.json')
        page.locator('#traceStage').select_option('P1')
    for status, body in [(404, 'missing'), (200, 'invalid-json')]:
        pending = []
        page.route('**/network.json', lambda route: pending.append(route))
        page.locator('#traceStage').select_option('P2')
        with page.expect_request('**/network.json'):
            page.locator('#loadTrace').click()
        page.locator('#traceStage').select_option('P1')
        assert len(pending) == 1
        page.locator('#loadTrace').click()
        page.wait_for_function('window.__P0_REVIEW__.traceReport !== null')
        previous = page.evaluate('window.__P0_REVIEW__.traceReport')
        previous_status = page.locator('#traceInfo').inner_text()
        error_count = len(errors)
        with page.expect_request_finished(lambda request: request.url.endswith('/network.json')):
            pending[0].fulfill(status=status, content_type='application/json', body=body)
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        assert page.evaluate('window.__P0_REVIEW__.traceReport') == previous
        assert page.locator('#traceInfo').inner_text() == previous_status
        if status == 404:
            assert errors[error_count:] == ['Failed to load resource: the server responded with a status of 404 (Not Found)']
            del errors[error_count:]
        else:
            assert len(errors) == error_count
        page.unroute('**/network.json')
    assert (fixture / 'references.json').read_bytes() == original
    return {'network_expected_http_failure_checked': True, 'network_invalid_report_leaves_no_partial_state': True, 'network_stale_failures_ignored': True, 'network_report_matches': True, 'network_family_filters': True, 'network_field_and_junction_layers': True, 'network_diagnostic_hover': True, 'network_stage_clears_previous': True, 'network_bad_data_blocked': True, 'network_reference_edits_invalidate_comparison': True}


def review_partitions(page, fixture, original, errors):
    expected = json.loads((fixture / 'partitions.json').read_text(encoding='utf-8'))
    page.reload(wait_until='networkidle')
    page.wait_for_function('window.__P0_REVIEW__ !== undefined')
    page.locator('#partitionPanel > summary').click()
    page.locator('#loadPartitions').click()
    page.wait_for_function('window.__P0_REVIEW__.partitionReport?.stage === "P3"')
    assert page.evaluate('window.__P0_REVIEW__.partitionReport') == expected
    assert page.locator('#patchSelect option').count() == expected['summary']['structured_patch_count']
    page.locator('#showPartitions').check()
    page.locator('#wire').uncheck()
    for variant in ['control', 'structured']:
        page.locator('#partitionVariant').select_option(variant)
        assert page.locator('#patchSelect option').count() == len(expected[variant]['patches'])
        assert page.locator('#patchRows tr').count() == len(expected[variant]['patches'])
        choices = [patch for patch in expected[variant]['patches'] if patch['guide_edge_ids']] if variant == 'structured' else expected[variant]['patches']
        patch = max(choices, key=lambda patch: patch['diagnostics']['area_mm2'])
        page.locator('#patchSelect').select_option(str(patch['id']))
        assert '未' in page.locator('#patchInfo').inner_text()
        assert page.evaluate('window.__P0_REVIEW__.partitionLayer.children.length') > 0
        page.locator('#showPatchGuides').check()
        if variant == 'structured':
            assert patch['guide_edge_ids']
            assert page.evaluate('window.__P0_REVIEW__.patchGuideLayer.children.reduce((count, object) => count + object.geometry.attributes.position.count, 0)') == 2 * len(patch['guide_edge_ids'])
        else:
            assert page.evaluate('window.__P0_REVIEW__.patchGuideLayer.children.length') == 0
        page.locator('[data-view="side"]').click()
        page.locator('aside').evaluate('element => element.scrollTop = 0')
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        page.screenshot(path=str(fixture / f'partitions-{variant}.png'))
    target = page.evaluate('''async () => {
        const THREE = await import('/node_modules/three/build/three.module.js');
        const {points, faces, camera} = window.__P0_REVIEW__;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap(point => point.toArray()), 3));
        geometry.setIndex(faces.flat());
        const material = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
        const mesh = new THREE.Mesh(geometry, material);
        mesh.updateMatrixWorld();
        const raycaster = new THREE.Raycaster();
        const rect = document.getElementById('view').getBoundingClientRect();
        for (const face of faces) {
            const p = points[face[0]].clone().add(points[face[1]]).add(points[face[2]]).divideScalar(3).project(camera);
            if (Math.abs(p.x) > .7 || Math.abs(p.y) > .7) continue;
            raycaster.setFromCamera(new THREE.Vector2(p.x, p.y), camera);
            const hit = raycaster.intersectObject(mesh)[0];
            if (!hit) continue;
            geometry.dispose(); material.dispose();
            return {x: rect.x + (p.x + 1) * rect.width / 2, y: rect.y + (1 - p.y) * rect.height / 2, face: hit.faceIndex};
        }
        throw new Error('No visible candidate face');
    }''')
    page.mouse.move(target['x'], target['y'])
    assert 'P3' in page.locator('#hover').inner_text()
    page.mouse.click(target['x'], target['y'])
    assert int(page.locator('#patchSelect').input_value()) == expected['structured']['face_patch_ids'][target['face']]
    previous_selection = page.locator('#patchSelect').input_value()
    previous_paths = page.evaluate('window.__P0_REVIEW__.state.paths')
    page.mouse.move(target['x'], target['y'])
    page.mouse.down()
    page.mouse.move(target['x'] + 40, target['y'] + 20, steps=6)
    page.mouse.up()
    assert page.locator('#patchSelect').input_value() == previous_selection
    assert page.evaluate('window.__P0_REVIEW__.state.paths') == previous_paths
    page.locator('#patchDetails > summary').click()
    page.locator('#patchRows tr').first.click()
    assert page.locator('#patchSelect').input_value() == '0'
    page.locator('#patchDetails > summary').click()
    for name in ['top', 'side', 'rear_oblique']:
        page.locator(f'[data-view="{name}"]').click()
        page.locator('aside').evaluate('element => element.scrollTop = 0')
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        page.screenshot(path=str(fixture / f'partitions-{name}.png'))
    page.locator('#showPartitions').uncheck()
    assert not page.evaluate('window.__P0_REVIEW__.partitionLayer.visible')
    page.locator('#showPartitions').check()
    page.locator('#clearPartitions').click()
    assert page.evaluate('window.__P0_REVIEW__.partitionReport') is None
    assert page.evaluate('window.__P0_REVIEW__.partitionLayer.children.length + window.__P0_REVIEW__.patchGuideLayer.children.length') == 0
    for change in ['wrong-model', 'duplicate-face', 'missing-diagnostics', 'invalid-boundary', 'invalid-control', 'missing-boundary', 'invalid-guide']:
        invalid = json.loads(json.dumps(expected))
        if change == 'wrong-model':
            invalid['model_sha256'] = 'wrong-model'
        elif change == 'duplicate-face':
            invalid['structured']['patches'][1]['face_ids'].append(invalid['structured']['patches'][0]['face_ids'][0])
        elif change == 'missing-diagnostics':
            del invalid['structured']['patches'][0]['diagnostics']['area_mm2']
        elif change == 'invalid-boundary':
            invalid['structured']['patches'][0]['boundary_loops'][0]['vertex_ids'][0] = 1001
        elif change == 'missing-boundary':
            invalid['structured']['patches'][0]['boundary_loops'] = []
            invalid['structured']['patches'][0]['diagnostics']['boundary_component_count'] = 0
        elif change == 'invalid-guide':
            patch = invalid['structured']['patches'][0]
            patch['guide_edge_ids'].append(patch['boundary_loops'][0]['edge_ids'][0])
        else:
            invalid['control']['face_patch_ids'][0] = len(invalid['control']['patches'])
        page.route('**/partitions.json', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(invalid)))
        page.locator('#loadPartitions').click()
        page.wait_for_function('document.getElementById("partitionInfo").textContent.includes("载入失败")')
        assert page.evaluate('window.__P0_REVIEW__.partitionReport') is None
        assert page.locator('#patchSelect option').count() == 0
        assert page.locator('#patchSelect').is_disabled()
        assert page.evaluate('window.__P0_REVIEW__.partitionLayer.children.length + window.__P0_REVIEW__.patchGuideLayer.children.length') == 0
        page.unroute('**/partitions.json')
    for status, body in [(200, 'invalid-json'), (200, json.dumps(expected)), (404, 'missing')]:
        pending = []

        def delayed_then_current(route):
            if not pending:
                pending.append(route)
            else:
                route.fulfill(status=200, content_type='application/json', body=json.dumps(expected))

        page.route('**/partitions.json', delayed_then_current)
        with page.expect_request('**/partitions.json'):
            page.locator('#loadPartitions').click()
        page.locator('#clearPartitions').click()
        page.locator('#loadPartitions').click()
        page.wait_for_function('window.__P0_REVIEW__.partitionReport?.stage === "P3"')
        previous_status = page.locator('#partitionInfo').inner_text()
        error_count = len(errors)
        with page.expect_request_finished(lambda request: request.url.endswith('/partitions.json')):
            pending[0].fulfill(status=status, content_type='application/json', body=body)
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        assert page.evaluate('window.__P0_REVIEW__.partitionReport') == expected
        assert page.locator('#partitionInfo').inner_text() == previous_status
        if status == 404:
            assert errors[error_count:] == ['Failed to load resource: the server responded with a status of 404 (Not Found)']
            del errors[error_count:]
        else:
            assert len(errors) == error_count
        page.unroute('**/partitions.json')
    page.locator('[data-view="side"]').click()
    reference_length = len(page.evaluate('window.__P0_REVIEW__.state.paths[0].vertex_ids'))
    page.keyboard.down('Shift')
    page.mouse.click(target['x'], target['y'])
    page.keyboard.up('Shift')
    assert len(page.evaluate('window.__P0_REVIEW__.state.paths[0].vertex_ids')) == reference_length + 1
    assert page.evaluate('window.__P0_REVIEW__.state.paths[0].review_status') == 'candidate'
    assert not page.evaluate('Boolean(window.__P0_REVIEW__.state.approval)')
    assert page.evaluate('window.__P0_REVIEW__.partitionReport') == expected
    page.locator('#clearPartitions').click()
    assert page.evaluate('window.__P0_REVIEW__.state.paths[0].review_status') == 'candidate'
    assert (fixture / 'references.json').read_bytes() == original
    return {'partition_report_matches': True, 'partition_variants_and_table': True, 'partition_face_click_and_hover': True, 'partition_drag_does_not_select': True, 'partition_shift_keeps_reference_editing': True, 'partition_guides_and_visibility': True, 'partition_bad_reports_cleared': True, 'partition_stale_success_and_failures_ignored': True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base-url', default='http://127.0.0.1:8766')
    args = parser.parse_args()
    fixture = Path(__file__).parent / 'fixtures' / 'qem_v1'
    url = args.base_url.rstrip('/') + '/backend/tests/fixtures/qem_v1/review.html'
    original = (fixture / 'references.json').read_bytes()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=['--enable-webgl', '--use-angle=swiftshader'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
        page.goto(url, wait_until='networkidle')
        page.wait_for_function('window.__P0_REVIEW__ !== undefined')
        assert page.evaluate('window.__P0_REVIEW__.state.paths.length') == 8
        assert page.evaluate('window.__P0_REVIEW__.state.paths.every(path => !window.__P0_REVIEW__.pathError(path) && path.review_status === "confirmed" && path.reviewed_by === "user" && path.review_method === "conversation")')
        assert '已确认 8 条' in page.locator('#status').inner_text()
        with page.expect_download() as reviewed:
            page.locator('#export').click()
        confirmed = json.loads(Path(reviewed.value.path()).read_text(encoding='utf-8'))
        assert confirmed == json.loads(original)
        for name in ['top', 'side', 'rear_oblique']:
            page.locator(f'[data-view="{name}"]').click()
            page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            page.screenshot(path=str(fixture / f'review-{name}.png'))
        page.locator('#pathSelect').select_option('5')
        assert '734' in page.locator('#indices').input_value()
        page.locator('#showIds').check()
        page.locator('#wire').uncheck()
        page.locator('#wire').check()
        page.locator('#showIds').uncheck()
        page.locator('#indices').fill('0, 1001')
        page.locator('#indices').blur()
        assert page.locator('#confirm').is_disabled()
        page.locator('#export').click()
        assert '存在空线或非法路径' in page.locator('#status').inner_text()
        page.reload(wait_until='networkidle')
        page.wait_for_function('window.__P0_REVIEW__ !== undefined')
        page.locator('#indices').fill('731, 267, 271, 524')
        page.locator('#indices').blur()
        assert page.locator('#confirm').is_enabled()
        assert '已确认 7 条' in page.locator('#status').inner_text()
        with page.expect_download() as pending:
            page.locator('#export').click()
        exported = json.loads(Path(pending.value.path()).read_text(encoding='utf-8'))
        assert exported['annotation_status'] == 'awaiting_user_review'
        assert 'approval' not in exported
        changed = exported['paths'][0]
        assert changed['vertex_ids'] == [731, 267, 271, 524]
        assert changed['review_status'] == 'candidate'
        assert 'reviewed_by' not in changed and 'review_method' not in changed
        assert exported['paths'][1:] == confirmed['paths'][1:]
        page.reload(wait_until='networkidle')
        page.wait_for_function('window.__P0_REVIEW__ !== undefined')
        assert page.evaluate('Boolean(window.__P0_REVIEW__.state.approval)')
        page.locator('#import').set_input_files({'name': 'pending.json', 'mimeType': 'application/json', 'buffer': json.dumps(exported).encode()})
        page.wait_for_function('document.getElementById("status").textContent.includes("已确认 7 条")')
        assert page.evaluate('window.__P0_REVIEW__.state.paths') == exported['paths']
        assert page.evaluate('window.__P0_REVIEW__.state.annotation_status') == 'awaiting_user_review'
        assert not page.evaluate('Boolean(window.__P0_REVIEW__.state.approval)')
        exported['model_sha256'] = 'wrong-model'
        page.locator('#import').set_input_files({'name': 'wrong.json', 'mimeType': 'application/json', 'buffer': json.dumps(exported).encode()})
        page.wait_for_function('document.getElementById("status").textContent.includes("导入失败")')
        assert page.evaluate('window.__P0_REVIEW__.state.paths') == exported['paths']
        page.reload(wait_until='networkidle')
        page.wait_for_function('window.__P0_REVIEW__ !== undefined')
        page.locator('#new').click()
        assert page.evaluate('window.__P0_REVIEW__.state.paths.length') == 9
        assert not page.evaluate('Boolean(window.__P0_REVIEW__.state.approval)')
        assert page.evaluate('window.__P0_REVIEW__.state.annotation_status') == 'awaiting_user_review'
        page.reload(wait_until='networkidle')
        page.wait_for_function('window.__P0_REVIEW__ !== undefined')
        assert page.evaluate('window.__P0_REVIEW__.state.paths') == confirmed['paths']
        assert (fixture / 'references.json').read_bytes() == original
        expected = json.loads((fixture / 'structure.json').read_text(encoding='utf-8'))
        page.locator('#structurePanel > summary').click()
        page.locator('#loadTrace').click()
        page.wait_for_function('window.__P0_REVIEW__.traceReport !== null')
        assert page.evaluate('window.__P0_REVIEW__.traceReport') == expected
        assert page.locator('#comparisonRows tr').count() == 8
        assert '命中 4/4' in page.locator('#comparisonInfo').inner_text()
        assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.length') == 1
        page.locator('#showAllChains').check()
        assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.length') == expected['summary']['chain_classification_counts']['structure_candidate']
        page.locator('#showAllChains').uncheck()
        page.locator('#pathSelect').select_option('4')
        ring = next(entry for entry in expected['evaluation']['references'] if entry['reference_id'] == 'body-transverse-ring')
        assert str(ring['best_chain_id']) == page.locator('#chainSelect').input_value()
        assert page.evaluate('window.__P0_REVIEW__.traceLayer.children.find(object => object.isPoints).geometry.attributes.position.count') == len(ring['missed_edges'])
        page.locator('#showTrace').uncheck()
        assert not page.evaluate('window.__P0_REVIEW__.traceLayer.visible')
        page.locator('#showTrace').check()
        for category in ['uncertain', 'short_fragment', 'diagonal_like', 'all', 'structure_candidate']:
            page.locator('#chainFilter').select_option(category)
            count = len(expected['chains']) if category == 'all' else sum(chain['classification'] == category for chain in expected['chains'])
            assert page.locator('#chainSelect option').count() == count
            assert page.locator('#chainSelect').is_disabled() == (count == 0)
            if not count:
                assert '当前类别无边链' in page.locator('#chainInfo').inner_text()
        for name in ['top', 'side', 'rear_oblique']:
            page.locator(f'[data-view="{name}"]').click()
            page.locator('aside').evaluate('element => element.scrollTop = 0')
            page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            page.screenshot(path=str(fixture / f'structure-{name}.png'))
        target = page.evaluate('''() => {
            const {traceReport, points, camera} = window.__P0_REVIEW__;
            const chain = traceReport.chains.find(entry => entry.id === Number(document.getElementById('chainSelect').value));
            const rect = document.getElementById('view').getBoundingClientRect();
            const point = points[chain.vertex_ids[0]].clone().add(points[chain.vertex_ids[1]]).multiplyScalar(.5).project(camera);
            return {x: rect.x + (point.x + 1) * rect.width / 2, y: rect.y + (1 - point.y) * rect.height / 2, id: chain.id};
        }''')
        page.mouse.move(target['x'], target['y'])
        assert f"自动边链 #{target['id']}" in page.locator('#hover').inner_text()
        page.locator('#pathSelect').select_option('0')
        page.locator('#indices').fill('731, 267, 271, 524')
        page.locator('#indices').blur()
        assert '已编辑' in page.locator('#comparisonInfo').inner_text()
        page.locator('#comparisonDetails > summary').click()
        assert '已失效' in page.locator('#comparisonRows tr').first.inner_text(), page.locator('#comparisonRows tr').first.text_content()
        page.reload(wait_until='networkidle')
        page.wait_for_function('window.__P0_REVIEW__ !== undefined')
        wrong_trace = dict(expected, model_sha256='wrong-model')
        page.route('**/structure.json', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(wrong_trace)))
        page.locator('#structurePanel > summary').click()
        page.locator('#loadTrace').click()
        page.wait_for_function('document.getElementById("traceInfo").textContent.includes("载入失败")')
        assert page.evaluate('window.__P0_REVIEW__.traceReport') is None
        page.unroute('**/structure.json')
        assert (fixture / 'references.json').read_bytes() == original
        network_checks = review_network(page, fixture, original, errors)
        partition_checks = review_partitions(page, fixture, original, errors)
        assert not errors, errors
        print(json.dumps({**network_checks, **partition_checks, 'reference_paths': 8, 'user_confirmed': 8, 'fixed_views': 3, 'confirmed_export_preserved': True, 'invalid_path_blocked': True, 'edit_invalidates_approval': True, 'pending_export_preserved': True, 'import_invalidates_old_approval': True, 'new_path_invalidates_approval': True, 'wrong_model_import_blocked': True, 'fixture_annotations_unchanged': True, 'trace_report_matches': True, 'trace_filters_and_hover': True, 'missed_edge_markers': True, 'edited_reference_invalidates_comparison': True, 'wrong_trace_model_blocked': True, 'page_errors': errors}))
        browser.close()


if __name__ == '__main__':
    main()
