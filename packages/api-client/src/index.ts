import {
  UserRole,
  UserProfile,
  Organization,
  OrganizationMembership,
  Team,
  Device,
  CallEvent,
  Lead,
  LeadNote,
  FollowUpTask,
  AuditLog,
  AnalyticsOverview,
  DailyCallTrend,
  EmployeePerformance,
  DeviceSyncHealth,
  PaginatedResult,
  DeviceEnrollmentRequest,
  DeviceEnrollmentResponse,
  IngestBatchRequest,
  IngestBatchResponse,
  AdvancedAnalyticsResponse,
  TimeGroupedReportItem,
  UnattendedCallItem,
  DesktopDevice,
  ProductivityOverviewResponse,
  EmployeeProductivitySummary,
  CreateEmployeeRequest,
  EmployeeCredentials,
  CallAiAnalysis,
  CallingCampaign,
  CampaignLead,
  WhatsAppTemplate,
  WebhookConfig,
  EvolutionInstanceConfig,
  SendEvolutionMessageRequest,
  EvolutionMessageResponse,
  AttendanceRecord,
  LocationPing,
  ClientVisit,
  LiveAgentLocation,
  FieldTrackingSummary,
  CheckInRequest,
  CheckOutRequest,
  IngestLocationPingsRequest,
  CreateClientVisitRequest,
  OrgAuthorization,
  OrgJoinRequest,
  AuthCapabilities,
  AuthLoginResponse,
  OtpChannel
} from '@teletrack/shared-types';

export interface ApiClientOptions {
  baseUrl: string;
  getToken?: () => string | null | Promise<string | null>;
  getOrganizationId?: () => string | null | Promise<string | null>;
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export class TeleTrackApiClient {
  private baseUrl: string;
  private getToken?: () => string | null | Promise<string | null>;
  private getOrganizationId?: () => string | null | Promise<string | null>;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.getToken = options.getToken;
    this.getOrganizationId = options.getOrganizationId;
  }

