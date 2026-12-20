import dotenv from 'dotenv';
dotenv.config();

import { createApp } from './app';
import { closeDatabase } from './db';
import { getJwtSecret } from './utils/security';

// Fail fast in production if required secrets are missing
getJwtSecret();

const PORT = Number(process.env.PORT || 4000);
const app = createApp();

const server = app.listen(PORT, () => {
  console.log(`[TeleTrack API] Running at http://localhost:${PORT}`);
  console.log(`[TeleTrack API] Health check at http://localhost:${PORT}/api/v1/health`);
});

function shutdown(signal: string) {
  console.log(`[TeleTrack API] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    try {
      await closeDatabase();
    } catch (err) {
      console.error('[TeleTrack API] Error closing database:', err);
    }
    console.log('[TeleTrack API] HTTP server closed.');
    process.exit(0);
  });
  setTimeout(() => {
    console.error('[TeleTrack API] Forced shutdown after timeout.');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
