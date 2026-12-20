import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

describe('Field Tracking & TrackHR API Test Suite', () => {
  const tempDbPath = path.join(os.tmpdir(), `teletrack-tracking-test-${process.pid}-${Date.now()}.json`);
  let app: Express;
  let ownerToken: string;
  let callerToken: string;
  let deviceApiKey: string;
  const orgId = '33333333-3333-3333-3333-333333333301';
  const rahulEmpId = '66666666-6666-6666-6666-666666666603';
  const snehaEmpId = '66666666-6666-6666-6666-666666666604';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_JSON_PATH = tempDbPath;
    process.env.SEED_DEMO_DATA = 'true';

    const { createApp } = await import('../src/app');
    app = createApp();

    const ownerRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@acme.com', password: 'Password123!' });
    expect(ownerRes.status).toBe(200);
    ownerToken = ownerRes.body.token;

    const callerRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'rahul@acme.com', password: 'Password123!' });
    expect(callerRes.status).toBe(200);
    callerToken = callerRes.body.token;

    const tokenRes = await request(app)
      .post('/api/v1/devices/enrollment-token')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-organization-id', orgId)
      .send({ employeeId: rahulEmpId });
    expect(tokenRes.status).toBe(200);

    const enrollRes = await request(app)
      .post('/api/v1/devices/enroll')
      .send({
        enrollmentToken: tokenRes.body.token,
        deviceIdentifier: 'android-tracking-test-uuid',
        deviceName: 'Tracking Pixel Test',
        model: 'Pixel 8',
        manufacturer: 'Google',
        osVersion: 'Android 14',
        appVersion: '1.0.0',
        permissionGranted: true
      });
    expect(enrollRes.status).toBe(201);
    deviceApiKey = enrollRes.body.deviceApiKey;
  });

  afterAll(() => {
    for (const candidate of [tempDbPath, `${tempDbPath}.${process.pid}.tmp`]) {
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    }
  });

  it('GET /api/v1/tracking/live returns live agents and summary', async () => {
    const res = await request(app)
      .get('/api/v1/tracking/live')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-organization-id', orgId);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.agents).toBeDefined();
    expect(res.body.data.summary).toBeDefined();
    expect(Array.isArray(res.body.data.agents)).toBe(true);
  });

  it('GET /api/v1/tracking/summary returns field metrics', async () => {
    const res = await request(app)
      .get('/api/v1/tracking/summary')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-organization-id', orgId);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.totalFieldAgents).toBeGreaterThanOrEqual(1);
    expect(res.body.data.totalDistanceTraveledKm).toBeDefined();
  });

  it('Blocks employee from impersonating another employee on check-in', async () => {
    const res = await request(app)
      .post('/api/v1/tracking/attendance/check-in')
      .set('Authorization', `Bearer ${callerToken}`)
      .set('x-organization-id', orgId)
      .send({
        employeeId: snehaEmpId,
        latitude: 12.9344,
        longitude: 77.619,
        address: 'Spoof attempt'
      });

    expect(res.status).toBe(403);
  });

  it('POST /api/v1/tracking/attendance/check-in records punch-in', async () => {
    const res = await request(app)
      .post('/api/v1/tracking/attendance/check-in')
      .set('Authorization', `Bearer ${callerToken}`)
      .set('x-organization-id', orgId)
      .send({
        employeeId: rahulEmpId,
        latitude: 12.9344,
        longitude: 77.619,
        address: 'Koramangala 4th Block, Bengaluru',
        batteryLevel: 94,
        isMock: false,
        remarks: 'Morning field shift started'
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('CHECKED_IN');
    expect(res.body.data.checkInLat).toBe(12.9344);
  });

  it('POST /api/v1/tracking/location/ping accepts x-device-api-key and preserves 0% battery', async () => {
    const res = await request(app)
      .post('/api/v1/tracking/location/ping')
      .set('x-device-api-key', deviceApiKey)
      .send({
        latitude: 12.961,
        longitude: 77.6387,
        speed: 38.5,
        heading: 45,
        batteryLevel: 0,
        isMockLocation: false,
        address: 'Domlur Flyover, Bengaluru'
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.inserted).toBe(1);
  });

  it('POST /api/v1/tracking/visits logs a client meeting', async () => {
    const res = await request(app)
      .post('/api/v1/tracking/visits')
      .set('Authorization', `Bearer ${callerToken}`)
      .set('x-organization-id', orgId)
      .send({
        employeeId: rahulEmpId,
        clientName: 'Sunil Nair',
        companyName: 'Apex Cloud Solutions',
        latitude: 12.9784,
        longitude: 77.6408,
        address: '100ft Road, Indiranagar',
        outcome: 'INTERESTED',
        notes: 'Requested proposal for 25 licenses',
        durationMinutes: 45
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.clientName).toBe('Sunil Nair');
    expect(res.body.data.outcome).toBe('INTERESTED');
  });

  it('GET /api/v1/tracking/route/:employeeId returns route replay data', async () => {
    const res = await request(app)
      .get(`/api/v1/tracking/route/${rahulEmpId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-organization-id', orgId);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.pings.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.pings.some((p: any) => p.batteryLevel === 0)).toBe(true);
    expect(res.body.data.totalDistanceKm).toBeDefined();
  });

  it('POST /api/v1/tracking/attendance/check-out calculates shift duration and distance', async () => {
    const res = await request(app)
      .post('/api/v1/tracking/attendance/check-out')
      .set('Authorization', `Bearer ${callerToken}`)
      .set('x-organization-id', orgId)
      .send({
        employeeId: rahulEmpId,
        latitude: 12.9125,
        longitude: 77.644,
        address: 'HSR Layout Sector 1 Hub',
        batteryLevel: 32,
        isMock: false,
        remarks: 'Field meetings completed. Shift closed.'
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('CHECKED_OUT');
    expect(res.body.data.totalDurationMinutes).toBeGreaterThanOrEqual(0);
  });

  it('GET /api/v1/tracking/attendance/history returns complete shift records', async () => {
    const res = await request(app)
      .get('/api/v1/tracking/attendance/history')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-organization-id', orgId);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });
});
