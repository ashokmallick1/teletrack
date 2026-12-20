import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, isElevatedRole } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler } from '../utils/security';

export const followUpRouter = Router();

followUpRouter.use(requireUserAuth, requireOrgMember);

const createFollowUpSchema = z.object({
  leadId: z.guid(),
  assignedEmployeeId: z.guid().optional(),
  title: z.string().min(2).max(200),
  notes: z.string().max(1000).optional(),
  scheduledAt: z.string().refine(v => !Number.isNaN(Date.parse(v)), 'Invalid scheduledAt timestamp')
});

const updateFollowUpSchema = z.object({
  title: z.string().min(2).max(200).optional(),
  notes: z.string().max(1000).optional(),
  scheduledAt: z.string().refine(v => !Number.isNaN(Date.parse(v)), 'Invalid scheduledAt timestamp').optional(),
  isCompleted: z.boolean().optional()
});

followUpRouter.get(
  '/',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const requestedEmp = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    const employeeId = isElevatedRole(req) ? requestedEmp : req.membership?.id;
    const tasks = await db.getFollowUps(req.organizationId!, employeeId);
    res.json(tasks);
  })
);

followUpRouter.post(
  '/',
  validateBody(createFollowUpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const lead = await db.getLeadById(req.organizationId!, req.body.leadId);
    if (!lead) {
      res.status(404).json({ error: 'Not Found', message: 'Lead not found in this organization' });
      return;
    }

    const assignee =
      isElevatedRole(req) && req.body.assignedEmployeeId
        ? req.body.assignedEmployeeId
        : req.membership?.id;

    if (!assignee || assignee === 'super-admin-membership') {
      res.status(400).json({ error: 'Bad Request', message: 'assignedEmployeeId is required' });
      return;
    }

    const task = await db.createFollowUp({
      organizationId: req.organizationId!,
      leadId: req.body.leadId,
      assignedEmployeeId: assignee,
      title: req.body.title,
      notes: req.body.notes,
      scheduledAt: req.body.scheduledAt
    });
    res.status(201).json(task);
  })
);

followUpRouter.patch(
  '/:taskId',
  validateBody(updateFollowUpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const updated = await db.updateFollowUp(req.organizationId!, req.params.taskId, req.body);
    if (!updated) {
      res.status(404).json({ error: 'Not Found', message: 'Follow-up task not found' });
      return;
    }
    res.json(updated);
  })
);

followUpRouter.delete(
  '/:taskId',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const deleted = await db.deleteFollowUp(req.organizationId!, req.params.taskId);
    if (!deleted) {
      res.status(404).json({ error: 'Not Found', message: 'Follow-up task not found' });
      return;
    }
    res.json({ success: true });
  })
);
