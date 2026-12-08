import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Module from "node:module";
import { QueryClient } from "@tanstack/react-query";
import { resolveProjectDetailViewState } from "./project-detail-view-state";
import { clearStoredAuth } from "./auth";
import * as api from "./api-client";
import { projectKeys } from "./query-keys";
import { setActiveLanguage, translate } from "../i18n";

const query = require("@tanstack/react-query") as any;
const mockReactQuery: any = { ...query, useQueryClient: () => mockQueryClient };
const originalLoad = (Module as any)._load;
const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

const storage = new Map<string, string>();
const events = new EventTarget();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  },
  location: { search: "" },
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
};

const router = { replace: () => {} };
let mockQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
(Module as any)._load = function (name: string, ...args: any[]) {
  if (name === "next/navigation") {
    return {
      usePathname: () => "/projects/proj-1",
      useRouter: () => router,
      useParams: () => ({ id: "proj-1" }),
    };
  }
  if (name === "@tanstack/react-query") {
    return mockReactQuery;
  }
  return originalLoad.call(this, name, ...args);
};

const auth = require("../components/auth/auth-provider") as any;
const language = require("../components/i18n/language-provider") as any;
const projectHooks = require("../hooks/use-projects") as any;
const outputHooks = require("../hooks/use-output-documents") as any;
const milestoneHooks = require("../hooks/use-milestone-workflow") as any;
const outcomeHooks = require("../hooks/use-outcome-evidence") as any;
const ProjectDetailPage = (require("../app/projects/[id]/page") as typeof import("../app/projects/[id]/page")).default;
const { AuthProvider } = auth as typeof import("../components/auth/auth-provider");
(Module as any)._load = originalLoad;

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function run() {
  const originalHooks = {
    useState: React.useState,
    useRef: React.useRef,
    useEffect: React.useEffect,
    useMemo: React.useMemo,
    useCallback: React.useCallback,
  };
  const originalModules = {
    useAuth: auth.useAuth,
    useOptionalAuth: auth.useOptionalAuth,
    useLanguage: language.useLanguage,
    useQuery: query.useQuery,
    apiClient: api.apiClient,
    useProject: projectHooks.useProject,
    useProjectMilestones: projectHooks.useProjectMilestones,
    useOutputDocuments: outputHooks.useOutputDocuments,
    useProjectPlanApproval: projectHooks.useProjectPlanApproval,
    useMilestoneApprovalStates: milestoneHooks.useMilestoneApprovalStates,
    useSubmitProjectPlan: projectHooks.useSubmitProjectPlan,
    useReviewProjectPlan: projectHooks.useReviewProjectPlan,
    useResumeProject: projectHooks.useResumeProject,
    useSetProjectOutcome: projectHooks.useSetProjectOutcome,
    useStartMilestone: milestoneHooks.useStartMilestone,
    useOutcomeEvidence: outcomeHooks.useOutcomeEvidence,
  };

  try {
    setActiveLanguage("en");

    // 1. Pure state helper tests
    assert.equal(
      resolveProjectDetailViewState({
        projectId: "proj-1",
        authLoading: true,
        hasUser: false,
        hasProject: false,
        isLoading: false,
        isFetching: false,
        isError: false,
      }),
      "loading",
      "Auth still loading must show loading state instead of Project not found"
    );
    assert.equal(
      resolveProjectDetailViewState({
        projectId: "proj-1",
        authLoading: false,
        hasUser: false,
        hasProject: false,
        isLoading: false,
        isFetching: false,
        isError: true,
      }),
      "loading",
      "Without a verified user, project detail must not flash Project not found"
    );
    assert.equal(
      resolveProjectDetailViewState({
        projectId: "proj-1",
        authLoading: false,
        hasUser: true,
        hasProject: false,
        isLoading: false,
        isFetching: true,
        isError: true,
      }),
      "loading",
      "Refetching after a stale error must keep showing loading skeleton"
    );
    assert.equal(
      resolveProjectDetailViewState({
        projectId: "proj-1",
        authLoading: false,
        hasUser: true,
        hasProject: false,
        isLoading: false,
        isFetching: false,
        isError: true,
      }),
      "not_found",
      "Explicit error when settled must render not_found"
    );
    assert.equal(
      resolveProjectDetailViewState({
        projectId: "proj-1",
        authLoading: false,
        hasUser: true,
        hasProject: true,
        isLoading: false,
        isFetching: false,
        isError: false,
      }),
      "ready"
    );

    // 2. Hook gating & signal forwarding tests
    let authState: { user: { id: string; role: string } | null; isLoading: boolean } = { user: null, isLoading: true };
    auth.useAuth = () => authState;
    auth.useOptionalAuth = () => authState;
    let capturedOptions: any = null;
    mockReactQuery.useQuery = (opts: any) => {
      capturedOptions = opts;
      return { data: undefined, isLoading: false, isFetching: false, isError: false };
    };
    const prevUseQueryClient = mockReactQuery.useQueryClient;
    mockReactQuery.useQueryClient = () => mockQueryClient;

    let fetchedWithSignal: AbortSignal | undefined;
    (api as any).apiClient = async (_url: string, options?: RequestInit) => {
      fetchedWithSignal = options?.signal ?? undefined;
      return {};
    };

    try {
      projectHooks.useProject("proj-1", { includeActivity: false });
      assert.equal(capturedOptions.enabled, false, "useProject must stay disabled while authLoading is true");

      projectHooks.useProjectMilestones("proj-1");
      assert.equal(capturedOptions.enabled, false, "useProjectMilestones must stay disabled while authLoading is true");

      outputHooks.useOutputDocuments("proj-1");
      assert.equal(capturedOptions.enabled, false, "useOutputDocuments must stay disabled while authLoading is true");

      authState = { user: { id: "sa-alip", role: "SA" }, isLoading: false };

      projectHooks.useProject("proj-1", { includeActivity: false });
      assert.equal(capturedOptions.enabled, true, "useProject enables once auth has finished loading a user");
      const controller = new AbortController();
      await capturedOptions.queryFn({ signal: controller.signal });
      assert.equal(fetchedWithSignal, controller.signal, "useProject forwards AbortSignal to apiClient");

      projectHooks.useProjectMilestones("proj-1");
      assert.equal(capturedOptions.enabled, true);
      outputHooks.useOutputDocuments("proj-1");
      assert.equal(capturedOptions.enabled, true);
    } finally {
      mockReactQuery.useQueryClient = prevUseQueryClient;
    }

    // 3. AuthProvider cancels & clears React Query cache on login and logout
    const slots: any[] = [];
    const cleanups: (() => void)[] = [];
    let cursor = 0;
    let effects: (() => void)[] = [];
    const renderAuth = () => {
      cursor = 0;
      effects = [];
      (React as any).useState = (initial: any) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
        return [slots[index], (value: any) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
      };
      (React as any).useRef = (initial: any) => {
        const index = cursor++;
        return (slots[index] ??= { current: initial });
      };
      (React as any).useMemo = (fn: () => any) => {
        cursor++;
        return fn();
      };
      (React as any).useCallback = (fn: any, deps: any[]) => {
        const index = cursor++;
        if (!slots[index] || deps.some((d, i) => d !== slots[index].deps[i])) {
          slots[index] = { deps, cb: fn };
        }
        return slots[index].cb;
      };
      (React as any).useEffect = (fn: () => any, deps: any[]) => {
        const index = cursor++;
        if (!slots[index] || deps.some((d, i) => d !== slots[index][i])) {
          slots[index] = deps;
          effects.push(() => {
            cleanups[index]?.();
            cleanups[index] = fn();
          });
        }
      };
      let tree: React.ReactElement<any>;
      try {
        tree = AuthProvider({ children: React.createElement("div") });
      } finally {
        Object.assign(React, originalHooks);
      }
      effects.forEach((effect) => effect());
      return tree;
    };

    clearStoredAuth({ notify: false });
    mockQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Seed a stale previous-session entry in React Query cache
    mockQueryClient.setQueryData(projectKeys.detailWithoutActivity("proj-1"), { id: "stale-from-prev-user" });
    let cancelCalls = 0;
    const origCancel = mockQueryClient.cancelQueries.bind(mockQueryClient);
    mockQueryClient.cancelQueries = ((...args: any[]) => {
      cancelCalls++;
      return origCancel(...args);
    }) as any;

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          message: "Login successful",
          data: {
            user: { id: "alip-id", email: "alip@test.com", role: "SA", isActive: true, mustChangePassword: false },
            accessToken: "alip-token",
            refreshToken: "alip-refresh",
          },
        }),
        { status: 200 }
      )) as typeof fetch;

    const authTree = renderAuth();
    await tick();
    await authTree.props.value.login({ email: "alip@test.com", password: "Password123!" });
    assert(cancelCalls >= 1, "AuthProvider.login must cancel in-flight queries before updating user");
    assert.equal(
      mockQueryClient.getQueryData(projectKeys.detailWithoutActivity("proj-1")),
      undefined,
      "AuthProvider.login must clear stale project cache from any previous session"
    );

    mockQueryClient.setQueryData(projectKeys.detailWithoutActivity("proj-1"), { id: "proj-1" });
    await authTree.props.value.logout();
    assert.equal(
      mockQueryClient.getQueryData(projectKeys.detailWithoutActivity("proj-1")),
      undefined,
      "AuthProvider.logout must clear cached project data"
    );

    // 4. ProjectDetailPage UI rendering for loading & spaced not-found state
    let pageProjectResult: any = { data: undefined, isLoading: false, isFetching: false, isError: false, refetch: async () => {} };
    let pageAuthState: any = { user: null, isLoading: true };
    auth.useAuth = () => pageAuthState;
    (language as any).useLanguage = () => ({ locale: "en", t: (key: string) => translate(key as any, undefined, "en") });
    projectHooks.useProject = () => pageProjectResult;
    projectHooks.useProjectMilestones = () => ({ data: undefined, isLoading: false, isError: false, refetch: async () => {} });
    projectHooks.useProjectPlanApproval = () => ({ data: undefined });
    projectHooks.useSubmitProjectPlan = () => ({ isPending: false, mutateAsync: async () => {} });
    projectHooks.useReviewProjectPlan = () => ({ isPending: false, mutateAsync: async () => {} });
    projectHooks.useResumeProject = () => ({ isPending: false, mutateAsync: async () => {} });
    projectHooks.useSetProjectOutcome = () => ({ isPending: false, mutateAsync: async () => {} });
    outputHooks.useOutputDocuments = () => ({ data: undefined, isLoading: false });
    milestoneHooks.useMilestoneApprovalStates = () => [];
    milestoneHooks.useStartMilestone = () => ({ isPending: false, mutate: () => {} });
    outcomeHooks.useOutcomeEvidence = () => ({
      files: [],
      setFiles: () => {},
      isUploading: false,
      prepare: async () => [],
      discard: async () => true,
      reset: () => {},
    });

    const renderPage = () => {
      let c = 0;
      const pSlots: any[] = [];
      (React as any).useState = (initial: any) => {
        const i = c++;
        if (!(i in pSlots)) pSlots[i] = typeof initial === "function" ? initial() : initial;
        return [pSlots[i], (v: any) => { pSlots[i] = typeof v === "function" ? v(pSlots[i]) : v; }];
      };
      (React as any).useRef = (initial: any) => {
        const i = c++;
        return (pSlots[i] ??= { current: initial });
      };
      (React as any).useMemo = (fn: () => any) => {
        c++;
        return fn();
      };
      (React as any).useEffect = () => {
        c++;
      };
      try {
        return ProjectDetailPage();
      } finally {
        Object.assign(React, originalHooks);
      }
    };

    const loadingMarkup = renderToStaticMarkup(renderPage());
    assert(loadingMarkup.includes("animate-pulse"), "While auth is loading, ProjectDetailPage must show skeleton");
    assert(!loadingMarkup.includes(translate("copy.projectNotFound", undefined, "en")), "Loading state must never flash Project not found");

    pageAuthState = { user: { id: "alip-id", role: "SA" }, isLoading: false };
    pageProjectResult = { data: undefined, isLoading: false, isFetching: false, isError: true, refetch: async () => {} };
    const notFoundMarkup = renderToStaticMarkup(renderPage());
    assert(notFoundMarkup.includes(translate("copy.projectNotFound", undefined, "en")));
    assert(notFoundMarkup.includes(translate("copy.projectNoAccess", undefined, "en")));
    assert(notFoundMarkup.includes(translate("copy.backToProject", undefined, "en")));
    assert(notFoundMarkup.includes("mt-5"), "Back to projects button container must have top spacing");
    assert(notFoundMarkup.includes("inline-block"), "Back to projects Link must not be plain inline");

    const { ProjectPlanCard } = require("../components/projects/project-plan-summary") as typeof import("../components/projects/project-plan-summary");
    const planHtml = renderToStaticMarkup(
      React.createElement(ProjectPlanCard, {
        project: { id: "proj-1", name: "Plan Project" } as any,
        approval: { id: "app-1", status: "APPROVED", submitted_at: "2026-10-01T10:00:00Z", requested_by: { full_name: "Sales Test" } } as any,
        canSubmit: false,
        canReview: false,
        onSubmit: () => {},
        isSubmitting: false,
        onReviewDecision: () => {},
      })
    );
    assert(planHtml.includes("self-start sm:self-auto"), "PlanApprovalBadge should not stretch full width on mobile");
    assert(!planHtml.includes("border-t border-border/40 pt-3"), "Empty action container must not render when no plan action is available");

    cleanups.forEach((fn) => fn?.());
    clearStoredAuth({ notify: false });
    console.log("Project detail auth-ready gating, cache isolation, loading skeleton, and spacing tests passed.");
  } finally {
    Object.assign(React, originalHooks);
    auth.useAuth = originalModules.useAuth;
    auth.useOptionalAuth = originalModules.useOptionalAuth;
    (language as any).useLanguage = originalModules.useLanguage;
    mockReactQuery.useQuery = originalModules.useQuery;
    (api as any).apiClient = originalModules.apiClient;
    projectHooks.useProject = originalModules.useProject;
    projectHooks.useProjectMilestones = originalModules.useProjectMilestones;
    outputHooks.useOutputDocuments = originalModules.useOutputDocuments;
    projectHooks.useProjectPlanApproval = originalModules.useProjectPlanApproval;
    milestoneHooks.useMilestoneApprovalStates = originalModules.useMilestoneApprovalStates;
    projectHooks.useSubmitProjectPlan = originalModules.useSubmitProjectPlan;
    projectHooks.useReviewProjectPlan = originalModules.useReviewProjectPlan;
    projectHooks.useResumeProject = originalModules.useResumeProject;
    projectHooks.useSetProjectOutcome = originalModules.useSetProjectOutcome;
    milestoneHooks.useStartMilestone = originalModules.useStartMilestone;
    outcomeHooks.useOutcomeEvidence = originalModules.useOutcomeEvidence;
    globalThis.fetch = originalFetch;
    (globalThis as any).window = originalWindow;
  }
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
