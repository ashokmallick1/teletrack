import crypto from 'crypto';
import { EvolutionInstanceConfig, EvolutionMessageResponse } from '@teletrack/shared-types';
import { validateExternalUrl } from '../utils/security';

interface TenantEvolutionConfig {
  apiUrl: string;
  apiKey: string;
  instanceName: string;
  state: EvolutionInstanceConfig;
}

export class EvolutionApiService {
  private tenantConfigs: Map<string, TenantEvolutionConfig> = new Map();

  private getEnvDefaults() {
    return {
      apiUrl: (process.env.EVOLUTION_API_URL || '').replace(/\/$/, ''),
      apiKey: process.env.EVOLUTION_API_KEY || '',
      instanceName: process.env.EVOLUTION_INSTANCE_NAME || 'teletrack-default'
    };
  }

  private getOrCreateTenantConfig(orgId: string): TenantEvolutionConfig {
    let cfg = this.tenantConfigs.get(orgId);
    if (!cfg) {
      const defaults = this.getEnvDefaults();
      const instanceName = defaults.instanceName
        ? `${defaults.instanceName}-${orgId.slice(0, 8)}`
        : `teletrack-${orgId.slice(0, 8)}`;
      cfg = {
        apiUrl: defaults.apiUrl,
        apiKey: defaults.apiKey,
        instanceName,
        state: {
          apiUrl: defaults.apiUrl,
          apiKey: '', // Never expose apiKey in responses
          instanceName,
          status: 'DISCONNECTED'
        }
      };
      this.tenantConfigs.set(orgId, cfg);
    }
    return cfg;
  }

  private sanitizeConfig(cfg: TenantEvolutionConfig, override?: Partial<EvolutionInstanceConfig>): EvolutionInstanceConfig {
    return {
      ...cfg.state,
      ...override,
      apiUrl: cfg.apiUrl,
      apiKey: '', // Always redact API key from outward DTO
      instanceName: override?.instanceName || cfg.instanceName
    };
  }

  public async updateConfiguration(
    orgId: string,
    apiUrl?: string,
    apiKey?: string,
    instanceName?: string
  ): Promise<EvolutionInstanceConfig> {
    const cfg = this.getOrCreateTenantConfig(orgId);

    if (apiUrl && apiUrl.trim()) {
      const normalized = apiUrl.trim().replace(/\/$/, '');
      const envUrl = this.getEnvDefaults().apiUrl;
      // Allow configured internal env URL (e.g. docker service name); validate all user-supplied URLs for SSRF
      if (normalized !== envUrl) {
        await validateExternalUrl(normalized, {
          allowHttp: process.env.NODE_ENV !== 'production'
        });
      }
      cfg.apiUrl = normalized;
    }

    if (apiKey !== undefined && apiKey.trim()) {
      cfg.apiKey = apiKey.trim();
    }

    if (instanceName && instanceName.trim()) {
      if (!/^[a-zA-Z0-9_-]{2,64}$/.test(instanceName.trim())) {
        throw new Error('Instance name may only contain letters, numbers, hyphens, and underscores.');
      }
      cfg.instanceName = instanceName.trim();
    }

    cfg.state.apiUrl = cfg.apiUrl;
    cfg.state.instanceName = cfg.instanceName;
    this.tenantConfigs.set(orgId, cfg);
    return this.sanitizeConfig(cfg);
  }

  private ensureConfigured(cfg: TenantEvolutionConfig): string | null {
    if (!cfg.apiUrl || !cfg.apiKey) {
      return 'Evolution API is not configured. Set EVOLUTION_API_URL and EVOLUTION_API_KEY in server environment or organization settings.';
    }
    return null;
  }

