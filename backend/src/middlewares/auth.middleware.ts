import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { UserRole } from '../validators/auth.validator';
import { supabaseAdmin } from '../config/supabase';
import { sendError } from '../utils/response.util';
import { getRequestTiming, timeOperation } from '../utils/request-timing';
import { AuthRequestError, authUnavailable, isInvalidProviderSession } from '../utils/auth-error';

export interface AuthenticatedRequest extends Request {
  user?: {
    id?: string;
    userId: string;
    email: string;
    role: UserRole;
    fullName: string;
    isActive: boolean;
    must_change_password: boolean;
    mustChangePassword: boolean;
  };
}

export type VerifiedProfileRow = {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean | null;
  created_at: string;
  updated_at: string;
  preferred_language: string | null;
};

const verifiedProfiles = new WeakMap<Request, VerifiedProfileRow>();
export const getVerifiedProfile = (req: Request): VerifiedProfileRow | undefined => verifiedProfiles.get(req);

const AUTH_READ_CACHE_TTL_MS = 30_000;
const AUTH_READ_CACHE_MAX_ENTRIES = 500;

type CachedAuthEntry = {
  profile: VerifiedProfileRow;
  expiresAt: number;
};

const authReadCache = new Map<string, CachedAuthEntry>();

const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

const isCacheableAuthReadRequest = (req: Request): boolean => {
  if (req.method !== 'GET') return false;
  const pathOnly = (req.originalUrl || req.url || '').split('?')[0];
  return pathOnly !== '/api/auth/me' && pathOnly !== '/me';
};

const pruneAuthReadCache = (now: number): void => {
  for (const [key, entry] of authReadCache.entries()) {
    if (entry.expiresAt <= now) {
      authReadCache.delete(key);
    }
  }
  while (authReadCache.size > AUTH_READ_CACHE_MAX_ENTRIES) {
    const oldestKey = authReadCache.keys().next().value;
    if (!oldestKey) break;
    authReadCache.delete(oldestKey);
  }
};

export const invalidateAuthCacheByToken = (token: string): void => {
  const trimmed = token.trim();
  if (!trimmed) return;
  authReadCache.delete(hashToken(trimmed));
};

export const invalidateAuthCacheByUserId = (userId: string): void => {
  if (!userId) return;
  for (const [key, entry] of authReadCache.entries()) {
    if (entry.profile.id === userId) {
      authReadCache.delete(key);
    }
  }
};

export const clearAuthCache = (): void => {
  authReadCache.clear();
};

const attachAuthenticatedProfile = (req: AuthenticatedRequest, profile: VerifiedProfileRow): void => {
  verifiedProfiles.set(req, profile);
  req.user = {
    id: profile.id,
    userId: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    role: profile.role,
    isActive: profile.is_active,
    must_change_password: profile.must_change_password ?? false,
    mustChangePassword: profile.must_change_password ?? false,
  };
};

const passwordChangeExemptPaths = [
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/change-initial-password',
  '/api/auth/me',
];

const isPasswordChangeExempt = (req: Request) => passwordChangeExemptPaths.includes(req.originalUrl.split('?')[0]);

export const requirePasswordChanged = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  if (req.user?.must_change_password && !isPasswordChangeExempt(req)) {
    sendError(res, 'You must change your initial password before accessing this resource.', null, 403);
    return;
  }

  next();
};

export const authenticateUser = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) { sendError(res, 'Access denied. Missing or malformed Authorization header', { code: 'AUTH_REQUIRED' }, 401); return; }

    const cacheableRead = isCacheableAuthReadRequest(req);
    const cacheKey = cacheableRead ? hashToken(token) : '';
    const now = Date.now();
    if (cacheableRead) {
      const cached = authReadCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        attachAuthenticatedProfile(req, cached.profile);
        requirePasswordChanged(req, res, next);
        return;
      }
      if (cached) {
        authReadCache.delete(cacheKey);
      }
    }

    const trace = getRequestTiming(req);
    const { data, error } = await timeOperation(trace, 'auth.verify', () => supabaseAdmin.auth.getUser(token));
    if (error) {
      if (isInvalidProviderSession(error)) { sendError(res, 'Invalid or expired access token', { code: 'AUTH_TOKEN_INVALID' }, 401); return; }
      throw authUnavailable();
    }
    if (!data.user) { sendError(res, 'Invalid or expired access token', { code: 'AUTH_TOKEN_INVALID' }, 401); return; }
    const { data: profile, error: profileError } = await timeOperation(trace, 'auth.profile', () => supabaseAdmin.from('users').select('id, email, full_name, role, is_active, must_change_password, created_at, updated_at, preferred_language').eq('id', data.user.id).single());
    if (profileError && profileError.code !== 'PGRST116') throw authUnavailable();
    if (!profile || !profile.is_active) { sendError(res, profile ? 'User account is inactive' : 'User profile not found', { code: 'AUTH_ACCOUNT_INACTIVE' }, 401); return; }
    const verifiedProfile = profile as VerifiedProfileRow;
    if (cacheableRead && !verifiedProfile.must_change_password) {
      authReadCache.set(cacheKey, {
        profile: verifiedProfile,
        expiresAt: Date.now() + AUTH_READ_CACHE_TTL_MS,
      });
      pruneAuthReadCache(Date.now());
    }
    attachAuthenticatedProfile(req, verifiedProfile);
    requirePasswordChanged(req, res, next);
  } catch (error) {
    next(error instanceof AuthRequestError ? error : authUnavailable());
  }
};

export const authenticateJwt = authenticateUser;
export const requireRoles = (allowedRoles: string[]) => (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  if (!req.user) { sendError(res, 'Unauthorized: User authentication required', null, 401); return; }
  if (!allowedRoles.includes(req.user.role)) { sendError(res, `Forbidden: Role '${req.user.role}' does not have access to this resource`, { allowedRoles }, 403); return; }
  next();
};
