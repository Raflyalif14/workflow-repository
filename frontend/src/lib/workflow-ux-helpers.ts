import {
  MilestoneStatus,
  Project,
  ProjectMilestonePhase4,
  ProjectPlanApproval,
  ProjectStatus,
} from "@/types/project";
import { translate, translateOutputName } from "@/i18n";
import { isPraTenderDecisionPending, isProjectClosedAtPraTender } from "./phase-review";
import { isMilestoneCompleted } from "./milestone-ui-state";
import { formatMilestoneDate, isInitialSubmissionBeforeEffectiveStart } from "./dates";
import { translateMilestoneStatus, translateProjectStatus, translateRole } from "@/i18n";
import { compareMilestoneSchedule } from "./milestone-order";
import { salesStageAction } from './sales-stage-action';

export { formatMilestoneDate, isInitialSubmissionBeforeEffectiveStart } from "./dates";

export type ActorRole = "SALES" | "HEAD_SA" | "SA" | "SUPER_ADMIN" | "GUEST" | string;

export interface CurrentActor {
  id?: string;
  role?: ActorRole;
  fullName?: string;
}

export type TimelineWorkflowMode = "LEGACY" | "OPERATIONAL_V2";

export function resolveTimelineWorkflowMode(
  workflowModel?: string | null,
  workflowVersion?: number | null
): TimelineWorkflowMode | null {
  if (workflowModel === "LEGACY" && workflowVersion === 1) return "LEGACY";
  if (workflowModel === "OPERATIONAL_V2" && workflowVersion === 2) return "OPERATIONAL_V2";
  return null;
}

export function getTimelinePlanningMilestones(
  milestones: ProjectMilestonePhase4[] = [],
  workflowModel?: string | null,
  workflowVersion?: number | null
): ProjectMilestonePhase4[] {
  const workflowMode = resolveTimelineWorkflowMode(workflowModel, workflowVersion);
  if (!workflowMode) return [];

  return workflowMode === "OPERATIONAL_V2"
    ? milestones
    : milestones.filter((milestone) => milestone.step_order > 2);
}

export function isDeadlineChangeStepEligible(
  stepOrder: number,
  workflowModel?: string | null,
  workflowVersion?: number | null
): boolean {
  const workflowMode = resolveTimelineWorkflowMode(workflowModel, workflowVersion);
  return workflowMode === "OPERATIONAL_V2" || (workflowMode === "LEGACY" && stepOrder > 2);
}

export interface NextActionInfo {
  title: string;
  description: string;
  actionLabel?: string;
  actionType?:
  | "SUBMIT_PLAN"
  | "RESUBMIT_PLAN"
  | "REVIEW_PLAN"
  | "ASSIGN_PIC"
  | "MARK_COMPLETE"
  | "START_MILESTONE"
  | "SUBMIT_WORK"
  | "REVIEW_DEADLINE"
  | "RESUME_PROJECT"
  | "SETUP_TIMELINE"
  | "CONTINUE_PHASE"
  | "NONE";
  isWaiting: boolean;
  waitingForRole?: string;
  canPerformAction: boolean;
  targetMilestoneId?: string;
  targetMilestoneName?: string;
}

export function formatHumanReadableLabel(value?: string | null): string {
  return (value || "Unknown")
    .trim()
    .toLowerCase()
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ") || "Unknown";
}

/**
 * Formats persisted role values for human-facing workflow guidance.
 */
export function formatActorRoleLabel(role?: string): string {
  return translateRole(role || "GUEST");
}

/**
 * Maps an actionable workflow state to an existing Project Detail surface.
 */
export function resolveNextActionTargetId(nextAction: NextActionInfo): string | null {
  switch (nextAction.actionType) {
    case "CONTINUE_PHASE":
      return "project-phase-panel";
    case "SETUP_TIMELINE":
      return "project-timeline";
    case "REVIEW_PLAN":
      return "project-plan-review";
    case "ASSIGN_PIC":
      return "project-pic-assignment";
    case "MARK_COMPLETE":
    case "START_MILESTONE":
    case "SUBMIT_WORK":
    case "REVIEW_DEADLINE":
      return nextAction.targetMilestoneId
        ? `project-milestone-${nextAction.targetMilestoneId}`
        : null;
    default:
      return null;
  }
}

