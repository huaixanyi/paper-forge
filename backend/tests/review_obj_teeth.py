import argparse
import hashlib
import importlib.util
import json
import re
from collections import defaultdict
from pathlib import Path

from playwright.sync_api import sync_playwright


def metrics(state, attachments):
    by_id = {face['id']: face for face in state['faces']}
    retained = 0
    for attachment in attachments:
        face = by_id[attachment['id']]
        for corner, a in enumerate(face['vertexIndices']):
            b = face['vertexIndices'][(corner + 1) % len(face['vertexIndices'])]
            if '|'.join(sorted([f'v{a}', f'v{b}'])) == attachment['key']:
                retained += face['edgeTypes'][corner] != 'cut'
    patches = defaultdict(list)
    edges = defaultdict(list)
    for face in state['faces']:
        if face.get('objSourceFaceId') is None or face.get('patchId') is None:
            continue
        patches[face['partId'], face['patchId']].append(face)
        for corner, a in enumerate(face['vertexIndices']):
            b = face['vertexIndices'][(corner + 1) % len(face['vertexIndices'])]
            edges[face['partId'], min(a, b), max(a, b)].append((face, corner))
    internal_bottlenecks = 0
    for uses in edges.values():
        if len(uses) != 2:
            continue
        (a, ka), (b, kb) = uses
        if a['patchId'] == b['patchId'] and any(
            face['edgeTypes'][corner] == 'cut'
            and face.get('unfoldCutReasons', [None] * len(face['vertices']))[corner] == 'bottleneck_split'
            for face, corner in uses
        ):
            internal_bottlenecks += 1
    return {
        'faces': len(state['faces']),
        'islands': len(state['islands']),
        'patch_count': len(patches),
        'curved_patch_count': sum(any(face.get('patchKind') == 'curved' for face in faces) for faces in patches.values()),
        'split_patch_count': sum(len({face['islandId'] for face in faces}) > 1 for faces in patches.values()),
        'within_patch_bottleneck_cut_edges': internal_bottlenecks,
        'single_face_islands': sum(len(island['faceIds']) == 1 for island in state['islands']),
        'tooth_connections': retained,
        'overlap_cut_corners': sum(face.get('unfoldCutReasons', []).count('overlap') for face in state['faces']),
        'representative_body_island_ids': [by_id[fid]['islandId'] for fid in [8, 9, 10] if fid in by_id],
    }


