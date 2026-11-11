import argparse
import hashlib
import json
import math
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import sync_playwright


SOURCES = [
    'src/types/model.ts', 'src/utils/objPatches.ts', 'src/utils/modelLoader.ts',
    'src/utils/objInspection.ts', 'src/store/useEditorStore.ts',
    'src/components/workbench/WorkspaceView.tsx',
    'src/components/workbench/Step01Import.tsx',
    'src/components/workbench/Step02Seams.tsx',
    'src/components/workbench/ObjInspectionPanel.tsx',
    'src/components/3d/LowPolyMesh.tsx', 'src/components/3d/ThreeCanvas.tsx',
    'src/components/2d/UnfoldedCanvas.tsx',
    'src/lib/projectStorage.ts', 'src/app/api/workspace/[id]/route.ts',
]
EXPECTED = [
    'runtime_preflight_before_workspace_access', 'production_source_copy_hashes_match',
    'new_project_exists_only_in_verified_temp_storage',
    'discoverable_import_counts_and_experimental_status',
    'inspection_modes_do_not_modify_geometry_or_seams',
    'structure_edge_dropdown_and_diagnostics', 'structure_edge_mouse_selection',
    'candidate_mouse_selection_3d', 'frontend_unfold_preserves_identity_and_manifest',
    'candidate_selection_highlights_all_members_across_islands',
    'structure_edge_selection_highlights_both_2d_uses_without_changing_edges',
    'candidate_mouse_selection_2d', 'actual_belly_seam_control_and_reason',
    'reunfold_preserves_manual_seams_and_manifest', 'clear_seams_and_undo_restore',
    'size_invalidation_disables_stale_overlays_and_undo_restores',
    'material_and_original_preview_do_not_show_stale_overlays',
    'manual_save_disk_reload_preserves_data_and_resets_inspection',
    'no_page_errors', 'no_console_errors',
]


@contextmanager
def capture_browser_failure(result, fixture, get_page):
    with sync_playwright() as playwright:
        try:
            yield playwright
        except Exception:
            page = get_page()
            if page is not None:
                try:
                    page.screenshot(path=str(fixture / 'p5-failure.png'))
                    result['failure_ui'] = page.get_by_test_id('obj-inspection-panel').inner_text(timeout=5000)
                    result['failure_state'] = page.evaluate('''() => {const s=window.__P5_READ__();return {activeStep:s.activeStep,mode:s.objInspectionMode,edge:s.objInspectionEdgeId,face:s.selectedFaceId,status:s.statusMessage}}''')
                except Exception:
                    pass
            raise


def expose_reader(page):
    page.evaluate('''() => {
      let req;
      window.webpackChunk_N_E.push([[`p5-reader-${Date.now()}`], {}, r => { req = r; }]);
      const id = Object.keys(req.m).find(id => id.includes('/src/store/useEditorStore.ts'));
      if (!id) throw new Error('Editor store module not found');
      window.__P5_READ__ = () => req(id).useEditorStore.getState();
      window.__P5_FIBER_READ__ = () => {
        for (const id of Object.keys(req.m).filter(id => id.includes('@react-three') && id.includes('fiber'))) {
          const roots = req(id)._roots;
          if (!roots) continue;
          for (const { store } of roots.values()) {
            const state = store?.getState();
            const canvas = state?.gl?.domElement;
            if (canvas?.isConnected && canvas.getBoundingClientRect().width > 0 && state.scene.children.length) return state;
          }
        }
        throw new Error('Visible R3F root is not ready');
      };
    }''')


def snapshot(page):
    return page.evaluate('''() => {
      const s=window.__P5_READ__();
      return JSON.parse(JSON.stringify({faces:s.faces,islands:s.islands,parts:s.parts,
        objManufacturing:s.objManufacturing,modelStats:s.modelStats,
        customSeamKeys:s.customSeamKeys,customSeamSegments:s.customSeamSegments,
        unfoldHistory:s.unfoldHistory,isUnfolded:s.isUnfolded,statusMessage:s.statusMessage,
        activeStep:s.activeStep,objInspectionMode:s.objInspectionMode,
        objInspectionEdgeId:s.objInspectionEdgeId,selectedFaceId:s.selectedFaceId,
        selectedPartId:s.selectedPartId,textureUrl:s.textureUrl,
        isPreviewingOriginalModel:s.isPreviewingOriginalModel,colorMode:s.colorMode}));
    }''')


