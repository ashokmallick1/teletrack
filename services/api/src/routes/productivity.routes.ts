import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requireUserAuth, requireOrgMember, isElevatedRole } from '../middleware/auth';
import { asyncHandler, parseOptionalDate } from '../utils/security';

export const productivityRouter = Router();

productivityRouter.use(requireUserAuth, requireOrgMember);

productivityRouter.get(
  '/overview',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const { startDate, endDate, teamId } = req.query;

    const overview = await db.getProductivityOverview(
      req.organizationId!,
      parseOptionalDate(startDate),
      parseOptionalDate(endDate),
      typeof teamId === 'string' ? teamId : undefined
    );

    if (!isElevatedRole(req)) {
      const own = overview.employees.filter(e => e.employeeId === req.membership?.id);
      res.json({ ...overview, employees: own });
      return;
    }

    res.json(overview);
  })
);

productivityRouter.get(
  '/employee/:employeeId',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    if (!isElevatedRole(req) && req.params.employeeId !== req.membership?.id) {
      res.status(403).json({ error: 'Forbidden', message: 'You may only view your own productivity records' });
      return;
    }

    const db = getDatabase();
    const { startDate, endDate } = req.query;

    const summary = await db.getEmployeeProductivity(
      req.organizationId!,
      req.params.employeeId,
      parseOptionalDate(startDate),
      parseOptionalDate(endDate)
    );

    if (!summary) {
      res.status(404).json({ error: 'Not Found', message: 'Employee productivity records not found' });
      return;
    }

    res.json(summary);
  })
);
