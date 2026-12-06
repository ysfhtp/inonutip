import { getBridge } from './bridge.ts';

const CLOUDFLARE_WORKER_BASE = 'https://inonu-pdf-uploader.icinvpn81.workers.dev/';
const LOCAL_TELEMETRY_KEY = 'inonu_quota_telemetry_v1';
const LIVE_POLL_INTERVAL_MS = 12_000;

export interface QuotaUsageBucket {
  requests: number;
  classA: number;
  classB: number;
  pdfDownloads: number;
  pdfUploads: number;
  bytesOut: number;
  bytesIn: number;
}

export interface QuotaStorageStats {
  totalBytes: number;
  objectCount: number;
  pdfBytes: number;
  pdfCount: number;
  dbBytes: number;
  dbCount: number;
  scannedAtMs: number;
}

export interface GitHubRateInfo {
  limit: number;
  used: number;
  remaining: number;
  resetAtMs: number;
  authenticated: boolean;
  ok: boolean;
}

export interface LocalBrowserStorageInfo {
  usageBytes: number;
  quotaBytes: number;
}

export interface DailyChartPoint {
  date: string;
  requests: number;
  classA: number;
  classB: number;
}

export interface LiveQuotaSnapshot {
  source: 'worker-global' | 'live-hybrid';
  dateKey: string;
  monthKey: string;
  daily: QuotaUsageBucket;
  monthly: QuotaUsageBucket;
  recentDays: DailyChartPoint[];
  storage: QuotaStorageStats;
  github: GitHubRateInfo;
  browserStorage: LocalBrowserStorageInfo;
  limits: {
    dailyWorkerRequests: number;
    monthlyWorkerRequests: number;
    dailyClassAPace: number;
    monthlyClassA: number;
    dailyClassBPace: number;
    monthlyClassB: number;
    storageBytes: number;
  };
  fetchedAtMs: number;
  latencyMs: number;
  quotaErrorCount: number;
}

interface StoredLocalTelemetry {
  days: Record<string, QuotaUsageBucket>;
  months: Record<string, QuotaUsageBucket>;
  updatedAtMs: number;
}

export interface QuotaMonitorApi {
  recordOp: (op: Partial<QuotaUsageBucket>) => void;
  refresh: (force?: boolean) => Promise<LiveQuotaSnapshot>;
  getLastSnapshot: () => LiveQuotaSnapshot | null;
  setActivePeriod: (period: 'daily' | 'monthly') => void;
  startLivePolling: () => void;
  stopLivePolling: () => void;
}

declare global {
  interface Window {
    __INONU_QUOTA__?: QuotaMonitorApi;
  }
}

const DEFAULT_LIMITS = {
  dailyWorkerRequests: 100_000,
  monthlyWorkerRequests: 3_000_000,
  dailyClassAPace: 33_333,
  monthlyClassA: 1_000_000,
  dailyClassBPace: 333_333,
  monthlyClassB: 10_000_000,
  storageBytes: 10 * 1024 * 1024 * 1024, // 10 GB Cloudflare R2 Free Tier
};

let uiBound = false;
let activePeriod: 'daily' | 'monthly' = 'daily';
let detailsExpanded = false;
let lastSnapshot: LiveQuotaSnapshot | null = null;
let inFlightFetch: Promise<LiveQuotaSnapshot> | null = null;
let livePollTimer: number | null = null;
let countdownTimer: number | null = null;
let workerQuotaEndpointUnsupported = false;

const animatedValues = new Map<string, number>();

function getUtcKeys(nowMs = Date.now()): { dateKey: string; monthKey: string } {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return {
    dateKey: `${yyyy}-${mm}-${dd}`,
    monthKey: `${yyyy}-${mm}`,
  };
}

