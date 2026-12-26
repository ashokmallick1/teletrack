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
  generateTempPassword,
  getJwtSecret,
  isEnvPreapprovedOrgEmail,
  maskEmailAddress,
  normalizeE164Phone,
  stripPasswordHash
} from '../utils/security';
import {
  createSupabaseAuthUser,
  isSupabaseAuthEnabled,
  isSupabaseEmailOtpEnabled,
  isSupabaseStorageEnabled,
  sendSupabaseEmailOtp,
  signInSupabaseWithPassword,
  verifySupabaseEmailOtp
} from '../services/supabase.service';
import {
  checkVerificationOtp,
  getDefaultTwilioChannel,
  getTwilioConfig,
  isTwilioConfigured,
  isTwilioMfaRequired,
  isTwilioSmsConfigured,
  isTwilioWhatsappConfigured,
  maskPhone,
  sendVerificationOtp,
  TwilioChannel
} from '../services/twilio.service';
import { AuthCapabilities, OtpChannel, UserProfile } from '@teletrack/shared-types';

export const authRouter = Router();

const checkOrgEmailSchema = z.object({
  email: z.string().email().max(200)
});

const sendSignupOtpSchema = z.object({
  email: z.string().email().max(200),
  phone: z.string().min(7).max(40).optional(),
  channel: z.enum(['whatsapp', 'sms']).optional()
});

const loginSchema = z.object({
  email: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
  orgCode: z.string().max(80).optional(),
  channel: z.enum(['whatsapp', 'sms']).optional()
});

const whatsappLoginOtpSchema = z.object({
  phone: z.string().min(7).max(40),
  orgCode: z.string().max(80).optional(),
  channel: z.enum(['whatsapp', 'sms']).default('whatsapp')
});

const whatsappSubmitOrgSchema = z.object({
  onboardingToken: z.string().min(10).max(2048),
  orgCode: z.string().min(2).max(80),
  fullName: z.string().min(2).max(120).optional(),
  email: z.string().email().max(200).optional()
});

const whatsappCheckApprovalSchema = z.object({
  onboardingToken: z.string().min(10).max(2048)
});

const emailLoginOtpSchema = z.object({
  email: z.string().email().max(200),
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
  challengeToken: z.string().min(10).max(2048),
  channel: z.enum(['whatsapp', 'sms', 'email']).optional()
});

function sanitizeMemberships(memberships: any[]) {
  return memberships.map(m => ({
    ...m,
    user: m.user ? stripPasswordHash(m.user) : undefined
  }));
}

function signAccessToken(
  profile: Pick<UserProfile, 'id' | 'email' | 'fullName' | 'isSuperAdmin'>,
  mfaVerified: boolean
): string {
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
  userId?: string;
  email?: string;
  phone?: string;
  challengeId: string;
  organizationId?: string;
  channel: OtpChannel;
}): string {
  return jwt.sign(
    {
      sub: params.userId || '',
      email: params.email || '',
      phone: params.phone || '',
      challengeId: params.challengeId,
      orgId: params.organizationId,
      channel: params.channel,
      purpose: 'mfa_challenge'
    },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: '10m' }
  );
}

