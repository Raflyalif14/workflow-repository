import { Request, Response } from 'express';
import { AuthService } from '../services/auth.service';
import { sendSuccess, sendError } from '../utils/response.util';
import { AuthenticatedRequest, getVerifiedProfile } from '../middlewares/auth.middleware';
import { resetLoginRateLimit } from '../middlewares/auth-rate-limit.middleware';
import { AuthRequestError } from '../utils/auth-error';

export class AuthController {
  static async register(req: Request, res: Response): Promise<void> {
    try { sendSuccess(res, 'Registration successful', await AuthService.register(req.body), 201); }
    catch (error: any) {
      const invalidDomain = error.message?.includes('internal company domain');
      sendError(res, invalidDomain ? 'Registration requires an internal company domain.' : 'Registration failed', null, invalidDomain ? 422 : 400);
    }
  }

  static async login(req: Request, res: Response): Promise<void> {
    try {
      const result = await AuthService.login(req.body);

      resetLoginRateLimit(req);

      sendSuccess(res, 'Login successful', result);
    } catch (error: any) {
      if (error instanceof AuthRequestError) {
        sendError(res, error.message, { code: error.code }, error.statusCode);
        return;
      }
      sendError(res, error.message || 'Authentication failed', null, 401);
    }
  }

  static async forgotPassword(req: Request, res: Response): Promise<void> {
    try { sendSuccess(res, 'Password reset request processed', await AuthService.forgotPassword(req.body)); }
    catch { sendSuccess(res, 'Password reset request processed', { message: 'If an account exists, password reset instructions have been sent.' }); }
  }

  static async resetPassword(req: Request, res: Response): Promise<void> {
    try { sendSuccess(res, 'Password reset successful', await AuthService.resetPassword(req.body)); }
    catch (error: any) {
      const message = error.message || 'Invalid or expired password reset token.';
      const status = message.includes('Invalid or expired') ? 400 : 400;
      sendError(res, message, null, status);
    }
  }

  static async changeInitialPassword(req: AuthenticatedRequest, res: Response): Promise<void> {
    try { sendSuccess(res, 'Password changed successfully', await AuthService.changeInitialPassword(req.user!.userId, req.body)); }
    catch (error: any) {
      const message = error.message || 'Failed to change initial password';
      const status = message.includes('already been changed') ? 400 : message.includes('not found') ? 404 : 400;
      sendError(res, message, null, status);
    }
  }

  static async changePassword(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      sendSuccess(res, 'Password changed successfully', await AuthService.changePassword(req.user!.userId, req.body));
    } catch (error: any) {
      const message = error.message || 'Failed to change password';
      const status = message.includes('incorrect') ? 401 : message.includes('different') || message.includes('characters') ? 422 : 400;
      sendError(res, message, null, status);
    }
  }

  static async logout(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      await AuthService.logout(req.headers.authorization?.slice('Bearer '.length) || '');
      sendSuccess(res, 'Logged out successfully', null);
    } catch (error: any) { sendError(res, error.message || 'Logout failed', null, 400); }
  }

  static async getMe(req: AuthenticatedRequest, res: Response): Promise<void> {
    const profile = getVerifiedProfile(req);
    if (!profile) { sendError(res, 'User profile not found', null, 401); return; }
    sendSuccess(res, 'Profile retrieved successfully', AuthService.profileFromVerifiedRow(profile));
  }

  static async getLanguagePreference(req: AuthenticatedRequest, res: Response): Promise<void> {
    try { sendSuccess(res, 'Language preference retrieved successfully', await AuthService.getLanguagePreference(req.user!.userId)); }
    catch { sendError(res, 'Failed to retrieve language preference', null, 500); }
  }

  static async updateLanguagePreference(req: AuthenticatedRequest, res: Response): Promise<void> {
    try { sendSuccess(res, 'Language preference updated successfully', await AuthService.updateLanguagePreference(req.user!.userId, req.body)); }
    catch { sendError(res, 'Failed to update language preference', null, 500); }
  }
}
