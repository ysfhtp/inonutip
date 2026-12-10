import {
  cfStoreRequest,
  mutateCachedCloudSnapshot,
  subscribeCloudSnapshot,
  type Unsubscribe,
} from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';
import { getLiveStore, subscribeLiveStore } from './liveStore.ts';

type StudyStatus = 'studying' | 'break' | 'paused';
type TimerMode = 'stopwatch' | 'pomodoro25' | 'pomodoro50';
type LobbyTab = 'join' | 'create' | 'spots';
type SharedPhase = 'idle' | 'focus' | 'break';
type SharedMode = '25_5' | '50_10';
type SpotLevel = 'empty' | 'moderate' | 'full';
type SpotQuietTag = '' | 'quiet' | 'seats' | 'busy';

interface StudyRoomDoc {
  id: string;
  code: string;
  name: string;
  topic: string;
  isPublic: boolean;
  creatorKey: string;
  creatorName: string;
  activeCount: number;
  sharedPhase: SharedPhase;
  sharedMode: SharedMode;
  sharedEndsAtMs: number;
  sharedDurationSec: number;
  sharedStartedBy: string;
  sharedCycleCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

interface StudyRoomMemberDoc {
  memberKey: string;
  name: string;
  group: string;
  prog: '' | 'tr' | 'en';
  status: StudyStatus;
  mode: TimerMode;
  subject: string;
  accumulatedSec: number;
  startedAtMs: number;
  pomodoroEndsAtMs: number;
  streakDays: number;
  joinedAtMs: number;
  lastHeartbeatMs: number;
  updatedAtMs: number;
}

interface StudyRoomReactionDoc {
  id: string;
  memberKey: string;
  senderName: string;
  emoji: string;
  text: string;
  createdAtMs: number;
}

interface CampusSpotDoc {
  id: string;
  level: SpotLevel;
  quietTag: SpotQuietTag;
  reporterName: string;
  reporterKey: string;
  reportCount: number;
  updatedAtMs: number;
}

interface CampusSpotMeta {
  id: string;
  nameTr: string;
  nameEn: string;
  subTr: string;
  subEn: string;
}

const CAMPUS_SPOTS: CampusSpotMeta[] = [
  { id: 'merkez_kutuphane', nameTr: 'Merkez Kütüphane', nameEn: 'Central Library', subTr: 'Ana bina çalışma salonları', subEn: 'Main building reading halls' },
  { id: 'tip_okuma_salonu', nameTr: 'Tıp Okuma Salonu', nameEn: 'Med Reading Hall', subTr: 'Tıp Fakültesi sessiz salon', subEn: 'Faculty quiet study room' },
  { id: 'donem1_amfi', nameTr: 'Dönem 1 Amfisi', nameEn: 'Year 1 Amphitheater', subTr: 'Ders sonrası çalışma alanı', subEn: 'Post-lecture study seating' },
  { id: 'tip_calisma_alani', nameTr: 'Tıp Çalışma Alanı', nameEn: 'Med Study Lounge', subTr: 'Grup çalışma ve masa alanı', subEn: 'Group desks & lounge' },
];

const ACTIVE_ROOM_LS_KEY = 'inonu_active_study_room_v1';
const FOCUS_STREAK_LS_KEY = 'inonu_focus_streak_dates_v1';
const HEARTBEAT_MS = 90_000;
const STALE_STUDY_MS = 300_000; // 5 min heartbeat grace window
const RING_RADIUS = 58;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

let initialized = false;
let modalOpen = false;
let publicRooms: StudyRoomDoc[] = [];
let activeRoom: StudyRoomDoc | null = null;
let roomMembers: StudyRoomMemberDoc[] = [];
let roomReactions: StudyRoomReactionDoc[] = [];
let seenReactionIds = new Set<string>();
let reactionsInitialized = false;
let campusSpotsMap = new Map<string, CampusSpotDoc>();
let myMember: StudyRoomMemberDoc | null = null;
let lobbyTab: LobbyTab = 'join';
let createIsPublic = true;
let lobbyError = '';
let busyAction = false;

let unsubPublicRooms: Unsubscribe | null = null;
let unsubActiveRoom: Unsubscribe | null = null;
let unsubRoomMembers: Unsubscribe | null = null;
let unsubRoomReactions: Unsubscribe | null = null;
let unsubCampusSpots: Unsubscribe | null = null;
let tickIntervalId: number | null = null;
let heartbeatIntervalId: number | null = null;
let pomodoroNotifiedEndMs = 0;
let sharedPhaseNotifiedEndMs = 0;
type SegRect = { left: number; top: number; width: number; height: number };
const LOBBY_TAB_ORDER: LobbyTab[] = ['join', 'create', 'spots'];

let lastRenderKey = '';
let lastLobbyTabIdx = 0;
let lastLobbySegRect: SegRect | null = null;
let lastTimerSegRect: SegRect | null = null;
let closeAnimTimer: number | null = null;

function syncSegIndicator(
  barEl: HTMLElement | null,
  indicatorEl: HTMLElement | null,
  activeBtn: HTMLElement | null,
  prevRect: SegRect | null,
  animate: boolean
): SegRect | null {
  if (!barEl || !indicatorEl || !activeBtn || activeBtn.offsetWidth === 0 || activeBtn.offsetHeight === 0) {
    if (indicatorEl) indicatorEl.style.opacity = '0';
    return prevRect;
  }
  const left = activeBtn.offsetLeft;
  const top = activeBtn.offsetTop;
  const width = activeBtn.offsetWidth;
  const height = activeBtn.offsetHeight;
  indicatorEl.style.opacity = '1';
  if (animate && prevRect && (prevRect.left !== left || prevRect.width !== width)) {
    indicatorEl.style.transition = 'none';
    indicatorEl.style.width = `${prevRect.width}px`;
    indicatorEl.style.height = `${prevRect.height}px`;
    indicatorEl.style.transform = `translate3d(${prevRect.left}px, ${prevRect.top}px, 0)`;
    void indicatorEl.offsetWidth;
    indicatorEl.style.transition = '';
    requestAnimationFrame(() => {
      indicatorEl.style.width = `${width}px`;
      indicatorEl.style.height = `${height}px`;
      indicatorEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    });
  } else {
    indicatorEl.style.transition = 'none';
    indicatorEl.style.width = `${width}px`;
    indicatorEl.style.height = `${height}px`;
    indicatorEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    void indicatorEl.offsetWidth;
    indicatorEl.style.transition = '';
  }
  return { left, top, width, height };
}

function rollTextSafe(el: HTMLElement | null, val: string): void {
  if (!el) return;
  if (window.__INONU_FX__?.rollText) {
    window.__INONU_FX__.rollText(el, val);
  } else {
    el.textContent = val;
  }
}

function getLocalIsoDate(offsetDays = 0): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function loadFocusDates(): string[] {
  try {
    const raw = localStorage.getItem(FOCUS_STREAK_LS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x));
  } catch {
    return [];
  }
}

function recordFocusDayToday(): number {
  const today = getLocalIsoDate(0);
  const set = new Set(loadFocusDates());
  set.add(today);
  const sorted = Array.from(set).sort().slice(-120);
  try {
    localStorage.setItem(FOCUS_STREAK_LS_KEY, JSON.stringify(sorted));
  } catch {
    // ignore storage quota
  }
  return computeCurrentStreakDays();
}

function computeCurrentStreakDays(): number {
  const set = new Set(loadFocusDates());
  if (set.size === 0) return 0;
  let offset = set.has(getLocalIsoDate(0)) ? 0 : set.has(getLocalIsoDate(-1)) ? -1 : 1;
  if (offset > 0) return 0;
  let streak = 0;
  while (set.has(getLocalIsoDate(offset))) {
    streak += 1;
    offset -= 1;
    if (streak >= 3650) break;
  }
  return streak;
}

function formatRelativeAgo(tsMs: number, en: boolean): string {
  if (!tsMs) return en ? 'No reports yet' : 'Henüz bildirim yok';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return en ? 'Just now' : 'Az önce';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return en ? `${mins}m ago` : `${mins} dk önce`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return en ? `${hrs}h ago` : `${hrs} sa önce`;
  const days = Math.floor(hrs / 24);
  return en ? `${days}d ago` : `${days} gün önce`;
}