function signOnboardingToken(params: { phone: string; userId?: string }): string {
  return jwt.sign(
    {
      sub: params.userId || '',
      phone: params.phone,
      purpose: 'org_onboarding'
    },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: '30m' }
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

async function resolveTargetOrgForLogin(
  profile: UserProfile,
  memberships: any[],
  orgCode?: string
): Promise<{ activeOrganizationId?: string; status?: number; error?: string }> {
  const db = getDatabase();
  let activeOrganizationId: string | undefined = memberships.find(m => m.isActive)?.organizationId;

  if (orgCode && String(orgCode).trim()) {
    const targetOrg = await db.getOrganizationByCodeOrSlug(String(orgCode).trim());
    if (!targetOrg) {
      return {
        status: 404,
        error: `Organization ID "${String(orgCode).trim()}" was not found`
      };
    }
    const matchedMembership = memberships.find(m => m.organizationId === targetOrg.id && m.isActive);
    if (!matchedMembership && !profile.isSuperAdmin) {
      return {
        status: 403,
        error: 'You do not have active access to this Organization ID'
      };
    }
    activeOrganizationId = targetOrg.id;
  }

  return { activeOrganizationId };
}

/**
 * GET /api/v1/auth/config
 */
authRouter.get('/config', (_req: Request, res: Response): void => {
  const capabilities: AuthCapabilities = {
    supabaseAuthEnabled: isSupabaseAuthEnabled(),
    supabaseStorageEnabled: isSupabaseStorageEnabled(),
    twilioMfaEnabled: isTwilioMfaRequired(),
    twilioWhatsappEnabled: isTwilioWhatsappConfigured(),
    twilioSmsEnabled: isTwilioSmsConfigured(),
    emailOtpEnabled: isSupabaseEmailOtpEnabled(),
    defaultOtpChannel: isTwilioConfigured() ? getDefaultTwilioChannel() : 'email',
    allowlistRequired: true
  };
  res.json(capabilities);
});

/**
 * POST /api/v1/auth/check-org-email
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
        defaultChannel: getDefaultTwilioChannel(),
        message: 'This email is already registered (one admin can own only one organization). Please sign in instead.'
      });
      return;
    }

    const existingOrg = await db.findOrganizationByAdminEmail(cleanEmail);
    if (existingOrg) {
      res.json({
        authorized: false,
        alreadyRegistered: true,
        otpRequired: isTwilioMfaRequired(),
        defaultChannel: getDefaultTwilioChannel(),
        message: 'This admin email already owns an organization. One admin can own only one organization.'
      });
      return;
    }

    const pendingAuth = await db.findPendingOrgAuthorization(cleanEmail);
    const envApproved = isEnvPreapprovedOrgEmail(cleanEmail);
    if (!pendingAuth && !envApproved) {
      res.json({
        authorized: false,
        otpRequired: isTwilioMfaRequired(),
        defaultChannel: getDefaultTwilioChannel(),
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
      defaultChannel: getDefaultTwilioChannel(),
      expiresAt: pendingAuth?.expiresAt
    });
  })
);

/**
 * POST /api/v1/auth/signup/send-otp
 */
authRouter.post(
  '/signup/send-otp',
  validateBody(sendSignupOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const cleanEmail = String(req.body.email).toLowerCase().trim();
    const preferredChannel = req.body.channel as TwilioChannel | undefined;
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

    // One phone number can belong to only one organization
    const existingPhoneUser = await db.findProfileByPhone(normalizedPhone);
    if (existingPhoneUser) {
      res.status(409).json({
        error: 'Conflict',
        message: 'This phone number is already registered with another organization.'
      });
      return;
    }

    if (!isTwilioConfigured()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Twilio verification is not configured on the server.'
      });
      return;
    }

    const sendRes = await sendVerificationOtp(normalizedPhone, 'organization signup', preferredChannel);
    if (!sendRes.ok || !sendRes.provider || !sendRes.normalizedPhone) {
      res.status(502).json({
        error: 'Bad Gateway',
        message: sendRes.error || 'Failed to deliver verification code via Twilio'
      });
      return;
    }

    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const challenge = await db.createOtpChallenge({
      purpose: 'ORG_SIGNUP',
      email: cleanEmail,
      phone: sendRes.normalizedPhone,
      provider: sendRes.provider,
      channel: sendRes.channel || 'whatsapp',
      codeHash: sendRes.codeHash,
      expiresAt
    });

    res.json({
      challengeId: challenge.id,
      channel: sendRes.channel || 'whatsapp',
      maskedPhone: sendRes.maskedPhone,
      expiresInSeconds: 300
    });
  })
);

/**
 * POST /api/v1/auth/register
 * Enforces: pre-approved email allowlist, 1 admin owns at most 1 org, 1 phone belongs to at most 1 org.
 */
