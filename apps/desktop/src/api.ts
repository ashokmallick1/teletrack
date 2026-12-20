import fs from 'fs';
import path from 'path';
import os from 'os';
import { app, safeStorage } from 'electron';
import { DesktopEnrollmentResponse, IngestDesktopActivityDto, WorkStatus } from '@teletrack/shared-types';

export interface DesktopConfig {
  apiUrl: string;
  deviceApiKey?: string;
  deviceId?: string;
  organizationId?: string;
  organizationName?: string;
  employeeId?: string;
  employeeName?: string;
}

interface StoredConfigFile extends Omit<DesktopConfig, 'deviceApiKey'> {
  deviceApiKeyEncrypted?: string;
  deviceApiKey?: string;
}

export interface ApiResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  unauthorized?: boolean;
  error?: string;
}

function detectOsName(): string {
  if (process.platform === 'win32') return 'Windows';
  if (process.platform === 'darwin') return 'macOS';
  if (process.platform === 'linux') return 'Linux';
  return os.type() || 'Desktop';
}

export function isValidApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') return true;
    // Allow loopback HTTP for local development only
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export class DesktopApiClient {
  private configPath: string;
  private queuePath: string;
  public config: DesktopConfig;

  constructor() {
    const userData = app?.getPath ? app.getPath('userData') : process.cwd();
    this.configPath = path.join(userData, 'teletrack-desktop-config.json');
    this.queuePath = path.join(userData, 'teletrack-desktop-queue.json');
    this.config = this.loadConfig();
  }

  private loadConfig(): DesktopConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const stored: StoredConfigFile = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
        let deviceApiKey = stored.deviceApiKey;
        if (stored.deviceApiKeyEncrypted && safeStorage?.isEncryptionAvailable()) {
          try {
            deviceApiKey = safeStorage.decryptString(Buffer.from(stored.deviceApiKeyEncrypted, 'base64'));
          } catch {
            deviceApiKey = undefined;
          }
        }
        return {
          apiUrl: stored.apiUrl || 'https://teletrack-api.bhashaai.in',
          deviceApiKey,
          deviceId: stored.deviceId,
          organizationId: stored.organizationId,
          organizationName: stored.organizationName,
          employeeId: stored.employeeId,
          employeeName: stored.employeeName
        };
      }
    } catch {
      // ignore corrupt config and fall back to default
    }
    return {
      apiUrl: 'https://teletrack-api.bhashaai.in'
    };
  }

  public saveConfig(newConfig: Partial<DesktopConfig>) {
    this.config = { ...this.config, ...newConfig };
    const toStore: StoredConfigFile = {
      apiUrl: this.config.apiUrl,
      deviceId: this.config.deviceId,
      organizationId: this.config.organizationId,
      organizationName: this.config.organizationName,
      employeeId: this.config.employeeId,
      employeeName: this.config.employeeName
    };

    if (this.config.deviceApiKey) {
      if (safeStorage?.isEncryptionAvailable()) {
        toStore.deviceApiKeyEncrypted = safeStorage.encryptString(this.config.deviceApiKey).toString('base64');
      } else {
        toStore.deviceApiKey = this.config.deviceApiKey;
      }
    }

    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(toStore, null, 2), { encoding: 'utf-8', mode: 0o600 });
    } catch (e) {
      console.error('[DesktopApiClient] Failed to save config:', e);
    }
  }

  public clearConfig() {
    this.config = { apiUrl: this.config.apiUrl || 'https://teletrack-api.bhashaai.in' };
    try {
      if (fs.existsSync(this.configPath)) fs.unlinkSync(this.configPath);
      if (fs.existsSync(this.queuePath)) fs.unlinkSync(this.queuePath);
    } catch {
      // ignore
    }
  }

  public loadQueue<T>(): { slots: IngestDesktopActivityDto[]; clockEvents: T[] } {
    try {
      if (fs.existsSync(this.queuePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.queuePath, 'utf-8'));
        return {
          slots: Array.isArray(parsed.slots) ? parsed.slots : [],
          clockEvents: Array.isArray(parsed.clockEvents) ? parsed.clockEvents : []
        };
      }
    } catch {
      // ignore
    }
    return { slots: [], clockEvents: [] };
  }

  public saveQueue<T>(slots: IngestDesktopActivityDto[], clockEvents: T[]) {
    try {
      fs.mkdirSync(path.dirname(this.queuePath), { recursive: true });
      const tmp = `${this.queuePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ slots: slots.slice(-5000), clockEvents: clockEvents.slice(-500) }), {
        encoding: 'utf-8',
        mode: 0o600
      });
      fs.renameSync(tmp, this.queuePath);
    } catch {
      // ignore
    }
  }

  public isEnrolled(): boolean {
    return !!(this.config.deviceApiKey && this.config.deviceId);
  }

  public async enroll(
    email: string,
    password: string,
    orgCode?: string,
    overrideApiUrl?: string
  ): Promise<DesktopEnrollmentResponse> {
    const targetUrl = (overrideApiUrl || this.config.apiUrl).trim().replace(/\/$/, '');
    if (!isValidApiUrl(targetUrl)) {
      throw new Error('API Server URL must use HTTPS (HTTP is allowed only for localhost development).');
    }

    const hostname = os.hostname() || `${detectOsName()}-Workstation`;
    const osName = detectOsName();
    const osVersion = `${os.type()} ${os.release()}`;

    const res = await fetch(`${targetUrl}/api/v1/desktop/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email.trim(),
        password,
        orgCode: orgCode?.trim() || undefined,
        hostname,
        osName,
        osVersion,
        appVersion: app?.getVersion ? app.getVersion() : '1.0.0'
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message || 'Enrollment failed');
    }

    const data: DesktopEnrollmentResponse = await res.json();
    // Persist apiUrl ONLY after enrollment succeeds
    this.saveConfig({
      apiUrl: targetUrl,
      deviceApiKey: data.deviceApiKey,
      deviceId: data.deviceId,
      organizationId: data.organizationId,
      organizationName: data.organizationName,
      employeeId: data.employeeId,
      employeeName: data.employeeName
    });

    return data;
  }

  public async uploadActivity(
    slots: IngestDesktopActivityDto[],
    workStatus: WorkStatus,
    currentApp?: string,
    currentWindowTitle?: string
  ): Promise<ApiResult> {
    if (!this.isEnrolled()) return { ok: false, status: 401, unauthorized: true };

    try {
      const res = await fetch(`${this.config.apiUrl}/api/v1/desktop/activity`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-desktop-api-key': this.config.deviceApiKey!
        },
        body: JSON.stringify({
          clientTimestamp: new Date().toISOString(),
          slots,
          workStatus,
          currentApp,
          currentWindowTitle
        }),
        signal: AbortSignal.timeout(10000)
      });

      return { ok: res.ok, status: res.status, unauthorized: res.status === 401 };
    } catch (err: any) {
      console.warn('[DesktopApiClient] Failed to upload activity batch:', err?.message);
      return { ok: false, status: 0, error: err?.message };
    }
  }

  public async recordClock(
    type: 'CLOCK_IN' | 'CLOCK_OUT' | 'BREAK_START' | 'BREAK_END',
    note?: string
  ): Promise<ApiResult> {
    if (!this.isEnrolled()) return { ok: false, status: 401, unauthorized: true };

    try {
      const res = await fetch(`${this.config.apiUrl}/api/v1/desktop/clock`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-desktop-api-key': this.config.deviceApiKey!
        },
        body: JSON.stringify({ type, note }),
        signal: AbortSignal.timeout(10000)
      });
      return { ok: res.ok, status: res.status, unauthorized: res.status === 401 };
    } catch (err: any) {
      console.warn('[DesktopApiClient] Failed to record clock event:', err?.message);
      return { ok: false, status: 0, error: err?.message };
    }
  }
}
