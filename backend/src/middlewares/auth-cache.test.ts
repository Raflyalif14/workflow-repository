import assert from 'node:assert/strict';
import express from 'express';
import { AddressInfo } from 'net';
import { request as httpRequest } from 'http';
import { supabaseAdmin } from '../config/supabase';
import {
  authenticateUser,
  clearAuthCache,
  invalidateAuthCacheByToken,
  invalidateAuthCacheByUserId,
} from './auth.middleware';

const activeProfile = {
  id: 'user-cache-1',
  email: 'cache@example.test',
  full_name: 'Cached User',
  role: 'SA',
  is_active: true,
  must_change_password: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-02-01T00:00:00Z',
  preferred_language: 'en',
};

function callRoute(
  port: number,
  method: 'GET' | 'POST',
  path: string,
  token: string,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: { Authorization: `Bearer ${token}` },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(raw) }));
      },
    );
    req.once('error', reject);
    req.end();
  });
}

async function run() {
  const originalGetUser = supabaseAdmin.auth.getUser;
  const originalFrom = supabaseAdmin.from;
  const originalNow = Date.now;
  let authVerifyCalls = 0;
  let profileReads = 0;
  let now = 1_000_000;

  Date.now = () => now;
  clearAuthCache();

  (supabaseAdmin.auth as any).getUser = async () => {
    authVerifyCalls++;
    return { data: { user: { id: activeProfile.id } }, error: null };
  };
  (supabaseAdmin as any).from = (table: string) => {
    assert.equal(table, 'users');
    const query = {
      select: () => query,
      eq: () => query,
      single: async () => {
        profileReads++;
        return { data: { ...activeProfile }, error: null };
      },
    };
    return query;
  };

  const app = express();
  app.get('/api/projects', authenticateUser, (req: any, res) => {
    res.json({ success: true, userId: req.user.userId });
  });
  app.post('/api/projects', authenticateUser, (req: any, res) => {
    res.json({ success: true, userId: req.user.userId });
  });

  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;

    // 1. First GET populates cache; second GET within 30s hits cache.
    const firstGet = await callRoute(port, 'GET', '/api/projects', 'token-a');
    assert.equal(firstGet.status, 200);
    assert.equal(authVerifyCalls, 1);
    assert.equal(profileReads, 1);

    now += 15_000;
    const secondGet = await callRoute(port, 'GET', '/api/projects', 'token-a');
    assert.equal(secondGet.status, 200);
    assert.equal(secondGet.body.userId, activeProfile.id);
    assert.equal(authVerifyCalls, 1, 'Repeated GET within 30s uses cached auth');
    assert.equal(profileReads, 1, 'Repeated GET within 30s uses cached profile');

    // 2. Non-GET mutations always bypass cache and verify token directly.
    const mutation = await callRoute(port, 'POST', '/api/projects', 'token-a');
    assert.equal(mutation.status, 200);
    assert.equal(authVerifyCalls, 2, 'POST mutation always calls auth.getUser');
    assert.equal(profileReads, 2, 'POST mutation always queries profile');

    // 3. Invalidate by token forces fresh verification on next GET.
    invalidateAuthCacheByToken('token-a');
    const afterTokenInvalidation = await callRoute(port, 'GET', '/api/projects', 'token-a');
    assert.equal(afterTokenInvalidation.status, 200);
    assert.equal(authVerifyCalls, 3);
    assert.equal(profileReads, 3);

    // 4. Invalidate by userId forces fresh verification on next GET.
    invalidateAuthCacheByUserId(activeProfile.id);
    const afterUserInvalidation = await callRoute(port, 'GET', '/api/projects', 'token-a');
    assert.equal(afterUserInvalidation.status, 200);
    assert.equal(authVerifyCalls, 4);
    assert.equal(profileReads, 4);

    // 5. Expiry after 30s triggers re-verification.
    now += 31_000;
    const afterExpiry = await callRoute(port, 'GET', '/api/projects', 'token-a');
    assert.equal(afterExpiry.status, 200);
    assert.equal(authVerifyCalls, 5);
    assert.equal(profileReads, 5);

    console.log('Auth GET read cache hit, mutation bypass, invalidation, and 30s TTL expiry: passed');
  } finally {
    clearAuthCache();
    Date.now = originalNow;
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    (supabaseAdmin.auth as any).getUser = originalGetUser;
    supabaseAdmin.from = originalFrom;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