authRouter.post(
  '/register',
  validateBody(registerSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, password, fullName, organizationName, phone, challengeId, otpCode } = req.body;
    const cleanEmail = String(email).toLowerCase().trim();
    const db = getDatabase();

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
      res.status(409).json({
        error: 'Conflict',
        message: 'This email is already registered. One admin can own only one organization.'
      });
      return;
    }

    const existingOrgForEmail = await db.findOrganizationByAdminEmail(cleanEmail);
    if (existingOrgForEmail) {
      res.status(409).json({
        error: 'Conflict',
        message: 'This admin email already owns an organization. One admin can own only one organization.'
      });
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
      const existingPhoneUser = await db.findProfileByPhone(parsed);
      if (existingPhoneUser) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number is already part of another organization.'
        });
        return;
      }
      normalizedPhone = parsed;
    }

    const mustVerifyOtp = isTwilioMfaRequired() || Boolean(challengeId || otpCode);
    let phoneVerified = false;
    if (mustVerifyOtp) {
      if (getTwilioConfig().requireMfa && !isTwilioConfigured()) {
        res.status(503).json({
          error: 'Service Unavailable',
          message: 'Twilio verification is required by server policy but Twilio credentials are not configured.'
        });
        return;
      }

      if (!challengeId || !otpCode) {
        res.status(400).json({
          error: 'Bad Request',
          message: 'Twilio verification code (challengeId and otpCode) is required to complete organization signup.'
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

      // Re-verify phone uniqueness right before creating org
      const existingPhoneUser = await db.findProfileByPhone(challenge.phone);
      if (existingPhoneUser) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This phone number is already part of another organization.'
        });
        return;
      }

      await db.markOtpChallengeConsumed(challenge.id);
      normalizedPhone = challenge.phone;
      phoneVerified = true;
    }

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
 * Step 1 Email + Password login with optional Twilio WhatsApp/SMS 2FA.
 */
authRouter.post(
  '/login',
  validateBody(loginSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, password, orgCode, channel } = req.body;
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
    const resolvedOrg = await resolveTargetOrgForLogin(profile, memberships, orgCode);
    if (resolvedOrg.error) {
      res.status(resolvedOrg.status || 403).json({
        error: resolvedOrg.status === 404 ? 'Not Found' : 'Forbidden',
        message: resolvedOrg.error
      });
      return;
    }
    const activeOrganizationId = resolvedOrg.activeOrganizationId;

    const targetOrg = activeOrganizationId ? await db.getOrganizationById(activeOrganizationId) : null;
    const twilioCfg = getTwilioConfig();

    if (twilioCfg.requireMfa && !isTwilioConfigured()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Twilio 2FA is required by server policy but Twilio credentials are not configured.'
      });
      return;
    }

    const orgRequiresMfa = targetOrg ? targetOrg.requireMfa !== false : true;
    const userMfaEnabled = profile.mfaEnabled !== false;

    if (twilioCfg.requireMfa && orgRequiresMfa && !profile.phone && !profile.isSuperAdmin) {
      res.status(403).json({
        error: 'Forbidden',
        message:
          'A registered mobile phone number is required for Twilio 2FA. Ask your organization admin to add your phone number.'
      });
      return;
    }

    const shouldRequireTwilioMfa =
      isTwilioConfigured() && Boolean(profile.phone) && orgRequiresMfa && userMfaEnabled;

    if (shouldRequireTwilioMfa) {
      const sendRes = await sendVerificationOtp(
        profile.phone!,
        'sign-in',
        channel as TwilioChannel | undefined
      );
      if (!sendRes.ok || !sendRes.provider || !sendRes.normalizedPhone) {
        res.status(502).json({
          error: 'Bad Gateway',
          message: sendRes.error || 'Failed to send Twilio 2FA verification code'
        });
        return;
      }

      const resolvedChannel: OtpChannel = sendRes.channel || 'whatsapp';
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      const challenge = await db.createOtpChallenge({
        purpose: 'LOGIN_2FA',
        userId: profile.id,
        email: profile.email,
        phone: sendRes.normalizedPhone,
        organizationId: activeOrganizationId,
        provider: sendRes.provider,
        channel: resolvedChannel,
        codeHash: sendRes.codeHash,
        expiresAt
      });

      const challengeToken = signMfaChallengeToken({
        userId: profile.id,
        email: profile.email,
        phone: sendRes.normalizedPhone,
        challengeId: challenge.id,
        organizationId: activeOrganizationId,
        channel: resolvedChannel
      });

      res.json({
        mfaRequired: true,
        challengeToken,
        channel: resolvedChannel,
        maskedPhone: sendRes.maskedPhone,
        maskedDestination: sendRes.maskedPhone,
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
 * POST /api/v1/auth/whatsapp/send-otp
 * Step 1 WhatsApp Auth: accepts ANY valid E.164 phone number (new or existing).
 * After OTP verification, the user enters their Org ID and either logs in (if already approved)
 * or submits an access request for that organization's admin to approve & assign a role.
 */
authRouter.post(
  '/whatsapp/send-otp',
  validateBody(whatsappLoginOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { phone, orgCode, channel } = req.body;
    const db = getDatabase();

    if (!isTwilioConfigured()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Twilio WhatsApp/SMS login is not configured on the server.'
      });
      return;
    }

    const normalizedPhone = normalizeE164Phone(phone);
    if (!normalizedPhone) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Enter a valid mobile number in E.164 format (e.g. +919876543210)'
      });
      return;
    }

    const profile = await db.findProfileByPhone(normalizedPhone);
    let targetOrganizationId: string | undefined;

    if (orgCode && String(orgCode).trim()) {
      const targetOrg = await db.getOrganizationByCodeOrSlug(String(orgCode).trim());
      if (!targetOrg) {
        res.status(404).json({
          error: 'Not Found',
          message: `Organization ID "${String(orgCode).trim()}" was not found`
        });
        return;
      }
      // Enforce 1-phone-1-org early if profile already belongs to a DIFFERENT org
      if (profile) {
        const memberships = await db.getUserMemberships(profile.id);
        const otherActive = memberships.find(m => m.isActive && m.organizationId !== targetOrg.id);
        if (otherActive && !profile.isSuperAdmin) {
          res.status(403).json({
            error: 'Forbidden',
            message: 'This phone number is already linked to another organization. One phone number can belong to only one organization.'
          });
          return;
        }
      }
      targetOrganizationId = targetOrg.id;
    }

    const targetChannel: TwilioChannel = channel === 'sms' ? 'sms' : 'whatsapp';
    const sendRes = await sendVerificationOtp(normalizedPhone, 'WhatsApp login', targetChannel);
    if (!sendRes.ok || !sendRes.provider || !sendRes.normalizedPhone) {
      res.status(502).json({
        error: 'Bad Gateway',
        message: sendRes.error || 'Failed to deliver WhatsApp OTP via Twilio'
      });
      return;
    }

    const resolvedChannel: OtpChannel = sendRes.channel || targetChannel;
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const challenge = await db.createOtpChallenge({
      purpose: 'LOGIN_OTP',
      userId: profile?.id,
      email: profile?.email || `${sendRes.normalizedPhone.replace(/\D/g, '')}@whatsapp.pending`,
      phone: sendRes.normalizedPhone,
      organizationId: targetOrganizationId,
      provider: sendRes.provider,
      channel: resolvedChannel,
      codeHash: sendRes.codeHash,
      expiresAt
    });

    const challengeToken = signMfaChallengeToken({
      userId: profile?.id,
      email: profile?.email,
      phone: sendRes.normalizedPhone,
      challengeId: challenge.id,
      organizationId: targetOrganizationId,
      channel: resolvedChannel
    });

    res.json({
      mfaRequired: true,
      challengeToken,
      channel: resolvedChannel,
      maskedPhone: sendRes.maskedPhone,
      maskedDestination: sendRes.maskedPhone,
      expiresInSeconds: 300
    });
  })
);

