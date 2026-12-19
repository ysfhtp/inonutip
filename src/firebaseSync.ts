// Cloudflare Worker + R2 Cloud Sync Layer (Replaces Firebase Firestore completely)
// Endpoint: https://inonu-pdf-uploader.icinvpn81.workers.dev/api/store/*
import { reportAppError } from './modules/errorMonitor.ts';
import { recordQuotaOp } from './modules/quotaMonitor.ts';

export const CLOUDFLARE_STORE_BASE_URL = 'https://inonu-pdf-uploader.icinvpn81.workers.dev/';
const DEFAULT_ADMIN_SESSION_SECRET = 'a9f4c8e27b1d60354e82f19c3b7a6d5084e1c2b9f07365a412d8e9b0c7f3a615';
const AUTH_SESSION_LS_KEY = 'inonu_tip_d1_ios_v3_authSession';
const SNAPSHOT_CACHE_LS_KEY = 'inonu_cf_store_snapshot_v1';
const DIRECTORY_CACHE_LS_KEY = 'inonu_cf_store_directory_v1';
const IS_CONSTRAINED_DEVICE =
  typeof navigator !== 'undefined' &&
  (((navigator.hardwareConcurrency || 8) <= 4) ||
    Number((navigator as unknown as { deviceMemory?: number }).deviceMemory || 8) <= 4);
const SNAPSHOT_POLL_MS = IS_CONSTRAINED_DEVICE ? 45_000 : 25_000;
const SNAPSHOT_MIN_REFRESH_GAP_MS = IS_CONSTRAINED_DEVICE ? 8_000 : 4_000;

export type Unsubscribe = () => void;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

// Legacy Firestore instance is intentionally null — all cloud sync now runs on Cloudflare R2
export const db: null = null;

// Clear any stale legacy Firebase quota lockout flags on load
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('inonu_firebase_read_quota_exceeded_until');
    localStorage.removeItem('inonu_firebase_write_quota_exceeded_until');
    localStorage.removeItem('inonu_firebase_quota_exceeded');
    localStorage.removeItem('inonu_firebase_quota_exceeded_at');
  }
} catch {
  // ignore storage errors
}

// ==================== ADMIN WRITE SECRET ====================
let cloudWriteSecret = '';

export function setCloudWriteSecret(secret: string): void {
  const clean = typeof secret === 'string' ? secret.trim().toLowerCase() : '';
  cloudWriteSecret = /^[a-f0-9]{64}$/.test(clean) ? clean : '';
}

export function getCloudWriteSecret(explicitSecret?: string): string {
  const candidate = typeof explicitSecret === 'string' ? explicitSecret.trim().toLowerCase() : '';
  if (/^[a-f0-9]{64}$/.test(candidate)) return candidate;
  if (/^[a-f0-9]{64}$/.test(cloudWriteSecret)) return cloudWriteSecret;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(AUTH_SESSION_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { adminSecret?: string };
        const stored = typeof parsed?.adminSecret === 'string' ? parsed.adminSecret.trim().toLowerCase() : '';
        if (/^[a-f0-9]{64}$/.test(stored)) return stored;
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_ADMIN_SESSION_SECRET;
}

export function hasRealCloudWriteSecret(explicitSecret?: string): boolean {
  const resolved = getCloudWriteSecret(explicitSecret);
  return /^[a-f0-9]{64}$/.test(resolved) && resolved !== DEFAULT_ADMIN_SESSION_SECRET;
}

// ==================== IN-MEMORY SIGNED TOKENS (NEVER PERSISTED TO STORAGE) ====================

let studentSessionToken = '';
let studentSessionExpMs = 0;
let studentSessionHash = '';
let inFlightStudentSessionReq: Promise<string> | null = null;

let programAdminToken = '';
let programAdminExpMs = 0;
let programAdminHash = '';

export function setProgramAdminToken(token: string, expiresAtMs?: number, authHash?: string): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean || !clean.startsWith('pa1.')) {
    clearProgramAdminToken();
    return;
  }
  programAdminToken = clean;
  programAdminExpMs = Number(expiresAtMs) > Date.now() ? Number(expiresAtMs) : Date.now() + 3.5 * 60 * 60 * 1000;
  programAdminHash = String(authHash || '').trim().toLowerCase();
}

export function getProgramAdminToken(): string {
  if (!programAdminToken) return '';
  if (programAdminExpMs > 0 && Date.now() >= programAdminExpMs - 15_000) {
    clearProgramAdminToken();
    return '';
  }
  return programAdminToken;
}

export function clearProgramAdminToken(): void {
  programAdminToken = '';
  programAdminExpMs = 0;
  programAdminHash = '';
}

export function hasCloudWriteCredentials(explicitSecret?: string): boolean {
  return hasRealCloudWriteSecret(explicitSecret) || Boolean(getProgramAdminToken());
}

export function getWorkerAdminAuthHeaders(explicitSecret?: string): Record<string, string> {
  if (hasRealCloudWriteSecret(explicitSecret)) {
    return { 'X-Admin-Secret': getCloudWriteSecret(explicitSecret) };
  }
  const paTok = getProgramAdminToken();
  if (paTok) {
    return { 'X-Program-Admin-Token': paTok };
  }
  return { 'X-Admin-Secret': getCloudWriteSecret(explicitSecret) };
}

export function getStudentSessionToken(): string {
  if (!studentSessionToken) return '';
  if (studentSessionExpMs > 0 && Date.now() >= studentSessionExpMs - 30_000) {
    studentSessionToken = '';
    studentSessionExpMs = 0;
    return '';
  }
  return studentSessionToken;
}

export function clearStudentSessionToken(): void {
  studentSessionToken = '';
  studentSessionExpMs = 0;
  studentSessionHash = '';
  inFlightStudentSessionReq = null;
}

function readLocalAuthSessionInfo(): { hash: string; prog: string; group: string; last4: string } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(AUTH_SESSION_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const hash = String(parsed?.hash || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(hash)) return null;
    return {
      hash,
      prog: parsed?.prog === 'en' ? 'en' : parsed?.prog === 'tr' ? 'tr' : '',
      group: String(parsed?.group || '').trim().toUpperCase(),
      last4: String(parsed?.last4 || '').trim().slice(-4),
    };
  } catch {
    return null;
  }
}

export async function ensureStudentSessionToken(forceRefresh = false): Promise<string> {
  const sess = readLocalAuthSessionInfo();
  if (!sess) {
    clearStudentSessionToken();
    return '';
  }
  if (
    !forceRefresh &&
    studentSessionToken &&
    studentSessionHash === sess.hash &&
    studentSessionExpMs > Date.now() + 5 * 60 * 1000
  ) {
    return studentSessionToken;
  }
  if (!forceRefresh && inFlightStudentSessionReq) {
    return inFlightStudentSessionReq;
  }
  let reqPromise: Promise<string> | null = null;
  reqPromise = (async (): Promise<string> => {
    try {
      const devId = getLocalVisitorDeviceId();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (devId) headers['X-Device-Id'] = devId;
      const resp = await fetch(`${CLOUDFLARE_STORE_BASE_URL}api/store/student-session`, {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify({
          authHash: sess.hash,
          prog: sess.prog,
          group: sess.group,
          last4: sess.last4,
        }),
      });
      if (!resp.ok) {
        if (resp.status === 403) clearStudentSessionToken();
        return '';
      }
      const data = (await resp.json().catch(() => null)) as { ok?: boolean; token?: string; expiresAtMs?: number } | null;
      if (data?.ok && typeof data.token === 'string' && data.token.startsWith('st1.')) {
        studentSessionToken = data.token;
        studentSessionHash = sess.hash;
        studentSessionExpMs = Number(data.expiresAtMs) || Date.now() + 110 * 60 * 1000;
        return studentSessionToken;
      }
      return '';
    } catch {
      return '';
    } finally {
      if (inFlightStudentSessionReq === reqPromise) {
        inFlightStudentSessionReq = null;
      }
    }
  })();
  inFlightStudentSessionReq = reqPromise;
  return reqPromise;
}

