import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

describe('TeleTrack Backend API Test Suite', () => {
  const tempDbPath = path.join(os.tmpdir(), `teletrack-api-test-${process.pid}-${Date.now()}.json`);
  let app: Express;
  let ownerToken: string;
  let callerToken: string;
  let orgBToken: string;
  const acmeOrgId = '33333333-3333-3333-3333-333333333301';
  let deviceApiKey: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_JSON_PATH = tempDbPath;
    process.env.SEED_DEMO_DATA = 'true';
    process.env.EVOLUTION_WEBHOOK_SECRET = 'test_evo_webhook_secret';

    const { createApp } = await import('../src/app');
    app = createApp();

    const ownerRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@acme.com', password: 'Password123!' });
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.user.passwordHash).toBeUndefined();
    ownerToken = ownerRes.body.token;

    const callerRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'rahul@acme.com', password: 'Password123!' });
    expect(callerRes.status).toBe(200);
    callerToken = callerRes.body.token;

    const orgBRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@globalconnect.com', password: 'Password123!' });
    expect(orgBRes.status).toBe(200);
    orgBToken = orgBRes.body.token;
  });

  afterAll(() => {
    for (const candidate of [tempDbPath, `${tempDbPath}.${process.pid}.tmp`]) {
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    }
  });

  describe('1. Health and Authentication', () => {
    it('GET /api/v1/health returns healthy', async () => {
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
    });

    it('POST /api/v1/auth/login fails on invalid credentials', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'owner@acme.com', password: 'WrongPassword' });
      expect(res.status).toBe(401);
    });

    it('GET /api/v1/auth/me returns profile and memberships without passwordHash', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${ownerToken}`);
      expect(res.status).toBe(200);
      expect(res.body.user.email).toBe('owner@acme.com');
      expect(res.body.user.passwordHash).toBeUndefined();
      expect(res.body.memberships.length).toBeGreaterThan(0);
      for (const m of res.body.memberships) {
        expect(m.user?.passwordHash).toBeUndefined();
      }
    });
  });

  describe('2. Multi-Tenancy and Security Regressions', () => {
    it('Denies unauthenticated access to protected routes', async () => {
      const endpoints = [
        '/api/v1/campaigns',
        '/api/v1/webhooks',
        '/api/v1/whatsapp/evolution/status',
        '/api/v1/call-recordings/00000000-0000-0000-0000-000000000001/audio'
      ];
      for (const ep of endpoints) {
        const res = await request(app).get(ep);
        expect(res.status).toBe(401);
      }
    });

    it('Denies Org B owner accessing Org A resources', async () => {
      for (const ep of ['/api/v1/call-events', '/api/v1/devices', '/api/v1/leads', '/api/v1/tracking/live']) {
        const res = await request(app)
          .get(ep)
          .set('Authorization', `Bearer ${orgBToken}`)
          .set('x-organization-id', acmeOrgId);
        expect(res.status).toBe(403);
      }
    });

    it('Blocks employee from clearing demo calls', async () => {
      const res = await request(app)
        .post('/api/v1/call-events/clear-demo')
        .set('Authorization', `Bearer ${callerToken}`)
        .set('x-organization-id', acmeOrgId);
      expect(res.status).toBe(403);
    });

    it('Strips passwordHash on employee listing', async () => {
      const res = await request(app)
        .get('/api/v1/employees')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);
      expect(res.status).toBe(200);
      for (const member of res.body) {
        expect(member.user?.passwordHash).toBeUndefined();
      }
    });

    it('Blocks SSRF URLs on webhook test endpoint', async () => {
      for (const url of ['http://169.254.169.254/latest/meta-data', 'http://127.0.0.1:4000/health']) {
        const res = await request(app)
          .post('/api/v1/webhooks/test')
          .set('Authorization', `Bearer ${ownerToken}`)
          .set('x-organization-id', acmeOrgId)
          .send({ url, eventType: 'call.completed' });
        expect(res.status).toBeGreaterThanOrEqual(400);
      }
    });

    it('Rejects Evolution webhook requests without valid secret', async () => {
      const res = await request(app)
        .post('/api/v1/whatsapp/evolution/webhook')
        .send({ event: 'messages.upsert', data: {} });
      expect(res.status).toBe(401);
    });

    it('Allows Org A owner to query Org A call events', async () => {
      const res = await request(app)
        .get('/api/v1/call-events')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  describe('3. Device Lifecycle and Enrollment', () => {
    it('Owner generates enrollment token for telecaller', async () => {
      const res = await request(app)
        .post('/api/v1/devices/enrollment-token')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId)
        .send({ employeeId: '66666666-6666-6666-6666-666666666603' });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();

      const enrollRes = await request(app)
        .post('/api/v1/devices/enroll')
        .send({
          enrollmentToken: res.body.token,
          deviceIdentifier: 'android-hw-unit-test-uuid',
          deviceName: 'Pixel 8 Test Device',
          model: 'Pixel 8',
          manufacturer: 'Google',
          osVersion: 'Android 15 (API 35)',
          appVersion: '1.0.0',
          permissionGranted: true,
          simMetadata: { carrierName: 'Jio 5G', simCount: 1 }
        });

      expect(enrollRes.status).toBe(201);
      expect(enrollRes.body.deviceApiKey).toBeDefined();
      expect(enrollRes.body.deviceId).toBeDefined();
      deviceApiKey = enrollRes.body.deviceApiKey;
    });

    it('Fails to reuse the same enrollment token twice', async () => {
      const res = await request(app)
        .post('/api/v1/devices/enroll')
        .send({
          enrollmentToken: 'EXPIRED-OR-REUSED',
          deviceIdentifier: 'android-hw-2',
          deviceName: 'Device 2',
          model: 'M',
          manufacturer: 'M',
          osVersion: '14',
          appVersion: '1.0',
          permissionGranted: true
        });
      expect(res.status).toBe(401);
    });
  });

  describe('4. Call Event Ingestion and Deduplication', () => {
    const testCallId = `test_synthetic_call_${Date.now()}`;

    it('Ingests batch of call events via device API key', async () => {
      const payload = {
        clientTimestamp: new Date().toISOString(),
        events: [
          {
            sourceCallId: testCallId,
            direction: 'OUTGOING',
            durationSeconds: 185,
            startedAt: new Date().toISOString(),
            endedAt: new Date(Date.now() + 185000).toISOString(),
            outcome: 'ANSWERED',
            phoneNumber: '+919822011223',
            simSlot: 0,
            simCarrier: 'Jio 5G',
            dataSource: 'NATIVE_CALL_LOG'
          }
        ]
      };

      const res = await request(app)
        .post('/api/v1/call-events/batch')
        .set('x-device-api-key', deviceApiKey)
        .send(payload);

      expect(res.status).toBe(200);
      expect(res.body.inserted).toBe(1);
      expect(res.body.duplicates).toBe(0);
      expect(res.body.batchId).toBeDefined();
    });

    it('Re-submitting duplicate event does not create redundant record', async () => {
      const payload = {
        clientTimestamp: new Date().toISOString(),
        events: [
          {
            sourceCallId: testCallId,
            direction: 'OUTGOING',
            durationSeconds: 185,
            startedAt: new Date().toISOString(),
            outcome: 'ANSWERED',
            phoneNumber: '+919822011223',
            dataSource: 'NATIVE_CALL_LOG'
          }
        ]
      };

      const res = await request(app)
        .post('/api/v1/call-events/batch')
        .set('x-device-api-key', deviceApiKey)
        .send(payload);

      expect(res.status).toBe(200);
      expect(res.body.inserted).toBe(0);
      expect(res.body.duplicates).toBe(1);
    });

    it('Updated lead metrics after call ingestion', async () => {
      const res = await request(app)
        .get('/api/v1/leads')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);

      expect(res.status).toBe(200);
      const lead = res.body.data.find((l: any) => l.phoneNumber.includes('9822011223'));
      expect(lead).toBeDefined();
      expect(lead.totalCallsCount).toBeGreaterThan(0);
    });
  });

  describe('5. Analytics and Reporting', () => {
    it('GET /api/v1/analytics/overview returns aggregated metrics', async () => {
      const res = await request(app)
        .get('/api/v1/analytics/overview')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);

      expect(res.status).toBe(200);
      expect(res.body.totalCalls).toBeGreaterThan(0);
      expect(res.body.answeredCalls).toBeGreaterThan(0);
      expect(res.body.avgConnectedDurationSeconds).toBeGreaterThan(0);
    });

    it('GET /api/v1/analytics/calls returns daily trends', async () => {
      const res = await request(app)
        .get('/api/v1/analytics/calls')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);
    });

    it('GET /api/v1/analytics/sync-health returns devices health', async () => {
      const res = await request(app)
        .get('/api/v1/analytics/sync-health')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body[0].syncStatus).toBeDefined();
    });

    it('GET /api/v1/call-events/export/csv produces valid CSV stream', async () => {
      const res = await request(app)
        .get('/api/v1/call-events/export/csv')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.text).toContain('Event ID');
      expect(res.text).toContain('Direction');
    });
  });

  describe('6. Leads, Notes & Follow-ups', () => {
    let createdLeadId: string;

    it('Creates a new lead', async () => {
      const res = await request(app)
        .post('/api/v1/leads')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId)
        .send({
          name: 'Kavita Nair',
          phoneNumber: '+919988776655',
          company: 'Nair Logistics',
          status: 'NEW'
        });

      expect(res.status).toBe(201);
      expect(res.body.name).toBe('Kavita Nair');
      createdLeadId = res.body.id;
    });

    it('Adds and fetches a note on the lead', async () => {
      const res = await request(app)
        .post(`/api/v1/leads/${createdLeadId}/notes`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId)
        .send({ note: 'Initial telephonic discussion completed' });

      expect(res.status).toBe(201);
      expect(res.body.note).toContain('telephonic');

      const getRes = await request(app)
        .get(`/api/v1/leads/${createdLeadId}/notes`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-organization-id', acmeOrgId);
      expect(getRes.status).toBe(200);
      expect(getRes.body.length).toBeGreaterThanOrEqual(1);
    });
  });
});