/**
 * POST /api/v1/auth/whatsapp/submit-org
 * Step 3 after WhatsApp OTP: user provides Org ID.
 * - If already an active member of that Org ID -> grants immediate access JWT.
 * - If already belongs to a DIFFERENT Org ID -> rejects 403 (one phone = one org).
 * - If not yet a member -> creates a PENDING join request for that org's admin to approve & assign a role.
 */
authRouter.post(
  '/whatsapp/submit-org',
  validateBody(whatsappSubmitOrgSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { onboardingToken, orgCode, fullName, email } = req.body;
    const db = getDatabase();

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(onboardingToken, getJwtSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      res.status(401).json({ error: 'Unauthorized', message: 'Verification session expired. Please verify WhatsApp again.' });
      return;
    }

    if (payload.purpose !== 'org_onboarding' || !payload.phone) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid onboarding token' });
      return;
    }

    const verifiedPhone = String(payload.phone);
    const targetOrg = await db.getOrganizationByCodeOrSlug(String(orgCode).trim());
    if (!targetOrg) {
      res.status(404).json({
        error: 'Not Found',
        message: `Organization ID "${String(orgCode).trim()}" was not found. Check the Org ID with your organization administrator.`
      });
      return;
    }

    const profile = await db.findProfileByPhone(verifiedPhone);
    if (profile) {
      const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
      const activeMemberships = memberships.filter(m => m.isActive);

      // Already an approved member of THIS organization -> issue full access token immediately
      const matched = activeMemberships.find(m => m.organizationId === targetOrg.id);
      if (matched || profile.isSuperAdmin) {
        const updatedProfile = (await db.updateProfile(profile.id, { phoneVerified: true })) || profile;
        await db.createAuditLog({
          organizationId: targetOrg.id,
          actorId: profile.id,
          action: 'LOGIN_WHATSAPP_ORG_VERIFIED',
          resourceType: 'organizations',
          resourceId: targetOrg.id,
          ipAddress: req.ip,
          details: { orgCode: targetOrg.orgCode }
        });
        const token = signAccessToken(updatedProfile, true);
        res.json({
          mfaRequired: false,
          onboardingRequired: false,
          token,
          user: stripPasswordHash(updatedProfile),
          memberships,
          activeOrganizationId: targetOrg.id
        });
        return;
      }

      // Already belongs to ANOTHER organization -> strict 1-phone-1-org rejection
      if (activeMemberships.length > 0) {
        res.status(403).json({
          error: 'Forbidden',
          message:
            'This phone number is already a member of another organization. One phone number can be part of only one organization.'
        });
        return;
      }
    }

    // Check existing pending join request for this phone
    const existingPending = await db.findPendingJoinRequestByPhone(verifiedPhone);
    if (existingPending) {
      if (existingPending.organizationId === targetOrg.id) {
        res.json({
          mfaRequired: false,
          onboardingRequired: true,
          onboardingStatus: 'PENDING_APPROVAL',
          onboardingToken,
          phone: verifiedPhone,
          pendingRequest: existingPending
        });
        return;
      }
      res.status(409).json({
        error: 'Conflict',
        message: `This phone number already has a pending access request for ${existingPending.organizationName || existingPending.orgCode}. One phone number can belong to only one organization.`
      });
      return;
    }

    const resolvedName = (fullName || profile?.fullName || '').trim();
    if (resolvedName.length < 2) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Please provide your full name so the organization administrator can identify and approve your request.'
      });
      return;
    }

    let cleanEmail: string | undefined = email ? String(email).toLowerCase().trim() : profile?.email;
    if (cleanEmail && cleanEmail.endsWith('@whatsapp.pending')) cleanEmail = undefined;
    if (cleanEmail) {
      const emailOwner = await db.findProfileByEmail(cleanEmail);
      if (emailOwner && emailOwner.id !== profile?.id) {
        res.status(409).json({
          error: 'Conflict',
          message: 'This email address is already registered to another user.'
        });
        return;
      }
    }

    const createdRequest = await db.createOrgJoinRequest({
      organizationId: targetOrg.id,
      orgCode: targetOrg.orgCode,
      userId: profile?.id,
      phone: verifiedPhone,
      fullName: resolvedName,
      email: cleanEmail
    });

    if (profile) {
      await db.createAuditLog({
        organizationId: targetOrg.id,
        actorId: profile.id,
        action: 'ORG_JOIN_REQUEST_SUBMITTED',
        resourceType: 'org_join_requests',
        resourceId: createdRequest.id,
        ipAddress: req.ip,
        details: { orgCode: targetOrg.orgCode, phone: maskPhone(verifiedPhone) }
      });
    }

    res.status(201).json({
      mfaRequired: false,
      onboardingRequired: true,
      onboardingStatus: 'PENDING_APPROVAL',
      onboardingToken,
      phone: verifiedPhone,
      pendingRequest: createdRequest
    });
  })
);

