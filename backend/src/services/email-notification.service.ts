import nodemailer, { SendMailOptions, Transporter } from 'nodemailer';
import { ENV } from '../config/env';
import { supabaseAdmin } from '../config/supabase';
import { escapeHtml, parseSmtpPort, parseSmtpSecure } from './email.service';
import { NotificationLanguage } from './notification-localization';

export type WorkflowEmailCategory =
  | 'PROJECT_PLAN'
  | 'PIC_ASSIGNMENT'
  | 'OUTPUT_DOCUMENT'
  | 'PROJECT_MEETING'
  | 'PROJECT_OUTCOME'
  | 'DEADLINE'
  | 'MILESTONE'
  | 'GENERAL';

export type WorkflowEmailDetail = {
  label: string;
  value: string;
};

export type WorkflowEmailInput = {
  recipientUserId?: string;
  recipientEmail?: string | null;
  recipientName?: string | null;
  recipientIsActive?: boolean;
  language?: NotificationLanguage;
  type: string;
  title: string;
  message: string;
  projectId?: string | null;
  projectName?: string | null;
  actionUrl?: string | null;
  note?: string | null;
  noteLabel?: string | null;
  extraDetails?: WorkflowEmailDetail[];
};

export type EmailDispatchResult = {
  sent: boolean;
  reason?:
    | 'DISABLED'
    | 'MISSING_CONFIG'
    | 'INVALID_RECIPIENT'
    | 'RECIPIENT_INACTIVE'
    | 'SEND_ERROR';
  messageId?: string;
};

type RecipientUserRow = {
  id: string;
  email: string | null;
  full_name: string | null;
  is_active: boolean | null;
  preferred_language: string | null;
};

type ValidSmtpConfig = {
  ok: true;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
};

type InvalidSmtpConfig = {
  ok: false;
  reason: 'DISABLED' | 'MISSING_CONFIG';
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let cachedTransporter: Transporter | null = null;
let cachedTransportKey = '';

export const resetEmailNotificationTransporter = (): void => {
  cachedTransporter = null;
  cachedTransportKey = '';
};

export const isValidEmailAddress = (value: string | null | undefined): value is string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return Boolean(trimmed && EMAIL_PATTERN.test(trimmed));
};

export const isSmtpNotificationsEnabled = (): boolean =>
  parseSmtpSecure(ENV.SMTP_ENABLED || 'false');

export const resolveSmtpNotificationConfig = (): ValidSmtpConfig | InvalidSmtpConfig => {
  if (!isSmtpNotificationsEnabled()) {
    return { ok: false, reason: 'DISABLED' };
  }

  const host = ENV.SMTP_HOST.trim();
  const user = ENV.SMTP_USER.trim();
  const pass = ENV.SMTP_PASS.trim();
  const from = (ENV.SMTP_FROM || user).trim();
  const secure = parseSmtpSecure(ENV.SMTP_SECURE || 'false');

  let port: number;
  try {
    port = parseSmtpPort(ENV.SMTP_PORT || '587');
  } catch {
    console.warn('[EmailNotification] SMTP_PORT is invalid; skipping SMTP email delivery.');
    return { ok: false, reason: 'MISSING_CONFIG' };
  }

  if (!host || !user || !pass || !from) {
    console.warn(
      '[EmailNotification] SMTP_ENABLED is true, but host or credentials are incomplete; skipping SMTP email delivery.'
    );
    return { ok: false, reason: 'MISSING_CONFIG' };
  }

  return { ok: true, host, port, secure, user, pass, from };
};

const getOrCreateTransporter = (config: ValidSmtpConfig): Transporter => {
  const key = `${config.host}:${config.port}:${config.secure}:${config.user}`;
  if (cachedTransporter && cachedTransportKey === key) {
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
  });
  cachedTransportKey = key;
  return cachedTransporter;
};

