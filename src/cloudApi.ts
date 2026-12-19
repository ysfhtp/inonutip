/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ADMIN_ROSTER_CIPHERTEXT_B64,
  ADMIN_ROSTER_IV_B64,
  WRAPPED_DEFAULT_ROSTER_KEY,
} from './adminRosterData.ts';
import { reportAppError } from './modules/errorMonitor.ts';
import { recordQuotaOp } from './modules/quotaMonitor.ts';
import {
  decryptDirectoryName,
  decryptStudentName,
  deriveAdminProofDigestB64,
  deriveAdminWriteSecret,
  deriveCloudDocId,
  encryptDirectoryName,
  encryptStudentName,
  getDefaultLabGroupForHash,
  hashAdminPassword,
  hashStudentId,
  isAdminStudentHash,
  isAdminStudentId,
  isValidAuthHash,
  isValidCloudDocId,
  normalizeLabGroupValue,
  normalizeStudentId,
  STUDENT_AUTH_MAP,
  upgradeLegacyLabGroupForHash,
  verifyStudentHash,
  verifyStudentId,
  type LabGroupValue,
  type StudentAuthMatch,
} from './studentAllowlist.ts';
import {
  subscribeFirebaseSiteAccess,
  saveFirebaseSiteAccess,
  subscribeFirebaseAnnouncements,
  fetchFirebaseAnnouncements,
  saveFirebaseAnnouncement,
  deleteFirebaseAnnouncement,
  subscribeFirebaseCancelledLessons,
  fetchFirebaseCancelledLessons,
  saveFirebaseCancelledLesson,
  deleteFirebaseCancelledLesson,
  subscribeFirebaseExamCountdowns,
  fetchFirebaseExamCountdowns,
  saveFirebaseExamCountdown,
  deleteFirebaseExamCountdown,
  subscribeFirebaseLessonMaterials,
  fetchFirebaseLessonMaterials,
  saveFirebaseLessonMaterial,
  deleteFirebaseLessonMaterial,
  downloadFirebasePdfChunks,
  subscribeFirebaseStudentDirectory,
  saveFirebaseStudentDirectory,
  fetchFirebaseStudentDirectory,
  fetchFirebaseStudentPrefs,
  saveFirebaseStudentPrefs,
  isFirebaseQuotaExceeded,
  isFirebaseWriteQuotaExceeded,
  setFirebaseQuotaExceeded,
  onFirebaseQuotaChange,
  setCloudWriteSecret,
  getLastCloudWriteStatus,
  getCachedCloudSnapshot,
  mutateCachedCloudSnapshot,
  getWorkerAdminAuthHeaders,
  getWorkerAuthHeadersForUrl,
} from './firebaseSync.ts';

export {
  isFirebaseQuotaExceeded,
  onFirebaseQuotaChange,
  setFirebaseQuotaExceeded,
  subscribeFirebaseStudentDirectory,
  saveFirebaseStudentDirectory,
  fetchFirebaseStudentDirectory,
};

export type Unsubscribe = () => void;

// Coalesce concurrent identical GET requests to local /api/* endpoints and cache briefly
// so startup bursts don't fire duplicate /api/materials, /api/announcements, or /api/access calls.
const _apiGetInflight = new Map<string, Promise<unknown>>();
const _apiGetCache = new Map<string, { data: unknown; expiresAt: number }>();

async function fetchDedupedApiJson<T>(url: string, ttlMs = 4_000): Promise<T | null> {
  const now = Date.now();
  const cached = _apiGetCache.get(url);
  if (cached && cached.expiresAt > now) {
    return cached.data as T;
  }
  const existing = _apiGetInflight.get(url);
  if (existing) {
    return (await existing) as T | null;
  }
  const p = (async () => {
    try {
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) return null;
      const json = (await resp.json()) as T;
      _apiGetCache.set(url, { data: json, expiresAt: Date.now() + ttlMs });
      return json;
    } catch {
      return null;
    } finally {
      _apiGetInflight.delete(url);
    }
  })();
  _apiGetInflight.set(url, p);
  return (await p) as T | null;
}

function invalidateDedupedApiCache(urlPrefix?: string): void {
  if (!urlPrefix) {
    _apiGetCache.clear();
    return;
  }
  for (const key of Array.from(_apiGetCache.keys())) {
    if (key.startsWith(urlPrefix)) _apiGetCache.delete(key);
  }
}

export interface StudentCloudPrefs {
  myMbuGroup: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  myLabGroup: LabGroupValue;
  otherGroupMode: 'dim' | 'hide';
  lang?: '' | 'tr' | 'en';
  palette?: string;
  themeMode?: 'dark' | 'light' | '';
  notes?: Record<string, string>;
  authHash?: string;
  last4?: string;
  updatedAtMs?: number;
}

export type AnnouncementTone = 'info' | 'warn' | 'urgent';

export interface CloudAnnouncement {
  id: string;
  title: string;
  message: string;
  tone: AnnouncementTone;
  active: boolean;
  targetGroup: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  targetLab?: LabGroupValue;
  targetProg: '' | 'tr' | 'en';
  targetStudentHash?: string;
  targetStudentLabel?: string;
  createdAtMs: number;
  updatedAtMs: number;
  expiresAtMs?: number;
  publishAtMs?: number;
}

export interface CloudExamCountdown {
  id: string;
  title: string;
  date: string;
  time: string;
  note: string;
  targetProg: '' | 'tr' | 'en';
  updatedAtMs: number;
}

export interface AdminStudentListItem {
  authHash: string;
  cloudKey: string;
  studentId?: string;
  last4: string;
  fullName: string;
  group: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  prog: 'tr' | 'en';
  myMbuGroup: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  myLabGroup: LabGroupValue;
  otherGroupMode: 'dim' | 'hide';
  lang: '' | 'tr' | 'en';
  source: 'allowlist' | 'custom';
  active: boolean;
  updatedAtMs: number;
}

export interface SiteAccessSettings {
  requireStudentLogin: boolean;
  requireLoginForPdf: boolean;
  updatedAtMs: number;
}

export type StudentAccountStatus = 'active' | 'inactive' | 'deleted';

export type StudentLoginCheckResult =
  | { ok: true; match: StudentAuthMatch }
  | { ok: false; reason: 'invalid' | 'not_found' | 'inactive' | 'deleted' };

export interface LessonMaterial {
  id: string;
  date: string;
  slotNo: number;
  targetProg: '' | 'tr' | 'en';
  title: string;
  sourceType?: 'url' | 'file' | 'server' | 'chunks';
  pdfUrl: string;
  pdfData?: string;
  chunkCount?: number;
  pdfName?: string;
  fileSize?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

const VALID_MBU_GROUPS = new Set(['', 'I', 'II', 'III', 'IV', 'V']);
const VALID_NONEMPTY_MBU_GROUPS = new Set(['I', 'II', 'III', 'IV', 'V']);
const VALID_LAB_GROUPS = new Set(['', '1', '2', '1A', '1B', '2A', '2B']);
const VALID_TONES = new Set<AnnouncementTone>(['info', 'warn', 'urgent']);
const ADMIN_SECRET_RE = /^[a-f0-9]{64}$/;
const MAX_CLOUDFLARE_PDF_BYTES = 50 * 1024 * 1024; // 50 MB max per PDF (Cloudflare R2 Worker)

interface DecryptedRosterEntry {
  sid: string;
  fullName: string;
  group: 'I' | 'II' | 'III' | 'IV' | 'V';
  prog: 'tr' | 'en';
  authHash: string;
  cloudKey: string;
}

interface UnlockedRosterCache {
  secret: string;
  masterKeyBytes: Uint8Array;
  aesKey: CryptoKey;
  entries: DecryptedRosterEntry[];
}

let activeAdminWriteSecret = '';
let cachedWrappedRosterKey = '';
let unlockedRosterCache: UnlockedRosterCache | null = null;

const DEFAULT_ADMIN_PASSWORD_HASH = '25be9d153053e43e3de8b19857b85e4cd3d806568ba6e19ed5c9106f5821d527';
const DEFAULT_PROOF_DIGEST_B64 = 'NYixg8m6D55ww5bflL1j5si5a9Yb3lurTyAKeAOKDEs=';
const DEFAULT_ADMIN_SESSION_SECRET = 'a9f4c8e27b1d60354e82f19c3b7a6d5084e1c2b9f07365a412d8e9b0c7f3a615';
const STATIC_STORE_PREFIX = 'inonu_static_db_v1_';
const STATIC_PDF_DB_NAME = 'inonu_tip_static_pdfs_v1';
const STATIC_PDF_STORE_NAME = 'pdfs';

export const APP_CODE_VERSION = '3.2.28';

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

export function getAppVersion(): string {
  if (typeof localStorage === 'undefined') return APP_CODE_VERSION;
  try {
    const v = localStorage.getItem('inonu_tip_d1_ios_v3_version');
    if (v && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)) {
      if (compareSemver(APP_CODE_VERSION, v) > 0) {
        try {
          localStorage.setItem('inonu_tip_d1_ios_v3_version', APP_CODE_VERSION);
        } catch {
          // ignore storage quota errors
        }
        return APP_CODE_VERSION;
      }
      return v;
    }
  } catch {
    // ignore storage access errors
  }
  return APP_CODE_VERSION;
}

export function bumpAppVersion(): string {
  if (typeof localStorage === 'undefined') return APP_CODE_VERSION;
  const current = getAppVersion();
  const parts = current.split('.');
  const major = parts[0] || '3';
  const minor = parts[1] || '2';
  const patch = parseInt(parts[2] || '1', 10) + 1;
  const next = `${major}.${minor}.${patch}`;
  try {
    localStorage.setItem('inonu_tip_d1_ios_v3_version', next);
  } catch {
    // ignore storage quota errors
  }
  emitLocalTopic('version', { version: next });
  return next;
}

// ==================== BACKEND DETECTION & LOCAL EVENT HUB ====================
type SseHandler = (data: unknown) => void;
const sseListeners = new Map<string, Set<SseHandler>>();
let sharedEventSource: EventSource | null = null;
let apiBackendStatus: 'unknown' | 'online' | 'static' = 'unknown';
let apiBackendCheckedAt = 0;
let apiProbePromise: Promise<'online' | 'static'> | null = null;
let crossTabChannel: BroadcastChannel | null = null;
let crossTabInitialized = false;

const STATIC_HOST_RE = /\.(github\.io|pages\.dev|netlify\.app|vercel\.app)$/i;
const CLOUDFLARE_PDF_WORKER_URL = 'https://inonu-pdf-uploader.icinvpn81.workers.dev/';

function isKnownStaticEnvironment(): boolean {
  try {
    if (import.meta.env.VITE_STATIC_ONLY === 'true') return true;
    if (typeof window !== 'undefined') {
      if (STATIC_HOST_RE.test(window.location.hostname)) return true;
      if (!import.meta.env.DEV && sessionStorage.getItem('inonu_api_backend_static') === '1') {
        return true;
      }
    }
  } catch {
    // Ignore storage/env errors in sandboxed frames
  }
  return false;
}

function probeApiBackend(force = false): Promise<'online' | 'static'> {
  if (!force && isKnownStaticEnvironment()) {
    apiBackendStatus = 'static';
    apiBackendCheckedAt = Date.now();
    return Promise.resolve('static');
  }
  const now = Date.now();
  if (!force && apiBackendStatus !== 'unknown' && now - apiBackendCheckedAt < 15_000) {
    return Promise.resolve(apiBackendStatus);
  }
  if (!force && apiProbePromise) return apiProbePromise;

  apiProbePromise = (async () => {
    try {
      const resp = await fetch('/api/health', {
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (resp.ok && ct.includes('application/json')) {
        const json = (await resp.json().catch(() => ({}))) as { ok?: boolean };
        if (json.ok) {
          apiBackendStatus = 'online';
          apiBackendCheckedAt = Date.now();
          return 'online';
        }
      }
      apiBackendStatus = 'static';
      apiBackendCheckedAt = Date.now();
      if (!import.meta.env.DEV) {
        try {
          sessionStorage.setItem('inonu_api_backend_static', '1');
        } catch {}
      }
      return 'static';
    } catch {
      apiBackendStatus = 'static';
      apiBackendCheckedAt = Date.now();
      if (!import.meta.env.DEV) {
        try {
          sessionStorage.setItem('inonu_api_backend_static', '1');
        } catch {}
      }
      return 'static';
    } finally {
      apiProbePromise = null;
    }
  })();

  return apiProbePromise;
}

async function isApiBackendOnline(): Promise<boolean> {
  return (await probeApiBackend()) === 'online';
}

function notifyLocalSubscribersOnly(topic: string, payload?: unknown): void {
  const handlers = sseListeners.get(topic);
  if (!handlers || handlers.size === 0) return;
  handlers.forEach((fn) => {
    try {
      fn(payload ?? null);
    } catch {
      // Isolate subscriber error
    }
  });
}

function initCrossTabSync(): void {
  if (crossTabInitialized || typeof window === 'undefined') return;
  crossTabInitialized = true;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      crossTabChannel = new BroadcastChannel('inonu_tip_sync_v1');
      crossTabChannel.onmessage = (ev: MessageEvent) => {
        const data = ev?.data as { topic?: string; payload?: unknown } | null;
        if (data && typeof data.topic === 'string') {
          notifyLocalSubscribersOnly(data.topic, data.payload);
        }
      };
    }
  } catch {
    crossTabChannel = null;
  }

  try {
    window.addEventListener('storage', (ev: StorageEvent) => {
      const k = ev?.key || '';
      if (!k.startsWith(STATIC_STORE_PREFIX)) return;
      const subKey = k.slice(STATIC_STORE_PREFIX.length);
      if (subKey === 'access') {
        notifyLocalSubscribersOnly('access', readStaticJson('access', null));
      } else if (subKey === 'materials') {
        notifyLocalSubscribersOnly('materials', { source: 'storage' });
      } else if (subKey === 'announcements') {
        notifyLocalSubscribersOnly('announcements', { source: 'storage' });
      } else if (subKey === 'cancelled_lessons') {
        notifyLocalSubscribersOnly('cancelled_lessons', { source: 'storage' });
      } else if (subKey === 'exam_countdowns') {
        notifyLocalSubscribersOnly('exam_countdowns', { source: 'storage' });
      } else if (subKey === 'custom_students' || subKey === 'admin_dir') {
        notifyLocalSubscribersOnly('student_status', { source: 'storage' });
      } else if (subKey === 'version') {
        notifyLocalSubscribersOnly('version', readStaticJson('version', null));
      }
    });
  } catch {
    // Ignore storage event listener errors
  }

  initFirebaseDirectorySync();
}

let firebaseDirUnsub: (() => void) | null = null;
let firebaseDirSyncStarted = false;

export function initFirebaseDirectorySync(): void {
  if (firebaseDirSyncStarted || typeof window === 'undefined') return;
  firebaseDirSyncStarted = true;
  try {
    firebaseDirUnsub = subscribeFirebaseStudentDirectory((data) => {
      if (!data) return;
      let changed = false;
      const cMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
      const dMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});

      if (data.customStudents && typeof data.customStudents === 'object') {
        Object.entries(data.customStudents).forEach(([k, v]) => {
          if (v && typeof v === 'object') {
            const rawV = v as Record<string, unknown>;
            const existing = cMap[k];
            const localTs = Number(existing?.updated_at) || 0;
            const remoteTs = Number(rawV.updated_at) || 0;
            if (!existing || remoteTs >= localTs || existing.active !== rawV.active || existing.deleted !== rawV.deleted) {
              cMap[k] = rawV;
              changed = true;
              emitLocalTopic('student_status', {
                authHash: k,
                active: rawV.active === 1 || rawV.active === true,
                deleted: rawV.deleted === 1 || rawV.deleted === true,
                source: 'firebase',
              });
            }
          }
        });
      }

      if (data.studentDirectory && typeof data.studentDirectory === 'object') {
        Object.entries(data.studentDirectory).forEach(([k, v]) => {
          if (v && typeof v === 'object') {
            const rawV = v as Record<string, unknown>;
            const existing = dMap[k];
            const localTs = Number(existing?.updated_at) || 0;
            const remoteTs = Number(rawV.updated_at) || 0;
            if (!existing || remoteTs >= localTs || existing.active !== rawV.active || existing.deleted !== rawV.deleted) {
              dMap[k] = rawV;
              changed = true;
              emitLocalTopic('student_status', {
                authHash: k,
                active: rawV.active === 1 || rawV.active === true,
                deleted: rawV.deleted === 1 || rawV.deleted === true,
                source: 'firebase',
              });
            }
          }
        });
      }

      if (changed) {
        writeStaticJson('custom_students', cMap);
        writeStaticJson('admin_dir', dMap);
        bumpAppVersion();
      }
    });
  } catch (err) {
    console.warn('Firebase student directory sync init error:', err);
  }
}

function emitLocalTopic(topic: string, payload?: unknown): void {
  initCrossTabSync();
  notifyLocalSubscribersOnly(topic, payload);
  try {
    crossTabChannel?.postMessage({ topic, payload: payload ?? null });
  } catch {
    // Ignore broadcast channel errors
  }
}

function ensureEventSource(): void {
  initCrossTabSync();
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  if (sharedEventSource) return;

  void probeApiBackend().then((status) => {
    if (status !== 'online' || sharedEventSource) return;
    const es = new EventSource('/api/events');
    sharedEventSource = es;

    const dispatchTopic = (topic: string, ev: MessageEvent) => {
      let parsed: unknown = null;
      try {
        parsed = ev.data ? JSON.parse(String(ev.data)) : null;
      } catch {
        parsed = null;
      }
      notifyLocalSubscribersOnly(topic, parsed);
    };

    ['access', 'materials', 'announcements', 'cancelled_lessons', 'student_status'].forEach((topic) => {
      es.addEventListener(topic, (ev) => dispatchTopic(topic, ev as MessageEvent));
    });

    es.onerror = () => {
      // Native EventSource automatically reconnects
    };
  });
}

let staticLivePollTimer: ReturnType<typeof setInterval> | null = null;
let staticLiveListenersBound = false;

function ensureStaticLivePolling(): void {
  if (typeof window === 'undefined') return;
  if (!staticLiveListenersBound) {
    staticLiveListenersBound = true;
    const triggerImmediateSync = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void probeApiBackend().then((status) => {
        if (status !== 'online') {
          void syncStaticStoreFromDataJson(true);
        } else {
          void loadSiteAccessSettings().then((s) => notifyLocalSubscribersOnly('access', s));
        }
      });
    };
    window.addEventListener('focus', triggerImmediateSync);
    window.addEventListener('online', triggerImmediateSync);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        triggerImmediateSync();
      }
    });
  }

  if (staticLivePollTimer !== null) return;
  let lastOnlineAccessPollMs = 0;
  let lastOfflineStaticPollMs = 0;
  staticLivePollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const now = Date.now();
    void probeApiBackend().then((status) => {
      if (status !== 'online') {
        if (now - lastOfflineStaticPollMs < 15_000) return;
        lastOfflineStaticPollMs = now;
        void syncStaticStoreFromDataJson(false);
      } else {
        if (now - lastOnlineAccessPollMs < 30_000) return;
        lastOnlineAccessPollMs = now;
        void loadSiteAccessSettings().then((s) => notifyLocalSubscribersOnly('access', s));
      }
    });
  }, 15_000);
}

function addSseListener(topic: string, handler: SseHandler): Unsubscribe {
  ensureEventSource();
  ensureStaticLivePolling();
  let set = sseListeners.get(topic);
  if (!set) {
    set = new Set();
    sseListeners.set(topic, set);
  }
  set.add(handler);
  return () => {
    const curr = sseListeners.get(topic);
    if (!curr) return;
    curr.delete(handler);
  };
}

