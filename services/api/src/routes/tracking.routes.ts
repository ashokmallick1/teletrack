import { Router, Request, Response } from 'express';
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

export const trackingRouter = Router();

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
  photoUrl: z.string().max(1024).optional(),
  durationMinutes: z.number().int().min(0).max(1440).optional()
});

/**
 * Resolve employeeId strictly scoped to the caller's role & organization.
 * Devices and EMPLOYEE role callers may only act on their own employeeId.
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
    res.json({ success: true, data: visits });
  })
);
