import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler } from '../utils/security';

export const campaignRouter = Router();

campaignRouter.use(requireUserAuth, requireOrgMember);

const createCampaignSchema = z.object({
  name: z.string().min(2).max(160),
  description: z.string().max(500).optional(),
  assignedEmployeeIds: z.array(z.guid()).max(200).optional(),
  leads: z.array(z.object({
    name: z.string().min(1).max(160),
    phoneNumber: z.string().min(5).max(40),
    company: z.string().max(160).optional()
  })).min(1).max(5000)
});

const updateCampaignSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  description: z.string().max(500).optional(),
  assignedEmployeeIds: z.array(z.guid()).max(200).optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED']).optional()
});

const updateCampaignLeadSchema = z.object({
  status: z.enum(['PENDING', 'DIALED', 'CONNECTED', 'BUSY', 'SKIPPED']).optional(),
  attempts: z.number().int().min(0).max(1000).optional(),
  lastDialedAt: z.string().optional(),
  notes: z.string().max(2000).optional()
});

campaignRouter.get(
  '/',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const campaigns = await db.getCallingCampaigns(req.organizationId!);
    res.json({ success: true, count: campaigns.length, data: campaigns });
  })
);

campaignRouter.post(
  '/',
  requireRole(['ORG_OWNER', 'ORG_ADMIN', 'MANAGER']),
  validateBody(createCampaignSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { name, description, assignedEmployeeIds, leads } = req.body;

    const campaign = await db.createCallingCampaign(req.organizationId!, {
      name,
      description,
      assignedEmployeeIds: assignedEmployeeIds || [],
      leads
    });

    res.status(201).json({ success: true, data: campaign });
  })
);

campaignRouter.get(
  '/:id',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const campaign = await db.getCallingCampaignById(req.organizationId!, req.params.id);

    if (!campaign) {
      res.status(404).json({ error: 'Not Found', message: 'Campaign not found' });
      return;
    }

    res.json({ success: true, data: campaign });
  })
);

campaignRouter.patch(
  '/:id',
  requireRole(['ORG_OWNER', 'ORG_ADMIN', 'MANAGER']),
  validateBody(updateCampaignSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const updated = await db.updateCallingCampaign(req.organizationId!, req.params.id, req.body);

    if (!updated) {
      res.status(404).json({ error: 'Not Found', message: 'Campaign not found' });
      return;
    }

    res.json({ success: true, data: updated });
  })
);

campaignRouter.patch(
  '/:id/leads/:leadId',
  validateBody(updateCampaignLeadSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const updatedLead = await db.updateCampaignLead(
      req.organizationId!,
      req.params.id,
      req.params.leadId,
      req.body
    );

    if (!updatedLead) {
      res.status(404).json({ error: 'Not Found', message: 'Campaign lead not found' });
      return;
    }

    const campaign = await db.getCallingCampaignById(req.organizationId!, req.params.id);

    res.json({
      success: true,
      data: updatedLead,
      campaignStats: {
        totalLeads: campaign?.totalLeads,
        dialedLeads: campaign?.dialedLeads,
        connectedLeads: campaign?.connectedLeads
      }
    });
  })
);

campaignRouter.post(
  '/:id/leads/:leadId/dial',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const campaign = await db.getCallingCampaignById(req.organizationId!, req.params.id);

    if (!campaign) {
      res.status(404).json({ error: 'Not Found', message: 'Campaign not found' });
      return;
    }

    const lead = campaign.leads.find(l => l.id === req.params.leadId);
    if (!lead) {
      res.status(404).json({ error: 'Not Found', message: 'Lead not found in campaign' });
      return;
    }

    const updatedLead = await db.updateCampaignLead(req.organizationId!, req.params.id, req.params.leadId, {
      status: 'DIALED',
      attempts: (lead.attempts || 0) + 1,
      lastDialedAt: new Date().toISOString()
    });

    const updatedCampaign = await db.getCallingCampaignById(req.organizationId!, req.params.id);
    const nextLead =
      updatedCampaign?.leads.find(l => l.status === 'PENDING' && l.id !== req.params.leadId) || null;

    res.json({
      success: true,
      dialedLead: updatedLead,
      nextLead,
      campaignProgress: {
        totalLeads: updatedCampaign?.totalLeads,
        dialedLeads: updatedCampaign?.dialedLeads,
        connectedLeads: updatedCampaign?.connectedLeads
      }
    });
  })
);
