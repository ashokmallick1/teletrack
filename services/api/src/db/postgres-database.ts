import { Pool } from 'pg';
import {
  UserProfile,
  Organization,
  OrganizationMembership,
  Team,
  Device,
  CallEvent,
  SyncBatch,
  Lead,
  LeadNote,
  FollowUpTask,
  AuditLog,
  UserRole,
  CallDirection,
  CallOutcome,
  DataSource,
  SyncStatus,
  LeadStatus,
  AnalyticsOverview,
  DailyCallTrend,
  EmployeePerformance,
  DeviceSyncHealth,
  PaginatedResult,
  AdvancedAnalyticsResponse,
  TimeGroupedReportItem,
  UnattendedCallItem,
  DesktopDevice,
  DesktopClockEvent,
  IngestDesktopActivityDto,
  WorkStatus,
  ProductivityOverviewResponse,
  EmployeeProductivitySummary,
  ActivityCategory,
  CallAiAnalysis,
  CallingCampaign,
  CampaignLead,
  WhatsAppTemplate,
  WebhookConfig,
  AttendanceRecord,
  LocationPing,
  ClientVisit,
  ClientVisitOutcome,
  LiveAgentLocation,
  FieldTrackingSummary,
  OrgAuthorization,
  OrgJoinRequest
} from '@teletrack/shared-types';
import crypto from 'crypto';
import { IDatabase, OtpChallengeRecord } from './types';
import { generateOrgCode, maskPhoneNumber } from '../utils/security';

export interface QueryablePool {
  query(text: string, params?: any[]): Promise<{ rows: any[]; rowCount: number | null }>;
  end?: () => Promise<void>;
}

const MAX_DISTANCE_JUMP_KMH = 180;
const MAX_ACCURACY_METERS = 150;
const ONLINE_STALE_MS = 15 * 60 * 1000;

function toIso(val: any): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : String(val);
}

