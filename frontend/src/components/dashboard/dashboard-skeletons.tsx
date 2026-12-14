import { translate } from "@/i18n";

export function TaskHubSkeletonBody() {
  return (
    <div role="status" aria-label={translate("dashboardPage.loadingNext")} className="min-h-[260px] divide-y divide-border px-5">
      <span className="sr-only">{translate("dashboardPage.loadingNext")}</span>
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex flex-wrap items-center justify-between gap-3 py-4 sm:flex-nowrap">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-4 w-3/4 max-w-[260px] animate-pulse rounded bg-muted" />
            <div className="h-3 w-1/2 max-w-[180px] animate-pulse rounded bg-muted" />
          </div>
          <div className="flex items-center gap-3">
            <div className="h-4 w-24 animate-pulse rounded bg-muted" />
            <div className="h-9 w-16 animate-pulse rounded-lg bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function TabbedTasksCardSkeleton() {
  return (
    <section aria-label={translate("taskHub.title")} className="dashboard-surface min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="h-5 w-5 shrink-0 animate-pulse rounded bg-muted" />
          <div className="space-y-1.5">
            <div className="h-5 w-24 animate-pulse rounded bg-muted" />
            <div className="h-4 w-56 max-w-full animate-pulse rounded bg-muted" />
          </div>
        </div>
        <div className="flex rounded-xl bg-muted p-1">
          <div className="h-9 w-24 animate-pulse rounded-lg bg-background shadow-sm" />
          <div className="h-9 w-24 animate-pulse rounded-lg" />
        </div>
      </div>
      <TaskHubSkeletonBody />
    </section>
  );
}

export function PipelineSummarySkeleton() {
  return (
    <div role="status" aria-label={translate("salesPipeline.loading")}>
      <span className="sr-only">{translate("salesPipeline.loading")}</span>
      <div className="grid min-w-0 gap-3 xl:grid-cols-3">
        {[0, 1, 2].map((card) => (
          <div key={card} className="dashboard-surface flex min-h-[168px] min-w-0 flex-col justify-between gap-3 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="h-4 w-32 animate-pulse rounded bg-muted" />
              <div className="h-4 w-4 animate-pulse rounded bg-muted" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="h-10 animate-pulse rounded bg-muted" />
              <div className="h-10 animate-pulse rounded bg-muted" />
            </div>
            <div className="border-t border-border pt-2.5">
              <div className="h-7 w-36 animate-pulse rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 h-6 w-40 animate-pulse rounded bg-muted px-2" />
    </div>
  );
}

export function WorkStatusRingSkeleton() {
  return (
    <div className="flex h-48 w-full items-center justify-center">
      <div className="h-40 w-40 animate-pulse rounded-full border-[18px] border-muted" />
    </div>
  );
}

export function WorkStatusSkeletonBody() {
  return (
    <div
      role="status"
      aria-label={translate("dashboardPage.loadingHealth")}
      className="mt-4 grid min-w-0 gap-4 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] sm:items-center"
    >
      <span className="sr-only">{translate("dashboardPage.loadingHealth")}</span>
      <div className="mx-auto h-48 w-full max-w-[240px]" aria-hidden="true">
        <WorkStatusRingSkeleton />
      </div>
      <div className="min-w-0 divide-y divide-border" aria-hidden="true">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center justify-between gap-3 py-3">
            <div className="h-4 w-28 animate-pulse rounded bg-muted" />
            <div className="h-4 w-16 animate-pulse rounded bg-muted" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function WorkStatusPanelSkeleton() {
  return (
    <section aria-label={translate("copy.workCondition")} className="dashboard-surface min-w-0 p-4 sm:p-5">
      <div className="space-y-1.5">
        <div className="h-5 w-40 animate-pulse rounded bg-muted" />
        <div className="h-4 w-64 max-w-full animate-pulse rounded bg-muted" />
      </div>
      <div className="mt-4 grid grid-cols-1 gap-1 rounded-lg bg-muted p-1 sm:grid-cols-3">
        <div className="h-9 animate-pulse rounded-md bg-card" />
        <div className="h-9 animate-pulse rounded-md" />
        <div className="h-9 animate-pulse rounded-md" />
      </div>
      <WorkStatusSkeletonBody />
    </section>
  );
}

export function WorkloadPanelSkeleton() {
  return (
    <section aria-label={translate("dashboardPage.loadingWorkload")} className="dashboard-surface overflow-hidden">
      <div className="space-y-1.5 border-b border-border px-5 py-4">
        <div className="h-5 w-44 animate-pulse rounded bg-muted" />
        <div className="h-4 w-72 max-w-full animate-pulse rounded bg-muted" />
      </div>
      <div className="min-h-[220px] space-y-3 p-5">
        {[0, 1, 2].map((item) => (
          <div key={item} className="h-16 animate-pulse rounded bg-muted" />
        ))}
      </div>
    </section>
  );
}

export function RecentActivitySkeletonRows() {
  return (
    <>
      <span className="sr-only">{translate("dashboardPage.loadingActivity")}</span>
      {[0, 1, 2, 3, 4].map((item) => (
        <div key={item} className="h-14 animate-pulse rounded bg-muted" />
      ))}
      <div className="h-10 animate-pulse rounded bg-muted/60" />
    </>
  );
}

export function RecentActivitySkeletonBody() {
  return (
    <div role="status" className="min-h-[380px] space-y-3 p-4 sm:p-5" aria-label={translate("dashboardPage.loadingActivity")}>
      <RecentActivitySkeletonRows />
    </div>
  );
}

export function RecentActivityPanelSkeleton() {
  return (
    <section aria-label={translate("copy.recentActivity")} className="dashboard-surface overflow-hidden">
      <div className="space-y-1.5 border-b border-border px-4 py-4 sm:px-5">
        <div className="h-5 w-36 animate-pulse rounded bg-muted" />
        <div className="h-4 w-64 max-w-full animate-pulse rounded bg-muted" />
      </div>
      <div className="border-b border-border bg-muted/20 px-4 py-4 sm:px-5">
        <div className="h-10 animate-pulse rounded-lg bg-muted" />
      </div>
      <RecentActivitySkeletonBody />
    </section>
  );
}

export function DashboardShellSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1600px] min-w-0 space-y-3.5 px-4 py-4 sm:px-6 lg:px-8 lg:py-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="h-3.5 w-28 animate-pulse rounded bg-muted" />
          <div className="h-8 w-60 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-5 w-80 max-w-full animate-pulse rounded bg-muted" />
        </div>
        <div className="h-9 w-36 animate-pulse rounded-lg bg-muted" />
      </div>

      <TabbedTasksCardSkeleton />

      <section aria-label={translate("dashboardPage.loadingProjects")} className="dashboard-surface">
        <div className="space-y-1.5 border-b border-border px-4 py-3 sm:px-5">
          <div className="h-5 w-40 animate-pulse rounded bg-muted" />
          <div className="h-4 w-72 max-w-full animate-pulse rounded bg-muted" />
        </div>
        <div className="space-y-3 p-4 sm:p-5">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="h-24 animate-pulse rounded bg-muted sm:h-16" />
          ))}
        </div>
      </section>

      <WorkStatusPanelSkeleton />
      <RecentActivityPanelSkeleton />
    </div>
  );
}

