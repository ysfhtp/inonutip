// @ts-nocheck
// Cloudflare Worker for İnönü Tıp — Full R2 Database + PDF Storage
// Endpoint: https://inonu-pdf-uploader.icinvpn81.workers.dev/
//
// Cloudflare Dashboard -> Workers & Pages -> Settings -> Variables and Secrets:
// 1. R2 Bucket binding: MY_BUCKET (mevcut bucket'ınız — EK AYAR GEREKMEZ)
// 2. Secret env variable: ADMIN_SECRET (uygulamadaki ana admin şifreniz veya 64 haneli hex write secret)
// 3. Optional env variable: R2_PUBLIC_BASE_URL (boş bırakılırsa PDF'ler Worker üzerinden stream edilir)
// 4. Optional env variable: ALLOWED_ORIGINS (virgülle ayrılmış izinli alan adları, örn: https://site.github.io,https://tip.example.com)
// 5. Optional secret env variable: SESSION_SIGNING_SECRET (boş bırakılırsa ADMIN_SECRET üzerinden HMAC anahtarı türetilir)
// 6. Web Push bildirim anahtarları: EK AYAR GEREKMEZ — ilk bildirim isteğinde otomatik üretilip R2'de şifreli saklanır.
//    (İsteğe bağlı manuel override: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT)

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB max per PDF
const MATERIALS_META_KEY = '_meta/materials.json';
const DB_BUNDLE_KEY = '_db/bundle.json';
const DB_DIRECTORY_KEY = '_db/directory_students.json';
const DB_STUDY_ROOMS_INDEX_KEY = '_db/study_rooms_index.json';
const DB_QUOTA_TELEMETRY_KEY = '_db/quota_telemetry.json';
const DB_PRESENCE_SESSIONS_KEY = '_db/presence_sessions_v1.json';
const DB_BLOCKED_DEVICES_KEY = '_db/blocked_devices_v1.json';
const DB_PUSH_SUBSCRIPTIONS_KEY = '_db/push_subscriptions_v1.json';
const DB_VAPID_KEYS_KEY = '_db/vapid_keys_v1.json';

const STUDENT_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 saat
const PROGRAM_ADMIN_TOKEN_TTL_MS = 4 * 60 * 60 * 1000; // 4 saat
let cachedAccessConfig = null;
let cachedAccessConfigAt = 0;
let cachedVapidKeys = null;

const CLOUDFLARE_FREE_LIMITS = {
  dailyWorkerRequests: 100_000,
  monthlyWorkerRequests: 3_000_000,
  dailyClassAPace: 33_333,
  monthlyClassA: 1_000_000,
  dailyClassBPace: 333_333,
  monthlyClassB: 10_000_000,
  storageBytes: 10 * 1024 * 1024 * 1024, // 10 GB
};

let pendingQuotaDelta = {
  dateKey: '',
  monthKey: '',
  requests: 0,
  classA: 0,
  classB: 0,
  pdfDownloads: 0,
  pdfUploads: 0,
  bytesOut: 0,
  bytesIn: 0,
};
let lastQuotaFlushAt = 0;
let cachedBucketStats = null;
let lastBucketScanAt = 0;

function getUtcDateKeys(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return {
    dateKey: `${yyyy}-${mm}-${dd}`,
    monthKey: `${yyyy}-${mm}`,
  };
}

function emptyUsageBucket() {
  return {
    requests: 0,
    classA: 0,
    classB: 0,
    pdfDownloads: 0,
    pdfUploads: 0,
    bytesOut: 0,
    bytesIn: 0,
  };
}

function addDeltaToBucket(target, delta) {
  const base = target && typeof target === 'object' ? target : emptyUsageBucket();
  return {
    requests: (Number(base.requests) || 0) + (Number(delta.requests) || 0),
    classA: (Number(base.classA) || 0) + (Number(delta.classA) || 0),
    classB: (Number(base.classB) || 0) + (Number(delta.classB) || 0),
    pdfDownloads: (Number(base.pdfDownloads) || 0) + (Number(delta.pdfDownloads) || 0),
    pdfUploads: (Number(base.pdfUploads) || 0) + (Number(delta.pdfUploads) || 0),
    bytesOut: (Number(base.bytesOut) || 0) + (Number(delta.bytesOut) || 0),
    bytesIn: (Number(base.bytesIn) || 0) + (Number(delta.bytesIn) || 0),
  };
}

function recordWorkerQuotaOp(ops) {
  const { dateKey, monthKey } = getUtcDateKeys();
  if (pendingQuotaDelta.dateKey && pendingQuotaDelta.dateKey !== dateKey) {
    pendingQuotaDelta = { dateKey, monthKey, ...emptyUsageBucket() };
  }
  pendingQuotaDelta.dateKey = dateKey;
  pendingQuotaDelta.monthKey = monthKey;
  pendingQuotaDelta.requests += Number(ops.requests) || 0;
  pendingQuotaDelta.classA += Number(ops.classA) || 0;
  pendingQuotaDelta.classB += Number(ops.classB) || 0;
  pendingQuotaDelta.pdfDownloads += Number(ops.pdfDownloads) || 0;
  pendingQuotaDelta.pdfUploads += Number(ops.pdfUploads) || 0;
  pendingQuotaDelta.bytesOut += Number(ops.bytesOut) || 0;
  pendingQuotaDelta.bytesIn += Number(ops.bytesIn) || 0;
}

async function flushQuotaTelemetry(bucket, force = false) {
  const now = Date.now();
  const hasDelta = pendingQuotaDelta.requests > 0 || pendingQuotaDelta.classA > 0 || pendingQuotaDelta.classB > 0;
  if (!hasDelta) return null;
  if (!force && pendingQuotaDelta.requests < 20 && now - lastQuotaFlushAt < 45_000) {
    return null;
  }
  const snapshotDelta = { ...pendingQuotaDelta };
  const { dateKey, monthKey } = getUtcDateKeys(now);
  pendingQuotaDelta = { dateKey, monthKey, ...emptyUsageBucket() };
  lastQuotaFlushAt = now;

  try {
    const existing = await readJsonKey(bucket, DB_QUOTA_TELEMETRY_KEY, {
      days: {},
      months: {},
      updatedAtMs: 0,
    });
    const days = existing.days && typeof existing.days === 'object' ? { ...existing.days } : {};
    const months = existing.months && typeof existing.months === 'object' ? { ...existing.months } : {};
    const dKey = snapshotDelta.dateKey || dateKey;
    const mKey = snapshotDelta.monthKey || monthKey;
    days[dKey] = addDeltaToBucket(days[dKey], snapshotDelta);
    months[mKey] = addDeltaToBucket(months[mKey], snapshotDelta);

    // Keep last 45 days and last 12 months
    const dayKeys = Object.keys(days).sort();
    while (dayKeys.length > 45) {
      const old = dayKeys.shift();
      if (old) delete days[old];
    }
    const monthKeys = Object.keys(months).sort();
    while (monthKeys.length > 12) {
      const old = monthKeys.shift();
      if (old) delete months[old];
    }

    const nextPayload = { days, months, updatedAtMs: now };
    await writeJsonKey(bucket, DB_QUOTA_TELEMETRY_KEY, nextPayload);
    return nextPayload;
  } catch {
    return null;
  }
}

async function scanBucketStorageStats(bucket, force = false) {
  const now = Date.now();
  if (!force && cachedBucketStats && now - lastBucketScanAt < 60_000) {
    return cachedBucketStats;
  }
  let totalBytes = 0;
  let objectCount = 0;
  let pdfBytes = 0;
  let pdfCount = 0;
  let dbBytes = 0;
  let dbCount = 0;
  let cursor = undefined;
  let pages = 0;
  try {
    do {
      const listed = await bucket.list({ cursor, limit: 1000 });
      pages += 1;
      for (const obj of listed.objects || []) {
        const size = Number(obj.size) || 0;
        totalBytes += size;
        objectCount += 1;
        if (obj.key.startsWith('_db/') || obj.key.startsWith('_meta/')) {
          dbBytes += size;
          dbCount += 1;
        } else {
          pdfBytes += size;
          pdfCount += 1;
        }
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor && pages < 10);
  } catch {
    // ignore partial scan error
  }
  cachedBucketStats = {
    totalBytes,
    objectCount,
    pdfBytes,
    pdfCount,
    dbBytes,
    dbCount,
    scannedAtMs: now,
  };
  lastBucketScanAt = now;
  return cachedBucketStats;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_HEX32_RE = /^[a-f0-9]{32}$/;
const VALID_HEX64_RE = /^[a-f0-9]{64}$/;
const VALID_DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_IP_RE = /^[0-9a-fA-F:., %]{3,64}$/;
const VALID_FP_RE = /^[a-f0-9]{16,32}$/;
const VALID_HW_RE = /^[a-f0-9]{16,32}$/;
const VALID_GPU_RE = /^[a-z0-9]{3,24}$/;

const ADMIN_WRITE_COLLECTIONS = new Set([
  'announcements',
  'cancelledLessons',
  'examCountdowns',
  'livePolls',
  'lessonOverrides',
  'extraLessons',
  'quickLinks',
  'studentFeedback',
]);

const ADMIN_DELETE_COLLECTIONS = new Set([
  ...ADMIN_WRITE_COLLECTIONS,
  'readStats',
]);

const DEFAULT_ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/[a-z0-9.-]+\.github\.io$/i,
  /^https:\/\/[a-z0-9.-]+\.pages\.dev$/i,
  /^https:\/\/[a-z0-9.-]+\.run\.app$/i,
  /^https:\/\/[a-z0-9.-]+\.netlify\.app$/i,
  /^https:\/\/[a-z0-9.-]+\.vercel\.app$/i,
  /^https:\/\/[a-z0-9.-]+\.web\.app$/i,
  /^https:\/\/[a-z0-9.-]+\.firebaseapp\.com$/i,
  /^https:\/\/[a-z0-9.-]+\.workers\.dev$/i,
  /^https:\/\/[a-z0-9.-]+\.usercontent\.goog$/i,
  /^https?:\/\/localhost(?::\d{2,5})?$/i,
  /^https?:\/\/127\.0\.0\.1(?::\d{2,5})?$/i,
];

function parseConfiguredOrigins(env) {
  const raw = String(env?.ALLOWED_ORIGINS || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
}

function isOriginAllowed(origin, env) {
  const cleanOrigin = String(origin || '').trim().replace(/\/+$/, '');
  if (!cleanOrigin) return true; // Same-origin / non-browser requests without Origin header
  const strict = String(env?.STRICT_CORS || '') === '1';
  const lower = cleanOrigin.toLowerCase();
  const configured = parseConfiguredOrigins(env);
  if (configured.length > 0) {
    if (configured.includes('*') || configured.includes(lower)) return true;
    // Allow explicit wildcard host patterns like https://*.example.com if user configured them
    for (const pat of configured) {
      if (pat.includes('*')) {
        const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '[a-z0-9-]+');
        if (new RegExp(`^${escaped}$`, 'i').test(lower)) return true;
      }
    }
    if (!strict && (/^https?:\/\/(localhost|127\.0\.0\.1)(?::\d{2,5})?$/i.test(cleanOrigin) || DEFAULT_ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(cleanOrigin)))) {
      return true;
    }
    return false;
  }
  if (!strict && /^https?:\/\/[^/\s]+$/i.test(cleanOrigin)) {
    return true;
  }
  return DEFAULT_ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(cleanOrigin));
}

function getCorsHeaders(request, env) {
  const origin = request?.headers?.get('Origin') || '';
  const base = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Secret, X-Program-Admin-Token, X-Device-Id, X-Device-Fp, X-Device-Hw, X-Device-Gpu, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Disposition, ETag',
  };
  if (origin && isOriginAllowed(origin, env)) {
    base['Access-Control-Allow-Origin'] = origin;
  }
  return base;
}

