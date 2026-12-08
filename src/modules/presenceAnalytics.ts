import { getApps, initializeApp } from 'firebase/app';
import {
  collection,
  doc,
  getCountFromServer,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { getBridge } from './bridge.ts';
import { reportAppError } from './errorMonitor.ts';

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
    providerInfo: Array<{
      providerId?: string | null;
      displayName?: string | null;
      email?: string | null;
      photoUrl?: string | null;
    }>;
  };
}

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

const VISITOR_COLLECTION = 'appVisitors';
const VISITOR_UID_LS_KEY = 'inonu_visitor_uid_v1';
const VISITOR_FIRST_SEEN_LS_KEY = 'inonu_visitor_first_seen_v1';
const VISITOR_VISITS_LS_KEY = 'inonu_visitor_visits_v1';
const VISITOR_SESSION_COUNTED_KEY = 'inonu_visitor_session_counted_v1';
const VISITOR_LAST_BEAT_LS_KEY = 'inonu_visitor_last_beat_v1';

export const ACTIVE_PRESENCE_WINDOW_MS = 180_000; // 3 minutes
const HEARTBEAT_INTERVAL_MS = 90_000; // 90 seconds while visible
const MIN_BEAT_GAP_SAME_SIG_MS = 60_000;
const MIN_BEAT_GAP_SIG_CHANGE_MS = 8_000;

let firestoreInstance: Firestore | null = null;
let connectionTested = false;
let presenceInitialized = false;
let fallbackVisitorId = '';
let cachedPersonHashInput = '';
let cachedDerivedPersonKey = '';
let heartbeatTimer: number | null = null;
let debouncedBeatTimer: number | null = null;
let lastWriteAtMs = 0;
let lastWriteSig = '';

let adminMonitorUnsub: Unsubscribe | null = null;
let adminTickTimer: number | null = null;
let adminMonitorCallback: ((summary: VisitorAnalyticsSummary) => void) | null = null;
let adminHistoryMap = new Map<string, AppVisitorDoc>();
let adminRealtimeMap = new Map<string, AppVisitorDoc>();
let adminServerTotalDevices = 0;
let adminLastHistoryFetchAtMs = 0;
let adminLoading = false;
let adminError: string | null = null;
let badgeFetchLastAtMs = 0;
let lastBadgeCount = 0;

function getDb(): Firestore | null {
  if (firestoreInstance) return firestoreInstance;
  try {
    const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
    firestoreInstance = firebaseConfig.firestoreDatabaseId
      ? getFirestoreInstance(app, firebaseConfig.firestoreDatabaseId)
      : getFirestoreInstance(app);
    return firestoreInstance;
  } catch {
    return null;
  }
}

function getFirestoreInstance(app: ReturnType<typeof initializeApp>, dbId?: string): Firestore {
  return dbId ? getFirestore(app, dbId) : getFirestore(app);
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  rethrow = false,
): FirestoreErrorInfo {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: true,
      tenantId: null,
      providerInfo: [],
    },
  };
  reportAppError({
    category: 'cloud',
    severity: rethrow ? 'error' : 'warn',
    source: 'presenceAnalytics',
    action: operationType,
    message: errInfo.error,
    detail: JSON.stringify(errInfo),
  });
  if (rethrow) {
    throw new Error(JSON.stringify(errInfo));
  }
  return errInfo;
}

