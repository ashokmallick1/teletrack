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
  SubscriptionPlan,
  OrganizationSubscription,
  UserRole,
  CallDirection,
  CallOutcome,
  DataSource,
  DeviceStatus,
  SyncStatus,
  LeadStatus,
  AnalyticsOverview,
  DailyCallTrend,
  EmployeePerformance,
  DeviceSyncHealth,
  PaginatedResult,
  AdvancedAnalyticsResponse,
  UnattendedCallItem,
  TimeGroupedReportItem,
  DesktopDevice,
  DesktopActivitySlot,
  DesktopClockEvent,
  IngestDesktopActivityDto,
  WorkStatus,
  ProductivityOverviewResponse,
  EmployeeProductivitySummary,
  CallAiAnalysis,
  CallingCampaign,
  CampaignLead,
  CampaignStatus,
  CampaignLeadStatus,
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

export interface OtpChallengeRecord {
  id: string;
  purpose: 'ORG_SIGNUP' | 'LOGIN_2FA' | 'LOGIN_OTP' | 'PHONE_VERIFY';
  userId?: string;
  email: string;
  phone: string;
  organizationId?: string;
  provider: string;
  channel: 'whatsapp' | 'sms' | 'email';
  codeHash?: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: string;
  consumedAt?: string;
  createdAt: string;
}

export interface IDatabase {
  // Profiles & Auth
  findProfileByEmail(email: string): Promise<(UserProfile & { passwordHash?: string }) | null>;
  findProfileByIdentifier(identifier: string): Promise<(UserProfile & { passwordHash?: string }) | null>;
  findProfileByPhone(phone: string): Promise<(UserProfile & { passwordHash?: string }) | null>;
  findProfileById(id: string): Promise<UserProfile | null>;
  findProfileBySupabaseUserId(supabaseUserId: string): Promise<UserProfile | null>;
  createProfile(
    profile: Partial<UserProfile> & { email: string; fullName: string; passwordHash: string; username?: string }
  ): Promise<UserProfile>;
  updateProfile(
    userId: string,
    data: { phone?: string; phoneVerified?: boolean; mfaEnabled?: boolean; supabaseUserId?: string; fullName?: string }
  ): Promise<UserProfile | null>;
  updateProfilePassword(userId: string, passwordHash: string): Promise<boolean>;

  // Org Admin Pre-Approval Allowlist & OTP Challenges
  listOrgAuthorizations(): Promise<OrgAuthorization[]>;
  findPendingOrgAuthorization(email: string): Promise<OrgAuthorization | null>;
  createOrgAuthorization(data: {
    adminEmail: string;
    organizationName?: string;
    phone?: string;
    maxDevices?: number;
    authorizedBy: string;
    expiresAt: Date;
  }): Promise<OrgAuthorization>;
  markOrgAuthorizationUsed(authId: string, organizationId: string, orgCode: string): Promise<void>;
  revokeOrgAuthorization(authId: string): Promise<boolean>;

  createOtpChallenge(data: {
    purpose: 'ORG_SIGNUP' | 'LOGIN_2FA' | 'LOGIN_OTP' | 'PHONE_VERIFY';
    userId?: string;
    email: string;
    phone: string;
    organizationId?: string;
    provider: string;
    channel?: 'whatsapp' | 'sms' | 'email';
    codeHash?: string;
    expiresAt: Date;
  }): Promise<OtpChallengeRecord>;
  getOtpChallengeById(challengeId: string): Promise<OtpChallengeRecord | null>;
  incrementOtpChallengeAttempts(challengeId: string): Promise<number>;
  markOtpChallengeConsumed(challengeId: string): Promise<void>;
  updateOtpChallengeCodeHash(
    challengeId: string,
    codeHash: string | undefined,
    expiresAt: Date,
    provider?: string,
    channel?: 'whatsapp' | 'sms' | 'email'
  ): Promise<void>;

  // Organizations & Memberships
  getUserMemberships(userId: string): Promise<OrganizationMembership[]>;
  findOwnedOrganizationByUserId(userId: string): Promise<Organization | null>;
  findOrganizationByAdminEmail(email: string): Promise<Organization | null>;
  getOrganizationById(orgId: string): Promise<Organization | null>;
  getOrganizationBySlug(slug: string): Promise<Organization | null>;
  getOrganizationByCode(orgCode: string): Promise<Organization | null>;
  getOrganizationByCodeOrSlug(codeOrSlug: string): Promise<Organization | null>;
  createOrganization(data: {
    name: string;
    slug: string;
    orgCode?: string;
    adminEmail?: string;
    timezone?: string;
    maxDevices?: number;
    requireMfa?: boolean;
  }): Promise<Organization>;
  updateOrganization(orgId: string, data: Partial<Organization>): Promise<Organization>;
  getOrgMembers(orgId: string): Promise<OrganizationMembership[]>;
  getMembership(orgId: string, userId: string): Promise<OrganizationMembership | null>;
  createMembership(data: { organizationId: string; userId: string; role: UserRole; teamId?: string; employeeCode?: string }): Promise<OrganizationMembership>;
  updateMembership(orgId: string, membershipId: string, data: { role?: UserRole; teamId?: string | null; employeeCode?: string; isActive?: boolean }): Promise<OrganizationMembership | null>;
  