function emptyBucket(): QuotaUsageBucket {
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

function normalizeBucket(raw: unknown): QuotaUsageBucket {
  if (!raw || typeof raw !== 'object') return emptyBucket();
  const r = raw as Record<string, unknown>;
  return {
    requests: Math.max(0, Math.floor(Number(r.requests) || 0)),
    classA: Math.max(0, Math.floor(Number(r.classA) || 0)),
    classB: Math.max(0, Math.floor(Number(r.classB) || 0)),
    pdfDownloads: Math.max(0, Math.floor(Number(r.pdfDownloads) || 0)),
    pdfUploads: Math.max(0, Math.floor(Number(r.pdfUploads) || 0)),
    bytesOut: Math.max(0, Math.floor(Number(r.bytesOut) || 0)),
    bytesIn: Math.max(0, Math.floor(Number(r.bytesIn) || 0)),
  };
}

function loadLocalTelemetry(): StoredLocalTelemetry {
  try {
    const raw = localStorage.getItem(LOCAL_TELEMETRY_KEY);
    if (!raw) return { days: {}, months: {}, updatedAtMs: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredLocalTelemetry>;
    return {
      days: parsed && typeof parsed.days === 'object' && parsed.days ? parsed.days : {},
      months: parsed && typeof parsed.months === 'object' && parsed.months ? parsed.months : {},
      updatedAtMs: Number(parsed?.updatedAtMs) || 0,
    };
  } catch {
    return { days: {}, months: {}, updatedAtMs: 0 };
  }
}

function saveLocalTelemetry(data: StoredLocalTelemetry): void {
  try {
    const dayKeys = Object.keys(data.days).sort();
    while (dayKeys.length > 45) {
      const old = dayKeys.shift();
      if (old) delete data.days[old];
    }
    const monthKeys = Object.keys(data.months).sort();
    while (monthKeys.length > 12) {
      const old = monthKeys.shift();
      if (old) delete data.months[old];
    }
    localStorage.setItem(LOCAL_TELEMETRY_KEY, JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

export function recordQuotaOp(op: Partial<QuotaUsageBucket>): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  const { dateKey, monthKey } = getUtcKeys(now);
  const store = loadLocalTelemetry();
  const curDay = normalizeBucket(store.days[dateKey]);
  const curMonth = normalizeBucket(store.months[monthKey]);

  const add = (target: QuotaUsageBucket): QuotaUsageBucket => ({
    requests: target.requests + Math.max(0, Math.floor(Number(op.requests) || 0)),
    classA: target.classA + Math.max(0, Math.floor(Number(op.classA) || 0)),
    classB: target.classB + Math.max(0, Math.floor(Number(op.classB) || 0)),
    pdfDownloads: target.pdfDownloads + Math.max(0, Math.floor(Number(op.pdfDownloads) || 0)),
    pdfUploads: target.pdfUploads + Math.max(0, Math.floor(Number(op.pdfUploads) || 0)),
    bytesOut: target.bytesOut + Math.max(0, Math.floor(Number(op.bytesOut) || 0)),
    bytesIn: target.bytesIn + Math.max(0, Math.floor(Number(op.bytesIn) || 0)),
  });

  store.days[dateKey] = add(curDay);
  store.months[monthKey] = add(curMonth);
  store.updatedAtMs = now;
  saveLocalTelemetry(store);

  if (lastSnapshot && lastSnapshot.source === 'live-hybrid') {
    lastSnapshot = {
      ...lastSnapshot,
      daily: store.days[dateKey],
      monthly: store.months[monthKey],
    };
    if (isQuotaPaneVisible()) {
      renderQuotaUI(lastSnapshot, false);
    }
  }
}

function isQuotaPaneVisible(): boolean {
  const modal = document.getElementById('adminModal');
  const pane = document.getElementById('adminPaneErrorLogs');
  return Boolean(modal && !modal.classList.contains('hidden') && pane && !pane.classList.contains('hidden'));
}

async function fetchGitHubRateLimit(): Promise<GitHubRateInfo> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  let authenticated = false;
  try {
    const raw = localStorage.getItem('inonu_tip_gh_publish_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { token?: string };
      const tok = String(parsed?.token || '').trim();
      if (tok) {
        headers.Authorization = `Bearer ${tok}`;
        authenticated = true;
      }
    }
  } catch {
    // ignore
  }

  try {
    const resp = await fetch(`https://api.github.com/rate_limit?t=${Date.now()}`, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) {
      return {
        limit: authenticated ? 5000 : 60,
        used: 0,
        remaining: authenticated ? 5000 : 60,
        resetAtMs: Date.now() + 3600_000,
        authenticated,
        ok: false,
      };
    }
    const json = (await resp.json().catch(() => null)) as {
      resources?: { core?: { limit?: number; used?: number; remaining?: number; reset?: number } };
      rate?: { limit?: number; used?: number; remaining?: number; reset?: number };
    } | null;
    const core = json?.resources?.core || json?.rate;
    const limit = Math.max(1, Number(core?.limit) || (authenticated ? 5000 : 60));
    const remaining = Math.max(0, Number(core?.remaining) ?? limit);
    const used = Math.max(0, Number(core?.used) ?? limit - remaining);
    const resetAtMs = (Number(core?.reset) || Math.floor(Date.now() / 1000) + 3600) * 1000;
    return { limit, used, remaining, resetAtMs, authenticated, ok: true };
  } catch {
    return {
      limit: authenticated ? 5000 : 60,
      used: 0,
      remaining: authenticated ? 5000 : 60,
      resetAtMs: Date.now() + 3600_000,
      authenticated,
      ok: false,
    };
  }
}

async function fetchBrowserStorageEstimate(): Promise<LocalBrowserStorageInfo> {
  try {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      return {
        usageBytes: Math.max(0, Number(est.usage) || 0),
        quotaBytes: Math.max(0, Number(est.quota) || 0),
      };
    }
  } catch {
    // ignore
  }
  return { usageBytes: 0, quotaBytes: 0 };
}

async function fetchWorkerGlobalQuota(forceFresh: boolean): Promise<{
  daily: QuotaUsageBucket;
  monthly: QuotaUsageBucket;
  recentDays: DailyChartPoint[];
  storage: QuotaStorageStats;
  limits: typeof DEFAULT_LIMITS;
  dateKey: string;
  monthKey: string;
} | null> {
  if (workerQuotaEndpointUnsupported && !forceFresh) return null;
  try {
    const url = `${CLOUDFLARE_WORKER_BASE}api/store/quota${forceFresh ? '?fresh=1&' : '?'}t=${Date.now()}`;
    const resp = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    if (resp.status === 404) {
      workerQuotaEndpointUnsupported = true;
      return null;
    }
    if (!resp.ok) return null;
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      dateKey?: string;
      monthKey?: string;
      daily?: unknown;
      monthly?: unknown;
      recentDays?: Array<Record<string, unknown>>;
      storage?: Partial<QuotaStorageStats>;
      limits?: Partial<typeof DEFAULT_LIMITS>;
    } | null;
    if (!data || !data.ok) return null;
    workerQuotaEndpointUnsupported = false;
    const { dateKey, monthKey } = getUtcKeys();
    const recentDays: DailyChartPoint[] = Array.isArray(data.recentDays)
      ? data.recentDays.map((item) => ({
          date: String(item.date || ''),
          requests: Math.max(0, Math.floor(Number(item.requests) || 0)),
          classA: Math.max(0, Math.floor(Number(item.classA) || 0)),
          classB: Math.max(0, Math.floor(Number(item.classB) || 0)),
        }))
      : [];
    const st = data.storage || {};
    return {
      dateKey: String(data.dateKey || dateKey),
      monthKey: String(data.monthKey || monthKey),
      daily: normalizeBucket(data.daily),
      monthly: normalizeBucket(data.monthly),
      recentDays,
      storage: {
        totalBytes: Math.max(0, Number(st.totalBytes) || 0),
        objectCount: Math.max(0, Number(st.objectCount) || 0),
        pdfBytes: Math.max(0, Number(st.pdfBytes) || 0),
        pdfCount: Math.max(0, Number(st.pdfCount) || 0),
        dbBytes: Math.max(0, Number(st.dbBytes) || 0),
        dbCount: Math.max(0, Number(st.dbCount) || 0),
        scannedAtMs: Number(st.scannedAtMs) || Date.now(),
      },
      limits: {
        ...DEFAULT_LIMITS,
        ...(data.limits || {}),
      },
    };
  } catch {
    return null;
  }
}

async function fetchLiveHybridCloudStats(): Promise<{
  storage: QuotaStorageStats;
  cloudReadStatsTotal: number;
}> {
  let pdfBytes = 0;
  let pdfCount = 0;
  let dbBytes = 0;
  let dbCount = 2; // bundle.json + materials.json
  let cloudReadStatsTotal = 0;

  try {
    const [snapResp, dirResp] = await Promise.all([
      fetch(`${CLOUDFLARE_WORKER_BASE}api/store/snapshot?t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      }),
      fetch(`${CLOUDFLARE_WORKER_BASE}api/store/directory?t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      }).catch(() => null),
    ]);

    if (snapResp.ok) {
      const text = await snapResp.text();
      dbBytes += new TextEncoder().encode(text).byteLength;
      const parsed = JSON.parse(text) as {
        bundle?: { readStats?: Record<string, { count?: number }> };
        materials?: { items?: Array<{ fileSize?: number; pdfUrl?: string }> };
      };
      const items = Array.isArray(parsed?.materials?.items) ? parsed.materials.items : [];
      pdfCount = items.length;
      for (const m of items) {
        pdfBytes += Math.max(0, Number(m?.fileSize) || 0);
      }
      const readStats = parsed?.bundle?.readStats || {};
      for (const rec of Object.values(readStats)) {
        cloudReadStatsTotal += Math.max(0, Number(rec?.count) || 0);
      }
    }

    if (dirResp && dirResp.ok) {
      const dirText = await dirResp.text();
      dbBytes += new TextEncoder().encode(dirText).byteLength;
      dbCount += 1;
    }
  } catch {
    // ignore network error; preserve 0 fallback
  }

  return {
    storage: {
      totalBytes: pdfBytes + dbBytes,
      objectCount: pdfCount + dbCount,
      pdfBytes,
      pdfCount,
      dbBytes,
      dbCount,
      scannedAtMs: Date.now(),
    },
    cloudReadStatsTotal,
  };
}

