import { Router, Request, Response } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDatabase } from '../db';
import { requireUserAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validation';
import {
  asyncHandler,
  generateOrgCode,
  getJwtSecret,
  isEnvPreapprovedOrgEmail,
  normalizeE164Phone,
  stripPasswordHash
} from '../utils/security';
import {
  createSupabaseAuthUser,
  isSupabaseAuthEnabled,
  isSupabaseStorageEnabled,
  signInSupabaseWithPassword
} from '../services/supabase.service';
import {
  checkVerificationOtp,
  getTwilioConfig,
  isTwilioConfigured,
  isTwilioMfaRequired,
  maskPhone,
  sendVerificationOtp
} from '../services/twilio.service';
import { AuthCapabilities, UserProfile } from '@teletrack/shared-types';

export const authRouter = Router();

const checkOrgEmailSchema = z.object({
  email: z.string().email().max(200)
});

const sendSignupOtpSchema = z.object({
  email: z.string().email().max(200),
  phone: z.string().min(7).max(40).optional()
});

const loginSchema = z.object({
  email: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
  orgCode: z.string().max(80).optional()
});

const registerSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  fullName: z.string().min(2).max(120),
  organizationName: z.string().min(2).max(160).optional(),
  phone: z.string().max(40).optional(),
  challengeId: z.guid().optional(),
  otpCode: z.string().min(4).max(10).optional()
});

const verifyOtpSchema = z.object({
  challengeToken: z.string().min(10).max(2048),
  code: z.string().min(4).max(10)
});

const resendOtpSchema = z.object({
  challengeToken: z.string().min(10).max(2048)
});

function sanitizeMemberships(memberships: any[]) {
  return memberships.map(m => ({
    ...m,
    user: m.user ? stripPasswordHash(m.user) : undefined
  }));
}

function signAccessToken(profile: Pick<UserProfile, 'id' | 'email' | 'fullName' | 'isSuperAdmin'>, mfaVerified: boolean): string {
  return jwt.sign(
    {
      sub: profile.id,
      email: profile.email,
      fullName: profile.fullName,
      isSuperAdmin: profile.isSuperAdmin,
      purpose: 'access',
      mfaVerified
    },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: '24h' }
  );
}

function signMfaChallengeToken(params: {
  userId: string;
  email: string;
  challengeId: string;
  organizationId?: string;
}): string {
  return jwt.sign(
    {
      sub: params.userId,
      email: params.email,
      challengeId: params.challengeId,
      orgId: params.organizationId,
      purpose: 'mfa_challenge'
    },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: '5m' }
  );
}

export async function verifyUserPassword(
  profile: UserProfile & { passwordHash?: string },
  rawPassword: string
): Promise<boolean> {
  if (isSupabaseAuthEnabled() && profile.supabaseUserId) {
    const supaRes = await signInSupabaseWithPassword(profile.email, rawPassword);
    if (supaRes.ok) {
      return true;
    }
    if (supaRes.status === 400 || supaRes.status === 401) {
      return false;
    }
    // Only fall back to local bcrypt hash if Supabase Auth is temporarily unreachable (5xx)
  }

  if (!profile.passwordHash) return false;
  return bcrypt.compare(rawPassword, profile.passwordHash);
}

async function generateUniqueOrgCode(nameOrSlug: string): Promise<string> {
  const db = getDatabase();
  for (let i = 0; i < 6; i++) {
    const candidate = generateOrgCode(nameOrSlug);
    const existing = await db.getOrganizationByCode(candidate);
    if (!existing) return candidate;
  }
  return generateOrgCode(`${nameOrSlug}${Date.now()}`);
}

/**
 * GET /api/v1/auth/config
 * Public auth capabilities so web/mobile clients know whether Supabase & Twilio 2FA are enabled.
 */
authRouter.get('/config', (_req: Request, res: Response): void => {
  const capabilities: AuthCapabilities = {
    supabaseAuthEnabled: isSupabaseAuthEnabled(),
    supabaseStorageEnabled: isSupabaseStorageEnabled(),
    twilioMfaEnabled: isTwilioMfaRequired(),
    allowlistRequired: true
  };
  res.json(capabilities);
});

/**
 * POST /api/v1/auth/check-org-email
 * Checks if an email is pre-approved by the platform Super Admin to create an organization.
 */