  public async getInstanceStatus(orgId: string, instanceName?: string): Promise<EvolutionInstanceConfig> {
    const cfg = this.getOrCreateTenantConfig(orgId);
    const targetInstance = instanceName || cfg.instanceName;
    const configErr = this.ensureConfigured(cfg);
    if (configErr) {
      return this.sanitizeConfig(cfg, { instanceName: targetInstance, status: 'DISCONNECTED' });
    }

    try {
      const response = await fetch(`${cfg.apiUrl}/instance/connectionState/${encodeURIComponent(targetInstance)}`, {
        method: 'GET',
        headers: {
          apikey: cfg.apiKey,
          'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(4000)
      });

      if (!response.ok) {
        return this.sanitizeConfig(cfg, { instanceName: targetInstance, status: 'DISCONNECTED' });
      }

      const data = (await response.json()) as any;
      const state = String(data?.instance?.state || data?.state || 'close').toLowerCase();

      if (state === 'open' || state === 'connected') {
        cfg.state = {
          apiUrl: cfg.apiUrl,
          apiKey: '',
          instanceName: targetInstance,
          status: 'CONNECTED',
          pairedNumber: data?.instance?.owner || cfg.state.pairedNumber,
          profileName: data?.instance?.profileName || cfg.state.profileName,
          lastConnectedAt: new Date().toISOString()
        };
        return this.sanitizeConfig(cfg);
      }

      if (state === 'connecting') {
        return this.sanitizeConfig(cfg, { instanceName: targetInstance, status: 'CONNECTING' });
      }

      return this.sanitizeConfig(cfg, { instanceName: targetInstance, status: 'DISCONNECTED' });
    } catch {
      return this.sanitizeConfig(cfg, { instanceName: targetInstance, status: 'DISCONNECTED' });
    }
  }

  public async connectInstance(orgId: string, instanceName?: string): Promise<{
    ok: boolean;
    data?: EvolutionInstanceConfig;
    error?: string;
  }> {
    const cfg = this.getOrCreateTenantConfig(orgId);
    const targetInstance = instanceName || cfg.instanceName;
    const configErr = this.ensureConfigured(cfg);
    if (configErr) {
      return { ok: false, error: configErr };
    }

    try {
      let qrRes = await fetch(`${cfg.apiUrl}/instance/connect/${encodeURIComponent(targetInstance)}`, {
        method: 'GET',
        headers: {
          apikey: cfg.apiKey,
          'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(6000)
      });

      if (!qrRes.ok) {
        qrRes = await fetch(`${cfg.apiUrl}/instance/create`, {
          method: 'POST',
          headers: {
            apikey: cfg.apiKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            instanceName: targetInstance,
            qrcode: true,
            integration: 'WHATSAPP-BAILEYS'
          }),
          signal: AbortSignal.timeout(6000)
        });
      }

      if (!qrRes.ok) {
        const body = await qrRes.text().catch(() => '');
        return {
          ok: false,
          error: `Evolution API responded with HTTP ${qrRes.status}${body ? `: ${body.slice(0, 200)}` : ''}`
        };
      }

      const createData = (await qrRes.json()) as any;
      const qrBase64 = createData?.base64 || createData?.qrcode?.base64;
      const pairingCode = createData?.pairingCode || createData?.code;

      cfg.state = {
        apiUrl: cfg.apiUrl,
        apiKey: '',
        instanceName: targetInstance,
        status: qrBase64 ? 'PAIRING' : 'CONNECTING',
        qrCodeBase64: qrBase64,
        pairingCode
      };

      return { ok: true, data: this.sanitizeConfig(cfg) };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Unable to reach Evolution API server' };
    }
  }

  public async sendTextMessage(
    orgId: string,
    phoneNumber: string,
    text: string,
    instanceName?: string
  ): Promise<EvolutionMessageResponse> {
    const cfg = this.getOrCreateTenantConfig(orgId);
    const targetInstance = instanceName || cfg.instanceName;
    let cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
    if (cleanNumber.length === 10) cleanNumber = '91' + cleanNumber;

    const configErr = this.ensureConfigured(cfg);
    if (configErr) {
      return {
        success: false,
        messageId: '',
        phoneNumber: cleanNumber,
        status: 'FAILED',
        timestamp: new Date().toISOString(),
        instanceName: targetInstance,
        note: configErr
      };
    }

    try {
      const response = await fetch(`${cfg.apiUrl}/message/sendText/${encodeURIComponent(targetInstance)}`, {
        method: 'POST',
        headers: {
          apikey: cfg.apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          number: cleanNumber,
          options: { delay: 1000, presence: 'composing' },
          textMessage: { text }
        }),
        signal: AbortSignal.timeout(8000)
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        return {
          success: false,
          messageId: '',
          phoneNumber: cleanNumber,
          status: 'FAILED',
          timestamp: new Date().toISOString(),
          instanceName: targetInstance,
          note: `Evolution API HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`
        };
      }

      const data = (await response.json()) as any;
      return {
        success: true,
        messageId: data?.key?.id || `evo_msg_${crypto.randomUUID()}`,
        phoneNumber: cleanNumber,
        status: 'SENT',
        timestamp: new Date().toISOString(),
        instanceName: targetInstance
      };
    } catch (e: any) {
      return {
        success: false,
        messageId: '',
        phoneNumber: cleanNumber,
        status: 'FAILED',
        timestamp: new Date().toISOString(),
        instanceName: targetInstance,
        note: e?.message || 'Failed to send message via Evolution API'
      };
    }
  }

  public async sendMediaMessage(
    orgId: string,
    phoneNumber: string,
    mediaUrl: string,
    caption?: string,
    mediaType: 'image' | 'document' | 'audio' = 'document',
    fileName?: string,
    instanceName?: string
  ): Promise<EvolutionMessageResponse> {
    const cfg = this.getOrCreateTenantConfig(orgId);
    const targetInstance = instanceName || cfg.instanceName;
    let cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
    if (cleanNumber.length === 10) cleanNumber = '91' + cleanNumber;

    const configErr = this.ensureConfigured(cfg);
    if (configErr) {
      return {
        success: false,
        messageId: '',
        phoneNumber: cleanNumber,
        status: 'FAILED',
        timestamp: new Date().toISOString(),
        instanceName: targetInstance,
        note: configErr
      };
    }

    try {
      await validateExternalUrl(mediaUrl, { allowHttp: false });
      const response = await fetch(`${cfg.apiUrl}/message/sendMedia/${encodeURIComponent(targetInstance)}`, {
        method: 'POST',
        headers: {
          apikey: cfg.apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          number: cleanNumber,
          options: { delay: 1200, presence: 'composing' },
          mediaMessage: {
            mediatype: mediaType,
            caption: caption || '',
            media: mediaUrl,
            fileName: fileName || 'TeleTrack-Document.pdf'
          }
        }),
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        return {
          success: false,
          messageId: '',
          phoneNumber: cleanNumber,
          status: 'FAILED',
          timestamp: new Date().toISOString(),
          instanceName: targetInstance,
          note: `Evolution API HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`
        };
      }

      const data = (await response.json()) as any;
      return {
        success: true,
        messageId: data?.key?.id || `evo_med_${crypto.randomUUID()}`,
        phoneNumber: cleanNumber,
        status: 'SENT',
        timestamp: new Date().toISOString(),
        instanceName: targetInstance
      };
    } catch (e: any) {
      return {
        success: false,
        messageId: '',
        phoneNumber: cleanNumber,
        status: 'FAILED',
        timestamp: new Date().toISOString(),
        instanceName: targetInstance,
        note: e?.message || 'Failed to send media message via Evolution API'
      };
    }
  }

  public async disconnectInstance(orgId: string, instanceName?: string): Promise<{ ok: boolean; error?: string }> {
    const cfg = this.getOrCreateTenantConfig(orgId);
    const targetInstance = instanceName || cfg.instanceName;
    const configErr = this.ensureConfigured(cfg);
    if (configErr) {
      cfg.state = { apiUrl: cfg.apiUrl, apiKey: '', instanceName: targetInstance, status: 'DISCONNECTED' };
      return { ok: false, error: configErr };
    }

    try {
      const response = await fetch(`${cfg.apiUrl}/instance/logout/${encodeURIComponent(targetInstance)}`, {
        method: 'DELETE',
        headers: { apikey: cfg.apiKey },
        signal: AbortSignal.timeout(4000)
      });
      cfg.state = { apiUrl: cfg.apiUrl, apiKey: '', instanceName: targetInstance, status: 'DISCONNECTED' };
      if (!response.ok) {
        return { ok: false, error: `Evolution API responded with HTTP ${response.status}` };
      }
      return { ok: true };
    } catch (e: any) {
      cfg.state = { apiUrl: cfg.apiUrl, apiKey: '', instanceName: targetInstance, status: 'DISCONNECTED' };
      return { ok: false, error: e?.message || 'Failed to reach Evolution API' };
    }
  }
}

export const evolutionApi = new EvolutionApiService();