function makeJsonResponse(payload, status = 200, cors = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...cors,
      ...extraHeaders,
    },
  });
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveWriteSecretHex(password) {
  const bytes = new TextEncoder().encode(`inonu-tip-admin-write-v1|${password}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function verifyMainAdminSecret(request, env) {
  const expected = String(env.ADMIN_SECRET || '').trim();
  const provided = String(request.headers.get('X-Admin-Secret') || '').trim();
  if (!expected || !provided) return false;
  if (timingSafeEqualStr(provided.toLowerCase(), expected.toLowerCase())) {
    return true;
  }
  const derivedExpected = await deriveWriteSecretHex(expected);
  return timingSafeEqualStr(provided.toLowerCase(), derivedExpected);
}

// Backwards-compatible alias strictly verifying Main Admin
const verifySecret = verifyMainAdminSecret;

// ==================== HMAC SIGNED TOKENS (STUDENT & PROGRAM ADMIN) ====================

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(str) {
  const clean = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function getHmacSigningKey(env) {
  const rawSecret = String(env.SESSION_SIGNING_SECRET || env.ADMIN_SECRET || '').trim();
  if (!rawSecret) return null;
  const keyBytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`inonu-tip-hmac-signing-v1|${rawSecret}`),
  );
  return crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signHmacToken(prefix, payloadObj, env) {
  const key = await getHmacSigningKey(env);
  if (!key) return '';
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
  const signingInput = `${prefix}.${payloadB64}`;
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
}

async function verifyHmacToken(token, expectedPrefix, env) {
  const raw = String(token || '').trim();
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== expectedPrefix) return null;
  const key = await getHmacSigningKey(env);
  if (!key) return null;
  const signingInput = `${parts[0]}.${parts[1]}`;
  let sigBytes;
  try {
    sigBytes = base64UrlToBytes(parts[2]);
  } catch {
    return null;
  }
  const valid = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(signingInput));
  if (!valid) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
    if (!payload || typeof payload !== 'object') return null;
    if (Number(payload.exp) <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function extractBearerToken(request) {
  const auth = String(request.headers.get('Authorization') || '').trim();
  if (!auth.toLowerCase().startsWith('bearer ')) return '';
  return auth.slice(7).trim();
}

async function verifyStudentSessionToken(request, env, reqUrl = null, allowQueryParam = false) {
  const bearer = extractBearerToken(request);
  const queryTok = allowQueryParam && reqUrl ? String(reqUrl.searchParams.get('st') || '').trim() : '';
  const candidate = bearer.startsWith('st1.') ? bearer : queryTok.startsWith('st1.') ? queryTok : '';
  if (!candidate) return null;
  const payload = await verifyHmacToken(candidate, 'st1', env);
  if (!payload || payload.typ !== 'student' || !VALID_HEX32_RE.test(String(payload.sub || ''))) {
    return null;
  }
  return payload;
}

function getProgramAdminConfigForHash(accessCfg, authHash) {
  const cleanHash = String(authHash || '').trim().toLowerCase();
  const paCfg = accessCfg?.programAdmins && typeof accessCfg.programAdmins === 'object' ? accessCfg.programAdmins : null;
  if (!paCfg || !VALID_HEX32_RE.test(cleanHash)) return null;
  const trAdmins = Array.isArray(paCfg.trAdmins) ? paCfg.trAdmins : [];
  const enAdmins = Array.isArray(paCfg.enAdmins) ? paCfg.enAdmins : [];
  const inTr = trAdmins.some((e) => String(e?.authHash || '').trim().toLowerCase() === cleanHash);
  const inEn = enAdmins.some((e) => String(e?.authHash || '').trim().toLowerCase() === cleanHash);
  if (!inTr && !inEn) return null;
  const progs = [];
  if (inTr) progs.push('tr');
  if (inEn) progs.push('en');
  const permKeys = ['announcements', 'cancellations', 'materials', 'exams', 'overrides', 'extraLessons', 'polls', 'feedback'];
  const defaultPerms = {
    announcements: true,
    cancellations: true,
    materials: true,
    exams: true,
    overrides: true,
    extraLessons: true,
    polls: false,
    feedback: false,
  };
  const permissions = {};
  for (const k of permKeys) {
    const trAllow = inTr && (paCfg.trPermissions && typeof paCfg.trPermissions[k] === 'boolean' ? paCfg.trPermissions[k] : defaultPerms[k]);
    const enAllow = inEn && (paCfg.enPermissions && typeof paCfg.enPermissions[k] === 'boolean' ? paCfg.enPermissions[k] : defaultPerms[k]);
    permissions[k] = Boolean(trAllow || enAllow);
  }
  const sigParts = [];
  if (inTr && paCfg.trPasswordHash) sigParts.push(`tr:${String(paCfg.trPasswordHash).slice(0, 12)}`);
  if (inEn && paCfg.enPasswordHash) sigParts.push(`en:${String(paCfg.enPasswordHash).slice(0, 12)}`);
  return {
    progs,
    permissions,
    pwdSig: sigParts.join('|'),
    trPasswordHash: String(paCfg.trPasswordHash || ''),
    enPasswordHash: String(paCfg.enPasswordHash || ''),
  };
}

async function verifyProgramAdminToken(request, env, bundle) {
  const headerTok = String(request.headers.get('X-Program-Admin-Token') || '').trim();
  const bearerTok = extractBearerToken(request);
  const candidate = headerTok.startsWith('pa1.') ? headerTok : bearerTok.startsWith('pa1.') ? bearerTok : '';
  if (!candidate) return null;
  const payload = await verifyHmacToken(candidate, 'pa1', env);
  if (!payload || payload.typ !== 'program_admin' || !VALID_HEX32_RE.test(String(payload.sub || ''))) {
    return null;
  }
  const liveRole = getProgramAdminConfigForHash(bundle?.config?.access, payload.sub);
  if (!liveRole) return null;
  // Immediate revocation if password hash changed
  if (liveRole.pwdSig && payload.pwdSig && liveRole.pwdSig !== payload.pwdSig) {
    return null;
  }
  return {
    sub: payload.sub,
    progs: liveRole.progs,
    permissions: liveRole.permissions,
  };
}

const COLLECTION_PERMISSION_MAP = {
  announcements: 'announcements',
  cancelledLessons: 'cancellations',
  examCountdowns: 'exams',
  livePolls: 'polls',
  lessonOverrides: 'overrides',
  extraLessons: 'extraLessons',
  studentFeedback: 'feedback',
  quickLinks: null, // Main Admin only
  readStats: null, // Main Admin only
};

async function verifyScopedAdminAccess(request, env, bundle, scope = {}) {
  if (await verifyMainAdminSecret(request, env)) {
    return { ok: true, role: 'main_admin', progs: ['tr', 'en'] };
  }
  const pa = await verifyProgramAdminToken(request, env, bundle);
  if (!pa) {
    return { ok: false, status: 401, error: 'UNAUTHORIZED' };
  }
  const reqPerm = scope.permission || null;
  if (!reqPerm) {
    return { ok: false, status: 403, error: 'MAIN_ADMIN_ONLY' };
  }
  if (!pa.permissions[reqPerm]) {
    return { ok: false, status: 403, error: 'PERMISSION_DENIED' };
  }
  const targetProg = String(scope.targetProg || '').trim().toLowerCase();
  const managesBoth = pa.progs.includes('tr') && pa.progs.includes('en');
  if (targetProg === 'tr' || targetProg === 'en') {
    if (!pa.progs.includes(targetProg)) {
      return { ok: false, status: 403, error: 'PROGRAM_SCOPE_DENIED' };
    }
  } else if (scope.requireExplicitProgForSingle && !managesBoth) {
    return { ok: false, status: 403, error: 'PROGRAM_SCOPE_REQUIRED' };
  }
  return { ok: true, role: 'program_admin', progs: pa.progs, permissions: pa.permissions, sub: pa.sub };
}

async function getCachedAccessConfig(bucket, force = false) {
  const now = Date.now();
  if (!force && cachedAccessConfig !== null && now - cachedAccessConfigAt < 15_000) {
    return cachedAccessConfig;
  }
  const bundle = await readBundle(bucket);
  cachedAccessConfig = bundle?.config?.access && typeof bundle.config.access === 'object' ? bundle.config.access : {};
  cachedAccessConfigAt = now;
  return cachedAccessConfig;
}

function invalidateAccessConfigCache() {
  cachedAccessConfig = null;
  cachedAccessConfigAt = 0;
}

async function isStudentOrAdminAuthorized(request, env, bundle, reqUrl = null, allowQueryParam = false) {
  if (await verifyMainAdminSecret(request, env)) return true;
  if (await verifyProgramAdminToken(request, env, bundle)) return true;
  const studentPayload = await verifyStudentSessionToken(request, env, reqUrl, allowQueryParam);
  if (!studentPayload) return false;
  // Re-check if student was recently restricted by admin
  const meta = bundle?.config?.access?.studentMeta?.[studentPayload.sub];
  if (meta && meta.restricted) {
    const until = Number(meta.restrictedUntilMs) || 0;
    if (until === 0 || Date.now() < until) return false;
  }
  return true;
}

// ==================== WEB PUSH (PURE WEB CRYPTO RFC 8291 + ES256 VAPID) ====================

function isVapidConfigured(env) {
  const pub = String(env?.VAPID_PUBLIC_KEY || '').trim();
  const priv = String(env?.VAPID_PRIVATE_KEY || '').trim();
  return pub.length >= 80 && priv.length >= 40;
}

async function deriveVapidWrapKey(env) {
  const secret = String(env?.SESSION_SIGNING_SECRET || env?.ADMIN_SECRET || '').trim();
  if (!secret) return null;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`inonu-tip-vapid-wrap-v1|${secret}`),
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function getOrCreateVapidKeys(bucket, env) {
  const subject = String(env?.VAPID_SUBJECT || 'mailto:admin@inonu-tip.app').trim();
  // 1. Optional manual env override
  if (isVapidConfigured(env)) {
    return {
      publicKey: String(env.VAPID_PUBLIC_KEY || '').trim(),
      privateKey: String(env.VAPID_PRIVATE_KEY || '').trim(),
      subject,
    };
  }
  // 2. Warm in-memory cache
  if (cachedVapidKeys?.publicKey && cachedVapidKeys?.privateKey) {
    return {
      publicKey: cachedVapidKeys.publicKey,
      privateKey: cachedVapidKeys.privateKey,
      subject,
    };
  }
  if (!bucket) return null;
  const wrapKey = await deriveVapidWrapKey(env);
  if (!wrapKey) return null;

  // 3. Load encrypted auto-generated keypair from protected R2 path (_db/vapid_keys_v1.json)
  const existing = await readJsonKey(bucket, DB_VAPID_KEYS_KEY, null);
  if (existing && typeof existing === 'object' && existing.publicKey && existing.iv && existing.cipher) {
    try {
      const iv = base64UrlToBytes(String(existing.iv));
      const cipher = base64UrlToBytes(String(existing.cipher));
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, wrapKey, cipher);
      const privateKey = new TextDecoder().decode(plainBuf).trim();
      const publicKey = String(existing.publicKey).trim();
      if (publicKey.length >= 80 && privateKey.length >= 40) {
        cachedVapidKeys = { publicKey, privateKey };
        return { publicKey, privateKey, subject };
      }
    } catch {
      // Secret rotated or corrupted record — regenerate below
    }
  }

  // 4. Auto-generate a fresh P-256 ECDSA VAPID keypair & persist encrypted in R2
  try {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const publicKey = bytesToBase64Url(rawPub);
    const jwkPriv = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const privateKey = String(jwkPriv?.d || '').trim();
    if (publicKey.length < 80 || privateKey.length < 40) return null;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      wrapKey,
      new TextEncoder().encode(privateKey),
    );
    await writeJsonKey(bucket, DB_VAPID_KEYS_KEY, {
      v: 1,
      publicKey,
      iv: bytesToBase64Url(iv),
      cipher: bytesToBase64Url(new Uint8Array(cipherBuf)),
      createdAtMs: Date.now(),
    });
    cachedVapidKeys = { publicKey, privateKey };
    return { publicKey, privateKey, subject };
  } catch {
    return null;
  }
}

function isSafePushEndpoint(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)
    ) {
      return false;
    }
    return u.href.length <= 2048;
  } catch {
    return false;
  }
}

async function hashPushEndpoint(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(endpoint || '')));
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function readPushSubscriptions(bucket) {
  const raw = await readJsonKey(bucket, DB_PUSH_SUBSCRIPTIONS_KEY, null);
  if (!raw || typeof raw !== 'object') {
    return { subscriptions: {}, history: [], scheduled: [], personalReminders: [], updatedAtMs: 0 };
  }
  return {
    subscriptions: raw.subscriptions && typeof raw.subscriptions === 'object' ? raw.subscriptions : {},
    history: Array.isArray(raw.history) ? raw.history.slice(0, 40) : [],
    scheduled: Array.isArray(raw.scheduled) ? raw.scheduled.slice(0, 40) : [],
    personalReminders: Array.isArray(raw.personalReminders) ? raw.personalReminders.slice(0, 1000) : [],
    updatedAtMs: Number(raw.updatedAtMs) || 0,
  };
}

async function writePushSubscriptions(bucket, store) {
  const entries = Object.entries(store.subscriptions || {});
  const trimmed = {};
  if (entries.length > 2000) {
    entries
      .sort((a, b) => (Number(b[1]?.updatedAtMs) || 0) - (Number(a[1]?.updatedAtMs) || 0))
      .slice(0, 2000)
      .forEach(([k, v]) => {
        trimmed[k] = v;
      });
  } else {
    for (const [k, v] of entries) trimmed[k] = v;
  }
  const now = Date.now();
  const cleanScheduled = (Array.isArray(store.scheduled) ? store.scheduled : [])
    .filter((item) => item && typeof item === 'object' && item.id && Number(item.scheduledForMs) > 0)
    .sort((a, b) => Number(a.scheduledForMs) - Number(b.scheduledForMs))
    .slice(0, 40);
  const cleanReminders = (Array.isArray(store.personalReminders) ? store.personalReminders : [])
    .filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        item.id &&
        item.subKey &&
        trimmed[item.subKey] &&
        Number(item.fireAtMs) > now - 24 * 60 * 60 * 1000,
    )
    .sort((a, b) => Number(a.fireAtMs) - Number(b.fireAtMs))
    .slice(0, 1000);
  const payload = {
    subscriptions: trimmed,
    history: Array.isArray(store.history) ? store.history.slice(0, 40) : [],
    scheduled: cleanScheduled,
    personalReminders: cleanReminders,
    updatedAtMs: now,
  };
  await writeJsonKey(bucket, DB_PUSH_SUBSCRIPTIONS_KEY, payload);
  return payload;
}

let lastDuePushCheckMs = 0;

const VALID_LAB_CODES = new Set(['1', '2', '1A', '1B', '2A', '2B']);
function normalizeLabCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return VALID_LAB_CODES.has(s) ? s : '';
}
function getLabParentCode(lab) {
  const n = normalizeLabCode(lab);
  if (n === '1' || n === '1A' || n === '1B') return '1';
  if (n === '2' || n === '2A' || n === '2B') return '2';
  return '';
}
function doesWorkerLabMatch(targetLab, studentLab) {
  const t = normalizeLabCode(targetLab);
  if (!t) return true;
  const s = normalizeLabCode(studentLab);
  if (!s) return true; // Keep legacy behavior for devices without a lab set
  if (t === s) return true;
  if (t === '1' || t === '2') return getLabParentCode(s) === t;
  return false;
}

async function executePushDeliveryToStore(store, vapid, opts) {
  const title = String(opts.title || '').trim().slice(0, 120);
  const message = String(opts.body || '').trim().slice(0, 320);
  const targetProg = opts.targetProg === 'tr' ? 'tr' : opts.targetProg === 'en' ? 'en' : '';
  const targetMbu = ['I', 'II', 'III', 'IV', 'V'].includes(String(opts.targetMbu || '').toUpperCase())
    ? String(opts.targetMbu).toUpperCase()
    : '';
  const targetLab = normalizeLabCode(opts.targetLab);
  const rawTargetSubIds = Array.isArray(opts.targetSubIds)
    ? opts.targetSubIds.map((x) => String(x || '').trim()).filter((x) => x.length >= 8 && x.length <= 64).slice(0, 100)
    : [];
  const targetSubIdSet = new Set(rawTargetSubIds);
  const isDirectTarget = targetSubIdSet.size > 0;
  const targetLabel = String(opts.targetLabel || '').trim().slice(0, 120);
  const validCategories = ['announcements', 'cancellations', 'overrides', 'polls', 'custom'];
  const category = validCategories.includes(String(opts.category || '')) ? String(opts.category) : 'custom';
  const urgency = opts.urgency === 'high' || category === 'cancellations' ? 'high' : 'normal';
  const rawUrl = String(opts.url || './').trim();
  const safeUrl = rawUrl.startsWith('./') || rawUrl.startsWith('/') || rawUrl.startsWith('#') ? rawUrl.slice(0, 200) : './';

  const allEntries = Object.entries(store.subscriptions || {});
  const targets = allEntries.filter(([subKey, s]) => {
    if (!s || !s.endpoint || !s.keys?.p256dh || !s.keys?.auth) return false;
    if (isDirectTarget) {
      return targetSubIdSet.has(subKey) || targetSubIdSet.has(String(s.id || ''));
    }
    if (targetProg && s.prog && s.prog !== targetProg) return false;
    if (targetMbu && s.mbu && s.mbu !== targetMbu) return false;
    if (targetLab && s.lab && !doesWorkerLabMatch(targetLab, s.lab)) return false;
    if (s.prefs && s.prefs[category] === false) return false;
    return true;
  });

  const payloadObj = {
    title,
    body: message,
    category,
    tag: `inonu-${category}-${Date.now()}`,
    url: safeUrl,
    sentAtMs: Date.now(),
  };

  let delivered = 0;
  let failed = 0;
  const expiredKeys = [];
  const batchSize = 20;
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async ([subKey, sub]) => {
        try {
          const res = await sendWebPushNotification(sub, payloadObj, vapid, urgency);
          return { subKey, ...res };
        } catch {
          return { subKey, ok: false, expired: false, status: 0 };
        }
      }),
    );
    for (const r of results) {
      if (r.ok) delivered += 1;
      else {
        failed += 1;
        if (r.expired) expiredKeys.push(r.subKey);
      }
    }
  }

  for (const k of expiredKeys) {
    delete store.subscriptions[k];
  }
  const histEntry = {
    id: `push_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    title,
    body: message,
    category,
    isDirectTarget,
    targetProg: isDirectTarget ? '' : targetProg,
    targetMbu: isDirectTarget ? '' : targetMbu,
    targetLab: isDirectTarget ? '' : targetLab,
    targetLabel: isDirectTarget ? (targetLabel || `Kişiye Özel (${targets.length})`) : '',
    url: safeUrl,
    targeted: targets.length,
    delivered,
    failed,
    pruned: expiredKeys.length,
    sentAtMs: Date.now(),
  };
  store.history = [histEntry, ...(store.history || [])].slice(0, 40);
  return { targeted: targets.length, delivered, failed, pruned: expiredKeys.length, entry: histEntry };
}

async function dispatchDueScheduledPushes(bucket, env, force = false) {
  const now = Date.now();
  if (!force && now - lastDuePushCheckMs < 45_000) return false;
  lastDuePushCheckMs = now;
  const store = await readPushSubscriptions(bucket);
  const dueScheduled = (store.scheduled || []).filter((item) => Number(item?.scheduledForMs) <= now);
  const dueReminders = (store.personalReminders || []).filter((item) => Number(item?.fireAtMs) <= now);
  if (!dueScheduled.length && !dueReminders.length) return false;

  const vapid = await getOrCreateVapidKeys(bucket, env);
  if (!vapid) return false;

  const dueSchedIds = new Set();
  for (const item of dueScheduled.slice(0, 6)) {
    dueSchedIds.add(item.id);
    try {
      await executePushDeliveryToStore(store, vapid, item);
    } catch {}
  }
  store.scheduled = (store.scheduled || []).filter((item) => !dueSchedIds.has(item.id));

  const dueRemIds = new Set();
  for (const rem of dueReminders.slice(0, 20)) {
    dueRemIds.add(`${rem.subKey}:${rem.id}`);
    const sub = store.subscriptions?.[rem.subKey];
    if (!sub || !sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) continue;
    try {
      const res = await sendWebPushNotification(
        sub,
        {
          title: String(rem.title || 'Ders Hatırlatıcısı').slice(0, 100),
          body: String(rem.body || '').slice(0, 240),
          category: 'reminder',
          tag: `inonu-rem-${rem.id}`,
          url: String(rem.url || './').startsWith('./') || String(rem.url || '').startsWith('/') ? String(rem.url) : './',
          sentAtMs: Date.now(),
        },
        vapid,
        'high',
      );
      if (res && res.expired) {
        delete store.subscriptions[rem.subKey];
      }
    } catch {}
  }
  store.personalReminders = (store.personalReminders || []).filter(
    (rem) => !dueRemIds.has(`${rem.subKey}:${rem.id}`),
  );

  await writePushSubscriptions(bucket, store);
  return true;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function signVapidJwt(endpointUrl, vapidKeys) {
  const pubB64 = String(vapidKeys?.publicKey || '').trim();
  const privB64 = String(vapidKeys?.privateKey || '').trim();
  const subject = String(vapidKeys?.subject || 'mailto:admin@inonu-tip.app').trim();
  const pubBytes = base64UrlToBytes(pubB64);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('INVALID_VAPID_PUBLIC_KEY');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToBase64Url(pubBytes.slice(1, 33)),
    y: bytesToBase64Url(pubBytes.slice(33, 65)),
    d: privB64,
    ext: true,
  };
  const privKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const origin = new URL(endpointUrl).origin;
  const headerB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ aud: origin, exp, sub: subject })));
  const unsigned = `${headerB64}.${payloadB64}`;
  const sigBuf = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, new TextEncoder().encode(unsigned));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return { jwt: `${unsigned}.${sigB64}`, publicKey: pubB64 };
}

async function encryptWebPushPayload(subscription, payloadString) {
  const uaPublic = base64UrlToBytes(subscription.keys.p256dh);
  const authSecret = base64UrlToBytes(subscription.keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length < 16) {
    throw new Error('INVALID_SUBSCRIPTION_KEYS');
  }

  // Generate ephemeral P-256 ECDH keypair
  const localKeyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', localKeyPair.publicKey));
  const peerKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, localKeyPair.privateKey, 256),
  );

  // RFC 8291 key derivation
  const enc = new TextEncoder();
  const prkKey = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1]));
  const ikm = await hmacSha256(prkKey, keyInfo);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacSha256(salt, ikm);
  const cekFull = await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])));
  const nonceFull = await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])));
  const cek = cekFull.slice(0, 16);
  const nonce = nonceFull.slice(0, 12);

  // Plaintext + final record delimiter 0x02
  const plainBytes = concatBytes(enc.encode(payloadString), new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, plainBytes),
  );

  // aes128gcm binary header: salt(16) || rs(4, BE=4096) || idlen(1=65) || asPublic(65) || ciphertext
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  return concatBytes(salt, rsBytes, new Uint8Array([asPublic.length]), asPublic, ciphertext);
}

async function sendWebPushNotification(subscription, payloadObj, vapidKeys, urgency = 'normal') {
  if (!isSafePushEndpoint(subscription?.endpoint)) {
    return { ok: false, expired: true, status: 400 };
  }
  const bodyBytes = await encryptWebPushPayload(subscription, JSON.stringify(payloadObj));
  const { jwt, publicKey } = await signVapidJwt(subscription.endpoint, vapidKeys);
  const resp = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'TTL': '86400',
      'Urgency': urgency === 'high' ? 'high' : 'normal',
      'Authorization': `vapid t=${jwt}, k=${publicKey}`,
    },
    body: bodyBytes,
  });
  const expired = resp.status === 404 || resp.status === 410;
  return { ok: resp.ok, expired, status: resp.status };
}

function isProtectedInternalKey(key) {
  return !key || key.includes('..') || key.startsWith('_meta/') || key.startsWith('_db/');
}

function sanitizeFileName(raw) {
  const trMap = {
    ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I',
    ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U',
  };
  const ascii = String(raw || 'ders-notu.pdf').replace(/[çÇğĞıİöÖşŞüÜ]/g, (ch) => trMap[ch] || ch);
  const clean = ascii
    .replace(/[^a-zA-Z0-9._ -]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 100);
  if (!clean) return 'ders-notu.pdf';
  return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
}

