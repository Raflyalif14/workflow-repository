import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { ENV } from '../config/env';
import { supabaseAdmin } from '../config/supabase';
import {
  EmailNotificationService,
  buildProjectEmailUrl,
  buildWorkflowEmailMessage,
  resetEmailNotificationTransporter,
} from './email-notification.service';
import { NotificationService } from './notification.service';
import { TelegramDeliveryService } from './telegram-delivery.service';

async function run() {
  const originalCreateTransport = nodemailer.createTransport;
  const originalFrom = supabaseAdmin.from;
  const originalTelegram = TelegramDeliveryService.dispatchBestEffort;
  const originalEnv = {
    SMTP_ENABLED: ENV.SMTP_ENABLED,
    SMTP_HOST: ENV.SMTP_HOST,
    SMTP_PORT: ENV.SMTP_PORT,
    SMTP_SECURE: ENV.SMTP_SECURE,
    SMTP_USER: ENV.SMTP_USER,
    SMTP_PASS: ENV.SMTP_PASS,
    SMTP_FROM: ENV.SMTP_FROM,
    APP_BASE_URL: ENV.APP_BASE_URL,
  };

  const sentMails: any[] = [];
  const streamTransport = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'unix',
  });

  const usersFixture: Record<string, any> = {
    'head-1': {
      id: 'head-1',
      email: 'headsa@example.test',
      full_name: 'Head SA One',
      role: 'HEAD_SA',
      is_active: true,
      preferred_language: 'id',
    },
    'sales-1': {
      id: 'sales-1',
      email: 'sales@example.test',
      full_name: 'Sales <Owner>',
      role: 'SALES',
      is_active: true,
      preferred_language: 'id',
    },
    'pic-1': {
      id: 'pic-1',
      email: 'pic@example.test',
      full_name: 'Architect One',
      role: 'SA',
      is_active: true,
      preferred_language: 'en',
    },
    'inactive-1': {
      id: 'inactive-1',
      email: 'inactive@example.test',
      full_name: 'Inactive User',
      role: 'SA',
      is_active: false,
      preferred_language: 'en',
    },
    'bad-email': {
      id: 'bad-email',
      email: 'invalid-email-address',
      full_name: 'Broken Email',
      role: 'SA',
      is_active: true,
      preferred_language: 'en',
    },
  };

  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = () => undefined;
  console.error = () => undefined;

  try {
    resetEmailNotificationTransporter();

    // 1. Disabled and missing credentials fail safely without touching transport.
    let createCalls = 0;
    (nodemailer as any).createTransport = (options: any) => {
      createCalls++;
      assert.equal(options.host, 'smtp.example.invalid');
      assert.equal(options.port, 587);
      assert.equal(options.secure, false);
      assert.deepEqual(options.auth, { user: 'mailer@example.test', pass: 'secret-pass' });
      return {
        sendMail: async (mail: any) => {
          const delivered = await streamTransport.sendMail(mail);
          sentMails.push({ mail, mime: delivered.message.toString('utf8'), envelope: delivered.envelope });
          return delivered;
        },
      };
    };

    Object.assign(ENV, {
      SMTP_ENABLED: 'false',
      SMTP_HOST: 'smtp.example.invalid',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'mailer@example.test',
      SMTP_PASS: 'secret-pass',
      SMTP_FROM: 'WorkflowHub <noreply@example.test>',
      APP_BASE_URL: 'https://workflowhub.example.test',
    });

    const disabledRes = await EmailNotificationService.sendEmail({
      recipientEmail: 'sales@example.test',
      recipientName: 'Sales',
      recipientIsActive: true,
      type: 'PROJECT_PLAN_APPROVED',
      title: 'Project Plan Approved',
      message: 'Approved',
    });
    assert.deepEqual(disabledRes, { sent: false, reason: 'DISABLED' });
    assert.equal(createCalls, 0);

    ENV.SMTP_ENABLED = 'true';
    ENV.SMTP_PASS = '';
    const missingCredsRes = await EmailNotificationService.sendEmail({
      recipientEmail: 'sales@example.test',
      recipientName: 'Sales',
      recipientIsActive: true,
      type: 'PROJECT_PLAN_APPROVED',
      title: 'Project Plan Approved',
      message: 'Approved',
    });
    assert.deepEqual(missingCredsRes, { sent: false, reason: 'MISSING_CONFIG' });
    assert.equal(createCalls, 0);

    // Enable complete SMTP configuration.
    ENV.SMTP_PASS = 'secret-pass';

    // Mock Supabase users + notifications tables.
    (TelegramDeliveryService as any).dispatchBestEffort = async () => undefined;
    (supabaseAdmin as any).from = (table: string) => {
      if (table === 'users') {
        const filters: Array<{ op: 'eq' | 'in'; field: string; value: any }> = [];
        const q: any = {
          select: () => q,
          eq: (field: string, value: any) => {
            filters.push({ op: 'eq', field, value });
            return q;
          },
          in: (field: string, value: any[]) => {
            filters.push({ op: 'in', field, value });
            return q;
          },
          maybeSingle: async () => {
            const matches = Object.values(usersFixture).filter((u) =>
              filters.every((f) => (f.op === 'eq' ? u[f.field] === f.value : f.value.includes(u[f.field])))
            );
            return { data: matches[0] || null, error: null };
          },
          then: (resolve: any, reject: any) => {
            const matches = Object.values(usersFixture).filter((u) =>
              filters.every((f) => (f.op === 'eq' ? u[f.field] === f.value : f.value.includes(u[f.field])))
            );
            return Promise.resolve({ data: matches, error: null }).then(resolve, reject);
          },
        };
        return q;
      }
      if (table === 'notifications') {
        return {
          insert: (row: any) => ({
            select: () => ({
              single: async () => ({
                data: {
                  id: 'notif-1',
                  ...row,
                  is_read: false,
                  read_at: null,
                  created_at: '2026-12-01T10:00:00Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    };

    // 2. Inactive user & invalid email skipped safely.
    assert.deepEqual(
      await EmailNotificationService.sendEmail({
        recipientUserId: 'inactive-1',
        type: 'PROJECT_PLAN_APPROVED',
        title: 'Test',
        message: 'Test',
      }),
      { sent: false, reason: 'RECIPIENT_INACTIVE' }
    );
    assert.deepEqual(
      await EmailNotificationService.sendEmail({
        recipientUserId: 'bad-email',
        type: 'PROJECT_PLAN_APPROVED',
        title: 'Test',
        message: 'Test',
      }),
      { sent: false, reason: 'INVALID_RECIPIENT' }
    );
    assert.equal(sentMails.length, 0);

    // 3. Direct project URL resolution & HTML escaping.
    assert.equal(
      buildProjectEmailUrl('proj-1', '/approvals'),
      'https://workflowhub.example.test/projects/proj-1',
      'Non-project actionUrl still links directly to the project'
    );
    assert.equal(
      buildProjectEmailUrl('proj-1', '/projects/proj-1#output-documents'),
      'https://workflowhub.example.test/projects/proj-1#output-documents'
    );
    const builtPreview = buildWorkflowEmailMessage({
      recipientEmail: 'sales@example.test',
      recipientName: 'Sales <Owner>',
      language: 'id',
      type: 'PROJECT_PLAN_REJECTED',
      title: 'Rencana Proyek Ditolak',
      message: 'Mohon revisi jadwal.',
      projectId: 'proj-1',
      projectName: 'Core <Network> & Cloud',
      note: 'Durasi milestone SA terlalu pendek <script>',
    });
    assert(!String(builtPreview.html).includes('<script>'));
    assert(String(builtPreview.html).includes('Core &lt;Network&gt; &amp; Cloud'));
    assert(String(builtPreview.text).includes('https://workflowhub.example.test/projects/proj-1'));

    // 4a. Project Plan Approved + PIC Assigned
    await EmailNotificationService.dispatchProjectPlanReviewEmails({
      projectId: 'proj-1',
      projectName: 'Smart Campus',
      salesId: 'sales-1',
      picId: 'pic-1',
      previousPicId: null,
      decision: 'APPROVED',
      note: 'Jadwal sudah sesuai SLA.',
    });
    assert.equal(sentMails.length, 2, 'Plan approval notifies Sales and newly assigned PIC SA');
    const salesPlanMail = sentMails.find((m) => m.envelope.to[0] === 'sales@example.test');
    const picAssignedMail = sentMails.find((m) => m.envelope.to[0] === 'pic@example.test');
    assert(salesPlanMail.mime.includes('Smart Campus'));
    assert(String(salesPlanMail.mail.html).includes('Architect One'));
    assert(String(picAssignedMail.mail.subject).includes('PIC Assignment'));

    // 4b. Output Document Submit & Revision Request with feedback
    sentMails.length = 0;
    await EmailNotificationService.dispatchOutputDocumentSubmittedEmails({
      projectId: 'proj-1',
      projectName: 'Smart Campus',
      documentNames: ['KAK / RFP', 'Proposal Teknis'],
      actorUserId: 'pic-1',
      actorName: 'Architect One',
      note: 'Siap direview hari ini.',
    });
    assert.equal(sentMails.length, 1);
    assert.deepEqual(sentMails[0].envelope.to, ['headsa@example.test']);
    assert(String(sentMails[0].mail.html).includes('KAK / RFP, Proposal Teknis'));
    assert(String(sentMails[0].mail.html).includes('Siap direview hari ini.'));

    sentMails.length = 0;
    await EmailNotificationService.dispatchOutputDocumentReviewedEmails({
      projectId: 'proj-1',
      projectName: 'Smart Campus',
      picId: 'pic-1',
      salesId: 'sales-1',
      decision: 'REVISE',
      documentNames: ['Proposal Teknis'],
      actorUserId: 'head-1',
      actorName: 'Head SA One',
      feedback: 'Tambahkan diagram topologi jaringan.',
    });
    assert.equal(sentMails.length, 1, 'Revision request notifies PIC SA only');
    assert.deepEqual(sentMails[0].envelope.to, ['pic@example.test']);
    assert(String(sentMails[0].mail.html).includes('Tambahkan diagram topologi jaringan.'));
    assert(String(sentMails[0].mail.html).includes('#output-documents'));

    // 4c. Final Outcome WON & LOST
    sentMails.length = 0;
    await EmailNotificationService.dispatchProjectOutcomeEmails({
      projectId: 'proj-1',
      projectName: 'Smart Campus',
      picId: 'pic-1',
      salesId: 'sales-1',
      actorUserId: 'sales-1',
      actorName: 'Sales Owner',
      outcome: 'LOST',
      lossReason: 'Harga penawaran kompetitor lebih rendah.',
    });
    assert.equal(sentMails.length, 2, 'Outcome notifies active PIC and Head SA, excluding Sales actor');
    assert(sentMails.every((m) => String(m.mail.html).includes('Harga penawaran kompetitor lebih rendah.')));

    // 4d. NotificationService.createNotification end-to-end integration (Meetings)
    sentMails.length = 0;
    await NotificationService.createNotification({
      userId: 'head-1',
      type: 'MEETING_REQUESTED',
      title: 'Project Meeting Requested',
      message: "Meeting request 'Kickoff' for project 'Smart Campus' is waiting for review.",
      projectId: 'proj-1',
      projectName: 'Smart Campus',
      meetingTitle: 'Kickoff',
      actionUrl: '/projects/proj-1#project-meetings',
      note: 'Mohon konfirmasi ketersediaan slot.',
    });
    // Wait a microtask tick for fire-and-forget dispatch.
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(sentMails.length, 1);
    assert.deepEqual(sentMails[0].envelope.to, ['headsa@example.test']);
    assert(String(sentMails[0].mail.subject).includes('Pengajuan Rapat Proyek'));
    assert(String(sentMails[0].mail.html).includes('#project-meetings'));

    // 5. SMTP failure must never throw or block caller.
    resetEmailNotificationTransporter();
    (nodemailer as any).createTransport = () => ({
      sendMail: async () => {
        throw new Error('ECONNREFUSED smtp.example.invalid:587');
      },
    });
    const failedResult = await EmailNotificationService.dispatchBestEffort({
      recipientUserId: 'head-1',
      type: 'MEETING_APPROVED',
      title: 'Meeting Approved',
      message: 'Approved',
      projectId: 'proj-1',
      projectName: 'Smart Campus',
    });
    assert.deepEqual(failedResult, { sent: false, reason: 'SEND_ERROR' });

    console.log('EmailNotificationService SMTP MIME composition, templates, triggers, and fail-safe handling: passed');
  } finally {
    resetEmailNotificationTransporter();
    nodemailer.createTransport = originalCreateTransport;
    (supabaseAdmin as any).from = originalFrom;
    (TelegramDeliveryService as any).dispatchBestEffort = originalTelegram;
    console.warn = originalWarn;
    console.error = originalError;
    Object.assign(ENV, originalEnv);
    streamTransport.close();
  }
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
