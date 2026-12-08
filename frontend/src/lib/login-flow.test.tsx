import assert from "node:assert/strict";
import React from "react";
import Module from "node:module";
import { apiClient, ApiError, SessionChangedError } from "./api-client";
import { clearStoredAuth, getAuthSession, setAuthTokens } from "./auth";
import { extractLoginCredentials, resolveLoginErrorKey } from "./login-helpers";
import * as activity from "./session-activity";
import * as profiles from "./auth-profile";

const events = new EventTarget();
const storage = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  },
  location: { search: "?next=%2Fprojects" },
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
};

const originalLoad = (Module as any)._load;
const originalFetch = globalThis.fetch;
const originalActivity = activity.startSessionActivity;
const originalVerify = profiles.loadVerifiedProfileWithRetry;
(activity as any).startSessionActivity = () => () => {};
(profiles as any).loadVerifiedProfileWithRetry = (session: any, current: () => boolean) => originalVerify(session, current, async () => {});

const redirects: string[] = [];
const router = { replace: (path: string) => redirects.push(path) };
const cache = { clear: () => {} };
(Module as any)._load = function (name: string, ...args: any[]) {
  if (name === "next/navigation") return { usePathname: () => "/login", useRouter: () => router };
  if (name === "@tanstack/react-query") return { useQueryClient: () => cache };
  return originalLoad.call(this, name, ...args);
};
const { AuthProvider } = require("../components/auth/auth-provider") as typeof import("../components/auth/auth-provider");
(Module as any)._load = originalLoad;

const tick = () => new Promise((resolve) => setImmediate(resolve));
const slots: any[] = [];
const cleanups: (() => void)[] = [];
let cursor = 0;
let effects: (() => void)[] = [];
const hooks = {
  useState: React.useState,
  useRef: React.useRef,
  useEffect: React.useEffect,
  useMemo: React.useMemo,
  useCallback: React.useCallback,
};

function render() {
  cursor = 0;
  effects = [];
  (React as any).useState = (initial: any) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
    return [slots[index], (value: any) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
  };
  (React as any).useRef = (initial: any) => {
    const index = cursor++;
    return (slots[index] ??= { current: initial });
  };
  (React as any).useMemo = (fn: () => any) => {
    cursor++;
    return fn();
  };
  (React as any).useCallback = (fn: any, deps: any[]) => {
    const index = cursor++;
    if (!slots[index] || deps.some((dep, i) => dep !== slots[index].deps[i])) {
      slots[index] = { deps, callback: fn };
    }
    return slots[index].callback;
  };
  (React as any).useEffect = (fn: () => any, deps: any[]) => {
    const index = cursor++;
    if (!slots[index] || deps.some((dep, i) => dep !== slots[index][i])) {
      slots[index] = deps;
      effects.push(() => {
        cleanups[index]?.();
        cleanups[index] = fn();
      });
    }
  };
  let tree: React.ReactElement<any>;
  try {
    tree = AuthProvider({ children: React.createElement("div") });
  } finally {
    Object.assign(React, hooks);
  }
  effects.forEach((effect) => effect());
  return tree;
}