async function testConnectionOnce(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  const db = getDb();
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      reportAppError({
        category: 'network',
        severity: 'warn',
        source: 'presenceAnalytics',
        action: 'testConnection',
        message: 'Firestore client offline during connection check.',
      });
    }
  }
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
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

  const db = getDb();
  if (!db) return;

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

  try {
    await testConnectionOnce();
    await setDoc(doc(db, VISITOR_COLLECTION, visitorId), payload, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${VISITOR_COLLECTION}/${visitorId}`, false);
  }
}

export function initPresenceAnalytics(): void {
  if (presenceInitialized || typeof window === 'undefined') return;
  presenceInitialized = true;

  // Initial heartbeat after paint settles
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

function normalizeVisitorDoc(id: string, raw: Record<string, unknown>): AppVisitorDoc | null {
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
  const firstSeenAtMs = Math.max(0, Math.floor(Number(raw.firstSeenAtMs) || 0));
  const lastSeenAtMs = Math.max(0, Math.floor(Number(raw.lastSeenAtMs) || 0));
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

function computeSummary(): VisitorAnalyticsSummary {
  const now = Date.now();
  const activeCutoff = now - ACTIVE_PRESENCE_WINDOW_MS;
  const d = new Date(now);
  const todayStartMs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  const last24hCutoff = now - 24 * 60 * 60 * 1000;
  const last7dCutoff = now - 7 * 24 * 60 * 60 * 1000;
  const last30dCutoff = now - 30 * 24 * 60 * 60 * 1000;

  // Merge history + real-time 10m docs (real-time overrides older snapshot entries)
  const merged = new Map<string, AppVisitorDoc>(adminHistoryMap);
  for (const [id, docItem] of adminRealtimeMap.entries()) {
    merged.set(id, docItem);
  }

  const allDocs = Array.from(merged.values()).sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);

  const activeDevices: AppVisitorDoc[] = [];
  const activePeopleMap = new Map<string, AppVisitorDoc>();
  const todayPeople = new Set<string>();
  let todayDevices = 0;
  const last24hPeople = new Set<string>();
  const last7dPeople = new Set<string>();
  const last30dPeopleMap = new Map<string, AppVisitorDoc>();

  const activeByTab = { daily: 0, weekly: 0, food: 0, info: 0, other: 0 };

  for (const item of allDocs) {
    if (item.lastSeenAtMs >= last30dCutoff) {
      if (!last30dPeopleMap.has(item.personKey)) {
        last30dPeopleMap.set(item.personKey, item);
      }
    }
    if (item.lastSeenAtMs >= last7dCutoff) {
      last7dPeople.add(item.personKey);
    }
    if (item.lastSeenAtMs >= last24hCutoff) {
      last24hPeople.add(item.personKey);
    }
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

  for (const dev of allDocs) {
    if (dev.lastSeenAtMs < last30dCutoff) continue;
    total30dByPlatform[dev.platform] += 1;
    if (dev.pwa) total30dByPlatform.pwa += 1;
  }

  return {
    fetchedAtMs: now,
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
    totalRegisteredDevices: Math.max(adminServerTotalDevices, merged.size),
    total30dByProg,
    total30dByPlatform,
    total30dStudents,
    total30dGuests,
    recentActiveVisitors: activeDevices.slice(0, 24),
    loading: adminLoading,
    error: adminError,
  };
}

function emitAdminSummary(): void {
  if (!adminMonitorCallback) return;
  adminMonitorCallback(computeSummary());
}

export async function refreshAdminAnalytics(force = false): Promise<VisitorAnalyticsSummary> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) {
    return computeSummary();
  }
  const db = getDb();
  if (!db) {
    adminError = 'Bulut veritabanı başlatılamadı.';
    emitAdminSummary();
    return computeSummary();
  }

  const now = Date.now();
  if (!force && now - adminLastHistoryFetchAtMs < 15_000 && adminHistoryMap.size > 0) {
    emitAdminSummary();
    return computeSummary();
  }

  adminLoading = true;
  adminError = null;
  emitAdminSummary();

  try {
    await testConnectionOnce();
    const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
    const colRef = collection(db, VISITOR_COLLECTION);

    const [countSnap, recentSnap] = await Promise.all([
      getCountFromServer(colRef),
      getDocs(
        query(
          colRef,
          where('lastSeenAtMs', '>=', thirtyDaysAgo),
          orderBy('lastSeenAtMs', 'desc'),
          limit(1500),
        ),
      ),
    ]);

    adminServerTotalDevices = Math.max(0, Number(countSnap.data().count) || 0);
    const nextHistory = new Map<string, AppVisitorDoc>();
    recentSnap.forEach((docSnap) => {
      const normalized = normalizeVisitorDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
      if (normalized) nextHistory.set(normalized.id, normalized);
    });
    adminHistoryMap = nextHistory;
    adminLastHistoryFetchAtMs = Date.now();
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.LIST, VISITOR_COLLECTION, false);
    adminError = info.error.includes('permission')
      ? 'Veri okuma izni reddedildi (Firestore kuralları).'
      : 'Kullanım verileri alınırken bağlantı hatası oluştu.';
  } finally {
    adminLoading = false;
    emitAdminSummary();
  }
  return computeSummary();
}

export function startAdminAnalyticsMonitor(
  onUpdate: (summary: VisitorAnalyticsSummary) => void,
): void {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) return;

  stopAdminAnalyticsMonitor();
  adminMonitorCallback = onUpdate;

  const db = getDb();
  if (!db) {
    adminError = 'Bulut veritabanı başlatılamadı.';
    emitAdminSummary();
    return;
  }

  // Real-time stream of visitors active in the last 10 minutes
  const liveWindowStart = Date.now() - 10 * 60 * 1000;
  const liveQuery = query(
    collection(db, VISITOR_COLLECTION),
    where('lastSeenAtMs', '>=', liveWindowStart),
  );

  adminMonitorUnsub = onSnapshot(
    liveQuery,
    (snapshot) => {
      const nextLive = new Map<string, AppVisitorDoc>();
      snapshot.forEach((docSnap) => {
        const normalized = normalizeVisitorDoc(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
        );
        if (normalized) nextLive.set(normalized.id, normalized);
      });
      adminRealtimeMap = nextLive;
      emitAdminSummary();
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, VISITOR_COLLECTION, false);
    },
  );

  if (adminTickTimer !== null) window.clearInterval(adminTickTimer);
  adminTickTimer = window.setInterval(() => {
    emitAdminSummary();
  }, 10_000);

  void refreshAdminAnalytics(false);
}

export function stopAdminAnalyticsMonitor(): void {
  if (adminMonitorUnsub) {
    adminMonitorUnsub();
    adminMonitorUnsub = null;
  }
  if (adminTickTimer !== null) {
    window.clearInterval(adminTickTimer);
    adminTickTimer = null;
  }
  adminMonitorCallback = null;
}

export async function fetchLiveActiveBadgeCount(): Promise<number> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) return 0;
  const now = Date.now();
  if (now - badgeFetchLastAtMs < 25_000) {
    return lastBadgeCount;
  }
  const db = getDb();
  if (!db) return lastBadgeCount;
  badgeFetchLastAtMs = now;
  try {
    const activeCutoff = now - ACTIVE_PRESENCE_WINDOW_MS;
    const snap = await getDocs(
      query(
        collection(db, VISITOR_COLLECTION),
        where('lastSeenAtMs', '>=', activeCutoff),
      ),
    );
    const people = new Set<string>();
    snap.forEach((docSnap) => {
      const normalized = normalizeVisitorDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
      if (normalized) {
        adminRealtimeMap.set(normalized.id, normalized);
        people.add(normalized.personKey);
      }
    });
    lastBadgeCount = people.size;
    return lastBadgeCount;
  } catch {
    return lastBadgeCount;
  }
}
