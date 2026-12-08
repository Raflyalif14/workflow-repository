import assert from "node:assert/strict";
import React, { isValidElement, type ReactNode } from "react";
import * as authHooks from "../components/auth/auth-provider";
import * as languageProvider from "../components/i18n/language-provider";
import * as outputHooks from "../hooks/use-output-documents";
import * as projectHooks from "../hooks/use-projects";
import { ProjectTimelineEditor } from "../components/projects/project-timeline-editor";
import { BusinessConfirmation } from "../components/projects/business-confirmation";
import { Button } from "../components/ui/button";
import { setActiveLanguage, translate } from "../i18n";
import { isWeekendDateOnly, validateTimelineStartDate } from "./dates";
import type { Project, ProjectMilestonePhase4, ProjectOutputDocumentItem } from "@/types/project";

type Element = React.ReactElement<any>;
const elements = (node: ReactNode): Element[] => {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as Element;
  if (typeof el.type === "function") {
    try {
      return [el, ...elements((el.type as any)(el.props))];
    } catch {
      return [el, ...elements(el.props.children)];
    }
  }
  if (typeof el.type === "object" && el.type && typeof (el.type as any).render === "function") {
    try {
      return [el, ...elements((el.type as any).render(el.props, (el.props as any).ref))];
    } catch {
      return [el, ...elements(el.props.children)];
    }
  }
  return [el, ...elements(el.props.children)];
};

const textContent = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
    ? node.map(textContent).join("")
    : isValidElement(node)
    ? textContent((node.props as any).children)
    : "";

