import {
  CLOUDFLARE_STORE_BASE_URL,
  cfStoreRequest,
  getLocalCrossBrowserHardwareKey,
  getLocalDeviceFingerprint,
  getLocalGpuChip,
  getLocalVisitorDeviceId,
  refreshCloudSnapshot,
} from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';
import {
  getBlockedDeviceFallback,
  getLiveStore,
  saveBlockedDevicesFallback,
  type BlockedDeviceFallback,
} from './liveStore.ts';

export interface SessionLoginEntry {
  studentHash: string;
  studentName: string;
  maskedId: string;
  role: 'guest' | 'student' | 'program_admin' | 'admin';
  atMs: number;
}

export interface SessionTabEntry {
  tab: string;
  atMs: number;
}

export interface SessionIpEntry {
  ip: string;
  geoLabel: string;
  region: string;
  postalCode: string;
  timezone: string;
  lat: number | null;
  lon: number | null;
  isp: string;
  asn: string;
  lastSeenAtMs: number;
}

export interface HoneypotEventEntry {
  role: 'admin' | 'program_admin';
  idLast4: string;
  ip: string;
  geoLabel: string;
  device: string;
  browser: string;
  atMs: number;
}

export interface AppVisitorDoc {
  id: string;
  personKey: string;
  prog: '' | 'tr' | 'en';
  role: 'guest' | 'student' | 'program_admin' | 'admin';
  studentHash: string;
  studentName: string;
  maskedId: string;
  last4: string;
  mbu: string;
  lab: string;
  platform: 'ios' | 'android' | 'desktop';
  deviceBrandModel: string;
  osVersion: string;
  browser: string;
  pwa: boolean;
  screen: string;
  lang: 'tr' | 'en';
  tab: 'daily' | 'weekly' | 'food' | 'info' | 'other';
  palette: string;
  themeMode: 'dark' | 'light' | '';
  tabHistory: SessionTabEntry[];
  deviceFp: string;
  hwKey: string;
  gpuChip: string;
  isOnline: boolean;
  inBackground: boolean;
  offlineAtMs: number;
  lastIp: string;
  geoLabel: string;
  region: string;
  postalCode: string;
  timezone: string;
  lat: number | null;
  lon: number | null;
  isp: string;
  asn: string;
  ipHistory: SessionIpEntry[];
  recentLogins: SessionLoginEntry[];
  userAgent: string;
  firstSeenAtMs: number;
  sessionStartedAtMs: number;
  lastSeenAtMs: number;
  visitCount: number;
  lastBlockedHitAtMs: number;
  suspiciousAttempts: number;
  suspiciousLastAtMs: number;
  suspiciousHistory: HoneypotEventEntry[];
}

export interface BlockedDeviceRule {
  deviceId: string;
  deviceLabel: string;
  lastStudentName: string;
  lastMaskedId: string;
  lastIp: string;
  reason: string;
  untilMs: number;
  blockedAtMs: number;
  blockedBy: string;
  linkedIp: string;
  incognitoGuard?: boolean;
  parentDeviceId?: string;
}

export interface BlockedIpRule {
  ip: string;
  reason: string;
  untilMs: number;
  blockedAtMs: number;
  linkedDeviceId: string;
  blockedBy: string;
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
  allVisitors: AppVisitorDoc[];
  suspiciousVisitors: AppVisitorDoc[];
  honeypotAutoBlock: boolean;
  blockedDevices: BlockedDeviceRule[];
  blockedIps: BlockedIpRule[];
  workerPresenceSupported: boolean;
  currentDeviceId: string;
  loading: boolean;
  error: string | null;
}

const ANALYTICS_ROOM_ID = 'sys_analytics_v1';
const ANALYTICS_ROOM_CODE = 'Z9X4K2';
const ANALYTICS_CREATOR_KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
const ANALYTICS_ROOM_READY_LS_KEY = 'inonu_analytics_room_ready_v1';

const VISITOR_FIRST_SEEN_LS_KEY = 'inonu_visitor_first_seen_v1';
const VISITOR_VISITS_LS_KEY = 'inonu_visitor_visits_v1';
const VISITOR_SESSION_COUNTED_KEY = 'inonu_visitor_session_counted_v1';
const VISITOR_LAST_BEAT_LS_KEY = 'inonu_visitor_last_beat_v1';

export const ACTIVE_PRESENCE_WINDOW_MS = 60_000; // 1 minute max stale window if killed without leave beacon
const IS_CONSTRAINED_DEVICE =
  typeof navigator !== 'undefined' &&
  (((navigator.hardwareConcurrency || 8) <= 4) ||
    Number((navigator as unknown as { deviceMemory?: number }).deviceMemory || 8) <= 4);
const HEARTBEAT_INTERVAL_MS = IS_CONSTRAINED_DEVICE ? 40_000 : 25_000; // Adaptive interval for low-end devices without losing online window
const MIN_BEAT_GAP_SAME_SIG_MS = 20_000;
const MIN_BEAT_GAP_SIG_CHANGE_MS = 3_000;
const ADMIN_POLL_INTERVAL_MS = 5_000;

let presenceInitialized = false;
let currentPresenceOnline = true;
let currentPageUnloading = false;
let backgroundBeatTimer: number | null = null;
let lastExitBeaconAtMs = 0;
let cachedPersonHashInput = '';
let cachedDerivedPersonKey = '';
let cachedLastIdentitySig = '';
let heartbeatTimer: number | null = null;
let debouncedBeatTimer: number | null = null;
let lastWriteAtMs = 0;
let lastWriteSig = '';
let roomReadyInMemory = false;
let ensureRoomPromise: Promise<boolean> | null = null;
let workerPresenceSupported = true;

let cachedUaHints: { model: string; platform: string; platformVersion: string } | null = null;
let uaHintsFetchPromise: Promise<{ model: string; platform: string; platformVersion: string } | null> | null = null;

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
    allVisitors: [],
    suspiciousVisitors: [],
    honeypotAutoBlock: false,
    blockedDevices: [],
    blockedIps: [],
    workerPresenceSupported: true,
    currentDeviceId: getCurrentVisitorDeviceId(),
    loading: false,
    error: null,
  };
}

export function getCurrentVisitorDeviceId(): string {
  return getLocalVisitorDeviceId();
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

async function getHighEntropyUaHints(): Promise<{ model: string; platform: string; platformVersion: string } | null> {
  if (cachedUaHints) return cachedUaHints;
  if (uaHintsFetchPromise) return uaHintsFetchPromise;
  const nav = typeof navigator !== 'undefined'
    ? (navigator as Navigator & {
        userAgentData?: {
          platform?: string;
          getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string; platform?: string; platformVersion?: string }>;
        };
      })
    : null;
  if (!nav?.userAgentData?.getHighEntropyValues) {
    return null;
  }
  uaHintsFetchPromise = (async () => {
    try {
      const vals = await nav.userAgentData!.getHighEntropyValues!(['model', 'platform', 'platformVersion']);
      cachedUaHints = {
        model: String(vals?.model || '').trim(),
        platform: String(vals?.platform || nav.userAgentData?.platform || '').trim(),
        platformVersion: String(vals?.platformVersion || '').trim(),
      };
      return cachedUaHints;
    } catch {
      return null;
    } finally {
      uaHintsFetchPromise = null;
    }
  })();
  return uaHintsFetchPromise;
}