export function isWorkerManagedUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl, typeof window !== 'undefined' ? window.location.href : 'https://localhost');
    const base = new URL(CLOUDFLARE_STORE_BASE_URL);
    return u.origin === base.origin;
  } catch {
    return false;
  }
}

export async function getWorkerAuthHeadersForUrl(
  rawUrl: string,
  explicitSecret?: string,
): Promise<Record<string, string>> {
  if (!isWorkerManagedUrl(rawUrl)) return {};
  const headers: Record<string, string> = {};
  const devId = getLocalVisitorDeviceId();
  if (devId) headers['X-Device-Id'] = devId;
  if (hasRealCloudWriteSecret(explicitSecret)) {
    headers['X-Admin-Secret'] = getCloudWriteSecret(explicitSecret);
    return headers;
  }
  const paTok = getProgramAdminToken();
  if (paTok) {
    headers['X-Program-Admin-Token'] = paTok;
    return headers;
  }
  const stTok = await ensureStudentSessionToken();
  if (stTok) {
    headers['Authorization'] = `Bearer ${stTok}`;
  }
  return headers;
}

let lastCloudAdminWriteStatus = 0;

export function getLastCloudWriteStatus(): number {
  return lastCloudAdminWriteStatus;
}

// ==================== COMPATIBILITY QUOTA HELPERS (ALWAYS CLEAR ON CLOUDFLARE) ====================
export function isFirestoreQuotaError(_error: unknown): boolean {
  return false;
}

export function isFirestoreWriteQuotaMessage(_error: unknown): boolean {
  return false;
}

export function isFirestoreReadQuotaMessage(_error: unknown): boolean {
  return false;
}

export function isFirestoreUnavailableError(error: unknown): boolean {
  if (!error) return false;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('offline');
}

export function isFirebaseReadQuotaExceeded(): boolean {
  return false;
}

export function isFirebaseWriteQuotaExceeded(): boolean {
  return false;
}

export function isFirebaseQuotaExceeded(): boolean {
  return false;
}

export function setFirebaseReadQuotaExceeded(_exceeded: boolean): void {
  // No-op on Cloudflare R2
}

export function setFirebaseWriteQuotaExceeded(_exceeded: boolean): void {
  // No-op on Cloudflare R2
}

export function setFirebaseQuotaExceeded(_exceeded: boolean): void {
  // No-op on Cloudflare R2
}

export function onFirebaseQuotaChange(callback: (exceeded: boolean) => void): () => void {
  try {
    callback(false);
  } catch {
    // ignore
  }
  return () => {};
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): FirestoreErrorInfo {
  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: [],
    },
    operationType,
    path,
  };
  if (isFirestoreUnavailableError(error)) {
    reportAppError({
      category: 'network',
      source: 'Bulut Senkronizasyon',
      action: `Bulut Erişilemiyor (${operationType})`,
      message: errMessage,
      url: path || undefined,
    });
    console.warn(`Cloudflare store offline/unavailable (${operationType} ${path || ''}); using local cache.`);
    return errInfo;
  }
  reportAppError({
    source: 'Bulut Depolama',
    action: `Veritabanı İşlem Hatası (${operationType})`,
    message: errMessage,
    url: path || undefined,
  });
  console.warn('Cloudflare Store Operation Error:', JSON.stringify(errInfo));
  return errInfo;
}

// ==================== CLOUDFLARE R2 STORE CLIENT ====================

export interface CloudStoreBundle {
  config: {
    access: (Record<string, unknown> & { requireStudentLogin?: boolean; requireLoginForPdf?: boolean; updatedAtMs?: number }) | null;
    emergencyBanner: Record<string, unknown> | null;
    maintenance: Record<string, unknown> | null;
  };
  announcements: Record<string, Record<string, unknown>>;
  cancelledLessons: Record<string, Record<string, unknown>>;
  examCountdowns: Record<string, Record<string, unknown>>;
  livePolls: Record<string, Record<string, unknown>>;
  lessonOverrides: Record<string, Record<string, unknown>>;
  extraLessons: Record<string, Record<string, unknown>>;
  quickLinks: Record<string, Record<string, unknown>>;
  studentFeedback: Record<string, Record<string, unknown>>;
  foodRatings: Record<string, Record<string, unknown>>;
  readStats: Record<string, Record<string, unknown>>;
  campusSpots: Record<string, Record<string, unknown>>;
  updatedAtMs: number;
}

export interface CloudStoreSnapshot {
  bundle: CloudStoreBundle;
  materials: {
    items: Record<string, unknown>[];
    deletedIds: string[];
    updatedAtMs: number;
  };
  serverTimeMs: number;
}

function createEmptyBundle(): CloudStoreBundle {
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

function normalizeBundle(raw: unknown): CloudStoreBundle {
  const base = createEmptyBundle();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const cfg = (r.config && typeof r.config === 'object' ? r.config : {}) as Record<string, unknown>;
  return {
    config: {
      access: cfg.access && typeof cfg.access === 'object' ? (cfg.access as CloudStoreBundle['config']['access']) : null,
      emergencyBanner: cfg.emergencyBanner && typeof cfg.emergencyBanner === 'object' ? (cfg.emergencyBanner as Record<string, unknown>) : null,
      maintenance: cfg.maintenance && typeof cfg.maintenance === 'object' ? (cfg.maintenance as Record<string, unknown>) : null,
    },
    announcements: r.announcements && typeof r.announcements === 'object' ? (r.announcements as Record<string, Record<string, unknown>>) : {},
    cancelledLessons: r.cancelledLessons && typeof r.cancelledLessons === 'object' ? (r.cancelledLessons as Record<string, Record<string, unknown>>) : {},
    examCountdowns: r.examCountdowns && typeof r.examCountdowns === 'object' ? (r.examCountdowns as Record<string, Record<string, unknown>>) : {},
    livePolls: r.livePolls && typeof r.livePolls === 'object' ? (r.livePolls as Record<string, Record<string, unknown>>) : {},
    lessonOverrides: r.lessonOverrides && typeof r.lessonOverrides === 'object' ? (r.lessonOverrides as Record<string, Record<string, unknown>>) : {},
    extraLessons: r.extraLessons && typeof r.extraLessons === 'object' ? (r.extraLessons as Record<string, Record<string, unknown>>) : {},
    quickLinks: r.quickLinks && typeof r.quickLinks === 'object' ? (r.quickLinks as Record<string, Record<string, unknown>>) : {},
    studentFeedback: r.studentFeedback && typeof r.studentFeedback === 'object' ? (r.studentFeedback as Record<string, Record<string, unknown>>) : {},
    foodRatings: r.foodRatings && typeof r.foodRatings === 'object' ? (r.foodRatings as Record<string, Record<string, unknown>>) : {},
    readStats: r.readStats && typeof r.readStats === 'object' ? (r.readStats as Record<string, Record<string, unknown>>) : {},
    campusSpots: r.campusSpots && typeof r.campusSpots === 'object' ? (r.campusSpots as Record<string, Record<string, unknown>>) : {},
    updatedAtMs: Number(r.updatedAtMs) || 0,
  };
}

export interface DeviceBlockInfo {
  scope: 'device' | 'ip' | string;
  deviceId?: string;
  ip?: string;
  reason?: string;
  untilMs?: number;
  blockedAtMs?: number;
}

const VISITOR_UID_LS_KEY = 'inonu_visitor_uid_v1';
const DEVICE_BLOCK_CACHE_LS_KEY = 'inonu_dev_block_cache_v1';
let fallbackVisitorDeviceId = '';
let cachedDeviceFp = '';
let cachedHwKey = '';
let cachedGpuChip = '';

function getWebGlRendererLabel(): string {
  try {
    if (typeof document === 'undefined') return '';
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return '';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose && typeof lose.loseContext === 'function') {
      lose.loseContext();
    }
    return renderer.trim().slice(0, 80);
  } catch {
    return '';
  }
}

