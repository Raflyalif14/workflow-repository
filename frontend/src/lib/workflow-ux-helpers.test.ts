import {
  formatActorRoleLabel,
  formatHumanReadableLabel,
  formatMilestoneStatusLabel,
  formatProjectStatusLabel,
  getApprovalTypeDisplay,
  isDeadlineChangeStepEligible,
  getTimelinePlanningMilestones,
  getDraftPlanProgressStatuses,
  isTimelineComplete,
  resolveCurrentStage,
  resolveNextAction,
  resolveNextActionTargetId,
} from "./workflow-ux-helpers";
import { Project, ProjectMilestonePhase4, ProjectPlanApproval } from "@/types/project";
import { getLocalDateOnlyKey } from "./dates";
import { setActiveLanguage, translate } from "@/i18n";

setActiveLanguage("en");

const baseProject: Project = {
  id: "project-1",
  name: "Bank Mega Core Migration",
  customer: "Bank Mega",
  status: "DRAFT",
  sales_id: "sales-1",
  scenario: {
    id: "scenario-legacy",
    name: "Assessment",
    workflow_model: "LEGACY",
    workflow_version: 1,
  },
  pic: null,
  createdAt: "2026-08-28T00:00:00.000Z",
  updatedAt: "2026-08-28T00:00:00.000Z",
};

const milestone1: ProjectMilestonePhase4 = {
  id: "m-1",
  project_id: "project-1",
  workflow_stage_id: "ws-1",
  name: "Minutes of Meeting",
  step_order: 1,
  status: "COMPLETED",
  workflow_stage: { id: "ws-1", default_role: "SALES" },
  start_date: "2026-08-28",
  duration_working_days: 1,
  due_date: "2026-08-28",
  created_at: "2026-08-28T00:00:00.000Z",
  updated_at: "2026-08-28T00:00:00.000Z",
};

const milestone2: ProjectMilestonePhase4 = {
  id: "m-2",
  project_id: "project-1",
  workflow_stage_id: "ws-2",
  name: "Assign PIC",
  step_order: 2,
  status: "IN_PROGRESS",
  workflow_stage: { id: "ws-2", default_role: "HEAD_SA" },
  created_at: "2026-08-28T00:00:00.000Z",
  updated_at: "2026-08-28T00:00:00.000Z",
};

const milestone3: ProjectMilestonePhase4 = {
  id: "m-3",
  project_id: "project-1",
  workflow_stage_id: "ws-3",
  name: "Assessment Report",
  step_order: 3,
  status: "CREATED",
  pic_id: "sa-1",
  pic: { id: "sa-1", full_name: "Budi SA", email: "budi@work.com", role: "SA" },
  workflow_stage: { id: "ws-3", default_role: "SA" },
  start_date: "2026-08-29",
  duration_working_days: 3,
  due_date: "2026-09-02",
  created_at: "2026-08-28T00:00:00.000Z",
  updated_at: "2026-08-28T00:00:00.000Z",
};

// ─── Test 1: Labels ───
const projectStatusLabels: Array<[string, string]> = [
  ["DRAFT", "Planning"],
  ["ACTIVE", "Active"],
  ["POSTPONED", "Postponed"],
  ["COMPLETED", "Completed"],
  ["CANCELLED", "Cancelled"],
];
for (const [status, expectedLabel] of projectStatusLabels) {
  if (formatProjectStatusLabel(status) !== expectedLabel) {
    throw new Error(`formatProjectStatusLabel failed for ${status}`);
  }
}
if (formatHumanReadableLabel("PENDING_REVIEW") !== "Pending Review") {
  throw new Error("formatHumanReadableLabel failed for underscore values");
}
if (formatMilestoneStatusLabel("IN_PROGRESS") !== "In progress" || formatMilestoneStatusLabel("SUBMITTED") !== "Under review") {
  throw new Error("formatMilestoneStatusLabel failed");
}
if (getApprovalTypeDisplay("PROJECT_PLAN") !== "Project Plan" || getApprovalTypeDisplay("DEADLINE") !== "Deadline Change" || getApprovalTypeDisplay("SUBMISSION") !== "Submission" || getApprovalTypeDisplay("MILESTONE_SUBMISSION") !== "Milestone Submission") {
  throw new Error("getApprovalTypeDisplay failed");
}

