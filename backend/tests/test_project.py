"""A copied SEGA project must work without the parent web application."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import pytest
import trimesh


def package():
    assert importlib.util.find_spec('sega.segmentation') is not None, 'standalone segmentation package is missing'
    from sega import segmentation
    return segmentation


def test_standalone_api_keeps_geometry_and_covers_every_source_face_once():
    api=package()
    from sega.protrusion_candidates import validate_separator
    from test_candidates import neck_mesh
    mesh=neck_mesh()
    before=mesh.vertices.copy(),mesh.faces.copy()
    selected=np.flatnonzero(mesh.triangles_center[:,2]>.7).tolist()
    assert validate_separator(mesh,selected)['valid']
    candidates=[{'candidate_id':'neck','face_ids':selected}]
    result=api.group_candidates(mesh,candidates)
    assert result['cut_policy']=='open'
    assert len(result['face_region_ids'])==len(mesh.faces)
    ids=[fid for row in result['regions'] for fid in row['source_face_ids']]
    assert sorted(ids)==list(range(len(mesh.faces)))
    assert set(result['face_region_ids'])=={0,1}
    np.testing.assert_array_equal(mesh.vertices,before[0])
    np.testing.assert_array_equal(mesh.faces,before[1])


def test_overlapping_and_unknown_candidates_are_rejected():
    api=package()
    from test_candidates import neck_mesh
    mesh=neck_mesh()
    ids=np.flatnonzero(mesh.triangles_center[:,2]>.7).tolist()
    with pytest.raises(ValueError,match='overlap'):
        api.group_candidates(mesh,[{'candidate_id':'a','face_ids':ids},{'candidate_id':'b','face_ids':ids}])
    with pytest.raises(ValueError,match='candidate'):
        api.group_candidates(mesh,[{'candidate_id':'a','face_ids':ids}],candidate_ids=['missing'])


def test_obj_reader_retains_original_vertices_even_with_uv_seams_and_negative_indices(tmp_path):
    package()
    from sega.mesh_io import load_obj
    path=tmp_path/'textured.obj'
    path.write_text('v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nvt 0 0\nvt 1 0\n'
        'f -4/1 -2/1 -3/1\nf 1/2 2/2 4/2\nf 2/1 3/1 4/1\nf 3/2 1/2 4/2\n',encoding='utf-8')
    mesh=load_obj(path)
    assert mesh.is_watertight and mesh.is_winding_consistent
    assert len(mesh.vertices)==4
    assert mesh.faces.tolist()==[[0,2,1],[0,1,3],[1,2,3],[2,0,3]]


@pytest.mark.parametrize('body',['v nan 0 0\n','v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n',
    'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3 4\n'])
def test_obj_reader_rejects_invalid_source_without_silent_repair(tmp_path,body):
    package()
    from sega.mesh_io import load_obj
    path=tmp_path/'invalid.obj';path.write_text(body,encoding='utf-8')
    with pytest.raises(ValueError):load_obj(path)


def test_cli_help_runs_outside_application_and_reports_missing_input(tmp_path):
    root=Path(__file__).resolve().parents[1]
    help_result=subprocess.run([sys.executable,'-I',str(root/'run.py'),'--help'],cwd=tmp_path,
        capture_output=True,text=True,encoding='utf-8')
    assert help_result.returncode==0,help_result.stderr
    assert '--output' in help_result.stdout and '--worker' in help_result.stdout
    missing=subprocess.run([sys.executable,'-I',str(root/'run.py'),str(tmp_path/'missing.obj')],cwd=tmp_path,
        capture_output=True,text=True,encoding='utf-8')
    assert missing.returncode==2
    assert 'Traceback' not in missing.stderr


def test_exported_parts_keep_open_cuts_and_source_ids(tmp_path):
    api=package()
    from sega.mesh_io import export_result,load_obj
    from test_candidates import neck_mesh
    mesh=neck_mesh()
    ids=np.flatnonzero(mesh.triangles_center[:,2]>.7).tolist()
    result=api.group_candidates(mesh,[{'candidate_id':'neck','face_ids':ids}])
    output=tmp_path/'parts'
    export_result(mesh,result,output)
    report=json.loads((output/'result.json').read_text(encoding='utf-8'))
    assert report['face_region_ids']==result['face_region_ids']
    grouped=load_obj(output/'grouped.obj')
    np.testing.assert_allclose(grouped.vertices,mesh.vertices,rtol=0,atol=0)
    np.testing.assert_array_equal(grouped.faces,mesh.faces)
    for region in report['regions']:
        part=load_obj(output/region['file'],require_closed=False)
        assert len(part.faces)==len(region['source_face_ids'])
        assert not part.is_watertight
    with pytest.raises(FileExistsError):export_result(mesh,result,output)
