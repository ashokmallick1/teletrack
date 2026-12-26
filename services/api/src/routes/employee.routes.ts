import { Router, Request, Response } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole, isOwnerRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import {
  asyncHandler,
  generateTempPassword,
  getPublicUrls,
  normalizeE164Phone,
  stripPasswordHash
} from '../utils/security';
import {
  createSupabaseAuthUser,
  isSupabaseAuthEnabled,
  updateSupabaseAuthUser
} from '../services/supabase.service';
import { UserRole } from '@teletrack/shared-types';

export const employeeRouter = Router();

const inviteEmployeeSchema = z.object({
  fullName: z.string().min(2).max(120),
  username: z.string().min(2).max(60).optional(),
  email: z.string().email().max(200).optional(),
  phone: z.string().max(40).optional(),
  role: z.enum(['ORG_ADMIN', 'MANAGER', 'EXECUTIVE', 'EMPLOYEE']).default('EXECUTIVE'),
  teamId: z.guid().optional(),
  employeeCode: z.string().max(40).optional(),
  password: z.string().min(8).max(200).optional(),
  mfaEnabled: z.boolean().optional()
}).refine(
  data => (data.email && data.email.trim().length > 0) || (data.username && data.username.trim().length > 0),
  { message: 'Either username or email must be provided' }
);

const updateEmployeeSchema = z.object({
  role: z.enum(['ORG_OWNER', 'ORG_ADMIN', 'MANAGER', 'EXECUTIVE', 'EMPLOYEE']).optional(),
  teamId: z.guid().nullable().optional(),
  employeeCode: z.string().max(40).optional(),
  phone: z.string().max(40).optional(),
  mfaEnabled: z.boolean().optional(),
  password: z.string().min(8).max(200).optional(),
  isActive: z.boolean().optional()
});

const resetPasswordSchema = z.object({
  password: z.string().min(8).max(200).optional()
});

const approveJoinRequestSchema = z.object({
  role: z.enum(['ORG_ADMIN', 'MANAGER', 'EXECUTIVE', 'EMPLOYEE']).default('EXECUTIVE'),
  teamId: z.guid().optional(),
  employeeCode: z.string().max(40).optional()
});

const rejectJoinRequestSchema = z.object({
  reason: z.string().max(300).optional()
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

/**
 * GET /api/v1/employees/join-requests
 * Lists WhatsApp-authenticated access requests waiting for admin role assignment.
 */
employeeRouter.get(
  '/join-requests',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const requests = await db.listOrgJoinRequests(req.organizationId!);
    res.json(requests);
  })
);

/**
 * POST /api/v1/employees/join-requests/:requestId/approve
 * Org Owner/Admin authorizes a WhatsApp-verified user and assigns their role.
 */