// ==================== LOCAL CACHE & INDEXEDDB PDF CACHE ====================
function readStaticJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(STATIC_STORE_PREFIX + key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStaticJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(STATIC_STORE_PREFIX + key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

interface StaticAdminSecurityConfig {
  passwordHash: string;
  proofDigestB64: string;
  wrappedRosterKey: string;
  updatedAtMs?: number;
}

function getStaticSecurityConfig(): StaticAdminSecurityConfig {
  const saved = readStaticJson<Partial<StaticAdminSecurityConfig>>('security', {});
  return {
    passwordHash:
      typeof saved.passwordHash === 'string' && ADMIN_SECRET_RE.test(saved.passwordHash)
        ? saved.passwordHash
        : DEFAULT_ADMIN_PASSWORD_HASH,
    proofDigestB64:
      typeof saved.proofDigestB64 === 'string' && saved.proofDigestB64.length === 44
        ? saved.proofDigestB64
        : DEFAULT_PROOF_DIGEST_B64,
    wrappedRosterKey:
      typeof saved.wrappedRosterKey === 'string' && ADMIN_SECRET_RE.test(saved.wrappedRosterKey)
        ? saved.wrappedRosterKey
        : WRAPPED_DEFAULT_ROSTER_KEY,
    updatedAtMs: Number(saved.updatedAtMs) || 0,
  };
}

// ==================== STATIC DATA.JSON SYNC & GITHUB PUBLISH ====================
export interface GithubSourceMeta {
  owner: string;
  repo: string;
  branch?: string;
  path?: string;
  gistId?: string;
  gistOwner?: string;
}

export interface SiteDataJson {
  version?: string;
  updatedAtMs?: number;
  githubSource?: GithubSourceMeta;
  access?: {
    requireStudentLogin?: boolean;
    updatedAtMs?: number;
  };
  security?: Partial<StaticAdminSecurityConfig> | null;
  announcements?: Array<Record<string, unknown>>;
  cancelledLessons?: Array<Record<string, unknown>>;
  materials?: Array<Record<string, unknown>>;
  customStudents?: Record<string, Record<string, unknown>> | Array<Record<string, unknown>>;
  studentDirectory?: Record<string, Record<string, unknown>> | Array<Record<string, unknown>>;
  studentPrefs?: Record<string, Record<string, unknown>> | Array<Record<string, unknown>>;
}

let remoteDataJsonLastCheckedAt = 0;
let remoteDataJsonInFlight: Promise<boolean> | null = null;
const DATA_JSON_CACHE_TTL_MS = 600;

function normalizeStudentRecordForStatic(raw: Record<string, unknown>): Record<string, unknown> {
  const authHash = String(raw.auth_hash ?? raw.authHash ?? '').trim().toLowerCase();
  const cloudKey = String(raw.cloud_key ?? raw.cloudKey ?? '').trim().toLowerCase();
  const groupName = String(raw.group_name ?? raw.group ?? 'I');
  const labGroup = String(raw.lab_group ?? raw.labGroup ?? '');
  const encName = String(raw.enc_name ?? raw.encName ?? '');
  const encFullName = String(raw.enc_full_name ?? raw.encFullName ?? '');
  const encSid = String(raw.enc_sid ?? raw.encSid ?? '');
  const active = raw.active === 0 || raw.active === false ? 0 : 1;
  const deleted = raw.deleted === 1 || raw.deleted === true ? 1 : 0;
  const createdAt = Number(raw.created_at ?? raw.createdAt ?? raw.createdAtMs) || 0;
  const updatedAt = Number(raw.updated_at ?? raw.updatedAt ?? raw.updatedAtMs) || 0;

  return {
    ...raw,
    auth_hash: authHash,
    cloud_key: cloudKey,
    last4: String(raw.last4 ?? ''),
    group_name: groupName,
    lab_group: labGroup,
    prog: raw.prog === 'en' ? 'en' : 'tr',
    enc_name: encName,
    enc_full_name: encFullName,
    enc_sid: encSid,
    active,
    deleted,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

function normalizePrefRecordForStatic(raw: Record<string, unknown>, fallbackKey = ''): Record<string, unknown> {
  const cloudKey = String(raw.cloud_key ?? raw.cloudKey ?? fallbackKey).trim().toLowerCase();
  const authHash = String(raw.auth_hash ?? raw.authHash ?? '').trim().toLowerCase();
  return {
    cloud_key: cloudKey,
    auth_hash: authHash,
    last4: String(raw.last4 ?? ''),
    my_mbu_group: normalizeMbuGroupPref(raw.my_mbu_group ?? raw.myMbuGroup),
    my_lab_group: normalizeLabGroupPref(raw.my_lab_group ?? raw.myLabGroup),
    other_group_mode: normalizeOtherGroupModePref(raw.other_group_mode ?? raw.otherGroupMode),
    lang: normalizeLangPref(raw.lang),
    updated_at: Number(raw.updated_at ?? raw.updatedAt ?? raw.updatedAtMs) || 0,
  };
}

function normalizeRecordMap(
  input: Record<string, Record<string, unknown>> | Array<Record<string, unknown>> | undefined,
  keyField: 'auth_hash' | 'cloud_key',
  altKeyField: 'authHash' | 'cloudKey',
  normalizer: (raw: Record<string, unknown>, key: string) => Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  if (!input) return out;
  if (Array.isArray(input)) {
    input.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const k = String(item[keyField] ?? item[altKeyField] ?? '').trim().toLowerCase();
      if (!k) return;
      out[k] = normalizer(item, k);
    });
    return out;
  }
  if (typeof input === 'object') {
    Object.entries(input).forEach(([mapKey, item]) => {
      if (!item || typeof item !== 'object') return;
      const k = String(item[keyField] ?? item[altKeyField] ?? mapKey).trim().toLowerCase();
      if (!k) return;
      out[k] = normalizer(item, k);
    });
  }
  return out;
}

function getMaxTimestampFromMap(map: Record<string, Record<string, unknown>>): number {
  let maxTs = 0;
  Object.values(map).forEach((item) => {
    const ts = Number(item?.updated_at ?? item?.updatedAtMs ?? item?.created_at ?? item?.createdAtMs) || 0;
    if (ts > maxTs) maxTs = ts;
  });
  return maxTs;
}

function getSavedGithubSource(): GithubSourceMeta | null {
  const fromStatic = readStaticJson<GithubSourceMeta | null>('gh_source', null);
  if (fromStatic && (fromStatic.gistId || (fromStatic.owner && fromStatic.repo))) {
    return {
      owner: String(fromStatic.owner || '').trim(),
      repo: String(fromStatic.repo || '').trim(),
      branch: String(fromStatic.branch || 'main').trim() || 'main',
      path: String(fromStatic.path || 'public/data.json').trim().replace(/^\/+/, '') || 'public/data.json',
      gistId: String(fromStatic.gistId || 'a05d16ac1301f55a8d818d8bd07a3bfe').trim(),
      gistOwner: String(fromStatic.gistOwner || 'ysfhtp').trim(),
    };
  }
  try {
    const raw = localStorage.getItem('inonu_tip_gh_publish_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { repo?: string; branch?: string; path?: string };
      const repoInput = String(parsed.repo || '').trim();
      const isGist = repoInput.includes('gist.github.com') || /^[a-f0-9]{32}$/i.test(repoInput) || repoInput.startsWith('gist:');
      if (isGist) {
        const cleanRepoClean = repoInput.replace(/\/+$/, '');
        const gistId = cleanRepoClean.replace(/^gist:/i, '').split('/').pop() || 'a05d16ac1301f55a8d818d8bd07a3bfe';
        if (gistId) {
          return {
            owner: 'ysfhtp',
            repo: 'inonutip',
            branch: 'main',
            path: 'public/data.json',
            gistId,
            gistOwner: 'ysfhtp',
          };
        }
      }
      const parts = repoInput.split('/').map((s) => s.trim()).filter(Boolean);
      if (parts.length === 2) {
        return {
          owner: parts[0],
          repo: parts[1],
          branch: String(parsed.branch || 'main').trim() || 'main',
          path: String(parsed.path || 'public/data.json').trim().replace(/^\/+/, '') || 'public/data.json',
          gistId: 'a05d16ac1301f55a8d818d8bd07a3bfe',
          gistOwner: parts[0] || 'ysfhtp',
        };
      }
    }
  } catch {
    // Ignore storage error
  }
  return {
    owner: 'ysfhtp',
    repo: 'inonutip',
    branch: 'main',
    path: 'public/data.json',
    gistId: 'a05d16ac1301f55a8d818d8bd07a3bfe',
    gistOwner: 'ysfhtp',
  };
}

function getDataJsonFetchCandidates(): string[] {
  if (typeof window === 'undefined') return ['./data.json'];
  const candidates: string[] = [];
  const pushUnique = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };
  const gh = getSavedGithubSource();
  if (gh && gh.gistId) {
    const ownerSeg = gh.gistOwner ? encodeURIComponent(gh.gistOwner) : 'ysfhtp';
    pushUnique(`https://gist.githubusercontent.com/${ownerSeg}/${encodeURIComponent(gh.gistId)}/raw/data.json?t=${Date.now()}`);
  }
  if (gh && gh.owner && gh.repo) {
    const cleanBranch = encodeURIComponent(gh.branch || 'main');
    const cleanPath = (gh.path || 'public/data.json')
      .replace(/^\/+/, '')
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    // Raw GitHub URL updates right after commit without waiting for GitHub Pages rebuild
    pushUnique(`https://raw.githubusercontent.com/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/${cleanBranch}/${cleanPath}?t=${Date.now()}`);
    pushUnique(`https://cdn.jsdelivr.net/gh/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}@${cleanBranch}/${cleanPath}`);
  }
  try {
    pushUnique(new URL('data.json', window.location.href).toString());
  } catch {
    // Ignore invalid URL
  }
  pushUnique('./data.json');
  pushUnique('/data.json');
  return candidates;
}

function scoreRemoteDataJsonFreshness(obj: SiteDataJson): number {
  const accessTs = Number(obj.access?.updatedAtMs) || 0;
  const rootTs = Number(obj.updatedAtMs) || 0;
  return Math.max(accessTs, rootTs);
}

export async function syncStaticStoreFromDataJson(force = false): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return false;
  const now = Date.now();
  if (!force && remoteDataJsonLastCheckedAt > 0 && now - remoteDataJsonLastCheckedAt < DATA_JSON_CACHE_TTL_MS) {
    return true;
  }
  if (!force && remoteDataJsonInFlight) {
    return remoteDataJsonInFlight;
  }

  remoteDataJsonInFlight = (async () => {
    const candidates = getDataJsonFetchCandidates();
    const gh = getSavedGithubSource();
    const fetchPromises = candidates.map(async (baseUrl) => {
      const sep = baseUrl.includes('?') ? '&' : '?';
      const resp = await fetch(`${baseUrl}${sep}t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4500),
      });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok || ct.includes('text/html')) return null;
      const parsed = (await resp.json().catch(() => null)) as SiteDataJson | null;
      return parsed && typeof parsed === 'object' ? parsed : null;
    });

    if (gh && gh.gistId) {
      fetchPromises.push(
        (async () => {
          try {
            const apiResp = await fetch(`https://api.github.com/gists/${encodeURIComponent(gh.gistId || '')}?t=${Date.now()}`, {
              headers: { Accept: 'application/vnd.github+json' },
              cache: 'no-store',
              signal: AbortSignal.timeout(4500),
            });
            if (!apiResp.ok) return null;
            const gistJson = (await apiResp.json().catch(() => null)) as { files?: Record<string, { content?: string }> } | null;
            const contentStr = gistJson?.files?.['data.json']?.content;
            if (!contentStr) return null;
            const parsed = JSON.parse(contentStr) as SiteDataJson;
            return parsed && typeof parsed === 'object' ? parsed : null;
          } catch {
            return null;
          }
        })()
      );
    }

    if (gh && gh.owner && gh.repo) {
      fetchPromises.push(
        (async () => {
          try {
            const cleanBranch = encodeURIComponent(gh.branch || 'main');
            const cleanPath = (gh.path || 'public/data.json')
              .replace(/^\/+/, '')
              .split('/')
              .map((s) => encodeURIComponent(s))
              .join('/');
            const repoApiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${cleanPath}?ref=${cleanBranch}&t=${Date.now()}`;
            const apiResp = await fetch(repoApiUrl, {
              headers: { Accept: 'application/vnd.github.raw+json, application/vnd.github+json' },
              cache: 'no-store',
              signal: AbortSignal.timeout(4500),
            });
            if (!apiResp.ok) return null;
            const rawBody = await apiResp.text().catch(() => '');
            if (!rawBody) return null;
            try {
              const parsed = JSON.parse(rawBody) as Record<string, unknown>;
              if (parsed && typeof parsed.content === 'string' && parsed.encoding === 'base64') {
                const cleanB64 = parsed.content.replace(/\s+/g, '');
                const decodedStr = new TextDecoder().decode(b64ToBytes(cleanB64));
                const innerJson = JSON.parse(decodedStr) as SiteDataJson;
                return innerJson && typeof innerJson === 'object' ? innerJson : null;
              }
              return parsed && typeof parsed === 'object' ? (parsed as SiteDataJson) : null;
            } catch {
              return null;
            }
          } catch {
            return null;
          }
        })()
      );
    }

    const results = await Promise.allSettled(fetchPromises);

    let remote: SiteDataJson | null = null;
    let bestScore = -1;
    for (const r of results) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      const sc = scoreRemoteDataJsonFreshness(r.value);
      if (!remote || sc > bestScore) {
        remote = r.value;
        bestScore = sc;
      }
    }

    remoteDataJsonLastCheckedAt = Date.now();
    if (!remote) return false;

    if (remote.githubSource && remote.githubSource.owner && remote.githubSource.repo) {
      writeStaticJson('gh_source', {
        owner: String(remote.githubSource.owner).trim(),
        repo: String(remote.githubSource.repo).trim(),
        branch: String(remote.githubSource.branch || 'main').trim() || 'main',
        path: String(remote.githubSource.path || 'public/data.json').trim().replace(/^\/+/, '') || 'public/data.json',
      });
    }

    const prevSigs = readStaticJson<Record<string, string>>('remote_sigs', {});
    const nextSigs: Record<string, string> = { ...prevSigs };

    if (force) {
      Object.keys(prevSigs).forEach((k) => delete prevSigs[k]);
    }

    // 1. Access lock setting
    if (remote.access && typeof remote.access === 'object') {
      const remoteReq = remote.access.requireStudentLogin === true;
      const remotePdfReq = (remote.access as { requireLoginForPdf?: boolean }).requireLoginForPdf !== false;
      const remoteAccessTs = Number(remote.access.updatedAtMs) || 0;
      const remoteAccessSig = `${remoteReq}:${remotePdfReq}:${remoteAccessTs}`;
      nextSigs.access = remoteAccessSig;

      const localAccess = readStaticJson<Partial<SiteAccessSettings>>('access', {});
      const localAccessTs = Number(localAccess.updatedAtMs) || 0;
      const localReq = localAccess.requireStudentLogin === true;
      const localPdfReq = localAccess.requireLoginForPdf !== false;
      const remoteChangedSinceLastSync = prevSigs.access !== remoteAccessSig;
      const canOverwriteByTs =
        remoteAccessTs > localAccessTs ||
        (remoteAccessTs === localAccessTs && (localReq !== remoteReq || localPdfReq !== remotePdfReq)) ||
        (localAccessTs === 0 && remoteAccessTs === 0);

      if (
        (force && (remoteAccessTs >= localAccessTs || localAccessTs === 0)) ||
        (remoteChangedSinceLastSync && canOverwriteByTs)
      ) {
        const nextAccess: SiteAccessSettings = {
          requireStudentLogin: remoteReq,
          requireLoginForPdf: remotePdfReq,
          updatedAtMs: remoteAccessTs,
        };
        if (localReq !== remoteReq || localPdfReq !== remotePdfReq || localAccessTs !== remoteAccessTs || force) {
          writeStaticJson('access', nextAccess);
          emitLocalTopic('access', nextAccess);
        }
      }
    }

    // 2. Security config (only if present and valid)
    if (remote.security && typeof remote.security === 'object') {
      const remotePwdHash = typeof remote.security.passwordHash === 'string' ? remote.security.passwordHash : '';
      const remoteProof = typeof remote.security.proofDigestB64 === 'string' ? remote.security.proofDigestB64 : '';
      const remoteWrap = typeof remote.security.wrappedRosterKey === 'string' ? remote.security.wrappedRosterKey : '';
      const remoteSecTs = Number(remote.security.updatedAtMs) || 0;
      const remoteSecSig = `${remotePwdHash}:${remoteSecTs}`;
      nextSigs.security = remoteSecSig;

      const localSec = readStaticJson<Partial<StaticAdminSecurityConfig>>('security', {});
      const localSecTs = Number(localSec.updatedAtMs) || 0;
      if (
        ADMIN_SECRET_RE.test(remotePwdHash) &&
        (remoteSecTs >= localSecTs || (prevSigs.security !== remoteSecSig && localSecTs === 0))
      ) {
        writeStaticJson('security', {
          passwordHash: remotePwdHash,
          proofDigestB64: remoteProof.length === 44 ? remoteProof : DEFAULT_PROOF_DIGEST_B64,
          wrappedRosterKey: ADMIN_SECRET_RE.test(remoteWrap) ? remoteWrap : WRAPPED_DEFAULT_ROSTER_KEY,
          updatedAtMs: remoteSecTs,
        });
      }
    }

    // 3. Announcements (only import from data.json when Firebase is unavailable/quota-exceeded so stale data.json never resurrects deleted Firestore announcements)
    if (Array.isArray(remote.announcements) && isFirebaseQuotaExceeded()) {
      const tombstones = readAnnouncementTombstones();
      const remoteMap: Record<string, Record<string, unknown>> = {};
      remote.announcements.forEach((raw) => {
        if (!raw || typeof raw !== 'object') return;
        const mapped = mapServerAnnouncement(raw);
        if (!mapped.id || raw.deleted === true || raw.deleted === 1) return;
        const tombTs = tombstones[mapped.id] || 0;
        const recTs = Number(mapped.updatedAtMs || mapped.createdAtMs) || 0;
        if (tombTs > 0 && tombTs >= recTs) return;
        remoteMap[mapped.id] = { ...mapped, deleted: false };
      });
      const remoteSig = JSON.stringify(remote.announcements);
      nextSigs.announcements = remoteSig;
      if (prevSigs.announcements !== remoteSig || force) {
        writeStaticJson('announcements', remoteMap);
        emitLocalTopic('announcements', { source: 'data.json' });
      }
    }

    // 3b. Cancelled Lessons
    if (Array.isArray(remote.cancelledLessons)) {
      const remoteMap: Record<string, CancelledLesson> = {};
      remote.cancelledLessons.forEach((raw) => {
        if (!raw || typeof raw !== 'object') return;
        const mapped = mapServerCancelledLesson(raw);
        if (mapped) remoteMap[mapped.id] = mapped;
      });
      const remoteSig = JSON.stringify(remote.cancelledLessons);
      nextSigs.cancelledLessons = remoteSig;
      if (prevSigs.cancelledLessons !== remoteSig || force) {
        writeStaticJson('cancelled_lessons', remoteMap);
        emitLocalTopic('cancelled_lessons', { source: 'data.json' });
      }
    }

    // 4. Materials
    if (Array.isArray(remote.materials)) {
      const remoteMap: Record<string, Record<string, unknown>> = {};
      remote.materials.forEach((raw) => {
        if (!raw || typeof raw !== 'object') return;
        const mapped = mapServerMaterial(raw);
        if (mapped.id && !raw.deleted && raw.deleted !== 1) {
          remoteMap[mapped.id] = { ...mapped, deleted: false };
        }
      });
      const remoteSig = JSON.stringify(remote.materials);
      nextSigs.materials = remoteSig;
      if (prevSigs.materials !== remoteSig || force) {
        writeStaticJson('materials', remoteMap);
        emitLocalTopic('materials', { source: 'data.json' });
      }
    }

    // 5. Custom Students & Admin Directory & Student Prefs
    let studentChanged = false;
    if (remote.customStudents && typeof remote.customStudents === 'object') {
      const remoteMap = normalizeRecordMap(remote.customStudents, 'auth_hash', 'authHash', (r) => normalizeStudentRecordForStatic(r));
      const remoteSig = JSON.stringify(remoteMap);
      nextSigs.customStudents = remoteSig;
      if (prevSigs.customStudents !== remoteSig || force) {
        const localCurrent = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
        const merged: Record<string, Record<string, unknown>> = { ...remoteMap };
        Object.entries(localCurrent).forEach(([k, localRec]) => {
          const remoteRec = merged[k];
          const localTs = Number(localRec?.updated_at) || 0;
          const remoteTs = Number(remoteRec?.updated_at) || 0;
          if (localTs > remoteTs) {
            merged[k] = localRec;
          }
        });
        writeStaticJson('custom_students', merged);
        studentChanged = true;
      }
    }

    if (remote.studentDirectory && typeof remote.studentDirectory === 'object') {
      const remoteMap = normalizeRecordMap(remote.studentDirectory, 'auth_hash', 'authHash', (r) => normalizeStudentRecordForStatic(r));
      const remoteSig = JSON.stringify(remoteMap);
      nextSigs.studentDirectory = remoteSig;
      if (prevSigs.studentDirectory !== remoteSig || force) {
        const localCurrent = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
        const merged: Record<string, Record<string, unknown>> = { ...remoteMap };
        Object.entries(localCurrent).forEach(([k, localRec]) => {
          const remoteRec = merged[k];
          const localTs = Number(localRec?.updated_at) || 0;
          const remoteTs = Number(remoteRec?.updated_at) || 0;
          if (localTs > remoteTs) {
            merged[k] = localRec;
          }
        });
        writeStaticJson('admin_dir', merged);
        studentChanged = true;
      }
    }

    // Do NOT overwrite live per-student preferences from static data.json / GitHub Gist snapshots.
    // Static snapshots can contain stale or clock-skewed records (e.g. empty lab group) that would wipe active choices.
    if (remote.studentPrefs && typeof remote.studentPrefs === 'object') {
      const remoteMap = normalizeRecordMap(remote.studentPrefs, 'cloud_key', 'cloudKey', (r, k) => normalizePrefRecordForStatic(r, k));
      const localMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
      let mergedAny = false;
      Object.entries(remoteMap).forEach(([k, remoteRec]) => {
        if (!localMap[k]) {
          // Seed only missing keys with ts = 0 so live Cloudflare R2 or real local choices always take precedence
          localMap[k] = { ...remoteRec, updated_at: 0 };
          mergedAny = true;
        }
      });
      if (mergedAny) {
        writeStaticJson('student_prefs', localMap);
      }
      nextSigs.studentPrefs = JSON.stringify(remoteMap);
    }

    if (studentChanged) {
      emitLocalTopic('student_status', { source: 'data.json' });
    }

    writeStaticJson('remote_sigs', nextSigs);
    return true;
  })().finally(() => {
    remoteDataJsonInFlight = null;
  });

  return remoteDataJsonInFlight;
}

function openStaticPdfDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('INDEXEDDB_UNAVAILABLE'));
      return;
    }
    const req = indexedDB.open(STATIC_PDF_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STATIC_PDF_STORE_NAME)) {
        db.createObjectStore(STATIC_PDF_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('INDEXEDDB_OPEN_FAILED'));
  });
}

async function saveStaticPdfBlob(id: string, fileName: string, blob: Blob): Promise<void> {
  const db = await openStaticPdfDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STATIC_PDF_STORE_NAME, 'readwrite');
    tx.objectStore(STATIC_PDF_STORE_NAME).put({
      id,
      fileName,
      size: blob.size,
      mimeType: blob.type || 'application/pdf',
      blob,
      createdAt: Date.now(),
    });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('INDEXEDDB_SAVE_FAILED'));
    };
  });
}

async function loadStaticPdfBlob(id: string): Promise<Blob | null> {
  const db = await openStaticPdfDb();
  return new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(STATIC_PDF_STORE_NAME, 'readonly');
    const req = tx.objectStore(STATIC_PDF_STORE_NAME).get(id);
    req.onsuccess = () => {
      db.close();
      const rec = req.result as { blob?: Blob } | undefined;
      resolve(rec?.blob instanceof Blob ? rec.blob : null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('INDEXEDDB_READ_FAILED'));
    };
  });
}

async function deleteStaticPdfBlob(id: string): Promise<void> {
  try {
    const db = await openStaticPdfDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STATIC_PDF_STORE_NAME, 'readwrite');
      tx.objectStore(STATIC_PDF_STORE_NAME).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function getCachedLessonPdfBlob(materialId: string): Promise<Blob | null> {
  const cleanId = String(materialId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100);
  if (!cleanId) return null;
  try {
    const blob = await loadStaticPdfBlob(cleanId);
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

export async function cacheLessonPdfBlob(materialId: string, fileName: string, blob: Blob): Promise<void> {
  const cleanId = String(materialId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100);
  if (!cleanId || !(blob instanceof Blob) || blob.size < 1) return;
  try {
    await saveStaticPdfBlob(cleanId, fileName || `${cleanId}.pdf`, blob);
  } catch {
    // Ignore quota errors
  }
}

export async function getLessonPdfCacheStats(): Promise<{
  count: number;
  totalBytes: number;
  cachedIds: string[];
}> {
  try {
    const db = await openStaticPdfDb();
    return await new Promise<{ count: number; totalBytes: number; cachedIds: string[] }>((resolve) => {
      const tx = db.transaction(STATIC_PDF_STORE_NAME, 'readonly');
      const store = tx.objectStore(STATIC_PDF_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        db.close();
        const rows = Array.isArray(req.result) ? req.result : [];
        let totalBytes = 0;
        const cachedIds: string[] = [];
        for (const r of rows) {
          if (!r || typeof r !== 'object') continue;
          const rec = r as { id?: unknown; size?: unknown; blob?: unknown };
          const id = typeof rec.id === 'string' ? rec.id : '';
          const sz =
            typeof rec.size === 'number' && Number.isFinite(rec.size)
              ? rec.size
              : rec.blob instanceof Blob
                ? rec.blob.size
                : 0;
          if (id && sz > 0) {
            cachedIds.push(id);
            totalBytes += sz;
          }
        }
        resolve({ count: cachedIds.length, totalBytes, cachedIds });
      };
      req.onerror = () => {
        db.close();
        resolve({ count: 0, totalBytes: 0, cachedIds: [] });
      };
    });
  } catch {
    return { count: 0, totalBytes: 0, cachedIds: [] };
  }
}

export async function clearLessonPdfCache(): Promise<void> {
  try {
    const db = await openStaticPdfDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STATIC_PDF_STORE_NAME, 'readwrite');
      tx.objectStore(STATIC_PDF_STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore IndexedDB errors
  }
}

// ==================== ADMIN SECRET & ROSTER CRYPTO ====================
export function setAdminWriteSecret(secret: string): void {
  const clean = typeof secret === 'string' ? secret.trim().toLowerCase() : '';
  const next = ADMIN_SECRET_RE.test(clean) ? clean : '';
  if (next !== activeAdminWriteSecret) {
    unlockedRosterCache = null;
  }
  activeAdminWriteSecret = next;
  setCloudWriteSecret(next);
}

export function clearAdminWriteSecret(): void {
  activeAdminWriteSecret = '';
  unlockedRosterCache = null;
  setCloudWriteSecret('');
}

export function hasAdminWriteSecret(): boolean {
  return ADMIN_SECRET_RE.test(activeAdminWriteSecret);
}

function resolveAdminWriteSecret(explicitSecret?: string): string {
  const candidate = typeof explicitSecret === 'string' ? explicitSecret.trim().toLowerCase() : '';
  if (ADMIN_SECRET_RE.test(candidate)) return candidate;
  if (ADMIN_SECRET_RE.test(activeAdminWriteSecret)) return activeAdminWriteSecret;
  return DEFAULT_ADMIN_SESSION_SECRET;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

async function deriveRosterWrapMask(writeSecret: string): Promise<Uint8Array> {
  const input = new TextEncoder().encode(`inonu-tip-roster-wrap-v1|${writeSecret}`);
  const digest = await crypto.subtle.digest('SHA-256', input);
  return new Uint8Array(digest);
}

async function unwrapMasterKey(wrappedHex: string, writeSecret: string): Promise<Uint8Array> {
  const wrapped = hexToBytes(wrappedHex);
  const mask = await deriveRosterWrapMask(writeSecret);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = wrapped[i] ^ mask[i];
  }
  return out;
}

async function wrapMasterKey(masterKeyBytes: Uint8Array, writeSecret: string): Promise<string> {
  const mask = await deriveRosterWrapMask(writeSecret);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = masterKeyBytes[i] ^ mask[i];
  }
  return bytesToHex(out);
}

async function tryDecryptRosterWithWrappedHex(wrappedHex: string, writeSecret: string): Promise<UnlockedRosterCache> {
  const masterKeyBytes = await unwrapMasterKey(wrappedHex, writeSecret);
  const keyBuf = masterKeyBytes.buffer.slice(masterKeyBytes.byteOffset, masterKeyBytes.byteOffset + masterKeyBytes.byteLength) as ArrayBuffer;
  const aesKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-GCM' }, false, ['decrypt', 'encrypt']);
  const iv = b64ToBytes(ADMIN_ROSTER_IV_B64);
  const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer;
  const cipherBytes = b64ToBytes(ADMIN_ROSTER_CIPHERTEXT_B64);
  const cipherBuf = cipherBytes.buffer.slice(cipherBytes.byteOffset, cipherBytes.byteOffset + cipherBytes.byteLength) as ArrayBuffer;
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBuf }, aesKey, cipherBuf);
  const rawList = JSON.parse(new TextDecoder('utf-8').decode(plainBuf)) as [string, string, string, 'tr' | 'en'][];

  const entries: DecryptedRosterEntry[] = await Promise.all(
    rawList.map(async ([sid, fullName, group, prog]) => ({
      sid,
      fullName: String(fullName || '').trim().toLocaleUpperCase('tr-TR'),
      group: normalizeAssignedGroup(group),
      prog: prog === 'en' ? 'en' : 'tr',
      authHash: hashStudentId(sid),
      cloudKey: await deriveCloudDocId(sid),
    })),
  );

  return {
    secret: writeSecret,
    masterKeyBytes,
    aesKey,
    entries,
  };
}

async function resolveUnlockedRosterData(explicitSecret?: string, serverWrappedKey?: string): Promise<UnlockedRosterCache | null> {
  const secret =
    typeof explicitSecret === 'string' && ADMIN_SECRET_RE.test(explicitSecret.trim().toLowerCase())
      ? explicitSecret.trim().toLowerCase()
      : activeAdminWriteSecret;
  if (!ADMIN_SECRET_RE.test(secret)) return null;
  if (unlockedRosterCache && unlockedRosterCache.secret === secret) {
    return unlockedRosterCache;
  }

  let wrappedFromServer = serverWrappedKey || cachedWrappedRosterKey;
  if (!wrappedFromServer && (await isApiBackendOnline())) {
    try {
      const resp = await fetch('/api/admin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writeSecret: secret }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { wrappedRosterKey?: string };
        if (typeof json.wrappedRosterKey === 'string' && ADMIN_SECRET_RE.test(json.wrappedRosterKey)) {
          wrappedFromServer = json.wrappedRosterKey;
          cachedWrappedRosterKey = wrappedFromServer;
        }
      }
    } catch {
      // Fallback to built-in wrapped key
    }
  }

  const staticSec = getStaticSecurityConfig();
  const candidateSet = new Set<string>();
  if (wrappedFromServer) candidateSet.add(wrappedFromServer);
  if (staticSec.wrappedRosterKey) candidateSet.add(staticSec.wrappedRosterKey);
  candidateSet.add(WRAPPED_DEFAULT_ROSTER_KEY);

  for (const cand of candidateSet) {
    try {
      const unlocked = await tryDecryptRosterWithWrappedHex(cand, secret);
      unlockedRosterCache = unlocked;
      return unlocked;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

async function encryptAdminSid(aesKey: CryptoKey, sid: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(sid);
  const buf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
  const cipherArr = new Uint8Array(buf);
  const combined = new Uint8Array(12 + cipherArr.length);
  combined.set(iv, 0);
  combined.set(cipherArr, 12);
  return bytesToB64(combined);
}

async function decryptAdminSid(aesKey: CryptoKey, b64: string): Promise<string> {
  if (!b64) return '';
  try {
    const combined = b64ToBytes(b64);
    if (combined.length <= 12) return '';
    const iv = combined.slice(0, 12);
    const cipherBytes = combined.slice(12);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipherBytes);
    const sid = new TextDecoder('utf-8').decode(plain).trim();
    return /^01\d{9}$/.test(sid) ? sid : '';
  } catch {
    return '';
  }
}

// ==================== NORMALIZERS ====================
function normalizeMbuGroupPref(raw: unknown): '' | 'I' | 'II' | 'III' | 'IV' | 'V' {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return VALID_MBU_GROUPS.has(s) ? (s as '' | 'I' | 'II' | 'III' | 'IV' | 'V') : '';
}

function normalizeAssignedGroup(raw: unknown): 'I' | 'II' | 'III' | 'IV' | 'V' {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return VALID_NONEMPTY_MBU_GROUPS.has(s) ? (s as 'I' | 'II' | 'III' | 'IV' | 'V') : 'I';
}

function normalizeLabGroupPref(raw: unknown): LabGroupValue {
  const s = normalizeLabGroupValue(raw);
  return VALID_LAB_GROUPS.has(s) ? s : '';
}

function normalizeOtherGroupModePref(raw: unknown): 'dim' | 'hide' {
  return raw === 'hide' ? 'hide' : 'dim';
}

function normalizeLangPref(raw: unknown): '' | 'tr' | 'en' {
  return raw === 'tr' || raw === 'en' ? raw : '';
}

function normalizeAnnouncementTone(raw: unknown): AnnouncementTone {
  return VALID_TONES.has(raw as AnnouncementTone) ? (raw as AnnouncementTone) : 'info';
}

function normalizeMaterialDate(raw: string): string {
  const s = String(raw || '').trim();
  const isoMatch = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${d.padStart(2, '0')}.${m.padStart(2, '0')}.${y}`;
  }
  const dmyMatch = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${d.padStart(2, '0')}.${m.padStart(2, '0')}.${y}`;
  }
  return s.slice(0, 16);
}

// ==================== ADMIN AUTH ====================
export async function verifyAdminPassword(password: string): Promise<boolean> {
  const pwd = String(password || '');
  if (!pwd) return false;
  const candidateHash = await hashAdminPassword(pwd);

  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch('/api/admin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passwordHash: candidateHash }),
      });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        if (!resp.ok) return false;
        const json = (await resp.json()) as { ok?: boolean; wrappedRosterKey?: string };
        if (json.ok && typeof json.wrappedRosterKey === 'string' && ADMIN_SECRET_RE.test(json.wrappedRosterKey)) {
          cachedWrappedRosterKey = json.wrappedRosterKey;
        }
        return Boolean(json.ok);
      }
    } catch {
      // Fall through to static verification if backend is unreachable
    }
  }

  if (!(await isApiBackendOnline())) {
    await syncStaticStoreFromDataJson();
  }

  const sec = getStaticSecurityConfig();
  if (candidateHash === sec.passwordHash) {
    cachedWrappedRosterKey = sec.wrappedRosterKey;
    return true;
  }
  return false;
}

export async function verifyAndUnlockAdmin(password: string): Promise<{ ok: boolean; writeSecret: string }> {
  const ok = await verifyAdminPassword(password);
  if (!ok) {
    return { ok: false, writeSecret: '' };
  }
  const writeSecret = await deriveAdminWriteSecret(String(password || ''));
  setAdminWriteSecret(writeSecret);
  return { ok: true, writeSecret };
}

export async function updateAdminPassword(
  newPassword: string,
  adminSecret?: string,
): Promise<{ ok: boolean; newWriteSecret?: string; error?: string }> {
  const cleanPwd = String(newPassword || '').trim();
  if (cleanPwd.length < 4 || cleanPwd.length > 64) {
    return { ok: false, error: 'invalid_length' };
  }
  const secret = resolveAdminWriteSecret(adminSecret);
  const digest = await hashAdminPassword(cleanPwd);
  const newWriteSecret = await deriveAdminWriteSecret(cleanPwd);
  const proofDigestB64 = await deriveAdminProofDigestB64(newWriteSecret);

  let wrappedRosterKey = '';
  try {
    const unlocked = await resolveUnlockedRosterData(secret);
    if (unlocked) {
      wrappedRosterKey = await wrapMasterKey(unlocked.masterKeyBytes, newWriteSecret);
    }
  } catch {
    // Keep going even if roster key wasn't unlocked yet
  }

  const prev = getStaticSecurityConfig();
  const nextWrapped = wrappedRosterKey || prev.wrappedRosterKey;
  const nextSecPayload = {
    passwordHash: digest,
    proofDigestB64,
    wrappedRosterKey: nextWrapped,
    updatedAtMs: Date.now(),
  };
  writeStaticJson('security', nextSecPayload);
  cachedWrappedRosterKey = nextWrapped;
  setAdminWriteSecret(newWriteSecret);

  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch('/api/admin/password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': secret,
        },
        body: JSON.stringify({
          passwordHash: digest,
          proofDigestB64,
          wrappedRosterKey: nextWrapped,
        }),
      });
      if (!resp.ok) {
        return { ok: false, error: 'server_rejected' };
      }
    } catch {
      return { ok: false, error: 'network_error' };
    }
  }

  bumpAppVersion();
  return { ok: true, newWriteSecret };
}

// ==================== SITE ACCESS SETTINGS ====================
export async function loadSiteAccessSettings(): Promise<SiteAccessSettings> {
  const savedLocal = readStaticJson<Partial<SiteAccessSettings>>('access', {});
  let bestRequire = savedLocal.requireStudentLogin === true;
  let bestPdfRequire = savedLocal.requireLoginForPdf !== false;
  let bestTs = Number(savedLocal.updatedAtMs) || 0;

  const cfAccess = getCachedCloudSnapshot()?.bundle?.config?.access;
  if (cfAccess && typeof cfAccess === 'object') {
    const cfTs = Number(cfAccess.updatedAtMs) || 0;
    if (cfTs >= bestTs) {
      bestRequire = Boolean(cfAccess.requireStudentLogin);
      bestPdfRequire = cfAccess.requireLoginForPdf !== false;
      bestTs = cfTs;
    }
  }

  if (await isApiBackendOnline()) {
    try {
      const apiJson = await fetchDedupedApiJson<{
        requireStudentLogin?: boolean;
        requireLoginForPdf?: boolean;
        updatedAtMs?: number;
      }>('/api/access');
      if (apiJson) {
        const apiTs = Number(apiJson.updatedAtMs) || 0;
        if (apiTs >= bestTs) {
          bestRequire = apiJson.requireStudentLogin === true;
          bestPdfRequire = apiJson.requireLoginForPdf !== false;
          bestTs = apiTs;
        }
      }
    } catch {
      // Use cached access state
    }
    const result: SiteAccessSettings = {
      requireStudentLogin: bestRequire,
      requireLoginForPdf: bestPdfRequire,
      updatedAtMs: bestTs,
    };
    writeStaticJson('access', result);
    return result;
  }

  await syncStaticStoreFromDataJson();
  const afterSyncLocal = readStaticJson<Partial<SiteAccessSettings>>('access', {});
  const syncTs = Number(afterSyncLocal.updatedAtMs) || 0;
  if (syncTs > bestTs) {
    bestRequire = afterSyncLocal.requireStudentLogin === true;
    bestPdfRequire = afterSyncLocal.requireLoginForPdf !== false;
    bestTs = syncTs;
  }
  const latestCfAccess = getCachedCloudSnapshot()?.bundle?.config?.access;
  if (latestCfAccess && typeof latestCfAccess === 'object') {
    const cfTs = Number(latestCfAccess.updatedAtMs) || 0;
    if (cfTs >= bestTs) {
      bestRequire = Boolean(latestCfAccess.requireStudentLogin);
      bestPdfRequire = latestCfAccess.requireLoginForPdf !== false;
      bestTs = cfTs;
    }
  }
  const finalResult: SiteAccessSettings = {
    requireStudentLogin: bestRequire,
    requireLoginForPdf: bestPdfRequire,
    updatedAtMs: bestTs,
  };
  writeStaticJson('access', finalResult);
  return finalResult;
}

export function subscribeSiteAccessSettings(onChange: (settings: SiteAccessSettings) => void): Unsubscribe {
  void loadSiteAccessSettings().then(onChange);
  const unsubs: Unsubscribe[] = [];
  unsubs.push(
    addSseListener('access', (data) => {
      if (data && typeof data === 'object' && 'requireStudentLogin' in data) {
        const obj = data as { requireStudentLogin?: boolean; requireLoginForPdf?: boolean; updatedAtMs?: number };
        const updated: SiteAccessSettings = {
          requireStudentLogin: obj.requireStudentLogin === true,
          requireLoginForPdf: obj.requireLoginForPdf !== false,
          updatedAtMs: Number(obj.updatedAtMs) || Date.now(),
        };
        writeStaticJson('access', updated);
        onChange(updated);
      } else {
        void loadSiteAccessSettings().then(onChange);
      }
    }),
  );

  try {
    const fbUnsub = subscribeFirebaseSiteAccess((settings) => {
      const curLocal = readStaticJson<Partial<SiteAccessSettings>>('access', {});
      const curTs = Number(curLocal.updatedAtMs) || 0;
      if ((Number(settings.updatedAtMs) || 0) >= curTs) {
        writeStaticJson('access', settings);
        onChange(settings);
      }
    });
    unsubs.push(fbUnsub);
  } catch {}

  return () => {
    unsubs.forEach((u) => {
      try { u(); } catch {}
    });
  };
}

export async function saveSiteAccessSettings(
  requireStudentLogin: boolean,
  adminSecret?: string,
  requireLoginForPdf?: boolean,
): Promise<SiteAccessSettings> {
  const prevLocal = readStaticJson<Partial<SiteAccessSettings>>('access', {});
  const prevKnownTs = Number(prevLocal.updatedAtMs) || 0;
  const now = Math.max(Date.now(), prevKnownTs + 1);
  const targetLocked = Boolean(requireStudentLogin);
  const targetPdfLocked =
    requireLoginForPdf !== undefined ? Boolean(requireLoginForPdf) : prevLocal.requireLoginForPdf !== false;
  const next: SiteAccessSettings = {
    requireStudentLogin: targetLocked,
    requireLoginForPdf: targetPdfLocked,
    updatedAtMs: now,
  };

  const secret = resolveAdminWriteSecret(adminSecret);
  if (secret) setCloudWriteSecret(secret);
  const cfSaved = await saveFirebaseSiteAccess(targetLocked, now, targetPdfLocked);

  if (await isApiBackendOnline()) {
    const resp = await fetch('/api/access', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': secret,
      },
      body: JSON.stringify({
        requireStudentLogin: targetLocked,
        requireLoginForPdf: targetPdfLocked,
        updatedAtMs: now,
      }),
    });
    if (!resp.ok && !cfSaved) {
      throw new Error('ACCESS_SAVE_FAILED');
    }
    if (resp.ok) {
      const json = (await resp.json().catch(() => ({}))) as {
        requireStudentLogin?: boolean;
        requireLoginForPdf?: boolean;
        updatedAtMs?: number;
      };
      next.requireStudentLogin = json?.requireStudentLogin === true;
      next.requireLoginForPdf = json?.requireLoginForPdf !== false;
      next.updatedAtMs = Math.max(Number(json?.updatedAtMs) || now, now);
    }
  }

  writeStaticJson('access', next);
  emitLocalTopic('access', next);
  bumpAppVersion();
  return next;
}

// ==================== STUDENT LOGIN & PREFS ====================
interface ServerStudentStatusResponse {
  ok?: boolean;
  custom?: {
    cloudKey?: string;
    group?: string;
    labGroup?: string;
    prog?: string;
    encName?: string;
    active?: boolean;
    deleted?: boolean;
  } | null;
  directory?: {
    cloudKey?: string;
    active?: boolean;
    deleted?: boolean;
  } | null;
}

export async function checkStudentLoginStatus(rawSid: string): Promise<StudentLoginCheckResult> {
  const sid = normalizeStudentId(rawSid);
  if (!/^01\d{9}$/.test(sid)) return { ok: false, reason: 'invalid' };

  const allowlistMatch = verifyStudentId(sid);
  const authHash = hashStudentId(sid);

  // 1. Primary tier: Sync freshest student directory from Firebase Firestore if available
  if (!isFirebaseQuotaExceeded()) {
    try {
      const fbData = await fetchFirebaseStudentDirectory();
      if (fbData) {
        let changed = false;
        const cMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
        const dMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
        if (fbData.customStudents && typeof fbData.customStudents === 'object') {
          Object.assign(cMap, fbData.customStudents);
          changed = true;
        }
        if (fbData.studentDirectory && typeof fbData.studentDirectory === 'object') {
          Object.assign(dMap, fbData.studentDirectory);
          changed = true;
        }
        if (changed) {
          writeStaticJson('custom_students', cMap);
          writeStaticJson('admin_dir', dMap);
        }
      }
    } catch {
      // Graceful fallback to server / static store
    }
  }

  // 2. Query server backend if online
  let customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  let dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  let custom: Record<string, unknown> | null = customMap[authHash] || null;
  let directory: Record<string, unknown> | null = dirMap[authHash] || null;

  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch(`/api/student/login-status/${encodeURIComponent(authHash)}`, { cache: 'no-store' });
      if (resp.ok) {
        const json = (await resp.json()) as ServerStudentStatusResponse;
        if (json.custom) {
          custom = json.custom as Record<string, unknown>;
          customMap[authHash] = { ...(customMap[authHash] || {}), ...custom };
          writeStaticJson('custom_students', customMap);
        }
        if (json.directory) {
          directory = json.directory as Record<string, unknown>;
          dirMap[authHash] = { ...(dirMap[authHash] || {}), ...directory };
          writeStaticJson('admin_dir', dirMap);
        }
      }
    } catch {
      // Fallback
    }
  }

  if (allowlistMatch) {
    const isCustomDeleted = custom && (custom.deleted === 1 || custom.deleted === true);
    const isDirDeleted = directory && (directory.deleted === 1 || directory.deleted === true);
    if (isCustomDeleted || isDirDeleted) {
      return { ok: false, reason: 'deleted' };
    }
    const isCustomDeactivated = custom && (custom.active === 0 || custom.active === false);
    const isDirDeactivated = directory && (directory.active === 0 || directory.active === false);
    if (isCustomDeactivated || isDirDeactivated) {
      return { ok: false, reason: 'inactive' };
    }

    if (directory && typeof (directory.group_name ?? directory.group) === 'string') {
      const dirRawGroup = directory.group_name ?? directory.group;
      const dirGroup = normalizeAssignedGroup(dirRawGroup);
      const dirLabRaw = directory.lab_group ?? directory.labGroup;
      const dirLab = dirLabRaw ? upgradeLegacyLabGroupForHash(authHash, dirLabRaw) : (allowlistMatch.labGroup || '');
      const dirProg = directory.prog === 'en' ? 'en' : directory.prog === 'tr' ? 'tr' : allowlistMatch.prog;
      const dirName = readAdminDirFullName(authHash, directory) || allowlistMatch.name;
      return {
        ok: true,
        match: {
          ...allowlistMatch,
          name: dirName,
          group: dirGroup,
          labGroup: dirProg === 'en' ? '' : dirLab,
          prog: dirProg,
        },
      };
    }
    return {
      ok: true,
      match: allowlistMatch,
    };
  }

  if (!custom && !directory) {
    await syncStaticStoreFromDataJson();
    const cMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
    const dMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
    custom = cMap[authHash] || null;
    directory = dMap[authHash] || null;
  }

  const isCustomDeleted = custom && (custom.deleted === 1 || custom.deleted === true);
  const isDirDeleted = directory && (directory.deleted === 1 || directory.deleted === true);
  if (isCustomDeleted || isDirDeleted) {
    return { ok: false, reason: 'deleted' };
  }

  const isCustomActive = custom ? custom.active !== 0 && custom.active !== false : true;
  const isDirActive = directory ? directory.active !== 0 && directory.active !== false : true;
  if (!isCustomActive || !isDirActive) {
    return { ok: false, reason: 'inactive' };
  }

  const customRawGroup = custom ? (custom.group_name ?? custom.group) : undefined;
  if (custom && typeof customRawGroup === 'string') {
    const group = normalizeAssignedGroup(customRawGroup);
    const prog = custom.prog === 'en' ? 'en' : 'tr';
    const customLabRaw = custom.lab_group ?? custom.labGroup;
    const labGroup: LabGroupValue = prog === 'en'
      ? ''
      : (customLabRaw ? upgradeLegacyLabGroupForHash(authHash, customLabRaw) : getDefaultLabGroupForHash(authHash));
    const rawEncName = custom.enc_name ?? custom.encName;
    const encName = typeof rawEncName === 'string' ? rawEncName : '';
    const decryptedCustomName = encName ? decryptStudentName(sid, encName) : '';
    const dirDecryptedName = readAdminDirFullName(authHash, directory);
    const name =
      decryptedCustomName ||
      dirDecryptedName ||
      `Öğrenci •••${sid.slice(-4)}`;
    return {
      ok: true,
      match: {
        hash: authHash,
        last4: sid.slice(-4),
        name,
        group,
        labGroup,
        prog,
        source: 'custom',
      },
    };
  }

  return { ok: false, reason: 'not_found' };
}

export async function checkStudentSessionActive(authHash: string): Promise<StudentAccountStatus> {
  if (!isValidAuthHash(authHash)) return 'inactive';
  if (isAdminStudentHash(authHash)) return 'active';

  // 1. If backend is online, query server with a short timeout
  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch(`/api/student/login-status/${encodeURIComponent(authHash)}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as ServerStudentStatusResponse;
        if (json.custom && (json.custom.deleted === true || json.custom.active === false)) {
          return json.custom.deleted ? 'deleted' : 'inactive';
        }
        if (json.directory && (json.directory.deleted === true || json.directory.active === false)) {
          return json.directory.deleted ? 'deleted' : 'inactive';
        }
      }
    } catch {
      // Fallback to local storage
    }
  }

  // 2. Check local static storage
  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  const custom = customMap[authHash] || null;
  const directory = dirMap[authHash] || null;

  if ((custom && (custom.deleted === 1 || custom.deleted === true)) || (directory && (directory.deleted === 1 || directory.deleted === true))) {
    return 'deleted';
  }
  if ((custom && (custom.active === 0 || custom.active === false)) || (directory && (directory.active === 0 || directory.active === false))) {
    return 'inactive';
  }

  return 'active';
}

