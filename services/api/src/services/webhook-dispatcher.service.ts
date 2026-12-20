import { WebhookConfig } from '@teletrack/shared-types';
import { signWebhookPayload, validateExternalUrl } from '../utils/security';

export interface WebhookDispatchResult {
  success: boolean;
  status: 'DISPATCHED' | 'FAILED';
  statusCode?: number;
  error?: string;
  targetUrl: string;
  timestamp: string;
}

export async function dispatchWebhook(
  targetUrl: string,
  payload: Record<string, any>,
  secret?: string,
  timeoutMs = 5000
): Promise<WebhookDispatchResult> {
  const timestamp = new Date().toISOString();
  const allowHttp = process.env.NODE_ENV !== 'production' && process.env.WEBHOOK_ALLOW_HTTP === 'true';

  try {
    const validatedUrl = await validateExternalUrl(targetUrl, { allowHttp });
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'TeleTrack-Webhook-Agent/2.0',
      'X-TeleTrack-Timestamp': timestamp,
      'X-TeleTrack-Event': String(payload.event || 'teletrack.event')
    };

    if (secret) {
      headers['X-TeleTrack-Signature'] = signWebhookPayload(secret, timestamp, body);
    }

    const res = await fetch(validatedUrl.toString(), {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });

    // Drain body cleanly to release socket
    await res.text().catch(() => {});

    if (!res.ok) {
      return {
        success: false,
        status: 'FAILED',
        statusCode: res.status,
        error: `Target responded with HTTP ${res.status}`,
        targetUrl: validatedUrl.toString(),
        timestamp
      };
    }

    return {
      success: true,
      status: 'DISPATCHED',
      statusCode: res.status,
      targetUrl: validatedUrl.toString(),
      timestamp
    };
  } catch (err: any) {
    return {
      success: false,
      status: 'FAILED',
      error: err?.message || 'Webhook delivery failed',
      targetUrl,
      timestamp
    };
  }
}

export async function emitOrgWebhooks(
  webhooks: WebhookConfig[],
  event: string,
  data: Record<string, any>
): Promise<void> {
  const matching = webhooks.filter(w => w.isActive && w.events.includes(event));
  if (matching.length === 0) return;

  const payload = {
    event,
    timestamp: new Date().toISOString(),
    teletrackSource: 'TeleTrack Cloud Webhook Dispatcher',
    data
  };

  await Promise.allSettled(
    matching.map(w => dispatchWebhook(w.url, payload, w.secret))
  );
}
