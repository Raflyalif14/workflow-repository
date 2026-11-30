import { readApprovalRows } from './approval-rows';
import { dashboardMeetingTasks, DashboardMeetingRow } from './dashboard-meeting-tasks';
import { supabaseAdmin } from '../config/supabase';
import { getDateOnlyKeyInTimeZone } from '../utils/dates';
import { UserRole } from '../validators/auth.validator';
import { RequestTiming, timeOperation } from '../utils/request-timing';
import { DASHBOARD_ACTIVITY_ACTIONS } from '../constants/dashboard-activity';
import type { DashboardActivityFilters } from '../validators/dashboard-activity.validator';
import { compareMilestoneSchedule } from '../utils/milestone-order';
import { resolveScenarioKey, ALL_OUTPUT_DEFINITIONS } from '../constants/scenarios';

const outputDefinitionMap = new Map(ALL_OUTPUT_DEFINITIONS.map(d => [d.key, d.name]));

export const DASHBOARD_ACTIVITY_PAGE_SIZE = 8;

type ActivityCursor = { createdAt: string; id: string };
export class DashboardActivityError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message); }
}

function encodeActivityCursor(row: DashboardActivityRow): string {
  return Buffer.from(JSON.stringify({ createdAt: row.created_at, id: row.id })).toString('base64url');
}

function decodeActivityCursor(value?: string): ActivityCursor | null {
  if (value === undefined) return null;
  try {
    if (!value || value.length > 500 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.id)
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(parsed.createdAt)
      || !Number.isFinite(Date.parse(parsed.createdAt))) throw new Error();
    // Preserve PostgreSQL microseconds; conversion to JS ISO would truncate them.
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch { throw new DashboardActivityError('Invalid activity cursor.', 422); }
}

function mapRecentActivity(activity: DashboardActivityRow, projects: Map<string, DashboardProjectRow>, users: Map<string, DashboardUserRow>) {
  const user = activity.user_id ? users.get(activity.user_id) : null;
  const project = activity.project_id ? projects.get(activity.project_id) : null;
  return {
    id: activity.id, action: activity.action, entityType: 'ACTIVITY_LOG',
    details: activity.description || activity.action, createdAt: activity.created_at,
    user: { id: user?.id || activity.user_id || 'unknown', fullName: user?.full_name || 'Unknown User', role: user?.role || 'UNKNOWN' },
    project: project ? { id: project.id, name: project.name, projectCode: project.id.slice(0, 8) } : null,
  };
}

export type DashboardActor = {
  userId: string;
  role: UserRole | string;
  fullName?: string;
};

export type DashboardProjectRow = {
  id: string;
  name: string;
  customer: string | null;
  scenario_id: string | null;
  current_scenario_id?: string | null;
  active_phase_id?: string | null;
  phase_migration_state?: string | null;
  active_phase?: { id: string; project_id: string; scenario_id: string; phase_key: string; status?: string; sales_decision?: string | null } | null;
  phases?: Array<{ id: string; project_id: string; scenario_id: string; phase_key: string; status?: string; sales_decision?: string | null }>;
  sales_id: string | null;
  pic_id: string | null;
  status: string;
  is_postponed?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
  estimated_revenue?: number | string | null;
  final_contract_value?: number | string | null;
};

export type DashboardMilestoneRow = {
  id: string;
  project_id: string;
  phase_id?: string | null;
  pic_id?: string | null;
  status: string;
  due_date: string | null;
  name?: string;
  start_date?: string | null;
  duration_working_days?: number | null;
  step_order?: number;
  workflow_stage?: { default_role: string; stage_key?: string | null } | { default_role: string; stage_key?: string | null }[] | null;
};

export type DashboardScenarioRow = {
  id: string;
  name: string;
};

export type DashboardApprovalRow = {
  id?: string;
  milestone_id: string;
  status: string;
  submitted_at?: string | null;
};

export type DashboardProjectPlanApprovalRow = {
  id?: string;
  project_id: string;
  phase_id?: string | null;
  status: string;
  submitted_at?: string | null;
  created_at?: string | null;
};

type DashboardWorkTask = {
  salesTask?: boolean;
  tenderResultTask?: boolean;
  action?: 'PRA_TENDER_DECISION' | 'PLAN_REVISION';
  kind?: string;
  placement?: string;
  id: string;
  projectId: string;
  projectName: string;
  name: string | null;
  status: string;
  dueDate: string | null;
  startDate: string | null;
  href: string;
};

export type DashboardActivityRow = {
  id: string;
  project_id: string | null;
  user_id: string | null;
  action: string;
  description: string | null;
  created_at: string;
};

export type DashboardUserRow = {
  id: string;
  full_name: string | null;
  role: string | null;
};

export type DashboardOutputDocumentRow = {
  project_id: string;
  phase_id?: string | null;
  milestone_id?: string;
  status: string;
  is_required: boolean;
  is_selected: boolean;
  document_key?: string | null;
};

export type DashboardOutputDocuments = {
  reviewQueue: Array<{ projectId: string; milestoneId: string; projectName: string; count: number }>;
  revisionQueue: Array<{ projectId: string; milestoneId: string; projectName: string; count: number }>;
  salesProgress: Array<{ projectId: string; approvedCount: number; selectedCount: number }>;
};

export type DashboardSalesResults = {
  totalEstimatedRevenue: number;
  finalContractValueTotal: number;
  waitingResult: { count: number; estimatedRevenue: number };
  won: { count: number; estimatedRevenue: number };
  lost: { count: number; estimatedRevenue: number };
};

export type DashboardSalesPipeline = {
  preTender: { active: number; postponed: number; estimatedRevenue: number };
  submissionTender: { advancedFromPreTender: number; inProgress: number; waitingResult: number; postponed: number; estimatedRevenue: number };
  results: { won: number; lost: number; finalRevenue: number };
};