const roleLabels: Array<[string | undefined, string]> = [
  ["SALES", "Sales"],
  ["HEAD_SA", "Head SA"],
  ["SA", "Solution Architect"],
  ["SUPER_ADMIN", "Super Admin"],
  ["GUEST", "Guest"],
  ["CUSTOM_WORKFLOW_ROLE", "Unknown role"],
  [undefined, "Guest"],
];
for (const [role, expectedLabel] of roleLabels) {
  if (formatActorRoleLabel(role) !== expectedLabel) {
    throw new Error(`formatActorRoleLabel failed for ${role || "undefined"}`);
  }
}

// ─── Test 2: Current Stage Resolution ───
const current1 = resolveCurrentStage([milestone1, milestone2, milestone3]);
if (current1?.id !== "m-2") {
  throw new Error(`resolveCurrentStage should pick in-progress milestone m-2, got ${current1?.id}`);
}

const current2 = resolveCurrentStage([
  milestone1,
  { ...milestone2, status: "COMPLETED" },
  milestone3,
]);
if (current2?.id !== "m-3") {
  throw new Error(`resolveCurrentStage should pick next CREATED milestone m-3, got ${current2?.id}`);
}

const current3 = resolveCurrentStage([
  milestone1,
  { ...milestone2, status: "COMPLETED" },
  { ...milestone3, status: "COMPLETED" },
]);
if (current3 !== null) {
  throw new Error("resolveCurrentStage should return null when all completed");
}

// ─── Test 3: Timeline Completeness ───
const completeness1 = isTimelineComplete([milestone1, milestone2, milestone3], "LEGACY", 1);
if (!completeness1.isComplete) {
  throw new Error("Timeline with valid milestone3 should be complete");
}

const completeness2 = isTimelineComplete([
  milestone1,
  milestone2,
  { ...milestone3, start_date: null },
], "LEGACY", 1);
if (completeness2.isComplete || completeness2.incompleteMilestoneNames.length === 0) {
  throw new Error("Timeline with missing start_date should be incomplete");
}

const legacyTimelineMilestones = getTimelinePlanningMilestones(
  [milestone1, milestone2, milestone3],
  "LEGACY",
  1
);
if (legacyTimelineMilestones.length !== 1 || legacyTimelineMilestones[0].id !== milestone3.id) {
  throw new Error("LEGACY timeline should ignore steps 1 and 2");
}

const operationalV2Milestones = Array.from({ length: 8 }, (_, index) => ({
  ...milestone3,
  id: `v2-milestone-${index + 1}`,
  step_order: index + 1,
  name: `Operational milestone ${index + 1}`,
}));

const operationalV2TimelineMilestones = getTimelinePlanningMilestones(
  operationalV2Milestones,
  "OPERATIONAL_V2",
  2
);
if (operationalV2TimelineMilestones.length !== 8) {
  throw new Error("OPERATIONAL_V2 timeline should include all eight milestones");
}

if (
  isTimelineComplete(
    [{ ...operationalV2Milestones[0], start_date: null }, ...operationalV2Milestones.slice(1)],
    "OPERATIONAL_V2",
    2
  ).isComplete
) {
  throw new Error("OPERATIONAL_V2 timeline should require step 1");
}

if (
  isTimelineComplete(
    [
      operationalV2Milestones[0],
      { ...operationalV2Milestones[1], duration_working_days: null },
      ...operationalV2Milestones.slice(2),
    ],
    "OPERATIONAL_V2",
    2
  ).isComplete
) {
  throw new Error("OPERATIONAL_V2 timeline should require step 2");
}

if (!isTimelineComplete(operationalV2Milestones, "OPERATIONAL_V2", 2).isComplete) {
  throw new Error("OPERATIONAL_V2 timeline should be complete only when all eight milestones are planned");
}

if (
  isDeadlineChangeStepEligible(1, "LEGACY", 1) ||
  isDeadlineChangeStepEligible(2, "LEGACY", 1) ||
  !isDeadlineChangeStepEligible(3, "LEGACY", 1)
) {
  throw new Error("LEGACY deadline changes should remain limited to steps after planning");
}