async function run() {
  // 1. Pure working day & holiday validators
  assert.equal(isWeekendDateOnly("2026-12-05"), true, "Saturday is a weekend");
  assert.equal(isWeekendDateOnly("2026-12-06"), true, "Sunday is a weekend");
  assert.equal(isWeekendDateOnly("2026-12-07"), false, "Monday is a weekday");
  assert.equal(validateTimelineStartDate("2026-12-05", []), "WEEKEND");
  assert.equal(validateTimelineStartDate("2026-12-25", ["2026-12-25"]), "HOLIDAY");
  assert.equal(validateTimelineStartDate("2026-12-24", ["2026-12-25"]), null);

  const originals = {
    state: React.useState,
    ref: React.useRef,
    effect: React.useEffect,
    memo: React.useMemo,
    callback: React.useCallback,
    auth: authHooks.useAuth,
    language: languageProvider.useLanguage,
    outputDocs: outputHooks.useOutputDocuments,
    saveTimeline: projectHooks.useSaveProjectTimeline,
    activeHolidays: projectHooks.useActiveHolidays,
  };

  let states: any[] = [];
  let refs: any[] = [];
  let effects: Array<() => void> = [];
  let si = 0;
  let ri = 0;

  const resetHooks = () => {
    states = [];
    refs = [];
    effects = [];
  };

  (React as any).useState = (initial: any) => {
    const i = si++;
    if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
    return [
      states[i],
      (next: any) => {
        states[i] = typeof next === "function" ? next(states[i]) : next;
      },
    ];
  };
  (React as any).useRef = (value: any) => {
    const i = ri++;
    if (!(i in refs)) refs[i] = { current: value };
    return refs[i];
  };
  (React as any).useEffect = (fn: () => void) => {
    effects.push(fn);
  };
  (React as any).useMemo = (fn: any) => fn();
  (React as any).useCallback = (fn: any) => fn;
  (authHooks as any).useAuth = () => ({ user: { id: "sales-1", role: "SALES", isActive: true }, isLoading: false });
  (languageProvider as any).useLanguage = () => ({ locale: "en", t: translate });
  (projectHooks as any).useSaveProjectTimeline = () => ({
    isPending: false,
    mutateAsync: async () => ({}),
    prepare: () => {},
  });
  (projectHooks as any).useActiveHolidays = () => ({
    data: ["2026-12-25"],
    isLoading: false,
  });

  const project = {
    id: "proj-1",
    name: "Firewall Refresh",
    customer: "Customer",
    sales_id: "sales-1",
    status: "DRAFT",
    active_phase_id: "phase-1",
    createdAt: "2026-11-01",
    updatedAt: "2026-11-01",
    scenario: { id: "scen-1", name: "Pra-Tender", workflow_model: "OPERATIONAL_V2", workflow_version: 2 },
  } as unknown as Project;

  const milestones: ProjectMilestonePhase4[] = [
    {
      id: "m-sa",
      project_id: "proj-1",
      workflow_stage_id: "stage-1",
      phase_id: "phase-1",
      name: "KAK / RFP",
      status: "CREATED",
      step_order: 1,
      start_date: "2026-12-07",
      duration_working_days: 2,
      due_date: "2026-12-08",
      created_at: "2026-11-01",
      updated_at: "2026-11-01",
      workflow_stage: { id: "stage-1", default_role: "SA" },
    },
  ];

  const docs: ProjectOutputDocumentItem[] = [
    {
      id: "doc-1",
      projectId: "proj-1",
      key: "kak_rfp",
      name: "KAK / RFP",
      group: "PRA_TENDER",
      milestoneId: "m-sa",
      isRequired: true,
      isSelected: true,
      status: "DRAFT",
      startDate: "2026-12-07",
      durationWorkingDays: 2,
      dueDate: "2026-12-08",
    },
  ];

  (outputHooks as any).useOutputDocuments = () => ({
    isLoading: false,
    isError: false,
    data: { documents: docs, isScopeLocked: false, scenarioKey: "PRA_TENDER" },
    refetch: async () => ({ data: { documents: docs } }),
  });

  const renderEditor = () => {
    si = 0;
    ri = 0;
    effects = [];
    const tree = elements(
      ProjectTimelineEditor({
        projectId: project.id,
        project,
        milestones,
        canEdit: true,
        canSubmitPlan: true,
        onSubmitPlan: () => {},
        workflowModel: "OPERATIONAL_V2",
        workflowVersion: 2,
      })
    );
    effects.splice(0).forEach((fn) => fn());
    return tree;
  };

  try {
    // 2. Weekend startDate shows row alert & disables Save and Submit
    for (const locale of ["en", "id"] as const) {
      setActiveLanguage(locale);
      resetHooks();
      let tree = renderEditor();
      const dateInput = tree.find((n) => n.type === "input" && n.props.type === "date")!;
      dateInput.props.onChange({ target: { value: "2026-12-05" } });
      tree = renderEditor();

      assert(
        tree.some((n) => n.props?.role === "alert" && textContent(n).includes(translate("projectAction.startDateWeekend"))),
        `Weekend start_date must render localized error in ${locale}`
      );
      const saveBtn = tree.find((n) => n.type === Button && textContent(n).includes(translate("projectAction.saveTimeline")))!;
      const submitBtn = tree.find((n) => n.type === Button && textContent(n).includes(translate("nextAction.submitPlanAction")))!;
      assert.equal(saveBtn.props.disabled, true, "Save timeline must be disabled on weekend start_date");
      assert.equal(submitBtn.props.disabled, true, "Submit plan must be disabled on weekend start_date");

      // Holiday startDate shows holiday alert & disables Save and Submit
      tree.find((n) => n.type === "input" && n.props.type === "date")!.props.onChange({ target: { value: "2026-12-25" } });
      tree = renderEditor();
      assert(
        tree.some((n) => n.props?.role === "alert" && textContent(n).includes(translate("projectAction.startDateHoliday"))),
        `Holiday start_date must render localized error in ${locale}`
      );
      assert.equal(
        tree.find((n) => n.type === Button && textContent(n).includes(translate("projectAction.saveTimeline")))!.props.disabled,
        true
      );
    }

    // 3. Valid save displays single timelineSaved message without duplicating timelineSavedNotSent
    setActiveLanguage("en");
    resetHooks();
    let tree = renderEditor();
    tree.find((n) => n.type === "input" && n.props.type === "date")!.props.onChange({ target: { value: "2026-12-08" } });
    tree = renderEditor();
    const confirm = tree.find((n) => n.type === BusinessConfirmation)!;
    await confirm.props.onConfirm();
    tree = renderEditor();

    const bodyText = tree.map(textContent).join("\n");
    assert(bodyText.includes(translate("projectAction.timelineSaved")), "Green saved alert is visible");
    assert(!bodyText.includes(translate("projectAction.timelineSavedNotSent")), "Amber duplicate notice is suppressed right after saving");

    console.log("PASS Frontend timeline start_date weekend/holiday validation & single saved banner");
  } finally {
    React.useState = originals.state;
    React.useRef = originals.ref;
    React.useEffect = originals.effect;
    React.useMemo = originals.memo;
    React.useCallback = originals.callback;
    (authHooks as any).useAuth = originals.auth;
    (languageProvider as any).useLanguage = originals.language;
    (outputHooks as any).useOutputDocuments = originals.outputDocs;
    (projectHooks as any).useSaveProjectTimeline = originals.saveTimeline;
    (projectHooks as any).useActiveHolidays = originals.activeHolidays;
    setActiveLanguage("en");
  }
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