function spawnEmojiBurst(emoji: string): void {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  const el = document.createElement('div');
  el.className = 'sr-emoji-burst';
  el.textContent = emoji;
  const startX = Math.max(24, Math.min(window.innerWidth - 48, window.innerWidth * (0.3 + Math.random() * 0.4)));
  const startY = Math.max(100, window.innerHeight * 0.56);
  el.style.left = `${startX.toFixed(0)}px`;
  el.style.top = `${startY.toFixed(0)}px`;
  el.style.setProperty('--bx', `${((Math.random() - 0.5) * 64).toFixed(0)}px`);
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 1200);
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function makeRoomId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `room_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getPomodoroDurationSec(mode: TimerMode): number {
  if (mode === 'pomodoro25') return 25 * 60;
  if (mode === 'pomodoro50') return 50 * 60;
  return 0;
}

function computeLiveTotalSec(m: StudyRoomMemberDoc, nowMs: number): number {
  const base = Math.max(0, Math.floor(Number(m.accumulatedSec) || 0));
  if (m.status !== 'studying' || !m.startedAtMs || m.startedAtMs <= 0) {
    return base;
  }
  const hb = Number(m.lastHeartbeatMs) || m.startedAtMs;
  const effectiveNow = nowMs - hb > STALE_STUDY_MS ? hb + STALE_STUDY_MS : nowMs;
  const delta = Math.max(0, Math.floor((effectiveNow - m.startedAtMs) / 1000));
  return Math.min(864000, base + delta);
}

function computeRingProgress(m: StudyRoomMemberDoc, nowMs: number): number {
  if (m.mode !== 'stopwatch') {
    const targetSec = getPomodoroDurationSec(m.mode);
    if (targetSec <= 0) return 0;
    if (m.status === 'studying' && m.pomodoroEndsAtMs > 0) {
      const remSec = Math.max(0, (m.pomodoroEndsAtMs - nowMs) / 1000);
      return Math.min(1, Math.max(0, 1 - remSec / targetSec));
    }
    return 0;
  }
  // Stopwatch: subtle 60-minute dial cycle
  const total = computeLiveTotalSec(m, nowMs);
  if (total === 0) return 0;
  return ((total % 3600) / 3600) || 1;
}

function isMemberStaleStudying(m: StudyRoomMemberDoc, nowMs: number): boolean {
  if (m.status !== 'studying') return false;
  const hb = Number(m.lastHeartbeatMs) || m.startedAtMs || 0;
  return hb > 0 && nowMs - hb > STALE_STUDY_MS;
}

function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function playGentleChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.58);
  } catch {
    // ignore audio restrictions
  }
}

function normalizeRoomDoc(id: string, raw: Record<string, unknown>): StudyRoomDoc | null {
  const code = String(raw.code || '').trim().toUpperCase();
  const name = String(raw.name || '').trim();
  const creatorKey = String(raw.creatorKey || '').trim().toLowerCase();
  if (!name || !/^[A-Z0-9]{6}$/.test(code) || !/^[a-f0-9]{32}$/.test(creatorKey)) return null;
  const sharedPhase: SharedPhase =
    raw.sharedPhase === 'focus' ? 'focus' : raw.sharedPhase === 'break' ? 'break' : 'idle';
  const sharedMode: SharedMode = raw.sharedMode === '50_10' ? '50_10' : '25_5';
  return {
    id,
    code,
    name: name.slice(0, 60),
    topic: String(raw.topic || '').trim().slice(0, 80),
    isPublic: Boolean(raw.isPublic),
    creatorKey,
    creatorName: String(raw.creatorName || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
    activeCount: Math.max(0, Math.min(200, Math.floor(Number(raw.activeCount) || 0))),
    sharedPhase,
    sharedMode,
    sharedEndsAtMs: Math.max(0, Math.floor(Number(raw.sharedEndsAtMs) || 0)),
    sharedDurationSec: Math.max(0, Math.min(7200, Math.floor(Number(raw.sharedDurationSec) || 0))),
    sharedStartedBy: String(raw.sharedStartedBy || '').trim().slice(0, 80),
    sharedCycleCount: Math.max(0, Math.min(1000, Math.floor(Number(raw.sharedCycleCount) || 0))),
    createdAtMs: Number(raw.createdAtMs) || 0,
    updatedAtMs: Number(raw.updatedAtMs) || 0,
  };
}

function normalizeMemberDoc(memberId: string, raw: Record<string, unknown>): StudyRoomMemberDoc | null {
  const key = String(raw.memberKey || memberId).trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(key)) return null;
  const status: StudyStatus =
    raw.status === 'studying' ? 'studying' : raw.status === 'break' ? 'break' : 'paused';
  const mode: TimerMode =
    raw.mode === 'pomodoro25'
      ? 'pomodoro25'
      : raw.mode === 'pomodoro50'
        ? 'pomodoro50'
        : 'stopwatch';
  const prog: '' | 'tr' | 'en' = raw.prog === 'tr' ? 'tr' : raw.prog === 'en' ? 'en' : '';
  return {
    memberKey: key,
    name: String(raw.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
    group: String(raw.group || '').trim().slice(0, 12),
    prog,
    status,
    mode,
    subject: String(raw.subject || '').trim().slice(0, 80),
    accumulatedSec: Math.max(0, Math.min(864000, Math.floor(Number(raw.accumulatedSec) || 0))),
    startedAtMs: Math.max(0, Math.floor(Number(raw.startedAtMs) || 0)),
    pomodoroEndsAtMs: Math.max(0, Math.floor(Number(raw.pomodoroEndsAtMs) || 0)),
    streakDays: Math.max(0, Math.min(3650, Math.floor(Number(raw.streakDays) || 0))),
    joinedAtMs: Math.max(0, Math.floor(Number(raw.joinedAtMs) || 0)),
    lastHeartbeatMs: Math.max(0, Math.floor(Number(raw.lastHeartbeatMs) || 0)),
    updatedAtMs: Math.max(0, Math.floor(Number(raw.updatedAtMs) || 0)),
  };
}

function normalizeReactionDoc(id: string, raw: Record<string, unknown>): StudyRoomReactionDoc | null {
  const memberKey = String(raw.memberKey || '').trim().toLowerCase();
  const emoji = String(raw.emoji || '').trim().slice(0, 12);
  if (!/^[a-f0-9]{32}$/.test(memberKey) || !emoji) return null;
  return {
    id,
    memberKey,
    senderName: String(raw.senderName || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
    emoji,
    text: String(raw.text || '').trim().slice(0, 120),
    createdAtMs: Math.max(0, Math.floor(Number(raw.createdAtMs) || 0)),
  };
}

function normalizeCampusSpotDoc(id: string, raw: Record<string, unknown>): CampusSpotDoc | null {
  const level: SpotLevel = raw.level === 'full' ? 'full' : raw.level === 'moderate' ? 'moderate' : 'empty';
  const quietTag: SpotQuietTag =
    raw.quietTag === 'quiet' ? 'quiet' : raw.quietTag === 'seats' ? 'seats' : raw.quietTag === 'busy' ? 'busy' : '';
  const reporterKey = String(raw.reporterKey || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(reporterKey)) return null;
  return {
    id,
    level,
    quietTag,
    reporterName: String(raw.reporterName || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
    reporterKey,
    reportCount: Math.max(0, Math.min(1000000, Math.floor(Number(raw.reportCount) || 0))),
    updatedAtMs: Math.max(0, Math.floor(Number(raw.updatedAtMs) || 0)),
  };
}

export function initStudyRooms(): void {
  if (initialized) return;
  initialized = true;

  const overlay = document.createElement('div');
  overlay.id = 'studyRoomsModal';
  overlay.className = 'fb-overlay sr-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="studyRoomsCard" class="sr-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="srModalTitle">
      <div class="sheet-grabber-wrap" aria-hidden="true">
        <div class="bs-grabber"></div>
      </div>

      <div class="sr-header">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="sr-header-icon shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l2.5 1.5M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg>
          </span>
          <div class="min-w-0">
            <h3 id="srModalTitle" class="text-[15px] sm:text-base font-bold text-slate-900 dark:text-white leading-tight truncate">Çalışma Odaları</h3>
            <p id="srModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Arkadaşlarınla ortak çalışma ve odak takibi</p>
          </div>
        </div>
        <button id="btnCloseStudyRooms" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 transition" aria-label="Kapat">✕</button>
      </div>

      <div id="srBody" class="sr-body"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const titleEl = document.getElementById('srModalTitle')!;
  const subEl = document.getElementById('srModalSub')!;
  const bodyEl = document.getElementById('srBody')!;
  const closeBtn = document.getElementById('btnCloseStudyRooms') as HTMLButtonElement;
  const headerDot = document.getElementById('studyRoomsHeaderDot');

  const isEn = () => getBridge()?.getState().lang === 'en';
  const getSession = () => getBridge()?.getSession() || null;

  const syncHeaderDot = () => {
    if (!headerDot) return;
    const inRoom = Boolean(activeRoom);
    headerDot.classList.toggle('hidden', !inRoom);
    headerDot.classList.remove('animate-pulse');
  };

  const syncStaticLabels = () => {
    const en = isEn();
    titleEl.textContent = activeRoom ? activeRoom.name : en ? 'Study Rooms' : 'Çalışma Odaları';
    subEl.textContent = activeRoom
      ? [
          `#${activeRoom.code}`,
          activeRoom.topic || '',
          `${roomMembers.length} ${en ? 'in room' : 'odada'}`,
        ]
          .filter(Boolean)
          .join(' · ')
      : en
        ? 'Shared study sessions with classmates'
        : 'Arkadaşlarınla ortak çalışma ve odak takibi';

    const headerBtn = document.getElementById('btnOpenStudyRooms');
    if (headerBtn) {
      headerBtn.setAttribute('aria-label', en ? 'Study Rooms' : 'Çalışma Odaları');
      headerBtn.setAttribute('title', en ? 'Study Rooms' : 'Çalışma Odaları');
    }
    syncHeaderDot();
  };

  const getTodayQuickSubjects = (): string[] => {
    const bridge = getBridge();
    if (!bridge) return [];
    const st = bridge.getState();
    const live = bridge.getLiveSummary();
    const days = bridge.getScheduleDays(st.lang);
    const today = days.find((d) => d.date === live.todayStr) || days.find((d) => d.date === st.selectedDate);
    if (!today) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of today.slots || []) {
      const label = String(s.title || '').trim();
      if (!label || /^(bağımsız çalışma|independent study|seçmeli ders|elective)/i.test(label)) continue;
      const short = label.length > 32 ? `${label.slice(0, 31)}…` : label;
      if (!seen.has(short)) {
        seen.add(short);
        out.push(short);
      }
      if (out.length >= 4) break;
    }
    return out;
  };

  const persistActiveRoomId = (roomId: string | null) => {
    try {
      if (roomId) localStorage.setItem(ACTIVE_ROOM_LS_KEY, roomId);
      else localStorage.removeItem(ACTIVE_ROOM_LS_KEY);
    } catch {
      // ignore
    }
  };

  const saveMyMemberState = async (next: StudyRoomMemberDoc) => {
    if (!activeRoom) return;
    myMember = next;
    const nextMembers = roomMembers.filter((m) => m.memberKey !== next.memberKey);
    nextMembers.push(next);
    roomMembers = nextMembers;
    syncHeaderDot();
    const res = await cfStoreRequest<{
      ok?: boolean;
      room?: Record<string, unknown>;
      members?: Record<string, unknown>[];
    }>(`study-rooms/${encodeURIComponent(activeRoom.id)}/members/${encodeURIComponent(next.memberKey)}`, {
      method: 'PUT',
      body: next,
    });
    if (res.ok && res.data?.room && activeRoom) {
      const parsed = normalizeRoomDoc(activeRoom.id, res.data.room);
      if (parsed) activeRoom = parsed;
    }
  };

  const stopActiveRoomListeners = () => {
    unsubActiveRoom?.();
    unsubActiveRoom = null;
    unsubRoomMembers?.();
    unsubRoomMembers = null;
    unsubRoomReactions?.();
    unsubRoomReactions = null;
    roomReactions = [];
    seenReactionIds = new Set();
    reactionsInitialized = false;
    if (heartbeatIntervalId !== null) {
      window.clearInterval(heartbeatIntervalId);
      heartbeatIntervalId = null;
    }
  };

  const stopTickInterval = () => {
    if (tickIntervalId !== null) {
      window.clearInterval(tickIntervalId);
      tickIntervalId = null;
    }
  };

  const ensureCampusSpotsListener = () => {
    if (unsubCampusSpots) return;
    unsubCampusSpots = subscribeCloudSnapshot((snap) => {
      const nextMap = new Map<string, CampusSpotDoc>();
      for (const [id, raw] of Object.entries(snap.bundle.campusSpots || {})) {
        if (!raw || typeof raw !== 'object') continue;
        const parsed = normalizeCampusSpotDoc(id, raw);
        if (parsed) nextMap.set(parsed.id, parsed);
      }
      campusSpotsMap = nextMap;
      if (modalOpen && !activeRoom) render();
    });
  };

  const reportCampusSpot = async (spotId: string, level: SpotLevel, quietTag?: SpotQuietTag) => {
    const session = getSession();
    if (!session || !session.hash) return;
    const prev = campusSpotsMap.get(spotId);
    const nextTag: SpotQuietTag = quietTag !== undefined ? quietTag : (prev?.quietTag || (level === 'empty' ? 'seats' : level === 'moderate' ? 'quiet' : 'busy'));
    const payload: CampusSpotDoc = {
      id: spotId,
      level,
      quietTag: nextTag,
      reporterName: String(session.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
      reporterKey: session.hash,
      reportCount: Math.min(1000000, (prev?.reportCount || 0) + 1),
      updatedAtMs: Date.now(),
    };
    campusSpotsMap.set(spotId, payload);
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.campusSpots[spotId] = payload as unknown as Record<string, unknown>;
    });
    getBridge()?.triggerHaptic('selection');
    render();
    const res = await cfStoreRequest(`campusSpots/${encodeURIComponent(spotId)}`, {
      method: 'PUT',
      body: payload,
    });
    if (res.ok) {
      const spotMeta = CAMPUS_SPOTS.find((s) => s.id === spotId);
      const en = isEn();
      getBridge()?.showToast(
        en
          ? `Updated ${spotMeta?.nameEn || spotId}`
          : `${spotMeta?.nameTr || spotId} durumu güncellendi`
      );
    }
  };

  const clearCampusSpotReport = async (spotId: string) => {
    const session = getSession();
    if (!session || !session.hash) return;
    const prev = campusSpotsMap.get(spotId);
    if (!prev) return;
    if (prev.reporterKey !== session.hash && !session.isAdmin) return;

    campusSpotsMap.delete(spotId);
    mutateCachedCloudSnapshot((draft) => {
      delete draft.bundle.campusSpots[spotId];
    });
    getBridge()?.triggerHaptic('light');
    render();
    const res = await cfStoreRequest(
      `campusSpots/${encodeURIComponent(spotId)}?reporterKey=${encodeURIComponent(session.hash)}`,
      {
        method: 'DELETE',
        admin: Boolean(session.isAdmin),
      },
    );
    if (res.ok) {
      const spotMeta = CAMPUS_SPOTS.find((s) => s.id === spotId);
      const en = isEn();
      getBridge()?.showToast(
        en
          ? `Removed report for ${spotMeta?.nameEn || spotId}`
          : `${spotMeta?.nameTr || spotId} bildirimin kaldırıldı`
      );
    } else {
      campusSpotsMap.set(spotId, prev);
      mutateCachedCloudSnapshot((draft) => {
        draft.bundle.campusSpots[spotId] = prev as unknown as Record<string, unknown>;
      });
      render();
    }
  };

  const setSharedPomodoroPhase = async (
    phase: SharedPhase,
    mode: SharedMode = activeRoom?.sharedMode || '25_5'
  ) => {
    const session = getSession();
    if (!activeRoom || !session) return;
    const now = Date.now();
    const durationSec =
      phase === 'focus'
        ? mode === '50_10'
          ? 50 * 60
          : 25 * 60
        : phase === 'break'
          ? mode === '50_10'
            ? 10 * 60
            : 5 * 60
          : 0;
    const nextCycle =
      phase === 'break' && activeRoom.sharedPhase === 'focus'
        ? Math.min(1000, (activeRoom.sharedCycleCount || 0) + 1)
        : activeRoom.sharedCycleCount || 0;
    const updated: StudyRoomDoc = {
      ...activeRoom,
      sharedPhase: phase,
      sharedMode: mode,
      sharedDurationSec: durationSec,
      sharedEndsAtMs: durationSec > 0 ? now + durationSec * 1000 : 0,
      sharedStartedBy: String(session.name || 'Öğrenci').trim().slice(0, 80),
      sharedCycleCount: nextCycle,
      updatedAtMs: now,
    };
    sharedPhaseNotifiedEndMs = 0;
    activeRoom = updated;
    getBridge()?.triggerHaptic(phase === 'focus' ? 'success' : 'selection');
    if (phase === 'focus') {
      recordFocusDayToday();
    }
    const res = await cfStoreRequest(`study-rooms/${encodeURIComponent(updated.id)}`, {
      method: 'PUT',
      body: updated,
    });
    if (res.ok && myMember) {
      if (phase === 'focus' && myMember.status !== 'studying') {
        await setTimerStatus('studying');
      } else if (phase === 'break' && myMember.status === 'studying') {
        await setTimerStatus('break');
      }
    }
    render();
  };

  const sendRoomCheer = async (emoji: string, text = '') => {
    const session = getSession();
    if (!activeRoom || !session?.hash) return;
    const cleanEmoji = emoji.trim().slice(0, 12);
    const cleanText = text.trim().slice(0, 120);
    if (!cleanEmoji) return;
    const id = `rx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const payload: StudyRoomReactionDoc = {
      id,
      memberKey: session.hash,
      senderName: String(session.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
      emoji: cleanEmoji,
      text: cleanText,
      createdAtMs: Date.now(),
    };
    seenReactionIds.add(id);
    roomReactions = [payload, ...roomReactions].slice(0, 12);
    spawnEmojiBurst(cleanEmoji);
    getBridge()?.triggerHaptic('selection');
    if (modalOpen && activeRoom) render();
    await cfStoreRequest(`study-rooms/${encodeURIComponent(activeRoom.id)}/reactions`, {
      method: 'POST',
      body: payload,
    });
  };

  const fetchPublicRoomsOnce = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const res = await cfStoreRequest<{ ok?: boolean; rooms?: Record<string, unknown>[] }>(
      'study-rooms',
      { method: 'GET' },
    );
    if (!res.ok || !Array.isArray(res.data?.rooms)) return;
    const list: StudyRoomDoc[] = [];
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const raw of res.data.rooms) {
      if (!raw || typeof raw !== 'object') continue;
      const parsed = normalizeRoomDoc(String(raw.id || ''), raw);
      if (parsed && parsed.id !== 'sys_analytics_v1' && (parsed.updatedAtMs >= cutoff || parsed.activeCount > 0)) {
        list.push(parsed);
      }
    }
    list.sort((a, b) => b.activeCount - a.activeCount || b.updatedAtMs - a.updatedAtMs);
    publicRooms = list;
    if (modalOpen && !activeRoom) render();
  };

  const ensurePublicRoomsListener = () => {
    if (unsubPublicRooms) {
      void fetchPublicRoomsOnce();
      return;
    }
    void fetchPublicRoomsOnce();
    const timer = window.setInterval(() => {
      if (!modalOpen || activeRoom) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchPublicRoomsOnce();
    }, 15_000);
    unsubPublicRooms = () => window.clearInterval(timer);
  };

  const subscribeToRoom = (room: StudyRoomDoc) => {
    stopActiveRoomListeners();
    activeRoom = room;
    persistActiveRoomId(room.id);
    syncStaticLabels();

    let cancelled = false;
    const pollRoomState = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const res = await cfStoreRequest<{
        ok?: boolean;
        exists?: boolean;
        room?: Record<string, unknown> | null;
        members?: Record<string, unknown>[];
        reactions?: Record<string, unknown>[];
      }>(`study-rooms/${encodeURIComponent(room.id)}`, { method: 'GET' });
      if (cancelled || !res.ok || !res.data) return;

      if (res.data.exists === false || !res.data.room) {
        const en = isEn();
        stopActiveRoomListeners();
        activeRoom = null;
        myMember = null;
        roomMembers = [];
        persistActiveRoomId(null);
        syncStaticLabels();
        getBridge()?.showToast(en ? 'Study room was closed' : 'Çalışma odası kapatıldı');
        if (modalOpen) render();
        return;
      }

      const parsedRoom = normalizeRoomDoc(room.id, res.data.room);
      if (parsedRoom) {
        const prevPhase = activeRoom?.sharedPhase;
        activeRoom = parsedRoom;
        if (prevPhase === 'focus' && parsedRoom.sharedPhase === 'break') {
          playGentleChime();
          getBridge()?.triggerHaptic('success');
          getBridge()?.showToast(isEn() ? 'Shared break started.' : 'Ortak mola başladı.');
        }
      }

      const session = getSession();
      const memList: StudyRoomMemberDoc[] = [];
      for (const rawM of res.data.members || []) {
        if (!rawM || typeof rawM !== 'object') continue;
        const m = normalizeMemberDoc(String(rawM.memberKey || ''), rawM);
        if (m) memList.push(m);
      }
      roomMembers = memList;
      if (session?.hash) {
        const mine = memList.find((m) => m.memberKey === session.hash) || null;
        if (mine) myMember = mine;
      }

      const rxList: StudyRoomReactionDoc[] = [];
      for (const rawR of res.data.reactions || []) {
        if (!rawR || typeof rawR !== 'object') continue;
        const rx = normalizeReactionDoc(String(rawR.id || ''), rawR);
        if (rx) rxList.push(rx);
      }
      rxList.sort((a, b) => b.createdAtMs - a.createdAtMs);
      const recent = rxList.slice(0, 12);
      if (reactionsInitialized) {
        for (const rx of recent) {
          if (!seenReactionIds.has(rx.id)) {
            seenReactionIds.add(rx.id);
            if (modalOpen && Date.now() - rx.createdAtMs < 15_000) {
              spawnEmojiBurst(rx.emoji);
            }
          }
        }
      } else {
        recent.forEach((rx) => seenReactionIds.add(rx.id));
        reactionsInitialized = true;
      }
      roomReactions = recent;

      syncStaticLabels();
      if (modalOpen) render();
    };

    void pollRoomState();
    const roomPollTimer = window.setInterval(() => {
      void pollRoomState();
    }, 5_000);
    unsubActiveRoom = () => {
      cancelled = true;
      window.clearInterval(roomPollTimer);
    };

    heartbeatIntervalId = window.setInterval(() => {
      if (!activeRoom || !myMember || myMember.status !== 'studying') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      const streakDays = recordFocusDayToday();
      void saveMyMemberState({
        ...myMember,
        streakDays,
        lastHeartbeatMs: now,
        updatedAtMs: now,
      });
    }, HEARTBEAT_MS);
  };

  const joinRoomDoc = async (room: StudyRoomDoc) => {
    const session = getSession();
    const bridge = getBridge();
    if (!session || !session.hash) return;

    const st = bridge?.getState();
    const now = Date.now();
    let existing: StudyRoomMemberDoc | null = null;
    try {
      const stateRes = await cfStoreRequest<{
        ok?: boolean;
        exists?: boolean;
        members?: Record<string, unknown>[];
      }>(`study-rooms/${encodeURIComponent(room.id)}`, { method: 'GET' });
      if (stateRes.ok && Array.isArray(stateRes.data?.members)) {
        const found = stateRes.data.members.find(
          (m) => String(m?.memberKey || '').toLowerCase() === session.hash.toLowerCase(),
        );
        if (found) existing = normalizeMemberDoc(session.hash, found);
      }
    } catch {
      // proceed with fresh member doc
    }

    const myStreak = computeCurrentStreakDays();
    const memberPayload: StudyRoomMemberDoc = existing
      ? {
          ...existing,
          name: String(session.name || existing.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
          group: String(st?.myMbuGroup || session.group || existing.group || '').trim().slice(0, 12),
          prog: st?.lang === 'en' ? 'en' : st?.lang === 'tr' ? 'tr' : '',
          streakDays: Math.max(existing.streakDays || 0, myStreak),
          lastHeartbeatMs: now,
          updatedAtMs: now,
        }
      : {
          memberKey: session.hash,
          name: String(session.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
          group: String(st?.myMbuGroup || session.group || '').trim().slice(0, 12),
          prog: st?.lang === 'en' ? 'en' : st?.lang === 'tr' ? 'tr' : '',
          status: 'paused',
          mode: 'stopwatch',
          subject: '',
          accumulatedSec: 0,
          startedAtMs: 0,
          pomodoroEndsAtMs: 0,
          streakDays: myStreak,
          joinedAtMs: now,
          lastHeartbeatMs: now,
          updatedAtMs: now,
        };

    const putRes = await cfStoreRequest<{ ok?: boolean; room?: Record<string, unknown> }>(
      `study-rooms/${encodeURIComponent(room.id)}/members/${encodeURIComponent(session.hash)}`,
      { method: 'PUT', body: memberPayload },
    );
    if (!putRes.ok) return;
    const syncedRoom = (putRes.data?.room && normalizeRoomDoc(room.id, putRes.data.room)) || room;
    myMember = memberPayload;
    subscribeToRoom(syncedRoom);
    lobbyError = '';
    lobbyTab = 'join';
    if (modalOpen) render();
  };

  const createRoom = async (name: string, topic: string, isPublic: boolean) => {
    const session = getSession();
    if (!session || !session.hash) return;
    const cleanName = name.trim().slice(0, 60);
    if (!cleanName) {
      lobbyError = isEn() ? 'Please enter a room name.' : 'Lütfen oda adı girin.';
      render();
      return;
    }

    busyAction = true;
    lobbyError = '';
    render();
    try {
      const now = Date.now();
      const id = makeRoomId();
      const room: StudyRoomDoc = {
        id,
        code: generateRoomCode(),
        name: cleanName,
        topic: topic.trim().slice(0, 80),
        isPublic,
        creatorKey: session.hash,
        creatorName: String(session.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
        activeCount: 1,
        sharedPhase: 'idle',
        sharedMode: '25_5',
        sharedEndsAtMs: 0,
        sharedDurationSec: 0,
        sharedStartedBy: '',
        sharedCycleCount: 0,
        createdAtMs: now,
        updatedAtMs: now,
      };
      const putRes = await cfStoreRequest(`study-rooms/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: room,
      });
      if (!putRes.ok) {
        throw new Error('ROOM_CREATE_FAILED');
      }
      await joinRoomDoc(room);
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(
        isEn() ? `Room created (#${room.code})` : `Oda oluşturuldu (#${room.code})`
      );
    } catch {
      lobbyError = isEn()
        ? 'Could not create room. Please try again.'
        : 'Oda oluşturulamadı. Lütfen tekrar deneyin.';
    } finally {
      busyAction = false;
      render();
    }
  };

  const joinByCode = async (rawCode: string) => {
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      lobbyError = isEn()
        ? 'Enter a valid 6-character room code.'
        : '6 karakterli geçerli bir oda kodu girin.';
      render();
      return;
    }

    busyAction = true;
    lobbyError = '';
    render();
    try {
      const res = await cfStoreRequest<{ ok?: boolean; room?: Record<string, unknown> | null }>(
        `study-rooms?code=${encodeURIComponent(code)}`,
        { method: 'GET' },
      );
      if (!res.ok || !res.data?.room) {
        lobbyError = isEn()
          ? `No room found with code #${code}.`
          : `#${code} kodlu aktif bir oda bulunamadı.`;
      } else {
        const room = normalizeRoomDoc(String(res.data.room.id || ''), res.data.room);
        if (room && room.id !== 'sys_analytics_v1') {
          await joinRoomDoc(room);
          getBridge()?.triggerHaptic('success');
        } else {
          lobbyError = isEn()
            ? `No room found with code #${code}.`
            : `#${code} kodlu aktif bir oda bulunamadı.`;
        }
      }
    } catch {
      lobbyError = isEn() ? 'Could not join room.' : 'Odaya katılınamadı.';
    } finally {
      busyAction = false;
      render();
    }
  };

  const leaveActiveRoom = async () => {
    const session = getSession();
    const room = activeRoom;
    stopActiveRoomListeners();
    activeRoom = null;
    myMember = null;
    roomMembers = [];
    persistActiveRoomId(null);
    syncStaticLabels();

    if (room && session?.hash) {
      await cfStoreRequest(
        `study-rooms/${encodeURIComponent(room.id)}/members/${encodeURIComponent(session.hash)}`,
        { method: 'DELETE' },
      );
    }
    void fetchPublicRoomsOnce();
    render();
  };

  const deleteActiveRoom = async () => {
    const room = activeRoom;
    const session = getSession();
    if (!room || !session) return;
    if (session.hash !== room.creatorKey && !session.isAdmin) return;

    stopActiveRoomListeners();
    activeRoom = null;
    myMember = null;
    roomMembers = [];
    persistActiveRoomId(null);
    syncStaticLabels();

    await cfStoreRequest(
      `study-rooms/${encodeURIComponent(room.id)}?creatorKey=${encodeURIComponent(session.hash)}`,
      {
        method: 'DELETE',
        admin: Boolean(session.isAdmin),
      },
    );
    void fetchPublicRoomsOnce();
    getBridge()?.showToast(isEn() ? 'Room closed' : 'Oda kapatıldı');
    render();
  };

  const setTimerStatus = async (nextStatus: StudyStatus) => {
    if (!myMember || !activeRoom) return;
    const now = Date.now();
    const curTotal = computeLiveTotalSec(myMember, now);
    const pomoDur = getPomodoroDurationSec(myMember.mode);
    const streakDays = nextStatus === 'studying' ? recordFocusDayToday() : computeCurrentStreakDays();

    const next: StudyRoomMemberDoc = {
      ...myMember,
      status: nextStatus,
      accumulatedSec: curTotal,
      startedAtMs: nextStatus === 'studying' ? now : 0,
      pomodoroEndsAtMs:
        nextStatus === 'studying' && pomoDur > 0 ? now + pomoDur * 1000 : 0,
      streakDays,
      lastHeartbeatMs: now,
      updatedAtMs: now,
    };
    pomodoroNotifiedEndMs = 0;
    getBridge()?.triggerHaptic(nextStatus === 'studying' ? 'success' : 'selection');
    await saveMyMemberState(next);
    render();
  };

  const setTimerMode = async (mode: TimerMode) => {
    if (!myMember || !activeRoom || myMember.mode === mode) return;
    const now = Date.now();
    const curTotal = computeLiveTotalSec(myMember, now);
    const pomoDur = getPomodoroDurationSec(mode);
    const isStudying = myMember.status === 'studying';
    const next: StudyRoomMemberDoc = {
      ...myMember,
      mode,
      accumulatedSec: curTotal,
      startedAtMs: isStudying ? now : 0,
      pomodoroEndsAtMs: isStudying && pomoDur > 0 ? now + pomoDur * 1000 : 0,
      lastHeartbeatMs: now,
      updatedAtMs: now,
    };
    pomodoroNotifiedEndMs = 0;
    getBridge()?.triggerHaptic('selection');
    await saveMyMemberState(next);
    render();
  };

  const resetMyTimer = async () => {
    if (!myMember || !activeRoom) return;
    const now = Date.now();
    const next: StudyRoomMemberDoc = {
      ...myMember,
      status: 'paused',
      accumulatedSec: 0,
      startedAtMs: 0,
      pomodoroEndsAtMs: 0,
      lastHeartbeatMs: now,
      updatedAtMs: now,
    };
    getBridge()?.triggerHaptic('selection');
    await saveMyMemberState(next);
    render();
  };

  const updateMySubject = async (subject: string) => {
    if (!myMember || !activeRoom) return;
    const clean = subject.trim().slice(0, 80);
    if (clean === myMember.subject) return;
    const now = Date.now();
    await saveMyMemberState({
      ...myMember,
      subject: clean,
      lastHeartbeatMs: now,
      updatedAtMs: now,
    });
  };

  const updateLiveTickElements = () => {
    const now = Date.now();

    // Shared Room Pomodoro auto-transition (Focus -> Sync Break, Break -> Idle)
    if (
      activeRoom &&
      activeRoom.sharedPhase !== 'idle' &&
      activeRoom.sharedEndsAtMs > 0 &&
      now >= activeRoom.sharedEndsAtMs &&
      sharedPhaseNotifiedEndMs !== activeRoom.sharedEndsAtMs
    ) {
      sharedPhaseNotifiedEndMs = activeRoom.sharedEndsAtMs;
      playGentleChime();
      getBridge()?.triggerHaptic('success');
      if (activeRoom.sharedPhase === 'focus') {
        getBridge()?.showToast(
          isEn() ? 'Focus round complete. Break started.' : 'Ortak odaklanma tamamlandı, mola başladı.'
        );
        void setSharedPomodoroPhase('break', activeRoom.sharedMode);
      } else {
        getBridge()?.showToast(
          isEn() ? 'Break finished. Ready for the next round.' : 'Mola tamamlandı, yeni tura geçilebilir.'
        );
        void setSharedPomodoroPhase('idle', activeRoom.sharedMode);
      }
      return;
    }

    if (
      activeRoom &&
      myMember &&
      myMember.status === 'studying' &&
      myMember.pomodoroEndsAtMs > 0 &&
      now >= myMember.pomodoroEndsAtMs &&
      pomodoroNotifiedEndMs !== myMember.pomodoroEndsAtMs
    ) {
      pomodoroNotifiedEndMs = myMember.pomodoroEndsAtMs;
      playGentleChime();
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(
        isEn() ? 'Pomodoro complete! Time for a short break.' : 'Pomodoro tamamlandı! Kısa bir mola zamanı.'
      );
      void setTimerStatus('break');
      return;
    }

    if (!modalOpen || !activeRoom) return;

    const sharedClockEl = document.getElementById('srSharedClockDisplay');
    if (sharedClockEl && activeRoom.sharedPhase !== 'idle' && activeRoom.sharedEndsAtMs > 0) {
      const remSec = Math.max(0, Math.ceil((activeRoom.sharedEndsAtMs - now) / 1000));
      rollTextSafe(sharedClockEl, formatDuration(remSec));
    }

    const myClockEl = document.getElementById('srMyClockDisplay');
    const myTotalEl = document.getElementById('srMyTotalDisplay');
    const ringEl = document.getElementById('srRingProgress') as SVGCircleElement | null;
    if (myMember && myClockEl) {
      const total = computeLiveTotalSec(myMember, now);
      if (myMember.mode !== 'stopwatch') {
        const targetSec = getPomodoroDurationSec(myMember.mode);
        const remSec =
          myMember.status === 'studying' && myMember.pomodoroEndsAtMs > 0
            ? Math.max(0, Math.ceil((myMember.pomodoroEndsAtMs - now) / 1000))
            : targetSec;
        rollTextSafe(myClockEl, formatDuration(remSec));
      } else {
        rollTextSafe(myClockEl, formatDuration(total));
      }
      if (myTotalEl) {
        rollTextSafe(myTotalEl, formatDuration(total));
      }
      if (ringEl) {
        const progress = computeRingProgress(myMember, now);
        ringEl.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - progress));
      }
    }

    let combinedSec = 0;
    let maxSec = 1;
    const totals = roomMembers.map((m) => {
      const sec = computeLiveTotalSec(m, now);
      combinedSec += sec;
      if (sec > maxSec) maxSec = sec;
      return { key: m.memberKey, sec };
    });

    totals.forEach(({ key, sec }) => {
      const el = document.querySelector<HTMLElement>(`[data-sr-member-time="${key}"]`);
      if (el) el.textContent = formatDuration(sec);
      const bar = document.querySelector<HTMLElement>(`[data-sr-member-bar="${key}"]`);
      if (bar) bar.style.width = `${Math.max(4, Math.round((sec / maxSec) * 100))}%`;
    });
    const combinedEl = document.getElementById('srCombinedTime');
    if (combinedEl) rollTextSafe(combinedEl, formatDuration(combinedSec));
  };

  const startTickInterval = () => {
    if (tickIntervalId !== null) return;
    tickIntervalId = window.setInterval(updateLiveTickElements, 1000);
  };

  const viewScrollTops: Record<string, number> = {};

  const render = () => {
    if (lastRenderKey) {
      viewScrollTops[lastRenderKey] = bodyEl.scrollTop;
    }
    syncStaticLabels();
    const session = getSession();
    const en = isEn();

    // 1) Auth Gate if not logged in
    if (!session || !session.hash) {
      const animateGate = lastRenderKey !== 'auth';
      lastRenderKey = 'auth';
      bodyEl.innerHTML = `
        <div class="sr-auth-gate ${animateGate ? 'sr-pane-enter' : ''}">
          <div class="sr-auth-icon">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
            </svg>
          </div>
          <h4 class="text-[15px] font-bold text-slate-900 dark:text-white text-center">
            ${en ? 'Sign in to study together' : 'Beraber çalışmak için giriş yap'}
          </h4>
          <p class="text-xs text-slate-500 dark:text-slate-400 text-center mt-1.5 max-w-xs mx-auto leading-relaxed">
            ${
              en
                ? 'Sign in with your student ID to create study rooms, invite classmates by code, and track study time live.'
                : 'Öğrenci numaranla giriş yaparak çalışma odası kurabilir, arkadaşlarını kodla davet edebilir ve kimin ne kadar çalıştığını canlı görebilirsin.'
            }
          </p>
          <button id="btnSrLoginNow" type="button" class="ios-press sr-primary-btn mt-5 max-w-[240px] mx-auto">
            <span>${en ? 'Sign In with Student ID' : 'Öğrenci Girişi Yap'}</span>
          </button>
        </div>
      `;
      document.getElementById('btnSrLoginNow')?.addEventListener('click', () => {
        close();
        getBridge()?.openAuthModal();
      });
      return;
    }

    // 2) Active Study Room View
    if (activeRoom && myMember) {
      const now = Date.now();
      const sorted = roomMembers
        .slice()
        .sort((a, b) => computeLiveTotalSec(b, now) - computeLiveTotalSec(a, now));
      const studyingCount = sorted.filter(
        (m) => m.status === 'studying' && !isMemberStaleStudying(m, now)
      ).length;
      const combinedSec = sorted.reduce((acc, m) => acc + computeLiveTotalSec(m, now), 0);
      const maxMemberSec = Math.max(1, ...sorted.map((m) => computeLiveTotalSec(m, now)));
      const myTotalSec = computeLiveTotalSec(myMember, now);
      const myClockDisplay =
        myMember.mode !== 'stopwatch'
          ? formatDuration(
              myMember.status === 'studying' && myMember.pomodoroEndsAtMs > 0
                ? Math.max(0, Math.ceil((myMember.pomodoroEndsAtMs - now) / 1000))
                : getPomodoroDurationSec(myMember.mode)
            )
          : formatDuration(myTotalSec);

      const ringProgress = computeRingProgress(myMember, now);
      const ringDashOffset = RING_CIRCUMFERENCE * (1 - ringProgress);
      const quickSubjects = getTodayQuickSubjects();
      const canCloseRoom = session.hash === activeRoom.creatorKey || session.isAdmin;

      const statusLabel =
        myMember.status === 'studying'
          ? en
            ? 'Focusing'
            : 'Çalışıyor'
          : myMember.status === 'break'
            ? en
              ? 'On break'
              : 'Molada'
            : en
              ? 'Paused'
              : 'Duraklatıldı';

      const myStreak = Math.max(computeCurrentStreakDays(), myMember.streakDays || 0);
      const sharedMode: SharedMode = activeRoom.sharedMode === '50_10' ? '50_10' : '25_5';
      const sharedPhase = activeRoom.sharedPhase || 'idle';
      const sharedRemSec =
        sharedPhase !== 'idle' && activeRoom.sharedEndsAtMs > 0
          ? Math.max(0, Math.ceil((activeRoom.sharedEndsAtMs - now) / 1000))
          : sharedMode === '50_10'
            ? 50 * 60
            : 25 * 60;
      const sharedPhaseLabel =
        sharedPhase === 'focus'
          ? en
            ? 'Synced Focus'
            : 'Ortak Odaklanma'
          : sharedPhase === 'break'
            ? en
              ? 'Synced Break'
              : 'Ortak Mola'
            : en
              ? 'Ready'
              : 'Hazır';
      const recentCheers = roomReactions.slice(0, 6);

      const roomRenderKey = `room:${activeRoom.id}`;
      const animateRoom = lastRenderKey !== roomRenderKey;
      lastRenderKey = roomRenderKey;

      bodyEl.innerHTML = `
        <div class="sr-room-flow ${animateRoom ? 'sr-pane-enter' : ''}">
          <!-- Room Action Bar -->
          <div class="sr-room-meta-bar">
            <div class="text-[11.5px] text-slate-600 dark:text-slate-300 font-medium tabular-nums truncate">
              <strong class="text-slate-900 dark:text-white">${studyingCount}</strong> ${en ? 'studying' : 'çalışıyor'}
              <span class="mx-1 text-slate-400">·</span>
              ${en ? 'Room total' : 'Toplam'} <strong id="srCombinedTime" class="text-slate-900 dark:text-white">${formatDuration(combinedSec)}</strong>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button id="btnSrCopyCode" type="button" class="ios-press sr-code-btn" title="${en ? 'Copy invite code' : 'Davet kodunu kopyala'}">
                <span class="font-mono font-bold tracking-wider">#${escapeHtml(activeRoom.code)}</span>
                <svg class="w-3.5 h-3.5 opacity-80" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
              </button>
              <button id="btnSrLeaveRoom" type="button" class="ios-press px-2.5 h-8 rounded-full ios-pill-control text-[11px] font-semibold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                ${en ? 'Leave' : 'Ayrıl'}
              </button>
              ${
                canCloseRoom
                  ? `<button id="btnSrDeleteRoom" type="button" class="ios-press px-2.5 h-8 rounded-full bg-rose-500/12 text-[11px] font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap" title="${en ? 'Close room for everyone' : 'Odayı kapat'}">
                      ${en ? 'Close' : 'Kapat'}
                    </button>`
                  : ''
              }
            </div>
          </div>

          ${
            myStreak > 0
              ? `<div class="flex items-center justify-between gap-2 px-0.5">
                  <span class="sr-streak-medallion">
                    <span aria-hidden="true">🔥</span>
                    <span>${en ? `${myStreak}-day streak` : `${myStreak} günlük seri`}</span>
                  </span>
                  ${
                    activeRoom.sharedCycleCount > 0
                      ? `<span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">${activeRoom.sharedCycleCount} ${en ? 'rounds' : 'tur'}</span>`
                      : ''
                  }
                </div>`
              : ''
          }

          <!-- Shared Room Pomodoro & Sync Break -->
          <div class="sr-shared-pomo-card ${sharedPhase === 'break' ? 'is-break' : ''}">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    ${en ? 'Shared Pomodoro' : 'Ortak Pomodoro'}
                  </span>
                  <span class="text-[10.5px] font-bold ${sharedPhase === 'break' ? 'text-emerald-600 dark:text-emerald-400' : 'sr-accent-text'}">
                    · ${sharedPhaseLabel}
                  </span>
                </div>
                <div class="flex items-baseline gap-2 mt-1">
                  <span id="srSharedClockDisplay" class="sr-shared-clock text-slate-900 dark:text-white">${formatDuration(sharedRemSec)}</span>
                  ${
                    sharedPhase !== 'idle' && activeRoom.sharedStartedBy
                      ? `<span class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(activeRoom.sharedStartedBy)}</span>`
                      : ''
                  }
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button type="button" data-sr-shared-mode="25_5" class="ios-press px-2 py-1 rounded-full text-[10.5px] font-bold ${sharedMode === '25_5' ? 'sr-chip-active' : 'ios-pill-control text-slate-600 dark:text-slate-300'}">25/5</button>
                <button type="button" data-sr-shared-mode="50_10" class="ios-press px-2 py-1 rounded-full text-[10.5px] font-bold ${sharedMode === '50_10' ? 'sr-chip-active' : 'ios-pill-control text-slate-600 dark:text-slate-300'}">50/10</button>
              </div>
            </div>

            <div class="grid grid-cols-3 gap-1.5 mt-2.5">
              <button id="btnSrSharedFocus" type="button" class="ios-press ios-specular-cta sr-ctrl-btn ${sharedPhase === 'focus' ? 'is-primary' : 'is-neutral'} !min-h-[34px] !text-[11px]">
                ${en ? 'Start Sync' : 'Ortak Başlat'}
              </button>
              <button id="btnSrSharedBreak" type="button" class="ios-press sr-ctrl-btn ${sharedPhase === 'break' ? 'is-sky-active' : 'is-neutral'} !min-h-[34px] !text-[11px]">
                ${en ? 'Break Bell' : 'Mola Zili'}
              </button>
              <button id="btnSrSharedStop" type="button" class="ios-press sr-ctrl-btn is-neutral !min-h-[34px] !text-[11px]">
                ${en ? 'Stop' : 'Durdur'}
              </button>
            </div>

            <!-- Break Cheers & Quick Emoji Reactions -->
            <div class="mt-2.5 pt-2.5 border-t border-slate-200/50 dark:border-white/10 space-y-2">
              <div class="sr-cheer-bar">
                ${['🎉', '☕', '👏', '🔥', '💪']
                  .map(
                    (em) =>
                      `<button type="button" data-sr-cheer-emoji="${em}" class="ios-press sr-cheer-btn" aria-label="${em}">${em}</button>`
                  )
                  .join('')}
              </div>
              <form id="srCheerForm" class="flex items-center gap-1.5" novalidate>
                <input
                  id="srCheerMsgInput"
                  type="text"
                  maxlength="100"
                  autocomplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  placeholder="${en ? 'Leave a short note...' : 'Kısa not bırak...'}"
                  class="flex-1 min-w-0 ios-pill-control sr-focus-input rounded-full px-3 py-1.5 text-[11.5px] text-slate-900 dark:text-white placeholder:text-slate-400"
                />
                <button type="submit" class="ios-press sr-subtle-action px-3 min-h-[30px] rounded-full text-[11px] font-bold shrink-0">
                  ${en ? 'Send' : 'Gönder'}
                </button>
              </form>
              ${
                recentCheers.length > 0
                  ? `<div class="sr-cheer-feed">
                      ${recentCheers
                        .map(
                          (rx) => `
                        <span class="sr-cheer-pill">
                          <span>${escapeHtml(rx.emoji)}</span>
                          <span class="font-bold">${escapeHtml(rx.senderName.split(' ')[0])}</span>
                          ${rx.text ? `<span class="opacity-85 truncate max-w-[150px]">${escapeHtml(rx.text)}</span>` : ''}
                        </span>
                      `
                        )
                        .join('')}
                    </div>`
                  : ''
              }
            </div>
          </div>

          <!-- Personal Timer Section -->
          <div class="sr-timer-section">
            <div id="srTimerSegBar" class="admin-seg-group sr-seg-bar w-full grid grid-cols-3" role="group" aria-label="${en ? 'Timer Mode' : 'Zamanlayıcı Modu'}">
              <div id="srTimerSegIndicator" class="segmented-pill-indicator segmented-pill-indicator-blue"></div>
              <button type="button" data-sr-mode="stopwatch" class="admin-seg-chip ios-press text-center ${myMember.mode === 'stopwatch' ? 'is-active' : ''}">${en ? 'Stopwatch' : 'Kronometre'}</button>
              <button type="button" data-sr-mode="pomodoro25" class="admin-seg-chip ios-press text-center ${myMember.mode === 'pomodoro25' ? 'is-active' : ''}">25 / 5</button>
              <button type="button" data-sr-mode="pomodoro50" class="admin-seg-chip ios-press text-center ${myMember.mode === 'pomodoro50' ? 'is-active' : ''}">50 / 10</button>
            </div>

            <div class="sr-dial-wrap ${myMember.status === 'studying' ? 'is-studying' : ''}">
              <svg class="sr-dial-svg" viewBox="0 0 132 132" aria-hidden="true">
                <circle class="sr-dial-track" cx="66" cy="66" r="${RING_RADIUS}" />
                <circle
                  id="srRingProgress"
                  class="sr-dial-fill is-${myMember.status}"
                  cx="66"
                  cy="66"
                  r="${RING_RADIUS}"
                  stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
                  stroke-dashoffset="${ringDashOffset.toFixed(2)}"
                />
              </svg>
              <div class="sr-dial-center">
                <div id="srMyClockDisplay" class="sr-clock-digits tabular-nums">${myClockDisplay}</div>
                <div class="sr-status-line is-${myMember.status}">${statusLabel}</div>
                ${
                  myMember.mode !== 'stopwatch'
                    ? `<div class="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">${en ? 'Total' : 'Toplam'} <span id="srMyTotalDisplay" class="font-semibold text-slate-700 dark:text-slate-200">${formatDuration(myTotalSec)}</span></div>`
                    : ''
                }
              </div>
            </div>

            <!-- Controls -->
            <div class="grid grid-cols-3 gap-2">
              ${
                myMember.status === 'studying'
                  ? `<button id="btnSrPause" type="button" class="ios-press sr-ctrl-btn is-amber">${en ? 'Pause' : 'Duraklat'}</button>`
                  : `<button id="btnSrStart" type="button" class="ios-press sr-ctrl-btn is-primary">${en ? 'Start' : 'Başlat'}</button>`
              }
              <button id="btnSrBreak" type="button" class="ios-press sr-ctrl-btn ${myMember.status === 'break' ? 'is-sky-active' : 'is-neutral'}">${en ? 'Break' : 'Mola'}</button>
              <button id="btnSrReset" type="button" class="ios-press sr-ctrl-btn is-neutral">${en ? 'Reset' : 'Sıfırla'}</button>
            </div>

            <!-- Current Study Topic -->
            <div class="pt-1 space-y-2">
              <div class="flex items-center gap-1.5">
                <input
                  id="srSubjectInput"
                  type="text"
                  maxlength="80"
                  autocomplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  value="${escapeHtml(myMember.subject)}"
                  placeholder="${en ? 'Current topic (e.g. Histology)' : 'Çalıştığın konu (ör. Histoloji)'}"
                  class="flex-1 min-w-0 ios-pill-control sr-focus-input rounded-2xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
                />
                <button id="btnSrSaveSubject" type="button" class="ios-press sr-subtle-action px-3.5 min-h-[38px] rounded-2xl text-xs font-bold shrink-0">
                  ${en ? 'Set' : 'Kaydet'}
                </button>
              </div>
              ${
                quickSubjects.length > 0
                  ? `<div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                      ${quickSubjects
                        .map(
                          (sub) => `
                        <button type="button" data-sr-quick-sub="${escapeHtml(sub)}" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                          ${escapeHtml(sub)}
                        </button>
                      `
                        )
                        .join('')}
                    </div>`
                  : ''
              }
            </div>
          </div>

          <!-- Friends Live Board -->
          <div class="space-y-2">
            <div class="flex items-center justify-between px-0.5">
              <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ${en ? 'Live Study Board' : 'Canlı Çalışma Sıralaması'}
              </span>
              <span class="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                ${sorted.length} ${en ? 'members' : 'kişi'}
              </span>
            </div>

            <div class="sr-board-list">
              ${sorted
                .map((m, idx) => {
                  const isMe = m.memberKey === session.hash;
                  const stale = isMemberStaleStudying(m, now);
                  const effStatus = stale ? 'paused' : m.status;
                  const total = computeLiveTotalSec(m, now);
                  const pct = Math.max(4, Math.round((total / maxMemberSec) * 100));
                  const statusText =
                    effStatus === 'studying'
                      ? en
                        ? 'Studying'
                        : 'Çalışıyor'
                      : effStatus === 'break'
                        ? en
                          ? 'Break'
                          : 'Molada'
                        : en
                          ? 'Paused'
                          : 'Beklemede';
                  const metaParts = [statusText, m.group ? `${en ? 'G' : 'Grup-'}${m.group}` : '', m.subject]
                    .filter(Boolean)
                    .join(' · ');
                  const rankClass =
                    idx === 0 ? 'is-top is-gold' : idx === 1 ? 'is-silver' : idx === 2 ? 'is-bronze' : '';
                  const memberStreak = Math.max(0, Math.floor(Number(m.streakDays) || 0));
                  return `
                    <div class="sr-member-row sr-stagger-item ${isMe ? 'is-me' : ''}">
                      <div class="flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-2.5 min-w-0">
                          <span class="sr-rank-num ${rankClass} tabular-nums">${idx + 1}</span>
                          <div class="sr-avatar is-${effStatus}">
                            <span>${escapeHtml(getInitials(m.name))}</span>
                          </div>
                          <div class="min-w-0">
                            <div class="flex items-center gap-1.5 min-w-0">
                              <p class="text-[12.5px] font-bold text-slate-900 dark:text-white truncate">
                                ${escapeHtml(m.name)}${isMe ? ` <span class="sr-you-tag">(${en ? 'You' : 'Sen'})</span>` : ''}
                              </p>
                              ${
                                memberStreak > 0
                                  ? `<span class="sr-streak-medallion is-subtle shrink-0" title="${en ? `${memberStreak}-day streak` : `${memberStreak} günlük seri`}">🔥 ${memberStreak}${en ? 'd' : 'g'}</span>`
                                  : ''
                              }
                            </div>
                            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.25">
                              <span class="sr-inline-status is-${effStatus}">${escapeHtml(metaParts)}</span>
                            </p>
                          </div>
                        </div>
                        <span data-sr-member-time="${escapeHtml(m.memberKey)}" class="text-[13px] font-bold tabular-nums text-slate-900 dark:text-white shrink-0">${formatDuration(total)}</span>
                      </div>
                      <div class="sr-member-bar-track" aria-hidden="true">
                        <div data-sr-member-bar="${escapeHtml(m.memberKey)}" class="sr-member-bar-fill is-${effStatus}" style="width: ${pct}%"></div>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </div>
      `;

      const timerSegBar = document.getElementById('srTimerSegBar');
      const timerSegInd = document.getElementById('srTimerSegIndicator');
      const activeTimerBtn = timerSegBar?.querySelector<HTMLElement>('[data-sr-mode].is-active') || null;
      lastTimerSegRect = syncSegIndicator(timerSegBar, timerSegInd, activeTimerBtn, lastTimerSegRect, !animateRoom);

      document.getElementById('btnSrCopyCode')?.addEventListener('click', async () => {
        if (!activeRoom) return;
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(activeRoom.code);
          }
          getBridge()?.triggerHaptic('success');
          getBridge()?.showToast(
            en ? `Invite code copied: ${activeRoom.code}` : `Oda kodu kopyalandı: ${activeRoom.code}`
          );
        } catch {
          getBridge()?.showToast(`#${activeRoom.code}`);
        }
      });

      document.getElementById('btnSrLeaveRoom')?.addEventListener('click', () => {
        getBridge()?.triggerHaptic('light');
        void leaveActiveRoom();
      });

      document.getElementById('btnSrDeleteRoom')?.addEventListener('click', () => {
        getBridge()?.triggerHaptic('warning');
        void deleteActiveRoom();
      });

      document.getElementById('btnSrStart')?.addEventListener('click', () => void setTimerStatus('studying'));
      document.getElementById('btnSrPause')?.addEventListener('click', () => void setTimerStatus('paused'));
      document.getElementById('btnSrBreak')?.addEventListener('click', () => void setTimerStatus('break'));
      document.getElementById('btnSrReset')?.addEventListener('click', () => void resetMyTimer());

      bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const m = btn.getAttribute('data-sr-mode') as TimerMode;
          if (m) void setTimerMode(m);
        });
      });

      const subInput = document.getElementById('srSubjectInput') as HTMLInputElement | null;
      const saveSub = () => {
        if (!subInput) return;
        getBridge()?.triggerHaptic('selection');
        void updateMySubject(subInput.value);
        getBridge()?.showToast(en ? 'Study topic updated' : 'Çalışma konusu güncellendi');
      };
      document.getElementById('btnSrSaveSubject')?.addEventListener('click', saveSub);
      subInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveSub();
        }
      });

      bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-quick-sub]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.getAttribute('data-sr-quick-sub') || '';
          if (subInput) subInput.value = val;
          void updateMySubject(val);
          getBridge()?.triggerHaptic('selection');
        });
      });

      // Shared Pomodoro Controls
      bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-shared-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const m = btn.getAttribute('data-sr-shared-mode') as SharedMode;
          if (!m || !activeRoom) return;
          void setSharedPomodoroPhase(activeRoom.sharedPhase === 'idle' ? 'focus' : activeRoom.sharedPhase, m);
        });
      });
      document.getElementById('btnSrSharedFocus')?.addEventListener('click', () => {
        void setSharedPomodoroPhase('focus', activeRoom?.sharedMode || '25_5');
      });
      document.getElementById('btnSrSharedBreak')?.addEventListener('click', () => {
        void setSharedPomodoroPhase('break', activeRoom?.sharedMode || '25_5');
      });
      document.getElementById('btnSrSharedStop')?.addEventListener('click', () => {
        void setSharedPomodoroPhase('idle', activeRoom?.sharedMode || '25_5');
      });

      // Cheer Emoji Buttons & Quick Message Form
      bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-cheer-emoji]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const em = btn.getAttribute('data-sr-cheer-emoji') || '🎉';
          void sendRoomCheer(em);
        });
      });
      document.getElementById('srCheerForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('srCheerMsgInput') as HTMLInputElement | null;
        const msg = input?.value.trim() || '';
        if (!msg) return;
        const em = activeRoom?.sharedPhase === 'break' ? '☕' : '💪';
        if (input) input.value = '';
        void sendRoomCheer(em, msg);
      });

      const savedRoomScroll = viewScrollTops[roomRenderKey] || 0;
      bodyEl.scrollTop = savedRoomScroll;

      return;
    }

    // 3) Lobby View — Native iOS Segmented Tabs (Join | Create | Campus Spots)
    const prevRenderKey = lastRenderKey;
    const lobbyRenderKey = `lobby:${lobbyTab}`;
    const animateLobby = prevRenderKey !== lobbyRenderKey;
    const nextTabIdx = Math.max(0, LOBBY_TAB_ORDER.indexOf(lobbyTab));
    const paneAnimClass = animateLobby
      ? prevRenderKey.startsWith('lobby:')
        ? nextTabIdx >= lastLobbyTabIdx
          ? 'sr-pane-enter-right'
          : 'sr-pane-enter-left'
        : 'sr-pane-enter'
      : '';
    lastLobbyTabIdx = nextTabIdx;
    lastRenderKey = lobbyRenderKey;
    const quickTopics = getTodayQuickSubjects();
    const personalStreak = computeCurrentStreakDays();
    const emptySpotsCount = CAMPUS_SPOTS.filter((s) => campusSpotsMap.get(s.id)?.level === 'empty').length;

    const renderSpotsHtml = () =>
      `<div class="space-y-2.5 ${paneAnimClass}">
        <div class="flex items-center justify-between px-0.5">
          <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            ${en ? 'Library & Hall Occupancy' : 'Kütüphane ve Amfi Yoğunluğu'}
          </span>
          <span class="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            ${en ? 'Tap active to clear' : 'Seçiliye dokunarak kaldır'}
          </span>
        </div>
        ${CAMPUS_SPOTS.map((spot) => {
          const docData = campusSpotsMap.get(spot.id);
          const level: SpotLevel | '' = docData?.level || '';
          const quietTag: SpotQuietTag = docData?.quietTag || '';
          const canWithdraw = Boolean(docData && (docData.reporterKey === session.hash || session.isAdmin));
          const levelLabel =
            level === 'empty'
              ? en
                ? 'Open'
                : 'Boş'
              : level === 'moderate'
                ? en
                  ? 'Moderate'
                  : 'Orta'
                : level === 'full'
                  ? en
                    ? 'Full'
                    : 'Dolu'
                  : en
                    ? 'No report'
                    : 'Durum yok';
          const tagLabel =
            quietTag === 'quiet'
              ? en
                ? 'Quiet'
                : 'Sessiz'
              : quietTag === 'seats'
                ? en
                  ? 'Seats available'
                  : 'Yer var'
                : quietTag === 'busy'
                  ? en
                    ? 'Crowded'
                    : 'Yoğun'
                  : '';
          const statusToneClass =
            level === 'empty'
              ? 'text-emerald-600 dark:text-emerald-400'
              : level === 'moderate'
                ? 'text-amber-600 dark:text-amber-400'
                : level === 'full'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-400';
          return `
            <div class="sr-barometer-card sr-stagger-item">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <p class="text-[13px] font-bold text-slate-900 dark:text-white truncate">${escapeHtml(en ? spot.nameEn : spot.nameTr)}</p>
                  <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(en ? spot.subEn : spot.subTr)}</p>
                </div>
                <div class="text-right shrink-0">
                  <p class="text-[11.5px] font-extrabold ${statusToneClass}">${levelLabel}${tagLabel ? ` · ${tagLabel}` : ''}</p>
                  <p class="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                    ${docData ? `${formatRelativeAgo(docData.updatedAtMs, en)}${docData.reporterName ? ` · ${escapeHtml(docData.reporterName.split(' ')[0])}` : ''}` : formatRelativeAgo(0, en)}
                  </p>
                </div>
              </div>
              <div class="sr-barometer-meter" aria-hidden="true">
                ${level ? `<div class="sr-barometer-fill is-${level}"></div>` : ''}
              </div>
              <div class="flex items-center gap-1.5">
                <button type="button" data-sr-spot-id="${spot.id}" data-sr-spot-level="empty" class="ios-press sr-spot-level-btn ${level === 'empty' ? 'is-active-empty' : ''}">${en ? 'Open' : 'Boş'}</button>
                <button type="button" data-sr-spot-id="${spot.id}" data-sr-spot-level="moderate" class="ios-press sr-spot-level-btn ${level === 'moderate' ? 'is-active-moderate' : ''}">${en ? 'Moderate' : 'Orta'}</button>
                <button type="button" data-sr-spot-id="${spot.id}" data-sr-spot-level="full" class="ios-press sr-spot-level-btn ${level === 'full' ? 'is-active-full' : ''}">${en ? 'Full' : 'Dolu'}</button>
              </div>
              <div class="flex items-center gap-1.5 flex-wrap">
                <button type="button" data-sr-spot-id="${spot.id}" data-sr-spot-tag="quiet" class="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold ${quietTag === 'quiet' ? 'sr-chip-active' : 'ios-pill-control text-slate-600 dark:text-slate-300'}">${en ? 'Quiet' : 'Sessiz'}</button>
                <button type="button" data-sr-spot-id="${spot.id}" data-sr-spot-tag="seats" class="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold ${quietTag === 'seats' ? 'sr-chip-active' : 'ios-pill-control text-slate-600 dark:text-slate-300'}">${en ? 'Seats open' : 'Yer var'}</button>
                ${
                  canWithdraw
                    ? `<button type="button" data-sr-spot-clear="${spot.id}" class="ios-press sr-spot-remove-btn" title="${en ? 'Remove your report' : 'Bildirimini geri kaldır'}">
                        <span>✕</span>
                        <span>${en ? 'Remove' : 'Kaldır'}</span>
                      </button>`
                    : ''
                }
              </div>
            </div>
          `;
        }).join('')}
      </div>`;

    const showLobbyMetaRow = personalStreak > 0 || (emptySpotsCount > 0 && lobbyTab !== 'spots');
    bodyEl.innerHTML = `
      <div class="space-y-4">
        ${
          showLobbyMetaRow
            ? `<div class="flex items-center justify-between gap-2 px-0.5">
                ${
                  personalStreak > 0
                    ? `<span class="sr-streak-medallion">
                        <span aria-hidden="true">🔥</span>
                        <span>${en ? `${personalStreak}-day streak` : `${personalStreak} günlük seri`}</span>
                      </span>`
                    : '<span></span>'
                }
                ${
                  emptySpotsCount > 0 && lobbyTab !== 'spots'
                    ? `<button id="btnSrOpenSpotsQuick" type="button" class="ios-press text-[11px] font-bold sr-accent-text whitespace-nowrap">
                        ${emptySpotsCount} ${en ? 'open spots' : 'boş mekan'} →
                      </button>`
                    : ''
                }
              </div>`
            : ''
        }

        <div id="srLobbySegBar" class="admin-seg-group sr-seg-bar w-full grid grid-cols-3" role="tablist">
          <div id="srLobbySegIndicator" class="segmented-pill-indicator segmented-pill-indicator-blue"></div>
          <button type="button" data-sr-tab="join" role="tab" aria-selected="${lobbyTab === 'join'}" class="admin-seg-chip ios-press text-center ${lobbyTab === 'join' ? 'is-active' : ''}">
            ${en ? 'Rooms' : 'Odalar'}
          </button>
          <button type="button" data-sr-tab="create" role="tab" aria-selected="${lobbyTab === 'create'}" class="admin-seg-chip ios-press text-center ${lobbyTab === 'create' ? 'is-active' : ''}">
            ${en ? 'Create' : 'Oda Kur'}
          </button>
          <button type="button" data-sr-tab="spots" role="tab" aria-selected="${lobbyTab === 'spots'}" class="admin-seg-chip ios-press text-center ${lobbyTab === 'spots' ? 'is-active' : ''}">
            ${en ? 'Spots' : 'Mekanlar'}
          </button>
        </div>

        ${
          lobbyError
            ? `<p class="text-xs font-semibold text-rose-600 dark:text-rose-400 px-1">${escapeHtml(lobbyError)}</p>`
            : ''
        }

        ${
          lobbyTab === 'join'
            ? `
          <div class="space-y-4 ${paneAnimClass}">
          <!-- Join by Code -->
          <form id="srJoinCodeForm" class="space-y-1.5 sr-stagger-item" novalidate>
            <label for="srCodeInput" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-0.5">
              ${en ? 'Invite Code' : 'Davet Kodu'}
            </label>
            <div class="flex items-center gap-2">
              <input
                id="srCodeInput"
                type="text"
                maxlength="6"
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                placeholder="${en ? 'E.G. TIP482' : 'ÖRN: TIP482'}"
                class="flex-1 min-w-0 ios-pill-control sr-focus-input rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-mono uppercase tracking-widest text-slate-900 dark:text-white placeholder:text-slate-400"
              />
              <button type="submit" ${busyAction ? 'disabled' : ''} class="ios-press sr-primary-btn !w-auto px-5 shrink-0">
                ${en ? 'Join' : 'Katıl'}
              </button>
            </div>
          </form>

          <!-- Active Public Rooms -->
          <div class="space-y-2 pt-1">
            <div class="flex items-center justify-between px-0.5">
              <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ${en ? 'Active Public Rooms' : 'Açık Çalışma Odaları'}
              </span>
              <span class="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">${publicRooms.length}</span>
            </div>

            ${
              publicRooms.length === 0
                ? `<div class="sr-empty-rooms sr-stagger-item">
                    <p class="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
                      ${en ? 'No active public rooms yet' : 'Şu an açık çalışma odası yok'}
                    </p>
                    <p class="text-[11.5px] text-slate-500 dark:text-slate-400 mt-1">
                      ${en ? 'Open a room from Create and share the code with classmates.' : 'Oda Kur sekmesinden yeni bir oda açıp kodunu paylaşabilirsin.'}
                    </p>
                    <button id="btnSrGoCreate" type="button" class="ios-press sr-subtle-action mt-3 px-4 py-2 rounded-full text-xs font-bold">
                      ${en ? 'Create room' : 'Oda kur'}
                    </button>
                  </div>`
                : `<div class="sr-board-list">
                    ${publicRooms
                      .map(
                        (r) => `
                      <button type="button" data-sr-join-id="${escapeHtml(r.id)}" class="ios-press sr-public-room-row sr-stagger-item">
                        <div class="min-w-0 text-left">
                          <p class="text-[13px] font-bold text-slate-900 dark:text-white truncate">${escapeHtml(r.name)}</p>
                          <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            ${escapeHtml(r.creatorName)}${r.topic ? ` · ${escapeHtml(r.topic)}` : ''} · <span class="font-mono">#${escapeHtml(r.code)}</span>
                          </p>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                          <span class="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">${r.activeCount} ${en ? 'online' : 'kişi'}</span>
                          <svg class="w-4 h-4 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
                          </svg>
                        </div>
                      </button>
                    `
                      )
                      .join('')}
                  </div>`
            }
          </div>
          </div>
        `
            : lobbyTab === 'spots'
              ? renderSpotsHtml()
              : `
          <!-- Create Room Form -->
          <form id="srCreateRoomForm" class="space-y-3 ${paneAnimClass}" novalidate>
            <div class="space-y-1.5 sr-stagger-item">
              <label for="srRoomNameInput" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-0.5">
                ${en ? 'Room Name' : 'Oda Adı'}
              </label>
              <input
                id="srRoomNameInput"
                type="text"
                maxlength="60"
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                placeholder="${en ? 'e.g. Biochemistry Review' : 'ör. Biyokimya Tekrar'}"
                class="w-full ios-pill-control sr-focus-input rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div class="space-y-1.5 sr-stagger-item">
              <label for="srRoomTopicInput" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-0.5">
                ${en ? 'Topic (Optional)' : 'Konu / Ders (İsteğe Bağlı)'}
              </label>
              <input
                id="srRoomTopicInput"
                type="text"
                maxlength="80"
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                placeholder="${en ? 'e.g. Histology & Anatomy' : 'ör. Histoloji ve Anatomi'}"
                class="w-full ios-pill-control sr-focus-input rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
              ${
                quickTopics.length > 0
                  ? `<div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                      ${quickTopics
                        .map(
                          (t) => `
                        <button type="button" data-sr-create-topic="${escapeHtml(t)}" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                          ${escapeHtml(t)}
                        </button>
                      `
                        )
                        .join('')}
                    </div>`
                  : ''
              }
            </div>

            <div class="pt-2 border-t border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between gap-3 sr-stagger-item">
              <div class="min-w-0">
                <p class="text-xs font-semibold text-slate-900 dark:text-white">
                  ${en ? 'Public Room' : 'Açık Oda'}
                </p>
                <p class="text-[11px] text-slate-500 dark:text-slate-400">
                  ${en ? 'Listed for classmates; off = invite code only' : 'Listede görünür; kapalıysa sadece 6 haneli kodla girilir'}
                </p>
              </div>
              <button
                id="btnSrTogglePublic"
                type="button"
                role="switch"
                aria-checked="${createIsPublic}"
                class="ios-press sr-ios-switch ${createIsPublic ? 'is-on' : ''}"
              >
                <span class="sr-ios-switch-knob"></span>
              </button>
            </div>

            <button type="submit" ${busyAction ? 'disabled' : ''} class="ios-press sr-primary-btn sr-stagger-item">
              ${busyAction ? (en ? 'Creating...' : 'Oluşturuluyor...') : en ? 'Create & Enter Room' : 'Odayı Kur ve Gir'}
            </button>
          </form>
        `
        }
      </div>
    `;
    const savedLobbyScroll = viewScrollTops[lobbyRenderKey] || 0;
    bodyEl.scrollTop = savedLobbyScroll;

    const lobbySegBar = document.getElementById('srLobbySegBar');
    const lobbySegInd = document.getElementById('srLobbySegIndicator');
    const activeLobbyBtn = lobbySegBar?.querySelector<HTMLElement>('[data-sr-tab].is-active') || null;
    lastLobbySegRect = syncSegIndicator(
      lobbySegBar,
      lobbySegInd,
      activeLobbyBtn,
      lastLobbySegRect,
      prevRenderKey.startsWith('lobby:') && prevRenderKey !== lobbyRenderKey
    );

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-sr-tab') as LobbyTab;
        if (next && next !== lobbyTab) {
          getBridge()?.triggerHaptic('selection');
          lobbyTab = next;
          lobbyError = '';
          render();
        }
      });
    });

    document.getElementById('btnSrGoCreate')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      lobbyTab = 'create';
      lobbyError = '';
      render();
    });

    document.getElementById('srJoinCodeForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('srCodeInput') as HTMLInputElement | null;
      if (input) void joinByCode(input.value);
    });

    document.getElementById('btnSrTogglePublic')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      createIsPublic = !createIsPublic;
      const sw = document.getElementById('btnSrTogglePublic');
      if (sw) {
        sw.setAttribute('aria-checked', String(createIsPublic));
        sw.classList.toggle('is-on', createIsPublic);
      }
    });

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-create-topic]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-sr-create-topic') || '';
        const topicEl = document.getElementById('srRoomTopicInput') as HTMLInputElement | null;
        if (topicEl) topicEl.value = val;
        getBridge()?.triggerHaptic('selection');
      });
    });

    document.getElementById('srCreateRoomForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameEl = document.getElementById('srRoomNameInput') as HTMLInputElement | null;
      const topicEl = document.getElementById('srRoomTopicInput') as HTMLInputElement | null;
      void createRoom(nameEl?.value || '', topicEl?.value || '', createIsPublic);
    });

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-join-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-sr-join-id');
        const room = publicRooms.find((r) => r.id === id);
        if (room) {
          getBridge()?.triggerHaptic('selection');
          void joinRoomDoc(room);
        }
      });
    });

    document.getElementById('btnSrOpenSpotsQuick')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      lobbyTab = 'spots';
      lobbyError = '';
      render();
    });

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-spot-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const spotId = btn.getAttribute('data-sr-spot-id') || '';
        const level = btn.getAttribute('data-sr-spot-level') as SpotLevel;
        if (!spotId || !level) return;
        const prev = campusSpotsMap.get(spotId);
        if (prev && prev.level === level && (prev.reporterKey === session.hash || session.isAdmin)) {
          void clearCampusSpotReport(spotId);
          return;
        }
        void reportCampusSpot(spotId, level);
      });
    });

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-spot-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const spotId = btn.getAttribute('data-sr-spot-clear') || '';
        if (spotId) void clearCampusSpotReport(spotId);
      });
    });

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-sr-spot-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const spotId = btn.getAttribute('data-sr-spot-id') || '';
        const tag = btn.getAttribute('data-sr-spot-tag') as SpotQuietTag;
        if (!spotId || !tag) return;
        const prev = campusSpotsMap.get(spotId);
        const curLevel: SpotLevel = prev?.level || 'empty';
        const nextTag: SpotQuietTag = prev?.quietTag === tag ? '' : tag;
        void reportCampusSpot(spotId, curLevel, nextTag);
      });
    });
  };

  const tryRestoreSavedRoom = async () => {
    if (activeRoom) return;
    const session = getSession();
    if (!session || !session.hash) return;
    let savedId = '';
    try {
      savedId = localStorage.getItem(ACTIVE_ROOM_LS_KEY) || '';
    } catch {
      return;
    }
    if (!savedId || !/^[a-zA-Z0-9_-]{1,128}$/.test(savedId)) return;
    try {
      const res = await cfStoreRequest<{
        ok?: boolean;
        exists?: boolean;
        room?: Record<string, unknown> | null;
      }>(`study-rooms/${encodeURIComponent(savedId)}`, { method: 'GET' });
      if (!res.ok || !res.data?.exists || !res.data.room) {
        if (res.ok && res.data?.exists === false) {
          persistActiveRoomId(null);
        }
        return;
      }
      const room = normalizeRoomDoc(savedId, res.data.room);
      if (room) {
        await joinRoomDoc(room);
        startTickInterval();
      }
    } catch {
      // ignore failed auto-restore
    }
  };

  const open = (initialTopic?: string) => {
    const bridge = getBridge();
    if (bridge?.isSiteLocked()) return;
    if (getLiveStore().loginOnly?.studyRooms && !bridge?.getSession()) {
      const en = isEn();
      bridge?.showToast(
        en
          ? 'Please sign in with your student ID to access Study Rooms.'
          : 'Çalışma Odaları için öğrenci numaranla giriş yapmalısın.'
      );
      bridge?.openAuthModal();
      return;
    }
    if (closeAnimTimer !== null) {
      window.clearTimeout(closeAnimTimer);
      closeAnimTimer = null;
    }
    const cardEl = document.getElementById('studyRoomsCard');
    overlay.style.removeProperty('opacity');
    overlay.style.removeProperty('transition');
    if (cardEl) {
      cardEl.style.removeProperty('animation');
      cardEl.style.removeProperty('transition');
      cardEl.style.removeProperty('transform');
      cardEl.classList.remove('is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
    }
    modalOpen = true;
    lobbyError = '';
    lastRenderKey = '';
    lastLobbySegRect = null;
    lastTimerSegRect = null;

    const cleanTopic = typeof initialTopic === 'string' ? initialTopic.trim().slice(0, 75) : '';
    if (cleanTopic && !activeRoom) {
      const subjectHead = cleanTopic.split(/[\-–•·]/)[0].trim().toLowerCase();
      const matched = publicRooms.find((r) => {
        const hay = `${r.name} ${r.topic}`.toLowerCase();
        return subjectHead.length >= 3 && hay.includes(subjectHead);
      });
      if (matched && getSession()?.hash) {
        void joinRoomDoc(matched).then(() => {
          void updateMySubject(cleanTopic);
        });
      } else {
        lobbyTab = 'create';
      }
    } else if (cleanTopic && activeRoom && myMember) {
      void updateMySubject(cleanTopic);
    }

    ensurePublicRoomsListener();
    ensureCampusSpotsListener();
    startTickInterval();
    overlay.classList.remove('hidden', 'is-open');
    overlay.setAttribute('aria-hidden', 'false');
    void overlay.offsetWidth;
    requestAnimationFrame(() => {
      if (modalOpen) overlay.classList.add('is-open');
    });
    bridge?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
    render();

    if (cleanTopic && !activeRoom && lobbyTab === 'create') {
      requestAnimationFrame(() => {
        const nameInp = document.getElementById('srRoomNameInput') as HTMLInputElement | null;
        const topicInp = document.getElementById('srRoomTopicInput') as HTMLInputElement | null;
        const shortSub = cleanTopic.split(/[\-–•·]/)[0].trim() || cleanTopic;
        const en = isEn();
        if (nameInp && !nameInp.value) {
          nameInp.value = en ? `${shortSub} Study Room` : `${shortSub} Çalışma Odası`;
        }
        if (topicInp && !topicInp.value) {
          topicInp.value = cleanTopic;
        }
      });
    }

    if (!activeRoom && !cleanTopic) {
      void tryRestoreSavedRoom();
    }
  };

  const openForTopic = (topic: string) => {
    open(topic);
  };

  const close = () => {
    if (!modalOpen) return;
    modalOpen = false;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');
    if (!activeRoom) stopTickInterval();
    getBridge()?.syncModalScrollLock();
    if (closeAnimTimer !== null) window.clearTimeout(closeAnimTimer);
    closeAnimTimer = window.setTimeout(() => {
      closeAnimTimer = null;
      if (!modalOpen) {
        overlay.classList.add('hidden');
        getBridge()?.syncModalScrollLock();
      }
    }, 235);
  };

  closeBtn.addEventListener('click', () => {
    getBridge()?.triggerHaptic('light');
    close();
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  document.getElementById('btnOpenStudyRooms')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    open();
  });

  const syncStudyRoomsAccess = () => {
    const store = getLiveStore();
    const isLoggedIn = Boolean(getBridge()?.getSession());
    const locked = store.modules?.studyRooms === false || (Boolean(store.loginOnly?.studyRooms) && !isLoggedIn);
    const headerBtn = document.getElementById('btnOpenStudyRooms');
    if (headerBtn) headerBtn.classList.toggle('hidden', locked);
    if (locked && modalOpen) close();
  };

  window.addEventListener('inonu-ui-sync', () => {
    syncStaticLabels();
    syncStudyRoomsAccess();
    if (modalOpen) render();
  });
  window.addEventListener('inonu-login-only-changed', syncStudyRoomsAccess);
  window.addEventListener('inonu-modules-changed', syncStudyRoomsAccess);
  subscribeLiveStore(syncStudyRoomsAccess);

  window.addEventListener('pagehide', () => {
    if (!activeRoom || !myMember || myMember.status !== 'studying') return;
    const now = Date.now();
    const total = computeLiveTotalSec(myMember, now);
    void saveMyMemberState({
      ...myMember,
      status: 'paused',
      accumulatedSec: total,
      startedAtMs: 0,
      pomodoroEndsAtMs: 0,
      lastHeartbeatMs: now,
      updatedAtMs: now,
    });
  });

  syncStaticLabels();
  void tryRestoreSavedRoom();

  window.__INONU_STUDY_ROOMS__ = {
    open,
    openForTopic,
    close,
  };
}
