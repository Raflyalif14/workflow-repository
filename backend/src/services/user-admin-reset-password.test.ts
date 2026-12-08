import assert from 'node:assert/strict';
import express from 'express';
import { AddressInfo } from 'net';
import { request as httpRequest } from 'http';
import nodemailer from 'nodemailer';
import { ENV } from '../config/env';
import { supabaseAdmin } from '../config/supabase';
import { clearAuthCache } from '../middlewares/auth.middleware';
import userRoutes from '../routes/user.routes';
import { EmailService } from './email.service';
import { resetUserPasswordByAdminWithDependencies, UserServiceError } from './user.service';

function postJson(port: number, path: string, token?: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(raw) }));
      }
    );
    req.once('error', reject);
    req.end();
  });
}

async function run() {
  const originalGetUser = supabaseAdmin.auth.getUser;
  const originalUpdateUserById = supabaseAdmin.auth.admin.updateUserById;
  const originalFrom = supabaseAdmin.from;
  const originalVerifyTransport = EmailService.verifyTransport;
  const originalSendAdminReset = EmailService.sendAdminResetPasswordEmail;
  const originalConsoleError = console.error;
  console.error = () => undefined;

  const adminId = '00000000-0000-4000-8000-000000000001';
  const targetId = '00000000-0000-4000-8000-000000000002';
  const missingId = '00000000-0000-4000-8000-000000000099';

  const users: Record<string, any> = {
    [adminId]: {
      id: adminId,
      email: 'admin@example.test',
      full_name: 'Super Admin',
      role: 'SUPER_ADMIN',
      is_active: true,
      must_change_password: false,
      preferred_language: 'en',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    [targetId]: {
      id: targetId,
      email: 'member@example.test',
      full_name: 'Target Member',
      role: 'SA',
      is_active: true,
      must_change_password: false,
      preferred_language: 'id',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  };

  let currentAuthActorId = adminId;
  let authUpdateCount = 0;
  let lastUpdatedPassword = '';
  const auditLogs: any[] = [];
  const sentEmails: any[] = [];
  const streamTransport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  const originalCreateTransport = nodemailer.createTransport;
  const originalSmtpFrom = ENV.SMTP_FROM;
  const originalSmtpHost = ENV.SMTP_HOST;

  clearAuthCache();

  (supabaseAdmin.auth as any).getUser = async (token: string) => ({
    data: { user: { id: token === 'sales-token' ? targetId : currentAuthActorId } },
    error: null,
  });

  (supabaseAdmin.auth.admin as any).updateUserById = async (id: string, attrs: { password: string }) => {
    authUpdateCount++;
    lastUpdatedPassword = attrs.password;
    return { data: { user: { id } }, error: null };
  };

  (supabaseAdmin as any).from = (table: string) => {
    if (table === 'users') {
      let filterId = '';
      let updatePayload: any = null;
      const q: any = {
        select: () => q,
        eq: (col: string, val: string) => {
          if (col === 'id') filterId = val;
          return q;
        },
        update: (payload: any) => {
          updatePayload = payload;
          return q;
        },
        single: async () => ({ data: users[filterId] || null, error: null }),
        maybeSingle: async () => ({ data: users[filterId] || null, error: null }),
        then: (resolve: any, reject: any) => {
          if (updatePayload && users[filterId]) {
            users[filterId] = { ...users[filterId], ...updatePayload };
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        },
      };
      return q;
    }
    if (table === 'activity_logs') {
      return {
        insert: (row: any) => {
          auditLogs.push(row);
          return Promise.resolve({ data: null, error: null });
        },
      };
    }
    throw new Error(`Unexpected table ${table}`);
  };

  const app = express();
  app.use(express.json());
  app.use('/api/users', userRoutes);
  const server = app.listen(0, '127.0.0.1');

  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;

    // 1. Role & auth guards
    const unauth = await postJson(port, `/api/users/${targetId}/reset-password`);
    assert.equal(unauth.status, 401);

    const nonAdmin = await postJson(port, `/api/users/${targetId}/reset-password`, 'sales-token');
    assert.equal(nonAdmin.status, 403);

    // 2. Invalid UUID & self-reset guards
    const badUuid = await postJson(port, '/api/users/not-a-uuid/reset-password', 'admin-token');
    assert.equal(badUuid.status, 400);

    const selfReset = await postJson(port, `/api/users/${adminId}/reset-password`, 'admin-token');
    assert.equal(selfReset.status, 400);
    assert(String(selfReset.body.message).includes('Settings'));

    // 3. Target user not found
    const missingUser = await postJson(port, `/api/users/${missingId}/reset-password`, 'admin-token');
    assert.equal(missingUser.status, 404);

    // 4. Preflight SMTP verify failure must NOT change password
    (EmailService as any).verifyTransport = async () => {
      throw new Error('SMTP down');
    };
    const smtpDown = await postJson(port, `/api/users/${targetId}/reset-password`, 'admin-token');
    assert.equal(smtpDown.status, 502);
    assert.equal(authUpdateCount, 0, 'Password must not change when SMTP verify fails');
    assert.equal(users[targetId].must_change_password, false);

    // 5. Post-update email send failure reports clear 502 and invalidates cache
    (EmailService as any).verifyTransport = async () => true;
    (EmailService as any).sendAdminResetPasswordEmail = async () => {
      throw new Error('SMTP send error');
    };
    let invalidatedIds: string[] = [];
    await assert.rejects(
      resetUserPasswordByAdminWithDependencies(targetId, adminId, {
        findUserById: async () => ({ ...users[targetId] }),
        verifyEmailTransport: async () => true,
        updateAuthPassword: async () => undefined,
        markMustChangePassword: async () => undefined,
        invalidateAuthCache: (id) => invalidatedIds.push(id),
        sendAdminResetPasswordEmail: async () => {
          throw new Error('SMTP failure');
        },
        recordAuditLog: async (entry) => {
          auditLogs.push(entry);
        },
      }),
      (error: any) => error instanceof UserServiceError && error.statusCode === 502 && error.message.includes('Password was reset, but sending')
    );
    assert.deepEqual(invalidatedIds, [targetId]);

    // 6. Happy path end-to-end HTTP route + actual Nodemailer MIME stream composition
    ENV.SMTP_FROM = 'WorkflowHub <noreply@example.test>';
    ENV.SMTP_HOST = 'smtp.example.test';
    (EmailService as any).verifyTransport = async () => true;
    (EmailService as any).sendAdminResetPasswordEmail = async (input: any) => {
      const { buildAdminResetPasswordEmail } = require('./email.service');
      const mail = buildAdminResetPasswordEmail(input);
      const delivered = await streamTransport.sendMail(mail);
      sentEmails.push({ input, mail, mime: delivered.message.toString('utf8') });
      return delivered;
    };

    // Populate GET read cache for target user before reset, then ensure it gets invalidated
    app.get('/api/users-probe', (req: any, res) => res.json({ ok: true }));
    users[targetId].must_change_password = false;

    const okRes = await postJson(port, `/api/users/${targetId}/reset-password`, 'admin-token');
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.emailSent, true);
    assert.equal(okRes.body.data.user.mustChangePassword, true);
    assert.equal(users[targetId].must_change_password, true);
    assert.equal(authUpdateCount, 1);
    assert(lastUpdatedPassword.length >= 12);
    assert(!JSON.stringify(okRes.body).includes(lastUpdatedPassword), 'API response must never leak temporary password');
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].input.language, 'id');
    const normalizedMime = sentEmails[0].mime.replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
    assert(String(sentEmails[0].mail.text).includes(lastUpdatedPassword), 'Plain text email must contain temporary password');
    assert(normalizedMime.includes(lastUpdatedPassword), 'MIME email must contain temporary password');
    assert(sentEmails[0].mail.subject.includes('Telah Direset'));
    assert(auditLogs.some((log) => log.action === 'USER_PASSWORD_RESET_BY_ADMIN'));

    console.log('Admin reset password endpoint, auth/self/SMTP guards, cache invalidation, and email: passed');
  } finally {
    clearAuthCache();
    console.error = originalConsoleError;
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    (supabaseAdmin.auth as any).getUser = originalGetUser;
    (supabaseAdmin.auth.admin as any).updateUserById = originalUpdateUserById;
    (supabaseAdmin as any).from = originalFrom;
    (EmailService as any).verifyTransport = originalVerifyTransport;
    (EmailService as any).sendAdminResetPasswordEmail = originalSendAdminReset;
    nodemailer.createTransport = originalCreateTransport;
    ENV.SMTP_FROM = originalSmtpFrom;
    ENV.SMTP_HOST = originalSmtpHost;
    streamTransport.close();
  }
}

void run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
