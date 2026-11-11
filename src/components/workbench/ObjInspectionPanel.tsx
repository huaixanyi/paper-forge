'use client';

import React, { useMemo } from 'react';
import { useEditorStore } from '@/store/useEditorStore';
import { FaceData } from '@/types/model';
import {
  ObjInspectionMode,
  getObjInspectionEdges,
  getObjPatchInspection,
  OBJ_CUT_REASON_LABELS,
  OBJ_EDGE_ROLE_LABELS,
} from '@/utils/objInspection';

const MODES: { value: ObjInspectionMode; label: string }[] = [
  { value: 'mesh', label: '原网格' },
  { value: 'structure', label: '结构线' },
  { value: 'patches', label: '候选分区' },
  { value: 'off', label: '关闭检查' },
];

const WARNING_LABELS: Record<string, string> = {
  boundary_touches_itself_at_vertex: '边界在顶点处自接触',
  closed_surface_requires_opening: '闭合曲面需要开口',
  multiple_surface_fans_at_vertex: '顶点存在多个局部面扇',
  topology_not_certified_as_orientable_manifold: '尚未确认可定向流形拓扑',
  atomic_source_face_exceeds_normal_budget: '原子源面超出法向预算',
  atomic_source_face_exceeds_curvature_budget: '原子源面超出曲率预算',
};

const INVALIDATION_LABELS: Record<string, string> = {
  small_face_qem_changed_geometry: '小面处理改变了几何',
  auto_quality_repair_requires_structure_revalidation: '自动修复后需要重新核对结构',
  model_dimensions_changed: '模型尺寸已改变',
  faces_deleted: '工作面已删除',
  deleted_faces_restored_requires_structure_revalidation: '恢复删面后需要重新核对结构',
  single_face_restored_requires_structure_revalidation: '恢复单面后需要重新核对结构',
  all_deleted_faces_restored_requires_structure_revalidation: '恢复全部删面后需要重新核对结构',
  legacy_unfold_history_missing_model_stats: '旧历史缺少对应尺寸快照',
};