export function subscribeStudentAccountStatus(authHash: string, onChange: (status: StudentAccountStatus) => void): Unsubscribe {
  initFirebaseDirectorySync();
  void checkStudentSessionActive(authHash).then((st) => {
    if (st === 'inactive' || st === 'deleted') {
      onChange(st);
    }
  });

  return addSseListener('student_status', (data) => {
    if (data && typeof data === 'object') {
      const obj = data as { authHash?: string; active?: boolean; deleted?: boolean; source?: string };
      if (obj.authHash && obj.authHash.toLowerCase() === authHash.toLowerCase()) {
        if (obj.deleted === true) {
          onChange('deleted');
        } else if (obj.active === false) {
          onChange('inactive');
        } else if (obj.active === true) {
          onChange('active');
        }
        return;
      }
      if (!obj.authHash) {
        void checkStudentSessionActive(authHash).then((st) => {
          if (st === 'inactive' || st === 'deleted') {
            onChange(st);
          }
        });
      }
    }
  });
}

export async function isStudentAlreadyRegistered(rawSid: string): Promise<boolean> {
  const sid = normalizeStudentId(rawSid);
  if (!/^01\d{9}$/.test(sid)) return false;
  const authHash = hashStudentId(sid);
  if (verifyStudentHash(authHash)) return true;

  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch(`/api/student/login-status/${encodeURIComponent(authHash)}`, { cache: 'no-store' });
      if (resp.ok) {
        const json = (await resp.json()) as ServerStudentStatusResponse;
        if (json.custom || json.directory) return true;
      }
    } catch {
      // Fallback
    }
  } else {
    await syncStaticStoreFromDataJson();
  }

  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  return Boolean((customMap[authHash] && customMap[authHash].deleted !== 1) || (dirMap[authHash] && dirMap[authHash].deleted !== 1));
}

export async function lookupStudentWithCloud(rawSid: string): Promise<StudentAuthMatch | null> {
  const res = await checkStudentLoginStatus(rawSid);
  return res.ok ? res.match : null;
}

function sanitizeSyncedNotes(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 50) break;
    const key = String(k || '').trim().slice(0, 64);
    const val = typeof v === 'string' ? v.trim().slice(0, 500) : '';
    if (key && val) {
      out[key] = val;
      count++;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mapRawToStudentCloudPrefs(raw: Record<string, unknown>): StudentCloudPrefs {
  const langVal = normalizeLangPref(raw.lang);
  const rawPal = typeof raw.palette === 'string' ? raw.palette.trim().slice(0, 32) : '';
  const rawTheme = raw.themeMode === 'dark' ? 'dark' : raw.themeMode === 'light' ? 'light' : '';
  return {
    myMbuGroup: normalizeMbuGroupPref(raw.myMbuGroup ?? raw.my_mbu_group),
    myLabGroup: normalizeLabGroupPref(raw.myLabGroup ?? raw.my_lab_group),
    otherGroupMode: normalizeOtherGroupModePref(raw.otherGroupMode ?? raw.other_group_mode),
    lang: langVal,
    palette: rawPal || undefined,
    themeMode: rawTheme || undefined,
    notes: sanitizeSyncedNotes(raw.notes),
    authHash:
      typeof raw.authHash === 'string'
        ? raw.authHash
        : typeof raw.auth_hash === 'string'
          ? raw.auth_hash
          : undefined,
    last4: typeof raw.last4 === 'string' ? raw.last4 : undefined,
    updatedAtMs: Number(raw.updatedAtMs ?? raw.updated_at) || 0,
  };
}

const STUDENT_PREFS_SESSION_PREFIX = 'inonu_prefs_synced_session_';
const PENDING_PREFS_SYNC_KEY = 'inonu_pending_prefs_sync_v1';
const lastFirebasePrefsSignature = new Map<string, string>();

interface PendingPrefsSyncEntry {
  cloudKey: string;
  authHash: string;
  last4: string;
  myMbuGroup: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  myLabGroup: LabGroupValue;
  otherGroupMode: 'dim' | 'hide';
  lang: '' | 'tr' | 'en';
  updatedAtMs: number;
}

function readPendingPrefsMap(): Record<string, PendingPrefsSyncEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(PENDING_PREFS_SYNC_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, PendingPrefsSyncEntry>) : {};
  } catch {
    return {};
  }
}

function writePendingPrefsMap(map: Record<string, PendingPrefsSyncEntry>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const keys = Object.keys(map);
    if (keys.length === 0) {
      localStorage.removeItem(PENDING_PREFS_SYNC_KEY);
    } else {
      localStorage.setItem(PENDING_PREFS_SYNC_KEY, JSON.stringify(map));
    }
  } catch {}
}

function queuePendingPrefsSync(entry: PendingPrefsSyncEntry): void {
  const map = readPendingPrefsMap();
  map[entry.cloudKey] = entry;
  writePendingPrefsMap(map);
}

function clearPendingPrefsSyncIfNotNewer(cleanKey: string, syncedTs: number): void {
  const map = readPendingPrefsMap();
  const cur = map[cleanKey];
  if (cur && (Number(cur.updatedAtMs) || 0) <= syncedTs) {
    delete map[cleanKey];
    writePendingPrefsMap(map);
  }
}

function buildPrefsSignature(p: {
  myMbuGroup?: string;
  myLabGroup?: string;
  otherGroupMode?: string;
  lang?: string;
}): string {
  const mbu = normalizeMbuGroupPref(p.myMbuGroup);
  const lang = normalizeLangPref(p.lang);
  const lab = normalizeLabGroupPref(p.myLabGroup);
  const mode = normalizeOtherGroupModePref(p.otherGroupMode);
  return `${mbu}|${lab}|${mode}|${lang}`;
}

function isStudentPrefsSyncedThisSession(cleanKey: string): boolean {
  try {
    if (typeof sessionStorage !== 'undefined') {
      return sessionStorage.getItem(`${STUDENT_PREFS_SESSION_PREFIX}${cleanKey}`) === '1';
    }
  } catch {}
  return false;
}

function markStudentPrefsSyncedThisSession(cleanKey: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(`${STUDENT_PREFS_SESSION_PREFIX}${cleanKey}`, '1');
    }
  } catch {}
}

