import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, requireRole } from '../middleware/auth';
import { asyncHandler, clampPagination } from '../utils/security';

export const auditRouter = Router();

auditRouter.get(
  '/',
  requireUserAuth,
  requireOrgMember,
  requireRole(['ORG_OWNER', 'ORG_ADMIN']),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { page, pageSize } = clampPagination(req.query.page, req.query.pageSize, 20, 100);
    const logs = await db.getAuditLogs(req.organizationId!, page, pageSize);
    res.json(logs);
  })
);