/**
 * POST /api/v1/auth/whatsapp/check-approval
 * Polls whether the organization admin has approved the WhatsApp user & assigned a role.
 */
authRouter.post(
  '/whatsapp/check-approval',
  validateBody(whatsappCheckApprovalSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { onboardingToken } = req.body;
    const db = getDatabase();

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(onboardingToken, getJwtSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      res.status(401).json({ error: 'Unauthorized', message: 'Verification session expired. Please sign in with WhatsApp again.' });
      return;
    }

    if (payload.purpose !== 'org_onboarding' || !payload.phone) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid onboarding token' });
      return;
    }

    const verifiedPhone = String(payload.phone);
    const profile = await db.findProfileByPhone(verifiedPhone);
    if (profile) {
      const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
      const activeMem = memberships.find(m => m.isActive);
      if (activeMem) {
        const token = signAccessToken(profile, true);
        res.json({
          mfaRequired: false,
          onboardingRequired: false,
          token,
          user: stripPasswordHash(profile),
          memberships,
          activeOrganizationId: activeMem.organizationId
        });
        return;
      }
    }

    const latestRequest = await db.findLatestJoinRequestByPhone(verifiedPhone);
    if (latestRequest?.status === 'PENDING') {
      res.json({
        mfaRequired: false,
        onboardingRequired: true,
        onboardingStatus: 'PENDING_APPROVAL',
        onboardingToken,
        phone: verifiedPhone,
        pendingRequest: latestRequest
      });
      return;
    }

    if (latestRequest?.status === 'REJECTED') {
      res.json({
        mfaRequired: false,
        onboardingRequired: true,
        onboardingStatus: 'REJECTED',
        onboardingToken,
        phone: verifiedPhone,
        pendingRequest: latestRequest
      });
      return;
    }

    res.json({
      mfaRequired: false,
      onboardingRequired: true,
      onboardingStatus: 'NEEDS_ORG_ID',
      onboardingToken,
      phone: verifiedPhone
    });
  })
);