if (
  !isDeadlineChangeStepEligible(1, "OPERATIONAL_V2", 2) ||
  !isDeadlineChangeStepEligible(2, "OPERATIONAL_V2", 2) ||
  !isDeadlineChangeStepEligible(8, "OPERATIONAL_V2", 2)
) {
  throw new Error("OPERATIONAL_V2 deadline changes should include every operational step");
}

if (isDeadlineChangeStepEligible(1, "UNKNOWN", 1)) {
  throw new Error("Unsupported workflow models must not enable deadline changes");
}

const createdStageAction = resolveNextAction(
  { ...baseProject, status: "ACTIVE" },
  [milestone1, { ...milestone2, status: "COMPLETED" }, milestone3],
  null,
  { id: "sa-1", role: "SA" }
);
if (createdStageAction.canPerformAction || createdStageAction.actionLabel) {
  throw new Error("CREATED milestones must not expose a manual Start Stage action");
}

// ─── Test 4: Next Action in DRAFT state ───
const draftActionSales = resolveNextAction(baseProject, [milestone1, milestone2, milestone3], null, {
  id: "sales-1",
  role: "SALES",
});
if (draftActionSales.actionType !== "SUBMIT_PLAN" || !draftActionSales.canPerformAction) {
  throw new Error("Sales should have SUBMIT_PLAN action for draft project");
}

const incompleteDraftActionSales = resolveNextAction(
  baseProject,
  [milestone1, milestone2, { ...milestone3, start_date: null }],
  null,
  { id: "sales-1", role: "SALES" }
);
if (
  incompleteDraftActionSales.actionType !== "SETUP_TIMELINE" ||
  !incompleteDraftActionSales.canPerformAction ||
  incompleteDraftActionSales.title !== "Set up the project plan"
) {
  throw new Error("Sales should be guided to set up an incomplete project timeline");
}
if (resolveNextActionTargetId(incompleteDraftActionSales) !== "project-timeline") {
  throw new Error("SETUP_TIMELINE should target the timeline editor");
}

const draftActionOther = resolveNextAction(baseProject, [milestone1, milestone2, milestone3], null, {
  id: "head-1",
  role: "HEAD_SA",
});
if (!draftActionOther.isWaiting || draftActionOther.waitingForRole !== "SALES") {
  throw new Error("Head SA should see waiting for SALES state on unsubmitted draft");
}
if (
  draftActionOther.title !== "Project plan is being prepared" ||
  draftActionOther.description !== "Sales is setting up the timeline before review."
) {
  throw new Error("Waiting guidance should explain the current Sales task");
}

// ─── Test 5: Next Action for PENDING Plan Review ───
const pendingPlan: ProjectPlanApproval = {
  id: "plan-app-1",
  project_id: "project-1",
  status: "PENDING",
  requested_by: { id: "sales-1", full_name: "Sales Rep", email: "sales@work.com" },
  reviewed_by: null,
  request_note: "Ready for review",
  review_note: null,
  submitted_at: "2026-08-28T00:00:00.000Z",
  reviewed_at: null,
  created_at: "2026-08-28T00:00:00.000Z",
  updated_at: "2026-08-28T00:00:00.000Z",
};

const pendingPlanHeadSa = resolveNextAction(baseProject, [milestone1, milestone2, milestone3], pendingPlan, {
  id: "head-1",
  role: "HEAD_SA",
});
if (pendingPlanHeadSa.actionType !== "REVIEW_PLAN" || !pendingPlanHeadSa.canPerformAction) {
  throw new Error("Head SA should have REVIEW_PLAN action for pending plan");
}
if (resolveNextActionTargetId(pendingPlanHeadSa) !== "project-plan-review") {
  throw new Error("REVIEW_PLAN should target project plan review");
}

const pendingPlanSales = resolveNextAction(baseProject, [milestone1, milestone2, milestone3], pendingPlan, {
  id: "sales-1",
  role: "SALES",
});
if (!pendingPlanSales.isWaiting || pendingPlanSales.waitingForRole !== "HEAD_SA") {
  throw new Error("Sales should see waiting for HEAD_SA when plan is pending");
}

