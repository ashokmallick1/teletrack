import { Router, Request, Response } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, generateTempPassword, getPublicUrls, stripPasswordHash } from '../utils/security';
import { UserRole } from '@teletrack/shared-types';

export const employeeRouter = Router();

const inviteEmployeeSchema = z.object({
  fullName: z.string().min(2).max(120),
  username: z.string().min(2).max(60).optional(),
  email: z.string().email().max(200).optional(),
  role: z.enum(['ORG_ADMIN', 'MANAGER', 'EMPLOYEE']).default('EMPLOYEE'),
  teamId: z.guid().optional(),
  employeeCode: z.string().max(40).optional(),
  password: z.string().min(8).max(200).optional()
}).refine(
  data => (data.email && data.email.trim().length > 0) || (data.username && data.username.trim().length > 0),
  { message: 'Either username or email must be provided' }
);

const updateEmployeeSchema = z.object({
  role: z.enum(['ORG_OWNER', 'ORG_ADMIN', 'MANAGER', 'EMPLOYEE']).optional(),
  teamId: z.guid().nullable().optional(),
  employeeCode: z.string().max(40).optional(),
  password: z.string().min(8).max(200).optional(),
  isActive: z.boolean().optional()
});

const resetPasswordSchema = z.object({
  password: z.string().min(8).max(200).optional()
});

/**
 * Prevent an org admin from mutating global credentials of a super admin or a user
 * who belongs to another organization.
 */
async function canResetUserPassword(
  req: Request,
  targetUserId: string
): Promise<{ allowed: boolean; reason?: string }> {
  const db = getDatabase();
  const targetProfile = await db.findProfileById(targetUserId);
  if (!targetProfile) return { allowed: false, reason: 'User profile not found' };
  if (targetProfile.isSuperAdmin && !req.user?.isSuperAdmin) {
    return { allowed: false, reason: 'Cannot modify credentials of a platform super administrator' };
  }
  const memberships = await db.getUserMemberships(targetUserId);
  const belongsElsewhere = memberships.some(m => m.organizationId !== req.organizationId);
  if (belongsElsewhere && !req.user?.isSuperAdmin) {
    return {
      allowed: false,
      reason: 'User belongs to multiple organizations; password must be changed by the user directly.'
    };
  }
  return { allowed: true };
}

employeeRouter.get(
  '/',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const members = await db.getOrgMembers(req.organizationId!);
    res.json(members);
  })
);

employeeRouter.post(
  '/invitations',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(inviteEmployeeSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { fullName, username, email, role, teamId, employeeCode, password } = req.body;
    const db = getDatabase();
    const org = await db.getOrganizationById(req.organizationId!);

    const cleanUsername = username ? username.toLowerCase().trim().replace(/[^a-z0-9_.-]/g, '') : '';
    let cleanEmail = email ? email.toLowerCase().trim() : '';
    if (!cleanEmail && cleanUsername) {
      cleanEmail = `${cleanUsername}@${org?.slug || 'teletrack'}.local`;
    }
    const finalUsername = cleanUsername || cleanEmail.split('@')[0];

    let profile = await db.findProfileByEmail(cleanEmail);
    let generatedPassword: string | undefined;
    let isNewProfile = false;

    if (!profile) {
      isNewProfile = true;
      const tempPw = password && password.trim() ? password.trim() : generateTempPassword(14);
      generatedPassword = tempPw;
      const passwordHash = await bcrypt.hash(tempPw, 10);
      profile = await db.createProfile({
        email: cleanEmail,
        username: finalUsername,
        fullName,
        passwordHash
      });
    } else if (profile.isSuperAdmin && !req.user?.isSuperAdmin) {
      res.status(403).json({ error: 'Forbidden', message: 'Cannot invite platform super administrator into org' });
      return;
    }

    const existingMembership = await db.getMembership(req.organizationId!, profile.id);
    if (existingMembership) {
      res.status(409).json({ error: 'Conflict', message: 'User is already an employee in this organization' });
      return;
    }

    const membership = await db.createMembership({
      organizationId: req.organizationId!,
      userId: profile.id,
      role: (role as UserRole) || 'EMPLOYEE',
      teamId,
      employeeCode: employeeCode || finalUsername.toUpperCase()
    });

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'EMPLOYEE_INVITED',
      resourceType: 'organization_memberships',
      resourceId: membership.id,
      details: { email: cleanEmail, username: finalUsername, role, teamId, isNewProfile }
    });

    const { webPortalUrl, apiUrl } = getPublicUrls();

    res.status(201).json({
      ...membership,
      user: stripPasswordHash(profile),
      credentials: {
        username: finalUsername,
        email: cleanEmail,
        ...(generatedPassword ? { password: generatedPassword } : {}),
        orgSlug: org?.slug || '',
        orgName: org?.name || 'Company',
        webPortalUrl,
        apiUrl,
        apkDownloadUrl: `${webPortalUrl}/teletrack.apk`,
        desktopDownloadUrl: `${webPortalUrl}/teletrack-windows.zip`
      }
    });
  })
);