/**
 * POST /api/v1/auth/email/send-otp
 * Passwordless Email OTP login via Supabase Auth Email OTP.
 */
authRouter.post(
  '/email/send-otp',
  validateBody(emailLoginOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email, orgCode } = req.body;
    const cleanEmail = String(email).toLowerCase().trim();
    const db = getDatabase();

    if (!isSupabaseEmailOtpEnabled()) {
      res.status(503).json({
        error: 'Service Unavailable',
        message: 'Email OTP login requires Supabase Auth to be configured on the server.'
      });
      return;
    }

    const profile = await db.findProfileByEmail(cleanEmail);
    if (!profile) {
      res.status(404).json({
        error: 'Not Found',
        message: 'No TeleTrack account is registered with this email address.'
      });
      return;
    }

    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
    const resolvedOrg = await resolveTargetOrgForLogin(profile, memberships, orgCode);
    if (resolvedOrg.error) {
      res.status(resolvedOrg.status || 403).json({
        error: resolvedOrg.status === 404 ? 'Not Found' : 'Forbidden',
        message: resolvedOrg.error
      });
      return;
    }

    if (!profile.supabaseUserId && isSupabaseAuthEnabled()) {
      const provisioned = await createSupabaseAuthUser({
        email: cleanEmail,
        password: generateTempPassword(20),
        fullName: profile.fullName,
        phone: profile.phone,
        metadata: { teletrack_profile_id: profile.id }
      });
      if (provisioned.ok && provisioned.userId) {
        await db.updateProfile(profile.id, { supabaseUserId: provisioned.userId });
      }
    }

    const sendRes = await sendSupabaseEmailOtp(cleanEmail);
    if (!sendRes.ok) {
      res.status(502).json({
        error: 'Bad Gateway',
        message: sendRes.error || 'Failed to send login verification email'
      });
      return;
    }

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const challenge = await db.createOtpChallenge({
      purpose: 'LOGIN_OTP',
      userId: profile.id,
      email: cleanEmail,
      phone: profile.phone || 'email',
      organizationId: resolvedOrg.activeOrganizationId,
      provider: 'SUPABASE_EMAIL_OTP',
      channel: 'email',
      expiresAt
    });

    const challengeToken = signMfaChallengeToken({
      userId: profile.id,
      email: cleanEmail,
      challengeId: challenge.id,
      organizationId: resolvedOrg.activeOrganizationId,
      channel: 'email'
    });

    const maskedEmail = maskEmailAddress(cleanEmail);
    res.json({
      mfaRequired: true,
      challengeToken,
      channel: 'email',
      maskedDestination: maskedEmail,
      expiresInSeconds: 600
    });
  })
);

