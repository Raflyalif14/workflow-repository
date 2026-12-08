import { Server } from 'http';
import { GoogleCalendarWorker } from './services/google-calendar.worker';
import app from './app';
import { ENV } from './config/env';
import { TelegramRetryWorker } from './services/telegram-retry-worker.service';
import { TelegramPollingWorker } from './services/telegram-polling-worker.service';
import { OutputNotificationOutboxWorker } from './services/output-notification-outbox.worker';
import { DeadlineReminderWorker } from './services/deadline-reminder.worker';

let server: Server | null = null;
let isShuttingDown = false;

const shutdown = (exitCode: number): void => {
  if (isShuttingDown) return;

  isShuttingDown = true;
  TelegramPollingWorker.stop();
  TelegramRetryWorker.stop();
  OutputNotificationOutboxWorker.stop();
  DeadlineReminderWorker.stop();
  GoogleCalendarWorker.stop();

  if (!server) {
    process.exit(exitCode);
    return;
  }

  server.close((error) => {
    if (error) {
      console.error('Failed to close HTTP server.');
      process.exit(1);
      return;
    }

    process.exit(exitCode);
  });
};

const startServer = async () => {
  try {
    const port = parseInt(ENV.PORT, 10) || 5000;
    server = app.listen(port, () => {
      console.log(`Workflow Backend running on port ${port} in [${ENV.NODE_ENV}] mode`);
      console.log(`📡 Healthcheck: http://localhost:${port}/api/health`);
      TelegramPollingWorker.start();
      TelegramRetryWorker.start();
      OutputNotificationOutboxWorker.start();
      DeadlineReminderWorker.start();
      GoogleCalendarWorker.start();
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
};

process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));

startServer();