function guessIosModelFromScreen(w: number, h: number, dpr: number, isIpad: boolean): string {
  if (isIpad) return 'iPad';
  const sw = Math.min(w, h);
  const sh = Math.max(w, h);
  if (sw === 440 && sh === 956) return 'iPhone 16 Pro Max';
  if (sw === 402 && sh === 874) return 'iPhone 16 Pro';
  if (sw === 430 && sh === 932) return 'iPhone 14/15/16 Pro Max / Plus';
  if (sw === 393 && sh === 852) return 'iPhone 14 Pro / 15 / 16';
  if (sw === 428 && sh === 926) return 'iPhone 12/13 Pro Max / 14 Plus';
  if (sw === 390 && sh === 844) return 'iPhone 12 / 13 / 14';
  if (sw === 414 && sh === 896) return dpr >= 3 ? 'iPhone XS Max / 11 Pro Max' : 'iPhone XR / 11';
  if (sw === 375 && sh === 812) return 'iPhone X / XS / 11 Pro / Mini';
  if (sw === 414 && sh === 736) return 'iPhone 6/7/8 Plus';
  if (sw === 375 && sh === 667) return 'iPhone SE / 6s / 7 / 8';
  return 'iPhone';
}

function detectBrowserName(ua: string): string {
  if (!ua) return 'Bilinmiyor';
  if (/Instagram/i.test(ua)) return 'Instagram Uygulaması';
  if (/WhatsApp/i.test(ua)) return 'WhatsApp WebView';
  if (/CriOS/i.test(ua)) return 'Chrome (iOS)';
  if (/FxiOS/i.test(ua)) return 'Firefox (iOS)';
  if (/EdgiOS|EdgA|Edg\//i.test(ua)) return 'Microsoft Edge';
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/Chrome\//i.test(ua) && !/Edg/i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua) && !/Chrome|Chromium|CriOS/i.test(ua)) return 'Safari';
  return 'Mobil Tarayıcı';
}

async function detectDeviceDetails(): Promise<{
  platform: 'ios' | 'android' | 'desktop';
  deviceBrandModel: string;
  osVersion: string;
  browser: string;
  pwa: boolean;
  screen: string;
  deviceFp: string;
}> {
  const unifiedFp = getLocalDeviceFingerprint();
  if (typeof navigator === 'undefined') {
    return {
      platform: 'desktop',
      deviceBrandModel: 'Masaüstü',
      osVersion: '',
      browser: '',
      pwa: false,
      screen: '',
      deviceFp: unifiedFp,
    };
  }
  const ua = navigator.userAgent || '';
  const w = typeof window !== 'undefined' ? Math.round(window.screen?.width || 0) : 0;
  const h = typeof window !== 'undefined' ? Math.round(window.screen?.height || 0) : 0;
  const dpr = typeof window !== 'undefined' ? Number((window.devicePixelRatio || 1).toFixed(1)) : 1;
  const screen = w && h ? `${w}×${h} @${dpr}x` : '';
  const pwa = isStandalonePwa();
  const browser = detectBrowserName(ua);

  const isIpad = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const isIos = isIpad || /iPhone|iPod/i.test(ua);
  if (isIos) {
    const osMatch = ua.match(/OS (\d+[_.]\d+(?:[_.]\d+)?)/i);
    const osVersion = osMatch ? `iOS ${osMatch[1].replace(/_/g, '.')}` : 'iOS';
    const deviceBrandModel = guessIosModelFromScreen(w, h, dpr, isIpad);
    return {
      platform: 'ios',
      deviceBrandModel,
      osVersion,
      browser,
      pwa,
      screen,
      deviceFp: unifiedFp,
    };
  }

  const isAndroidMobile = /Android/i.test(ua) && /Mobile/i.test(ua);
  const isUnambiguousTv =
    /SMART-?TV|SmartTV|Tizen|Web0S|webOS|NetCast|BRAVIA|Android TV|GoogleTV|SHIELD Android TV|MiTV|AFT[A-Z0-9]|CrKey|Vewd|Vestel|AppleTV|Xbox|PlayStation/i.test(
      ua,
    ) ||
    (!isAndroidMobile && /Hisense|Philips|OLED|QLED/i.test(ua));
  if (isUnambiguousTv) {
    let tvModel = 'Smart TV';
    let tvOs = '';
    if (/Tizen/i.test(ua)) {
      tvModel = 'Samsung Smart TV';
      const tVer = ua.match(/Tizen\s+([\d.]+)/i)?.[1];
      tvOs = tVer ? `Tizen ${tVer}` : 'Tizen';
    } else if (/Web0S|webOS|NetCast/i.test(ua)) {
      tvModel = 'LG Smart TV';
      tvOs = 'webOS';
    } else if (/BRAVIA/i.test(ua)) {
      tvModel = 'Sony Bravia TV';
      tvOs = /Android/i.test(ua) ? 'Android TV' : '';
    } else if (/Vestel/i.test(ua)) {
      tvModel = 'Vestel Smart TV';
    } else if (/Philips/i.test(ua)) {
      tvModel = 'Philips Smart TV';
    } else if (/Hisense/i.test(ua)) {
      tvModel = 'Hisense Smart TV';
    } else if (/Android/i.test(ua) || /GoogleTV/i.test(ua)) {
      tvModel = 'Android TV';
      const aVer = ua.match(/Android\s+([\d.]+)/i)?.[1];
      tvOs = aVer ? `Android TV ${aVer}` : 'Android TV';
    } else if (/AFT[A-Z0-9]/i.test(ua)) {
      tvModel = 'Amazon Fire TV';
    } else if (/AppleTV/i.test(ua)) {
      tvModel = 'Apple TV';
    }
    return {
      platform: 'desktop',
      deviceBrandModel: tvModel,
      osVersion: tvOs,
      browser,
      pwa,
      screen,
      deviceFp: unifiedFp,
    };
  }

  const hints = await getHighEntropyUaHints();
  if (/Android/i.test(ua) || hints?.platform === 'Android') {
    let model = hints?.model || '';
    if (!model) {
      const m = ua.match(/Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build\/|[;)])/i);
      if (m && m[1] && m[1].trim() !== 'K') {
        model = m[1].trim();
      }
    }
    const verFromUa = ua.match(/Android\s+([\d.]+)/i)?.[1] || '';
    const rawHintVer = hints?.platformVersion ? hints.platformVersion.split('.')[0] : '';
    const ver = rawHintVer && Number(rawHintVer) >= 11 ? hints!.platformVersion : verFromUa || hints?.platformVersion || '';
    const osVersion = ver ? `Android ${ver}` : 'Android';
    const deviceBrandModel = model ? model : 'Android Telefon';
    return {
      platform: 'android',
      deviceBrandModel,
      osVersion,
      browser,
      pwa,
      screen,
      deviceFp: unifiedFp,
    };
  }

  let desktopLabel = 'Masaüstü Bilgisayar';
  let osVersion = '';
  if (/Windows NT 10\.0/i.test(ua)) {
    desktopLabel = 'Windows PC';
    osVersion = hints?.platformVersion && Number(hints.platformVersion.split('.')[0]) >= 13 ? 'Windows 11' : 'Windows 10/11';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    desktopLabel = 'Mac';
    const macV = ua.match(/Mac OS X\s+(\d+[._]\d+)/i)?.[1]?.replace(/_/g, '.');
    osVersion = macV ? `macOS ${macV}` : 'macOS';
  } else if (/CrOS/i.test(ua)) {
    desktopLabel = 'Chromebook';
    osVersion = 'ChromeOS';
  } else if (/Linux/i.test(ua)) {
    desktopLabel = 'Linux PC';
    osVersion = 'Linux';
  }

  return {
    platform: 'desktop',
    deviceBrandModel: desktopLabel,
    osVersion,
    browser,
    pwa,
    screen,
    deviceFp: unifiedFp,
  };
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