export function clearStudentPrefsSessionSync(cloudKey?: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const cleanKey = String(cloudKey || '').trim().toLowerCase();
    if (cleanKey) {
      sessionStorage.removeItem(`${STUDENT_PREFS_SESSION_PREFIX}${cleanKey}`);
      lastFirebasePrefsSignature.delete(cleanKey);
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(STUDENT_PREFS_SESSION_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
    lastFirebasePrefsSignature.clear();
  } catch {}
}

export async function resolveStudentCloudKey(authHash: string): Promise<string> {
  const cleanHash = String(authHash || '').trim().toLowerCase();
  if (!isValidAuthHash(cleanHash)) return '';

  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  const localRawKey =
    String(
      customMap[cleanHash]?.cloud_key ??
        customMap[cleanHash]?.cloudKey ??
        dirMap[cleanHash]?.cloud_key ??
        dirMap[cleanHash]?.cloudKey ??
        '',
    )
      .trim()
      .toLowerCase();
  if (isValidCloudDocId(localRawKey)) {
    return localRawKey;
  }

  if (await isApiBackendOnline().catch(() => false)) {
    try {
      const resp = await fetch(`/api/student/login-status/${encodeURIComponent(cleanHash)}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      });
      if (resp.ok) {
        const json = (await resp.json()) as ServerStudentStatusResponse;
        const remoteKey = String(json.custom?.cloudKey || json.directory?.cloudKey || '')
          .trim()
          .toLowerCase();
        if (isValidCloudDocId(remoteKey)) {
          return remoteKey;
        }
      }
    } catch {
      // Ignore network errors
    }
  }

  return '';
}

export async function flushPendingStudentPrefsSync(): Promise<number> {
  const map = readPendingPrefsMap();
  const entries = Object.values(map);
  if (entries.length === 0) return 0;

  let flushed = 0;
  const apiOnline = await isApiBackendOnline().catch(() => false);

  for (const entry of entries) {
    if (isFirebaseWriteQuotaExceeded()) break;
    const cleanKey = String(entry.cloudKey || '').trim().toLowerCase();
    if (!isValidCloudDocId(cleanKey)) {
      clearPendingPrefsSyncIfNotNewer(cleanKey, Number.MAX_SAFE_INTEGER);
      continue;
    }
    const ts = Number(entry.updatedAtMs) || Date.now();
    const compactSig = `c:${buildPrefsSignature(entry)}`;
    const fbOk = await saveFirebaseStudentPrefs(cleanKey, {
      cloudKey: cleanKey,
      authHash: entry.authHash,
      last4: entry.last4,
      myMbuGroup: entry.myMbuGroup,
      myLabGroup: entry.myLabGroup,
      otherGroupMode: entry.otherGroupMode,
      lang: entry.lang,
      updatedAtMs: ts,
    }).catch(() => false);

    if (apiOnline) {
      void fetch(`/api/student/prefs/${encodeURIComponent(cleanKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          myMbuGroup: entry.myMbuGroup,
          myLabGroup: entry.myLabGroup,
          otherGroupMode: entry.otherGroupMode,
          lang: entry.lang,
          authHash: isValidAuthHash(entry.authHash) ? entry.authHash : '',
          last4: entry.last4 || '',
          updatedAtMs: ts,
        }),
      }).catch(() => undefined);
    }

    if (fbOk) {
      lastFirebasePrefsSignature.set(cleanKey, compactSig);
      markStudentPrefsSyncedThisSession(cleanKey);
      clearPendingPrefsSyncIfNotNewer(cleanKey, ts);
      flushed += 1;
    }
  }

  return flushed;
}