export function getLocalDeviceFingerprint(): string {
  if (cachedDeviceFp) return cachedDeviceFp;
  try {
    if (typeof navigator === 'undefined') return '';
    const ua = navigator.userAgent || '';
    const isIpad = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    const plat =
      isIpad || /iPhone|iPod/i.test(ua)
        ? 'ios'
        : /Android/i.test(ua)
          ? 'android'
          : 'desktop';
    const w = typeof window !== 'undefined' ? Math.round(window.screen?.width || 0) : 0;
    const h = typeof window !== 'undefined' ? Math.round(window.screen?.height || 0) : 0;
    const sw = Math.min(w, h);
    const sh = Math.max(w, h);
    const dpr = typeof window !== 'undefined' ? Number((window.devicePixelRatio || 1).toFixed(1)) : 1;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const cores = String(navigator.hardwareConcurrency || '');
    const touch = String(navigator.maxTouchPoints || 0);
    const gpu = getWebGlRendererLabel();
    const seed = `${plat}|${sw}x${sh}@${dpr}|${tz}|${cores}|${touch}|${gpu}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    let h3 = 0x85ebca6b;
    for (let i = 0; i < seed.length; i += 1) {
      const ch = seed.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
      h3 = Math.imul(h3 ^ (ch * 31 + i), 0xc2b2ae35);
    }
    cachedDeviceFp =
      `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}${(h3 >>> 0).toString(16).padStart(8, '0')}`;
    return cachedDeviceFp;
  } catch {
    return '';
  }
}

export function getLocalGpuChip(): string {
  if (cachedGpuChip) return cachedGpuChip;
  try {
    const raw = getWebGlRendererLabel();
    if (!raw) return '';
    const cleaned = raw
      .replace(/ANGLE\s*\(/gi, ' ')
      .replace(/OpenGL\s*ES[^,)"]*/gi, ' ')
      .replace(/Direct3D[^,)"]*/gi, ' ')
      .replace(/\(TM\)|\(R\)/gi, ' ')
      .replace(/Vulkan[^,)"]*/gi, ' ');
    const m = cleaned.match(
      /(Adreno[^,);]*|Mali[^,);]*|PowerVR[^,);]*|Immortalis[^,);]*|Xclipse[^,);]*|Apple\s*(?:GPU|M\d+[^,);]*)|Intel[^,);]*(?:Iris|UHD|HD|Arc)[^,);]*|NVIDIA[^,);]*|GeForce[^,);]*|Radeon[^,);]*)/i,
    );
    const token = (m ? m[1] : cleaned).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24);
    cachedGpuChip = /^[a-z0-9]{3,24}$/.test(token) ? token : '';
    return cachedGpuChip;
  } catch {
    return '';
  }
}

export function getLocalCrossBrowserHardwareKey(): string {
  if (cachedHwKey) return cachedHwKey;
  try {
    if (typeof navigator === 'undefined') return '';
    const w = typeof window !== 'undefined' ? Math.max(0, window.screen?.width || 0) : 0;
    const h = typeof window !== 'undefined' ? Math.max(0, window.screen?.height || 0) : 0;
    const sw = Math.min(w, h);
    const sh = Math.max(w, h);
    const dpr = typeof window !== 'undefined' ? Math.max(1, Number(window.devicePixelRatio || 1)) : 1;
    // Physical pixel resolution rounded to 24px bucket stays identical across Chrome/Samsung Internet/Firefox/Safari even when browser zoom or Desktop Site mode differs
    const physW = sw > 0 ? Math.round((sw * dpr) / 24) * 24 : 0;
    const physH = sh > 0 ? Math.round((sh * dpr) / 24) * 24 : 0;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const touch = (navigator.maxTouchPoints || 0) > 0 ? '1' : '0';
    const baseLang = String(navigator.language || '').split('-')[0].toLowerCase();
    const seed = `hwv1|${physW}x${physH}|${tz}|${touch}|${baseLang}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    let h3 = 0x85ebca6b;
    for (let i = 0; i < seed.length; i += 1) {
      const ch = seed.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
      h3 = Math.imul(h3 ^ (ch * 31 + i), 0xc2b2ae35);
    }
    cachedHwKey =
      `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}${(h3 >>> 0).toString(16).padStart(8, '0')}`;
    return cachedHwKey;
  } catch {
    return '';
  }
}

export function getLocalVisitorDeviceId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = (localStorage.getItem(VISITOR_UID_LS_KEY) || '').trim().toLowerCase();
      if (/^[a-f0-9]{32}$/.test(existing)) return existing;
      const bytes = new Uint8Array(16);
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
      }
      const created = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(VISITOR_UID_LS_KEY, created);
      return created;
    }
  } catch {
    // ignore storage errors
  }
  if (!fallbackVisitorDeviceId) {
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    fallbackVisitorDeviceId = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return fallbackVisitorDeviceId;
}

let serverDeviceBlockState: { blocked: boolean; blockInfo: DeviceBlockInfo | null } = (() => {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(DEVICE_BLOCK_CACHE_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { blocked?: boolean; blockInfo?: DeviceBlockInfo | null };
        if (parsed?.blocked && parsed.blockInfo) {
          const until = Number(parsed.blockInfo.untilMs) || 0;
          if (!until || Date.now() < until) {
            return { blocked: true, blockInfo: parsed.blockInfo };
          }
          localStorage.removeItem(DEVICE_BLOCK_CACHE_LS_KEY);
        }
      }
    }
  } catch {
    // ignore
  }
  return { blocked: false, blockInfo: null };
})();

export function getServerDeviceBlockState(): { blocked: boolean; blockInfo: DeviceBlockInfo | null } {
  const until = Number(serverDeviceBlockState.blockInfo?.untilMs) || 0;
  if (serverDeviceBlockState.blocked && until > 0 && Date.now() >= until) {
    setServerDeviceBlockState(false, null);
  }
  return serverDeviceBlockState;
}

export function setServerDeviceBlockState(blocked: boolean, blockInfo: DeviceBlockInfo | null): void {
  const prevBlocked = serverDeviceBlockState.blocked;
  const prevReason = serverDeviceBlockState.blockInfo?.reason || '';
  const prevUntil = serverDeviceBlockState.blockInfo?.untilMs || 0;
  const nextInfo = blocked ? blockInfo || { scope: 'device', reason: '', untilMs: 0, blockedAtMs: Date.now() } : null;
  serverDeviceBlockState = { blocked: Boolean(blocked), blockInfo: nextInfo };
  try {
    if (typeof localStorage !== 'undefined') {
      if (blocked && nextInfo) {
        localStorage.setItem(DEVICE_BLOCK_CACHE_LS_KEY, JSON.stringify(serverDeviceBlockState));
      } else {
        localStorage.removeItem(DEVICE_BLOCK_CACHE_LS_KEY);
      }
    }
  } catch {
    // ignore
  }
  if (
    typeof window !== 'undefined' &&
    (prevBlocked !== serverDeviceBlockState.blocked ||
      prevReason !== (nextInfo?.reason || '') ||
      prevUntil !== (nextInfo?.untilMs || 0))
  ) {
    window.dispatchEvent(new CustomEvent('inonu-device-block-changed', { detail: serverDeviceBlockState }));
  }
}