function buildProjectPipeline(projects: DashboardProjectRow[], scenarioMap: Map<string, string>): DashboardSalesPipeline | null {
  const result: DashboardSalesPipeline = {
    preTender: { active: 0, postponed: 0, estimatedRevenue: 0 },
    submissionTender: { advancedFromPreTender: 0, inProgress: 0, waitingResult: 0, postponed: 0, estimatedRevenue: 0 },
    results: { won: 0, lost: 0, finalRevenue: 0 },
  };
  const amount = (value: number | string | null | undefined) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
  for (const project of new Map(projects.map(p => [p.id, p])).values()) {
    const phase = getWorkStatusPhase(project, scenarioMap);
    const status = getAllWorkStatusCategory(project);
    if (phase === undefined || !status) return null;
    if (phase === null) continue;
    if (project.active_phase_id && !Array.isArray(project.phases)) return null;
    const history = project.phases || [];
    const validHistory = (key: string) => history.some(p => p.project_id === project.id && p.phase_key === key
      && scenarioMap.get(p.scenario_id) === (key === 'PRA_TENDER' ? 'Pra-Tender' : 'On Submission Tender'));
    // Count recorded transitions once per project, including finished tender results.
    // Direct tender projects do not have a Pra-Tender phase and are not transitions.
    if (validHistory('PRA_TENDER') && validHistory('ON_SUBMISSION_TENDER')) result.submissionTender.advancedFromPreTender++;
    if (phase === 'PRA_TENDER') {
      if (status === 'active') result.preTender.active++;
      if (status === 'postponed') result.preTender.postponed++;
      if (status === 'active' || status === 'postponed') result.preTender.estimatedRevenue += amount(project.estimated_revenue);
    } else {
      if (status === 'active') result.submissionTender.inProgress++;
      if (status === 'waitingResult') result.submissionTender.waitingResult++;
      if (status === 'postponed') result.submissionTender.postponed++;
      if (['active', 'waitingResult', 'postponed'].includes(status)) result.submissionTender.estimatedRevenue += amount(project.estimated_revenue);
      if (status === 'won') { result.results.won++; result.results.finalRevenue += amount(project.final_contract_value); }
      if (status === 'lost') result.results.lost++;
    }
  }
  return result;
}

export type DashboardHeadSaProjectValues = {
  active: { count: number; estimatedRevenue: number };
  won: { count: number; finalContractValue: number };
};

export type DashboardPhaseWorkStatus = {
  PRA_TENDER: { active: number; postponed: number };
  ON_SUBMISSION_TENDER: { won: number; lost: number };
};

export type DashboardAllWorkStatus = {
  total: number; planning: number; active: number; postponed: number;
  completed: number; won: number; lost: number; waitingResult: number; cancelled: number;
};

// Only statuses supported by the active Supabase schema. WAITING_RESULT is
// unfinished Sales work, and CANCELLED is distinct from successful completion.
function getAllWorkStatusCategory(project: DashboardProjectRow): Exclude<keyof DashboardAllWorkStatus, 'total'> | null {
  if (!['DRAFT', 'ACTIVE', 'POSTPONED', 'WAITING_RESULT', 'COMPLETED', 'WON', 'LOST', 'CANCELLED'].includes(project.status)) return null;
  if (project.status === 'COMPLETED') return 'completed';
  if (project.status === 'WON') return 'won';
  if (project.status === 'LOST') return 'lost';
  if (project.status === 'CANCELLED') return 'cancelled';
  if (project.status === 'POSTPONED') return 'postponed';
  if (project.is_postponed !== null && typeof project.is_postponed !== 'boolean') return null;
  if (project.is_postponed === true) return 'postponed';
  if (project.status === 'DRAFT') return 'planning';
  if (project.status === 'ACTIVE') return 'active';
  return 'waitingResult';
}

function buildAllWorkStatus(projects: DashboardProjectRow[]): DashboardAllWorkStatus | null {
  const counts: DashboardAllWorkStatus = {
    total: 0, planning: 0, active: 0, postponed: 0,
    completed: 0, won: 0, lost: 0, waitingResult: 0, cancelled: 0
  };
  const seen = new Map<string, string>();
  for (const project of projects) {
    const category = getAllWorkStatusCategory(project);
    if (!project.id || !category) return null;
    const previous = seen.get(project.id);
    if (previous && previous !== category) return null;
    if (previous) continue;
    seen.set(project.id, category);
    counts[category]++; counts.total++;
  }
  return counts;
}

// undefined means incomplete/inconsistent source data; null means a legitimate
// legacy scenario outside the two phases represented by this panel.
function getWorkStatusPhase(project: DashboardProjectRow, scenarioMap: Map<string, string>) {
  if (project.active_phase_id) {
    const phase = project.active_phase;
    if (!phase || phase.id !== project.active_phase_id || phase.project_id !== project.id
      || !project.current_scenario_id || phase.scenario_id !== project.current_scenario_id
      || !['PRA_TENDER', 'ON_SUBMISSION_TENDER'].includes(phase.phase_key)
      || scenarioMap.get(phase.scenario_id) !== (phase.phase_key === 'PRA_TENDER' ? 'Pra-Tender' : 'On Submission Tender')) return undefined;
    return phase.phase_key;
  }
  // Unclassified legacy projects retain their original scenario. Never infer a
  // missing READY phase from output groups or from the original scenario.
  if (project.phase_migration_state != null && project.phase_migration_state !== 'LEGACY_REVIEW') return undefined;
  if (project.active_phase || (project.current_scenario_id != null && project.current_scenario_id !== project.scenario_id)) return undefined;
  if (!project.scenario_id || !scenarioMap.has(project.scenario_id)) return undefined;
  const name = project.scenario_id ? scenarioMap.get(project.scenario_id) : null;
  return name === 'Pra-Tender' ? 'PRA_TENDER'
    : name === 'On Submission Tender' ? 'ON_SUBMISSION_TENDER' : null;
}