export async function loadCloudStudentPrefs(
  authHashOrCloudKey: string,
  maybeCloudKey?: string,
  options?: { force?: boolean },
): Promise<StudentCloudPrefs | null> {
  const rawKey = typeof maybeCloudKey === 'string' && maybeCloudKey.trim() ? maybeCloudKey : authHashOrCloudKey;
  const cleanKey = String(rawKey || '').trim().toLowerCase();
  if (!cleanKey) return null;

  const maxValidPrefsTs = Date.now() + 5 * 60 * 1000;
  const sanitizePrefsTs = (rawTs: unknown): number => {
    const n = Number(rawTs) || 0;
    if (!Number.isFinite(n) || n <= 1) return 0;
    return n > maxValidPrefsTs ? 0 : Math.floor(n);
  };

  const forceRefresh = Boolean(options?.force);
  const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
  const localRow = prefsMap[cleanKey];
  const rawLocalTs = Number(localRow?.updated_at ?? localRow?.updatedAtMs) || 0;
  const localCandidate: { prefs: StudentCloudPrefs; ts: number; poisoned: boolean } | null = localRow
    ? {
        prefs: mapRawToStudentCloudPrefs(localRow),
        ts: sanitizePrefsTs(rawLocalTs),
        poisoned: rawLocalTs > maxValidPrefsTs,
      }
    : null;

  const pendingMap = readPendingPrefsMap();
  const pendingEntry = pendingMap[cleanKey];
  const pendingCandidate: { prefs: StudentCloudPrefs; ts: number } | null = pendingEntry
    ? {
        prefs: mapRawToStudentCloudPrefs(pendingEntry as unknown as Record<string, unknown>),
        ts: sanitizePrefsTs(pendingEntry.updatedAtMs) || Date.now(),
      }
    : null;

  // Strictly 1 Firestore read per session: if already synced in this browser session, serve from local cache
  if (!forceRefresh && isStudentPrefsSyncedThisSession(cleanKey) && !(localCandidate && localCandidate.poisoned)) {
    if (pendingCandidate) {
      void flushPendingStudentPrefsSync();
      return pendingCandidate.prefs;
    }
    return localCandidate ? localCandidate.prefs : null;
  }

  // Always bypass stale quota cache on the single per-session fetch so transient flags don't hide saved groups
  const [fbOutcome, apiOnline] = await Promise.all([
    fetchFirebaseStudentPrefs(cleanKey, { bypassQuotaCache: true }).catch(() => ({ ok: false as const })),
    isApiBackendOnline().catch(() => false),
  ]);

  let fbCandidate: { prefs: StudentCloudPrefs; ts: number; isLegacy: boolean; poisoned: boolean } | null = null;
  if (fbOutcome.ok && fbOutcome.record) {
    const r = fbOutcome.record;
    const mapped = mapRawToStudentCloudPrefs(r as unknown as Record<string, unknown>);
    const rawFbTs = Number(r.updatedAtMs) || 0;
    const cleanFbTs = sanitizePrefsTs(rawFbTs);
    mapped.updatedAtMs = cleanFbTs;
    fbCandidate = {
      prefs: mapped,
      ts: cleanFbTs,
      isLegacy: Boolean(fbOutcome.isLegacy),
      poisoned: rawFbTs > maxValidPrefsTs || rawFbTs <= 1,
    };
    if (!fbCandidate.poisoned) {
      lastFirebasePrefsSignature.set(
        cleanKey,
        `${fbOutcome.isLegacy ? 'l:' : 'c:'}${buildPrefsSignature(mapped)}`,
      );
    }
  }

  let serverCandidate: { prefs: StudentCloudPrefs; ts: number } | null = null;
  let serverChecked = false;
  if (apiOnline) {
    try {
      const resp = await fetch(`/api/student/prefs/${encodeURIComponent(cleanKey)}`, { cache: 'no-store' });
      if (resp.ok) {
        serverChecked = true;
        const json = (await resp.json()) as { prefs?: Record<string, unknown> | null };
        if (json.prefs && typeof json.prefs === 'object') {
          const mapped = mapRawToStudentCloudPrefs(json.prefs);
          const cleanServerTs = sanitizePrefsTs(mapped.updatedAtMs);
          mapped.updatedAtMs = cleanServerTs;
          serverCandidate = {
            prefs: mapped,
            ts: cleanServerTs,
          };
        }
      }
    } catch {
      // Fallback to Firestore / local storage
    }
  } else {
    await syncStaticStoreFromDataJson().catch(() => false);
  }

  // Only mark session synced when Firestore itself succeeded (or server returned an actual record)
  if (fbOutcome.ok || serverCandidate) {
    markStudentPrefsSyncedThisSession(cleanKey);
  }

  // Prefer remote sources (Firestore / Backend API) by newest valid timestamp
  let best: { prefs: StudentCloudPrefs; ts: number; source: 'firebase' | 'server' | 'pending' | 'local' } | null = null;
  if (fbCandidate && serverCandidate) {
    best =
      fbCandidate.ts >= serverCandidate.ts
        ? { prefs: fbCandidate.prefs, ts: fbCandidate.ts, source: 'firebase' }
        : { ...serverCandidate, source: 'server' };
  } else if (fbCandidate) {
    best = { prefs: fbCandidate.prefs, ts: fbCandidate.ts, source: 'firebase' };
  } else if (serverCandidate) {
    best = { ...serverCandidate, source: 'server' };
  }

  // Pending offline write wins if it is newer than or equal to remote
  if (pendingCandidate && (!best || pendingCandidate.ts >= best.ts)) {
    best = { ...pendingCandidate, source: 'pending' };
  }

  // Local cache wins only if it is valid (not poisoned) and strictly newer than remote/pending, or if no remote existed
  if (localCandidate && !localCandidate.poisoned) {
    if (!best || localCandidate.ts > best.ts) {
      best = { prefs: localCandidate.prefs, ts: localCandidate.ts, source: 'local' };
    }
  } else if (localCandidate && !best) {
    best = { prefs: { ...localCandidate.prefs, updatedAtMs: 0 }, ts: 0, source: 'local' };
  }

  if (!best) {
    // CRITICAL: Never claim "authoritatively empty" (return null) if Firestore couldn't be reached!
    if (!fbOutcome.ok) {
      throw new Error('CLOUD_PREFS_UNREACHABLE');
    }
    return null;
  }

  // Persist chosen record into local cache and backfill/migrate any lagging or poisoned remote store
  const chosen: StudentCloudPrefs = { ...best.prefs, updatedAtMs: best.ts };
  const effectiveTs = best.ts || Date.now();
  const chosenSig = buildPrefsSignature(chosen);
  const chosenCompactSig = `c:${chosenSig}`;
  prefsMap[cleanKey] = {
    cloud_key: cleanKey,
    auth_hash: chosen.authHash || '',
    last4: chosen.last4 || '',
    my_mbu_group: chosen.myMbuGroup,
    my_lab_group: chosen.myLabGroup,
    other_group_mode: chosen.otherGroupMode,
    lang: chosen.lang || '',
    updated_at: best.ts,
  };
  writeStaticJson('student_prefs', prefsMap);

  const fbNeedsBackfill =
    best.ts > 0 &&
    (!fbCandidate ||
      fbCandidate.isLegacy ||
      fbCandidate.poisoned ||
      best.source === 'pending' ||
      (fbCandidate.ts < effectiveTs && buildPrefsSignature(fbCandidate.prefs) !== chosenSig));

  if (fbNeedsBackfill && !isFirebaseWriteQuotaExceeded()) {
    void saveFirebaseStudentPrefs(cleanKey, {
      cloudKey: cleanKey,
      authHash: chosen.authHash || '',
      last4: chosen.last4 || '',
      myMbuGroup: chosen.myMbuGroup,
      myLabGroup: chosen.myLabGroup,
      otherGroupMode: chosen.otherGroupMode,
      lang: chosen.lang || '',
      updatedAtMs: effectiveTs,
    }).then((ok) => {
      if (ok) {
        lastFirebasePrefsSignature.set(cleanKey, chosenCompactSig);
        clearPendingPrefsSyncIfNotNewer(cleanKey, effectiveTs);
      }
    });
  } else if (pendingCandidate && best.source !== 'pending') {
    clearPendingPrefsSyncIfNotNewer(cleanKey, effectiveTs);
  }

  if (apiOnline && (!serverCandidate || serverCandidate.ts < effectiveTs || best.source === 'pending')) {
    void fetch(`/api/student/prefs/${encodeURIComponent(cleanKey)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        myMbuGroup: chosen.myMbuGroup,
        myLabGroup: chosen.myLabGroup,
        otherGroupMode: chosen.otherGroupMode,
        lang: chosen.lang || '',
        authHash: chosen.authHash && isValidAuthHash(chosen.authHash) ? chosen.authHash : '',
        last4: chosen.last4 || '',
        updatedAtMs: effectiveTs,
      }),
    }).catch(() => undefined);
  }

  return chosen;
}

export function subscribeCloudStudentPrefs(
  cloudKey: string,
  onChange: (prefs: StudentCloudPrefs) => void,
): Unsubscribe {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!cleanKey) return () => {};

  // Zero-read subscription: only listen to local same-browser / SSE updates (no Firestore onSnapshot)
  const handleIncoming = (raw: Record<string, unknown>) => {
    const mapped = mapRawToStudentCloudPrefs(raw);
    const ts = Number(mapped.updatedAtMs) || Date.now();
    const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
    const existing = prefsMap[cleanKey];
    const existingTs = Number(existing?.updated_at ?? existing?.updatedAtMs) || 0;
    if (ts >= existingTs) {
      prefsMap[cleanKey] = {
        cloud_key: cleanKey,
        auth_hash: mapped.authHash || existing?.auth_hash || '',
        last4: mapped.last4 || existing?.last4 || '',
        my_mbu_group: mapped.myMbuGroup,
        my_lab_group: mapped.myLabGroup,
        other_group_mode: mapped.otherGroupMode,
        lang: mapped.lang || existing?.lang || '',
        updated_at: ts,
      };
      writeStaticJson('student_prefs', prefsMap);
    }
    onChange(mapped);
  };

  const unsubLocal = addSseListener('student_prefs', (payload) => {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as Record<string, unknown>;
    const pKey = String(p.cloud_key ?? p.cloudKey ?? '').trim().toLowerCase();
    if (pKey === cleanKey) {
      handleIncoming(p);
    }
  });

  return () => {
    unsubLocal();
  };
}

export async function saveCloudStudentPrefs(
  authHash: string,
  cloudKey: string,
  prefs: StudentCloudPrefs,
): Promise<boolean> {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!cleanKey) return false;

  const finalMbu = normalizeMbuGroupPref(prefs.myMbuGroup);
  const finalLang = normalizeLangPref(prefs.lang);
  const finalLab = normalizeLabGroupPref(prefs.myLabGroup);
  const finalMode = normalizeOtherGroupModePref(prefs.otherGroupMode);
  const finalAuthHash = isValidAuthHash(authHash) ? authHash : '';
  const finalLast4 = typeof prefs.last4 === 'string' && /^[0-9]{4}$/.test(prefs.last4.trim()) ? prefs.last4.trim() : '';
  const nowTs = typeof prefs.updatedAtMs === 'number' && prefs.updatedAtMs > 0 ? Math.floor(prefs.updatedAtMs) : Date.now();

  const finalPalette = typeof prefs.palette === 'string' ? prefs.palette.trim().slice(0, 32) : '';
  const finalThemeMode = prefs.themeMode === 'dark' ? 'dark' : prefs.themeMode === 'light' ? 'light' : '';
  const finalNotes = sanitizeSyncedNotes(prefs.notes);

  const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
  const rowPayload = {
    cloud_key: cleanKey,
    auth_hash: finalAuthHash,
    last4: finalLast4,
    my_mbu_group: finalMbu,
    my_lab_group: finalLab,
    other_group_mode: finalMode,
    lang: finalLang,
    ...(finalPalette ? { palette: finalPalette } : {}),
    ...(finalThemeMode ? { themeMode: finalThemeMode } : {}),
    ...(finalNotes ? { notes: finalNotes } : {}),
    updated_at: nowTs,
  };
  prefsMap[cleanKey] = rowPayload;
  writeStaticJson('student_prefs', prefsMap);
  emitLocalTopic('student_prefs', rowPayload);

  // Queue in pending sync map until Firestore confirms the compact write
  queuePendingPrefsSync({
    cloudKey: cleanKey,
    authHash: finalAuthHash,
    last4: finalLast4,
    myMbuGroup: finalMbu,
    myLabGroup: finalLab,
    otherGroupMode: finalMode,
    lang: finalLang,
    updatedAtMs: nowTs,
  });

  const notesSig = finalNotes ? Object.entries(finalNotes).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v.length}`).join(',') : '';
  const nextCompactSig = `c:${buildPrefsSignature({
    myMbuGroup: finalMbu,
    myLabGroup: finalLab,
    otherGroupMode: finalMode,
    lang: finalLang,
  })}|${finalPalette}|${finalThemeMode}|${notesSig}`;

  const fbPromise =
    lastFirebasePrefsSignature.get(cleanKey) === nextCompactSig
      ? (clearPendingPrefsSyncIfNotNewer(cleanKey, nowTs), Promise.resolve(true))
      : isFirebaseWriteQuotaExceeded()
        ? Promise.resolve(false)
        : saveFirebaseStudentPrefs(cleanKey, {
          cloudKey: cleanKey,
          authHash: finalAuthHash,
          last4: finalLast4,
          myMbuGroup: finalMbu,
          myLabGroup: finalLab,
          otherGroupMode: finalMode,
          lang: finalLang,
          palette: finalPalette || undefined,
          themeMode: finalThemeMode || undefined,
          notes: finalNotes,
          updatedAtMs: nowTs,
        })
          .then((ok) => {
            if (ok) {
              lastFirebasePrefsSignature.set(cleanKey, nextCompactSig);
              markStudentPrefsSyncedThisSession(cleanKey);
              clearPendingPrefsSyncIfNotNewer(cleanKey, nowTs);
            }
            return ok;
          })
          .catch(() => false);

  const apiPromise = (async () => {
    if (!(await isApiBackendOnline())) return false;
    try {
      const resp = await fetch(`/api/student/prefs/${encodeURIComponent(cleanKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          myMbuGroup: finalMbu,
          myLabGroup: finalLab,
          otherGroupMode: finalMode,
          lang: finalLang,
          authHash: isValidAuthHash(finalAuthHash) ? finalAuthHash : '',
          last4: finalLast4,
          updatedAtMs: nowTs,
        }),
      });
      return resp.ok;
    } catch {
      return false;
    }
  })();

  const [fbOk, apiOk] = await Promise.all([fbPromise, apiPromise]);
  return Boolean(fbOk || apiOk);
}

// ==================== ANNOUNCEMENTS ====================
function mapServerAnnouncement(raw: Record<string, unknown>): CloudAnnouncement {
  const rawExp = Number(raw.expiresAtMs ?? raw.expires_at ?? 0) || 0;
  const rawPub = Number(raw.publishAtMs ?? raw.publish_at ?? 0) || 0;
  const rawStudentHash = String(raw.targetStudentHash ?? raw.target_student_hash ?? '').trim().toLowerCase();
  const cleanStudentHash = /^[a-f0-9]{16,64}$/.test(rawStudentHash) ? rawStudentHash : '';
  const cleanStudentLabel = String(raw.targetStudentLabel ?? raw.target_student_label ?? '').trim().slice(0, 120);
  return {
    id: String(raw.id || ''),
    title: String(raw.title || ''),
    message: String(raw.message || ''),
    tone: normalizeAnnouncementTone(raw.tone),
    active: Boolean(raw.active === true || raw.active === 1),
    targetGroup: normalizeMbuGroupPref(raw.targetGroup ?? raw.target_group),
    targetLab: normalizeLabGroupPref(raw.targetLab ?? raw.target_lab),
    targetProg: normalizeLangPref(raw.targetProg ?? raw.target_prog),
    targetStudentHash: cleanStudentHash,
    targetStudentLabel: cleanStudentLabel ? cleanStudentLabel.toLocaleUpperCase('tr-TR') : '',
    createdAtMs: Number(raw.createdAtMs ?? raw.created_at) || 0,
    updatedAtMs: Number(raw.updatedAtMs ?? raw.updated_at) || 0,
    expiresAtMs: rawExp > 0 ? rawExp : 0,
    publishAtMs: rawPub > 0 ? rawPub : 0,
  };
}

const ANN_TOMBSTONE_TTL_MS = 10 * 60 * 1000;

function readAnnouncementTombstones(): Record<string, number> {
  const raw = readStaticJson<Record<string, number>>('announcements_deleted', {});
  const now = Date.now();
  const clean: Record<string, number> = {};
  let changed = false;
  Object.entries(raw || {}).forEach(([id, ts]) => {
    const n = Number(ts) || 0;
    if (n > 0 && now - n < ANN_TOMBSTONE_TTL_MS) {
      clean[id] = n;
    } else {
      changed = true;
    }
  });
  if (changed) writeStaticJson('announcements_deleted', clean);
  return clean;
}

function markAnnouncementDeletedLocally(id: string): void {
  const tombs = readAnnouncementTombstones();
  tombs[id] = Date.now();
  writeStaticJson('announcements_deleted', tombs);
}

function clearAnnouncementDeletedLocally(id: string): void {
  const tombs = readAnnouncementTombstones();
  if (tombs[id]) {
    delete tombs[id];
    writeStaticJson('announcements_deleted', tombs);
  }
}

function buildAuthoritativeAnnouncementsMap(
  list: Array<Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const tombstones = readAnnouncementTombstones();
  const nextMap: Record<string, Record<string, unknown>> = {};
  list.forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const mapped = mapServerAnnouncement(raw);
    if (!mapped.id || raw.deleted === true || raw.deleted === 1) return;
    const tombTs = tombstones[mapped.id] || 0;
    const recTs = Number(mapped.updatedAtMs || mapped.createdAtMs) || 0;
    if (tombTs > 0 && tombTs >= recTs) return;
    nextMap[mapped.id] = { ...mapped, active: Boolean(mapped.active), deleted: false };
  });
  return nextMap;
}

function mergeAnnouncementsIntoMap(
  baseMap: Record<string, Record<string, unknown>>,
  incoming: Array<Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const tombstones = readAnnouncementTombstones();
  const merged: Record<string, Record<string, unknown>> = { ...baseMap };
  incoming.forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const mapped = mapServerAnnouncement(raw);
    if (!mapped.id) return;
    const isDeleted = raw.deleted === true || raw.deleted === 1;
    const existing = merged[mapped.id];
    const incomingTs = Number(mapped.updatedAtMs || mapped.createdAtMs) || 0;
    const existingTs = Number(existing?.updatedAtMs ?? existing?.updated_at ?? existing?.createdAtMs ?? existing?.created_at) || 0;
    const tombTs = tombstones[mapped.id] || 0;
    if (isDeleted || (tombTs > 0 && tombTs >= incomingTs)) {
      if (!existing || incomingTs >= existingTs || tombTs >= existingTs) {
        delete merged[mapped.id];
      }
      return;
    }
    if (!existing || incomingTs >= existingTs) {
      merged[mapped.id] = { ...mapped, active: Boolean(mapped.active), deleted: false };
    }
  });
  Object.keys(tombstones).forEach((deadId) => {
    const existing = merged[deadId];
    if (!existing) return;
    const existingTs = Number(existing.updatedAtMs ?? existing.updated_at ?? existing.createdAtMs ?? existing.created_at) || 0;
    if (tombstones[deadId] >= existingTs) {
      delete merged[deadId];
    }
  });
  return merged;
}

async function fetchAuthoritativeAnnouncementsMap(): Promise<Record<string, Record<string, unknown>>> {
  // 1) When Firebase Firestore is healthy, treat Firestore as the authoritative source of truth
  // so deleted announcements are NEVER resurrected by stale SQLite or stale data.json / Gist caches.
  if (!isFirebaseQuotaExceeded()) {
    try {
      const fbList = await fetchFirebaseAnnouncements();
      if (Array.isArray(fbList)) {
        const fbMap = buildAuthoritativeAnnouncementsMap(fbList);
        writeStaticJson('announcements', fbMap);
        return fbMap;
      }
    } catch {
      // Fall through to backend/static fallback
    }
  }

  // 2) Fallback when Firestore is offline or quota-exceeded
  let mergedMap = readStaticJson<Record<string, Record<string, unknown>>>('announcements', {});
  if (await isApiBackendOnline()) {
    try {
      const json = await fetchDedupedApiJson<{ announcements?: Record<string, unknown>[] }>('/api/announcements');
      if (json && Array.isArray(json.announcements)) {
        mergedMap = buildAuthoritativeAnnouncementsMap(json.announcements);
      }
    } catch {
      // Keep local cache
    }
  } else {
    await syncStaticStoreFromDataJson();
    mergedMap = readStaticJson<Record<string, Record<string, unknown>>>('announcements', {});
  }

  mergedMap = mergeAnnouncementsIntoMap(mergedMap, []);
  writeStaticJson('announcements', mergedMap);
  return mergedMap;
}

export async function loadActiveAnnouncements(): Promise<CloudAnnouncement[]> {
  const mergedMap = await fetchAuthoritativeAnnouncementsMap();
  const nowMs = Date.now();
  return Object.values(mergedMap)
    .filter((r) => r && r.deleted !== true && r.deleted !== 1 && Boolean(r.active))
    .map(mapServerAnnouncement)
    .filter((a) => !a.expiresAtMs || a.expiresAtMs > nowMs)
    .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));
}

export function subscribeAnnouncements(onUpdate: (announcements: CloudAnnouncement[]) => void): Unsubscribe {
  void loadActiveAnnouncements().then(onUpdate);
  const unsubs: Unsubscribe[] = [];
  unsubs.push(
    addSseListener('announcements', () => {
      void loadActiveAnnouncements().then(onUpdate);
    }),
  );

  try {
    const fbUnsub = subscribeFirebaseAnnouncements((list) => {
      const allMap = buildAuthoritativeAnnouncementsMap(list);
      writeStaticJson('announcements', allMap);
      const nowMs = Date.now();
      onUpdate(
        Object.values(allMap)
          .filter((r) => r && r.deleted !== true && r.deleted !== 1 && Boolean(r.active))
          .map(mapServerAnnouncement)
          .filter((a) => !a.expiresAtMs || a.expiresAtMs > nowMs)
          .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs)),
      );
    });
    unsubs.push(fbUnsub);
  } catch {}

  return () => {
    unsubs.forEach((u) => {
      try { u(); } catch {}
    });
  };
}

export async function listAllAnnouncements(): Promise<CloudAnnouncement[]> {
  const mergedMap = await fetchAuthoritativeAnnouncementsMap();
  return Object.values(mergedMap)
    .filter((r) => r && r.deleted !== true && r.deleted !== 1)
    .map(mapServerAnnouncement)
    .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));
}

export function listCachedAnnouncements(): CloudAnnouncement[] {
  const snap = getCachedCloudSnapshot();
  if (snap && snap.bundle && snap.bundle.announcements) {
    const rawList = Object.entries(snap.bundle.announcements)
      .filter(([, item]) => item && typeof item === 'object' && !item.deleted && item.deleted !== 1)
      .map(([id, item]) => ({ ...item, id }));
    const mergedMap = buildAuthoritativeAnnouncementsMap(rawList);
    return Object.values(mergedMap)
      .filter((r) => r && r.deleted !== true && r.deleted !== 1)
      .map(mapServerAnnouncement)
      .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));
  }
  const localMap = readStaticJson<Record<string, Record<string, unknown>>>('announcements', {});
  return Object.values(localMap)
    .filter((r) => r && r.deleted !== true && r.deleted !== 1)
    .map(mapServerAnnouncement)
    .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));
}

// ==================== CANCELLED LESSONS ====================
export interface CancelledLesson {
  id: string;
  date: string;
  slotNo: number;
  targetProg: 'tr' | 'en';
  reason: string;
  updatedAtMs: number;
}

export function buildCancelledLessonId(
  targetProg: 'tr' | 'en',
  date: string,
  slotNo: number,
): string {
  const cleanProg: 'tr' | 'en' = targetProg === 'en' ? 'en' : 'tr';
  const cleanDate = String(date || '').trim().replace(/\./g, '-');
  const cleanSlot = Math.max(1, Math.min(20, Math.floor(Number(slotNo) || 1)));
  return `${cleanProg}_${cleanDate}_${cleanSlot}`;
}

function mapServerCancelledLesson(raw: Record<string, unknown>): CancelledLesson | null {
  if (!raw || typeof raw !== 'object') return null;
  const date = String(raw.date || '').trim();
  const slotNo = Math.floor(Number(raw.slotNo ?? raw.slot_no) || 0);
  const rawProg = raw.targetProg ?? raw.target_prog;
  const targetProg: 'tr' | 'en' = rawProg === 'en' ? 'en' : 'tr';
  if (!/^\d{2}\.\d{2}\.\d{4}$/.test(date) || slotNo < 1 || slotNo > 20) return null;
  const id =
    typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.id.trim())
      ? raw.id.trim()
      : buildCancelledLessonId(targetProg, date, slotNo);
  return {
    id,
    date,
    slotNo,
    targetProg,
    reason: String(raw.reason || '').trim().slice(0, 200),
    updatedAtMs: Number(raw.updatedAtMs ?? raw.updated_at) || 0,
  };
}

function sortCancelledLessons(list: CancelledLesson[]): CancelledLesson[] {
  return [...list].sort((a, b) => {
    const [ad, am, ay] = a.date.split('.').map(Number);
    const [bd, bm, by] = b.date.split('.').map(Number);
    const aKey = (ay || 0) * 10000 + (am || 0) * 100 + (ad || 0);
    const bKey = (by || 0) * 10000 + (bm || 0) * 100 + (bd || 0);
    if (aKey !== bKey) return aKey - bKey;
    if (a.slotNo !== b.slotNo) return a.slotNo - b.slotNo;
    return a.targetProg.localeCompare(b.targetProg);
  });
}

export async function loadCancelledLessons(): Promise<CancelledLesson[]> {
  const mergedMap: Record<string, CancelledLesson> = {};
  const localMap = readStaticJson<Record<string, Record<string, unknown>>>('cancelled_lessons', {});
  Object.values(localMap).forEach((raw) => {
    const mapped = mapServerCancelledLesson(raw);
    if (mapped) mergedMap[mapped.id] = mapped;
  });

  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch('/api/cancelled-lessons', { cache: 'no-store' });
      if (resp.ok) {
        const json = (await resp.json()) as { cancelledLessons?: Record<string, unknown>[] };
        if (Array.isArray(json.cancelledLessons)) {
          Object.keys(mergedMap).forEach((k) => delete mergedMap[k]);
          json.cancelledLessons.forEach((raw) => {
            const mapped = mapServerCancelledLesson(raw);
            if (mapped) mergedMap[mapped.id] = mapped;
          });
        }
      }
    } catch {
      // Fallback to local / Firestore cache
    }
  } else {
    await syncStaticStoreFromDataJson();
    const refreshed = readStaticJson<Record<string, Record<string, unknown>>>('cancelled_lessons', {});
    Object.keys(mergedMap).forEach((k) => delete mergedMap[k]);
    Object.values(refreshed).forEach((raw) => {
      const mapped = mapServerCancelledLesson(raw);
      if (mapped) mergedMap[mapped.id] = mapped;
    });
  }

  if (!isFirebaseQuotaExceeded()) {
    try {
      const fbList = await fetchFirebaseCancelledLessons();
      if (Array.isArray(fbList)) {
        fbList.forEach((raw) => {
          const mapped = mapServerCancelledLesson(raw as unknown as Record<string, unknown>);
          if (!mapped) return;
          const existing = mergedMap[mapped.id];
          if (!existing || mapped.updatedAtMs >= existing.updatedAtMs) {
            mergedMap[mapped.id] = mapped;
          }
        });
      }
    } catch {
      // Keep API / static cache
    }
  }

  writeStaticJson('cancelled_lessons', mergedMap);
  return sortCancelledLessons(Object.values(mergedMap));
}

export function subscribeCancelledLessons(
  onUpdate: (items: CancelledLesson[]) => void,
): Unsubscribe {
  void loadCancelledLessons().then(onUpdate);
  const unsubs: Unsubscribe[] = [];
  unsubs.push(
    addSseListener('cancelled_lessons', () => {
      void loadCancelledLessons().then(onUpdate);
    }),
  );

  try {
    const fbUnsub = subscribeFirebaseCancelledLessons((list) => {
      const nextMap: Record<string, CancelledLesson> = {};
      list.forEach((raw) => {
        const mapped = mapServerCancelledLesson(raw as unknown as Record<string, unknown>);
        if (mapped) nextMap[mapped.id] = mapped;
      });
      writeStaticJson('cancelled_lessons', nextMap);
      onUpdate(sortCancelledLessons(Object.values(nextMap)));
    });
    unsubs.push(fbUnsub);
  } catch {}

  return () => {
    unsubs.forEach((u) => {
      try { u(); } catch {}
    });
  };
}

export async function saveCancelledLesson(
  input: {
    date: string;
    slotNo: number;
    targetProg: 'tr' | 'en';
    reason?: string;
  },
  adminSecret?: string,
): Promise<CancelledLesson> {
  const secret = resolveAdminWriteSecret(adminSecret);
  const cleanDate = String(input.date || '').trim();
  const cleanSlot = Math.floor(Number(input.slotNo) || 0);
  const cleanProg: 'tr' | 'en' = input.targetProg === 'en' ? 'en' : 'tr';
  if (!/^\d{2}\.\d{2}\.\d{4}$/.test(cleanDate) || cleanSlot < 1 || cleanSlot > 20) {
    throw new Error('INVALID_CANCELLED_LESSON');
  }
  const cleanReason = String(input.reason || '').trim().slice(0, 200);
  const id = buildCancelledLessonId(cleanProg, cleanDate, cleanSlot);
  const now = Date.now();
  const saved: CancelledLesson = {
    id,
    date: cleanDate,
    slotNo: cleanSlot,
    targetProg: cleanProg,
    reason: cleanReason,
    updatedAtMs: now,
  };

  const map = readStaticJson<Record<string, CancelledLesson>>('cancelled_lessons', {});
  const prev = map[id];
  map[id] = saved;
  writeStaticJson('cancelled_lessons', map);
  emitLocalTopic('cancelled_lessons', { action: 'save', id });
  const fbOk = await saveFirebaseCancelledLesson(saved);

  if (await isApiBackendOnline()) {
    const resp = await fetch('/api/cancelled-lessons', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': secret,
      },
      body: JSON.stringify({
        date: cleanDate,
        slotNo: cleanSlot,
        targetProg: cleanProg,
        reason: cleanReason,
      }),
    });
    if (!resp.ok) {
      throw new Error(resp.status === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CANCELLED_LESSON_SAVE_FAILED');
    }
    const json = (await resp.json().catch(() => ({}))) as {
      cancelledLesson?: Record<string, unknown>;
    };
    if (json.cancelledLesson) {
      const mapped = mapServerCancelledLesson(json.cancelledLesson);
      if (mapped) {
        map[mapped.id] = mapped;
        writeStaticJson('cancelled_lessons', map);
        emitLocalTopic('cancelled_lessons', { action: 'save', id: mapped.id });
        bumpAppVersion();
        return mapped;
      }
    }
  } else if (!fbOk) {
    if (prev) map[id] = prev;
    else delete map[id];
    writeStaticJson('cancelled_lessons', map);
    emitLocalTopic('cancelled_lessons', { action: 'revert', id });
    throw new Error(getLastCloudWriteStatus() === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
  }

  bumpAppVersion();
  return saved;
}

export async function deleteCancelledLesson(
  id: string,
  adminSecret?: string,
): Promise<void> {
  const cleanId = String(id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return;
  const secret = resolveAdminWriteSecret(adminSecret);

  const map = readStaticJson<Record<string, CancelledLesson>>('cancelled_lessons', {});
  const prev = map[cleanId];
  if (map[cleanId]) {
    delete map[cleanId];
    writeStaticJson('cancelled_lessons', map);
  }
  emitLocalTopic('cancelled_lessons', { action: 'delete', id: cleanId });
  const fbOk = await deleteFirebaseCancelledLesson(cleanId);

  if (await isApiBackendOnline()) {
    const resp = await fetch(`/api/cancelled-lessons/${encodeURIComponent(cleanId)}`, {
      method: 'DELETE',
      headers: {
        'X-Admin-Secret': secret,
      },
    });
    if (!resp.ok) {
      throw new Error(resp.status === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CANCELLED_LESSON_DELETE_FAILED');
    }
  } else if (!fbOk) {
    if (prev) {
      map[cleanId] = prev;
      writeStaticJson('cancelled_lessons', map);
      emitLocalTopic('cancelled_lessons', { action: 'revert', id: cleanId });
    }
    throw new Error(getLastCloudWriteStatus() === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
  }

  bumpAppVersion();
}

export async function saveAnnouncement(
  input: {
    id?: string;
    title: string;
    message: string;
    tone: AnnouncementTone;
    active: boolean;
    targetGroup?: unknown;
    targetLab?: unknown;
    targetProg?: unknown;
    targetStudentHash?: unknown;
    targetStudentLabel?: unknown;
    expiresAtMs?: unknown;
    publishAtMs?: unknown;
  },
  adminSecret?: string,
): Promise<CloudAnnouncement> {
  const secret = resolveAdminWriteSecret(adminSecret);
  const cleanTitle = String(input.title || '').trim().slice(0, 120);
  const cleanMessage = String(input.message || '').trim().slice(0, 800);
  if (!cleanTitle || !cleanMessage) {
    throw new Error('Title and message are required.');
  }

  const id =
    typeof input.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(input.id.trim())
      ? input.id.trim()
      : `ann_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  const cleanExpires = Math.max(0, Math.floor(Number(input.expiresAtMs) || 0));
  const cleanPublish = Math.max(0, Math.floor(Number(input.publishAtMs) || 0));
  const rawStudentHash = String(input.targetStudentHash || '').trim().toLowerCase();
  const cleanStudentHash = /^[a-f0-9]{16,64}$/.test(rawStudentHash) ? rawStudentHash : '';
  const cleanStudentLabel = cleanStudentHash
    ? String(input.targetStudentLabel || '').trim().toLocaleUpperCase('tr-TR').slice(0, 120)
    : '';
  const saved: CloudAnnouncement = {
    id,
    title: cleanTitle,
    message: cleanMessage,
    tone: normalizeAnnouncementTone(input.tone),
    active: Boolean(input.active),
    targetGroup: cleanStudentHash ? '' : normalizeMbuGroupPref(input.targetGroup),
    targetLab: cleanStudentHash ? '' : normalizeLabGroupPref(input.targetLab),
    targetProg: cleanStudentHash ? '' : normalizeLangPref(input.targetProg),
    targetStudentHash: cleanStudentHash,
    targetStudentLabel: cleanStudentLabel,
    createdAtMs: now,
    updatedAtMs: now,
    expiresAtMs: cleanExpires,
    publishAtMs: cleanPublish,
  };

  clearAnnouncementDeletedLocally(id);
  const map = readStaticJson<Record<string, CloudAnnouncement & { deleted?: boolean }>>('announcements', {});
  const prev = map[id];
  if (prev?.createdAtMs) saved.createdAtMs = prev.createdAtMs;
  map[id] = { ...saved, deleted: false };
  writeStaticJson('announcements', map);

  const fbSavePromise = saveFirebaseAnnouncement({
    id: saved.id,
    title: cleanTitle,
    message: cleanMessage,
    tone: saved.tone,
    active: saved.active,
    targetGroup: saved.targetGroup,
    targetLab: saved.targetLab || '',
    targetProg: saved.targetProg,
    targetStudentHash: saved.targetStudentHash || '',
    targetStudentLabel: saved.targetStudentLabel || '',
    createdAtMs: saved.createdAtMs,
    updatedAtMs: saved.updatedAtMs,
    expiresAtMs: saved.expiresAtMs || 0,
    publishAtMs: saved.publishAtMs || 0,
    deleted: false,
  });

  if (await isApiBackendOnline()) {
    const [fbOk, apiResp] = await Promise.all([
      fbSavePromise,
      fetch('/api/announcements', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': secret,
        },
        body: JSON.stringify({
          id: saved.id,
          title: cleanTitle,
          message: cleanMessage,
          tone: normalizeAnnouncementTone(input.tone),
          active: Boolean(input.active),
          targetGroup: saved.targetGroup,
          targetLab: saved.targetLab || '',
          targetProg: saved.targetProg,
          targetStudentHash: saved.targetStudentHash || '',
          targetStudentLabel: saved.targetStudentLabel || '',
          expiresAtMs: saved.expiresAtMs || 0,
          publishAtMs: saved.publishAtMs || 0,
        }),
      }).catch(() => null),
    ]);
    if (apiResp && apiResp.ok) {
      const json = (await apiResp.json().catch(() => ({}))) as {
        announcement?: Record<string, unknown>;
      };
      if (json.announcement) {
        const s = mapServerAnnouncement(json.announcement);
        if (!s.expiresAtMs && saved.expiresAtMs) s.expiresAtMs = saved.expiresAtMs;
        if (!s.publishAtMs && saved.publishAtMs) s.publishAtMs = saved.publishAtMs;
        if (!s.targetLab && saved.targetLab) s.targetLab = saved.targetLab;
        if (!s.targetStudentHash && saved.targetStudentHash) s.targetStudentHash = saved.targetStudentHash;
        if (!s.targetStudentLabel && saved.targetStudentLabel) s.targetStudentLabel = saved.targetStudentLabel;
        map[s.id] = { ...s, deleted: false };
        writeStaticJson('announcements', map);
        emitLocalTopic('announcements', { action: 'save', id: s.id });
        bumpAppVersion();
        return s;
      }
    } else if (!fbOk) {
      if (prev) map[id] = prev;
      else delete map[id];
      writeStaticJson('announcements', map);
      emitLocalTopic('announcements', { action: 'revert', id });
      throw new Error((apiResp?.status === 401 || getLastCloudWriteStatus() === 401) ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
    }
  } else {
    const fbOk = await fbSavePromise;
    if (!fbOk) {
      if (prev) map[id] = prev;
      else delete map[id];
      writeStaticJson('announcements', map);
      emitLocalTopic('announcements', { action: 'revert', id });
      throw new Error(getLastCloudWriteStatus() === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
    }
  }

  emitLocalTopic('announcements', { action: 'save', id });

  bumpAppVersion();
  return saved;
}

// ==================== EXAM COUNTDOWNS ====================
function normalizeExamCountdownRecord(raw: Record<string, unknown>): CloudExamCountdown | null {
  const id = String(raw.id || '').trim();
  const title = String(raw.title || '').trim().slice(0, 120);
  const date = String(raw.date || '').trim().slice(0, 20);
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !title || date.length < 8) return null;
  const p = String(raw.targetProg || '').trim().toLowerCase();
  const targetProg: '' | 'tr' | 'en' = p === 'en' ? 'en' : p === 'tr' ? 'tr' : '';
  return {
    id,
    title,
    date,
    time: String(raw.time || '').trim().slice(0, 32),
    note: String(raw.note || '').trim().slice(0, 240),
    targetProg,
    updatedAtMs: Math.max(0, Number(raw.updatedAtMs) || 0),
  };
}

export async function loadExamCountdowns(): Promise<CloudExamCountdown[]> {
  let map = readStaticJson<Record<string, CloudExamCountdown>>('exam_countdowns', {});
  if (!isFirebaseQuotaExceeded()) {
    try {
      const fbList = await fetchFirebaseExamCountdowns();
      if (Array.isArray(fbList)) {
        const nextMap: Record<string, CloudExamCountdown> = {};
        fbList.forEach((item) => {
          const rec = normalizeExamCountdownRecord(item as unknown as Record<string, unknown>);
          if (rec) nextMap[rec.id] = rec;
        });
        map = nextMap;
        writeStaticJson('exam_countdowns', map);
      }
    } catch {
      // Keep local cache
    }
  }
  return Object.values(map)
    .map((r) => normalizeExamCountdownRecord(r as unknown as Record<string, unknown>))
    .filter((r): r is CloudExamCountdown => Boolean(r))
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

export function subscribeExamCountdowns(
  onUpdate: (items: CloudExamCountdown[]) => void,
): () => void {
  void loadExamCountdowns().then(onUpdate);
  const unsubFb = subscribeFirebaseExamCountdowns((fbItems) => {
    const nextMap: Record<string, CloudExamCountdown> = {};
    fbItems.forEach((item) => {
      const rec = normalizeExamCountdownRecord(item as unknown as Record<string, unknown>);
      if (rec) nextMap[rec.id] = rec;
    });
    writeStaticJson('exam_countdowns', nextMap);
    onUpdate(
      Object.values(nextMap).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time)),
    );
  });
  const onLocal = () => {
    const map = readStaticJson<Record<string, CloudExamCountdown>>('exam_countdowns', {});
    onUpdate(
      Object.values(map)
        .map((r) => normalizeExamCountdownRecord(r as unknown as Record<string, unknown>))
        .filter((r): r is CloudExamCountdown => Boolean(r))
        .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time)),
    );
  };
  const unsubLocal = addSseListener('exam_countdowns', onLocal);
  return () => {
    unsubFb();
    unsubLocal();
  };
}

export async function saveExamCountdown(
  input: {
    id?: string;
    title: string;
    date: string;
    time?: string;
    note?: string;
    targetProg?: unknown;
  },
  adminSecret?: string,
): Promise<CloudExamCountdown> {
  resolveAdminWriteSecret(adminSecret);
  const cleanTitle = String(input.title || '').trim().slice(0, 120);
  const cleanDate = String(input.date || '').trim().slice(0, 20);
  if (!cleanTitle || cleanDate.length < 8) {
    throw new Error('Exam title and date are required.');
  }
  const id =
    typeof input.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(input.id.trim())
      ? input.id.trim()
      : `exam_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const p = String(input.targetProg || '').trim().toLowerCase();
  const saved: CloudExamCountdown = {
    id,
    title: cleanTitle,
    date: cleanDate,
    time: String(input.time || '').trim().slice(0, 32),
    note: String(input.note || '').trim().slice(0, 240),
    targetProg: p === 'en' ? 'en' : p === 'tr' ? 'tr' : '',
    updatedAtMs: Date.now(),
  };
  const map = readStaticJson<Record<string, CloudExamCountdown>>('exam_countdowns', {});
  const prev = map[id];
  map[id] = saved;
  writeStaticJson('exam_countdowns', map);
  emitLocalTopic('exam_countdowns', { action: 'save', id });
  const fbOk = await saveFirebaseExamCountdown(saved);
  if (!fbOk) {
    if (prev) map[id] = prev;
    else delete map[id];
    writeStaticJson('exam_countdowns', map);
    emitLocalTopic('exam_countdowns', { action: 'revert', id });
    throw new Error(getLastCloudWriteStatus() === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
  }
  bumpAppVersion();
  return saved;
}

export async function deleteExamCountdown(id: string, adminSecret?: string): Promise<void> {
  resolveAdminWriteSecret(adminSecret);
  const cleanId = String(id || '').trim();
  if (!cleanId) return;
  const map = readStaticJson<Record<string, CloudExamCountdown>>('exam_countdowns', {});
  const prev = map[cleanId];
  if (map[cleanId]) {
    delete map[cleanId];
    writeStaticJson('exam_countdowns', map);
  }
  emitLocalTopic('exam_countdowns', { action: 'delete', id: cleanId });
  const fbOk = await deleteFirebaseExamCountdown(cleanId);
  if (!fbOk) {
    if (prev) {
      map[cleanId] = prev;
      writeStaticJson('exam_countdowns', map);
      emitLocalTopic('exam_countdowns', { action: 'revert', id: cleanId });
    }
    throw new Error(getLastCloudWriteStatus() === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
  }
  bumpAppVersion();
}

export async function deleteAnnouncement(id: string, adminSecret?: string): Promise<void> {
  const cleanId = String(id || '').trim();
  if (!cleanId || cleanId.includes('/') || cleanId.length > 128) return;
  const secret = resolveAdminWriteSecret(adminSecret);

  // 1) Immediately mark deleted in local cache + tombstone so no stale snapshot/cache resurrects it
  markAnnouncementDeletedLocally(cleanId);
  const map = readStaticJson<Record<string, Record<string, unknown>>>('announcements', {});
  const prev = map[cleanId];
  if (map[cleanId]) {
    delete map[cleanId];
    writeStaticJson('announcements', map);
  }

  // 2) Await BOTH Cloudflare store delete and backend API delete so deletion is complete before any refresh runs
  const fbDeletePromise = deleteFirebaseAnnouncement(cleanId).then(async (ok) => {
    if (!ok && !isFirebaseQuotaExceeded() && getLastCloudWriteStatus() !== 401) {
      const retryOk = await deleteFirebaseAnnouncement(cleanId);
      if (!retryOk) {
        reportAppError({
          category: 'announcement',
          source: 'Duyuru Silme',
          action: 'Duyuru Buluttan Silinemedi',
          message: `Duyuru (${cleanId}) bulut sunucusundan silinemedi.`,
        });
      }
      return retryOk;
    }
    return ok;
  });

  const apiDeletePromise = (async () => {
    if (!(await isApiBackendOnline())) return null;
    try {
      const resp = await fetch(`/api/announcements/${encodeURIComponent(cleanId)}`, {
        method: 'DELETE',
        headers: { 'X-Admin-Secret': secret },
      });
      return resp.ok;
    } catch {
      return false;
    }
  })();

  const [fbOk, apiOk] = await Promise.all([fbDeletePromise, apiDeletePromise]);
  const backendOnline = apiOk !== null;
  if ((!backendOnline && !fbOk) || (backendOnline && !apiOk && !fbOk)) {
    clearAnnouncementDeletedLocally(cleanId);
    if (prev) {
      map[cleanId] = prev;
      writeStaticJson('announcements', map);
    }
    emitLocalTopic('announcements', { action: 'revert', id: cleanId });
    throw new Error(getLastCloudWriteStatus() === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
  }

  emitLocalTopic('announcements', { action: 'delete', id: cleanId });
  bumpAppVersion();
}

// ==================== LESSON MATERIALS & SERVER PDF HOSTING ====================
export function generateLessonMaterialId(date: string, slotNo: number): string {
  const cleanDate = normalizeMaterialDate(date) || '01.01.2026';
  const dateKey = cleanDate.replace(/[^a-zA-Z0-9_-]/g, '-');
  const cleanSlot = Math.min(10, Math.max(1, Math.round(Number(slotNo) || 1)));
  const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  return `${dateKey}_${cleanSlot}_${uniqueSuffix}`.slice(0, 90);
}

export function isR2ManagedPdfUrl(pdfUrl: string): boolean {
  const clean = typeof pdfUrl === 'string' ? pdfUrl.trim() : '';
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return parsed.hostname.endsWith('.r2.dev') || parsed.origin === new URL(CLOUDFLARE_PDF_WORKER_URL).origin;
  } catch {
    return false;
  }
}

export async function deleteServerPdfByUrl(pdfUrl: string, adminSecret?: string): Promise<void> {
  const clean = typeof pdfUrl === 'string' ? pdfUrl.trim() : '';
  if (!clean) return;
  const secret = resolveAdminWriteSecret(adminSecret);

  if (clean.startsWith('/api/lesson-pdf/')) {
    if (!(await isApiBackendOnline())) return;
    const fileId = clean.slice('/api/lesson-pdf/'.length).split('?')[0].trim();
    if (!/^[a-zA-Z0-9_-]{8,96}$/.test(fileId)) return;
    try {
      await fetch(`/api/lesson-pdf/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: { 'X-Admin-Secret': secret },
      });
    } catch {
      // Best effort
    }
    return;
  }

  if (isR2ManagedPdfUrl(clean)) {
    try {
      const parsed = new URL(clean);
      const objectKey = parsed.pathname.replace(/^\/+/, '');
      const delUrl = `${CLOUDFLARE_PDF_WORKER_URL}?url=${encodeURIComponent(clean)}&name=${encodeURIComponent(objectKey)}`;
      recordQuotaOp({ requests: 1, classA: 1 });
      await fetch(delUrl, {
        method: 'DELETE',
        headers: getWorkerAdminAuthHeaders(secret),
      });
    } catch {
      // Best effort R2 cleanup
    }
  }
}

async function hasPdfMagicHeader(file: File): Promise<boolean> {
  try {
    const slice = await file.slice(0, 5).arrayBuffer();
    const bytes = new Uint8Array(slice);
    return (
      bytes.length >= 4 &&
      bytes[0] === 0x25 && // %
      bytes[1] === 0x50 && // P
      bytes[2] === 0x44 && // D
      bytes[3] === 0x46    // F
    );
  } catch {
    return true;
  }
}

