import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { z } from 'zod';
import { getDatabase } from '../db';
import {
  requireDeviceOrUserAuth,
  requireOrgMember,
  requireUserAuth,
  isElevatedRole
} from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler } from '../utils/security';
import {
  createSupabaseSignedUrl,
  getSupabaseConfig,
  isSupabaseStorageEnabled,
  uploadToSupabaseStorage
} from '../services/supabase.service';

export const trackingRouter = Router();

const VISITS_UPLOADS_DIR = path.resolve(
  process.env.VISITS_UPLOADS_DIR || path.join(process.cwd(), 'uploads', 'visits')
);
if (!fs.existsSync(VISITS_UPLOADS_DIR)) {
  fs.mkdirSync(VISITS_UPLOADS_DIR, { recursive: true });
}

const ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

const uploadVisitPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    if (!ALLOWED_IMAGE_MIME[mime]) {
      cb(new Error('Only JPEG, PNG, and WebP images are supported for visit proof photos'));
      return;
    }
    cb(null, true);
  }
});

const latSchema = z.number().finite().min(-90).max(90);
const lngSchema = z.number().finite().min(-180).max(180);

const checkInOutSchema = z.object({
  employeeId: z.guid().optional(),
  latitude: latSchema,
  longitude: lngSchema,
  address: z.string().max(400).optional(),
  batteryLevel: z.number().finite().min(0).max(100).optional(),
  isMock: z.boolean().optional(),
  remarks: z.string().max(1000).optional()
});

const pingItemSchema = z.object({
  latitude: latSchema,
  longitude: lngSchema,
  accuracy: z.number().finite().min(0).max(10000).optional(),
  speed: z.number().finite().min(0).max(500).optional(),
  heading: z.number().finite().min(0).max(360).optional(),
  altitude: z.number().finite().min(-1000).max(20000).optional(),
  batteryLevel: z.number().finite().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  isMockLocation: z.boolean().optional(),
  activityType: z.enum(['STILL', 'WALKING', 'IN_VEHICLE', 'UNKNOWN']).optional(),
  timestamp: z.string().optional(),
  address: z.string().max(400).optional()
});

const singlePingSchema = pingItemSchema.extend({
  employeeId: z.guid().optional()
});

const batchPingsSchema = z.object({
  employeeId: z.guid().optional(),
  pings: z.array(pingItemSchema).min(1).max(500)
});

const createVisitSchema = z.object({
  employeeId: z.guid().optional(),
  clientName: z.string().min(1).max(160),
  phoneNumber: z.string().max(40).optional(),
  companyName: z.string().max(160).optional(),
  visitTime: z.string().optional(),
  latitude: latSchema,
  longitude: lngSchema,
  address: z.string().max(400).optional(),
  outcome: z.enum(['INTERESTED', 'FOLLOW_UP_REQUIRED', 'CLOSED_WON', 'NOT_AVAILABLE', 'NOT_INTERESTED']),
  notes: z.string().max(2000).optional(),
  photoUrl: z.string().max(2048).optional(),
  photoStoragePath: z.string().max(512).optional(),
  durationMinutes: z.number().int().min(0).max(1440).optional()
});

/**
 * Resolve employeeId strictly scoped to the caller's role & organization.
 * Devices and EXECUTIVE / EMPLOYEE role callers may only act on their own employeeId.
 */
async function resolveTargetEmployeeId(
  req: Request,
  requestedEmployeeId?: string
): Promise<{ employeeId?: string; error?: string; status?: number }> {
  const orgId = req.device?.organizationId || req.organizationId!;
  if (req.device) {
    if (requestedEmployeeId && requestedEmployeeId !== req.device.employeeId) {
      return { error: 'Devices may only submit tracking data for their enrolled employee', status: 403 };
    }
    return { employeeId: req.device.employeeId };
  }

  const callerMembershipId = req.membership?.id;
  if (!requestedEmployeeId) {
    if (!callerMembershipId || callerMembershipId === 'super-admin-membership') {
      return { error: 'employeeId is required for this request', status: 400 };
    }
    return { employeeId: callerMembershipId };
  }

  if (requestedEmployeeId === callerMembershipId) {
    return { employeeId: requestedEmployeeId };
  }

  if (!isElevatedRole(req)) {
    return { error: 'You may only access or record your own tracking data', status: 403 };
  }

  const db = getDatabase();
  const members = await db.getOrgMembers(orgId);
  const exists = members.some(m => m.id === requestedEmployeeId);
  if (!exists) {
    return { error: 'Employee not found in this organization', status: 404 };
  }

  return { employeeId: requestedEmployeeId };
}

/**
 * GET /api/v1/tracking/live
 */
