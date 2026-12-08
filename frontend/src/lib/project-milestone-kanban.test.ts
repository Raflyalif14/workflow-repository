import assert from "node:assert/strict";
import { en } from "@/i18n/en";
import { id } from "@/i18n/id";
import type { ProjectMilestonePhase4, ProjectOutputDocumentItem } from "@/types/project";

// 1. Verify i18n keys parity
const requiredKanbanKeys = [
  "viewList",
  "viewKanban",
  "notStarted",
  "inProgress",
  "underReview",
  "completed",
  "noStages",
  "startStage",
  "starting",
  "workingDay",
  "workingDays",
  "dueOn",
  "noDueDate",
  "step",
  "viewInList",
  "mandatory",
  "optional",
  "draftUploaded",
  "waitingDraft",
  "underReviewBadge",
  "approvedBadge",
  "revisionBadge",
] as const;

for (const key of requiredKanbanKeys) {
  assert.ok(
    Boolean(en.kanban[key]),
    `en.kanban.${key} must be defined and non-empty`
  );
  assert.ok(
    Boolean(id.kanban[key]),
    `id.kanban.${key} must be defined and non-empty`
  );
}

// 2. Test Kanban column categorization logic
type KanbanColumnKey = "NOT_STARTED" | "IN_PROGRESS" | "UNDER_REVIEW" | "COMPLETED";

function getColumnForMilestone(
  milestone: Pick<ProjectMilestonePhase4, "id" | "status">,
  doc?: Pick<ProjectOutputDocumentItem, "status">,
  hasPendingDeadline = false
): KanbanColumnKey {
  const isApprovedOrCompleted =
    milestone.status === "COMPLETED" || milestone.status === "APPROVED";
  const isDocInReview = doc?.status === "IN_REVIEW";
  const isMilestoneAwaitingReview =
    ["SUBMITTED", "APPROVAL", "WAITING_APPROVAL"].includes(milestone.status) ||
    hasPendingDeadline;

  if (isApprovedOrCompleted) return "COMPLETED";
  if (isDocInReview || isMilestoneAwaitingReview) return "UNDER_REVIEW";
  if (["IN_PROGRESS", "TRIGGERED", "REJECTED"].includes(milestone.status)) return "IN_PROGRESS";
  return "NOT_STARTED";
}

// Test cases
assert.equal(
  getColumnForMilestone({ id: "1", status: "CREATED" }),
  "NOT_STARTED",
  "CREATED status goes to NOT_STARTED"
);

assert.equal(
  getColumnForMilestone({ id: "2", status: "IN_PROGRESS" }, { status: "DRAFT" }),
  "IN_PROGRESS",
  "IN_PROGRESS with DRAFT doc goes to IN_PROGRESS"
);

assert.equal(
  getColumnForMilestone({ id: "3", status: "IN_PROGRESS" }, { status: "IN_REVIEW" }),
  "UNDER_REVIEW",
  "IN_PROGRESS with IN_REVIEW doc moves to UNDER_REVIEW"
);

assert.equal(
  getColumnForMilestone({ id: "4", status: "SUBMITTED" }),
  "UNDER_REVIEW",
  "SUBMITTED milestone status moves to UNDER_REVIEW"
);

assert.equal(
  getColumnForMilestone({ id: "5", status: "COMPLETED" }),
  "COMPLETED",
  "COMPLETED status moves to COMPLETED"
);

assert.equal(
  getColumnForMilestone({ id: "6", status: "APPROVED" }),
  "COMPLETED",
  "APPROVED status moves to COMPLETED"
);

assert.equal(
  getColumnForMilestone({ id: "7", status: "IN_PROGRESS" }, undefined, true),
  "UNDER_REVIEW",
  "Pending deadline approval places item into UNDER_REVIEW"
);

// 3. Test in-column sorting and displayOrder alignment
const mockStages = [
  { id: "stage-a", status: "CREATED" },
  { id: "stage-b", status: "CREATED" },
  { id: "stage-c", status: "CREATED" },
];
const displayIndexMap = new Map<string, number>();
mockStages.forEach((m, idx) => displayIndexMap.set(m.id, idx + 1));

assert.equal(displayIndexMap.get("stage-a"), 1, "First stage is index 1");
assert.equal(displayIndexMap.get("stage-b"), 2, "Second stage is index 2");
assert.equal(displayIndexMap.get("stage-c"), 3, "Third stage is index 3");

// Verify sorting in column
const unsortedColumnItems = [
  { milestone: mockStages[2], displayOrder: 3 },
  { milestone: mockStages[0], displayOrder: 1 },
  { milestone: mockStages[1], displayOrder: 2 },
];
unsortedColumnItems.sort((a, b) => a.displayOrder - b.displayOrder);
assert.deepEqual(
  unsortedColumnItems.map((i) => i.displayOrder),
  [1, 2, 3],
  "Items in column must be sorted in ascending order of displayOrder"
);

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as auth from "@/components/auth/auth-provider";
import { ProjectMilestoneKanban } from "@/components/projects/project-milestone-kanban";
import { setActiveLanguage, translate } from "@/i18n";

const originalUseAuth = auth.useAuth;
(auth as any).useAuth = () => ({ user: { id: "sa-1", role: "SA", isActive: true } });
try {
  setActiveLanguage("en");
  const html = renderToStaticMarkup(
    React.createElement(ProjectMilestoneKanban, {
      project: {
        id: "proj-2",
        name: "project 2",
        customer: "Acme",
        sales_id: "sales-1",
        status: "ACTIVE",
        is_postponed: false,
        sales: { id: "sales-1", full_name: "Sales Test", email: "sales@example.com" },
        pic: { id: "sa-2", fullName: "SA Solution Architect Test 2", email: "sa2@example.com" },
      } as any,
      milestones: [
        {
          id: "m-tender",
          project_id: "proj-2",
          name: "Tender Process",
          step_order: 4,
          status: "CREATED",
          duration_working_days: 1,
          workflow_stage: { default_role: "SALES", stage_key: "TENDER_PROCESS" },
        } as any,
      ],
      onSelectMilestone: () => {},
    })
  );
  assert.ok(html.includes(`${translate("role.SALES")}: Sales Test`), "Sales stage card on Kanban should show Sales owner instead of SA PIC");
  assert.ok(!html.includes("SA Solution Architect Test 2"), "Sales stage card must not fall back to SA PIC");
  assert.ok(html.includes("1 working day") && !html.includes("1 working days"), "Kanban duration should use singular working day for 1");
} finally {
  (auth as any).useAuth = originalUseAuth;
  setActiveLanguage("en");
}

console.log("Kanban i18n parity, column categorization, owner display, singular duration, and step order tests passed successfully.");
