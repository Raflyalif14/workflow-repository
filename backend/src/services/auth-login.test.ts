import assert from 'node:assert/strict';
import { loginSchema } from '../validators/auth.validator';
import { loginWithDependencies, AuthService } from './auth.service';
import { AuthRequestError } from '../utils/auth-error';
import { AuthController } from '../controllers/auth.controller';

async function run() {
  // 1. loginSchema trims whitespace and lowercases email from autofill/copy-paste
  const parsed = loginSchema.parse({ email: '  User.Name@Test.COM  ', password: 'secret-password' });
  assert.deepEqual(parsed, { email: 'user.name@test.com', password: 'secret-password' });

  // 2. Invalid credentials produce 401 AUTH_INVALID_CREDENTIALS
  await assert.rejects(
    () =>
      loginWithDependencies(
        { email: 'user@test.com', password: 'wrong' },
        {
          signInWithPassword: async () => ({
            session: null,
            user: null,
            error: { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' },
          }),
          getPublicUserById: async () => ({ row: null, error: null }),
        }
      ),
    (err: unknown) => err instanceof AuthRequestError && err.statusCode === 401 && err.code === 'AUTH_INVALID_CREDENTIALS'
  );

  // 3. Transient Supabase Auth failures (cold start / fetch / 5xx) map to 503 AUTH_UNAVAILABLE
  for (const errorCase of [
    { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' },
    { status: 504, message: 'Gateway Timeout' },
  ]) {
    await assert.rejects(
      () =>
        loginWithDependencies(
          { email: 'user@test.com', password: 'correct-password' },
          {
            signInWithPassword: async () => ({ session: null, user: null, error: errorCase }),
            getPublicUserById: async () => ({ row: null, error: null }),
          }
        ),
      (err: unknown) => err instanceof AuthRequestError && err.statusCode === 503 && err.code === 'AUTH_UNAVAILABLE'
    );
  }

  // 4. Network throw inside signInWithPassword maps to 503 AUTH_UNAVAILABLE
  await assert.rejects(
    () =>
      loginWithDependencies(
        { email: 'user@test.com', password: 'correct-password' },
        {
          signInWithPassword: async () => {
            throw new TypeError('fetch failed');
          },
          getPublicUserById: async () => ({ row: null, error: null }),
        }
      ),
    (err: unknown) => err instanceof AuthRequestError && err.statusCode === 503 && err.code === 'AUTH_UNAVAILABLE'
  );

  // 5. Rate limit maps to 429 AUTH_RATE_LIMITED
  await assert.rejects(
    () =>
      loginWithDependencies(
        { email: 'user@test.com', password: 'correct-password' },
        {
          signInWithPassword: async () => ({ session: null, user: null, error: { status: 429, message: 'Too many requests' } }),
          getPublicUserById: async () => ({ row: null, error: null }),
        }
      ),
    (err: unknown) => err instanceof AuthRequestError && err.statusCode === 429 && err.code === 'AUTH_RATE_LIMITED'
  );

  // 6. Inactive user profile produces 401 AUTH_ACCOUNT_INACTIVE
  await assert.rejects(
    () =>
      loginWithDependencies(
        { email: 'user@test.com', password: 'correct-password' },
        {
          signInWithPassword: async () => ({
            session: { access_token: 'access-1', refresh_token: 'refresh-1' },
            user: { id: 'user-1' },
            error: null,
          }),
          getPublicUserById: async () => ({
            row: { id: 'user-1', email: 'user@test.com', full_name: 'User', role: 'SA', is_active: false },
            error: null,
          }),
        }
      ),
    (err: unknown) => err instanceof AuthRequestError && err.statusCode === 401 && err.code === 'AUTH_ACCOUNT_INACTIVE'
  );

  // 7. Transient DB error reading profile produces 503 AUTH_UNAVAILABLE
  await assert.rejects(
    () =>
      loginWithDependencies(
        { email: 'user@test.com', password: 'correct-password' },
        {
          signInWithPassword: async () => ({
            session: { access_token: 'access-1', refresh_token: 'refresh-1' },
            user: { id: 'user-1' },
            error: null,
          }),
          getPublicUserById: async () => ({ row: null, error: { code: '08006', message: 'connection failure' } }),
        }
      ),
    (err: unknown) => err instanceof AuthRequestError && err.statusCode === 503 && err.code === 'AUTH_UNAVAILABLE'
  );

  // 8. Controller forwards AuthRequestError status and error code cleanly
  const originalLogin = AuthService.login;
  try {
    (AuthService as any).login = async () => {
      throw new AuthRequestError(503, 'AUTH_UNAVAILABLE', 'Authentication is temporarily unavailable. Please try again.');
    };
    let capturedStatus = 0;
    let capturedPayload: any = null;
    const res = {
      status(code: number) {
        capturedStatus = code;
        return this;
      },
      json(body: unknown) {
        capturedPayload = body;
        return this;
      },
    } as any;
    await AuthController.login({ body: { email: 'user@test.com', password: 'x' } } as any, res);
    assert.equal(capturedStatus, 503);
    assert.equal(capturedPayload?.errors?.code, 'AUTH_UNAVAILABLE');
  } finally {
    (AuthService as any).login = originalLogin;
  }

  console.log('Backend login validation and error classification tests passed.');
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