employeeRouter.patch(
  '/:membershipId',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(updateEmployeeSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = req.params;
    const { role, teamId, employeeCode, password, isActive } = req.body;
    const db = getDatabase();

    // Prevent ORG_ADMIN from escalating anyone to ORG_OWNER
    if (role === 'ORG_OWNER' && req.membership?.role !== 'ORG_OWNER' && !req.user?.isSuperAdmin) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only an Organization Owner or Super Admin can assign the ORG_OWNER role.'
      });
      return;
    }

    const updated = await db.updateMembership(req.organizationId!, membershipId, {
      role: role as UserRole | undefined,
      teamId,
      employeeCode,
      isActive
    });

    if (!updated) {
      res.status(404).json({ error: 'Not Found', message: 'Employee membership not found in this organization' });
      return;
    }

    if (password && password.trim()) {
      const check = await canResetUserPassword(req, updated.userId);
      if (!check.allowed) {
        res.status(403).json({ error: 'Forbidden', message: check.reason });
        return;
      }
      const passwordHash = await bcrypt.hash(password.trim(), 10);
      await db.updateProfilePassword(updated.userId, passwordHash);
    }

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'EMPLOYEE_UPDATED',
      resourceType: 'organization_memberships',
      resourceId: membershipId,
      details: { role, teamId, employeeCode, passwordReset: !!password }
    });

    res.json({
      ...updated,
      user: updated.user ? stripPasswordHash(updated.user) : undefined
    });
  })
);

employeeRouter.post(
  '/:membershipId/reset-password',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(resetPasswordSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = req.params;
    const { password } = req.body;
    const db = getDatabase();

    const members = await db.getOrgMembers(req.organizationId!);
    const member = members.find(m => m.id === membershipId);
    if (!member) {
      res.status(404).json({ error: 'Not Found', message: 'Employee not found in this organization' });
      return;
    }

    const check = await canResetUserPassword(req, member.userId);
    if (!check.allowed) {
      res.status(403).json({ error: 'Forbidden', message: check.reason });
      return;
    }

    const rawPassword = password && password.trim() ? password.trim() : generateTempPassword(14);
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    await db.updateProfilePassword(member.userId, passwordHash);

    const org = await db.getOrganizationById(req.organizationId!);
    const finalUsername = member.user?.username || member.user?.email.split('@')[0] || 'telecaller';
    const { webPortalUrl, apiUrl } = getPublicUrls();

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'EMPLOYEE_PASSWORD_RESET',
      resourceType: 'organization_memberships',
      resourceId: membershipId,
      details: { username: finalUsername, email: member.user?.email }
    });

    res.json({
      success: true,
      membershipId,
      employeeName: member.user?.fullName || 'Employee',
      username: finalUsername,
      email: member.user?.email,
      password: rawPassword,
      credentials: {
        username: finalUsername,
        email: member.user?.email,
        password: rawPassword,
        orgSlug: org?.slug || '',
        orgName: org?.name || 'Company',
        webPortalUrl,
        apiUrl,
        apkDownloadUrl: `${webPortalUrl}/teletrack.apk`,
        desktopDownloadUrl: `${webPortalUrl}/teletrack-windows.zip`
      }
    });
  })
);
