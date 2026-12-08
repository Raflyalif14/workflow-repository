import assert from 'node:assert/strict';
import { saveProjectTimelineSchema } from '../validators/project-plan.validator';
import { ProjectPlanApprovalService } from './project-plan-approval.service';
import { HolidayService } from './holiday.service';
import { DeadlineController } from '../controllers/deadline.controller';
import { supabaseAdmin } from '../config/supabase';

async function run() {
  const milestoneId = '11111111-1111-4111-8111-111111111111';
  const outputId = '22222222-2222-4222-8222-222222222222';

  // 1. Zod validator rejects Saturday & Sunday startDate
  assert.equal(
    saveProjectTimelineSchema.safeParse({
      milestones: [{ milestoneId, startDate: '2026-12-05', durationWorkingDays: 2 }],
    }).success,
    false,
    'Saturday startDate must fail validator'
  );
  assert.equal(
    saveProjectTimelineSchema.safeParse({
      milestones: [{ milestoneId, startDate: '2026-12-06', durationWorkingDays: 2 }],
    }).success,
    false,
    'Sunday startDate must fail validator'
  );
  assert.equal(
    saveProjectTimelineSchema.safeParse({
      milestones: [{ milestoneId, startDate: '2026-12-07', durationWorkingDays: 2 }],
    }).success,
    true,
    'Monday startDate passes validator'
  );

  // 2. Service rejects weekend and active holiday startDate on both standard & output timelines
  const service = ProjectPlanApprovalService as any;
  const originals = {
    project: service.getProject,
    workflow: service.getWorkflowMode,
    timeline: service.getTimelineMilestones,
    from: supabaseAdmin.from,
    rpc: supabaseAdmin.rpc,
    holidaysBetween: HolidayService.getActiveHolidaysBetween,
    holidaysAll: HolidayService.getActiveHolidays,
  };

  try {
    service.getProject = async () => ({
      id: 'proj-1',
      sales_id: 'sales-1',
      active_phase_id: 'phase-1',
    });
    service.getWorkflowMode = async () => 'OPERATIONAL_V2';
    service.getTimelineMilestones = async () => [{ id: milestoneId, step_order: 1 }];
    HolidayService.getActiveHolidaysBetween = async () => ['2026-12-25'];
    HolidayService.getActiveHolidays = async () => ['2026-12-25'];
    (supabaseAdmin as any).from = (table: string) => {
      assert.equal(table, 'project_output_documents');
      return {
        select: () => ({
          eq: async () => ({
            data: [{ id: outputId, phase_id: 'phase-1', milestone_id: milestoneId, is_selected: true, is_required: true }],
            error: null,
          }),
        }),
      };
    };
    (supabaseAdmin as any).rpc = async () => ({
      data: { value: [], replayed: false },
      error: null,
    });

    const actor = { userId: 'sales-1', role: 'SALES', fullName: 'Sales Owner' };

    await assert.rejects(
      ProjectPlanApprovalService.saveTimeline(
        'proj-1',
        { milestones: [{ milestoneId, startDate: '2026-12-05', durationWorkingDays: 2 }] },
        actor
      ),
      /working day/
    );

    await assert.rejects(
      ProjectPlanApprovalService.saveTimeline(
        'proj-1',
        { milestones: [{ milestoneId, startDate: '2026-12-25', durationWorkingDays: 2 }] },
        actor
      ),
      /active holiday/
    );

    await assert.rejects(
      ProjectPlanApprovalService.saveTimeline(
        'proj-1',
        { milestones: [{ milestoneId, outputDocumentId: outputId, startDate: '2026-12-25', durationWorkingDays: 2 }] },
        actor
      ),
      /active holiday/
    );

    // 3. DeadlineController.listHolidays exposes active holidays
    let payload: any = null;
    await DeadlineController.listHolidays(
      { user: actor } as any,
      {
        status: () => ({
          json: (body: any) => {
            payload = body;
          },
        }),
      } as any
    );
    assert.deepEqual(payload?.data, ['2026-12-25']);

    console.log('Backend timeline startDate weekend/holiday guards & holidays endpoint: passed');
  } finally {
    service.getProject = originals.project;
    service.getWorkflowMode = originals.workflow;
    service.getTimelineMilestones = originals.timeline;
    supabaseAdmin.from = originals.from;
    supabaseAdmin.rpc = originals.rpc;
    HolidayService.getActiveHolidaysBetween = originals.holidaysBetween;
    HolidayService.getActiveHolidays = originals.holidaysAll;
  }
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
