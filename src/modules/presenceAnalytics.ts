import { cfStoreRequest } from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';

export interface AppVisitorDoc {
  id: string;
  personKey: string;
  prog: '' | 'tr' | 'en';
  role: 'guest' | 'student' | 'admin';
  platform: 'ios' | 'android' | 'desktop';
  pwa: boolean;
  lang: 'tr' | 'en';
  tab: 'daily' | 'weekly' | 'food' | 'info' | 'other';
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  visitCount: number;
}

export interface VisitorAnalyticsSummary {
  fetchedAtMs: number;
  activeWindowMs: number;
  activePeopleNow: number;
  activeDevicesNow: number;
  activeStudentsNow: number;
  activeGuestsNow: number;
  activeAdminsNow: number;
  activeByProg: { tr: number; en: number; unknown: number };
  activeByPlatform: { ios: number; android: number; desktop: number; pwa: number };
  activeByTab: { daily: number; weekly: number; food: number; info: number; other: number };
  todayUniquePeople: number;
  todayUniqueDevices: number;
  last24hUniquePeople: number;
  last7dUniquePeople: number;
  last30dUniquePeople: number;
  totalRegisteredDevices: number;
  total30dByProg: { tr: number; en: number; unknown: number };
  total30dByPlatform: { ios: number; android: number; desktop: number; pwa: number };
  total30dStudents: number;
  total30dGuests: number;
  recentActiveVisitors: AppVisitorDoc[];
  loading: boolean;
  error: string | null;
}

const VISITOR_UID_LS_KEY = 'inonu_visitor_uid_v1';
const VISITOR_FIRST_SEEN_LS_KEY = 'inonu_visitor_first_seen_v1';
const VISITOR_VISITS_LS_KEY = 'inonu_visitor_visits_v1';
const VISITOR_SESSION_COUNTED_KEY = 'inonu_visitor_session_counted_v1';
const VISITOR_LAST_BEAT_LS_KEY = 'inonu_visitor_last_beat_v1';

export const ACTIVE_PRESENCE_WINDOW_MS = 180_000; // 3 minutes
const HEARTBEAT_INTERVAL_MS = 90_000; // 90 seconds while visible
const MIN_BEAT_GAP_SAME_SIG_MS = 60_000;
const MIN_BEAT_GAP_SIG_CHANGE_MS = 8_000;
const ADMIN_POLL_INTERVAL_MS = 12_000;

let presenceInitialized = false;
let fallbackVisitorId = '';
let cachedPersonHashInput = '';
let cachedDerivedPersonKey = '';
let heartbeatTimer: number | null = null;
let debouncedBeatTimer: number | null = null;
let lastWriteAtMs = 0;
let lastWriteSig = '';
let workerEndpointMissing = false;

let adminPollTimer: number | null = null;
let adminMonitorCallback: ((summary: VisitorAnalyticsSummary) => void) | null = null;
let adminLastFetchAtMs = 0;
let adminLoading = false;
let adminError: string | null = null;
let lastSummary: VisitorAnalyticsSummary = createEmptySummary();
let badgeFetchLastAtMs = 0;
let lastBadgeCount = 0;

function createEmptySummary(): VisitorAnalyticsSummary {
  return {
    fetchedAtMs: 0,
    activeWindowMs: ACTIVE_PRESENCE_WINDOW_MS,
    activePeopleNow: 0,
    activeDevicesNow: 0,
    activeStudentsNow: 0,
    activeGuestsNow: 0,
    activeAdminsNow: 0,
    activeByProg: { tr: 0, en: 0, unknown: 0 },
    activeByPlatform: { ios: 0, android: 0, desktop: 0, pwa: 0 },
    activeByTab: { daily: 0, weekly: 0, food: 0, info: 0, other: 0 },
    todayUniquePeople: 0,
    todayUniqueDevices: 0,
    last24hUniquePeople: 0,
    last7dUniquePeople: 0,
    last30dUniquePeople: 0,
    totalRegisteredDevices: 0,
    total30dByProg: { tr: 0, en: 0, unknown: 0 },
    total30dByPlatform: { ios: 0, android: 0, desktop: 0, pwa: 0 },
    total30dStudents: 0,
    total30dGuests: 0,
    recentActiveVisitors: [],
    loading: false,
    error: null,
  };
}

