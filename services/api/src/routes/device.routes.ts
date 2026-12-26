import { Router, Request, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole, requireDeviceAuth, isElevatedRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, generateOrgCode, getPublicUrls, isEnvPreapprovedOrgEmail, normalizeE164Phone } from '../utils/security';
import { verifyUserPassword } from './auth.routes';
import { createSupabaseAuthUser, isSupabaseAuthEnabled } from '../services/supabase.service';
import { DeviceEnrollmentRequest, DeviceEnrollmentResponse } from '@teletrack/shared-types';

export const deviceRouter = Router();

const enrollmentTokenSchema = z.object({
  employeeId: z.guid()
});

const enrollDeviceSchema = z.object({
  enrollmentToken: z.string().min(8).max(128),
  deviceIdentifier: z.string().min(4).max(128),
  deviceName: z.string().min(2).max(120),
  model: z.string().min(1).max(120),
  manufacturer: z.string().min(1).max(120),
  osVersion: z.string().min(1).max(60),
  appVersion: z.string().min(1).max(40),
  permissionGranted: z.boolean(),
  simMetadata: z.object({
    carrierName: z.string().max(80).optional(),
    simCount: z.number().int().min(0).max(4).optional(),
    phoneAccountHandle: z.string().max(120).optional()
  }).optional()
});