/**
 * POST /api/v1/auth/verify-otp
 * Unified Step 2 verification for Login 2FA, WhatsApp OTP login (with Org ID step), and Email OTP login.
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
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired verification challenge token' });
      return;
    }

    if (payload.purpose !== 'mfa_challenge' || !payload.challengeId) {
      res.status(401).json({ error: 'Unauthorized', message: 'Malformed verification challenge token' });
      return;
    }

    const challenge = await db.getOtpChallengeById(String(payload.challengeId));
    if (
      !challenge ||
      (challenge.purpose !== 'LOGIN_2FA' && challenge.purpose !== 'LOGIN_OTP')
    ) {
      res.status(401).json({ error: 'Unauthorized', message: 'Verification challenge not found' });
      return;
    }

    // Bind challenge strictly to either userId (when known) or verified phone
    if (challenge.userId && payload.sub && challenge.userId !== String(payload.sub)) {
      res.status(401).json({ error: 'Unauthorized', message: 'Verification challenge mismatch' });
      return;
    }
    if (!challenge.userId && payload.phone && challenge.phone !== String(payload.phone)) {
      res.status(401).json({ error: 'Unauthorized', message: 'Verification challenge mismatch' });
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

    let valid = false;
    let verifyError: string | undefined;

    if (challenge.provider === 'SUPABASE_EMAIL_OTP') {
      const emailCheck = await verifySupabaseEmailOtp(challenge.email, code);
      valid = emailCheck.ok;
      verifyError = emailCheck.error;
    } else {
      const twilioCheck = await checkVerificationOtp({
        phone: challenge.phone,
        code,
        provider: challenge.provider,
        storedCodeHash: challenge.codeHash
      });
      valid = twilioCheck.valid;
      verifyError = twilioCheck.error;
    }

    if (!valid) {
      const attempts = await db.incrementOtpChallengeAttempts(challenge.id);
      const remaining = Math.max(0, challenge.maxAttempts - attempts);
      res.status(401).json({
        error: 'Unauthorized',
        message: `${verifyError || 'Invalid verification code'}. ${remaining} attempt(s) remaining.`
      });
      return;
    }

    await db.markOtpChallengeConsumed(challenge.id);

    // WhatsApp / SMS passwordless login flow:
    // After WhatsApp auth, require Org ID confirmation & Admin authorization if not yet an approved member!
    if (challenge.purpose === 'LOGIN_OTP' && challenge.channel !== 'email') {
      const profile = challenge.userId
        ? await db.findProfileById(challenge.userId)
        : await db.findProfileByPhone(challenge.phone);

      // If caller already supplied orgCode on Step 1 AND is already an active member of that org, grant access immediately
      if (profile && challenge.organizationId) {
        const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
        const matched = memberships.find(m => m.organizationId === challenge.organizationId && m.isActive);
        if (matched || profile.isSuperAdmin) {
          const updatedProfile = (await db.updateProfile(profile.id, { phoneVerified: true })) || profile;
          await db.createAuditLog({
            organizationId: challenge.organizationId,
            actorId: profile.id,
            action: 'LOGIN_WHATSAPP_OTP_VERIFIED',
            resourceType: 'auth_otp_challenges',
            resourceId: challenge.id,
            ipAddress: req.ip,
            details: { provider: challenge.provider, channel: challenge.channel }
          });
          const token = signAccessToken(updatedProfile, true);
          res.json({
            mfaRequired: false,
            onboardingRequired: false,
            token,
            user: stripPasswordHash(updatedProfile),
            memberships,
            activeOrganizationId: challenge.organizationId
          });
          return;
        }
      }

      if (profile) {
        await db.updateProfile(profile.id, { phoneVerified: true });
      }

      const onboardingToken = signOnboardingToken({
        phone: challenge.phone,
        userId: profile?.id
      });

      const pendingRequest = await db.findPendingJoinRequestByPhone(challenge.phone);
      if (pendingRequest) {
        res.json({
          mfaRequired: false,
          onboardingRequired: true,
          onboardingStatus: 'PENDING_APPROVAL',
          onboardingToken,
          phone: challenge.phone,
          maskedPhone: maskPhone(challenge.phone),
          pendingRequest,
          user: profile ? stripPasswordHash(profile) : undefined
        });
        return;
      }

      res.json({
        mfaRequired: false,
        onboardingRequired: true,
        onboardingStatus: 'NEEDS_ORG_ID',
        onboardingToken,
        phone: challenge.phone,
        maskedPhone: maskPhone(challenge.phone),
        user: profile ? stripPasswordHash(profile) : undefined
      });
      return;
    }

    // Standard LOGIN_2FA or Email LOGIN_OTP completion
    const profile = challenge.userId ? await db.findProfileById(challenge.userId) : null;
    if (!profile) {
      res.status(404).json({ error: 'Not Found', message: 'User profile not found' });
      return;
    }

    const updatedProfile =
      challenge.channel !== 'email'
        ? (await db.updateProfile(profile.id, { phoneVerified: true })) || profile
        : profile;

    const memberships = sanitizeMemberships(await db.getUserMemberships(profile.id));
    const activeOrganizationId =
      challenge.organizationId || memberships.find(m => m.isActive)?.organizationId;

    const auditAction =
      challenge.purpose === 'LOGIN_OTP' ? 'LOGIN_EMAIL_OTP_VERIFIED' : 'LOGIN_MFA_VERIFIED';

    await db.createAuditLog({
      organizationId: activeOrganizationId,
      actorId: profile.id,
      action: auditAction,
      resourceType: 'auth_otp_challenges',
      resourceId: challenge.id,
      ipAddress: req.ip,
      details: { provider: challenge.provider, channel: challenge.channel }
    });

    const token = signAccessToken(updatedProfile, true);
    res.json({
      mfaRequired: false,
      onboardingRequired: false,
      token,
      user: stripPasswordHash(updatedProfile),
      memberships,
      activeOrganizationId
    });
  })
);

/**
 * POST /api/v1/auth/resend-otp
 */