authRouter.post(
  '/check-org-email',
  validateBody(checkOrgEmailSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const cleanEmail = String(req.body.email).toLowerCase().trim();
    const db = getDatabase();

    const existing = await db.findProfileByEmail(cleanEmail);
    if (existing) {
      res.json({
        authorized: false,
        alreadyRegistered: true,
        otpRequired: isTwilioMfaRequired(),
        message: 'This email is already registered. Please sign in with your Org ID and password.'
      });
      return;
    }

    const pendingAuth = await db.findPendingOrgAuthorization(cleanEmail);
    const envApproved = isEnvPreapprovedOrgEmail(cleanEmail);
    if (!pendingAuth && !envApproved) {
      res.json({
        authorized: false,
        otpRequired: isTwilioMfaRequired(),
        message:
          'This email is not authorized to register a new organization. Please request pre-approval from the TeleTrack Super Admin.'
      });
      return;
    }

    res.json({
      authorized: true,
      organizationName: pendingAuth?.organizationName,
      maskedPhone: pendingAuth?.phone ? maskPhone(pendingAuth.phone) : undefined,
      otpRequired: isTwilioMfaRequired(),
      expiresAt: pendingAuth?.expiresAt
    });
  })
);

/**
 * POST /api/v1/auth/signup/send-otp
 * Sends a Twilio SMS OTP to verify the pre-approved org admin's phone number before creating the org.
 */
authRouter.post(
  '/signup/send-otp',
  validateBody(sendSignupOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const cleanEmail = String(req.body.email).toLowerCase().trim();
    const db = getDatabase();

    const existing = await db.findProfileByEmail(cleanEmail);
    if (existing) {
      res.status(409).json({ error: 'Conflict', message: 'Email is already registered' });
      return;
    }

    const pendingAuth = await db.findPendingOrgAuthorization(cleanEmail);
    const envApproved = isEnvPreapprovedOrgEmail(cleanEmail);
    if (!pendingAuth && !envApproved) {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Only pre-approved organization admin emails can request a signup verification code.'
      });
      return;
    }

    const rawPhone = req.body.phone || pendingAuth?.phone;
    const normalizedPhone = normalizeE164Phone(rawPhone);
    if (!normalizedPhone) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'A valid mobile phone number in E.164 format (e.g. +919876543210) is required'
      });
      return;
    }

    if (!isTwilioConfigured()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Twilio SMS verification is not configured on the server.'
      });
      return;
    }

    const sendRes = await sendVerificationOtp(normalizedPhone, 'organization signup');
    if (!sendRes.ok || !sendRes.provider || !sendRes.normalizedPhone) {
      res.status(502).json({
        error: 'Bad Gateway',
        message: sendRes.error || 'Failed to deliver SMS verification code via Twilio'
      });
      return;
    }

    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const challenge = await db.createOtpChallenge({
      purpose: 'ORG_SIGNUP',
      email: cleanEmail,
      phone: sendRes.normalizedPhone,
      provider: sendRes.provider,
      codeHash: sendRes.codeHash,
      expiresAt
    });

    res.json({
      challengeId: challenge.id,
      maskedPhone: sendRes.maskedPhone,
      expiresInSeconds: 300
    });
  })
);

/**
 * POST /api/v1/auth/register
 * Registers a pre-approved Org Admin, creates the Organization + unique Org ID (orgCode),
 * links Supabase Auth when configured, and assigns ORG_OWNER role.
 */