export const buildProjectEmailUrl = (
  projectId?: string | null,
  actionUrl?: string | null
): string | null => {
  const baseUrlRaw = ENV.APP_BASE_URL.trim();
  if (!baseUrlRaw) return null;

  let baseUrl: URL;
  try {
    baseUrl = new URL(baseUrlRaw);
    if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }

  const safeRelative = (candidate: string | null | undefined): string | null => {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      return null;
    }
    return trimmed;
  };

  const normalizedAction = safeRelative(actionUrl);
  if (projectId) {
    const targetPath =
      normalizedAction && normalizedAction.startsWith(`/projects/${projectId}`)
        ? normalizedAction
        : `/projects/${projectId}`;
    return new URL(targetPath, baseUrl).toString();
  }

  return normalizedAction ? new URL(normalizedAction, baseUrl).toString() : null;
};

export const resolveWorkflowEmailCategory = (type: string): WorkflowEmailCategory => {
  const upper = type.toUpperCase();
  if (upper.startsWith('PROJECT_PLAN_')) return 'PROJECT_PLAN';
  if (upper.startsWith('PIC_')) return 'PIC_ASSIGNMENT';
  if (upper.startsWith('OUTPUT_DOCUMENTS_') || upper.startsWith('OUTPUT_')) return 'OUTPUT_DOCUMENT';
  if (upper.startsWith('MEETING_')) return 'PROJECT_MEETING';
  if (upper === 'PROJECT_WAITING_RESULT' || upper.startsWith('PROJECT_OUTCOME_')) return 'PROJECT_OUTCOME';
  if (upper.startsWith('DEADLINE_')) return 'DEADLINE';
  if (upper.startsWith('MILESTONE_')) return 'MILESTONE';
  return 'GENERAL';
};

const badgeToneForType = (type: string): { bg: string; fg: string } => {
  const upper = type.toUpperCase();
  if (
    upper.includes('REJECTED') ||
    upper.includes('CANCELLED') ||
    upper.includes('LOST')
  ) {
    return { bg: '#fee2e2', fg: '#b91c1c' };
  }
  if (upper.includes('REVISION') || upper.includes('WAITING')) {
    return { bg: '#fef3c7', fg: '#b45309' };
  }
  if (upper.includes('APPROVED') || upper.includes('WON')) {
    return { bg: '#dcfce7', fg: '#15803d' };
  }
  return { bg: '#dbeafe', fg: '#1d4ed8' };
};

const categoryLabel = (category: WorkflowEmailCategory, language: NotificationLanguage): string => {
  const idLabels: Record<WorkflowEmailCategory, string> = {
    PROJECT_PLAN: 'Rencana Proyek',
    PIC_ASSIGNMENT: 'Penugasan PIC SA',
    OUTPUT_DOCUMENT: 'Dokumen Output',
    PROJECT_MEETING: 'Rapat Proyek',
    PROJECT_OUTCOME: 'Hasil Akhir Proyek',
    DEADLINE: 'Tenggat Milestone',
    MILESTONE: 'Tahap Pekerjaan',
    GENERAL: 'Notifikasi Workflow',
  };
  const enLabels: Record<WorkflowEmailCategory, string> = {
    PROJECT_PLAN: 'Project Plan',
    PIC_ASSIGNMENT: 'PIC Assignment',
    OUTPUT_DOCUMENT: 'Output Documents',
    PROJECT_MEETING: 'Project Meeting',
    PROJECT_OUTCOME: 'Project Outcome',
    DEADLINE: 'Milestone Deadline',
    MILESTONE: 'Work Stage',
    GENERAL: 'Workflow Notification',
  };
  return (language === 'id' ? idLabels : enLabels)[category];
};

