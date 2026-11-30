import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  setDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  isFirebaseQuotaExceeded,
  OperationType,
} from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';

type StudyStatus = 'studying' | 'break' | 'paused';
type TimerMode = 'stopwatch' | 'pomodoro25' | 'pomodoro50';
type LobbyTab = 'join' | 'create';

interface StudyRoomDoc {
  id: string;
  code: string;
  name: string;
  topic: string;
  isPublic: boolean;
  creatorKey: string;
  creatorName: string;
  activeCount: number;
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
  joinedAtMs: number;
  lastHeartbeatMs: number;
  updatedAtMs: number;
}

const ACTIVE_ROOM_LS_KEY = 'inonu_active_study_room_v1';
const HEARTBEAT_MS = 30_000;
const STALE_STUDY_MS = 150_000; // 2.5 min heartbeat grace window
const RING_RADIUS = 58;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

let initialized = false;
let modalOpen = false;
let publicRooms: StudyRoomDoc[] = [];
let activeRoom: StudyRoomDoc | null = null;
let roomMembers: StudyRoomMemberDoc[] = [];
let myMember: StudyRoomMemberDoc | null = null;
let lobbyTab: LobbyTab = 'join';
let createIsPublic = true;
let lobbyError = '';
let busyAction = false;

let unsubPublicRooms: Unsubscribe | null = null;
let unsubActiveRoom: Unsubscribe | null = null;
let unsubRoomMembers: Unsubscribe | null = null;
let tickIntervalId: number | null = null;
let heartbeatIntervalId: number | null = null;
let pomodoroNotifiedEndMs = 0;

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
  return {
    id,
    code,
    name: name.slice(0, 60),
    topic: String(raw.topic || '').trim().slice(0, 80),
    isPublic: Boolean(raw.isPublic),
    creatorKey,
    creatorName: String(raw.creatorName || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
    activeCount: Math.max(0, Math.min(200, Math.floor(Number(raw.activeCount) || 0))),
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
    joinedAtMs: Math.max(0, Math.floor(Number(raw.joinedAtMs) || 0)),
    lastHeartbeatMs: Math.max(0, Math.floor(Number(raw.lastHeartbeatMs) || 0)),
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
      <div class="ai-sheet-grabber-wrap" aria-hidden="true">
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
            <p id="srModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Arkadaşlarınla canlı ders çalışma takibi</p>
          </div>
        </div>
        <button id="btnCloseStudyRooms" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0" aria-label="Kapat">✕</button>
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
    const isStudying = Boolean(activeRoom && myMember && myMember.status === 'studying');
    const inRoom = Boolean(activeRoom);
    headerDot.classList.toggle('hidden', !inRoom);
    headerDot.classList.toggle('animate-pulse', isStudying);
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
        ? 'Live focus sessions with classmates'
        : 'Sınıf arkadaşlarınla canlı odaklanma odaları';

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

  const updateRoomActiveCount = async (room: StudyRoomDoc, count: number) => {
    if (!db || isFirebaseQuotaExceeded()) return;
    const cleanCount = Math.max(0, Math.min(200, Math.floor(count)));
    if (room.activeCount === cleanCount && Date.now() - room.updatedAtMs < 60_000) return;
    try {
      await setDoc(doc(db, 'studyRooms', room.id), {
        ...room,
        activeCount: cleanCount,
        updatedAtMs: Date.now(),
      });
    } catch {
      // non-critical count sync
    }
  };

  const saveMyMemberState = async (next: StudyRoomMemberDoc) => {
    if (!activeRoom || !db || isFirebaseQuotaExceeded()) return;
    myMember = next;
    syncHeaderDot();
    try {
      await setDoc(doc(db, 'studyRooms', activeRoom.id, 'members', next.memberKey), next);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `studyRooms/${activeRoom.id}/members/${next.memberKey}`);
    }
  };

  const stopActiveRoomListeners = () => {
    unsubActiveRoom?.();
    unsubActiveRoom = null;
    unsubRoomMembers?.();
    unsubRoomMembers = null;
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

  const ensurePublicRoomsListener = () => {
    if (unsubPublicRooms || !db || isFirebaseQuotaExceeded()) return;
    try {
      const q = query(collection(db, 'studyRooms'), where('isPublic', '==', true), limit(30));
      unsubPublicRooms = onSnapshot(
        q,
        (snap) => {
          const list: StudyRoomDoc[] = [];
          const cutoff = Date.now() - 24 * 60 * 60 * 1000;
          snap.forEach((d) => {
            const parsed = normalizeRoomDoc(d.id, d.data() as Record<string, unknown>);
            if (parsed && (parsed.updatedAtMs >= cutoff || parsed.activeCount > 0)) {
              list.push(parsed);
            }
          });
          list.sort((a, b) => b.activeCount - a.activeCount || b.updatedAtMs - a.updatedAtMs);
          publicRooms = list;
          if (modalOpen && !activeRoom) render();
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'studyRooms')
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'studyRooms');
    }
  };

  const subscribeToRoom = (room: StudyRoomDoc) => {
    stopActiveRoomListeners();
    activeRoom = room;
    persistActiveRoomId(room.id);
    syncStaticLabels();

    if (!db || isFirebaseQuotaExceeded()) return;

    unsubActiveRoom = onSnapshot(
      doc(db, 'studyRooms', room.id),
      (snap) => {
        if (!snap.exists()) {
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
        const parsed = normalizeRoomDoc(snap.id, snap.data() as Record<string, unknown>);
        if (parsed) {
          activeRoom = parsed;
          syncStaticLabels();
          if (modalOpen) render();
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `studyRooms/${room.id}`)
    );

    unsubRoomMembers = onSnapshot(
      collection(db, 'studyRooms', room.id, 'members'),
      (snap) => {
        const list: StudyRoomMemberDoc[] = [];
        const session = getSession();
        snap.forEach((d) => {
          const m = normalizeMemberDoc(d.id, d.data() as Record<string, unknown>);
          if (m) list.push(m);
        });
        roomMembers = list;
        if (session?.hash) {
          const mine = list.find((m) => m.memberKey === session.hash) || null;
          if (mine) myMember = mine;
        }
        if (activeRoom && session?.hash === activeRoom.creatorKey) {
          void updateRoomActiveCount(activeRoom, list.length);
        }
        syncStaticLabels();
        if (modalOpen) render();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `studyRooms/${room.id}/members`)
    );

    heartbeatIntervalId = window.setInterval(() => {
      if (!activeRoom || !myMember || myMember.status !== 'studying') return;
      const now = Date.now();
      void saveMyMemberState({
        ...myMember,
        lastHeartbeatMs: now,
        updatedAtMs: now,
      });
    }, HEARTBEAT_MS);
  };

  const joinRoomDoc = async (room: StudyRoomDoc) => {
    const session = getSession();
    const bridge = getBridge();
    if (!session || !session.hash || !db || isFirebaseQuotaExceeded()) return;

    const st = bridge?.getState();
    const now = Date.now();
    const memberRef = doc(db, 'studyRooms', room.id, 'members', session.hash);
    let existing: StudyRoomMemberDoc | null = null;
    try {
      const snap = await getDoc(memberRef);
      if (snap.exists()) {
        existing = normalizeMemberDoc(session.hash, snap.data() as Record<string, unknown>);
      }
    } catch {
      // proceed with fresh member doc
    }

    const memberPayload: StudyRoomMemberDoc = existing
      ? {
          ...existing,
          name: String(session.name || existing.name || 'Öğrenci').trim().slice(0, 80) || 'Öğrenci',
          group: String(st?.myMbuGroup || session.group || existing.group || '').trim().slice(0, 12),
          prog: st?.lang === 'en' ? 'en' : st?.lang === 'tr' ? 'tr' : '',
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
          joinedAtMs: now,
          lastHeartbeatMs: now,
          updatedAtMs: now,
        };

    await setDoc(memberRef, memberPayload);
    myMember = memberPayload;
    subscribeToRoom(room);
    await updateRoomActiveCount(room, Math.max(1, room.activeCount + (existing ? 0 : 1)));
    lobbyError = '';
    lobbyTab = 'join';
    if (modalOpen) render();
  };

  const createRoom = async (name: string, topic: string, isPublic: boolean) => {
    const session = getSession();
    if (!session || !session.hash || !db || isFirebaseQuotaExceeded()) return;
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
        createdAtMs: now,
        updatedAtMs: now,
      };
      await setDoc(doc(db, 'studyRooms', id), room);
      await joinRoomDoc(room);
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(
        isEn() ? `Room created (#${room.code})` : `Oda oluşturuldu (#${room.code})`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'studyRooms');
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
    if (!db || isFirebaseQuotaExceeded()) return;

    busyAction = true;
    lobbyError = '';
    render();
    try {
      const q = query(collection(db, 'studyRooms'), where('code', '==', code), limit(1));
      const snap = await getDocs(q);
      if (snap.empty) {
        lobbyError = isEn()
          ? `No room found with code #${code}.`
          : `#${code} kodlu aktif bir oda bulunamadı.`;
      } else {
        const d = snap.docs[0];
        const room = normalizeRoomDoc(d.id, d.data() as Record<string, unknown>);
        if (room) {
          await joinRoomDoc(room);
          getBridge()?.triggerHaptic('success');
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'studyRooms');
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
    const remainingCount = Math.max(0, roomMembers.length - 1);
    roomMembers = [];
    persistActiveRoomId(null);
    syncStaticLabels();

    if (room && session?.hash && db && !isFirebaseQuotaExceeded()) {
      try {
        await deleteDoc(doc(db, 'studyRooms', room.id, 'members', session.hash));
        await updateRoomActiveCount(room, remainingCount);
      } catch {
        // ignore cleanup error
      }
    }
    render();
  };

  const deleteActiveRoom = async () => {
    const room = activeRoom;
    const session = getSession();
    if (!room || !session) return;
    if (session.hash !== room.creatorKey && !session.isAdmin) return;

    const membersSnapshot = roomMembers.slice();
    stopActiveRoomListeners();
    activeRoom = null;
    myMember = null;
    roomMembers = [];
    persistActiveRoomId(null);
    syncStaticLabels();

    if (db && !isFirebaseQuotaExceeded()) {
      const firestore = db;
      try {
        await Promise.all(
          membersSnapshot.map((m) =>
            deleteDoc(doc(firestore, 'studyRooms', room.id, 'members', m.memberKey)).catch(() => {})
          )
        );
        await deleteDoc(doc(firestore, 'studyRooms', room.id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `studyRooms/${room.id}`);
      }
    }
    getBridge()?.showToast(isEn() ? 'Room closed' : 'Oda kapatıldı');
    render();
  };

  const setTimerStatus = async (nextStatus: StudyStatus) => {
    if (!myMember || !activeRoom) return;
    const now = Date.now();
    const curTotal = computeLiveTotalSec(myMember, now);
    const pomoDur = getPomodoroDurationSec(myMember.mode);

    const next: StudyRoomMemberDoc = {
      ...myMember,
      status: nextStatus,
      accumulatedSec: curTotal,
      startedAtMs: nextStatus === 'studying' ? now : 0,
      pomodoroEndsAtMs:
        nextStatus === 'studying' && pomoDur > 0 ? now + pomoDur * 1000 : 0,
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
        myClockEl.textContent = formatDuration(remSec);
      } else {
        myClockEl.textContent = formatDuration(total);
      }
      if (myTotalEl) {
        myTotalEl.textContent = formatDuration(total);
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
    if (combinedEl) combinedEl.textContent = formatDuration(combinedSec);
  };

  const startTickInterval = () => {
    if (tickIntervalId !== null) return;
    tickIntervalId = window.setInterval(updateLiveTickElements, 1000);
  };

  const render = () => {
    syncStaticLabels();
    const session = getSession();
    const en = isEn();

    // 1) Auth Gate if not logged in
    if (!session || !session.hash) {
      bodyEl.innerHTML = `
        <div class="sr-auth-gate">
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

      bodyEl.innerHTML = `
        <div class="sr-room-flow">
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

          <!-- Timer Section -->
          <div class="sr-timer-section">
            <div class="admin-seg-group w-full grid grid-cols-3" role="group" aria-label="${en ? 'Timer Mode' : 'Zamanlayıcı Modu'}">
              <button type="button" data-sr-mode="stopwatch" class="admin-seg-chip ios-press text-center ${myMember.mode === 'stopwatch' ? 'is-active' : ''}">${en ? 'Stopwatch' : 'Kronometre'}</button>
              <button type="button" data-sr-mode="pomodoro25" class="admin-seg-chip ios-press text-center ${myMember.mode === 'pomodoro25' ? 'is-active' : ''}">25 / 5</button>
              <button type="button" data-sr-mode="pomodoro50" class="admin-seg-chip ios-press text-center ${myMember.mode === 'pomodoro50' ? 'is-active' : ''}">50 / 10</button>
            </div>

            <div class="sr-dial-wrap">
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
                  value="${escapeHtml(myMember.subject)}"
                  placeholder="${en ? 'What are you studying? (e.g. Histology)' : 'Ne çalışıyorsun? (ör. Histoloji)'}"
                  class="flex-1 min-w-0 ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/35"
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
                  return `
                    <div class="sr-member-row ${isMe ? 'is-me' : ''}">
                      <div class="flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-2.5 min-w-0">
                          <span class="sr-rank-num ${idx === 0 ? 'is-top' : ''} tabular-nums">${idx + 1}</span>
                          <div class="sr-avatar is-${effStatus}">
                            <span>${escapeHtml(getInitials(m.name))}</span>
                          </div>
                          <div class="min-w-0">
                            <p class="text-[12.5px] font-bold text-slate-900 dark:text-white truncate">
                              ${escapeHtml(m.name)}${isMe ? ` <span class="sr-you-tag">(${en ? 'You' : 'Sen'})</span>` : ''}
                            </p>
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

      return;
    }

    // 3) Lobby View — Native iOS Segmented Tabs (Join | Create)
    const quickTopics = getTodayQuickSubjects();

    bodyEl.innerHTML = `
      <div class="space-y-4">
        <div class="admin-seg-group w-full grid grid-cols-2" role="tablist">
          <button type="button" data-sr-tab="join" role="tab" aria-selected="${lobbyTab === 'join'}" class="admin-seg-chip ios-press text-center ${lobbyTab === 'join' ? 'is-active' : ''}">
            ${en ? 'Join Room' : 'Odaya Katıl'}
          </button>
          <button type="button" data-sr-tab="create" role="tab" aria-selected="${lobbyTab === 'create'}" class="admin-seg-chip ios-press text-center ${lobbyTab === 'create' ? 'is-active' : ''}">
            ${en ? 'Create Room' : 'Oda Oluştur'}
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
          <!-- Join by Code -->
          <form id="srJoinCodeForm" class="space-y-1.5" novalidate>
            <label for="srCodeInput" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-0.5">
              ${en ? 'Invite Code' : 'Davet Kodu'}
            </label>
            <div class="flex items-center gap-2">
              <input
                id="srCodeInput"
                type="text"
                maxlength="6"
                autocomplete="off"
                placeholder="${en ? 'E.G. TIP482' : 'ÖRN: TIP482'}"
                class="flex-1 min-w-0 ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-mono uppercase tracking-widest text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/35"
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
                ? `<div class="sr-empty-rooms">
                    <p class="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
                      ${en ? 'No active public rooms yet' : 'Şu an açık çalışma odası yok'}
                    </p>
                    <p class="text-[11.5px] text-slate-500 dark:text-slate-400 mt-1">
                      ${en ? 'Switch to Create Room to start a live session and share the code.' : 'Oda Oluştur sekmesinden ilk odayı kurup kodunu arkadaşlarınla paylaşabilirsin.'}
                    </p>
                    <button id="btnSrGoCreate" type="button" class="ios-press sr-subtle-action mt-3 px-4 py-2 rounded-full text-xs font-bold">
                      ${en ? 'Create first room' : 'İlk odayı oluştur'}
                    </button>
                  </div>`
                : `<div class="sr-board-list">
                    ${publicRooms
                      .map(
                        (r) => `
                      <button type="button" data-sr-join-id="${escapeHtml(r.id)}" class="ios-press sr-public-room-row">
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
        `
            : `
          <!-- Create Room Form -->
          <form id="srCreateRoomForm" class="space-y-3" novalidate>
            <div class="space-y-1.5">
              <label for="srRoomNameInput" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-0.5">
                ${en ? 'Room Name' : 'Oda Adı'}
              </label>
              <input
                id="srRoomNameInput"
                type="text"
                maxlength="60"
                placeholder="${en ? 'e.g. Committee 2 Biochem Sprint' : 'ör. Kurul 2 Biyokimya Kampı'}"
                class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/35"
              />
            </div>

            <div class="space-y-1.5">
              <label for="srRoomTopicInput" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-0.5">
                ${en ? 'Topic (Optional)' : 'Konu / Ders (İsteğe Bağlı)'}
              </label>
              <input
                id="srRoomTopicInput"
                type="text"
                maxlength="80"
                placeholder="${en ? 'e.g. Histology & Anatomy' : 'ör. Histoloji ve Anatomi'}"
                class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/35"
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

            <div class="pt-2 border-t border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between gap-3">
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

            <button type="submit" ${busyAction ? 'disabled' : ''} class="ios-press sr-primary-btn">
              ${busyAction ? (en ? 'Creating...' : 'Oluşturuluyor...') : en ? 'Create & Enter Room' : 'Odayı Kur ve Gir'}
            </button>
          </form>
        `
        }
      </div>
    `;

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
      (document.getElementById('srRoomNameInput') as HTMLInputElement | null)?.focus();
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
  };

  const tryRestoreSavedRoom = async () => {
    if (activeRoom || !db || isFirebaseQuotaExceeded()) return;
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
      const snap = await getDoc(doc(db, 'studyRooms', savedId));
      if (!snap.exists()) {
        persistActiveRoomId(null);
        return;
      }
      const room = normalizeRoomDoc(snap.id, snap.data() as Record<string, unknown>);
      if (room) {
        await joinRoomDoc(room);
        startTickInterval();
      }
    } catch {
      // ignore failed auto-restore
    }
  };

  const open = () => {
    const bridge = getBridge();
    if (bridge?.isSiteLocked()) return;
    modalOpen = true;
    lobbyError = '';
    ensurePublicRoomsListener();
    startTickInterval();
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    bridge?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
    render();
    if (!activeRoom) {
      void tryRestoreSavedRoom();
    }
  };

  const close = () => {
    if (!modalOpen) return;
    modalOpen = false;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');
    if (!activeRoom) stopTickInterval();
    window.setTimeout(() => {
      if (!modalOpen) {
        overlay.classList.add('hidden');
        getBridge()?.syncModalScrollLock();
      }
    }, 240);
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

  window.addEventListener('inonu-ui-sync', () => {
    syncStaticLabels();
    if (modalOpen) render();
  });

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
    close,
  };
}