function toOptIso(val: any): string | undefined {
  if (!val) return undefined;
  return val instanceof Date ? val.toISOString() : String(val);
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeDistanceKm(pings: LocationPing[]): number {
  const valid = pings
    .filter(p => !p.isMockLocation && (p.accuracy === undefined || p.accuracy <= MAX_ACCURACY_METERS))
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  let total = 0;
  for (let i = 1; i < valid.length; i++) {
    const prev = valid[i - 1];
    const curr = valid[i];
    const dtHours = Math.max(
      (new Date(curr.timestamp).getTime() - new Date(prev.timestamp).getTime()) / 3600000,
      1 / 3600
    );
    const dist = haversineKm(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    if (dist / dtHours <= MAX_DISTANCE_JUMP_KMH) {
      total += dist;
    }
  }
  return Math.round(total * 100) / 100;
}

function formatElapsed(iso: string): string {
  const diffMs = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h ago`;
}

function getIsoWeekKey(d: Date): { key: string; label: string; start: string; end: string } {
  const copy = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = copy.getUTCDay() || 7;
  copy.setUTCDate(copy.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(copy.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((copy.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() || 7) - 1)));
  const sunday = new Date(monday.getTime() + 6 * 86400000);
  const key = `${copy.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  return {
    key,
    label: `Week ${weekNo}, ${copy.getUTCFullYear()}`,
    start: monday.toISOString(),
    end: sunday.toISOString()
  };
}

function mapProfile(r: any, includeHash = false): UserProfile & { passwordHash?: string } {
  const base: UserProfile & { passwordHash?: string } = {
    id: r.id,
    email: r.email,
    username: r.username ?? undefined,
    fullName: r.full_name,
    avatarUrl: r.avatar_url ?? undefined,
    phone: r.phone ?? undefined,
    phoneVerified: Boolean(r.phone_verified),
    mfaEnabled: r.mfa_enabled !== undefined ? Boolean(r.mfa_enabled) : true,
    supabaseUserId: r.supabase_user_id ?? undefined,
    isSuperAdmin: Boolean(r.is_super_admin),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
  if (includeHash && r.password_hash) {
    base.passwordHash = r.password_hash;
  }
  return base;
}

function mapOrg(r: any): Organization {
  return {
    id: r.id,
    orgCode: r.org_code || `ORG-${String(r.slug || 'CORP').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4)}-${String(r.id || '0000').replace(/-/g, '').slice(0, 4).toUpperCase()}`,
    name: r.name,
    slug: r.slug,
    adminEmail: r.admin_email ?? undefined,
    logoUrl: r.logo_url ?? undefined,
    timezone: r.timezone || 'UTC',
    retentionDays: Number(r.retention_days ?? 90),
    maskPhoneNumbers: Boolean(r.mask_phone_numbers),
    requireMfa: r.require_mfa !== undefined ? Boolean(r.require_mfa) : true,
    maxDevices: Number(r.max_devices ?? 10),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
}

function mapOrgAuthorization(r: any): OrgAuthorization {
  const isExpired = r.status === 'PENDING' && new Date(r.expires_at).getTime() <= Date.now();
  return {
    id: r.id,
    adminEmail: r.admin_email,
    organizationName: r.organization_name ?? undefined,
    phone: r.phone ?? undefined,
    maxDevices: Number(r.max_devices ?? 25),
    status: isExpired ? 'EXPIRED' : r.status,
    organizationId: r.organization_id ?? undefined,
    orgCode: r.org_code ?? undefined,
    authorizedBy: r.authorized_by,
    expiresAt: toIso(r.expires_at),
    usedAt: toOptIso(r.used_at),
    createdAt: toIso(r.created_at)
  };
}

function mapOtpChallenge(r: any): OtpChallengeRecord {
  return {
    id: r.id,
    purpose: r.purpose,
    userId: r.user_id ?? undefined,
    email: r.email,
    phone: r.phone,
    organizationId: r.organization_id ?? undefined,
    provider: r.provider || 'TWILIO_WHATSAPP',
    channel: (r.channel as 'whatsapp' | 'sms' | 'email') || 'whatsapp',
    codeHash: r.code_hash ?? undefined,
    attempts: Number(r.attempts ?? 0),
    maxAttempts: Number(r.max_attempts ?? 5),
    expiresAt: toIso(r.expires_at),
    consumedAt: toOptIso(r.consumed_at),
    createdAt: toIso(r.created_at)
  };
}

function mapOrgJoinRequest(r: any): OrgJoinRequest {
  return {
    id: r.id,
    organizationId: r.organization_id,
    organizationName: r.organization_name ?? undefined,
    orgCode: r.org_code,
    userId: r.user_id ?? undefined,
    phone: r.phone,
    fullName: r.full_name,
    email: r.email ?? undefined,
    status: r.status,
    assignedRole: r.assigned_role ?? undefined,
    reviewedBy: r.reviewed_by ?? undefined,
    reviewedAt: toOptIso(r.reviewed_at),
    rejectionReason: r.rejection_reason ?? undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
}

function mapTeam(r: any): Team {
  return {
    id: r.id,
    organizationId: r.organization_id,
    name: r.name,
    description: r.description ?? undefined,
    memberCount: r.member_count !== undefined ? Number(r.member_count) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
}

function mapDevice(r: any): Device {
  const dev: Device = {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    deviceIdentifier: r.device_identifier,
    deviceName: r.device_name,
    model: r.model,
    manufacturer: r.manufacturer,
    osVersion: r.os_version,
    appVersion: r.app_version,
    status: r.status,
    lastContactAt: toOptIso(r.last_contact_at),
    lastSyncAt: toOptIso(r.last_sync_at),
    permissionGranted: Boolean(r.permission_granted),
    simMetadata: r.sim_metadata || undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
  if (r.emp_full_name) {
    dev.employee = {
      id: r.employee_id,
      fullName: r.emp_full_name,
      email: r.emp_email,
      role: r.emp_role
    };
  }
  return dev;
}

function mapDesktopDevice(r: any): DesktopDevice {
  const dev: DesktopDevice = {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    hostname: r.hostname,
    osName: r.os_name,
    osVersion: r.os_version,
    appVersion: r.app_version,
    status: r.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE',
    lastContactAt: toOptIso(r.last_contact_at || r.last_sync_at),
    lastSyncAt: toOptIso(r.last_sync_at),
    currentStatus: r.current_status || 'OFFLINE',
    currentApp: r.current_app ?? undefined,
    currentWindowTitle: r.current_window_title ?? undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
  if (r.emp_full_name) {
    dev.employee = {
      id: r.employee_id,
      fullName: r.emp_full_name,
      email: r.emp_email,
      role: r.emp_role
    };
  }
  return dev;
}

function mapCallEvent(r: any, maskNumbers: boolean): CallEvent {
  const raw = r.raw_phone_number || '';
  return {
    id: r.id,
    organizationId: r.organization_id,
    deviceId: r.device_id,
    employeeId: r.employee_id,
    sourceCallId: r.source_call_id,
    direction: r.direction,
    durationSeconds: Number(r.duration_seconds ?? 0),
    startedAt: toIso(r.started_at),
    endedAt: toOptIso(r.ended_at),
    outcome: r.outcome,
    outcomeConfidence: Number(r.outcome_confidence ?? 1),
    rawPhoneNumber: maskNumbers ? maskPhoneNumber(raw) : raw,
    displayPhoneNumber: maskNumbers ? maskPhoneNumber(raw) : raw,
    simSlot: r.sim_slot !== null && r.sim_slot !== undefined ? Number(r.sim_slot) : undefined,
    simCarrier: r.sim_carrier ?? undefined,
    phoneAccount: r.phone_account ?? undefined,
    leadId: r.lead_id ?? undefined,
    dataSource: r.data_source,
    syncBatchId: r.sync_batch_id ?? undefined,
    metadata: r.metadata || undefined,
    hasRecording: Boolean(r.has_recording),
    recordingUrl: r.recording_url ?? undefined,
    recordingStoragePath: r.recording_storage_path ?? undefined,
    recordingDurationSeconds:
      r.recording_duration_seconds !== null && r.recording_duration_seconds !== undefined
        ? Number(r.recording_duration_seconds)
        : undefined,
    recordingFileSize:
      r.recording_file_size !== null && r.recording_file_size !== undefined
        ? Number(r.recording_file_size)
        : undefined,
    aiAnalysis: r.ai_analysis || undefined,
    createdAt: toIso(r.created_at),
    employeeName: r.employee_name ?? undefined,
    deviceName: r.device_name ?? undefined,
    teamName: r.team_name ?? undefined,
    leadName: r.lead_name ?? undefined
  };
}

function mapLead(r: any): Lead {
  const lead: Lead = {
    id: r.id,
    organizationId: r.organization_id,
    assignedEmployeeId: r.assigned_employee_id ?? undefined,
    name: r.name,
    phoneNumber: r.phone_number,
    email: r.email ?? undefined,
    company: r.company ?? undefined,
    status: r.status,
    source: r.source ?? undefined,
    followUpAt: toOptIso(r.follow_up_at),
    lastContactedAt: toOptIso(r.last_contacted_at),
    notesCount: Number(r.notes_count ?? 0),
    totalCallsCount: r.total_calls_count !== undefined ? Number(r.total_calls_count) : undefined,
    totalDurationSeconds: r.total_duration_seconds !== undefined ? Number(r.total_duration_seconds) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
  if (r.assigned_full_name) {
    lead.assignedEmployee = {
      id: r.assigned_employee_id,
      fullName: r.assigned_full_name,
      email: r.assigned_email
    };
  }
  return lead;
}

function mapAttendance(r: any): AttendanceRecord {
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name ?? undefined,
    checkInTime: toIso(r.check_in_at),
    checkInLat: Number(r.check_in_lat ?? 0),
    checkInLng: Number(r.check_in_lng ?? 0),
    checkInAddress: r.check_in_address ?? undefined,
    checkInBattery: r.check_in_battery !== null && r.check_in_battery !== undefined ? Number(r.check_in_battery) : undefined,
    checkOutTime: toOptIso(r.check_out_at),
    checkOutLat: r.check_out_lat !== null && r.check_out_lat !== undefined ? Number(r.check_out_lat) : undefined,
    checkOutLng: r.check_out_lng !== null && r.check_out_lng !== undefined ? Number(r.check_out_lng) : undefined,
    checkOutAddress: r.check_out_address ?? undefined,
    checkOutBattery: r.check_out_battery !== null && r.check_out_battery !== undefined ? Number(r.check_out_battery) : undefined,
    status: r.status,
    totalDurationMinutes:
      r.total_duration_minutes !== null && r.total_duration_minutes !== undefined
        ? Number(r.total_duration_minutes)
        : undefined,
    totalDistanceKm: r.total_distance_km !== null && r.total_distance_km !== undefined ? Number(r.total_distance_km) : 0,
    isMockDetected: Boolean(r.is_mock_detected),
    remarks: r.check_out_note || r.check_in_note || undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at)
  };
}

function mapPing(r: any): LocationPing {
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name ?? undefined,
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    accuracy: r.accuracy_meters !== null && r.accuracy_meters !== undefined ? Number(r.accuracy_meters) : undefined,
    speed: r.speed_kmh !== null && r.speed_kmh !== undefined ? Number(r.speed_kmh) : undefined,
    heading: r.heading !== null && r.heading !== undefined ? Number(r.heading) : undefined,
    altitude: r.altitude_meters !== null && r.altitude_meters !== undefined ? Number(r.altitude_meters) : undefined,
    batteryLevel: r.battery_level !== null && r.battery_level !== undefined ? Number(r.battery_level) : undefined,
    isCharging: r.is_charging !== null && r.is_charging !== undefined ? Boolean(r.is_charging) : undefined,
    isMockLocation: Boolean(r.is_mock_location),
    activityType: r.activity_type ?? undefined,
    timestamp: toIso(r.recorded_at),
    address: r.address ?? undefined
  };
}

function mapVisit(r: any): ClientVisit {
  return {
    id: r.id,
    organizationId: r.organization_id,
    employeeId: r.employee_id,
    employeeName: r.employee_name ?? undefined,
    clientName: r.client_name,
    phoneNumber: r.client_phone ?? undefined,
    companyName: r.company ?? undefined,
    visitTime: toIso(r.checked_in_at),
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    address: r.address ?? undefined,
    outcome: r.outcome,
    notes: r.notes ?? undefined,
    photoUrl: r.photo_url ?? undefined,
    photoStoragePath: r.photo_storage_path ?? undefined,
    durationMinutes:
      r.duration_minutes !== null && r.duration_minutes !== undefined ? Number(r.duration_minutes) : undefined,
    createdAt: toIso(r.created_at)
  };
}

export class PostgresDatabase implements IDatabase {
  private pool: QueryablePool;

  constructor(connectionOrPool: string | QueryablePool) {
    if (typeof connectionOrPool === 'string') {
      this.pool = new Pool({
        connectionString: connectionOrPool,
        max: Number(process.env.PG_POOL_MAX || 15),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
        ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined
      });
    } else {
      this.pool = connectionOrPool;
    }
  }

  public async close(): Promise<void> {
    if (this.pool.end) {
      await this.pool.end();
    }
  }

  // Profiles & Auth
  async findProfileByEmail(email: string): Promise<(UserProfile & { passwordHash?: string }) | null> {
    const res = await this.pool.query('SELECT * FROM profiles WHERE LOWER(email) = LOWER($1) LIMIT 1', [email]);
    return res.rows[0] ? mapProfile(res.rows[0], true) : null;
  }

  async findProfileByIdentifier(identifier: string): Promise<(UserProfile & { passwordHash?: string }) | null> {
    const clean = identifier.trim();
    const res = await this.pool.query(
      'SELECT * FROM profiles WHERE LOWER(email) = LOWER($1) OR LOWER(username) = LOWER($1) LIMIT 1',
      [clean]
    );
    return res.rows[0] ? mapProfile(res.rows[0], true) : null;
  }

  async findProfileByPhone(phone: string): Promise<(UserProfile & { passwordHash?: string }) | null> {
    const clean = phone.trim();
    const digits = clean.replace(/\D/g, '');
    const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
    const res = await this.pool.query(
      `SELECT * FROM profiles
       WHERE phone = $1
          OR REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g') = $2
          OR ($3 <> '' AND RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10) = $3)
       LIMIT 1`,
      [clean, digits, last10.length === 10 ? last10 : '']
    );
    return res.rows[0] ? mapProfile(res.rows[0], true) : null;
  }

  async findProfileById(id: string): Promise<UserProfile | null> {
    const res = await this.pool.query('SELECT * FROM profiles WHERE id = $1 LIMIT 1', [id]);
    return res.rows[0] ? mapProfile(res.rows[0], false) : null;
  }

  async findProfileBySupabaseUserId(supabaseUserId: string): Promise<UserProfile | null> {
    const res = await this.pool.query('SELECT * FROM profiles WHERE supabase_user_id = $1 LIMIT 1', [supabaseUserId]);
    return res.rows[0] ? mapProfile(res.rows[0], false) : null;
  }

  async createProfile(
    profile: Partial<UserProfile> & { email: string; fullName: string; passwordHash: string; username?: string }
  ): Promise<UserProfile> {
    const res = await this.pool.query(
      `INSERT INTO profiles (email, username, full_name, avatar_url, phone, phone_verified, mfa_enabled, supabase_user_id, password_hash, is_super_admin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        profile.email.trim().toLowerCase(),
        profile.username ? profile.username.trim().toLowerCase() : null,
        profile.fullName,
        profile.avatarUrl ?? null,
        profile.phone ?? null,
        Boolean(profile.phoneVerified),
        profile.mfaEnabled !== false,
        profile.supabaseUserId ?? null,
        profile.passwordHash,
        Boolean(profile.isSuperAdmin)
      ]
    );
    return mapProfile(res.rows[0], false);
  }

  async updateProfile(
    userId: string,
    data: { phone?: string; phoneVerified?: boolean; mfaEnabled?: boolean; supabaseUserId?: string; fullName?: string }
  ): Promise<UserProfile | null> {
    const fields: string[] = [];
    const values: any[] = [];
    if (data.phone !== undefined) { values.push(data.phone); fields.push(`phone = $${values.length}`); }
    if (data.phoneVerified !== undefined) { values.push(data.phoneVerified); fields.push(`phone_verified = $${values.length}`); }
    if (data.mfaEnabled !== undefined) { values.push(data.mfaEnabled); fields.push(`mfa_enabled = $${values.length}`); }
    if (data.supabaseUserId !== undefined) { values.push(data.supabaseUserId); fields.push(`supabase_user_id = $${values.length}`); }
    if (data.fullName !== undefined) { values.push(data.fullName); fields.push(`full_name = $${values.length}`); }
    if (fields.length === 0) return this.findProfileById(userId);
    values.push(userId);
    const res = await this.pool.query(
      `UPDATE profiles SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${values.length} RETURNING *`,
      values
    );
    return res.rows[0] ? mapProfile(res.rows[0], false) : null;
  }

  async updateProfilePassword(userId: string, passwordHash: string): Promise<boolean> {
    const res = await this.pool.query(
      'UPDATE profiles SET password_hash = $1, updated_at = NOW() WHERE id = $2',
      [passwordHash, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  // Org Admin Pre-Approval Allowlist & OTP Challenges
  async listOrgAuthorizations(): Promise<OrgAuthorization[]> {
    const res = await this.pool.query('SELECT * FROM org_authorizations ORDER BY created_at DESC');
    return res.rows.map(mapOrgAuthorization);
  }

  async findPendingOrgAuthorization(email: string): Promise<OrgAuthorization | null> {
    const res = await this.pool.query(
      `SELECT * FROM org_authorizations
       WHERE LOWER(admin_email) = LOWER($1) AND status = 'PENDING' AND expires_at > NOW()
       LIMIT 1`,
      [email.trim()]
    );
    return res.rows[0] ? mapOrgAuthorization(res.rows[0]) : null;
  }

  async createOrgAuthorization(data: {
    adminEmail: string;
    organizationName?: string;
    phone?: string;
    maxDevices?: number;
    authorizedBy: string;
    expiresAt: Date;
  }): Promise<OrgAuthorization> {
    await this.pool.query(
      `UPDATE org_authorizations SET status = 'REVOKED'
       WHERE LOWER(admin_email) = LOWER($1) AND status = 'PENDING'`,
      [data.adminEmail.trim()]
    );
    const res = await this.pool.query(
      `INSERT INTO org_authorizations (admin_email, organization_name, phone, max_devices, status, authorized_by, expires_at)
       VALUES ($1, $2, $3, $4, 'PENDING', $5, $6)
       RETURNING *`,
      [
        data.adminEmail.trim().toLowerCase(),
        data.organizationName ?? null,
        data.phone ?? null,
        data.maxDevices ?? 25,
        data.authorizedBy,
        data.expiresAt.toISOString()
      ]
    );
    return mapOrgAuthorization(res.rows[0]);
  }

  async markOrgAuthorizationUsed(authId: string, organizationId: string, orgCode: string): Promise<void> {
    await this.pool.query(
      `UPDATE org_authorizations
       SET status = 'USED', organization_id = $1, org_code = $2, used_at = NOW()
       WHERE id = $3`,
      [organizationId, orgCode, authId]
    );
  }

  async revokeOrgAuthorization(authId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE org_authorizations SET status = 'REVOKED' WHERE id = $1 AND status = 'PENDING'`,
      [authId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async createOtpChallenge(data: {
    purpose: 'ORG_SIGNUP' | 'LOGIN_2FA' | 'LOGIN_OTP' | 'PHONE_VERIFY';
    userId?: string;
    email: string;
    phone: string;
    organizationId?: string;
    provider: string;
    channel?: 'whatsapp' | 'sms' | 'email';
    codeHash?: string;
    expiresAt: Date;
  }): Promise<OtpChallengeRecord> {
    const res = await this.pool.query(
      `INSERT INTO auth_otp_challenges (purpose, user_id, email, phone, organization_id, provider, channel, code_hash, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        data.purpose,
        data.userId ?? null,
        data.email.trim().toLowerCase(),
        data.phone,
        data.organizationId ?? null,
        data.provider,
        data.channel || 'whatsapp',
        data.codeHash ?? null,
        data.expiresAt.toISOString()
      ]
    );
    return mapOtpChallenge(res.rows[0]);
  }

  async getOtpChallengeById(challengeId: string): Promise<OtpChallengeRecord | null> {
    const res = await this.pool.query('SELECT * FROM auth_otp_challenges WHERE id = $1 LIMIT 1', [challengeId]);
    return res.rows[0] ? mapOtpChallenge(res.rows[0]) : null;
  }

  async incrementOtpChallengeAttempts(challengeId: string): Promise<number> {
    const res = await this.pool.query(
      'UPDATE auth_otp_challenges SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts',
      [challengeId]
    );
    return Number(res.rows[0]?.attempts ?? 0);
  }

  async markOtpChallengeConsumed(challengeId: string): Promise<void> {
    await this.pool.query('UPDATE auth_otp_challenges SET consumed_at = NOW() WHERE id = $1', [challengeId]);
  }

  async updateOtpChallengeCodeHash(
    challengeId: string,
    codeHash: string | undefined,
    expiresAt: Date,
    provider?: string,
    channel?: 'whatsapp' | 'sms' | 'email'
  ): Promise<void> {
    await this.pool.query(
      `UPDATE auth_otp_challenges
       SET code_hash = $1,
           expires_at = $2,
           provider = COALESCE($3, provider),
           channel = COALESCE($4, channel),
           attempts = 0
       WHERE id = $5`,
      [codeHash ?? null, expiresAt.toISOString(), provider ?? null, channel ?? null, challengeId]
    );
  }

  // Organizations & Memberships
  async findOwnedOrganizationByUserId(userId: string): Promise<Organization | null> {
    const res = await this.pool.query(
      `SELECT o.*
       FROM organizations o
       JOIN organization_memberships m ON m.organization_id = o.id
       WHERE m.user_id = $1 AND m.role = 'ORG_OWNER' AND m.is_active = TRUE
       LIMIT 1`,
      [userId]
    );
    return res.rows[0] ? mapOrg(res.rows[0]) : null;
  }

  async findOrganizationByAdminEmail(email: string): Promise<Organization | null> {
    const res = await this.pool.query(
      'SELECT * FROM organizations WHERE LOWER(admin_email) = LOWER($1) LIMIT 1',
      [email.trim()]
    );
    return res.rows[0] ? mapOrg(res.rows[0]) : null;
  }

  // Org Join Requests (WhatsApp Auth -> Org ID -> Admin Approval)
  async listOrgJoinRequests(orgId: string): Promise<OrgJoinRequest[]> {
    const res = await this.pool.query(
      `SELECT r.*, o.name AS organization_name
       FROM org_join_requests r
       JOIN organizations o ON o.id = r.organization_id
       WHERE r.organization_id = $1
       ORDER BY CASE WHEN r.status = 'PENDING' THEN 0 WHEN r.status = 'APPROVED' THEN 1 ELSE 2 END,
                r.created_at DESC`,
      [orgId]
    );
    return res.rows.map(mapOrgJoinRequest);
  }

  async findOrgJoinRequestById(requestId: string): Promise<OrgJoinRequest | null> {
    const res = await this.pool.query(
      `SELECT r.*, o.name AS organization_name
       FROM org_join_requests r
       JOIN organizations o ON o.id = r.organization_id
       WHERE r.id = $1
       LIMIT 1`,
      [requestId]
    );
    return res.rows[0] ? mapOrgJoinRequest(res.rows[0]) : null;
  }

  async findPendingJoinRequestByPhone(phone: string): Promise<OrgJoinRequest | null> {
    const normalized = phone.replace(/[^0-9+]/g, '');
    const res = await this.pool.query(
      `SELECT r.*, o.name AS organization_name
       FROM org_join_requests r
       JOIN organizations o ON o.id = r.organization_id
       WHERE r.status = 'PENDING'
         AND REGEXP_REPLACE(r.phone, '[^0-9+]', '', 'g') = $1
       LIMIT 1`,
      [normalized]
    );
    return res.rows[0] ? mapOrgJoinRequest(res.rows[0]) : null;
  }

  async findLatestJoinRequestByPhone(phone: string): Promise<OrgJoinRequest | null> {
    const normalized = phone.replace(/[^0-9+]/g, '');
    const res = await this.pool.query(
      `SELECT r.*, o.name AS organization_name
       FROM org_join_requests r
       JOIN organizations o ON o.id = r.organization_id
       WHERE REGEXP_REPLACE(r.phone, '[^0-9+]', '', 'g') = $1
       ORDER BY r.created_at DESC
       LIMIT 1`,
      [normalized]
    );
    return res.rows[0] ? mapOrgJoinRequest(res.rows[0]) : null;
  }

  async createOrgJoinRequest(data: {
    organizationId: string;
    orgCode: string;
    userId?: string;
    phone: string;
    fullName: string;
    email?: string;
  }): Promise<OrgJoinRequest> {
    const res = await this.pool.query(
      `INSERT INTO org_join_requests (organization_id, org_code, user_id, phone, full_name, email, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
       RETURNING *`,
      [
        data.organizationId,
        data.orgCode,
        data.userId ?? null,
        data.phone.trim(),
        data.fullName.trim(),
        data.email ? data.email.trim().toLowerCase() : null
      ]
    );
    const org = await this.getOrganizationById(data.organizationId);
    return mapOrgJoinRequest({ ...res.rows[0], organization_name: org?.name });
  }

  async approveOrgJoinRequest(
    requestId: string,
    data: { userId: string; assignedRole: UserRole; reviewedBy: string }
  ): Promise<OrgJoinRequest | null> {
    const res = await this.pool.query(
      `UPDATE org_join_requests
       SET status = 'APPROVED',
           user_id = $1,
           assigned_role = $2,
           reviewed_by = $3,
           reviewed_at = NOW(),
           updated_at = NOW()
       WHERE id = $4 AND status = 'PENDING'
       RETURNING *`,
      [data.userId, data.assignedRole, data.reviewedBy, requestId]
    );
    if (!res.rows[0]) return null;
    const org = await this.getOrganizationById(res.rows[0].organization_id);
    return mapOrgJoinRequest({ ...res.rows[0], organization_name: org?.name });
  }

  async rejectOrgJoinRequest(
    requestId: string,
    data: { reviewedBy: string; reason?: string }
  ): Promise<OrgJoinRequest | null> {
    const res = await this.pool.query(
      `UPDATE org_join_requests
       SET status = 'REJECTED',
           reviewed_by = $1,
           reviewed_at = NOW(),
           rejection_reason = $2,
           updated_at = NOW()
       WHERE id = $3 AND status = 'PENDING'
       RETURNING *`,
      [data.reviewedBy, data.reason ?? null, requestId]
    );
    if (!res.rows[0]) return null;
    const org = await this.getOrganizationById(res.rows[0].organization_id);
    return mapOrgJoinRequest({ ...res.rows[0], organization_name: org?.name });
  }

  async getUserMemberships(userId: string): Promise<OrganizationMembership[]> {
    const res = await this.pool.query(
      `SELECT m.*,
              o.id AS o_id, o.org_code AS o_org_code, o.name AS o_name, o.slug AS o_slug, o.admin_email AS o_admin_email,
              o.logo_url AS o_logo_url, o.timezone AS o_timezone, o.retention_days AS o_retention_days,
              o.mask_phone_numbers AS o_mask_phone_numbers, o.require_mfa AS o_require_mfa, o.max_devices AS o_max_devices,
              o.created_at AS o_created_at, o.updated_at AS o_updated_at,
              t.id AS t_id, t.name AS t_name, t.description AS t_description,
              t.created_at AS t_created_at, t.updated_at AS t_updated_at,
              p.id AS p_id, p.email AS p_email, p.username AS p_username,
              p.full_name AS p_full_name, p.avatar_url AS p_avatar_url,
              p.phone AS p_phone, p.is_super_admin AS p_is_super_admin,
              p.created_at AS p_created_at, p.updated_at AS p_updated_at
       FROM organization_memberships m
       JOIN organizations o ON o.id = m.organization_id
       JOIN profiles p ON p.id = m.user_id
       LEFT JOIN teams t ON t.id = m.team_id
       WHERE m.user_id = $1 AND m.is_active = TRUE
       ORDER BY m.created_at ASC`,
      [userId]
    );
    return res.rows.map(r => this.mapJoinedMembership(r));
  }

  private mapJoinedMembership(r: any): OrganizationMembership {
    return {
      id: r.id,
      organizationId: r.organization_id,
      userId: r.user_id,
      role: r.role,
      teamId: r.team_id ?? undefined,
      employeeCode: r.employee_code ?? undefined,
      isActive: Boolean(r.is_active),
      invitedEmail: r.invited_email ?? undefined,
      user: r.p_id
        ? {
            id: r.p_id,
            email: r.p_email,
            username: r.p_username ?? undefined,
            fullName: r.p_full_name,
            avatarUrl: r.p_avatar_url ?? undefined,
            phone: r.p_phone ?? undefined,
            isSuperAdmin: Boolean(r.p_is_super_admin),
            createdAt: toIso(r.p_created_at),
            updatedAt: toIso(r.p_updated_at)
          }
        : undefined,
      organization: r.o_id
        ? {
            id: r.o_id,
            orgCode: r.o_org_code || `ORG-${String(r.o_slug || 'CORP').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4)}-${String(r.o_id || '0000').replace(/-/g, '').slice(0, 4).toUpperCase()}`,
            name: r.o_name,
            slug: r.o_slug,
            adminEmail: r.o_admin_email ?? undefined,
            logoUrl: r.o_logo_url ?? undefined,
            timezone: r.o_timezone || 'UTC',
            retentionDays: Number(r.o_retention_days ?? 90),
            maskPhoneNumbers: Boolean(r.o_mask_phone_numbers),
            requireMfa: r.o_require_mfa !== undefined ? Boolean(r.o_require_mfa) : true,
            maxDevices: Number(r.o_max_devices ?? 10),
            createdAt: toIso(r.o_created_at),
            updatedAt: toIso(r.o_updated_at)
          }
        : undefined,
      team: r.t_id
        ? {
            id: r.t_id,
            organizationId: r.organization_id,
            name: r.t_name,
            description: r.t_description ?? undefined,
            createdAt: toIso(r.t_created_at),
            updatedAt: toIso(r.t_updated_at)
          }
        : undefined,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at)
    };
  }

  async getOrganizationById(orgId: string): Promise<Organization | null> {
    const res = await this.pool.query('SELECT * FROM organizations WHERE id = $1 LIMIT 1', [orgId]);
    return res.rows[0] ? mapOrg(res.rows[0]) : null;
  }

  async getOrganizationBySlug(slug: string): Promise<Organization | null> {
    const res = await this.pool.query('SELECT * FROM organizations WHERE LOWER(slug) = LOWER($1) LIMIT 1', [slug.trim()]);
    return res.rows[0] ? mapOrg(res.rows[0]) : null;
  }

  async getOrganizationByCode(orgCode: string): Promise<Organization | null> {
    const res = await this.pool.query('SELECT * FROM organizations WHERE UPPER(org_code) = UPPER($1) LIMIT 1', [orgCode.trim()]);
    return res.rows[0] ? mapOrg(res.rows[0]) : null;
  }

  async getOrganizationByCodeOrSlug(codeOrSlug: string): Promise<Organization | null> {
    const clean = codeOrSlug.trim();
    const res = await this.pool.query(
      'SELECT * FROM organizations WHERE UPPER(org_code) = UPPER($1) OR LOWER(slug) = LOWER($1) LIMIT 1',
      [clean]
    );
    return res.rows[0] ? mapOrg(res.rows[0]) : null;
  }

  async createOrganization(data: {
    name: string;
    slug: string;
    orgCode?: string;
    adminEmail?: string;
    timezone?: string;
    maxDevices?: number;
    requireMfa?: boolean;
  }): Promise<Organization> {
    const orgCode = (data.orgCode || generateOrgCode(data.slug || data.name)).toUpperCase();
    const res = await this.pool.query(
      `INSERT INTO organizations (org_code, name, slug, admin_email, timezone, max_devices, require_mfa)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        orgCode,
        data.name,
        data.slug.toLowerCase(),
        data.adminEmail?.trim().toLowerCase() ?? null,
        data.timezone || 'UTC',
        data.maxDevices ?? 25,
        data.requireMfa !== false
      ]
    );
    return mapOrg(res.rows[0]);
  }

  async updateOrganization(orgId: string, data: Partial<Organization>): Promise<Organization> {
    const fields: string[] = [];
    const values: any[] = [];
    const map: Array<[keyof Organization, string]> = [
      ['name', 'name'],
      ['logoUrl', 'logo_url'],
      ['timezone', 'timezone'],
      ['retentionDays', 'retention_days'],
      ['maskPhoneNumbers', 'mask_phone_numbers'],
      ['requireMfa', 'require_mfa'],
      ['maxDevices', 'max_devices']
    ];
    for (const [k, col] of map) {
      if (data[k] !== undefined) {
        values.push(data[k]);
        fields.push(`${col} = $${values.length}`);
      }
    }
    if (fields.length === 0) {
      const existing = await this.getOrganizationById(orgId);
      if (!existing) throw new Error('Organization not found');
      return existing;
    }
    values.push(orgId);
    const res = await this.pool.query(
      `UPDATE organizations SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${values.length} RETURNING *`,
      values
    );
    if (!res.rows[0]) throw new Error('Organization not found');
    return mapOrg(res.rows[0]);
  }

  async getOrgMembers(orgId: string): Promise<OrganizationMembership[]> {
    const [memRes, devRes, deskRes, callRes, activeRes] = await Promise.all([
      this.pool.query(
        `SELECT m.*,
                o.id AS o_id, o.name AS o_name, o.slug AS o_slug, o.logo_url AS o_logo_url,
                o.timezone AS o_timezone, o.retention_days AS o_retention_days,
                o.mask_phone_numbers AS o_mask_phone_numbers, o.max_devices AS o_max_devices,
                o.created_at AS o_created_at, o.updated_at AS o_updated_at,
                t.id AS t_id, t.name AS t_name, t.description AS t_description,
                t.created_at AS t_created_at, t.updated_at AS t_updated_at,
                p.id AS p_id, p.email AS p_email, p.username AS p_username,
                p.full_name AS p_full_name, p.avatar_url AS p_avatar_url,
                p.phone AS p_phone, p.is_super_admin AS p_is_super_admin,
                p.created_at AS p_created_at, p.updated_at AS p_updated_at
         FROM organization_memberships m
         JOIN organizations o ON o.id = m.organization_id
         JOIN profiles p ON p.id = m.user_id
         LEFT JOIN teams t ON t.id = m.team_id
         WHERE m.organization_id = $1 AND m.is_active = TRUE
         ORDER BY m.created_at ASC`,
        [orgId]
      ),
      this.pool.query('SELECT * FROM devices WHERE organization_id = $1', [orgId]),
      this.pool.query('SELECT * FROM desktop_devices WHERE organization_id = $1', [orgId]),
      this.pool.query(
        'SELECT employee_id, COUNT(*)::int AS cnt FROM call_events WHERE organization_id = $1 GROUP BY employee_id',
        [orgId]
      ),
      this.pool.query(
        `SELECT employee_id, COALESCE(SUM(active_seconds), 0)::int AS secs
         FROM desktop_activity_slots
         WHERE organization_id = $1 AND is_idle = FALSE
         GROUP BY employee_id`,
        [orgId]
      )
    ]);

    const devices = devRes.rows.map(mapDevice);
    const deskDevices = deskRes.rows.map(mapDesktopDevice);
    const callCounts = new Map(callRes.rows.map(r => [r.employee_id, Number(r.cnt)]));
    const activeSecs = new Map(activeRes.rows.map(r => [r.employee_id, Number(r.secs)]));

    return memRes.rows.map(r => ({
      ...this.mapJoinedMembership(r),
      devices: devices.filter(d => d.employeeId === r.id),
      desktopDevices: deskDevices.filter(d => d.employeeId === r.id),
      totalCalls: callCounts.get(r.id) || 0,
      desktopActiveSeconds: activeSecs.get(r.id) || 0
    }));
  }

  async getMembership(orgId: string, userId: string): Promise<OrganizationMembership | null> {
    const res = await this.pool.query(
      `SELECT m.*,
              o.id AS o_id, o.org_code AS o_org_code, o.name AS o_name, o.slug AS o_slug, o.admin_email AS o_admin_email,
              o.logo_url AS o_logo_url, o.timezone AS o_timezone, o.retention_days AS o_retention_days,
              o.mask_phone_numbers AS o_mask_phone_numbers, o.require_mfa AS o_require_mfa, o.max_devices AS o_max_devices,
              o.created_at AS o_created_at, o.updated_at AS o_updated_at,
              t.id AS t_id, t.name AS t_name, t.description AS t_description,
              t.created_at AS t_created_at, t.updated_at AS t_updated_at,
              p.id AS p_id, p.email AS p_email, p.username AS p_username,
              p.full_name AS p_full_name, p.avatar_url AS p_avatar_url,
              p.phone AS p_phone, p.is_super_admin AS p_is_super_admin,
              p.created_at AS p_created_at, p.updated_at AS p_updated_at
       FROM organization_memberships m
       JOIN organizations o ON o.id = m.organization_id
       JOIN profiles p ON p.id = m.user_id
       LEFT JOIN teams t ON t.id = m.team_id
       WHERE m.organization_id = $1 AND m.user_id = $2 AND m.is_active = TRUE
       LIMIT 1`,
      [orgId, userId]
    );
    return res.rows[0] ? this.mapJoinedMembership(res.rows[0]) : null;
  }

  async createMembership(data: {
    organizationId: string;
    userId: string;
    role: UserRole;
    teamId?: string;
    employeeCode?: string;
  }): Promise<OrganizationMembership> {
    const countRes = await this.pool.query(
      'SELECT COUNT(*)::int AS cnt FROM organization_memberships WHERE organization_id = $1',
      [data.organizationId]
    );
    const nextCode = data.employeeCode || `EMP-${String(Number(countRes.rows[0]?.cnt ?? 0) + 1).padStart(3, '0')}`;
    const ins = await this.pool.query(
      `INSERT INTO organization_memberships (organization_id, user_id, role, team_id, employee_code, is_active)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING *`,
      [data.organizationId, data.userId, data.role, data.teamId ?? null, nextCode]
    );
    const joined = await this.getMembership(data.organizationId, data.userId);
    return joined || {
      id: ins.rows[0].id,
      organizationId: ins.rows[0].organization_id,
      userId: ins.rows[0].user_id,
      role: ins.rows[0].role,
      teamId: ins.rows[0].team_id ?? undefined,
      employeeCode: ins.rows[0].employee_code ?? undefined,
      isActive: true,
      createdAt: toIso(ins.rows[0].created_at),
      updatedAt: toIso(ins.rows[0].updated_at)
    };
  }

  async updateMembership(
    orgId: string,
    membershipId: string,
    data: { role?: UserRole; teamId?: string | null; employeeCode?: string; isActive?: boolean }
  ): Promise<OrganizationMembership | null> {
    const fields: string[] = [];
    const values: any[] = [];
    if (data.role !== undefined) {
      values.push(data.role);
      fields.push(`role = $${values.length}`);
    }
    if (data.teamId !== undefined) {
      values.push(data.teamId || null);
      fields.push(`team_id = $${values.length}`);
    }
    if (data.employeeCode !== undefined) {
      values.push(data.employeeCode);
      fields.push(`employee_code = $${values.length}`);
    }
    if (data.isActive !== undefined) {
      values.push(data.isActive);
      fields.push(`is_active = $${values.length}`);
    }
    if (fields.length > 0) {
      values.push(orgId, membershipId);
      const upd = await this.pool.query(
        `UPDATE organization_memberships SET ${fields.join(', ')}, updated_at = NOW()
         WHERE organization_id = $${values.length - 1} AND id = $${values.length}
         RETURNING user_id`,
        values
      );
      if (!upd.rows[0]) return null;
      return this.getMembership(orgId, upd.rows[0].user_id);
    }
    const check = await this.pool.query(
      'SELECT user_id FROM organization_memberships WHERE organization_id = $1 AND id = $2',
      [orgId, membershipId]
    );
    return check.rows[0] ? this.getMembership(orgId, check.rows[0].user_id) : null;
  }

  // Teams
  async getTeams(orgId: string): Promise<Team[]> {
    const res = await this.pool.query(
      `SELECT t.*, COUNT(m.id)::int AS member_count
       FROM teams t
       LEFT JOIN organization_memberships m ON m.team_id = t.id AND m.is_active = TRUE
       WHERE t.organization_id = $1
       GROUP BY t.id
       ORDER BY t.name ASC`,
      [orgId]
    );
    return res.rows.map(mapTeam);
  }

  async createTeam(data: { organizationId: string; name: string; description?: string }): Promise<Team> {
    const res = await this.pool.query(
      `INSERT INTO teams (organization_id, name, description)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [data.organizationId, data.name, data.description ?? null]
    );
    return mapTeam({ ...res.rows[0], member_count: 0 });
  }

  // Devices & Sessions
  async getDevices(orgId: string): Promise<Device[]> {
    const res = await this.pool.query(
      `SELECT d.*, p.full_name AS emp_full_name, p.email AS emp_email, m.role AS emp_role
       FROM devices d
       LEFT JOIN organization_memberships m ON m.id = d.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE d.organization_id = $1
       ORDER BY d.created_at DESC`,
      [orgId]
    );
    return res.rows.map(mapDevice);
  }

  async getDeviceById(deviceId: string): Promise<Device | null> {
    const res = await this.pool.query(
      `SELECT d.*, p.full_name AS emp_full_name, p.email AS emp_email, m.role AS emp_role
       FROM devices d
       LEFT JOIN organization_memberships m ON m.id = d.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE d.id = $1 LIMIT 1`,
      [deviceId]
    );
    return res.rows[0] ? mapDevice(res.rows[0]) : null;
  }

  async getDeviceByIdentifier(orgId: string, deviceIdentifier: string): Promise<Device | null> {
    const res = await this.pool.query(
      'SELECT * FROM devices WHERE organization_id = $1 AND device_identifier = $2 LIMIT 1',
      [orgId, deviceIdentifier]
    );
    return res.rows[0] ? mapDevice(res.rows[0]) : null;
  }

  async createEnrollmentToken(orgId: string, employeeId: string, tokenHash: string, expiresAt: Date): Promise<string> {
    const res = await this.pool.query(
      `INSERT INTO enrollment_tokens (organization_id, employee_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [orgId, employeeId, tokenHash, expiresAt.toISOString()]
    );
    return res.rows[0].id;
  }

  async verifyAndConsumeEnrollmentToken(tokenHash: string): Promise<{ organizationId: string; employeeId: string } | null> {
    const res = await this.pool.query(
      `UPDATE enrollment_tokens
       SET used_at = NOW()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       RETURNING organization_id, employee_id`,
      [tokenHash]
    );
    if (!res.rows[0]) return null;
    return { organizationId: res.rows[0].organization_id, employeeId: res.rows[0].employee_id };
  }

  async registerDevice(data: {
    organizationId: string;
    employeeId: string;
    deviceIdentifier: string;
    deviceName: string;
    model: string;
    manufacturer: string;
    osVersion: string;
    appVersion: string;
    permissionGranted: boolean;
    simMetadata?: any;
  }): Promise<Device> {
    const res = await this.pool.query(
      `INSERT INTO devices (
         organization_id, employee_id, device_identifier, device_name, model,
         manufacturer, os_version, app_version, status, last_contact_at, permission_granted, sim_metadata
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',NOW(),$9,$10::jsonb)
       ON CONFLICT (organization_id, device_identifier) DO UPDATE SET
         employee_id = EXCLUDED.employee_id,
         device_name = EXCLUDED.device_name,
         model = EXCLUDED.model,
         manufacturer = EXCLUDED.manufacturer,
         os_version = EXCLUDED.os_version,
         app_version = EXCLUDED.app_version,
         status = 'ACTIVE',
         last_contact_at = NOW(),
         permission_granted = EXCLUDED.permission_granted,
         sim_metadata = EXCLUDED.sim_metadata,
         updated_at = NOW()
       RETURNING *`,
      [
        data.organizationId,
        data.employeeId,
        data.deviceIdentifier,
        data.deviceName,
        data.model,
        data.manufacturer,
        data.osVersion,
        data.appVersion,
        data.permissionGranted,
        JSON.stringify(data.simMetadata || {})
      ]
    );
    // Revoke previous sessions on re-enrollment
    await this.pool.query('UPDATE device_sessions SET revoked_at = NOW() WHERE device_id = $1 AND revoked_at IS NULL', [
      res.rows[0].id
    ]);
    return mapDevice(res.rows[0]);
  }

  async createDeviceSession(deviceId: string, apiKeyHash: string, expiresAt: Date): Promise<void> {
    await this.pool.query(
      'INSERT INTO device_sessions (device_id, api_key_hash, expires_at) VALUES ($1, $2, $3)',
      [deviceId, apiKeyHash, expiresAt.toISOString()]
    );
  }

  async findDeviceByApiKeyHash(apiKeyHash: string): Promise<Device | null> {
    const res = await this.pool.query(
      `SELECT d.*, p.full_name AS emp_full_name, p.email AS emp_email, m.role AS emp_role
       FROM device_sessions s
       JOIN devices d ON d.id = s.device_id
       LEFT JOIN organization_memberships m ON m.id = d.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE s.api_key_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() AND d.status = 'ACTIVE'
       LIMIT 1`,
      [apiKeyHash]
    );
    return res.rows[0] ? mapDevice(res.rows[0]) : null;
  }

  async updateDeviceSync(deviceId: string, permissionGranted?: boolean): Promise<void> {
    if (permissionGranted !== undefined) {
      await this.pool.query(
        'UPDATE devices SET last_contact_at = NOW(), last_sync_at = NOW(), permission_granted = $1, updated_at = NOW() WHERE id = $2',
        [permissionGranted, deviceId]
      );
    } else {
      await this.pool.query(
        'UPDATE devices SET last_contact_at = NOW(), last_sync_at = NOW(), updated_at = NOW() WHERE id = $1',
        [deviceId]
      );
    }
  }

  async revokeDevice(deviceId: string): Promise<boolean> {
    const upd = await this.pool.query(
      "UPDATE devices SET status = 'REVOKED', updated_at = NOW() WHERE id = $1",
      [deviceId]
    );
    await this.pool.query('UPDATE device_sessions SET revoked_at = NOW() WHERE device_id = $1 AND revoked_at IS NULL', [
      deviceId
    ]);
    return (upd.rowCount ?? 0) > 0;
  }

  // Call Events & Sync Batches
  async createSyncBatch(batch: {
    id: string;
    organizationId: string;
    deviceId: string;
    receivedCount: number;
    insertedCount: number;
    duplicateCount: number;
    errorCount: number;
    status: SyncStatus;
    clientTimestamp: Date;
    errorMessage?: string;
  }): Promise<SyncBatch> {
    const res = await this.pool.query(
      `INSERT INTO sync_batches (
         id, organization_id, device_id, received_count, inserted_count,
         duplicate_count, error_count, status, client_timestamp, error_message
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        batch.id,
        batch.organizationId,
        batch.deviceId,
        batch.receivedCount,
        batch.insertedCount,
        batch.duplicateCount,
        batch.errorCount,
        batch.status,
        batch.clientTimestamp.toISOString(),
        batch.errorMessage ?? null
      ]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      organizationId: r.organization_id,
      deviceId: r.device_id,
      receivedCount: Number(r.received_count),
      insertedCount: Number(r.inserted_count),
      duplicateCount: Number(r.duplicate_count),
      errorCount: Number(r.error_count),
      status: r.status,
      clientTimestamp: toIso(r.client_timestamp),
      serverTimestamp: toIso(r.server_timestamp),
      errorMessage: r.error_message ?? undefined
    };
  }

  async ingestCallEvents(
    orgId: string,
    deviceId: string,
    employeeId: string,
    batchId: string,
    events: Array<{
      sourceCallId: string;
      direction: CallDirection;
      durationSeconds: number;
      startedAt: Date;
      endedAt?: Date;
      outcome: CallOutcome;
      outcomeConfidence: number;
      rawPhoneNumber: string;
      simSlot?: number;
      simCarrier?: string;
      phoneAccount?: string;
      dataSource: DataSource;
      metadata?: any;
    }>
  ): Promise<{ inserted: number; duplicates: number; errors: number }> {
    let inserted = 0;
    let duplicates = 0;
    let errors = 0;

    for (const ev of events) {
      try {
        const matchedLead = await this.findLeadByPhone(orgId, ev.rawPhoneNumber);
        const res = await this.pool.query(
          `INSERT INTO call_events (
             organization_id, device_id, employee_id, source_call_id, direction,
             duration_seconds, started_at, ended_at, outcome, outcome_confidence,
             raw_phone_number, sim_slot, sim_carrier, phone_account, lead_id,
             data_source, sync_batch_id, metadata
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb)
           ON CONFLICT (organization_id, device_id, source_call_id) DO NOTHING
           RETURNING id`,
          [
            orgId,
            deviceId,
            employeeId,
            ev.sourceCallId,
            ev.direction,
            ev.durationSeconds,
            ev.startedAt.toISOString(),
            ev.endedAt ? ev.endedAt.toISOString() : null,
            ev.outcome,
            ev.outcomeConfidence,
            ev.rawPhoneNumber,
            ev.simSlot ?? null,
            ev.simCarrier ?? null,
            ev.phoneAccount ?? null,
            matchedLead?.id ?? null,
            ev.dataSource,
            batchId,
            JSON.stringify(ev.metadata || {})
          ]
        );
        if (res.rowCount && res.rowCount > 0) {
          inserted += 1;
          if (matchedLead) {
            await this.pool.query(
              'UPDATE leads SET last_contacted_at = GREATEST(COALESCE(last_contacted_at, $1::timestamptz), $1::timestamptz), updated_at = NOW() WHERE id = $2',
              [ev.startedAt.toISOString(), matchedLead.id]
            );
          }
        } else {
          duplicates += 1;
        }
      } catch {
        errors += 1;
      }
    }
    return { inserted, duplicates, errors };
  }

  async getCallEvents(
    orgId: string,
    options: {
      page?: number;
      pageSize?: number;
      employeeId?: string;
      teamId?: string;
      deviceId?: string;
      direction?: CallDirection;
      outcome?: CallOutcome;
      startDate?: Date;
      endDate?: Date;
      search?: string;
    }
  ): Promise<PaginatedResult<CallEvent>> {
    const page = Math.max(1, options.page || 1);
    const pageSize = Math.max(1, Math.min(options.pageSize || 20, 5000));
    const offset = (page - 1) * pageSize;

    const org = await this.getOrganizationById(orgId);
    const mask = Boolean(org?.maskPhoneNumbers);

    const where: string[] = ['c.organization_id = $1'];
    const params: any[] = [orgId];

    if (options.employeeId) {
      params.push(options.employeeId);
      where.push(`c.employee_id = $${params.length}`);
    }
    if (options.teamId) {
      params.push(options.teamId);
      where.push(`m.team_id = $${params.length}`);
    }
    if (options.deviceId) {
      params.push(options.deviceId);
      where.push(`c.device_id = $${params.length}`);
    }
    if (options.direction) {
      params.push(options.direction);
      where.push(`c.direction = $${params.length}`);
    }
    if (options.outcome) {
      params.push(options.outcome);
      where.push(`c.outcome = $${params.length}`);
    }
    if (options.startDate) {
      params.push(options.startDate.toISOString());
      where.push(`c.started_at >= $${params.length}`);
    }
    if (options.endDate) {
      params.push(options.endDate.toISOString());
      where.push(`c.started_at <= $${params.length}`);
    }
    if (options.search && options.search.trim()) {
      params.push(`%${options.search.trim()}%`);
      const idx = params.length;
      where.push(`(c.raw_phone_number ILIKE $${idx} OR p.full_name ILIKE $${idx} OR l.name ILIKE $${idx})`);
    }

    const whereSql = where.join(' AND ');
    const baseFrom = `
      FROM call_events c
      LEFT JOIN organization_memberships m ON m.id = c.employee_id
      LEFT JOIN profiles p ON p.id = m.user_id
      LEFT JOIN teams t ON t.id = m.team_id
      LEFT JOIN devices d ON d.id = c.device_id
      LEFT JOIN leads l ON l.id = c.lead_id
      WHERE ${whereSql}`;

    const [countRes, rowsRes] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::int AS total ${baseFrom}`, params),
      this.pool.query(
        `SELECT c.*, p.full_name AS employee_name, d.device_name, t.name AS team_name, l.name AS lead_name
         ${baseFrom}
         ORDER BY c.started_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset]
      )
    ]);

    const total = Number(countRes.rows[0]?.total ?? 0);
    return {
      data: rowsRes.rows.map(r => mapCallEvent(r, mask)),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize))
    };
  }

  async getCallEventById(orgId: string, eventId: string): Promise<CallEvent | null> {
    const org = await this.getOrganizationById(orgId);
    const res = await this.pool.query(
      `SELECT c.*, p.full_name AS employee_name, d.device_name, t.name AS team_name, l.name AS lead_name
       FROM call_events c
       LEFT JOIN organization_memberships m ON m.id = c.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       LEFT JOIN teams t ON t.id = m.team_id
       LEFT JOIN devices d ON d.id = c.device_id
       LEFT JOIN leads l ON l.id = c.lead_id
       WHERE c.organization_id = $1 AND c.id = $2
       LIMIT 1`,
      [orgId, eventId]
    );
    return res.rows[0] ? mapCallEvent(res.rows[0], Boolean(org?.maskPhoneNumbers)) : null;
  }

  async updateCallEventRecording(
    orgId: string,
    callId: string,
    data: { recordingUrl: string; recordingStoragePath?: string; durationSeconds?: number; fileSize?: number; aiAnalysis?: CallAiAnalysis }
  ): Promise<CallEvent | null> {
    const res = await this.pool.query(
      `UPDATE call_events
       SET has_recording = TRUE,
           recording_url = $1,
           recording_storage_path = COALESCE($2, recording_storage_path),
           recording_duration_seconds = COALESCE($3, recording_duration_seconds),
           recording_file_size = COALESCE($4, recording_file_size),
           ai_analysis = COALESCE($5::jsonb, ai_analysis)
       WHERE organization_id = $6 AND id = $7
       RETURNING id`,
      [
        data.recordingUrl,
        data.recordingStoragePath ?? null,
        data.durationSeconds ?? null,
        data.fileSize ?? null,
        data.aiAnalysis ? JSON.stringify(data.aiAnalysis) : null,
        orgId,
        callId
      ]
    );
    if (!res.rows[0]) return null;
    return this.getCallEventById(orgId, callId);
  }

  async updateCallAiAnalysis(orgId: string, callId: string, analysis: CallAiAnalysis): Promise<CallEvent | null> {
    const res = await this.pool.query(
      'UPDATE call_events SET ai_analysis = $1::jsonb WHERE organization_id = $2 AND id = $3 RETURNING id',
      [JSON.stringify(analysis), orgId, callId]
    );
    if (!res.rows[0]) return null;
    return this.getCallEventById(orgId, callId);
  }

  async clearDemoCalls(orgId: string): Promise<number> {
    const res = await this.pool.query(
      "DELETE FROM call_events WHERE organization_id = $1 AND data_source <> 'NATIVE_CALL_LOG'",
      [orgId]
    );
    return res.rowCount ?? 0;
  }

  // Analytics
  async getAnalyticsOverview(orgId: string, startDate?: Date, endDate?: Date): Promise<AnalyticsOverview> {
    const params: any[] = [orgId];
    const dateClauses: string[] = [];
    if (startDate) {
      params.push(startDate.toISOString());
      dateClauses.push(`started_at >= $${params.length}`);
    }
    if (endDate) {
      params.push(endDate.toISOString());
      dateClauses.push(`started_at <= $${params.length}`);
    }
    const extra = dateClauses.length ? `AND ${dateClauses.join(' AND ')}` : '';
    const [aggRes, empRes, devRes] = await Promise.all([
      this.pool.query(
        `SELECT
           COUNT(*)::int AS total_calls,
           COUNT(*) FILTER (WHERE direction = 'INCOMING')::int AS incoming_calls,
           COUNT(*) FILTER (WHERE direction = 'OUTGOING')::int AS outgoing_calls,
           COUNT(*) FILTER (WHERE outcome = 'ANSWERED')::int AS answered_calls,
           COUNT(*) FILTER (WHERE outcome = 'MISSED')::int AS missed_calls,
           COUNT(*) FILTER (WHERE outcome = 'REJECTED')::int AS rejected_calls,
           COALESCE(SUM(duration_seconds) FILTER (WHERE outcome = 'ANSWERED'), 0)::int AS total_dur
         FROM call_events
         WHERE organization_id = $1 ${extra}`,
        params
      ),
      this.pool.query(
        'SELECT COUNT(*)::int AS cnt FROM organization_memberships WHERE organization_id = $1 AND is_active = TRUE',
        [orgId]
      ),
      this.pool.query(
        "SELECT COUNT(*)::int AS cnt FROM devices WHERE organization_id = $1 AND status = 'ACTIVE'",
        [orgId]
      )
    ]);

    const a = aggRes.rows[0] || {};
    const answered = Number(a.answered_calls ?? 0);
    const totalDur = Number(a.total_dur ?? 0);
    return {
      totalCalls: Number(a.total_calls ?? 0),
      incomingCalls: Number(a.incoming_calls ?? 0),
      outgoingCalls: Number(a.outgoing_calls ?? 0),
      answeredCalls: answered,
      missedCalls: Number(a.missed_calls ?? 0),
      rejectedCalls: Number(a.rejected_calls ?? 0),
      totalConnectedDurationSeconds: totalDur,
      avgConnectedDurationSeconds: answered > 0 ? Math.round(totalDur / answered) : 0,
      activeEmployeesCount: Number(empRes.rows[0]?.cnt ?? 0),
      enrolledDevicesCount: Number(devRes.rows[0]?.cnt ?? 0)
    };
  }

  async getDailyTrends(orgId: string, startDate?: Date, endDate?: Date): Promise<DailyCallTrend[]> {
    const params: any[] = [orgId];
    const clauses: string[] = [];
    if (startDate) {
      params.push(startDate.toISOString());
      clauses.push(`started_at >= $${params.length}`);
    }
    if (endDate) {
      params.push(endDate.toISOString());
      clauses.push(`started_at <= $${params.length}`);
    }
    const extra = clauses.length ? `AND ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT
         TO_CHAR(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE direction = 'INCOMING')::int AS incoming,
         COUNT(*) FILTER (WHERE direction = 'OUTGOING')::int AS outgoing,
         COUNT(*) FILTER (WHERE outcome = 'ANSWERED')::int AS answered,
         COUNT(*) FILTER (WHERE outcome = 'MISSED')::int AS missed,
         COALESCE(SUM(duration_seconds) FILTER (WHERE outcome = 'ANSWERED'), 0)::int AS total_duration_seconds
       FROM call_events
       WHERE organization_id = $1 ${extra}
       GROUP BY date
       ORDER BY date ASC`,
      params
    );
    return res.rows.map(r => ({
      date: r.date,
      total: Number(r.total),
      incoming: Number(r.incoming),
      outgoing: Number(r.outgoing),
      answered: Number(r.answered),
      missed: Number(r.missed),
      totalDurationSeconds: Number(r.total_duration_seconds)
    }));
  }

  async getEmployeePerformance(orgId: string, startDate?: Date, endDate?: Date): Promise<EmployeePerformance[]> {
    const params: any[] = [orgId];
    const dateParts: string[] = [];
    if (startDate) {
      params.push(startDate.toISOString());
      dateParts.push(`c.started_at >= $${params.length}`);
    }
    if (endDate) {
      params.push(endDate.toISOString());
      dateParts.push(`c.started_at <= $${params.length}`);
    }
    const joinFilter = dateParts.length ? `AND ${dateParts.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT
         m.id AS employee_id,
         p.full_name AS employee_name,
         t.name AS team_name,
         COUNT(c.id)::int AS total_calls,
         COUNT(c.id) FILTER (WHERE c.outcome = 'ANSWERED')::int AS answered_calls,
         COUNT(c.id) FILTER (WHERE c.outcome = 'MISSED')::int AS missed_calls,
         COUNT(c.id) FILTER (WHERE c.direction = 'OUTGOING')::int AS outgoing_calls,
         COUNT(c.id) FILTER (WHERE c.direction = 'INCOMING')::int AS incoming_calls,
         COALESCE(SUM(c.duration_seconds) FILTER (WHERE c.outcome = 'ANSWERED'), 0)::int AS total_duration_seconds,
         MAX(c.started_at) AS last_active_at
       FROM organization_memberships m
       JOIN profiles p ON p.id = m.user_id
       LEFT JOIN teams t ON t.id = m.team_id
       LEFT JOIN call_events c ON c.employee_id = m.id AND c.organization_id = $1 ${joinFilter}
       WHERE m.organization_id = $1 AND m.is_active = TRUE
       GROUP BY m.id, p.full_name, t.name
       ORDER BY total_calls DESC`,
      params
    );
    return res.rows.map(r => {
      const answered = Number(r.answered_calls);
      const totalDur = Number(r.total_duration_seconds);
      return {
        employeeId: r.employee_id,
        employeeName: r.employee_name,
        teamName: r.team_name ?? undefined,
        totalCalls: Number(r.total_calls),
        answeredCalls: answered,
        missedCalls: Number(r.missed_calls),
        outgoingCalls: Number(r.outgoing_calls),
        incomingCalls: Number(r.incoming_calls),
        totalDurationSeconds: totalDur,
        avgDurationSeconds: answered > 0 ? Math.round(totalDur / answered) : 0,
        lastActiveAt: toOptIso(r.last_active_at)
      };
    });
  }

  async getDeviceSyncHealth(orgId: string): Promise<DeviceSyncHealth[]> {
    const devices = await this.getDevices(orgId);
    const now = Date.now();
    return devices.map(d => {
      let syncStatus: DeviceSyncHealth['syncStatus'] = 'NEVER_SYNCED';
      if (d.lastSyncAt) {
        const diffMin = (now - new Date(d.lastSyncAt).getTime()) / 60000;
        syncStatus = diffMin > 1440 ? 'CRITICAL' : diffMin > 60 ? 'WARNING' : 'HEALTHY';
      }
      return {
        deviceId: d.id,
        deviceName: d.deviceName,
        employeeName: d.employee?.fullName || 'Unassigned',
        model: d.model,
        lastContactAt: d.lastContactAt,
        lastSyncAt: d.lastSyncAt,
        status: d.status,
        permissionGranted: d.permissionGranted,
        appVersion: d.appVersion,
        syncStatus
      };
    });
  }

  async getAdvancedAnalytics(
    orgId: string,
    options?: { startDate?: Date; endDate?: Date; employeeId?: string; teamId?: string }
  ): Promise<AdvancedAnalyticsResponse> {
    const page = await this.getCallEvents(orgId, {
      page: 1,
      pageSize: 5000,
      startDate: options?.startDate,
      endDate: options?.endDate,
      employeeId: options?.employeeId,
      teamId: options?.teamId
    });
    const events = page.data;
    const uniqueNumbers = new Set(events.map(e => e.rawPhoneNumber).filter(Boolean));
    const answeredByPhone = new Set(events.filter(e => e.outcome === 'ANSWERED').map(e => e.rawPhoneNumber));

    const groupInto = (keyFn: (d: Date) => { key: string; label: string; start: string; end: string }): TimeGroupedReportItem[] => {
      const map = new Map<string, { meta: { key: string; label: string; start: string; end: string }; rows: CallEvent[] }>();
      for (const ev of events) {
        const meta = keyFn(new Date(ev.startedAt));
        const bucket = map.get(meta.key) || { meta, rows: [] };
        bucket.rows.push(ev);
        map.set(meta.key, bucket);
      }
      return Array.from(map.values())
        .sort((a, b) => b.meta.key.localeCompare(a.meta.key))
        .map(({ meta, rows }) => {
          const answered = rows.filter(r => r.outcome === 'ANSWERED');
          const dur = answered.reduce((s, r) => s + r.durationSeconds, 0);
          return {
            periodKey: meta.key,
            periodLabel: meta.label,
            startDate: meta.start,
            endDate: meta.end,
            totalCalls: rows.length,
            incomingCalls: rows.filter(r => r.direction === 'INCOMING').length,
            outgoingCalls: rows.filter(r => r.direction === 'OUTGOING').length,
            answeredCalls: answered.length,
            missedCalls: rows.filter(r => r.outcome === 'MISSED').length,
            rejectedCalls: rows.filter(r => r.outcome === 'REJECTED').length,
            answerRate: rows.length > 0 ? Math.round((answered.length / rows.length) * 100) : 0,
            totalDurationSeconds: dur,
            avgDurationSeconds: answered.length > 0 ? Math.round(dur / answered.length) : 0,
            uniqueNumbersCount: new Set(rows.map(r => r.rawPhoneNumber)).size
          };
        });
    };

    const missedByPhone = new Map<string, CallEvent[]>();
    for (const ev of events) {
      if ((ev.outcome === 'MISSED' || ev.outcome === 'REJECTED') && !answeredByPhone.has(ev.rawPhoneNumber)) {
        const list = missedByPhone.get(ev.rawPhoneNumber) || [];
        list.push(ev);
        missedByPhone.set(ev.rawPhoneNumber, list);
      }
    }
    const unattendedCalls: UnattendedCallItem[] = Array.from(missedByPhone.entries()).map(([phone, list]) => {
      const latest = list[0];
      return {
        phoneNumber: phone,
        leadName: latest.leadName,
        leadId: latest.leadId,
        missedAt: latest.startedAt,
        employeeName: latest.employeeName || 'Unknown',
        employeeId: latest.employeeId,
        teamName: latest.teamName,
        callDirection: latest.direction,
        callOutcome: latest.outcome,
        totalMissedAttempts: list.length,
        timeElapsed: formatElapsed(latest.startedAt)
      };
    });

    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      hourLabel: `${String(hour).padStart(2, '0')}:00`,
      total: 0,
      answered: 0,
      missed: 0,
      answerRate: 0,
      durationSeconds: 0
    }));
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dow = dayNames.map((dayName, dayIndex) => ({
      dayIndex,
      dayName,
      total: 0,
      answered: 0,
      missed: 0,
      answerRate: 0,
      durationSeconds: 0
    }));
    const buckets = { under30s: 0, between30sAnd2m: 0, between2mAnd5m: 0, over5m: 0 };

    for (const ev of events) {
      const d = new Date(ev.startedAt);
      const h = hourly[d.getUTCHours()];
      h.total += 1;
      h.durationSeconds += ev.durationSeconds;
      const w = dow[d.getUTCDay()];
      w.total += 1;
      w.durationSeconds += ev.durationSeconds;
      if (ev.outcome === 'ANSWERED') {
        h.answered += 1;
        w.answered += 1;
      } else if (ev.outcome === 'MISSED' || ev.outcome === 'REJECTED') {
        h.missed += 1;
        w.missed += 1;
      }
      if (ev.durationSeconds < 30) buckets.under30s += 1;
      else if (ev.durationSeconds < 120) buckets.between30sAnd2m += 1;
      else if (ev.durationSeconds < 300) buckets.between2mAnd5m += 1;
      else buckets.over5m += 1;
    }
    hourly.forEach(h => (h.answerRate = h.total > 0 ? Math.round((h.answered / h.total) * 100) : 0));
    dow.forEach(w => (w.answerRate = w.total > 0 ? Math.round((w.answered / w.total) * 100) : 0));

    const answered = events.filter(e => e.outcome === 'ANSWERED');
    const totalDur = answered.reduce((s, e) => s + e.durationSeconds, 0);
    return {
      overview: {
        totalCalls: events.length,
        incomingCalls: events.filter(e => e.direction === 'INCOMING').length,
        outgoingCalls: events.filter(e => e.direction === 'OUTGOING').length,
        answeredCalls: answered.length,
        missedCalls: events.filter(e => e.outcome === 'MISSED').length,
        rejectedCalls: events.filter(e => e.outcome === 'REJECTED').length,
        neverAttendedCount: unattendedCalls.length,
        neverAttendedRate: uniqueNumbers.size > 0 ? Math.round((unattendedCalls.length / uniqueNumbers.size) * 100) : 0,
        totalDurationSeconds: totalDur,
        inboundDurationSeconds: answered.filter(e => e.direction === 'INCOMING').reduce((s, e) => s + e.durationSeconds, 0),
        outboundDurationSeconds: answered.filter(e => e.direction === 'OUTGOING').reduce((s, e) => s + e.durationSeconds, 0),
        avgConnectedDurationSeconds: answered.length > 0 ? Math.round(totalDur / answered.length) : 0,
        uniqueClientsCount: uniqueNumbers.size
      },
      dayWise: groupInto(d => {
        const key = d.toISOString().slice(0, 10);
        return { key, label: key, start: `${key}T00:00:00.000Z`, end: `${key}T23:59:59.999Z` };
      }),
      weekWise: groupInto(getIsoWeekKey),
      monthWise: groupInto(d => {
        const key = d.toISOString().slice(0, 7);
        const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
        const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 23, 59, 59, 999));
        return { key, label: start.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }), start: start.toISOString(), end: end.toISOString() };
      }),
      unattendedCalls,
      hourlyDistribution: hourly,
      durationBuckets: buckets,
      dayOfWeekDistribution: dow
    };
  }

  // Leads
  async getLeads(
    orgId: string,
    options: { page?: number; pageSize?: number; status?: LeadStatus; assignedEmployeeId?: string; search?: string }
  ): Promise<PaginatedResult<Lead>> {
    const page = Math.max(1, options.page || 1);
    const pageSize = Math.max(1, Math.min(options.pageSize || 20, 100));
    const offset = (page - 1) * pageSize;

    const where: string[] = ['l.organization_id = $1'];
    const params: any[] = [orgId];
    if (options.status) {
      params.push(options.status);
      where.push(`l.status = $${params.length}`);
    }
    if (options.assignedEmployeeId) {
      params.push(options.assignedEmployeeId);
      where.push(`l.assigned_employee_id = $${params.length}`);
    }
    if (options.search && options.search.trim()) {
      params.push(`%${options.search.trim()}%`);
      const idx = params.length;
      where.push(`(l.name ILIKE $${idx} OR l.phone_number ILIKE $${idx} OR l.company ILIKE $${idx})`);
    }
    const whereSql = where.join(' AND ');

    const [countRes, rowsRes] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::int AS total FROM leads l WHERE ${whereSql}`, params),
      this.pool.query(
        `SELECT l.*,
                p.full_name AS assigned_full_name, p.email AS assigned_email,
                COUNT(DISTINCT c.id)::int AS total_calls_count,
                COALESCE(SUM(c.duration_seconds) FILTER (WHERE c.outcome = 'ANSWERED'), 0)::int AS total_duration_seconds
         FROM leads l
         LEFT JOIN organization_memberships m ON m.id = l.assigned_employee_id
         LEFT JOIN profiles p ON p.id = m.user_id
         LEFT JOIN call_events c ON c.lead_id = l.id AND c.organization_id = $1
         WHERE ${whereSql}
         GROUP BY l.id, p.full_name, p.email
         ORDER BY l.updated_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset]
      )
    ]);

    const total = Number(countRes.rows[0]?.total ?? 0);
    return {
      data: rowsRes.rows.map(mapLead),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize))
    };
  }

  async getLeadById(orgId: string, leadId: string): Promise<Lead | null> {
    const res = await this.pool.query(
      `SELECT l.*, p.full_name AS assigned_full_name, p.email AS assigned_email
       FROM leads l
       LEFT JOIN organization_memberships m ON m.id = l.assigned_employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE l.organization_id = $1 AND l.id = $2
       LIMIT 1`,
      [orgId, leadId]
    );
    return res.rows[0] ? mapLead(res.rows[0]) : null;
  }

  async findLeadByPhone(orgId: string, phone: string): Promise<Lead | null> {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return null;
    const suffix = digits.slice(-10);
    const res = await this.pool.query(
      `SELECT * FROM leads
       WHERE organization_id = $1
         AND RIGHT(REGEXP_REPLACE(phone_number, '\\D', '', 'g'), 10) = $2
       LIMIT 1`,
      [orgId, suffix]
    );
    return res.rows[0] ? mapLead(res.rows[0]) : null;
  }

  async createLead(data: Partial<Lead> & { organizationId: string; name: string; phoneNumber: string }): Promise<Lead> {
    const res = await this.pool.query(
      `INSERT INTO leads (organization_id, assigned_employee_id, name, phone_number, email, company, status, source, follow_up_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        data.organizationId,
        data.assignedEmployeeId ?? null,
        data.name,
        data.phoneNumber,
        data.email ?? null,
        data.company ?? null,
        data.status || 'NEW',
        data.source || 'MANUAL',
        data.followUpAt ?? null
      ]
    );
    return mapLead(res.rows[0]);
  }

  async updateLead(orgId: string, leadId: string, data: Partial<Lead>): Promise<Lead> {
    const map: Array<[keyof Lead, string]> = [
      ['assignedEmployeeId', 'assigned_employee_id'],
      ['name', 'name'],
      ['phoneNumber', 'phone_number'],
      ['email', 'email'],
      ['company', 'company'],
      ['status', 'status'],
      ['source', 'source'],
      ['followUpAt', 'follow_up_at']
    ];
    const fields: string[] = [];
    const values: any[] = [];
    for (const [k, col] of map) {
      if (data[k] !== undefined) {
        values.push(data[k]);
        fields.push(`${col} = $${values.length}`);
      }
    }
    if (fields.length === 0) {
      const existing = await this.getLeadById(orgId, leadId);
      if (!existing) throw new Error('Lead not found');
      return existing;
    }
    values.push(orgId, leadId);
    const res = await this.pool.query(
      `UPDATE leads SET ${fields.join(', ')}, updated_at = NOW()
       WHERE organization_id = $${values.length - 1} AND id = $${values.length}
       RETURNING *`,
      values
    );
    if (!res.rows[0]) throw new Error('Lead not found');
    return mapLead(res.rows[0]);
  }

  async createLeadNote(orgId: string, leadId: string, authorId: string, note: string): Promise<LeadNote> {
    const res = await this.pool.query(
      `INSERT INTO lead_notes (lead_id, organization_id, author_id, note)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [leadId, orgId, authorId, note]
    );
    await this.pool.query('UPDATE leads SET notes_count = notes_count + 1, updated_at = NOW() WHERE id = $1 AND organization_id = $2', [
      leadId,
      orgId
    ]);
    const author = await this.findProfileById(authorId);
    return {
      id: res.rows[0].id,
      leadId: res.rows[0].lead_id,
      organizationId: res.rows[0].organization_id,
      authorId: res.rows[0].author_id,
      note: res.rows[0].note,
      authorName: author?.fullName,
      createdAt: toIso(res.rows[0].created_at)
    };
  }

  async getLeadNotes(leadId: string, orgId?: string): Promise<LeadNote[]> {
    const params: any[] = [leadId];
    const orgClause = orgId ? 'AND n.organization_id = $2' : '';
    if (orgId) params.push(orgId);
    const res = await this.pool.query(
      `SELECT n.*, p.full_name AS author_name
       FROM lead_notes n
       LEFT JOIN profiles p ON p.id = n.author_id
       WHERE n.lead_id = $1 ${orgClause}
       ORDER BY n.created_at DESC`,
      params
    );
    return res.rows.map(r => ({
      id: r.id,
      leadId: r.lead_id,
      organizationId: r.organization_id,
      authorId: r.author_id,
      note: r.note,
      authorName: r.author_name ?? undefined,
      createdAt: toIso(r.created_at)
    }));
  }

  async getFollowUps(orgId: string, employeeId?: string): Promise<FollowUpTask[]> {
    const params: any[] = [orgId];
    const empClause = employeeId ? 'AND f.assigned_employee_id = $2' : '';
    if (employeeId) params.push(employeeId);
    const res = await this.pool.query(
      `SELECT f.*, l.name AS lead_name, l.phone_number AS lead_phone, p.full_name AS assigned_name
       FROM follow_ups f
       LEFT JOIN leads l ON l.id = f.lead_id
       LEFT JOIN organization_memberships m ON m.id = f.assigned_employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE f.organization_id = $1 ${empClause}
       ORDER BY f.scheduled_at ASC`,
      params
    );
    return res.rows.map(r => ({
      id: r.id,
      leadId: r.lead_id,
      organizationId: r.organization_id,
      assignedEmployeeId: r.assigned_employee_id,
      scheduledAt: toIso(r.scheduled_at),
      title: r.title,
      notes: r.notes ?? undefined,
      isCompleted: Boolean(r.is_completed),
      leadName: r.lead_name ?? undefined,
      leadPhone: r.lead_phone ?? undefined,
      assignedEmployeeName: r.assigned_name ?? undefined,
      createdAt: toIso(r.created_at)
    }));
  }

  async createFollowUp(data: {
    organizationId: string;
    leadId: string;
    assignedEmployeeId: string;
    title: string;
    notes?: string;
    scheduledAt: string;
  }): Promise<FollowUpTask> {
    const res = await this.pool.query(
      `INSERT INTO follow_ups (organization_id, lead_id, assigned_employee_id, title, notes, scheduled_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING *`,
      [data.organizationId, data.leadId, data.assignedEmployeeId, data.title, data.notes ?? null, data.scheduledAt]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      leadId: r.lead_id,
      organizationId: r.organization_id,
      assignedEmployeeId: r.assigned_employee_id,
      scheduledAt: toIso(r.scheduled_at),
      title: r.title,
      notes: r.notes ?? undefined,
      isCompleted: Boolean(r.is_completed),
      createdAt: toIso(r.created_at)
    };
  }

  async updateFollowUp(
    orgId: string,
    taskId: string,
    data: { title?: string; notes?: string; scheduledAt?: string; isCompleted?: boolean }
  ): Promise<FollowUpTask | null> {
    const fields: string[] = [];
    const values: any[] = [];
    if (data.title !== undefined) { values.push(data.title); fields.push(`title = $${values.length}`); }
    if (data.notes !== undefined) { values.push(data.notes); fields.push(`notes = $${values.length}`); }
    if (data.scheduledAt !== undefined) { values.push(data.scheduledAt); fields.push(`scheduled_at = $${values.length}`); }
    if (data.isCompleted !== undefined) { values.push(data.isCompleted); fields.push(`is_completed = $${values.length}`); }
    if (fields.length === 0) return null;
    values.push(orgId, taskId);
    const res = await this.pool.query(
      `UPDATE follow_ups SET ${fields.join(', ')} WHERE organization_id = $${values.length - 1} AND id = $${values.length} RETURNING *`,
      values
    );
    if (!res.rows[0]) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      leadId: r.lead_id,
      organizationId: r.organization_id,
      assignedEmployeeId: r.assigned_employee_id,
      scheduledAt: toIso(r.scheduled_at),
      title: r.title,
      notes: r.notes ?? undefined,
      isCompleted: Boolean(r.is_completed),
      createdAt: toIso(r.created_at)
    };
  }

  async deleteFollowUp(orgId: string, taskId: string): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM follow_ups WHERE organization_id = $1 AND id = $2', [orgId, taskId]);
    return (res.rowCount ?? 0) > 0;
  }

  // Audit Logs
  async createAuditLog(log: {
    organizationId?: string;
    actorId: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    ipAddress?: string;
    details?: any;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_logs (organization_id, actor_id, action, resource_type, resource_id, ip_address, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [
        log.organizationId ?? null,
        log.actorId,
        log.action,
        log.resourceType,
        log.resourceId ?? null,
        log.ipAddress ?? null,
        JSON.stringify(log.details || {})
      ]
    );
  }

  async getAuditLogs(orgId: string, page = 1, pageSize = 20): Promise<PaginatedResult<AuditLog>> {
    const safePage = Math.max(1, page);
    const safeSize = Math.max(1, Math.min(pageSize, 100));
    const offset = (safePage - 1) * safeSize;
    const [countRes, rowsRes] = await Promise.all([
      this.pool.query('SELECT COUNT(*)::int AS total FROM audit_logs WHERE organization_id = $1', [orgId]),
      this.pool.query(
        `SELECT a.*, p.full_name AS actor_name, p.email AS actor_email
         FROM audit_logs a
         LEFT JOIN profiles p ON p.id = a.actor_id
         WHERE a.organization_id = $1
         ORDER BY a.created_at DESC
         LIMIT $2 OFFSET $3`,
        [orgId, safeSize, offset]
      )
    ]);
    const total = Number(countRes.rows[0]?.total ?? 0);
    return {
      data: rowsRes.rows.map(r => ({
        id: r.id,
        organizationId: r.organization_id ?? undefined,
        actorId: r.actor_id,
        action: r.action,
        resourceType: r.resource_type,
        resourceId: r.resource_id ?? undefined,
        ipAddress: r.ip_address ?? undefined,
        details: r.details || undefined,
        actorName: r.actor_name ?? undefined,
        actorEmail: r.actor_email ?? undefined,
        createdAt: toIso(r.created_at)
      })),
      total,
      page: safePage,
      pageSize: safeSize,
      totalPages: Math.max(1, Math.ceil(total / safeSize))
    };
  }

  // Super Admin
  async getAllOrganizations(): Promise<any[]> {
    const res = await this.pool.query(
      `SELECT o.*,
              (SELECT COUNT(*)::int FROM organization_memberships m WHERE m.organization_id = o.id AND m.is_active = TRUE) AS members_count,
              (SELECT COUNT(*)::int FROM devices d WHERE d.organization_id = o.id AND d.status = 'ACTIVE') AS devices_count,
              (SELECT COUNT(*)::int FROM call_events c WHERE c.organization_id = o.id) AS calls_count
       FROM organizations o
       ORDER BY o.created_at DESC`
    );
    return res.rows.map(r => ({
      ...mapOrg(r),
      membersCount: Number(r.members_count ?? 0),
      devicesCount: Number(r.devices_count ?? 0),
      callsCount: Number(r.calls_count ?? 0)
    }));
  }

  async getSystemUsage(): Promise<any> {
    const res = await this.pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM organizations) AS total_organizations,
         (SELECT COUNT(*)::int FROM profiles) AS total_users,
         (SELECT COUNT(*)::int FROM devices WHERE status = 'ACTIVE') AS total_active_devices,
         (SELECT COUNT(*)::int FROM call_events) AS total_call_events,
         (SELECT COUNT(*)::int FROM leads) AS total_leads`
    );
    const r = res.rows[0] || {};
    return {
      totalOrganizations: Number(r.total_organizations ?? 0),
      totalUsers: Number(r.total_users ?? 0),
      totalActiveDevices: Number(r.total_active_devices ?? 0),
      totalCallEvents: Number(r.total_call_events ?? 0),
      totalLeads: Number(r.total_leads ?? 0)
    };
  }

  // Desktop Tracking & Unified Productivity
  async getDesktopDevices(orgId: string): Promise<DesktopDevice[]> {
    const res = await this.pool.query(
      `SELECT d.*, p.full_name AS emp_full_name, p.email AS emp_email, m.role AS emp_role
       FROM desktop_devices d
       LEFT JOIN organization_memberships m ON m.id = d.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE d.organization_id = $1
       ORDER BY d.created_at DESC`,
      [orgId]
    );
    return res.rows.map(mapDesktopDevice);
  }

  async getDesktopDeviceById(deviceId: string): Promise<DesktopDevice | null> {
    const res = await this.pool.query(
      `SELECT d.*, p.full_name AS emp_full_name, p.email AS emp_email, m.role AS emp_role
       FROM desktop_devices d
       LEFT JOIN organization_memberships m ON m.id = d.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE d.id = $1 LIMIT 1`,
      [deviceId]
    );
    return res.rows[0] ? mapDesktopDevice(res.rows[0]) : null;
  }

  async registerDesktopDevice(data: {
    organizationId: string;
    employeeId: string;
    hostname: string;
    osName: string;
    osVersion: string;
    appVersion: string;
  }): Promise<DesktopDevice> {
    const machineId = `${data.employeeId}:${data.hostname}`.toLowerCase();
    const res = await this.pool.query(
      `INSERT INTO desktop_devices (
         organization_id, employee_id, machine_identifier, hostname, os_name, os_version,
         app_version, status, current_status, last_contact_at, last_sync_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE','WORKING',NOW(),NOW())
       ON CONFLICT (organization_id, machine_identifier) DO UPDATE SET
         os_name = EXCLUDED.os_name,
         os_version = EXCLUDED.os_version,
         app_version = EXCLUDED.app_version,
         status = 'ACTIVE',
         current_status = 'WORKING',
         last_contact_at = NOW(),
         last_sync_at = NOW(),
         updated_at = NOW()
       RETURNING *`,
      [data.organizationId, data.employeeId, machineId, data.hostname, data.osName, data.osVersion, data.appVersion]
    );
    await this.pool.query(
      'UPDATE desktop_sessions SET revoked_at = NOW() WHERE device_id = $1 AND revoked_at IS NULL',
      [res.rows[0].id]
    );
    return mapDesktopDevice(res.rows[0]);
  }

  async createDesktopDeviceSession(deviceId: string, apiKeyHash: string, expiresAt: Date): Promise<void> {
    await this.pool.query(
      'INSERT INTO desktop_sessions (device_id, api_key_hash, expires_at) VALUES ($1, $2, $3)',
      [deviceId, apiKeyHash, expiresAt.toISOString()]
    );
  }

  async findDesktopDeviceByApiKeyHash(apiKeyHash: string): Promise<DesktopDevice | null> {
    const res = await this.pool.query(
      `SELECT d.*, p.full_name AS emp_full_name, p.email AS emp_email, m.role AS emp_role
       FROM desktop_sessions s
       JOIN desktop_devices d ON d.id = s.device_id
       LEFT JOIN organization_memberships m ON m.id = d.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE s.api_key_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() AND d.status = 'ACTIVE'
       LIMIT 1`,
      [apiKeyHash]
    );
    return res.rows[0] ? mapDesktopDevice(res.rows[0]) : null;
  }

  async revokeDesktopDevice(deviceId: string): Promise<boolean> {
    const upd = await this.pool.query(
      "UPDATE desktop_devices SET status = 'REVOKED', current_status = 'OFFLINE', updated_at = NOW() WHERE id = $1",
      [deviceId]
    );
    await this.pool.query('UPDATE desktop_sessions SET revoked_at = NOW() WHERE device_id = $1 AND revoked_at IS NULL', [
      deviceId
    ]);
    return (upd.rowCount ?? 0) > 0;
  }

  async updateDesktopDeviceStatus(
    deviceId: string,
    status: WorkStatus,
    currentApp?: string,
    currentWindowTitle?: string
  ): Promise<void> {
    await this.pool.query(
      `UPDATE desktop_devices
       SET current_status = $1,
           current_app = COALESCE($2, current_app),
           current_window_title = COALESCE($3, current_window_title),
           last_contact_at = NOW(),
           last_sync_at = NOW(),
           updated_at = NOW()
       WHERE id = $4`,
      [status, currentApp ?? null, currentWindowTitle ?? null, deviceId]
    );
  }

  async ingestDesktopActivity(
    orgId: string,
    deviceId: string,
    employeeId: string,
    slots: IngestDesktopActivityDto[]
  ): Promise<{ inserted: number }> {
    let inserted = 0;
    for (const s of slots) {
      const start = new Date(s.startedAt);
      const end = new Date(start.getTime() + s.durationSeconds * 1000);
      const activeSeconds = s.isIdle ? 0 : Math.max(0, s.durationSeconds - (s.idleSeconds || 0));
      const idleSeconds = s.isIdle ? s.durationSeconds : Math.max(0, s.idleSeconds || 0);
      await this.pool.query(
        `INSERT INTO desktop_activity_slots (
           organization_id, device_id, employee_id, slot_start, slot_end,
           app_name, window_title, category, active_seconds, idle_seconds, is_idle
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          orgId,
          deviceId,
          employeeId,
          start.toISOString(),
          end.toISOString(),
          s.processName,
          s.windowTitle ?? null,
          s.category,
          activeSeconds,
          idleSeconds,
          Boolean(s.isIdle)
        ]
      );
      inserted += 1;
    }
    return { inserted };
  }

  async recordDesktopClockEvent(data: {
    organizationId: string;
    employeeId: string;
    deviceId?: string;
    type: 'CLOCK_IN' | 'CLOCK_OUT' | 'BREAK_START' | 'BREAK_END';
    note?: string;
  }): Promise<DesktopClockEvent> {
    let deviceId = data.deviceId;
    if (!deviceId) {
      const dev = await this.pool.query(
        'SELECT id FROM desktop_devices WHERE organization_id = $1 AND employee_id = $2 LIMIT 1',
        [data.organizationId, data.employeeId]
      );
      deviceId = dev.rows[0]?.id;
    }
    if (!deviceId) {
      throw new Error('No registered desktop device found for clock event');
    }
    const res = await this.pool.query(
      `INSERT INTO desktop_clock_events (organization_id, device_id, employee_id, event_type, occurred_at, notes)
       VALUES ($1,$2,$3,$4,NOW(),$5)
       RETURNING *`,
      [data.organizationId, deviceId, data.employeeId, data.type, data.note ?? null]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      organizationId: r.organization_id,
      employeeId: r.employee_id,
      deviceId: r.device_id,
      type: r.event_type,
      timestamp: toIso(r.occurred_at),
      note: r.notes ?? undefined
    };
  }

  async getProductivityOverview(
    orgId: string,
    startDate?: Date,
    endDate?: Date,
    teamId?: string
  ): Promise<ProductivityOverviewResponse> {
    const members = (await this.getOrgMembers(orgId)).filter(m => !teamId || m.teamId === teamId);
    const summaries: EmployeeProductivitySummary[] = [];
    for (const m of members) {
      const s = await this.getEmployeeProductivity(orgId, m.id, startDate, endDate);
      if (s) summaries.push(s);
    }
    const activeNowCount = summaries.filter(s => s.currentStatus === 'WORKING' || s.currentStatus === 'IDLE').length;
    const totalScores = summaries.reduce((acc, s) => acc + s.productivityScore, 0);
    return {
      totalEmployeesTracked: summaries.length,
      activeNowCount,
      avgProductivityScore: summaries.length > 0 ? Math.round(totalScores / summaries.length) : 0,
      totalCompanyTalkTimeSeconds: summaries.reduce((acc, s) => acc + s.mobileTalkTimeSeconds, 0),
      totalCompanyDesktopActiveSeconds: summaries.reduce((acc, s) => acc + s.desktopActiveSeconds, 0),
      totalCompanyIdleSeconds: summaries.reduce((acc, s) => acc + s.desktopIdleSeconds, 0),
      categoryBreakdown: {
        productiveSeconds: summaries.reduce((acc, s) => acc + s.desktopProductiveSeconds, 0),
        unproductiveSeconds: summaries.reduce((acc, s) => acc + s.desktopUnproductiveSeconds, 0),
        neutralSeconds: summaries.reduce((acc, s) => acc + s.desktopNeutralSeconds, 0),
        idleSeconds: summaries.reduce((acc, s) => acc + s.desktopIdleSeconds, 0),
        callSeconds: summaries.reduce((acc, s) => acc + s.mobileTalkTimeSeconds, 0)
      },
      employees: summaries
    };
  }

  async getEmployeeProductivity(
    orgId: string,
    employeeId: string,
    startDate?: Date,
    endDate?: Date
  ): Promise<EmployeeProductivitySummary | null> {
    const memRes = await this.pool.query(
      `SELECT m.*, p.full_name, t.name AS team_name
       FROM organization_memberships m
       JOIN profiles p ON p.id = m.user_id
       LEFT JOIN teams t ON t.id = m.team_id
       WHERE m.organization_id = $1 AND m.id = $2 LIMIT 1`,
      [orgId, employeeId]
    );
    const mem = memRes.rows[0];
    if (!mem) return null;

    const slotParams: any[] = [orgId, employeeId];
    const callParams: any[] = [orgId, employeeId];
    const clockParams: any[] = [orgId, employeeId];
    const slotClauses: string[] = [];
    const callClauses: string[] = [];
    const clockClauses: string[] = [];

    if (startDate) {
      slotParams.push(startDate.toISOString()); slotClauses.push(`slot_start >= $${slotParams.length}`);
      callParams.push(startDate.toISOString()); callClauses.push(`started_at >= $${callParams.length}`);
      clockParams.push(startDate.toISOString()); clockClauses.push(`occurred_at >= $${clockParams.length}`);
    }
    if (endDate) {
      slotParams.push(endDate.toISOString()); slotClauses.push(`slot_start <= $${slotParams.length}`);
      callParams.push(endDate.toISOString()); callClauses.push(`started_at <= $${callParams.length}`);
      clockParams.push(endDate.toISOString()); clockClauses.push(`occurred_at <= $${clockParams.length}`);
    }

    const [slotRes, callRes, clockRes, deskRes] = await Promise.all([
      this.pool.query(
        `SELECT * FROM desktop_activity_slots WHERE organization_id = $1 AND employee_id = $2 ${slotClauses.length ? `AND ${slotClauses.join(' AND ')}` : ''} ORDER BY slot_start ASC`,
        slotParams
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS cnt,
                COUNT(*) FILTER (WHERE outcome = 'ANSWERED')::int AS ans,
                COALESCE(SUM(duration_seconds) FILTER (WHERE outcome = 'ANSWERED'), 0)::int AS talk
         FROM call_events WHERE organization_id = $1 AND employee_id = $2 ${callClauses.length ? `AND ${callClauses.join(' AND ')}` : ''}`,
        callParams
      ),
      this.pool.query(
        `SELECT event_type, occurred_at FROM desktop_clock_events
         WHERE organization_id = $1 AND employee_id = $2 ${clockClauses.length ? `AND ${clockClauses.join(' AND ')}` : ''}
         ORDER BY occurred_at ASC`,
        clockParams
      ),
      this.pool.query(
        'SELECT * FROM desktop_devices WHERE organization_id = $1 AND employee_id = $2 ORDER BY last_sync_at DESC NULLS LAST LIMIT 1',
        [orgId, employeeId]
      )
    ]);

    let desktopActiveSeconds = 0;
    let desktopIdleSeconds = 0;
    let desktopProductiveSeconds = 0;
    let desktopUnproductiveSeconds = 0;
    let desktopNeutralSeconds = 0;
    const appTotals = new Map<string, { secs: number; category: ActivityCategory }>();

    for (const r of slotRes.rows) {
      const act = Number(r.active_seconds ?? 0);
      const idl = Number(r.idle_seconds ?? 0);
      desktopActiveSeconds += act;
      desktopIdleSeconds += idl;
      if (r.category === 'PRODUCTIVE') desktopProductiveSeconds += act;
      else if (r.category === 'UNPRODUCTIVE') desktopUnproductiveSeconds += act;
      else desktopNeutralSeconds += act;
      const prev = appTotals.get(r.app_name) || { secs: 0, category: r.category };
      prev.secs += act;
      appTotals.set(r.app_name, prev);
    }

    let desktopBreakSeconds = 0;
    let breakStart: number | null = null;
    for (const ev of clockRes.rows) {
      const t = new Date(ev.occurred_at).getTime();
      if (ev.event_type === 'BREAK_START') breakStart = t;
      else if (ev.event_type === 'BREAK_END' && breakStart !== null) {
        desktopBreakSeconds += Math.max(0, Math.round((t - breakStart) / 1000));
        breakStart = null;
      }
    }

    const totalWork = desktopActiveSeconds + desktopIdleSeconds;
    const denominator = desktopProductiveSeconds + desktopUnproductiveSeconds + desktopNeutralSeconds + desktopIdleSeconds;
    const score = denominator > 0 ? Math.round(((desktopProductiveSeconds + desktopNeutralSeconds * 0.5) / denominator) * 100) : 0;
    const desk = deskRes.rows[0];
    const isFresh = desk?.last_sync_at && Date.now() - new Date(desk.last_sync_at).getTime() <= ONLINE_STALE_MS;

    return {
      employeeId,
      employeeName: mem.full_name,
      teamName: mem.team_name ?? undefined,
      role: mem.role,
      mobileCallsCount: Number(callRes.rows[0]?.cnt ?? 0),
      mobileTalkTimeSeconds: Number(callRes.rows[0]?.talk ?? 0),
      mobileAnsweredCalls: Number(callRes.rows[0]?.ans ?? 0),
      desktopActiveSeconds,
      desktopIdleSeconds,
      desktopBreakSeconds,
      desktopProductiveSeconds,
      desktopUnproductiveSeconds,
      desktopNeutralSeconds,
      desktopTotalWorkSeconds: totalWork,
      productivityScore: Math.min(100, Math.max(0, score)),
      currentStatus: isFresh ? desk.current_status || 'WORKING' : 'OFFLINE',
      currentApp: desk?.current_app ?? undefined,
      currentWindowTitle: desk?.current_window_title ?? undefined,
      lastActiveAt: toOptIso(desk?.last_sync_at),
      topApplications: Array.from(appTotals.entries())
        .sort((a, b) => b[1].secs - a[1].secs)
        .slice(0, 6)
        .map(([name, info]) => ({
          name,
          durationSeconds: info.secs,
          category: info.category,
          percentage: desktopActiveSeconds > 0 ? Math.round((info.secs / desktopActiveSeconds) * 100) : 0
        })),
      timeline: []
    };
  }

  // Calling Campaigns & Power Dialer
  async getCallingCampaigns(orgId: string): Promise<CallingCampaign[]> {
    const [campRes, leadsRes] = await Promise.all([
      this.pool.query('SELECT * FROM calling_campaigns WHERE organization_id = $1 ORDER BY created_at DESC', [orgId]),
      this.pool.query('SELECT * FROM campaign_leads WHERE organization_id = $1 ORDER BY created_at ASC', [orgId])
    ]);
    const leadsByCamp = new Map<string, CampaignLead[]>();
    for (const r of leadsRes.rows) {
      const list = leadsByCamp.get(r.campaign_id) || [];
      list.push({
        id: r.id,
        campaignId: r.campaign_id,
        name: r.name,
        phoneNumber: r.phone_number,
        company: r.company ?? undefined,
        status: r.status,
        attempts: Number(r.attempts ?? 0),
        lastDialedAt: toOptIso(r.last_dialed_at),
        notes: r.notes ?? undefined
      });
      leadsByCamp.set(r.campaign_id, list);
    }
    return campRes.rows.map(r => {
      const leads = leadsByCamp.get(r.id) || [];
      return {
        id: r.id,
        organizationId: r.organization_id,
        name: r.name,
        description: r.description ?? undefined,
        assignedEmployeeIds: r.assigned_employee_ids || [],
        status: r.status,
        totalLeads: leads.length,
        dialedLeads: leads.filter(l => l.status !== 'PENDING').length,
        connectedLeads: leads.filter(l => l.status === 'CONNECTED').length,
        leads,
        createdAt: toIso(r.created_at),
        updatedAt: toIso(r.updated_at)
      };
    });
  }

  async getCallingCampaignById(orgId: string, campaignId: string): Promise<CallingCampaign | null> {
    const all = await this.getCallingCampaigns(orgId);
    return all.find(c => c.id === campaignId) || null;
  }

  async createCallingCampaign(
    orgId: string,
    data: {
      name: string;
      description?: string;
      assignedEmployeeIds?: string[];
      leads: Array<{ name: string; phoneNumber: string; company?: string }>;
    }
  ): Promise<CallingCampaign> {
    const campRes = await this.pool.query(
      `INSERT INTO calling_campaigns (organization_id, name, description, assigned_employee_ids, status, total_leads)
       VALUES ($1,$2,$3,$4,'ACTIVE',$5)
       RETURNING *`,
      [orgId, data.name, data.description ?? null, data.assignedEmployeeIds || [], data.leads.length]
    );
    const campId = campRes.rows[0].id;
    const insertedLeads: CampaignLead[] = [];
    for (const l of data.leads) {
      const lr = await this.pool.query(
        `INSERT INTO campaign_leads (campaign_id, organization_id, name, phone_number, company, status, attempts)
         VALUES ($1,$2,$3,$4,$5,'PENDING',0)
         RETURNING *`,
        [campId, orgId, l.name, l.phoneNumber, l.company ?? null]
      );
      insertedLeads.push({
        id: lr.rows[0].id,
        campaignId: campId,
        name: lr.rows[0].name,
        phoneNumber: lr.rows[0].phone_number,
        company: lr.rows[0].company ?? undefined,
        status: 'PENDING',
        attempts: 0
      });
    }
    return {
      id: campId,
      organizationId: orgId,
      name: data.name,
      description: data.description,
      assignedEmployeeIds: data.assignedEmployeeIds || [],
      status: 'ACTIVE',
      totalLeads: insertedLeads.length,
      dialedLeads: 0,
      connectedLeads: 0,
      leads: insertedLeads,
      createdAt: toIso(campRes.rows[0].created_at),
      updatedAt: toIso(campRes.rows[0].updated_at)
    };
  }

  async updateCallingCampaign(orgId: string, campaignId: string, data: Partial<CallingCampaign>): Promise<CallingCampaign | null> {
    const fields: string[] = [];
    const values: any[] = [];
    if (data.name !== undefined) { values.push(data.name); fields.push(`name = $${values.length}`); }
    if (data.description !== undefined) { values.push(data.description); fields.push(`description = $${values.length}`); }
    if (data.status !== undefined) { values.push(data.status); fields.push(`status = $${values.length}`); }
    if (data.assignedEmployeeIds !== undefined) { values.push(data.assignedEmployeeIds); fields.push(`assigned_employee_ids = $${values.length}`); }
    if (fields.length > 0) {
      values.push(orgId, campaignId);
      const upd = await this.pool.query(
        `UPDATE calling_campaigns SET ${fields.join(', ')}, updated_at = NOW()
         WHERE organization_id = $${values.length - 1} AND id = $${values.length} RETURNING id`,
        values
      );
      if (!upd.rows[0]) return null;
    }
    return this.getCallingCampaignById(orgId, campaignId);
  }

  async updateCampaignLead(
    orgId: string,
    campaignId: string,
    leadId: string,
    data: Partial<CampaignLead>
  ): Promise<CampaignLead | null> {
    const fields: string[] = [];
    const values: any[] = [];
    if (data.status !== undefined) { values.push(data.status); fields.push(`status = $${values.length}`); }
    if (data.attempts !== undefined) { values.push(data.attempts); fields.push(`attempts = $${values.length}`); }
    if (data.lastDialedAt !== undefined) { values.push(data.lastDialedAt); fields.push(`last_dialed_at = $${values.length}`); }
    if (data.notes !== undefined) { values.push(data.notes); fields.push(`notes = $${values.length}`); }
    if (fields.length === 0) return null;
    values.push(orgId, campaignId, leadId);
    const res = await this.pool.query(
      `UPDATE campaign_leads SET ${fields.join(', ')}, updated_at = NOW()
       WHERE organization_id = $${values.length - 2} AND campaign_id = $${values.length - 1} AND id = $${values.length}
       RETURNING *`,
      values
    );
    if (!res.rows[0]) return null;
    await this.pool.query(
      `UPDATE calling_campaigns c
       SET dialed_leads = (SELECT COUNT(*)::int FROM campaign_leads cl WHERE cl.campaign_id = c.id AND cl.status <> 'PENDING'),
           connected_leads = (SELECT COUNT(*)::int FROM campaign_leads cl WHERE cl.campaign_id = c.id AND cl.status = 'CONNECTED'),
           updated_at = NOW()
       WHERE c.id = $1`,
      [campaignId]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      campaignId: r.campaign_id,
      name: r.name,
      phoneNumber: r.phone_number,
      company: r.company ?? undefined,
      status: r.status,
      attempts: Number(r.attempts ?? 0),
      lastDialedAt: toOptIso(r.last_dialed_at),
      notes: r.notes ?? undefined
    };
  }

  // WhatsApp Templates
  async getWhatsAppTemplates(): Promise<WhatsAppTemplate[]> {
    const res = await this.pool.query('SELECT * FROM whatsapp_templates WHERE is_active = TRUE ORDER BY created_at ASC');
    return res.rows.map(r => ({
      id: r.id,
      name: r.name,
      category: r.category,
      title: r.title || r.name,
      templateText: r.body
    }));
  }

  // Webhooks
  async getWebhooks(orgId: string): Promise<WebhookConfig[]> {
    const res = await this.pool.query(
      'SELECT * FROM webhooks WHERE organization_id = $1 ORDER BY created_at DESC',
      [orgId]
    );
    return res.rows.map(r => ({
      id: r.id,
      organizationId: r.organization_id,
      url: r.url,
      events: r.events || [],
      secret: r.secret,
      isActive: Boolean(r.is_active),
      createdAt: toIso(r.created_at)
    }));
  }

  async createWebhook(orgId: string, data: { url: string; events: string[]; secret?: string }): Promise<WebhookConfig> {
    const secret = data.secret || `whsec_${crypto.randomBytes(18).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO webhooks (organization_id, url, events, secret, is_active)
       VALUES ($1,$2,$3,$4,TRUE)
       RETURNING *`,
      [orgId, data.url, data.events, secret]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      organizationId: r.organization_id,
      url: r.url,
      events: r.events || [],
      secret: r.secret,
      isActive: Boolean(r.is_active),
      createdAt: toIso(r.created_at)
    };
  }

  async deleteWebhook(orgId: string, webhookId: string): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM webhooks WHERE organization_id = $1 AND id = $2', [orgId, webhookId]);
    return (res.rowCount ?? 0) > 0;
  }

  // Field Tracking & TrackHR Attendance
  async recordAttendanceCheckIn(data: {
    organizationId: string;
    employeeId: string;
    latitude: number;
    longitude: number;
    address?: string;
    batteryLevel?: number;
    isMock?: boolean;
    remarks?: string;
  }): Promise<AttendanceRecord> {
    const dateKey = new Date().toISOString().slice(0, 10);
    const res = await this.pool.query(
      `INSERT INTO attendances (
         organization_id, employee_id, date_key, status, check_in_at,
         check_in_lat, check_in_lng, check_in_address, check_in_battery,
         check_in_note, is_mock_detected
       ) VALUES ($1,$2,$3,'CHECKED_IN',NOW(),$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        data.organizationId,
        data.employeeId,
        dateKey,
        data.latitude,
        data.longitude,
        data.address ?? null,
        data.batteryLevel ?? null,
        data.remarks ?? null,
        Boolean(data.isMock)
      ]
    );
    return mapAttendance(res.rows[0]);
  }

  async recordAttendanceCheckOut(data: {
    organizationId: string;
    employeeId: string;
    latitude: number;
    longitude: number;
    address?: string;
    batteryLevel?: number;
    isMock?: boolean;
    remarks?: string;
  }): Promise<AttendanceRecord> {
    const openRes = await this.pool.query(
      `SELECT * FROM attendances
       WHERE organization_id = $1 AND employee_id = $2 AND status = 'CHECKED_IN'
       ORDER BY check_in_at DESC LIMIT 1`,
      [data.organizationId, data.employeeId]
    );
    const open = openRes.rows[0];
    if (!open) {
      throw new Error('No active check-in record found for this employee');
    }
    const pingRes = await this.pool.query(
      `SELECT * FROM location_pings
       WHERE organization_id = $1 AND employee_id = $2 AND recorded_at >= $3
       ORDER BY recorded_at ASC`,
      [data.organizationId, data.employeeId, open.check_in_at]
    );
    const distanceKm = computeDistanceKm(pingRes.rows.map(mapPing));
    const durationMinutes = Math.max(0, Math.round((Date.now() - new Date(open.check_in_at).getTime()) / 60000));
    const upd = await this.pool.query(
      `UPDATE attendances
       SET status = 'CHECKED_OUT',
           check_out_at = NOW(),
           check_out_lat = $1,
           check_out_lng = $2,
           check_out_address = $3,
           check_out_battery = $4,
           check_out_note = $5,
           total_duration_minutes = $6,
           total_distance_km = $7,
           is_mock_detected = is_mock_detected OR $8,
           updated_at = NOW()
       WHERE id = $9
       RETURNING *`,
      [
        data.latitude,
        data.longitude,
        data.address ?? null,
        data.batteryLevel ?? null,
        data.remarks ?? null,
        durationMinutes,
        distanceKm,
        Boolean(data.isMock),
        open.id
      ]
    );
    return mapAttendance(upd.rows[0]);
  }

  async getAttendanceHistory(
    orgId: string,
    filters?: { employeeId?: string; startDate?: string; endDate?: string }
  ): Promise<AttendanceRecord[]> {
    const where: string[] = ['a.organization_id = $1'];
    const params: any[] = [orgId];
    if (filters?.employeeId) { params.push(filters.employeeId); where.push(`a.employee_id = $${params.length}`); }
    if (filters?.startDate) { params.push(filters.startDate); where.push(`a.check_in_at >= $${params.length}`); }
    if (filters?.endDate) { params.push(filters.endDate); where.push(`a.check_in_at <= $${params.length}`); }
    const res = await this.pool.query(
      `SELECT a.*, p.full_name AS employee_name
       FROM attendances a
       LEFT JOIN organization_memberships m ON m.id = a.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE ${where.join(' AND ')}
       ORDER BY a.check_in_at DESC`,
      params
    );
    return res.rows.map(mapAttendance);
  }

  async recordLocationPings(
    orgId: string,
    employeeId: string,
    pings: Array<{
      latitude: number;
      longitude: number;
      accuracy?: number;
      speed?: number;
      heading?: number;
      altitude?: number;
      batteryLevel?: number;
      isCharging?: boolean;
      isMockLocation?: boolean;
      activityType?: 'STILL' | 'WALKING' | 'IN_VEHICLE' | 'UNKNOWN';
      timestamp?: string;
      address?: string;
    }>
  ): Promise<{ inserted: number }> {
    let inserted = 0;
    for (const p of pings) {
      await this.pool.query(
        `INSERT INTO location_pings (
           organization_id, employee_id, latitude, longitude, accuracy_meters,
           altitude_meters, speed_kmh, heading, battery_level, is_charging,
           is_mock_location, activity_type, address, recorded_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          orgId,
          employeeId,
          p.latitude,
          p.longitude,
          p.accuracy ?? null,
          p.altitude ?? null,
          p.speed ?? null,
          p.heading ?? null,
          p.batteryLevel ?? null,
          p.isCharging ?? null,
          Boolean(p.isMockLocation),
          p.activityType ?? null,
          p.address ?? null,
          p.timestamp || new Date().toISOString()
        ]
      );
      inserted += 1;
    }
    return { inserted };
  }

  async recordClientVisit(data: {
    organizationId: string;
    employeeId: string;
    clientName: string;
    phoneNumber?: string;
    companyName?: string;
    visitTime?: string;
    latitude: number;
    longitude: number;
    address?: string;
    outcome: ClientVisitOutcome;
    notes?: string;
    photoUrl?: string;
    photoStoragePath?: string;
    durationMinutes?: number;
  }): Promise<ClientVisit> {
    const res = await this.pool.query(
      `INSERT INTO client_visits (
         organization_id, employee_id, client_name, client_phone, company,
         address, latitude, longitude, outcome, notes, photo_url, photo_storage_path, checked_in_at, duration_minutes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        data.organizationId,
        data.employeeId,
        data.clientName,
        data.phoneNumber ?? null,
        data.companyName ?? null,
        data.address ?? null,
        data.latitude,
        data.longitude,
        data.outcome,
        data.notes ?? null,
        data.photoUrl ?? null,
        data.photoStoragePath ?? null,
        data.visitTime || new Date().toISOString(),
        data.durationMinutes ?? null
      ]
    );
    return mapVisit(res.rows[0]);
  }

  async getClientVisits(orgId: string, filters?: { employeeId?: string; date?: string }): Promise<ClientVisit[]> {
    const where: string[] = ['v.organization_id = $1'];
    const params: any[] = [orgId];
    if (filters?.employeeId) { params.push(filters.employeeId); where.push(`v.employee_id = $${params.length}`); }
    if (filters?.date) { params.push(filters.date); where.push(`TO_CHAR(v.checked_in_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $${params.length}`); }
    const res = await this.pool.query(
      `SELECT v.*, p.full_name AS employee_name
       FROM client_visits v
       LEFT JOIN organization_memberships m ON m.id = v.employee_id
       LEFT JOIN profiles p ON p.id = m.user_id
       WHERE ${where.join(' AND ')}
       ORDER BY v.checked_in_at DESC`,
      params
    );
    return res.rows.map(mapVisit);
  }

  async getLiveAgentLocations(orgId: string): Promise<LiveAgentLocation[]> {
    const today = new Date().toISOString().slice(0, 10);
    const [members, attRes, pingRes, visitRes] = await Promise.all([
      this.getOrgMembers(orgId),
      this.pool.query(
        'SELECT * FROM attendances WHERE organization_id = $1 AND date_key = $2 ORDER BY check_in_at DESC',
        [orgId, today]
      ),
      this.pool.query(
        `SELECT * FROM location_pings
         WHERE organization_id = $1 AND TO_CHAR(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $2
         ORDER BY recorded_at ASC`,
        [orgId, today]
      ),
      this.pool.query(
        `SELECT employee_id, COUNT(*)::int AS cnt FROM client_visits
         WHERE organization_id = $1 AND TO_CHAR(checked_in_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $2
         GROUP BY employee_id`,
        [orgId, today]
      )
    ]);

    const pingsByEmp = new Map<string, LocationPing[]>();
    for (const r of pingRes.rows) {
      const p = mapPing(r);
      const list = pingsByEmp.get(p.employeeId) || [];
      list.push(p);
      pingsByEmp.set(p.employeeId, list);
    }
    const visitCounts = new Map(visitRes.rows.map(r => [r.employee_id, Number(r.cnt)]));
    const latestAtt = new Map<string, AttendanceRecord>();
    for (const r of attRes.rows) {
      if (!latestAtt.has(r.employee_id)) latestAtt.set(r.employee_id, mapAttendance(r));
    }

    return members.map(m => {
      const att = latestAtt.get(m.id);
      const empPings = pingsByEmp.get(m.id) || [];
      const lastPing = empPings.length > 0 ? empPings[empPings.length - 1] : undefined;
      const isFresh = lastPing ? Date.now() - new Date(lastPing.timestamp).getTime() <= ONLINE_STALE_MS : false;
      return {
        employeeId: m.id,
        employeeName: m.user?.fullName || 'Agent',
        employeeCode: m.employeeCode,
        avatarUrl: m.user?.avatarUrl,
        teamName: m.team?.name,
        attendanceStatus: att?.status || 'CHECKED_OUT',
        checkInTime: att?.checkInTime,
        lastPing,
        todayDistanceKm: computeDistanceKm(empPings),
        todayVisitsCount: visitCounts.get(m.id) || 0,
        isOnline: att?.status === 'CHECKED_IN' && isFresh,
        currentSpeedKmH: lastPing?.speed ?? 0,
        batteryLevel: lastPing?.batteryLevel
      };
    });
  }

  async getFieldTrackingSummary(orgId: string): Promise<FieldTrackingSummary> {
    const agents = await this.getLiveAgentLocations(orgId);
    return {
      totalFieldAgents: agents.length,
      activeOnDuty: agents.filter(a => a.attendanceStatus === 'CHECKED_IN').length,
      totalDistanceTraveledKm: Math.round(agents.reduce((s, a) => s + a.todayDistanceKm, 0) * 100) / 100,
      totalClientVisits: agents.reduce((s, a) => s + a.todayVisitsCount, 0),
      agents
    };
  }

  async getAgentRoute(
    orgId: string,
    employeeId: string,
    dateStr?: string
  ): Promise<{
    employeeId: string;
    employeeName: string;
    date: string;
    totalDistanceKm: number;
    pings: LocationPing[];
    visits: ClientVisit[];
    attendance?: AttendanceRecord;
  }> {
    const targetDate = dateStr || new Date().toISOString().slice(0, 10);
    const [memRes, pingRes, visits, attRes] = await Promise.all([
      this.pool.query(
        `SELECT p.full_name FROM organization_memberships m
         JOIN profiles p ON p.id = m.user_id
         WHERE m.organization_id = $1 AND m.id = $2 LIMIT 1`,
        [orgId, employeeId]
      ),
      this.pool.query(
        `SELECT * FROM location_pings
         WHERE organization_id = $1 AND employee_id = $2
           AND TO_CHAR(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $3
         ORDER BY recorded_at ASC`,
        [orgId, employeeId, targetDate]
      ),
      this.getClientVisits(orgId, { employeeId, date: targetDate }),
      this.pool.query(
        `SELECT * FROM attendances
         WHERE organization_id = $1 AND employee_id = $2 AND date_key = $3
         ORDER BY check_in_at DESC LIMIT 1`,
        [orgId, employeeId, targetDate]
      )
    ]);

    if (!memRes.rows[0]) {
      throw new Error('Employee not found in this organization');
    }
    const pings = pingRes.rows.map(mapPing);
    return {
      employeeId,
      employeeName: memRes.rows[0].full_name,
      date: targetDate,
      totalDistanceKm: computeDistanceKm(pings),
      pings,
      visits,
      attendance: attRes.rows[0] ? mapAttendance(attRes.rows[0]) : undefined
    };
  }
}