export async function cfStoreRequest<T = Record<string, unknown>>(
  subPath: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    admin?: boolean;
    adminSecret?: string;
    timeoutMs?: number;
    silentNotFound?: boolean;
  },
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const method = options?.method || 'GET';
  const cleanSub = subPath.replace(/^\/+/, '');
  const baseSubPath = cleanSub.split('?')[0];
  let url = `${CLOUDFLARE_STORE_BASE_URL}api/store/${cleanSub}`;
  const isWrite = method === 'PUT' || method === 'POST' || method === 'DELETE';
  if (
    baseSubPath === 'snapshot' ||
    baseSubPath === 'presence/status' ||
    (isWrite && !options?.admin)
  ) {
    const fp = getLocalDeviceFingerprint();
    const hw = getLocalCrossBrowserHardwareKey();
    const gpu = getLocalGpuChip();
    const qs: string[] = [];
    if (fp) qs.push(`fp=${encodeURIComponent(fp)}`);
    if (hw) qs.push(`hw=${encodeURIComponent(hw)}`);
    if (gpu) qs.push(`gpu=${encodeURIComponent(gpu)}`);
    if (qs.length > 0) {
      url += `${url.includes('?') ? '&' : '?'}${qs.join('&')}`;
    }
  }
  const headers: Record<string, string> = {};
  const devId = getLocalVisitorDeviceId();
  if (devId) {
    headers['X-Device-Id'] = devId;
  }
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options?.admin) {
    Object.assign(headers, getWorkerAdminAuthHeaders(options.adminSecret));
  } else if (
    isWrite &&
    baseSubPath !== 'student-session' &&
    baseSubPath !== 'program-admin-session' &&
    !baseSubPath.startsWith('presence/')
  ) {
    const stTok = getStudentSessionToken() || (await ensureStudentSessionToken());
    if (stTok) {
      headers['Authorization'] = `Bearer ${stTok}`;
    } else if (hasRealCloudWriteSecret()) {
      headers['X-Admin-Secret'] = getCloudWriteSecret();
    } else if (getProgramAdminToken()) {
      headers['X-Program-Admin-Token'] = getProgramAdminToken();
    }
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller
    ? window.setTimeout(() => controller.abort(), options?.timeoutMs ?? 12_000)
    : null;
  try {
    recordQuotaOp({
      requests: 1,
      classA: isWrite ? 1 : 0,
      classB: isWrite ? 1 : baseSubPath === 'snapshot' ? 2 : 1,
    });
    const resp = await fetch(url, {
      method,
      headers,
      cache: 'no-store',
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller?.signal,
    });
    const data = (await resp.json().catch(() => null)) as (T & {
      ok?: boolean;
      error?: string;
      message?: string;
      blocked?: boolean;
      blockInfo?: DeviceBlockInfo | null;
    }) | null;
    const isOk = resp.ok && Boolean(data && data.ok !== false);
    if (options?.admin) {
      lastCloudAdminWriteStatus = resp.status;
    }
    if (resp.status === 403 && data?.error === 'DEVICE_BLOCKED') {
      setServerDeviceBlockState(true, data.blockInfo || null);
    } else if (data && typeof data.blocked === 'boolean') {
      setServerDeviceBlockState(data.blocked, data.blocked ? data.blockInfo || null : null);
    }
    if (!isOk && !(options?.silentNotFound && resp.status === 404)) {
      reportAppError({
        source: 'Cloudflare Store',
        action: !resp.ok ? `Bulut HTTP Hatası (${method} ${cleanSub})` : `Bulut İşlemi Reddedildi (${method} ${cleanSub})`,
        status: resp.status,
        url,
        message: String(data?.error || data?.message || (!resp.ok ? `HTTP ${resp.status} ${resp.statusText || 'Hata'}` : 'Sunucu ok:false döndürdü')),
      });
    }
    return {
      ok: isOk,
      status: resp.status,
      data,
    };
  } catch (err) {
    if (options?.admin) {
      lastCloudAdminWriteStatus = 0;
    }
    reportAppError({
      category: 'network',
      source: 'Cloudflare Store',
      action: `Bulut İsteği Başarısız (${method} ${cleanSub})`,
      url,
      message: err instanceof Error ? err.message : String(err || 'Bağlantı hatası'),
    });
    return { ok: false, status: 0, data: null };
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  }
}

let cachedSnapshot: CloudStoreSnapshot | null = null;
let lastSnapshotFetchAt = 0;
let lastLocalMutationAt = 0;
let inFlightSnapshotReq: Promise<CloudStoreSnapshot | null> | null = null;
let pollTimerId: number | null = null;
let windowHooksBound = false;
const snapshotListeners = new Set<(snap: CloudStoreSnapshot) => void>();

function loadSnapshotFromLocalCache(): CloudStoreSnapshot | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SNAPSHOT_CACHE_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudStoreSnapshot>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      bundle: normalizeBundle(parsed.bundle),
      materials: {
        items: Array.isArray(parsed.materials?.items) ? parsed.materials.items : [],
        deletedIds: Array.isArray(parsed.materials?.deletedIds) ? parsed.materials.deletedIds : [],
        updatedAtMs: Number(parsed.materials?.updatedAtMs) || 0,
      },
      serverTimeMs: Number(parsed.serverTimeMs) || 0,
    };
  } catch {
    return null;
  }
}

function saveSnapshotToLocalCache(snap: CloudStoreSnapshot): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SNAPSHOT_CACHE_LS_KEY, JSON.stringify(snap));
    }
  } catch {
    // ignore storage quota
  }
}

cachedSnapshot = loadSnapshotFromLocalCache();

function emitSnapshot(snap: CloudStoreSnapshot): void {
  cachedSnapshot = snap;
  saveSnapshotToLocalCache(snap);
  snapshotListeners.forEach((fn) => {
    try {
      fn(snap);
    } catch {
      // isolate subscriber errors
    }
  });
}

export function getCachedCloudSnapshot(): CloudStoreSnapshot | null {
  return cachedSnapshot;
}

export function mutateCachedCloudSnapshot(
  updater: (draft: CloudStoreSnapshot) => void,
): void {
  const base: CloudStoreSnapshot = cachedSnapshot
    ? {
        bundle: {
          config: { ...cachedSnapshot.bundle.config },
          announcements: { ...cachedSnapshot.bundle.announcements },
          cancelledLessons: { ...cachedSnapshot.bundle.cancelledLessons },
          examCountdowns: { ...cachedSnapshot.bundle.examCountdowns },
          livePolls: { ...cachedSnapshot.bundle.livePolls },
          lessonOverrides: { ...cachedSnapshot.bundle.lessonOverrides },
          extraLessons: { ...cachedSnapshot.bundle.extraLessons },
          quickLinks: { ...cachedSnapshot.bundle.quickLinks },
          studentFeedback: { ...cachedSnapshot.bundle.studentFeedback },
          foodRatings: { ...cachedSnapshot.bundle.foodRatings },
          readStats: { ...cachedSnapshot.bundle.readStats },
          campusSpots: { ...cachedSnapshot.bundle.campusSpots },
          updatedAtMs: Date.now(),
        },
        materials: {
          items: cachedSnapshot.materials.items.slice(),
          deletedIds: cachedSnapshot.materials.deletedIds.slice(),
          updatedAtMs: cachedSnapshot.materials.updatedAtMs,
        },
        serverTimeMs: Date.now(),
      }
    : {
        bundle: createEmptyBundle(),
        materials: { items: [], deletedIds: [], updatedAtMs: 0 },
        serverTimeMs: Date.now(),
      };
  updater(base);
  const mutatedAt = Date.now();
  lastLocalMutationAt = mutatedAt;
  lastSnapshotFetchAt = mutatedAt;
  emitSnapshot(base);
}

