export type ProjectDetailViewState = "loading" | "not_found" | "ready";

export interface ResolveProjectDetailViewStateInput {
  projectId?: string;
  authLoading: boolean;
  hasUser: boolean;
  hasProject: boolean;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
}

/**
 * Determines whether the Project Detail page should render the loaded project,
 * show the loading skeleton while auth or project fetches are settling, or render
 * the not-found state after an explicit query failure.
 */
export function resolveProjectDetailViewState({
  projectId,
  authLoading,
  hasUser,
  hasProject,
  isLoading,
  isFetching,
  isError,
}: ResolveProjectDetailViewStateInput): ProjectDetailViewState {
  if (hasProject) {
    return "ready";
  }
  if (!projectId) {
    return "not_found";
  }
  if (authLoading || !hasUser || isLoading || isFetching || !isError) {
    return "loading";
  }
  return "not_found";
}