export async function refreshLiveQuota(force = false): Promise<LiveQuotaSnapshot> {
  if (inFlightFetch && !force) return inFlightFetch;
  const startedAt = performance.now();

  const refreshBtn = document.getElementById('btnAdminQuotaRefresh');
  refreshBtn?.classList.add('is-spinning');

  inFlightFetch = (async () => {
    try {
      const [workerData, github, browserStorage] = await Promise.all([
        fetchWorkerGlobalQuota(force),
        fetchGitHubRateLimit(),
        fetchBrowserStorageEstimate(),
      ]);

      const { dateKey, monthKey } = getUtcKeys();
      const localStore = loadLocalTelemetry();
      const quotaErrorCount = window.__INONU_ERRORS__?.getSummary?.().quotaCount || 0;

      let snapshot: LiveQuotaSnapshot;

      if (workerData) {
        snapshot = {
          source: 'worker-global',
          dateKey: workerData.dateKey,
          monthKey: workerData.monthKey,
          daily: workerData.daily,
          monthly: workerData.monthly,
          recentDays: workerData.recentDays,
          storage: workerData.storage,
          github,
          browserStorage,
          limits: workerData.limits,
          fetchedAtMs: Date.now(),
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
          quotaErrorCount,
        };
      } else {
        const hybrid = await fetchLiveHybridCloudStats();
        const localDay = normalizeBucket(localStore.days[dateKey]);
        const localMonth = normalizeBucket(localStore.months[monthKey]);

        // Ensure today's session has at least the live requests just performed
        const recentDays: DailyChartPoint[] = buildRecent7Days(localStore.days, dateKey);

        snapshot = {
          source: 'live-hybrid',
          dateKey,
          monthKey,
          daily: localDay,
          monthly: {
            ...localMonth,
            // Include live readStats writes observed on the shared cloud bundle if higher
            requests: Math.max(localMonth.requests, hybrid.cloudReadStatsTotal),
            classA: Math.max(localMonth.classA, Math.min(hybrid.cloudReadStatsTotal, localMonth.classA + hybrid.cloudReadStatsTotal)),
          },
          recentDays,
          storage: hybrid.storage,
          github,
          browserStorage,
          limits: DEFAULT_LIMITS,
          fetchedAtMs: Date.now(),
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
          quotaErrorCount,
        };
      }

      lastSnapshot = snapshot;
      renderQuotaUI(snapshot, true);
      return snapshot;
    } finally {
      inFlightFetch = null;
      window.setTimeout(() => {
        refreshBtn?.classList.remove('is-spinning');
      }, 320);
    }
  })();

  return inFlightFetch;
}