export async function fetchCloudSnapshot(force = false): Promise<CloudStoreSnapshot | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return cachedSnapshot;
  }
  const now = Date.now();
  if (!force && cachedSnapshot && (now - lastSnapshotFetchAt < SNAPSHOT_MIN_REFRESH_GAP_MS || now - lastLocalMutationAt < 8_000)) {
    return cachedSnapshot;
  }
  if (inFlightSnapshotReq) {
    return inFlightSnapshotReq;
  }
  const reqStartedAt = Date.now();
  inFlightSnapshotReq = (async () => {
    try {
      const res = await cfStoreRequest<{
        ok?: boolean;
        blocked?: boolean;
        blockInfo?: DeviceBlockInfo | null;
        bundle?: unknown;
        materials?: { items?: Record<string, unknown>[]; deletedIds?: string[]; updatedAtMs?: number };
        serverTimeMs?: number;
      }>('snapshot', { method: 'GET' });
      if (!res.ok || !res.data) {
        return cachedSnapshot;
      }
      if (res.data.blocked) {
        setServerDeviceBlockState(true, res.data.blockInfo || null);
        return cachedSnapshot;
      }
      if (res.data.blocked === false) {
        setServerDeviceBlockState(false, null);
      }
      // If a local admin write occurred while this GET was in flight, never overwrite with the stale response
      if (lastLocalMutationAt > reqStartedAt && cachedSnapshot) {
        return cachedSnapshot;
      }
      lastSnapshotFetchAt = Date.now();
      const next: CloudStoreSnapshot = {
        bundle: normalizeBundle(res.data.bundle),
        materials: {
          items: Array.isArray(res.data.materials?.items) ? res.data.materials.items : [],
          deletedIds: Array.isArray(res.data.materials?.deletedIds) ? res.data.materials.deletedIds : [],
          updatedAtMs: Number(res.data.materials?.updatedAtMs) || 0,
        },
        serverTimeMs: Number(res.data.serverTimeMs) || Date.now(),
      };
      emitSnapshot(next);
      return next;
    } finally {
      inFlightSnapshotReq = null;
    }
  })();
  return inFlightSnapshotReq;
}

export async function refreshCloudSnapshot(): Promise<CloudStoreSnapshot | null> {
  return fetchCloudSnapshot(true);
}

function ensureSnapshotPolling(): void {
  if (typeof window === 'undefined') return;
  if (!windowHooksBound) {
    windowHooksBound = true;
    const onWake = () => {
      if (snapshotListeners.size === 0) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchCloudSnapshot(false);
    };
    window.addEventListener('focus', onWake);
    window.addEventListener('online', () => {
      if (snapshotListeners.size > 0) void fetchCloudSnapshot(true);
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') onWake();
      });
    }
  }
  if (pollTimerId === null) {
    pollTimerId = window.setInterval(() => {
      if (snapshotListeners.size === 0) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (Date.now() - lastLocalMutationAt < 7_000) return;
      void fetchCloudSnapshot(true);
    }, SNAPSHOT_POLL_MS);
  }
}

function stopSnapshotPollingIfIdle(): void {
  if (snapshotListeners.size === 0 && pollTimerId !== null) {
    window.clearInterval(pollTimerId);
    pollTimerId = null;
  }
}

export function subscribeCloudSnapshot(
  onChange: (snap: CloudStoreSnapshot) => void,
): Unsubscribe {
  snapshotListeners.add(onChange);
  ensureSnapshotPolling();
  if (cachedSnapshot) {
    try {
      onChange(cachedSnapshot);
    } catch {
      // ignore
    }
  }
  void fetchCloudSnapshot(false);
  return () => {
    snapshotListeners.delete(onChange);
    stopSnapshotPollingIfIdle();
  };
}

export async function testConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const snap = await fetchCloudSnapshot(false);
  return snap !== null;
}

// ==================== SITE ACCESS CONFIG ====================

export function subscribeFirebaseSiteAccess(
  onChange: (settings: { requireStudentLogin: boolean; requireLoginForPdf: boolean; updatedAtMs: number }) => void,
): Unsubscribe {
  return subscribeCloudSnapshot((snap) => {
    const access = snap.bundle.config.access;
    if (!access) return;
    onChange({
      requireStudentLogin: Boolean(access.requireStudentLogin),
      requireLoginForPdf: access.requireLoginForPdf !== false,
      updatedAtMs: Number(access.updatedAtMs) || 0,
    });
  });
}

export async function saveFirebaseSiteAccess(
  requireStudentLogin: boolean,
  updatedAtMs: number,
  requireLoginForPdf?: boolean,
): Promise<boolean> {
  const existing = (cachedSnapshot?.bundle?.config?.access || {}) as Record<string, unknown>;
  const prevAccess = cachedSnapshot?.bundle?.config?.access ? { ...existing } : null;
  const resolvedPdfReq =
    requireLoginForPdf !== undefined ? Boolean(requireLoginForPdf) : existing.requireLoginForPdf !== false;
  const payload: Record<string, unknown> & { requireStudentLogin: boolean; requireLoginForPdf: boolean; updatedAtMs: number } = {
    ...existing,
    requireStudentLogin: Boolean(requireStudentLogin),
    requireLoginForPdf: resolvedPdfReq,
    updatedAtMs: Number(updatedAtMs) || Date.now(),
  };
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.config.access = payload;
  });
  const res = await cfStoreRequest('config/access', {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.config.access = prevAccess as CloudStoreBundle['config']['access'];
    });
  }
  return res.ok;
}

export async function saveCloudAccessConfigPatch(
  patch: Record<string, unknown>,
): Promise<boolean> {
  const existing = (cachedSnapshot?.bundle?.config?.access || {}) as Record<string, unknown>;
  const prevAccess = cachedSnapshot?.bundle?.config?.access ? { ...existing } : null;
  const payload: Record<string, unknown> = {
    ...existing,
    ...patch,
    requireStudentLogin: Boolean(
      patch.requireStudentLogin !== undefined ? patch.requireStudentLogin : existing.requireStudentLogin,
    ),
    updatedAtMs: Date.now(),
  };
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.config.access = payload as CloudStoreBundle['config']['access'];
  });
  const res = await cfStoreRequest('config/access', {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.config.access = prevAccess as CloudStoreBundle['config']['access'];
    });
  }
  return res.ok;
}

// ==================== ANNOUNCEMENTS ====================

function mapAnnouncements(bundle: CloudStoreBundle): Array<Record<string, unknown>> {
  const list: Array<Record<string, unknown>> = [];
  for (const [id, item] of Object.entries(bundle.announcements || {})) {
    if (item && typeof item === 'object' && !item.deleted && item.deleted !== 1) {
      list.push({ ...item, id });
    }
  }
  return list;
}

export function subscribeFirebaseAnnouncements(
  onChange: (announcements: Array<Record<string, unknown>>) => void,
): Unsubscribe {
  return subscribeCloudSnapshot((snap) => {
    onChange(mapAnnouncements(snap.bundle));
  });
}

export async function fetchFirebaseAnnouncements(): Promise<Array<Record<string, unknown>> | null> {
  const snap = await fetchCloudSnapshot(false);
  if (!snap) return null;
  return mapAnnouncements(snap.bundle);
}