// Admin generates enrollment token / QR code data
deviceRouter.post(
  '/enrollment-token',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN', 'MANAGER']),
  validateBody(enrollmentTokenSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { employeeId } = req.body;
    const db = getDatabase();

    // Ensure employee belongs to this organization
    const members = await db.getOrgMembers(req.organizationId!);
    const member = members.find(m => m.id === employeeId);
    if (!member) {
      res.status(404).json({ error: 'Not Found', message: 'Employee not found in this organization' });
      return;
    }

    const plainToken = `ENROLL-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
    const tokenHash = crypto.createHash('sha256').update(plainToken).digest('hex');
    const expiresAt = new Date(Date.now() + 48 * 3600000); // 48 hours validity

    await db.createEnrollmentToken(req.organizationId!, employeeId, tokenHash, expiresAt);

    const { apiUrl } = getPublicUrls();
    const qrData = JSON.stringify({
      token: plainToken,
      orgId: req.organizationId!,
      apiUrl
    });

    res.json({
      token: plainToken,
      qrData,
      expiresAt: expiresAt.toISOString()
    });
  })
);

// Device submits enrollment token to complete registration and receive device-scoped API key
deviceRouter.post(
  '/enroll',
  validateBody(enrollDeviceSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const data: DeviceEnrollmentRequest = req.body;
    const db = getDatabase();

    const tokenHash = crypto.createHash('sha256').update(data.enrollmentToken).digest('hex');
    const tokenData = await db.verifyAndConsumeEnrollmentToken(tokenHash);

    if (!tokenData) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid, used, or expired enrollment token' });
      return;
    }

    const { organizationId, employeeId } = tokenData;
    const org = await db.getOrganizationById(organizationId);
    const members = await db.getOrgMembers(organizationId);
    const employeeMember = members.find(m => m.id === employeeId);

    if (!org || !employeeMember) {
      res.status(404).json({ error: 'Not Found', message: 'Organization or employee record not found' });
      return;
    }

    const device = await db.registerDevice({
      organizationId,
      employeeId,
      deviceIdentifier: data.deviceIdentifier,
      deviceName: data.deviceName,
      model: data.model,
      manufacturer: data.manufacturer,
      osVersion: data.osVersion,
      appVersion: data.appVersion,
      permissionGranted: data.permissionGranted,
      simMetadata: data.simMetadata
    });

    const plainApiKey = `dev_${crypto.randomBytes(32).toString('hex')}`;
    const apiKeyHash = crypto.createHash('sha256').update(plainApiKey).digest('hex');
    const sessionExpiresAt = new Date(Date.now() + 365 * 86400000);

    await db.createDeviceSession(device.id, apiKeyHash, sessionExpiresAt);

    const response: DeviceEnrollmentResponse = {
      deviceApiKey: plainApiKey,
      deviceId: device.id,
      organizationId: org.id,
      organizationName: org.name,
      employeeId: employeeMember.id,
      employeeName: employeeMember.user?.fullName || 'Employee',
      syncIntervalMinutes: 15
    };

    res.status(201).json(response);
  })
);

const enrollLoginSchema = z.object({
  email: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
  orgCode: z.string().max(80).optional(),
  deviceIdentifier: z.string().min(4).max(128),
  deviceName: z.string().min(2).max(120),
  model: z.string().min(1).max(120),
  manufacturer: z.string().min(1).max(120),
  osVersion: z.string().min(1).max(60),
  appVersion: z.string().min(1).max(40),
  permissionGranted: z.boolean(),
  simMetadata: z.record(z.string(), z.unknown()).optional()
});

const enrollRegisterSchema = z.object({
  mode: z.enum(['CREATE_ORG', 'JOIN_ORG']).default('CREATE_ORG'),
  orgCode: z.string().max(80).optional(),
  organizationName: z.string().max(160).optional(),
  fullName: z.string().min(2).max(120),
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  phone: z.string().max(40).optional(),
  deviceIdentifier: z.string().min(4).max(128),
  deviceName: z.string().min(2).max(120),
  model: z.string().min(1).max(120),
  manufacturer: z.string().min(1).max(120),
  osVersion: z.string().min(1).max(60),
  appVersion: z.string().min(1).max(40),
  permissionGranted: z.boolean(),
  simMetadata: z.record(z.string(), z.unknown()).optional()
});

// Employee logs in directly from mobile app to enroll handset (must already be a member of the org)
deviceRouter.post(
  '/enroll-login',
  validateBody(enrollLoginSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const data = req.body;
    const db = getDatabase();

    const profile = await db.findProfileByIdentifier(data.email.trim());
    if (!profile) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid employee User ID/Email or password' });
      return;
    }

    const validPassword = await verifyUserPassword(profile, data.password);
    if (!validPassword) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid employee User ID/Email or password' });
      return;
    }

    const memberships = await db.getUserMemberships(profile.id);
    let activeMembership = memberships.find(m => m.isActive);

    if (data.orgCode && data.orgCode.trim()) {
      const targetOrg = await db.getOrganizationByCodeOrSlug(data.orgCode.trim());
      if (!targetOrg) {
        res.status(404).json({ error: 'Not Found', message: `Organization with ID/code "${data.orgCode}" not found` });
        return;
      }
      const existingMem = memberships.find(m => m.organizationId === targetOrg.id && m.isActive);
      if (!existingMem && !profile.isSuperAdmin) {
        res.status(403).json({
          error: 'Forbidden',
          message: 'You are not a member of this organization. Ask your admin to invite you or use an enrollment token.'
        });
        return;
      }
      activeMembership = existingMem || activeMembership;
    }

    if (!activeMembership) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'User does not belong to any active organization.'
      });
      return;
    }

    const org = await db.getOrganizationById(activeMembership.organizationId);
    if (!org) {
      res.status(404).json({ error: 'Not Found', message: 'Organization not found' });
      return;
    }

    const device = await db.registerDevice({
      organizationId: org.id,
      employeeId: activeMembership.id,
      deviceIdentifier: data.deviceIdentifier,
      deviceName: data.deviceName,
      model: data.model,
      manufacturer: data.manufacturer,
      osVersion: data.osVersion,
      appVersion: data.appVersion,
      permissionGranted: data.permissionGranted,
      simMetadata: data.simMetadata
    });

    const plainApiKey = `dev_${crypto.randomBytes(32).toString('hex')}`;
    const apiKeyHash = crypto.createHash('sha256').update(plainApiKey).digest('hex');
    const sessionExpiresAt = new Date(Date.now() + 365 * 86400000);

    await db.createDeviceSession(device.id, apiKeyHash, sessionExpiresAt);

    const response: DeviceEnrollmentResponse = {
      deviceApiKey: plainApiKey,
      deviceId: device.id,
      organizationId: org.id,
      organizationName: org.name,
      employeeId: activeMembership.id,
      employeeName: profile.fullName || 'Employee',
      syncIntervalMinutes: 15
    };

    res.status(201).json(response);
  })
);

// New organization creation from mobile app (joining an existing org requires an admin invite or enrollment token)
deviceRouter.post(
  '/enroll-register',
  validateBody(enrollRegisterSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const data = req.body;
    const db = getDatabase();
    const cleanEmail = data.email.toLowerCase().trim();

    if (data.mode === 'JOIN_ORG') {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Self-joining an existing organization by code is disabled. Ask your administrator for an invitation or enrollment QR token.'
      });
      return;
    }

    // Enforce the same pre-approved org admin email allowlist on mobile org registration
    const pendingAuth = await db.findPendingOrgAuthorization(cleanEmail);
    const envApproved = isEnvPreapprovedOrgEmail(cleanEmail);
    if (!pendingAuth && !envApproved) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'This email address is not pre-approved to register a new organization. Contact the TeleTrack Super Admin.'
      });
      return;
    }

    const finalOrgName = String(data.organizationName || pendingAuth?.organizationName || '').trim();
    if (finalOrgName.length < 2) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Company / Organization Name is required to create a new organization'
      });
      return;
    }

    const existingProfile = await db.findProfileByEmail(cleanEmail);
    if (existingProfile) {
      res.status(409).json({
        error: 'Conflict',
        message: 'Email is already registered. One admin can own only one organization.'
      });
      return;
    }

    const normalizedPhone = normalizeE164Phone(data.phone || pendingAuth?.phone) || undefined;
    if (normalizedPhone) {
      const phoneOwner = await db.findProfileByPhone(normalizedPhone);
      if (phoneOwner) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number is already part of another organization.'
        });
        return;
      }
    }
    let supabaseUserId: string | undefined;
    if (isSupabaseAuthEnabled()) {
      const supaRes = await createSupabaseAuthUser({
        email: cleanEmail,
        password: data.password,
        fullName: data.fullName.trim(),
        phone: normalizedPhone,
        metadata: { role: 'ORG_OWNER', organization_name: finalOrgName }
      });
      if (!supaRes.ok || !supaRes.userId) {
        res.status(502).json({
          error: 'Bad Gateway',
          message: supaRes.error || 'Failed to provision organization owner in Supabase Auth'
        });
        return;
      }
      supabaseUserId = supaRes.userId;
    }

    const baseSlug = finalOrgName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const existingSlug = await db.getOrganizationBySlug(baseSlug);
    const finalSlug = existingSlug ? `${baseSlug}-${Math.floor(1000 + Math.random() * 9000)}` : baseSlug;

    const targetOrg = await db.createOrganization({
      name: finalOrgName,
      slug: finalSlug,
      orgCode: generateOrgCode(finalOrgName),
      adminEmail: cleanEmail,
      timezone: 'Asia/Kolkata',
      maxDevices: pendingAuth?.maxDevices ?? 25,
      requireMfa: true
    });

    const passwordHash = await bcrypt.hash(data.password, 10);
    const profile = await db.createProfile({
      email: cleanEmail,
      fullName: data.fullName.trim(),
      phone: normalizedPhone,
      mfaEnabled: Boolean(normalizedPhone),
      supabaseUserId,
      passwordHash
    });

    const membership = await db.createMembership({
      organizationId: targetOrg.id,
      userId: profile.id,
      role: 'ORG_OWNER'
    });

    if (pendingAuth) {
      await db.markOrgAuthorizationUsed(pendingAuth.id, targetOrg.id, targetOrg.orgCode);
    }

    const device = await db.registerDevice({
      organizationId: targetOrg.id,
      employeeId: membership.id,
      deviceIdentifier: data.deviceIdentifier,
      deviceName: data.deviceName,
      model: data.model,
      manufacturer: data.manufacturer,
      osVersion: data.osVersion,
      appVersion: data.appVersion,
      permissionGranted: data.permissionGranted,
      simMetadata: data.simMetadata
    });

    const plainApiKey = `dev_${crypto.randomBytes(32).toString('hex')}`;
    const apiKeyHash = crypto.createHash('sha256').update(plainApiKey).digest('hex');
    const sessionExpiresAt = new Date(Date.now() + 365 * 86400000);

    await db.createDeviceSession(device.id, apiKeyHash, sessionExpiresAt);

    await db.createAuditLog({
      organizationId: targetOrg.id,
      actorId: profile.id,
      action: 'ORG_AND_DEVICE_REGISTERED_MOBILE',
      resourceType: 'devices',
      resourceId: device.id,
      details: { email: cleanEmail, fullName: data.fullName, deviceName: data.deviceName, mode: data.mode }
    });

    const response: DeviceEnrollmentResponse = {
      deviceApiKey: plainApiKey,
      deviceId: device.id,
      organizationId: targetOrg.id,
      organizationName: targetOrg.name,
      employeeId: membership.id,
      employeeName: profile.fullName || data.fullName,
      syncIntervalMinutes: 15
    };

    res.status(201).json(response);
  })
);

// Device status / heartbeat endpoint for handset
deviceRouter.get(
  '/me',
  requireDeviceAuth,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const device = await db.getDeviceById(req.device!.id);
    if (!device) {
      res.status(404).json({ error: 'Not Found', message: 'Device not found' });
      return;
    }

    const org = await db.getOrganizationById(device.organizationId);
    const member = (await db.getOrgMembers(device.organizationId)).find(m => m.id === device.employeeId);

    res.json({
      deviceId: device.id,
      deviceName: device.deviceName,
      organizationId: device.organizationId,
      organizationName: org?.name || 'Company',
      employeeId: device.employeeId,
      employeeName: member?.user?.fullName || 'Employee',
      status: device.status,
      lastSyncAt: device.lastSyncAt,
      permissionGranted: device.permissionGranted
    });
  })
);

deviceRouter.get(
  '/',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const devices = await db.getDevices(req.organizationId!);
    const scoped = isElevatedRole(req)
      ? devices
      : devices.filter(d => d.employeeId === req.membership?.id);
    res.json(scoped);
  })
);

deviceRouter.get(
  '/:deviceId/status',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const device = await db.getDeviceById(req.params.deviceId);
    if (!device || device.organizationId !== req.organizationId) {
      res.status(404).json({ error: 'Not Found', message: 'Device not found' });
      return;
    }
    if (!isElevatedRole(req) && device.employeeId !== req.membership?.id) {
      res.status(403).json({ error: 'Forbidden', message: 'Access denied' });
      return;
    }
    res.json(device);
  })
);

deviceRouter.post(
  '/:deviceId/revoke',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const device = await db.getDeviceById(req.params.deviceId);
    if (!device || device.organizationId !== req.organizationId) {
      res.status(404).json({ error: 'Not Found', message: 'Device not found in this organization' });
      return;
    }

    await db.revokeDevice(req.params.deviceId);

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'DEVICE_REVOKED',
      resourceType: 'devices',
      resourceId: req.params.deviceId
    });

    res.json({ success: true, message: 'Device revoked successfully' });
  })
);