function buildContentDisposition(rawName, forceAttachment = false) {
  const utf8Clean = String(rawName || 'ders-notu.pdf')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  const utf8Final = utf8Clean
    ? (utf8Clean.toLowerCase().endsWith('.pdf') ? utf8Clean : `${utf8Clean}.pdf`)
    : 'ders-notu.pdf';
  const asciiFallback = sanitizeFileName(utf8Final);
  const encodedUtf8 = encodeURIComponent(utf8Final).replace(/['()]/g, escape).replace(/\*/g, '%2A');
  const dispType = forceAttachment ? 'attachment' : 'inline';
  return `${dispType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function extractR2Key(urlParam, nameParam) {
  if (urlParam) {
    try {
      const u = new URL(urlParam);
      const key = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      if (key && !key.includes('..')) return key;
    } catch {
      // ignore invalid URL
    }
  }
  if (nameParam) {
    const key = decodeURIComponent(String(nameParam)).replace(/^\/+/, '');
    if (key && !key.includes('..')) return key;
  }
  return '';
}

async function readJsonKey(bucket, key, fallback) {
  try {
    const obj = await bucket.get(key);
    if (!obj) return fallback;
    const parsed = await obj.json();
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

async function writeJsonKey(bucket, key, payload) {
  await bucket.put(key, JSON.stringify(payload), {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
    },
  });
}

function createEmptyBundle() {
  return {
    config: {
      access: null,
      emergencyBanner: null,
      maintenance: null,
    },
    announcements: {},
    cancelledLessons: {},
    examCountdowns: {},
    livePolls: {},
    lessonOverrides: {},
    extraLessons: {},
    quickLinks: {},
    studentFeedback: {},
    foodRatings: {},
    readStats: {},
    campusSpots: {},
    updatedAtMs: 0,
  };
}

async function readBundle(bucket) {
  const raw = await readJsonKey(bucket, DB_BUNDLE_KEY, null);
  const base = createEmptyBundle();
  if (!raw || typeof raw !== 'object') return base;
  const cfg = raw.config && typeof raw.config === 'object' ? raw.config : {};
  return {
    config: {
      access: cfg.access && typeof cfg.access === 'object' ? cfg.access : null,
      emergencyBanner: cfg.emergencyBanner && typeof cfg.emergencyBanner === 'object' ? cfg.emergencyBanner : null,
      maintenance: cfg.maintenance && typeof cfg.maintenance === 'object' ? cfg.maintenance : null,
    },
    announcements: raw.announcements && typeof raw.announcements === 'object' ? raw.announcements : {},
    cancelledLessons: raw.cancelledLessons && typeof raw.cancelledLessons === 'object' ? raw.cancelledLessons : {},
    examCountdowns: raw.examCountdowns && typeof raw.examCountdowns === 'object' ? raw.examCountdowns : {},
    livePolls: raw.livePolls && typeof raw.livePolls === 'object' ? raw.livePolls : {},
    lessonOverrides: raw.lessonOverrides && typeof raw.lessonOverrides === 'object' ? raw.lessonOverrides : {},
    extraLessons: raw.extraLessons && typeof raw.extraLessons === 'object' ? raw.extraLessons : {},
    quickLinks: raw.quickLinks && typeof raw.quickLinks === 'object' ? raw.quickLinks : {},
    studentFeedback: raw.studentFeedback && typeof raw.studentFeedback === 'object' ? raw.studentFeedback : {},
    foodRatings: raw.foodRatings && typeof raw.foodRatings === 'object' ? raw.foodRatings : {},
    readStats: raw.readStats && typeof raw.readStats === 'object' ? raw.readStats : {},
    campusSpots: raw.campusSpots && typeof raw.campusSpots === 'object' ? raw.campusSpots : {},
    updatedAtMs: Number(raw.updatedAtMs) || 0,
  };
}

async function writeBundle(bucket, bundle) {
  const next = {
    ...bundle,
    updatedAtMs: Date.now(),
  };
  await writeJsonKey(bucket, DB_BUNDLE_KEY, next);
  return next;
}

async function readMaterialsIndex(bucket) {
  try {
    const obj = await bucket.get(MATERIALS_META_KEY);
    if (!obj) {
      return { items: [], deletedIds: [], updatedAtMs: 0 };
    }
    const parsed = await obj.json();
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    const deletedIds = Array.isArray(parsed?.deletedIds)
      ? parsed.deletedIds.filter((id) => typeof id === 'string' && VALID_ID_RE.test(id))
      : [];
    return {
      items,
      deletedIds,
      updatedAtMs: Number(parsed?.updatedAtMs) || 0,
    };
  } catch {
    return { items: [], deletedIds: [], updatedAtMs: 0 };
  }
}

async function writeMaterialsIndex(bucket, data) {
  const payload = {
    items: Array.isArray(data.items) ? data.items.slice(-500) : [],
    deletedIds: Array.isArray(data.deletedIds) ? Array.from(new Set(data.deletedIds)).slice(-500) : [],
    updatedAtMs: Date.now(),
  };
  await writeJsonKey(bucket, MATERIALS_META_KEY, payload);
  return payload;
}

function normalizeMaterialRecord(raw) {
  const id = String(raw?.id || '').trim();
  const date = String(raw?.date || '').trim().slice(0, 20);
  const title = String(raw?.title || '').trim().slice(0, 140);
  if (!VALID_ID_RE.test(id) || date.length < 8 || !title) {
    return null;
  }
  const progRaw = String(raw?.targetProg || '').trim().toLowerCase();
  const targetProg = progRaw === 'en' ? 'en' : progRaw === 'tr' ? 'tr' : '';
  const now = Date.now();
  return {
    id,
    date,
    slotNo: Math.max(1, Math.min(20, Math.round(Number(raw?.slotNo) || 1))),
    targetProg,
    title,
    sourceType: String(raw?.sourceType || 'url').trim().slice(0, 16) || 'url',
    pdfUrl: String(raw?.pdfUrl || '').trim().slice(0, 2048),
    pdfName: String(raw?.pdfName || '').trim().slice(0, 200),
    chunkCount: Math.max(0, Math.min(80, Math.round(Number(raw?.chunkCount) || 0))),
    fileSize: Math.max(0, Math.min(300_000_000, Math.round(Number(raw?.fileSize) || 0))),
    createdAtMs: Math.max(1, Math.floor(Number(raw?.createdAtMs) || now)),
    updatedAtMs: Math.max(1, Math.floor(Number(raw?.updatedAtMs) || now)),
  };
}

function studyRoomKey(roomId) {
  return `_db/study_room_${roomId}.json`;
}

async function readStudyRoomsIndex(bucket) {
  const raw = await readJsonKey(bucket, DB_STUDY_ROOMS_INDEX_KEY, { rooms: {}, updatedAtMs: 0 });
  const rooms = raw && typeof raw.rooms === 'object' && raw.rooms ? raw.rooms : {};
  return { rooms, updatedAtMs: Number(raw?.updatedAtMs) || 0 };
}

async function writeStudyRoomsIndex(bucket, rooms) {
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  const pruned = {};
  for (const [id, r] of Object.entries(rooms)) {
    if (!r || typeof r !== 'object') continue;
    const updated = Number(r.updatedAtMs) || 0;
    const count = Number(r.activeCount) || 0;
    if (updated >= cutoff || count > 0) {
      pruned[id] = r;
    }
  }
  const payload = { rooms: pruned, updatedAtMs: Date.now() };
  await writeJsonKey(bucket, DB_STUDY_ROOMS_INDEX_KEY, payload);
  return payload;
}

async function parseJsonBody(request) {
  try {
    const raw = await request.text();
    if (!raw) return null;
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object') return null;
    return body;
  } catch {
    return null;
  }
}

let cachedBlockedStore = null;
let cachedBlockedStoreAtMs = 0;

function getClientNetworkMeta(request) {
  const cfIp = String(request.headers.get('CF-Connecting-IP') || '').trim();
  const xff = String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim();
  const rawIp = cfIp || xff || '';
  const ip = VALID_IP_RE.test(rawIp) ? rawIp.slice(0, 64) : '';
  const cf = request.cf && typeof request.cf === 'object' ? request.cf : {};
  const city = String(cf.city || '').trim().slice(0, 60);
  const region = String(cf.region || '').trim().slice(0, 60);
  const country = String(cf.country || '').trim().slice(0, 12);
  const postalCode = String(cf.postalCode || '').trim().slice(0, 20);
  const timezone = String(cf.timezone || '').trim().slice(0, 60);
  const isp = String(cf.asOrganization || '').trim().slice(0, 80);
  const asnNum = Number(cf.asn);
  const asn = Number.isFinite(asnNum) && asnNum > 0 ? `AS${Math.floor(asnNum)}` : '';
  const rawLat = Number(cf.latitude);
  const rawLon = Number(cf.longitude);
  const hasCoords =
    cf.latitude !== undefined &&
    cf.latitude !== null &&
    cf.latitude !== '' &&
    cf.longitude !== undefined &&
    cf.longitude !== null &&
    cf.longitude !== '' &&
    Number.isFinite(rawLat) &&
    Number.isFinite(rawLon) &&
    Math.abs(rawLat) <= 90 &&
    Math.abs(rawLon) <= 180 &&
    (rawLat !== 0 || rawLon !== 0);
  const lat = hasCoords ? Number(rawLat.toFixed(5)) : null;
  const lon = hasCoords ? Number(rawLon.toFixed(5)) : null;
  const ua = String(request.headers.get('User-Agent') || '').trim().slice(0, 280);
  const geoParts = [];
  if (city) geoParts.push(city);
  if (region && region.toLowerCase() !== city.toLowerCase()) geoParts.push(region);
  if (country) geoParts.push(country);
  return {
    ip,
    city,
    region,
    country,
    postalCode,
    timezone,
    lat,
    lon,
    geoLabel: geoParts.join(', '),
    isp,
    asn,
    ua,
  };
}

function getRequestDeviceId(request, reqUrl) {
  const fromHdr = String(request.headers.get('X-Device-Id') || '').trim().toLowerCase();
  if (VALID_HEX32_RE.test(fromHdr)) return fromHdr;
  const fromQuery = String(reqUrl?.searchParams?.get('deviceId') || '').trim().toLowerCase();
  if (VALID_HEX32_RE.test(fromQuery)) return fromQuery;
  return '';
}

function getRequestDeviceFp(request, reqUrl, body = null) {
  const fromBody = String(body?.deviceFp || body?.fp || '').trim().toLowerCase();
  if (VALID_FP_RE.test(fromBody)) return fromBody;
  const fromHdr = String(request.headers.get('X-Device-Fp') || '').trim().toLowerCase();
  if (VALID_FP_RE.test(fromHdr)) return fromHdr;
  const fromQuery = String(reqUrl?.searchParams?.get('fp') || '').trim().toLowerCase();
  if (VALID_FP_RE.test(fromQuery)) return fromQuery;
  return '';
}

function getRequestHwKey(request, reqUrl, body = null) {
  const fromBody = String(body?.hwKey || body?.hw || '').trim().toLowerCase();
  if (VALID_HW_RE.test(fromBody)) return fromBody;
  const fromHdr = String(request.headers.get('X-Device-Hw') || '').trim().toLowerCase();
  if (VALID_HW_RE.test(fromHdr)) return fromHdr;
  const fromQuery = String(reqUrl?.searchParams?.get('hw') || '').trim().toLowerCase();
  if (VALID_HW_RE.test(fromQuery)) return fromQuery;
  return '';
}

function getRequestGpuChip(request, reqUrl, body = null) {
  const fromBody = String(body?.gpuChip || body?.gpu || '').trim().toLowerCase();
  if (VALID_GPU_RE.test(fromBody)) return fromBody;
  const fromHdr = String(request.headers.get('X-Device-Gpu') || '').trim().toLowerCase();
  if (VALID_GPU_RE.test(fromHdr)) return fromHdr;
  const fromQuery = String(reqUrl?.searchParams?.get('gpu') || '').trim().toLowerCase();
  if (VALID_GPU_RE.test(fromQuery)) return fromQuery;
  return '';
}

function expandIpv6Prefix48(ip) {
  const clean = String(ip || '').split('%')[0].trim().toLowerCase();
  if (!clean.includes(':')) return '';
  const halves = clean.split('::');
  if (halves.length > 2) return '';
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return '';
  const full = [...left, ...Array(missing).fill('0'), ...right].map((g) => g.padStart(4, '0'));
  return full.slice(0, 3).join(':');
}

function isSameSubnet(ipA, ipB) {
  if (!ipA || !ipB) return false;
  if (ipA === ipB) return true;
  if (ipA.includes('.') && ipB.includes('.') && !ipA.includes(':') && !ipB.includes(':')) {
    const a = ipA.split('.');
    const b = ipB.split('.');
    return a.length === 4 && b.length === 4 && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }
  if (ipA.includes(':') && ipB.includes(':')) {
    const pA = expandIpv6Prefix48(ipA);
    const pB = expandIpv6Prefix48(ipB);
    return Boolean(pA && pB && pA === pB);
  }
  return false;
}

function isGenericMobileGpu(gpuChip) {
  return !gpuChip || gpuChip === 'applegpu';
}

function pruneExpiredBlocks(raw, nowMs = Date.now()) {
  const devices = {};
  const ips = {};
  const commands = {};
  const rawDevs = raw?.devices && typeof raw.devices === 'object' ? raw.devices : {};
  const rawIps = raw?.ips && typeof raw.ips === 'object' ? raw.ips : {};
  const rawCmds = raw?.commands && typeof raw.commands === 'object' ? raw.commands : {};
  for (const [k, rule] of Object.entries(rawDevs)) {
    if (!rule || typeof rule !== 'object' || !VALID_HEX32_RE.test(k)) continue;
    const until = Number(rule.untilMs) || 0;
    if (until > 0 && nowMs >= until) continue;
    devices[k] = rule;
  }
  for (const [k, rule] of Object.entries(rawIps)) {
    if (!rule || typeof rule !== 'object' || !VALID_IP_RE.test(k)) continue;
    const until = Number(rule.untilMs) || 0;
    if (until > 0 && nowMs >= until) continue;
    ips[k] = rule;
  }
  for (const [k, cmd] of Object.entries(rawCmds)) {
    if (!cmd || typeof cmd !== 'object' || !VALID_HEX32_RE.test(k)) continue;
    const exp = Number(cmd.expiresAtMs) || 0;
    if (exp > 0 && nowMs >= exp) continue;
    commands[k] = cmd;
  }
  return {
    devices,
    ips,
    commands,
    honeypotAutoBlock: Boolean(raw?.honeypotAutoBlock),
    updatedAtMs: Number(raw?.updatedAtMs) || 0,
  };
}

async function readBlockedDevices(bucket, force = false) {
  const now = Date.now();
  if (!force && cachedBlockedStore && now - cachedBlockedStoreAtMs < 1_000) {
    return pruneExpiredBlocks(cachedBlockedStore, now);
  }
  const raw = await readJsonKey(bucket, DB_BLOCKED_DEVICES_KEY, { devices: {}, ips: {}, commands: {}, honeypotAutoBlock: false, updatedAtMs: 0 });
  const normalized = pruneExpiredBlocks(raw, now);
  cachedBlockedStore = normalized;
  cachedBlockedStoreAtMs = now;
  return normalized;
}

async function writeBlockedDevices(bucket, data) {
  const now = Date.now();
  const payload = {
    ...pruneExpiredBlocks(data, now),
    updatedAtMs: now,
  };
  await writeJsonKey(bucket, DB_BLOCKED_DEVICES_KEY, payload);
  cachedBlockedStore = payload;
  cachedBlockedStoreAtMs = now;
  return payload;
}

function evaluateDeviceBlock(blockedStore, deviceId, clientIp, nowMs = Date.now(), deviceFp = '', hwMeta = {}) {
  if (deviceId && blockedStore.devices[deviceId]) {
    const rule = blockedStore.devices[deviceId];
    const until = Number(rule.untilMs) || 0;
    if (!until || nowMs < until) {
      return {
        blocked: true,
        scope: 'device',
        incognitoMatched: false,
        matchReason: 'device_id',
        parentRule: null,
        blockInfo: {
          scope: 'device',
          deviceId,
          reason: String(rule.reason || '').slice(0, 240),
          untilMs: until,
          blockedAtMs: Number(rule.blockedAtMs) || 0,
        },
      };
    }
  }
  if (clientIp && blockedStore.ips[clientIp]) {
    const rule = blockedStore.ips[clientIp];
    const until = Number(rule.untilMs) || 0;
    if (!until || nowMs < until) {
      return {
        blocked: true,
        scope: 'ip',
        incognitoMatched: false,
        matchReason: 'ip',
        parentRule: null,
        blockInfo: {
          scope: 'ip',
          ip: clientIp,
          reason: String(rule.reason || '').slice(0, 240),
          untilMs: until,
          blockedAtMs: Number(rule.blockedAtMs) || 0,
        },
      };
    }
  }

  const hwKey = VALID_HW_RE.test(String(hwMeta?.hwKey || '')) ? String(hwMeta.hwKey) : '';
  const gpuChip = VALID_GPU_RE.test(String(hwMeta?.gpuChip || '')) ? String(hwMeta.gpuChip) : '';
  const city = String(hwMeta?.city || '').trim().toLowerCase();
  const asn = String(hwMeta?.asn || '').trim();
  const timezone = String(hwMeta?.timezone || '').trim();

  if ((deviceFp || hwKey || gpuChip) && clientIp) {
    for (const rule of Object.values(blockedStore.devices || {})) {
      if (!rule || typeof rule !== 'object' || rule.incognitoGuard === false) continue;
      const until = Number(rule.untilMs) || 0;
      if (until > 0 && nowMs >= until) continue;

      const knownIps = Array.isArray(rule.knownIps) ? rule.knownIps : [];
      const sameExactIp = Boolean(rule.lastIp === clientIp || knownIps.includes(clientIp));
      const sameSubnet = Boolean((rule.lastIp && isSameSubnet(rule.lastIp, clientIp)) || knownIps.some((k) => isSameSubnet(k, clientIp)));
      const ruleCity = String(rule.city || '').trim().toLowerCase();
      const sameCity = Boolean(city && ruleCity && city === ruleCity);
      const sameAsn = Boolean(asn && rule.asn && asn === rule.asn);
      const sameTz = Boolean(timezone && rule.timezone && timezone === rule.timezone);

      const ruleFp = String(rule.deviceFp || '').trim().toLowerCase();
      const fpMatched = Boolean(deviceFp && VALID_FP_RE.test(deviceFp) && ruleFp && ruleFp === deviceFp);
      if (fpMatched && (sameExactIp || (sameSubnet && (sameCity || sameAsn)))) {
        return {
          blocked: true,
          scope: 'device',
          incognitoMatched: true,
          matchReason: 'incognito',
          parentRule: rule,
          blockInfo: {
            scope: 'device',
            deviceId: deviceId || String(rule.deviceId || ''),
            reason: String(rule.reason || '').slice(0, 240),
            untilMs: until,
            blockedAtMs: Number(rule.blockedAtMs) || 0,
          },
        };
      }

      const ruleHw = String(rule.hwKey || '').trim().toLowerCase();
      const ruleGpu = String(rule.gpuChip || '').trim().toLowerCase();
      const hwMatched = Boolean(hwKey && ruleHw && hwKey === ruleHw);
      const specificGpuMatched = Boolean(gpuChip && !isGenericMobileGpu(gpuChip) && ruleGpu && gpuChip === ruleGpu);

      if (
        (hwMatched && (sameExactIp || (sameSubnet && (sameCity || sameAsn || specificGpuMatched)) || (specificGpuMatched && sameAsn && sameCity))) ||
        (specificGpuMatched && sameExactIp && rule.platform && rule.platform !== 'desktop' && (sameTz || !timezone || !rule.timezone))
      ) {
        return {
          blocked: true,
          scope: 'device',
          incognitoMatched: true,
          matchReason: 'cross_browser',
          parentRule: rule,
          blockInfo: {
            scope: 'device',
            deviceId: deviceId || String(rule.deviceId || ''),
            reason: String(rule.reason || '').slice(0, 240),
            untilMs: until,
            blockedAtMs: Number(rule.blockedAtMs) || 0,
          },
        };
      }
    }
  }
  return { blocked: false, scope: '', incognitoMatched: false, matchReason: '', parentRule: null, blockInfo: null };
}

async function ensureIncognitoBlockRecorded(bucket, blockedStore, deviceId, blockMatch, clientIp, deviceFp, hwMeta = {}) {
  if (!blockMatch?.incognitoMatched || !blockMatch?.parentRule) return;
  if (!VALID_HEX32_RE.test(deviceId) || blockedStore.devices[deviceId]) return;
  const parent = blockMatch.parentRule;
  const known = Array.from(
    new Set([clientIp, parent.lastIp, ...(Array.isArray(parent.knownIps) ? parent.knownIps : [])].filter((x) => VALID_IP_RE.test(String(x || '')))),
  ).slice(0, 8);
  const tag = blockMatch.matchReason === 'cross_browser' ? 'Farklı Tarayıcı' : 'Gizli Sekme';
  const baseLabel = String(parent.deviceLabel || 'Cihaz').replace(/\s*\((?:Gizli Sekme|Farklı Tarayıcı)\)$/i, '').trim() || 'Cihaz';
  blockedStore.devices[deviceId] = {
    deviceId,
    parentDeviceId: String(parent.parentDeviceId || parent.deviceId || ''),
    deviceLabel: `${baseLabel} (${tag})`.slice(0, 120),
    lastStudentName: String(parent.lastStudentName || '').slice(0, 100),
    lastMaskedId: String(parent.lastMaskedId || '').slice(0, 32),
    lastIp: clientIp || String(parent.lastIp || ''),
    knownIps: known,
    deviceFp: deviceFp || String(parent.deviceFp || ''),
    hwKey: String(hwMeta?.hwKey || parent.hwKey || ''),
    gpuChip: String(hwMeta?.gpuChip || parent.gpuChip || ''),
    platform: String(hwMeta?.platform || parent.platform || ''),
    city: String(hwMeta?.city || parent.city || ''),
    asn: String(hwMeta?.asn || parent.asn || ''),
    timezone: String(hwMeta?.timezone || parent.timezone || ''),
    incognitoGuard: true,
    reason: String(parent.reason || '').slice(0, 240),
    untilMs: Number(parent.untilMs) || 0,
    blockedAtMs: Date.now(),
    blockedBy: String(parent.blockedBy || `Otomatik ${tag} Koruması`).slice(0, 80),
    linkedIp: '',
  };
  await writeBlockedDevices(bucket, blockedStore);
}

async function readPresenceSessions(bucket) {
  const raw = await readJsonKey(bucket, DB_PRESENCE_SESSIONS_KEY, null);
  if (raw && typeof raw.sessions === 'object' && raw.sessions) {
    return { sessions: raw.sessions, updatedAtMs: Number(raw.updatedAtMs) || 0 };
  }
  // One-time seamless seed from legacy study-rooms/sys_analytics_v1 if new store is empty
  const legacy = await readJsonKey(bucket, studyRoomKey('sys_analytics_v1'), null);
  const seeded = {};
  if (legacy && legacy.members && typeof legacy.members === 'object') {
    for (const [k, m] of Object.entries(legacy.members)) {
      if (!m || typeof m !== 'object' || !VALID_HEX32_RE.test(k)) continue;
      const lastSeen = Math.max(0, Math.floor(Number(m.updatedAtMs || m.lastSeenAtMs || 0)));
      if (!lastSeen) continue;
      seeded[k] = {
        id: k,
        personKey: String(m.personKey || `d_${k.slice(0, 24)}`).slice(0, 48),
        role: m.role === 'admin' ? 'admin' : m.role === 'program_admin' ? 'program_admin' : m.role === 'student' ? 'student' : 'guest',
        studentHash: String(m.studentHash || '').slice(0, 32),
        studentName: String(m.studentName || '').slice(0, 100),
        maskedId: String(m.maskedId || '').slice(0, 32),
        last4: String(m.last4 || '').slice(0, 4),
        prog: m.prog === 'en' ? 'en' : m.prog === 'tr' ? 'tr' : '',
        mbu: String(m.mbu || '').slice(0, 8),
        lab: String(m.lab || '').slice(0, 4),
        platform: m.platform === 'ios' ? 'ios' : m.platform === 'android' ? 'android' : 'desktop',
        deviceBrandModel: String(m.deviceBrandModel || '').slice(0, 120),
        osVersion: String(m.osVersion || '').slice(0, 48),
        browser: String(m.browser || '').slice(0, 64),
        pwa: Boolean(m.pwa),
        screen: String(m.screen || '').slice(0, 32),
        lang: m.lang === 'en' ? 'en' : 'tr',
        tab: String(m.tab || 'other').slice(0, 16),
        deviceFp: String(m.deviceFp || '').slice(0, 32),
        lastIp: '',
        geoLabel: '',
        isp: '',
        ipHistory: [],
        recentLogins: [],
        userAgent: '',
        firstSeenAtMs: Math.max(0, Math.floor(Number(m.firstSeenAtMs || lastSeen))),
        sessionStartedAtMs: lastSeen,
        lastSeenAtMs: lastSeen,
        visitCount: Math.max(1, Math.floor(Number(m.visitCount) || 1)),
      };
    }
  }
  return { sessions: seeded, updatedAtMs: Date.now() };
}

async function writePresenceSessions(bucket, sessionsMap, blockedDevicesMap = {}) {
  const now = Date.now();
  const guestCutoff = now - 45 * 24 * 60 * 60 * 1000;
  const studentCutoff = now - 120 * 24 * 60 * 60 * 1000;
  const list = Object.values(sessionsMap || {}).filter((s) => {
    if (!s || !VALID_HEX32_RE.test(String(s.id || ''))) return false;
    if (blockedDevicesMap[s.id]) return true;
    const cutoff = s.studentHash ? studentCutoff : guestCutoff;
    return (Number(s.lastSeenAtMs) || 0) >= cutoff;
  });
  list.sort((a, b) => (Number(b.lastSeenAtMs) || 0) - (Number(a.lastSeenAtMs) || 0));
  const kept = {};
  for (const item of list.slice(0, 400)) {
    kept[item.id] = item;
  }
  const payload = { sessions: kept, updatedAtMs: now };
  await writeJsonKey(bucket, DB_PRESENCE_SESSIONS_KEY, payload);
  return payload;
}

async function checkPublicWriteNotBlocked(request, env, reqUrl) {
  const deviceId = getRequestDeviceId(request, reqUrl);
  const deviceFp = getRequestDeviceFp(request, reqUrl);
  const hwKey = getRequestHwKey(request, reqUrl);
  const gpuChip = getRequestGpuChip(request, reqUrl);
  const net = getClientNetworkMeta(request);
  const blockedStore = await readBlockedDevices(env.MY_BUCKET);
  const hwMeta = { hwKey, gpuChip, city: net.city, asn: net.asn, timezone: net.timezone };
  const match = evaluateDeviceBlock(blockedStore, deviceId, net.ip, Date.now(), deviceFp, hwMeta);
  if (!match.blocked) return null;
  if (await verifySecret(request, env)) return null;
  if (match.incognitoMatched && deviceId) {
    await ensureIncognitoBlockRecorded(env.MY_BUCKET, blockedStore, deviceId, match, net.ip, deviceFp, hwMeta).catch(() => {});
  }
  return makeJsonResponse({ ok: false, error: 'DEVICE_BLOCKED', blockInfo: match.blockInfo }, 403, getCorsHeaders(request, env));
}

function safeDecodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

async function handleStoreApi(request, env, reqUrl, subPath, cors = {}) {
  const bucket = env.MY_BUCKET;
  const method = request.method;
  const parts = subPath.split('/').filter(Boolean).map((p) => safeDecodeSegment(p));
  const corsHeaders = () => cors;
  const jsonResponse = (payload, status = 200, extraHeaders = {}) => makeJsonResponse(payload, status, cors, extraHeaders);

  // ==================== SIGNED SESSIONS (STUDENT & PROGRAM ADMIN) ====================
  // POST /api/store/student-session -> Mint short-lived HMAC-SHA256 student session token
  if (method === 'POST' && parts.length === 1 && parts[0] === 'student-session') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const authHash = String(body.authHash || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(authHash)) {
      return jsonResponse({ ok: false, error: 'INVALID_STUDENT_HASH' }, 400);
    }
    const bundle = await readBundle(bucket);
    const meta = bundle?.config?.access?.studentMeta?.[authHash];
    if (meta && meta.restricted) {
      const until = Number(meta.restrictedUntilMs) || 0;
      if (until === 0 || Date.now() < until) {
        return jsonResponse({ ok: false, error: 'STUDENT_RESTRICTED' }, 403);
      }
    }
    const now = Date.now();
    const exp = now + STUDENT_SESSION_TTL_MS;
    const prog = body.prog === 'en' ? 'en' : body.prog === 'tr' ? 'tr' : '';
    const group = ['I', 'II', 'III', 'IV', 'V'].includes(String(body.group || '').toUpperCase())
      ? String(body.group).toUpperCase()
      : '';
    const last4 = String(body.last4 || '').replace(/[^0-9]/g, '').slice(-4);
    const token = await signHmacToken('st1', { typ: 'student', sub: authHash, prog, group, last4, iat: now, exp }, env);
    if (!token) {
      return jsonResponse({ ok: false, error: 'SIGNING_NOT_CONFIGURED' }, 503);
    }
    return jsonResponse({ ok: true, token, expiresAtMs: exp });
  }

  // POST /api/store/program-admin-session -> Verify program admin credentials server-side & mint scoped role token
  if (method === 'POST' && parts.length === 1 && parts[0] === 'program-admin-session') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const authHash = String(body.authHash || '').trim().toLowerCase();
    const trHash = String(body.trPasswordHash || (body.prog === 'tr' ? body.passwordHash : '') || '').trim().toLowerCase();
    const enHash = String(body.enPasswordHash || (body.prog === 'en' ? body.passwordHash : '') || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(authHash)) {
      return jsonResponse({ ok: false, error: 'INVALID_AUTH_HASH' }, 400);
    }
    const bundle = await readBundle(bucket);
    const roleCfg = getProgramAdminConfigForHash(bundle?.config?.access, authHash);
    if (!roleCfg) {
      return jsonResponse({ ok: false, error: 'NOT_PROGRAM_ADMIN' }, 403);
    }
    let matched = false;
    if (roleCfg.progs.includes('tr') && roleCfg.trPasswordHash && trHash) {
      if (timingSafeEqualStr(trHash, roleCfg.trPasswordHash.toLowerCase())) matched = true;
    }
    if (!matched && roleCfg.progs.includes('en') && roleCfg.enPasswordHash && enHash) {
      if (timingSafeEqualStr(enHash, roleCfg.enPasswordHash.toLowerCase())) matched = true;
    }
    if (!matched) {
      return jsonResponse({ ok: false, error: 'INVALID_CREDENTIALS' }, 401);
    }
    const now = Date.now();
    const exp = now + PROGRAM_ADMIN_TOKEN_TTL_MS;
    const token = await signHmacToken(
      'pa1',
      {
        typ: 'program_admin',
        sub: authHash,
        progs: roleCfg.progs,
        perms: roleCfg.permissions,
        pwdSig: roleCfg.pwdSig,
        iat: now,
        exp,
      },
      env,
    );
    if (!token) {
      return jsonResponse({ ok: false, error: 'SIGNING_NOT_CONFIGURED' }, 503);
    }
    return jsonResponse({
      ok: true,
      token,
      progs: roleCfg.progs,
      permissions: roleCfg.permissions,
      pwdSig: roleCfg.pwdSig,
      expiresAtMs: exp,
    });
  }

  // ==================== WEB PUSH NOTIFICATIONS ====================
  // GET /api/store/push/public-key -> Return VAPID public key & readiness
  if ((method === 'GET' || method === 'HEAD') && parts.length === 2 && parts[0] === 'push' && parts[1] === 'public-key') {
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const vapid = await getOrCreateVapidKeys(bucket, env);
    return jsonResponse({
      ok: true,
      enabled: Boolean(vapid),
      publicKey: vapid ? vapid.publicKey : '',
    });
  }

  // POST /api/store/push/subscribe -> Register or update a device push subscription
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'subscribe') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const sub = body.subscription && typeof body.subscription === 'object' ? body.subscription : null;
    const endpoint = String(sub?.endpoint || '').trim();
    const p256dh = String(sub?.keys?.p256dh || '').trim();
    const auth = String(sub?.keys?.auth || '').trim();
    if (!isSafePushEndpoint(endpoint) || p256dh.length < 40 || auth.length < 16) {
      return jsonResponse({ ok: false, error: 'INVALID_SUBSCRIPTION' }, 400);
    }
    const subKey = await hashPushEndpoint(endpoint);
    const prog = body.prog === 'en' ? 'en' : body.prog === 'tr' ? 'tr' : '';
    const mbu = ['I', 'II', 'III', 'IV', 'V'].includes(String(body.mbu || '').toUpperCase())
      ? String(body.mbu).toUpperCase()
      : '';
    const lab = normalizeLabCode(body.lab);
    const studentHash = VALID_HEX32_RE.test(String(body.studentHash || '').trim().toLowerCase())
      ? String(body.studentHash).trim().toLowerCase()
      : '';
    const studentName = String(body.studentName || '').trim().slice(0, 80);
    const rawLast4 = String(body.studentLast4 || '').replace(/\D+/g, '').slice(-4);
    const studentLast4 = rawLast4.length === 4 ? rawLast4 : '';
    const deviceLabel = String(body.deviceLabel || '').trim().slice(0, 80);
    const isStandalone = Boolean(body.isStandalone);
    const rawPrefs = body.prefs && typeof body.prefs === 'object' ? body.prefs : {};
    const prefs = {
      announcements: rawPrefs.announcements !== false,
      cancellations: rawPrefs.cancellations !== false,
      overrides: rawPrefs.overrides !== false,
      polls: rawPrefs.polls !== false,
      custom: rawPrefs.custom !== false,
    };
    const store = await readPushSubscriptions(bucket);
    const now = Date.now();
    const prev = store.subscriptions[subKey] || {};
    store.subscriptions[subKey] = {
      id: subKey,
      endpoint,
      keys: { p256dh, auth },
      prog,
      mbu,
      lab,
      studentHash: studentHash || prev.studentHash || '',
      studentName: studentName || prev.studentName || '',
      studentLast4: studentLast4 || prev.studentLast4 || '',
      deviceLabel: deviceLabel || prev.deviceLabel || '',
      isStandalone,
      prefs,
      deviceId: getRequestDeviceId(request, reqUrl) || String(prev.deviceId || ''),
      createdAtMs: Number(prev.createdAtMs) || now,
      updatedAtMs: now,
    };
    await writePushSubscriptions(bucket, store);
    return jsonResponse({ ok: true, id: subKey, updatedAtMs: now });
  }

  // POST /api/store/push/unsubscribe -> Remove a device push subscription
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'unsubscribe') {
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const endpoint = String(body.endpoint || '').trim();
    if (!endpoint) return jsonResponse({ ok: false, error: 'MISSING_ENDPOINT' }, 400);
    const subKey = await hashPushEndpoint(endpoint);
    const store = await readPushSubscriptions(bucket);
    if (store.subscriptions[subKey]) {
      delete store.subscriptions[subKey];
      await writePushSubscriptions(bucket, store);
    }
    return jsonResponse({ ok: true, removed: subKey });
  }

  // GET /api/store/push/inbox -> Public/student notification inbox (broadcasts filtered by prog/mbu/lab, never leaks direct private sends)
  if (method === 'GET' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'inbox') {
    await dispatchDueScheduledPushes(bucket, env, false).catch(() => {});
    const prog = reqUrl.searchParams.get('prog') === 'en' ? 'en' : reqUrl.searchParams.get('prog') === 'tr' ? 'tr' : '';
    const rawMbu = String(reqUrl.searchParams.get('mbu') || '').toUpperCase();
    const mbu = ['I', 'II', 'III', 'IV', 'V'].includes(rawMbu) ? rawMbu : '';
    const lab = normalizeLabCode(reqUrl.searchParams.get('lab'));

    const store = await readPushSubscriptions(bucket);
    const items = (store.history || [])
      .filter((h) => {
        if (!h || typeof h !== 'object') return false;
        if (h.isDirectTarget || (h.targetLabel && String(h.targetLabel).trim())) return false;
        if (prog && h.targetProg && h.targetProg !== prog) return false;
        if (mbu && h.targetMbu && h.targetMbu !== mbu) return false;
        if (lab && h.targetLab && !doesWorkerLabMatch(h.targetLab, lab)) return false;
        return true;
      })
      .slice(0, 30)
      .map((h) => ({
        id: String(h.id || ''),
        title: String(h.title || ''),
        body: String(h.body || ''),
        category: String(h.category || 'custom'),
        targetProg: String(h.targetProg || ''),
        targetMbu: String(h.targetMbu || ''),
        targetLab: String(h.targetLab || ''),
        url: String(h.url || './'),
        sentAtMs: Number(h.sentAtMs) || 0,
      }));
    return jsonResponse({ ok: true, items, serverTimeMs: Date.now() });
  }

  // POST /api/store/push/personal-reminder -> Device-bound personal lesson/exam reminder push registration
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'personal-reminder') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const endpoint = String(body.endpoint || '').trim();
    if (!isSafePushEndpoint(endpoint)) {
      return jsonResponse({ ok: false, error: 'INVALID_SUBSCRIPTION' }, 400);
    }
    const subKey = await hashPushEndpoint(endpoint);
    const store = await readPushSubscriptions(bucket);
    if (!store.subscriptions[subKey]) {
      return jsonResponse({ ok: false, error: 'SUBSCRIPTION_NOT_FOUND' }, 404);
    }
    const id = String(body.id || '').trim().slice(0, 80);
    const title = String(body.title || '').trim().slice(0, 100);
    const message = String(body.body || '').trim().slice(0, 240);
    const fireAtMs = Number(body.fireAtMs);
    const now = Date.now();
    if (!id || !title || !message || !Number.isFinite(fireAtMs) || fireAtMs < now - 60_000 || fireAtMs > now + 90 * 24 * 60 * 60 * 1000) {
      return jsonResponse({ ok: false, error: 'INVALID_REMINDER_PAYLOAD' }, 400);
    }
    const rawUrl = String(body.url || './').trim();
    const safeUrl = rawUrl.startsWith('./') || rawUrl.startsWith('/') || rawUrl.startsWith('#') ? rawUrl.slice(0, 160) : './';
    const existingForSub = (store.personalReminders || []).filter((r) => r.subKey === subKey && r.id !== id);
    if (existingForSub.length >= 20) {
      return jsonResponse({ ok: false, error: 'REMINDER_LIMIT_REACHED' }, 429);
    }
    store.personalReminders = [
      ...(store.personalReminders || []).filter((r) => !(r.subKey === subKey && r.id === id)),
      { id, subKey, title, body: message, url: safeUrl, fireAtMs, createdAtMs: now },
    ];
    await writePushSubscriptions(bucket, store);
    return jsonResponse({ ok: true, id, fireAtMs });
  }

  // POST /api/store/push/delete-personal-reminder -> Device-bound personal reminder removal
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'delete-personal-reminder') {
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const endpoint = String(body.endpoint || '').trim();
    const id = String(body.id || '').trim().slice(0, 80);
    if (!isSafePushEndpoint(endpoint) || !id) {
      return jsonResponse({ ok: false, error: 'INVALID_PAYLOAD' }, 400);
    }
    const subKey = await hashPushEndpoint(endpoint);
    const store = await readPushSubscriptions(bucket);
    const beforeLen = (store.personalReminders || []).length;
    store.personalReminders = (store.personalReminders || []).filter((r) => !(r.subKey === subKey && r.id === id));
    if (store.personalReminders.length !== beforeLen) {
      await writePushSubscriptions(bucket, store);
    }
    return jsonResponse({ ok: true, removed: id });
  }

  // GET /api/store/push/stats -> Main Admin only subscriber stats, device/user roster, scheduled queue & recent sends
  if (method === 'GET' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'stats') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    await dispatchDueScheduledPushes(bucket, env, true).catch(() => {});
    const [store, vapid, presenceStore] = await Promise.all([
      readPushSubscriptions(bucket),
      getOrCreateVapidKeys(bucket, env),
      readPresenceSessions(bucket).catch(() => ({ sessions: {} })),
    ]);
    const list = Object.values(store.subscriptions || {});
    const allSessions = Object.values(presenceStore?.sessions || {}).filter(
      (v) => v && typeof v === 'object' && VALID_HEX32_RE.test(String(v.id || '').toLowerCase())
    );
    const claimedIds = new Set(
      list
        .map((s) => String(s?.deviceId || '').trim().toLowerCase())
        .filter((id) => VALID_HEX32_RE.test(id))
    );

    const resolveSessionDeviceId = (s) => {
      const existing = String(s?.deviceId || '').trim().toLowerCase();
      if (VALID_HEX32_RE.test(existing)) return existing;
      const sHash = String(s?.studentHash || '').trim().toLowerCase();
      const lbl = String(s?.deviceLabel || '').toLowerCase();
      const plat = /iphone|ipad/.test(lbl) ? 'ios' : /android/.test(lbl) ? 'android' : /windows|mac|linux/.test(lbl) ? 'desktop' : '';
      const modelMatch = lbl.match(/\(([^)]+)\)/);
      const modelHint = modelMatch ? modelMatch[1].trim() : '';
      const parts = lbl.split('·').map((p) => p.trim());
      const browserHint = parts.length > 1 && parts[1] !== 'uygulama' && parts[1] !== 'tarayıcı' ? parts[1] : '';
      const sTime = Number(s?.updatedAtMs) || Number(s?.createdAtMs) || 0;

      let bestId = '';
      let bestScore = 0;
      for (const v of allSessions) {
        const vId = String(v.id || '').toLowerCase();
        const vPlat = String(v.platform || '').toLowerCase();
        if (plat && vPlat && plat !== vPlat) continue;
        const vHash = String(v.studentHash || '').trim().toLowerCase();
        const vLogins = Array.isArray(v.recentLogins) ? v.recentLogins.map((r) => String(r?.studentHash || '').toLowerCase()) : [];

        let score = 0;
        if (sHash) {
          if (vHash === sHash || vLogins.includes(sHash)) score += 100;
          else if (vHash) continue;
        } else {
          if (!vHash) score += 25;
          else if (v.role === 'guest') score += 15;
        }
        if (Boolean(v.pwa) === Boolean(s?.isStandalone)) score += 20;
        if (modelHint && String(v.deviceBrandModel || '').toLowerCase().includes(modelHint)) score += 35;
        if (browserHint && String(v.browser || '').toLowerCase().includes(browserHint)) score += 20;
        if (s?.prog && v.prog && s.prog === v.prog) score += 15;
        if (sTime > 0) {
          const firstMs = Number(v.firstSeenAtMs) || 0;
          const lastMs = Number(v.lastSeenAtMs) || 0;
          if (firstMs > 0 && sTime >= firstMs - 180_000 && sTime <= lastMs + 180_000) score += 35;
          else if (lastMs > 0 && Math.abs(lastMs - sTime) <= 24 * 60 * 60 * 1000) score += 18;
          else if (lastMs > 0 && Math.abs(lastMs - sTime) <= 7 * 24 * 60 * 60 * 1000) score += 6;
        }
        if (!claimedIds.has(vId)) score += 12;
        if (score > bestScore) {
          bestScore = score;
          bestId = vId;
        }
      }
      if (bestId && bestScore >= 35) {
        claimedIds.add(bestId);
        return bestId;
      }
      return '';
    };

    let trCount = 0;
    let enCount = 0;
    let unknownCount = 0;
    for (const s of list) {
      if (s?.prog === 'tr') trCount += 1;
      else if (s?.prog === 'en') enCount += 1;
      else unknownCount += 1;
    }
    const subscribers = list
      .map((s) => ({
        id: String(s?.id || ''),
        studentHash: String(s?.studentHash || ''),
        studentName: String(s?.studentName || ''),
        studentLast4: String(s?.studentLast4 || ''),
        prog: String(s?.prog || ''),
        mbu: String(s?.mbu || ''),
        lab: String(s?.lab || ''),
        deviceLabel: String(s?.deviceLabel || ''),
        isStandalone: Boolean(s?.isStandalone),
        deviceId: resolveSessionDeviceId(s),
        prefs: s?.prefs || {},
        createdAtMs: Number(s?.createdAtMs) || 0,
        updatedAtMs: Number(s?.updatedAtMs) || 0,
      }))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

    return jsonResponse({
      ok: true,
      vapidConfigured: Boolean(vapid),
      total: list.length,
      trCount,
      enCount,
      unknownCount,
      subscribers,
      history: store.history || [],
      scheduled: store.scheduled || [],
      personalReminderCount: (store.personalReminders || []).length,
    });
  }

  // POST /api/store/push/schedule -> Main Admin only schedule a future push broadcast
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'schedule') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const vapid = await getOrCreateVapidKeys(bucket, env);
    if (!vapid) {
      return jsonResponse({ ok: false, error: 'VAPID_NOT_CONFIGURED' }, 503);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const title = String(body.title || '').trim().slice(0, 120);
    const message = String(body.body || body.message || '').trim().slice(0, 320);
    const scheduledForMs = Number(body.scheduledForMs);
    const now = Date.now();
    if (!title || !message) {
      return jsonResponse({ ok: false, error: 'MISSING_TITLE_OR_BODY' }, 400);
    }
    if (!Number.isFinite(scheduledForMs) || scheduledForMs < now + 15_000 || scheduledForMs > now + 60 * 24 * 60 * 60 * 1000) {
      return jsonResponse({ ok: false, error: 'INVALID_SCHEDULE_TIME' }, 400);
    }
    const targetProg = body.targetProg === 'tr' ? 'tr' : body.targetProg === 'en' ? 'en' : '';
    const targetMbu = ['I', 'II', 'III', 'IV', 'V'].includes(String(body.targetMbu || '').toUpperCase())
      ? String(body.targetMbu).toUpperCase()
      : '';
    const targetLab = normalizeLabCode(body.targetLab);
    const rawTargetSubIds = Array.isArray(body.targetSubIds)
      ? body.targetSubIds.map((x) => String(x || '').trim()).filter((x) => x.length >= 8 && x.length <= 64).slice(0, 100)
      : [];
    const targetLabel = String(body.targetLabel || '').trim().slice(0, 120);
    const validCategories = ['announcements', 'cancellations', 'overrides', 'polls', 'custom'];
    const category = validCategories.includes(String(body.category || '')) ? String(body.category) : 'custom';
    const urgency = body.urgency === 'high' || category === 'cancellations' ? 'high' : 'normal';
    const rawUrl = String(body.url || './').trim();
    const safeUrl = rawUrl.startsWith('./') || rawUrl.startsWith('/') || rawUrl.startsWith('#') ? rawUrl.slice(0, 200) : './';

    const store = await readPushSubscriptions(bucket);
    if ((store.scheduled || []).length >= 40) {
      return jsonResponse({ ok: false, error: 'SCHEDULE_QUEUE_FULL' }, 429);
    }
    const item = {
      id: `sched_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      body: message,
      category,
      targetProg: rawTargetSubIds.length ? '' : targetProg,
      targetMbu: rawTargetSubIds.length ? '' : targetMbu,
      targetLab: rawTargetSubIds.length ? '' : targetLab,
      targetSubIds: rawTargetSubIds,
      targetLabel: rawTargetSubIds.length ? (targetLabel || `Kişiye Özel (${rawTargetSubIds.length})`) : '',
      urgency,
      url: safeUrl,
      scheduledForMs,
      createdAtMs: now,
    };
    store.scheduled = [...(store.scheduled || []), item].sort((a, b) => a.scheduledForMs - b.scheduledForMs);
    await writePushSubscriptions(bucket, store);
    return jsonResponse({ ok: true, item, totalScheduled: store.scheduled.length });
  }

  // POST /api/store/push/cancel-scheduled -> Main Admin only cancel a queued scheduled push
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'cancel-scheduled') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const targetId = String(body.id || '').trim();
    if (!targetId) return jsonResponse({ ok: false, error: 'MISSING_ID' }, 400);
    const store = await readPushSubscriptions(bucket);
    store.scheduled = (store.scheduled || []).filter((item) => String(item?.id || '') !== targetId);
    await writePushSubscriptions(bucket, store);
    return jsonResponse({ ok: true, remaining: store.scheduled.length });
  }

  // POST /api/store/push/delete-history -> Main Admin only delete one or all sent notification history entries
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'delete-history') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const store = await readPushSubscriptions(bucket);
    if (body.clearAll === true) {
      store.history = [];
    } else {
      const targetId = String(body.id || '').trim();
      if (!targetId) return jsonResponse({ ok: false, error: 'MISSING_ID' }, 400);
      store.history = (store.history || []).filter((h) => String(h?.id || '') !== targetId);
    }
    await writePushSubscriptions(bucket, store);
    return jsonResponse({ ok: true, remaining: store.history.length });
  }

  // POST /api/store/push/delete-subscriber -> Main Admin only remove a subscriber device
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'delete-subscriber') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const subId = String(body.id || '').trim();
    if (!subId) return jsonResponse({ ok: false, error: 'MISSING_ID' }, 400);
    const store = await readPushSubscriptions(bucket);
    const existed = Boolean(store.subscriptions[subId]);
    if (existed) {
      delete store.subscriptions[subId];
      await writePushSubscriptions(bucket, store);
    }
    return jsonResponse({ ok: true, removed: existed ? subId : '' });
  }

  // POST /api/store/push/send -> Main Admin only push notification broadcast or person-specific send
  if (method === 'POST' && parts.length === 2 && parts[0] === 'push' && parts[1] === 'send') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const vapid = await getOrCreateVapidKeys(bucket, env);
    if (!vapid) {
      return jsonResponse({ ok: false, error: 'VAPID_NOT_CONFIGURED' }, 503);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const title = String(body.title || '').trim().slice(0, 120);
    const message = String(body.body || body.message || '').trim().slice(0, 320);
    if (!title || !message) {
      return jsonResponse({ ok: false, error: 'MISSING_TITLE_OR_BODY' }, 400);
    }
    const store = await readPushSubscriptions(bucket);
    const result = await executePushDeliveryToStore(store, vapid, {
      title,
      body: message,
      category: body.category,
      targetProg: body.targetProg,
      targetMbu: body.targetMbu,
      targetLab: body.targetLab,
      targetSubIds: body.targetSubIds,
      targetLabel: body.targetLabel,
      urgency: body.urgency,
      url: body.url,
    });
    await writePushSubscriptions(bucket, store);

    return jsonResponse({
      ok: true,
      ...result,
    });
  }

  // ==================== PRESENCE SESSIONS & DEVICE BLOCKING ====================
  // POST /api/store/presence/leave -> Immediate disconnect beacon when user leaves or closes tab
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'leave') {
    const body = await parseJsonBody(request);
    const deviceId = String(body?.deviceId || getRequestDeviceId(request, reqUrl) || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(deviceId)) {
      return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
    }
    const now = Date.now();
    const [sessionStore, blockedStore] = await Promise.all([
      readPresenceSessions(bucket),
      readBlockedDevices(bucket),
    ]);
    const sessions = sessionStore.sessions || {};
    if (sessions[deviceId]) {
      sessions[deviceId] = {
        ...sessions[deviceId],
        isOnline: false,
        offlineAtMs: now,
        lastSeenAtMs: now,
      };
      await writePresenceSessions(bucket, sessions, blockedStore.devices);
    }
    return jsonResponse({ ok: true, offlineAtMs: now });
  }

  // POST /api/store/presence/beat -> Record session heartbeat + capture real IP/geo/ISP + check block
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'beat') {
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const deviceId = String(body.deviceId || getRequestDeviceId(request, reqUrl) || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(deviceId)) {
      return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
    }
    const now = Date.now();
    const net = getClientNetworkMeta(request);
    const deviceFp = getRequestDeviceFp(request, reqUrl, body);
    const hwKey = getRequestHwKey(request, reqUrl, body);
    const gpuChip = getRequestGpuChip(request, reqUrl, body);
    const platform = body.platform === 'ios' ? 'ios' : body.platform === 'android' ? 'android' : 'desktop';
    const hwMeta = { hwKey, gpuChip, platform, city: net.city, asn: net.asn, timezone: net.timezone };

    const blockedStore = await readBlockedDevices(bucket);
    const blockMatch = evaluateDeviceBlock(blockedStore, deviceId, net.ip, now, deviceFp, hwMeta);
    const isCallerAdmin = blockMatch.blocked ? await verifySecret(request, env) : false;
    const isBlockedNow = blockMatch.blocked && !isCallerAdmin;
    if (isBlockedNow && blockMatch.incognitoMatched) {
      await ensureIncognitoBlockRecorded(bucket, blockedStore, deviceId, blockMatch, net.ip, deviceFp, hwMeta).catch(() => {});
    }

    const sessionStore = await readPresenceSessions(bucket);
    const sessions = sessionStore.sessions || {};
    const prev = sessions[deviceId] || null;

    const cleanRole =
      body.role === 'admin'
        ? 'admin'
        : body.role === 'program_admin'
          ? 'program_admin'
          : body.role === 'student'
            ? 'student'
            : 'guest';
    const studentHash = /^[a-f0-9]{16,64}$/.test(String(body.studentHash || '').trim().toLowerCase())
      ? String(body.studentHash).trim().toLowerCase()
      : '';
    const studentName = String(body.studentName || '').trim().slice(0, 100);
    const maskedId = String(body.maskedId || '').trim().slice(0, 32);
    const last4 = String(body.last4 || '').replace(/[^0-9•]/g, '').slice(0, 6);
    const prog = body.prog === 'en' ? 'en' : body.prog === 'tr' ? 'tr' : '';
    const mbu = ['I', 'II', 'III', 'IV', 'V'].includes(String(body.mbu || '').toUpperCase())
      ? String(body.mbu).toUpperCase()
      : '';
    const lab = normalizeLabCode(body.lab);
    const deviceBrandModel = String(body.deviceBrandModel || '').trim().slice(0, 120);
    const osVersion = String(body.osVersion || '').trim().slice(0, 48);
    const browser = String(body.browser || '').trim().slice(0, 64);
    const screen = String(body.screen || '').trim().slice(0, 32);
    const tab = String(body.tab || 'other').trim().slice(0, 16) || 'other';
    const lang = body.lang === 'en' ? 'en' : 'tr';
    const pwa = Boolean(body.pwa);
    const personKey = /^[sd]_[a-f0-9]{16,32}$/.test(String(body.personKey || '').trim().toLowerCase())
      ? String(body.personKey).trim().toLowerCase()
      : `d_${deviceId.slice(0, 24)}`;

    // Preserve prior identity when device briefly loads as guest OR switched accounts
    const prevRecentLogins = Array.isArray(prev?.recentLogins) ? prev.recentLogins : [];
    let recentLogins = prevRecentLogins.slice(0, 5);
    if (studentHash && studentName) {
      const filteredLogins = recentLogins.filter((l) => l && l.studentHash !== studentHash);
      recentLogins = [
        { studentHash, studentName, maskedId, role: cleanRole, atMs: now },
        ...filteredLogins,
      ].slice(0, 5);
    }

    const prevIpHistory = Array.isArray(prev?.ipHistory) ? prev.ipHistory : [];
    let ipHistory = prevIpHistory.slice(0, 5);
    if (net.ip) {
      const restIps = ipHistory.filter((item) => item && item.ip !== net.ip);
      ipHistory = [
        {
          ip: net.ip,
          geoLabel: net.geoLabel,
          region: net.region,
          postalCode: net.postalCode,
          timezone: net.timezone,
          lat: net.lat,
          lon: net.lon,
          isp: net.isp,
          asn: net.asn,
          lastSeenAtMs: now,
        },
        ...restIps,
      ].slice(0, 5);
    }

    const sessionStintGapMs = 20 * 60 * 1000;
    const sessionStartedAtMs =
      prev && now - (Number(prev.lastSeenAtMs) || 0) <= sessionStintGapMs
        ? Number(prev.sessionStartedAtMs) || Number(prev.lastSeenAtMs) || now
        : now;

    const nextGeoLabel = net.geoLabel || prev?.geoLabel || '';
    const nextLat = net.lat !== null ? net.lat : (prev?.lat ?? null);
    const nextLon = net.lon !== null ? net.lon : (prev?.lon ?? null);
    const nextStudentName = studentName || (cleanRole === 'guest' && prev?.studentName ? '' : prev?.studentName || '');

    const inBackground = Boolean(body.inBackground);
    const prevInBackground = Boolean(prev?.inBackground);

    const nothingImportantChanged =
      prev &&
      prev.isOnline !== false &&
      prevInBackground === inBackground &&
      now - (Number(prev.lastSeenAtMs) || 0) < 20_000 &&
      prev.lastIp === net.ip &&
      prev.geoLabel === nextGeoLabel &&
      prev.lat === nextLat &&
      prev.lon === nextLon &&
      prev.studentHash === studentHash &&
      prev.studentName === nextStudentName &&
      prev.role === cleanRole &&
      prev.tab === tab &&
      prev.prog === prog &&
      prev.mbu === mbu &&
      prev.lab === lab &&
      prev.deviceBrandModel === deviceBrandModel &&
      prev.browser === browser &&
      prev.deviceFp === deviceFp &&
      prev.hwKey === hwKey &&
      prev.gpuChip === gpuChip;

    const nextPalette = String(body.palette || prev?.palette || '').trim().slice(0, 32);
    const nextThemeMode = body.themeMode === 'dark' || body.themeMode === 'light'
      ? body.themeMode
      : (prev?.themeMode === 'dark' || prev?.themeMode === 'light' ? prev.themeMode : '');
    const incomingTabs = Array.isArray(body.tabHistory)
      ? body.tabHistory
          .filter((x) => x && typeof x === 'object' && typeof x.tab === 'string')
          .map((x) => ({ tab: String(x.tab).trim().slice(0, 24), atMs: Math.max(0, Math.floor(Number(x.atMs) || 0)) }))
          .filter((x) => x.atMs > 0)
      : [];
    const prevTabs = Array.isArray(prev?.tabHistory) ? prev.tabHistory : [];
    const mergedTabMap = new Map();
    for (const entry of [...incomingTabs, ...prevTabs]) {
      const k = `${entry.tab}|${Math.floor(entry.atMs / 60_000)}`;
      if (!mergedTabMap.has(k)) mergedTabMap.set(k, entry);
    }
    const tabHistory = Array.from(mergedTabMap.values())
      .sort((a, b) => b.atMs - a.atMs)
      .slice(0, 12);

    if (!nothingImportantChanged || nextPalette !== (prev?.palette || '') || nextThemeMode !== (prev?.themeMode || '') || tabHistory.length !== prevTabs.length) {
      sessions[deviceId] = {
        id: deviceId,
        personKey,
        role: cleanRole,
        studentHash,
        studentName: nextStudentName,
        maskedId: maskedId || (cleanRole === 'guest' ? '' : prev?.maskedId || ''),
        last4: last4 || (cleanRole === 'guest' ? '' : prev?.last4 || ''),
        prog,
        mbu,
        lab,
        platform,
        deviceBrandModel,
        osVersion,
        browser,
        pwa,
        screen,
        lang,
        tab,
        palette: nextPalette,
        themeMode: nextThemeMode,
        tabHistory,
        deviceFp: deviceFp || prev?.deviceFp || '',
        hwKey: hwKey || prev?.hwKey || '',
        gpuChip: gpuChip || prev?.gpuChip || '',
        isOnline: true,
        inBackground,
        offlineAtMs: 0,
        lastIp: net.ip || prev?.lastIp || '',
        geoLabel: nextGeoLabel,
        region: net.region || prev?.region || '',
        postalCode: net.postalCode || prev?.postalCode || '',
        timezone: net.timezone || prev?.timezone || '',
        lat: nextLat,
        lon: nextLon,
        isp: net.isp || prev?.isp || '',
        asn: net.asn || prev?.asn || '',
        ipHistory,
        recentLogins,
        userAgent: net.ua || prev?.userAgent || '',
        firstSeenAtMs: Math.min(Number(prev?.firstSeenAtMs) || now, Number(body.firstSeenAtMs) || now),
        sessionStartedAtMs,
        lastSeenAtMs: now,
        visitCount: Math.max(Number(prev?.visitCount) || 0, Math.min(1_000_000, Math.floor(Number(body.visitCount) || 1))),
        lastBlockedHitAtMs: isBlockedNow ? now : Number(prev?.lastBlockedHitAtMs) || 0,
        suspiciousAttempts: Math.max(0, Number(prev?.suspiciousAttempts) || 0),
        suspiciousLastAtMs: Math.max(0, Number(prev?.suspiciousLastAtMs) || 0),
        suspiciousHistory: Array.isArray(prev?.suspiciousHistory) ? prev.suspiciousHistory.slice(0, 10) : [],
      };
      await writePresenceSessions(bucket, sessions, blockedStore.devices);
    }

    const pendingCmd = !isBlockedNow && deviceId && blockedStore.commands ? blockedStore.commands[deviceId] || null : null;
    return jsonResponse({
      ok: true,
      blocked: isBlockedNow,
      blockInfo: isBlockedNow ? blockMatch.blockInfo : null,
      remoteCommand: pendingCmd,
      serverTimeMs: now,
    });
  }

  // GET /api/store/presence/status -> Lightweight block + remote command check for current device/IP
  if ((method === 'GET' || method === 'HEAD') && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'status') {
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const deviceId = getRequestDeviceId(request, reqUrl);
    const deviceFp = getRequestDeviceFp(request, reqUrl);
    const hwKey = getRequestHwKey(request, reqUrl);
    const gpuChip = getRequestGpuChip(request, reqUrl);
    const net = getClientNetworkMeta(request);
    const blockedStore = await readBlockedDevices(bucket);
    const hwMeta = { hwKey, gpuChip, city: net.city, asn: net.asn, timezone: net.timezone };
    const blockMatch = evaluateDeviceBlock(blockedStore, deviceId, net.ip, Date.now(), deviceFp, hwMeta);
    const isCallerAdmin = blockMatch.blocked ? await verifySecret(request, env) : false;
    const isBlockedNow = blockMatch.blocked && !isCallerAdmin;
    if (isBlockedNow && blockMatch.incognitoMatched && deviceId) {
      await ensureIncognitoBlockRecorded(bucket, blockedStore, deviceId, blockMatch, net.ip, deviceFp, hwMeta).catch(() => {});
    }
    const pendingCmd = !isBlockedNow && deviceId && blockedStore.commands ? blockedStore.commands[deviceId] || null : null;
    return jsonResponse({
      ok: true,
      blocked: isBlockedNow,
      blockInfo: isBlockedNow ? blockMatch.blockInfo : null,
      remoteCommand: pendingCmd,
      serverTimeMs: Date.now(),
    });
  }

  // GET /api/store/presence/admin -> Admin-only detailed active + historical sessions + blocked rules + pending commands
  if (method === 'GET' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'admin') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const [sessionStore, blockedStore] = await Promise.all([
      readPresenceSessions(bucket),
      readBlockedDevices(bucket, true),
    ]);
    const sessions = Object.values(sessionStore.sessions || {}).sort(
      (a, b) => (Number(b.lastSeenAtMs) || 0) - (Number(a.lastSeenAtMs) || 0),
    );
    return jsonResponse({
      ok: true,
      sessions,
      blockedDevices: Object.values(blockedStore.devices || {}),
      blockedIps: Object.values(blockedStore.ips || {}),
      pendingCommands: Object.values(blockedStore.commands || {}),
      honeypotAutoBlock: Boolean(blockedStore.honeypotAutoBlock),
      serverTimeMs: Date.now(),
    });
  }

  // POST /api/store/presence/honeypot -> Silent intruder radar trap when admin password is entered wrongly
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'honeypot') {
    const body = await parseJsonBody(request);
    const deviceId = String(body?.deviceId || getRequestDeviceId(request, reqUrl) || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(deviceId)) {
      return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
    }
    const now = Date.now();
    const net = getClientNetworkMeta(request);
    const deviceFp = getRequestDeviceFp(request, reqUrl, body);
    const hwKey = getRequestHwKey(request, reqUrl, body);
    const gpuChip = getRequestGpuChip(request, reqUrl, body);
    const platform = body?.platform === 'ios' ? 'ios' : body?.platform === 'android' ? 'android' : 'desktop';
    const deviceBrandModel = String(body?.deviceBrandModel || '').trim().slice(0, 120);
    const osVersion = String(body?.osVersion || '').trim().slice(0, 48);
    const browser = String(body?.browser || '').trim().slice(0, 64);
    const screen = String(body?.screen || '').trim().slice(0, 32);
    const attemptedRole = body?.attemptedRole === 'program_admin' ? 'program_admin' : 'admin';
    const attemptedIdLast4 = String(body?.attemptedIdLast4 || '').replace(/[^0-9]/g, '').slice(-4);

    const [sessionStore, blockedStore] = await Promise.all([
      readPresenceSessions(bucket),
      readBlockedDevices(bucket, true),
    ]);
    const sessions = sessionStore.sessions || {};
    const prev = sessions[deviceId] || null;

    const prevHistory = Array.isArray(prev?.suspiciousHistory) ? prev.suspiciousHistory : [];
    const nextAttempts = Math.max(0, Number(prev?.suspiciousAttempts) || 0) + 1;
    const entry = {
      role: attemptedRole,
      idLast4: attemptedIdLast4,
      ip: net.ip || prev?.lastIp || '',
      geoLabel: net.geoLabel || prev?.geoLabel || '',
      device: deviceBrandModel || prev?.deviceBrandModel || '',
      browser: browser || prev?.browser || '',
      atMs: now,
    };
    const nextHistory = [entry, ...prevHistory].slice(0, 10);

    const prevIpHistory = Array.isArray(prev?.ipHistory) ? prev.ipHistory : [];
    let ipHistory = prevIpHistory.slice(0, 5);
    if (net.ip) {
      const restIps = ipHistory.filter((item) => item && item.ip !== net.ip);
      ipHistory = [
        {
          ip: net.ip,
          geoLabel: net.geoLabel,
          region: net.region,
          postalCode: net.postalCode,
          timezone: net.timezone,
          lat: net.lat,
          lon: net.lon,
          isp: net.isp,
          asn: net.asn,
          lastSeenAtMs: now,
        },
        ...restIps,
      ].slice(0, 5);
    }

    sessions[deviceId] = {
      id: deviceId,
      personKey: prev?.personKey || `d_${deviceId.slice(0, 24)}`,
      role: prev?.role || 'guest',
      studentHash: prev?.studentHash || '',
      studentName: prev?.studentName || '',
      maskedId: prev?.maskedId || '',
      last4: prev?.last4 || '',
      prog: prev?.prog || '',
      mbu: prev?.mbu || '',
      lab: prev?.lab || '',
      platform: prev?.platform || platform,
      deviceBrandModel: deviceBrandModel || prev?.deviceBrandModel || '',
      osVersion: osVersion || prev?.osVersion || '',
      browser: browser || prev?.browser || '',
      pwa: Boolean(prev?.pwa),
      screen: screen || prev?.screen || '',
      lang: prev?.lang || 'tr',
      tab: prev?.tab || 'other',
      deviceFp: deviceFp || prev?.deviceFp || '',
      hwKey: hwKey || prev?.hwKey || '',
      gpuChip: gpuChip || prev?.gpuChip || '',
      isOnline: prev?.isOnline !== false,
      inBackground: Boolean(prev?.inBackground),
      offlineAtMs: Number(prev?.offlineAtMs) || 0,
      lastIp: net.ip || prev?.lastIp || '',
      geoLabel: net.geoLabel || prev?.geoLabel || '',
      region: net.region || prev?.region || '',
      postalCode: net.postalCode || prev?.postalCode || '',
      timezone: net.timezone || prev?.timezone || '',
      lat: net.lat !== null ? net.lat : (prev?.lat ?? null),
      lon: net.lon !== null ? net.lon : (prev?.lon ?? null),
      isp: net.isp || prev?.isp || '',
      asn: net.asn || prev?.asn || '',
      ipHistory,
      recentLogins: Array.isArray(prev?.recentLogins) ? prev.recentLogins : [],
      userAgent: net.ua || prev?.userAgent || '',
      firstSeenAtMs: Number(prev?.firstSeenAtMs) || now,
      sessionStartedAtMs: Number(prev?.sessionStartedAtMs) || now,
      lastSeenAtMs: now,
      visitCount: Math.max(1, Number(prev?.visitCount) || 1),
      lastBlockedHitAtMs: Number(prev?.lastBlockedHitAtMs) || 0,
      suspiciousAttempts: nextAttempts,
      suspiciousLastAtMs: now,
      suspiciousHistory: nextHistory,
    };
    await writePresenceSessions(bucket, sessions, blockedStore.devices);

    let autoBlockedNow = false;
    let blockInfo = null;
    if (blockedStore.honeypotAutoBlock && nextAttempts >= 3 && !(await verifySecret(request, env))) {
      const knownIps = Array.from(new Set([net.ip, prev?.lastIp].filter((x) => VALID_IP_RE.test(String(x || ''))))).slice(0, 8);
      blockedStore.devices[deviceId] = {
        deviceId,
        deviceLabel: (deviceBrandModel || prev?.deviceBrandModel || 'Şüpheli Cihaz').slice(0, 120),
        lastStudentName: String(prev?.studentName || prev?.recentLogins?.[0]?.studentName || '').slice(0, 100),
        lastMaskedId: String(prev?.maskedId || prev?.recentLogins?.[0]?.maskedId || '').slice(0, 32),
        lastIp: net.ip || prev?.lastIp || '',
        knownIps,
        deviceFp: deviceFp || prev?.deviceFp || '',
        hwKey: hwKey || prev?.hwKey || '',
        gpuChip: gpuChip || prev?.gpuChip || '',
        platform: prev?.platform || platform,
        city: String(net.geoLabel || prev?.geoLabel || '').split(',')[0].trim(),
        asn: net.asn || prev?.asn || '',
        timezone: net.timezone || prev?.timezone || '',
        incognitoGuard: true,
        reason: 'Yönetici girişinde ardışık hatalı şifre denemesi (Otomatik Tuzak Engeli)',
        untilMs: 0,
        blockedAtMs: now,
        blockedBy: 'Tuzak Radar',
        linkedIp: '',
      };
      await writeBlockedDevices(bucket, blockedStore);
      autoBlockedNow = true;
      blockInfo = {
        scope: 'device',
        deviceId,
        reason: blockedStore.devices[deviceId].reason,
        untilMs: 0,
        blockedAtMs: now,
      };
    }

    return jsonResponse({
      ok: true,
      attempts: nextAttempts,
      flagged: nextAttempts >= 3,
      blocked: autoBlockedNow,
      blockInfo,
    });
  }

  // POST /api/store/presence/honeypot-admin -> Admin-only toggle auto-block or clear suspicious alert on a device
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'honeypot-admin') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const action = String(body.action || '').trim();
    if (action === 'set_auto_block') {
      const blockedStore = await readBlockedDevices(bucket, true);
      blockedStore.honeypotAutoBlock = Boolean(body.enabled);
      const saved = await writeBlockedDevices(bucket, blockedStore);
      return jsonResponse({ ok: true, honeypotAutoBlock: Boolean(saved.honeypotAutoBlock) });
    }
    if (action === 'clear_device_alert') {
      const deviceId = String(body.deviceId || '').trim().toLowerCase();
      if (!VALID_HEX32_RE.test(deviceId)) {
        return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
      }
      const [sessionStore, blockedStore] = await Promise.all([
        readPresenceSessions(bucket),
        readBlockedDevices(bucket),
      ]);
      const sessions = sessionStore.sessions || {};
      if (sessions[deviceId]) {
        sessions[deviceId] = {
          ...sessions[deviceId],
          suspiciousAttempts: 0,
          suspiciousLastAtMs: 0,
          suspiciousHistory: [],
        };
        await writePresenceSessions(bucket, sessions, blockedStore.devices);
      }
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ ok: false, error: 'INVALID_ACTION' }, 400);
  }

  // POST /api/store/presence/command -> Admin-only queue live remote command (logout / reload / alert) for a single device
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'command') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const deviceId = String(body.deviceId || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(deviceId)) {
      return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
    }
    const type = body.type === 'logout' ? 'logout' : body.type === 'reload' ? 'reload' : body.type === 'alert' ? 'alert' : '';
    if (!type) {
      return jsonResponse({ ok: false, error: 'INVALID_COMMAND_TYPE' }, 400);
    }
    const callerDeviceId = getRequestDeviceId(request, reqUrl);
    if (callerDeviceId && deviceId === callerDeviceId && (type === 'logout' || type === 'reload')) {
      return jsonResponse({ ok: false, error: 'SELF_COMMAND_PREVENTED' }, 400);
    }
    const now = Date.now();
    const blockedStore = await readBlockedDevices(bucket, true);
    const cmdObj = {
      id: `${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      deviceId,
      type,
      title: String(body.title || '').trim().slice(0, 100),
      message: String(body.message || '').trim().slice(0, 400),
      issuedBy: String(body.actorName || 'Yönetici').trim().slice(0, 80),
      issuedAtMs: now,
      expiresAtMs: now + 180_000,
    };
    blockedStore.commands = blockedStore.commands || {};
    blockedStore.commands[deviceId] = cmdObj;
    const saved = await writeBlockedDevices(bucket, blockedStore);
    return jsonResponse({
      ok: true,
      command: cmdObj,
      pendingCommands: Object.values(saved.commands || {}),
    });
  }

  // POST /api/store/presence/command-ack -> Device acknowledges executed remote command so it won't fire twice
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'command-ack') {
    const body = await parseJsonBody(request);
    const deviceId = String(body?.deviceId || getRequestDeviceId(request, reqUrl) || '').trim().toLowerCase();
    const commandId = String(body?.commandId || '').trim().slice(0, 64);
    if (!VALID_HEX32_RE.test(deviceId) || !commandId) {
      return jsonResponse({ ok: false, error: 'INVALID_ACK' }, 400);
    }
    const blockedStore = await readBlockedDevices(bucket, true);
    if (blockedStore.commands && blockedStore.commands[deviceId]?.id === commandId) {
      delete blockedStore.commands[deviceId];
      await writeBlockedDevices(bucket, blockedStore);
    }
    return jsonResponse({ ok: true });
  }

  // POST /api/store/presence/block -> Admin-only block/unblock device or IP
  if (method === 'POST' && parts.length === 2 && parts[0] === 'presence' && parts[1] === 'block') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const action = String(body.action || '').trim();
    const deviceId = String(body.deviceId || '').trim().toLowerCase();
    const ip = String(body.ip || '').trim();
    const callerDeviceId = getRequestDeviceId(request, reqUrl);
    const callerIp = getClientNetworkMeta(request).ip;
    const blockedStore = await readBlockedDevices(bucket, true);
    const now = Date.now();

    if (action === 'block_device') {
      if (!VALID_HEX32_RE.test(deviceId)) {
        return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
      }
      if (callerDeviceId && deviceId === callerDeviceId) {
        return jsonResponse({ ok: false, error: 'SELF_BLOCK_PREVENTED' }, 400);
      }
      const untilMs = Math.max(0, Math.floor(Number(body.untilMs) || 0));
      const reason = String(body.reason || '').trim().slice(0, 240);
      const deviceLabel = String(body.deviceLabel || '').trim().slice(0, 120);
      const lastStudentName = String(body.lastStudentName || '').trim().slice(0, 100);
      const lastMaskedId = String(body.lastMaskedId || '').trim().slice(0, 32);
      const targetIp = VALID_IP_RE.test(ip) ? ip : '';
      const alsoBlockIp = Boolean(body.alsoBlockIp) && Boolean(targetIp) && targetIp !== callerIp;
      const incognitoGuard = body.incognitoGuard !== false;

      const sessionStore = await readPresenceSessions(bucket);
      const targetSess = sessionStore.sessions?.[deviceId] || null;
      const rawFp = String(targetSess?.deviceFp || body.deviceFp || '').trim().toLowerCase();
      const targetFp = VALID_FP_RE.test(rawFp) ? rawFp : '';
      const rawHw = String(targetSess?.hwKey || body.hwKey || '').trim().toLowerCase();
      const targetHw = VALID_HW_RE.test(rawHw) ? rawHw : '';
      const rawGpu = String(targetSess?.gpuChip || body.gpuChip || '').trim().toLowerCase();
      const targetGpu = VALID_GPU_RE.test(rawGpu) ? rawGpu : '';
      const targetPlatform = String(targetSess?.platform || '').trim().toLowerCase();
      const targetCity = String(targetSess?.geoLabel || '').split(',')[0].trim();
      const targetAsn = String(targetSess?.asn || '').trim();
      const targetTz = String(targetSess?.timezone || '').trim();
      const knownIps = Array.from(
        new Set(
          [
            targetIp,
            targetSess?.lastIp,
            ...(Array.isArray(targetSess?.ipHistory) ? targetSess.ipHistory.map((x) => x?.ip) : []),
          ].filter((x) => VALID_IP_RE.test(String(x || ''))),
        ),
      ).slice(0, 8);

      blockedStore.devices[deviceId] = {
        deviceId,
        deviceLabel,
        lastStudentName,
        lastMaskedId,
        lastIp: targetIp || String(targetSess?.lastIp || ''),
        knownIps,
        deviceFp: targetFp,
        hwKey: targetHw,
        gpuChip: targetGpu,
        platform: targetPlatform,
        city: targetCity,
        asn: targetAsn,
        timezone: targetTz,
        incognitoGuard,
        reason,
        untilMs,
        blockedAtMs: now,
        blockedBy: String(body.actorName || 'Yönetici').trim().slice(0, 80),
        linkedIp: alsoBlockIp ? targetIp : '',
      };
      if (alsoBlockIp && targetIp) {
        blockedStore.ips[targetIp] = {
          ip: targetIp,
          reason,
          untilMs,
          blockedAtMs: now,
          linkedDeviceId: deviceId,
          blockedBy: String(body.actorName || 'Yönetici').trim().slice(0, 80),
        };
      }
      const saved = await writeBlockedDevices(bucket, blockedStore);
      return jsonResponse({
        ok: true,
        blockedDevices: Object.values(saved.devices),
        blockedIps: Object.values(saved.ips),
      });
    }

    if (action === 'unblock_device') {
      if (!VALID_HEX32_RE.test(deviceId)) {
        return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
      }
      const existing = blockedStore.devices[deviceId];
      delete blockedStore.devices[deviceId];
      for (const [k, rule] of Object.entries(blockedStore.devices)) {
        if (rule && (rule.parentDeviceId === deviceId || (existing?.parentDeviceId && k === existing.parentDeviceId))) {
          delete blockedStore.devices[k];
        }
      }
      if (existing?.linkedIp && blockedStore.ips[existing.linkedIp]?.linkedDeviceId === deviceId) {
        delete blockedStore.ips[existing.linkedIp];
      }
      if (body.alsoUnblockIp && VALID_IP_RE.test(ip)) {
        delete blockedStore.ips[ip];
      }
      const saved = await writeBlockedDevices(bucket, blockedStore);
      return jsonResponse({
        ok: true,
        blockedDevices: Object.values(saved.devices),
        blockedIps: Object.values(saved.ips),
      });
    }

    if (action === 'block_ip') {
      if (!VALID_IP_RE.test(ip)) return jsonResponse({ ok: false, error: 'INVALID_IP' }, 400);
      if (callerIp && ip === callerIp) {
        return jsonResponse({ ok: false, error: 'SELF_BLOCK_PREVENTED' }, 400);
      }
      blockedStore.ips[ip] = {
        ip,
        reason: String(body.reason || '').trim().slice(0, 240),
        untilMs: Math.max(0, Math.floor(Number(body.untilMs) || 0)),
        blockedAtMs: now,
        linkedDeviceId: VALID_HEX32_RE.test(deviceId) ? deviceId : '',
        blockedBy: String(body.actorName || 'Yönetici').trim().slice(0, 80),
      };
      const saved = await writeBlockedDevices(bucket, blockedStore);
      return jsonResponse({
        ok: true,
        blockedDevices: Object.values(saved.devices),
        blockedIps: Object.values(saved.ips),
      });
    }

    if (action === 'unblock_ip') {
      if (!VALID_IP_RE.test(ip)) return jsonResponse({ ok: false, error: 'INVALID_IP' }, 400);
      delete blockedStore.ips[ip];
      const saved = await writeBlockedDevices(bucket, blockedStore);
      return jsonResponse({
        ok: true,
        blockedDevices: Object.values(saved.devices),
        blockedIps: Object.values(saved.ips),
      });
    }

    return jsonResponse({ ok: false, error: 'INVALID_ACTION' }, 400);
  }

  // DELETE /api/store/presence/sessions/<deviceId> -> Admin-only delete a historical session record
  if (method === 'DELETE' && parts.length === 3 && parts[0] === 'presence' && parts[1] === 'sessions') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const deviceId = String(parts[2] || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(deviceId)) {
      return jsonResponse({ ok: false, error: 'INVALID_DEVICE_ID' }, 400);
    }
    const sessionStore = await readPresenceSessions(bucket);
    const sessions = sessionStore.sessions || {};
    delete sessions[deviceId];
    const blockedStore = await readBlockedDevices(bucket);
    await writePresenceSessions(bucket, sessions, blockedStore.devices);
    return jsonResponse({ ok: true, deleted: deviceId });
  }

  // GET /api/store/quota -> live daily & monthly usage + exact R2 storage scan
  if ((method === 'GET' || method === 'HEAD') && parts.length === 1 && parts[0] === 'quota') {
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const forceScan = reqUrl.searchParams.get('fresh') === '1';
    const [flushed, storage] = await Promise.all([
      flushQuotaTelemetry(bucket, true),
      scanBucketStorageStats(bucket, forceScan),
    ]);
    const stored = flushed || (await readJsonKey(bucket, DB_QUOTA_TELEMETRY_KEY, { days: {}, months: {}, updatedAtMs: 0 }));
    const { dateKey, monthKey } = getUtcDateKeys();
    const daily = addDeltaToBucket(stored.days?.[dateKey], pendingQuotaDelta.dateKey === dateKey ? pendingQuotaDelta : emptyUsageBucket());
    const monthly = addDeltaToBucket(stored.months?.[monthKey], pendingQuotaDelta.monthKey === monthKey ? pendingQuotaDelta : emptyUsageBucket());
    const recentDays = Object.entries(stored.days || {})
      .filter(([k]) => k.startsWith(monthKey))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([date, stats]) => ({ date, ...(stats || emptyUsageBucket()) }));
    return jsonResponse({
      ok: true,
      source: 'cloudflare-worker-live',
      dateKey,
      monthKey,
      daily,
      monthly,
      recentDays,
      storage,
      limits: CLOUDFLARE_FREE_LIMITS,
      serverTimeMs: Date.now(),
    });
  }

  // GET /api/store/snapshot -> single request for entire shared app state + materials (with server-side device block check)
  if ((method === 'GET' || method === 'HEAD') && parts.length === 1 && parts[0] === 'snapshot') {
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const deviceId = getRequestDeviceId(request, reqUrl);
    const deviceFp = getRequestDeviceFp(request, reqUrl);
    const hwKey = getRequestHwKey(request, reqUrl);
    const gpuChip = getRequestGpuChip(request, reqUrl);
    const net = getClientNetworkMeta(request);
    const blockedStore = await readBlockedDevices(bucket);
    const hwMeta = { hwKey, gpuChip, city: net.city, asn: net.asn, timezone: net.timezone };
    const blockMatch = evaluateDeviceBlock(blockedStore, deviceId, net.ip, Date.now(), deviceFp, hwMeta);
    if (blockMatch.blocked && !(await verifySecret(request, env))) {
      if (blockMatch.incognitoMatched && deviceId) {
        await ensureIncognitoBlockRecorded(bucket, blockedStore, deviceId, blockMatch, net.ip, deviceFp, hwMeta).catch(() => {});
      }
      return jsonResponse({
        ok: true,
        blocked: true,
        blockInfo: blockMatch.blockInfo,
        bundle: createEmptyBundle(),
        materials: { items: [], deletedIds: [], updatedAtMs: 0 },
        serverTimeMs: Date.now(),
      });
    }
    const [bundle, materials] = await Promise.all([
      readBundle(bucket),
      readMaterialsIndex(bucket),
    ]);
    const publicPolls = {};
    for (const [pId, pObj] of Object.entries(bundle.livePolls || {})) {
      if (pObj && typeof pObj === 'object') {
        const { voters: _omitVoters, ...pubPoll } = pObj;
        publicPolls[pId] = pubPoll;
      }
    }
    // Strip wrapped main write secrets from public snapshot so Program Admins / clients never receive them
    const isCallerMainAdmin = await verifyMainAdminSecret(request, env);
    let sanitizedAccess = bundle.config?.access || null;
    if (!isCallerMainAdmin && sanitizedAccess && typeof sanitizedAccess === 'object' && sanitizedAccess.programAdmins && typeof sanitizedAccess.programAdmins === 'object') {
      const { trWrappedWriteSecret: _omitTrWrap, enWrappedWriteSecret: _omitEnWrap, ...safePa } = sanitizedAccess.programAdmins;
      sanitizedAccess = { ...sanitizedAccess, programAdmins: safePa };
    }
    const publicBundle = {
      ...bundle,
      config: { ...bundle.config, access: sanitizedAccess },
      livePolls: publicPolls,
    };
    return jsonResponse({
      ok: true,
      blocked: false,
      bundle: publicBundle,
      materials,
      serverTimeMs: Date.now(),
    });
  }

  // GET /api/store/poll-voters (Main Admin ONLY voter breakdown)
  if (method === 'GET' && parts.length === 1 && parts[0] === 'poll-voters') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const bundle = await readBundle(bucket);
    const votersByPoll = {};
    for (const [pId, pObj] of Object.entries(bundle.livePolls || {})) {
      if (pObj && typeof pObj === 'object' && pObj.voters && typeof pObj.voters === 'object') {
        votersByPoll[pId] = pObj.voters;
      } else {
        votersByPoll[pId] = {};
      }
    }
    return jsonResponse({ ok: true, votersByPoll });
  }

  // PUT /api/store/config/<access|emergencyBanner|maintenance> (Main Admin ONLY)
  if (method === 'PUT' && parts.length === 2 && parts[0] === 'config') {
    if (!(await verifyMainAdminSecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const cfgKey = parts[1];
    if (cfgKey !== 'access' && cfgKey !== 'emergencyBanner' && cfgKey !== 'maintenance') {
      return jsonResponse({ ok: false, error: 'INVALID_CONFIG_KEY' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const bundle = await readBundle(bucket);
    bundle.config[cfgKey] = { ...body, updatedAtMs: Number(body.updatedAtMs) || Date.now() };
    await writeBundle(bucket, bundle);
    if (cfgKey === 'access') {
      invalidateAccessConfigCache();
    }
    return jsonResponse({ ok: true, key: cfgKey, data: bundle.config[cfgKey] });
  }

  // PUT /api/store/collection/<col>/<id> (Main Admin or Scoped Program Admin)
  if (method === 'PUT' && parts.length === 3 && parts[0] === 'collection') {
    const col = parts[1];
    const docId = parts[2];
    if (!ADMIN_WRITE_COLLECTIONS.has(col) || !VALID_ID_RE.test(docId)) {
      return jsonResponse({ ok: false, error: 'INVALID_COLLECTION_OR_ID' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const bundle = await readBundle(bucket);
    const existingDoc = bundle[col]?.[docId];
    const docProg = String(body.targetProg || body.prog || existingDoc?.targetProg || existingDoc?.prog || '').trim().toLowerCase();
    const progScopedCols = new Set(['announcements', 'cancelledLessons', 'examCountdowns', 'livePolls', 'lessonOverrides', 'extraLessons']);
    const authRes = await verifyScopedAdminAccess(request, env, bundle, {
      permission: COLLECTION_PERMISSION_MAP[col] || null,
      targetProg: docProg,
      requireExplicitProgForSingle: progScopedCols.has(col),
    });
    if (!authRes.ok) {
      return jsonResponse({ ok: false, error: authRes.error }, authRes.status);
    }
    const nextDoc = { ...body, id: docId, updatedAtMs: Number(body.updatedAtMs) || Date.now() };
    if (col === 'livePolls' && existingDoc && existingDoc.voters && typeof existingDoc.voters === 'object' && !body.voters) {
      nextDoc.voters = existingDoc.voters;
    }
    bundle[col][docId] = nextDoc;
    await writeBundle(bucket, bundle);
    const responseDoc = col === 'livePolls'
      ? (({ voters: _omitVoters, ...pub }) => pub)(nextDoc)
      : nextDoc;
    return jsonResponse({ ok: true, collection: col, id: docId, data: responseDoc });
  }

  // DELETE /api/store/collection/<col>/<id> (Main Admin or Scoped Program Admin)
  if (method === 'DELETE' && parts.length === 3 && parts[0] === 'collection') {
    const col = parts[1];
    const docId = parts[2];
    if (!ADMIN_DELETE_COLLECTIONS.has(col) || !VALID_ID_RE.test(docId)) {
      return jsonResponse({ ok: false, error: 'INVALID_COLLECTION_OR_ID' }, 400);
    }
    const bundle = await readBundle(bucket);
    const existingDoc = bundle[col]?.[docId];
    const docProg = String(existingDoc?.targetProg || existingDoc?.prog || '').trim().toLowerCase();
    const progScopedCols = new Set(['announcements', 'cancelledLessons', 'examCountdowns', 'livePolls', 'lessonOverrides', 'extraLessons']);
    const authRes = await verifyScopedAdminAccess(request, env, bundle, {
      permission: COLLECTION_PERMISSION_MAP[col] || null,
      targetProg: docProg,
      requireExplicitProgForSingle: progScopedCols.has(col) && Boolean(existingDoc),
    });
    if (!authRes.ok) {
      return jsonResponse({ ok: false, error: authRes.error }, authRes.status);
    }
    delete bundle[col][docId];
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, collection: col, deleted: docId });
  }

  // GET /api/store/directory
  if ((method === 'GET' || method === 'HEAD') && parts.length === 1 && parts[0] === 'directory') {
    const dir = await readJsonKey(bucket, DB_DIRECTORY_KEY, null);
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    if (!dir) {
      return jsonResponse({ ok: true, exists: false, customStudents: null, studentDirectory: null, updatedAtMs: 0 });
    }
    return jsonResponse({
      ok: true,
      exists: true,
      customStudents: dir.customStudents || {},
      studentDirectory: dir.studentDirectory || {},
      updatedAtMs: Number(dir.updatedAtMs) || 0,
    });
  }

  // PUT /api/store/directory (Admin)
  if (method === 'PUT' && parts.length === 1 && parts[0] === 'directory') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const payload = {
      customStudents: body.customStudents && typeof body.customStudents === 'object' ? body.customStudents : {},
      studentDirectory: body.studentDirectory && typeof body.studentDirectory === 'object' ? body.studentDirectory : {},
      updatedAtMs: Date.now(),
    };
    await writeJsonKey(bucket, DB_DIRECTORY_KEY, payload);
    return jsonResponse({ ok: true, updatedAtMs: payload.updatedAtMs });
  }

  // GET /api/store/prefs/<cloudKey>
  if ((method === 'GET' || method === 'HEAD') && parts.length === 2 && parts[0] === 'prefs') {
    const cloudKey = parts[1].toLowerCase();
    if (!VALID_HEX64_RE.test(cloudKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_CLOUD_KEY' }, 400);
    }
    const rawData = await readJsonKey(bucket, `_db/prefs/${cloudKey}.json`, null);
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const now = Date.now();
    const data = rawData && typeof rawData === 'object'
      ? {
          ...rawData,
          t: Number(rawData.t) > now + 300_000 ? 1 : Math.max(0, Math.floor(Number(rawData.t) || 0)),
        }
      : null;
    return jsonResponse({ ok: true, exists: Boolean(data), data });
  }

  // PUT /api/store/prefs/<cloudKey> (Student)
  if (method === 'PUT' && parts.length === 2 && parts[0] === 'prefs') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const cloudKey = parts[1].toLowerCase();
    if (!VALID_HEX64_RE.test(cloudKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_CLOUD_KEY' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const validMbu = ['', 'I', 'II', 'III', 'IV', 'V'];
    const g = validMbu.includes(String(body.g || '')) ? String(body.g || '') : '';
    const l = normalizeLabCode(body.l);
    const m = body.m === 'h' ? 'h' : 'd';
    const p = body.p === 'en' ? 'en' : body.p === 'tr' ? 'tr' : '';
    const now = Date.now();
    const rawT = Number(body.t) || now;
    const t = rawT > now + 300_000 ? now : Math.max(1, Math.floor(rawT));
    const compact = { g, l, m, p, t };
    await writeJsonKey(bucket, `_db/prefs/${cloudKey}.json`, compact);
    return jsonResponse({ ok: true, data: compact });
  }

  // POST /api/store/studentFeedback (Public student submission)
  if (method === 'POST' && parts.length === 1 && parts[0] === 'studentFeedback') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const id = String(body.id || '').trim();
    const message = String(body.message || '').trim().slice(0, 600);
    if (!VALID_ID_RE.test(id) || !message) {
      return jsonResponse({ ok: false, error: 'INVALID_FEEDBACK' }, 400);
    }
    const now = Date.now();
    const rec = {
      id,
      category: String(body.category || 'Genel').trim().slice(0, 40) || 'Genel',
      message,
      status: 'pending',
      adminNote: '',
      senderKey: String(body.senderKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80),
      createdAtMs: Math.max(1, Math.floor(Number(body.createdAtMs) || now)),
      updatedAtMs: now,
    };
    const bundle = await readBundle(bucket);
    if (bundle?.config?.access?.loginOnly?.feedback || bundle?.config?.access?.requireStudentLogin) {
      if (!(await isStudentOrAdminAuthorized(request, env, bundle))) {
        return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
      }
    }
    bundle.studentFeedback[id] = rec;
    const entries = Object.values(bundle.studentFeedback);
    if (entries.length > 400) {
      entries.sort((a, b) => (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0));
      const trimmed = {};
      for (const item of entries.slice(0, 350)) {
        trimmed[item.id] = item;
      }
      bundle.studentFeedback = trimmed;
    }
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, data: rec });
  }

  // POST /api/store/poll-vote/<pollId> (Public student vote, retract, or identity backfill)
  if (method === 'POST' && parts.length === 2 && parts[0] === 'poll-vote') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const pollId = parts[1];
    if (!VALID_ID_RE.test(pollId)) {
      return jsonResponse({ ok: false, error: 'INVALID_POLL_ID' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const isSyncIdentity = body.action === 'sync-identity';
    const isRetract = !isSyncIdentity && (body.action === 'retract' || Number(body.optionIndex) === -1);
    const optionIndex = Number(body.optionIndex);
    const prevChoice = body.prevChoice === null || body.prevChoice === undefined ? null : Number(body.prevChoice);
    const bundle = await readBundle(bucket);
    const poll = bundle.livePolls[pollId];
    if (!poll || !Array.isArray(poll.options) || (!isSyncIdentity && !poll.active)) {
      return jsonResponse({ ok: false, error: 'POLL_NOT_ACTIVE' }, 404);
    }
    if (!isSyncIdentity && (bundle?.config?.access?.loginOnly?.polls || bundle?.config?.access?.requireStudentLogin || poll.loginOnly)) {
      if (!(await isStudentOrAdminAuthorized(request, env, bundle))) {
        return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
      }
    }
    const counts = poll.options.map((_, i) => Math.max(0, Math.floor(Number(poll.counts?.[i]) || 0)));
    const voters = poll.voters && typeof poll.voters === 'object' ? { ...poll.voters } : {};
    const sanitizeVoterRecord = (rawVoter, optIdx, existingRec) => {
      if (!rawVoter || typeof rawVoter !== 'object') return null;
      const cleanKey = String(rawVoter.key || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      if (!cleanKey) return null;
      return {
        key: cleanKey,
        name: String(rawVoter.name || 'Misafir').trim().slice(0, 120) || 'Misafir',
        last4: String(rawVoter.last4 || '').trim().slice(-4),
        group: String(rawVoter.group || '').trim().slice(0, 24),
        prog: rawVoter.prog === 'en' ? 'en' : rawVoter.prog === 'tr' ? 'tr' : '',
        optionIndex: optIdx,
        votedAtMs: Number(existingRec?.votedAtMs) > 0 ? Number(existingRec.votedAtMs) : Date.now(),
        isGuest: Boolean(rawVoter.isGuest),
      };
    };
    const trimVotersCap = () => {
      const voterKeys = Object.keys(voters);
      if (voterKeys.length > 2000) {
        voterKeys
          .sort((a, b) => (Number(voters[b]?.votedAtMs) || 0) - (Number(voters[a]?.votedAtMs) || 0))
          .slice(2000)
          .forEach((oldKey) => {
            delete voters[oldKey];
          });
      }
    };

    if (isSyncIdentity) {
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
        return jsonResponse({ ok: false, error: 'INVALID_OPTION' }, 400);
      }
      const existingKey = String(body.voter?.key || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      const existingRec = existingKey ? voters[existingKey] : null;
      const rec = sanitizeVoterRecord(body.voter, optionIndex, existingRec);
      if (!rec) {
        return jsonResponse({ ok: false, error: 'INVALID_VOTER' }, 400);
      }
      const replaceGuestKey = String(body.replaceGuestKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      let removedGuest = false;
      if (!rec.isGuest && replaceGuestKey && replaceGuestKey !== rec.key && replaceGuestKey in voters) {
        delete voters[replaceGuestKey];
        removedGuest = true;
      }
      const isUnchanged =
        !removedGuest &&
        existingRec &&
        existingRec.optionIndex === rec.optionIndex &&
        existingRec.name === rec.name &&
        existingRec.last4 === rec.last4 &&
        existingRec.group === rec.group &&
        existingRec.prog === rec.prog &&
        Boolean(existingRec.isGuest) === Boolean(rec.isGuest);
      if (isUnchanged) {
        const { voters: _omitVoters, ...publicPoll } = poll;
        return jsonResponse({ ok: true, synced: true, unchanged: true, data: publicPoll });
      }
      voters[rec.key] = rec;
      trimVotersCap();
      const updated = { ...poll, counts, voters, updatedAtMs: poll.updatedAtMs || Date.now() };
      bundle.livePolls[pollId] = updated;
      await writeBundle(bucket, bundle);
      const { voters: _omitVoters, ...publicPoll } = updated;
      return jsonResponse({ ok: true, synced: true, data: publicPoll });
    }

    if (isRetract) {
      if (prevChoice === null || !Number.isInteger(prevChoice) || prevChoice < 0 || prevChoice >= counts.length) {
        return jsonResponse({ ok: false, error: 'INVALID_PREV_CHOICE' }, 400);
      }
      counts[prevChoice] = Math.max(0, counts[prevChoice] - 1);
      const rawKey = String(body.voterKey || body.voter?.key || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      if (rawKey && rawKey in voters) {
        delete voters[rawKey];
      }
      const replaceGuestKey = String(body.replaceGuestKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      if (replaceGuestKey && replaceGuestKey in voters) {
        delete voters[replaceGuestKey];
      }
    } else {
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
        return jsonResponse({ ok: false, error: 'INVALID_OPTION' }, 400);
      }
      if (prevChoice !== null && Number.isInteger(prevChoice) && prevChoice >= 0 && prevChoice < counts.length) {
        counts[prevChoice] = Math.max(0, counts[prevChoice] - 1);
      }
      counts[optionIndex] += 1;
      const rec = sanitizeVoterRecord(body.voter, optionIndex, null);
      if (rec) {
        const replaceGuestKey = String(body.replaceGuestKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
        if (!rec.isGuest && replaceGuestKey && replaceGuestKey !== rec.key && replaceGuestKey in voters) {
          delete voters[replaceGuestKey];
        }
        voters[rec.key] = rec;
        trimVotersCap();
      }
    }
    const updated = { ...poll, counts, voters, updatedAtMs: Date.now() };
    bundle.livePolls[pollId] = updated;
    await writeBundle(bucket, bundle);
    const { voters: _omitVoters, ...publicPoll } = updated;
    return jsonResponse({ ok: true, data: publicPoll });
  }

  // POST /api/store/food-rate/<dateIso> (Public student cafeteria rating or retract)
  if (method === 'POST' && parts.length === 2 && parts[0] === 'food-rate') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const dateIso = parts[1];
    if (!VALID_DATE_ISO_RE.test(dateIso)) {
      return jsonResponse({ ok: false, error: 'INVALID_DATE' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const isRetract = body.action === 'retract';
    const prevStars = Number(body.prevStars) >= 1 && Number(body.prevStars) <= 5 ? Math.round(Number(body.prevStars)) : null;
    const prevTags = Array.isArray(body.prevTags)
      ? Array.from(new Set(body.prevTags.filter((t) => Number.isInteger(t) && t >= 0 && t < 6)))
      : [];

    const bundle = await readBundle(bucket);
    if (bundle?.config?.access?.loginOnly?.foodRatings || bundle?.config?.access?.requireStudentLogin) {
      if (!(await isStudentOrAdminAuthorized(request, env, bundle))) {
        return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
      }
    }
    const cur = bundle.foodRatings[dateIso] || {
      id: dateIso,
      ratingCount: 0,
      ratingSum: 0,
      tagCounts: [0, 0, 0, 0, 0, 0],
      updatedAtMs: 0,
    };
    const tagCounts = Array.from({ length: 6 }, (_, i) => Math.max(0, Math.floor(Number(cur.tagCounts?.[i]) || 0)));
    let ratingCount = Math.max(0, Math.floor(Number(cur.ratingCount) || 0));
    let ratingSum = Math.max(0, Number(cur.ratingSum) || 0);

    if (isRetract) {
      if (prevStars === null) {
        return jsonResponse({ ok: false, error: 'INVALID_PREV_STARS' }, 400);
      }
      ratingCount = Math.max(0, ratingCount - 1);
      ratingSum = ratingCount === 0 ? 0 : Math.max(0, ratingSum - prevStars);
      prevTags.forEach((ti) => {
        tagCounts[ti] = Math.max(0, tagCounts[ti] - 1);
      });
    } else {
      const stars = Math.max(1, Math.min(5, Math.round(Number(body.stars) || 0)));
      const tags = Array.isArray(body.tags)
        ? Array.from(new Set(body.tags.filter((t) => Number.isInteger(t) && t >= 0 && t < 6)))
        : [];
      if (prevStars !== null) {
        ratingSum = Math.max(0, ratingSum - prevStars);
        prevTags.forEach((ti) => {
          tagCounts[ti] = Math.max(0, tagCounts[ti] - 1);
        });
      } else {
        ratingCount += 1;
      }
      ratingSum += stars;
      tags.forEach((ti) => {
        tagCounts[ti] += 1;
      });
    }
    const updated = {
      id: dateIso,
      ratingCount,
      ratingSum,
      tagCounts,
      updatedAtMs: Date.now(),
    };
    bundle.foodRatings[dateIso] = updated;
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, data: updated });
  }

  // POST /api/store/read-stat/<statId> (Public read stat increment)
  if (method === 'POST' && parts.length === 2 && parts[0] === 'read-stat') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const statId = parts[1];
    if (!VALID_ID_RE.test(statId)) {
      return jsonResponse({ ok: false, error: 'INVALID_STAT_ID' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const kind = body.kind === 'banner' ? 'banner' : 'announcement';
    const rev = Math.max(1, Math.floor(Number(body.revision) || 1));
    const bundle = await readBundle(bucket);
    const cur = bundle.readStats[statId];
    const curRev = Math.max(0, Math.floor(Number(cur?.revision) || 0));
    const curCount = Math.max(0, Math.floor(Number(cur?.count) || 0));
    const updated = !cur || rev > curRev
      ? { id: statId, kind, count: 1, revision: rev, updatedAtMs: Date.now() }
      : { id: statId, kind, count: curCount + 1, revision: curRev || rev, updatedAtMs: Date.now() };
    bundle.readStats[statId] = updated;
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, data: updated });
  }

  // PUT /api/store/campusSpots/<spotId> (Public campus spot report)
  if (method === 'PUT' && parts.length === 2 && parts[0] === 'campusSpots') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const spotId = parts[1];
    if (!VALID_ID_RE.test(spotId)) {
      return jsonResponse({ ok: false, error: 'INVALID_SPOT_ID' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const reporterKey = String(body.reporterKey || '').trim().toLowerCase();
    if (!VALID_HEX32_RE.test(reporterKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_REPORTER_KEY' }, 400);
    }
    const level = body.level === 'full' ? 'full' : body.level === 'moderate' ? 'moderate' : 'empty';
    const quietTag = body.quietTag === 'quiet' ? 'quiet' : body.quietTag === 'seats' ? 'seats' : body.quietTag === 'busy' ? 'busy' : '';
    const bundle = await readBundle(bucket);
    const prev = bundle.campusSpots[spotId];
    const rec = {
      id: spotId,
      level,
      quietTag,
      reporterName: String(body.reporterName || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
      reporterKey,
      reportCount: Math.min(1000000, Math.max(Number(body.reportCount) || 0, (Number(prev?.reportCount) || 0) + 1)),
      updatedAtMs: Date.now(),
    };
    bundle.campusSpots[spotId] = rec;
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, data: rec });
  }

  // DELETE /api/store/campusSpots/<spotId> (Reporter or Admin)
  if (method === 'DELETE' && parts.length === 2 && parts[0] === 'campusSpots') {
    const spotId = parts[1];
    if (!VALID_ID_RE.test(spotId)) {
      return jsonResponse({ ok: false, error: 'INVALID_SPOT_ID' }, 400);
    }
    const bundle = await readBundle(bucket);
    const existing = bundle.campusSpots[spotId];
    if (!existing) return jsonResponse({ ok: true, deleted: spotId });
    const reqKey = String(reqUrl.searchParams.get('reporterKey') || '').trim().toLowerCase();
    const isAdmin = await verifySecret(request, env);
    if (!isAdmin && (!reqKey || reqKey !== String(existing.reporterKey || '').toLowerCase())) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    delete bundle.campusSpots[spotId];
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, deleted: spotId });
  }

  // ==================== STUDY ROOMS ====================
  // GET /api/store/study-rooms (?code=XXXXXX)
  if ((method === 'GET' || method === 'HEAD') && parts.length === 1 && parts[0] === 'study-rooms') {
    const idx = await readStudyRoomsIndex(bucket);
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const codeParam = String(reqUrl.searchParams.get('code') || '').trim().toUpperCase();
    const allRooms = Object.values(idx.rooms || {});
    if (codeParam) {
      const found = allRooms.find((r) => r && String(r.code || '').toUpperCase() === codeParam) || null;
      return jsonResponse({ ok: true, room: found });
    }
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const pub = allRooms
      .filter((r) => r && r.isPublic && ((Number(r.updatedAtMs) || 0) >= cutoff || (Number(r.activeCount) || 0) > 0))
      .sort((a, b) => (Number(b.activeCount) || 0) - (Number(a.activeCount) || 0) || (Number(b.updatedAtMs) || 0) - (Number(a.updatedAtMs) || 0))
      .slice(0, 30);
    return jsonResponse({ ok: true, rooms: pub });
  }

  // GET /api/store/study-rooms/<roomId>
  if ((method === 'GET' || method === 'HEAD') && parts.length === 2 && parts[0] === 'study-rooms') {
    const roomId = parts[1];
    if (!VALID_ID_RE.test(roomId)) return jsonResponse({ ok: false, error: 'INVALID_ROOM_ID' }, 400);
    if (roomId === 'sys_analytics_v1' && !(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const state = await readJsonKey(bucket, studyRoomKey(roomId), null);
    if (method === 'HEAD') {
      return new Response(null, { status: state ? 200 : 404, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    if (!state || !state.room) {
      return jsonResponse({ ok: true, exists: false, room: null, members: [], reactions: [] });
    }
    return jsonResponse({
      ok: true,
      exists: true,
      room: state.room,
      members: Object.values(state.members || {}),
      reactions: Object.values(state.reactions || {}),
    });
  }

  // PUT /api/store/study-rooms/<roomId> (Create or update room)
  if (method === 'PUT' && parts.length === 2 && parts[0] === 'study-rooms') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const roomId = parts[1];
    if (!VALID_ID_RE.test(roomId)) return jsonResponse({ ok: false, error: 'INVALID_ROOM_ID' }, 400);
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const code = String(body.code || '').trim().toUpperCase();
    const creatorKey = String(body.creatorKey || '').trim().toLowerCase();
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name || !/^[A-Z0-9]{6}$/.test(code) || !VALID_HEX32_RE.test(creatorKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_ROOM' }, 400);
    }
    const accessCfg = await getCachedAccessConfig(bucket);
    if (accessCfg?.loginOnly?.studyRooms || accessCfg?.requireStudentLogin) {
      const bundle = await readBundle(bucket);
      if (!(await isStudentOrAdminAuthorized(request, env, bundle))) {
        return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
      }
    }
    const existing = await readJsonKey(bucket, studyRoomKey(roomId), null);
    const members = existing?.members && typeof existing.members === 'object' ? existing.members : {};
    const reactions = existing?.reactions && typeof existing.reactions === 'object' ? existing.reactions : {};
    const now = Date.now();
    const room = {
      ...body,
      id: roomId,
      code,
      name,
      creatorKey,
      activeCount: Math.max(0, Math.min(200, Math.floor(Number(body.activeCount) ?? Object.keys(members).length))),
      updatedAtMs: now,
    };
    await writeJsonKey(bucket, studyRoomKey(roomId), { room, members, reactions, updatedAtMs: now });
    const idx = await readStudyRoomsIndex(bucket);
    idx.rooms[roomId] = room;
    await writeStudyRoomsIndex(bucket, idx.rooms);
    return jsonResponse({ ok: true, room });
  }

  // DELETE /api/store/study-rooms/<roomId>
  if (method === 'DELETE' && parts.length === 2 && parts[0] === 'study-rooms') {
    const roomId = parts[1];
    if (!VALID_ID_RE.test(roomId)) return jsonResponse({ ok: false, error: 'INVALID_ROOM_ID' }, 400);
    const existing = await readJsonKey(bucket, studyRoomKey(roomId), null);
    const reqCreatorKey = String(reqUrl.searchParams.get('creatorKey') || '').trim().toLowerCase();
    const isAdmin = await verifySecret(request, env);
    if (existing?.room && !isAdmin && (!reqCreatorKey || reqCreatorKey !== String(existing.room.creatorKey || '').toLowerCase())) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    try {
      await bucket.delete(studyRoomKey(roomId));
    } catch {
      // ignore missing
    }
    const idx = await readStudyRoomsIndex(bucket);
    if (idx.rooms[roomId]) {
      delete idx.rooms[roomId];
      await writeStudyRoomsIndex(bucket, idx.rooms);
    }
    return jsonResponse({ ok: true, deleted: roomId });
  }

  // PUT /api/store/study-rooms/<roomId>/members/<memberKey>
  if (method === 'PUT' && parts.length === 4 && parts[0] === 'study-rooms' && parts[2] === 'members') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const roomId = parts[1];
    const memberKey = parts[3].toLowerCase();
    if (!VALID_ID_RE.test(roomId) || !VALID_HEX32_RE.test(memberKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_MEMBER_PATH' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const accessCfg = await getCachedAccessConfig(bucket);
    if (accessCfg?.loginOnly?.studyRooms || accessCfg?.requireStudentLogin) {
      const bundle = await readBundle(bucket);
      if (!(await isStudentOrAdminAuthorized(request, env, bundle))) {
        return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
      }
    }
    const state = await readJsonKey(bucket, studyRoomKey(roomId), null);
    if (!state || !state.room) {
      return jsonResponse({ ok: false, error: 'ROOM_NOT_FOUND' }, 404);
    }
    const now = Date.now();
    const members = state.members && typeof state.members === 'object' ? state.members : {};
    members[memberKey] = { ...body, memberKey, updatedAtMs: now };
    const activeCount = Object.keys(members).length;
    const room = { ...state.room, activeCount, updatedAtMs: now };
    await writeJsonKey(bucket, studyRoomKey(roomId), {
      room,
      members,
      reactions: state.reactions || {},
      updatedAtMs: now,
    });
    const idx = await readStudyRoomsIndex(bucket);
    if (idx.rooms[roomId]) {
      idx.rooms[roomId] = room;
      await writeStudyRoomsIndex(bucket, idx.rooms);
    }
    return jsonResponse({
      ok: true,
      room,
      members: Object.values(members),
      reactions: Object.values(state.reactions || {}),
    });
  }

  // DELETE /api/store/study-rooms/<roomId>/members/<memberKey>
  if (method === 'DELETE' && parts.length === 4 && parts[0] === 'study-rooms' && parts[2] === 'members') {
    const roomId = parts[1];
    const memberKey = parts[3].toLowerCase();
    if (!VALID_ID_RE.test(roomId) || !VALID_HEX32_RE.test(memberKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_MEMBER_PATH' }, 400);
    }
    const state = await readJsonKey(bucket, studyRoomKey(roomId), null);
    if (!state || !state.room) {
      return jsonResponse({ ok: true, deleted: memberKey });
    }
    const members = state.members && typeof state.members === 'object' ? state.members : {};
    delete members[memberKey];
    const now = Date.now();
    const activeCount = Object.keys(members).length;
    const room = { ...state.room, activeCount, updatedAtMs: now };
    await writeJsonKey(bucket, studyRoomKey(roomId), {
      room,
      members,
      reactions: state.reactions || {},
      updatedAtMs: now,
    });
    const idx = await readStudyRoomsIndex(bucket);
    if (idx.rooms[roomId]) {
      idx.rooms[roomId] = room;
      await writeStudyRoomsIndex(bucket, idx.rooms);
    }
    return jsonResponse({ ok: true, deleted: memberKey, activeCount });
  }

  // POST /api/store/study-rooms/<roomId>/reactions
  if (method === 'POST' && parts.length === 3 && parts[0] === 'study-rooms' && parts[2] === 'reactions') {
    const blockedResp = await checkPublicWriteNotBlocked(request, env, reqUrl);
    if (blockedResp) return blockedResp;
    const roomId = parts[1];
    if (!VALID_ID_RE.test(roomId)) return jsonResponse({ ok: false, error: 'INVALID_ROOM_ID' }, 400);
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const id = String(body.id || '').trim();
    const memberKey = String(body.memberKey || '').trim().toLowerCase();
    const emoji = String(body.emoji || '').trim().slice(0, 12);
    if (!VALID_ID_RE.test(id) || !VALID_HEX32_RE.test(memberKey) || !emoji) {
      return jsonResponse({ ok: false, error: 'INVALID_REACTION' }, 400);
    }
    const accessCfg = await getCachedAccessConfig(bucket);
    if (accessCfg?.loginOnly?.studyRooms || accessCfg?.requireStudentLogin) {
      const bundle = await readBundle(bucket);
      if (!(await isStudentOrAdminAuthorized(request, env, bundle))) {
        return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
      }
    }
    const state = await readJsonKey(bucket, studyRoomKey(roomId), null);
    if (!state || !state.room) {
      return jsonResponse({ ok: false, error: 'ROOM_NOT_FOUND' }, 404);
    }
    const now = Date.now();
    const reactions = state.reactions && typeof state.reactions === 'object' ? state.reactions : {};
    reactions[id] = {
      id,
      memberKey,
      senderName: String(body.senderName || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
      emoji,
      text: String(body.text || '').trim().slice(0, 120),
      createdAtMs: Math.max(1, Math.floor(Number(body.createdAtMs) || now)),
    };
    const sorted = Object.values(reactions)
      .sort((a, b) => (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0))
      .slice(0, 20);
    const trimmed = {};
    for (const r of sorted) trimmed[r.id] = r;
    await writeJsonKey(bucket, studyRoomKey(roomId), {
      room: state.room,
      members: state.members || {},
      reactions: trimmed,
      updatedAtMs: now,
    });
    return jsonResponse({ ok: true, reactions: sorted });
  }

  return jsonResponse({ ok: false, error: 'NOT_FOUND' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const reqOrigin = request.headers.get('Origin') || '';
    const originAllowed = isOriginAllowed(reqOrigin, env);
    const cors = getCorsHeaders(request, env);
    const corsHeaders = () => cors;
    const jsonResponse = (payload, status = 200, extraHeaders = {}) => makeJsonResponse(payload, status, cors, extraHeaders);

    if (request.method === 'OPTIONS') {
      if (reqOrigin && !originAllowed) {
        return new Response(null, { status: 403, headers: { 'Vary': 'Origin' } });
      }
      return new Response(null, { status: 204, headers: cors });
    }

    if (reqOrigin && !originAllowed) {
      const hasAuthHeader = Boolean(
        request.headers.get('Authorization') ||
        request.headers.get('X-Admin-Secret') ||
        request.headers.get('X-Program-Admin-Token'),
      );
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse({ ok: false, error: 'CORS_ORIGIN_FORBIDDEN' }, 403);
      }
      if (hasAuthHeader) {
        return jsonResponse({ ok: false, error: 'CORS_ORIGIN_FORBIDDEN' }, 403);
      }
    }

    if (!env.MY_BUCKET) {
      return jsonResponse({ ok: false, error: 'BUCKET_NOT_BOUND' }, 500);
    }

    const reqUrl = new URL(request.url);
    const cleanPath = reqUrl.pathname.replace(/^\/+|\/+$/g, '');
    const isWriteMethod = request.method === 'PUT' || request.method === 'POST' || request.method === 'PATCH' || request.method === 'DELETE';
    const isQuotaPoll = cleanPath === 'api/store/quota';

    if (!isQuotaPoll) {
      const isPdfUpload = request.method === 'POST' && !cleanPath;
      const isPdfDownload = (request.method === 'GET' || request.method === 'HEAD') && Boolean(cleanPath) && cleanPath !== 'materials' && !cleanPath.startsWith('api/store');
      recordWorkerQuotaOp({
        requests: 1,
        classA: isWriteMethod ? 1 : 0,
        classB: !isWriteMethod ? (cleanPath === 'api/store/snapshot' ? 2 : 1) : 1,
        pdfUploads: isPdfUpload ? 1 : 0,
        pdfDownloads: isPdfDownload ? 1 : 0,
        bytesIn: Number(request.headers.get('content-length') || 0) || 0,
      });
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(flushQuotaTelemetry(env.MY_BUCKET, isWriteMethod));
      }
    }

    // Full Cloudflare R2 Database API (/api/store/*)
    if (cleanPath === 'api/store' || cleanPath.startsWith('api/store/')) {
      const subPath = cleanPath.slice('api/store'.length).replace(/^\/+/, '');
      return handleStoreApi(request, env, reqUrl, subPath, cors);
    }

    // Public GET /materials metadata index
    if ((request.method === 'GET' || request.method === 'HEAD') && cleanPath === 'materials') {
      const idx = await readMaterialsIndex(env.MY_BUCKET);
      return new Response(
        request.method === 'HEAD'
          ? null
          : JSON.stringify({
              ok: true,
              items: idx.items,
              deletedIds: idx.deletedIds,
              updatedAtMs: idx.updatedAtMs,
            }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...corsHeaders(),
          },
        },
      );
    }

    // Protected/Public read stream for stored lesson PDFs
    if (request.method === 'GET' || request.method === 'HEAD') {
      const rawPathKey = decodeURIComponent(reqUrl.pathname.replace(/^\/+/, ''));
      if (!rawPathKey) {
        return jsonResponse(
          {
            ok: true,
            service: 'inonu-pdf-uploader',
            cloudflareStore: true,
            materialsIndex: true,
            webPush: isVapidConfigured(env) || Boolean(env?.MY_BUCKET && (env?.SESSION_SIGNING_SECRET || env?.ADMIN_SECRET)),
          },
          200,
        );
      }
      if (isProtectedInternalKey(rawPathKey)) {
        return jsonResponse({ ok: false, error: 'INVALID_KEY' }, 400);
      }
      const accessCfg = await getCachedAccessConfig(env.MY_BUCKET);
      const pdfProtected = Boolean(
        accessCfg?.requireStudentLogin ||
        accessCfg?.requireLoginForPdf ||
        accessCfg?.loginOnly?.pdfArchive,
      );
      if (pdfProtected) {
        const bundle = await readBundle(env.MY_BUCKET);
        const authorized = await isStudentOrAdminAuthorized(request, env, bundle, reqUrl, true);
        if (!authorized) {
          return jsonResponse({ ok: false, error: 'STUDENT_LOGIN_REQUIRED' }, 401);
        }
      }
      const object = await env.MY_BUCKET.get(rawPathKey);
      if (!object) {
        return jsonResponse({ ok: false, error: 'NOT_FOUND' }, 404);
      }
      const headers = new Headers(corsHeaders());
      object.writeHttpMetadata(headers);
      headers.set('Content-Type', 'application/pdf');
      headers.set('Content-Length', String(object.size));
      const reqFileName = reqUrl.searchParams.get('filename') || '';
      const forceDl = reqUrl.searchParams.get('download') === '1';
      if (reqFileName || forceDl) {
        const fallbackFromKey = rawPathKey.replace(/^\d+-[a-z0-9]{3,6}-/i, '') || 'ders-notu.pdf';
        headers.set('Content-Disposition', buildContentDisposition(reqFileName || fallbackFromKey, forceDl));
      } else if (!headers.get('Content-Disposition')) {
        const fallbackFromKey = rawPathKey.replace(/^\d+-[a-z0-9]{3,6}-/i, '') || 'ders-notu.pdf';
        headers.set('Content-Disposition', buildContentDisposition(fallbackFromKey, false));
      }
      headers.set('Cache-Control', pdfProtected ? 'private, no-store' : 'public, max-age=31536000, immutable');
      headers.set('etag', object.httpEtag);
      return new Response(request.method === 'HEAD' ? null : object.body, {
        status: 200,
        headers,
      });
    }

    // Admin / Scoped Program Admin routes below (materials & PDF upload/delete)
    const isMainAdmin = await verifyMainAdminSecret(request, env);
    const bundleForAuth = isMainAdmin ? null : await readBundle(env.MY_BUCKET);

    // Admin POST /materials -> upsert material metadata in R2
    if (request.method === 'POST' && cleanPath === 'materials') {
      const body = await parseJsonBody(request);
      if (!body) {
        return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
      }
      const rec = normalizeMaterialRecord(body);
      if (!rec) {
        return jsonResponse({ ok: false, error: 'INVALID_MATERIAL' }, 400);
      }
      if (!isMainAdmin) {
        const authRes = await verifyScopedAdminAccess(request, env, bundleForAuth, {
          permission: 'materials',
          targetProg: rec.targetProg || rec.prog || '',
          requireExplicitProgForSingle: true,
        });
        if (!authRes.ok) {
          return jsonResponse({ ok: false, error: authRes.error }, authRes.status);
        }
      }
      const idx = await readMaterialsIndex(env.MY_BUCKET);
      const nextItems = idx.items.filter((m) => m && m.id !== rec.id);
      nextItems.push(rec);
      const nextDeleted = idx.deletedIds.filter((id) => id !== rec.id);
      const savedIdx = await writeMaterialsIndex(env.MY_BUCKET, {
        items: nextItems,
        deletedIds: nextDeleted,
      });
      return jsonResponse({
        ok: true,
        material: rec,
        items: savedIdx.items,
        deletedIds: savedIdx.deletedIds,
      });
    }

    // Admin DELETE /materials/<id> -> remove from R2 index, record tombstone, & delete PDF object
    if (request.method === 'DELETE' && cleanPath.startsWith('materials/')) {
      const matId = decodeURIComponent(cleanPath.slice('materials/'.length)).trim();
      if (!VALID_ID_RE.test(matId)) {
        return jsonResponse({ ok: false, error: 'INVALID_MATERIAL_ID' }, 400);
      }
      const idx = await readMaterialsIndex(env.MY_BUCKET);
      const existing = idx.items.find((m) => m && m.id === matId);
      if (!isMainAdmin) {
        const authRes = await verifyScopedAdminAccess(request, env, bundleForAuth, {
          permission: 'materials',
          targetProg: existing?.targetProg || existing?.prog || reqUrl.searchParams.get('prog') || '',
          requireExplicitProgForSingle: Boolean(existing),
        });
        if (!authRes.ok) {
          return jsonResponse({ ok: false, error: authRes.error }, authRes.status);
        }
      }
      const pdfUrlParam = reqUrl.searchParams.get('url') || existing?.pdfUrl || '';
      const r2Key = extractR2Key(pdfUrlParam, reqUrl.searchParams.get('name'));
      if (r2Key && !isProtectedInternalKey(r2Key) && r2Key !== 'materials' && !r2Key.startsWith('materials/')) {
        try {
          await env.MY_BUCKET.delete(r2Key);
        } catch {
          // Best-effort file cleanup
        }
      }
      const nextItems = idx.items.filter((m) => m && m.id !== matId);
      const nextDeleted = idx.deletedIds.includes(matId) ? idx.deletedIds : [...idx.deletedIds, matId];
      const savedIdx = await writeMaterialsIndex(env.MY_BUCKET, {
        items: nextItems,
        deletedIds: nextDeleted,
      });
      return jsonResponse({
        ok: true,
        deleted: matId,
        items: savedIdx.items,
        deletedIds: savedIdx.deletedIds,
      });
    }

    // Admin POST /?name=... -> upload raw PDF binary to R2
    if (request.method === 'POST') {
      if (!isMainAdmin) {
        const authRes = await verifyScopedAdminAccess(request, env, bundleForAuth, {
          permission: 'materials',
          targetProg: reqUrl.searchParams.get('prog') || '',
        });
        if (!authRes.ok) {
          return jsonResponse({ ok: false, error: authRes.error }, authRes.status);
        }
      }
      const contentType = String(request.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.includes('pdf') && !contentType.includes('octet-stream')) {
        return jsonResponse({ ok: false, error: 'INVALID_CONTENT_TYPE' }, 415);
      }

      const contentLength = Number(request.headers.get('content-length') || 0);
      if (contentLength > MAX_UPLOAD_BYTES) {
        return jsonResponse({ ok: false, error: 'FILE_TOO_LARGE' }, 413);
      }

      const buf = await request.arrayBuffer();
      if (!buf || buf.byteLength === 0) {
        return jsonResponse({ ok: false, error: 'EMPTY_BODY' }, 400);
      }
      if (buf.byteLength > MAX_UPLOAD_BYTES) {
        return jsonResponse({ ok: false, error: 'FILE_TOO_LARGE' }, 413);
      }

      // Validate %PDF- signature bytes
      const head = new Uint8Array(buf.slice(0, 5));
      const isPdf =
        head.length >= 4 &&
        head[0] === 0x25 &&
        head[1] === 0x50 &&
        head[2] === 0x44 &&
        head[3] === 0x46;
      if (!isPdf) {
        return jsonResponse({ ok: false, error: 'INVALID_PDF_SIGNATURE' }, 415);
      }

      const rawName = reqUrl.searchParams.get('name') || 'ders-notu.pdf';
      const safeName = sanitizeFileName(rawName);
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safeName}`;

      await env.MY_BUCKET.put(key, buf, {
        httpMetadata: {
          contentType: 'application/pdf',
          contentDisposition: `inline; filename="${safeName}"`,
        },
      });

      const configuredBase = String(env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
      const hasCustomBase = Boolean(configuredBase) && !configuredBase.includes('pub-your-bucket.r2.dev');
      const publicUrl = hasCustomBase
        ? `${configuredBase}/${encodeURIComponent(key)}`
        : `${reqUrl.origin}/${encodeURIComponent(key)}`;

      return jsonResponse({ ok: true, key, url: publicUrl });
    }

    // Admin DELETE /?url=...&name=... -> delete raw PDF object from R2
    if (request.method === 'DELETE') {
      if (!isMainAdmin) {
        const authRes = await verifyScopedAdminAccess(request, env, bundleForAuth, {
          permission: 'materials',
          targetProg: reqUrl.searchParams.get('prog') || '',
        });
        if (!authRes.ok) {
          return jsonResponse({ ok: false, error: authRes.error }, authRes.status);
        }
      }
      const key = extractR2Key(reqUrl.searchParams.get('url'), reqUrl.searchParams.get('name'));
      if (isProtectedInternalKey(key)) {
        return jsonResponse({ ok: false, error: 'MISSING_KEY' }, 400);
      }
      await env.MY_BUCKET.delete(key);
      return jsonResponse({ ok: true, deleted: key });
    }

    return jsonResponse({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
  },

  async scheduled(_event, env, ctx) {
    if (env && env.MY_BUCKET) {
      const work = dispatchDueScheduledPushes(env.MY_BUCKET, env, true).catch(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(work);
      } else {
        await work;
      }
    }
  },
};