/**
 * Maps project status to human-friendly label.
 */
export function formatProjectStatusLabel(status: ProjectStatus | string): string {
  return translateProjectStatus(status);
}

/**
 * Maps milestone status to human-friendly label.
 */
export function formatMilestoneStatusLabel(status: MilestoneStatus | string): string {
  return translateMilestoneStatus(status);
}

/**
 * Maps approval category / type to human-friendly label.
 */
export function getApprovalTypeDisplay(category: string): string {
  switch (category) {
    case "PROJECT_PLAN":
      return "Project Plan";
    case "DEADLINE":
    case "DEADLINE_CHANGE":
      return "Deadline Change";
    default:
      return formatHumanReadableLabel(category);
  }
}

/**
 * Resolves the currently active / blocking milestone in the workflow progression.
 */
export function resolveCurrentStage(
  milestones: ProjectMilestonePhase4[] = []
): ProjectMilestonePhase4 | null {
  if (!milestones.length) return null;

  const sorted = [...milestones].sort(compareMilestoneSchedule);

  // 1. Look for milestone currently in active progress / submitted / rejected
  const activeMilestone = sorted.find((m) =>
    ["IN_PROGRESS", "SUBMITTED", "REJECTED"].includes(m.status)
  );
  if (activeMilestone) return activeMilestone;

  // 2. Otherwise find the first uncompleted (CREATED) milestone
  const nextCreated = sorted.find((m) => !isMilestoneCompleted(m));
  if (nextCreated) return nextCreated;

  // 3. All milestones completed
  return null;
}

/**
 * Checks whether every model-required timeline milestone has start date and working days duration set.
 */
export function isTimelineComplete(
  milestones: ProjectMilestonePhase4[] = [],
  workflowModel?: string | null,
  workflowVersion?: number | null
): {
  isComplete: boolean;
  incompleteMilestoneNames: string[];
  incompleteMilestones: ProjectMilestonePhase4[];
} {
  const workflowMode = resolveTimelineWorkflowMode(workflowModel, workflowVersion);
  if (!workflowMode) {
    return { isComplete: false, incompleteMilestoneNames: ["Unsupported scenario workflow model"], incompleteMilestones: [] };
  }

  const executable = getTimelinePlanningMilestones(milestones, workflowModel, workflowVersion);
  if (!executable.length) {
    return { isComplete: false, incompleteMilestoneNames: ["No executable milestones found"], incompleteMilestones: [] };
  }

  const incomplete = executable.filter((m) => {
    const hasStart = Boolean(m.start_date);
    const hasDuration =
      typeof m.duration_working_days === "number" &&
      Number.isInteger(m.duration_working_days) &&
      m.duration_working_days > 0;
    return !hasStart || !hasDuration;
  });

  return {
    isComplete: incomplete.length === 0,
    incompleteMilestoneNames: incomplete.map((m) => m.name),
    incompleteMilestones: incomplete,
  };
}

/**
 * Presents saved timeline readiness separately from plan submission and review.
 */
export function getDraftPlanProgressStatuses(
  milestones: ProjectMilestonePhase4[],
  planApproval?: ProjectPlanApproval | null,
  workflowModel?: string | null,
  workflowVersion?: number | null
): Array<"COMPLETED" | "CURRENT" | "UPCOMING" | "REJECTED"> {
  const timelineReady = isTimelineComplete(milestones, workflowModel, workflowVersion).isComplete;
  const approved = planApproval?.status === "APPROVED";
  const pending = planApproval?.status === "PENDING";
  const rejected = planApproval?.status === "REJECTED";
  return [
    timelineReady ? "COMPLETED" : "CURRENT",
    approved || pending ? "COMPLETED" : rejected || timelineReady ? "CURRENT" : "UPCOMING",
    approved ? "COMPLETED" : pending ? "CURRENT" : rejected ? "REJECTED" : "UPCOMING",
    approved ? "COMPLETED" : "UPCOMING",
  ];
}

