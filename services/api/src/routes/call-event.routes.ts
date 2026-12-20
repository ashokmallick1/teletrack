import { Router, Request, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { stringify } from 'csv-stringify/sync';
import { getDatabase } from '../db';
import {
  requireUserAuth,
  requireOrgMember,
  requireRole,
  requireDeviceOrUserAuth,
  isElevatedRole
} from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import {
  asyncHandler,
  clampPagination,
  escapeCsvCell,
  parseOptionalDate
} from '../utils/security';
import {
  IngestBatchRequest,
  IngestBatchResponse,
  CallDirection,
  CallOutcome,
  DataSource
} from '@teletrack/shared-types';

export const callEventRouter = Router();

const ingestCallEventItemSchema = z.object({
  sourceCallId: z.string().min(1).max(200),
  direction: z.enum(['INCOMING', 'OUTGOING', 'MISSED', 'REJECTED', 'UNKNOWN']),
  durationSeconds: z.number().int().min(0).max(86400),
  startedAt: z.string().refine(v => !Number.isNaN(Date.parse(v)), 'Invalid startedAt timestamp'),
  endedAt: z.string().refine(v => !Number.isNaN(Date.parse(v)), 'Invalid endedAt timestamp').optional(),
  outcome: z.enum(['ANSWERED', 'MISSED', 'REJECTED', 'BUSY', 'FAILED', 'UNKNOWN']),
  outcomeConfidence: z.number().min(0).max(1).optional(),
  phoneNumber: z.string().min(2).max(40),
  simSlot: z.number().int().min(0).max(4).optional(),
  simCarrier: z.string().max(80).optional(),
  phoneAccount: z.string().max(120).optional(),
  dataSource: z.enum(['NATIVE_CALL_LOG', 'MANUAL_ENTRY', 'CSV_IMPORT', 'TELEPHONY_API']),
  metadata: z.record(z.string(), z.unknown()).optional()
});

const ingestBatchSchema = z.object({
  clientTimestamp: z.string(),
  events: z.array(ingestCallEventItemSchema).max(1000)
});

// Ingest batch of call events from Android device or manual portal
callEventRouter.post(
  '/batch',
  requireDeviceOrUserAuth,
  validateBody(ingestBatchSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const body: IngestBatchRequest = req.body;

    let orgId: string;
    let deviceId: string;
    let employeeId: string;

    if (req.device) {
      orgId = req.device.organizationId;
      deviceId = req.device.id;
      employeeId = req.device.employeeId;
    } else if (req.membership && req.organizationId) {
      orgId = req.organizationId;
      const devices = await db.getDevices(orgId);
      const fallbackDevice = devices.find(d => d.employeeId === req.membership!.id) || devices[0];
      deviceId = fallbackDevice ? fallbackDevice.id : crypto.randomUUID();
      employeeId = req.membership.id;
    } else {
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
      return;
    }

    const batchId = crypto.randomUUID();
    const parsedClientTime = new Date(body.clientTimestamp || Date.now());
    const clientTime = Number.isNaN(parsedClientTime.getTime()) ? new Date() : parsedClientTime;

    const parsedEvents = body.events.map(evt => ({
      sourceCallId: evt.sourceCallId,
      direction: evt.direction as CallDirection,
      durationSeconds: evt.durationSeconds,
      startedAt: new Date(evt.startedAt),
      endedAt: evt.endedAt ? new Date(evt.endedAt) : undefined,
      outcome: evt.outcome as CallOutcome,
      outcomeConfidence: evt.outcomeConfidence ?? 1.0,
      rawPhoneNumber: evt.phoneNumber,
      simSlot: evt.simSlot,
      simCarrier: evt.simCarrier,
      phoneAccount: evt.phoneAccount,
      dataSource: evt.dataSource as DataSource,
      metadata: evt.metadata
    }));

    const result = await db.ingestCallEvents(orgId, deviceId, employeeId, batchId, parsedEvents);

    await db.createSyncBatch({
      id: batchId,
      organizationId: orgId,
      deviceId,
      receivedCount: body.events.length,
      insertedCount: result.inserted,
      duplicateCount: result.duplicates,
      errorCount: result.errors,
      status: result.errors > 0 ? (result.inserted > 0 ? 'PARTIAL' : 'FAILED') : 'SUCCESS',
      clientTimestamp: clientTime
    });

    if (req.device) {
      await db.updateDeviceSync(deviceId, true);
    }

    const response: IngestBatchResponse = {
      batchId,
      totalReceived: body.events.length,
      inserted: result.inserted,
      duplicates: result.duplicates,
      errors: result.errors,
      serverTimestamp: new Date().toISOString()
    };

    res.status(200).json(response);
  })
);