function buildPhaseWorkStatus(projects: DashboardProjectRow[], scenarioMap: Map<string, string>): DashboardPhaseWorkStatus | null {
  const counts: DashboardPhaseWorkStatus = {
    PRA_TENDER: { active: 0, postponed: 0 }, ON_SUBMISSION_TENDER: { won: 0, lost: 0 },
  };
  const seen = new Map<string, string>();
  for (const project of projects) {
    const phase = getWorkStatusPhase(project, scenarioMap);
    // Do not publish partial counts (including an apparently valid zero) when
    // one scoped project's phase cannot be determined. Other panels stay usable.
    const category = getAllWorkStatusCategory(project);
    if (phase === undefined || !project.id || !category) return null;
    const identity = `${phase}:${category}`;
    if (seen.has(project.id)) {
      if (seen.get(project.id) !== identity) return null;
      continue;
    }
    seen.set(project.id, identity);
    if (phase === 'PRA_TENDER' && !['COMPLETED', 'CANCELLED', 'WON', 'LOST'].includes(project.status)) {
      if (project.status === 'POSTPONED' || project.is_postponed === true) counts.PRA_TENDER.postponed++;
      else if (project.status === 'ACTIVE') counts.PRA_TENDER.active++;
    } else if (phase === 'ON_SUBMISSION_TENDER') {
      if (project.status === 'WON') counts.ON_SUBMISSION_TENDER.won++;
      else if (project.status === 'LOST') counts.ON_SUBMISSION_TENDER.lost++;
    }
  }
  return counts;
}

export type DashboardSaUserRow = {
  id: string;
  full_name: string | null;
  role: string | null;
  is_active: boolean | null;
};

export type DashboardSaWorkload = {
  workItems?: Array<{
    id: string; projectId: string; projectName: string; name: string;
    status: string; dueDate: string | null; startDate: string | null; activeWork: boolean
  }>;

  saId: string;
  saName: string;
  activeProjectCount: number;
  activeMilestoneCount: number;
  overdueCount: number;
  revisionCount: number;
  waitingReviewCount: number;
  nearestDeadline: string | null;
};

export type DashboardSourceRows = {
  meetings?: DashboardMeetingRow[];
  projects: DashboardProjectRow[];
  milestones: DashboardMilestoneRow[];
  scenarios: DashboardScenarioRow[];
  deadlineApprovals: DashboardApprovalRow[];
  projectPlanApprovals: DashboardProjectPlanApprovalRow[];
  activityLogs: DashboardActivityRow[];
  activityTotal?: number;
  users: DashboardUserRow[];
  outputDocuments?: DashboardOutputDocumentRow[];
  saUsers?: DashboardSaUserRow[];
};

const LIVE_PROJECT_STATUSES = ['DRAFT', 'ACTIVE', 'POSTPONED', 'WAITING_RESULT', 'WON', 'LOST', 'COMPLETED', 'CANCELLED'] as const;
const COMPLETED_MILESTONE_STATUSES = new Set(['COMPLETED', 'APPROVED']);
const SA_ACTIONABLE_MILESTONE_STATUSES = new Set(['IN_PROGRESS']);
const PROJECT_STATUS_COLORS: Record<string, string> = {
  DRAFT: '#64748b',
  ACTIVE: '#3b82f6',
  POSTPONED: '#f59e0b',
  COMPLETED: '#22c55e',
  WAITING_RESULT: '#f59e0b',
  WON: '#22c55e',
  LOST: '#ef4444',
  CANCELLED: '#ef4444',
};

const todayKey = () => new Date().toISOString().slice(0, 10);
const dateOnly = (value: string) => value.slice(0, 10);

const getValidDateOnly = (value?: string | null): string | null => {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;

  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
};

export function isProjectVisibleToActor(project: DashboardProjectRow, actor: DashboardActor) {
  if (actor.role === 'SUPER_ADMIN' || actor.role === 'HEAD_SA') return true;
  if (actor.role === 'SALES') return project.sales_id === actor.userId;
  if (actor.role === 'SA') return project.pic_id === actor.userId;
  return false;
}

export function isMilestoneCompletedLike(status: string) {
  return COMPLETED_MILESTONE_STATUSES.has(status);
}

export function countOverdueMilestones(
  milestones: DashboardMilestoneRow[],
  projects: DashboardProjectRow[],
  today = todayKey()
) {
  const projectMap = new Map(projects.map((project) => [project.id, project]));

  return milestones.filter((milestone) => {
    const project = projectMap.get(milestone.project_id);
    if (
      !project ||
      project.status === 'DRAFT' ||
      project.status === 'CANCELLED' ||
      project.status === 'POSTPONED' ||
      ['COMPLETED', 'WAITING_RESULT', 'WON', 'LOST'].includes(project.status) ||
      project.is_postponed
    ) {
      return false;
    }
    if (!milestone.due_date || isMilestoneCompletedLike(milestone.status)) return false;
    return dateOnly(milestone.due_date) < today;
  }).length;
}

export function countWaitingApprovals(
  milestoneIds: Set<string>,
  ...approvalGroups: DashboardApprovalRow[][]
) {
  return approvalGroups.flat().filter(
    (approval) => approval.status === 'PENDING' && milestoneIds.has(approval.milestone_id)
  ).length;
}