def show_patch_detail(page, state, output):
    clear = page.get_by_title('清除部件过滤，展示全部岛面', exact=True)
    if clear.is_visible():
        clear.click()
    body = next(face for face in state['faces'] if face['id'] == 9)
    part_index = next(index for index, part in enumerate(state['parts']) if part['id'] == body['partId'])
    page.get_by_title(
        f'当前共有 {len(state["parts"])} 个部件 · 点击展开部件快速选择与搜索', exact=True
    ).click()
    page.get_by_role('button', name=re.compile(rf'^P{part_index + 1}\s')).click()
    page.wait_for_function('id => window.__P5_READ__().selectedPartId === id', arg=body['partId'])
    page.get_by_title('复位至 100% 并居中', exact=True).click()
    for _ in range(10):
        page.get_by_title('放大画布', exact=True).click()
    group = page.locator(f'#island-group-{body["islandId"]}')
    group.wait_for(state='visible')
    for _ in range(50):
        target = group.evaluate('''g => {
          const svg=g.ownerSVGElement, r=svg.getBoundingClientRect(), b=g.getBoundingClientRect();
          const dx=r.x+r.width/2-b.x-b.width/2, dy=r.y+r.height/2-b.y-b.height/2;
          if (Math.hypot(dx,dy)<3) return {done:true};
          const left=Math.max(0,r.left)+16, right=Math.min(innerWidth,r.right)-16;
          const top=Math.max(0,r.top)+16, bottom=Math.min(innerHeight,r.bottom)-16;
          let best;
          for (const fy of [0.85,0.65,0.45,0.3]) for (const fx of [0.5,0.3,0.7,0.1,0.9]) {
            const x=r.x+r.width*fx,y=r.y+r.height*fy,e=document.elementFromPoint(x,y);
            if (e?.closest('svg')!==svg || e.closest('[data-island-id]')) continue;
            const mx=Math.max(left-x,Math.min(right-x,Math.max(-250,Math.min(250,dx))));
            const my=Math.max(top-y,Math.min(bottom-y,Math.max(-180,Math.min(180,dy))));
            if (document.elementFromPoint(x+mx,y+my)?.closest('svg')!==svg) continue;
            const progress=mx*dx+my*dy;
            if (progress>0 && (!best || progress>best.progress)) best={x,y,dx:mx,dy:my,progress};
          }
          if (best) return best;
          throw new Error('No in-canvas background drag available for panning');
        }''')
        if target.get('done'):
            break
        page.mouse.move(target['x'], target['y'])
        page.mouse.down(button='middle')
        page.evaluate('() => new Promise(requestAnimationFrame)')
        page.mouse.move(target['x'] + target['dx'], target['y'] + target['dy'], steps=5)
        page.mouse.up(button='middle')
        page.evaluate('() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
    focused = group.evaluate('''g => {
      const r=g.ownerSVGElement.getBoundingClientRect(),b=g.getBoundingClientRect();
      return Math.hypot(r.x+r.width/2-b.x-b.width/2,r.y+r.height/2-b.y-b.height/2)<4;
    }''')
    assert focused, 'Representative body island did not reach the canvas center'
    assert group.is_visible()
    page.screenshot(path=str(output))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default='http://127.0.0.1:3104')
    parser.add_argument('--isolated-app', required=True)
    parser.add_argument('--source-project', required=True)
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[2]
    isolated = Path(args.isolated_app).resolve()
    source = Path(args.source_project).resolve()
    assert isolated != repo and 'paperforge-p4-browser-' in str(isolated)
    source_bytes = source.read_bytes()
    source_sha = hashlib.sha256(source_bytes).hexdigest()
    project = json.loads(source_bytes)
    fixture_dir = repo / 'backend/tests/fixtures'
    fixture = json.loads((fixture_dir / 'robot-teeth.json').read_text())
    current_faces = {face['id']: face for face in project['faces']}
    for face in fixture['faces']:
        assert current_faces[face['id']]['vertexIndices'] == face['vertexIndices']
        assert current_faces[face['id']]['objSourceFaceId'] == face['objSourceFaceId']
    spec = importlib.util.spec_from_file_location('p5_review', repo / 'backend/tests/review_obj_p5.py')
    review = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(review)
    report = {'checks': {}, 'stages': {}, 'page_errors': [], 'console_errors': [], 'source_sha256': source_sha}

    def measure(state):
        return metrics(state, fixture['attachments'])

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=['--enable-unsafe-swiftshader'])
        context = browser.new_context(viewport={'width': 1920, 'height': 1080}, device_scale_factor=1)
        response = context.request.get(args.url + '/api/p4-preflight')
        assert response.ok
        preflight = response.json()
        assert Path(preflight['cwd']).resolve() == isolated
        assert Path(preflight['storage']).resolve() == isolated / 'storage/projects'
        assert preflight['backend'] == 'http://127.0.0.1:8004'
        report['preflight'] = preflight
        report['checks']['verified_temp_runtime_before_workspace_access'] = True
        report['source_hashes'] = {}
        for relative in review.SOURCES:
            src, dst = repo / relative, isolated / relative
            assert dst.parent.is_dir()
            dst.write_bytes(src.read_bytes())
            sha = hashlib.sha256(src.read_bytes()).hexdigest()
            assert hashlib.sha256(dst.read_bytes()).hexdigest() == sha
            report['source_hashes'][relative] = sha
        page = context.new_page()
        page.set_default_timeout(90000)
        page.on('pageerror', lambda error: report['page_errors'].append(error.stack or str(error)))
        page.on('console', lambda message: report['console_errors'].append(message.text) if message.type == 'error' else None)
        try:
            for case in ['reunfold', 'initial_unfold']:
                created = context.request.post(args.url + '/api/workspace', data={'title': 'Isolated robot patch regression'})
                assert created.status == 201
                project_id = created.json()['id']
                disk_path = isolated / 'storage/projects' / f'{project_id}.json'
                assert disk_path.is_file() and disk_path.parent.resolve() == Path(preflight['storage']).resolve()
                seeded = json.loads(source_bytes)
                if case == 'initial_unfold':
                    seeded.update(seeded['importedModelSnapshot'])
                    seeded['isUnfolded'] = False
                else:
                    seeded['isUnfolded'] = True
                seeded.update(id=project_id, title='Isolated robot patch regression', activeStep=2,
                              unfoldHistory=[], historyStack=[], snapshots=[])
                disk_path.write_text(json.dumps(seeded, ensure_ascii=True), encoding='utf-8')
                page.goto(args.url + '/workspace/' + project_id, wait_until='domcontentloaded', timeout=120000)
                page.get_by_test_id('obj-inspection-panel').wait_for()
                review.expose_reader(page)
                page.wait_for_function(
                    'count => window.__P5_READ__().faces.length===count && !window.__P5_READ__().isProcessing',
                    arg=len(seeded['faces']),
                )
                before = review.snapshot(page)
                identity = review.identity(before)
                baseline = measure(before)
                assert before['isUnfolded'] == (case == 'reunfold')
                if case == 'reunfold':
                    page.get_by_title('纯 2D 展开画布', exact=True).click()
                    show_patch_detail(page, before, fixture_dir / 'robot-patch-final-before.png')
                label = '重新展开 (保留上一版展开历史)' if case == 'reunfold' else '立即生成 2D 展开纸样'
                page.get_by_role('button', name=label, exact=True).click()
                page.wait_for_function('''expected => {
                    const s=window.__P5_READ__();
                    return s.isUnfolded && !s.isProcessing && s.faces.length===expected.faces &&
                      (expected.case!=="reunfold" || s.unfoldHistory.length===expected.history+1);
                }''', arg={'case': case, 'faces': len(before['faces']), 'history': len(before['unfoldHistory'])})
                after = review.snapshot(page)
                assert review.identity(after) == identity
                assert after['objManufacturing'] == before['objManufacturing']
                assert after['customSeamKeys'] == before['customSeamKeys']
                measured = measure(after)
                assert measured['split_patch_count'] == 0, measured
                assert measured['within_patch_bottleneck_cut_edges'] == 0, measured
                assert len(measured['representative_body_island_ids']) == 3
                assert len(set(measured['representative_body_island_ids'])) == 1, measured
                if case == 'reunfold' and baseline['split_patch_count'] > 0:
                    assert measured['split_patch_count'] < baseline['split_patch_count']
                report['stages'][case] = {'project_id': project_id, 'before': baseline, 'after': measured,
                                          'geometry': review.geometry_metrics(after)}
                report['checks'][case + '_preserves_patches_and_identity'] = True
                page.get_by_title('纯 2D 展开画布', exact=True).click()
                show_patch_detail(page, after, fixture_dir / f'robot-patch-final-{case}-after.png')
                page.locator(f'#island-group-{measured["representative_body_island_ids"][0]}').wait_for(state='visible')
                viewed = review.snapshot(page)
                assert viewed['faces'] == after['faces'] and viewed['islands'] == after['islands']
                review.save(page)
                saved = review.snapshot(page)
                disk = json.loads(disk_path.read_text(encoding='utf-8'))
                for field in ['faces', 'islands', 'objManufacturing', 'customSeamKeys']:
                    assert disk[field] == saved[field], field
                page.reload(wait_until='domcontentloaded', timeout=120000)
                page.get_by_test_id('obj-inspection-panel').wait_for()
                review.expose_reader(page)
                page.wait_for_function(
                    'count => window.__P5_READ__().faces.length===count && !window.__P5_READ__().isProcessing',
                    arg=len(saved['faces']),
                )
                loaded = review.snapshot(page)
                for field in ['faces', 'islands', 'objManufacturing', 'customSeamKeys']:
                    assert loaded[field] == saved[field], field
                assert measure(loaded) == measure(saved) == measured
                report['checks'][case + '_save_and_reload_preserve_patches'] = True
            assert not report['page_errors'], report['page_errors']
            assert not report['console_errors'], report['console_errors']
            report['checks']['no_browser_errors'] = True
            report['source_sha256_at_end'] = hashlib.sha256(source.read_bytes()).hexdigest()
            report['source_unchanged_during_test'] = report['source_sha256_at_end'] == source_sha
            assert report['source_unchanged_during_test']
            report['checks']['driver_writes_only_verified_temp_projects'] = True
            report['completed'] = True
        except Exception:
            page.screenshot(path=str(fixture_dir / 'robot-patch-final-browser-failure.png'))
            raise
        finally:
            (fixture_dir / 'robot-patch-final-browser-result.json').write_text(json.dumps(report, ensure_ascii=True, indent=2), encoding='utf-8')
            print(json.dumps(report, ensure_ascii=True, indent=2))
            browser.close()


if __name__ == '__main__':
    main()