function buildRecent7Days(daysMap: Record<string, QuotaUsageBucket>, todayKey: string): DailyChartPoint[] {
  const out: DailyChartPoint[] = [];
  const base = new Date(`${todayKey}T00:00:00Z`);
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(base.getTime() - i * 86_400_000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const key = `${yyyy}-${mm}-${dd}`;
    const b = normalizeBucket(daysMap[key]);
    out.push({
      date: key,
      requests: b.requests,
      classA: b.classA,
      classB: b.classB,
    });
  }
  return out;
}

function formatNumber(n: number, isEn: boolean): string {
  try {
    return Math.round(n).toLocaleString(isEn ? 'en-US' : 'tr-TR');
  } catch {
    return String(Math.round(n));
  }
}

function formatCompact(n: number, isEn: boolean): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.00$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return formatNumber(n, isEn);
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatPct(pct: number): string {
  if (pct <= 0) return '%0';
  if (pct < 0.1) return '<%0.1';
  if (pct < 10) return `%${pct.toFixed(1)}`;
  return `%${Math.round(pct)}`;
}

function computeStatusTone(pct: number, hasQuotaError: boolean): 'emerald' | 'amber' | 'rose' {
  if (hasQuotaError || pct >= 85) return 'rose';
  if (pct >= 60) return 'amber';
  return 'emerald';
}

function getUtcResetCountdown(isEn: boolean): { dailyLabel: string; monthlyLabel: string } {
  const now = new Date();
  const nextUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);
  const diffSec = Math.max(0, Math.floor((nextUtcMidnight - now.getTime()) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);

  const nextMonthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0);
  const daysLeft = Math.max(1, Math.ceil((nextMonthStart - now.getTime()) / 86_400_000));

  return {
    dailyLabel: isEn ? `Resets in ${hrs}h ${mins}m` : `Sıfırlama: ${hrs} sa ${mins} dk`,
    monthlyLabel: isEn ? `${daysLeft}d left in month` : `Aylık sıfırlama: ${daysLeft} gün`,
  };
}

function animateNumericText(
  el: HTMLElement | null,
  key: string,
  targetVal: number,
  formatter: (v: number) => string,
  animate = true,
): void {
  if (!el) return;
  const prev = animatedValues.get(key);
  animatedValues.set(key, targetVal);
  if (!animate || prev === undefined || Math.abs(prev - targetVal) < 0.001) {
    el.textContent = formatter(targetVal);
    return;
  }
  const startVal = prev;
  const duration = 520;
  const startTime = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const current = startVal + (targetVal - startVal) * eased;
    el.textContent = formatter(current);
    if (t < 1) {
      requestAnimationFrame(step);
    } else {
      el.textContent = formatter(targetVal);
    }
  };
  requestAnimationFrame(step);
}

function setRingProgress(circleId: string, pct: number, tone: 'emerald' | 'amber' | 'rose'): void {
  const circle = document.getElementById(circleId) as SVGCircleElement | null;
  if (!circle) return;
  const radius = Number(circle.getAttribute('r') || 26);
  const circumference = 2 * Math.PI * radius;
  circle.style.strokeDasharray = `${circumference}`;
  const clamped = Math.max(0, Math.min(100, pct));
  // Show a tiny visible arc (2%) when usage > 0 so user sees live life on the ring
  const visualPct = clamped > 0 ? Math.max(2.5, clamped) : 0;
  const offset = circumference * (1 - visualPct / 100);
  requestAnimationFrame(() => {
    circle.style.strokeDashoffset = `${offset}`;
  });
  circle.classList.remove('text-emerald-500', 'text-amber-500', 'text-rose-500', 'text-blue-500');
  if (tone === 'rose') circle.classList.add('text-rose-500');
  else if (tone === 'amber') circle.classList.add('text-amber-500');
  else circle.classList.add('text-emerald-500');
}