function buildSaWorkload(
  rows: DashboardSourceRows,
  projects: DashboardProjectRow[],
  milestones: DashboardMilestoneRow[],
  today: string
): DashboardSaWorkload[] {
  const activeProjects = projects.filter((project) => project.status === 'ACTIVE' && !project.is_postponed);
  const activeProjectIds = new Set(activeProjects.map((project) => project.id));
  const activeProjectById = new Map(activeProjects.map((project) => [project.id, project]));
  const outputRows = (rows.outputDocuments || []).filter((output) =>
    activeProjectIds.has(output.project_id) && (output.is_required || output.is_selected)
  );

  return (rows.saUsers || [])
    .filter((user) => user.role === 'SA' && user.is_active === true)
    .map((sa) => {
      const saProjects = activeProjects.filter((project) => project.pic_id === sa.id);
      const saProjectIds = new Set(saProjects.map((project) => project.id));
      const saMilestones = milestones.filter((milestone) => {
        const project = activeProjectById.get(milestone.project_id);
        return Boolean(project && (milestone.pic_id || project.pic_id) === sa.id);
      });
      const actionableMilestones = saMilestones.filter((milestone) =>
        SA_ACTIONABLE_MILESTONE_STATUSES.has(milestone.status)
        && (!milestone.workflow_stage || (Array.isArray(milestone.workflow_stage) ? milestone.workflow_stage[0]?.default_role : milestone.workflow_stage.default_role) === 'SA')
      );
      const revisionCount = outputRows.filter((output) => output.project_id && saProjectIds.has(output.project_id) && output.status === 'REVISION_REQUIRED').length;
      const waitingReviewCount = outputRows.filter((output) =>
        saProjectIds.has(output.project_id) && output.status === 'IN_REVIEW'
      ).length;
      const actionableDueDates = actionableMilestones
        .map((milestone) => getValidDateOnly(milestone.due_date))
        .filter((dueDate): dueDate is string => Boolean(dueDate));

      return {
        workItems: saMilestones.filter(milestone => !isMilestoneCompletedLike(milestone.status)
          && (!milestone.workflow_stage || (Array.isArray(milestone.workflow_stage) ? milestone.workflow_stage[0]?.default_role : milestone.workflow_stage.default_role) === 'SA'))
          .map(milestone => ({
            id: milestone.id, projectId: milestone.project_id,
            projectName: activeProjectById.get(milestone.project_id)!.name,
            name: milestone.name || 'Milestone', status: milestone.status,
            dueDate: getValidDateOnly(milestone.due_date), startDate: getValidDateOnly(milestone.start_date || null),
            activeWork: SA_ACTIONABLE_MILESTONE_STATUSES.has(milestone.status),
          })).sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.id.localeCompare(b.id)),
        saId: sa.id,
        saName: sa.full_name || 'Solution Architect',
        activeProjectCount: saProjects.length,
        activeMilestoneCount: actionableMilestones.length,
        overdueCount: actionableDueDates.filter((dueDate) => dueDate < today).length,
        revisionCount,
        waitingReviewCount,
        nearestDeadline: actionableDueDates.sort((left, right) => left.localeCompare(right))[0] || null,
      };
    });
}

function sortNewestFirst<T extends { created_at?: string | null; updated_at?: string | null }>(items: T[]) {
  return [...items].sort((a, b) =>
    (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '')
  );
}

function calculateProjectProgress(project: DashboardProjectRow, milestones: DashboardMilestoneRow[], today: string, outputs: DashboardOutputDocumentRow[] = []) {
  const total = milestones.length;
  const deliveryCompleted = ['COMPLETED', 'WAITING_RESULT', 'WON', 'LOST'].includes(project.status);
  const completed = deliveryCompleted
    ? total
    : milestones.filter((milestone) => isMilestoneCompletedLike(milestone.status)).length;
  const percentage = deliveryCompleted
    ? 100
    : total > 0
      ? Math.round((completed / total) * 100)
      : 0;
  const overdue = countOverdueMilestones(milestones, [project], today);

  const activeMilestone = [...milestones].filter(m => !isMilestoneCompletedLike(m.status)).sort(compareMilestoneSchedule)[0];
  let currentStage: string | null = null;
  if (activeMilestone) {
    const selectedOutputs = outputs.filter(o => o.milestone_id === activeMilestone.id && (o.is_required || o.is_selected));
    const outputNames = selectedOutputs.map(o => o.document_key ? (outputDefinitionMap.get(o.document_key) || o.document_key) : null).filter(Boolean);
    if (outputNames.length === 1) {
      currentStage = outputNames[0];
    } else if (outputNames.length > 1) {
      currentStage = outputNames.join(' • ');
    } else {
      currentStage = activeMilestone.name || null;
    }
  } else {
    const activePhase = project.phases?.find(p => p.id === project.active_phase_id) || project.active_phase;
    const isWaitingSalesDecision = activePhase
      && activePhase.id === project.active_phase_id
      && activePhase.phase_key === 'PRA_TENDER'
      && activePhase.status === 'COMPLETED'
      && !activePhase.sales_decision
      && !project.phases?.some(p => p.phase_key === 'ON_SUBMISSION_TENDER');
    if (isWaitingSalesDecision) {
      currentStage = 'Waiting Sales Decision';
    }
  }

  return {
    id: project.id,
    name: project.name,
    projectCode: project.id.slice(0, 8),
    clientName: project.customer || '-',
    status: project.status,
    progress: percentage,
    targetEndDate: null,
    totalMilestones: total,
    completedMilestones: completed,
    overdueMilestones: overdue,
    percentage,
    estimatedRevenue: project.estimated_revenue == null ? null : Number(project.estimated_revenue),
    finalRevenue: project.status === 'WON' && project.final_contract_value != null ? Number(project.final_contract_value) : null,
    currentStage,
  };
}

