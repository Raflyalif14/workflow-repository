import assert from "node:assert/strict";
import { compareMilestoneSchedule, getScheduledWorkStage } from "./milestone-order";

const stages = [
  {
    id: "proposal",
    status: "COMPLETED",
    step_order: 1,
    start_date: "2026-11-26",
    duration_working_days: 7,
    workflow_stage: { default_role: "SA", stage_key: "TECHNICAL_PROPOSAL_BOQ" },
  },
  {
    id: "tender",
    status: "CREATED",
    step_order: 3,
    start_date: "2026-11-26",
    duration_working_days: 7,
    workflow_stage: { default_role: "SALES", stage_key: "TENDER_PROCESS" },
  },
  {
    id: "identitas",
    status: "CREATED",
    step_order: 2,
    start_date: "2026-11-27",
    duration_working_days: 7,
    workflow_stage: { default_role: "SA", stage_key: "DELIVERABLES" },
  },
];

assert.deepEqual(
  stages.slice().sort(compareMilestoneSchedule).map((item) => item.id),
  ["proposal", "identitas", "tender"],
  "Tender Process (SALES) must remain last even when its start_date precedes an SA milestone"
);

assert.equal(
  getScheduledWorkStage(stages)?.id,
  "identitas",
  "Next scheduled work stage must select unfinished SA deliverables before SALES Tender Process"
);

console.log("PASS milestone-order keeps Tender Process last regardless of start_date");