function randomHex32(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getOrCreateVisitorId(): string {
  try {
    const existing = (localStorage.getItem(VISITOR_UID_LS_KEY) || '').trim().toLowerCase();
    if (/^[a-f0-9]{32}$/.test(existing)) return existing;
    const created = randomHex32();
    localStorage.setItem(VISITOR_UID_LS_KEY, created);
    return created;
  } catch {
    if (!fallbackVisitorId) fallbackVisitorId = randomHex32();
    return fallbackVisitorId;
  }
}

function getFirstSeenAtMs(): number {
  const now = Date.now();
  try {
    const raw = Number(localStorage.getItem(VISITOR_FIRST_SEEN_LS_KEY) || 0);
    if (Number.isFinite(raw) && raw > 1_600_000_000_000) return Math.floor(raw);
    localStorage.setItem(VISITOR_FIRST_SEEN_LS_KEY, String(now));
    return now;
  } catch {
    return now;
  }
}

function getAndBumpVisitCount(): number {
  try {
    const cur = Math.max(0, Math.floor(Number(localStorage.getItem(VISITOR_VISITS_LS_KEY) || 0) || 0));
    const alreadyCounted = sessionStorage.getItem(VISITOR_SESSION_COUNTED_KEY) === '1';
    if (alreadyCounted && cur >= 1) return Math.min(1_000_000, cur);
    const next = Math.min(1_000_000, cur + 1);
    localStorage.setItem(VISITOR_VISITS_LS_KEY, String(next));
    sessionStorage.setItem(VISITOR_SESSION_COUNTED_KEY, '1');
    return next;
  } catch {
    return 1;
  }
}

async function derivePersonKey(visitorId: string, sessionHash: string): Promise<string> {
  const cleanHash = String(sessionHash || '').trim().toLowerCase();
  if (!cleanHash || !/^[a-f0-9]{16,64}$/.test(cleanHash)) {
    return `d_${visitorId.slice(0, 24)}`;
  }
  if (cachedPersonHashInput === cleanHash && cachedDerivedPersonKey) {
    return cachedDerivedPersonKey;
  }
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoded = new TextEncoder().encode(`inonu-presence-v1|${cleanHash}`);
      const digest = await crypto.subtle.digest('SHA-256', encoded);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 24);
      const key = `s_${hex}`;
      cachedPersonHashInput = cleanHash;
      cachedDerivedPersonKey = key;
      return key;
    }
  } catch {
    // Fallback below
  }
  return `s_${cleanHash.slice(0, 24)}`;
}

function detectPlatform(): 'ios' | 'android' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
  ) {
    return 'ios';
  }
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    const nav = navigator as Navigator & { standalone?: boolean };
    return Boolean(nav.standalone);
  } catch {
    return false;
  }
}

function normalizeTab(tab: string | undefined): AppVisitorDoc['tab'] {
  if (tab === 'daily' || tab === 'weekly' || tab === 'food' || tab === 'info') return tab;
  return 'other';
}

function readCrossTabLastBeat(): { ts: number; sig: string } {
  try {
    const raw = localStorage.getItem(VISITOR_LAST_BEAT_LS_KEY);
    if (!raw) return { ts: 0, sig: '' };
    const parsed = JSON.parse(raw) as { ts?: number; sig?: string };
    return {
      ts: Math.max(0, Number(parsed?.ts) || 0),
      sig: String(parsed?.sig || ''),
    };
  } catch {
    return { ts: 0, sig: '' };
  }
}

function writeCrossTabLastBeat(ts: number, sig: string): void {
  try {
    localStorage.setItem(VISITOR_LAST_BEAT_LS_KEY, JSON.stringify({ ts, sig }));
  } catch {
    // ignore storage errors
  }
}