export function buildDashboardOverviewFromRows(
  rows: DashboardSourceRows,
  actor: DashboardActor,
  today = todayKey()
) {
  const projects = rows.projects.filter((project) => isProjectVisibleToActor(project, actor));
  const projectIds = new Set(projects.map((project) => project.id));
  const phaseByProject = new Map(projects.map(project => [project.id, project.active_phase_id]));
  const milestones = rows.milestones.filter((milestone) => projectIds.has(milestone.project_id) && (!phaseByProject.get(milestone.project_id) || milestone.phase_id === phaseByProject.get(milestone.project_id)));
  const outputRows = (rows.outputDocuments || []).filter((output) => projectIds.has(output.project_id) && (!phaseByProject.get(output.project_id) || output.phase_id === phaseByProject.get(output.project_id)));
  const scenarioMap = new Map(rows.scenarios.map((scenario) => [scenario.id, scenario.name]));
  const userMap = new Map(rows.users.map((user) => [user.id, user]));
  const projectMap = new Map(projects.map((project) => [project.id, project]));

  const meetingTasks = dashboardMeetingTasks(rows.meetings || [], projects, actor);
  const statusCounts = new Map<string, number>();
  for (const project of projects) {
    statusCounts.set(project.status, (statusCounts.get(project.status) || 0) + 1);
  }

  const scenarioCounts = new Map<string, { scenarioId: string; scenarioName: string; count: number }>();
  for (const project of projects) {
    const scenarioId = project.scenario_id || 'unknown';
    const current = scenarioCounts.get(scenarioId) || {
      scenarioId,
      scenarioName: project.scenario_id ? scenarioMap.get(project.scenario_id) || 'Unknown' : 'Unknown',
      count: 0,
    };
    current.count += 1;
    scenarioCounts.set(scenarioId, current);
  }

  const projectProgress = sortNewestFirst(
    projects.filter((project) => ['ACTIVE', 'POSTPONED', 'WAITING_RESULT', 'WON', 'LOST', 'COMPLETED'].includes(project.status))
  )
    .map((project) =>
    ({
      ...calculateProjectProgress(
        project,
        milestones.filter((milestone) => milestone.project_id === project.id),
        today,
        outputRows.filter((o) => o.project_id === project.id)
      ), scenarioKey: project.active_phase?.phase_key || resolveScenarioKey(scenarioMap.get(project.current_scenario_id || project.scenario_id || ''))
    })
    );

  const activityRows = rows.activityLogs
    .filter(activity => activity.project_id && projectIds.has(activity.project_id) && activity.action !== 'DOCUMENT_ACCESS_CHANGED')
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const activityPage = activityRows.slice(0, DASHBOARD_ACTIVITY_PAGE_SIZE);
  const recentActivity = activityPage.map(activity => mapRecentActivity(activity, projectMap, userMap));
  const recentActivityPagination = {
    projects: projects.map(project => ({ id: project.id, name: project.name })),
    page: 1,
    total: rows.activityTotal ?? activityRows.length,
    totalPages: Math.max(1, Math.ceil((rows.activityTotal ?? activityRows.length) / DASHBOARD_ACTIVITY_PAGE_SIZE)),
    pageSize: DASHBOARD_ACTIVITY_PAGE_SIZE,
    nextCursor: activityRows.length > DASHBOARD_ACTIVITY_PAGE_SIZE
      ? encodeActivityCursor(activityPage[activityPage.length - 1]) : null,
  };

  const postponedProjects = projects.filter((project) => project.status === 'POSTPONED' || project.is_postponed).length;
  const cancelledProjects = statusCounts.get('CANCELLED') || 0;
  const activeMilestoneIds = new Set(
    milestones
      .filter((milestone) => projectMap.get(milestone.project_id)?.status === 'ACTIVE')
      .map((milestone) => milestone.id)
  );
  const pendingProjectPlans = rows.projectPlanApprovals.filter(
    (approval) => approval.status === 'PENDING' && projectIds.has(approval.project_id)
  ).length;
  const activeProjects = new Set(
    projects
      .filter((project) => project.status === 'ACTIVE' && !project.is_postponed)
      .map((project) => project.id)
  );
  const projectNameFor = (projectId: string) => projectMap.get(projectId)?.name || 'Project';
  const countByMilestone = (status: string) => {
    const groups = new Map<string, { projectId: string; milestoneId: string; projectName: string; count: number }>();
    for (const output of outputRows) {
      if (!activeProjects.has(output.project_id) || output.status !== status || !output.milestone_id) continue;
      const group = groups.get(output.milestone_id) || {
        projectId: output.project_id, milestoneId: output.milestone_id,
        projectName: projectNameFor(output.project_id), count: 0,
      };
      group.count += 1;
      groups.set(output.milestone_id, group);
    }
    return [...groups.values()];
  };
  const salesProgress = actor.role === 'SALES'
    ? projects.map((project) => {
      const selected = outputRows.filter((output) =>
        output.project_id === project.id && (output.is_required || output.is_selected)
      );
      return {
        projectId: project.id,
        approvedCount: selected.filter((output) => output.status === 'APPROVED').length,
        selectedCount: selected.length,
      };
    }).filter((item) => item.selectedCount > 0)
    : [];
  const amount = (value: number | string | null | undefined) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };
  const salesResults: DashboardSalesResults | null = actor.role === 'SALES'
    ? {
      totalEstimatedRevenue: projects.reduce((total, project) => total + amount(project.estimated_revenue), 0),
      finalContractValueTotal: projects.filter((project) => project.status === 'WON')
        .reduce((total, project) => total + amount(project.final_contract_value), 0),
      ...Object.fromEntries(([
        ['waitingResult', 'WAITING_RESULT'], ['won', 'WON'], ['lost', 'LOST'],
      ] as const).map(([key, status]) => {
        const matching = projects.filter((project) => project.status === status);
        return [key, {
          count: matching.length,
          estimatedRevenue: matching.reduce((total, project) => total + amount(project.estimated_revenue), 0),
        }];
      })) as Pick<DashboardSalesResults, 'waitingResult' | 'won' | 'lost'>,
    }
    : null;
  const headSaProjectValues: DashboardHeadSaProjectValues | null = actor.role === 'HEAD_SA'
    ? {
      active: projects.filter((project) => project.status === 'ACTIVE' && project.is_postponed !== true)
        .reduce((total, project) => ({
          count: total.count + 1,
          estimatedRevenue: total.estimatedRevenue + amount(project.estimated_revenue),
        }), { count: 0, estimatedRevenue: 0 }),
      won: projects.filter((project) => project.status === 'WON')
        .reduce((total, project) => ({
          count: total.count + 1,
          finalContractValue: total.finalContractValue + amount(project.final_contract_value),
        }), { count: 0, finalContractValue: 0 }),
    }
    : null;
  const saWorkload = ['HEAD_SA', 'SUPER_ADMIN', 'SA'].includes(actor.role)
    ? buildSaWorkload({ ...rows, saUsers: actor.role === 'SA' ? (rows.saUsers || []).filter(sa => sa.id === actor.userId) : rows.saUsers, outputDocuments: outputRows }, projects, milestones, today)
    : [];
  const phaseDecisionTasks = projects.flatMap(project => {
    const phase = project.phases?.find(p => p.id === project.active_phase_id) || project.active_phase;
    if (actor.role !== 'SALES' || project.sales_id !== actor.userId || project.status !== 'ACTIVE' || project.is_postponed
      || !phase || phase.id !== project.active_phase_id || phase.project_id !== project.id || phase.phase_key !== 'PRA_TENDER' || phase.status !== 'COMPLETED'
      || phase.sales_decision || project.phases?.some(p => p.phase_key === 'ON_SUBMISSION_TENDER')) return [];
    return [{ id: `phase-decision-${project.id}`, projectId: project.id, projectName: project.name, name: 'Decide next step after Pra-Tender', action: 'PRA_TENDER_DECISION' as const, status: 'CREATED', dueDate: null as string | null, startDate: null as string | null, href: `/projects/${project.id}#project-phase-panel` }];
  });
  const planTasks = projects.flatMap(project => {
    const phaseApprovals = rows.projectPlanApprovals.filter(
      a => a.project_id === project.id && (!project.active_phase_id || !a.phase_id || a.phase_id === project.active_phase_id)
    );
    const pending = phaseApprovals.some(a => a.status === 'PENDING');
    const sortedApprovals = [...phaseApprovals].sort((a, b) => {
      const aTime = Date.parse(a.submitted_at || a.created_at || '') || 0;
      const bTime = Date.parse(b.submitted_at || b.created_at || '') || 0;
      return bTime - aTime;
    });
    const latestApproval = sortedApprovals[0] ?? null;
    const rejectedPlan = project.status === 'DRAFT' && !pending && latestApproval?.status === 'REJECTED';
    const headTask = ['HEAD_SA', 'SUPER_ADMIN'].includes(actor.role) && (project.status === 'DRAFT' && pending || project.status === 'ACTIVE' && !project.pic_id);
    const salesTask = actor.role === 'SALES' && project.sales_id === actor.userId && project.status === 'DRAFT' && !pending;
    if (!headTask && !salesTask) return [];
    if (salesTask && rejectedPlan) {
      return [{ id: `plan-${project.id}`, projectId: project.id, projectName: project.name, name: 'Revise Project Plan', status: 'REJECTED', action: 'PLAN_REVISION' as const, dueDate: null as string | null, startDate: null as string | null, href: `/projects/${project.id}` }];
    }
    return [{ id: `plan-${project.id}`, projectId: project.id, projectName: project.name, name: salesTask ? 'Complete Project Plan' : pending ? 'Project Plan Review' : 'Assign PIC', status: 'CREATED', dueDate: null as string | null, startDate: null as string | null, href: `/projects/${project.id}` }];
  });

  return {
    summary: {
      totalProjects: projects.length,
      activeProjects: statusCounts.get('ACTIVE') || 0,
      completedProjects: (statusCounts.get('COMPLETED') || 0)
        + (statusCounts.get('WAITING_RESULT') || 0)
        + (statusCounts.get('WON') || 0)
        + (statusCounts.get('LOST') || 0),
      postponedProjects,
      onHoldProjects: postponedProjects,
      cancelledProjects,
      overdueMilestones: countOverdueMilestones(milestones, projects, today),
      waitingApproval: countWaitingApprovals(
        activeMilestoneIds,
        rows.deadlineApprovals
      ) + pendingProjectPlans + (actor.role === 'HEAD_SA'
        ? outputRows.filter((output) => activeProjects.has(output.project_id) && output.status === 'IN_REVIEW').length
        : 0),
    },
    scenarioDistribution: Array.from(scenarioCounts.values()).sort((a, b) => b.count - a.count),
    statusDistribution: LIVE_PROJECT_STATUSES.map((status) => ({
      status,
      count: statusCounts.get(status) || 0,
      color: PROJECT_STATUS_COLORS[status],
    })).filter((status) => status.count > 0),
    phaseWorkStatus: buildPhaseWorkStatus(projects, scenarioMap),
    allWorkStatus: buildAllWorkStatus(projects),
    projectProgress,
    recentActivity,
    recentActivityPagination,
    outputDocuments: {
      reviewQueue: actor.role === 'HEAD_SA' ? countByMilestone('IN_REVIEW') : [],
      revisionQueue: actor.role === 'SA' ? countByMilestone('REVISION_REQUIRED') : [],
      salesProgress,
    } satisfies DashboardOutputDocuments,
    saWorkload,
    salesResults,
    salesPipeline: actor.role === 'SALES' ? buildProjectPipeline(projects, scenarioMap) : null,
    projectPipeline: ['HEAD_SA', 'SUPER_ADMIN'].includes(actor.role) ? buildProjectPipeline(projects, scenarioMap) : null,
    headSaProjectValues,
    workTasks: milestones.filter(m => {
      const p = projectMap.get(m.project_id);
      if (!p || p.status !== 'ACTIVE' || p.is_postponed || isMilestoneCompletedLike(m.status) || !m.name) return false;
      const role = Array.isArray(m.workflow_stage) ? m.workflow_stage[0]?.default_role : m.workflow_stage?.default_role;
      return actor.role === 'SUPER_ADMIN' || actor.role === 'HEAD_SA'
        || actor.role === 'SALES' && role === 'SALES' && p.sales_id === actor.userId
        || actor.role === 'SA' && role === 'SA' && (m.pic_id || p.pic_id) === actor.userId;
    }).sort((a, b) => (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31') || compareMilestoneSchedule(a, b))
      .map<DashboardWorkTask>(m => {
        const stage = Array.isArray(m.workflow_stage) ? m.workflow_stage[0] : m.workflow_stage;
        const selectedOutputs = outputRows.filter(o => o.milestone_id === m.id && (o.is_required || o.is_selected));
        const outputNames = selectedOutputs.map(o => o.document_key ? (outputDefinitionMap.get(o.document_key) || o.document_key) : null).filter(Boolean);
        const resolvedName = outputNames.length === 1
          ? outputNames[0]
          : outputNames.length > 1
            ? outputNames.join(' • ')
            : m.name!;
        return {
          id: m.id, projectId: m.project_id, projectName: projectMap.get(m.project_id)!.name, name: resolvedName, status: m.status,
          dueDate: m.due_date, startDate: m.start_date || null, href: `/projects/${m.project_id}#project-milestone-${m.id}`,
          ...(stage?.default_role === 'SALES' ? { salesTask: true } : {}),
          ...(actor.role === 'SALES' && stage?.stage_key === 'TENDER_PROCESS' ? { tenderResultTask: true } : {}),
        };
      }).concat(planTasks).concat(meetingTasks).concat(phaseDecisionTasks),
  };
}

export function toSafeDashboardError(error: unknown, context: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[DashboardService] ${context}: ${message}`);
  return new Error('Failed to load dashboard data.');
}

async function getScopedProjects(actor: DashboardActor, activityOnly = false) {
  // All chart aggregates need the full role scope, not Supabase's default row cap.
  const projects: DashboardProjectRow[] = [];
  const pageSize = 250;
  for (let offset = 0; ; offset += pageSize) {
    let query = supabaseAdmin
      .from('projects')
      .select(activityOnly ? 'id,name,sales_id,pic_id' : 'id,name,customer,scenario_id,current_scenario_id,active_phase_id,phase_migration_state,active_phase:project_phases!projects_active_phase_id_fkey(id,project_id,scenario_id,phase_key,status,sales_decision),phases:project_phases!project_phases_project_id_fkey(id,project_id,scenario_id,phase_key,status,sales_decision),sales_id,pic_id,status,is_postponed,estimated_revenue,final_contract_value,created_at,updated_at')
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (actor.role === 'SALES') query = query.eq('sales_id', actor.userId);
    if (actor.role === 'SA') query = query.eq('pic_id', actor.userId);
    const { data, error } = await query;
    if (error) throw toSafeDashboardError(error, 'projects');
    if (!Array.isArray(data)) throw toSafeDashboardError(new Error('Missing project rows'), 'projects');
    // This named FK embeds a to-one phase; the untyped Supabase client infers
    // arrays for all embeds without generated relationship metadata.
    projects.push(...((data || []) as unknown as DashboardProjectRow[]));
    if (!data || data.length < pageSize) break;
  }
  return projects;
}

async function getActiveSolutionArchitects() {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('id,full_name,role,is_active')
    .eq('role', 'SA')
    .eq('is_active', true)
    .order('full_name', { ascending: true });

  if (error) throw toSafeDashboardError(error, 'solution_architects');
  return (data || []) as DashboardSaUserRow[];
}

async function getRowsByProjectIds(projectIds: string[], trace?: RequestTiming) {
  if (!projectIds.length) {
    return {
      milestones: [],
      scenarios: [],
      activityLogs: [],
      activityTotal: 0,
      users: [],
      deadlineApprovals: [],
      projectPlanApprovals: [],
      outputDocuments: [],
    };
  }

  // Project-plan approvals need only the scoped project IDs, so start them while the base batch runs.
  const projectPlanPromise = Promise.resolve(supabaseAdmin
    .from('project_plan_approvals')
    .select('id,project_id,phase_id,status,submitted_at,created_at')
    .in('status', ['PENDING', 'REJECTED'])
    .in('project_id', projectIds)
    .order('submitted_at', { ascending: false })
    .order('created_at', { ascending: false }));
  // The base batch can fail first; keep an early rejection handled without hiding it when awaited below.
  void projectPlanPromise.catch(() => undefined);

  const [milestoneResult, scenarioResult, activityResult, outputDocumentResult] = await timeOperation(trace, 'dashboard.base_queries', () => Promise.all([
    supabaseAdmin
      .from('project_milestones')
      .select('id,project_id,phase_id,pic_id,name,status,start_date,duration_working_days,step_order,due_date,workflow_stage:workflow_stages!project_milestones_workflow_stage_id_fkey(default_role,stage_key)')
      .in('project_id', projectIds),
    supabaseAdmin
      .from('scenarios')
      .select('id,name'),
    supabaseAdmin
      .from('activity_logs')
      .select('id,project_id,user_id,action,description,created_at', { count: 'exact' })
      .in('project_id', projectIds)
      .neq('action', 'DOCUMENT_ACCESS_CHANGED')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(DASHBOARD_ACTIVITY_PAGE_SIZE + 1),
    supabaseAdmin
      .from('project_output_documents')
      .select('project_id,phase_id,milestone_id,status,is_required,is_selected,document_key')
      .in('project_id', projectIds),
  ]));

  if (milestoneResult.error) throw toSafeDashboardError(milestoneResult.error, 'project_milestones');
  if (scenarioResult.error) throw toSafeDashboardError(scenarioResult.error, 'scenarios');
  if (activityResult.error) throw toSafeDashboardError(activityResult.error, 'activity_logs');
  if (!Number.isSafeInteger(activityResult.count) || activityResult.count! < 0) {
    throw toSafeDashboardError(new Error('Missing activity count'), 'activity_logs');
  }
  if (outputDocumentResult.error) throw toSafeDashboardError(outputDocumentResult.error, 'project_output_documents');

  const milestones = (milestoneResult.data || []) as DashboardMilestoneRow[];
  const milestoneIds = milestones.map((milestone) => milestone.id);
  const userIds = [
    ...new Set(
      ((activityResult.data || []) as DashboardActivityRow[])
        .map((activity) => activity.user_id)
        .filter((userId): userId is string => Boolean(userId))
    ),
  ];

  const [deadlineResult, projectPlanResult, userResult] = await timeOperation(trace, 'dashboard.approvals_and_users', () => Promise.all([
    milestoneIds.length
      ? supabaseAdmin
        .from('milestone_deadline_approvals')
        .select('id,milestone_id,status')
        .eq('status', 'PENDING')
        .in('milestone_id', milestoneIds)
      : Promise.resolve({ data: [], error: null }),
    projectPlanPromise,
    userIds.length
      ? supabaseAdmin
        .from('users')
        .select('id,full_name,role')
        .in('id', userIds)
      : Promise.resolve({ data: [], error: null }),
  ]));

  if (deadlineResult.error) throw toSafeDashboardError(deadlineResult.error, 'milestone_deadline_approvals');
  if (projectPlanResult.error) throw toSafeDashboardError(projectPlanResult.error, 'project_plan_approvals');
  if (userResult.error) throw toSafeDashboardError(userResult.error, 'users');

  return {
    milestones,
    scenarios: (scenarioResult.data || []) as DashboardScenarioRow[],
    activityLogs: (activityResult.data || []) as DashboardActivityRow[],
    activityTotal: activityResult.count!,
    users: (userResult.data || []) as DashboardUserRow[],
    deadlineApprovals: (deadlineResult.data || []) as DashboardApprovalRow[],
    projectPlanApprovals: (projectPlanResult.data || []) as DashboardProjectPlanApprovalRow[],
    outputDocuments: (outputDocumentResult.data || []) as DashboardOutputDocumentRow[],
  };
}

export class DashboardService {
  static async getActivityPage(actor: DashboardActor, cursorValue?: string | number, trace?: RequestTiming, filters: DashboardActivityFilters = {}) {
    if (!actor.userId || !['SALES', 'SA', 'HEAD_SA', 'SUPER_ADMIN'].includes(actor.role)) {
      throw new DashboardActivityError('Access denied.', 403);
    }
    const numbered = typeof cursorValue === 'number';
    if (numbered && (!Number.isSafeInteger(cursorValue) || cursorValue < 1)) throw new DashboardActivityError('Invalid activity page.', 422);
    const cursor = decodeActivityCursor(numbered ? undefined : cursorValue);
    const projects = await timeOperation(trace, 'dashboard.projects', () => getScopedProjects(actor, true));
    const projectOptions = projects.map(project => ({ id: project.id, name: project.name }));
    const scopedProjects = filters.projectId ? projects.filter(project => project.id === filters.projectId) : projects;
    if (!scopedProjects.length) return { items: [], nextCursor: null, pageSize: DASHBOARD_ACTIVITY_PAGE_SIZE, page: 1, total: 0, totalPages: 1, projects: projectOptions };
    // Count and rows use identical access filters. Only a single page of rows is downloaded.
    const scopedActivity = (options?: { count: 'exact'; head: true }) => {
      let query = supabaseAdmin.from('activity_logs')
        .select('id,project_id,user_id,action,description,created_at', options).in('project_id', scopedProjects.map(project => project.id))
        .neq('action', 'DOCUMENT_ACCESS_CHANGED');
      if (filters.kind) query = query.in('action', [...DASHBOARD_ACTIVITY_ACTIONS[filters.kind]]);
      if (filters.from) query = query.gte('created_at', filters.from);
      if (filters.to) query = query.lt('created_at', filters.to);
      return query;
    };
    let pageNumber = 1, total: number | undefined, totalPages: number | undefined;
    if (numbered) {
      const result = await timeOperation(trace, 'dashboard.activity_count', async () => await scopedActivity({ count: 'exact', head: true }));
      if (result.error || !Number.isSafeInteger(result.count) || result.count! < 0) throw toSafeDashboardError(result.error || new Error('Missing activity count'), 'activity_count');
      total = result.count!;
      totalPages = Math.max(1, Math.ceil(total / DASHBOARD_ACTIVITY_PAGE_SIZE));
      pageNumber = Math.min(cursorValue, totalPages);
    }
    // Scope is recalculated for every page; a cursor never grants project access.
    let query = scopedActivity()
      .order('created_at', { ascending: false }).order('id', { ascending: false });
    query = numbered ? query.range((pageNumber - 1) * DASHBOARD_ACTIVITY_PAGE_SIZE, pageNumber * DASHBOARD_ACTIVITY_PAGE_SIZE - 1)
      : query.limit(DASHBOARD_ACTIVITY_PAGE_SIZE + 1);
    if (cursor) query = query.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`);
    const { data, error } = await timeOperation(trace, 'dashboard.base_queries', async () => await query);
    if (error || !Array.isArray(data)) throw toSafeDashboardError(error || new Error('Missing activity rows'), 'activity_logs');
    const rows = data as DashboardActivityRow[];
    const page = rows.slice(0, DASHBOARD_ACTIVITY_PAGE_SIZE);
    const userIds = [...new Set(page.map(row => row.user_id).filter((id): id is string => Boolean(id)))];
    const users = new Map<string, DashboardUserRow>();
    if (userIds.length) {
      const result = await timeOperation(trace, 'dashboard.approvals_and_users', async () => await supabaseAdmin.from('users').select('id,full_name,role').in('id', userIds));
      if (result.error || !Array.isArray(result.data)) throw toSafeDashboardError(result.error || new Error('Missing actor rows'), 'activity_users');
      for (const user of result.data as DashboardUserRow[]) users.set(user.id, user);
    }
    const projectMap = new Map(projects.map(project => [project.id, project]));
    return {
      items: page.map(row => mapRecentActivity(row, projectMap, users)),
      nextCursor: page.length > 0 && (numbered ? pageNumber < totalPages! : rows.length > DASHBOARD_ACTIVITY_PAGE_SIZE) ? encodeActivityCursor(page[page.length - 1]) : null,
      pageSize: DASHBOARD_ACTIVITY_PAGE_SIZE,
      projects: projectOptions,
      ...(numbered ? { page: pageNumber, total: total!, totalPages: totalPages! } : {}),
    };
  }

  static async getOverview(actor: DashboardActor, trace?: RequestTiming) {
    // HEAD_SA roster has its own scope and does not depend on the project query.
    const saUsersPromise = ['HEAD_SA', 'SUPER_ADMIN', 'SA'].includes(actor.role)
      ? timeOperation(trace, 'dashboard.sa_users', async () => {
        const roster = await getActiveSolutionArchitects();
        return actor.role === 'SA' ? roster.filter(sa => sa.id === actor.userId) : roster;
      })
      : Promise.resolve([]);
    void saUsersPromise.catch(() => undefined);
    const projects = await timeOperation(trace, 'dashboard.projects', () => getScopedProjects(actor));
    const [scopedRows, saUsers, meetings] = await Promise.all([
      getRowsByProjectIds(projects.map((project) => project.id), trace),
      saUsersPromise,
      ['SALES', 'SA', 'HEAD_SA'].includes(actor.role) ? readApprovalRows('project_meetings', 'id,project_id,title,status,starts_at,ends_at,proposed_schedule', { column: 'project_id', ids: projects.map(p => p.id) }) : Promise.resolve({ data: [], error: null }),
    ]);

    return buildDashboardOverviewFromRows(
      {
        projects,
        ...scopedRows,
        meetings: meetings.data,
        saUsers,
      },
      actor,
      ['HEAD_SA', 'SUPER_ADMIN', 'SA'].includes(actor.role) ? getDateOnlyKeyInTimeZone() : undefined
    );
  }
}