export const buildWorkflowEmailMessage = (
  input: WorkflowEmailInput & { recipientEmail: string; from?: string }
): SendMailOptions => {
  const language: NotificationLanguage = input.language === 'id' ? 'id' : 'en';
  const category = resolveWorkflowEmailCategory(input.type);
  const badge = badgeToneForType(input.type);
  const label = categoryLabel(category, language);
  const recipientName = input.recipientName?.trim() || (language === 'id' ? 'Rekan Tim' : 'Team Member');
  const projectUrl = buildProjectEmailUrl(input.projectId, input.actionUrl);
  const cleanNote = input.note?.trim() || '';

  const copy =
    language === 'id'
      ? {
          greeting: 'Halo',
          projectLabel: 'Proyek',
          actionLabel: 'Status / Aksi',
          noteLabel: input.noteLabel?.trim() || 'Catatan / Feedback',
          cta: input.projectId ? 'Buka Proyek di WorkflowHub' : 'Buka WorkflowHub',
          linkHint: 'Tautan langsung',
          footer: 'Email ini dikirim otomatis oleh sistem WorkflowHub. Mohon tidak membalas email ini.',
        }
      : {
          greeting: 'Hello',
          projectLabel: 'Project',
          actionLabel: 'Action / Status',
          noteLabel: input.noteLabel?.trim() || 'Notes / Feedback',
          cta: input.projectId ? 'Open Project in WorkflowHub' : 'Open WorkflowHub',
          linkHint: 'Direct link',
          footer: 'This is an automated notification from WorkflowHub. Please do not reply to this email.',
        };

  const subject = input.projectName?.trim()
    ? `[WorkflowHub] ${input.title.trim()} — ${input.projectName.trim()}`
    : `[WorkflowHub] ${input.title.trim()}`;

  const details: WorkflowEmailDetail[] = [];
  if (input.projectName?.trim()) {
    details.push({ label: copy.projectLabel, value: input.projectName.trim() });
  }
  details.push({ label: copy.actionLabel, value: input.title.trim() });
  for (const extra of input.extraDetails || []) {
    if (extra.label.trim() && extra.value.trim()) {
      details.push({ label: extra.label.trim(), value: extra.value.trim() });
    }
  }

  const textLines = [
    `${copy.greeting} ${recipientName},`,
    '',
    input.title.trim(),
    input.message.trim(),
    '',
    ...details.map((item) => `${item.label}: ${item.value}`),
    ...(cleanNote ? ['', `${copy.noteLabel}:`, cleanNote] : []),
    ...(projectUrl ? ['', `${copy.linkHint}: ${projectUrl}`] : []),
    '',
    copy.footer,
  ];

  const detailRowsHtml = details
    .map(
      (item) => `
      <tr>
        <td style="padding:6px 12px 6px 0;color:#64748b;font-size:13px;vertical-align:top;white-space:nowrap;">${escapeHtml(item.label)}</td>
        <td style="padding:6px 0;color:#0f172a;font-size:13px;font-weight:600;vertical-align:top;">${escapeHtml(item.value)}</td>
      </tr>`
    )
    .join('');

  const noteHtml = cleanNote
    ? `
      <div style="margin:18px 0;padding:12px 14px;border-left:4px solid ${badge.fg};background-color:#f8fafc;border-radius:6px;">
        <div style="font-size:12px;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:0.03em;margin-bottom:4px;">${escapeHtml(copy.noteLabel)}</div>
        <div style="font-size:14px;line-height:1.5;color:#1e293b;white-space:pre-line;">${escapeHtml(cleanNote)}</div>
      </div>`
    : '';

  const buttonHtml = projectUrl
    ? `
      <div style="margin:24px 0 12px;">
        <a href="${escapeHtml(projectUrl)}" style="display:inline-block;padding:11px 20px;background-color:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;">${escapeHtml(copy.cta)}</a>
      </div>
      <p style="margin:8px 0 0;font-size:12px;color:#64748b;word-break:break-all;">${escapeHtml(copy.linkHint)}: <a href="${escapeHtml(projectUrl)}" style="color:#2563eb;">${escapeHtml(projectUrl)}</a></p>`
    : '';

  const html = `<!doctype html>
<html lang="${language}">
<body style="margin:0;padding:24px 12px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background-color:#ffffff;">
      <span style="display:inline-block;padding:4px 10px;border-radius:9999px;font-size:12px;font-weight:600;background-color:${badge.bg};color:${badge.fg};">${escapeHtml(label)}</span>
      <h1 style="margin:12px 0 0;font-size:18px;line-height:1.35;color:#0f172a;">${escapeHtml(input.title.trim())}</h1>
    </div>
    <div style="padding:20px 24px;">
      <p style="margin:0 0 12px;font-size:14px;color:#334155;">${escapeHtml(copy.greeting)} <strong>${escapeHtml(recipientName)}</strong>,</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#1e293b;">${escapeHtml(input.message.trim())}</p>
      <table role="presentation" style="width:100%;border-collapse:collapse;border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;padding:8px 0;">
        <tbody>${detailRowsHtml}</tbody>
      </table>
      ${noteHtml}
      ${buttonHtml}
    </div>
    <div style="padding:14px 24px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
      ${escapeHtml(copy.footer)}
    </div>
  </div>
</body>
</html>`;

  return {
    from: input.from || (ENV.SMTP_FROM || ENV.SMTP_USER || '').trim() || undefined,
    to: input.recipientEmail.trim(),
    subject,
    text: textLines.join('\n'),
    html,
  };
};