// ─── Test 6: Next Action for ACTIVE project on Assign PIC ───
const activeProject: Project = { ...baseProject, status: "ACTIVE" };
const activeAssignPicHeadSa = resolveNextAction(activeProject, [milestone1, milestone2, milestone3], null, {
  id: "head-1",
  role: "HEAD_SA",
});
if (activeAssignPicHeadSa.actionType !== "ASSIGN_PIC" || !activeAssignPicHeadSa.canPerformAction) {
  throw new Error("Head SA should have ASSIGN_PIC action");
}
if (resolveNextActionTargetId(activeAssignPicHeadSa) !== "project-pic-assignment") {
  throw new Error("ASSIGN_PIC should target project PIC assignment");
}

const activeAssignPicSales = resolveNextAction(activeProject, [milestone1, milestone2, milestone3], null, {
  id: "sales-1",
  role: "SALES",
});
if (!activeAssignPicSales.isWaiting || activeAssignPicSales.waitingForRole !== "HEAD_SA") {
  throw new Error("Sales should see waiting for HEAD_SA for PIC assignment");
}

// ─── Test 7: Next Action for SA stage in progress / submitted / rejected ───
const saMilestones: ProjectMilestonePhase4[] = [
  milestone1,
  { ...milestone2, status: "COMPLETED" },
  { ...milestone3, status: "IN_PROGRESS" },
];

const saActionAssigned = resolveNextAction(activeProject, saMilestones, null, {
  id: "sa-1",
  role: "SA",
});
if (saActionAssigned.actionType !== "SUBMIT_WORK" || !saActionAssigned.canPerformAction) {
  throw new Error("Assigned SA should have SUBMIT_WORK action");
}
if (resolveNextActionTargetId(saActionAssigned) !== "project-milestone-m-3") {
  throw new Error("SUBMIT_WORK should target the current milestone");
}

for (const actionType of ["MARK_COMPLETE", "REVIEW_DEADLINE"] as const) {
  const action = { ...saActionAssigned, actionType };
  if (resolveNextActionTargetId(action) !== "project-milestone-m-3") {
    throw new Error(`${actionType} should target the current milestone`);
  }
}

if (resolveNextActionTargetId({ ...saActionAssigned, targetMilestoneId: undefined }) !== null) {
  throw new Error("Milestone actions without a target must not resolve a target ID");
}

for (const actionType of ["SUBMIT_PLAN", "RESUBMIT_PLAN", "RESUME_PROJECT", "NONE"] as const) {
  if (resolveNextActionTargetId({ ...saActionAssigned, actionType }) !== null) {
    throw new Error(`${actionType} must not resolve a navigation target`);
  }
}

const saActionOther = resolveNextAction(activeProject, saMilestones, null, {
  id: "sales-1",
  role: "SALES",
});
if (!saActionOther.isWaiting || saActionOther.waitingForRole !== "SA") {
  throw new Error("Sales should see waiting for SA when milestone is in progress");
}

// ─── Test 8: Postponed & Completed states ───
const headSaPicMilestone = {
  ...milestone3,
  pic_id: "head-1",
  pic: { id: "head-1", full_name: "Head SA", email: "head@work.com", role: "HEAD_SA" },
};
const headSaAssignedSubmit = resolveNextAction(
  activeProject,
  [milestone1, { ...milestone2, status: "COMPLETED" }, { ...headSaPicMilestone, status: "IN_PROGRESS" }],
  null,
  { id: "head-1", role: "HEAD_SA" }
);
if (headSaAssignedSubmit.actionType !== "SUBMIT_WORK" || !headSaAssignedSubmit.canPerformAction) {
  throw new Error("Assigned HEAD_SA PIC should have SUBMIT_WORK action on an SA stage");
}

const headSaOtherSubmit = resolveNextAction(activeProject, saMilestones, null, {
  id: "head-1",
  role: "HEAD_SA",
});
if (headSaOtherSubmit.actionType === "SUBMIT_WORK" || headSaOtherSubmit.canPerformAction) {
  throw new Error("Unassigned HEAD_SA must not receive SA-stage worker actions");
}

const postponedProject: Project = { ...baseProject, status: "POSTPONED", is_postponed: true };
const postponedSales = resolveNextAction(postponedProject, saMilestones, null, {
  id: "sales-1",
  role: "SALES",
});
if (postponedSales.actionType !== "RESUME_PROJECT" || !postponedSales.canPerformAction) {
  throw new Error("Sales should be able to RESUME_PROJECT on postponed project");
}