function uploadPdfToCloudflareWorker(
  file: File,
  cleanFileName: string,
  secret: string,
  onProgress: (percent: number, loadedBytes: number) => void,
  signal?: AbortSignal,
): Promise<{ key: string; url: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('UPLOAD_CANCELLED'));
      return;
    }

    const uploadUrl = `${CLOUDFLARE_PDF_WORKER_URL}?name=${encodeURIComponent(cleanFileName)}`;
    recordQuotaOp({ requests: 1, classA: 1, pdfUploads: 1, bytesIn: file.size || 0 });
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);
    xhr.timeout = 180_000;
    xhr.setRequestHeader('Content-Type', 'application/pdf');
    const authHeaders = getWorkerAdminAuthHeaders(secret);
    for (const [hk, hv] of Object.entries(authHeaders)) {
      if (hv) xhr.setRequestHeader(hk, hv);
    }

    const cleanupSignal = () => {
      if (signal) {
        signal.removeEventListener('abort', onSignalAbort);
      }
    };

    const onSignalAbort = () => {
      cleanupSignal();
      try {
        xhr.abort();
      } catch {
        // ignore abort error
      }
      reject(new Error('UPLOAD_CANCELLED'));
    };

    if (signal) {
      signal.addEventListener('abort', onSignalAbort, { once: true });
    }

    xhr.upload.onprogress = (ev) => {
      if (signal?.aborted) return;
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(94, Math.max(6, Math.round((ev.loaded / ev.total) * 90) + 4));
        onProgress(pct, ev.loaded);
      }
    };

    xhr.onabort = () => {
      cleanupSignal();
      reject(new Error('UPLOAD_CANCELLED'));
    };

    xhr.onerror = () => {
      cleanupSignal();
      reject(new Error('CLOUDFLARE_UPLOAD_FAILED'));
    };
    xhr.ontimeout = () => {
      cleanupSignal();
      reject(new Error('CLOUDFLARE_UPLOAD_FAILED'));
    };

    xhr.onload = () => {
      cleanupSignal();
      if (signal?.aborted) {
        reject(new Error('UPLOAD_CANCELLED'));
        return;
      }
      const rawText = String(xhr.responseText || '').trim();
      let parsed: { ok?: boolean; key?: string; url?: string; error?: string } | null = null;
      try {
        parsed = rawText ? (JSON.parse(rawText) as { ok?: boolean; key?: string; url?: string; error?: string }) : null;
      } catch {
        parsed = null;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        if (!parsed || !parsed.ok || !parsed.url) {
          // Cloudflare's default starter worker returns plain text "Hello World!"
          if (!parsed && /hello world/i.test(rawText)) {
            reject(new Error('CLOUDFLARE_WORKER_NOT_DEPLOYED'));
            return;
          }
          reject(new Error(parsed?.error || 'CLOUDFLARE_WORKER_NOT_DEPLOYED'));
          return;
        }
        resolve({
          key: String(parsed.key || ''),
          url: String(parsed.url),
        });
        return;
      }

      const workerErr = String(parsed?.error || '').toUpperCase();
      let errCode = workerErr || 'CLOUDFLARE_UPLOAD_FAILED';
      if (xhr.status === 401 || xhr.status === 403 || workerErr === 'UNAUTHORIZED') {
        errCode = 'CLOUDFLARE_AUTH_FAILED';
      } else if (workerErr === 'BUCKET_NOT_BOUND') {
        errCode = 'CLOUDFLARE_BUCKET_NOT_BOUND';
      } else if (xhr.status === 413 || workerErr === 'FILE_TOO_LARGE') {
        errCode = 'FILE_TOO_LARGE';
      } else if (xhr.status === 415 || workerErr === 'INVALID_PDF_SIGNATURE' || workerErr === 'INVALID_CONTENT_TYPE') {
        errCode = 'INVALID_PDF_FILE';
      }
      reportAppError({
        category: xhr.status === 429 ? 'quota' : 'pdf',
        source: 'PDF Yükleme (R2)',
        action: `PDF Yüklenemedi (${cleanFileName})`,
        status: xhr.status,
        code: errCode,
        url: uploadUrl,
        message: parsed?.error || errCode,
      });
      reject(new Error(errCode));
    };

    xhr.send(file);
  });
}

export async function uploadLessonPdfFile(
  file: File,
  materialId?: string,
  adminSecret?: string | ((percent: number, loadedBytes: number, totalBytes: number) => void),
  onProgress?: string | ((percent: number, loadedBytes: number, totalBytes: number) => void),
  signal?: AbortSignal,
): Promise<{
  sourceType: 'server' | 'url' | 'file' | 'chunks';
  materialId: string;
  url: string;
  fileId: string;
  fileName: string;
  size: number;
  chunkCount: number;
  fallbackBase64?: string;
}> {
  if (signal?.aborted) {
    throw new Error('UPLOAD_CANCELLED');
  }
  if (!(file instanceof File) || file.size < 1) {
    throw new Error('INVALID_PDF_FILE');
  }
  if (file.size > MAX_CLOUDFLARE_PDF_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }
  const mimeLower = String(file.type || '').toLowerCase();
  const isPdfName = String(file.name || '').toLowerCase().endsWith('.pdf');
  const isPdfMime = !mimeLower || mimeLower === 'application/pdf' || mimeLower === 'application/x-pdf' || mimeLower === 'application/octet-stream';
  if ((!isPdfName && !isPdfMime) || !(await hasPdfMagicHeader(file))) {
    throw new Error('INVALID_PDF_FILE');
  }
  if (signal?.aborted) {
    throw new Error('UPLOAD_CANCELLED');
  }

  // Defensive parameter normalization in case callers pass (file, secret, onProgress, materialId)
  let resolvedMatIdArg = typeof materialId === 'string' ? materialId : '';
  let resolvedSecretArg = typeof adminSecret === 'string' ? adminSecret : '';
  let resolvedProgressCb: ((percent: number, loadedBytes: number, totalBytes: number) => void) | undefined =
    typeof onProgress === 'function' ? onProgress : undefined;

  if (typeof adminSecret === 'function') {
    resolvedProgressCb = adminSecret;
    resolvedSecretArg = ADMIN_SECRET_RE.test(resolvedMatIdArg.trim().toLowerCase()) ? resolvedMatIdArg : '';
    resolvedMatIdArg = typeof onProgress === 'string' ? onProgress : '';
  }

  const secret = resolveAdminWriteSecret(resolvedSecretArg || undefined);
  const cleanFileName = String(file.name || 'ders-notu.pdf')
    .replace(/[\r\n"/\\:*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  const cleanMatId = resolvedMatIdArg
    ? resolvedMatIdArg.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 90)
    : `mat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const reportProgress = (pct: number, loaded: number) => {
    try {
      resolvedProgressCb?.(Math.min(100, Math.max(0, pct)), loaded, file.size);
    } catch {
      // Ignore progress reporting errors
    }
  };
  reportProgress(4, 0);

  // Strictly upload PDF binary to Cloudflare R2 Worker (zero Firebase Firestore quota usage)
  const uploaded = await uploadPdfToCloudflareWorker(
    file,
    cleanFileName,
    secret,
    (pct, loaded) => {
      reportProgress(pct, loaded);
    },
    signal,
  );

  if (signal?.aborted) {
    throw new Error('UPLOAD_CANCELLED');
  }

  // Cache full PDF locally in IndexedDB only after upload completes cleanly
  void saveStaticPdfBlob(cleanMatId, cleanFileName, file).catch(() => {});

  reportProgress(100, file.size);
  return {
    sourceType: 'url',
    materialId: cleanMatId,
    url: uploaded.url,
    fileId: uploaded.key || cleanMatId,
    fileName: cleanFileName,
    size: file.size,
    chunkCount: 0,
  };
}

export async function downloadLessonMaterialChunks(
  materialId: string,
  chunkCount: number,
  onProgress?: (percent: number, loadedChunks: number, totalChunks: number) => void,
): Promise<Blob> {
  const cleanId = String(materialId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100);

  // 1. Instant local IndexedDB cache check
  try {
    const cachedBlob = await loadStaticPdfBlob(cleanId);
    if (cachedBlob && cachedBlob.size > 0) {
      onProgress?.(100, 1, 1);
      return cachedBlob;
    }
  } catch {
    // Ignore IndexedDB failure
  }

  // 2. Download chunked PDF directly from Firestore (works natively on GitHub Pages)
  const matMap = readStaticJson<Record<string, Record<string, unknown>>>('materials', {});
  const savedMat = matMap[cleanId];
  const resolvedChunkCount = Math.max(
    0,
    Math.round(Number(chunkCount) || Number(savedMat?.chunkCount ?? savedMat?.chunk_count) || 0),
  );
  if (!isFirebaseQuotaExceeded()) {
    try {
      const fbBlob = await downloadFirebasePdfChunks(cleanId, resolvedChunkCount, onProgress);
      if (fbBlob && fbBlob.size > 0) {
        const cachedName = typeof savedMat?.pdfName === 'string' && savedMat.pdfName ? savedMat.pdfName : `${cleanId}.pdf`;
        void saveStaticPdfBlob(cleanId, cachedName, fbBlob).catch(() => {});
        return fbBlob;
      }
    } catch {
      // Fallback to remote/server URL below
    }
  }

  // 3. Fetch directly from external/R2 URL OR Express server when online
  const rawPdfUrl = typeof savedMat?.pdfUrl === 'string'
    ? savedMat.pdfUrl
    : typeof savedMat?.pdf_url === 'string'
      ? String(savedMat.pdf_url)
      : '';
  const isRemoteHttp = /^https?:\/\//i.test(rawPdfUrl);
  const candidateUrl = isRemoteHttp
    ? rawPdfUrl
    : (await isApiBackendOnline())
      ? rawPdfUrl || `/api/lesson-pdf/${cleanId}`
      : '';

  if (candidateUrl) {
    try {
      const dlUrl = isRemoteHttp
        ? candidateUrl
        : candidateUrl.includes('?')
          ? `${candidateUrl}&download=1`
          : `${candidateUrl}?download=1`;
      const dlHeaders = await getWorkerAuthHeadersForUrl(dlUrl);
      const resp = await fetch(dlUrl, { cache: 'no-store', headers: dlHeaders });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (resp.status === 401) {
        throw new Error('STUDENT_LOGIN_REQUIRED');
      }
      if (resp.ok && !ct.includes('text/html')) {
        const blob = await resp.blob();
        void saveStaticPdfBlob(cleanId, `${cleanId}.pdf`, blob).catch(() => {});
        onProgress?.(100, 1, 1);
        return blob;
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'STUDENT_LOGIN_REQUIRED') {
        throw err;
      }
      // Fallback
    }
  }

  throw new Error('PDF_NOT_FOUND');
}

function mapServerMaterial(m: Record<string, unknown>): LessonMaterial {
  const pdfUrl = typeof (m.pdfUrl ?? m.pdf_url) === 'string' ? String(m.pdfUrl ?? m.pdf_url) : '';
  const rawPdfData = m.pdfData ?? m.pdf_data;
  const pdfData = typeof rawPdfData === 'string' && rawPdfData.length > 0 ? rawPdfData : undefined;
  const rawChunkCount = Number(m.chunkCount ?? m.chunk_count);
  const chunkCount = Number.isFinite(rawChunkCount) && rawChunkCount > 0 ? Math.round(rawChunkCount) : undefined;
  const rawSourceType = m.sourceType ?? m.source_type;
  const sourceType: 'url' | 'file' | 'server' | 'chunks' =
    (chunkCount && chunkCount > 0) || rawSourceType === 'chunks'
      ? 'chunks'
      : pdfUrl.startsWith('/api/lesson-pdf/') || rawSourceType === 'server'
        ? 'server'
        : pdfData
          ? 'file'
          : 'url';

  const rawPdfName = m.pdfName ?? m.pdf_name;
  const rawFileSize = Number(m.fileSize ?? m.file_size);

  return {
    id: String(m.id || ''),
    date: normalizeMaterialDate(String(m.date || '')),
    slotNo: Number(m.slotNo ?? m.slot_no) || 1,
    targetProg: normalizeLangPref(m.targetProg ?? m.target_prog),
    title: String(m.title || ''),
    sourceType,
    pdfUrl,
    pdfData,
    chunkCount,
    pdfName: typeof rawPdfName === 'string' && rawPdfName ? rawPdfName : undefined,
    fileSize: Number.isFinite(rawFileSize) && rawFileSize > 0 ? rawFileSize : undefined,
    createdAtMs: Number(m.createdAtMs ?? m.created_at) || 0,
    updatedAtMs: Number(m.updatedAtMs ?? m.updated_at) || 0,
  };
}

function writeMaterialsCacheFromList(list: LessonMaterial[]): LessonMaterial[] {
  const nextMap: Record<string, Record<string, unknown>> = {};
  list.forEach((item) => {
    if (item && item.id) {
      nextMap[item.id] = { ...item, deleted: false };
    }
  });
  writeStaticJson('materials', nextMap);
  return list
    .filter((item) => item && item.id)
    .sort((a, b) => (a.createdAtMs || a.updatedAtMs) - (b.createdAtMs || b.updatedAtMs));
}

function readDeletedMaterialIds(): Set<string> {
  const raw = readStaticJson<string[]>('materials_deleted_ids', []);
  return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === 'string' && id.trim().length > 0) : []);
}

function writeDeletedMaterialIds(ids: Set<string>): void {
  writeStaticJson('materials_deleted_ids', Array.from(ids).slice(-500));
}

function markMaterialIdDeleted(id: string): void {
  const clean = String(id || '').trim();
  if (!clean) return;
  const set = readDeletedMaterialIds();
  set.add(clean);
  writeDeletedMaterialIds(set);
}

function unmarkMaterialIdDeleted(id: string): void {
  const clean = String(id || '').trim();
  if (!clean) return;
  const set = readDeletedMaterialIds();
  if (set.delete(clean)) {
    writeDeletedMaterialIds(set);
  }
}

let cachedCloudflareMaterials: { items: LessonMaterial[]; deletedIds: Set<string> } | null = null;

async function fetchCloudflareMaterialsIndex(): Promise<{ items: LessonMaterial[]; deletedIds: Set<string> } | null> {
  try {
    recordQuotaOp({ requests: 1, classB: 1 });
    const resp = await fetch(`${CLOUDFLARE_PDF_WORKER_URL}materials`, { cache: 'no-store' });
    if (!resp.ok) return null;
    const json = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      items?: Record<string, unknown>[];
      deletedIds?: string[];
    } | null;
    if (!json || !json.ok || !Array.isArray(json.items)) return null;
    const items = json.items.map(mapServerMaterial).filter((m) => Boolean(m.id));
    const deletedIds = new Set<string>(
      Array.isArray(json.deletedIds) ? json.deletedIds.filter((id) => typeof id === 'string' && id.trim().length > 0) : [],
    );
    if (deletedIds.size > 0) {
      const mergedLocal = readDeletedMaterialIds();
      deletedIds.forEach((id) => mergedLocal.add(id));
      writeDeletedMaterialIds(mergedLocal);
    }
    cachedCloudflareMaterials = { items, deletedIds };
    return cachedCloudflareMaterials;
  } catch {
    return null;
  }
}

let lastCfMaterialWriteStatus = 0;

async function saveCloudflareMaterialRecord(
  material: LessonMaterial,
  secret: string,
): Promise<boolean> {
  try {
    recordQuotaOp({ requests: 1, classA: 1, classB: 1 });
    const resp = await fetch(`${CLOUDFLARE_PDF_WORKER_URL}materials`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getWorkerAdminAuthHeaders(secret),
      },
      body: JSON.stringify({
        id: material.id,
        date: material.date,
        slotNo: material.slotNo,
        targetProg: material.targetProg,
        title: material.title,
        sourceType: material.sourceType || 'url',
        pdfUrl: material.pdfUrl || '',
        pdfName: material.pdfName || '',
        chunkCount: material.chunkCount || 0,
        fileSize: material.fileSize || 0,
        createdAtMs: material.createdAtMs || Date.now(),
        updatedAtMs: material.updatedAtMs || Date.now(),
      }),
    });
    lastCfMaterialWriteStatus = resp.status;
    if (!resp.ok) return false;
    const json = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      items?: Record<string, unknown>[];
      deletedIds?: string[];
    } | null;
    if (!json || !json.ok) return false;
    if (Array.isArray(json.items)) {
      cachedCloudflareMaterials = {
        items: json.items.map(mapServerMaterial).filter((m) => Boolean(m.id)),
        deletedIds: new Set(Array.isArray(json.deletedIds) ? json.deletedIds : []),
      };
      mutateCachedCloudSnapshot((draft) => {
        draft.materials.items = json.items as Record<string, unknown>[];
        draft.materials.deletedIds = Array.isArray(json.deletedIds) ? json.deletedIds : [];
        draft.materials.updatedAtMs = Date.now();
      });
    } else {
      mutateCachedCloudSnapshot((draft) => {
        draft.materials.items = [
          ...draft.materials.items.filter((m) => String(m?.id || '') !== material.id),
          material as unknown as Record<string, unknown>,
        ];
        draft.materials.deletedIds = draft.materials.deletedIds.filter((d) => d !== material.id);
        draft.materials.updatedAtMs = Date.now();
      });
    }
    return true;
  } catch {
    lastCfMaterialWriteStatus = 0;
    return false;
  }
}

async function deleteCloudflareMaterialRecord(
  id: string,
  pdfUrl: string,
  secret: string,
): Promise<boolean> {
  try {
    recordQuotaOp({ requests: 1, classA: 2, classB: 1 });
    const delUrl = `${CLOUDFLARE_PDF_WORKER_URL}materials/${encodeURIComponent(id)}?url=${encodeURIComponent(pdfUrl || '')}`;
    const resp = await fetch(delUrl, {
      method: 'DELETE',
      headers: getWorkerAdminAuthHeaders(secret),
    });
    lastCfMaterialWriteStatus = resp.status;
    if (!resp.ok) return false;
    const json = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      items?: Record<string, unknown>[];
      deletedIds?: string[];
    } | null;
    if (!json || !json.ok) return false;
    if (Array.isArray(json.items)) {
      cachedCloudflareMaterials = {
        items: json.items.map(mapServerMaterial).filter((m) => Boolean(m.id)),
        deletedIds: new Set(Array.isArray(json.deletedIds) ? json.deletedIds : [id]),
      };
      mutateCachedCloudSnapshot((draft) => {
        draft.materials.items = json.items as Record<string, unknown>[];
        draft.materials.deletedIds = Array.isArray(json.deletedIds) ? json.deletedIds : [id];
        draft.materials.updatedAtMs = Date.now();
      });
    } else {
      mutateCachedCloudSnapshot((draft) => {
        draft.materials.items = draft.materials.items.filter((m) => String(m?.id || '') !== id);
        if (!draft.materials.deletedIds.includes(id)) draft.materials.deletedIds.push(id);
        draft.materials.updatedAtMs = Date.now();
      });
    }
    return true;
  } catch {
    lastCfMaterialWriteStatus = 0;
    return false;
  }
}

function mergeMaterialsWithDeletions(
  sources: LessonMaterial[][],
  extraDeletedIds?: Set<string>,
): LessonMaterial[] {
  const deleted = readDeletedMaterialIds();
  if (extraDeletedIds) {
    extraDeletedIds.forEach((id) => deleted.add(id));
  }
  const byId = new Map<string, LessonMaterial>();
  sources.forEach((list) => {
    list.forEach((item) => {
      if (!item || !item.id || deleted.has(item.id)) return;
      const prev = byId.get(item.id);
      if (!prev || (item.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) {
        byId.set(item.id, item);
      }
    });
  });
  return writeMaterialsCacheFromList(Array.from(byId.values()));
}

const REMOVED_LEGACY_DEC7_SLOT1_CUTOFF_MS = 1796494500000; // 2026-12-05T18:15:00Z

function isSuppressedLegacyFirebaseMaterial(item: LessonMaterial): boolean {
  if (!item) return false;
  if (item.date !== '07.12.2026' || item.slotNo !== 1) return false;
  if (item.pdfUrl && isR2ManagedPdfUrl(item.pdfUrl)) return false;
  const ts = Math.max(item.updatedAtMs || 0, item.createdAtMs || 0);
  return item.sourceType === 'chunks' || item.sourceType === 'file' || ts < REMOVED_LEGACY_DEC7_SLOT1_CUTOFF_MS;
}

function filterLegacyFirestoreMaterials(items: LessonMaterial[]): LessonMaterial[] {
  const kept: LessonMaterial[] = [];
  items.forEach((item) => {
    if (isSuppressedLegacyFirebaseMaterial(item)) {
      if (item.id) {
        void deleteStaticPdfBlob(item.id);
        if (!isFirebaseWriteQuotaExceeded()) {
          void deleteFirebaseLessonMaterial(item.id);
        }
      }
      return;
    }
    kept.push(item);
  });
  return kept;
}

export async function loadAllLessonMaterials(): Promise<LessonMaterial[]> {
  let loadedFromCloud = false;

  // 1. Primary cross-device source: Cloudflare R2 /materials index (zero Firebase quota) + legacy Firestore reads
  const [cfIndex, fbList] = await Promise.all([
    fetchCloudflareMaterialsIndex(),
    fetchFirebaseLessonMaterials(),
  ]);

  const cfDeletedIds = cfIndex?.deletedIds;
  const fbMapped = fbList !== null
    ? filterLegacyFirestoreMaterials(
        fbList.map((raw) => mapServerMaterial(raw as unknown as Record<string, unknown>)),
      )
    : [];

  if (cfIndex !== null || fbList !== null) {
    loadedFromCloud = true;
    const merged = mergeMaterialsWithDeletions(
      [fbMapped, cfIndex ? cfIndex.items : []],
      cfDeletedIds,
    );
    if (merged.length > 0 || cfIndex !== null || !(await isApiBackendOnline())) {
      return merged;
    }
  }

  // 2. Express backend fallback when running full-stack
  if (await isApiBackendOnline()) {
    try {
      const json = await fetchDedupedApiJson<{ ok?: boolean; materials?: Record<string, unknown>[] }>('/api/materials');
      if (json && json.ok && Array.isArray(json.materials)) {
        const mapped = filterLegacyFirestoreMaterials(
          json.materials.map(mapServerMaterial).filter((m) => Boolean(m.id)),
        );
        return mergeMaterialsWithDeletions([mapped], cfDeletedIds);
      }
    } catch {
      // Fallback to local cache
    }
  } else if (!loadedFromCloud) {
    await syncStaticStoreFromDataJson();
  }

  const deleted = readDeletedMaterialIds();
  const map = readStaticJson<Record<string, Record<string, unknown>>>('materials', {});
  return Object.values(map)
    .filter((r) => r && r.deleted !== true && r.deleted !== 1 && !deleted.has(String(r.id || '')))
    .map(mapServerMaterial)
    .filter((m) => !isSuppressedLegacyFirebaseMaterial(m))
    .sort((a, b) => (a.createdAtMs || a.updatedAtMs) - (b.createdAtMs || b.updatedAtMs));
}

export function subscribeLessonMaterials(onUpdate: (materials: LessonMaterial[]) => void): Unsubscribe {
  void loadAllLessonMaterials().then(onUpdate);
  const unsubFb = subscribeFirebaseLessonMaterials((fbItems) => {
    const fbMapped = filterLegacyFirestoreMaterials(
      fbItems.map((raw) => mapServerMaterial(raw as unknown as Record<string, unknown>)),
    );
    const cfItems = cachedCloudflareMaterials ? cachedCloudflareMaterials.items : [];
    const sorted = mergeMaterialsWithDeletions([fbMapped, cfItems], cachedCloudflareMaterials?.deletedIds);
    onUpdate(sorted);
  });
  const unsubSse = addSseListener('materials', () => {
    void loadAllLessonMaterials().then(onUpdate);
  });
  return () => {
    unsubFb();
    unsubSse();
  };
}

export async function saveLessonMaterial(
  input: {
    id?: string;
    date: string;
    slotNo: number;
    targetProg?: '' | 'tr' | 'en';
    title: string;
    sourceType?: 'url' | 'file' | 'server' | 'chunks';
    pdfUrl?: string;
    pdfData?: string;
    chunkCount?: number;
    pdfName?: string;
    fileSize?: number;
  },
  adminSecret?: string,
): Promise<LessonMaterial> {
  const secret = resolveAdminWriteSecret(adminSecret);
  const cleanDate = normalizeMaterialDate(input.date);
  const slotNo = Math.min(10, Math.max(1, Math.round(Number(input.slotNo) || 1)));
  const targetProg = normalizeLangPref(input.targetProg);
  const cleanTitle = String(input.title || '').trim().slice(0, 120);
  const rawData = typeof input.pdfData === 'string' ? input.pdfData.trim().replace(/^data:[^;]+;base64,/i, '') : '';
  const cleanChunkCount = Math.max(0, Math.round(Number(input.chunkCount) || 0));
  let cleanUrl = String(input.pdfUrl || '').trim();
  if (cleanUrl && !cleanUrl.startsWith('/api/lesson-pdf/') && !/^https?:\/\//i.test(cleanUrl)) {
    cleanUrl = `https://${cleanUrl}`;
  }
  cleanUrl = cleanUrl.slice(0, 2000);

  const sourceType: 'url' | 'file' | 'server' | 'chunks' =
    cleanChunkCount > 0 || input.sourceType === 'chunks'
      ? 'chunks'
      : cleanUrl.startsWith('/api/lesson-pdf/') || input.sourceType === 'server'
        ? 'server'
        : input.sourceType === 'file' || (rawData.length > 0 && !cleanUrl)
          ? 'file'
          : 'url';

  if (!cleanDate || !cleanTitle) {
    throw new Error('Date and title are required.');
  }

  const candidateId = input.id
    ? input.id.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 90)
    : generateLessonMaterialId(cleanDate, slotNo);

  unmarkMaterialIdDeleted(candidateId);

  const map = readStaticJson<Record<string, LessonMaterial & { deleted?: boolean }>>('materials', {});
  const now = Date.now();
  const prev = map[candidateId];
  const saved: LessonMaterial = {
    id: candidateId,
    date: cleanDate,
    slotNo,
    targetProg,
    title: cleanTitle,
    sourceType,
    pdfUrl: sourceType === 'file' || sourceType === 'chunks' ? '' : cleanUrl,
    pdfData: sourceType === 'file' ? rawData : undefined,
    chunkCount: cleanChunkCount > 0 ? cleanChunkCount : undefined,
    pdfName: String(input.pdfName || '').trim().slice(0, 120) || undefined,
    fileSize: typeof input.fileSize === 'number' && input.fileSize > 0 ? Math.round(input.fileSize) : undefined,
    createdAtMs: prev?.createdAtMs || now,
    updatedAtMs: now,
  };
  map[candidateId] = { ...saved, deleted: false };
  writeStaticJson('materials', map);
  emitLocalTopic('materials', { action: 'save', id: candidateId });

  // 1) Primary cross-device persistence: Cloudflare R2 /materials index (ZERO Firebase write quota!)
  const cfSaved = await saveCloudflareMaterialRecord(saved, secret);

  // 2) Fallback to Firestore ONLY if Cloudflare /materials endpoint wasn't deployed yet AND write quota allows
  let fbSaved = false;
  if (!cfSaved && !isFirebaseWriteQuotaExceeded()) {
    fbSaved = await saveFirebaseLessonMaterial({
      id: saved.id,
      date: saved.date,
      slotNo: saved.slotNo,
      targetProg: saved.targetProg,
      title: saved.title,
      sourceType: saved.sourceType || sourceType,
      pdfUrl: saved.pdfUrl || '',
      pdfName: saved.pdfName || '',
      ...(saved.pdfData && saved.pdfData.length <= 800_000 ? { pdfData: saved.pdfData } : {}),
      chunkCount: saved.chunkCount || 0,
      fileSize: saved.fileSize || 0,
      createdAtMs: saved.createdAtMs,
      updatedAtMs: saved.updatedAtMs,
    });
  }

  const cloudSaved = cfSaved || fbSaved;

  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch('/api/materials', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': secret,
        },
        body: JSON.stringify({
          id: candidateId,
          date: cleanDate,
          slotNo,
          targetProg,
          title: cleanTitle,
          sourceType,
          pdfUrl: sourceType === 'file' || sourceType === 'chunks' ? '' : cleanUrl,
          pdfData: sourceType === 'file' ? rawData : '',
          chunkCount: cleanChunkCount > 0 ? cleanChunkCount : 0,
          pdfName: String(input.pdfName || '').trim().slice(0, 120),
          fileSize: typeof input.fileSize === 'number' ? Math.round(input.fileSize) : 0,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        material?: Record<string, unknown>;
      };
      if (resp.ok && json.ok && json.material) {
        const serverSaved = mapServerMaterial(json.material);
        map[serverSaved.id] = {
          ...saved,
          ...serverSaved,
          chunkCount: saved.chunkCount || serverSaved.chunkCount,
          sourceType: saved.sourceType === 'chunks' ? 'chunks' : serverSaved.pdfUrl.startsWith('/api/lesson-pdf/') ? 'server' : serverSaved.sourceType,
          deleted: false,
        };
        writeStaticJson('materials', map);
        emitLocalTopic('materials', { action: 'save', id: serverSaved.id });
        bumpAppVersion();
        return map[serverSaved.id];
      }
      if (!cloudSaved) {
        if (prev) map[candidateId] = prev;
        else delete map[candidateId];
        writeStaticJson('materials', map);
        emitLocalTopic('materials', { action: 'revert', id: candidateId });
        throw new Error(json.error || (lastCfMaterialWriteStatus === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'MATERIAL_SAVE_FAILED'));
      }
    } catch (err) {
      if (!cloudSaved) {
        if (prev) map[candidateId] = prev;
        else delete map[candidateId];
        writeStaticJson('materials', map);
        emitLocalTopic('materials', { action: 'revert', id: candidateId });
        throw err;
      }
    }
  } else if (!cloudSaved) {
    if (prev) map[candidateId] = prev;
    else delete map[candidateId];
    writeStaticJson('materials', map);
    emitLocalTopic('materials', { action: 'revert', id: candidateId });
    throw new Error(
      isFirebaseWriteQuotaExceeded()
        ? 'FIREBASE_QUOTA_EXCEEDED'
        : (lastCfMaterialWriteStatus === 401 || getLastCloudWriteStatus() === 401)
          ? 'CLOUDFLARE_AUTH_FAILED'
          : 'CLOUD_SAVE_FAILED',
    );
  }

  bumpAppVersion();
  return saved;
}