  private buildQuery(params?: Record<string, any>): string {
    if (!params) return '';
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        sp.append(k, String(v));
      }
    }
    const qs = sp.toString();
    return qs ? `?${qs}` : '';
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const headers = new Headers(options.headers || {});
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    if (this.getToken) {
      const token = await this.getToken();
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    if (this.getOrganizationId) {
      const orgId = await this.getOrganizationId();
      if (orgId && !headers.has('x-organization-id')) {
        headers.set('x-organization-id', orgId);
      }
    }

    const url = `${this.baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    const response = await fetch(url, {
      ...options,
      headers
    });

    if (!response.ok) {
      let errorBody: any;
      try {
        errorBody = await response.json();
      } catch {
        errorBody = { message: response.statusText };
      }
      throw new ApiError(errorBody.message || errorBody.error || `Request failed with status ${response.status}`, response.status);
    }

    if (response.status === 204) {
      return undefined as unknown as T;
    }

    return response.json();
  }

  // Auth & Org
  async getAuthConfig(): Promise<AuthCapabilities> {
    return this.request('/api/v1/auth/config');
  }

  async checkOrgEmail(email: string): Promise<{
    authorized: boolean;
    alreadyRegistered?: boolean;
    organizationName?: string;
    maskedPhone?: string;
    otpRequired: boolean;
    defaultChannel?: 'whatsapp' | 'sms';
    expiresAt?: string;
    message?: string;
  }> {
    return this.request('/api/v1/auth/check-org-email', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
  }

  async sendSignupOtp(
    email: string,
    phone?: string,
    channel?: 'whatsapp' | 'sms'
  ): Promise<{
    challengeId: string;
    channel: 'whatsapp' | 'sms';
    maskedPhone: string;
    expiresInSeconds: number;
  }> {
    return this.request('/api/v1/auth/signup/send-otp', {
      method: 'POST',
      body: JSON.stringify({ email, ...(phone ? { phone } : {}), ...(channel ? { channel } : {}) })
    });
  }

  async sendWhatsAppLoginOtp(
    phone: string,
    orgCode?: string,
    channel: 'whatsapp' | 'sms' = 'whatsapp'
  ): Promise<AuthLoginResponse> {
    return this.request('/api/v1/auth/whatsapp/send-otp', {
      method: 'POST',
      body: JSON.stringify({
        phone,
        channel,
        ...(orgCode && orgCode.trim() ? { orgCode: orgCode.trim() } : {})
      })
    });
  }

  async submitWhatsAppOrg(data: {
    onboardingToken: string;
    orgCode: string;
    fullName?: string;
    email?: string;
  }): Promise<AuthLoginResponse> {
    return this.request('/api/v1/auth/whatsapp/submit-org', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async checkWhatsAppApproval(onboardingToken: string): Promise<AuthLoginResponse> {
    return this.request('/api/v1/auth/whatsapp/check-approval', {
      method: 'POST',
      body: JSON.stringify({ onboardingToken })
    });
  }

  async sendEmailLoginOtp(email: string, orgCode?: string): Promise<AuthLoginResponse> {
    return this.request('/api/v1/auth/email/send-otp', {
      method: 'POST',
      body: JSON.stringify({
        email,
        ...(orgCode && orgCode.trim() ? { orgCode: orgCode.trim() } : {})
      })
    });
  }

  async verifyLoginOtp(challengeToken: string, code: string): Promise<AuthLoginResponse> {
    return this.request('/api/v1/auth/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ challengeToken, code })
    });
  }

  async resendLoginOtp(
    challengeToken: string,
    channel?: OtpChannel
  ): Promise<{
    challengeToken: string;
    channel: OtpChannel;
    maskedPhone?: string;
    maskedDestination?: string;
    expiresInSeconds: number;
  }> {
    return this.request('/api/v1/auth/resend-otp', {
      method: 'POST',
      body: JSON.stringify({ challengeToken, ...(channel ? { channel } : {}) })
    });
  }

  async getMe(): Promise<{ user: UserProfile; memberships: OrganizationMembership[] }> {
    return this.request('/api/v1/auth/me');
  }

  async getOrganizations(): Promise<Organization[]> {
    return this.request('/api/v1/organizations');
  }

  async createOrganization(data: { name: string; slug?: string }): Promise<Organization> {
    return this.request('/api/v1/organizations', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async getOrganizationMembers(orgId: string): Promise<OrganizationMembership[]> {
    return this.request(`/api/v1/organizations/${orgId}/members`);
  }

  // Employees & Teams
  async getEmployees(): Promise<OrganizationMembership[]> {
    return this.request('/api/v1/employees');
  }

  async getOrgJoinRequests(): Promise<OrgJoinRequest[]> {
    return this.request('/api/v1/employees/join-requests');
  }

  async approveOrgJoinRequest(
    requestId: string,
    data: { role: UserRole; teamId?: string; employeeCode?: string }
  ): Promise<{ success: boolean; request: OrgJoinRequest; membership: OrganizationMembership }> {
    return this.request(`/api/v1/employees/join-requests/${requestId}/approve`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async rejectOrgJoinRequest(
    requestId: string,
    reason?: string
  ): Promise<{ success: boolean; request: OrgJoinRequest }> {
    return this.request(`/api/v1/employees/join-requests/${requestId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ ...(reason ? { reason } : {}) })
    });
  }

  async inviteEmployee(data: CreateEmployeeRequest): Promise<OrganizationMembership & { credentials?: EmployeeCredentials }> {
    return this.request('/api/v1/employees/invitations', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async updateEmployee(
    membershipId: string,
    data: {
      role?: UserRole;
      teamId?: string | null;
      employeeCode?: string;
      phone?: string;
      mfaEnabled?: boolean;
      password?: string;
      isActive?: boolean;
    }
  ): Promise<OrganizationMembership> {
    return this.request(`/api/v1/employees/${membershipId}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  }

  async resetEmployeePassword(membershipId: string, password?: string): Promise<{ success: boolean; password: string; credentials: EmployeeCredentials }> {
    return this.request(`/api/v1/employees/${membershipId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password })
    });
  }

  async getTeams(): Promise<Team[]> {
    return this.request('/api/v1/teams');
  }

  async createTeam(data: { name: string; description?: string }): Promise<Team> {
    return this.request('/api/v1/teams', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  // Devices
  async getDevices(): Promise<Device[]> {
    return this.request('/api/v1/devices');
  }

  async generateEnrollmentToken(employeeId: string): Promise<{ token: string; qrData: string; expiresAt: string }> {
    return this.request('/api/v1/devices/enrollment-token', {
      method: 'POST',
      body: JSON.stringify({ employeeId })
    });
  }

  async enrollDevice(data: DeviceEnrollmentRequest): Promise<DeviceEnrollmentResponse> {
    return this.request('/api/v1/devices/enroll', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async revokeDevice(deviceId: string): Promise<{ success: boolean }> {
    return this.request(`/api/v1/devices/${deviceId}/revoke`, {
      method: 'POST'
    });
  }

  // Call Events
  async getCallEvents(params?: Record<string, any>): Promise<PaginatedResult<CallEvent>> {
    return this.request(`/api/v1/call-events${this.buildQuery(params)}`);
  }

  async ingestBatch(data: IngestBatchRequest, deviceApiKey: string): Promise<IngestBatchResponse> {
    return this.request('/api/v1/call-events/batch', {
      method: 'POST',
      headers: {
        'x-device-api-key': deviceApiKey
      },
      body: JSON.stringify(data)
    });
  }

  async getCallAiAnalysis(callId: string): Promise<CallAiAnalysis> {
    return this.request(`/api/v1/call-recordings/${callId}/analysis`);
  }

  async reanalyzeCall(callId: string): Promise<{ success: boolean; aiAnalysis: CallAiAnalysis }> {
    return this.request(`/api/v1/call-recordings/${callId}/reanalyze`, {
      method: 'POST'
    });
  }

  getCallAudioUrl(callId: string): string {
    return `${this.baseUrl}/api/v1/call-recordings/${callId}/audio`;
  }

  async getSignedAudioUrl(callId: string): Promise<{ success: boolean; audioUrl: string; expiresInSeconds: number }> {
    return this.request(`/api/v1/call-recordings/${callId}/audio-url`);
  }

  async clearDemoCalls(): Promise<{ message: string; deletedCount: number }> {
    return this.request('/api/v1/call-events/clear-demo', {
      method: 'POST'
    });
  }

  async exportCallEventsCsv(params?: Record<string, any>): Promise<string> {
    const query = this.buildQuery(params);
    const token = this.getToken ? await this.getToken() : null;
    const orgId = this.getOrganizationId ? await this.getOrganizationId() : null;
    const url = `${this.baseUrl}/api/v1/call-events/export/csv${query}`;

    const res = await fetch(url, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(orgId ? { 'x-organization-id': orgId } : {})
      }
    });
    if (!res.ok) throw new ApiError('Failed to export CSV', res.status);
    return res.text();
  }

  // Analytics
  async getAnalyticsOverview(params?: { startDate?: string; endDate?: string }): Promise<AnalyticsOverview> {
    return this.request(`/api/v1/analytics/overview${this.buildQuery(params)}`);
  }

  async getDailyTrends(params?: { startDate?: string; endDate?: string }): Promise<DailyCallTrend[]> {
    return this.request(`/api/v1/analytics/calls${this.buildQuery(params)}`);
  }

  async getEmployeePerformance(params?: { startDate?: string; endDate?: string }): Promise<EmployeePerformance[]> {
    return this.request(`/api/v1/analytics/employees${this.buildQuery(params)}`);
  }

  async getSyncHealth(): Promise<DeviceSyncHealth[]> {
    return this.request('/api/v1/analytics/sync-health');
  }

  async getAdvancedAnalytics(params?: { startDate?: string; endDate?: string; employeeId?: string; teamId?: string }): Promise<AdvancedAnalyticsResponse> {
    const cleanParams: Record<string, string> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v) cleanParams[k] = v;
      }
    }
    const query = new URLSearchParams(cleanParams).toString();
    return this.request(`/api/v1/analytics/reports${query ? `?${query}` : ''}`);
  }

  // Leads
  async getLeads(params?: Record<string, any>): Promise<PaginatedResult<Lead>> {
    return this.request(`/api/v1/leads${this.buildQuery(params)}`);
  }

  async createLead(data: Partial<Lead>): Promise<Lead> {
    return this.request('/api/v1/leads', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async updateLead(leadId: string, data: Partial<Lead>): Promise<Lead> {
    return this.request(`/api/v1/leads/${leadId}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  }

  async getLeadNotes(leadId: string): Promise<LeadNote[]> {
    return this.request(`/api/v1/leads/${leadId}/notes`);
  }

  async addLeadNote(leadId: string, note: string): Promise<LeadNote> {
    return this.request(`/api/v1/leads/${leadId}/notes`, {
      method: 'POST',
      body: JSON.stringify({ note })
    });
  }

  async getFollowUps(employeeId?: string): Promise<FollowUpTask[]> {
    return this.request(`/api/v1/follow-ups${this.buildQuery({ employeeId })}`);
  }

  async createFollowUp(data: {
    leadId: string;
    assignedEmployeeId?: string;
    title: string;
    notes?: string;
    scheduledAt: string;
  }): Promise<FollowUpTask> {
    return this.request('/api/v1/follow-ups', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async updateFollowUp(
    taskId: string,
    data: { title?: string; notes?: string; scheduledAt?: string; isCompleted?: boolean }
  ): Promise<FollowUpTask> {
    return this.request(`/api/v1/follow-ups/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  }

  async deleteFollowUp(taskId: string): Promise<{ success: boolean }> {
    return this.request(`/api/v1/follow-ups/${taskId}`, { method: 'DELETE' });
  }

  async importLeadsCsv(formData: FormData): Promise<{ inserted: number; errors: number }> {
    return this.request('/api/v1/leads/import', {
      method: 'POST',
      body: formData
    });
  }

  // Settings & Admin
  async updateOrganizationSettings(orgId: string, data: Partial<Organization>): Promise<Organization> {
    return this.request(`/api/v1/organizations/${orgId}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  }

  async getAuditLogs(params?: Record<string, any>): Promise<PaginatedResult<AuditLog>> {
    return this.request(`/api/v1/audit-logs${this.buildQuery(params)}`);
  }

  async revokeDesktopDevice(deviceId: string): Promise<{ success: boolean }> {
    return this.request(`/api/v1/desktop/devices/${deviceId}/revoke`, {
      method: 'POST'
    });
  }

  async getAdminOrganizations(): Promise<any[]> {
    return this.request('/api/v1/admin/organizations');
  }

  async getAdminUsage(): Promise<any> {
    return this.request('/api/v1/admin/usage');
  }

  async getAdminOrgAuthorizations(): Promise<OrgAuthorization[]> {
    return this.request('/api/v1/admin/org-authorizations');
  }

  async createAdminOrgAuthorization(data: {
    adminEmail: string;
    organizationName?: string;
    phone?: string;
    maxDevices?: number;
    expiresInDays?: number;
  }): Promise<OrgAuthorization> {
    return this.request('/api/v1/admin/org-authorizations', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async revokeAdminOrgAuthorization(authId: string): Promise<{ success: boolean; message: string }> {
    return this.request(`/api/v1/admin/org-authorizations/${authId}/revoke`, {
      method: 'POST'
    });
  }

  // Desktop & Productivity
  async getDesktopDevices(): Promise<DesktopDevice[]> {
    return this.request('/api/v1/desktop/devices');
  }

  async getProductivityOverview(params?: { startDate?: string; endDate?: string; teamId?: string }): Promise<ProductivityOverviewResponse> {
    const cleanParams: Record<string, string> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v) cleanParams[k] = v;
      }
    }
    const query = new URLSearchParams(cleanParams).toString();
    return this.request(`/api/v1/productivity/overview${query ? `?${query}` : ''}`);
  }

  async getEmployeeProductivity(employeeId: string, params?: { startDate?: string; endDate?: string }): Promise<EmployeeProductivitySummary> {
    const cleanParams: Record<string, string> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v) cleanParams[k] = v;
      }
    }
    const query = new URLSearchParams(cleanParams).toString();
    return this.request(`/api/v1/productivity/employee/${employeeId}${query ? `?${query}` : ''}`);
  }

  // Campaigns & Power Dialer
  async getCampaigns(): Promise<{ success: boolean; count: number; data: CallingCampaign[] }> {
    return this.request('/api/v1/campaigns');
  }

  async getCampaignById(id: string): Promise<{ success: boolean; data: CallingCampaign }> {
    return this.request(`/api/v1/campaigns/${id}`);
  }

  async createCampaign(data: {
    name: string;
    description?: string;
    assignedEmployeeIds?: string[];
    leads: Array<{ name: string; phoneNumber: string; company?: string }>;
  }): Promise<{ success: boolean; data: CallingCampaign }> {
    return this.request('/api/v1/campaigns', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async updateCampaign(id: string, data: Partial<CallingCampaign>): Promise<{ success: boolean; data: CallingCampaign }> {
    return this.request(`/api/v1/campaigns/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  }

  async updateCampaignLead(
    campaignId: string,
    leadId: string,
    data: Partial<CampaignLead>
  ): Promise<{ success: boolean; data: CampaignLead; campaignStats: any }> {
    return this.request(`/api/v1/campaigns/${campaignId}/leads/${leadId}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  }

  async dialCampaignLead(
    campaignId: string,
    leadId: string
  ): Promise<{ success: boolean; dialedLead: CampaignLead; nextLead: CampaignLead | null; campaignProgress: any }> {
    return this.request(`/api/v1/campaigns/${campaignId}/leads/${leadId}/dial`, {
      method: 'POST'
    });
  }

  // WhatsApp
  async getWhatsAppTemplates(): Promise<{ success: boolean; count: number; data: WhatsAppTemplate[] }> {
    return this.request('/api/v1/whatsapp/templates');
  }

  async generateWhatsAppLink(data: {
    phoneNumber: string;
    templateId?: string;
    customMessage?: string;
    variables?: Record<string, string>;
  }): Promise<{ success: boolean; phoneNumber: string; messageText: string; whatsappUrl: string }> {
    return this.request('/api/v1/whatsapp/generate-link', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  // Webhooks
  async getWebhooks(): Promise<{ success: boolean; count: number; data: WebhookConfig[] }> {
    return this.request('/api/v1/webhooks');
  }

  async createWebhook(data: {
    url: string;
    events?: string[];
    secret?: string;
  }): Promise<{ success: boolean; data: WebhookConfig }> {
    return this.request('/api/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async deleteWebhook(id: string): Promise<{ success: boolean; message: string }> {
    return this.request(`/api/v1/webhooks/${id}`, {
      method: 'DELETE'
    });
  }

  async testWebhook(data: { url: string; eventType?: string }): Promise<any> {
    return this.request('/api/v1/webhooks/test', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  // Evolution API WhatsApp Integration
  async getEvolutionStatus(instanceName?: string): Promise<{ success: boolean; data: EvolutionInstanceConfig }> {
    const query = instanceName ? `?instanceName=${encodeURIComponent(instanceName)}` : '';
    return this.request(`/api/v1/whatsapp/evolution/status${query}`);
  }

  async connectEvolution(instanceName?: string): Promise<{ success: boolean; data: EvolutionInstanceConfig }> {
    return this.request('/api/v1/whatsapp/evolution/connect', {
      method: 'POST',
      body: JSON.stringify({ instanceName })
    });
  }

  async disconnectEvolution(instanceName?: string): Promise<{ success: boolean; message: string }> {
    return this.request('/api/v1/whatsapp/evolution/disconnect', {
      method: 'POST',
      body: JSON.stringify({ instanceName })
    });
  }

  async updateEvolutionConfig(config: { apiUrl?: string; apiKey?: string; instanceName?: string }): Promise<{ success: boolean; data: EvolutionInstanceConfig }> {
    return this.request('/api/v1/whatsapp/evolution/config', {
      method: 'POST',
      body: JSON.stringify(config)
    });
  }

  async sendEvolutionMessage(data: SendEvolutionMessageRequest & { instanceName?: string }): Promise<{ success: boolean; data: EvolutionMessageResponse }> {
    return this.request('/api/v1/whatsapp/evolution/send', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  // Field Tracking, Attendance & TrackHR
  async getLiveTracking(): Promise<{ success: boolean; data: { summary: FieldTrackingSummary; agents: LiveAgentLocation[] } }> {
    return this.request('/api/v1/tracking/live');
  }

  async getTrackingSummary(): Promise<{ success: boolean; data: FieldTrackingSummary }> {
    return this.request('/api/v1/tracking/summary');
  }

  async checkInAttendance(data: CheckInRequest): Promise<{ success: boolean; message: string; data: AttendanceRecord }> {
    return this.request('/api/v1/tracking/attendance/check-in', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async checkOutAttendance(data: CheckOutRequest): Promise<{ success: boolean; message: string; data: AttendanceRecord }> {
    return this.request('/api/v1/tracking/attendance/check-out', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async getAttendanceHistory(filters?: { employeeId?: string; startDate?: string; endDate?: string }): Promise<{ success: boolean; data: AttendanceRecord[] }> {
    const params = new URLSearchParams();
    if (filters?.employeeId) params.append('employeeId', filters.employeeId);
    if (filters?.startDate) params.append('startDate', filters.startDate);
    if (filters?.endDate) params.append('endDate', filters.endDate);
    const query = params.toString() ? `?${params.toString()}` : '';
    return this.request(`/api/v1/tracking/attendance/history${query}`);
  }

  async sendLocationPing(data: any): Promise<{ success: boolean; data: any }> {
    return this.request('/api/v1/tracking/location/ping', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async sendLocationPings(pings: IngestLocationPingsRequest): Promise<{ success: boolean; data: { inserted: number } }> {
    return this.request('/api/v1/tracking/location/pings', {
      method: 'POST',
      body: JSON.stringify(pings)
    });
  }

  async getAgentRoute(employeeId: string, date?: string): Promise<{ success: boolean; data: { employeeId: string; employeeName: string; date: string; totalDistanceKm: number; pings: LocationPing[]; visits: ClientVisit[]; attendance?: AttendanceRecord } }> {
    const query = date ? `?date=${encodeURIComponent(date)}` : '';
    return this.request(`/api/v1/tracking/route/${employeeId}${query}`);
  }

  async logClientVisit(data: CreateClientVisitRequest): Promise<{ success: boolean; message: string; data: ClientVisit }> {
    return this.request('/api/v1/tracking/visits', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async uploadVisitPhoto(formData: FormData): Promise<{
    success: boolean;
    storage: 'supabase' | 'local';
    photoStoragePath: string;
    photoUrl?: string;
  }> {
    return this.request('/api/v1/tracking/visits/upload-photo', {
      method: 'POST',
      body: formData
    });
  }

  async getClientVisits(filters?: { employeeId?: string; date?: string }): Promise<{ success: boolean; data: ClientVisit[] }> {
    const params = new URLSearchParams();
    if (filters?.employeeId) params.append('employeeId', filters.employeeId);
    if (filters?.date) params.append('date', filters.date);
    const query = params.toString() ? `?${params.toString()}` : '';
    return this.request(`/api/v1/tracking/visits${query}`);
  }
}

export * from '@teletrack/shared-types';
