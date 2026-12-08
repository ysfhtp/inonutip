// @ts-nocheck
// Cloudflare Worker for İnönü Tıp — Full R2 Database + PDF Storage
// Endpoint: https://inonu-pdf-uploader.icinvpn81.workers.dev/
//
// Cloudflare Dashboard -> Workers & Pages -> Settings -> Variables and Secrets:
// 1. R2 Bucket binding: MY_BUCKET (mevcut bucket'ınız — EK AYAR GEREKMEZ)
// 2. Secret env variable: ADMIN_SECRET (uygulamadaki admin şifreniz veya 64 haneli hex write secret)
// 3. Optional env variable: R2_PUBLIC_BASE_URL (boş bırakılırsa PDF'ler Worker üzerinden stream edilir)

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB max per PDF
const MATERIALS_META_KEY = '_meta/materials.json';
const DB_BUNDLE_KEY = '_db/bundle.json';
const DB_DIRECTORY_KEY = '_db/directory_students.json';
const DB_STUDY_ROOMS_INDEX_KEY = '_db/study_rooms_index.json';
const DB_QUOTA_TELEMETRY_KEY = '_db/quota_telemetry.json';
const DB_VISITORS_KEY = '_db/visitors.json';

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

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Disposition, ETag',
  };
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(),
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