employeeRouter.post(
  '/join-requests/:requestId/approve',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(approveJoinRequestSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { requestId } = req.params;
    const { role, teamId, employeeCode } = req.body;
    const db = getDatabase();

    if (role === 'ORG_ADMIN' && !isOwnerRole(req)) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only an Organization Owner or Super Admin can approve a user with the Admin role.'
      });
      return;
    }

    const joinReq = await db.findOrgJoinRequestById(requestId);
    if (!joinReq || joinReq.organizationId !== req.organizationId) {
      res.status(404).json({ error: 'Not Found', message: 'Access request not found for this organization' });
      return;
    }

    if (joinReq.status !== 'PENDING') {
      res.status(409).json({
        error: 'Conflict',
        message: `This access request has already been ${joinReq.status.toLowerCase()}.`
      });
      return;
    }

    const org = await db.getOrganizationById(req.organizationId!);
    let profile = await db.findProfileByPhone(joinReq.phone);

    if (profile) {
      // Enforce 1-phone-1-org strictly
      const existingMems = await db.getUserMemberships(profile.id);
      const otherOrgMem = existingMems.find(m => m.isActive && m.organizationId !== req.organizationId);
      if (otherOrgMem) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number already belongs to another organization.'
        });
        return;
      }
      const alreadyHere = existingMems.find(m => m.organizationId === req.organizationId && m.isActive);
      if (alreadyHere) {
        const approved = await db.approveOrgJoinRequest(requestId, {
          userId: profile.id,
          assignedRole: alreadyHere.role,
          reviewedBy: req.user!.id
        });
        res.json({ success: true, request: approved, membership: alreadyHere });
        return;
      }
    } else {
      const phoneDigits = joinReq.phone.replace(/\D/g, '');
      const cleanEmail = joinReq.email
        ? joinReq.email.toLowerCase().trim()
        : `wa_${phoneDigits}@${org?.slug || 'teletrack'}.local`;

      // Guard against duplicate email across users
      const existingEmail = await db.findProfileByEmail(cleanEmail);
      if (existingEmail) {
        res.status(409).json({
          error: 'Conflict',
          message: 'The email associated with this request already belongs to another user.'
        });
        return;
      }

      const tempPw = generateTempPassword(16);
      const passwordHash = await bcrypt.hash(tempPw, 10);
      let supabaseUserId: string | undefined;

      if (isSupabaseAuthEnabled() && !cleanEmail.endsWith('.local')) {
        const supaCreate = await createSupabaseAuthUser({
          email: cleanEmail,
          password: tempPw,
          fullName: joinReq.fullName,
          phone: joinReq.phone,
          metadata: { role, organization_id: req.organizationId, org_code: org?.orgCode }
        });
        if (supaCreate.ok && supaCreate.userId) {
          supabaseUserId = supaCreate.userId;
        }
      }

      profile = await db.createProfile({
        email: cleanEmail,
        username: `wa_${phoneDigits.slice(-10)}`,
        fullName: joinReq.fullName,
        phone: joinReq.phone,
        phoneVerified: true,
        mfaEnabled: true,
        supabaseUserId,
        passwordHash
      });
    }

    const assignedRole: UserRole = (role as UserRole) || 'EXECUTIVE';
    const membership = await db.createMembership({
      organizationId: req.organizationId!,
      userId: profile.id,
      role: assignedRole,
      teamId,
      employeeCode: employeeCode || `WA-${joinReq.phone.replace(/\D/g, '').slice(-4)}`
    });

    const approved = await db.approveOrgJoinRequest(requestId, {
      userId: profile.id,
      assignedRole,
      reviewedBy: req.user!.id
    });

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'ORG_JOIN_REQUEST_APPROVED',
      resourceType: 'org_join_requests',
      resourceId: requestId,
      ipAddress: req.ip,
      details: { userId: profile.id, assignedRole, fullName: joinReq.fullName }
    });

    res.json({
      success: true,
      request: approved,
      membership: {
        ...membership,
        user: stripPasswordHash(profile)
      }
    });
  })
);

/**
 * POST /api/v1/employees/join-requests/:requestId/reject
 */
employeeRouter.post(
  '/join-requests/:requestId/reject',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(rejectJoinRequestSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { requestId } = req.params;
    const { reason } = req.body;
    const db = getDatabase();

    const joinReq = await db.findOrgJoinRequestById(requestId);
    if (!joinReq || joinReq.organizationId !== req.organizationId) {
      res.status(404).json({ error: 'Not Found', message: 'Access request not found for this organization' });
      return;
    }

    const rejected = await db.rejectOrgJoinRequest(requestId, {
      reviewedBy: req.user!.id,
      reason: reason?.trim() || undefined
    });
    if (!rejected) {
      res.status(409).json({ error: 'Conflict', message: 'Access request is no longer pending' });
      return;
    }

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'ORG_JOIN_REQUEST_REJECTED',
      resourceType: 'org_join_requests',
      resourceId: requestId,
      ipAddress: req.ip,
      details: { reason }
    });

    res.json({ success: true, request: rejected });
  })
);

