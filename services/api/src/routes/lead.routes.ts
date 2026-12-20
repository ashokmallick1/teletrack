import { Router, Request, Response } from 'express';
import { z } from 'zod';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireDeviceAuth, isElevatedRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, clampPagination } from '../utils/security';
import { LeadStatus } from '@teletrack/shared-types';

export const leadRouter = Router();

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 } // 5 MB max
});

const VALID_LEAD_STATUSES = new Set<LeadStatus>(['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST']);

// Device gets assigned leads for telecaller handset
leadRouter.get(
  '/assigned',
  requireDeviceAuth,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const device = req.device!;

    const results = await db.getLeads(device.organizationId, {
      assignedEmployeeId: device.employeeId,
      pageSize: 100
    });

    res.json(results.data);
  })
);

const createLeadSchema = z.object({
  name: z.string().min(2).max(160),
  phoneNumber: z.string().min(5).max(40),
  email: z.string().email().max(200).optional(),
  company: z.string().max(160).optional(),
  status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST']).optional(),
  source: z.string().max(80).optional(),
  assignedEmployeeId: z.guid().optional(),
  followUpAt: z.string().optional()
});

const updateLeadSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  phoneNumber: z.string().min(5).max(40).optional(),
  email: z.string().email().max(200).optional(),
  company: z.string().max(160).optional(),
  status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST']).optional(),
  source: z.string().max(80).optional(),
  assignedEmployeeId: z.guid().nullable().optional(),
  followUpAt: z.string().nullable().optional()
});

const addNoteSchema = z.object({
  note: z.string().min(1).max(4000)
});

leadRouter.get(
  '/',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { page, pageSize, status, assignedEmployeeId, search } = req.query as Record<string, string>;
    const pagination = clampPagination(page, pageSize, 20, 100);
    const scopedAssignee = isElevatedRole(req) ? assignedEmployeeId : req.membership?.id;

    const results = await db.getLeads(req.organizationId!, {
      page: pagination.page,
      pageSize: pagination.pageSize,
      status: status && VALID_LEAD_STATUSES.has(status as LeadStatus) ? (status as LeadStatus) : undefined,
      assignedEmployeeId: scopedAssignee,
      search
    });

    res.json(results);
  })
);

leadRouter.post(
  '/',
  requireUserAuth,
  requireOrgMember,
  validateBody(createLeadSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    if (req.body.assignedEmployeeId) {
      const members = await db.getOrgMembers(req.organizationId!);
      if (!members.some(m => m.id === req.body.assignedEmployeeId)) {
        res.status(400).json({ error: 'Bad Request', message: 'assignedEmployeeId does not belong to this organization' });
        return;
      }
    }

    const lead = await db.createLead({
      ...req.body,
      organizationId: req.organizationId!
    });

    await db.createAuditLog({
      organizationId: req.organizationId!,
      actorId: req.user!.id,
      action: 'LEAD_CREATED',
      resourceType: 'leads',
      resourceId: lead.id,
      details: { name: lead.name, phone: lead.phoneNumber }
    });

    res.status(201).json(lead);
  })
);

leadRouter.patch(
  '/:leadId',
  requireUserAuth,
  requireOrgMember,
  validateBody(updateLeadSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    if (req.body.assignedEmployeeId) {
      const members = await db.getOrgMembers(req.organizationId!);
      if (!members.some(m => m.id === req.body.assignedEmployeeId)) {
        res.status(400).json({ error: 'Bad Request', message: 'assignedEmployeeId does not belong to this organization' });
        return;
      }
    }

    try {
      const updated = await db.updateLead(req.organizationId!, req.params.leadId, req.body);
      res.json(updated);
    } catch (err: any) {
      res.status(404).json({ error: 'Not Found', message: err.message });
    }
  })
);

leadRouter.post(
  '/:leadId/notes',
  requireUserAuth,
  requireOrgMember,
  validateBody(addNoteSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    try {
      const note = await db.createLeadNote(
        req.organizationId!,
        req.params.leadId,
        req.user!.id,
        req.body.note
      );
      res.status(201).json(note);
    } catch (err: any) {
      res.status(404).json({ error: 'Not Found', message: err.message });
    }
  })
);

leadRouter.get(
  '/:leadId/notes',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const lead = await db.getLeadById(req.organizationId!, req.params.leadId);
    if (!lead) {
      res.status(404).json({ error: 'Not Found', message: 'Lead not found in this organization' });
      return;
    }
    const notes = await db.getLeadNotes(req.params.leadId, req.organizationId!);
    res.json(notes);
  })
);

// Import leads via multipart file upload, raw text/csv body, or JSON { csv }
leadRouter.post(
  '/import',
  requireUserAuth,
  requireOrgMember,
  csvUpload.single('file'),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    let csvData: string;

    if (req.file?.buffer) {
      csvData = req.file.buffer.toString('utf8');
    } else if (typeof req.body === 'string') {
      csvData = req.body;
    } else if (typeof req.body?.csv === 'string') {
      csvData = req.body.csv;
    } else {
      res.status(400).json({ error: 'Bad Request', message: 'Missing CSV body or file upload' });
      return;
    }

    try {
      const records = parse(csvData, {
        columns: true,
        skip_empty_lines: true,
        trim: true
      }) as Record<string, string>[];

      if (records.length > 5000) {
        res.status(400).json({ error: 'Bad Request', message: 'Maximum 5,000 leads per CSV import' });
        return;
      }

      let inserted = 0;
      let errors = 0;

      for (const row of records) {
        const name = row.name || row.Name || row['Full Name'];
        const phone = row.phoneNumber || row.phone || row.Phone || row['Phone Number'];
        if (!name || !phone) {
          errors++;
          continue;
        }

        const rawStatus = String(row.status || 'NEW').toUpperCase() as LeadStatus;
        const status: LeadStatus = VALID_LEAD_STATUSES.has(rawStatus) ? rawStatus : 'NEW';

        try {
          await db.createLead({
            organizationId: req.organizationId!,
            name,
            phoneNumber: phone,
            email: row.email || row.Email || undefined,
            company: row.company || row.Company || undefined,
            status,
            source: row.source || 'CSV_IMPORT'
          });
          inserted++;
        } catch {
          errors++;
        }
      }

      res.json({ inserted, errors });
    } catch (err: any) {
      res.status(400).json({ error: 'CSV Parse Error', message: err.message });
    }
  })
);
