import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, isElevatedRole } from '../middleware/auth';
import { asyncHandler, parseOptionalDate } from '../utils/security';

export const analyticsRouter = Router();

analyticsRouter.use(requireUserAuth, requireOrgMember);

analyticsRouter.get(
  '/overview',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { startDate, endDate } = req.query as { startDate?: string; endDate?: string };
    const overview = await db.getAnalyticsOverview(
      req.organizationId!,
      parseOptionalDate(startDate),
      parseOptionalDate(endDate)
    );
    res.json(overview);
  })
);

analyticsRouter.get(
  '/calls',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { startDate, endDate } = req.query as { startDate?: string; endDate?: string };
    const trends = await db.getDailyTrends(
      req.organizationId!,
      parseOptionalDate(startDate),
      parseOptionalDate(endDate)
    );
    res.json(trends);
  })
);

analyticsRouter.get(
  '/employees',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { startDate, endDate } = req.query as { startDate?: string; endDate?: string };
    const performance = await db.getEmployeePerformance(
      req.organizationId!,
      parseOptionalDate(startDate),
      parseOptionalDate(endDate)
    );
    res.json(performance);
  })
);

analyticsRouter.get(
  '/sync-health',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const health = await db.getDeviceSyncHealth(req.organizationId!);
    res.json(health);
  })
);

analyticsRouter.get(
  '/reports',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { startDate, endDate, employeeId, teamId } = req.query as {
      startDate?: string;
      endDate?: string;
      employeeId?: string;
      teamId?: string;
    };
    const scopedEmployeeId = isElevatedRole(req) ? employeeId : req.membership?.id;
    const report = await db.getAdvancedAnalytics(req.organizationId!, {
      startDate: parseOptionalDate(startDate),
      endDate: parseOptionalDate(endDate),
      employeeId: scopedEmployeeId,
      teamId
    });
    res.json(report);
  })
);
