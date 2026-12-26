import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { Request, Response, NextFunction, RequestHandler } from 'express';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string | undefined | null): boolean {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/**
 * Wrap Express 4 async route handlers so rejected promises reach errorHandler.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<any>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Neutralize spreadsheet formula injection in CSV cells.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Safe literal template substitution for `{{key}}` placeholders (no dynamic RegExp).
 */
export function substituteTemplate(template: string, vars: Record<string, unknown>): string {
  let output = template;
  for (const [key, val] of Object.entries(vars)) {
    const token = `{{${key}}}`;
    output = output.split(token).join(String(val ?? ''));
  }
  return output;
}

/**
 * Mask phone numbers while preserving country prefix and last 4 digits.
 */
export function maskPhoneNumber(raw: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  const last4 = digits.slice(-4);
  if (trimmed.startsWith('+') && digits.length >= 11) {
    const cc = digits.slice(0, digits.length - 10);
    return `+${cc} ******${last4}`;
  }
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${last4}`;
}

/**
 * Cryptographically secure temporary password generator.
 */
export function generateTempPassword(length = 14): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function clampPagination(
  rawPage: unknown,
  rawPageSize: unknown,
  defaultPageSize = 20,
  maxPageSize = 100
): { page: number; pageSize: number } {
  const parsedPage = Number.parseInt(String(rawPage ?? '1'), 10);
  const parsedSize = Number.parseInt(String(rawPageSize ?? defaultPageSize), 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const pageSize =
    Number.isFinite(parsedSize) && parsedSize > 0
      ? Math.min(parsedSize, maxPageSize)
      : defaultPageSize;
  return { page, pageSize };
}

export function parseOptionalDate(raw: unknown): Date | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIpv4(normalized.slice(7));
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrReservedIpv4(ip);
  if (family === 6) return isPrivateOrReservedIpv6(ip);
  return true;
}

/**
 * Validate outbound URLs to prevent SSRF against internal/metadata hosts.
 */
export async function validateExternalUrl(
  rawUrl: string,
  options: { allowHttp?: boolean; allowPrivate?: boolean } = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }

  const allowHttp = options.allowHttp ?? false;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error(allowHttp ? 'Only http/https URLs are permitted' : 'Only https URLs are permitted');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Credentials in URL are not permitted');
  }

  if (!options.allowPrivate) {
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    if (hostname.toLowerCase() === 'localhost' || hostname.toLowerCase().endsWith('.local')) {
      throw new Error('Loopback or local hostnames are not permitted');
    }

    if (net.isIP(hostname)) {
      if (isBlockedIp(hostname)) {
        throw new Error('Private or reserved IP addresses are not permitted');
      }
    } else {
      const addresses = await dns.lookup(hostname, { all: true });
      if (!addresses.length || addresses.some(a => isBlockedIp(a.address))) {
        throw new Error('URL resolves to a private or reserved IP address');
      }
    }
  }

  return parsed;
}

export function signWebhookPayload(secret: string, timestamp: string, body: string): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

export function getPublicUrls(): { webPortalUrl: string; apiUrl: string } {
  return {
    webPortalUrl: (process.env.PUBLIC_WEB_URL || process.env.WEB_PORTAL_URL || 'http://localhost:3000').replace(/\/$/, ''),
    apiUrl: (process.env.PUBLIC_API_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/$/, '')
  };
}

export function getJwtSecret(): string {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
    return process.env.JWT_SECRET.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: JWT_SECRET environment variable must be set (min 16 chars) in production.');
  }
  return EPHEMERAL_DEV_SECRET;
}

const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

/**
 * Short-lived HMAC-signed token for `<audio src>` streaming & download links
 * so bearer JWTs are never placed in query strings.
 */
export function createSignedAudioToken(callId: string, organizationId: string, ttlSeconds = 300): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ callId, organizationId, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`audio:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySignedAudioToken(
  token: string
): { callId: string; organizationId: string } | null {
  try {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = crypto
      .createHmac('sha256', getJwtSecret())
      .update(`audio:${payload}`)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded?.callId || !decoded?.organizationId || typeof decoded.exp !== 'number') {
      return null;
    }
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return { callId: decoded.callId, organizationId: decoded.organizationId };
  } catch {
    return null;
  }
}

export function stripPasswordHash<T extends object | null | undefined>(
  profile: T
): T extends null | undefined ? T : Omit<NonNullable<T>, 'passwordHash'> {
  if (!profile) return profile as any;
  const { passwordHash: _removed, ...safe } = profile as Record<string, unknown>;
  return safe as any;
}

/**
 * Generate a unique human-readable Organization ID (e.g. ORG-ACME-4F92).
 */
export function generateOrgCode(nameOrSlug: string): string {
  const cleanPrefix = (nameOrSlug || 'ORG')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 4) || 'CORP';
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `ORG-${cleanPrefix}-${suffix}`;
}

/**
 * Normalize raw phone numbers to E.164 format (+[country][number]).
 */
export function normalizeE164Phone(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/[\s\-().]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(trimmed)) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, '');
  const defaultPrefix = (process.env.DEFAULT_PHONE_COUNTRY_CODE || '+91').trim();
  if (digits.length === 10 && /^\+[1-9]\d{0,3}$/.test(defaultPrefix)) {
    return `${defaultPrefix}${digits}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
}

/**
 * Mask email addresses while keeping first/last character of local part and domain.
 */
export function maskEmailAddress(raw: string): string {
  if (!raw || !raw.includes('@')) return '***';
  const [local, domain] = raw.trim().toLowerCase().split('@');
  if (local.length <= 2) return `${local[0] || '*'}*@${domain}`;
  return `${local[0]}${'*'.repeat(Math.min(5, local.length - 2))}${local[local.length - 1]}@${domain}`;
}

/**
 * Check whether an email is bootstrapped via PREAPPROVED_ORG_ADMIN_EMAILS env var.
 */
export function isEnvPreapprovedOrgEmail(email: string): boolean {
  const list = (process.env.PREAPPROVED_ORG_ADMIN_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.trim().toLowerCase());
}