export function AppShellSkeleton({ dashboard = false }: { dashboard?: boolean }) {
  return (
    <div className="relative min-h-screen bg-background text-foreground" role="status" aria-label={translate("common.loading")}>
      <span className="sr-only">{translate("common.loading")}</span>
      <aside
        aria-hidden="true"
        className="hidden lg:flex flex-col fixed top-0 left-0 bottom-0 z-40 w-[var(--sidebar-width)] border-r border-[hsl(var(--sidebar-border))]"
        style={{ background: "hsl(var(--sidebar-bg))" }}
      >
        <div className="flex h-20 items-center gap-3 px-5 shrink-0">
          <div className="h-9 w-9 animate-pulse rounded-xl bg-muted" />
          <div className="h-5 w-28 animate-pulse rounded bg-muted" />
        </div>
        <div className="flex-1 space-y-2 px-3 py-4">
          {[0, 1, 2, 3, 4, 5].map((item) => (
            <div key={item} className="h-10 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
      </aside>

      <div className="min-w-0 lg:ml-[var(--sidebar-width)]">
        <header aria-hidden="true" className="sticky top-0 z-30 h-16 border-b border-border bg-card/95 backdrop-blur-md">
          <div className="mx-auto flex h-full max-w-[1600px] items-center justify-between gap-2 px-3 sm:px-6 lg:px-8">
            <div className="flex items-center gap-2">
              <div className="h-10 w-10 animate-pulse rounded-lg bg-muted lg:hidden" />
              <div className="h-10 w-10 animate-pulse rounded-xl bg-muted sm:w-52 xl:w-80" />
            </div>
            <div className="flex items-center gap-2">
              <div className="h-9 w-16 animate-pulse rounded-lg bg-muted" />
              <div className="h-9 w-9 animate-pulse rounded-lg bg-muted" />
              <div className="h-9 w-9 animate-pulse rounded-full bg-muted sm:w-28" />
            </div>
          </div>
        </header>
        <main className="min-h-[calc(100vh-4rem)] min-w-0">
          {dashboard ? (
            <DashboardShellSkeleton />
          ) : (
            <div className="mx-auto w-full max-w-[1600px] space-y-4 px-4 py-4 sm:px-6 lg:px-8 lg:py-5">
              <div className="h-8 w-48 max-w-full animate-pulse rounded-lg bg-muted" />
              <div className="h-24 animate-pulse rounded-xl bg-muted" />
              <div className="h-64 animate-pulse rounded-xl bg-muted" />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