async function sendVisitorHeartbeat(forceSigChange = false): Promise<void> {
  if (typeof window === 'undefined' || workerEndpointMissing) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

  const bridge = getBridge();
  const bridgeState = bridge?.getState();
  const session = bridge?.getSession();
  const visitorId = getOrCreateVisitorId();
  const personKey = await derivePersonKey(visitorId, session?.hash || '');

  const rawProg = String(session?.prog || bridgeState?.lang || '').toLowerCase();
  const prog: '' | 'tr' | 'en' = rawProg === 'en' ? 'en' : rawProg === 'tr' ? 'tr' : '';
  const role: AppVisitorDoc['role'] =
    session?.isAdmin || session?.isProgramAdmin
      ? 'admin'
      : session?.hash
        ? 'student'
        : 'guest';
  const lang: 'tr' | 'en' = bridgeState?.lang === 'en' ? 'en' : 'tr';
  const tab = normalizeTab(bridgeState?.activeTab);
  const sig = `${personKey}|${prog}|${role}|${tab}|${lang}`;

  const now = Date.now();
  const storedBeat = readCrossTabLastBeat();
  const latestTs = Math.max(lastWriteAtMs, storedBeat.ts);
  const latestSig = lastWriteSig || storedBeat.sig;
  const elapsed = now - latestTs;

  if (latestSig === sig && elapsed < MIN_BEAT_GAP_SAME_SIG_MS) {
    return;
  }
  if (forceSigChange && latestSig !== sig && elapsed < MIN_BEAT_GAP_SIG_CHANGE_MS) {
    if (debouncedBeatTimer === null) {
      debouncedBeatTimer = window.setTimeout(() => {
        debouncedBeatTimer = null;
        void sendVisitorHeartbeat(false);
      }, MIN_BEAT_GAP_SIG_CHANGE_MS - elapsed + 120);
    }
    return;
  }

  lastWriteAtMs = now;
  lastWriteSig = sig;
  writeCrossTabLastBeat(now, sig);

  const payload: AppVisitorDoc = {
    id: visitorId,
    personKey,
    prog,
    role,
    platform: detectPlatform(),
    pwa: isStandalonePwa(),
    lang,
    tab,
    firstSeenAtMs: getFirstSeenAtMs(),
    lastSeenAtMs: now,
    visitCount: getAndBumpVisitCount(),
  };

  const res = await cfStoreRequest('visitors/beat', {
    method: 'POST',
    body: payload,
    timeoutMs: 8_000,
  });
  if (!res.ok && res.status === 404) {
    workerEndpointMissing = true;
  }
}

export function initPresenceAnalytics(): void {
  if (presenceInitialized || typeof window === 'undefined') return;
  presenceInitialized = true;

  // Initial heartbeat to Cloudflare R2 after paint settles
  window.setTimeout(() => {
    void sendVisitorHeartbeat(false);
  }, 2_200);

  if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
  heartbeatTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void sendVisitorHeartbeat(false);
    }
  }, HEARTBEAT_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void sendVisitorHeartbeat(false);
    }
  });

  window.addEventListener('inonu-tab-changed', () => {
    void sendVisitorHeartbeat(true);
  });

  window.addEventListener('inonu-ui-sync', () => {
    void sendVisitorHeartbeat(true);
  });
}

function normalizeServerSummary(raw: Partial<VisitorAnalyticsSummary> | undefined): VisitorAnalyticsSummary {
  const base = createEmptySummary();
  if (!raw || typeof raw !== 'object') return base;
  return {
    fetchedAtMs: Number(raw.fetchedAtMs) || Date.now(),
    activeWindowMs: Number(raw.activeWindowMs) || ACTIVE_PRESENCE_WINDOW_MS,
    activePeopleNow: Math.max(0, Number(raw.activePeopleNow) || 0),
    activeDevicesNow: Math.max(0, Number(raw.activeDevicesNow) || 0),
    activeStudentsNow: Math.max(0, Number(raw.activeStudentsNow) || 0),
    activeGuestsNow: Math.max(0, Number(raw.activeGuestsNow) || 0),
    activeAdminsNow: Math.max(0, Number(raw.activeAdminsNow) || 0),
    activeByProg: {
      tr: Number(raw.activeByProg?.tr) || 0,
      en: Number(raw.activeByProg?.en) || 0,
      unknown: Number(raw.activeByProg?.unknown) || 0,
    },
    activeByPlatform: {
      ios: Number(raw.activeByPlatform?.ios) || 0,
      android: Number(raw.activeByPlatform?.android) || 0,
      desktop: Number(raw.activeByPlatform?.desktop) || 0,
      pwa: Number(raw.activeByPlatform?.pwa) || 0,
    },
    activeByTab: {
      daily: Number(raw.activeByTab?.daily) || 0,
      weekly: Number(raw.activeByTab?.weekly) || 0,
      food: Number(raw.activeByTab?.food) || 0,
      info: Number(raw.activeByTab?.info) || 0,
      other: Number(raw.activeByTab?.other) || 0,
    },
    todayUniquePeople: Math.max(0, Number(raw.todayUniquePeople) || 0),
    todayUniqueDevices: Math.max(0, Number(raw.todayUniqueDevices) || 0),
    last24hUniquePeople: Math.max(0, Number(raw.last24hUniquePeople) || 0),
    last7dUniquePeople: Math.max(0, Number(raw.last7dUniquePeople) || 0),
    last30dUniquePeople: Math.max(0, Number(raw.last30dUniquePeople) || 0),
    totalRegisteredDevices: Math.max(0, Number(raw.totalRegisteredDevices) || 0),
    total30dByProg: {
      tr: Number(raw.total30dByProg?.tr) || 0,
      en: Number(raw.total30dByProg?.en) || 0,
      unknown: Number(raw.total30dByProg?.unknown) || 0,
    },
    total30dByPlatform: {
      ios: Number(raw.total30dByPlatform?.ios) || 0,
      android: Number(raw.total30dByPlatform?.android) || 0,
      desktop: Number(raw.total30dByPlatform?.desktop) || 0,
      pwa: Number(raw.total30dByPlatform?.pwa) || 0,
    },
    total30dStudents: Math.max(0, Number(raw.total30dStudents) || 0),
    total30dGuests: Math.max(0, Number(raw.total30dGuests) || 0),
    recentActiveVisitors: Array.isArray(raw.recentActiveVisitors) ? raw.recentActiveVisitors : [],
    loading: adminLoading,
    error: adminError,
  };
}

