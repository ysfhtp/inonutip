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

// Hidden private R2 store document via existing live Cloudflare Worker routes (no Worker redeploy needed)
const ANALYTICS_ROOM_ID = 'sys_analytics_v1';
const ANALYTICS_ROOM_CODE = 'Z9X4K2';
const ANALYTICS_CREATOR_KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
const ANALYTICS_ROOM_READY_LS_KEY = 'inonu_analytics_room_ready_v1';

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
let roomReadyInMemory = false;
let ensureRoomPromise: Promise<boolean> | null = null;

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

function markAnalyticsStoreReady(ready: boolean): void {
  roomReadyInMemory = ready;
  try {
    if (ready) localStorage.setItem(ANALYTICS_ROOM_READY_LS_KEY, '1');
    else localStorage.removeItem(ANALYTICS_ROOM_READY_LS_KEY);
  } catch {
    // ignore
  }
}

function isAnalyticsStoreReadyLocally(): boolean {
  if (roomReadyInMemory) return true;
  try {
    if (localStorage.getItem(ANALYTICS_ROOM_READY_LS_KEY) === '1') {
      roomReadyInMemory = true;
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function ensureAnalyticsStoreExists(forceCreate = false): Promise<boolean> {
  if (!forceCreate && isAnalyticsStoreReadyLocally()) return true;
  if (ensureRoomPromise) return ensureRoomPromise;

  ensureRoomPromise = (async () => {
    try {
      if (!forceCreate) {
        const check = await cfStoreRequest<{ ok?: boolean; exists?: boolean }>(
          `study-rooms/${ANALYTICS_ROOM_ID}`,
          { method: 'GET', timeoutMs: 8_000 },
        );
        if (check.ok && check.data?.exists) {
          markAnalyticsStoreReady(true);
          return true;
        }
      }
      const createRes = await cfStoreRequest(`study-rooms/${ANALYTICS_ROOM_ID}`, {
        method: 'PUT',
        body: {
          id: ANALYTICS_ROOM_ID,
          code: ANALYTICS_ROOM_CODE,
          name: 'Presence Analytics',
          topic: 'system',
          isPublic: false,
          creatorKey: ANALYTICS_CREATOR_KEY,
          creatorName: 'System',
          activeCount: 0,
        },
        timeoutMs: 8_000,
      });
      if (createRes.ok) {
        markAnalyticsStoreReady(true);
        return true;
      }
      return false;
    } finally {
      ensureRoomPromise = null;
    }
  })();

  return ensureRoomPromise;
}

async function sendVisitorHeartbeat(forceSigChange = false): Promise<void> {
  if (typeof window === 'undefined') return;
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

  const ready = await ensureAnalyticsStoreExists(false);
  if (!ready) return;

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

  let res = await cfStoreRequest(`study-rooms/${ANALYTICS_ROOM_ID}/members/${visitorId}`, {
    method: 'PUT',
    body: payload,
    timeoutMs: 8_000,
  });

  if (!res.ok && res.status === 404) {
    markAnalyticsStoreReady(false);
    const recreated = await ensureAnalyticsStoreExists(true);
    if (recreated) {
      res = await cfStoreRequest(`study-rooms/${ANALYTICS_ROOM_ID}/members/${visitorId}`, {
        method: 'PUT',
        body: payload,
        timeoutMs: 8_000,
      });
    }
  }
}

export function initPresenceAnalytics(): void {
  if (presenceInitialized || typeof window === 'undefined') return;
  presenceInitialized = true;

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

function normalizeMemberVisitor(raw: Record<string, unknown>): AppVisitorDoc | null {
  const id = String(raw.memberKey || raw.id || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const personKey = String(raw.personKey || '').trim().toLowerCase();
  if (!/^[sd]_[a-f0-9]{16,32}$/.test(personKey)) return null;
  const prog: '' | 'tr' | 'en' = raw.prog === 'en' ? 'en' : raw.prog === 'tr' ? 'tr' : '';
  const role: AppVisitorDoc['role'] =
    raw.role === 'admin' ? 'admin' : raw.role === 'student' ? 'student' : 'guest';
  const platform: AppVisitorDoc['platform'] =
    raw.platform === 'ios' ? 'ios' : raw.platform === 'android' ? 'android' : 'desktop';
  const lang: 'tr' | 'en' = raw.lang === 'en' ? 'en' : 'tr';
  const tab = normalizeTab(typeof raw.tab === 'string' ? raw.tab : undefined);
  const lastSeenAtMs = Math.max(0, Math.floor(Number(raw.updatedAtMs || raw.lastSeenAtMs || 0)));
  const firstSeenAtMs = Math.max(0, Math.floor(Number(raw.firstSeenAtMs || lastSeenAtMs || 0)));
  const visitCount = Math.max(1, Math.min(1_000_000, Math.floor(Number(raw.visitCount) || 1)));
  return {
    id,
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

function computeSummaryFromVisitors(allDocs: AppVisitorDoc[], nowMs = Date.now()): VisitorAnalyticsSummary {
  const activeCutoff = nowMs - ACTIVE_PRESENCE_WINDOW_MS;
  const trOffsetMs = 3 * 60 * 60 * 1000; // Turkey UTC+3
  const trNow = new Date(nowMs + trOffsetMs);
  const todayStartMs =
    Date.UTC(trNow.getUTCFullYear(), trNow.getUTCMonth(), trNow.getUTCDate(), 0, 0, 0, 0) - trOffsetMs;
  const last24hCutoff = nowMs - 24 * 60 * 60 * 1000;
  const last7dCutoff = nowMs - 7 * 24 * 60 * 60 * 1000;
  const last30dCutoff = nowMs - 30 * 24 * 60 * 60 * 1000;

  const sorted = allDocs.slice().sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);

  const activeDevices: AppVisitorDoc[] = [];
  const activePeopleMap = new Map<string, AppVisitorDoc>();
  const todayPeople = new Set<string>();
  let todayDevices = 0;
  const last24hPeople = new Set<string>();
  const last7dPeople = new Set<string>();
  const last30dPeopleMap = new Map<string, AppVisitorDoc>();
  const activeByTab = { daily: 0, weekly: 0, food: 0, info: 0, other: 0 };

  for (const item of sorted) {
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
      activeByTab[item.tab] += 1;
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
    activeByPlatform[dev.platform] += 1;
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

  for (const dev of sorted) {
    if (dev.lastSeenAtMs < last30dCutoff) continue;
    total30dByPlatform[dev.platform] += 1;
    if (dev.pwa) total30dByPlatform.pwa += 1;
  }

  return {
    fetchedAtMs: nowMs,
    activeWindowMs: ACTIVE_PRESENCE_WINDOW_MS,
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
    totalRegisteredDevices: sorted.length,
    total30dByProg,
    total30dByPlatform,
    total30dStudents,
    total30dGuests,
    recentActiveVisitors: activeDevices.slice(0, 24),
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
    const res = await cfStoreRequest<{
      ok?: boolean;
      exists?: boolean;
      members?: Record<string, unknown>[];
    }>(`study-rooms/${ANALYTICS_ROOM_ID}`, { method: 'GET', timeoutMs: 10_000 });

    if (res.ok && res.data) {
      if (res.data.exists === false) {
        markAnalyticsStoreReady(false);
        await ensureAnalyticsStoreExists(true);
        lastSummary = computeSummaryFromVisitors([], Date.now());
      } else {
        markAnalyticsStoreReady(true);
        const list: AppVisitorDoc[] = [];
        for (const m of res.data.members || []) {
          if (!m || typeof m !== 'object') continue;
          const doc = normalizeMemberVisitor(m);
          if (doc) list.push(doc);
        }
        lastSummary = computeSummaryFromVisitors(list, Date.now());
      }
      adminLastFetchAtMs = Date.now();
      adminError = null;
      lastBadgeCount = lastSummary.activePeopleNow;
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
  if (!bridge?.isAdmin()) return 0;
  const now = Date.now();
  if (now - badgeFetchLastAtMs < 20_000) {
    return lastBadgeCount;
  }
  badgeFetchLastAtMs = now;
  const res = await cfStoreRequest<{
    ok?: boolean;
    exists?: boolean;
    members?: Record<string, unknown>[];
  }>(`study-rooms/${ANALYTICS_ROOM_ID}`, { method: 'GET', timeoutMs: 8_000 });

  if (res.ok && res.data?.members) {
    const activeCutoff = Date.now() - ACTIVE_PRESENCE_WINDOW_MS;
    const activePeople = new Set<string>();
    for (const m of res.data.members) {
      if (!m || typeof m !== 'object') continue;
      const doc = normalizeMemberVisitor(m);
      if (doc && doc.lastSeenAtMs >= activeCutoff) {
        activePeople.add(doc.personKey);
      }
    }
    lastBadgeCount = activePeople.size;
  }
  return lastBadgeCount;
}