async function verifySecret(request, env) {
  const expected = String(env.ADMIN_SECRET || '').trim();
  const provided = String(request.headers.get('X-Admin-Secret') || '').trim();
  if (!expected || !provided) return false;
  if (timingSafeEqualStr(provided.toLowerCase(), expected.toLowerCase())) {
    return true;
  }
  const derivedExpected = await deriveWriteSecretHex(expected);
  return timingSafeEqualStr(provided.toLowerCase(), derivedExpected);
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

const VALID_VISITOR_ID_RE = /^[a-f0-9]{32}$/;
const VALID_PERSON_KEY_RE = /^[sd]_[a-f0-9]{16,32}$/;

function normalizeVisitorRecord(id, raw) {
  const cleanId = String(id || '').trim().toLowerCase();
  if (!VALID_VISITOR_ID_RE.test(cleanId) || !raw || typeof raw !== 'object') return null;
  const personKey = String(raw.personKey || '').trim().toLowerCase();
  if (!VALID_PERSON_KEY_RE.test(personKey)) return null;
  const prog = raw.prog === 'en' ? 'en' : raw.prog === 'tr' ? 'tr' : '';
  const role = raw.role === 'admin' ? 'admin' : raw.role === 'student' ? 'student' : 'guest';
  const platform = raw.platform === 'ios' ? 'ios' : raw.platform === 'android' ? 'android' : 'desktop';
  const lang = raw.lang === 'en' ? 'en' : 'tr';
  const rawTab = String(raw.tab || '');
  const tab =
    rawTab === 'daily' || rawTab === 'weekly' || rawTab === 'food' || rawTab === 'info' ? rawTab : 'other';
  const now = Date.now();
  const firstSeenAtMs = Math.max(0, Math.floor(Number(raw.firstSeenAtMs) || now));
  const lastSeenAtMs = Math.max(0, Math.floor(Number(raw.lastSeenAtMs) || now));
  const visitCount = Math.max(1, Math.min(1_000_000, Math.floor(Number(raw.visitCount) || 1)));
  return {
    id: cleanId,
    personKey,
    prog,
    role,
    platform,
    pwa: Boolean(raw.pwa),
    lang,
    tab,
    firstSeenAtMs,
    lastSeenAtMs,
    visitCount,
  };
}

async function readVisitorsDb(bucket) {
  const raw = await readJsonKey(bucket, DB_VISITORS_KEY, null);
  const visitors = raw && typeof raw.visitors === 'object' && raw.visitors ? { ...raw.visitors } : {};
  return {
    visitors,
    totalArchivedDevices: Math.max(0, Math.floor(Number(raw?.totalArchivedDevices) || 0)),
    updatedAtMs: Number(raw?.updatedAtMs) || 0,
  };
}

async function writeVisitorsDb(bucket, db) {
  const now = Date.now();
  const entries = Object.entries(db.visitors || {});
  let archived = Math.max(0, Math.floor(Number(db.totalArchivedDevices) || 0));
  let visitorsMap = db.visitors || {};
  if (entries.length > 3000) {
    const staleCutoff = now - 120 * 24 * 60 * 60 * 1000;
    const kept = {};
    entries.sort((a, b) => (Number(b[1]?.lastSeenAtMs) || 0) - (Number(a[1]?.lastSeenAtMs) || 0));
    for (let i = 0; i < entries.length; i += 1) {
      const [id, rec] = entries[i];
      if (!rec) continue;
      if (i < 2500 || (Number(rec.lastSeenAtMs) || 0) >= staleCutoff) {
        kept[id] = rec;
      } else {
        archived += 1;
      }
    }
    visitorsMap = kept;
  }
  const payload = { visitors: visitorsMap, totalArchivedDevices: archived, updatedAtMs: now };
  await writeJsonKey(bucket, DB_VISITORS_KEY, payload);
  return payload;
}

function buildVisitorStatsSummary(db, nowMs = Date.now()) {
  const activeWindowMs = 180_000;
  const activeCutoff = nowMs - activeWindowMs;
  // Turkey time (UTC+3) start of day for accurate local midnight boundary
  const trOffsetMs = 3 * 60 * 60 * 1000;
  const trNow = new Date(nowMs + trOffsetMs);
  const todayStartMs =
    Date.UTC(trNow.getUTCFullYear(), trNow.getUTCMonth(), trNow.getUTCDate(), 0, 0, 0, 0) - trOffsetMs;
  const last24hCutoff = nowMs - 24 * 60 * 60 * 1000;
  const last7dCutoff = nowMs - 7 * 24 * 60 * 60 * 1000;
  const last30dCutoff = nowMs - 30 * 24 * 60 * 60 * 1000;

  const allDocs = [];
  for (const [id, raw] of Object.entries(db.visitors || {})) {
    const rec = normalizeVisitorRecord(id, raw);
    if (rec) allDocs.push(rec);
  }
  allDocs.sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);

  const activeDevices = [];
  const activePeopleMap = new Map();
  const todayPeople = new Set();
  let todayDevices = 0;
  const last24hPeople = new Set();
  const last7dPeople = new Set();
  const last30dPeopleMap = new Map();
  const activeByTab = { daily: 0, weekly: 0, food: 0, info: 0, other: 0 };

  for (const item of allDocs) {
    if (item.lastSeenAtMs >= last30dCutoff && !last30dPeopleMap.has(item.personKey)) {
      last30dPeopleMap.set(item.personKey, item);
    }
    if (item.lastSeenAtMs >= last7dCutoff) last7dPeople.add(item.personKey);
    if (item.lastSeenAtMs >= last24hCutoff) last24hPeople.add(item.personKey);
    if (item.lastSeenAtMs >= todayStartMs) {
      todayDevices += 1;
      todayPeople.add(item.personKey);
    }
    if (item.lastSeenAtMs >= activeCutoff) {
      activeDevices.push(item);
      activeByTab[item.tab] = (activeByTab[item.tab] || 0) + 1;
      if (!activePeopleMap.has(item.personKey)) {
        activePeopleMap.set(item.personKey, item);
      }
    }
  }

  const activeByProg = { tr: 0, en: 0, unknown: 0 };
  const activeByPlatform = { ios: 0, android: 0, desktop: 0, pwa: 0 };
  let activeStudentsNow = 0;
  let activeGuestsNow = 0;
  let activeAdminsNow = 0;

  for (const person of activePeopleMap.values()) {
    if (person.prog === 'tr') activeByProg.tr += 1;
    else if (person.prog === 'en') activeByProg.en += 1;
    else activeByProg.unknown += 1;

    if (person.role === 'student') activeStudentsNow += 1;
    else if (person.role === 'admin') activeAdminsNow += 1;
    else activeGuestsNow += 1;
  }

  for (const dev of activeDevices) {
    activeByPlatform[dev.platform] = (activeByPlatform[dev.platform] || 0) + 1;
    if (dev.pwa) activeByPlatform.pwa += 1;
  }

  const total30dByProg = { tr: 0, en: 0, unknown: 0 };
  const total30dByPlatform = { ios: 0, android: 0, desktop: 0, pwa: 0 };
  let total30dStudents = 0;
  let total30dGuests = 0;

  for (const person of last30dPeopleMap.values()) {
    if (person.prog === 'tr') total30dByProg.tr += 1;
    else if (person.prog === 'en') total30dByProg.en += 1;
    else total30dByProg.unknown += 1;

    if (person.role === 'guest') total30dGuests += 1;
    else total30dStudents += 1;
  }

  for (const dev of allDocs) {
    if (dev.lastSeenAtMs < last30dCutoff) continue;
    total30dByPlatform[dev.platform] = (total30dByPlatform[dev.platform] || 0) + 1;
    if (dev.pwa) total30dByPlatform.pwa += 1;
  }

  return {
    fetchedAtMs: nowMs,
    activeWindowMs,
    activePeopleNow: activePeopleMap.size,
    activeDevicesNow: activeDevices.length,
    activeStudentsNow,
    activeGuestsNow,
    activeAdminsNow,
    activeByProg,
    activeByPlatform,
    activeByTab,
    todayUniquePeople: todayPeople.size,
    todayUniqueDevices: todayDevices,
    last24hUniquePeople: last24hPeople.size,
    last7dUniquePeople: last7dPeople.size,
    last30dUniquePeople: last30dPeopleMap.size,
    totalRegisteredDevices: allDocs.length + (Number(db.totalArchivedDevices) || 0),
    total30dByProg,
    total30dByPlatform,
    total30dStudents,
    total30dGuests,
    recentActiveVisitors: activeDevices.slice(0, 24),
  };
}

