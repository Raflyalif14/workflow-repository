import { ENV } from '../config/env';
import { TelegramDeliveryService } from './telegram-delivery.service';
import { TelegramWebhookService } from './telegram-webhook.service';

const POLL_TIMEOUT_SECONDS = 20;
const RETRY_DELAY_MS = 3_000;
const CONFLICT_DELAY_MS = 5_000;

type TelegramUpdate = {
  update_id: number;
  message?: {
    text?: string;
    chat?: { id?: number | string };
    from?: { username?: string };
  };
};

type TelegramApiResponse<T> = {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
};

const isLocalUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return ['localhost', '127.0.0.1'].includes(parsed.hostname);
  } catch {
    return false;
  }
};

export function resolveTelegramMode(
  configuredMode = ENV.TELEGRAM_MODE,
  nodeEnv = ENV.NODE_ENV,
  appBaseUrl = ENV.APP_BASE_URL
): 'polling' | 'webhook' {
  const mode = (configuredMode || 'auto').trim().toLowerCase();
  if (mode === 'polling') return 'polling';
  if (mode === 'webhook') return 'webhook';
  return nodeEnv !== 'production' || isLocalUrl(appBaseUrl) ? 'polling' : 'webhook';
}

export function shouldStartTelegramPollingWorker(): boolean {
  if (ENV.NODE_ENV === 'test') return false;
  if (!ENV.TELEGRAM_BOT_TOKEN.trim()) return false;
  return resolveTelegramMode() === 'polling';
}

async function waitWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function telegramBotCall<T>(
  botToken: string,
  method: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ status: number; payload: TelegramApiResponse<T> }> {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const payload = (await response.json().catch(() => ({ ok: false }))) as TelegramApiResponse<T>;
  return { status: response.status, payload };
}

export type TelegramPollingDependencies = {
  getWebhookInfo: (signal: AbortSignal) => Promise<{ status: number; url: string }>;
  deleteWebhook: (signal: AbortSignal) => Promise<{ ok: boolean; status: number }>;
  getUpdates: (offset: number, signal: AbortSignal) => Promise<{ status: number; updates: TelegramUpdate[] }>;
  processUpdate: (update: TelegramUpdate) => Promise<{ linked: boolean }>;
  sendLinkedConfirmation?: (chatId: string) => Promise<void>;
  wait?: (ms: number, signal: AbortSignal) => Promise<boolean>;
};

export async function ensureWebhookClearedForPolling(deps: Pick<TelegramPollingDependencies, 'getWebhookInfo' | 'deleteWebhook'>, signal: AbortSignal): Promise<boolean> {
  const info = await deps.getWebhookInfo(signal);
  if (info.status !== 200 || !info.url) return info.status === 200;
  const cleared = await deps.deleteWebhook(signal);
  if (cleared.ok) {
    console.info('[TelegramPollingWorker] Cleared stale Telegram webhook before starting local polling.');
  }
  return cleared.ok;
}

export async function pollTelegramOnce(
  offset: number,
  deps: TelegramPollingDependencies,
  signal: AbortSignal
): Promise<{ nextOffset: number; delayMs: number }> {
  const result = await deps.getUpdates(offset, signal);
  if (result.status === 409) {
    console.warn('[TelegramPollingWorker] Conflict (409) while polling Telegram updates; clearing webhook before retrying.');
    await deps.deleteWebhook(signal).catch(() => ({ ok: false, status: 0 }));
    return { nextOffset: offset, delayMs: CONFLICT_DELAY_MS };
  }
  if (result.status !== 200) {
    return { nextOffset: offset, delayMs: RETRY_DELAY_MS };
  }

  let nextOffset = offset;
  for (const update of result.updates) {
    if (typeof update.update_id === 'number' && update.update_id >= nextOffset) {
      nextOffset = update.update_id + 1;
    }
    try {
      const processed = await deps.processUpdate(update);
      if (processed.linked && update.message?.chat?.id !== undefined && deps.sendLinkedConfirmation) {
        await deps.sendLinkedConfirmation(String(update.message.chat.id));
      }
    } catch {
      console.error('[TelegramPollingWorker] Failed to process polled Telegram update.');
    }
  }
  return { nextOffset, delayMs: 0 };
}

export class TelegramPollingWorker {
  private static abortController: AbortController | null = null;
  private static loopPromise: Promise<void> | null = null;

  static start(): void {
    if (this.abortController || !shouldStartTelegramPollingWorker()) return;

    const botToken = ENV.TELEGRAM_BOT_TOKEN.trim();
    const controller = new AbortController();
    this.abortController = controller;

    const deps: TelegramPollingDependencies = {
      getWebhookInfo: async (signal) => {
        const { status, payload } = await telegramBotCall<{ url?: string }>(botToken, 'getWebhookInfo', undefined, signal);
        return { status, url: payload.ok && typeof payload.result?.url === 'string' ? payload.result.url : '' };
      },
      deleteWebhook: async (signal) => {
        const { status, payload } = await telegramBotCall<boolean>(botToken, 'deleteWebhook', { drop_pending_updates: false }, signal);
        return { ok: status === 200 && payload.ok === true, status };
      },
      getUpdates: async (offset, signal) => {
        const { status, payload } = await telegramBotCall<TelegramUpdate[]>(
          botToken,
          'getUpdates',
          {
            offset,
            timeout: POLL_TIMEOUT_SECONDS,
            allowed_updates: ['message'],
          },
          signal
        );
        return {
          status,
          updates: status === 200 && payload.ok && Array.isArray(payload.result) ? payload.result : [],
        };
      },
      processUpdate: (update) => TelegramWebhookService.processUpdate(update),
      sendLinkedConfirmation: async (chatId) => {
        await TelegramDeliveryService.sendMessage(
          botToken,
          chatId,
          'WorkflowHub account connected. You can now enable Telegram notifications in Settings.'
        ).catch(() => undefined);
      },
    };

    this.loopPromise = this.runLoop(deps, controller.signal);
    console.info('[TelegramPollingWorker] Started Telegram long polling for local updates.');
  }

  static stop(): void {
    if (!this.abortController) return;
    this.abortController.abort();
    this.abortController = null;
    this.loopPromise = null;
  }

  static async runLoop(deps: TelegramPollingDependencies, signal: AbortSignal): Promise<void> {
    const wait = deps.wait ?? waitWithAbort;
    let offset = 0;

    try {
      await ensureWebhookClearedForPolling(deps, signal);
    } catch {
      if (!signal.aborted) {
        console.warn('[TelegramPollingWorker] Unable to inspect Telegram webhook on startup; continuing with polling.');
      }
    }

    while (!signal.aborted) {
      let delayMs = 0;
      try {
        const step = await pollTelegramOnce(offset, deps, signal);
        offset = step.nextOffset;
        delayMs = step.delayMs;
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) break;
        delayMs = RETRY_DELAY_MS;
      }
      if (delayMs > 0) {
        const keepGoing = await wait(delayMs, signal);
        if (!keepGoing) break;
      }
    }
  }
}