function syncPeriodSegmentedIndicator(animate = true): void {
  const bar = document.getElementById('adminQuotaPeriodTabs');
  const ind = document.getElementById('adminQuotaPeriodIndicator');
  if (!bar || !ind) return;
  const activeBtn = bar.querySelector<HTMLButtonElement>(`button[data-quota-period="${activePeriod}"]`);
  if (!activeBtn) return;

  bar.querySelectorAll<HTMLButtonElement>('button[data-quota-period]').forEach((btn) => {
    const isSelected = btn.dataset.quotaPeriod === activePeriod;
    btn.classList.toggle('text-slate-900', isSelected);
    btn.classList.toggle('dark:text-white', isSelected);
    btn.classList.toggle('font-bold', isSelected);
    btn.classList.toggle('text-slate-500', !isSelected);
    btn.classList.toggle('dark:text-slate-400', !isSelected);
    btn.classList.toggle('font-semibold', !isSelected);
  });

  if (!animate) ind.style.transition = 'none';
  const left = activeBtn.offsetLeft;
  const width = activeBtn.offsetWidth;
  if (width > 0) {
    ind.style.width = `${width}px`;
    ind.style.transform = `translate3d(${left}px, 0, 0)`;
    ind.style.opacity = '1';
  }
  if (!animate) {
    void ind.offsetWidth;
    ind.style.transition = '';
  }

  // Also highlight the matching hero ring card
  const dailyCard = document.getElementById('adminQuotaDailyRingCard');
  const monthlyCard = document.getElementById('adminQuotaMonthlyRingCard');
  dailyCard?.classList.toggle('is-quota-selected', activePeriod === 'daily');
  monthlyCard?.classList.toggle('is-quota-selected', activePeriod === 'monthly');
}

