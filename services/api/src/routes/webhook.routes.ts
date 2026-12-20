import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, validateExternalUrl } from '../utils/security';
import { dispatchWebhook } from '../services/webhook-dispatcher.service';

export const webhookRouter = Router();

webhookRouter.use(requireUserAuth, requireOrgMember, requireRole(['ORG_OWNER', 'ORG_ADMIN']));

const ALLOWED_EVENTS = [
  'call.completed',
  'recording.analyzed',
  'lead.qualified',
  'attendance.checked_in',
  'attendance.checked_out',
  'visit.logged'
] as const;

const createWebhookSchema = z.object({
  url: z.string().url().max(512),
  events: z.array(z.enum(ALLOWED_EVENTS)).min(1).max(20).optional(),
  secret: z.string().min(8).max(200).optional()
});

const testWebhookSchema = z.object({
  url: z.string().url().max(512),
  eventType: z.enum(ALLOWED_EVENTS).optional(),
  secret: z.string().max(200).optional()
});

function maskSecret(secret?: string): string | undefined {
  if (!secret) return undefined;
  if (secret.length <= 6) return '******';
  return `${secret.slice(0, 6)}...${secret.slice(-4)}`;
}

webhookRouter.get(
  '/',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const webhooks = await db.getWebhooks(req.organizationId!);
    const redacted = webhooks.map(w => ({
      ...w,
      secret: maskSecret(w.secret)
    }));
    res.json({ success: true, count: redacted.length, data: redacted });
  })
);

webhookRouter.post(
  '/',
  validateBody(createWebhookSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { url, events, secret } = req.body;

    try {
      await validateExternalUrl(url, {
        allowHttp: process.env.NODE_ENV !== 'production' && process.env.WEBHOOK_ALLOW_HTTP === 'true'
      });
    } catch (err: any) {
      res.status(400).json({ error: 'Bad Request', message: err.message });
      return;
    }

    const webhook = await db.createWebhook(req.organizationId!, {
      url,
      events: events || ['call.completed', 'recording.analyzed', 'lead.qualified'],
      secret
    });

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'WEBHOOK_CREATED',
      resourceType: 'webhooks',
      resourceId: webhook.id,
      details: { url: webhook.url, events: webhook.events }
    });

    // Return full secret only once upon creation
    res.status(201).json({ success: true, data: webhook });
  })
);

webhookRouter.delete(
  '/:id',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const success = await db.deleteWebhook(req.organizationId!, req.params.id);

    if (!success) {
      res.status(404).json({ error: 'Not Found', message: 'Webhook not found' });
      return;
    }

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'WEBHOOK_DELETED',
      resourceType: 'webhooks',
      resourceId: req.params.id
    });

    res.json({ success: true, message: 'Webhook deleted successfully' });
  })
);

webhookRouter.post(
  '/test',
  validateBody(testWebhookSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { url, eventType, secret } = req.body;

    const payload = {
      event: eventType || 'call.completed',
      timestamp: new Date().toISOString(),
      teletrackSource: 'TeleTrack Cloud Webhook Dispatcher',
      data: {
        test: true,
        organizationId: req.organizationId!,
        triggeredBy: req.user!.email
      }
    };

    const result = await dispatchWebhook(url, payload, secret, 5000);
    if (!result.success) {
      res.status(502).json({
        success: false,
        status: result.status,
        statusCode: result.statusCode,
        error: result.error,
        message: result.error,
        targetUrl: result.targetUrl,
        payload
      });
      return;
    }

    res.json({
      success: true,
      status: result.status,
      statusCode: result.statusCode,
      targetUrl: result.targetUrl,
      payload
    });
  })
);