const VISITOR_TAB_HISTORY_KEY = 'inonu_visitor_tab_history_v1';

function readCurrentPaletteAndTheme(): { palette: string; themeMode: 'dark' | 'light' } {
  if (typeof document === 'undefined') return { palette: 'medical-blue', themeMode: 'light' };
  const fromAttr = String(document.documentElement.dataset.palette || '').trim();
  let palette = fromAttr;
  if (!palette) {
    try {
      const raw = localStorage.getItem('inonu_tip_v1_palette') || localStorage.getItem('palette') || '';
      palette = raw.replace(/^"|"$/g, '').trim();
    } catch {
      // ignore
    }
  }
  const themeMode: 'dark' | 'light' = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  return { palette: (palette || 'medical-blue').slice(0, 32), themeMode };
}

function recordLocalTabHistory(tabKey: string, nowMs: number): SessionTabEntry[] {
  const cleanTab = String(tabKey || 'daily').trim().slice(0, 24) || 'daily';
  let list: SessionTabEntry[] = [];
  try {
    const raw = localStorage.getItem(VISITOR_TAB_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed
          .filter((x) => x && typeof x === 'object' && typeof x.tab === 'string')
          .map((x) => ({ tab: String(x.tab).slice(0, 24), atMs: Math.max(0, Math.floor(Number(x.atMs) || 0)) }))
          .slice(0, 12);
      }
    }
  } catch {
    list = [];
  }
  const latest = list[0];
  if (!latest || latest.tab !== cleanTab || nowMs - latest.atMs > 5 * 60_000) {
    list = [{ tab: cleanTab, atMs: nowMs }, ...list].slice(0, 12);
    try {
      localStorage.setItem(VISITOR_TAB_HISTORY_KEY, JSON.stringify(list));
    } catch {
      // ignore storage quota
    }
  }
  return list;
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
          { method: 'GET', admin: true, timeoutMs: 8_000, silentNotFound: true },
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

export function sendVisitorLeaveBeacon(reason = 'leave'): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  currentPageUnloading = true;
  if (backgroundBeatTimer !== null) {
    window.clearTimeout(backgroundBeatTimer);
    backgroundBeatTimer = null;
  }
  if (!currentPresenceOnline && now - lastExitBeaconAtMs < 1_200) return;
  currentPresenceOnline = false;
  lastExitBeaconAtMs = now;
  lastWriteAtMs = 0;
  try {
    localStorage.removeItem(VISITOR_LAST_BEAT_LS_KEY);
  } catch {
    // ignore storage errors
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const visitorId = getLocalVisitorDeviceId();
  if (!visitorId) return;

  const fp = getLocalDeviceFingerprint();
  const hw = getLocalCrossBrowserHardwareKey();
  const gpu = getLocalGpuChip();
  const qs = [`deviceId=${encodeURIComponent(visitorId)}`];
  if (fp) qs.push(`fp=${encodeURIComponent(fp)}`);
  if (hw) qs.push(`hw=${encodeURIComponent(hw)}`);
  if (gpu) qs.push(`gpu=${encodeURIComponent(gpu)}`);

  const url = `${CLOUDFLARE_STORE_BASE_URL}api/store/presence/leave?${qs.join('&')}`;
  const bodyStr = JSON.stringify({
    deviceId: visitorId,
    fp,
    hw,
    gpu,
    reason,
    atMs: now,
  });

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([bodyStr], { type: 'text/plain;charset=UTF-8' });
      if (navigator.sendBeacon(url, blob)) {
        return;
      }
    }
  } catch {
    // fallback to keepalive fetch
  }

  try {
    void fetch(url, {
      method: 'POST',
      keepalive: true,
      mode: 'cors',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: bodyStr,
    }).catch(() => {});
  } catch {
    // ignore unload fetch errors
  }
}