def identity(state):
    return [{key: face.get(key) for key in ['id', 'vertices', 'vertexIndices',
             'objSourceFaceId', 'objMetadata', 'texUV', 'materialName', 'patchId', 'patchKind']}
            for face in state['faces']]


def geometry_metrics(state):
    faces, islands = state['faces'], state['islands']
    assigned = [fid for island in islands for fid in island['faceIds']]
    assert len(assigned) == len(faces) == len(set(assigned))
    errors = []
    for face in faces:
        assert len(face['vertices']) == len(face['uv2D'])
        if face.get('patchKind') != 'curved':
            continue
        for i, vertex in enumerate(face['vertices']):
            j = (i + 1) % len(face['vertices'])
            errors.append(abs(math.dist(vertex, face['vertices'][j]) * (250 / 2.4)
                              - math.dist(face['uv2D'][i], face['uv2D'][j]) / 1.48))
    maximum = max(errors, default=0)
    assert maximum < 0.011, maximum
    return {'working_faces': len(faces), 'candidate_count': len({(f['partId'], f.get('patchId')) for f in faces}),
            'island_count': len(islands), 'max_curved_edge_error_mm': maximum,
            'manual_seam_corner_count': sum(f.get('unfoldCutReasons', []).count('manual_seam') for f in faces)}


def mode(page, label, value):
    button = page.get_by_test_id('obj-inspection-panel').get_by_role('button', name=label, exact=True)
    button.click()
    assert button.get_attribute('aria-pressed') == 'true'
    page.wait_for_function('(value) => window.__P5_READ__().objInspectionMode === value', arg=value)


def screenshot(page, fixture, name):
    page.screenshot(path=str(fixture / f'p5-{name}.png'))


def assert_3d_model_rendered(page):
    page.wait_for_function('''() => {
      try {
        const r = window.__P5_FIBER_READ__();
        let rendered = false;
        r.scene.traverse(o => {
          if (o.isMesh && o.__r3f?.handlers?.onClick && o.geometry?.attributes?.position?.count > 0) rendered = true;
        });
        return rendered;
      } catch { return false; }
    }''')
    assert page.get_by_text('WebGL 渲染上下文守护生效', exact=True).count() == 0


def visible_3d_targets(page, structure=False):
    page.wait_for_function('''() => {
      try { return Boolean(window.__P5_FIBER_READ__().scene.children.length); }
      catch { return false; }
    }''')
    return page.evaluate('''(structure) => {
      const s=window.__P5_READ__(), r=window.__P5_FIBER_READ__();
      const canvas=r.gl.domElement, box=canvas.getBoundingClientRect();
      r.scene.updateMatrixWorld(true); r.camera.updateMatrixWorld(true);
      const meshes=[];
      r.scene.traverse(o => { if(o.isMesh && o.__r3f?.handlers?.onClick && o.geometry?.attributes?.position) meshes.push(o); });
      const ray=new r.raycaster.constructor();
      const result=[];
      const candidates=structure ? s.objManufacturing.edges.filter(e=>['structural_boundary','structure_guide'].includes(e.role)) : s.faces;
      for(const entry of candidates) {
        let p, expected, face;
        if(structure) {
          face=s.faces.find(f=>entry.face_ids.includes(f.id-1) && entry.vertex_ids.every(v=>f.vertexIndices.includes(v)));
          if(!face) continue;
          const a=face.vertices[face.vertexIndices.indexOf(entry.vertex_ids[0])];
          const b=face.vertices[face.vertexIndices.indexOf(entry.vertex_ids[1])];
          p=r.camera.position.clone().set((a[0]+b[0])/2,(a[1]+b[1])/2-.15,(a[2]+b[2])/2);
          expected=entry.id;
        } else {
          face=entry;
          if(face.id===s.selectedFaceId) continue;
          const sum=face.vertices.reduce((a,v)=>a.map((x,i)=>x+v[i]),[0,0,0]);
          p=r.camera.position.clone().set(sum[0]/face.vertices.length,sum[1]/face.vertices.length-.15,sum[2]/face.vertices.length);
          expected=face.id;
        }
        const q=p.clone().project(r.camera);
        if(Math.abs(q.x)>.8 || Math.abs(q.y)>.7 || q.z>1) continue;
        ray.setFromCamera(new r.pointer.constructor(q.x,q.y),r.camera);
        const hit=ray.intersectObjects(meshes,false)[0];
        if(!hit || hit.point.distanceTo(p)>.002) continue;
        const x=box.x+(q.x+1)*box.width/2, y=box.y+(1-q.y)*box.height/2;
        const element=document.elementFromPoint(x,y);
        if(element!==canvas) continue;
        result.push({x,y,expected,faceId:face.id});
        if(result.length>=40) break;
      }
      return result;
    }''', structure)