trackingRouter.get(
  '/live',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const orgId = req.organizationId!;
    const allAgents = await db.getLiveAgentLocations(orgId);
    const summary = await db.getFieldTrackingSummary(orgId);
    const agents = isElevatedRole(req)
      ? allAgents
      : allAgents.filter(a => a.employeeId === req.membership?.id);

    res.json({
      success: true,
      data: {
        summary: isElevatedRole(req)
          ? summary
          : {
              ...summary,
              totalFieldAgents: agents.length,
              activeOnDuty: agents.filter(a => a.attendanceStatus === 'CHECKED_IN').length,
              totalDistanceTraveledKm: agents.reduce((s, a) => s + a.todayDistanceKm, 0),
              totalClientVisits: agents.reduce((s, a) => s + a.todayVisitsCount, 0),
              agents
            },
        agents
      }
    });
  })
);

/**
 * GET /api/v1/tracking/summary
 */
trackingRouter.get(
  '/summary',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const summary = await db.getFieldTrackingSummary(req.organizationId!);
    res.json({ success: true, data: summary });
  })
);

/**
 * POST /api/v1/tracking/attendance/check-in (supports device API key OR user JWT)
 */
trackingRouter.post(
  '/attendance/check-in',
  requireDeviceOrUserAuth,
  validateBody(checkInOutSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const resolved = await resolveTargetEmployeeId(req, req.body.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const db = getDatabase();
    const orgId = req.device?.organizationId || req.organizationId!;
    const record = await db.recordAttendanceCheckIn({
      organizationId: orgId,
      employeeId: resolved.employeeId,
      latitude: req.body.latitude,
      longitude: req.body.longitude,
      address: req.body.address,
      batteryLevel: req.body.batteryLevel,
      isMock: Boolean(req.body.isMock),
      remarks: req.body.remarks
    });

    res.status(201).json({
      success: true,
      message: 'Check-in successful. Field tracking activated.',
      data: record
    });
  })
);

/**
 * POST /api/v1/tracking/attendance/check-out (supports device API key OR user JWT)
 */
trackingRouter.post(
  '/attendance/check-out',
  requireDeviceOrUserAuth,
  validateBody(checkInOutSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const resolved = await resolveTargetEmployeeId(req, req.body.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const db = getDatabase();
    const orgId = req.device?.organizationId || req.organizationId!;
    const record = await db.recordAttendanceCheckOut({
      organizationId: orgId,
      employeeId: resolved.employeeId,
      latitude: req.body.latitude,
      longitude: req.body.longitude,
      address: req.body.address,
      batteryLevel: req.body.batteryLevel,
      isMock: Boolean(req.body.isMock),
      remarks: req.body.remarks
    });

    res.json({
      success: true,
      message: 'Check-out successful. Shift duration and conveyance distance computed.',
      data: record
    });
  })
);

/**
 * GET /api/v1/tracking/attendance/history
 */
trackingRouter.get(
  '/attendance/history',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const requestedEmployeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    const employeeId = isElevatedRole(req) ? requestedEmployeeId : req.membership?.id;

    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;

    const records = await db.getAttendanceHistory(req.organizationId!, { employeeId, startDate, endDate });
    res.json({ success: true, data: records });
  })
);

/**
 * POST /api/v1/tracking/location/ping (supports device API key OR user JWT)
 */
trackingRouter.post(
  '/location/ping',
  requireDeviceOrUserAuth,
  validateBody(singlePingSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const resolved = await resolveTargetEmployeeId(req, req.body.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const db = getDatabase();
    const orgId = req.device?.organizationId || req.organizationId!;
    const { employeeId: _ignored, ...pingData } = req.body;
    const result = await db.recordLocationPings(orgId, resolved.employeeId, [pingData]);

    res.status(201).json({ success: true, data: result });
  })
);

/**
 * POST /api/v1/tracking/location/pings (batch upload, supports device API key OR user JWT)
 */
trackingRouter.post(
  '/location/pings',
  requireDeviceOrUserAuth,
  validateBody(batchPingsSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const resolved = await resolveTargetEmployeeId(req, req.body.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const db = getDatabase();
    const orgId = req.device?.organizationId || req.organizationId!;
    const result = await db.recordLocationPings(orgId, resolved.employeeId, req.body.pings);

    res.status(201).json({ success: true, data: result });
  })
);

/**
 * GET /api/v1/tracking/route/:employeeId
 */
trackingRouter.get(
  '/route/:employeeId',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const resolved = await resolveTargetEmployeeId(req, req.params.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const db = getDatabase();
    const dateStr = typeof req.query.date === 'string' ? req.query.date : undefined;
    const route = await db.getAgentRoute(req.organizationId!, resolved.employeeId, dateStr);
    res.json({ success: true, data: route });
  })
);