  // Org Join Requests (WhatsApp Auth -> Org ID -> Admin Approval)
  listOrgJoinRequests(orgId: string): Promise<OrgJoinRequest[]>;
  findOrgJoinRequestById(requestId: string): Promise<OrgJoinRequest | null>;
  findPendingJoinRequestByPhone(phone: string): Promise<OrgJoinRequest | null>;
  findLatestJoinRequestByPhone(phone: string): Promise<OrgJoinRequest | null>;
  createOrgJoinRequest(data: {
    organizationId: string;
    orgCode: string;
    userId?: string;
    phone: string;
    fullName: string;
    email?: string;
  }): Promise<OrgJoinRequest>;
  approveOrgJoinRequest(
    requestId: string,
    data: { userId: string; assignedRole: UserRole; reviewedBy: string }
  ): Promise<OrgJoinRequest | null>;
  rejectOrgJoinRequest(
    requestId: string,
    data: { reviewedBy: string; reason?: string }
  ): Promise<OrgJoinRequest | null>;

  // Teams
  getTeams(orgId: string): Promise<Team[]>;
  createTeam(data: { organizationId: string; name: string; description?: string }): Promise<Team>;

  // Devices & Sessions
  getDevices(orgId: string): Promise<Device[]>;
  getDeviceById(deviceId: string): Promise<Device | null>;
  getDeviceByIdentifier(orgId: string, deviceIdentifier: string): Promise<Device | null>;
  createEnrollmentToken(orgId: string, employeeId: string, tokenHash: string, expiresAt: Date): Promise<string>;
  verifyAndConsumeEnrollmentToken(tokenHash: string): Promise<{ organizationId: string; employeeId: string } | null>;
  registerDevice(data: {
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
  }): Promise<Device>;
  createDeviceSession(deviceId: string, apiKeyHash: string, expiresAt: Date): Promise<void>;
  findDeviceByApiKeyHash(apiKeyHash: string): Promise<Device | null>;
  updateDeviceSync(deviceId: string, permissionGranted?: boolean): Promise<void>;
  revokeDevice(deviceId: string): Promise<boolean>;

  // Call Events & Sync Batches
  createSyncBatch(batch: {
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
  }): Promise<SyncBatch>;
  
  ingestCallEvents(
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
  ): Promise<{ inserted: number; duplicates: number; errors: number }>;

  getCallEvents(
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
  ): Promise<PaginatedResult<CallEvent>>;
  
  getCallEventById(orgId: string, eventId: string): Promise<CallEvent | null>;
  updateCallEventRecording(orgId: string, callId: string, data: {
    recordingUrl: string;
    recordingStoragePath?: string;
    durationSeconds?: number;
    fileSize?: number;
    aiAnalysis?: CallAiAnalysis;
  }): Promise<CallEvent | null>;
  updateCallAiAnalysis(orgId: string, callId: string, analysis: CallAiAnalysis): Promise<CallEvent | null>;
  clearDemoCalls(orgId: string): Promise<number>;

  // Analytics
  getAnalyticsOverview(orgId: string, startDate?: Date, endDate?: Date): Promise<AnalyticsOverview>;
  getDailyTrends(orgId: string, startDate?: Date, endDate?: Date): Promise<DailyCallTrend[]>;
  getEmployeePerformance(orgId: string, startDate?: Date, endDate?: Date): Promise<EmployeePerformance[]>;
  getDeviceSyncHealth(orgId: string): Promise<DeviceSyncHealth[]>;
  getAdvancedAnalytics(
    orgId: string,
    options?: {
      startDate?: Date;
      endDate?: Date;
      employeeId?: string;
      teamId?: string;
    }
  ): Promise<AdvancedAnalyticsResponse>;

  // Leads
  getLeads(
    orgId: string,
    options: {
      page?: number;
      pageSize?: number;
      status?: LeadStatus;
      assignedEmployeeId?: string;
      search?: string;
    }
  ): Promise<PaginatedResult<Lead>>;
  getLeadById(orgId: string, leadId: string): Promise<Lead | null>;
  findLeadByPhone(orgId: string, phone: string): Promise<Lead | null>;
  createLead(data: Partial<Lead> & { organizationId: string; name: string; phoneNumber: string }): Promise<Lead>;
  updateLead(orgId: string, leadId: string, data: Partial<Lead>): Promise<Lead>;
  createLeadNote(orgId: string, leadId: string, authorId: string, note: string): Promise<LeadNote>;
  getLeadNotes(leadId: string, orgId?: string): Promise<LeadNote[]>;
  getFollowUps(orgId: string, employeeId?: string): Promise<FollowUpTask[]>;
  createFollowUp(data: {
    organizationId: string;
    leadId: string;
    assignedEmployeeId: string;
    title: string;
    notes?: string;
    scheduledAt: string;
  }): Promise<FollowUpTask>;
  updateFollowUp(
    orgId: string,
    taskId: string,
    data: { title?: string; notes?: string; scheduledAt?: string; isCompleted?: boolean }
  ): Promise<FollowUpTask | null>;
  deleteFollowUp(orgId: string, taskId: string): Promise<boolean>;

