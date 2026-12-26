/**
 * Zero-dependency REST client for Supabase Auth (GoTrue) and Supabase Storage.
 * Uses native Node 22 fetch with strict timeouts and never logs credentials.
 */

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  recordingsBucket: string;
  visitPhotosBucket: string;
}

const ensuredBuckets = new Set<string>();

export function getSupabaseConfig(): SupabaseConfig {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
  const recordingsBucket = (process.env.SUPABASE_RECORDINGS_BUCKET || 'call-recordings').trim();
  const visitPhotosBucket = (process.env.SUPABASE_VISIT_PHOTOS_BUCKET || 'visit-photos').trim();
  return { url, anonKey, serviceRoleKey, recordingsBucket, visitPhotosBucket };
}

export function isSupabaseAuthEnabled(): boolean {
  const { url, serviceRoleKey } = getSupabaseConfig();
  return Boolean(url && serviceRoleKey);
}

export function isSupabaseStorageEnabled(): boolean {
  const { url, serviceRoleKey } = getSupabaseConfig();
  return Boolean(url && serviceRoleKey);
}

function encodeStoragePath(objectPath: string): string {
  const cleaned = objectPath.replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..')) {
    throw new Error('Invalid storage object path');
  }
  return cleaned
    .split('/')
    .map(seg => encodeURIComponent(seg))
    .join('/');
}

async function safeJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export interface SupabaseCreateUserResult {
  ok: boolean;
  userId?: string;
  existed?: boolean;
  error?: string;
}

export async function createSupabaseAuthUser(params: {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  metadata?: Record<string, unknown>;
}): Promise<SupabaseCreateUserResult> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey) {
    return { ok: false, error: 'Supabase Auth is not configured' };
  }

  try {
    const res = await fetch(`${url}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: params.email.toLowerCase().trim(),
        password: params.password,
        email_confirm: true,
        ...(params.phone ? { phone: params.phone, phone_confirm: true } : {}),
        user_metadata: {
          full_name: params.fullName,
          ...(params.metadata || {})
        }
      }),
      signal: AbortSignal.timeout(15000)
    });

    const data = await safeJson(res);
    if (res.ok && data?.id) {
      return { ok: true, userId: String(data.id), existed: false };
    }

    // If user already exists in Supabase Auth, look them up by email so we can link cleanly
    if (res.status === 422 || res.status === 409) {
      const lookup = await findSupabaseUserByEmail(params.email);
      if (lookup) {
        return { ok: true, userId: lookup.id, existed: true };
      }
    }

    const message = data?.msg || data?.message || data?.error_description || `Supabase create user failed (${res.status})`;
    return { ok: false, error: String(message) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Supabase Auth request failed' };
  }
}

export async function findSupabaseUserByEmail(email: string): Promise<{ id: string; email: string } | null> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey) return null;
  const target = email.toLowerCase().trim();
  try {
    const res = await fetch(
      `${url}/auth/v1/admin/users?filter=${encodeURIComponent(target)}&per_page=10`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`
        },
        signal: AbortSignal.timeout(15000)
      }
    );
    if (!res.ok) return null;
    const data = await safeJson(res);
    const users = Array.isArray(data?.users) ? data.users : Array.isArray(data) ? data : [];
    const match = users.find((u: any) => String(u?.email || '').toLowerCase() === target);
    return match?.id ? { id: String(match.id), email: String(match.email) } : null;
  } catch {
    return null;
  }
}

export interface SupabaseSignInResult {
  ok: boolean;
  accessToken?: string;
  refreshToken?: string;
  userId?: string;
  email?: string;
  status?: number;
  error?: string;
}

export async function signInSupabaseWithPassword(
  email: string,
  password: string
): Promise<SupabaseSignInResult> {
  const { url, anonKey, serviceRoleKey } = getSupabaseConfig();
  const apiKey = anonKey || serviceRoleKey;
  if (!url || !apiKey) {
    return { ok: false, status: 503, error: 'Supabase Auth is not configured' };
  }

  try {
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: email.toLowerCase().trim(),
        password
      }),
      signal: AbortSignal.timeout(15000)
    });

    const data = await safeJson(res);
    if (res.ok && data?.access_token && data?.user?.id) {
      return {
        ok: true,
        accessToken: String(data.access_token),
        refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
        userId: String(data.user.id),
        email: String(data.user.email || email).toLowerCase()
      };
    }

    return {
      ok: false,
      status: res.status,
      error: String(data?.error_description || data?.msg || data?.message || 'Invalid credentials')
    };
  } catch (err: any) {
    return { ok: false, status: 502, error: err?.message || 'Supabase Auth sign-in failed' };
  }
}

export async function updateSupabaseAuthUser(
  supabaseUserId: string,
  updates: { password?: string; phone?: string; fullName?: string }
): Promise<boolean> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey || !supabaseUserId) return false;

  const body: Record<string, unknown> = {};
  if (updates.password) body.password = updates.password;
  if (updates.phone) {
    body.phone = updates.phone;
    body.phone_confirm = true;
  }
  if (updates.fullName) {
    body.user_metadata = { full_name: updates.fullName };
  }
  if (Object.keys(body).length === 0) return true;

  try {
    const res = await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(supabaseUserId)}`, {
      method: 'PUT',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function verifySupabaseAccessToken(
  accessToken: string
): Promise<{ id: string; email: string } | null> {
  const { url, anonKey, serviceRoleKey } = getSupabaseConfig();
  const apiKey = anonKey || serviceRoleKey;
  if (!url || !apiKey || !accessToken) return null;

  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${accessToken}`
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return null;
    const data = await safeJson(res);
    if (!data?.id || !data?.email) return null;
    return { id: String(data.id), email: String(data.email).toLowerCase() };
  } catch {
    return null;
  }
}