authRouter.post(
  '/register',
  validateBody(registerSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, password, fullName, organizationName, phone, challengeId, otpCode } = req.body;
    const cleanEmail = String(email).toLowerCase().trim();
    const db = getDatabase();

    // 1. Enforce pre-approved org admin email allowlist
    const pendingAuth = await db.findPendingOrgAuthorization(cleanEmail);
    const envApproved = isEnvPreapprovedOrgEmail(cleanEmail);
    if (!pendingAuth && !envApproved) {
      res.status(403).json({
        error: 'Forbidden',
        message:
          'This email address is not pre-approved to create an organization. Ask the TeleTrack Super Admin to authorize your email first.'
      });
      return;
    }

    const finalOrgName = String(organizationName || pendingAuth?.organizationName || '').trim();
    if (finalOrgName.length < 2) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Organization name (minimum 2 characters) is required'
      });
      return;
    }

    const existing = await db.findProfileByEmail(cleanEmail);
    if (existing) {
      res.status(409).json({ error: 'Conflict', message: 'Email is already registered' });
      return;
    }

    const rawPhone = phone || pendingAuth?.phone;
    let normalizedPhone: string | undefined;
    if (rawPhone) {
      const parsed = normalizeE164Phone(rawPhone);
      if (!parsed) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Phone number must be a valid E.164 mobile number (e.g. +919876543210)'
        });
        return;
      }
      normalizedPhone = parsed;
    }

    // 2. Verify Twilio SMS OTP when Twilio is configured or MFA strictly required
    const mustVerifyOtp = isTwilioMfaRequired() || Boolean(challengeId || otpCode);
    let phoneVerified = false;
    if (mustVerifyOtp) {
      if (getTwilioConfig().requireMfa && !isTwilioConfigured()) {
        res.status(503).json({
          error: 'Service Unavailable',
          message: 'Twilio SMS verification is required by server policy but Twilio credentials are not configured.'
        });
        return;
      }

      if (!challengeId || !otpCode) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Twilio SMS verification code (challengeId and otpCode) is required to complete organization signup.'
        });
        return;
      }

      const challenge = await db.getOtpChallengeById(challengeId);
      if (
        !challenge ||
        challenge.purpose !== 'ORG_SIGNUP' ||
        challenge.email.toLowerCase() !== cleanEmail
      ) {
        res.status(401).json({ error: 'Unauthorized', message: 'Invalid OTP challenge for this email' });
        return;
      }

      if (challenge.consumedAt) {
        res.status(401).json({ error: 'Unauthorized', message: 'This verification code has already been used' });
        return;
      }

      if (new Date(challenge.expiresAt).getTime() < Date.now()) {
        res.status(401).json({ error: 'Unauthorized', message: 'Verification code has expired. Please request a new code.' });
        return;
      }

      if (challenge.attempts >= challenge.maxAttempts) {
        res.status(429).json({ error: 'Too Many Requests', message: 'Maximum OTP attempts exceeded. Please request a new code.' });
        return;
      }

      const checkRes = await checkVerificationOtp({
        phone: challenge.phone,
        code: otpCode,
        provider: challenge.provider,
        storedCodeHash: challenge.codeHash
      });

      if (!checkRes.valid) {
        const attempts = await db.incrementOtpChallengeAttempts(challenge.id);
        const remaining = Math.max(0, challenge.maxAttempts - attempts);
        res.status(401).json({
          error: 'Unauthorized',
          message: `${checkRes.error || 'Invalid verification code'}. ${remaining} attempt(s) remaining.`
        });
        return;
      }

      await db.markOtpChallengeConsumed(challenge.id);
      normalizedPhone = challenge.phone;
      phoneVerified = true;
    }

    // 3. Provision user in Supabase Auth if configured
    let supabaseUserId: string | undefined;
    if (isSupabaseAuthEnabled()) {
      const supaCreate = await createSupabaseAuthUser({
        email: cleanEmail,
        password,
        fullName: fullName.trim(),
        phone: normalizedPhone,
        metadata: { role: 'ORG_OWNER', organization_name: finalOrgName }
      });
      if (!supaCreate.ok || !supaCreate.userId) {
        res.status(502).json({
          error: 'Bad Gateway',
          message: supaCreate.error || 'Failed to provision organization owner in Supabase Auth'
        });
        return;
      }
      supabaseUserId = supaCreate.userId;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const profile = await db.createProfile({
      email: cleanEmail,
      fullName: fullName.trim(),
      phone: normalizedPhone,
      phoneVerified,
      mfaEnabled: Boolean(normalizedPhone),
      supabaseUserId,
      passwordHash
    });

    const slug =
      finalOrgName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') || 'org';
    const existingOrg = await db.getOrganizationBySlug(slug);
    const orgCode = await generateUniqueOrgCode(finalOrgName);

    const createdOrg = await db.createOrganization({
      name: finalOrgName,
      slug: existingOrg ? `${slug}-${Math.floor(1000 + Math.random() * 9000)}` : slug,
      orgCode,
      adminEmail: cleanEmail,
      maxDevices: pendingAuth?.maxDevices ?? 25,
      requireMfa: true
    });

    const membership = await db.createMembership({
      organizationId: createdOrg.id,
      userId: profile.id,
      role: 'ORG_OWNER'
    });

    if (pendingAuth) {
      await db.markOrgAuthorizationUsed(pendingAuth.id, createdOrg.id, createdOrg.orgCode);
    }

    await db.createAuditLog({
      organizationId: createdOrg.id,
      actorId: profile.id,
      action: 'ORG_REGISTERED',
      resourceType: 'organizations',
      resourceId: createdOrg.id,
      ipAddress: req.ip,
      details: {
        orgCode: createdOrg.orgCode,
        adminEmail: cleanEmail,
        supabaseLinked: Boolean(supabaseUserId),
        mfaVerified: phoneVerified
      }
    });

    const token = signAccessToken(profile, phoneVerified);
    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));

    res.status(201).json({
      mfaRequired: false,
      token,
      user: stripPasswordHash(profile),
      organization: createdOrg,
      orgCode: createdOrg.orgCode,
      membership,
      memberships,
      activeOrganizationId: createdOrg.id
    });
  })
);