authRouter.post(
  '/resend-otp',
  validateBody(resendOtpSchema),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { challengeToken, channel } = req.body;
    const db = getDatabase();

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(challengeToken, getJwtSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired verification challenge token' });
      return;
    }

    if (payload.purpose !== 'mfa_challenge' || !payload.challengeId) {
      res.status(401).json({ error: 'Unauthorized', message: 'Malformed verification challenge token' });
      return;
    }

    const challenge = await db.getOtpChallengeById(String(payload.challengeId));
    if (!challenge || challenge.consumedAt) {
      res.status(401).json({ error: 'Unauthorized', message: 'Active verification challenge not found' });
      return;
    }

    if (challenge.provider === 'SUPABASE_EMAIL_OTP' || channel === 'email') {
      const emailRes = await sendSupabaseEmailOtp(challenge.email);
      if (!emailRes.ok) {
        res.status(502).json({
          error: 'Bad Gateway',
          message: emailRes.error || 'Failed to resend login verification email'
        });
        return;
      }
      const newExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await db.updateOtpChallengeCodeHash(challenge.id, undefined, newExpiresAt, 'SUPABASE_EMAIL_OTP', 'email');
      const newChallengeToken = signMfaChallengeToken({
        userId: challenge.userId,
        email: challenge.email,
        challengeId: challenge.id,
        organizationId: challenge.organizationId,
        channel: 'email'
      });
      res.json({
        challengeToken: newChallengeToken,
        channel: 'email',
        maskedDestination: maskEmailAddress(challenge.email),
        expiresInSeconds: 600
      });
      return;
    }

    const nextChannel: TwilioChannel =
      channel === 'sms' ? 'sms' : channel === 'whatsapp' ? 'whatsapp' : (challenge.channel === 'sms' ? 'sms' : 'whatsapp');

    const sendRes = await sendVerificationOtp(challenge.phone, 'sign-in', nextChannel);
    if (!sendRes.ok || !sendRes.provider) {
      res.status(502).json({
        error: 'Bad Gateway',
        message: sendRes.error || 'Failed to resend Twilio verification code'
      });
      return;
    }

    const resolvedChannel: OtpChannel = sendRes.channel || nextChannel;
    const newExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
    await db.updateOtpChallengeCodeHash(
      challenge.id,
      sendRes.codeHash,
      newExpiresAt,
      sendRes.provider,
      resolvedChannel
    );

    const newChallengeToken = signMfaChallengeToken({
      userId: challenge.userId,
      email: challenge.email,
      phone: challenge.phone,
      challengeId: challenge.id,
      organizationId: challenge.organizationId,
      channel: resolvedChannel
    });

    res.json({
      challengeToken: newChallengeToken,
      channel: resolvedChannel,
      maskedPhone: sendRes.maskedPhone,
      maskedDestination: sendRes.maskedPhone,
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