  // Audit Logs
  createAuditLog(log: {
    organizationId?: string;
    actorId: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    ipAddress?: string;
    details?: any;
  }): Promise<void>;
  getAuditLogs(orgId: string, page?: number, pageSize?: number): Promise<PaginatedResult<AuditLog>>;

  // Super Admin
  getAllOrganizations(): Promise<any[]>;
  getSystemUsage(): Promise<any>;

  // Desktop Tracking & Unified Productivity
  getDesktopDevices(orgId: string): Promise<DesktopDevice[]>;
  getDesktopDeviceById(deviceId: string): Promise<DesktopDevice | null>;
  registerDesktopDevice(data: {
    organizationId: string;
    employeeId: string;
    hostname: string;
    osName: string;
    osVersion: string;
    appVersion: string;
  }): Promise<DesktopDevice>;
  createDesktopDeviceSession(deviceId: string, apiKeyHash: string, expiresAt: Date): Promise<void>;
  findDesktopDeviceByApiKeyHash(apiKeyHash: string): Promise<DesktopDevice | null>;
  revokeDesktopDevice(deviceId: string): Promise<boolean>;
  updateDesktopDeviceStatus(deviceId: string, status: WorkStatus, currentApp?: string, currentWindowTitle?: string): Promise<void>;
  ingestDesktopActivity(
    orgId: string,
    deviceId: string,
    employeeId: string,
    slots: IngestDesktopActivityDto[]
  ): Promise<{ inserted: number }>;
  recordDesktopClockEvent(data: {
    organizationId: string;
    employeeId: string;
    deviceId?: string;
    type: 'CLOCK_IN' | 'CLOCK_OUT' | 'BREAK_START' | 'BREAK_END';
    note?: string;
  }): Promise<DesktopClockEvent>;
  getProductivityOverview(
    orgId: string,
    startDate?: Date,
    endDate?: Date,
    teamId?: string
  ): Promise<ProductivityOverviewResponse>;
  getEmployeeProductivity(
    orgId: string,
    employeeId: string,
    startDate?: Date,
    endDate?: Date
  ): Promise<EmployeeProductivitySummary | null>;

  // Calling Campaigns & Power Dialer
  getCallingCampaigns(orgId: string): Promise<CallingCampaign[]>;
  getCallingCampaignById(orgId: string, campaignId: string): Promise<CallingCampaign | null>;
  createCallingCampaign(
    orgId: string,
    data: {
      name: string;
      description?: string;
      assignedEmployeeIds?: string[];
      leads: Array<{ name: string; phoneNumber: string; company?: string }>;
    }
  ): Promise<CallingCampaign>;
  updateCallingCampaign(orgId: string, campaignId: string, data: Partial<CallingCampaign>): Promise<CallingCampaign | null>;
  updateCampaignLead(orgId: string, campaignId: string, leadId: string, data: Partial<CampaignLead>): Promise<CampaignLead | null>;

  // WhatsApp Templates
  getWhatsAppTemplates(): Promise<WhatsAppTemplate[]>;

  // Webhooks
  getWebhooks(orgId: string): Promise<WebhookConfig[]>;
  createWebhook(orgId: string, data: { url: string; events: string[]; secret?: string }): Promise<WebhookConfig>;
  deleteWebhook(orgId: string, webhookId: string): Promise<boolean>;

  // Field Tracking & TrackHR Attendance
  recordAttendanceCheckIn(data: {
    organizationId: string;
    employeeId: string;
    latitude: number;
    longitude: number;
    address?: string;
    batteryLevel?: number;
    isMock?: boolean;
    remarks?: string;
  }): Promise<AttendanceRecord>;
  recordAttendanceCheckOut(data: {
    organizationId: string;
    employeeId: string;
    latitude: number;
    longitude: number;
    address?: string;
    batteryLevel?: number;
    isMock?: boolean;
    remarks?: string;
  }): Promise<AttendanceRecord>;
  getAttendanceHistory(
    orgId: string,
    filters?: { employeeId?: string; startDate?: string; endDate?: string }
  ): Promise<AttendanceRecord[]>;
  recordLocationPings(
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
  ): Promise<{ inserted: number }>;
  recordClientVisit(data: {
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
  }): Promise<ClientVisit>;
  getClientVisits(
    orgId: string,
    filters?: { employeeId?: string; date?: string }
  ): Promise<ClientVisit[]>;
  getLiveAgentLocations(orgId: string): Promise<LiveAgentLocation[]>;
  getFieldTrackingSummary(orgId: string): Promise<FieldTrackingSummary>;
  getAgentRoute(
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
  }>;
}
