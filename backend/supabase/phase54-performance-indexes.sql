-- Phase 54: Idempotent composite and partial performance indexes for core list, feed, and approval queries.

-- 1. activity_logs: project activity drawers & global activity feed (exclude internal DOCUMENT_ACCESS_CHANGED logs)
CREATE INDEX IF NOT EXISTS idx_activity_logs_project_visible_created_id
  ON public.activity_logs (project_id, created_at DESC, id DESC)
  WHERE action <> 'DOCUMENT_ACCESS_CHANGED';

CREATE INDEX IF NOT EXISTS idx_activity_logs_visible_created_id
  ON public.activity_logs (created_at DESC, id DESC)
  WHERE action <> 'DOCUMENT_ACCESS_CHANGED';

-- 2. notifications: in-app visible notification inbox & unread badge count
CREATE INDEX IF NOT EXISTS idx_notifications_user_visible_created_at
  ON public.notifications (user_id, created_at DESC, id DESC)
  WHERE in_app_visible = true;

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_visible_created_at
  ON public.notifications (user_id, created_at DESC)
  WHERE in_app_visible = true AND is_read = false;

-- 3. projects: scoped project list pagination, status filtering, and recent updates
CREATE INDEX IF NOT EXISTS idx_projects_sales_created_at
  ON public.projects (sales_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_projects_pic_created_at
  ON public.projects (pic_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_projects_status_created_at
  ON public.projects (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_projects_updated_at_desc
  ON public.projects (updated_at DESC);

-- 4. project_output_documents: phase scoping, output selection status, and approved repository reads
CREATE INDEX IF NOT EXISTS idx_project_output_documents_phase_status
  ON public.project_output_documents (phase_id, status);

CREATE INDEX IF NOT EXISTS idx_project_output_documents_approved_project
  ON public.project_output_documents (project_id, uploaded_at DESC)
  WHERE status = 'APPROVED';

CREATE INDEX IF NOT EXISTS idx_project_output_documents_project_selected
  ON public.project_output_documents (project_id, is_selected, status);

-- 5. milestone_deadline_approvals: latest approval lookup per milestone batch
CREATE INDEX IF NOT EXISTS idx_deadline_approvals_milestone_requested_at
  ON public.milestone_deadline_approvals (milestone_id, requested_at DESC);