function renderQuotaUI(snap: LiveQuotaSnapshot, animate = true): void {
  const isEn = getBridge()?.getState().lang === 'en';
  const hasErr = snap.quotaErrorCount > 0;

  // Overall Daily & Monthly percentages (dominant quota metric)
  const dailyReqPct = (snap.daily.requests / snap.limits.dailyWorkerRequests) * 100;
  const dailyClassAPct = (snap.daily.classA / snap.limits.dailyClassAPace) * 100;
  const dailyClassBPct = (snap.daily.classB / snap.limits.dailyClassBPace) * 100;
  const dailyOverallPct = Math.min(100, Math.max(dailyReqPct, dailyClassAPct, dailyClassBPct));

  const monthlyReqPct = (snap.monthly.requests / snap.limits.monthlyWorkerRequests) * 100;
  const monthlyClassAPct = (snap.monthly.classA / snap.limits.monthlyClassA) * 100;
  const monthlyClassBPct = (snap.monthly.classB / snap.limits.monthlyClassB) * 100;
  const storagePct = (snap.storage.totalBytes / snap.limits.storageBytes) * 100;
  const monthlyOverallPct = Math.min(100, Math.max(monthlyReqPct, monthlyClassAPct, monthlyClassBPct, storagePct));

  const dailyTone = computeStatusTone(dailyOverallPct, hasErr);
  const monthlyTone = computeStatusTone(monthlyOverallPct, hasErr);

  // Header live badge & timestamp
  const liveBadge = document.getElementById('adminQuotaLiveBadge');
  if (liveBadge) {
    if (hasErr) {
      liveBadge.innerHTML = `<span class="quota-live-dot w-1.5 h-1.5 rounded-full bg-rose-500"></span>${isEn ? 'Limit Alert' : 'Kota Uyarısı'}`;
      liveBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 shrink-0 inline-flex items-center gap-1';
    } else {
      liveBadge.innerHTML = `<span class="quota-live-dot w-1.5 h-1.5 rounded-full bg-emerald-500"></span>${isEn ? 'LIVE' : 'CANLI'}`;
      liveBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0 inline-flex items-center gap-1';
    }
  }

  const syncTimeEl = document.getElementById('adminQuotaLastUpdated');
  if (syncTimeEl) {
    const d = new Date(snap.fetchedAtMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    syncTimeEl.textContent = isEn
      ? `Live • ${hh}:${mm}:${ss} (${snap.latencyMs}ms)`
      : `Canlı • ${hh}:${mm}:${ss} (${snap.latencyMs} ms)`;
  }

  // Dual Hero Rings (Günlük & Aylık)
  setRingProgress('adminQuotaDailyRingCircle', dailyOverallPct, dailyTone);
  setRingProgress('adminQuotaMonthlyRingCircle', monthlyOverallPct, monthlyTone);

  animateNumericText(
    document.getElementById('adminQuotaDailyPctText'),
    'dailyPct',
    dailyOverallPct,
    (v) => formatPct(v),
    animate,
  );
  animateNumericText(
    document.getElementById('adminQuotaMonthlyPctText'),
    'monthlyPct',
    monthlyOverallPct,
    (v) => formatPct(v),
    animate,
  );

  animateNumericText(
    document.getElementById('adminQuotaDailyReqCount'),
    'dailyReq',
    snap.daily.requests,
    (v) => `${formatCompact(v, isEn)} / ${formatCompact(snap.limits.dailyWorkerRequests, isEn)}`,
    animate,
  );
  animateNumericText(
    document.getElementById('adminQuotaMonthlyReqCount'),
    'monthlyReq',
    snap.monthly.requests,
    (v) => `${formatCompact(v, isEn)} / ${formatCompact(snap.limits.monthlyWorkerRequests, isEn)}`,
    animate,
  );

  // Reset countdown labels
  updateResetCountdownLabels();

  // Active Period Detailed Breakdown Bars
  const isDaily = activePeriod === 'daily';
  const bucket = isDaily ? snap.daily : snap.monthly;
  const reqLimit = isDaily ? snap.limits.dailyWorkerRequests : snap.limits.monthlyWorkerRequests;
  const readLimit = isDaily ? snap.limits.dailyClassBPace : snap.limits.monthlyClassB;
  const writeLimit = isDaily ? snap.limits.dailyClassAPace : snap.limits.monthlyClassA;

  const ghPct = snap.github.limit > 0 ? (snap.github.used / snap.github.limit) * 100 : 0;
  const ghResetMin = Math.max(0, Math.ceil((snap.github.resetAtMs - Date.now()) / 60_000));

  const bars = [
    {
      id: 'workerReq',
      label: isEn
        ? isDaily
          ? 'Worker Requests (Today)'
          : 'Worker Requests (Month)'
        : isDaily
          ? 'Cloudflare İstek (Bugün)'
          : 'Cloudflare İstek (Bu Ay)',
      usedText: `${formatNumber(bucket.requests, isEn)} / ${formatCompact(reqLimit, isEn)}`,
      pct: Math.min(100, (bucket.requests / reqLimit) * 100),
      colorClass: 'from-blue-500 to-cyan-400',
    },
    {
      id: 'r2Reads',
      label: isEn
        ? isDaily
          ? 'R2 Reads — Class B (Daily Pace)'
          : 'R2 Reads — Class B (Monthly)'
        : isDaily
          ? 'R2 Okuma — Class B (Günlük)'
          : 'R2 Okuma — Class B (Aylık)',
      usedText: `${formatNumber(bucket.classB, isEn)} / ${formatCompact(readLimit, isEn)}`,
      pct: Math.min(100, (bucket.classB / readLimit) * 100),
      colorClass: 'from-emerald-500 to-teal-400',
    },
    {
      id: 'r2Writes',
      label: isEn
        ? isDaily
          ? 'R2 Writes — Class A (Daily Pace)'
          : 'R2 Writes — Class A (Monthly)'
        : isDaily
          ? 'R2 Yazma — Class A (Günlük)'
          : 'R2 Yazma — Class A (Aylık)',
      usedText: `${formatNumber(bucket.classA, isEn)} / ${formatCompact(writeLimit, isEn)}`,
      pct: Math.min(100, (bucket.classA / writeLimit) * 100),
      colorClass: 'from-violet-500 to-indigo-400',
    },
    {
      id: 'r2Storage',
      label: isEn
        ? `R2 Cloud Storage (${snap.storage.pdfCount} PDF)`
        : `R2 Bulut Depolama (${snap.storage.pdfCount} PDF)`,
      usedText: `${formatBytes(snap.storage.totalBytes)} / 10 GB`,
      pct: Math.min(100, storagePct),
      colorClass: 'from-amber-500 to-orange-400',
    },
    {
      id: 'githubApi',
      label: isEn
        ? `GitHub API (${snap.github.authenticated ? 'PAT' : 'Public'} • ${ghResetMin}m)`
        : `GitHub API (${snap.github.authenticated ? 'Token' : 'Genel'} • ${ghResetMin} dk)`,
      usedText: snap.github.ok
        ? `${formatNumber(snap.github.used, isEn)} / ${formatNumber(snap.github.limit, isEn)}`
        : isEn
          ? 'Offline'
          : 'Erişilemedi',
      pct: Math.min(100, ghPct),
      colorClass: 'from-slate-600 to-slate-400 dark:from-slate-300 dark:to-slate-500',
    },
  ];

  const barsContainer = document.getElementById('adminQuotaBarsList');
  if (barsContainer) {
    barsContainer.innerHTML = bars
      .map((item, idx) => {
        const tone = computeStatusTone(item.pct, item.id === 'workerReq' && hasErr);
        const barGradient =
          tone === 'rose'
            ? 'from-rose-500 to-pink-500'
            : tone === 'amber'
              ? 'from-amber-500 to-orange-500'
              : item.colorClass;
        const visualW = item.pct > 0 ? Math.max(2.5, item.pct) : 0;
        return `
          <div class="quota-metric-row space-y-1.5" style="--quota-delay:${idx * 38}ms">
            <div class="flex items-center justify-between gap-2 text-[11.5px]">
              <span class="font-semibold text-slate-700 dark:text-slate-200 truncate">${item.label}</span>
              <span class="font-bold text-slate-900 dark:text-white tabular-nums shrink-0">${item.usedText} <span class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 ml-0.5">(${formatPct(item.pct)})</span></span>
            </div>
            <div class="quota-bar-track h-2 w-full rounded-full bg-slate-200/80 dark:bg-slate-800/85 overflow-hidden">
              <div class="quota-bar-fill h-full rounded-full bg-gradient-to-r ${barGradient}" data-target-width="${visualW.toFixed(2)}%" style="width:0%"></div>
            </div>
          </div>
        `;
      })
      .join('');

    // Trigger smooth spring fill animation on next frame
    requestAnimationFrame(() => {
      barsContainer.querySelectorAll<HTMLElement>('.quota-bar-fill').forEach((barEl) => {
        barEl.style.width = barEl.dataset.targetWidth || '0%';
      });
    });
  }

  // Details & 7-Day Sparkline Chart
  renderQuotaDetailsSection(snap, isEn);
  syncPeriodSegmentedIndicator(animate);
}

function renderQuotaDetailsSection(snap: LiveQuotaSnapshot, isEn: boolean): void {
  const sourceBadge = document.getElementById('adminQuotaSourceBadge');
  if (sourceBadge) {
    if (snap.source === 'worker-global') {
      sourceBadge.textContent = isEn ? 'Global Server Telemetry' : 'Sunucu Geneli Canlı';
      sourceBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    } else {
      sourceBadge.textContent = isEn ? 'Live Cloud + Device' : 'Canlı Bulut + Cihaz';
      sourceBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-700 dark:text-blue-300';
    }
  }

  const workerHint = document.getElementById('adminQuotaWorkerHint');
  if (workerHint) {
    workerHint.classList.toggle('hidden', snap.source === 'worker-global');
  }

  const breakdownEl = document.getElementById('adminQuotaStorageBreakdown');
  if (breakdownEl) {
    const pwaStr =
      snap.browserStorage.usageBytes > 0
        ? formatBytes(snap.browserStorage.usageBytes)
        : isEn
          ? 'Minimal'
          : 'Az';
    breakdownEl.innerHTML = `
      <div class="ios-pill-control rounded-xl px-2.5 py-2 text-center">
        <span class="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">PDF (${snap.storage.pdfCount})</span>
        <span class="block text-xs font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">${formatBytes(snap.storage.pdfBytes)}</span>
      </div>
      <div class="ios-pill-control rounded-xl px-2.5 py-2 text-center">
        <span class="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">${isEn ? 'Cloud DB' : 'Bulut DB'}</span>
        <span class="block text-xs font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">${formatBytes(snap.storage.dbBytes)}</span>
      </div>
      <div class="ios-pill-control rounded-xl px-2.5 py-2 text-center">
        <span class="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">${isEn ? 'Local Cache' : 'PWA Önbellek'}</span>
        <span class="block text-xs font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">${pwaStr}</span>
      </div>
    `;
  }

  const chartEl = document.getElementById('adminQuotaSparkline');
  if (chartEl) {
    const points = snap.recentDays.slice(-7);
    const maxReq = Math.max(1, ...points.map((p) => p.requests));
    chartEl.innerHTML = points
      .map((pt, idx) => {
        const hPct = pt.requests > 0 ? Math.max(14, Math.round((pt.requests / maxReq) * 100)) : 8;
        const shortDay = pt.date.slice(8, 10) + '.' + pt.date.slice(5, 7);
        const isToday = pt.date === snap.dateKey;
        return `
          <div class="flex-1 flex flex-col items-center gap-1 min-w-0">
            <span class="text-[9.5px] font-bold tabular-nums ${isToday ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'}">${formatCompact(pt.requests, isEn)}</span>
            <div class="w-full h-12 rounded-lg bg-slate-200/60 dark:bg-slate-800/70 flex items-end p-0.5 overflow-hidden">
              <div class="quota-spark-bar w-full rounded-md ${isToday ? 'bg-gradient-to-t from-blue-600 to-cyan-400' : 'bg-slate-400/60 dark:bg-slate-600/80'}" data-target-h="${hPct}%" style="height:0%;transition-delay:${idx * 35}ms"></div>
            </div>
            <span class="text-[9.5px] font-semibold tabular-nums ${isToday ? 'text-slate-900 dark:text-white' : 'text-slate-400 dark:text-slate-500'}">${shortDay}</span>
          </div>
        `;
      })
      .join('');

    requestAnimationFrame(() => {
      chartEl.querySelectorAll<HTMLElement>('.quota-spark-bar').forEach((el) => {
        el.style.height = el.dataset.targetH || '8%';
      });
    });
  }
}

function updateResetCountdownLabels(): void {
  const isEn = getBridge()?.getState().lang === 'en';
  const { dailyLabel, monthlyLabel } = getUtcResetCountdown(isEn);
  const dEl = document.getElementById('adminQuotaDailyReset');
  const mEl = document.getElementById('adminQuotaMonthlyReset');
  if (dEl) dEl.textContent = dailyLabel;
  if (mEl) mEl.textContent = monthlyLabel;
}

export function startQuotaLivePolling(): void {
  if (livePollTimer !== null) return;
  void refreshLiveQuota(false);
  livePollTimer = window.setInterval(() => {
    if (!isQuotaPaneVisible()) {
      stopQuotaLivePolling();
      return;
    }
    if (document.visibilityState === 'visible') {
      void refreshLiveQuota(false);
    }
  }, LIVE_POLL_INTERVAL_MS);

  if (countdownTimer === null) {
    countdownTimer = window.setInterval(() => {
      if (!isQuotaPaneVisible()) return;
      updateResetCountdownLabels();
    }, 30_000);
  }
}

export function stopQuotaLivePolling(): void {
  if (livePollTimer !== null) {
    window.clearInterval(livePollTimer);
    livePollTimer = null;
  }
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

export function setQuotaActivePeriod(period: 'daily' | 'monthly'): void {
  if (activePeriod === period) return;
  activePeriod = period;
  getBridge()?.triggerHaptic('selection');
  syncPeriodSegmentedIndicator(true);
  const barsWrap = document.getElementById('adminQuotaBarsList');
  if (barsWrap) {
    barsWrap.classList.remove('quota-bars-swap');
    void barsWrap.offsetWidth;
    barsWrap.classList.add('quota-bars-swap');
  }
  if (lastSnapshot) {
    renderQuotaUI(lastSnapshot, true);
  }
}

export function initQuotaMonitor(): void {
  if (typeof window === 'undefined') return;

  window.__INONU_QUOTA__ = {
    recordOp: recordQuotaOp,
    refresh: refreshLiveQuota,
    getLastSnapshot: () => lastSnapshot,
    setActivePeriod: setQuotaActivePeriod,
    startLivePolling: startQuotaLivePolling,
    stopLivePolling: stopQuotaLivePolling,
  };

  if (uiBound) return;
  uiBound = true;

  // Bind segmented period tabs (Günlük / Aylık)
  const periodTabs = document.getElementById('adminQuotaPeriodTabs');
  if (periodTabs) {
    periodTabs.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-quota-period]');
      if (!btn) return;
      const period = btn.dataset.quotaPeriod === 'monthly' ? 'monthly' : 'daily';
      setQuotaActivePeriod(period);
    });
  }

  // Bind clicking either Hero Ring Card to switch period smoothly
  document.getElementById('adminQuotaDailyRingCard')?.addEventListener('click', () => {
    setQuotaActivePeriod('daily');
  });
  document.getElementById('adminQuotaMonthlyRingCard')?.addEventListener('click', () => {
    setQuotaActivePeriod('monthly');
  });

  // Bind manual Live Refresh button
  document.getElementById('btnAdminQuotaRefresh')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('light');
    void refreshLiveQuota(true);
  });

  // Bind collapsible details drawer
  const toggleDetailsBtn = document.getElementById('btnToggleQuotaDetails');
  const detailsWrap = document.getElementById('adminQuotaDetailsWrap');
  const detailsChevron = document.getElementById('iconQuotaDetailsChevron');
  if (toggleDetailsBtn && detailsWrap) {
    toggleDetailsBtn.addEventListener('click', () => {
      detailsExpanded = !detailsExpanded;
      getBridge()?.triggerHaptic('selection');
      toggleDetailsBtn.setAttribute('aria-expanded', String(detailsExpanded));
      detailsWrap.classList.toggle('is-collapsed', !detailsExpanded);
      detailsWrap.setAttribute('aria-hidden', String(!detailsExpanded));
      if (detailsChevron) {
        detailsChevron.style.transform = detailsExpanded ? 'rotate(180deg)' : 'rotate(0deg)';
      }
      if (detailsExpanded && lastSnapshot) {
        renderQuotaDetailsSection(lastSnapshot, getBridge()?.getState().lang === 'en');
      }
    });
  }

  // Start / stop live polling automatically when switching Admin tabs
  window.addEventListener('inonu-admin-tab-changed', (ev: Event) => {
    const tabKey = (ev as CustomEvent<{ tabKey?: string }>).detail?.tabKey;
    if (tabKey === 'error-logs') {
      requestAnimationFrame(() => syncPeriodSegmentedIndicator(false));
      window.setTimeout(() => syncPeriodSegmentedIndicator(false), 320);
      startQuotaLivePolling();
    } else {
      stopQuotaLivePolling();
    }
  });

  // Stop polling if admin modal closes
  const adminModal = document.getElementById('adminModal');
  if (adminModal && typeof MutationObserver !== 'undefined') {
    const obs = new MutationObserver(() => {
      if (adminModal.classList.contains('hidden')) {
        stopQuotaLivePolling();
      } else if (isQuotaPaneVisible()) {
        requestAnimationFrame(() => syncPeriodSegmentedIndicator(false));
        window.setTimeout(() => syncPeriodSegmentedIndicator(false), 320);
        startQuotaLivePolling();
      }
    });
    obs.observe(adminModal, { attributes: true, attributeFilter: ['class'] });
  }

  window.addEventListener('resize', () => {
    if (isQuotaPaneVisible()) {
      syncPeriodSegmentedIndicator(false);
    }
  });
}