/**
 * POST /api/v1/auth/login
 * Step 1 login: verifies password (Supabase Auth or bcrypt) + optional Org ID membership.
 * If Twilio 2FA is active, sends SMS OTP and returns a short-lived mfaChallengeToken.
 */
authRouter.post(
  '/login',
  validateBody(loginSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, password, orgCode } = req.body;
    const db = getDatabase();

    const profile = await db.findProfileByIdentifier(String(email).trim());
    if (!profile) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid User ID/Email or password' });
      return;
    }

    const isMatch = await verifyUserPassword(profile, password);
    if (!isMatch) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid User ID/Email or password' });
      return;
    }

    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
    let activeOrganizationId: string | undefined = memberships.find(m => m.isActive)?.organizationId;

    if (orgCode && String(orgCode).trim()) {
      const targetOrg = await db.getOrganizationByCodeOrSlug(String(orgCode).trim());
      if (!targetOrg) {
        res.status(404).json({
          error: 'Not Found',
          message: `Organization ID "${String(orgCode).trim()}" was not found`
        });
        return;
      }
      const matchedMembership = memberships.find(m => m.organizationId === targetOrg.id && m.isActive);
      if (!matchedMembership && !profile.isSuperAdmin) {
        res.status(403).json({
          error: 'Forbidden',
          message: 'You do not have active access to this Organization ID'
        });
        return;
      }
      activeOrganizationId = targetOrg.id;
    }

    const targetOrg = activeOrganizationId ? await db.getOrganizationById(activeOrganizationId) : null;
    const twilioCfg = getTwilioConfig();

    if (twilioCfg.requireMfa && !isTwilioConfigured()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Twilio SMS 2FA is required by server policy but Twilio credentials are not configured.'
      });
      return;
    }

    const orgRequiresMfa = targetOrg ? targetOrg.requireMfa !== false : true;
    const userMfaEnabled = profile.mfaEnabled !== false;

    if (twilioCfg.requireMfa && orgRequiresMfa && !profile.phone && !profile.isSuperAdmin) {
      res.status(403).json({
        error: 'Forbidden',
        message:
          'A verified mobile phone number is required for Twilio 2FA. Ask your organization admin to add your phone number.'
      });
      return;
    }

    const shouldRequireTwilioMfa =
      isTwilioConfigured() && Boolean(profile.phone) && orgRequiresMfa && userMfaEnabled;

    if (shouldRequireTwilioMfa) {
      const sendRes = await sendVerificationOtp(profile.phone!, 'sign-in');
      if (!sendRes.ok || !sendRes.provider || !sendRes.normalizedPhone) {
        res.status(502).json({
          error: 'Bad Gateway',
          message: sendRes.error || 'Failed to send Twilio 2FA verification code'
        });
        return;
      }

      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      const challenge = await db.createOtpChallenge({
        purpose: 'LOGIN_2FA',
        userId: profile.id,
        email: profile.email,
        phone: sendRes.normalizedPhone,
        organizationId: activeOrganizationId,
        provider: sendRes.provider,
        codeHash: sendRes.codeHash,
        expiresAt
      });

      const challengeToken = signMfaChallengeToken({
        userId: profile.id,
        email: profile.email,
        challengeId: challenge.id,
        organizationId: activeOrganizationId
      });

      res.json({
        mfaRequired: true,
        challengeToken,
        maskedPhone: sendRes.maskedPhone,
        expiresInSeconds: 300
      });
      return;
    }

    const token = signAccessToken(profile, false);
    res.json({
      mfaRequired: false,
      token,
      user: stripPasswordHash(profile),
      memberships,
      activeOrganizationId
    });
  })
);

/**
 * POST /api/v1/auth/verify-otp
 * Step 2 login: validates the mfaChallengeToken + Twilio SMS OTP and issues a full access JWT.
 */
