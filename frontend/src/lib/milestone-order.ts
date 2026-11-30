type WorkflowStageRef = { default_role?: string | null; stage_key?: string | null };
type ScheduledMilestone = {
  id?: string;
  start_date?: string | null;
  duration_working_days?: number | null;
  step_order?: number;
  workflow_stage?: WorkflowStageRef | WorkflowStageRef[] | null;
};

export function isFinalSalesStage(milestone: ScheduledMilestone): boolean {
  const stage = Array.isArray(milestone.workflow_stage)
    ? milestone.workflow_stage[0]
    : milestone.workflow_stage;
  return stage?.default_role === 'SALES' || stage?.stage_key === 'TENDER_PROCESS';
}

/** Planning dates determine presentation; step_order remains the stable stage identity, and final Sales stage always trails SA work. */
export function compareMilestoneSchedule(a: ScheduledMilestone, b: ScheduledMilestone) {
  const roleDiff = (isFinalSalesStage(a) ? 1 : 0) - (isFinalSalesStage(b) ? 1 : 0);
  if (roleDiff !== 0) return roleDiff;
  const date = (value?: string | null) => value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '9999-12-31';
  const duration = (value?: number | null) => typeof value === 'number' && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
  return date(a.start_date).localeCompare(date(b.start_date)) || duration(a.duration_working_days) - duration(b.duration_working_days)
    || (a.step_order ?? 0) - (b.step_order ?? 0) || (a.id || '').localeCompare(b.id || '');
}

/** Work Stage is the earliest unfinished scheduled work, even if another stage has already started. */
export function getScheduledWorkStage<T extends ScheduledMilestone & { status: string }>(milestones: T[]): T | null {
  return [...milestones].filter(m => !['COMPLETED', 'APPROVED'].includes(m.status)).sort(compareMilestoneSchedule)[0] ?? null;
}