function getCurrentSummaryWithStatus(): VisitorAnalyticsSummary {
  return {
    ...lastSummary,
    loading: adminLoading,
    error: adminError,
  };
}

function emitAdminSummary(): void {
  if (!adminMonitorCallback) return;
  adminMonitorCallback(getCurrentSummaryWithStatus());
}

export async function refreshAdminAnalytics(force = false): Promise<VisitorAnalyticsSummary> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) {
    return getCurrentSummaryWithStatus();
  }

  const now = Date.now();
  if (!force && adminLastFetchAtMs > 0 && now - adminLastFetchAtMs < 8_000 && !adminError) {
    emitAdminSummary();
    return getCurrentSummaryWithStatus();
  }

  adminLoading = true;
  adminError = null;
  emitAdminSummary();

  try {
    const res = await cfStoreRequest<{ ok?: boolean; summary?: Partial<VisitorAnalyticsSummary>; error?: string }>(
      'visitors/stats',
      { method: 'GET', admin: true, timeoutMs: 10_000 },
    );
    if (res.ok && res.data?.summary) {
      workerEndpointMissing = false;
      adminLastFetchAtMs = Date.now();
      adminError = null;
      lastSummary = normalizeServerSummary(res.data.summary);
      lastBadgeCount = lastSummary.activePeopleNow;
    } else if (res.status === 404) {
      workerEndpointMissing = true;
      adminError =
        'Cloudflare Worker henüz güncellenmedi. Depodaki cloudflare-worker-pdf-uploader.js dosyasını Cloudflare Worker\'a yayınladığınızda veriler otomatik görünecektir.';
    } else if (res.status === 401) {
      adminError = 'Yönetici bulut yazma/okuma yetkisi doğrulanamadı (401).';
    } else {
      adminError = 'Cloudflare R2 kullanım verileri alınırken bağlantı hatası oluştu.';
    }
  } finally {
    adminLoading = false;
    emitAdminSummary();
  }

  return getCurrentSummaryWithStatus();
}

export function startAdminAnalyticsMonitor(
  onUpdate: (summary: VisitorAnalyticsSummary) => void,
): void {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) return;

  stopAdminAnalyticsMonitor();
  adminMonitorCallback = onUpdate;

  // Send immediate heartbeat so admin sees current session on Cloudflare R2
  void sendVisitorHeartbeat(false);
  void refreshAdminAnalytics(true);

  adminPollTimer = window.setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    void refreshAdminAnalytics(true);
  }, ADMIN_POLL_INTERVAL_MS);
}

export function stopAdminAnalyticsMonitor(): void {
  if (adminPollTimer !== null) {
    window.clearInterval(adminPollTimer);
    adminPollTimer = null;
  }
  adminMonitorCallback = null;
}

export async function fetchLiveActiveBadgeCount(): Promise<number> {
  const bridge = getBridge();
  if (!bridge?.isAdmin() || workerEndpointMissing) return 0;
  const now = Date.now();
  if (now - badgeFetchLastAtMs < 20_000) {
    return lastBadgeCount;
  }
  badgeFetchLastAtMs = now;
  const res = await cfStoreRequest<{ ok?: boolean; activePeopleNow?: number }>(
    'visitors/stats?mode=badge',
    { method: 'GET', admin: true, timeoutMs: 8_000 },
  );
  if (res.ok && typeof res.data?.activePeopleNow === 'number') {
    lastBadgeCount = Math.max(0, Number(res.data.activePeopleNow) || 0);
  } else if (res.status === 404) {
    workerEndpointMissing = true;
  }
  return lastBadgeCount;
}