const formatCurrencyIdr = (amount: number): string =>
  new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 2,
  }).format(amount);

export class EmailNotificationService {
  private static async fetchActiveUsersByIds(userIds: string[]): Promise<Map<string, RecipientUserRow>> {
    const uniqueIds = [...new Set(userIds.filter(Boolean))];
    const map = new Map<string, RecipientUserRow>();
    if (!uniqueIds.length) return map;

    const { data, error } = await supabaseAdmin
      .from('users')
      .select('id, email, full_name, is_active, preferred_language')
      .in('id', uniqueIds);

    if (error) throw error;
    for (const row of (data || []) as RecipientUserRow[]) {
      map.set(row.id, row);
    }
    return map;
  }

  private static async fetchActiveHeadSaIds(excludeUserId?: string): Promise<string[]> {
    const { data, error } = await supabaseAdmin
      .from('users')
      .select('id')
      .eq('role', 'HEAD_SA')
      .eq('is_active', true);

    if (error) throw error;
    return ((data || []) as { id: string }[])
      .map((row) => row.id)
      .filter((id) => !excludeUserId || id !== excludeUserId);
  }

  static async sendEmail(input: WorkflowEmailInput): Promise<EmailDispatchResult> {
    try {
      const config = resolveSmtpNotificationConfig();
      if (!config.ok) {
        return { sent: false, reason: config.reason };
      }

      let recipientEmail = input.recipientEmail;
      let recipientName = input.recipientName;
      let recipientIsActive = input.recipientIsActive;
      let language: NotificationLanguage | undefined = input.language;

      if (input.recipientUserId && (!isValidEmailAddress(recipientEmail) || recipientIsActive === undefined)) {
        const users = await this.fetchActiveUsersByIds([input.recipientUserId]);
        const user = users.get(input.recipientUserId);
        if (!user) {
          console.warn('[EmailNotification] Recipient user not found; skipping email.', {
            recipientUserId: input.recipientUserId,
          });
          return { sent: false, reason: 'INVALID_RECIPIENT' };
        }
        recipientEmail = recipientEmail ?? user.email;
        recipientName = recipientName ?? user.full_name;
        recipientIsActive = user.is_active === true;
        language = language ?? (user.preferred_language === 'id' ? 'id' : 'en');
      }

      if (recipientIsActive === false) {
        console.warn('[EmailNotification] Recipient account is inactive; skipping email.', {
          recipientUserId: input.recipientUserId,
        });
        return { sent: false, reason: 'RECIPIENT_INACTIVE' };
      }

      if (!isValidEmailAddress(recipientEmail)) {
        console.warn('[EmailNotification] Recipient email is missing or invalid; skipping email.', {
          recipientUserId: input.recipientUserId,
        });
        return { sent: false, reason: 'INVALID_RECIPIENT' };
      }

      const mail = buildWorkflowEmailMessage({
        ...input,
        recipientEmail,
        recipientName,
        language,
        from: config.from,
      });

      const info = await getOrCreateTransporter(config).sendMail(mail);
      return { sent: true, messageId: info?.messageId };
    } catch (error) {
      console.error('[EmailNotification] Failed to send workflow notification email.', {
        type: input.type,
        projectId: input.projectId || null,
        error: error instanceof Error ? error.message : 'Unknown SMTP error',
      });
      return { sent: false, reason: 'SEND_ERROR' };
    }
  }