/**
 * Resolves the role-aware Next Action for a project.
 */
export function resolveNextAction(
  project: Project,
  milestones: ProjectMilestonePhase4[] = [],
  planApproval?: ProjectPlanApproval | null,
  actor?: CurrentActor,
  context?: {
    activeRevisionMilestoneId?: string | null;
    milestonesLoaded?: boolean;
    milestonesError?: boolean;
    outputDocuments?: Array<{ milestoneId?: string | null; key: string; name: string; isSelected?: boolean; isRequired?: boolean }>;
  }
): NextActionInfo {
  if (isPraTenderDecisionPending(project)) {
    return {
      title: translate('projectPhase.praCompleted'), description: translate('projectPhase.question'),
      actionLabel: translate('projectPhase.decisionTask'), actionType: 'CONTINUE_PHASE' as const, isWaiting: actor?.role !== 'SALES' || actor.id !== project.sales_id, canPerformAction: actor?.role === 'SALES' && actor.id === project.sales_id && !project.phases?.some(phase => phase.phase_key === 'ON_SUBMISSION_TENDER')
    };
  }
  const role = actor?.role || "GUEST";
  const isSalesOwner = role === "SALES" && project.sales_id === actor?.id;
  const isHeadSa = role === "HEAD_SA";

  // ─── 1. POSTPONED Project ───
  if (project.status === "POSTPONED" || project.is_postponed) {
    if (isSalesOwner) {
      return {
        title: translate("nextAction.postponed"),
        description: translate("nextAction.postponedHelp"),
        actionLabel: translate("nextAction.resume"),
        actionType: "RESUME_PROJECT",
        isWaiting: false,
        canPerformAction: true,
      };
    }
    return {
      title: translate("nextAction.paused"),
      description: translate("nextAction.pausedHelp"),
      isWaiting: true,
      waitingForRole: "SALES",
      canPerformAction: false,
    };
  }

  // ─── 2. COMPLETED Project ───
  if (project.status === "COMPLETED") {
    return {
      title: translate(isProjectClosedAtPraTender(project) ? "projectPhase.closed" : "nextAction.workflowComplete"),
      description: translate(isProjectClosedAtPraTender(project) ? "projectPhase.closedHelp" : "nextAction.workflowCompleteHelp"),
      actionType: "NONE",
      isWaiting: false,
      canPerformAction: false,
    };
  }

  // ─── 3. CANCELLED Project ───
  if (project.status === "CANCELLED") {
    return {
      title: translate("nextAction.cancelled"),
      description: translate("nextAction.cancelledHelp"),
      actionType: "NONE",
      isWaiting: false,
      canPerformAction: false,
    };
  }

  // ─── 4. DRAFT Project ───
  if (project.status === "DRAFT") {
    const planStatus = planApproval?.status;

    if (!planApproval || planStatus === undefined) {
      const activeMilestones = project.active_phase_id
        ? milestones.filter((m) => !m.phase_id || m.phase_id === project.active_phase_id)
        : milestones;
      const { isComplete, incompleteMilestoneNames, incompleteMilestones } = isTimelineComplete(
        activeMilestones,
        project.scenario?.workflow_model,
        project.scenario?.workflow_version
      );
      if (isSalesOwner) {
        const incompleteMilestoneIds = new Set((incompleteMilestones || []).map((m) => m.id));
        const matchedOutputs = context?.outputDocuments?.filter(
          (d) => (d.isSelected || d.isRequired) && d.milestoneId && incompleteMilestoneIds.has(d.milestoneId)
        );
        const displayNames = matchedOutputs && matchedOutputs.length > 0
          ? matchedOutputs.map((d) => translateOutputName(d.key, d.name))
          : (incompleteMilestoneNames.length > 0
            ? incompleteMilestoneNames
            : (context?.outputDocuments?.filter((d) => d.isSelected || d.isRequired)?.map((d) => translateOutputName(d.key, d.name)) || []));

        return {
          title: translate(isComplete ? "nextAction.submitPlan" : "nextAction.setupPlan"),
          description: isComplete
            ? translate("nextAction.timelineReady")
            : translate("nextAction.timelineIncomplete", {
              names: displayNames.slice(0, 2).join(", ")
            }),
          actionLabel: translate(isComplete ? "nextAction.submitPlanAction" : "nextAction.setupTimeline"),
          actionType: isComplete ? "SUBMIT_PLAN" : "SETUP_TIMELINE",
          isWaiting: false,
          canPerformAction: true,
        };
      }
      return {
        title: translate("nextAction.planPreparing"),
        description: translate("nextAction.planPreparingHelp"),
        isWaiting: true,
        waitingForRole: "SALES",
        canPerformAction: false,
      };
    }

    if (planStatus === "PENDING") {
      if (isHeadSa) {
        return {
          title: translate("nextAction.reviewPlan"),
          description: translate("nextAction.reviewPlanHelp", { name: planApproval.requested_by?.full_name || "Sales" }),
          actionLabel: translate("nextAction.reviewPlanAction"),
          actionType: "REVIEW_PLAN",
          isWaiting: false,
          canPerformAction: true,
        };
      }
      return {
        title: translate("nextAction.planUnderReview"),
        description: translate("nextAction.planUnderReviewHelp"),
        isWaiting: true,
        waitingForRole: "HEAD_SA",
        canPerformAction: false,
      };
    }

    if (planStatus === "REJECTED") {
      if (isSalesOwner) {
        const trimmedFeedback = planApproval.review_note?.trim();
        const formattedFeedback = trimmedFeedback
          ? /[.!?]$/.test(trimmedFeedback) ? trimmedFeedback : `${trimmedFeedback}.`
          : "";
        return {
          title: translate("nextAction.revisePlan"),
          description: formattedFeedback
            ? translate("nextAction.reviseFeedback", { feedback: formattedFeedback })
            : translate("nextAction.reviseHelp"),
          actionLabel: translate("nextAction.resubmitPlan"),
          actionType: "RESUBMIT_PLAN",
          isWaiting: false,
          canPerformAction: true,
        };
      }
      return {
        title: translate("nextAction.revisionProgress"),
        description: translate("nextAction.revisionProgressHelp"),
        isWaiting: true,
        waitingForRole: "SALES",
        canPerformAction: false,
      };
    }
  }

  // ─── 5. ACTIVE Project ───
  if (project.status === "ACTIVE") {
    if (milestones.length === 0) {
      if (context?.milestonesError) {
        return {
          title: translate("milestone.noMilestones"),
          description: translate("dashboardPage.stageUnavailable"),
          actionType: "NONE",
          isWaiting: false,
          canPerformAction: false,
        };
      }
      if (context?.milestonesLoaded === false) {
        return {
          title: translate("milestone.loading"),
          description: translate("copy.checkingProgress"),
          actionType: "NONE",
          isWaiting: false,
          canPerformAction: false,
        };
      }
    }

    const currentMilestone = resolveCurrentStage(milestones);
    if (!currentMilestone) {
      return {
        title: translate("nextAction.projectComplete"),
        description: translate("nextAction.projectCompleteHelp"),
        actionType: "NONE",
        isWaiting: false,
        canPerformAction: false,
      };
    }

    const stageRole = currentMilestone.workflow_stage?.default_role;
    const isAssignPic = currentMilestone.name.trim().toLowerCase() === "assign pic";
    const isAssignedPic =
      (role === "SA" || role === "HEAD_SA") && currentMilestone.pic_id === actor?.id;

    const milestoneOutputs = (context?.outputDocuments || []).filter(
      (doc) => doc.milestoneId === currentMilestone.id && (doc.isSelected || doc.isRequired)
    );
    const resolvedMilestoneName = milestoneOutputs.length === 1
      ? translateOutputName(milestoneOutputs[0].key, milestoneOutputs[0].name)
      : milestoneOutputs.length > 1
        ? milestoneOutputs.map((d) => translateOutputName(d.key, d.name)).join(' • ')
        : currentMilestone.name;

    // Case 5a: Assign PIC stage
    if (isAssignPic && currentMilestone.status === "IN_PROGRESS") {
      if (isHeadSa) {
        return {
          title: translate("nextAction.assignLead"),
          description: translate("nextAction.assignLeadHelp", { name: project.name }),
          actionLabel: translate("projectAction.assignPic"),
          actionType: "ASSIGN_PIC",
          isWaiting: false,
          canPerformAction: true,
          targetMilestoneId: currentMilestone.id,
          targetMilestoneName: currentMilestone.name,
        };
      }
      return {
        title: translate("nextAction.assignmentPending"),
        description: translate("nextAction.assignmentPendingHelp"),
        isWaiting: true,
        waitingForRole: "HEAD_SA",
        canPerformAction: false,
        targetMilestoneId: currentMilestone.id,
        targetMilestoneName: currentMilestone.name,
      };
    }

    // Case 5d: Stage in IN_PROGRESS state
    if (currentMilestone.status === "IN_PROGRESS") {
      if (stageRole === "SALES") {
        if (isSalesOwner) {
          return {
            title: translate("nextAction.completeStage", { name: resolvedMilestoneName }),
            description: translate("nextAction.completeSalesHelp", { name: resolvedMilestoneName }),
            actionLabel: translate("nextAction.markComplete"),
            actionType: "MARK_COMPLETE",
            isWaiting: false,
            canPerformAction: true,
            targetMilestoneId: currentMilestone.id,
            targetMilestoneName: resolvedMilestoneName,
          };
        }
        return {
          title: translate("nextAction.currentWork", { name: resolvedMilestoneName }),
          description: translate("nextAction.salesWorking"),
          isWaiting: true,
          waitingForRole: "SALES",
          canPerformAction: false,
          targetMilestoneId: currentMilestone.id,
          targetMilestoneName: resolvedMilestoneName,
        };
      }

      if (stageRole === "HEAD_SA") {
        if (isHeadSa) {
          return {
            title: translate("nextAction.completeStage", { name: resolvedMilestoneName }),
            description: translate("nextAction.completeHeadHelp", { name: resolvedMilestoneName }),
            actionLabel: translate("nextAction.markComplete"),
            actionType: "MARK_COMPLETE",
            isWaiting: false,
            canPerformAction: true,
            targetMilestoneId: currentMilestone.id,
            targetMilestoneName: resolvedMilestoneName,
          };
        }
        return {
          title: translate("nextAction.currentWork", { name: resolvedMilestoneName }),
          description: translate("nextAction.headWorking"),
          isWaiting: true,
          waitingForRole: "HEAD_SA",
          canPerformAction: false,
          targetMilestoneId: currentMilestone.id,
          targetMilestoneName: resolvedMilestoneName,
        };
      }

      if (stageRole === "SA") {
        if (isAssignedPic) {
          const isBeforeStart = !currentMilestone.started_at && isInitialSubmissionBeforeEffectiveStart(
            currentMilestone.start_date,
            context?.activeRevisionMilestoneId === currentMilestone.id
          );

          if (isBeforeStart) {
            return {
              title: translate("nextAction.upcomingStage", { name: resolvedMilestoneName }),
              description: translate("nextAction.startsOn", { date: formatMilestoneDate(currentMilestone.start_date) }),
              actionLabel: translate("nextAction.viewOutputs"),
              actionType: "SUBMIT_WORK",
              isWaiting: true,
              waitingForRole: "SA",
              canPerformAction: false,
              targetMilestoneId: currentMilestone.id,
              targetMilestoneName: resolvedMilestoneName,
            };
          }

          return {
            title: translate("nextAction.workOutputs", { name: resolvedMilestoneName }),
            description: translate("nextAction.workOutputsHelp"),
            actionLabel: translate("nextAction.openOutputs"),
            actionType: "SUBMIT_WORK",
            isWaiting: false,
            canPerformAction: true,
            targetMilestoneId: currentMilestone.id,
            targetMilestoneName: resolvedMilestoneName,
          };
        }
        return {
          title: translate("nextAction.currentWork", { name: resolvedMilestoneName }),
          description: translate("nextAction.picWorking", { name: currentMilestone.pic?.full_name || currentMilestone.pic?.fullName || translate("role.SA") }),
          isWaiting: true,
          waitingForRole: "SA",
          canPerformAction: false,
          targetMilestoneId: currentMilestone.id,
          targetMilestoneName: resolvedMilestoneName,
        };
      }
    }

    // Sales starts the tender stage explicitly after the prerequisites are met.
    if (currentMilestone.status === "CREATED") {
      if (stageRole === 'SALES') {
        const isFinal = currentMilestone.step_order === Math.max(...milestones.map(m => m.step_order));
        const ready = milestones.every(m => m.id === currentMilestone.id || isMilestoneCompleted(m));
        const action = salesStageAction(currentMilestone.status, currentMilestone.start_date, isFinal, ready)!;
        const canStart = action === 'START' && isSalesOwner;
        return {
          title: resolvedMilestoneName,
          description: translate(`salesStage.${action}`, { date: formatMilestoneDate(currentMilestone.start_date) }),
          actionLabel: translate('salesStage.start'),
          actionType: canStart ? 'START_MILESTONE' : 'NONE',
          isWaiting: !canStart,
          canPerformAction: canStart,
          waitingForRole: action === 'START' ? 'SALES' : undefined,
          targetMilestoneId: currentMilestone.id,
          targetMilestoneName: resolvedMilestoneName,
        };
      }

      const previousMilestones = milestones.filter(m => m.step_order < currentMilestone.step_order);
      const incompletePrevious = previousMilestones.find(m => !isMilestoneCompleted(m));
      if (incompletePrevious) {
        const prevOutputs = (context?.outputDocuments || []).filter(
          (doc) => doc.milestoneId === incompletePrevious.id && (doc.isSelected || doc.isRequired)
        );
        const prevName = prevOutputs.length === 1
          ? translateOutputName(prevOutputs[0].key, prevOutputs[0].name)
          : prevOutputs.length > 1
            ? prevOutputs.map((d) => translateOutputName(d.key, d.name)).join(' • ')
            : incompletePrevious.name;
        return {
          title: translate("nextAction.waitingPrevious", { name: prevName }),
          description: translate("nextAction.waitingPreviousHelp"),
          isWaiting: true,
          waitingForRole: incompletePrevious.workflow_stage?.default_role || "responsible role",
          canPerformAction: false,
          targetMilestoneId: incompletePrevious.id,
          targetMilestoneName: prevName,
        };
      }

      const isBeforeStart = isInitialSubmissionBeforeEffectiveStart(
        currentMilestone.start_date,
        context?.activeRevisionMilestoneId === currentMilestone.id
      );

      if (isBeforeStart) {
        return {
          title: translate("nextAction.upcomingStage", { name: resolvedMilestoneName }),
          description: translate("nextAction.startsOn", { date: formatMilestoneDate(currentMilestone.start_date) }),
          isWaiting: true,
          waitingForRole: stageRole || "responsible role",
          canPerformAction: false,
          targetMilestoneId: currentMilestone.id,
          targetMilestoneName: resolvedMilestoneName,
        };
      }

      return {
        title: translate("nextAction.currentWork", { name: resolvedMilestoneName }),
        description: translate("nextAction.picWorking", { name: currentMilestone.pic?.full_name || currentMilestone.pic?.fullName || translate("role.SA") }),
        isWaiting: true,
        waitingForRole: stageRole || "responsible role",
        canPerformAction: false,
        targetMilestoneId: currentMilestone.id,
        targetMilestoneName: resolvedMilestoneName,
      };
    }
  }

  return {
    title: translate("nextAction.overview"),
    description: translate("nextAction.overviewHelp"),
    actionType: "NONE",
    isWaiting: false,
    canPerformAction: false,
  };
}