const completedProject: Project = { ...baseProject, status: "COMPLETED" };
const completedAction = resolveNextAction(completedProject, saMilestones, null, {
  id: "sales-1",
  role: "SALES",
});
if (completedAction.actionType !== "NONE" || completedAction.isWaiting) {
  throw new Error("Completed project should show Workflow Completed with no pending actions");
}

// ─── Test 9: Effective start date gate ───
const futureMilestone: ProjectMilestonePhase4 = {
  ...milestone3,
  status: "IN_PROGRESS",
  start_date: "2099-01-01",
};
const futureStageAction = resolveNextAction(
  activeProject,
  [milestone1, { ...milestone2, status: "COMPLETED" }, futureMilestone],
  null,
  { id: "sa-1", role: "SA" }
);
if (futureStageAction.canPerformAction || !futureStageAction.isWaiting) {
  throw new Error("Milestone with future start date must not be actionable");
}
if (!futureStageAction.description.startsWith(translate("nextAction.startsOn", { date: "" }))) {
  throw new Error(`Expected upcoming stage description, got '${futureStageAction.description}'`);
}

const currentMilestoneStartToday: ProjectMilestonePhase4 = {
  ...milestone3,
  status: "IN_PROGRESS",
  start_date: getLocalDateOnlyKey(),
};
const todayStageAction = resolveNextAction(
  activeProject,
  [milestone1, { ...milestone2, status: "COMPLETED" }, currentMilestoneStartToday],
  null,
  { id: "sa-1", role: "SA" }
);
if (!todayStageAction.canPerformAction || todayStageAction.isWaiting) {
  throw new Error("Milestone starting today must be actionable");
}

const activeRevisionAction = resolveNextAction(
  activeProject,
  [milestone1, { ...milestone2, status: "COMPLETED" }, futureMilestone],
  null,
  { id: "sa-1", role: "SA" },
  { activeRevisionMilestoneId: futureMilestone.id }
);
if (!activeRevisionAction.canPerformAction || activeRevisionAction.actionLabel !== "Open outputs") {
  throw new Error("An active revision must bypass the initial start-date gate");
}

const historicalRejectionAction = resolveNextAction(
  activeProject,
  [milestone1, { ...milestone2, status: "COMPLETED" }, futureMilestone],
  null,
  { id: "sa-1", role: "SA" }
);
if (historicalRejectionAction.canPerformAction || historicalRejectionAction.actionLabel !== "View milestone outputs") {
  throw new Error("A historical rejection alone must not bypass the initial start-date gate");
}

if (getLocalDateOnlyKey(new Date("2026-09-14T17:30:00.000Z")) !== "2026-09-15") {
  throw new Error("Start-date eligibility must use the Asia/Jakarta date boundary");
}

setActiveLanguage("id");
if (formatProjectStatusLabel("DRAFT") !== "Perencanaan" || formatMilestoneStatusLabel("IN_PROGRESS") !== "Sedang berjalan" || formatMilestoneStatusLabel("SUBMITTED") !== "Dalam peninjauan") {
  throw new Error("Indonesian workflow status labels failed");
}
const indonesianDraftAction = resolveNextAction(baseProject, [milestone1, milestone2, milestone3], null, { id: "head-1", role: "HEAD_SA" });
if (indonesianDraftAction.title !== "Rencana proyek sedang disiapkan" || indonesianDraftAction.waitingForRole !== draftActionOther.waitingForRole || indonesianDraftAction.canPerformAction !== draftActionOther.canPerformAction) {
  throw new Error("Language change must preserve draft workflow guidance and eligibility");
}
const indonesianSaAction = resolveNextAction(activeProject, saMilestones, null, { id: "sa-1", role: "SA" });
if (indonesianSaAction.actionLabel !== "Buka output" || indonesianSaAction.actionType !== saActionAssigned.actionType || indonesianSaAction.canPerformAction !== saActionAssigned.canPerformAction || resolveNextActionTargetId(indonesianSaAction) !== resolveNextActionTargetId(saActionAssigned)) {
  throw new Error("Language change must preserve SA action and milestone target");
}
setActiveLanguage("en");