export async function deleteLessonMaterial(id: string, adminSecret?: string, existingPdfUrl?: string): Promise<void> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return;
  const secret = resolveAdminWriteSecret(adminSecret);

  // Immediately record local tombstone so stale Firestore reads cannot resurrect deleted PDFs
  markMaterialIdDeleted(cleanId);

  const map = readStaticJson<Record<string, Record<string, unknown>>>('materials', {});
  const prevMat = map[cleanId];
  const existingUrl =
    (typeof existingPdfUrl === 'string' && existingPdfUrl.trim()) ||
    (typeof map[cleanId]?.pdfUrl === 'string' ? String(map[cleanId].pdfUrl) : '');
  if (map[cleanId]) {
    delete map[cleanId];
    writeStaticJson('materials', map);
  }
  if (cachedCloudflareMaterials) {
    cachedCloudflareMaterials.items = cachedCloudflareMaterials.items.filter((m) => m.id !== cleanId);
    cachedCloudflareMaterials.deletedIds.add(cleanId);
  }
  emitLocalTopic('materials', { action: 'delete', id: cleanId });

  // 1) Delete from Cloudflare R2 /materials index + record global deletedId + delete R2 PDF binary
  const cfDeleted = await deleteCloudflareMaterialRecord(cleanId, existingUrl, secret);
  if (!cfDeleted) {
    reportAppError({
      category: 'pdf',
      source: 'PDF Silme (R2)',
      action: 'PDF Buluttan Silinemedi',
      message: `PDF kaydı (${cleanId}) Cloudflare R2 sunucusundan silinemedi.`,
      url: existingUrl || undefined,
    });
  }

  // 2) Cloudflare R2 /materials deletion already handled in step 1 above

  // 3) If Cloudflare /materials wasn't deployed yet or file is on Express server, still delete binary
  if (existingUrl && (!cfDeleted || existingUrl.startsWith('/api/lesson-pdf/'))) {
    void deleteServerPdfByUrl(existingUrl, secret);
  }

  const backendOnline = await isApiBackendOnline();
  let apiDeleted = false;
  if (backendOnline) {
    try {
      const resp = await fetch(`/api/materials/${encodeURIComponent(cleanId)}`, {
        method: 'DELETE',
        headers: { 'X-Admin-Secret': secret },
      });
      apiDeleted = resp.ok;
    } catch {
      apiDeleted = false;
    }
  }

  if ((!backendOnline && !cfDeleted) || (backendOnline && !cfDeleted && !apiDeleted)) {
    unmarkMaterialIdDeleted(cleanId);
    if (prevMat) {
      map[cleanId] = prevMat;
      writeStaticJson('materials', map);
    }
    if (cachedCloudflareMaterials && prevMat) {
      cachedCloudflareMaterials.deletedIds.delete(cleanId);
      cachedCloudflareMaterials.items.push(mapServerMaterial(prevMat));
    }
    emitLocalTopic('materials', { action: 'revert', id: cleanId });
    throw new Error(lastCfMaterialWriteStatus === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
  }

  void deleteStaticPdfBlob(cleanId);
  bumpAppVersion();
}

// ==================== ADMIN STUDENT MANAGEMENT ====================
function readAdminDirFullName(authHash: string, dirData: Record<string, unknown> | null | undefined): string {
  if (!dirData) return '';
  const encFullName = dirData.enc_full_name ?? dirData.encFullName;
  if (typeof encFullName === 'string' && encFullName) {
    const dec = decryptDirectoryName(authHash, encFullName);
    if (dec) return dec.trim().toLocaleUpperCase('tr-TR');
  }
  if (typeof dirData.fullName === 'string' && dirData.fullName) {
    return dirData.fullName.trim().toLocaleUpperCase('tr-TR');
  }
  return '';
}

export async function addOrUpdateCustomStudent(
  input: {
    studentId: string;
    fullName: string;
    group: 'I' | 'II' | 'III' | 'IV' | 'V';
    labGroup?: LabGroupValue;
    prog: 'tr' | 'en';
    otherGroupMode?: 'dim' | 'hide';
    active?: boolean;
  },
  adminSecret?: string,
  options?: { rejectIfExists?: boolean },
): Promise<AdminStudentListItem> {
  const secret = resolveAdminWriteSecret(adminSecret);
  const sid = normalizeStudentId(input.studentId);
  if (!/^01\d{9}$/.test(sid)) {
    throw new Error('Invalid student ID format.');
  }
  const cleanName = String(input.fullName || '').trim().toLocaleUpperCase('tr-TR').slice(0, 120);
  if (!cleanName) {
    throw new Error('Student full name is required.');
  }
  const group = normalizeAssignedGroup(input.group);
  const prog: 'tr' | 'en' = input.prog === 'en' ? 'en' : 'tr';
  const labGroup = prog === 'en' ? '' : normalizeLabGroupPref(input.labGroup);
  const otherGroupMode = normalizeOtherGroupModePref(input.otherGroupMode);
  const active = input.active !== false;

  const authHash = hashStudentId(sid);
  const cloudKey = await deriveCloudDocId(sid);
  const last4 = sid.slice(-4);
  const encName = encryptStudentName(sid, cleanName);
  const encFullName = encryptDirectoryName(authHash, cleanName);
  const source: 'allowlist' | 'custom' = verifyStudentHash(authHash) ? 'allowlist' : 'custom';

  let encSid = '';
  try {
    const unlocked = await resolveUnlockedRosterData(secret);
    if (unlocked) {
      encSid = await encryptAdminSid(unlocked.aesKey, sid);
    }
  } catch {
    // Optional encSid
  }

  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
  const existingCustom = customMap[authHash];
  const existingDir = dirMap[authHash];

  if (options?.rejectIfExists && !(await isApiBackendOnline())) {
    const customLive = Boolean(existingCustom && existingCustom.deleted !== 1 && existingCustom.deleted !== true);
    const dirLive = Boolean(existingDir && existingDir.deleted !== 1 && existingDir.deleted !== true);
    const customDeleted = Boolean(existingCustom && (existingCustom.deleted === 1 || existingCustom.deleted === true));
    const dirDeleted = Boolean(existingDir && (existingDir.deleted === 1 || existingDir.deleted === true));
    const builtInNotDeleted = Boolean(verifyStudentId(sid)) && !customDeleted && !dirDeleted;
    if (customLive || dirLive || builtInNotDeleted) {
      throw new Error('DUPLICATE_STUDENT_ID');
    }
  }

  const now = Date.now();
  customMap[authHash] = {
    auth_hash: authHash,
    cloud_key: cloudKey,
    last4,
    group_name: group,
    lab_group: labGroup,
    prog,
    enc_name: encName || existingCustom?.enc_name || '',
    enc_sid: encSid || existingCustom?.enc_sid || '',
    active: active ? 1 : 0,
    deleted: 0,
    created_at: existingCustom?.created_at || now,
    updated_at: now,
  };
  dirMap[authHash] = {
    auth_hash: authHash,
    cloud_key: cloudKey,
    last4,
    enc_full_name: encFullName || existingDir?.enc_full_name || '',
    enc_sid: encSid || existingDir?.enc_sid || '',
    group_name: group,
    lab_group: labGroup,
    prog,
    source,
    active: active ? 1 : 0,
    deleted: 0,
    created_at: existingDir?.created_at || now,
    updated_at: now,
  };
  prefsMap[cloudKey] = {
    cloud_key: cloudKey,
    auth_hash: authHash,
    last4,
    my_mbu_group: group,
    my_lab_group: labGroup,
    other_group_mode: otherGroupMode,
    lang: prog,
    updated_at: now,
  };
  writeStaticJson('custom_students', customMap);
  writeStaticJson('admin_dir', dirMap);
  writeStaticJson('student_prefs', prefsMap);
  void saveFirebaseStudentDirectory(customMap, dirMap);
  void saveFirebaseStudentPrefs(cloudKey, {
    cloudKey,
    authHash,
    last4,
    myMbuGroup: group,
    myLabGroup: labGroup,
    otherGroupMode,
    lang: prog,
    updatedAtMs: now,
  });

  if (await isApiBackendOnline()) {
    const resp = await fetch('/api/admin/students', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': secret,
      },
      body: JSON.stringify({
        authHash,
        cloudKey,
        last4,
        group,
        labGroup,
        prog,
        otherGroupMode,
        encName,
        encFullName,
        encSid,
        source,
        active,
        rejectIfExists: Boolean(options?.rejectIfExists),
        builtInAllowlist: Boolean(verifyStudentId(sid)),
      }),
    });
    const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!resp.ok || !json.ok) {
      if (json.error === 'DUPLICATE_STUDENT_ID') {
        throw new Error('DUPLICATE_STUDENT_ID');
      }
      throw new Error(json.error || 'STUDENT_SAVE_FAILED');
    }
  }

  emitLocalTopic('student_status', { authHash, active, deleted: false });
  bumpAppVersion();

  return {
    authHash,
    cloudKey,
    studentId: sid,
    last4,
    fullName: cleanName,
    group,
    prog,
    myMbuGroup: group,
    myLabGroup: labGroup,
    otherGroupMode,
    lang: prog,
    source,
    active,
    updatedAtMs: now,
  };
}

export async function deleteCustomStudent(
  authHash: string,
  cloudKey?: string,
  adminSecret?: string,
  studentHint?: {
    studentId?: string;
    last4?: string;
    fullName?: string;
    group?: string;
    myMbuGroup?: string;
    myLabGroup?: string;
    prog?: string;
    source?: string;
  },
): Promise<void> {
  if (!isValidAuthHash(authHash)) return;
  if (isAdminStudentHash(authHash)) {
    throw new Error('CANNOT_DELETE_ADMIN');
  }
  const secret = resolveAdminWriteSecret(adminSecret);
  const unlockedRoster = await resolveUnlockedRosterData(secret).catch(() => null);
  const rosterEntry = unlockedRoster?.entries.find((e) => e.authHash === authHash);
  const allowMeta = verifyStudentHash(authHash);

  const hintSid =
    typeof studentHint?.studentId === 'string' && /^01\d{9}$/.test(studentHint.studentId.trim())
      ? studentHint.studentId.trim()
      : '';
  const effectiveSid = hintSid || rosterEntry?.sid || '';
  const derivedCloudKey =
    (typeof cloudKey === 'string' && isValidCloudDocId(cloudKey) ? cloudKey : '') ||
    rosterEntry?.cloudKey ||
    (effectiveSid ? await deriveCloudDocId(effectiveSid) : '');
  const effectiveLast4 =
    (effectiveSid ? effectiveSid.slice(-4) : '') ||
    (typeof studentHint?.last4 === 'string' && /^[0-9]{4}$/.test(studentHint.last4) ? studentHint.last4 : '') ||
    '0000';
  const effectiveGroup = normalizeAssignedGroup(
    studentHint?.group ?? studentHint?.myMbuGroup ?? rosterEntry?.group ?? allowMeta?.group ?? 'I',
  );
  const effectiveProg: 'tr' | 'en' =
    studentHint?.prog === 'en' || rosterEntry?.prog === 'en' || allowMeta?.prog === 'en' ? 'en' : 'tr';
  const effectiveLabGroup = normalizeLabGroupPref(studentHint?.myLabGroup ?? '');
  const effectiveSource: 'allowlist' | 'custom' =
    allowMeta || rosterEntry || studentHint?.source === 'allowlist' ? 'allowlist' : 'custom';
  const resolvedName =
    (typeof studentHint?.fullName === 'string' ? studentHint.fullName.trim() : '') ||
    rosterEntry?.fullName ||
    `Öğrenci •••${effectiveLast4}`;

  let encSid = '';
  if (effectiveSid && unlockedRoster) {
    encSid = await encryptAdminSid(unlockedRoster.aesKey, effectiveSid).catch(() => '');
  }

  const encName = effectiveSid && resolvedName ? encryptStudentName(effectiveSid, resolvedName.slice(0, 120)) : '';
  const encFullName = encryptDirectoryName(authHash, resolvedName.slice(0, 120) || `Öğrenci •••${effectiveLast4}`);

  const now = Date.now();
  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  customMap[authHash] = {
    ...(customMap[authHash] || {}),
    auth_hash: authHash,
    cloud_key: derivedCloudKey,
    last4: effectiveLast4,
    group_name: effectiveGroup,
    lab_group: effectiveLabGroup,
    prog: effectiveProg,
    enc_name: customMap[authHash]?.enc_name || encName,
    enc_sid: customMap[authHash]?.enc_sid || encSid,
    active: 0,
    deleted: 1,
    updated_at: now,
  };
  if (isValidCloudDocId(derivedCloudKey)) {
    dirMap[authHash] = {
      ...(dirMap[authHash] || {}),
      auth_hash: authHash,
      cloud_key: derivedCloudKey,
      last4: effectiveLast4,
      enc_full_name: dirMap[authHash]?.enc_full_name || encFullName,
      enc_sid: dirMap[authHash]?.enc_sid || encSid,
      group_name: effectiveGroup,
      lab_group: effectiveLabGroup,
      prog: effectiveProg,
      source: effectiveSource,
      active: 0,
      deleted: 1,
      updated_at: now,
    };
  }
  writeStaticJson('custom_students', customMap);
  writeStaticJson('admin_dir', dirMap);
  void saveFirebaseStudentDirectory(customMap, dirMap);

  if (await isApiBackendOnline()) {
    try {
      await fetch('/api/admin/students/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': secret,
        },
        body: JSON.stringify({
          authHash,
          cloudKey: derivedCloudKey,
          last4: effectiveLast4,
          group: effectiveGroup,
          labGroup: effectiveLabGroup,
          prog: effectiveProg,
          source: effectiveSource,
          encName,
          encFullName,
          encSid,
        }),
      });
    } catch {
      // Best-effort delete
    }
  }

  emitLocalTopic('student_status', { authHash, active: false, deleted: true });
  bumpAppVersion();
}

export async function lookupStudentForAdmin(rawSid: string): Promise<AdminStudentListItem | null> {
  const sid = normalizeStudentId(rawSid);
  if (!/^01\d{9}$/.test(sid)) return null;
  const authHash = hashStudentId(sid);
  const cloudKey = await deriveCloudDocId(sid);
  const last4 = sid.slice(-4);
  const allowMatch = verifyStudentId(sid);

  if (!isFirebaseQuotaExceeded()) {
    try {
      const fbData = await fetchFirebaseStudentDirectory();
      if (fbData) {
        let changed = false;
        const cMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
        const dMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
        if (fbData.customStudents && typeof fbData.customStudents === 'object') {
          Object.assign(cMap, fbData.customStudents);
          changed = true;
        }
        if (fbData.studentDirectory && typeof fbData.studentDirectory === 'object') {
          Object.assign(dMap, fbData.studentDirectory);
          changed = true;
        }
        if (changed) {
          writeStaticJson('custom_students', cMap);
          writeStaticJson('admin_dir', dMap);
        }
      }
    } catch {}
  }

  if (!(await isApiBackendOnline())) {
    await syncStaticStoreFromDataJson();
  }

  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});

  let dirData: Record<string, unknown> | null = dirMap[authHash] || null;
  let customData: Record<string, unknown> | null = customMap[authHash] || null;
  let prefsData: Record<string, unknown> | null = prefsMap[cloudKey] || null;

  if (await isApiBackendOnline()) {
    if (hasAdminWriteSecret()) {
      try {
        const resp = await fetch(`/api/admin/students/lookup/${encodeURIComponent(authHash)}/${encodeURIComponent(cloudKey)}`, {
          headers: { 'X-Admin-Secret': activeAdminWriteSecret },
          cache: 'no-store',
        });
        if (resp.ok) {
          const json = (await resp.json()) as {
            directory?: Record<string, unknown> | null;
            custom?: Record<string, unknown> | null;
            prefs?: Record<string, unknown> | null;
          };
          dirData = json.directory ?? null;
          customData = json.custom ?? null;
          prefsData = json.prefs ?? null;
        }
      } catch {
        // Fallback to local state
      }
    } else {
      try {
        const [statusResp, prefsResp] = await Promise.all([
          fetch(`/api/student/login-status/${encodeURIComponent(authHash)}`, { cache: 'no-store' }),
          fetch(`/api/student/prefs/${encodeURIComponent(cloudKey)}`, { cache: 'no-store' }),
        ]);
        if (statusResp.ok) {
          const sJson = (await statusResp.json()) as {
            custom?: Record<string, unknown> | null;
            directory?: Record<string, unknown> | null;
          };
          customData = sJson.custom ?? null;
          dirData = sJson.directory ?? null;
        }
        if (prefsResp.ok) {
          const pJson = (await prefsResp.json()) as { prefs?: Record<string, unknown> | null };
          prefsData = pJson.prefs ?? null;
        }
      } catch {
        // Fallback
      }
    }
  }

  if (dirData && (dirData.deleted === 1 || dirData.deleted === true)) return null;
  if (customData && (customData.deleted === 1 || customData.deleted === true)) return null;

  if (!allowMatch && !dirData && !customData && !prefsData) {
    return null;
  }

  const rawEncName = (customData?.enc_name ?? customData?.encName) as string | undefined;
  const decryptedCustom = typeof rawEncName === 'string' ? decryptStudentName(sid, rawEncName) : '';
  const fullName = (
    readAdminDirFullName(authHash, dirData) ||
    decryptedCustom ||
    allowMatch?.name ||
    `ÖĞRENCİ •••${last4}`
  ).trim().toLocaleUpperCase('tr-TR');

  const baseGroup = normalizeAssignedGroup(
    (customData?.group_name as string) || (customData?.group as string) || (dirData?.group_name as string) || (dirData?.group as string) || allowMatch?.group || 'I',
  );
  const baseProg: 'tr' | 'en' =
    customData?.prog === 'en' || dirData?.prog === 'en'
      ? 'en'
      : customData?.prog === 'tr' || dirData?.prog === 'tr'
        ? 'tr'
        : allowMatch?.prog || 'tr';

  const prefMbu = prefsData?.my_mbu_group ?? prefsData?.myMbuGroup;
  const prefLab = prefsData?.my_lab_group ?? prefsData?.myLabGroup;
  const prefMode = prefsData?.other_group_mode ?? prefsData?.otherGroupMode;
  const customLab = customData?.lab_group ?? customData?.labGroup;

  const defaultLab: LabGroupValue = baseProg === 'en' ? '' : getDefaultLabGroupForHash(authHash);
  const resolvedLab: LabGroupValue = baseProg === 'en'
    ? ''
    : (prefsData && normalizeLabGroupPref(prefLab)
        ? upgradeLegacyLabGroupForHash(authHash, prefLab)
        : normalizeLabGroupPref(customLab)
          ? upgradeLegacyLabGroupForHash(authHash, customLab)
          : defaultLab);

  return {
    authHash,
    cloudKey,
    studentId: sid,
    last4,
    fullName,
    group: baseGroup,
    prog: baseProg,
    myMbuGroup: prefsData ? normalizeMbuGroupPref(prefMbu) : baseGroup,
    myLabGroup: resolvedLab,
    otherGroupMode: prefsData ? normalizeOtherGroupModePref(prefMode) : 'dim',
    lang: prefsData ? (normalizeLangPref(prefsData.lang) || baseProg) : baseProg,
    source: allowMatch ? 'allowlist' : 'custom',
    active: customData ? (customData.active !== 0 && customData.active !== false) : dirData ? (dirData.active !== 0 && dirData.active !== false) : true,
    updatedAtMs: Math.max(Number(prefsData?.updated_at) || 0, Number(dirData?.updated_at) || 0, Number(customData?.updated_at) || 0),
  };
}

