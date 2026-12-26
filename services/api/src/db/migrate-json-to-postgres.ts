import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { Pool } from 'pg';

dotenv.config();

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_REGEX.test(val);
}

/**
 * Keep valid UUIDs verbatim; deterministically map legacy string IDs
 * (e.g. "tmpl-quotation", "camp-001") into valid RFC-4122-shaped UUIDs.
 */
function toUuid(val: string | undefined | null): string | null {
  if (!val) return null;
  if (isUuid(val)) return val.toLowerCase();
  const hash = crypto.createHash('sha256').update(`teletrack:${val}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function entriesValues<T = any>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 0) return [];
  const first = raw[0];
  if (Array.isArray(first) && first.length === 2 && typeof first[0] === 'string') {
    return raw.map((pair: [string, T]) => pair[1]);
  }
  return raw as T[];
}

function parseArgs() {
  const args = process.argv.slice(2);
  let inputPath =
    process.env.DATABASE_JSON_PATH ||
    (process.env.DATA_DIR
      ? path.join(process.env.DATA_DIR, 'database.json')
      : path.resolve(process.cwd(), 'data', 'database.json'));
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dry-run') {
      dryRun = true;
    } else if (args[i] === '--input' && args[i + 1]) {
      inputPath = path.resolve(args[i + 1]);
      i++;
    }
  }
  return { inputPath, dryRun };
}

async function main() {
  const { inputPath, dryRun } = parseArgs();
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input database JSON not found: ${inputPath}`);
  }

  console.log(`[migrate] Reading ${inputPath} (read-only)...`);
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));

  const plans = entriesValues(raw.subscriptionPlans);
  const profiles = entriesValues(raw.profiles);
  const orgs = entriesValues(raw.organizations);
  const orgSubs = entriesValues(raw.organizationSubscriptions);
  const teams = entriesValues(raw.teams);
  const memberships = entriesValues(raw.memberships);
  const devices = entriesValues(raw.devices);
  const deviceSessions = entriesValues(raw.deviceSessions);
  const enrollmentTokens = entriesValues(raw.enrollmentTokens);
  const syncBatches = entriesValues(raw.syncBatches);
  const leads = entriesValues(raw.leads);
  const callEvents = entriesValues(raw.callEvents);
  const leadNotes = entriesValues(raw.leadNotes);
  const followUps = entriesValues(raw.followUps);
  const auditLogs = entriesValues(raw.auditLogs);
  const desktopDevices = entriesValues(raw.desktopDevices);
  const desktopSessions = entriesValues(raw.desktopSessions);
  const desktopSlots = entriesValues(raw.desktopActivitySlots);
  const desktopClocks = entriesValues(raw.desktopClockEvents);
  const campaigns = entriesValues(raw.callingCampaigns);
  const waTemplates = entriesValues(raw.whatsAppTemplates);
  const webhooks = entriesValues(raw.webhooks);
  const attendances = entriesValues(raw.attendances);
  const pings = entriesValues(raw.locationPings);
  const visits = entriesValues(raw.clientVisits);

  const summary = {
    subscriptionPlans: plans.length,
    profiles: profiles.length,
    organizations: orgs.length,
    organizationSubscriptions: orgSubs.length,
    teams: teams.length,
    memberships: memberships.length,
    devices: devices.length,
    deviceSessions: deviceSessions.length,
    enrollmentTokens: enrollmentTokens.length,
    syncBatches: syncBatches.length,
    leads: leads.length,
    callEvents: callEvents.length,
    leadNotes: leadNotes.length,
    followUps: followUps.length,
    auditLogs: auditLogs.length,
    desktopDevices: desktopDevices.length,
    desktopSessions: desktopSessions.length,
    desktopActivitySlots: desktopSlots.length,
    desktopClockEvents: desktopClocks.length,
    callingCampaigns: campaigns.length,
    campaignLeads: campaigns.reduce((n: number, c: any) => n + (Array.isArray(c.leads) ? c.leads.length : 0), 0),
    whatsAppTemplates: waTemplates.length,
    webhooks: webhooks.length,
    attendances: attendances.length,
    locationPings: pings.length,
    clientVisits: visits.length
  };

  console.log('[migrate] Source counts:', JSON.stringify(summary, null, 2));

  // Verify non-UUID mappings in dry-run
  const mappedNonUuids: string[] = [];
  for (const [label, rows] of Object.entries({
    profiles, orgs, teams, memberships, devices, syncBatches, leads, callEvents,
    desktopDevices, campaigns, waTemplates, webhooks, attendances, visits
  })) {
    for (const r of rows as any[]) {
      if (r?.id && !isUuid(r.id)) {
        mappedNonUuids.push(`${label}:${r.id}`);
      }
    }
  }
  if (mappedNonUuids.length > 0) {
    console.log(`[migrate] Deterministic UUID mapping will be applied to ${mappedNonUuids.length} legacy ID(s):`, mappedNonUuids.slice(0, 10));
  }

  if (dryRun) {
    console.log('[migrate] Dry-run complete. Zero changes made.');
    return;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('Set DATABASE_URL before running migration (or pass --dry-run to inspect).');
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined
  });

  const client = await pool.connect();
  const inserted: Record<string, number> = {};
  const bump = (table: string, count: number | null) => {
    inserted[table] = (inserted[table] || 0) + (count ?? 0);
  };

  try {
    await client.query('BEGIN');

    for (const p of plans as any[]) {
      const r = await client.query(
        `INSERT INTO subscription_plans (id, name, code, max_devices, max_employees, retention_days, price_monthly, features)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [toUuid(p.id), p.name, p.code, p.maxDevices, p.maxEmployees, p.retentionDays, p.priceMonthly ?? 0, JSON.stringify(p.features || [])]
      );
      bump('subscription_plans', r.rowCount);
    }

    const profileIds = new Set<string>();
    const seenUsernames = new Set<string>();
    for (const u of profiles as any[]) {
      const id = toUuid(u.id)!;
      profileIds.add(id);
      let finalUsername: string | null = u.username ? String(u.username).toLowerCase().trim() : null;
      if (finalUsername && seenUsernames.has(finalUsername)) {
        const domainPart = String(u.email || '').split('@')[1]?.split('.')[0]?.replace(/[^a-z0-9]/gi, '').toLowerCase();
        const candidate = domainPart ? `${finalUsername}_${domainPart}` : `${finalUsername}_${id.slice(0, 4)}`;
        finalUsername = seenUsernames.has(candidate) ? `${finalUsername}_${id.slice(0, 6)}` : candidate;
      }
      if (finalUsername) seenUsernames.add(finalUsername);

      const r = await client.query(
        `INSERT INTO profiles (id, email, username, full_name, avatar_url, phone, phone_verified, mfa_enabled, supabase_user_id, password_hash, is_super_admin, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          String(u.email).toLowerCase(),
          finalUsername,
          u.fullName,
          u.avatarUrl ?? null,
          u.phone ?? null,
          Boolean(u.phoneVerified),
          u.mfaEnabled !== false,
          u.supabaseUserId ? toUuid(u.supabaseUserId) : null,
          u.passwordHash ?? null,
          Boolean(u.isSuperAdmin),
          u.createdAt || new Date().toISOString(),
          u.updatedAt || new Date().toISOString()
        ]
      );
      bump('profiles', r.rowCount);
    }

    const orgIds = new Set<string>();
    for (const o of orgs as any[]) {
      const id = toUuid(o.id)!;
      orgIds.add(id);
      const fallbackOrgCode = `ORG-${String(o.slug || o.name || 'CORP').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'CORP'}-${id.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
      const r = await client.query(
        `INSERT INTO organizations (id, org_code, name, slug, admin_email, logo_url, timezone, retention_days, mask_phone_numbers, require_mfa, max_devices, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING`,
        [
          id, o.orgCode || fallbackOrgCode, o.name, String(o.slug).toLowerCase(), o.adminEmail ? String(o.adminEmail).toLowerCase() : null,
          o.logoUrl ?? null, o.timezone || 'UTC',
          o.retentionDays ?? 90, Boolean(o.maskPhoneNumbers), o.requireMfa !== false, o.maxDevices ?? 10,
          o.createdAt || new Date().toISOString(), o.updatedAt || new Date().toISOString()
        ]
      );
      bump('organizations', r.rowCount);
    }

    for (const s of orgSubs as any[]) {
      const orgId = toUuid(s.organizationId);
      if (!orgId || !orgIds.has(orgId)) continue;
      const r = await client.query(
        `INSERT INTO organization_subscriptions (id, organization_id, plan_id, status, current_period_start, current_period_end, cancel_at_period_end)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [toUuid(s.id), orgId, toUuid(s.planId), s.status || 'ACTIVE', s.currentPeriodStart, s.currentPeriodEnd, Boolean(s.cancelAtPeriodEnd)]
      );
      bump('organization_subscriptions', r.rowCount);
    }

    const teamIds = new Set<string>();
    for (const t of teams as any[]) {
      const id = toUuid(t.id)!;
      const orgId = toUuid(t.organizationId);
      if (!orgId || !orgIds.has(orgId)) continue;
      teamIds.add(id);
      const r = await client.query(
        `INSERT INTO teams (id, organization_id, name, description, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO NOTHING`,
        [id, orgId, t.name, t.description ?? null, t.createdAt || new Date().toISOString(), t.updatedAt || new Date().toISOString()]
      );
      bump('teams', r.rowCount);
    }

    const memIds = new Set<string>();
    for (const m of memberships as any[]) {
      const id = toUuid(m.id)!;
      const orgId = toUuid(m.organizationId);
      const userId = toUuid(m.userId);
      if (!orgId || !orgIds.has(orgId) || !userId || !profileIds.has(userId)) continue;
      const teamId = m.teamId ? toUuid(m.teamId) : null;
      memIds.add(id);
      const r = await client.query(
        `INSERT INTO organization_memberships (id, organization_id, user_id, role, team_id, employee_code, is_active, invited_email, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO NOTHING`,
        [
          id, orgId, userId, m.role, teamId && teamIds.has(teamId) ? teamId : null,
          m.employeeCode ?? null, m.isActive !== false, m.invitedEmail ?? null,
          m.createdAt || new Date().toISOString(), m.updatedAt || new Date().toISOString()
        ]
      );
      bump('organization_memberships', r.rowCount);
    }

    const deviceIds = new Set<string>();
    for (const d of devices as any[]) {
      const id = toUuid(d.id)!;
      const orgId = toUuid(d.organizationId);
      const empId = toUuid(d.employeeId);
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId)) continue;
      deviceIds.add(id);
      const r = await client.query(
        `INSERT INTO devices (id, organization_id, employee_id, device_identifier, device_name, model, manufacturer, os_version, app_version, status, last_contact_at, last_sync_at, permission_granted, sim_metadata, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16)
         ON CONFLICT (id) DO NOTHING`,
        [
          id, orgId, empId, d.deviceIdentifier, d.deviceName, d.model, d.manufacturer,
          d.osVersion, d.appVersion, d.status || 'ACTIVE', d.lastContactAt ?? null, d.lastSyncAt ?? null,
          Boolean(d.permissionGranted), JSON.stringify(d.simMetadata || {}),
          d.createdAt || new Date().toISOString(), d.updatedAt || new Date().toISOString()
        ]
      );
      bump('devices', r.rowCount);
    }

    for (const s of deviceSessions as any[]) {
      const devId = toUuid(s.deviceId);
      if (!devId || !deviceIds.has(devId) || !s.apiKeyHash) continue;
      const r = await client.query(
        `INSERT INTO device_sessions (device_id, api_key_hash, expires_at, revoked_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (api_key_hash) DO NOTHING`,
        [devId, s.apiKeyHash, s.expiresAt || new Date(Date.now() + 86400000 * 365).toISOString(), s.revokedAt ?? null]
      );
      bump('device_sessions', r.rowCount);
    }

    for (const tok of enrollmentTokens as any[]) {
      const orgId = toUuid(tok.organizationId);
      const empId = toUuid(tok.employeeId);
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId) || !tok.tokenHash) continue;
      const r = await client.query(
        `INSERT INTO enrollment_tokens (organization_id, employee_id, token_hash, expires_at, used_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (token_hash) DO NOTHING`,
        [orgId, empId, tok.tokenHash, tok.expiresAt, tok.usedAt ?? null]
      );
      bump('enrollment_tokens', r.rowCount);
    }

    const batchIds = new Set<string>();
    for (const b of syncBatches as any[]) {
      const id = toUuid(b.id)!;
      const orgId = toUuid(b.organizationId);
      const devId = toUuid(b.deviceId);
      if (!orgId || !orgIds.has(orgId) || !devId || !deviceIds.has(devId)) continue;
      batchIds.add(id);
      const r = await client.query(
        `INSERT INTO sync_batches (id, organization_id, device_id, received_count, inserted_count, duplicate_count, error_count, status, client_timestamp, server_timestamp, error_message)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO NOTHING`,
        [
          id, orgId, devId, b.receivedCount ?? 0, b.insertedCount ?? 0, b.duplicateCount ?? 0,
          b.errorCount ?? 0, b.status || 'SUCCESS', b.clientTimestamp || new Date().toISOString(),
          b.serverTimestamp || new Date().toISOString(), b.errorMessage ?? null
        ]
      );
      bump('sync_batches', r.rowCount);
    }

    const leadIds = new Set<string>();
    for (const l of leads as any[]) {
      const id = toUuid(l.id)!;
      const orgId = toUuid(l.organizationId);
      if (!orgId || !orgIds.has(orgId)) continue;
      const assignedId = l.assignedEmployeeId ? toUuid(l.assignedEmployeeId) : null;
      leadIds.add(id);
      const r = await client.query(
        `INSERT INTO leads (id, organization_id, assigned_employee_id, name, phone_number, email, company, status, source, follow_up_at, last_contacted_at, notes_count, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO NOTHING`,
        [
          id, orgId, assignedId && memIds.has(assignedId) ? assignedId : null, l.name, l.phoneNumber,
          l.email ?? null, l.company ?? null, l.status || 'NEW', l.source || 'MANUAL',
          l.followUpAt ?? null, l.lastContactedAt ?? null, l.notesCount ?? 0,
          l.createdAt || new Date().toISOString(), l.updatedAt || new Date().toISOString()
        ]
      );
      bump('leads', r.rowCount);
    }

    const callEventRows: any[][] = [];
    for (const c of callEvents as any[]) {
      const orgId = toUuid(c.organizationId);
      const devId = toUuid(c.deviceId);
      const empId = toUuid(c.employeeId);
      if (!orgId || !orgIds.has(orgId) || !devId || !deviceIds.has(devId) || !empId || !memIds.has(empId)) continue;
      const leadId = c.leadId ? toUuid(c.leadId) : null;
      const batchId = c.syncBatchId ? toUuid(c.syncBatchId) : null;
      callEventRows.push([
        toUuid(c.id), orgId, devId, empId, c.sourceCallId, c.direction, c.durationSeconds ?? 0,
        c.startedAt, c.endedAt ?? null, c.outcome, c.outcomeConfidence ?? 1, c.rawPhoneNumber,
        c.simSlot ?? null, c.simCarrier ?? null, c.phoneAccount ?? null,
        leadId && leadIds.has(leadId) ? leadId : null, c.dataSource || 'NATIVE_CALL_LOG',
        batchId && batchIds.has(batchId) ? batchId : null, JSON.stringify(c.metadata || {}),
        Boolean(c.hasRecording), c.recordingUrl ?? null, c.recordingStoragePath ?? null,
        c.recordingDurationSeconds ?? null, c.recordingFileSize ?? null,
        c.aiAnalysis ? JSON.stringify(c.aiAnalysis) : null, c.createdAt || new Date().toISOString()
      ]);
    }

    const CHUNK_SIZE = 200;
    const COLS = 26;
    for (let offset = 0; offset < callEventRows.length; offset += CHUNK_SIZE) {
      const chunk = callEventRows.slice(offset, offset + CHUNK_SIZE);
      const params: any[] = [];
      const placeholders: string[] = [];
      for (let i = 0; i < chunk.length; i++) {
        const base = i * COLS;
        const rowPh: string[] = [];
        for (let col = 1; col <= COLS; col++) {
          const idx = base + col;
          rowPh.push(col === 19 || col === 25 ? `$${idx}::jsonb` : `$${idx}`);
        }
        placeholders.push(`(${rowPh.join(',')})`);
        params.push(...chunk[i]);
      }
      const r = await client.query(
        `INSERT INTO call_events (
           id, organization_id, device_id, employee_id, source_call_id, direction, duration_seconds,
           started_at, ended_at, outcome, outcome_confidence, raw_phone_number, sim_slot, sim_carrier,
           phone_account, lead_id, data_source, sync_batch_id, metadata, has_recording, recording_url,
           recording_storage_path, recording_duration_seconds, recording_file_size, ai_analysis, created_at
         ) VALUES ${placeholders.join(',')}
         ON CONFLICT (organization_id, device_id, source_call_id) DO NOTHING`,
        params
      );
      bump('call_events', r.rowCount);
    }

    for (const n of leadNotes as any[]) {
      const leadId = toUuid(n.leadId);
      const orgId = toUuid(n.organizationId);
      const authorId = toUuid(n.authorId);
      if (!leadId || !leadIds.has(leadId) || !orgId || !orgIds.has(orgId) || !authorId || !profileIds.has(authorId)) continue;
      const r = await client.query(
        `INSERT INTO lead_notes (id, lead_id, organization_id, author_id, note, created_at)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [toUuid(n.id), leadId, orgId, authorId, n.note, n.createdAt || new Date().toISOString()]
      );
      bump('lead_notes', r.rowCount);
    }

    for (const f of followUps as any[]) {
      const leadId = toUuid(f.leadId);
      const orgId = toUuid(f.organizationId);
      const empId = toUuid(f.assignedEmployeeId);
      if (!leadId || !leadIds.has(leadId) || !orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId)) continue;
      const r = await client.query(
        `INSERT INTO follow_ups (id, lead_id, organization_id, assigned_employee_id, scheduled_at, title, notes, is_completed, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
        [toUuid(f.id), leadId, orgId, empId, f.scheduledAt, f.title, f.notes ?? null, Boolean(f.isCompleted), f.createdAt || new Date().toISOString()]
      );
      bump('follow_ups', r.rowCount);
    }

    for (const a of auditLogs as any[]) {
      const actorId = toUuid(a.actorId);
      if (!actorId || !profileIds.has(actorId)) continue;
      const orgId = a.organizationId ? toUuid(a.organizationId) : null;
      const r = await client.query(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, resource_type, resource_id, ip_address, details, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT (id) DO NOTHING`,
        [
          toUuid(a.id), orgId && orgIds.has(orgId) ? orgId : null, actorId, a.action,
          a.resourceType, a.resourceId ?? null, a.ipAddress ?? null,
          JSON.stringify(a.details || {}), a.createdAt || new Date().toISOString()
        ]
      );
      bump('audit_logs', r.rowCount);
    }

    const desktopIds = new Set<string>();
    for (const d of desktopDevices as any[]) {
      const id = toUuid(d.id)!;
      const orgId = toUuid(d.organizationId);
      const empId = toUuid(d.employeeId);
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId)) continue;
      desktopIds.add(id);
      const machineId = d.machineIdentifier || `${empId}:${d.hostname || id}`.toLowerCase();
      const r = await client.query(
        `INSERT INTO desktop_devices (id, organization_id, employee_id, machine_identifier, hostname, os_name, os_version, app_version, status, current_status, current_app, current_window_title, last_contact_at, last_sync_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (id) DO NOTHING`,
        [
          id, orgId, empId, machineId, d.hostname, d.osName || 'Windows', d.osVersion || '',
          d.appVersion || '1.0.0', d.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE',
          d.currentStatus || 'OFFLINE', d.currentApp ?? null, d.currentWindowTitle ?? null,
          d.lastContactAt ?? d.lastSyncAt ?? null, d.lastSyncAt ?? null,
          d.createdAt || new Date().toISOString(), d.updatedAt || new Date().toISOString()
        ]
      );
      bump('desktop_devices', r.rowCount);
    }

    for (const s of desktopSessions as any[]) {
      const devId = toUuid(s.deviceId);
      if (!devId || !desktopIds.has(devId) || !s.apiKeyHash) continue;
      const r = await client.query(
        `INSERT INTO desktop_sessions (device_id, api_key_hash, expires_at, revoked_at)
         VALUES ($1,$2,$3,$4) ON CONFLICT (api_key_hash) DO NOTHING`,
        [devId, s.apiKeyHash, s.expiresAt || new Date(Date.now() + 86400000 * 365).toISOString(), s.revokedAt ?? null]
      );
      bump('desktop_sessions', r.rowCount);
    }

    for (const sl of desktopSlots as any[]) {
      const orgId = toUuid(sl.organizationId);
      const devId = toUuid(sl.deviceId);
      const empId = toUuid(sl.employeeId);
      if (!orgId || !orgIds.has(orgId) || !devId || !desktopIds.has(devId) || !empId || !memIds.has(empId)) continue;
      const start = new Date(sl.startedAt);
      const dur = Math.max(0, Math.min(3600, Number(sl.durationSeconds ?? 0)));
      const idle = Math.max(0, Math.min(3600, Number(sl.idleSeconds ?? (sl.isIdle ? dur : 0))));
      const active = sl.isIdle ? 0 : Math.max(0, dur - idle);
      const end = new Date(start.getTime() + dur * 1000);
      const r = await client.query(
        `INSERT INTO desktop_activity_slots (id, organization_id, device_id, employee_id, slot_start, slot_end, app_name, window_title, category, active_seconds, idle_seconds, is_idle, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING`,
        [
          toUuid(sl.id), orgId, devId, empId, start.toISOString(), end.toISOString(),
          sl.processName || 'Unknown', sl.windowTitle ?? null, sl.category || 'NEUTRAL',
          active, idle, Boolean(sl.isIdle), sl.createdAt || new Date().toISOString()
        ]
      );
      bump('desktop_activity_slots', r.rowCount);
    }

    for (const ev of desktopClocks as any[]) {
      const orgId = toUuid(ev.organizationId);
      const empId = toUuid(ev.employeeId);
      const devId = ev.deviceId ? toUuid(ev.deviceId) : null;
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId) || !devId || !desktopIds.has(devId)) continue;
      const r = await client.query(
        `INSERT INTO desktop_clock_events (id, organization_id, device_id, employee_id, event_type, occurred_at, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [toUuid(ev.id), orgId, devId, empId, ev.type, ev.timestamp || new Date().toISOString(), ev.note ?? null]
      );
      bump('desktop_clock_events', r.rowCount);
    }

    for (const c of campaigns as any[]) {
      const orgId = toUuid(c.organizationId);
      if (!orgId || !orgIds.has(orgId)) continue;
      const campId = toUuid(c.id)!;
      const assigned = Array.isArray(c.assignedEmployeeIds)
        ? c.assignedEmployeeIds.map((x: string) => toUuid(x)).filter((x: string | null): x is string => Boolean(x && memIds.has(x)))
        : [];
      const r = await client.query(
        `INSERT INTO calling_campaigns (id, organization_id, name, description, status, assigned_employee_ids, total_leads, dialed_leads, connected_leads, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO NOTHING`,
        [
          campId, orgId, c.name, c.description ?? null, c.status || 'ACTIVE', assigned,
          c.totalLeads ?? 0, c.dialedLeads ?? 0, c.connectedLeads ?? 0,
          c.createdAt || new Date().toISOString(), c.updatedAt || new Date().toISOString()
        ]
      );
      bump('calling_campaigns', r.rowCount);
      for (const l of (c.leads || []) as any[]) {
        const lr = await client.query(
          `INSERT INTO campaign_leads (id, campaign_id, organization_id, name, phone_number, company, status, attempts, last_dialed_at, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO NOTHING`,
          [
            toUuid(l.id), campId, orgId, l.name, l.phoneNumber, l.company ?? null,
            l.status || 'PENDING', l.attempts ?? 0, l.lastDialedAt ?? null, l.notes ?? null
          ]
        );
        bump('campaign_leads', lr.rowCount);
      }
    }

    const defaultOrgId = orgs[0] ? toUuid((orgs[0] as any).id) : null;
    for (const t of waTemplates as any[]) {
      const orgId = toUuid(t.organizationId) || defaultOrgId;
      if (!orgId || !orgIds.has(orgId)) continue;
      const r = await client.query(
        `INSERT INTO whatsapp_templates (id, organization_id, name, title, category, body, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,TRUE) ON CONFLICT (id) DO NOTHING`,
        [toUuid(t.id), orgId, t.name, t.title || t.name, t.category || 'GENERAL', t.templateText || t.body || '']
      );
      bump('whatsapp_templates', r.rowCount);
    }

    for (const w of webhooks as any[]) {
      const orgId = toUuid(w.organizationId);
      if (!orgId || !orgIds.has(orgId)) continue;
      const r = await client.query(
        `INSERT INTO webhooks (id, organization_id, url, events, secret, is_active, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [toUuid(w.id), orgId, w.url, w.events || [], w.secret || crypto.randomBytes(18).toString('hex'), w.isActive !== false, w.createdAt || new Date().toISOString()]
      );
      bump('webhooks', r.rowCount);
    }

    for (const a of attendances as any[]) {
      const orgId = toUuid(a.organizationId);
      const empId = toUuid(a.employeeId);
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId)) continue;
      const checkInAt = a.checkInTime || new Date().toISOString();
      const r = await client.query(
        `INSERT INTO attendances (
           id, organization_id, employee_id, date_key, status, check_in_at, check_in_lat, check_in_lng,
           check_in_address, check_in_battery, check_in_note, check_out_at, check_out_lat, check_out_lng,
           check_out_address, check_out_battery, total_duration_minutes, total_distance_km, is_mock_detected, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT (id) DO NOTHING`,
        [
          toUuid(a.id), orgId, empId, String(checkInAt).slice(0, 10), a.status || 'CHECKED_IN',
          checkInAt, a.checkInLat ?? null, a.checkInLng ?? null, a.checkInAddress ?? null,
          a.checkInBattery ?? null, a.remarks ?? null, a.checkOutTime ?? null,
          a.checkOutLat ?? null, a.checkOutLng ?? null, a.checkOutAddress ?? null,
          a.checkOutBattery ?? null, a.totalDurationMinutes ?? null, a.totalDistanceKm ?? 0,
          Boolean(a.isMockDetected), a.createdAt || checkInAt, a.updatedAt || checkInAt
        ]
      );
      bump('attendances', r.rowCount);
    }

    for (const p of pings as any[]) {
      const orgId = toUuid(p.organizationId);
      const empId = toUuid(p.employeeId);
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId)) continue;
      const r = await client.query(
        `INSERT INTO location_pings (
           id, organization_id, employee_id, latitude, longitude, accuracy_meters, altitude_meters,
           speed_kmh, heading, battery_level, is_charging, is_mock_location, activity_type, address, recorded_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (id) DO NOTHING`,
        [
          toUuid(p.id), orgId, empId, p.latitude, p.longitude, p.accuracy ?? null, p.altitude ?? null,
          p.speed ?? null, p.heading ?? null, p.batteryLevel ?? null, p.isCharging ?? null,
          Boolean(p.isMockLocation), p.activityType ?? null, p.address ?? null, p.timestamp || new Date().toISOString()
        ]
      );
      bump('location_pings', r.rowCount);
    }

    for (const v of visits as any[]) {
      const orgId = toUuid(v.organizationId);
      const empId = toUuid(v.employeeId);
      if (!orgId || !orgIds.has(orgId) || !empId || !memIds.has(empId)) continue;
      const r = await client.query(
        `INSERT INTO client_visits (
           id, organization_id, employee_id, client_name, client_phone, company, address,
           latitude, longitude, outcome, notes, photo_url, photo_storage_path, checked_in_at, duration_minutes, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (id) DO NOTHING`,
        [
          toUuid(v.id), orgId, empId, v.clientName, v.phoneNumber ?? null, v.companyName ?? null,
          v.address ?? null, v.latitude, v.longitude, v.outcome || 'PENDING', v.notes ?? null,
          v.photoUrl ?? null, v.photoStoragePath ?? null, v.visitTime || new Date().toISOString(),
          v.durationMinutes ?? null, v.createdAt || new Date().toISOString()
        ]
      );
      bump('client_visits', r.rowCount);
    }

    await client.query('COMMIT');
    console.log('[migrate] Migration committed successfully. Inserted rows:', JSON.stringify(inserted, null, 2));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[migrate] Transaction rolled back due to error:', err);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('[migrate] Fatal:', err.message);
  process.exit(1);
});