authRouter.post(
  '/verify-otp',
  validateBody(verifyOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { challengeToken, code } = req.body;
    const db = getDatabase();

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(challengeToken, getJwtSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired MFA challenge token' });
      return;
    }

    if (payload.purpose !== 'mfa_challenge' || !payload.challengeId || !payload.sub) {
      res.status(401).json({ error: 'Unauthorized', message: 'Malformed MFA challenge token' });
      return;
    }

    const challenge = await db.getOtpChallengeById(String(payload.challengeId));
    if (!challenge || challenge.purpose !== 'LOGIN_2FA' || challenge.userId !== String(payload.sub)) {
      res.status(401).json({ error: 'Unauthorized', message: 'MFA challenge not found' });
      return;
    }

    if (challenge.consumedAt) {
      res.status(401).json({ error: 'Unauthorized', message: 'This verification challenge has already been completed' });
      return;
    }

    if (new Date(challenge.expiresAt).getTime() < Date.now()) {
      res.status(401).json({ error: 'Unauthorized', message: 'Verification code expired. Please request a new code.' });
      return;
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      res.status(429).json({
        error: 'Too Many Requests',
        message: 'Too many invalid verification attempts. Please sign in again.'
      });
      return;
    }

    const checkRes = await checkVerificationOtp({
      phone: challenge.phone,
      code,
      provider: challenge.provider,
      storedCodeHash: challenge.codeHash
    });

    if (!checkRes.valid) {
      const attempts = await db.incrementOtpChallengeAttempts(challenge.id);
      const remaining = Math.max(0, challenge.maxAttempts - attempts);
      res.status(401).json({
        error: 'Unauthorized',
        message: `${checkRes.error || 'Invalid verification code'}. ${remaining} attempt(s) remaining.`
      });
      return;
    }

    await db.markOtpChallengeConsumed(challenge.id);

    const profile = await db.findProfileById(String(payload.sub));
    if (!profile) {
      res.status(404).json({ error: 'Not Found', message: 'User profile not found' });
      return;
    }

    const updatedProfile = (await db.updateProfile(profile.id, { phoneVerified: true })) || profile;
    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
    const activeOrganizationId =
      challenge.organizationId || memberships.find(m => m.isActive)?.organizationId;

    await db.createAuditLog({
      organizationId: activeOrganizationId,
      actorId: profile.id,
      action: 'LOGIN_MFA_VERIFIED',
      resourceType: 'auth_otp_challenges',
      resourceId: challenge.id,
      ipAddress: req.ip,
      details: { provider: challenge.provider }
    });

    const token = signAccessToken(updatedProfile, true);
    res.json({
      mfaRequired: false,
      token,
      user: stripPasswordHash(updatedProfile),
      memberships,
      activeOrganizationId
    });
  })
);

/**
 * POST /api/v1/auth/resend-otp
 * Resends SMS OTP for an active LOGIN_2FA challenge and refreshes expiry.
 */
authRouter.post(
  '/resend-otp',
  validateBody(resendOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { challengeToken } = req.body;
    const db = getDatabase();

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(challengeToken, getJwtSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired MFA challenge token' });
      return;
    }

    if (payload.purpose !== 'mfa_challenge' || !payload.challengeId || !payload.sub) {
      res.status(401).json({ error: 'Unauthorized', message: 'Malformed MFA challenge token' });
      return;
    }

    const challenge = await db.getOtpChallengeById(String(payload.challengeId));
    if (!challenge || challenge.consumedAt || challenge.userId !== String(payload.sub)) {
      res.status(401).json({ error: 'Unauthorized', message: 'Active MFA challenge not found' });
      return;
    }

    const sendRes = await sendVerificationOtp(challenge.phone, 'sign-in');
    if (!sendRes.ok) {
      res.status(502).json({
        error: 'Bad Gateway',
        message: sendRes.error || 'Failed to resend Twilio verification code'
      });
      return;
    }

    const newExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
    await db.updateOtpChallengeCodeHash(challenge.id, sendRes.codeHash, newExpiresAt);

    const newChallengeToken = signMfaChallengeToken({
      userId: String(payload.sub),
      email: challenge.email,
      challengeId: challenge.id,
      organizationId: challenge.organizationId
    });

    res.json({
      challengeToken: newChallengeToken,
      maskedPhone: sendRes.maskedPhone,
      expiresInSeconds: 300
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