export function isSupabaseEmailOtpEnabled(): boolean {
  const { url, anonKey, serviceRoleKey } = getSupabaseConfig();
  return Boolean(url && (anonKey || serviceRoleKey));
}

export async function sendSupabaseEmailOtp(
  email: string
): Promise<{ ok: boolean; error?: string }> {
  const { url, anonKey, serviceRoleKey } = getSupabaseConfig();
  const apiKey = anonKey || serviceRoleKey;
  if (!url || !apiKey) {
    return { ok: false, error: 'Supabase Email OTP is not configured' };
  }

  try {
    const res = await fetch(`${url}/auth/v1/otp`, {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: email.toLowerCase().trim(),
        create_user: false
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (res.ok) {
      return { ok: true };
    }
    const data = await safeJson(res);
    return {
      ok: false,
      error: String(data?.msg || data?.message || data?.error_description || `Email OTP send failed (${res.status})`)
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Supabase Email OTP request failed' };
  }
}

export async function verifySupabaseEmailOtp(
  email: string,
  code: string
): Promise<{ ok: boolean; userId?: string; email?: string; error?: string }> {
  const { url, anonKey, serviceRoleKey } = getSupabaseConfig();
  const apiKey = anonKey || serviceRoleKey;
  if (!url || !apiKey) {
    return { ok: false, error: 'Supabase Email OTP is not configured' };
  }

  const cleanCode = (code || '').trim();
  if (!/^\d{4,10}$/.test(cleanCode)) {
    return { ok: false, error: 'Email verification code must be 4 to 10 digits' };
  }

  try {
    const res = await fetch(`${url}/auth/v1/verify`, {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: email.toLowerCase().trim(),
        token: cleanCode,
        type: 'email'
      }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await safeJson(res);
    if (res.ok && data?.user?.id) {
      return {
        ok: true,
        userId: String(data.user.id),
        email: String(data.user.email || email).toLowerCase()
      };
    }
    return {
      ok: false,
      error: String(data?.msg || data?.message || data?.error_description || 'Invalid or expired email verification code')
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Supabase Email OTP verification failed' };
  }
}

export async function ensureSupabasePrivateBucket(bucket: string): Promise<boolean> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey) return false;

  const cacheKey = `${url}::${bucket}`;
  if (ensuredBuckets.has(cacheKey)) return true;

  try {
    const res = await fetch(`${url}/storage/v1/bucket`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: bucket,
        name: bucket,
        public: false
      }),
      signal: AbortSignal.timeout(15000)
    });

    if (res.ok || res.status === 409) {
      ensuredBuckets.add(cacheKey);
      return true;
    }

    const data = await safeJson(res);
    const msg = String(data?.message || data?.error || '').toLowerCase();
    if (msg.includes('already exists') || msg.includes('duplicate')) {
      ensuredBuckets.add(cacheKey);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function uploadToSupabaseStorage(
  bucket: string,
  objectPath: string,
  buffer: Buffer,
  contentType: string
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey) {
    return { ok: false, error: 'Supabase Storage is not configured' };
  }

  try {
    await ensureSupabasePrivateBucket(bucket);
    const encodedPath = encodeStoragePath(objectPath);
    const res = await fetch(
      `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': contentType || 'application/octet-stream',
          'x-upsert': 'true'
        },
        body: new Uint8Array(buffer),
        signal: AbortSignal.timeout(30000)
      }
    );

    if (res.ok) {
      return { ok: true, path: objectPath.replace(/^\/+/, '') };
    }
    const data = await safeJson(res);
    return {
      ok: false,
      error: String(data?.message || data?.error || `Supabase upload failed (${res.status})`)
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Supabase Storage upload failed' };
  }
}

export async function createSupabaseSignedUrl(
  bucket: string,
  objectPath: string,
  expiresInSeconds = 300
): Promise<string | null> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey || !objectPath) return null;

  try {
    const encodedPath = encodeStoragePath(objectPath);
    const res = await fetch(
      `${url}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ expiresIn: expiresInSeconds }),
        signal: AbortSignal.timeout(10000)
      }
    );
    if (!res.ok) return null;
    const data = await safeJson(res);
    const rawSigned = String(data?.signedURL || data?.signedUrl || '');
    if (!rawSigned) return null;
    if (rawSigned.startsWith('http://') || rawSigned.startsWith('https://')) {
      return rawSigned;
    }
    if (rawSigned.startsWith('/storage/v1/')) {
      return `${url}${rawSigned}`;
    }
    return `${url}/storage/v1${rawSigned.startsWith('/') ? '' : '/'}${rawSigned}`;
  } catch {
    return null;
  }
}

export async function downloadFromSupabaseStorage(
  bucket: string,
  objectPath: string
): Promise<Buffer | null> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey || !objectPath) return null;

  try {
    const encodedPath = encodeStoragePath(objectPath);
    const res = await fetch(
      `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`
        },
        signal: AbortSignal.timeout(30000)
      }
    );
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch {
    return null;
  }
}

export function resetSupabaseBucketCache(): void {
  ensuredBuckets.clear();
}