/**
 * POST /api/v1/tracking/visits/upload-photo
 * Upload a client visit proof photo to private Supabase Storage (or local fallback).
 */
trackingRouter.post(
  '/visits/upload-photo',
  requireDeviceOrUserAuth,
  uploadVisitPhoto.single('photo'),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    if (!req.file) {
      res.status(400).json({ error: 'Bad Request', message: 'Image file field "photo" is required' });
      return;
    }

    const resolved = await resolveTargetEmployeeId(req, req.body?.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const orgId = req.device?.organizationId || req.organizationId!;
    const mime = req.file.mimetype.toLowerCase();
    const ext = ALLOWED_IMAGE_MIME[mime] || '.jpg';
    const fileId = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;

    if (isSupabaseStorageEnabled()) {
      const { visitPhotosBucket } = getSupabaseConfig();
      const objectPath = `${orgId}/${resolved.employeeId}/${fileId}`;
      const uploadRes = await uploadToSupabaseStorage(visitPhotosBucket, objectPath, req.file.buffer, mime);
      if (uploadRes.ok && uploadRes.path) {
        const signedUrl = await createSupabaseSignedUrl(visitPhotosBucket, uploadRes.path, 300);
        res.status(201).json({
          success: true,
          storage: 'supabase',
          photoStoragePath: uploadRes.path,
          photoUrl: signedUrl || undefined
        });
        return;
      }
    }

    const localName = `visit_${orgId}_${fileId}`;
    const localPath = path.join(VISITS_UPLOADS_DIR, localName);
    fs.writeFileSync(localPath, req.file.buffer);
    res.status(201).json({
      success: true,
      storage: 'local',
      photoStoragePath: localName,
      photoUrl: `/api/v1/tracking/visits/photo/${encodeURIComponent(localName)}`
    });
  })
);

/**
 * GET /api/v1/tracking/visits/photo/:filename
 * Tenant-scoped access to locally stored visit proof photos.
 */
trackingRouter.get(
  '/visits/photo/:filename',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const safeName = path.basename(req.params.filename || '');
    if (!safeName || safeName !== req.params.filename || !safeName.startsWith(`visit_${req.organizationId!}_`)) {
      res.status(403).json({ error: 'Forbidden', message: 'Access denied to this visit photo' });
      return;
    }
    const targetPath = path.resolve(VISITS_UPLOADS_DIR, safeName);
    if (!targetPath.startsWith(VISITS_UPLOADS_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Not Found', message: 'Visit photo not found' });
      return;
    }
    res.sendFile(targetPath);
  })
);

/**
 * POST /api/v1/tracking/visits (supports device API key OR user JWT)
 */
trackingRouter.post(
  '/visits',
  requireDeviceOrUserAuth,
  validateBody(createVisitSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const resolved = await resolveTargetEmployeeId(req, req.body.employeeId);
    if (!resolved.employeeId) {
      res.status(resolved.status || 403).json({ error: 'Forbidden', message: resolved.error });
      return;
    }

    const db = getDatabase();
    const orgId = req.device?.organizationId || req.organizationId!;
    const visit = await db.recordClientVisit({
      organizationId: orgId,
      employeeId: resolved.employeeId,
      clientName: req.body.clientName,
      phoneNumber: req.body.phoneNumber,
      companyName: req.body.companyName,
      visitTime: req.body.visitTime,
      latitude: req.body.latitude,
      longitude: req.body.longitude,
      address: req.body.address,
      outcome: req.body.outcome,
      notes: req.body.notes,
      photoUrl: req.body.photoUrl,
      photoStoragePath: req.body.photoStoragePath,
      durationMinutes: req.body.durationMinutes
    });

    res.status(201).json({ success: true, message: 'Client visit logged successfully.', data: visit });
  })
);

/**
 * GET /api/v1/tracking/visits
 */
trackingRouter.get(
  '/visits',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const requestedEmployeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    const employeeId = isElevatedRole(req) ? requestedEmployeeId : req.membership?.id;
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;

    const visits = await db.getClientVisits(req.organizationId!, { employeeId, date });

    if (isSupabaseStorageEnabled()) {
      const { visitPhotosBucket } = getSupabaseConfig();
      const enriched = await Promise.all(
        visits.map(async v => {
          if (v.photoStoragePath && v.photoStoragePath.includes('/')) {
            const signed = await createSupabaseSignedUrl(visitPhotosBucket, v.photoStoragePath, 300);
            if (signed) return { ...v, photoUrl: signed };
          }
          return v;
        })
      );
      res.json({ success: true, data: enriched });
      return;
    }

    res.json({ success: true, data: visits });
  })
);
