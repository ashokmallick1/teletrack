import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import morgan from 'morgan';
import fs from 'fs';
import path from 'path';
import { authRouter } from './routes/auth.routes';
import { orgRouter } from './routes/org.routes';
import { employeeRouter } from './routes/employee.routes';
import { teamRouter } from './routes/team.routes';
import { deviceRouter } from './routes/device.routes';
import { callEventRouter } from './routes/call-event.routes';
import { analyticsRouter } from './routes/analytics.routes';
import { leadRouter } from './routes/lead.routes';
import { followUpRouter } from './routes/follow-up.routes';
import { auditRouter } from './routes/audit.routes';
import { adminRouter } from './routes/admin.routes';
import { desktopRouter } from './routes/desktop.routes';
import { productivityRouter } from './routes/productivity.routes';
import { callRecordingRouter } from './routes/call-recording.routes';
import { campaignRouter } from './routes/campaign.routes';
import { whatsappRouter } from './routes/whatsapp.routes';
import { webhookRouter } from './routes/webhook.routes';
import { trackingRouter } from './routes/tracking.routes';
import { errorHandler } from './middleware/error';

export function createApp(): Express {
  const app = express();
  app.set('trust proxy', 1);

  // Security headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' }
    })
  );

  // Allowlist-based CORS (env CORS_ORIGINS comma-separated, open localhost in non-prod)
  const configuredOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true); // curl / native mobile / server-to-server
        if (configuredOrigins.length > 0) {
          return callback(null, configuredOrigins.includes(origin));
        }
        if (process.env.NODE_ENV !== 'production') {
          return callback(null, true);
        }
        try {
          const parsed = new URL(origin);
          if (parsed.hostname.endsWith('.bhashaai.in') || parsed.hostname === 'bhashaai.in') {
            return callback(null, true);
          }
        } catch {
          return callback(null, false);
        }
        return callback(null, false);
      },
      credentials: true
    })
  );

  // Rate limiting (disabled only in unit tests)
  if (process.env.NODE_ENV !== 'test') {
    const generalLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 300,
      standardHeaders: true,
      legacyHeaders: false
    });
    const authLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 40,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too Many Requests', message: 'Too many authentication attempts. Please retry later.' }
    });
    app.use('/api/', generalLimiter);
    app.use('/api/v1/auth/', authLimiter);
    app.use('/api/v1/devices/enroll', authLimiter);
    app.use('/api/v1/devices/enroll-login', authLimiter);
    app.use('/api/v1/devices/enroll-register', authLimiter);
    app.use('/api/v1/desktop/enroll', authLimiter);
  }

  app.use(express.json({ limit: '10mb' }));
  app.use(express.text({ type: 'text/csv', limit: '5mb' }));

  if (process.env.NODE_ENV !== 'test') {
    app.use(morgan('combined'));
  }

  // Direct binary downloads helper
  const publicDir = path.resolve(__dirname, '../../../apps/web/public');
  const serveBinary = (filename: string, mimeType: string) => (_req: express.Request, res: express.Response) => {
    const safeName = path.basename(filename);
    const filePath = path.join(publicDir, safeName);
    if (fs.existsSync(filePath)) {
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.sendFile(filePath);
    } else {
      res.status(404).json({ error: 'Not Found', message: `${safeName} not found` });
    }
  };

  app.get('/teletrack.apk', serveBinary('teletrack.apk', 'application/vnd.android.package-archive'));
  app.get('/api/v1/download/apk', serveBinary('teletrack.apk', 'application/vnd.android.package-archive'));
  app.get('/teletrack-desktop.zip', serveBinary('teletrack-desktop.zip', 'application/zip'));
  app.get('/teletrack-windows.zip', serveBinary('teletrack-windows.zip', 'application/zip'));
  app.get('/teletrack-mac.zip', serveBinary('teletrack-mac.zip', 'application/zip'));
  app.get('/teletrack-linux.tar.gz', serveBinary('teletrack-linux.tar.gz', 'application/gzip'));
  app.get('/api/v1/download/desktop/:os', (req, res) => {
    const os = (req.params.os || '').toLowerCase();
    if (os.includes('win')) return serveBinary('teletrack-windows.zip', 'application/zip')(req, res);
    if (os.includes('mac') || os.includes('darwin')) return serveBinary('teletrack-mac.zip', 'application/zip')(req, res);
    if (os.includes('linux')) return serveBinary('teletrack-linux.tar.gz', 'application/gzip')(req, res);
    return serveBinary('teletrack-desktop.zip', 'application/zip')(req, res);
  });

  // Health checks
  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.json({
      status: 'healthy',
      service: 'teletrack-api',
      version: '1.0.0',
      timestamp: new Date().toISOString()
    });
  };
  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);
  app.get('/api/v1/health', healthHandler);

  // REST API v1 Routes
  app.use('/api/v1/auth', authRouter);
  app.get('/api/v1/me', (req, res, next) => {
    req.url = '/me';
    authRouter(req, res, next);
  });
  app.use('/api/v1/organizations', orgRouter);
  app.use('/api/v1/employees', employeeRouter);
  app.use('/api/v1/teams', teamRouter);
  app.use('/api/v1/devices', deviceRouter);
  app.use('/api/v1/call-events', callEventRouter);
  app.use('/api/v1/analytics', analyticsRouter);
  app.use('/api/v1/leads', leadRouter);
  app.use('/api/v1/follow-ups', followUpRouter);
  app.use('/api/v1/audit-logs', auditRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/desktop', desktopRouter);
  app.use('/api/v1/productivity', productivityRouter);
  app.use('/api/v1/call-recordings', callRecordingRouter);
  app.use('/api/v1/campaigns', campaignRouter);
  app.use('/api/v1/whatsapp', whatsappRouter);
  app.use('/api/v1/webhooks', webhookRouter);
  app.use('/api/v1/tracking', trackingRouter);

  // 404 handler
  app.use((req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: `Endpoint ${req.method} ${req.path} not found`
    });
  });

  // Central error handler
  app.use(errorHandler);

  return app;
}