export async function sendVisitorHeartbeat(forceSigChange = false, forceOnlineReturn = false): Promise<void> {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (currentPageUnloading) return;

  const bridge = getBridge();
  if (!bridge) return;
  const bridgeState = bridge.getState();
  const session = bridge.getSession();
  const visitorId = getLocalVisitorDeviceId();
  const personKey = await derivePersonKey(visitorId, session?.hash || '');
  const dev = await detectDeviceDetails();
  const hwKey = getLocalCrossBrowserHardwareKey();
  const gpuChip = getLocalGpuChip();

  const rawProg = String(session?.prog || bridgeState?.lang || '').toLowerCase();
  const prog: '' | 'tr' | 'en' = rawProg === 'en' ? 'en' : rawProg === 'tr' ? 'tr' : '';
  const role: AppVisitorDoc['role'] = session?.isAdmin
    ? 'admin'
    : session?.isProgramAdmin
      ? 'program_admin'
      : session?.hash
        ? 'student'
        : 'guest';
  const lang: 'tr' | 'en' = bridgeState?.lang === 'en' ? 'en' : 'tr';
  const rawActiveTab = String(bridgeState?.activeTab || 'daily').trim().toLowerCase();
  const tab = normalizeTab(rawActiveTab);
  const { palette, themeMode } = readCurrentPaletteAndTheme();
  const mbu = String(bridgeState?.myMbuGroup || '').trim().toUpperCase();
  const lab = String(bridgeState?.myLabGroup || '').trim();
  const studentHash = String(session?.hash || '').trim().toLowerCase();
  const studentName = String(session?.name || '').trim();
  const last4 = String(session?.last4 || '').trim();
  const maskedId = last4 ? `•••••••${last4}` : '';
  const inBackground = typeof document !== 'undefined' && document.visibilityState === 'hidden';

  const identitySig = `${studentHash}|${studentName}|${role}`;
  const identityChanged = cachedLastIdentitySig !== '' && cachedLastIdentitySig !== identitySig;
  cachedLastIdentitySig = identitySig;

  const sig = `${personKey}|${studentHash}|${studentName}|${prog}|${role}|${mbu}|${lab}|${rawActiveTab}|${palette}|${themeMode}|${lang}|${dev.deviceBrandModel}|${inBackground ? 'bg' : 'fg'}`;
  const now = Date.now();
  const storedBeat = readCrossTabLastBeat();
  const isFirstBeatInPage = lastWriteAtMs === 0;
  const latestTs = isFirstBeatInPage ? storedBeat.ts : Math.max(lastWriteAtMs, storedBeat.ts);
  const latestSig = isFirstBeatInPage ? storedBeat.sig : (lastWriteSig || storedBeat.sig);
  const elapsed = now - latestTs;
  const bypassThrottle = identityChanged || forceOnlineReturn || !currentPresenceOnline;

  if (!bypassThrottle) {
    if (isFirstBeatInPage) {
      if (latestSig === sig && elapsed < 6_000) return;
    } else if (latestSig === sig && elapsed < MIN_BEAT_GAP_SAME_SIG_MS) {
      return;
    } else if (forceSigChange && latestSig !== sig && elapsed < MIN_BEAT_GAP_SIG_CHANGE_MS) {
      if (debouncedBeatTimer === null) {
        debouncedBeatTimer = window.setTimeout(() => {
          debouncedBeatTimer = null;
          void sendVisitorHeartbeat(false);
        }, MIN_BEAT_GAP_SIG_CHANGE_MS - elapsed + 120);
      }
      return;
    }
  }

  if (debouncedBeatTimer !== null) {
    window.clearTimeout(debouncedBeatTimer);
    debouncedBeatTimer = null;
  }

  currentPresenceOnline = true;
  lastWriteAtMs = now;
  lastWriteSig = sig;
  writeCrossTabLastBeat(now, sig);

  const tabHistory = recordLocalTabHistory(rawActiveTab, now);

  const payload = {
    deviceId: visitorId,
    id: visitorId,
    personKey,
    prog,
    role,
    studentHash,
    studentName,
    maskedId,
    last4,
    mbu,
    lab,
    platform: dev.platform,
    deviceBrandModel: dev.deviceBrandModel,
    osVersion: dev.osVersion,
    browser: dev.browser,
    pwa: dev.pwa,
    screen: dev.screen,
    deviceFp: dev.deviceFp,
    hwKey,
    gpuChip,
    isOnline: true,
    inBackground,
    lang,
    tab,
    palette,
    themeMode,
    tabHistory,
    firstSeenAtMs: getFirstSeenAtMs(),
    lastSeenAtMs: now,
    visitCount: getAndBumpVisitCount(),
  };

  if (workerPresenceSupported) {
    const res = await cfStoreRequest('presence/beat', {
      method: 'POST',
      body: payload,
      admin: Boolean(session?.isAdmin),
      timeoutMs: 8_000,
      silentNotFound: true,
    });
    if (res.ok) {
      workerPresenceSupported = true;
      const body = res.data as { remoteCommand?: RemoteDeviceCommand | null } | null;
      if (body?.remoteCommand) {
        void handleIncomingRemoteCommand(visitorId, body.remoteCommand);
      }
      return;
    }
    if (res.status !== 404) {
      return;
    }
    workerPresenceSupported = false;
  }

  // Fallback to legacy sys_analytics_v1 only when Worker hasn't been redeployed yet (HTTP 404)
  const ready = await ensureAnalyticsStoreExists(false);
  if (!ready) return;

  let res = await cfStoreRequest(`study-rooms/${ANALYTICS_ROOM_ID}/members/${visitorId}`, {
    method: 'PUT',
    body: payload,
    timeoutMs: 8_000,
    silentNotFound: true,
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

export interface RemoteDeviceCommand {
  id: string;
  type: 'reload' | 'alert' | 'logout';
  message?: string;
  title?: string;
  createdAtMs?: number;
}

const HANDLED_REMOTE_CMD_KEY = 'inonu_handled_remote_cmd_id_v1';

function showRemoteAdminMessageModal(title: string, message: string): void {
  if (typeof document === 'undefined') return;
  document.getElementById('inonuRemoteMsgOverlay')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'inonuRemoteMsgOverlay';
  overlay.className =
    'fixed inset-0 z-[180] bg-black/40 backdrop-blur-md ios-safe-modal flex items-center justify-center p-4';
  const safeTitle = title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c] || c));
  const safeMsg = message.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c] || c));
  overlay.innerHTML = `
    <div role="dialog" aria-modal="true" class="ios-glass rounded-3xl max-w-sm w-full p-5 space-y-3 shadow-2xl border border-blue-500/25">
      <div class="flex items-center gap-2.5">
        <span class="w-8 h-8 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"></path></svg>
        </span>
        <h3 class="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">${safeTitle || 'Yönetici Mesajı'}</h3>
      </div>
      <p class="text-xs sm:text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">${safeMsg}</p>
      <div class="pt-1 flex justify-end">
        <button id="btnCloseRemoteAdminMsg" type="button" class="ios-press vibrant-cta-btn px-4 py-1.5 rounded-full text-xs font-bold">Tamam</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('#btnCloseRemoteAdminMsg')?.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

async function handleIncomingRemoteCommand(deviceId: string, cmd: RemoteDeviceCommand): Promise<void> {
  if (!cmd || !cmd.id) return;
  try {
    if (sessionStorage.getItem(HANDLED_REMOTE_CMD_KEY) === cmd.id) return;
    sessionStorage.setItem(HANDLED_REMOTE_CMD_KEY, cmd.id);
  } catch {
    // ignore storage errors
  }

  // Acknowledge immediately so the command never fires twice
  await cfStoreRequest('presence/command-ack', {
    method: 'POST',
    body: { deviceId, commandId: cmd.id },
    timeoutMs: 6_000,
    silentNotFound: true,
  }).catch(() => {});

  if (cmd.type === 'reload') {
    const hardReset = (window as unknown as { __INONU_HARD_RESET_AND_RELOAD__?: (b?: boolean) => void }).__INONU_HARD_RESET_AND_RELOAD__;
    if (typeof hardReset === 'function') {
      hardReset(true);
    } else {
      window.location.reload();
    }
    return;
  }

  if (cmd.type === 'alert') {
    const msg = String(cmd.message || '').trim();
    if (msg) {
      getBridge()?.triggerHaptic('selection');
      showRemoteAdminMessageModal(String(cmd.title || 'Yönetici Mesajı'), msg);
    }
  }
}

export async function sendRemoteDeviceCommand(
  deviceId: string,
  type: 'reload' | 'alert',
  message = '',
): Promise<{ ok: boolean; error?: string }> {
  const cleanId = String(deviceId || '').trim();
  if (!cleanId) return { ok: false, error: 'Geçersiz cihaz ID.' };
  const res = await cfStoreRequest('presence/command', {
    method: 'POST',
    admin: true,
    body: {
      deviceId: cleanId,
      type,
      message: String(message || '').trim().slice(0, 400),
    },
    timeoutMs: 10_000,
  });
  if (!res.ok) {
    return { ok: false, error: res.error || 'Komut gönderilemedi.' };
  }
  return { ok: true };
}

export async function checkDeviceBlockStatusNow(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return Boolean(getBlockedDeviceFallback(getLocalVisitorDeviceId()));
  }
  const session = getBridge()?.getSession();
  const res = await cfStoreRequest<{ blocked?: boolean }>('presence/status', {
    method: 'GET',
    admin: Boolean(session?.isAdmin),
    timeoutMs: 7_000,
    silentNotFound: true,
  });
  if (res.ok && res.data) {
    workerPresenceSupported = true;
    return Boolean(res.data.blocked);
  }
  await refreshCloudSnapshot().catch(() => null);
  return Boolean(getBlockedDeviceFallback(getLocalVisitorDeviceId()));
}

export function initPresenceAnalytics(): void {
  if (presenceInitialized || typeof window === 'undefined') return;
  presenceInitialized = true;

  if (getBridge()) {
    window.setTimeout(() => {
      void sendVisitorHeartbeat(false, true);
    }, 150);
  } else {
    window.setTimeout(() => {
      void sendVisitorHeartbeat(false, true);
    }, 900);
  }

  if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
  heartbeatTimer = window.setInterval(() => {
    if (!currentPageUnloading) {
      void sendVisitorHeartbeat(false);
    }
  }, HEARTBEAT_INTERVAL_MS);

  // Keeping the app open in background MUST NOT drop it from Active sessions; only actual page unload/exit sends leave!
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (backgroundBeatTimer !== null) window.clearTimeout(backgroundBeatTimer);
      backgroundBeatTimer = window.setTimeout(() => {
        backgroundBeatTimer = null;
        if (!currentPageUnloading && document.visibilityState === 'hidden') {
          void sendVisitorHeartbeat(true, false);
        }
      }, 450);
    } else if (document.visibilityState === 'visible') {
      currentPageUnloading = false;
      if (backgroundBeatTimer !== null) {
        window.clearTimeout(backgroundBeatTimer);
        backgroundBeatTimer = null;
      }
      void sendVisitorHeartbeat(true, true);
    }
  });

  window.addEventListener('pagehide', () => {
    sendVisitorLeaveBeacon('pagehide');
  });

  window.addEventListener('beforeunload', () => {
    sendVisitorLeaveBeacon('beforeunload');
  });

  window.addEventListener('pageshow', () => {
    currentPageUnloading = false;
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      void sendVisitorHeartbeat(false, true);
    }
  });

  window.addEventListener('inonu-bridge-ready', () => {
    void sendVisitorHeartbeat(true);
  });

  window.addEventListener('inonu-auth-ready', () => {
    window.setTimeout(() => {
      void sendVisitorHeartbeat(true);
    }, 120);
  });

  window.addEventListener('inonu-cloud-synced', () => {
    void sendVisitorHeartbeat(true);
  });

  window.addEventListener('inonu-tab-changed', () => {
    void sendVisitorHeartbeat(true);
  });

  window.addEventListener('inonu-ui-sync', () => {
    void sendVisitorHeartbeat(true);
  });
}

function normalizeRole(raw: unknown): AppVisitorDoc['role'] {
  if (raw === 'admin') return 'admin';
  if (raw === 'program_admin') return 'program_admin';
  if (raw === 'student') return 'student';
  return 'guest';
}

function normalizeMemberVisitor(raw: Record<string, unknown>): AppVisitorDoc | null {
  const id = String(raw.id || raw.memberKey || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const personKey = String(raw.personKey || '').trim().toLowerCase();
  const validPersonKey = /^[sd]_[a-f0-9]{16,32}$/.test(personKey) ? personKey : `d_${id.slice(0, 24)}`;
  const prog: '' | 'tr' | 'en' = raw.prog === 'en' ? 'en' : raw.prog === 'tr' ? 'tr' : '';
  const role = normalizeRole(raw.role);
  const platform: AppVisitorDoc['platform'] =
    raw.platform === 'ios' ? 'ios' : raw.platform === 'android' ? 'android' : 'desktop';
  const lang: 'tr' | 'en' = raw.lang === 'en' ? 'en' : 'tr';
  const tab = normalizeTab(typeof raw.tab === 'string' ? raw.tab : undefined);
  const lastSeenAtMs = Math.max(0, Math.floor(Number(raw.lastSeenAtMs || raw.updatedAtMs || 0)));
  const firstSeenAtMs = Math.max(0, Math.floor(Number(raw.firstSeenAtMs || lastSeenAtMs || 0)));
  const sessionStartedAtMs = Math.max(0, Math.floor(Number(raw.sessionStartedAtMs || lastSeenAtMs || 0)));
  const visitCount = Math.max(1, Math.min(1_000_000, Math.floor(Number(raw.visitCount) || 1)));

  const parseOptCoord = (val: unknown, limit: number): number | null => {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    if (!Number.isFinite(n) || Math.abs(n) > limit) return null;
    return Number(n.toFixed(5));
  };

  const ipHistory: SessionIpEntry[] = Array.isArray(raw.ipHistory)
    ? raw.ipHistory
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => {
          const xLat = parseOptCoord(x.lat, 90);
          const xLon = parseOptCoord(x.lon, 180);
          const validPair = xLat !== null && xLon !== null && (xLat !== 0 || xLon !== 0);
          return {
            ip: String(x.ip || '').trim().slice(0, 64),
            geoLabel: String(x.geoLabel || '').trim().slice(0, 120),
            region: String(x.region || '').trim().slice(0, 60),
            postalCode: String(x.postalCode || '').trim().slice(0, 20),
            timezone: String(x.timezone || '').trim().slice(0, 60),
            lat: validPair ? xLat : null,
            lon: validPair ? xLon : null,
            isp: String(x.isp || '').trim().slice(0, 100),
            asn: String(x.asn || '').trim().slice(0, 24),
            lastSeenAtMs: Math.max(0, Math.floor(Number(x.lastSeenAtMs) || 0)),
          };
        })
        .filter((x) => Boolean(x.ip))
        .slice(0, 5)
    : [];

  const recentLogins: SessionLoginEntry[] = Array.isArray(raw.recentLogins)
    ? raw.recentLogins
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          studentHash: String(x.studentHash || '').trim().toLowerCase(),
          studentName: String(x.studentName || '').trim().slice(0, 100),
          maskedId: String(x.maskedId || '').trim().slice(0, 32),
          role: normalizeRole(x.role),
          atMs: Math.max(0, Math.floor(Number(x.atMs) || 0)),
        }))
        .filter((x) => Boolean(x.studentName || x.studentHash))
        .slice(0, 5)
    : [];

  const last4 = String(raw.last4 || '').trim().slice(0, 6);
  const maskedId = String(raw.maskedId || (last4 ? `•••••••${last4}` : '')).trim().slice(0, 32);
  const topLat = parseOptCoord(raw.lat, 90);
  const topLon = parseOptCoord(raw.lon, 180);
  const hasTopCoords = topLat !== null && topLon !== null && (topLat !== 0 || topLon !== 0);

    const suspiciousHistory: HoneypotEventEntry[] = Array.isArray(raw.suspiciousHistory)
      ? raw.suspiciousHistory
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map((x) => ({
            role: x.role === 'program_admin' ? ('program_admin' as const) : ('admin' as const),
            idLast4: String(x.idLast4 || '').slice(-4),
            ip: String(x.ip || '').trim().slice(0, 64),
            geoLabel: String(x.geoLabel || '').trim().slice(0, 120),
            device: String(x.device || '').trim().slice(0, 120),
            browser: String(x.browser || '').trim().slice(0, 64),
            atMs: Math.max(0, Math.floor(Number(x.atMs) || 0)),
          }))
          .slice(0, 10)
      : [];

  return {
    id,
    personKey: validPersonKey,
    prog,
    role,
    studentHash: String(raw.studentHash || '').trim().toLowerCase(),
    studentName: String(raw.studentName || '').trim().slice(0, 100),
    maskedId,
    last4,
    mbu: String(raw.mbu || '').trim().toUpperCase().slice(0, 6),
    lab: String(raw.lab || '').trim().slice(0, 4),
    platform,
    deviceBrandModel: String(raw.deviceBrandModel || '').trim().slice(0, 120),
    osVersion: String(raw.osVersion || '').trim().slice(0, 48),
    browser: String(raw.browser || '').trim().slice(0, 64),
    pwa: Boolean(raw.pwa),
    screen: String(raw.screen || '').trim().slice(0, 32),
    lang,
    tab,
    palette: String(raw.palette || '').trim().slice(0, 32),
    themeMode: raw.themeMode === 'dark' ? 'dark' : raw.themeMode === 'light' ? 'light' : '',
    tabHistory: Array.isArray(raw.tabHistory) && raw.tabHistory.length > 0
      ? raw.tabHistory
          .filter((x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map((x) => ({
            tab: String(x.tab || 'other').trim().slice(0, 24),
            atMs: Math.max(0, Math.floor(Number(x.atMs) || 0)),
          }))
          .filter((x) => x.atMs > 0)
          .slice(0, 12)
      : lastSeenAtMs > 0
        ? [{ tab, atMs: lastSeenAtMs }]
        : [],
    deviceFp: String(raw.deviceFp || '').trim().slice(0, 32),
    hwKey: String(raw.hwKey || '').trim().slice(0, 32),
    gpuChip: String(raw.gpuChip || '').trim().slice(0, 32),
    isOnline: raw.isOnline !== false,
    inBackground: Boolean(raw.inBackground),
    offlineAtMs: Math.max(0, Math.floor(Number(raw.offlineAtMs) || 0)),
    lastIp: String(raw.lastIp || '').trim().slice(0, 64),
    geoLabel: String(raw.geoLabel || '').trim().slice(0, 120),
    region: String(raw.region || '').trim().slice(0, 60),
    postalCode: String(raw.postalCode || '').trim().slice(0, 20),
    timezone: String(raw.timezone || '').trim().slice(0, 60),
    lat: hasTopCoords ? topLat : null,
    lon: hasTopCoords ? topLon : null,
    isp: String(raw.isp || '').trim().slice(0, 100),
    asn: String(raw.asn || '').trim().slice(0, 24),
    ipHistory,
    recentLogins,
    userAgent: String(raw.userAgent || '').trim().slice(0, 260),
    firstSeenAtMs,
    sessionStartedAtMs,
    lastSeenAtMs,
    visitCount,
    lastBlockedHitAtMs: Math.max(0, Math.floor(Number(raw.lastBlockedHitAtMs) || 0)),
    suspiciousAttempts: Math.max(0, Math.floor(Number(raw.suspiciousAttempts) || 0)),
    suspiciousLastAtMs: Math.max(0, Math.floor(Number(raw.suspiciousLastAtMs) || 0)),
    suspiciousHistory,
  };
}

function normalizeBlockedDeviceList(raw: unknown): BlockedDeviceRule[] {
  if (!Array.isArray(raw)) return [];
  const now = Date.now();
  const out: BlockedDeviceRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const deviceId = String(d.deviceId || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(deviceId)) continue;
    const untilMs = Math.max(0, Math.floor(Number(d.untilMs) || 0));
    if (untilMs > 0 && now >= untilMs) continue;
    out.push({
      deviceId,
      deviceLabel: String(d.deviceLabel || '').trim().slice(0, 120),
      lastStudentName: String(d.lastStudentName || '').trim().slice(0, 100),
      lastMaskedId: String(d.lastMaskedId || '').trim().slice(0, 32),
      lastIp: String(d.lastIp || '').trim().slice(0, 64),
      reason: String(d.reason || '').trim().slice(0, 240),
      untilMs,
      blockedAtMs: Math.max(0, Math.floor(Number(d.blockedAtMs) || 0)),
      blockedBy: String(d.blockedBy || '').trim().slice(0, 80),
      linkedIp: String(d.linkedIp || '').trim().slice(0, 64),
      incognitoGuard: d.incognitoGuard !== false,
      parentDeviceId: String(d.parentDeviceId || '').trim().toLowerCase(),
    });
  }
  out.sort((a, b) => b.blockedAtMs - a.blockedAtMs);
  return out;
}

function normalizeBlockedIpList(raw: unknown): BlockedIpRule[] {
  if (!Array.isArray(raw)) return [];
  const now = Date.now();
  const out: BlockedIpRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const ip = String(d.ip || '').trim().slice(0, 64);
    if (!ip) continue;
    const untilMs = Math.max(0, Math.floor(Number(d.untilMs) || 0));
    if (untilMs > 0 && now >= untilMs) continue;
    out.push({
      ip,
      reason: String(d.reason || '').trim().slice(0, 240),
      untilMs,
      blockedAtMs: Math.max(0, Math.floor(Number(d.blockedAtMs) || 0)),
      linkedDeviceId: String(d.linkedDeviceId || '').trim().toLowerCase(),
      blockedBy: String(d.blockedBy || '').trim().slice(0, 80),
    });
  }
  out.sort((a, b) => b.blockedAtMs - a.blockedAtMs);
  return out;
}

function computeSummaryFromVisitors(
  allDocs: AppVisitorDoc[],
  blockedDevices: BlockedDeviceRule[],
  blockedIps: BlockedIpRule[],
  nowMs = Date.now(),
  honeypotAutoBlock = false,
): VisitorAnalyticsSummary {
  const activeCutoff = nowMs - ACTIVE_PRESENCE_WINDOW_MS;
  const trOffsetMs = 3 * 60 * 60 * 1000;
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
    if (item.isOnline !== false && item.lastSeenAtMs >= activeCutoff) {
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
    else if (person.role === 'admin' || person.role === 'program_admin') activeAdminsNow += 1;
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

  const suspiciousVisitors = sorted
    .filter((v) => v.suspiciousAttempts > 0)
    .sort((a, b) => (b.suspiciousLastAtMs || b.lastSeenAtMs) - (a.suspiciousLastAtMs || a.lastSeenAtMs));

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
    recentActiveVisitors: activeDevices,
    allVisitors: sorted,
    suspiciousVisitors,
    honeypotAutoBlock,
    blockedDevices,
    blockedIps,
    workerPresenceSupported,
    currentDeviceId: getLocalVisitorDeviceId(),
    loading: adminLoading,
    error: adminError,
  };
}

function getCurrentSummaryWithStatus(): VisitorAnalyticsSummary {
  return {
    ...lastSummary,
    workerPresenceSupported,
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
  if (!force && adminLastFetchAtMs > 0 && now - adminLastFetchAtMs < 3_000 && !adminError) {
    emitAdminSummary();
    return getCurrentSummaryWithStatus();
  }

  adminLoading = true;
  adminError = null;
  emitAdminSummary();

  try {
    const adminRes = await cfStoreRequest<{
      ok?: boolean;
      sessions?: Record<string, unknown>[];
      blockedDevices?: Record<string, unknown>[];
      blockedIps?: Record<string, unknown>[];
      honeypotAutoBlock?: boolean;
      serverTimeMs?: number;
    }>('presence/admin', {
      method: 'GET',
      admin: true,
      timeoutMs: 10_000,
      silentNotFound: true,
    });

    if (adminRes.ok && adminRes.data) {
      workerPresenceSupported = true;
      const sessions: AppVisitorDoc[] = [];
      for (const s of adminRes.data.sessions || []) {
        if (!s || typeof s !== 'object') continue;
        const doc = normalizeMemberVisitor(s);
        if (doc) sessions.push(doc);
      }
      const bDevices = normalizeBlockedDeviceList(adminRes.data.blockedDevices);
      const bIps = normalizeBlockedIpList(adminRes.data.blockedIps);
      lastSummary = computeSummaryFromVisitors(
        sessions,
        bDevices,
        bIps,
        Number(adminRes.data.serverTimeMs) || Date.now(),
        Boolean(adminRes.data.honeypotAutoBlock),
      );
      adminLastFetchAtMs = Date.now();
      adminError = null;
      lastBadgeCount = lastSummary.activePeopleNow;
    } else if (adminRes.status === 404) {
      // Legacy Worker fallback
      workerPresenceSupported = false;
      const legacyRes = await cfStoreRequest<{
        ok?: boolean;
        exists?: boolean;
        members?: Record<string, unknown>[];
      }>(`study-rooms/${ANALYTICS_ROOM_ID}`, {
        method: 'GET',
        admin: true,
        timeoutMs: 10_000,
        silentNotFound: true,
      });
      if (legacyRes.ok && legacyRes.data) {
        const list: AppVisitorDoc[] = [];
        for (const m of legacyRes.data.members || []) {
          if (!m || typeof m !== 'object') continue;
          const doc = normalizeMemberVisitor(m);
          if (doc) list.push(doc);
        }
        const fbMap = getLiveStore().blockedDevicesFallback;
        const bDevices: BlockedDeviceRule[] = Object.values(fbMap).map((x) => ({
          ...x,
          linkedIp: '',
        }));
        lastSummary = computeSummaryFromVisitors(list, bDevices, [], Date.now());
        adminLastFetchAtMs = Date.now();
        adminError = null;
        lastBadgeCount = lastSummary.activePeopleNow;
      } else {
        adminError = legacyRes.status === 401
          ? 'Yönetici doğrulaması gerekiyor. Yönetici şifrenizle tekrar giriş yapın.'
          : 'Cloudflare R2 kullanım verileri alınırken bağlantı hatası oluştu.';
      }
    } else if (adminRes.status === 401) {
      adminError = 'Yönetici doğrulaması gerekiyor. Yönetici şifrenizle yeniden giriş yapın.';
    } else {
      adminError = 'Cloudflare R2 oturum verileri alınırken bağlantı hatası oluştu.';
    }
  } finally {
    adminLoading = false;
    emitAdminSummary();
  }

  return getCurrentSummaryWithStatus();
}

export async function manageDeviceOrIpBlock(input: {
  action: 'block_device' | 'unblock_device' | 'block_ip' | 'unblock_ip';
  deviceId?: string;
  deviceFp?: string;
  hwKey?: string;
  gpuChip?: string;
  ip?: string;
  incognitoGuard?: boolean;
  alsoBlockIp?: boolean;
  alsoUnblockIp?: boolean;
  reason?: string;
  untilMs?: number;
  deviceLabel?: string;
  lastStudentName?: string;
  lastMaskedId?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) {
    return { ok: false, error: 'Bu işlem için Yönetici yetkisi gerekiyor.' };
  }
  const actorName = bridge.getSession()?.name || 'Yönetici';
  const myDeviceId = getLocalVisitorDeviceId();
  if ((input.action === 'block_device') && input.deviceId && input.deviceId.toLowerCase() === myDeviceId) {
    return { ok: false, error: 'Güvenlik: Kendi kullandığınız cihazı engelleyemezsiniz.' };
  }

  const res = await cfStoreRequest<{
    ok?: boolean;
    error?: string;
    blockedDevices?: Record<string, unknown>[];
    blockedIps?: Record<string, unknown>[];
  }>('presence/block', {
    method: 'POST',
    body: { ...input, actorName },
    admin: true,
    timeoutMs: 10_000,
    silentNotFound: true,
  });

  if (res.ok) {
    workerPresenceSupported = true;
    await refreshAdminAnalytics(true);
    return { ok: true };
  }

  if (res.data?.error === 'SELF_BLOCK_PREVENTED') {
    return { ok: false, error: 'Güvenlik: Kendi aktif cihazınızı veya IP adresinizi engelleyemezsiniz.' };
  }
  if (res.status === 401) {
    return { ok: false, error: 'Yönetici doğrulaması başarısız.' };
  }

  // Fallback for old Worker (HTTP 404) on device block/unblock
  if (res.status === 404) {
    workerPresenceSupported = false;
    if (input.action === 'block_ip' || input.action === 'unblock_ip') {
      return { ok: false, error: 'IP bazlı engelleme için güncellenmiş Cloudflare Worker kodunu yükleyin.' };
    }
    const cleanId = String(input.deviceId || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(cleanId)) {
      return { ok: false, error: 'Geçersiz cihaz kimliği.' };
    }
    const nextMap: Record<string, BlockedDeviceFallback> = { ...getLiveStore().blockedDevicesFallback };
    if (input.action === 'block_device') {
      nextMap[cleanId] = {
        deviceId: cleanId,
        deviceLabel: String(input.deviceLabel || '').slice(0, 120),
        lastStudentName: String(input.lastStudentName || '').slice(0, 100),
        lastMaskedId: String(input.lastMaskedId || '').slice(0, 32),
        lastIp: String(input.ip || '').slice(0, 64),
        reason: String(input.reason || '').slice(0, 240),
        untilMs: Math.max(0, Math.floor(Number(input.untilMs) || 0)),
        blockedAtMs: Date.now(),
        blockedBy: actorName,
      };
    } else if (input.action === 'unblock_device') {
      delete nextMap[cleanId];
    }
    const ok = await saveBlockedDevicesFallback(nextMap);
    if (!ok) {
      return { ok: false, error: 'Cihaz engeli kaydedilemedi.' };
    }
    await refreshAdminAnalytics(true);
    return { ok: true };
  }

  return { ok: false, error: res.data?.error || 'Engelleme işlemi tamamlanamadı.' };
}

export async function reportHoneypotAttempt(input: {
  attemptedRole: 'admin' | 'program_admin';
  attemptedIdLast4?: string;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try {
    const visitorId = getLocalVisitorDeviceId();
    if (!visitorId) return;
    const dev = await detectDeviceDetails();
    await cfStoreRequest('presence/honeypot', {
      method: 'POST',
      body: {
        deviceId: visitorId,
        fp: dev.deviceFp,
        hwKey: getLocalCrossBrowserHardwareKey(),
        gpuChip: getLocalGpuChip(),
        platform: dev.platform,
        deviceBrandModel: dev.deviceBrandModel,
        osVersion: dev.osVersion,
        browser: dev.browser,
        screen: dev.screen,
        attemptedRole: input.attemptedRole,
        attemptedIdLast4: String(input.attemptedIdLast4 || '').slice(-4),
      },
      timeoutMs: 8_000,
      silentNotFound: true,
    });
  } catch {
    // Silent trap
  }
}

export async function manageHoneypotAdmin(
  input: { action: 'set_auto_block'; enabled: boolean } | { action: 'clear_device_alert'; deviceId: string },
): Promise<{ ok: boolean; honeypotAutoBlock?: boolean; error?: string }> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) {
    return { ok: false, error: 'Bu işlem için Yönetici yetkisi gerekiyor.' };
  }
  const res = await cfStoreRequest<{ ok?: boolean; honeypotAutoBlock?: boolean; error?: string }>(
    'presence/honeypot-admin',
    {
      method: 'POST',
      body: input,
      admin: true,
      timeoutMs: 8_000,
      silentNotFound: true,
    },
  );
  if (res.ok) {
    workerPresenceSupported = true;
    await refreshAdminAnalytics(true);
    return { ok: true, honeypotAutoBlock: Boolean(res.data?.honeypotAutoBlock) };
  }
  if (res.status === 404) {
    return { ok: false, error: 'Tuzak Radar ayarları için güncel Worker kodunu yayınlayın.' };
  }
  return { ok: false, error: res.data?.error || 'Tuzak ayarı güncellenemedi.' };
}

export async function deleteSessionHistoryItem(deviceId: string): Promise<{ ok: boolean; error?: string }> {
  const cleanId = String(deviceId || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(cleanId)) {
    return { ok: false, error: 'Geçersiz cihaz kimliği.' };
  }
  const res = await cfStoreRequest(`presence/sessions/${encodeURIComponent(cleanId)}`, {
    method: 'DELETE',
    admin: true,
    timeoutMs: 8_000,
    silentNotFound: true,
  });
  if (res.ok) {
    await refreshAdminAnalytics(true);
    return { ok: true };
  }
  if (res.status === 404) {
    return { ok: false, error: 'Geçmiş kaydı silmek için güncel Worker kodunu yükleyin.' };
  }
  return { ok: false, error: 'Oturum kaydı silinemedi.' };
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
  if (now - badgeFetchLastAtMs < 8_000) {
    return lastBadgeCount;
  }
  badgeFetchLastAtMs = now;
  const adminRes = await cfStoreRequest<{
    ok?: boolean;
    sessions?: Record<string, unknown>[];
  }>('presence/admin', {
    method: 'GET',
    admin: true,
    timeoutMs: 8_000,
    silentNotFound: true,
  });

  if (adminRes.ok && Array.isArray(adminRes.data?.sessions)) {
    workerPresenceSupported = true;
    const activeCutoff = Date.now() - ACTIVE_PRESENCE_WINDOW_MS;
    const activePeople = new Set<string>();
    for (const s of adminRes.data.sessions) {
      if (!s || typeof s !== 'object') continue;
      const doc = normalizeMemberVisitor(s);
      if (doc && doc.isOnline !== false && doc.lastSeenAtMs >= activeCutoff) {
        activePeople.add(doc.personKey);
      }
    }
    lastBadgeCount = activePeople.size;
    return lastBadgeCount;
  }

  if (adminRes.status === 404) {
    workerPresenceSupported = false;
    const res = await cfStoreRequest<{
      ok?: boolean;
      members?: Record<string, unknown>[];
    }>(`study-rooms/${ANALYTICS_ROOM_ID}`, {
      method: 'GET',
      admin: true,
      timeoutMs: 8_000,
      silentNotFound: true,
    });
    if (res.ok && res.data?.members) {
      const activeCutoff = Date.now() - ACTIVE_PRESENCE_WINDOW_MS;
      const activePeople = new Set<string>();
      for (const m of res.data.members) {
        if (!m || typeof m !== 'object') continue;
        const doc = normalizeMemberVisitor(m);
        if (doc && doc.isOnline !== false && doc.lastSeenAtMs >= activeCutoff) {
          activePeople.add(doc.personKey);
        }
      }
      lastBadgeCount = activePeople.size;
    }
  }
  return lastBadgeCount;
}
