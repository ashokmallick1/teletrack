import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db';
import { requireUserAuth, requireSuperAdmin } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, normalizeE164Phone } from '../utils/security';

export const adminRouter = Router();

const createOrgAuthorizationSchema = z.object({
  adminEmail: z.string().email().max(200),
  organizationName: z.string().min(2).max(160).optional(),
  phone: z.string().max(40).optional(),
  maxDevices: z.number().int().min(1).max(10000).default(25),
  expiresInDays: z.number().int().min(1).max(90).default(14)
});

adminRouter.get(
  '/organizations',
  requireUserAuth,
  requireSuperAdmin,
  asyncHandler(async (_req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const orgs = await db.getAllOrganizations();
    res.json(orgs);
  })
);

adminRouter.get(
  '/usage',
  requireUserAuth,
  requireSuperAdmin,
  asyncHandler(async (_req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const usage = await db.getSystemUsage();
    res.json(usage);
  })
);

/**
 * GET /api/v1/admin/org-authorizations
 * List all pre-approved org admin email authorizations.
 */
adminRouter.get(
  '/org-authorizations',
  requireUserAuth,
  requireSuperAdmin,
  asyncHandler(async (_req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const list = await db.listOrgAuthorizations();
    res.json(list);
  })
);

/**
 * POST /api/v1/admin/org-authorizations
 * Pre-approve an organization admin email so only authorized customers can sign up and generate an Org ID.
 */
adminRouter.post(
  '/org-authorizations',
  requireUserAuth,
  requireSuperAdmin,
  validateBody(createOrgAuthorizationSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { adminEmail, organizationName, phone, maxDevices, expiresInDays } = req.body;
    const cleanEmail = String(adminEmail).toLowerCase().trim();
    const db = getDatabase();

    const existingUser = await db.findProfileByEmail(cleanEmail);
    if (existingUser) {
      res.status(409).json({
        error: 'Conflict',
        message: 'A user with this email is already registered (one admin can own only one organization).'
      });
      return;
    }

    const existingOwnedOrg = await db.findOrganizationByAdminEmail(cleanEmail);
    if (existingOwnedOrg) {
      res.status(409).json({
        error: 'Conflict',
        message: 'This admin email already owns an organization. One admin can own only one organization.'
      });
      return;
    }

    const existingPending = await db.findPendingOrgAuthorization(cleanEmail);
    if (existingPending) {
      res.status(409).json({
        error: 'Conflict',
        message: 'This email already has an active pending organization authorization.'
      });
      return;
    }

    let normalizedPhone: string | undefined;
    if (phone && String(phone).trim()) {
      const parsed = normalizeE164Phone(phone);
      if (!parsed) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Phone number must be a valid E.164 mobile number (e.g. +919876543210)'
        });
        return;
      }
      const existingPhoneUser = await db.findProfileByPhone(parsed);
      if (existingPhoneUser) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number is already part of another organization.'
        });
        return;
      }
      normalizedPhone = parsed;
    }

    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
    const created = await db.createOrgAuthorization({
      adminEmail: cleanEmail,
      organizationName: organizationName?.trim() || undefined,
      phone: normalizedPhone,
      maxDevices,
      authorizedBy: req.user!.id,
      expiresAt
    });

    await db.createAuditLog({
      actorId: req.user!.id,
      action: 'ORG_ADMIN_AUTHORIZED',
      resourceType: 'org_authorizations',
      resourceId: created.id,
      ipAddress: req.ip,
      details: { adminEmail: cleanEmail, organizationName: created.organizationName, maxDevices }
    });

    res.status(201).json(created);
  })
);

/**
 * POST /api/v1/admin/org-authorizations/:authId/revoke
 */
adminRouter.post(
  '/org-authorizations/:authId/revoke',
  requireUserAuth,
  requireSuperAdmin,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { authId } = req.params;
    const db = getDatabase();
    const ok = await db.revokeOrgAuthorization(authId);
    if (!ok) {
      res.status(404).json({
        error: 'Not Found',
        message: 'Pending organization authorization not found'
      });
      return;
    }

    await db.createAuditLog({
      actorId: req.user!.id,
      action: 'ORG_ADMIN_AUTHORIZATION_REVOKED',
      resourceType: 'org_authorizations',
      resourceId: authId,
      ipAddress: req.ip
    });

    res.json({ success: true, message: 'Organization authorization revoked' });
  })
);