export async function loadAllAdminStudents(adminSecret?: string): Promise<AdminStudentListItem[]> {
  const secret = resolveAdminWriteSecret(adminSecret);
  let sec = getStaticSecurityConfig();
  let wrappedRosterKey: string | undefined = sec.wrappedRosterKey;

  const dirByHash = new Map<string, Record<string, unknown>>();
  const customByHash = new Map<string, Record<string, unknown>>();
  const prefsByCloud = new Map<string, Record<string, unknown>>();

  let loadedFromServer = false;
  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch('/api/admin/students', {
        headers: { 'X-Admin-Secret': secret },
        cache: 'no-store',
      });
      const parsed = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        wrappedRosterKey?: string;
        directory?: Record<string, unknown>[];
        custom?: Record<string, unknown>[];
        prefs?: Record<string, unknown>[];
      };
      if (resp.ok && parsed.ok) {
        loadedFromServer = true;
        if (parsed.wrappedRosterKey) wrappedRosterKey = parsed.wrappedRosterKey;
        const dirStatic: Record<string, Record<string, unknown>> = {};
        const customStatic: Record<string, Record<string, unknown>> = {};
        const prefsStatic: Record<string, Record<string, unknown>> = {};

        (parsed.directory || []).forEach((d) => {
          if (typeof d.auth_hash === 'string') {
            dirByHash.set(d.auth_hash, d);
            dirStatic[d.auth_hash] = d;
          }
        });
        (parsed.custom || []).forEach((d) => {
          if (typeof d.auth_hash === 'string') {
            customByHash.set(d.auth_hash, d);
            customStatic[d.auth_hash] = d;
          }
        });
        (parsed.prefs || []).forEach((d) => {
          if (typeof d.cloud_key === 'string') {
            prefsByCloud.set(d.cloud_key, d);
            prefsStatic[d.cloud_key] = d;
          }
        });

        writeStaticJson('admin_dir', dirStatic);
        writeStaticJson('custom_students', customStatic);
        writeStaticJson('student_prefs', prefsStatic);
      }
    } catch {
      // Fallback to local storage cache
    }
  }

  if (!loadedFromServer) {
    if (!isFirebaseQuotaExceeded()) {
      try {
        const fbData = await fetchFirebaseStudentDirectory();
        if (fbData) {
          const cMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
          const dMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
          if (fbData.customStudents) Object.assign(cMap, fbData.customStudents);
          if (fbData.studentDirectory) Object.assign(dMap, fbData.studentDirectory);
          writeStaticJson('custom_students', cMap);
          writeStaticJson('admin_dir', dMap);
        }
      } catch {}
    }
    await syncStaticStoreFromDataJson();
    sec = getStaticSecurityConfig();
    wrappedRosterKey = sec.wrappedRosterKey;
    const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
    const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
    const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
    Object.values(dirMap).forEach((d) => {
      if (d && typeof d.auth_hash === 'string') dirByHash.set(d.auth_hash, d);
    });
    Object.values(customMap).forEach((d) => {
      if (d && typeof d.auth_hash === 'string') customByHash.set(d.auth_hash, d);
    });
    Object.values(prefsMap).forEach((d) => {
      if (d && typeof d.cloud_key === 'string') prefsByCloud.set(d.cloud_key, d);
    });
  }

  const unlockedRoster = await resolveUnlockedRosterData(secret, wrappedRosterKey).catch(() => null);

  const rosterByCloud = new Map<string, DecryptedRosterEntry>();
  if (unlockedRoster) {
    unlockedRoster.entries.forEach((entry) => {
      rosterByCloud.set(entry.cloudKey, entry);
    });
  }

  const seenHashes = new Set<string>();
  const seenCloudKeys = new Set<string>();
  const results: AdminStudentListItem[] = [];

  if (unlockedRoster) {
    for (const entry of unlockedRoster.entries) {
      const { authHash, cloudKey } = entry;
      seenHashes.add(authHash);
      seenCloudKeys.add(cloudKey);

      const dir = dirByHash.get(authHash);
      const custom = customByHash.get(authHash);
      const prefs = prefsByCloud.get(cloudKey);

      if (dir?.deleted === 1 || custom?.deleted === 1) continue;

      const baseGroup = normalizeAssignedGroup(
        (custom && custom.deleted !== 1 ? custom.group_name : undefined) ??
          (dir && dir.deleted !== 1 ? dir.group_name : undefined) ??
          entry.group,
      );
      const baseProg: 'tr' | 'en' =
        custom && custom.deleted !== 1 && (custom.prog === 'en' || custom.prog === 'tr')
          ? custom.prog
          : dir && dir.deleted !== 1 && (dir.prog === 'en' || dir.prog === 'tr')
            ? dir.prog
            : entry.prog;

      const effectiveLang: 'tr' | 'en' =
        prefs && (prefs.lang === 'en' || prefs.lang === 'tr') ? prefs.lang : baseProg;

      const resolvedName = (
        (dir && dir.deleted !== 1 ? readAdminDirFullName(authHash, dir) : '') ||
        (custom && custom.deleted !== 1 && typeof custom.enc_name === 'string'
          ? decryptStudentName(entry.sid, custom.enc_name)
          : '') ||
        entry.fullName
      ).trim().toLocaleUpperCase('tr-TR');

      results.push({
        authHash,
        cloudKey,
        studentId: entry.sid,
        last4: entry.sid.slice(-4),
        fullName: resolvedName,
        group: baseGroup,
        prog: baseProg,
        myMbuGroup: prefs ? normalizeMbuGroupPref(prefs.my_mbu_group) || baseGroup : baseGroup,
        myLabGroup: effectiveLang === 'en'
          ? ''
          : (prefs && normalizeLabGroupPref(prefs.my_lab_group)
              ? upgradeLegacyLabGroupForHash(authHash, prefs.my_lab_group)
              : normalizeLabGroupPref(
                    (custom && custom.deleted !== 1 ? custom.lab_group : undefined) ??
                      (dir && dir.deleted !== 1 ? dir.lab_group : undefined),
                  )
                ? upgradeLegacyLabGroupForHash(
                    authHash,
                    (custom && custom.deleted !== 1 ? custom.lab_group : undefined) ??
                      (dir && dir.deleted !== 1 ? dir.lab_group : undefined),
                  )
                : getDefaultLabGroupForHash(authHash)),
        otherGroupMode: prefs ? normalizeOtherGroupModePref(prefs.other_group_mode) : 'dim',
        lang: effectiveLang,
        source: 'allowlist',
        active:
          (custom && (custom.active === 0 || custom.active === false)) ||
          (dir && (dir.active === 0 || dir.active === false))
            ? false
            : true,
        updatedAtMs: Math.max(Number(prefs?.updated_at) || 0, Number(dir?.updated_at) || 0, Number(custom?.updated_at) || 0),
      });
    }
  }

  const allCloudHashes = new Set<string>([
    ...Object.keys(STUDENT_AUTH_MAP),
    ...dirByHash.keys(),
    ...customByHash.keys(),
  ]);
  for (const authHash of allCloudHashes) {
    if (seenHashes.has(authHash)) continue;
    seenHashes.add(authHash);

    const dir = dirByHash.get(authHash);
    const custom = customByHash.get(authHash);
    const cloudKey =
      (typeof dir?.cloud_key === 'string' && dir.cloud_key) ||
      (typeof custom?.cloud_key === 'string' && custom.cloud_key) ||
      '';
    if (cloudKey) seenCloudKeys.add(cloudKey);

    if (dir?.deleted === 1 || custom?.deleted === 1) continue;

    const allowMeta = verifyStudentHash(authHash);
    const prefs = cloudKey ? prefsByCloud.get(cloudKey) : undefined;

    let decryptedSid = '';
    if (unlockedRoster) {
      const rawEncSid =
        (typeof dir?.enc_sid === 'string' && dir.enc_sid) ||
        (typeof custom?.enc_sid === 'string' && custom.enc_sid) ||
        '';
      if (rawEncSid) {
        decryptedSid = await decryptAdminSid(unlockedRoster.aesKey, rawEncSid);
      }
    }

    const last4 =
      (decryptedSid ? decryptedSid.slice(-4) : '') ||
      (typeof dir?.last4 === 'string' && dir.last4) ||
      (typeof custom?.last4 === 'string' && custom.last4) ||
      (typeof prefs?.last4 === 'string' && prefs.last4) ||
      '••••';

    const baseGroup = normalizeMbuGroupPref(custom?.group_name ?? dir?.group_name ?? allowMeta?.group ?? '');
    const baseProg: 'tr' | 'en' =
      custom?.prog === 'en' || dir?.prog === 'en'
        ? 'en'
        : custom?.prog === 'tr' || dir?.prog === 'tr'
          ? 'tr'
          : allowMeta?.prog || 'tr';
    const effectiveLang: 'tr' | 'en' =
      prefs && (prefs.lang === 'en' || prefs.lang === 'tr') ? prefs.lang : baseProg;

    const resolvedName = (
      readAdminDirFullName(authHash, dir) ||
      (decryptedSid && typeof custom?.enc_name === 'string' ? decryptStudentName(decryptedSid, custom.enc_name) : '') ||
      (allowMeta ? `DÖNEM I •••${last4}` : `ÖZEL ÖĞRENCİ •••${last4}`)
    ).trim().toLocaleUpperCase('tr-TR');

    results.push({
      authHash,
      cloudKey,
      studentId: decryptedSid || undefined,
      last4,
      fullName: resolvedName,
      group: baseGroup,
      prog: baseProg,
      myMbuGroup: prefs ? normalizeMbuGroupPref(prefs.my_mbu_group) : baseGroup,
      myLabGroup: effectiveLang === 'en'
        ? ''
        : (prefs && normalizeLabGroupPref(prefs.my_lab_group)
            ? upgradeLegacyLabGroupForHash(authHash, prefs.my_lab_group)
            : normalizeLabGroupPref(custom?.lab_group ?? dir?.lab_group)
              ? upgradeLegacyLabGroupForHash(authHash, custom?.lab_group ?? dir?.lab_group)
              : getDefaultLabGroupForHash(authHash)),
      otherGroupMode: prefs ? normalizeOtherGroupModePref(prefs.other_group_mode) : 'dim',
      lang: effectiveLang,
      source: allowMeta ? 'allowlist' : 'custom',
      active:
        (custom && (custom.active === 0 || custom.active === false)) ||
        (dir && (dir.active === 0 || dir.active === false))
          ? false
          : true,
      updatedAtMs: Math.max(Number(prefs?.updated_at) || 0, Number(dir?.updated_at) || 0, Number(custom?.updated_at) || 0),
    });
  }

  prefsByCloud.forEach((prefs, cloudKey) => {
    if (seenCloudKeys.has(cloudKey)) return;
    if (rosterByCloud.has(cloudKey)) return;
    const authHash = typeof prefs.auth_hash === 'string' ? prefs.auth_hash : '';
    const allowMeta = authHash ? verifyStudentHash(authHash) : null;
    const last4 = typeof prefs.last4 === 'string' && prefs.last4 ? prefs.last4 : cloudKey.slice(-4);
    const baseGroup = normalizeMbuGroupPref(allowMeta?.group || prefs.my_mbu_group || '');
    const baseProg: 'tr' | 'en' = allowMeta?.prog || (prefs.lang === 'en' ? 'en' : 'tr');

    results.push({
      authHash,
      cloudKey,
      last4,
      fullName: allowMeta ? `Dönem I Öğrencisi (Grup ${allowMeta.group})` : `Kayıtlı Öğrenci (${cloudKey.slice(0, 6)})`,
      group: baseGroup,
      prog: baseProg,
      myMbuGroup: normalizeMbuGroupPref(prefs.my_mbu_group),
      myLabGroup: baseProg === 'en'
        ? ''
        : (normalizeLabGroupPref(prefs.my_lab_group)
            ? upgradeLegacyLabGroupForHash(authHash, prefs.my_lab_group)
            : (authHash ? getDefaultLabGroupForHash(authHash) : '')),
      otherGroupMode: normalizeOtherGroupModePref(prefs.other_group_mode),
      lang: normalizeLangPref(prefs.lang) || baseProg,
      source: allowMeta ? 'allowlist' : 'custom',
      active: true,
      updatedAtMs: Number(prefs.updated_at) || 0,
    });
  });

  return results.sort((a, b) => {
    if (a.source !== b.source) return a.source === 'custom' ? -1 : 1;
    return a.fullName.localeCompare(b.fullName, 'tr');
  });
}

export async function adminSaveStudentSettings(
  input: {
    cloudKey: string;
    authHash?: string;
    studentId?: string;
    last4?: string;
    fullName?: string;
    myMbuGroup: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
    myLabGroup: LabGroupValue;
    otherGroupMode: 'dim' | 'hide';
    lang: 'tr' | 'en';
    source?: 'allowlist' | 'custom';
    active?: boolean;
  },
  adminSecret?: string,
): Promise<void> {
  if (!isValidCloudDocId(input.cloudKey)) {
    throw new Error('Invalid cloud document key.');
  }

  const mbu = normalizeMbuGroupPref(input.myMbuGroup);
  const lang: 'tr' | 'en' = input.lang === 'en' ? 'en' : 'tr';
  const lab = normalizeLabGroupPref(input.myLabGroup);
  const mode = normalizeOtherGroupModePref(input.otherGroupMode);
  const authHash = input.authHash && isValidAuthHash(input.authHash) ? input.authHash : '';
  const cleanSid = typeof input.studentId === 'string' && /^01\d{9}$/.test(input.studentId.trim()) ? input.studentId.trim() : '';
  const cleanLast4 =
    cleanSid
      ? cleanSid.slice(-4)
      : typeof input.last4 === 'string' && /^[0-9]{4}$/.test(input.last4.trim())
        ? input.last4.trim()
        : '';

  if (!authHash) {
    await saveCloudStudentPrefs('', input.cloudKey, {
      myMbuGroup: mbu,
      myLabGroup: lab,
      otherGroupMode: mode,
      lang,
      last4: cleanLast4,
    });
    bumpAppVersion();
    return;
  }

  const secret = resolveAdminWriteSecret(adminSecret);
  if (isAdminStudentHash(authHash) && input.active === false) {
    throw new Error('CANNOT_DEACTIVATE_ADMIN');
  }

  const unlockedRoster = await resolveUnlockedRosterData(secret).catch(() => null);
  const rosterEntry = unlockedRoster?.entries.find((e) => e.authHash === authHash);
  const effectiveSid = cleanSid || rosterEntry?.sid || '';
  const effectiveLast4 = (effectiveSid ? effectiveSid.slice(-4) : '') || cleanLast4 || '0000';
  const assignedGroup = mbu ? normalizeAssignedGroup(mbu) : normalizeAssignedGroup(rosterEntry?.group || 'I');
  const isActive = isAdminStudentHash(authHash) ? true : input.active !== false;

  let encSid = '';
  if (effectiveSid && unlockedRoster) {
    encSid = await encryptAdminSid(unlockedRoster.aesKey, effectiveSid).catch(() => '');
  }

  const resolvedName = String(input.fullName || rosterEntry?.fullName || '').trim().toLocaleUpperCase('tr-TR').slice(0, 120);
  const encName = effectiveSid && resolvedName ? encryptStudentName(effectiveSid, resolvedName) : '';
  const encFullName = resolvedName ? encryptDirectoryName(authHash, resolvedName) : '';

  const sourceVal: 'allowlist' | 'custom' =
    input.source === 'custom' || !verifyStudentHash(authHash) ? 'custom' : 'allowlist';

  const now = Date.now();
  const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});
  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});

  const prevPref = prefsMap[input.cloudKey] || {};
  prefsMap[input.cloudKey] = {
    cloud_key: input.cloudKey,
    auth_hash: authHash || prevPref.auth_hash || '',
    last4: effectiveLast4 || prevPref.last4 || '',
    my_mbu_group: mbu,
    my_lab_group: lab,
    other_group_mode: mode,
    lang,
    updated_at: now,
  };

  if (authHash) {
    const prevCustom = customMap[authHash] || {};
    customMap[authHash] = {
      auth_hash: authHash,
      cloud_key: input.cloudKey,
      last4: effectiveLast4 !== '0000' ? effectiveLast4 : (prevCustom.last4 || '0000'),
      group_name: assignedGroup,
      lab_group: lab,
      prog: lang,
      enc_name: encName || prevCustom.enc_name || '',
      enc_sid: encSid || prevCustom.enc_sid || '',
      active: isActive ? 1 : 0,
      deleted: 0,
      created_at: prevCustom.created_at || now,
      updated_at: now,
    };

    const prevDir = dirMap[authHash] || {};
    dirMap[authHash] = {
      auth_hash: authHash,
      cloud_key: input.cloudKey,
      last4: effectiveLast4 !== '0000' ? effectiveLast4 : (prevDir.last4 || '0000'),
      enc_full_name: encFullName || prevDir.enc_full_name || '',
      enc_sid: encSid || prevDir.enc_sid || '',
      group_name: assignedGroup,
      lab_group: lab,
      prog: lang,
      source: sourceVal,
      active: isActive ? 1 : 0,
      deleted: 0,
      created_at: prevDir.created_at || now,
      updated_at: now,
    };
  }

  writeStaticJson('student_prefs', prefsMap);
  writeStaticJson('custom_students', customMap);
  writeStaticJson('admin_dir', dirMap);
  void saveFirebaseStudentDirectory(customMap, dirMap);
  void saveFirebaseStudentPrefs(input.cloudKey, {
    cloudKey: input.cloudKey,
    authHash,
    last4: effectiveLast4,
    myMbuGroup: mbu,
    myLabGroup: lab,
    otherGroupMode: mode,
    lang,
    updatedAtMs: now,
  });

  if (await isApiBackendOnline()) {
    const resp = await fetch('/api/admin/students/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': secret,
      },
      body: JSON.stringify({
        cloudKey: input.cloudKey,
        authHash,
        last4: effectiveLast4,
        myMbuGroup: mbu,
        myLabGroup: lab,
        otherGroupMode: mode,
        lang,
        assignedGroup,
        active: isActive,
        encName,
        encFullName,
        encSid,
        source: sourceVal,
      }),
    });
    if (!resp.ok) {
      throw new Error('STUDENT_SETTINGS_SAVE_FAILED');
    }
  }

  if (authHash) {
    emitLocalTopic('student_status', { authHash, active: isActive, deleted: false });
  }
  bumpAppVersion();
}

// ==================== DATA.JSON EXPORT & GITHUB PAGES SYNC ====================
export async function isStaticDeployment(): Promise<boolean> {
  return !(await isApiBackendOnline());
}

export async function exportSiteDataJsonObject(githubSourceOverride?: GithubSourceMeta): Promise<SiteDataJson> {
  const ghSource = githubSourceOverride || getSavedGithubSource();
  if (await isApiBackendOnline()) {
    try {
      const resp = await fetch('/api/data-json', { cache: 'no-store' });
      if (resp.ok) {
        const json = (await resp.json().catch(() => null)) as SiteDataJson | null;
        if (json && typeof json === 'object') {
          if (ghSource && ghSource.owner && ghSource.repo) {
            json.githubSource = {
              owner: ghSource.owner,
              repo: ghSource.repo,
              branch: ghSource.branch || 'main',
              path: ghSource.path || 'public/data.json',
            };
          }
          return json;
        }
      }
    } catch {
      // Fallback to local store snapshot
    }
  }

  const access = readStaticJson<SiteAccessSettings>('access', {
    requireStudentLogin: false,
    requireLoginForPdf: true,
    updatedAtMs: 0,
  });
  const savedSecurity = readStaticJson<Partial<StaticAdminSecurityConfig> | null>('security', null);
  const annMap = readStaticJson<Record<string, Record<string, unknown>>>('announcements', {});
  const cancelMap = readStaticJson<Record<string, Record<string, unknown>>>('cancelled_lessons', {});
  const matMap = readStaticJson<Record<string, Record<string, unknown>>>('materials', {});
  const customMap = readStaticJson<Record<string, Record<string, unknown>>>('custom_students', {});
  const dirMap = readStaticJson<Record<string, Record<string, unknown>>>('admin_dir', {});
  const prefsMap = readStaticJson<Record<string, Record<string, unknown>>>('student_prefs', {});

  const announcements = Object.values(annMap)
    .filter((a) => a && a.deleted !== true)
    .map(mapServerAnnouncement)
    .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));

  const cancelledLessons = sortCancelledLessons(
    Object.values(cancelMap)
      .map(mapServerCancelledLesson)
      .filter((x): x is CancelledLesson => Boolean(x)),
  );

  const materials = Object.values(matMap)
    .filter((m) => m && m.deleted !== true && m.deleted !== 1)
    .map((raw) => {
      const mapped = mapServerMaterial(raw);
      if (mapped.pdfData && mapped.pdfData.length > 500_000) {
        const { pdfData: _omit, ...rest } = mapped;
        return rest;
      }
      return mapped;
    })
    .sort((a, b) => (a.createdAtMs || a.updatedAtMs) - (b.createdAtMs || b.updatedAtMs));

  const out: SiteDataJson = {
    version: getAppVersion(),
    updatedAtMs: Date.now(),
    ...(ghSource && ghSource.owner && ghSource.repo
      ? {
          githubSource: {
            owner: ghSource.owner,
            repo: ghSource.repo,
            branch: ghSource.branch || 'main',
            path: ghSource.path || 'public/data.json',
          },
        }
      : {}),
    access: {
      requireStudentLogin: access.requireStudentLogin === true,
      updatedAtMs: Number(access.updatedAtMs) || 0,
    },
    ...(savedSecurity && ADMIN_SECRET_RE.test(String(savedSecurity.passwordHash || ''))
      ? {
          security: {
            passwordHash: savedSecurity.passwordHash,
            proofDigestB64: savedSecurity.proofDigestB64,
            wrappedRosterKey: savedSecurity.wrappedRosterKey,
            updatedAtMs: Number(savedSecurity.updatedAtMs) || 0,
          },
        }
      : {}),
    announcements: announcements as unknown as Array<Record<string, unknown>>,
    cancelledLessons: cancelledLessons as unknown as Array<Record<string, unknown>>,
    materials: materials as unknown as Array<Record<string, unknown>>,
    customStudents: customMap,
    studentDirectory: dirMap,
    studentPrefs: prefsMap,
  };
  return out;
}

export async function buildExportDataJson(githubSourceOverride?: GithubSourceMeta): Promise<string> {
  const obj = await exportSiteDataJsonObject(githubSourceOverride);
  return `${JSON.stringify(obj, null, 2)}\n`;
}

export async function syncStaticCacheWithRemoteDataJson(): Promise<boolean> {
  try {
    localStorage.removeItem(STATIC_STORE_PREFIX + 'remote_sigs');
  } catch {
    // Ignore storage error
  }
  const ok = await syncStaticStoreFromDataJson(true);
  if (ok) {
    emitLocalTopic('access', readStaticJson('access', { requireStudentLogin: false, updatedAtMs: 0 }));
    emitLocalTopic('announcements', { source: 'data.json' });
    emitLocalTopic('materials', { source: 'data.json' });
    emitLocalTopic('student_status', { source: 'data.json' });
  }
  return ok;
}

const githubFileShaCache = new Map<string, string>();

export async function publishDataJsonToGitHub(config: {
  owner: string;
  repo: string;
  branch?: string;
  path?: string;
  token: string;
}): Promise<{ ok: boolean; commitUrl?: string; htmlUrl?: string }> {
  const cleanRepoInput = String(config.repo || '').trim();
  const isGist = cleanRepoInput.includes('gist.github.com') || /^[a-f0-9]{32}$/i.test(cleanRepoInput) || cleanRepoInput.startsWith('gist:');
  const cleanToken = String(config.token || '').trim();

  if (!cleanToken) {
    throw new Error('GITHUB_CONFIG_INCOMPLETE');
  }

  const jsonContent = await buildExportDataJson();

  if (isGist) {
    const cleanRepoClean = cleanRepoInput.replace(/\/+$/, '');
    const gistId = cleanRepoClean.replace(/^gist:/i, '').split('/').pop() || '';
    if (!gistId) throw new Error('GIST_ID_INVALID');

    const ghMeta: GithubSourceMeta = {
      owner: '',
      repo: cleanRepoInput,
      branch: 'main',
      path: 'data.json',
      gistId,
    };
    writeStaticJson('gh_source', ghMeta);

    const apiUrl = `https://api.github.com/gists/${encodeURIComponent(gistId)}`;
    const putResp = await fetch(apiUrl, {
      method: 'PATCH',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cleanToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: 'İnönü Tıp Schedule data.json',
        files: {
          'data.json': {
            content: jsonContent,
          },
        },
      }),
    });

    if (putResp.status === 401 || putResp.status === 403) {
      const errText = await putResp.text().catch(() => '');
      console.warn('Gist auth failed (401/403):', errText);
      throw new Error('GITHUB_AUTH_FAILED');
    }
    if (putResp.status === 404) {
      throw new Error('GIST_NOT_FOUND');
    }
    if (!putResp.ok) {
      const errText = await putResp.text().catch(() => '');
      console.warn('Gist push failed status:', putResp.status, errText);
      throw new Error(`GIST_PUSH_FAILED_${putResp.status}`);
    }

    const result = (await putResp.json().catch(() => ({}))) as { html_url?: string };
    void syncStaticCacheWithRemoteDataJson();
    return {
      ok: true,
      htmlUrl: result.html_url,
    };
  }

  const cleanOwner = String(config.owner || '').trim();
  const cleanRepo = cleanRepoInput;
  const cleanBranch = String(config.branch || 'main').trim() || 'main';
  const cleanPath = String(config.path || 'public/data.json').trim().replace(/^\/+/, '') || 'public/data.json';

  if (!cleanOwner || !cleanRepo) {
    throw new Error('GITHUB_CONFIG_INCOMPLETE');
  }

  const ghMeta: GithubSourceMeta = {
    owner: cleanOwner,
    repo: cleanRepo,
    branch: cleanBranch,
    path: cleanPath,
  };
  writeStaticJson('gh_source', ghMeta);

  const encodedPath = cleanPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}/contents/${encodedPath}`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${cleanToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const utf8Bytes = new TextEncoder().encode(jsonContent);
  const contentB64 = bytesToB64(utf8Bytes);
  const shaCacheKey = `${cleanOwner}/${cleanRepo}@${cleanBranch}:${cleanPath}`;

  const fetchLatestSha = async (): Promise<string> => {
    const getResp = await fetch(`${apiUrl}?ref=${encodeURIComponent(cleanBranch)}&t=${Date.now()}`, {
      headers,
      cache: 'no-store',
    });
    if (getResp.status === 401 || getResp.status === 403) {
      throw new Error('GITHUB_AUTH_FAILED');
    }
    if (getResp.ok) {
      const fileInfo = (await getResp.json().catch(() => ({}))) as { sha?: string };
      const sha = typeof fileInfo.sha === 'string' ? fileInfo.sha : '';
      if (sha) githubFileShaCache.set(shaCacheKey, sha);
      return sha;
    }
    if (getResp.status !== 404) {
      throw new Error(`GITHUB_READ_FAILED_${getResp.status}`);
    }
    githubFileShaCache.delete(shaCacheKey);
    return '';
  };

  let attempt = 0;
  let putResp: Response | null = null;
  while (attempt < 2) {
    attempt += 1;
    const cachedSha = attempt === 1 ? githubFileShaCache.get(shaCacheKey) || '' : '';
    const existingSha = cachedSha || (await fetchLatestSha());
    const putBody: Record<string, string> = {
      message: 'chore: update data.json from Admin Panel',
      content: contentB64,
      branch: cleanBranch,
    };
    if (existingSha) putBody.sha = existingSha;

    putResp = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(putBody),
    });

    if (putResp.status !== 409 && putResp.status !== 422) break;
    githubFileShaCache.delete(shaCacheKey);
  }

  if (!putResp) {
    throw new Error('GITHUB_PUSH_FAILED');
  }
  if (putResp.status === 401 || putResp.status === 403) {
    throw new Error('GITHUB_AUTH_FAILED');
  }
  if (putResp.status === 404) {
    throw new Error('GITHUB_REPO_OR_BRANCH_NOT_FOUND');
  }
  if (putResp.status === 409) {
    throw new Error('GITHUB_CONFLICT');
  }
  if (!putResp.ok) {
    throw new Error(`GITHUB_PUSH_FAILED_${putResp.status}`);
  }

  const result = (await putResp.json().catch(() => ({}))) as {
    commit?: { html_url?: string };
    content?: { html_url?: string; sha?: string };
  };
  if (result.content?.sha) {
    githubFileShaCache.set(shaCacheKey, result.content.sha);
  }

  void syncStaticCacheWithRemoteDataJson();
  return {
    ok: true,
    commitUrl: result.commit?.html_url,
    htmlUrl: result.content?.html_url,
  };
}
