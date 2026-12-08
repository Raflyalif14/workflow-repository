import assert from 'node:assert/strict';
import { ENV } from '../config/env';
import {
  ensureWebhookClearedForPolling,
  pollTelegramOnce,
  resolveTelegramMode,
  shouldStartTelegramPollingWorker,
  TelegramPollingWorker,
  type TelegramPollingDependencies,
} from './telegram-polling-worker.service';

async function run() {
  const savedEnv = {
    NODE_ENV: ENV.NODE_ENV,
    APP_BASE_URL: ENV.APP_BASE_URL,
    TELEGRAM_BOT_TOKEN: ENV.TELEGRAM_BOT_TOKEN,
    TELEGRAM_MODE: ENV.TELEGRAM_MODE,
  };

  try {
    // 1. Mode resolution across auto, polling, and webhook
    assert.equal(resolveTelegramMode('auto', 'development', 'https://app.company.com'), 'polling');
    assert.equal(resolveTelegramMode('auto', 'production', 'http://localhost:3000'), 'polling');
    assert.equal(resolveTelegramMode('auto', 'production', 'https://app.company.com'), 'webhook');
    assert.equal(resolveTelegramMode('polling', 'production', 'https://app.company.com'), 'polling');
    assert.equal(resolveTelegramMode('webhook', 'development', 'http://localhost:3000'), 'webhook');

    ENV.NODE_ENV = 'development';
    ENV.APP_BASE_URL = 'http://localhost:3000';
    ENV.TELEGRAM_BOT_TOKEN = '';
    ENV.TELEGRAM_MODE = 'auto';
    assert.equal(shouldStartTelegramPollingWorker(), false, 'Missing bot token must not start polling worker');

    ENV.TELEGRAM_BOT_TOKEN = '123456:fake-test-token';
    assert.equal(shouldStartTelegramPollingWorker(), true);

    ENV.TELEGRAM_MODE = 'webhook';
    assert.equal(shouldStartTelegramPollingWorker(), false);

    // 2. Startup webhook cleanup when stale tunnel webhook is still registered
    const controller = new AbortController();
    let deleteCalls = 0;
    const staleDeps: TelegramPollingDependencies = {
      getWebhookInfo: async () => ({ status: 200, url: 'https://stale.trycloudflare.com/api/telegram/webhook' }),
      deleteWebhook: async () => {
        deleteCalls++;
        return { ok: true, status: 200 };
      },
      getUpdates: async () => ({ status: 200, updates: [] }),
      processUpdate: async () => ({ linked: false }),
    };
    const cleared = await ensureWebhookClearedForPolling(staleDeps, controller.signal);
    assert.equal(cleared, true);
    assert.equal(deleteCalls, 1, 'Stale registered webhook must be deleted before local polling');

    // 3. Polled /start update forwards to processUpdate, advances offset, and sends confirmation
    const processed: unknown[] = [];
    const confirmedChats: string[] = [];
    const step = await pollTelegramOnce(
      10,
      {
        ...staleDeps,
        getUpdates: async (offset) => {
          assert.equal(offset, 10);
          return {
            status: 200,
            updates: [
              { update_id: 41, message: { text: '/start ' + 'A'.repeat(43), chat: { id: 987654 }, from: { username: 'alip' } } },
            ],
          };
        },
        processUpdate: async (update) => {
          processed.push(update);
          return { linked: true };
        },
        sendLinkedConfirmation: async (chatId) => {
          confirmedChats.push(chatId);
        },
      },
      controller.signal
    );
    assert.equal(processed.length, 1);
    assert.equal(step.nextOffset, 42);
    assert.equal(step.delayMs, 0);
    assert.deepEqual(confirmedChats, ['987654']);

    // 4. 409 Conflict clears webhook safely and backs off without stopping worker
    deleteCalls = 0;
    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
    try {
      const conflictStep = await pollTelegramOnce(
        42,
        {
          ...staleDeps,
          getUpdates: async () => ({ status: 409, updates: [] }),
        },
        controller.signal
      );
      assert.equal(deleteCalls, 1, '409 Conflict must trigger deleteWebhook cleanup');
      assert.equal(conflictStep.nextOffset, 42);
      assert(conflictStep.delayMs >= 1000);
      assert(!warnings.join(' ').includes('fake-test-token'), 'Logs must never expose bot token');
    } finally {
      console.warn = origWarn;
    }

    // 5. Loop respects AbortController shutdown cleanly
    const loopController = new AbortController();
    let polls = 0;
    await TelegramPollingWorker.runLoop(
      {
        ...staleDeps,
        getWebhookInfo: async () => ({ status: 200, url: '' }),
        getUpdates: async () => {
          polls++;
          loopController.abort();
          return { status: 200, updates: [] };
        },
      },
      loopController.signal
    );
    assert.equal(polls, 1);

    console.log('Telegram polling worker mode, stale webhook cleanup, linking, 409 conflict handling, and abort tests passed.');
  } finally {
    ENV.NODE_ENV = savedEnv.NODE_ENV;
    ENV.APP_BASE_URL = savedEnv.APP_BASE_URL;
    ENV.TELEGRAM_BOT_TOKEN = savedEnv.TELEGRAM_BOT_TOKEN;
    ENV.TELEGRAM_MODE = savedEnv.TELEGRAM_MODE;
  }
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