  static async dispatchBestEffort(input: WorkflowEmailInput): Promise<EmailDispatchResult> {
    return this.sendEmail(input);
  }

  static async dispatchBatch(
    userIds: Array<string | null | undefined>,
    buildForUser: (user: RecipientUserRow, language: NotificationLanguage) => Omit<WorkflowEmailInput, 'recipientUserId' | 'recipientEmail' | 'recipientName' | 'recipientIsActive' | 'language'> | null
  ): Promise<void> {
    try {
      const config = resolveSmtpNotificationConfig();
      if (!config.ok) return;

      const uniqueIds = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
      if (!uniqueIds.length) return;

      const users = await this.fetchActiveUsersByIds(uniqueIds);
      await Promise.allSettled(
        uniqueIds.map(async (userId) => {
          const user = users.get(userId);
          if (!user || user.is_active !== true) return;
          const language: NotificationLanguage = user.preferred_language === 'id' ? 'id' : 'en';
          const payload = buildForUser(user, language);
          if (!payload) return;
          await this.sendEmail({
            ...payload,
            recipientUserId: user.id,
            recipientEmail: user.email,
            recipientName: user.full_name,
            recipientIsActive: true,
            language,
          });
        })
      );
    } catch (error) {
      console.error('[EmailNotification] Failed to prepare batch workflow emails.', {
        error: error instanceof Error ? error.message : 'Unknown batch error',
      });
    }
  }