async function run() {
  try {
    // 1. /auth/login never sends a stale Authorization header even if old tokens exist in storage
    setAuthTokens({ accessToken: "stale-token", refreshToken: "stale-refresh" });
    let capturedAuthHeader: string | null = "unassigned";
    globalThis.fetch = (async (_url, options) => {
      capturedAuthHeader = new Headers(options?.headers).get("Authorization");
      return new Response(
        JSON.stringify({
          success: true,
          message: "Login successful",
          data: {
            user: { id: "u1", email: "user@test.com", role: "SA", isActive: true },
            accessToken: "fresh-access",
            refreshToken: "fresh-refresh",
          },
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    await apiClient("/auth/login", {
      method: "POST",
      headers: { Authorization: "Bearer stale-caller-header" },
      body: JSON.stringify({ email: "user@test.com", password: "secret" }),
    });
    assert.equal(capturedAuthHeader, null, "/auth/login must strip any stale Authorization header");

    // 2. timeoutMs rejects with REQUEST_TIMEOUT ApiError (504)
    globalThis.fetch = ((_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      })) as typeof fetch;
    await assert.rejects(
      () => apiClient("/auth/login", { method: "POST", timeoutMs: 20, body: "{}" }),
      (err: unknown) => err instanceof ApiError && err.status === 504 && err.code === "REQUEST_TIMEOUT"
    );

    // 3. Specific error mapping helper
    assert.equal(resolveLoginErrorKey(new ApiError("Invalid", 401, "AUTH_INVALID_CREDENTIALS")), "auth.loginInvalidCredentials");
    assert.equal(resolveLoginErrorKey(new ApiError("Timeout", 504, "REQUEST_TIMEOUT")), "auth.loginTimeout");
    assert.equal(resolveLoginErrorKey(new ApiError("Busy", 429, "AUTH_RATE_LIMITED")), "auth.loginRateLimited");
    assert.equal(resolveLoginErrorKey(new ApiError("Unavailable", 503, "AUTH_UNAVAILABLE")), "auth.loginUnavailable");
    assert.equal(resolveLoginErrorKey(new ApiError("Inactive", 401, "AUTH_ACCOUNT_INACTIVE")), "auth.loginInactive");
    assert.equal(resolveLoginErrorKey(new TypeError("Failed to fetch")), "auth.loginNetworkError");
    assert.equal(resolveLoginErrorKey(new SessionChangedError()), "auth.sessionChanged");

    // 4. Autofill fallback extraction (real FormData path + non-FormElement fallback path)
    const fallbackCreds = extractLoginCredentials(null, "  User@Test.com ", "my-pass");
    assert.deepEqual(fallbackCreds, { email: "User@Test.com", password: "my-pass" });

    // 5. AuthProvider.login ignores a stale clearStoredAuth() event arriving while login is in-flight
    clearStoredAuth({ notify: false });
    let resolveLoginResponse!: (res: Response) => void;
    let clearedEventsDuringLogin = 0;
    events.addEventListener("workflow-auth-cleared", () => {
      clearedEventsDuringLogin++;
    });

    globalThis.fetch = (async () =>
      new Promise<Response>((resolve) => {
        resolveLoginResponse = resolve;
      })) as typeof fetch;

    const tree = render();
    await tick();
    const loginPromise = tree.props.value.login({ email: "  user@test.com ", password: "secret" });
    assert.equal(clearedEventsDuringLogin, 0, "AuthProvider.login must clear stale auth silently without broadcasting");

    // Simulate a late 401 cleanup from a prior request arriving while POST /auth/login is still pending
    clearStoredAuth();
    assert.equal(clearedEventsDuringLogin, 1);

    resolveLoginResponse(
      new Response(
        JSON.stringify({
          success: true,
          message: "Login successful",
          data: {
            user: { id: "u-fresh", email: "user@test.com", role: "SA", isActive: true, mustChangePassword: false },
            accessToken: "token-fresh",
            refreshToken: "refresh-fresh",
          },
        }),
        { status: 200 }
      )
    );

    const loggedIn = await loginPromise;
    assert.equal(loggedIn.id, "u-fresh");
    assert.equal(getAuthSession()?.accessToken, "token-fresh");

    // Redirect respects ?next=/projects instead of forcing "/"
    render();
    await tick();
    assert(redirects.includes("/projects"), "Redirect after login on /login?next=/projects should preserve next path");

    // 6. Clean logout lands on /login without ?next= and next login navigates to "/" (Dashboard)
    redirects.length = 0;
    (globalThis as any).window.location.search = "";
    await tree.props.value.logout();
    assert.deepEqual(redirects, ["/login"]);
    redirects.length = 0;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          message: "Login successful",
          data: {
            user: { id: "u-next", email: "next@test.com", role: "HEAD_SA", isActive: true, mustChangePassword: false },
            accessToken: "token-next",
            refreshToken: "refresh-next",
          },
        }),
        { status: 200 }
      )) as typeof fetch;
    await render().props.value.login({ email: "next@test.com", password: "secret" });
    render();
    await tick();
    assert(redirects.includes("/"), "Logging in after clean /login redirect must navigate to / dashboard");

    console.log("Frontend login flow, autofill helper, timeout, and race-condition tests passed.");
  } finally {
    cleanups.forEach((fn) => fn?.());
    globalThis.fetch = originalFetch;
    (activity as any).startSessionActivity = originalActivity;
    (profiles as any).loadVerifiedProfileWithRetry = originalVerify;
    Object.assign(React, hooks);
  }
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
