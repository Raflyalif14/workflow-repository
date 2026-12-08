import { ApiError, SessionChangedError } from "@/lib/api-client";
import { translate, type TranslationKey } from "@/i18n";

/**
 * Extracts email and password from the submitted form when available so browser
 * autofill values that bypassed React onChange events are still captured.
 */
export function extractLoginCredentials(
  form: HTMLFormElement | null | undefined,
  stateEmail: string,
  statePassword: string
): { email: string; password: string } {
  let rawEmail = stateEmail;
  let rawPassword = statePassword;

  if (form && typeof FormData !== "undefined" && typeof HTMLFormElement !== "undefined" && form instanceof HTMLFormElement) {
    const formData = new FormData(form);
    const formEmail = formData.get("email");
    const formPassword = formData.get("password");
    if (typeof formEmail === "string" && formEmail.trim()) {
      rawEmail = formEmail;
    }
    if (typeof formPassword === "string" && formPassword.length > 0) {
      rawPassword = formPassword;
    }
  }

  return {
    email: rawEmail.trim(),
    password: rawPassword,
  };
}

/**
 * Maps authentication errors to a specific, localized translation key instead of
 * collapsing transient outages, rate limits, and network issues into a generic failure.
 */
export function resolveLoginErrorKey(err: unknown): TranslationKey {
  if (err instanceof SessionChangedError) {
    return "auth.sessionChanged";
  }

  if (err instanceof ApiError) {
    if (err.code === "REQUEST_TIMEOUT" || err.status === 408 || err.status === 504) {
      return "auth.loginTimeout";
    }
    if (err.code === "AUTH_RATE_LIMITED" || err.status === 429) {
      return "auth.loginRateLimited";
    }
    if (err.code === "AUTH_ACCOUNT_INACTIVE") {
      return "auth.loginInactive";
    }
    if (err.code === "AUTH_UNAVAILABLE" || err.status >= 500) {
      return "auth.loginUnavailable";
    }
    if (err.code === "AUTH_INVALID_CREDENTIALS" || err.status === 401 || err.status === 422) {
      return "auth.loginInvalidCredentials";
    }
    return "auth.loginError";
  }

  if (err instanceof TypeError) {
    return "auth.loginNetworkError";
  }

  if (err instanceof Error) {
    if (err.message === translate("auth.sessionChanged")) {
      return "auth.sessionChanged";
    }
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return "auth.loginTimeout";
    }
  }

  return "auth.loginError";
}
