import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, getPublicUrls, substituteTemplate } from '../utils/security';
import { evolutionApi } from '../services/evolution-api.service';

export const whatsappRouter = Router();

const generateLinkSchema = z.object({
  phoneNumber: z.string().min(5).max(40),
  templateId: z.string().max(120).optional(),
  customMessage: z.string().max(4000).optional(),
  variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
});

const evolutionConfigSchema = z.object({
  apiUrl: z.string().max(512).optional(),
  apiKey: z.string().max(256).optional(),
  instanceName: z.string().max(80).optional()
});

const evolutionInstanceSchema = z.object({
  instanceName: z.string().regex(/^[a-zA-Z0-9_-]{2,64}$/).optional()
});

const evolutionSendSchema = z.object({
  phoneNumber: z.string().min(5).max(40),
  messageText: z.string().max(4000).optional(),
  templateId: z.string().max(120).optional(),
  variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  mediaUrl: z.string().url().max(1024).optional(),
  mediaType: z.enum(['image', 'document', 'audio']).optional(),
  fileName: z.string().max(160).optional(),
  instanceName: z.string().regex(/^[a-zA-Z0-9_-]{2,64}$/).optional()
});

async function resolveMessageText(
  orgSlug: string,
  templateId?: string,
  fallbackText?: string,
  variables?: Record<string, unknown>
): Promise<string> {
  if (!templateId) return fallbackText || '';
  const db = getDatabase();
  const templates = await db.getWhatsAppTemplates();
  const template = templates.find(t => t.id === templateId);
  if (!template) return fallbackText || '';

  const { webPortalUrl } = getPublicUrls();
  const vars: Record<string, unknown> = {
    name: 'Valued Client',
    callerName: 'TeleTrack Team',
    company: 'TeleTrack',
    link: webPortalUrl,
    time: 'tomorrow at 11:00 AM',
    apkUrl: `${webPortalUrl}/teletrack.apk`,
    desktopUrl: `${webPortalUrl}/teletrack-windows.zip`,
    orgSlug,
    ...(variables || {})
  };
  return substituteTemplate(template.templateText, vars);
}

// Inbound Evolution API webhook — authenticated via shared secret header (not user JWT)
whatsappRouter.post(
  '/evolution/webhook',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const expectedSecret = process.env.EVOLUTION_WEBHOOK_SECRET || process.env.EVOLUTION_API_KEY;
    if (!expectedSecret) {
      if (process.env.NODE_ENV === 'production') {
        res.status(503).json({ error: 'Service Unavailable', message: 'Webhook secret not configured' });
        return;
      }
    } else {
      const provided =
        String(req.headers['x-evolution-webhook-secret'] || req.headers['apikey'] || '');
      const a = Buffer.from(provided);
      const b = Buffer.from(expectedSecret);
      if (!provided || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Unauthorized', message: 'Invalid webhook secret' });
        return;
      }
    }

    const event = req.body;
    console.log(`[Evolution API Webhook] Received event: ${String(event?.event || 'generic').slice(0, 64)}`);
    res.json({ success: true, status: 'RECEIVED' });
  })
);

// All remaining WhatsApp endpoints require authenticated org membership
whatsappRouter.use(requireUserAuth, requireOrgMember);

whatsappRouter.get(
  '/templates',
  asyncHandler(async (_req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const templates = await db.getWhatsAppTemplates();
    res.json({ success: true, count: templates.length, data: templates });
  })
);

whatsappRouter.post(
  '/generate-link',
  validateBody(generateLinkSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const org = await db.getOrganizationById(req.organizationId!);
    const { phoneNumber, templateId, customMessage, variables } = req.body;

    let cleanPhone = phoneNumber.replace(/[^0-9]/g, '');
    if (cleanPhone.length === 10) {
      cleanPhone = '91' + cleanPhone;
    }

    const text = await resolveMessageText(org?.slug || '', templateId, customMessage, variables);
    const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;

    res.json({
      success: true,
      phoneNumber: cleanPhone,
      messageText: text,
      whatsappUrl: waUrl
    });
  })
);

whatsappRouter.get(
  '/evolution/status',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const instanceName = typeof req.query.instanceName === 'string' ? req.query.instanceName : undefined;
    const status = await evolutionApi.getInstanceStatus(req.organizationId!, instanceName);
    res.json({ success: true, data: status });
  })
);

whatsappRouter.post(
  '/evolution/connect',
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(evolutionInstanceSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await evolutionApi.connectInstance(req.organizationId!, req.body.instanceName);
    if (!result.ok) {
      res.status(502).json({ success: false, error: 'Bad Gateway', message: result.error });
      return;
    }
    res.json({ success: true, data: result.data });
  })
);

whatsappRouter.post(
  '/evolution/disconnect',
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(evolutionInstanceSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await evolutionApi.disconnectInstance(req.organizationId!, req.body.instanceName);
    if (!result.ok) {
      res.status(502).json({ success: false, error: 'Bad Gateway', message: result.error });
      return;
    }
    res.json({ success: true, message: 'Instance disconnected successfully' });
  })
);

whatsappRouter.post(
  '/evolution/config',
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(evolutionConfigSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { apiUrl, apiKey, instanceName } = req.body;
    try {
      await evolutionApi.updateConfiguration(req.organizationId!, apiUrl, apiKey, instanceName);
    } catch (err: any) {
      res.status(400).json({ success: false, error: 'Bad Request', message: err.message });
      return;
    }
    const status = await evolutionApi.getInstanceStatus(req.organizationId!);
    res.json({ success: true, data: status });
  })
);

whatsappRouter.post(
  '/evolution/send',
  validateBody(evolutionSendSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { phoneNumber, messageText, templateId, variables, mediaUrl, mediaType, fileName, instanceName } = req.body;
    const db = getDatabase();
    const org = await db.getOrganizationById(req.organizationId!);

    const text = await resolveMessageText(org?.slug || '', templateId, messageText, variables);

    const result = mediaUrl
      ? await evolutionApi.sendMediaMessage(
          req.organizationId!,
          phoneNumber,
          mediaUrl,
          text,
          mediaType || 'document',
          fileName,
          instanceName
        )
      : await evolutionApi.sendTextMessage(req.organizationId!, phoneNumber, text, instanceName);

    if (!result.success) {
      res.status(502).json({ success: false, error: 'Bad Gateway', message: result.note || 'WhatsApp dispatch failed', data: result });
      return;
    }

    res.json({ success: true, data: result });
  })
);
