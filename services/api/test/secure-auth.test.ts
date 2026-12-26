import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { resetSupabaseBucketCache } from '../src/services/supabase.service';

describe('Secure Auth: Pre-Approved Org Allowlist, Org IDs, 4-Tier Roles, Twilio 2FA & Supabase', () => {
  const tempDbPath = path.join(os.tmpdir(), `teletrack-secure-auth-${process.pid}-${Date.now()}.json`);
  const tempUploadsDir = path.join(os.tmpdir(), `teletrack-uploads-${process.pid}-${Date.now()}`);
  const tempVisitsDir = path.join(os.tmpdir(), `teletrack-visits-${process.pid}-${Date.now()}`);

  let app: Express;
  let superAdminToken: string;
  let novaOrgId: string;
  let novaOrgCode: string;
  let novaOwnerToken: string;
  let novaOwnerMembershipId: string;
  let novaAdminToken: string;
  let novaAdminMembershipId: string;
  let novaManagerToken: string;
  let novaManagerMembershipId: string;
  let novaExecToken: string;
  let novaExecMembershipId: string;

  const envBackup: Record<string, string | undefined> = {};
  const managedEnvKeys = [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_RECORDINGS_BUCKET',
    'SUPABASE_VISIT_PHOTOS_BUCKET',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_VERIFY_SERVICE_SID',
    'TWILIO_WHATSAPP_FROM',
    'TWILIO_WHATSAPP_CONTENT_SID',
    'TWILIO_FROM_NUMBER',
    'TWILIO_DEFAULT_CHANNEL',
    'REQUIRE_TWILIO_MFA',
    'PREAPPROVED_ORG_ADMIN_EMAILS'
  ];

  function clearIntegrationEnv() {
    for (const k of managedEnvKeys) {
      delete process.env[k];
    }
    resetSupabaseBucketCache();
  }

  beforeAll(async () => {
    for (const k of managedEnvKeys) {
      envBackup[k] = process.env[k];
    }
    clearIntegrationEnv();

    process.env.NODE_ENV = 'test';
    process.env.DATABASE_JSON_PATH = tempDbPath;
    process.env.UPLOADS_DIR = tempUploadsDir;
    process.env.VISITS_UPLOADS_DIR = tempVisitsDir;
    process.env.SEED_DEMO_DATA = 'true';

    const { createApp } = await import('../src/app');
    app = createApp();

    const superRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'superadmin@teletrack.io', password: 'Password123!' });
    expect(superRes.status).toBe(200);
    superAdminToken = superRes.body.token;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearIntegrationEnv();
  });

  afterAll(() => {
    for (const k of managedEnvKeys) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
    for (const candidate of [tempDbPath, `${tempDbPath}.${process.pid}.tmp`]) {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    }
    for (const dir of [tempUploadsDir, tempVisitsDir]) {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('1. Pre-Approved Org Admin Allowlist & Twilio Signup OTP', () => {
    it('blocks unapproved email on check-org-email, signup/send-otp, register, and mobile enroll-register', async () => {
      const checkRes = await request(app)
        .post('/api/v1/auth/check-org-email')
        .send({ email: 'random@unapproved.com' });
      expect(checkRes.status).toBe(200);
      expect(checkRes.body.authorized).toBe(false);

      const otpRes = await request(app)
        .post('/api/v1/auth/signup/send-otp')
        .send({ email: 'random@unapproved.com', phone: '+919876543210' });
      expect(otpRes.status).toBe(403);

      const regRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'random@unapproved.com',
          password: 'Password123!',
          fullName: 'Random User',
          organizationName: 'Shadow Org'
        });
      expect(regRes.status).toBe(403);

      const mobileReg = await request(app)
        .post('/api/v1/devices/enroll-register')
        .send({
          mode: 'CREATE_ORG',
          organizationName: 'Shadow Mobile Org',
          fullName: 'Random Mobile',
          email: 'random@unapproved.com',
          password: 'Password123!',
          deviceIdentifier: 'dev-shadow-1',
          deviceName: 'Pixel',
          model: 'Pixel 8',
          manufacturer: 'Google',
          osVersion: '15',
          appVersion: '1.0.0',
          permissionGranted: true
        });
      expect(mobileReg.status).toBe(403);
    });

    it('allows Super Admin to authorize an org admin email, verifies Twilio OTP, and generates a unique Org ID', async () => {
      // Configure mocked Twilio Verify v2
      process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
      process.env.TWILIO_AUTH_TOKEN = 'test_twilio_token';
      process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/Verifications') && !url.includes('VerificationCheck')) {
          return new Response(JSON.stringify({ sid: 'VE_MOCK_1', status: 'pending' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (url.includes('/VerificationCheck')) {
          const bodyStr = String(init?.body || '');
          const approved = bodyStr.includes('Code=654321');
          return new Response(JSON.stringify({ status: approved ? 'approved' : 'pending' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      const authCreate = await request(app)
        .post('/api/v1/admin/org-authorizations')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          adminEmail: 'owner@novatech.io',
          organizationName: 'NovaTech Solutions',
          phone: '+919876501234',
          maxDevices: 50,
          expiresInDays: 7
        });
      expect(authCreate.status).toBe(201);
      expect(authCreate.body.status).toBe('PENDING');

      const checkRes = await request(app)
        .post('/api/v1/auth/check-org-email')
        .send({ email: 'owner@novatech.io' });
      expect(checkRes.status).toBe(200);
      expect(checkRes.body.authorized).toBe(true);
      expect(checkRes.body.organizationName).toBe('NovaTech Solutions');
      expect(checkRes.body.otpRequired).toBe(true);

      // Sending OTP succeeds via Twilio Verify
      const otpRes = await request(app)
        .post('/api/v1/auth/signup/send-otp')
        .send({ email: 'owner@novatech.io', phone: '+919876501234' });
      expect(otpRes.status).toBe(200);
      expect(otpRes.body.challengeId).toBeDefined();
      expect(otpRes.body.maskedPhone).toContain('1234');

      // Missing OTP fails with 400
      const noOtpReg = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'owner@novatech.io',
          password: 'Password123!',
          fullName: 'Priya Menon',
          organizationName: 'NovaTech Solutions',
          phone: '+919876501234'
        });
      expect(noOtpReg.status).toBe(400);

      // Wrong OTP fails with 401
      const wrongOtpReg = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'owner@novatech.io',
          password: 'Password123!',
          fullName: 'Priya Menon',
          organizationName: 'NovaTech Solutions',
          phone: '+919876501234',
          challengeId: otpRes.body.challengeId,
          otpCode: '000000'
        });
      expect(wrongOtpReg.status).toBe(401);

      // Valid OTP succeeds and creates Organization + unique Org ID + ORG_OWNER
      const okReg = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'owner@novatech.io',
          password: 'Password123!',
          fullName: 'Priya Menon',
          organizationName: 'NovaTech Solutions',
          phone: '+919876501234',
          challengeId: otpRes.body.challengeId,
          otpCode: '654321'
        });
      expect(okReg.status).toBe(201);
      expect(okReg.body.orgCode).toMatch(/^ORG-NOVA-[A-F0-9]{4}$/);
      expect(okReg.body.organization.adminEmail).toBe('owner@novatech.io');
      expect(okReg.body.organization.maxDevices).toBe(50);
      expect(okReg.body.membership.role).toBe('ORG_OWNER');
      expect(okReg.body.user.phoneVerified).toBe(true);
      expect(fetchSpy).toHaveBeenCalled();

      novaOrgId = okReg.body.organization.id;
      novaOrgCode = okReg.body.orgCode;
      novaOwnerToken = okReg.body.token;
      novaOwnerMembershipId = okReg.body.membership.id;

      // Authorization is now marked USED with generated orgCode
      const listAuths = await request(app)
        .get('/api/v1/admin/org-authorizations')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(listAuths.status).toBe(200);
      const usedEntry = listAuths.body.find((a: any) => a.adminEmail === 'owner@novatech.io');
      expect(usedEntry.status).toBe('USED');
      expect(usedEntry.orgCode).toBe(novaOrgCode);
    });
  });

  describe('2. Twilio 2FA Login Flow & MFA Token Isolation', () => {
    it('enforces 2FA on login, rejects MFA challengeToken as Bearer token, and completes login via verify-otp', async () => {
      process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
      process.env.TWILIO_AUTH_TOKEN = 'test_twilio_token';
      process.env.TWILIO_VERIFY_SERVICE_SID = 'VA_TEST_SERVICE';

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/Verifications') && !url.includes('VerificationCheck')) {
          return new Response(JSON.stringify({ sid: 'VE_LOGIN_1', status: 'pending' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (url.includes('/VerificationCheck')) {
          const bodyStr = String(init?.body || '');
          const approved = bodyStr.includes('Code=112233');
          return new Response(JSON.stringify({ status: approved ? 'approved' : 'pending' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      // Unknown Org ID returns 404
      const badOrgRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'owner@novatech.io', password: 'Password123!', orgCode: 'ORG-FAKE-9999' });
      expect(badOrgRes.status).toBe(404);

      // Valid login with Org ID triggers Twilio 2FA
      const step1 = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'owner@novatech.io', password: 'Password123!', orgCode: novaOrgCode });
      expect(step1.status).toBe(200);
      expect(step1.body.mfaRequired).toBe(true);
      expect(step1.body.token).toBeUndefined();
      expect(step1.body.challengeToken).toBeDefined();

      // CRITICAL: challengeToken MUST NOT be accepted as an access token
      const bypassAttempt = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${step1.body.challengeToken}`);
      expect(bypassAttempt.status).toBe(401);

      // Wrong OTP fails with 401
      const badOtp = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: step1.body.challengeToken, code: '999999' });
      expect(badOtp.status).toBe(401);

      // Resend OTP works and returns a fresh challengeToken
      const resendRes = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ challengeToken: step1.body.challengeToken });
      expect(resendRes.status).toBe(200);
      expect(resendRes.body.challengeToken).toBeDefined();

      // Valid OTP completes 2FA and issues real access token
      const step2 = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: resendRes.body.challengeToken, code: '112233' });
      expect(step2.status).toBe(200);
      expect(step2.body.mfaRequired).toBe(false);
      expect(step2.body.token).toBeDefined();
      expect(step2.body.activeOrganizationId).toBe(novaOrgId);

      // Replaying the consumed challenge fails with 401
      const replay = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: resendRes.body.challengeToken, code: '112233' });
      expect(replay.status).toBe(401);
    });
  });

  describe('3. 4-Tier Role Hierarchy (Owner > Admin > Manager > Executive)', () => {
    it('enforces creation, escalation, password reset, and org creation boundaries across roles', async () => {
      // Owner creates ORG_ADMIN, MANAGER, and EXECUTIVE
      const adminCreate = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaOwnerToken}`)
        .set('x-organization-id', novaOrgId)
        .send({
          fullName: 'Anita Admin',
          email: 'admin@novatech.io',
          password: 'Password123!',
          role: 'ORG_ADMIN'
        });
      expect(adminCreate.status).toBe(201);
      expect(adminCreate.body.role).toBe('ORG_ADMIN');
      expect(adminCreate.body.credentials.orgCode).toBe(novaOrgCode);
      novaAdminMembershipId = adminCreate.body.id;

      const mgrCreate = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaOwnerToken}`)
        .set('x-organization-id', novaOrgId)
        .send({
          fullName: 'Mohan Manager',
          email: 'manager@novatech.io',
          password: 'Password123!',
          role: 'MANAGER'
        });
      expect(mgrCreate.status).toBe(201);
      novaManagerMembershipId = mgrCreate.body.id;

      const execCreate = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaOwnerToken}`)
        .set('x-organization-id', novaOrgId)
        .send({
          fullName: 'Kiran Executive',
          email: 'exec@novatech.io',
          password: 'Password123!',
          role: 'EXECUTIVE'
        });
      expect(execCreate.status).toBe(201);
      expect(execCreate.body.role).toBe('EXECUTIVE');
      novaExecMembershipId = execCreate.body.id;

      // Sign in each tier (with Org ID)
      const [adminLogin, mgrLogin, execLogin] = await Promise.all([
        request(app).post('/api/v1/auth/login').send({ email: 'admin@novatech.io', password: 'Password123!', orgCode: novaOrgCode }),
        request(app).post('/api/v1/auth/login').send({ email: 'manager@novatech.io', password: 'Password123!', orgCode: novaOrgCode }),
        request(app).post('/api/v1/auth/login').send({ email: 'exec@novatech.io', password: 'Password123!', orgCode: novaOrgCode })
      ]);
      novaAdminToken = adminLogin.body.token;
      novaManagerToken = mgrLogin.body.token;
      novaExecToken = execLogin.body.token;

      // ORG_ADMIN CAN create an EXECUTIVE
      const adminCreatesExec = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId)
        .send({
          fullName: 'Second Exec',
          email: 'exec2@novatech.io',
          password: 'Password123!',
          role: 'EXECUTIVE'
        });
      expect(adminCreatesExec.status).toBe(201);

      // ORG_ADMIN CANNOT create another ORG_ADMIN
      const adminCreatesAdmin = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId)
        .send({
          fullName: 'Rogue Admin',
          email: 'rogue@novatech.io',
          password: 'Password123!',
          role: 'ORG_ADMIN'
        });
      expect(adminCreatesAdmin.status).toBe(403);

      // ORG_ADMIN CANNOT modify or reset ORG_OWNER password
      const adminPatchesOwner = await request(app)
        .patch(`/api/v1/employees/${novaOwnerMembershipId}`)
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId)
        .send({ role: 'EXECUTIVE' });
      expect(adminPatchesOwner.status).toBe(403);

      const adminResetsOwner = await request(app)
        .post(`/api/v1/employees/${novaOwnerMembershipId}/reset-password`)
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId)
        .send({ password: 'NewPassword99!' });
      expect(adminResetsOwner.status).toBe(403);

      // MANAGER CANNOT invite users
      const mgrInvite = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaManagerToken}`)
        .set('x-organization-id', novaOrgId)
        .send({ fullName: 'Blocked', email: 'blocked@novatech.io', role: 'EXECUTIVE' });
      expect(mgrInvite.status).toBe(403);

      // EXECUTIVE CANNOT create an organization via POST /organizations (allowlist bypass prevention)
      const execCreateOrg = await request(app)
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${novaExecToken}`)
        .send({ name: 'Unauthorized Org' });
      expect(execCreateOrg.status).toBe(403);

      // EXECUTIVE CANNOT view another employee's field route
      const execViewOtherRoute = await request(app)
        .get(`/api/v1/tracking/route/${novaManagerMembershipId}`)
        .set('Authorization', `Bearer ${novaExecToken}`)
        .set('x-organization-id', novaOrgId);
      expect(execViewOtherRoute.status).toBe(403);

      // MANAGER CAN view executive's field route
      const mgrViewExecRoute = await request(app)
        .get(`/api/v1/tracking/route/${novaExecMembershipId}`)
        .set('Authorization', `Bearer ${novaManagerToken}`)
        .set('x-organization-id', novaOrgId);
      expect(mgrViewExecRoute.status).toBe(200);
    });
  });

  describe('4. Supabase Auth & Supabase Storage Integration (Mocked REST)', () => {
    it('provisions users in Supabase Auth, authenticates via Supabase token, and stores media in private Supabase Storage buckets', async () => {
      process.env.SUPABASE_URL = 'https://demo-project.supabase.co';
      process.env.SUPABASE_ANON_KEY = 'anon_key_test';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service_role_key_test';
      process.env.PREAPPROVED_ORG_ADMIN_EMAILS = 'supa-owner@cloudcorp.io';

      const supaCalls: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        supaCalls.push(`${method} ${url}`);

        // Supabase Auth: create admin user
        if (method === 'POST' && url.endsWith('/auth/v1/admin/users')) {
          return new Response(JSON.stringify({ id: '99999999-9999-4999-a999-999999999901', email: 'supa-owner@cloudcorp.io' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        // Supabase Auth: password grant login
        if (method === 'POST' && url.includes('/auth/v1/token?grant_type=password')) {
          const parsed = JSON.parse(String(init?.body || '{}'));
          if (parsed.password === 'SupaPass123!') {
            return new Response(
              JSON.stringify({
                access_token: 'supa_jwt_access_token_xyz',
                user: { id: '99999999-9999-4999-a999-999999999901', email: parsed.email }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        // Supabase Auth: verify Bearer token
        if (method === 'GET' && url.endsWith('/auth/v1/user')) {
          const auth = (init?.headers as Record<string, string>)?.Authorization || '';
          if (auth === 'Bearer supa_jwt_access_token_xyz') {
            return new Response(
              JSON.stringify({ id: '99999999-9999-4999-a999-999999999901', email: 'supa-owner@cloudcorp.io' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ msg: 'Invalid JWT' }), { status: 401 });
        }
        // Supabase Storage: ensure bucket
        if (method === 'POST' && url.endsWith('/storage/v1/bucket')) {
          return new Response(JSON.stringify({ name: 'ok' }), { status: 200 });
        }
        // Supabase Storage: upload object
        if (method === 'POST' && url.includes('/storage/v1/object/') && !url.includes('/sign/')) {
          return new Response(JSON.stringify({ Key: 'uploaded' }), { status: 200 });
        }
        // Supabase Storage: create signed URL
        if (method === 'POST' && url.includes('/storage/v1/object/sign/')) {
          return new Response(
            JSON.stringify({ signedURL: '/object/sign/bucket/path?token=signed123' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected Supabase fetch: ${method} ${url}`);
      });

      // 1. Env pre-approved email registers -> provisions user in Supabase Auth
      const regRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'supa-owner@cloudcorp.io',
          password: 'SupaPass123!',
          fullName: 'Cloud Owner',
          organizationName: 'CloudCorp India'
        });
      expect(regRes.status).toBe(201);
      expect(regRes.body.user.supabaseUserId).toBe('99999999-9999-4999-a999-999999999901');
      const cloudOrgId = regRes.body.organization.id;

      // 2. Login verifies against Supabase Auth
      const badLogin = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'supa-owner@cloudcorp.io', password: 'WrongPassword!' });
      expect(badLogin.status).toBe(401);

      const goodLogin = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'supa-owner@cloudcorp.io', password: 'SupaPass123!' });
      expect(goodLogin.status).toBe(200);

      // 3. Direct Supabase Auth JWT is accepted by requireUserAuth
      const supaMe = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer supa_jwt_access_token_xyz');
      expect(supaMe.status).toBe(200);
      expect(supaMe.body.user.email).toBe('supa-owner@cloudcorp.io');

      // 4. Upload visit proof photo -> stored in Supabase Storage private bucket
      const photoUpload = await request(app)
        .post('/api/v1/tracking/visits/upload-photo')
        .set('Authorization', 'Bearer supa_jwt_access_token_xyz')
        .set('x-organization-id', cloudOrgId)
        .attach('photo', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
          filename: 'proof.png',
          contentType: 'image/png'
        });
      expect(photoUpload.status).toBe(201);
      expect(photoUpload.body.storage).toBe('supabase');
      expect(photoUpload.body.photoStoragePath).toContain(cloudOrgId);
      expect(photoUpload.body.photoUrl).toContain('https://demo-project.supabase.co/storage/v1/object/sign/');

      // 5. Create visit with photoStoragePath & verify GET /visits refreshes signed URL
      const visitRes = await request(app)
        .post('/api/v1/tracking/visits')
        .set('Authorization', 'Bearer supa_jwt_access_token_xyz')
        .set('x-organization-id', cloudOrgId)
        .send({
          clientName: 'Metro Retail',
          latitude: 19.076,
          longitude: 72.8777,
          outcome: 'INTERESTED',
          photoStoragePath: photoUpload.body.photoStoragePath
        });
      expect(visitRes.status).toBe(201);

      const visitsList = await request(app)
        .get('/api/v1/tracking/visits')
        .set('Authorization', 'Bearer supa_jwt_access_token_xyz')
        .set('x-organization-id', cloudOrgId);
      expect(visitsList.status).toBe(200);
      expect(visitsList.body.data[0].photoUrl).toContain('https://demo-project.supabase.co/storage/v1/object/sign/');

      // 6. Auth config reflects Supabase Auth + Storage enabled
      const cfgRes = await request(app).get('/api/v1/auth/config');
      expect(cfgRes.status).toBe(200);
      expect(cfgRes.body.supabaseAuthEnabled).toBe(true);
      expect(cfgRes.body.supabaseStorageEnabled).toBe(true);
      expect(cfgRes.body.emailOtpEnabled).toBe(true);
      expect(cfgRes.body.allowlistRequired).toBe(true);
    });
  });

  describe('5. Passwordless WhatsApp Login (Twilio) & Email OTP Login (Supabase)', () => {
    it('completes passwordless WhatsApp login using approved Meta authentication template and switches to SMS on resend', async () => {
      process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_WA_SID';
      process.env.TWILIO_AUTH_TOKEN = 'test_wa_token';
      process.env.TWILIO_WHATSAPP_FROM = 'whatsapp:+18316037224';
      process.env.TWILIO_WHATSAPP_CONTENT_SID = 'HXa47ac9606e14a9fee50047f4c34ca7fa';
      process.env.TWILIO_FROM_NUMBER = '+18316037224';
      process.env.TWILIO_DEFAULT_CHANNEL = 'whatsapp';

      let lastSentOtp = '';
      const sentBodies: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const bodyStr = String(init?.body || '');
        if (url.includes('/Messages.json')) {
          sentBodies.push(bodyStr);
          const params = new URLSearchParams(bodyStr);
          if (params.get('ContentVariables')) {
            lastSentOtp = JSON.parse(params.get('ContentVariables')!)['1'];
          } else if (params.get('Body')) {
            const m = params.get('Body')!.match(/\b(\d{6})\b/);
            if (m) lastSentOtp = m[1];
          }
          return new Response(JSON.stringify({ sid: 'SM_MOCK_WA_1' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        throw new Error(`Unexpected Twilio fetch: ${url}`);
      });

      // Brand-new phone completes WhatsApp OTP -> asks for Org ID -> pending admin approval -> role assignment -> access granted!
      const newPhoneSend = await request(app)
        .post('/api/v1/auth/whatsapp/send-otp')
        .send({ phone: '+919800112233', channel: 'whatsapp' });
      expect(newPhoneSend.status).toBe(200);
      expect(newPhoneSend.body.mfaRequired).toBe(true);
      expect(newPhoneSend.body.channel).toBe('whatsapp');
      const newPhoneOtp = lastSentOtp;
      expect(newPhoneOtp).toMatch(/^\d{6}$/);

      const firstParams = new URLSearchParams(sentBodies[0]);
      expect(firstParams.get('To')).toBe('whatsapp:+919800112233');
      expect(firstParams.get('From')).toBe('whatsapp:+18316037224');
      expect(firstParams.get('ContentSid')).toBe('HXa47ac9606e14a9fee50047f4c34ca7fa');

      // Challenge token cannot bypass requireUserAuth
      const bypass = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${newPhoneSend.body.challengeToken}`);
      expect(bypass.status).toBe(401);

      // Resend can switch cleanly to SMS
      const smsResend = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ challengeToken: newPhoneSend.body.challengeToken, channel: 'sms' });
      expect(smsResend.status).toBe(200);
      expect(smsResend.body.channel).toBe('sms');

      // Verify OTP -> returns NEEDS_ORG_ID onboardingToken (NOT a full access token!)
      const newPhoneVerify = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: smsResend.body.challengeToken, code: lastSentOtp });
      expect(newPhoneVerify.status).toBe(200);
      expect(newPhoneVerify.body.onboardingRequired).toBe(true);
      expect(newPhoneVerify.body.onboardingStatus).toBe('NEEDS_ORG_ID');
      expect(newPhoneVerify.body.token).toBeUndefined();
      expect(newPhoneVerify.body.onboardingToken).toBeDefined();

      // CRITICAL: onboardingToken MUST be rejected by requireUserAuth
      const onboardingBypass = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${newPhoneVerify.body.onboardingToken}`);
      expect(onboardingBypass.status).toBe(401);

      // Submit Org ID -> creates PENDING_APPROVAL join request
      const submitOrgRes = await request(app)
        .post('/api/v1/auth/whatsapp/submit-org')
        .send({
          onboardingToken: newPhoneVerify.body.onboardingToken,
          orgCode: novaOrgCode,
          fullName: 'Rohan WhatsApp',
          email: 'rohan.wa@novatech.io'
        });
      expect(submitOrgRes.status).toBe(201);
      expect(submitOrgRes.body.onboardingStatus).toBe('PENDING_APPROVAL');
      expect(submitOrgRes.body.pendingRequest.orgCode).toBe(novaOrgCode);
      const joinRequestId = submitOrgRes.body.pendingRequest.id;

      // While pending, check-approval still returns PENDING_APPROVAL without a token
      const stillPending = await request(app)
        .post('/api/v1/auth/whatsapp/check-approval')
        .send({ onboardingToken: newPhoneVerify.body.onboardingToken });
      expect(stillPending.status).toBe(200);
      expect(stillPending.body.onboardingStatus).toBe('PENDING_APPROVAL');
      expect(stillPending.body.token).toBeUndefined();

      // Org Admin sees the pending request
      const listReqs = await request(app)
        .get('/api/v1/employees/join-requests')
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId);
      expect(listReqs.status).toBe(200);
      expect(listReqs.body.some((r: any) => r.id === joinRequestId && r.status === 'PENDING')).toBe(true);

      // ORG_ADMIN cannot approve with ORG_ADMIN role (4-tier hierarchy enforced!)
      const adminEscalation = await request(app)
        .post(`/api/v1/employees/join-requests/${joinRequestId}/approve`)
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId)
        .send({ role: 'ORG_ADMIN' });
      expect(adminEscalation.status).toBe(403);

      // ORG_ADMIN approves and assigns MANAGER role
      const approveRes = await request(app)
        .post(`/api/v1/employees/join-requests/${joinRequestId}/approve`)
        .set('Authorization', `Bearer ${novaAdminToken}`)
        .set('x-organization-id', novaOrgId)
        .send({ role: 'MANAGER' });
      expect(approveRes.status).toBe(200);
      expect(approveRes.body.membership.role).toBe('MANAGER');

      // Now check-approval grants full access token!
      const approvedCheck = await request(app)
        .post('/api/v1/auth/whatsapp/check-approval')
        .send({ onboardingToken: newPhoneVerify.body.onboardingToken });
      expect(approvedCheck.status).toBe(200);
      expect(approvedCheck.body.onboardingRequired).toBe(false);
      expect(approvedCheck.body.token).toBeDefined();
      expect(approvedCheck.body.activeOrganizationId).toBe(novaOrgId);

      // RULE: One phone number can be part of ONLY ONE org — submitting another org's ID is rejected (403)
      const secondOrgAttempt = await request(app)
        .post('/api/v1/auth/whatsapp/submit-org')
        .send({
          onboardingToken: newPhoneVerify.body.onboardingToken,
          orgCode: 'ORG-ACME-3301'
        });
      expect(secondOrgAttempt.status).toBe(403);

      // Inviting another user with an already-registered phone number is rejected (409)
      const dupPhoneInvite = await request(app)
        .post('/api/v1/employees/invitations')
        .set('Authorization', `Bearer ${novaOwnerToken}`)
        .set('x-organization-id', novaOrgId)
        .send({
          fullName: 'Duplicate Phone User',
          email: 'dupphone@novatech.io',
          phone: '+919800112233',
          role: 'EXECUTIVE'
        });
      expect(dupPhoneInvite.status).toBe(409);

      // RULE: One admin can own ONLY ONE org — NovaTech owner cannot create a second org even if env-allowlisted
      process.env.PREAPPROVED_ORG_ADMIN_EMAILS = 'owner@novatech.io';
      const secondOwnedOrg = await request(app)
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${novaOwnerToken}`)
        .send({ name: 'Second Illegal Org' });
      expect(secondOwnedOrg.status).toBe(409);

      // Returning approved member entering their own Org ID after WhatsApp auth gets immediate access
      const returningSend = await request(app)
        .post('/api/v1/auth/whatsapp/send-otp')
        .send({ phone: '+919876501234', orgCode: novaOrgCode, channel: 'whatsapp' });
      expect(returningSend.status).toBe(200);
      const returningVerify = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: returningSend.body.challengeToken, code: lastSentOtp });
      expect(returningVerify.status).toBe(200);
      expect(returningVerify.body.token).toBeDefined();
      expect(returningVerify.body.user.email).toBe('owner@novatech.io');
      expect(returningVerify.body.activeOrganizationId).toBe(novaOrgId);
    });

    it('completes passwordless Email OTP login via Supabase Auth', async () => {
      process.env.SUPABASE_URL = 'https://demo-project.supabase.co';
      process.env.SUPABASE_ANON_KEY = 'anon_key_test';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service_role_key_test';

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        if (method === 'POST' && url.endsWith('/auth/v1/admin/users')) {
          return new Response(JSON.stringify({ id: '99999999-9999-4999-a999-999999999955', email: 'owner@novatech.io' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (method === 'POST' && url.endsWith('/auth/v1/otp')) {
          return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (method === 'POST' && url.endsWith('/auth/v1/verify')) {
          const parsed = JSON.parse(String(init?.body || '{}'));
          if (parsed.type === 'email' && parsed.token === '789012') {
            return new Response(
              JSON.stringify({ user: { id: '99999999-9999-4999-a999-999999999955', email: parsed.email } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ msg: 'Token has expired or is invalid' }), { status: 403 });
        }
        throw new Error(`Unexpected Supabase Email OTP fetch: ${method} ${url}`);
      });

      const sendRes = await request(app)
        .post('/api/v1/auth/email/send-otp')
        .send({ email: 'owner@novatech.io', orgCode: novaOrgCode });
      expect(sendRes.status).toBe(200);
      expect(sendRes.body.channel).toBe('email');
      expect(sendRes.body.maskedDestination).toContain('@novatech.io');

      const badVerify = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: sendRes.body.challengeToken, code: '000000' });
      expect(badVerify.status).toBe(401);

      const goodVerify = await request(app)
        .post('/api/v1/auth/verify-otp')
        .send({ challengeToken: sendRes.body.challengeToken, code: '789012' });
      expect(goodVerify.status).toBe(200);
      expect(goodVerify.body.mfaRequired).toBe(false);
      expect(goodVerify.body.token).toBeDefined();
      expect(goodVerify.body.user.email).toBe('owner@novatech.io');
    });
  });
});