  static async dispatchProjectPlanReviewEmails(params: {
    projectId: string;
    projectName: string;
    salesId: string | null;
    picId?: string | null;
    previousPicId?: string | null;
    decision: 'APPROVED' | 'REJECTED';
    note?: string | null;
  }): Promise<void> {
    try {
      const config = resolveSmtpNotificationConfig();
      if (!config.ok) return;

      const userIds = [params.salesId, params.decision === 'APPROVED' ? params.picId : null].filter(
        (id): id is string => Boolean(id)
      );
      if (!userIds.length) return;

      const users = await this.fetchActiveUsersByIds(userIds);
      const picUser = params.picId ? users.get(params.picId) : undefined;
      const jobs: Promise<unknown>[] = [];

      if (params.salesId) {
        const salesUser = users.get(params.salesId);
        if (salesUser?.is_active) {
          const language: NotificationLanguage = salesUser.preferred_language === 'id' ? 'id' : 'en';
          const isApproved = params.decision === 'APPROVED';
          const extraDetails: WorkflowEmailDetail[] = [];
          if (isApproved && picUser?.full_name) {
            extraDetails.push({
              label: language === 'id' ? 'PIC SA Ditunjuk' : 'Assigned PIC SA',
              value: picUser.full_name,
            });
          }

          jobs.push(
            this.sendEmail({
              recipientUserId: salesUser.id,
              recipientEmail: salesUser.email,
              recipientName: salesUser.full_name,
              recipientIsActive: true,
              language,
              type: isApproved ? 'PROJECT_PLAN_APPROVED' : 'PROJECT_PLAN_REJECTED',
              title: isApproved
                ? language === 'id'
                  ? 'Rencana Proyek Disetujui'
                  : 'Project Plan Approved'
                : language === 'id'
                  ? 'Rencana Proyek Ditolak'
                  : 'Project Plan Rejected',
              message: isApproved
                ? language === 'id'
                  ? `Rencana proyek '${params.projectName}' telah disetujui dan siap dijalankan.`
                  : `Project plan for '${params.projectName}' has been approved and is ready to proceed.`
                : language === 'id'
                  ? `Rencana proyek '${params.projectName}' ditolak dan memerlukan revisi.`
                  : `Project plan for '${params.projectName}' was rejected and requires revision.`,
              projectId: params.projectId,
              projectName: params.projectName,
              actionUrl: `/projects/${params.projectId}`,
              note: params.note,
              noteLabel: language === 'id' ? 'Feedback Peninjau' : 'Reviewer Feedback',
              extraDetails,
            })
          );
        }
      }

      if (params.decision === 'APPROVED' && params.picId && params.picId !== params.previousPicId && picUser?.is_active) {
        const language: NotificationLanguage = picUser.preferred_language === 'id' ? 'id' : 'en';
        jobs.push(
          this.sendEmail({
            recipientUserId: picUser.id,
            recipientEmail: picUser.email,
            recipientName: picUser.full_name,
            recipientIsActive: true,
            language,
            type: 'PIC_ASSIGNED',
            title: language === 'id' ? 'Penugasan PIC SA' : 'PIC Assignment',
            message:
              language === 'id'
                ? `Anda telah ditunjuk sebagai PIC SA untuk proyek '${params.projectName}'.`
                : `You have been assigned as PIC SA for project '${params.projectName}'.`,
            projectId: params.projectId,
            projectName: params.projectName,
            actionUrl: `/projects/${params.projectId}`,
            note: params.note,
          })
        );
      }

      await Promise.allSettled(jobs);
    } catch (error) {
      console.error('[EmailNotification] Failed to send project plan review emails.', {
        projectId: params.projectId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  static async dispatchOutputDocumentSubmittedEmails(params: {
    projectId: string;
    projectName: string;
    documentNames: string[];
    actorUserId?: string;
    actorName?: string;
    note?: string | null;
  }): Promise<void> {
    try {
      const config = resolveSmtpNotificationConfig();
      if (!config.ok || !params.documentNames.length) return;

      const headSaIds = await this.fetchActiveHeadSaIds(params.actorUserId);
      const summaryNames = params.documentNames.join(', ');
      await this.dispatchBatch(headSaIds, (_user, language) => ({
        type: 'OUTPUT_DOCUMENTS_SUBMITTED',
        title: language === 'id' ? 'Dokumen Output Diajukan' : 'Output Documents Submitted',
        message:
          language === 'id'
            ? `Dokumen output pada proyek '${params.projectName}' telah diajukan untuk ditinjau.`
            : `Output documents for project '${params.projectName}' have been submitted for review.`,
        projectId: params.projectId,
        projectName: params.projectName,
        actionUrl: `/projects/${params.projectId}#output-documents`,
        note: params.note,
        noteLabel: language === 'id' ? 'Catatan Pengajuan' : 'Submission Note',
        extraDetails: [
          {
            label: language === 'id' ? 'Dokumen Output' : 'Output Documents',
            value: summaryNames,
          },
          ...(params.actorName
            ? [{ label: language === 'id' ? 'Diajukan Oleh' : 'Submitted By', value: params.actorName }]
            : []),
        ],
      }));
    } catch (error) {
      console.error('[EmailNotification] Failed to send output submission emails.', {
        projectId: params.projectId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  static async dispatchOutputDocumentReviewedEmails(params: {
    projectId: string;
    projectName: string;
    picId: string | null;
    salesId: string | null;
    decision: 'APPROVE' | 'REVISE';
    documentNames: string[];
    actorUserId?: string;
    actorName?: string;
    feedback?: string | null;
  }): Promise<void> {
    try {
      const config = resolveSmtpNotificationConfig();
      if (!config.ok || !params.documentNames.length) return;

      const isApprove = params.decision === 'APPROVE';
      const recipients = isApprove
        ? [params.picId, params.salesId].filter((id): id is string => Boolean(id && id !== params.actorUserId))
        : [params.picId].filter((id): id is string => Boolean(id && id !== params.actorUserId));

      const summaryNames = params.documentNames.join(', ');
      await this.dispatchBatch(recipients, (_user, language) => ({
        type: isApprove ? 'OUTPUT_DOCUMENTS_APPROVED' : 'OUTPUT_DOCUMENTS_REVISION_REQUIRED',
        title: isApprove
          ? language === 'id'
            ? 'Dokumen Output Disetujui'
            : 'Output Documents Approved'
          : language === 'id'
            ? 'Dokumen Output Perlu Revisi'
            : 'Output Documents Require Revision',
        message: isApprove
          ? language === 'id'
            ? `Dokumen output pada proyek '${params.projectName}' telah disetujui.`
            : `Output documents for project '${params.projectName}' have been approved.`
          : language === 'id'
            ? `Dokumen output pada proyek '${params.projectName}' memerlukan revisi.`
            : `Output documents for project '${params.projectName}' require revision.`,
        projectId: params.projectId,
        projectName: params.projectName,
        actionUrl: `/projects/${params.projectId}#output-documents`,
        note: params.feedback,
        noteLabel: language === 'id' ? 'Feedback Peninjau' : 'Reviewer Feedback',
        extraDetails: [
          {
            label: language === 'id' ? 'Dokumen Output' : 'Output Documents',
            value: summaryNames,
          },
          ...(params.actorName
            ? [{ label: language === 'id' ? 'Ditinjau Oleh' : 'Reviewed By', value: params.actorName }]
            : []),
        ],
      }));
    } catch (error) {
      console.error('[EmailNotification] Failed to send output review emails.', {
        projectId: params.projectId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  static async dispatchProjectOutcomeEmails(params: {
    projectId: string;
    projectName: string;
    picId: string | null;
    salesId: string | null;
    actorUserId?: string;
    actorName?: string;
    outcome: 'WON' | 'LOST';
    finalContractValue?: number | null;
    lossReason?: string | null;
  }): Promise<void> {
    try {
      const config = resolveSmtpNotificationConfig();
      if (!config.ok) return;

      const headSaIds = await this.fetchActiveHeadSaIds(params.actorUserId);
      const recipientIds = [
        params.picId && params.picId !== params.actorUserId ? params.picId : null,
        params.salesId && params.salesId !== params.actorUserId ? params.salesId : null,
        ...headSaIds,
      ];

      await this.dispatchBatch(recipientIds, (_user, language) => {
        const isWon = params.outcome === 'WON';
        const extraDetails: WorkflowEmailDetail[] = [
          {
            label: language === 'id' ? 'Hasil Akhir' : 'Final Result',
            value: params.outcome,
          },
        ];
        if (isWon && typeof params.finalContractValue === 'number' && Number.isFinite(params.finalContractValue)) {
          extraDetails.push({
            label: language === 'id' ? 'Nilai Kontrak Akhir' : 'Final Contract Value',
            value: formatCurrencyIdr(params.finalContractValue),
          });
        }
        if (params.actorName) {
          extraDetails.push({
            label: language === 'id' ? 'Dicatat Oleh' : 'Recorded By',
            value: params.actorName,
          });
        }

        return {
          type: isWon ? 'PROJECT_OUTCOME_WON' : 'PROJECT_OUTCOME_LOST',
          title: isWon
            ? language === 'id'
              ? 'Hasil Proyek: WON'
              : 'Project Result: WON'
            : language === 'id'
              ? 'Hasil Proyek: LOST'
              : 'Project Result: LOST',
          message: isWon
            ? language === 'id'
              ? `Proyek '${params.projectName}' telah dicatat dengan hasil akhir WON.`
              : `Project '${params.projectName}' has been recorded with final result WON.`
            : language === 'id'
              ? `Proyek '${params.projectName}' telah dicatat dengan hasil akhir LOST.`
              : `Project '${params.projectName}' has been recorded with final result LOST.`,
          projectId: params.projectId,
          projectName: params.projectName,
          actionUrl: `/projects/${params.projectId}`,
          note: !isWon ? params.lossReason : null,
          noteLabel: language === 'id' ? 'Alasan Kekalahan (LOST)' : 'Loss Reason',
          extraDetails,
        };
      });
    } catch (error) {
      console.error('[EmailNotification] Failed to send project outcome emails.', {
        projectId: params.projectId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
}