// Clear initial seeded demo calls (admin/owner only)
callEventRouter.post(
  '/clear-demo',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const deleted = await db.clearDemoCalls(req.organizationId!);
    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'DEMO_CALLS_CLEARED',
      resourceType: 'call_events',
      details: { deletedCount: deleted }
    });
    res.status(200).json({ message: `Deleted ${deleted} demo call(s)`, deletedCount: deleted });
  })
);

// Export calls to CSV (registered BEFORE /:eventId to avoid route shadowing)
callEventRouter.get(
  '/export/csv',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { employeeId, teamId, deviceId, direction, outcome, startDate, endDate, search } = req.query as Record<string, string>;
    const scopedEmployeeId = isElevatedRole(req) ? employeeId : req.membership?.id;

    const results = await db.getCallEvents(req.organizationId!, {
      page: 1,
      pageSize: 10000,
      employeeId: scopedEmployeeId,
      teamId,
      deviceId,
      direction: direction as CallDirection,
      outcome: outcome as CallOutcome,
      startDate: parseOptionalDate(startDate),
      endDate: parseOptionalDate(endDate),
      search
    });

    const records = results.data.map(c => ({
      'Event ID': escapeCsvCell(c.id),
      'Timestamp': escapeCsvCell(c.startedAt),
      'Employee': escapeCsvCell(c.employeeName || 'Unknown'),
      'Team': escapeCsvCell(c.teamName || 'Unassigned'),
      'Device': escapeCsvCell(c.deviceName || 'Unknown'),
      'Direction': escapeCsvCell(c.direction),
      'Outcome': escapeCsvCell(c.outcome),
      'Duration (Seconds)': c.durationSeconds,
      'Phone Number': escapeCsvCell(c.displayPhoneNumber),
      'Carrier': escapeCsvCell(c.simCarrier || 'N/A'),
      'SIM Slot': c.simSlot !== undefined ? c.simSlot : 'N/A',
      'Lead Associated': escapeCsvCell(c.leadName || 'None'),
      'Data Source': escapeCsvCell(c.dataSource)
    }));

    const csv = stringify(records, { header: true });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="call_records_${Date.now()}.csv"`);
    res.send(csv);
  })
);

// Get paginated call history
callEventRouter.get(
  '/',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const {
      page,
      pageSize,
      employeeId,
      teamId,
      deviceId,
      direction,
      outcome,
      startDate,
      endDate,
      search
    } = req.query as Record<string, string>;

    const pagination = clampPagination(page, pageSize, 20, 100);
    const scopedEmployeeId = isElevatedRole(req) ? employeeId : req.membership?.id;

    const results = await db.getCallEvents(req.organizationId!, {
      page: pagination.page,
      pageSize: pagination.pageSize,
      employeeId: scopedEmployeeId,
      teamId,
      deviceId,
      direction: direction as CallDirection,
      outcome: outcome as CallOutcome,
      startDate: parseOptionalDate(startDate),
      endDate: parseOptionalDate(endDate),
      search
    });

    res.json(results);
  })
);

// Single call details
callEventRouter.get(
  '/:eventId',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const event = await db.getCallEventById(req.organizationId!, req.params.eventId);
    if (!event) {
      res.status(404).json({ error: 'Not Found', message: 'Call event not found' });
      return;
    }
    if (!isElevatedRole(req) && event.employeeId !== req.membership?.id) {
      res.status(403).json({ error: 'Forbidden', message: 'Access denied' });
      return;
    }
    res.json(event);
  })
);