export async function saveFirebaseAnnouncement(
  ann: Record<string, unknown>,
): Promise<boolean> {
  if (!ann.id) return false;
  const id = String(ann.id).trim();
  const prevAnn = cachedSnapshot?.bundle?.announcements?.[id]
    ? { ...cachedSnapshot.bundle.announcements[id] }
    : null;
  const payload = { ...ann, id, updatedAtMs: Date.now() };
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.announcements[id] = payload;
  });
  const res = await cfStoreRequest(`collection/announcements/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    mutateCachedCloudSnapshot((draft) => {
      if (prevAnn) draft.bundle.announcements[id] = prevAnn;
      else delete draft.bundle.announcements[id];
    });
  }
  return res.ok;
}

export async function deleteFirebaseAnnouncement(id: string): Promise<boolean> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return false;
  const prevAnn = cachedSnapshot?.bundle?.announcements?.[cleanId]
    ? { ...cachedSnapshot.bundle.announcements[cleanId] }
    : null;
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.announcements[cleanId];
  });
  const res = await cfStoreRequest(`collection/announcements/${encodeURIComponent(cleanId)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok && prevAnn) {
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.announcements[cleanId] = prevAnn;
    });
  }
  return res.ok;
}

// ==================== CANCELLED LESSONS ====================

export interface FirebaseCancelledLessonDoc {
  id: string;
  date: string;
  slotNo: number;
  targetProg: 'tr' | 'en';
  reason: string;
  updatedAtMs: number;
}

function mapCancelledLessons(bundle: CloudStoreBundle): FirebaseCancelledLessonDoc[] {
  const list: FirebaseCancelledLessonDoc[] = [];
  for (const [id, item] of Object.entries(bundle.cancelledLessons || {})) {
    if (!item || typeof item !== 'object') continue;
    const prog = item.targetProg === 'en' ? 'en' : item.targetProg === 'tr' ? 'tr' : null;
    const date = typeof item.date === 'string' ? item.date.trim() : '';
    const slotNo = Math.floor(Number(item.slotNo) || 0);
    if (!prog || !date || slotNo < 1 || slotNo > 20) continue;
    list.push({
      id,
      date,
      slotNo,
      targetProg: prog,
      reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '',
      updatedAtMs: Number(item.updatedAtMs) || 0,
    });
  }
  return list;
}

export function subscribeFirebaseCancelledLessons(
  onChange: (items: FirebaseCancelledLessonDoc[]) => void,
): Unsubscribe {
  return subscribeCloudSnapshot((snap) => {
    onChange(mapCancelledLessons(snap.bundle));
  });
}

export async function fetchFirebaseCancelledLessons(): Promise<FirebaseCancelledLessonDoc[] | null> {
  const snap = await fetchCloudSnapshot(false);
  if (!snap) return null;
  return mapCancelledLessons(snap.bundle);
}