def click_3d(page, structure=False):
    targets = visible_3d_targets(page, structure)
    assert targets, 'No visible 3D test targets'
    for target in targets:
        page.mouse.click(target['x'], target['y'])
        current = snapshot(page)
        if (current['objInspectionEdgeId'] if structure else current['selectedFaceId']) == target['expected']:
            return target
    raise AssertionError('3D mouse targets did not select their expected edge/face')


def click_2d(page):
    targets = page.evaluate('''() => {
      const s=window.__P5_READ__(), result=[];
      for(const polygon of document.querySelectorAll('g[data-island-id] > polygon')) {
        const points=polygon.getAttribute('points');
        const face=s.faces.find(f=>f.uv2D.map(p=>p.join(',')).join(' ')===points && f.id!==s.selectedFaceId);
        if(!face) continue;
        const center=polygon.ownerSVGElement.createSVGPoint();
        center.x=face.uv2D.reduce((a,p)=>a+p[0],0)/face.uv2D.length;
        center.y=face.uv2D.reduce((a,p)=>a+p[1],0)/face.uv2D.length;
        const screen=center.matrixTransform(polygon.getScreenCTM());
        if(document.elementFromPoint(screen.x,screen.y)!==polygon) continue;
        result.push({x:screen.x,y:screen.y,id:face.id});
        if(result.length>=20) break;
      }
      return result;
    }''')
    assert targets, 'No visible 2D face targets'
    for target in targets:
        page.mouse.click(target['x'], target['y'])
        if snapshot(page)['selectedFaceId'] == target['id']:
            return target
    raise AssertionError('2D mouse target did not select expected face')


def save(page):
    page.wait_for_function('!window.__P5_READ__().isDiskSaving', timeout=180000)
    with page.expect_response(lambda response: '/api/workspace/' in response.url and response.request.method == 'PUT', timeout=180000) as pending:
        page.get_by_role('button', name='保存工程', exact=True).click()
    assert pending.value.ok
    page.wait_for_function('window.__P5_READ__().isDiskSynced && !window.__P5_READ__().isDiskSaving', timeout=180000)