const patchKey = (face: FaceData) => `${face.partId}:${face.patchId}`;
const numberText = (value: unknown, suffix = '') =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)}${suffix}` : '未提供';

export function ObjInspectionPanel() {
  const faces = useEditorStore((s) => s.faces);
  const islands = useEditorStore((s) => s.islands);
  const isUnfolded = useEditorStore((s) => s.isUnfolded);
  const data = useEditorStore((s) => s.objManufacturing);
  const mode = useEditorStore((s) => s.objInspectionMode);
  const edgeId = useEditorStore((s) => s.objInspectionEdgeId);
  const selectedFaceId = useEditorStore((s) => s.selectedFaceId);
  const setMode = useEditorStore((s) => s.setObjInspectionMode);
  const selectEdge = useEditorStore((s) => s.selectObjInspectionEdge);
  const selectFace = useEditorStore((s) => s.selectFace);
  const selectPart = useEditorStore((s) => s.selectPart);
  const isObj = faces.some((face) => face.objSourceFaceId !== undefined);
  const valid = data?.status === 'experimental_pending_network_review';
  const invalid = data?.status === 'invalidated';
  const reviewPatchIds = useMemo(() => new Set(valid ? data.patches.filter(({ diagnostics }) =>
    (Array.isArray(diagnostics.topology_warnings) && diagnostics.topology_warnings.length > 0) ||
    (typeof diagnostics.curvature_unknown_face_count === 'number' && diagnostics.curvature_unknown_face_count > 0) ||
    diagnostics.requires_opening_check === true
  ).map(({ id }) => id) : []), [data, valid]);

  const candidates = useMemo(() => {
    const groups = new Map<string, FaceData[]>();
    for (const face of faces) {
      if (face.objSourceFaceId === undefined || face.patchId === undefined) continue;
      const key = patchKey(face);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(face);
    }
    return [...groups.entries()].map(([key, members]) => ({ key, members, face: members[0] }));
  }, [faces]);
  const selectedFace = faces.find((face) => face.id === selectedFaceId);
  const selectedKey = selectedFace?.patchId !== undefined ? patchKey(selectedFace) : '';
  const patchInspection = useMemo(() => getObjPatchInspection(faces, selectedFaceId), [faces, selectedFaceId]);
  const patch = valid ? data.patches.find((item) => item.id === selectedFace?.patchId) : undefined;
  const diag = patch?.diagnostics;
  const warnings = Array.isArray(diag?.topology_warnings) ? diag.topology_warnings.filter((value): value is string => typeof value === 'string') : [];
  const inspectionEdges = useMemo(() => getObjInspectionEdges(faces, data), [faces, data]);
  const structureEdges = useMemo(() => inspectionEdges.filter(({ edge }) => edge.role === 'structural_boundary' || edge.role === 'structure_guide'), [inspectionEdges]);
  const selectedEdge = inspectionEdges.find(({ edge }) => edge.id === edgeId);
  const cutCounts = Object.entries(patchInspection.cutCounts);

  return (
    <section data-testid="obj-inspection-panel" aria-label="OBJ 面片识别" className="bg-[#161D31] rounded-xl p-3 border border-[#222E4D] space-y-3 text-[11px] text-[#94A3B8]">
      <div>
        <h3 className="text-[12px] font-bold text-[#EFF5FF]">OBJ 面片识别</h3>
        <p className="mt-1 leading-relaxed">导入 OBJ 时自动分析，也可在展开前按当前部件重新识别；这里检查原网格、结构边证据和候选制造面片。</p>
      </div>
      {!isObj ? (
        <p>当前不是带来源信息的 OBJ 工作网格。导入 OBJ 后可查看识别结果；其他格式不会伪造候选分区。</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-[#1C253D] py-2 border border-[#28375C]"><dt className="text-[#94A3B8]">工作面</dt><dd data-testid="obj-working-count" className="text-base font-semibold text-[#EFF5FF] tabular-nums">{faces.length.toLocaleString()}</dd></div>
            <div className="rounded-lg bg-[#1C253D] py-2 border border-[#28375C]"><dt className="text-[#94A3B8]">{invalid ? '存档候选' : '当前候选'}</dt><dd data-testid="obj-candidate-count" className="text-base font-semibold text-[#EFF5FF] tabular-nums">{candidates.length.toLocaleString()}</dd></div>
            <div className="rounded-lg bg-[#1C253D] py-2 border border-[#28375C]"><dt className="text-[#94A3B8]">当前展开岛</dt><dd data-testid="obj-island-count" className="text-base font-semibold text-[#EFF5FF] tabular-nums">{isUnfolded ? islands.length.toLocaleString() : '0'}</dd>{!isUnfolded && <span className="text-[10px] text-[#A855F7]">待展开</span>}</div>
          </dl>
          <p className="leading-relaxed">候选不等于最终展开岛：一个候选可以跨多个岛。检查视图不会减面、压平或把结构边自动切开。</p>
          {valid && (
            <div className="rounded-lg border border-[#28375C] p-2 text-[#EFF5FF] space-y-1 bg-[#1C253D]/50">
              <p>实验性结果 · 结构线网与制造适用性尚待人工核对。启发式置信分数为 0～1，不是概率。</p>
              <p>{candidates.filter(({ face }) => reviewPatchIds.has(face.patchId!)).length} 个候选需重点核对：含拓扑告警、开口检查或未知曲率；列表中已标记“需核对”。其他候选也不代表已获人工批准。</p>
            </div>
          )}
          {invalid && (
            <div role="alert" className="rounded-lg border border-[#F59E0B]/50 p-2 leading-relaxed text-[#EFF5FF] bg-[#F59E0B]/10">
              <strong className="text-[#FBBF24]">识别报告已失效</strong>
              <p>{INVALIDATION_LABELS[data.invalidation_reason || ''] || data.invalidation_reason || '几何或尺寸已变化'}。</p>
              <p>旧候选身份与报告仅存档，不再作为当前有效分区或线网覆盖。可在展开前通过部件结构树重新识别，也可撤销导致失效的操作。</p>
            </div>
          )}
          {!data && <p className="rounded-lg border border-[#28375C] p-2 bg-[#1C253D]/40">当前工程没有结构制造识别报告，可能来自旧版平面片流程。可先检查原网格，或在展开前通过部件结构树重新识别。</p>}
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="OBJ 检查视图">
            {MODES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                disabled={(value === 'structure' || value === 'patches') && !valid}
                onClick={() => setMode(value)}
                className={`rounded-lg border px-2 py-1.5 transition-all text-xs font-medium disabled:opacity-35 disabled:cursor-not-allowed ${mode === value ? 'border-[#A855F7] bg-[#2A1745] text-[#C084FC] shadow-[0_0_8px_rgba(168,85,247,0.25)]' : 'border-[#28375C] hover:bg-[#1C253D] text-[#94A3B8]'}`}
              >{label}</button>
            ))}
          </div>
          {mode === 'mesh' && <p>有效报告下排除计算三角化新增边；报告失效时仅显示当前工作面网格，不复用旧线网。</p>}
          {valid && mode === 'structure' && (
            <div className="space-y-2">
              <p>结构线显示逐条原网格边证据，并非完整线链。结构保护边界和片内引导都不等于展开切缝。</p>
              <label className="block">
                <span className="block mb-1 text-[#EFF5FF]">结构边 · {structureEdges.length} 条</span>
                <select
                  aria-label="选择结构边"
                  value={selectedEdge && structureEdges.some(({ edge }) => edge.id === edgeId) ? String(edgeId) : ''}
                  onChange={(event) => selectEdge(event.target.value === '' ? null : Number(event.target.value))}
                  className="w-full min-w-0 rounded-lg border border-[#28375C] bg-[#111726] p-1.5 text-[#EFF5FF]"
                >
                  <option value="">请选择结构边</option>
                  {structureEdges.map(({ edge }) => <option key={edge.id} value={edge.id}>边 #{edge.id} · {OBJ_EDGE_ROLE_LABELS[edge.role] || edge.role} · {edge.confidence.toFixed(2)}</option>)}
                </select>
              </label>
              {selectedEdge && (
                <dl data-testid="obj-edge-diagnostics" className="space-y-1 rounded-lg bg-[#1C253D] p-2 break-words border border-[#28375C]">
                  <div><dt className="inline text-[#94A3B8]">原边：</dt><dd className="inline text-[#EFF5FF]">#{selectedEdge.edge.id} · {OBJ_EDGE_ROLE_LABELS[selectedEdge.edge.role] || selectedEdge.edge.role}</dd></div>
                  <div><dt className="inline text-[#94A3B8]">原顶点编号（0 起始）：</dt><dd className="inline text-[#EFF5FF]">{selectedEdge.edge.vertex_ids.join(' ↔ ')}</dd></div>
                  <div><dt className="inline text-[#94A3B8]">相邻工作面：</dt><dd className="inline text-[#EFF5FF]">{selectedEdge.uses.map(({ face }) => `#${face.id}`).join('、')}</dd></div>
                  <div><dt className="inline text-[#94A3B8]">拓扑状态：</dt><dd className="inline text-[#EFF5FF]">{selectedEdge.edge.status}</dd></div>
                  <div><dt className="inline text-[#94A3B8]">置信分数：</dt><dd className="inline text-[#EFF5FF]">{numberText(selectedEdge.edge.confidence)}</dd></div>
                  <div><dt className="inline text-[#94A3B8]">分区边界：</dt><dd className="inline text-[#EFF5FF]">{selectedEdge.edge.is_partition_boundary ? '是' : '否（片内边）'}</dd></div>
                  <div><dt className="inline text-[#94A3B8]">相邻候选：</dt><dd className="inline text-[#EFF5FF]">{selectedEdge.edge.patch_ids.map((id) => `#${id}`).join('、')}</dd></div>
                </dl>
              )}
            </div>
          )}
          {valid && mode === 'patches' && (
            <label className="block">
              <span className="block mb-1 text-[#EFF5FF]">候选面片 · 点击 3D 面或从列表选择</span>
              <select
                aria-label="选择候选面片"
                value={candidates.some(({ key }) => key === selectedKey) ? selectedKey : ''}
                onChange={(event) => {
                  const candidate = candidates.find(({ key }) => key === event.target.value);
                  selectFace(candidate?.face.id ?? null);
                  selectPart(null);
                }}
                className="w-full min-w-0 rounded-lg border border-[#28375C] bg-[#111726] p-1.5 text-[#EFF5FF]"
              >
                <option value="">请选择候选面片</option>
                {candidates.map(({ key, face, members }) => <option key={key} value={key}>{reviewPatchIds.has(face.patchId!) ? '需核对 · ' : ''}候选 #{face.patchId} · {face.patchKind === 'planar' ? '平面' : '曲面'} · {members.length} 面 · {face.partId}</option>)}
              </select>
            </label>
          )}
          {valid && (mode === 'patches' || mode === 'structure') && patchInspection.members.length > 0 && (
            <div data-testid="obj-patch-diagnostics" className="space-y-2 border-t border-[#28375C] pt-2">
              <h4 className="font-semibold text-[#EFF5FF]">候选 #{selectedFace?.patchId} · {selectedFace?.patchKind === 'planar' ? '平面候选' : '曲面候选'} · {patchInspection.members.length} 个工作面</h4>
              <p>当前归属 {patchInspection.islandIds.length} 个{isUnfolded ? '展开岛' : '预计算岛（尚未展开）'}：{patchInspection.islandIds.map((id) => `#${id}`).join('、')}</p>
              <details data-testid="obj-selected-members" className="break-words">
                <summary className="cursor-pointer text-[#EFF5FF]">查看成员与来源编号</summary>
                <p className="mt-1">工作面（1 起始）：{patchInspection.members.map((face) => `#${face.id}`).join('、')}</p>
                <p className="mt-1">来源面（0 起始）：{patchInspection.sourceFaceIds.map((id) => `#${id}`).join('、')}</p>
              </details>
              {patch && diag ? (
                <>
                  <p>以下为识别时原候选整体（{patch.face_ids.length} 个工作面）的诊断；当前成员与岛归属以上方列表为准。</p>
                  <dl className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-lg bg-[#1C253D] p-2 border border-[#28375C]">
                    <dt className="text-[#94A3B8]">置信分数（非概率）</dt><dd className="text-right text-[#EFF5FF]">{numberText(patch.confidence)}</dd>
                    <dt className="text-[#94A3B8]">面积</dt><dd className="text-right text-[#EFF5FF]">{numberText(diag.area_mm2, ' mm²')}</dd>
                    <dt className="text-[#94A3B8]">最大法向偏差</dt><dd className="text-right text-[#EFF5FF]">{numberText(diag.max_normal_deviation_deg, '°')}</dd>
                    <dt className="text-[#94A3B8]">片内绝对角亏</dt><dd className="text-right text-[#EFF5FF]">{numberText(diag.total_abs_angle_defect_deg, '°')}</dd>
                    <dt className="text-[#94A3B8]">距拟合平面最大距离</dt><dd className="text-right text-[#EFF5FF]">{numberText(diag.planarity_max_distance_mm, ' mm')}</dd>
                    <dt className="text-[#94A3B8]">曲率未知工作面</dt><dd className="text-right text-[#EFF5FF]">{typeof diag.curvature_unknown_face_count === 'number' ? diag.curvature_unknown_face_count : '未提供'}</dd>
                  </dl>
                  <p>分析报告展开验证：{diag.unfold_validation === 'not_run' ? '未运行；下方另列当前展开记录' : String(diag.unfold_validation ?? '未提供')}。</p>
                  {diag.requires_opening_check === true && <p>需核对开口：闭合、多个边界或拓扑告警不能靠低角亏证明可展开。</p>}
                  {warnings.length > 0 && <ul className="list-disc pl-4 space-y-1">{warnings.map((warning) => <li key={warning}>{WARNING_LABELS[warning] || warning}</li>)}</ul>}
                </>
              ) : <p>当前候选没有可直接对应的原始报告条目；不将其他候选的诊断移用到这里。</p>}
              <details>
                <summary className="cursor-pointer text-[#EFF5FF]">当前切口与追加开口原因</summary>
                <p className="mt-1">按原顶点编号边、按原因去重统计。同一边可有多种原因，不可直接相加为切口总数；没有记录不代表已证明无碰撞。</p>
                {cutCounts.length > 0 ? (
                  <table className="w-full mt-2 text-left">
                    <thead><tr><th className="font-normal">原因</th><th className="font-normal text-right">唯一边数</th></tr></thead>
                    <tbody>{cutCounts.map(([reason, count]) => <tr key={reason}><td>{OBJ_CUT_REASON_LABELS[reason as keyof typeof OBJ_CUT_REASON_LABELS] || reason}</td><td className="text-right tabular-nums">{count}</td></tr>)}</tbody>
                  </table>
                ) : <p className="mt-1">当前候选没有记录切口原因。</p>}
              </details>
            </div>
          )}
        </>
      )}
    </section>
  );
}