employeeRouter.post(
  '/invitations',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  validateBody(inviteEmployeeSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { fullName, username, email, phone, role, teamId, employeeCode, password, mfaEnabled } = req.body;
    const db = getDatabase();
    const org = await db.getOrganizationById(req.organizationId!);

    // Enforce strict 4-tier hierarchy: only ORG_OWNER or SUPER_ADMIN can assign ORG_ADMIN
    if (role === 'ORG_ADMIN' && !isOwnerRole(req)) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only an Organization Owner or Super Admin can create an Organization Admin.'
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
      // Enforce 1-phone-1-org: reject if phone already belongs to another user
      const phoneOwner = await db.findProfileByPhone(parsed);
      if (phoneOwner && phoneOwner.email.toLowerCase() !== (email || '').toLowerCase().trim()) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number is already registered with another user/organization. One phone number can belong to only one organization.'
        });
        return;
      }
      normalizedPhone = parsed;
    }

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

      let supabaseUserId: string | undefined;
      if (isSupabaseAuthEnabled()) {
        const supaCreate = await createSupabaseAuthUser({
          email: cleanEmail,
          password: tempPw,
          fullName,
          phone: normalizedPhone,
          metadata: { role, organization_id: req.organizationId, org_code: org?.orgCode }
        });
        if (supaCreate.ok && supaCreate.userId) {
          supabaseUserId = supaCreate.userId;
        }
      }

      profile = await db.createProfile({
        email: cleanEmail,
        username: finalUsername,
        fullName,
        phone: normalizedPhone,
        mfaEnabled: mfaEnabled ?? Boolean(normalizedPhone),
        supabaseUserId,
        passwordHash
      });
    } else {
      if (profile.isSuperAdmin && !req.user?.isSuperAdmin) {
        res.status(403).json({ error: 'Forbidden', message: 'Cannot invite platform super administrator into org' });
        return;
      }
      if (normalizedPhone && !profile.phone) {
        profile = (await db.updateProfile(profile.id, { phone: normalizedPhone })) || profile;
      }
    }

    const existingMembership = await db.getMembership(req.organizationId!, profile.id);
    if (existingMembership) {
      res.status(409).json({ error: 'Conflict', message: 'User is already an employee in this organization' });
      return;
    }

    // Enforce single-org membership: a user/phone can belong to only one organization
    const userMemberships = await db.getUserMemberships(profile.id);
    const belongsToOtherOrg = userMemberships.some(m => m.isActive && m.organizationId !== req.organizationId);
    if (belongsToOtherOrg) {
      res.status(409).json({
        error: 'Conflict',
        message: 'This user already belongs to another organization. One user/phone can be part of only one organization.'
      });
      return;
    }

    const assignedRole: UserRole = (role as UserRole) || 'EXECUTIVE';
    const membership = await db.createMembership({
      organizationId: req.organizationId!,
      userId: profile.id,
      role: assignedRole,
      teamId,
      employeeCode: employeeCode || finalUsername.toUpperCase()
    });

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'EMPLOYEE_INVITED',
      resourceType: 'organization_memberships',
      resourceId: membership.id,
      details: { email: cleanEmail, username: finalUsername, role: assignedRole, teamId, isNewProfile }
    });

    const { webPortalUrl, apiUrl } = getPublicUrls();

    res.status(201).json({
      ...membership,
      user: stripPasswordHash(profile),
      credentials: {
        username: finalUsername,
        email: cleanEmail,
        phone: profile.phone,
        ...(generatedPassword ? { password: generatedPassword } : {}),
        orgCode: org?.orgCode || '',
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
    const { role, teamId, employeeCode, phone, mfaEnabled, password, isActive } = req.body;
    const db = getDatabase();

    const members = await db.getOrgMembers(req.organizationId!);
    const targetMember = members.find(m => m.id === membershipId);
    if (!targetMember) {
      res.status(404).json({ error: 'Not Found', message: 'Employee membership not found in this organization' });
      return;
    }

    // Strict role hierarchy: only ORG_OWNER or SUPER_ADMIN can assign or modify ORG_OWNER / ORG_ADMIN
    if (
      (targetMember.role === 'ORG_OWNER' || targetMember.role === 'ORG_ADMIN') &&
      !isOwnerRole(req)
    ) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only an Organization Owner or Super Admin can modify an Owner or Admin account.'
      });
      return;
    }

    if ((role === 'ORG_OWNER' || role === 'ORG_ADMIN') && !isOwnerRole(req)) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only an Organization Owner or Super Admin can assign the Owner or Admin role.'
      });
      return;
    }

    // Enforce 1-admin-1-org: cannot promote a user to ORG_OWNER if they already own another org
    if (role === 'ORG_OWNER') {
      const alreadyOwned = await db.findOwnedOrganizationByUserId(targetMember.userId);
      if (alreadyOwned && alreadyOwned.id !== req.organizationId) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This user already owns another organization. One admin can own only one organization.'
        });
        return;
      }
    }

    let normalizedPhone: string | undefined;
    if (phone !== undefined && String(phone).trim() !== '') {
      const parsed = normalizeE164Phone(phone);
      if (!parsed) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Phone number must be a valid E.164 mobile number (e.g. +919876543210)'
        });
        return;
      }
      const phoneOwner = await db.findProfileByPhone(parsed);
      if (phoneOwner && phoneOwner.id !== targetMember.userId) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number is already registered with another user/organization. One phone number can belong to only one organization.'
        });
        return;
      }
      normalizedPhone = parsed;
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

    const targetProfile = await db.findProfileById(updated.userId);

    if (normalizedPhone !== undefined || mfaEnabled !== undefined) {
      await db.updateProfile(updated.userId, {
        ...(normalizedPhone !== undefined ? { phone: normalizedPhone, phoneVerified: false } : {}),
        ...(mfaEnabled !== undefined ? { mfaEnabled } : {})
      });
      if (normalizedPhone && targetProfile?.supabaseUserId && isSupabaseAuthEnabled()) {
        await updateSupabaseAuthUser(targetProfile.supabaseUserId, { phone: normalizedPhone });
      }
    }

    if (password && password.trim()) {
      const check = await canResetUserPassword(req, updated.userId);
      if (!check.allowed) {
        res.status(403).json({ error: 'Forbidden', message: check.reason });
        return;
      }
      const passwordHash = await bcrypt.hash(password.trim(), 10);
      await db.updateProfilePassword(updated.userId, passwordHash);
      if (targetProfile?.supabaseUserId && isSupabaseAuthEnabled()) {
        await updateSupabaseAuthUser(targetProfile.supabaseUserId, { password: password.trim() });
      }
    }

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'EMPLOYEE_UPDATED',
      resourceType: 'organization_memberships',
      resourceId: membershipId,
      details: { role, teamId, employeeCode, phoneUpdated: Boolean(normalizedPhone), passwordReset: !!password }
    });

    const refreshedProfile = await db.findProfileById(updated.userId);
    res.json({
      ...updated,
      user: refreshedProfile ? stripPasswordHash(refreshedProfile) : undefined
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

    if ((member.role === 'ORG_OWNER' || member.role === 'ORG_ADMIN') && !isOwnerRole(req)) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only an Organization Owner or Super Admin can reset passwords for an Owner or Admin.'
      });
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

    const targetProfile = await db.findProfileById(member.userId);
    if (targetProfile?.supabaseUserId && isSupabaseAuthEnabled()) {
      await updateSupabaseAuthUser(targetProfile.supabaseUserId, { password: rawPassword });
    }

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
        phone: targetProfile?.phone,
        password: rawPassword,
        orgCode: org?.orgCode || '',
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
