"use client";

import { translate as translateI18n, translateStoredError, translateRole } from "@/i18n";
import { ApiError } from '@/lib/api-client';
import { picErrorKey, retainPicRequest, type PicRequest } from '@/lib/pic-assignment-request';
import { runConfirmedDecision } from "@/lib/phase-review";
import { useLanguage } from "@/components/i18n/language-provider";

import React, { useState, useRef } from "react";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useProcessApproval } from "@/hooks/use-approvals";
import { useProject, useSolutionArchitects } from "@/hooks/use-projects";
import { ApprovalItem } from "@/types/approval";
import {
  CheckCircle2,
  XCircle,
  CalendarClock,
  ClipboardCheck,
  AlertCircle,
} from "lucide-react";
import { ApprovalRequestSummary } from "./approval-request-summary";

interface ApprovalActionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: ApprovalItem | null;
  canReview: boolean;
  initialAction?: "APPROVE" | "REJECT" | null;
}

export function ApprovalActionDialog({
  open,
  onOpenChange,
  item,
  canReview,
  initialAction = "APPROVE",
}: ApprovalActionDialogProps) {
  useLanguage();
  const intent = useRef<PicRequest | null>(null);
  const busy = useRef(false);
  const [reviewedPicName, setReviewedPicName] = useState("");
  const [reviewedRevision, setReviewedRevision] = useState<string | undefined>();
  const processMutation = useProcessApproval();
  const projectQuery = useProject(item?.category === "PROJECT_PLAN" ? item.projectId : "");

  const [action, setAction] = useState<"APPROVE" | "REJECT">(initialAction || "APPROVE");
  const [reviewedItemId, setReviewedItemId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const [picId, setPicId] = useState("");
  const [error, setError] = useState("");

  const isProjectPlanApproval = item?.category === "PROJECT_PLAN" && action === "APPROVE";
  const workflowModel = (projectQuery.data?.active_scenario || projectQuery.data?.scenario)?.workflow_model;
  const workflowVersion = (projectQuery.data?.active_scenario || projectQuery.data?.scenario)?.workflow_version;
  const isOperationalV2 = workflowModel === "OPERATIONAL_V2" && workflowVersion === 2;
  const isLegacy = workflowModel === "LEGACY" && workflowVersion === 1;
  const requiresPic = isProjectPlanApproval && isOperationalV2;
  const projectModelUnavailable = isProjectPlanApproval && (projectQuery.isLoading || projectQuery.isError || (!isLegacy && !isOperationalV2));
  const { data: pics = [], isLoading: picsLoading, isError: picsError } = useSolutionArchitects(
    open && canReview && requiresPic
  );

  // Sync action state when dialog opens or initialAction prop changes
  React.useEffect(() => {
    if (initialAction) {
      setAction(initialAction);
    }
    if (!open) {
      intent.current = null;
      setReviewedRevision(undefined);
      setReviewedItemId(null);
      setFeedback("");
      setPicId("");
      setError("");
    }
  }, [initialAction, open]);

  React.useEffect(() => {
    setPicId("");
  }, [action, item?.id]);

  React.useEffect(() => {
    if (open) {
      if (projectQuery.data?.pic?.id) setPicId(projectQuery.data.pic.id);
      if (item?.category === "PROJECT_PLAN") {
        setReviewedItemId(item.id);
        setReviewedPicName(projectQuery.data?.pic?.full_name || projectQuery.data?.pic?.fullName || translateI18n('ui.unassigned'));
        setReviewedRevision((prev) => prev !== undefined ? prev : projectQuery.data?.pic_revision);
      }
    }
  }, [open, action, item?.id, item?.category, projectQuery.data?.pic, projectQuery.data?.pic_revision]);

  if (!item) return null;

  const isPending = item.status === "PENDING";
  const recoveringReceipt = (item.category === 'DEADLINE' || !!intent.current)
    && (!reviewedItemId || item.id === reviewedItemId) && (error === (item.category === 'DEADLINE' ? 'reviewConfirm.failed' : 'picOperation.failed') || busy.current || processMutation.isPending);
  const canProcess = canReview && ((isPending && item.isCurrentApproval !== false) || recoveringReceipt);

  const handleDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (error === "businessAudit.stale" || !canProcess || busy.current || processMutation.isPending || (item.category === "PROJECT_PLAN" && projectQuery.isFetching)) return;

    if (action === "REJECT" && (!feedback.trim() || feedback.trim().length < 5)) {
      setError("approvalDialog.reasonMin");
      return;
    }
    if (isProjectPlanApproval && projectModelUnavailable) {
      setError("approvalDialog.workflowFailed");
      return;
    }
    if (requiresPic && !picId) {
      setError("projectDetail.picBeforeApproval");
      return;
    }

    if (item.category === "PROJECT_PLAN" && (isOperationalV2 || projectQuery.data?.active_phase_id) && projectQuery.data?.pic_revision === undefined) {
      setError('picOperation.reviewUnavailable');
      return;
    }
    if (item.category === 'PROJECT_PLAN' && reviewedItemId && item.id !== reviewedItemId) {
      setError('reviewConfirm.stale');
      return;
    }

    setError("");
    busy.current = true;
    let decisionStarted = false;
    try {
      const activeRevision = reviewedRevision !== undefined ? reviewedRevision : projectQuery.data?.pic_revision;
      if (item.category === 'PROJECT_PLAN' && activeRevision !== undefined) {
        intent.current = retainPicRequest(intent.current, activeRevision, { approval: item.id, action, feedback: feedback.trim(), picId });
      }
      await runConfirmedDecision({
        confirmed: true,
        current: canProcess && (item.category !== "PROJECT_PLAN" || !reviewedItemId || item.id === reviewedItemId),
        reason: feedback,
        reasonRequired: action === "REJECT"
      }, () => {
        decisionStarted = true;
        return processMutation.mutateAsync({
          item,
          action,
          feedback: feedback.trim() || undefined,
          picId: requiresPic ? picId : undefined,
          expectedPicRevision: intent.current?.revision,
          requestId: intent.current?.id,
        });
      });
      onOpenChange(false);
      setFeedback("");
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : undefined;
      setError(!decisionStarted && item.category === 'PROJECT_PLAN' ? 'picOperation.preparationFailed' : failure instanceof ApiError && failure.status === 409 && code !== 'PIC_CONFLICT' ? 'businessAudit.stale' : item.category === 'PROJECT_PLAN' ? picErrorKey(code) : 'reviewConfirm.failed');
      if (code === 'PIC_CONFLICT') {
        intent.current = null;
        await projectQuery.refetch();
      }
    } finally {
      busy.current = false;
    }
  };

  const selectedPic = pics.find(pic => pic.id === picId);
  const currentPicFullName = projectQuery.data?.pic?.full_name || projectQuery.data?.pic?.fullName || reviewedPicName;
  const selectedPicFullName = selectedPic?.full_name || (picId ? picId : undefined);

  return (
    <Dialog open={open} onOpenChange={value => !busy.current && !processMutation.isPending && onOpenChange(value)}>
      <DialogHeader className="mb-5 space-y-0">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
            {item.category === "DEADLINE" && <CalendarClock className="h-4 w-4 text-warning" />}
            {item.category === "PROJECT_PLAN" && <ClipboardCheck className="h-4 w-4" />}
          </span>
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-base font-semibold tracking-tight">{translateI18n("copy.headReview")}</DialogTitle>
            <div className="flex flex-wrap items-center gap-2">
              <DialogDescription className="mt-0 text-xs leading-relaxed">
                {translateI18n("approvalDialog.reviewFor", { project: item.projectName, customer: item.clientName })}
              </DialogDescription>
              {item.phaseName && (
                <Badge variant="secondary" className="text-[10px] font-medium">
                  {item.phaseName}
                </Badge>
              )}
            </div>
          </div>
        </div>
      </DialogHeader>

      <div className="space-y-4">
        <ApprovalRequestSummary item={item} />

        {/* Decision Form */}
        {canProcess ? (
          <form onSubmit={handleDecision} className="space-y-3">
            <div className="flex flex-col gap-2 rounded-xl border border-border/40 bg-muted/10 p-1.5 sm:flex-row">
              <Button
                type="button"
                variant={action === "APPROVE" ? "default" : "outline"}
                className={`h-9 flex-1 gap-1.5 rounded-lg text-xs ${action === "APPROVE" ? "bg-emerald-600 text-white font-semibold shadow-sm hover:bg-emerald-700" : ""
                  }`}
                onClick={() => {
                  setAction("APPROVE");
                  setError("");
                }}
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>{translateI18n("approval.approveRequest")}</span>
              </Button>
              <Button
                type="button"
                variant={action === "REJECT" ? "destructive" : "outline"}
                className="h-9 flex-1 gap-1.5 rounded-lg text-xs"
                onClick={() => {
                  setAction("REJECT");
                  setError("");
                }}
              >
                <XCircle className="h-4 w-4" />
                <span>{translateI18n("copy.rejectRevision")}</span>
              </Button>
            </div>

            {isProjectPlanApproval && (
              <div className="space-y-2">
                <label htmlFor="approval-project-plan-pic" className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {translateI18n("approvalDialog.pic")} {isOperationalV2 ? "*" : ""}
                </label>
                {projectQuery.isLoading ? (
                  <p className="rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
                    {translateI18n("approvalDialog.loadingWorkflow")}
                  </p>
                ) : projectQuery.isError || (!isLegacy && !isOperationalV2) ? (
                  <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    {translateI18n("approvalDialog.workflowFailed")}
                  </p>
                ) : isOperationalV2 && picsLoading ? (
                  <p className="rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
                    {translateI18n("projectDetail.loadingEligible")}
                  </p>
                ) : isOperationalV2 && picsError ? (
                  <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    {translateI18n("projectDetail.eligibleFailed")}
                  </p>
                ) : isOperationalV2 ? (
                  <select
                    id="approval-project-plan-pic"
                    disabled={processMutation.isPending || !!projectQuery.data?.pic?.id}
                    value={picId}
                    onChange={(event) => {
                      setPicId(event.target.value);
                      intent.current = null;
                      setError("");
                    }}
                    className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    required
                  >
                    <option value="">{translateI18n("copy.selectSa")}</option>
                    {projectQuery.data?.pic && !pics.some(pic => pic.id === projectQuery.data?.pic?.id) && <option value={projectQuery.data.pic.id}>{projectQuery.data.pic.full_name || projectQuery.data.pic.fullName}</option>}
                    {pics.map((pic) => (
                      <option key={pic.id} value={pic.id}>
                        {pic.full_name} ({translateRole(pic.role)}) - {pic.email}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="rounded-lg border border-border/40 bg-muted/15 px-3 py-2 text-xs text-muted-foreground">
                    {translateI18n("approvalDialog.legacyPic")}
                  </p>
                )}
                {isOperationalV2 && selectedPicFullName && (
                  <p className="mt-1 text-xs text-muted-foreground font-medium">
                    {currentPicFullName && selectedPicFullName && currentPicFullName !== selectedPicFullName && currentPicFullName !== translateI18n('ui.unassigned')
                      ? translateI18n('picOperation.reviewPic', { before: currentPicFullName, after: selectedPicFullName })
                      : translateI18n('picOperation.currentPic', { name: selectedPicFullName })}
                  </p>
                )}
              </div>
            )}

            <div>
              <label htmlFor="approval-feedback" className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                {translateI18n(action === "REJECT" ? "approvalDialog.rejectionReason" : "approvalDialog.approvalRemarks")}
              </label>
              <textarea
                id="approval-feedback"
                rows={3}
                placeholder={
                  action === "REJECT"
                    ? translateI18n("approvalDialog.rejectionPlaceholder")
                    : translateI18n("approvalDialog.approvalPlaceholder")
                }
                disabled={processMutation.isPending}
                value={feedback}
                onChange={(e) => {
                  setFeedback(e.target.value);
                  if (error !== "businessAudit.stale") setError("");
                }}
                className="flex w-full rounded-lg border border-input bg-card/50 px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                required={action === "REJECT"}
                aria-invalid={Boolean(error) && action === "REJECT"}
                aria-describedby={error ? "approval-action-error" : undefined}
              />
            </div>

            {error && (
              <div id="approval-action-error" className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive" role="alert">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{translateStoredError(error)}</span>
              </div>
            )}

            <DialogFooter className="border-t border-border/40 pt-4">
              {(error === 'picOperation.reviewUnavailable' || error === 'reviewConfirm.stale') && <Button type="button" variant="outline" disabled={processMutation.isPending || projectQuery.isFetching} onClick={async () => {
                try { await projectQuery.refetch({ throwOnError: true }); intent.current = null; setError(''); }
                catch { setError('picOperation.reviewUnavailable'); }
              }}>{translateI18n('picOperation.reload')}</Button>}
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={processMutation.isPending}
                className="h-9 rounded-lg"
              >
                {translateI18n("common.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={error === "businessAudit.stale" || processMutation.isPending || projectModelUnavailable || (requiresPic && (picsLoading || picsError || !picId))}
                variant={action === "REJECT" ? "destructive" : "default"}
                className={action === "APPROVE" ? "h-9 rounded-lg bg-emerald-600 font-semibold text-white hover:bg-emerald-700 shadow-sm" : "h-9 rounded-lg"}
              >
                {processMutation.isPending
                  ? translateI18n("approvalDialog.processing")
                  : item.category === "PROJECT_PLAN"
                    ? translateI18n(action === "APPROVE" ? "reviewConfirm.approve" : "reviewConfirm.reject")
                    : translateI18n(action === "APPROVE" ? "approvalDialog.confirmApprove" : "approvalDialog.confirmReject")}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1 rounded-xl border border-border/40 bg-muted/15 p-3 text-xs">
              <p>{translateI18n("copy.statusLabel")} <strong className="text-foreground">{translateI18n(item.status === "APPROVED" ? "approvalStatus.APPROVED" : item.status === "REJECTED" ? "approvalStatus.REJECTED" : "approvalStatus.PENDING")}</strong></p>
              <p>{translateI18n("copy.reviewedBy")} <strong className="text-foreground">{item.reviewer?.full_name || item.reviewer?.fullName || "-"}</strong></p>
              {item.reviewNote && <p>{translateI18n("copy.reviewNoteLabel")} <strong className="text-foreground">&quot;{item.reviewNote}&quot;</strong></p>}
            </div>
            <DialogFooter className="border-t border-border/40 pt-4">
              <Button type="button" variant="outline" className="h-9 rounded-lg" onClick={() => onOpenChange(false)}>
                {translateI18n("common.close")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </div>
    </Dialog>
  );
}
