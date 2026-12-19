import { getBridge } from './bridge.ts';
import {
  manageHoneypotAdmin,
  refreshAdminAnalytics,
  reportHoneypotAttempt,
  type VisitorAnalyticsSummary,
} from './presenceAnalytics.ts';

export interface BruteForceState {
  failedInWindow: number;
  strikeLevel: number; // 0 = none, 1 = 30s, 2 = 2m, 3+ = 10m
  lockedUntilMs: number;
  lockDurationMs: number;
  lastFailAtMs: number;
}

export interface FailedAdminLoginEntry {
  id: string;
  ts: number;
  role: 'admin' | 'program_admin';
  idLast4: string;
  deviceType: string;
  browser: string;
  source: 'login' | 'cloud';
  ip?: string;
  geoLabel?: string;
  cloudDeviceId?: string;
}

export interface RevealableStudentIdOpts {
  maskedText: string;
  authHash?: string;
  last4?: string;
  studentName?: string;
  fullId?: string;
  className?: string;
}

const LS_BRUTEFORCE = 'inonu_tip_auth_bruteforce_v1';
const LS_FAILED_ADMIN_LOG = 'inonu_tip_failed_admin_log_v1';
const LS_FAILED_ADMIN_SEEN_AT = 'inonu_tip_failed_admin_seen_at_v1';
const AUTH_SESSION_LS_KEY = 'inonu_tip_d1_ios_v3_authSession';

const LEGACY_REMOVED_KEYS = [
  'inonu_tip_biometric_meta_v1',
  'inonu_tip_admin_lock_minutes_v1',
  'inonu_tip_admin_last_activity_v1',
  'inonu_tip_admin_locked_v1',
  'inonu_tip_admin_lock_reason_v1',
] as const;

const MAX_ATTEMPTS_PER_STRIKE = 5;
const STRIKE_DURATIONS_MS = [30_000, 120_000, 600_000] as const; // 30s -> 2m -> 10m
const BRUTEFORCE_RESET_IDLE_MS = 30 * 60 * 1000; // 30 min clean window resets escalation
const MAX_LOCAL_FAILED_LOGS = 50;

let initialized = false;
let countdownTimerId: number | null = null;
let uiListenersBound = false;
let cloudSuspiciousEntries: FailedAdminLoginEntry[] = [];
let cloudSuspiciousDeviceIds: string[] = [];
let lastCloudSecuritySyncAt = 0;

function getLang(): 'tr' | 'en' {
  return getBridge()?.getState().lang === 'en' ? 'en' : 'tr';
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDurationLabel(ms: number, isEn: boolean): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return isEn ? `${sec} sec` : `${sec} sn`;
  const min = Math.round(sec / 60);
  return isEn ? `${min} min` : `${min} dk`;
}

function formatLogDateTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  try {
    return new Intl.DateTimeFormat('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}

function formatShortTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  try {
    return new Intl.DateTimeFormat('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function detectDeviceAndBrowser(): { deviceType: string; browser: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  const maxTouch = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;

  let deviceType = 'Masaüstü';
  if (/iPhone/i.test(ua)) deviceType = 'iPhone (iOS)';
  else if (/iPad/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1)) deviceType = 'iPad (iPadOS)';
  else if (/Android/i.test(ua)) {
    const modelMatch = ua.match(/Android\s[\d.]+;\s*([^;)]+)/i);
    const model = modelMatch?.[1]?.replace(/\s*Build\/.*$/i, '').trim();
    deviceType = model && model.length <= 28 ? `Android (${model})` : 'Android Telefon';
  } else if (/Macintosh|Mac OS X/i.test(ua)) deviceType = 'Mac (macOS)';
  else if (/Windows/i.test(ua)) deviceType = 'Windows PC';
  else if (/Linux/i.test(ua)) deviceType = 'Linux';

  let browser = 'Tarayıcı';
  if (/EdgA?|EdgiOS|Edge/i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR|Opera/i.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/CriOS/i.test(ua)) browser = 'Chrome (iOS)';
  else if (/FxiOS|Firefox/i.test(ua)) browser = 'Firefox';
  else if (/Chrome/i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  return { deviceType, browser };
}

function cleanupLegacyRemovedSecurityStorage(): void {
  try {
    for (const k of LEGACY_REMOVED_KEYS) {
      localStorage.removeItem(k);
    }
    const raw = localStorage.getItem(AUTH_SESSION_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && ('adminLocked' in parsed || 'lockedAdminRole' in parsed)) {
        delete parsed.adminLocked;
        delete parsed.lockedAdminRole;
        localStorage.setItem(AUTH_SESSION_LS_KEY, JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore
  }
  try {
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
      indexedDB.deleteDatabase('inonu_tip_biometric_db_v1');
    }
  } catch {
    // ignore
  }
}

// ==================== PROGRESSIVE BRUTE-FORCE LOCKOUT (30s -> 2m -> 10m) ====================
function readBruteForceState(): BruteForceState {
  const empty: BruteForceState = {
    failedInWindow: 0,
    strikeLevel: 0,
    lockedUntilMs: 0,
    lockDurationMs: 0,
    lastFailAtMs: 0,
  };
  try {
    const raw = localStorage.getItem(LS_BRUTEFORCE);
    if (!raw) return empty;
    const p = JSON.parse(raw) as Partial<BruteForceState>;
    const now = Date.now();
    const lastFailAtMs = Number(p.lastFailAtMs) || 0;
    const lockedUntilMs = Number(p.lockedUntilMs) || 0;
    if (lockedUntilMs <= now && lastFailAtMs > 0 && now - lastFailAtMs > BRUTEFORCE_RESET_IDLE_MS) {
      localStorage.removeItem(LS_BRUTEFORCE);
      return empty;
    }
    return {
      failedInWindow: Math.max(0, Math.floor(Number(p.failedInWindow) || 0)),
      strikeLevel: Math.max(0, Math.floor(Number(p.strikeLevel) || 0)),
      lockedUntilMs,
      lockDurationMs: Math.max(0, Math.floor(Number(p.lockDurationMs) || 0)),
      lastFailAtMs,
    };
  } catch {
    return empty;
  }
}

function writeBruteForceState(next: BruteForceState): void {
  try {
    localStorage.setItem(LS_BRUTEFORCE, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function getAuthBruteForceStatus(): {
  locked: boolean;
  remainingMs: number;
  remainingSec: number;
  durationMs: number;
  strikeLevel: number;
  failedInWindow: number;
  remainingAttempts: number;
} {
  const st = readBruteForceState();
  const now = Date.now();
  const remainingMs = Math.max(0, st.lockedUntilMs - now);
  const locked = remainingMs > 0;
  return {
    locked,
    remainingMs,
    remainingSec: locked ? Math.max(1, Math.ceil(remainingMs / 1000)) : 0,
    durationMs: st.lockDurationMs || STRIKE_DURATIONS_MS[0],
    strikeLevel: st.strikeLevel,
    failedInWindow: st.failedInWindow,
    remainingAttempts: Math.max(0, MAX_ATTEMPTS_PER_STRIKE - st.failedInWindow),
  };
}

export function recordAuthLoginFailure(): {
  lockedNow: boolean;
  remainingMs: number;
  remainingSec: number;
  durationMs: number;
  strikeLevel: number;
  remainingAttempts: number;
} {
  const st = readBruteForceState();
  const now = Date.now();
  if (st.lockedUntilMs > now) {
    const rem = st.lockedUntilMs - now;
    syncBruteForceCountdownUI();
    return {
      lockedNow: true,
      remainingMs: rem,
      remainingSec: Math.max(1, Math.ceil(rem / 1000)),
      durationMs: st.lockDurationMs || STRIKE_DURATIONS_MS[0],
      strikeLevel: Math.max(1, st.strikeLevel),
      remainingAttempts: 0,
    };
  }

  const nextFails = st.failedInWindow + 1;
  if (nextFails >= MAX_ATTEMPTS_PER_STRIKE) {
    const nextStrike = Math.min(st.strikeLevel + 1, STRIKE_DURATIONS_MS.length);
    const durMs = STRIKE_DURATIONS_MS[nextStrike - 1];
    const nextState: BruteForceState = {
      failedInWindow: 0,
      strikeLevel: nextStrike,
      lockedUntilMs: now + durMs,
      lockDurationMs: durMs,
      lastFailAtMs: now,
    };
    writeBruteForceState(nextState);
    syncBruteForceCountdownUI();
    return {
      lockedNow: true,
      remainingMs: durMs,
      remainingSec: Math.ceil(durMs / 1000),
      durationMs: durMs,
      strikeLevel: nextStrike,
      remainingAttempts: 0,
    };
  }

  const nextState: BruteForceState = {
    failedInWindow: nextFails,
    strikeLevel: st.strikeLevel,
    lockedUntilMs: 0,
    lockDurationMs: st.lockDurationMs,
    lastFailAtMs: now,
  };
  writeBruteForceState(nextState);
  syncBruteForceCountdownUI();
  return {
    lockedNow: false,
    remainingMs: 0,
    remainingSec: 0,
    durationMs: 0,
    strikeLevel: st.strikeLevel,
    remainingAttempts: Math.max(0, MAX_ATTEMPTS_PER_STRIKE - nextFails),
  };
}

export function clearAuthBruteForceState(): void {
  try {
    localStorage.removeItem(LS_BRUTEFORCE);
  } catch {
    // ignore
  }
  syncBruteForceCountdownUI();
}

let wasAuthBruteForceLocked = false;

export function syncBruteForceCountdownUI(): void {
  const status = getAuthBruteForceStatus();
  const isEn = getLang() === 'en';

  const authBox = document.getElementById('authCooldownBox');
  const authTitle = document.getElementById('authCooldownTitle');
  const authTimer = document.getElementById('authCooldownTimer');
  const authStage = document.getElementById('authCooldownStage');
  const authFill = document.getElementById('authCooldownFill');
  const authSubmit = document.getElementById('btnAuthSubmit') as HTMLButtonElement | null;
  const authErrEl = document.getElementById('authErrorMsg');

  const stageLabel =
    status.strikeLevel <= 1
      ? isEn
        ? '1st Lock · 30 sec'
        : '1. Kademe · 30 sn'
      : status.strikeLevel === 2
        ? isEn
          ? '2nd Lock · 2 min'
          : '2. Kademe · 2 dk'
        : isEn
          ? '3rd Lock · 10 min'
          : '3. Kademe · 10 dk';

  if (status.locked) {
    wasAuthBruteForceLocked = true;
    const pct = Math.max(0, Math.min(100, (status.remainingMs / Math.max(1, status.durationMs)) * 100));
    const timeStr = formatMmSs(status.remainingMs);

    if (authBox) {
      authBox.classList.remove('hidden');
      if (authTitle) {
        authTitle.textContent = isEn
          ? 'Too many failed attempts'
          : 'Çok fazla hatalı deneme yapıldı';
      }
      if (authTimer) authTimer.textContent = timeStr;
      if (authStage) authStage.textContent = stageLabel;
      if (authFill) authFill.style.width = `${pct.toFixed(2)}%`;
    }
    if (authErrEl) authErrEl.classList.add('hidden');
    if (authSubmit) {
      if (!authSubmit.dataset.origText) {
        authSubmit.dataset.origText = authSubmit.textContent || (isEn ? 'Sign In' : 'Giriş Yap');
      }
      authSubmit.disabled = true;
      authSubmit.textContent = isEn ? `Wait (${timeStr})` : `Tekrar dene (${timeStr})`;
    }
    return;
  }

  if (authBox) authBox.classList.add('hidden');

  if (wasAuthBruteForceLocked) {
    wasAuthBruteForceLocked = false;
    if (authSubmit) {
      authSubmit.disabled = false;
      const isPwdStep = !document.getElementById('authAdminPasswordWrap')?.classList.contains('hidden');
      authSubmit.textContent = isPwdStep
        ? isEn
          ? 'Verify & Sign In'
          : 'Doğrula ve Giriş Yap'
        : isEn
          ? 'Sign In'
          : 'Giriş Yap';
      delete authSubmit.dataset.origText;
    }
  }
}

// ==================== SUSPICIOUS / FAILED ADMIN LOGIN LOG ====================
function readLocalFailedAdminLogs(): FailedAdminLoginEntry[] {
  try {
    const raw = localStorage.getItem(LS_FAILED_ADMIN_LOG);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is FailedAdminLoginEntry =>
        Boolean(x && typeof x === 'object' && typeof x.ts === 'number' && typeof x.role === 'string')
    );
  } catch {
    return [];
  }
}

function writeLocalFailedAdminLogs(list: FailedAdminLoginEntry[]): void {
  try {
    localStorage.setItem(LS_FAILED_ADMIN_LOG, JSON.stringify(list.slice(0, MAX_LOCAL_FAILED_LOGS)));
  } catch {
    // ignore
  }
}

function readSeenAtMs(): number {
  try {
    const n = Number(localStorage.getItem(LS_FAILED_ADMIN_SEEN_AT) || 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function markFailedAdminLogsAsSeen(): void {
  const all = getMergedFailedAdminLogs();
  const newestTs = all.length > 0 ? Math.max(Date.now(), all[0].ts) : Date.now();
  try {
    localStorage.setItem(LS_FAILED_ADMIN_SEEN_AT, String(newestTs));
  } catch {
    // ignore
  }
  syncSecurityAlertBannersAndLog();
}

export function recordFailedAdminAttempt(input: {
  role: 'admin' | 'program_admin';
  idLast4?: string;
  source?: 'login';
}): void {
  const { deviceType, browser } = detectDeviceAndBrowser();
  const cleanLast4 = String(input.idLast4 || '').replace(/\D+/g, '').slice(-4);
  const now = Date.now();
  const entry: FailedAdminLoginEntry = {
    id: `fl_${now}_${Math.random().toString(36).slice(2, 7)}`,
    ts: now,
    role: input.role === 'program_admin' ? 'program_admin' : 'admin',
    idLast4: cleanLast4,
    deviceType,
    browser,
    source: 'login',
  };

  const existing = readLocalFailedAdminLogs();
  existing.unshift(entry);
  writeLocalFailedAdminLogs(existing);

  // Also send to Cloudflare Worker honeypot so main admin sees cross-device attempts
  void reportHoneypotAttempt({
    attemptedRole: entry.role,
    attemptedIdLast4: cleanLast4,
  });

  syncSecurityAlertBannersAndLog();
}

function extractCloudFailedLogs(summary: VisitorAnalyticsSummary | null): {
  entries: FailedAdminLoginEntry[];
  deviceIds: string[];
} {
  if (!summary || !Array.isArray(summary.suspiciousVisitors)) {
    return { entries: [], deviceIds: [] };
  }
  const entries: FailedAdminLoginEntry[] = [];
  const deviceIds: string[] = [];

  for (const v of summary.suspiciousVisitors) {
    if (v.suspiciousAttempts <= 0) continue;
    deviceIds.push(v.id);
    const devLabel =
      v.deviceBrandModel ||
      (v.platform === 'ios' ? 'iPhone / iPad (iOS)' : v.platform === 'android' ? 'Android' : 'Masaüstü');
    if (Array.isArray(v.suspiciousHistory) && v.suspiciousHistory.length > 0) {
      v.suspiciousHistory.forEach((h, idx) => {
        entries.push({
          id: `cf_${v.id}_${h.atMs}_${idx}`,
          ts: Number(h.atMs) || v.suspiciousLastAtMs || v.lastSeenAtMs,
          role: h.role === 'program_admin' ? 'program_admin' : 'admin',
          idLast4: String(h.idLast4 || v.last4 || '').slice(-4),
          deviceType: h.device || devLabel,
          browser: h.browser || v.browser || 'Tarayıcı',
          source: 'cloud',
          ip: h.ip || v.lastIp || '',
          geoLabel: h.geoLabel || v.geoLabel || '',
          cloudDeviceId: v.id,
        });
      });
    } else if (v.suspiciousAttempts > 0) {
      entries.push({
        id: `cf_${v.id}_${v.suspiciousLastAtMs || v.lastSeenAtMs}`,
        ts: v.suspiciousLastAtMs || v.lastSeenAtMs,
        role: 'admin',
        idLast4: String(v.last4 || '').slice(-4),
        deviceType: devLabel,
        browser: v.browser || 'Tarayıcı',
        source: 'cloud',
        ip: v.lastIp || '',
        geoLabel: v.geoLabel || '',
        cloudDeviceId: v.id,
      });
    }
  }
  return { entries, deviceIds };
}

export function getMergedFailedAdminLogs(): FailedAdminLoginEntry[] {
  const local = readLocalFailedAdminLogs();
  const combined = [...cloudSuspiciousEntries, ...local];
  const seenKey = new Map<string, FailedAdminLoginEntry>();

  for (const item of combined) {
    const bucket = Math.floor(item.ts / 6000);
    const key = `${item.role}|${item.idLast4}|${bucket}`;
    const prev = seenKey.get(key);
    if (!prev || (item.source === 'cloud' && prev.source !== 'cloud')) {
      seenKey.set(key, item);
    }
  }

  return Array.from(seenKey.values())
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 60);
}

export async function refreshCloudFailedAdminLogs(force = false): Promise<void> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) return;
  const now = Date.now();
  if (!force && now - lastCloudSecuritySyncAt < 30_000) return;
  lastCloudSecuritySyncAt = now;
  try {
    const summary = await refreshAdminAnalytics(force);
    const extracted = extractCloudFailedLogs(summary);
    cloudSuspiciousEntries = extracted.entries;
    cloudSuspiciousDeviceIds = extracted.deviceIds;
    syncSecurityAlertBannersAndLog();
  } catch {
    // Keep local entries visible even if cloud fetch fails
  }
}

export async function clearAllFailedAdminLogs(): Promise<void> {
  writeLocalFailedAdminLogs([]);
  const idsToClear = [...cloudSuspiciousDeviceIds];
  cloudSuspiciousEntries = [];
  cloudSuspiciousDeviceIds = [];
  try {
    localStorage.setItem(LS_FAILED_ADMIN_SEEN_AT, String(Date.now()));
  } catch {
    // ignore
  }
  syncSecurityAlertBannersAndLog();

  if (idsToClear.length > 0 && getBridge()?.isAdmin()) {
    await Promise.allSettled(
      idsToClear.map((deviceId) => manageHoneypotAdmin({ action: 'clear_device_alert', deviceId }))
    );
  }
}

export function openSecurityLogFromAlert(): void {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) return;
  bridge.triggerHaptic('selection');
  const modalEl = document.getElementById('adminModal');
  if (!modalEl || modalEl.classList.contains('hidden')) {
    bridge.openAdminModal('extras-analytics');
  } else {
    bridge.switchAdminTab('extras-analytics', true);
  }
  window.dispatchEvent(new CustomEvent('inonu-open-analytics-suspicious'));
  markFailedAdminLogsAsSeen();
}

// ==================== CLICK-TO-REVEAL MASKED STUDENT NUMBERS ====================
export function renderRevealableStudentIdHtml(opts: RevealableStudentIdOpts): string {
  const maskedText = String(opts.maskedText || '').trim();
  if (!maskedText) return '';
  const isSuperAdmin = Boolean(getBridge()?.isAdmin());
  const looksMasked = /[•*]/.test(maskedText);
  const cls = opts.className || 'font-mono tabular-nums';

  if (!isSuperAdmin || !looksMasked) {
    return `<span class="${escapeHtml(cls)}">${escapeHtml(maskedText)}</span>`;
  }

  const last4 = String(opts.last4 || maskedText.replace(/\D+/g, '').slice(-4)).slice(-4);
  const authHash = String(opts.authHash || '').trim();
  const studentName = String(opts.studentName || '').trim();
  const fullId = String(opts.fullId || '').trim();

  return `<button type="button" data-reveal-student-id="1" data-masked-text="${escapeHtml(maskedText)}" data-student-hash="${escapeHtml(authHash)}" data-student-last4="${escapeHtml(last4)}" data-student-name="${escapeHtml(studentName)}" data-student-full="${escapeHtml(fullId)}" data-revealed="0" title="Tam numarayı görmek için dokunun" class="admin-reveal-id-btn ${escapeHtml(cls)}"><span data-reveal-text>${escapeHtml(maskedText)}</span><svg class="admin-reveal-eye admin-reveal-eye-off w-3 h-3 shrink-0 opacity-70" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/></svg><svg class="admin-reveal-eye admin-reveal-eye-on w-3 h-3 shrink-0 opacity-85" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg></button>`;
}

async function handleRevealStudentIdClick(btn: HTMLButtonElement): Promise<void> {
  const bridge = getBridge();
  if (!bridge?.isAdmin()) return;

  const isRevealed = btn.getAttribute('data-revealed') === '1';
  const maskedText = btn.getAttribute('data-masked-text') || '';
  const textSpan = btn.querySelector<HTMLElement>('[data-reveal-text]');

  if (isRevealed) {
    btn.setAttribute('data-revealed', '0');
    btn.setAttribute('title', 'Tam numarayı görmek için dokunun');
    btn.classList.remove('is-revealed');
    if (textSpan) textSpan.textContent = maskedText;
    bridge.triggerHaptic('selection');
    return;
  }

  let fullId = (btn.getAttribute('data-student-full') || '').trim();
  if (!/^01\d{9}$/.test(fullId)) {
    const authHash = btn.getAttribute('data-student-hash') || '';
    const last4 = btn.getAttribute('data-student-last4') || '';
    const studentName = btn.getAttribute('data-student-name') || '';
    fullId = (await bridge.resolveFullStudentId?.({ authHash, last4, studentName })) || '';
  }

  if (/^01\d{9}$/.test(fullId)) {
    btn.setAttribute('data-student-full', fullId);
    btn.setAttribute('data-revealed', '1');
    btn.setAttribute('title', 'Numarayı gizlemek için dokunun');
    btn.classList.add('is-revealed');
    const suffixMatch = maskedText.match(/(\s*[·\-–]\s*.+)$/);
    const revealedDisplay = suffixMatch ? `${fullId}${suffixMatch[1]}` : fullId;
    if (textSpan) textSpan.textContent = revealedDisplay;
    bridge.triggerHaptic('light');
  } else {
    bridge.triggerHaptic('warning');
    const isEn = getLang() === 'en';
    bridge.showToast(
      isEn
        ? 'Full student ID not found in directory for this record.'
        : 'Bu kaydın tam öğrenci numarası rehberde bulunamadı.'
    );
  }
}

export function syncSecurityAlertBannersAndLog(): void {
  const bridge = getBridge();
  const isSuperAdmin = Boolean(bridge?.isAdmin());
  const isEn = getLang() === 'en';
  const allLogs = getMergedFailedAdminLogs();
  const seenAt = readSeenAtMs();
  const unreadLogs = allLogs.filter((entry) => entry.ts > seenAt);
  const unreadCount = unreadLogs.length;
  const latest = unreadLogs[0] || allLogs[0] || null;

  // 1) Compact Top Alert Banner on Main Screen (#adminSuspiciousTopBanner) — Super Admin only
  const mainBanner = document.getElementById('adminSuspiciousTopBanner');
  if (mainBanner) {
    const showMain = isSuperAdmin && unreadCount > 0;
    mainBanner.classList.toggle('hidden', !showMain);
    if (showMain && latest) {
      const titleEl = document.getElementById('adminSuspiciousTopTitle');
      const metaEl = document.getElementById('adminSuspiciousTopMeta');
      const roleStr =
        latest.role === 'program_admin'
          ? 'Program Admin'
          : isEn
            ? 'Main Admin'
            : 'Yönetici';
      if (titleEl) {
        titleEl.textContent = isEn
          ? `Suspicious login attempt detected (${unreadCount})`
          : `Şüpheli giriş denemesi tespit edildi (${unreadCount})`;
      }
      if (metaEl) {
        const timeStr = formatShortTime(latest.ts);
        metaEl.textContent = `${roleStr} · ${latest.deviceType}${timeStr ? ` · ${timeStr}` : ''}`;
      }
    }
  }

  // 2) Compact Top Alert Banner inside Admin Hub (#adminHubSuspiciousBanner) — Super Admin only
  const hubBanner = document.getElementById('adminHubSuspiciousBanner');
  if (hubBanner) {
    const showHub = isSuperAdmin && unreadCount > 0;
    hubBanner.classList.toggle('hidden', !showHub);
    if (showHub && latest) {
      const hubTitle = document.getElementById('adminHubSuspiciousTitle');
      const hubSub = document.getElementById('adminHubSuspiciousSub');
      const roleStr = latest.role === 'program_admin' ? 'Admin' : 'Yönetici';
      if (hubTitle) {
        hubTitle.textContent = isEn
          ? `Failed admin login detected (${unreadCount})`
          : `Hatalı yönetici/admin girişi tespit edildi (${unreadCount})`;
      }
      if (hubSub) {
        hubSub.textContent = isEn
          ? `Latest: ${roleStr} · ${latest.deviceType} · Tap to review`
          : `Son: ${roleStr} · ${latest.deviceType} (${latest.browser}) · İncelemek için dokun`;
      }
    }
  }
}

// ==================== TICKER & INITIALIZATION ====================
function startTickerLoop(): void {
  if (countdownTimerId !== null) return;
  countdownTimerId = window.setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    syncBruteForceCountdownUI();
    if (!getAuthBruteForceStatus().locked && countdownTimerId !== null) {
      window.clearInterval(countdownTimerId);
      countdownTimerId = null;
    }
  }, 1000);
}

export function initAdminBiometricAndLock(): void {
  if (initialized) return;
  initialized = true;

  cleanupLegacyRemovedSecurityStorage();
  syncBruteForceCountdownUI();
  if (getAuthBruteForceStatus().locked) {
    startTickerLoop();
  }

  if (!uiListenersBound) {
    uiListenersBound = true;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        syncBruteForceCountdownUI();
        syncSecurityAlertBannersAndLog();
        if (getBridge()?.isAdmin()) {
          void refreshCloudFailedAdminLogs(false);
        }
      }
    });

    // Global delegated click-to-reveal for masked student numbers (Super Admin only)
    document.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>('[data-reveal-student-id="1"]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      void handleRevealStudentIdClick(btn);
    });
  }

  // Top Suspicious Alert Banners (Main App Top & Admin Hub Top) -> One-tap open Security Log
  document.getElementById('adminSuspiciousTopBanner')?.addEventListener('click', () => {
    openSecurityLogFromAlert();
  });
  document.getElementById('adminHubSuspiciousBanner')?.addEventListener('click', () => {
    openSecurityLogFromAlert();
  });

  // Refresh cloud suspicious logs when Active Sessions tab is opened
  window.addEventListener('inonu-admin-tab-changed', (ev: Event) => {
    const detail = (ev as CustomEvent<{ tabKey?: string }>).detail;
    if (detail?.tabKey === 'extras-analytics' && getBridge()?.isAdmin()) {
      markFailedAdminLogsAsSeen();
      void refreshCloudFailedAdminLogs(false);
    }
  });

  // Cross-tab storage synchronization
  window.addEventListener('storage', (ev) => {
    if (ev.key === LS_BRUTEFORCE) {
      syncBruteForceCountdownUI();
    } else if (ev.key === LS_FAILED_ADMIN_LOG || ev.key === LS_FAILED_ADMIN_SEEN_AT) {
      syncSecurityAlertBannersAndLog();
    }
  });

  // Expose helper API on window for legacyApp & other modules
  (window as unknown as {
    __INONU_ADMIN_SECURITY__?: {
      syncAllUI: () => void;
      getBruteForceStatus: typeof getAuthBruteForceStatus;
      recordLoginFailure: typeof recordAuthLoginFailure;
      clearBruteForce: typeof clearAuthBruteForceState;
      syncBruteForceUI: typeof syncBruteForceCountdownUI;
      recordFailedAdminAttempt: typeof recordFailedAdminAttempt;
      refreshCloudSecurityLogs: typeof refreshCloudFailedAdminLogs;
      openSecurityLog: typeof openSecurityLogFromAlert;
      renderRevealableIdHtml: typeof renderRevealableStudentIdHtml;
      formatDurationLabel: typeof formatDurationLabel;
    };
  }).__INONU_ADMIN_SECURITY__ = {
    syncAllUI: () => {
      syncBruteForceCountdownUI();
      syncSecurityAlertBannersAndLog();
    },
    getBruteForceStatus: getAuthBruteForceStatus,
    recordLoginFailure: recordAuthLoginFailure,
    clearBruteForce: clearAuthBruteForceState,
    syncBruteForceUI: syncBruteForceCountdownUI,
    recordFailedAdminAttempt,
    refreshCloudSecurityLogs: refreshCloudFailedAdminLogs,
    openSecurityLog: openSecurityLogFromAlert,
    renderRevealableIdHtml: renderRevealableStudentIdHtml,
    formatDurationLabel,
  };

  syncBruteForceCountdownUI();
  syncSecurityAlertBannersAndLog();

  if (getBridge()?.isAdmin()) {
    window.setTimeout(() => {
      void refreshCloudFailedAdminLogs(false);
    }, 1200);
  }
}
