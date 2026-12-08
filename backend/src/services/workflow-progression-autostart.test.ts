import assert from 'node:assert/strict';
import { supabaseAdmin } from '../config/supabase';
import { advanceToNextMilestone } from './workflow-progression.service';

async function main() {
  const originalFrom = supabaseAdmin.from;
  let updatedPayload: Record<string, any> | null = null;
  const futureStart = '2099-12-08';
  const futureDue = '2099-12-10';

  const milestones = [
    {
      id: 'ms-1',
      project_id: 'proj-1',
      phase_id: 'phase-1',
      name: 'Proposal / Solution Deck',
      step_order: 1,
      status: 'COMPLETED',
      pic_id: 'sa-1',
      start_date: '2026-12-01',
      duration_working_days: 2,
      due_date: '2026-12-02',
      started_at: '2026-12-01T02:00:00.000Z',
      completed_at: '2026-12-01T08:00:00.000Z',
      workflow_stage: { default_role: 'SA', stage_key: 'PROPOSAL_SOLUTION' },
    },
    {
      id: 'ms-2',
      project_id: 'proj-1',
      phase_id: 'phase-1',
      name: 'POC / Demo',
      step_order: 2,
      status: 'CREATED',
      pic_id: 'sa-1',
      start_date: futureStart,
      duration_working_days: 3,
      due_date: futureDue,
      started_at: null,
      completed_at: null,
      workflow_stage: { default_role: 'SA', stage_key: 'DELIVERABLES' },
    },
  ];

  (supabaseAdmin as any).from = (table: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      order: async () => ({ data: milestones, error: null }),
      single: async () => ({
        data: {
          id: 'proj-1',
          name: 'Test Project',
          sales_id: 'sales-1',
          pic_id: 'sa-1',
          status: 'ACTIVE',
          is_postponed: false,
          scenario_id: 'scen-1',
          current_scenario_id: 'scen-1',
          active_phase_id: 'phase-1',
          selected_document_keys: ['proposal_deck_solusi', 'poc_demo'],
        },
        error: null,
      }),
      update: (payload: Record<string, any>) => {
        assert.equal(table, 'project_milestones');
        updatedPayload = payload;
        return q;
      },
      insert: async () => ({ data: null, error: null }),
      maybeSingle: async () => ({
        data: {
          ...milestones[1],
          status: updatedPayload?.status,
          started_at: updatedPayload?.started_at,
          start_date: updatedPayload?.start_date ?? milestones[1].start_date,
          due_date: updatedPayload?.due_date ?? milestones[1].due_date,
        },
        error: null,
      }),
    };
    return q;
  };

  try {
    const result = await advanceToNextMilestone('proj-1', 'ms-1', {
      userId: 'head-1',
      role: 'HEAD_SA',
      fullName: 'Head SA',
    });

    assert.equal(result.started, true);
    assert(updatedPayload !== null, 'Milestone update should be executed');
    assert.equal((updatedPayload as any).status, 'IN_PROGRESS');
    assert.equal('start_date' in (updatedPayload as any), false, 'Auto-start must never overwrite planned start_date');
    assert.equal('due_date' in (updatedPayload as any), false, 'Auto-start must never overwrite planned due_date');
    assert(typeof (updatedPayload as any).started_at === 'string' && (updatedPayload as any).started_at.length > 0, 'Auto-start must record actual start timestamp in started_at');
    assert.equal((result.next_milestone as any).start_date, futureStart);
    assert.equal((result.next_milestone as any).due_date, futureDue);

    console.log('Auto-start preserves planned start_date & due_date while recording started_at: passed.');
  } finally {
    (supabaseAdmin as any).from = originalFrom;
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
