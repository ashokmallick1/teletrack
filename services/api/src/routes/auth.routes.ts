import { Router, Request, Response } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDatabase } from '../db';
import { requireUserAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import { asyncHandler, getJwtSecret, stripPasswordHash } from '../utils/security';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().min(1).max(200),
  password: z.string().min(1).max(200)
});

const registerSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  fullName: z.string().min(2).max(120),
  organizationName: z.string().min(2).max(160).optional()
});

function sanitizeMemberships(memberships: any[]) {
  return memberships.map(m => ({
    ...m,
    user: m.user ? stripPasswordHash(m.user) : undefined
  }));
}

authRouter.post(
  '/login',
  validateBody(loginSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, password } = req.body;
    const db = getDatabase();

    const profile = await db.findProfileByIdentifier(email);
    if (!profile || !profile.passwordHash) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid User ID/Email or password' });
      return;
    }

    const isMatch = await bcrypt.compare(password, profile.passwordHash);
    if (!isMatch) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid User ID/Email or password' });
      return;
    }

    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
    const token = jwt.sign(
      {
        sub: profile.id,
        email: profile.email,
        fullName: profile.fullName,
        isSuperAdmin: profile.isSuperAdmin
      },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: '24h' }
    );

    res.json({
      token,
      user: stripPasswordHash(profile),
      memberships
    });
  })
);

authRouter.post(
  '/register',
  validateBody(registerSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, password, fullName, organizationName } = req.body;
    const db = getDatabase();

    const existing = await db.findProfileByEmail(email);
    if (existing) {
      res.status(409).json({ error: 'Conflict', message: 'Email is already registered' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const profile = await db.createProfile({
      email,
      fullName,
      passwordHash
    });

    let createdOrg;
    let membership;

    if (organizationName) {
      const slug = organizationName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      const existingOrg = await db.getOrganizationBySlug(slug);
      createdOrg = await db.createOrganization({
        name: organizationName,
        slug: existingOrg ? `${slug}-${Math.floor(1000 + Math.random() * 9000)}` : slug
      });

      membership = await db.createMembership({
        organizationId: createdOrg.id,
        userId: profile.id,
        role: 'ORG_OWNER'
      });
    }

    const token = jwt.sign(
      {
        sub: profile.id,
        email: profile.email,
        fullName: profile.fullName,
        isSuperAdmin: false
      },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: '24h' }
    );

    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));

    res.status(201).json({
      token,
      user: stripPasswordHash(profile),
      organization: createdOrg,
      membership,
      memberships
    });
  })
);

authRouter.get(
  '/me',
  requireUserAuth,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const db = getDatabase();
    const profile = await db.findProfileById(req.user!.id);
    if (!profile) {
      res.status(404).json({ error: 'Not Found', message: 'User not found' });
      return;
    }

    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
    res.json({
      user: stripPasswordHash(profile),
      memberships
    });
  })
);