async function parseJsonBody(request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object') return null;
    return body;
  } catch {
    return null;
  }
}

async function handleStoreApi(request, env, reqUrl, subPath) {
  const bucket = env.MY_BUCKET;
  const method = request.method;
  const parts = subPath.split('/').filter(Boolean).map((p) => decodeURIComponent(p));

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

  // GET /api/store/snapshot -> single request for entire shared app state + materials
  if ((method === 'GET' || method === 'HEAD') && parts.length === 1 && parts[0] === 'snapshot') {
    const [bundle, materials] = await Promise.all([
      readBundle(bucket),
      readMaterialsIndex(bucket),
    ]);
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    return jsonResponse({
      ok: true,
      bundle,
      materials,
      serverTimeMs: Date.now(),
    });
  }

  // PUT /api/store/config/<access|emergencyBanner|maintenance> (Admin)
  if (method === 'PUT' && parts.length === 2 && parts[0] === 'config') {
    if (!(await verifySecret(request, env))) {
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
    return jsonResponse({ ok: true, key: cfgKey, data: bundle.config[cfgKey] });
  }

  // PUT /api/store/collection/<col>/<id> (Admin)
  if (method === 'PUT' && parts.length === 3 && parts[0] === 'collection') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const col = parts[1];
    const docId = parts[2];
    if (!ADMIN_WRITE_COLLECTIONS.has(col) || !VALID_ID_RE.test(docId)) {
      return jsonResponse({ ok: false, error: 'INVALID_COLLECTION_OR_ID' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const bundle = await readBundle(bucket);
    bundle[col][docId] = { ...body, id: docId, updatedAtMs: Number(body.updatedAtMs) || Date.now() };
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, collection: col, id: docId, data: bundle[col][docId] });
  }

  // DELETE /api/store/collection/<col>/<id> (Admin)
  if (method === 'DELETE' && parts.length === 3 && parts[0] === 'collection') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    const col = parts[1];
    const docId = parts[2];
    if (!ADMIN_DELETE_COLLECTIONS.has(col) || !VALID_ID_RE.test(docId)) {
      return jsonResponse({ ok: false, error: 'INVALID_COLLECTION_OR_ID' }, 400);
    }
    const bundle = await readBundle(bucket);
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
    const data = await readJsonKey(bucket, `_db/prefs/${cloudKey}.json`, null);
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    return jsonResponse({ ok: true, exists: Boolean(data), data });
  }

  // PUT /api/store/prefs/<cloudKey> (Student)
  if (method === 'PUT' && parts.length === 2 && parts[0] === 'prefs') {
    const cloudKey = parts[1].toLowerCase();
    if (!VALID_HEX64_RE.test(cloudKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_CLOUD_KEY' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const validMbu = ['', 'I', 'II', 'III', 'IV', 'V'];
    const validLab = ['', '1', '2'];
    const g = validMbu.includes(String(body.g || '')) ? String(body.g || '') : '';
    const l = validLab.includes(String(body.l || '')) ? String(body.l || '') : '';
    const m = body.m === 'h' ? 'h' : 'd';
    const p = body.p === 'en' ? 'en' : body.p === 'tr' ? 'tr' : '';
    const t = Math.max(1, Math.floor(Number(body.t) || Date.now()));
    const compact = { g, l, m, p, t };
    await writeJsonKey(bucket, `_db/prefs/${cloudKey}.json`, compact);
    return jsonResponse({ ok: true, data: compact });
  }

  // POST /api/store/studentFeedback (Public student submission)
  if (method === 'POST' && parts.length === 1 && parts[0] === 'studentFeedback') {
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

  // POST /api/store/poll-vote/<pollId> (Public student vote)
  if (method === 'POST' && parts.length === 2 && parts[0] === 'poll-vote') {
    const pollId = parts[1];
    if (!VALID_ID_RE.test(pollId)) {
      return jsonResponse({ ok: false, error: 'INVALID_POLL_ID' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const optionIndex = Number(body.optionIndex);
    const prevChoice = body.prevChoice === null || body.prevChoice === undefined ? null : Number(body.prevChoice);
    const bundle = await readBundle(bucket);
    const poll = bundle.livePolls[pollId];
    if (!poll || !poll.active || !Array.isArray(poll.options)) {
      return jsonResponse({ ok: false, error: 'POLL_NOT_ACTIVE' }, 404);
    }
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
      return jsonResponse({ ok: false, error: 'INVALID_OPTION' }, 400);
    }
    const counts = poll.options.map((_, i) => Math.max(0, Math.floor(Number(poll.counts?.[i]) || 0)));
    if (prevChoice !== null && Number.isInteger(prevChoice) && prevChoice >= 0 && prevChoice < counts.length) {
      counts[prevChoice] = Math.max(0, counts[prevChoice] - 1);
    }
    counts[optionIndex] += 1;
    const updated = { ...poll, counts, updatedAtMs: Date.now() };
    bundle.livePolls[pollId] = updated;
    await writeBundle(bucket, bundle);
    return jsonResponse({ ok: true, data: updated });
  }

  // POST /api/store/food-rate/<dateIso> (Public student cafeteria rating)
  if (method === 'POST' && parts.length === 2 && parts[0] === 'food-rate') {
    const dateIso = parts[1];
    if (!VALID_DATE_ISO_RE.test(dateIso)) {
      return jsonResponse({ ok: false, error: 'INVALID_DATE' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const stars = Math.max(1, Math.min(5, Math.round(Number(body.stars) || 0)));
    const tags = Array.isArray(body.tags)
      ? Array.from(new Set(body.tags.filter((t) => Number.isInteger(t) && t >= 0 && t < 6)))
      : [];
    const prevStars = Number(body.prevStars) >= 1 && Number(body.prevStars) <= 5 ? Math.round(Number(body.prevStars)) : null;
    const prevTags = Array.isArray(body.prevTags)
      ? Array.from(new Set(body.prevTags.filter((t) => Number.isInteger(t) && t >= 0 && t < 6)))
      : [];

    const bundle = await readBundle(bucket);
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
    const roomId = parts[1];
    const memberKey = parts[3].toLowerCase();
    if (!VALID_ID_RE.test(roomId) || !VALID_HEX32_RE.test(memberKey)) {
      return jsonResponse({ ok: false, error: 'INVALID_MEMBER_PATH' }, 400);
    }
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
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

  // ==================== VISITOR PRESENCE & ANALYTICS ====================
  // POST /api/store/visitors/beat (Public anonymous device heartbeat)
  if (method === 'POST' && parts.length === 2 && parts[0] === 'visitors' && parts[1] === 'beat') {
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
    const rec = normalizeVisitorRecord(body.id, body);
    if (!rec) return jsonResponse({ ok: false, error: 'INVALID_VISITOR' }, 400);
    const now = Date.now();
    const db = await readVisitorsDb(bucket);
    const prev = db.visitors[rec.id];
    const prevFirstSeen = Number(prev?.firstSeenAtMs) || 0;
    const prevVisits = Number(prev?.visitCount) || 0;
    db.visitors[rec.id] = {
      ...rec,
      firstSeenAtMs: prevFirstSeen > 0 ? Math.min(prevFirstSeen, rec.firstSeenAtMs || now) : rec.firstSeenAtMs || now,
      lastSeenAtMs: now,
      visitCount: Math.max(prevVisits, rec.visitCount),
    };
    await writeVisitorsDb(bucket, db);
    return jsonResponse({ ok: true, serverTimeMs: now });
  }

  // GET /api/store/visitors/stats (Admin-only live usage & unique visitor summary)
  if ((method === 'GET' || method === 'HEAD') && parts.length === 2 && parts[0] === 'visitors' && parts[1] === 'stats') {
    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store', ...corsHeaders() } });
    }
    const db = await readVisitorsDb(bucket);
    const now = Date.now();
    const summary = buildVisitorStatsSummary(db, now);
    if (reqUrl.searchParams.get('mode') === 'badge') {
      return jsonResponse({
        ok: true,
        activePeopleNow: summary.activePeopleNow,
        todayUniquePeople: summary.todayUniquePeople,
        serverTimeMs: now,
      });
    }
    return jsonResponse({
      ok: true,
      summary,
      serverTimeMs: now,
    });
  }

  return jsonResponse({ ok: false, error: 'NOT_FOUND' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (!env.MY_BUCKET) {
      return jsonResponse({ ok: false, error: 'BUCKET_NOT_BOUND' }, 500);
    }

    const reqUrl = new URL(request.url);
    const cleanPath = reqUrl.pathname.replace(/^\/+|\/+$/g, '');
    const isWriteMethod = request.method === 'PUT' || request.method === 'POST' || request.method === 'PATCH' || request.method === 'DELETE';
    const isQuotaPoll = cleanPath === 'api/store/quota';
    const isVisitorBeat = cleanPath === 'api/store/visitors/beat';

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
        ctx.waitUntil(flushQuotaTelemetry(env.MY_BUCKET, isWriteMethod && !isVisitorBeat));
      }
    }

    // Full Cloudflare R2 Database API (/api/store/*)
    if (cleanPath === 'api/store' || cleanPath.startsWith('api/store/')) {
      const subPath = cleanPath.slice('api/store'.length).replace(/^\/+/, '');
      return handleStoreApi(request, env, reqUrl, subPath);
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

    // Public read stream for stored lesson PDFs
    if (request.method === 'GET' || request.method === 'HEAD') {
      const rawPathKey = decodeURIComponent(reqUrl.pathname.replace(/^\/+/, ''));
      if (!rawPathKey) {
        return jsonResponse(
          {
            ok: true,
            service: 'inonu-pdf-uploader',
            cloudflareStore: true,
            materialsIndex: true,
          },
          200,
        );
      }
      if (isProtectedInternalKey(rawPathKey)) {
        return jsonResponse({ ok: false, error: 'INVALID_KEY' }, 400);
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
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      headers.set('etag', object.httpEtag);
      return new Response(request.method === 'HEAD' ? null : object.body, {
        status: 200,
        headers,
      });
    }

    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }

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
      const key = extractR2Key(reqUrl.searchParams.get('url'), reqUrl.searchParams.get('name'));
      if (isProtectedInternalKey(key)) {
        return jsonResponse({ ok: false, error: 'MISSING_KEY' }, 400);
      }
      await env.MY_BUCKET.delete(key);
      return jsonResponse({ ok: true, deleted: key });
    }

    return jsonResponse({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
  },
};
