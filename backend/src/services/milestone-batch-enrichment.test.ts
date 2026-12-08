import assert from 'node:assert/strict';
import { supabaseAdmin } from '../config/supabase';
import { MilestoneService } from './milestone.service';

async function run() {
  const originalFrom = supabaseAdmin.from;
  const queries: Array<{ table: string }> = [];

  const rows = [
    {
      id: 'm-1',
      project_id: 'proj-1',
      phase_id: 'phase-1',
      workflow_stage_id: 'stage-1',
      name: 'Stage 1',
      description: null,
      step_order: 1,
      status: 'IN_PROGRESS',
      pic_id: 'sa-1',
      started_at: '2026-12-01T00:00:00Z',
      start_date: '2026-12-01',
      duration_working_days: 3,
      due_date: '2099-12-10',
      completed_at: null,
      pic: { id: 'sa-1', full_name: 'SA One', email: 'sa@example.test', role: 'SA' },
      workflow_stage: { id: 'stage-1', default_role: 'SA', stage_key: 'KAK_RFP' },
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    },
    {
      id: 'm-2',
      project_id: 'proj-1',
      phase_id: 'phase-1',
      workflow_stage_id: 'stage-2',
      name: 'Stage 2',
      description: null,
      step_order: 2,
      status: 'CREATED',
      pic_id: 'sales-1',
      started_at: null,
      start_date: null,
      duration_working_days: null,
      due_date: null,
      completed_at: null,
      pic: null,
      workflow_stage: { id: 'stage-2', default_role: 'SALES', stage_key: 'TENDER_PROCESS' },
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    },
  ];

  const approvals = [
    {
      id: 'app-new',
      milestone_id: 'm-1',
      deadline_history_id: 'hist-new',
      status: 'PENDING',
      requested_by: 'sales-1',
      reviewed_by: null,
      review_note: null,
      requested_at: '2026-12-02T00:00:00Z',
      reviewed_at: null,
    },
    {
      id: 'app-old',
      milestone_id: 'm-1',
      deadline_history_id: 'hist-old',
      status: 'APPROVED',
      requested_by: 'sales-1',
      reviewed_by: 'head-1',
      review_note: 'ok',
      requested_at: '2026-12-01T00:00:00Z',
      reviewed_at: '2026-12-01T01:00:00Z',
    },
  ];

  (supabaseAdmin as any).from = (table: string) => {
    queries.push({ table });
    const q: any = {
      select: () => q,
      eq: () => q,
      in: () => q,
      gte: () => q,
      lte: () => q,
      order: () => q,
      single: async () => {
        if (table === 'projects') {
          return {
            data: {
              id: 'proj-1',
              name: 'Demo',
              sales_id: 'sales-1',
              pic_id: 'sa-1',
              scenario_id: 'scen-1',
              current_scenario_id: 'scen-1',
              active_phase_id: 'phase-1',
              selected_document_keys: [],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      then: (resolve: any) => {
        let data: any[] = [];
        if (table === 'project_milestones') data = rows;
        else if (table === 'holidays') data = [];
        else if (table === 'milestone_deadline_approvals') data = approvals;
        else if (table === 'milestone_deadline_history') {
          data = [
            {
              id: 'hist-new',
              start_date: '2026-12-01',
              duration_working_days: 3,
              due_date: '2099-12-10',
              change_reason: 'Initial schedule',
            },
          ];
        } else if (table === 'users') {
          data = [{ id: 'sales-1', full_name: 'Sales One', email: 'sales@example.test' }];
        }
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return q;
  };

  try {
    const result = await MilestoneService.list('proj-1', {
      userId: 'head-1',
      role: 'HEAD_SA',
      fullName: 'Head SA',
    });

    assert.equal(result.length, 2);
    assert.equal(result[0].deadline_approval?.id, 'app-new', 'First milestone gets latest deadline approval');
    assert.equal(result[0].deadline_approval?.deadline?.due_date, '2099-12-10');
    assert.equal(result[0].deadline_status_info?.deadline_status, 'ON_TRACK');
    assert.equal(result[1].deadline_approval, null);
    assert.equal(result[1].deadline_status_info?.deadline_status, 'NOT_SET');

    assert.equal(queries.filter((q) => q.table === 'holidays').length, 1, 'Batch holiday lookup runs at most once');
    assert.equal(
      queries.filter((q) => q.table === 'milestone_deadline_approvals').length,
      1,
      'Batch deadline approvals lookup runs once'
    );
    console.log('Milestone batch deadline_approval and deadline_status_info enrichment: passed');
  } finally {
    (supabaseAdmin as any).from = originalFrom;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