// Saved timeline readiness must not wait for plan submission.
for (const locale of ["en", "id"] as const) {
  setActiveLanguage(locale);
  const expectProgress = (rows: ProjectMilestonePhase4[], status: ProjectPlanApproval["status"] | null, expected: string[]) => {
    const approval = status ? { status } as ProjectPlanApproval : null;
    const actual = getDraftPlanProgressStatuses(rows, approval, "LEGACY", 1);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Draft progress mismatch: ${actual}`);
  };
  const ready = [milestone1, milestone2, milestone3];
  expectProgress(ready, null, ["COMPLETED", "CURRENT", "UPCOMING", "UPCOMING"]);
  expectProgress([milestone1, milestone2, { ...milestone3, start_date: null }], null,
    ["CURRENT", "UPCOMING", "UPCOMING", "UPCOMING"]);
  expectProgress([], null, ["CURRENT", "UPCOMING", "UPCOMING", "UPCOMING"]);
  expectProgress(ready, "PENDING", ["COMPLETED", "COMPLETED", "CURRENT", "UPCOMING"]);
  expectProgress(ready, "APPROVED", ["COMPLETED", "COMPLETED", "COMPLETED", "COMPLETED"]);
  expectProgress(ready, "REJECTED", ["COMPLETED", "CURRENT", "REJECTED", "UPCOMING"]);
  expectProgress([milestone1, milestone2, { ...milestone3, duration_working_days: 0 }], "REJECTED",
    ["CURRENT", "CURRENT", "REJECTED", "UPCOMING"]);
  const operational = getDraftPlanProgressStatuses([milestone3], null, "OPERATIONAL_V2", 2);
  if (operational[0] !== "COMPLETED" || operational[1] !== "CURRENT") throw new Error("Operational saved timeline should lead to submission");
  const submit = resolveNextAction(baseProject, ready, null, { id: "sales-1", role: "SALES" });
  if (submit.actionType !== "SUBMIT_PLAN" || submit.actionLabel !== translate("nextAction.submitPlanAction")) {
    throw new Error("Localized submit label must preserve the existing action");
  }
}
setActiveLanguage("en");
for (const locale of ["en", "id"] as const) {
  setActiveLanguage(locale);
  const readyRows = [milestone1, milestone2, milestone3];
  const rejectedNoPunct = resolveNextAction(baseProject, readyRows, { status: "REJECTED", review_note: "Adjust dates" } as ProjectPlanApproval, { id: "sales-1", role: "SALES" });
  if (rejectedNoPunct.description !== translate("nextAction.reviseFeedback", { feedback: "Adjust dates." })) {
    throw new Error(`Expected trailing period on review_note without punctuation, got: ${rejectedNoPunct.description}`);
  }
  const rejectedWithPunct = resolveNextAction(baseProject, readyRows, { status: "REJECTED", review_note: "Adjust dates!" } as ProjectPlanApproval, { id: "sales-1", role: "SALES" });
  if (rejectedWithPunct.description !== translate("nextAction.reviseFeedback", { feedback: "Adjust dates!" })) {
    throw new Error(`Expected existing punctuation preserved, got: ${rejectedWithPunct.description}`);
  }
  const rejectedBlank = resolveNextAction(baseProject, readyRows, { status: "REJECTED", review_note: "   " } as ProjectPlanApproval, { id: "sales-1", role: "SALES" });
  if (rejectedBlank.description !== translate("nextAction.reviseHelp")) {
    throw new Error(`Expected blank review_note to fall back to reviseHelp, got: ${rejectedBlank.description}`);
  }
}
setActiveLanguage("en");
for (const locale of ["en", "id"] as const) {
  setActiveLanguage(locale);
  const loadingNext = resolveNextAction(
    activeProject,
    [],
    null,
    { id: "sa-1", role: "SA" },
    { milestonesLoaded: false }
  );
  if (loadingNext.title !== translate("milestone.loading") || loadingNext.title === translate("nextAction.projectComplete")) {
    throw new Error(`Expected loading status while active project milestones load, got: ${loadingNext.title}`);
  }
  const errorNext = resolveNextAction(
    activeProject,
    [],
    null,
    { id: "sa-1", role: "SA" },
    { milestonesLoaded: false, milestonesError: true }
  );
  if (errorNext.title !== translate("milestone.noMilestones") || errorNext.title === translate("nextAction.projectComplete")) {
    throw new Error(`Expected unavailable milestone state on error, got: ${errorNext.title}`);
  }
}
setActiveLanguage("en");
console.log("All workflow UX helper tests passed successfully!");