export async function saveFirebaseCancelledLesson(
  item: FirebaseCancelledLessonDoc,
): Promise<boolean> {
  const cleanId = String(item.id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const prevItem = cachedSnapshot?.bundle?.cancelledLessons?.[cleanId]
    ? { ...cachedSnapshot.bundle.cancelledLessons[cleanId] }
    : null;
  const payload: FirebaseCancelledLessonDoc = {
    id: cleanId,
    date: String(item.date || '').trim().slice(0, 20),
    slotNo: Math.max(1, Math.min(20, Math.floor(Number(item.slotNo) || 1))),
    targetProg: item.targetProg === 'en' ? 'en' : 'tr',
    reason: String(item.reason || '').trim().slice(0, 200),
    updatedAtMs: Math.max(1, Math.floor(Number(item.updatedAtMs) || Date.now())),
  };
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.cancelledLessons[cleanId] = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/cancelledLessons/${encodeURIComponent(cleanId)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    mutateCachedCloudSnapshot((draft) => {
      if (prevItem) draft.bundle.cancelledLessons[cleanId] = prevItem;
      else delete draft.bundle.cancelledLessons[cleanId];
    });
  }
  return res.ok;
}

export async function deleteFirebaseCancelledLesson(id: string): Promise<boolean> {
  const cleanId = String(id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const prevItem = cachedSnapshot?.bundle?.cancelledLessons?.[cleanId]
    ? { ...cachedSnapshot.bundle.cancelledLessons[cleanId] }
    : null;
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.cancelledLessons[cleanId];
  });
  const res = await cfStoreRequest(`collection/cancelledLessons/${encodeURIComponent(cleanId)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok && prevItem) {
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.cancelledLessons[cleanId] = prevItem;
    });
  }
  return res.ok;
}

// ==================== STUDENT DIRECTORY ====================

const directoryListeners = new Set<
  (data: { customStudents?: Record<string, unknown>; studentDirectory?: Record<string, unknown> }) => void
>();

export async function fetchFirebaseStudentDirectory(): Promise<{
  customStudents?: Record<string, unknown>;
  studentDirectory?: Record<string, unknown>;
  updatedAtMs?: number;
} | null> {
  const res = await cfStoreRequest<{
    ok?: boolean;
    exists?: boolean;
    customStudents?: Record<string, unknown>;
    studentDirectory?: Record<string, unknown>;
    updatedAtMs?: number;
  }>('directory', { method: 'GET' });
  if (res.ok && res.data && res.data.exists) {
    const out = {
      customStudents: res.data.customStudents,
      studentDirectory: res.data.studentDirectory,
      updatedAtMs: Number(res.data.updatedAtMs) || 0,
    };
    try {
      localStorage.setItem(DIRECTORY_CACHE_LS_KEY, JSON.stringify(out));
    } catch {
      // ignore
    }
    return out;
  }
  try {
    const raw = localStorage.getItem(DIRECTORY_CACHE_LS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return null;
}

export function subscribeFirebaseStudentDirectory(
  onChange: (data: { customStudents?: Record<string, unknown>; studentDirectory?: Record<string, unknown> }) => void,
): Unsubscribe {
  directoryListeners.add(onChange);
  void fetchFirebaseStudentDirectory().then((dir) => {
    if (dir && (dir.customStudents || dir.studentDirectory)) {
      onChange({
        customStudents: dir.customStudents,
        studentDirectory: dir.studentDirectory,
      });
    }
  });
  return () => {
    directoryListeners.delete(onChange);
  };
}

export async function saveFirebaseStudentDirectory(
  customStudents: Record<string, unknown>,
  studentDirectory: Record<string, unknown>,
): Promise<boolean> {
  const payload = { customStudents, studentDirectory, updatedAtMs: Date.now() };
  try {
    localStorage.setItem(DIRECTORY_CACHE_LS_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
  directoryListeners.forEach((fn) => {
    try {
      fn({ customStudents, studentDirectory });
    } catch {
      // ignore
    }
  });
  const res = await cfStoreRequest('directory', {
    method: 'PUT',
    body: { customStudents, studentDirectory },
    admin: true,
  });
  return res.ok;
}

// ==================== STUDENT PREFS ====================

export interface FirebaseStudentPrefsRecord {
  cloudKey: string;
  authHash?: string;
  last4?: string;
  myMbuGroup: string;
  myLabGroup: string;
  otherGroupMode: string;
  lang: string;
  palette?: string;
  themeMode?: 'dark' | 'light' | '';
  notes?: Record<string, string>;
  updatedAtMs: number;
}

interface CompactStudentPrefsDoc {
  g: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  l: '' | '1' | '2' | '1A' | '1B' | '2A' | '2B';
  m: 'd' | 'h';
  p: '' | 'tr' | 'en';
  pal?: string;
  tm?: 'd' | 'l';
  nt?: Record<string, string>;
  t: number;
}

const VALID_CLOUD_KEY_RE = /^[a-f0-9]{64}$/;
const VALID_MBU_GROUPS = ['', 'I', 'II', 'III', 'IV', 'V'] as const;
const VALID_LAB_GROUPS = ['', '1', '2', '1A', '1B', '2A', '2B'] as const;

type FetchStudentPrefsResult =
  | { ok: true; record: FirebaseStudentPrefsRecord | null; isLegacy: boolean }
  | { ok: false };

const inFlightStudentPrefsReads = new Map<string, Promise<FetchStudentPrefsResult>>();
const studentPrefsListeners = new Map<string, Set<(record: FirebaseStudentPrefsRecord) => void>>();

function decodeStudentPrefsDoc(
  cleanKey: string,
  d: Record<string, unknown>,
): { record: FirebaseStudentPrefsRecord; isLegacy: boolean } {
  const rawG = typeof d.g === 'string' ? d.g : typeof d.myMbuGroup === 'string' ? d.myMbuGroup : '';
  const rawL = (typeof d.l === 'string' ? d.l : typeof d.myLabGroup === 'string' ? d.myLabGroup : '').trim().toUpperCase();
  const rawP = typeof d.p === 'string' ? d.p : typeof d.lang === 'string' ? d.lang : '';
  const rawMode = d.m === 'h' || d.otherGroupMode === 'hide' ? 'hide' : 'dim';
  const rawPal = typeof d.pal === 'string' ? d.pal : typeof d.palette === 'string' ? d.palette : '';
  const rawTm = d.tm === 'd' || d.themeMode === 'dark' ? 'dark' : d.tm === 'l' || d.themeMode === 'light' ? 'light' : '';
  const rawNt = (d.nt && typeof d.nt === 'object' && !Array.isArray(d.nt) ? d.nt : d.notes && typeof d.notes === 'object' && !Array.isArray(d.notes) ? d.notes : undefined) as Record<string, string> | undefined;
  return {
    isLegacy: false,
    record: {
      cloudKey: cleanKey,
      myMbuGroup: (VALID_MBU_GROUPS as readonly string[]).includes(rawG) ? rawG : '',
      myLabGroup: (VALID_LAB_GROUPS as readonly string[]).includes(rawL) ? rawL : '',
      otherGroupMode: rawMode,
      lang: rawP === 'en' ? 'en' : rawP === 'tr' ? 'tr' : '',
      palette: rawPal ? rawPal.trim().slice(0, 32) : undefined,
      themeMode: rawTm || undefined,
      notes: rawNt,
      updatedAtMs: Number(d.t ?? d.updatedAtMs) || 0,
    },
  };
}

export async function fetchFirebaseStudentPrefs(
  cloudKey: string,
  _options?: { bypassQuotaCache?: boolean },
): Promise<FetchStudentPrefsResult> {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!VALID_CLOUD_KEY_RE.test(cleanKey)) {
    return { ok: false };
  }
  const existing = inFlightStudentPrefsReads.get(cleanKey);
  if (existing) return existing;

  const req = (async (): Promise<FetchStudentPrefsResult> => {
    try {
      const res = await cfStoreRequest<{
        ok?: boolean;
        exists?: boolean;
        data?: Record<string, unknown> | null;
      }>(`prefs/${cleanKey}`, { method: 'GET' });
      if (!res.ok || !res.data) return { ok: false };
      if (!res.data.exists || !res.data.data) {
        return { ok: true, record: null, isLegacy: false };
      }
      const decoded = decodeStudentPrefsDoc(cleanKey, res.data.data);
      return { ok: true, record: decoded.record, isLegacy: decoded.isLegacy };
    } finally {
      inFlightStudentPrefsReads.delete(cleanKey);
    }
  })();
  inFlightStudentPrefsReads.set(cleanKey, req);
  return req;
}

export async function saveFirebaseStudentPrefs(
  cloudKey: string,
  prefs: FirebaseStudentPrefsRecord,
): Promise<boolean> {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!VALID_CLOUD_KEY_RE.test(cleanKey)) return false;

  const gVal = (VALID_MBU_GROUPS as readonly string[]).includes(prefs.myMbuGroup)
    ? (prefs.myMbuGroup as CompactStudentPrefsDoc['g'])
    : '';
  const pVal: CompactStudentPrefsDoc['p'] =
    prefs.lang === 'en' ? 'en' : prefs.lang === 'tr' ? 'tr' : '';
  const lVal: CompactStudentPrefsDoc['l'] = (VALID_LAB_GROUPS as readonly string[]).includes(prefs.myLabGroup)
    ? (prefs.myLabGroup as CompactStudentPrefsDoc['l'])
    : '';
  const mVal: CompactStudentPrefsDoc['m'] = prefs.otherGroupMode === 'hide' ? 'h' : 'd';
  const tVal = Math.max(1, Math.floor(Number(prefs.updatedAtMs) || Date.now()));

  const payload: CompactStudentPrefsDoc = {
    g: gVal,
    l: lVal,
    m: mVal,
    p: pVal,
    ...(prefs.palette ? { pal: String(prefs.palette).trim().slice(0, 32) } : {}),
    ...(prefs.themeMode === 'dark' ? { tm: 'd' as const } : prefs.themeMode === 'light' ? { tm: 'l' as const } : {}),
    ...(prefs.notes && Object.keys(prefs.notes).length > 0 ? { nt: prefs.notes } : {}),
    t: tVal,
  };
  const res = await cfStoreRequest(`prefs/${cleanKey}`, {
    method: 'PUT',
    body: payload,
  });
  if (res.ok) {
    const subs = studentPrefsListeners.get(cleanKey);
    if (subs) {
      const decoded = decodeStudentPrefsDoc(cleanKey, payload as unknown as Record<string, unknown>).record;
      subs.forEach((fn) => {
        try {
          fn(decoded);
        } catch {
          // ignore
        }
      });
    }
  }
  return res.ok;
}

export function subscribeFirebaseStudentPrefs(
  cloudKey: string,
  onChange: (record: FirebaseStudentPrefsRecord) => void,
): Unsubscribe {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!VALID_CLOUD_KEY_RE.test(cleanKey)) return () => {};
  let set = studentPrefsListeners.get(cleanKey);
  if (!set) {
    set = new Set();
    studentPrefsListeners.set(cleanKey, set);
  }
  set.add(onChange);

  const pollOnce = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void fetchFirebaseStudentPrefs(cleanKey).then((res) => {
      if (res.ok && res.record) {
        onChange(res.record);
      }
    });
  };
  pollOnce();
  const intervalId = typeof window !== 'undefined' ? window.setInterval(pollOnce, 60_000) : null;
  const onFocus = () => pollOnce();
  if (typeof window !== 'undefined') window.addEventListener('focus', onFocus);

  return () => {
    set?.delete(onChange);
    if (set && set.size === 0) studentPrefsListeners.delete(cleanKey);
    if (intervalId !== null) window.clearInterval(intervalId);
    if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
  };
}

// ==================== EXAM COUNTDOWNS ====================

export interface FirebaseExamCountdownRecord {
  id: string;
  title: string;
  date: string;
  time: string;
  note: string;
  targetProg: '' | 'tr' | 'en';
  updatedAtMs: number;
}

function normalizeExamCountdown(
  docId: string,
  raw: Record<string, unknown>,
): FirebaseExamCountdownRecord | null {
  const id = String(raw.id || docId || '').trim();
  const title = String(raw.title || '').trim().slice(0, 120);
  const date = String(raw.date || '').trim().slice(0, 20);
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !title || date.length < 8) {
    return null;
  }
  const progRaw = String(raw.targetProg || '').trim().toLowerCase();
  const targetProg: '' | 'tr' | 'en' = progRaw === 'en' ? 'en' : progRaw === 'tr' ? 'tr' : '';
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

function mapExamCountdowns(bundle: CloudStoreBundle): FirebaseExamCountdownRecord[] {
  const list: FirebaseExamCountdownRecord[] = [];
  for (const [id, raw] of Object.entries(bundle.examCountdowns || {})) {
    const rec = normalizeExamCountdown(id, (raw || {}) as Record<string, unknown>);
    if (rec) list.push(rec);
  }
  return list;
}

export async function fetchFirebaseExamCountdowns(): Promise<FirebaseExamCountdownRecord[] | null> {
  const snap = await fetchCloudSnapshot(false);
  if (!snap) return null;
  return mapExamCountdowns(snap.bundle);
}

export function subscribeFirebaseExamCountdowns(
  onChange: (items: FirebaseExamCountdownRecord[]) => void,
): Unsubscribe {
  return subscribeCloudSnapshot((snap) => {
    onChange(mapExamCountdowns(snap.bundle));
  });
}

export async function saveFirebaseExamCountdown(
  item: FirebaseExamCountdownRecord,
): Promise<boolean> {
  const rec = normalizeExamCountdown(item.id, item as unknown as Record<string, unknown>);
  if (!rec) return false;
  const prevItem = cachedSnapshot?.bundle?.examCountdowns?.[rec.id]
    ? { ...cachedSnapshot.bundle.examCountdowns[rec.id] }
    : null;
  const payload: FirebaseExamCountdownRecord = {
    ...rec,
    updatedAtMs: Math.max(1, Math.floor(rec.updatedAtMs || Date.now())),
  };
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.examCountdowns[rec.id] = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/examCountdowns/${encodeURIComponent(rec.id)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    mutateCachedCloudSnapshot((draft) => {
      if (prevItem) draft.bundle.examCountdowns[rec.id] = prevItem;
      else delete draft.bundle.examCountdowns[rec.id];
    });
  }
  return res.ok;
}

export async function deleteFirebaseExamCountdown(id: string): Promise<boolean> {
  const cleanId = String(id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const prevItem = cachedSnapshot?.bundle?.examCountdowns?.[cleanId]
    ? { ...cachedSnapshot.bundle.examCountdowns[cleanId] }
    : null;
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.examCountdowns[cleanId];
  });
  const res = await cfStoreRequest(`collection/examCountdowns/${encodeURIComponent(cleanId)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok && prevItem) {
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.examCountdowns[cleanId] = prevItem;
    });
  }
  return res.ok;
}

