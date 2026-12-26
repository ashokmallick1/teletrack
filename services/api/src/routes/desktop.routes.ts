import { Router, Request, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole, requireDesktopAuth, isElevatedRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler } from '../utils/security';
import { verifyUserPassword } from './auth.routes';
import { DesktopEnrollmentResponse } from '@teletrack/shared-types';

export const desktopRouter = Router();

const enrollDesktopSchema = z.object({
  email: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
  orgCode: z.string().max(80).optional(),
  hostname: z.string().min(2).max(160),
  osName: z.string().max(80).default('Windows'),
  osVersion: z.string().max(120).default('Windows 11 / 10'),
  appVersion: z.string().max(40).default('1.0.0')
});

const ingestActivitySchema = z.object({
  clientTimestamp: z.string(),
  workStatus: z.enum(['WORKING', 'IDLE', 'ON_BREAK', 'OFFLINE']).default('WORKING'),
  currentApp: z.string().max(200).optional(),
  currentWindowTitle: z.string().max(512).optional(),
  slots: z.array(z.object({
    startedAt: z.string(),
    durationSeconds: z.number().int().min(1).max(3600),
    processName: z.string().max(200),
    windowTitle: z.string().max(512).default(''),
    category: z.enum(['PRODUCTIVE', 'UNPRODUCTIVE', 'NEUTRAL']).default('NEUTRAL'),
    isIdle: z.boolean().default(false),
    idleSeconds: z.number().int().min(0).max(86400).default(0)
  })).max(1000).default([])
});

const clockEventSchema = z.object({
  type: z.enum(['CLOCK_IN', 'CLOCK_OUT', 'BREAK_START', 'BREAK_END']),
  note: z.string().max(500).optional()
});

// Employee registers their desktop machine (must already belong to the target organization)
desktopRouter.post(
  '/enroll',
  validateBody(enrollDesktopSchema),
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
      const mem = memberships.find(m => m.organizationId === targetOrg.id && m.isActive);
      if (!mem && !profile.isSuperAdmin) {
        res.status(403).json({
          error: 'Forbidden',
          message: 'You are not a member of this organization. Ask your administrator for an invitation.'
        });
        return;
      }
      activeMembership = mem || activeMembership;
    }

    if (!activeMembership) {
      res.status(403).json({ error: 'Forbidden', message: 'User does not belong to any active organization' });
      return;
    }

    const org = await db.getOrganizationById(activeMembership.organizationId);
    if (!org) {
      res.status(404).json({ error: 'Not Found', message: 'Organization not found' });
      return;
    }

    const desktop = await db.registerDesktopDevice({
      organizationId: org.id,
      employeeId: activeMembership.id,
      hostname: data.hostname,
      osName: data.osName,
      osVersion: data.osVersion,
      appVersion: data.appVersion
    });

    const plainApiKey = `dsk_${crypto.randomBytes(32).toString('hex')}`;
    const apiKeyHash = crypto.createHash('sha256').update(plainApiKey).digest('hex');
    const sessionExpiresAt = new Date(Date.now() + 365 * 86400000);

    await db.createDesktopDeviceSession(desktop.id, apiKeyHash, sessionExpiresAt);

    await db.createAuditLog({
      organizationId: org.id,
      actorId: profile.id,
      action: 'DESKTOP_ENROLLED',
      resourceType: 'desktop_devices',
      resourceId: desktop.id,
      details: { hostname: data.hostname, os: data.osName }
    });

    const response: DesktopEnrollmentResponse = {
      deviceApiKey: plainApiKey,
      deviceId: desktop.id,
      organizationId: org.id,
      organizationName: org.name,
      employeeId: activeMembership.id,
      employeeName: profile.fullName || 'Employee',
      syncIntervalSeconds: 30
    };

    res.status(201).json(response);
  })
);

// Desktop client uploads telemetry activity slots in background batches
desktopRouter.post(
  '/activity',
  requireDesktopAuth,
  validateBody(ingestActivitySchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { slots, workStatus, currentApp, currentWindowTitle } = req.body;
    const db = getDatabase();
    const { organizationId, employeeId, id: deviceId } = req.desktopDevice!;

    const result = await db.ingestDesktopActivity(organizationId, deviceId, employeeId, slots);
    await db.updateDesktopDeviceStatus(deviceId, workStatus, currentApp, currentWindowTitle);

    res.json({
      success: true,
      inserted: result.inserted,
      serverTimestamp: new Date().toISOString()
    });
  })
);

// Desktop client records Clock In, Clock Out, or Break
desktopRouter.post(
  '/clock',
  requireDesktopAuth,
  validateBody(clockEventSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { type, note } = req.body;
    const db = getDatabase();
    const { organizationId, employeeId, id: deviceId } = req.desktopDevice!;

    const event = await db.recordDesktopClockEvent({
      organizationId,
      employeeId,
      deviceId,
      type,
      note
    });

    res.json({
      success: true,
      event
    });
  })
);

// Admin lists enrolled desktop machines (employees see only their own)
desktopRouter.get(
  '/devices',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const devices = await db.getDesktopDevices(req.organizationId!);
    const scoped = isElevatedRole(req)
      ? devices
      : devices.filter(d => d.employeeId === req.membership?.id);
    res.json(scoped);
  })
);

// Admin revokes a desktop machine
desktopRouter.post(
  '/devices/:deviceId/revoke',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const device = await db.getDesktopDeviceById(req.params.deviceId);
    if (!device || device.organizationId !== req.organizationId) {
      res.status(404).json({ error: 'Not Found', message: 'Desktop device not found in this organization' });
      return;
    }
    await db.revokeDesktopDevice(req.params.deviceId);
    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'DESKTOP_DEVICE_REVOKED',
      resourceType: 'desktop_devices',
      resourceId: req.params.deviceId
    });
    res.json({ success: true, message: 'Desktop device revoked successfully' });
  })
);

// Desktop agent heartbeat check
desktopRouter.get(
  '/me',
  requireDesktopAuth,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const dev = await db.getDesktopDeviceById(req.desktopDevice!.id);
    if (!dev) {
      res.status(404).json({ error: 'Not Found', message: 'Desktop device not found' });
      return;
    }
    res.json(dev);
  })
);