def inspect_r3f(args):
    isolated = Path(args.isolated_app).resolve()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=['--enable-unsafe-swiftshader'])
        context = browser.new_context(viewport={'width': 1680, 'height': 1050})
        preflight = context.request.get(args.url + '/api/p4-preflight').json()
        assert Path(preflight['cwd']).resolve() == isolated
        assert Path(preflight['storage']).resolve() == isolated / 'storage/projects'
        assert preflight['backend'] == 'http://127.0.0.1:8004'
        page = context.new_page()
        page.goto(args.url + '/workspace/' + args.inspect_r3f, wait_until='networkidle', timeout=120000)
        page.locator('canvas').wait_for()
        data = page.evaluate('''() => {
          let req;
          window.webpackChunk_N_E.push([['p5-root-diag-'+Date.now()],{},r=>req=r]);
          const canvas=document.querySelector('canvas');
          const fiberKey=Object.keys(canvas).find(k=>k.startsWith('__reactFiber'));
          const chain=[];
          let node=canvas[fiberKey];
          while(node && chain.length<20) {
            const hooks=[];let hook=node.memoizedState;
            while(hook && hooks.length<12) {const value=hook.memoizedState;hooks.push({type:typeof value,keys:value&&typeof value==='object'?Object.keys(value).slice(0,12):null,currentKeys:value?.current&&typeof value.current==='object'?Object.keys(value.current).slice(0,12):null});hook=hook.next;}
            chain.push({name:node.type?.name,tag:node.tag,props:Object.keys(node.memoizedProps||{}),hooks});node=node.return;
          }
          return {canvasKeys:Object.keys(canvas),canvasR3f:canvas.__r3f?Object.keys(canvas.__r3f):null,chain,
            modules:Object.keys(req.m).filter(id=>id.includes('fiber')||id.includes('three')||id.includes('/3d/')).map(id=>{
              const module=req(id);
              return {id,keys:Object.keys(module),roots:module._roots?[...module._roots].map(([key,value])=>({tag:key.tagName,keys:Object.keys(value),same:key===canvas,storeKeys:value.store?Object.keys(value.store):null})):null};
            })};
        }''')
        fixture = Path(__file__).resolve().parent / 'fixtures/qem_v1'
        (fixture / 'p5-r3f-diagnostic.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        page.screenshot(path=str(fixture / 'p5-first-run-render.png'))
        print(json.dumps(data, ensure_ascii=False, indent=2))
        browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default='http://127.0.0.1:3104')
    parser.add_argument('--isolated-app', required=True)
    parser.add_argument('--inspect-r3f')
    args = parser.parse_args()
    if args.inspect_r3f:
        inspect_r3f(args)
        return
    repo = Path(__file__).resolve().parents[2]
    isolated = Path(args.isolated_app).resolve()
    assert isolated != repo and isolated.name == 'app' and 'paperforge-p4-browser-' in str(isolated)
    fixture = repo / 'backend/tests/fixtures/qem_v1'
    result = {'checks': {}, 'stages': {}, 'page_errors': [], 'console_errors': [],
              'workspace_responses': [], 'failed_requests': [], 'expected_checks': EXPECTED}
    page = None
    try:
        with capture_browser_failure(result, fixture, lambda: page) as playwright:
            browser = playwright.chromium.launch(headless=True, args=['--enable-unsafe-swiftshader'])
            context = browser.new_context(viewport={'width': 1680, 'height': 1050}, device_scale_factor=1)
            response = context.request.get(args.url + '/api/p4-preflight')
            assert response.ok
            preflight = response.json()
            assert Path(preflight['cwd']).resolve() == isolated, preflight
            assert Path(preflight['storage']).resolve() == isolated / 'storage/projects', preflight
            assert preflight['backend'] == 'http://127.0.0.1:8004', preflight
            result['isolation_preflight'] = preflight
            result['checks']['runtime_preflight_before_workspace_access'] = True
            hashes = {}
            for relative in SOURCES:
                source, dest = repo / relative, isolated / relative
                assert source.is_file() and dest.parent.is_dir(), relative
                dest.write_bytes(source.read_bytes())
                sha = hashlib.sha256(source.read_bytes()).hexdigest()
                assert hashlib.sha256(dest.read_bytes()).hexdigest() == sha
                hashes[relative] = sha
            result['source_hashes'] = hashes
            result['checks']['production_source_copy_hashes_match'] = True
            created = context.request.post(args.url + '/api/workspace', data={'title': 'P5 isolated real UI validation'})
            assert created.status == 201, created.text()
            project_id = created.json()['id']
            result['isolated_project_id'] = project_id
            disk_path = isolated / 'storage/projects' / f'{project_id}.json'
            assert disk_path.is_file()
            result['checks']['new_project_exists_only_in_verified_temp_storage'] = True
            page = context.new_page()
            page.set_default_timeout(90000)
            page.on('pageerror', lambda error: result['page_errors'].append(error.stack or str(error)))
            page.on('console', lambda message: result['console_errors'].append(message.text) if message.type == 'error' else None)
            page.on('response', lambda response: result['workspace_responses'].append({'method': response.request.method, 'url': response.url, 'status': response.status}) if '/api/workspace/' in response.url else None)
            page.on('requestfailed', lambda request: result['failed_requests'].append({'method': request.method, 'url': request.url, 'failure': request.failure}))
            page.goto(args.url + '/workspace/' + project_id, wait_until='networkidle', timeout=120000)
            page.locator('input[accept^=".pdo,.obj"]').wait_for(state='attached')
            expose_reader(page)
            with page.expect_response(lambda response: '/api/papercraft' in response.url and response.request.method == 'POST', timeout=180000) as pending:
                page.locator('input[accept^=".pdo,.obj"]').set_input_files({'name': 'qem-v1.obj', 'mimeType': 'text/plain', 'buffer': (fixture / 'original.obj').read_bytes()})
            assert pending.value.ok, pending.value.text()
            page.wait_for_function('window.__P5_READ__().faces.length===1998 && !window.__P5_READ__().isProcessing')
            imported = snapshot(page)
            manifest, original = imported['objManufacturing'], identity(imported)
            assert manifest['status'] == 'experimental_pending_network_review' and len(manifest['patches']) == 364
            assert not imported['isUnfolded']
            panel = page.get_by_test_id('obj-inspection-panel')
            assert panel.get_by_role('heading', name='OBJ 面片识别', exact=True).is_visible()
            assert page.get_by_test_id('obj-working-count').inner_text() == '1,998'
            assert page.get_by_test_id('obj-candidate-count').inner_text() == '364'
            assert page.get_by_test_id('obj-island-count').inner_text() == '0'
            assert '尚待人工核对' in panel.inner_text() and '不是概率' in panel.inner_text()
            result['checks']['discoverable_import_counts_and_experimental_status'] = True
            screenshot(page, fixture, 'import')
            for label, value in [('原网格', 'mesh'), ('结构线', 'structure'), ('候选分区', 'patches'), ('关闭检查', 'off')]:
                mode(page, label, value)
                current = snapshot(page)
                assert identity(current) == original and current['customSeamKeys'] == imported['customSeamKeys']
            result['checks']['inspection_modes_do_not_modify_geometry_or_seams'] = True
            mode(page, '结构线', 'structure')
            structure_edge = next(e for e in manifest['edges'] if e['role'] == 'structural_boundary')
            page.get_by_label('选择结构边', exact=True).select_option(str(structure_edge['id']))
            assert snapshot(page)['objInspectionEdgeId'] == structure_edge['id']
            assert page.get_by_test_id('obj-edge-diagnostics').is_visible()
            assert '0 起始' in page.get_by_test_id('obj-edge-diagnostics').inner_text()
            result['checks']['structure_edge_dropdown_and_diagnostics'] = True
            screenshot(page, fixture, 'structure-edge')
            result['stages']['structure_mouse_target'] = click_3d(page, True)
            result['checks']['structure_edge_mouse_selection'] = True
            mode(page, '候选分区', 'patches')
            result['stages']['candidate_3d_mouse_target'] = click_3d(page)
            assert page.get_by_label('选择候选面片', exact=True).input_value()
            result['checks']['candidate_mouse_selection_3d'] = True
            page.get_by_role('button', name='进入下一步：切缝编辑', exact=True).click()
            page.get_by_role('button', name='立即生成 2D 展开纸样', exact=True).click()
            page.wait_for_function('window.__P5_READ__().isUnfolded && !window.__P5_READ__().isProcessing')
            unfolded = snapshot(page)
            assert identity(unfolded) == original and unfolded['objManufacturing'] == manifest
            result['stages']['frontend_unfold'] = geometry_metrics(unfolded)
            result['checks']['frontend_unfold_preserves_identity_and_manifest'] = True
            mode(page, '候选分区', 'patches')
            groups = {}
            for face in unfolded['faces']:
                groups.setdefault((face['partId'], face['patchId']), []).append(face)
            key, members = max(groups.items(), key=lambda item: (len({f['islandId'] for f in item[1]}), len(item[1])))
            assert len({f['islandId'] for f in members}) > 1
            page.get_by_label('选择候选面片', exact=True).select_option(f'{key[0]}:{key[1]}')
            expected = {}
            for face in members:
                expected[str(face['islandId'])] = expected.get(str(face['islandId']), 0) + 1
            actual = page.locator('g[data-island-id][data-selected-patch-member-count]').evaluate_all('els=>Object.fromEntries(els.filter(e=>Number(e.dataset.selectedPatchMemberCount)>0).map(e=>[e.dataset.islandId,Number(e.dataset.selectedPatchMemberCount)]))')
            assert actual == expected, {'actual': actual, 'expected': expected}
            page.get_by_test_id('obj-selected-members').locator('summary').click()
            for face in members:
                assert f'#{face["id"]}' in page.get_by_test_id('obj-selected-members').inner_text()
            page.get_by_text('当前切口与追加开口原因', exact=True).click()
            assert '唯一边数' in panel.inner_text()
            result['stages']['cross_island_candidate'] = {'patch': key[1], 'part': key[0], 'members': [f['id'] for f in members], 'island_member_counts': expected}
            result['checks']['candidate_selection_highlights_all_members_across_islands'] = True
            screenshot(page, fixture, 'candidate-cross-island')
            before_edges = [[f['edgeTypes'], f.get('unfoldCutReasons')] for f in unfolded['faces']]
            mode(page, '结构线', 'structure')
            page.get_by_label('选择结构边', exact=True).select_option(str(structure_edge['id']))
            assert page.get_by_test_id('obj-selected-edge-2d').count() == len(structure_edge['face_ids'])
            assert [[f['edgeTypes'], f.get('unfoldCutReasons')] for f in snapshot(page)['faces']] == before_edges
            result['checks']['structure_edge_selection_highlights_both_2d_uses_without_changing_edges'] = True
            mode(page, '候选分区', 'patches')
            result['stages']['candidate_2d_mouse_target'] = click_2d(page)
            assert page.get_by_label('选择候选面片', exact=True).input_value()
            result['checks']['candidate_mouse_selection_2d'] = True
            page.get_by_role('button', name='微调：改用腹底中缝', exact=True).click()
            page.wait_for_function('!window.__P5_READ__().isProcessing && window.__P5_READ__().customSeamKeys.length>0')
            seamed = snapshot(page)
            assert seamed['objManufacturing'] == manifest and identity(seamed) == original
            assert sum(f.get('unfoldCutReasons', []).count('manual_seam') for f in seamed['faces']) > 0
            result['stages']['belly_seam'] = geometry_metrics(seamed)
            result['stages']['belly_seam']['unique_custom_seam_keys'] = len(seamed['customSeamKeys'])
            result['checks']['actual_belly_seam_control_and_reason'] = True
            page.get_by_role('button', name='重新展开 (保留上一版展开历史)', exact=True).click()
            page.wait_for_function('!window.__P5_READ__().isProcessing')
            reunfolded = snapshot(page)
            assert reunfolded['objManufacturing'] == manifest and reunfolded['customSeamKeys'] == seamed['customSeamKeys']
            assert len(reunfolded['unfoldHistory']) > len(seamed['unfoldHistory'])
            result['checks']['reunfold_preserves_manual_seams_and_manifest'] = True
            page.get_by_role('button', name='清除全部剖缝并恢复默认展开', exact=True).click()
            page.wait_for_function('!window.__P5_READ__().isProcessing && window.__P5_READ__().customSeamKeys.length===0')
            assert snapshot(page)['objManufacturing'] == manifest
            page.locator('button[title^="撤销到上一步"]').click()
            assert snapshot(page)['customSeamKeys'] == reunfolded['customSeamKeys']
            assert snapshot(page)['objManufacturing'] == manifest
            result['checks']['clear_seams_and_undo_restore'] = True
            page.get_by_title('模型与材质导入 (Step 1)', exact=True).click()
            mode(page, '结构线', 'structure')
            page.get_by_role('button', name='30cm', exact=True).click()
            page.wait_for_function('window.__P5_READ__().objManufacturing.status==="invalidated"')
            assert panel.get_by_role('alert').is_visible()
            assert panel.get_by_role('button', name='结构线', exact=True).is_disabled()
            assert panel.get_by_role('button', name='候选分区', exact=True).is_disabled()
            assert snapshot(page)['objInspectionMode'] in ['off', 'mesh']
            assert page.get_by_test_id('obj-inspection-legend').count() == 0 or '结构线检查' not in page.get_by_test_id('obj-inspection-legend').inner_text()
            screenshot(page, fixture, 'invalidated')
            page.locator('button[title^="撤销到上一步"]').click()
            assert snapshot(page)['objManufacturing'] == manifest and snapshot(page)['modelStats'] == reunfolded['modelStats']
            result['checks']['size_invalidation_disables_stale_overlays_and_undo_restores'] = True
            mode(page, '结构线', 'structure')
            page.get_by_title('当前：部件颜色（点击切换为材质外观）', exact=True).click()
            assert snapshot(page)['colorMode'] == 'material'
            preview = page.get_by_role('button', name='原始模型', exact=True)
            preview.scroll_into_view_if_needed()
            box = preview.bounding_box()
            page.mouse.move(box['x'] + box['width']/2, box['y'] + box['height']/2)
            page.mouse.down()
            page.wait_for_function('window.__P5_READ__().isPreviewingOriginalModel')
            assert_3d_model_rendered(page)
            assert not result['page_errors'] and not result['console_errors']
            assert page.get_by_test_id('obj-inspection-legend').count() == 0
            screenshot(page, fixture, 'original-material-preview')
            page.mouse.move(300, 800)
            page.mouse.up()
            page.wait_for_function('!window.__P5_READ__().isPreviewingOriginalModel')
            assert snapshot(page)['objManufacturing'] == manifest
            result['checks']['material_and_original_preview_do_not_show_stale_overlays'] = True
            mode(page, '结构线', 'structure')
            page.get_by_label('选择结构边', exact=True).select_option(str(structure_edge['id']))
            save(page)
            saved = snapshot(page)
            disk = json.loads(disk_path.read_text(encoding='utf-8'))
            for field in ['faces', 'islands', 'objManufacturing', 'customSeamKeys', 'customSeamSegments', 'modelStats']:
                assert disk[field] == saved[field], field
            assert 'objInspectionMode' not in disk and 'objInspectionEdgeId' not in disk
            page.reload(wait_until='networkidle')
            page.locator('input[accept^=".pdo,.obj"]').wait_for(state='attached')
            expose_reader(page)
            loaded = snapshot(page)
            for field in ['faces', 'islands', 'objManufacturing', 'customSeamKeys', 'customSeamSegments', 'modelStats']:
                assert loaded[field] == saved[field], field
            assert loaded['objInspectionMode'] == 'off' and loaded['objInspectionEdgeId'] is None
            assert_3d_model_rendered(page)
            result['checks']['manual_save_disk_reload_preserves_data_and_resets_inspection'] = True
            screenshot(page, fixture, 'reloaded')
            result['checks']['no_page_errors'] = not result['page_errors']
            result['checks']['no_console_errors'] = not result['console_errors']
            browser.close()
    except Exception as error:
        result['failure'] = {'type': type(error).__name__, 'message': str(error)}
        if page is not None:
            try:
                screenshot(page, fixture, 'failure')
            except Exception:
                pass
        raise
    finally:
        result['response_body_cancellation_note'] = 'Successful HTTP 200 PUT responses may be followed by net::ERR_ABORTED after intentional response.body.cancel(); disk contents and reload are checked separately.'
        result['isolation'] = {'storage': str(isolated / 'storage/projects'), 'real_project_contents_read': False,
                               'real_storage_modified_by_driver': False, 'real_active_upload_modified': False,
                               'service_shutdown_or_duplicate_launch': False}
        result['completed'] = 'failure' not in result and all(result['checks'].get(key) is True for key in EXPECTED)
        (fixture / 'p5-browser-result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    assert result['completed']
    print(json.dumps({'completed': result['completed'], 'checks': result['checks'], 'project_id': result.get('isolated_project_id'), 'stages': result['stages']}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
