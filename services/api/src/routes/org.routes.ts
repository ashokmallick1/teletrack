import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, generateOrgCode, isEnvPreapprovedOrgEmail } from '../utils/security';

export const orgRouter = Router();

const createOrgSchema = z.object({
  name: z.string().min(2).max(160),
  slug: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/i).optional(),
  timezone: z.string().max(64).optional(),
  adminEmail: z.string().email().max(200).optional()
});

const updateOrgSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  timezone: z.string().max(64).optional(),
  retentionDays: z.number().int().min(7).max(365).optional(),
  maskPhoneNumbers: z.boolean().optional(),
  requireMfa: z.boolean().optional(),
  maxDevices: z.number().int().min(1).max(10000).optional()
});

orgRouter.get(
  '/',
  requireUserAuth,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    if (req.user!.isSuperAdmin) {
      const allOrgs = await db.getAllOrganizations();
      res.json(
        allOrgs.map((o: any) => ({
          ...o,
          role: 'SUPER_ADMIN'
        }))
      );
      return;
    }

    const memberships = await db.getUserMemberships(req.user!.id);
    const orgs = [];

    for (const m of memberships) {
      const org = await db.getOrganizationById(m.organizationId);
      if (org) {
        orgs.push({
          ...org,
          role: m.role
        });
      }
    }

    res.json(orgs);
  })
);

orgRouter.post(
  '/',
  requireUserAuth,
  validateBody(createOrgSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { name, slug, timezone, adminEmail } = req.body;
    const db = getDatabase();

    // Prevent bypassing the pre-approved org admin email allowlist
    const pendingAuth = await db.findPendingOrgAuthorization(req.user!.email);
    const envApproved = isEnvPreapprovedOrgEmail(req.user!.email);
    if (!req.user!.isSuperAdmin && !pendingAuth && !envApproved) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Creating a new organization requires pre-approval from the TeleTrack platform administrator.'
      });
      return;
    }

    // Enforce 1-admin-1-org: non-SuperAdmin users may own at most one organization
    if (!req.user!.isSuperAdmin) {
      const alreadyOwned = await db.findOwnedOrganizationByUserId(req.user!.id);
      if (alreadyOwned) {
        res.status(409).json({
          error: 'Conflict',
          message: 'An administrator can own only one organization.'
        });
        return;
      }
    }

    const effectiveAdminEmail = (adminEmail || req.user!.email).toLowerCase().trim();
    const existingOrgForEmail = await db.findOrganizationByAdminEmail(effectiveAdminEmail);
    if (existingOrgForEmail) {
      res.status(409).json({
        error: 'Conflict',
        message: 'This admin email already owns an organization. One admin can own only one organization.'
      });
      return;
    }

    const baseSlug = (slug || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const existing = await db.getOrganizationBySlug(baseSlug);
    const finalSlug = existing ? `${baseSlug}-${Math.floor(1000 + Math.random() * 9000)}` : baseSlug;
    const orgCode = generateOrgCode(name);

    const org = await db.createOrganization({
      name,
      slug: finalSlug,
      orgCode,
      adminEmail: (adminEmail || req.user!.email).toLowerCase().trim(),
      timezone: timezone || 'Asia/Kolkata',
      maxDevices: pendingAuth?.maxDevices ?? 25,
      requireMfa: true
    });

    await db.createMembership({
      organizationId: org.id,
      userId: req.user!.id,
      role: 'ORG_OWNER'
    });

    if (pendingAuth) {
      await db.markOrgAuthorizationUsed(pendingAuth.id, org.id, org.orgCode);
    }

    await db.createAuditLog({
      organizationId: org.id,
      actorId: req.user!.id,
      action: 'ORGANIZATION_CREATED',
      resourceType: 'organizations',
      resourceId: org.id,
      details: { name: org.name, orgCode: org.orgCode }
    });

    res.status(201).json(org);
  })
);

orgRouter.get(
  '/:organizationId',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const org = await db.getOrganizationById(req.organizationId!);
    if (!org) {
      res.status(404).json({ error: 'Not Found', message: 'Organization not found' });
      return;
    }
    res.json(org);
  })
);

orgRouter.patch(
  '/:organizationId',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(updateOrgSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { maxDevices, ...allowedFields } = req.body;

    // Only platform super admins can override device plan limits
    const updates: Record<string, any> = { ...allowedFields };
    if (maxDevices !== undefined) {
      if (!req.user!.isSuperAdmin) {
        res.status(403).json({
          error: 'Forbidden',
          message: 'Only platform super administrators can change maxDevices plan limits'
        });
        return;
      }
      updates.maxDevices = maxDevices;
    }

    const updated = await db.updateOrganization(req.organizationId!, updates);

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'ORGANIZATION_SETTINGS_UPDATED',
      resourceType: 'organizations',
      resourceId: req.organizationId!,
      details: updates
    });

    res.json(updated);
  })
);

orgRouter.get(
  '/:organizationId/members',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const members = await db.getOrgMembers(req.organizationId!);
    res.json(members);
  })
);
