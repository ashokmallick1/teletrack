import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { getDatabase } from '../db';
import { UserRole, normalizeUserRole } from '@teletrack/shared-types';
import { getJwtSecret } from '../utils/security';
import { isSupabaseAuthEnabled, verifySupabaseAccessToken } from '../services/supabase.service';

export const JWT_SECRET = getJwtSecret();

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  isSuperAdmin: boolean;
}

export interface AuthenticatedDevice {
  id: string;
  organizationId: string;
  employeeId: string;
  deviceIdentifier: string;
  deviceName: string;
}

export interface AuthenticatedDesktopDevice {
  id: string;
  organizationId: string;
  employeeId: string;
  hostname: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      organizationId?: string;
      membership?: {
        id: string;
        role: UserRole;
        teamId?: string;
      };
      device?: AuthenticatedDevice;
      desktopDevice?: AuthenticatedDesktopDevice;
    }
  }
}

export async function requireUserAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized', message: 'Missing or malformed Authorization header' });
    return;
  }

  const token = authHeader.slice(7).trim();
  const db = getDatabase();

  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;

    // Never allow an unverified MFA challenge token to access authenticated routes
    if (payload.purpose && payload.purpose !== 'access') {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Two-factor verification must be completed before accessing this resource'
      });
      return;
    }

    const userId = String(payload.sub || payload.id || '');
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid token subject' });
      return;
    }
    const profile = await db.findProfileById(userId);
    if (!profile) {
      res.status(401).json({ error: 'Unauthorized', message: 'User profile not found' });
      return;
    }

    req.user = {
      id: profile.id,
      email: profile.email,
      fullName: profile.fullName,
      isSuperAdmin: profile.isSuperAdmin
    };
    next();
    return;
  } catch {
    // Fall through to optional Supabase Auth JWT verification when enabled
  }

  if (isSupabaseAuthEnabled()) {
    try {
      const supaUser = await verifySupabaseAccessToken(token);
      if (supaUser) {
        let profile = await db.findProfileBySupabaseUserId(supaUser.id);
        if (!profile) {
          profile = await db.findProfileByEmail(supaUser.email);
          if (profile && !profile.supabaseUserId) {
            await db.updateProfile(profile.id, { supabaseUserId: supaUser.id });
          }
        }
        if (profile) {
          req.user = {
            id: profile.id,
            email: profile.email,
            fullName: profile.fullName,
            isSuperAdmin: profile.isSuperAdmin
          };
          next();
          return;
        }
      }
    } catch {
      // fall through to 401
    }
  }

  res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired token' });
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || !req.user.isSuperAdmin) {
    res.status(403).json({
      error: 'Forbidden',
      message: 'Platform super administrator access required'
    });
    return;
  }
  next();
}

export async function requireOrgMember(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    return;
  }

  const headerOrgId = typeof req.headers['x-organization-id'] === 'string' ? req.headers['x-organization-id'].trim() : '';
  const paramOrgId = typeof req.params.organizationId === 'string' ? req.params.organizationId.trim() : '';
  const queryOrgId = typeof req.query.organizationId === 'string' ? req.query.organizationId.trim() : '';

  // Reject conflicting route param vs header org identifiers
  if (paramOrgId && headerOrgId && paramOrgId !== headerOrgId) {
    res.status(400).json({
      error: 'Bad Request',
      message: 'x-organization-id header does not match route organizationId parameter'
    });
    return;
  }

  const orgId = paramOrgId || headerOrgId || queryOrgId;
  if (!orgId) {
    res.status(400).json({ error: 'Bad Request', message: 'Missing organization identifier (x-organization-id header)' });
    return;
  }

  const db = getDatabase();
  const org = await db.getOrganizationById(orgId);
  if (!org) {
    res.status(404).json({ error: 'Not Found', message: 'Organization not found' });
    return;
  }

  // Super admins have universal access to existing organizations
  if (req.user.isSuperAdmin) {
    req.organizationId = orgId;
    req.membership = {
      id: 'super-admin-membership',
      role: 'SUPER_ADMIN' as UserRole
    };
    next();
    return;
  }

  const membership = await db.getMembership(orgId, req.user.id);
  if (!membership || !membership.isActive) {
    res.status(403).json({ error: 'Forbidden', message: 'You are not a member of this organization' });
    return;
  }

  req.organizationId = orgId;
  req.membership = {
    id: membership.id,
    role: membership.role,
    teamId: membership.teamId
  };
  next();
}

export function requireRole(allowedRoles: UserRole[]) {
  const normalizedAllowed = new Set(allowedRoles.map(normalizeUserRole));
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.user?.isSuperAdmin) {
      next();
      return;
    }

    if (!req.membership || !normalizedAllowed.has(normalizeUserRole(req.membership.role))) {
      res.status(403).json({
        error: 'Forbidden',
        message: `Requires one of roles: [${allowedRoles.join(', ')}]`
      });
      return;
    }
    next();
  };
}

export function isOwnerRole(req: Request): boolean {
  if (req.user?.isSuperAdmin) return true;
  return req.membership?.role === 'ORG_OWNER';
}

export function isElevatedRole(req: Request): boolean {
  if (req.user?.isSuperAdmin) return true;
  return req.membership?.role === 'ORG_OWNER' || req.membership?.role === 'ORG_ADMIN' || req.membership?.role === 'MANAGER';
}

export function isAdminRole(req: Request): boolean {
  if (req.user?.isSuperAdmin) return true;
  return req.membership?.role === 'ORG_OWNER' || req.membership?.role === 'ORG_ADMIN';
}

export function isExecutiveRole(req: Request): boolean {
  return !isElevatedRole(req);
}

export async function requireDeviceAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const apiKey = req.headers['x-device-api-key'] as string;
  if (!apiKey) {
    res.status(401).json({ error: 'Unauthorized', message: 'Missing x-device-api-key header' });
    return;
  }

  const apiKeyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const db = getDatabase();
  const device = await db.findDeviceByApiKeyHash(apiKeyHash);

  if (!device) {
    res.status(401).json({ error: 'Unauthorized', message: 'Invalid or revoked device API key' });
    return;
  }

  req.device = {
    id: device.id,
    organizationId: device.organizationId,
    employeeId: device.employeeId,
    deviceIdentifier: device.deviceIdentifier,
    deviceName: device.deviceName
  };
  req.organizationId = device.organizationId;
  next();
}

export async function requireDeviceOrUserAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const deviceKey = req.headers['x-device-api-key'];
  if (typeof deviceKey === 'string' && deviceKey.trim()) {
    return requireDeviceAuth(req, res, next);
  }
  return requireUserAuth(req, res, (err?: any) => {
    if (err) return next(err);
    requireOrgMember(req, res, next);
  });
}

export async function requireDesktopAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const apiKey = (req.headers['x-desktop-api-key'] || req.headers['x-device-api-key']) as string;
  if (!apiKey) {
    res.status(401).json({ error: 'Unauthorized', message: 'Missing x-desktop-api-key header' });
    return;
  }

  const apiKeyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const db = getDatabase();
  const desktop = await db.findDesktopDeviceByApiKeyHash(apiKeyHash);

  if (!desktop) {
    res.status(401).json({ error: 'Unauthorized', message: 'Invalid or revoked desktop API key' });
    return;
  }

  req.desktopDevice = {
    id: desktop.id,
    organizationId: desktop.organizationId,
    employeeId: desktop.employeeId,
    hostname: desktop.hostname
  };
  req.organizationId = desktop.organizationId;
  next();
}