// ==================== LESSON MATERIALS (BACKED BY CLOUDFLARE R2 /materials) ====================

export const FIREBASE_PDF_CHUNK_BYTES = 450_000;
export const MAX_FIREBASE_PDF_BYTES = 50 * 1024 * 1024;

export interface FirebaseLessonMaterialRecord {
  id: string;
  date: string;
  slotNo: number;
  targetProg: '' | 'tr' | 'en';
  title: string;
  sourceType: 'chunks' | 'url' | 'file' | 'server';
  pdfUrl: string;
  pdfName: string;
  pdfData?: string;
  chunkCount: number;
  fileSize: number;
  createdAtMs: number;
  updatedAtMs: number;
}

function normalizeLessonMaterial(
  id: string,
  data: Record<string, unknown>,
): FirebaseLessonMaterialRecord | null {
  const cleanId = String(data.id || id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return null;
  const cleanDate = String(data.date || '').trim().slice(0, 20);
  const cleanTitle = String(data.title || '').trim().slice(0, 140);
  if (cleanDate.length < 8 || !cleanTitle) return null;

  const slotNo = Math.max(1, Math.min(20, Math.round(Number(data.slotNo) || 1)));
  const rawProg = String(data.targetProg || '').trim().toLowerCase();
  const targetProg: '' | 'tr' | 'en' = rawProg === 'en' ? 'en' : rawProg === 'tr' ? 'tr' : '';
  const rawType = String(data.sourceType || '').trim();
  const chunkCount = Math.max(0, Math.min(80, Math.round(Number(data.chunkCount) || 0)));
  const pdfUrl = String(data.pdfUrl || '').trim().slice(0, 2048);
  const pdfName = String(data.pdfName || '').trim().slice(0, 200);
  const sourceType: 'chunks' | 'url' | 'file' | 'server' =
    rawType === 'chunks' || chunkCount > 0
      ? 'chunks'
      : rawType === 'server'
        ? 'server'
        : rawType === 'file'
          ? 'file'
          : 'url';
  const fileSize = Math.max(0, Math.min(300_000_000, Math.round(Number(data.fileSize) || 0)));
  const updatedAtMs = Math.max(0, Math.floor(Number(data.updatedAtMs) || 0));
  const createdAtMs = Math.max(0, Math.floor(Number(data.createdAtMs) || updatedAtMs));

  return {
    id: cleanId,
    date: cleanDate,
    slotNo,
    targetProg,
    title: cleanTitle,
    sourceType,
    pdfUrl,
    pdfName,
    chunkCount,
    fileSize,
    createdAtMs,
    updatedAtMs,
  };
}

function mapSnapshotMaterials(snap: CloudStoreSnapshot): FirebaseLessonMaterialRecord[] {
  const list: FirebaseLessonMaterialRecord[] = [];
  const deleted = new Set(snap.materials.deletedIds || []);
  for (const raw of snap.materials.items || []) {
    const rec = normalizeLessonMaterial(String(raw?.id || ''), raw);
    if (rec && !deleted.has(rec.id)) list.push(rec);
  }
  return list;
}

export async function fetchFirebaseLessonMaterials(): Promise<FirebaseLessonMaterialRecord[] | null> {
  const snap = await fetchCloudSnapshot(false);
  if (!snap) return null;
  return mapSnapshotMaterials(snap);
}

export function subscribeFirebaseLessonMaterials(
  onChange: (items: FirebaseLessonMaterialRecord[]) => void,
): Unsubscribe {
  return subscribeCloudSnapshot((snap) => {
    onChange(mapSnapshotMaterials(snap));
  });
}

export async function saveFirebaseLessonMaterial(
  item: FirebaseLessonMaterialRecord,
): Promise<boolean> {
  const rec = normalizeLessonMaterial(item.id, item as unknown as Record<string, unknown>);
  if (!rec) return false;
  try {
    const resp = await fetch(`${CLOUDFLARE_STORE_BASE_URL}materials`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getWorkerAdminAuthHeaders(),
      },
      body: JSON.stringify(rec),
    });
    lastCloudAdminWriteStatus = resp.status;
    if (!resp.ok) return false;
    mutateCachedCloudSnapshot((draft) => {
      draft.materials.items = [
        ...draft.materials.items.filter((m) => String(m?.id || '') !== rec.id),
        rec as unknown as Record<string, unknown>,
      ];
      draft.materials.deletedIds = draft.materials.deletedIds.filter((d) => d !== rec.id);
    });
    return true;
  } catch {
    lastCloudAdminWriteStatus = 0;
    return false;
  }
}

export async function deleteFirebasePdfChunks(_materialId: string): Promise<void> {
  // No legacy Firestore chunks used anymore
}

export async function deleteFirebaseLessonMaterial(id: string): Promise<boolean> {
  const cleanId = String(id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  try {
    const resp = await fetch(`${CLOUDFLARE_STORE_BASE_URL}materials/${encodeURIComponent(cleanId)}`, {
      method: 'DELETE',
      headers: getWorkerAdminAuthHeaders(),
    });
    lastCloudAdminWriteStatus = resp.status;
    if (!resp.ok) return false;
    mutateCachedCloudSnapshot((draft) => {
      draft.materials.items = draft.materials.items.filter((m) => String(m?.id || '') !== cleanId);
      if (!draft.materials.deletedIds.includes(cleanId)) {
        draft.materials.deletedIds.push(cleanId);
      }
    });
    return true;
  } catch {
    lastCloudAdminWriteStatus = 0;
    return false;
  }
}

export async function uploadFirebasePdfChunks(
  _materialId: string,
  _file: File,
  _onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void,
): Promise<{ chunkCount: number }> {
  throw new Error('CLOUDFLARE_R2_UPLOAD_ONLY');
}

export async function downloadFirebasePdfChunks(
  _materialId: string,
  _expectedChunkCount?: number,
  _onProgress?: (percent: number, loadedChunks: number, totalChunks: number) => void,
): Promise<Blob | null> {
  return null;
}
