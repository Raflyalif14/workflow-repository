import assert from 'node:assert/strict';
import { toDraftRows } from './output-timeline';
import type { ProjectMilestonePhase4, ProjectOutputDocumentItem } from '@/types/project';

const milestones = [{ id: 'parent', start_date: '2026-11-02', duration_working_days: 9,
  due_date: '2026-11-12', workflow_stage: { default_role: 'SA' } }] as ProjectMilestonePhase4[];
const outputs = [
  { id: 'a', key: 'a', name: 'A', milestoneId: 'parent', isSelected: true, startDate: '2026-11-02', durationWorkingDays: 2, dueDate: '2026-11-03' },
  { id: 'b', key: 'b', name: 'B', milestoneId: 'parent', isSelected: true, startDate: '2026-11-10', durationWorkingDays: 3, dueDate: '2026-11-12' },
  { id: 'old', key: 'old', name: 'Old phase', milestoneId: 'previous-phase', isSelected: true },
] as ProjectOutputDocumentItem[];
// Two independent consumers hydrate solely from the same server response.
const browserA = toDraftRows(milestones, outputs, 'OPERATIONAL_V2', 2);
const browserB = toDraftRows(structuredClone(milestones), structuredClone(outputs), 'OPERATIONAL_V2', 2);
assert.deepEqual(browserA, browserB);
assert.deepEqual(browserA.map(row => [row.outputDocumentId, row.startDate, row.durationWorkingDays, row.dueDate]), [
  ['a', '2026-11-02', '2', '2026-11-03'], ['b', '2026-11-10', '3', '2026-11-12'],
]);
const legacy = toDraftRows(milestones, [{ ...outputs[0], startDate: null, durationWorkingDays: null, dueDate: null }], 'OPERATIONAL_V2', 2);
assert.equal(legacy[0].startDate, milestones[0].start_date);
assert.equal(legacy[0].dueDate, milestones[0].due_date);

const phaseMilestones = [
  { id: 'm-proposal', step_order: 1, name: 'Proposal Teknis', start_date: '2026-11-26', duration_working_days: 7, workflow_stage: { id: 's1', default_role: 'SA', stage_key: 'TECHNICAL_PROPOSAL_BOQ' } },
  { id: 'm-identitas', step_order: 2, name: 'Identitas Barang / Produk yang Ditawarkan', start_date: '2026-11-27', duration_working_days: 7, workflow_stage: { id: 's2', default_role: 'SA', stage_key: 'DELIVERABLES' } },
  { id: 'm-tender', step_order: 3, name: 'Tender Process', start_date: '2026-11-26', duration_working_days: 7, workflow_stage: { id: 's3', default_role: 'SALES', stage_key: 'TENDER_PROCESS' } },
] as ProjectMilestonePhase4[];
const unorderedOutputs = [
  { id: 'o-2', key: 'identitas_barang_produk', name: 'Identitas Barang', milestoneId: 'm-identitas', isSelected: true, isRequired: false },
  { id: 'o-1', key: 'proposal_teknis', name: 'Proposal Teknis', milestoneId: 'm-proposal', isSelected: true, isRequired: true },
] as ProjectOutputDocumentItem[];
const draftRows = toDraftRows(phaseMilestones, unorderedOutputs, 'OPERATIONAL_V2', 2);
assert.deepEqual(draftRows.map((row) => row.milestoneId), ['m-proposal', 'm-identitas', 'm-tender'], 'Draft rows align SA deliverables by step_order and place Tender Process last');
const fallbackRows = toDraftRows([phaseMilestones[2], phaseMilestones[1], phaseMilestones[0]], [], 'OPERATIONAL_V2', 2);
assert.deepEqual(fallbackRows.map((row) => row.milestoneId), ['m-proposal', 'm-identitas', 'm-tender'], 'Fallback rows also keep Tender Process last');

console.log('PASS independent server output schedules, phase isolation, legacy fallback');
