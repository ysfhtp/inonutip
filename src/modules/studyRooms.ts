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

let initialized = false;
let modalOpen = false;
let publicRooms: StudyRoomDoc[] = [];
let activeRoom: StudyRoomDoc | null = null;
let roomMembers: StudyRoomMemberDoc[] = [];
let myMember: StudyRoomMemberDoc | null = null;
let showCreateForm = false;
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
  // Cap live elapsed time if heartbeat went stale (e.g. closed tab without clean unload)
  const hb = Number(m.lastHeartbeatMs) || m.startedAtMs;
  const effectiveNow = nowMs - hb > STALE_STUDY_MS ? hb + STALE_STUDY_MS : nowMs;
  const delta = Math.max(0, Math.floor((effectiveNow - m.startedAtMs) / 1000));
  return Math.min(864000, base + delta);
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
      <div class="sr-header">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l2.5 1.5M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg>
          </span>
          <div class="min-w-0">
            <h3 id="srModalTitle" class="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight truncate">Çalışma Odaları</h3>
            <p id="srModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Arkadaşlarınla canlı ders çalışma takibi</p>
          </div>
        </div>
        <button id="btnCloseStudyRooms" type="button" class="ios-press w-8 h-8 rounded-full ios-pill-control text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0" aria-label="Kapat">✕</button>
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
    titleEl.textContent = en ? 'Study Rooms' : 'Çalışma Odaları';
    subEl.textContent = activeRoom
      ? `${activeRoom.name} • #${activeRoom.code}`
      : en
        ? 'Study live together with classmates'
        : 'Arkadaşlarınla canlı ders çalışma takibi';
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
      const short = label.length > 36 ? `${label.slice(0, 35)}…` : label;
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
          // Room was deleted by creator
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
        syncHeaderDot();
        if (modalOpen) render();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `studyRooms/${room.id}/members`)
    );

    // Heartbeat every 30s while actively studying so timers stay accurate and never look stale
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
    showCreateForm = false;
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

    // Check Pomodoro completion even when modal is closed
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
    }

    let combinedSec = 0;
    roomMembers.forEach((m) => {
      const sec = computeLiveTotalSec(m, now);
      combinedSec += sec;
      const el = document.querySelector<HTMLElement>(`[data-sr-member-time="${m.memberKey}"]`);
      if (el) el.textContent = formatDuration(sec);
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
          <div class="w-12 h-12 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-3">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
            </svg>
          </div>
          <h4 class="text-sm sm:text-base font-bold text-slate-900 dark:text-white text-center">
            ${en ? 'Sign in to join Study Rooms' : 'Çalışma Odaları için Giriş Yap'}
          </h4>
          <p class="text-xs text-slate-500 dark:text-slate-400 text-center mt-1.5 max-w-xs mx-auto leading-relaxed">
            ${
              en
                ? 'Sign in with your student ID to create rooms, invite classmates, and see live study timers together.'
                : 'Öğrenci numaranla giriş yaparak oda kurabilir, arkadaşlarını davet edebilir ve kim ne kadar çalışıyor canlı takip edebilirsin.'
            }
          </p>
          <button id="btnSrLoginNow" type="button" class="ios-press mt-4 w-full max-w-[240px] mx-auto flex items-center justify-center gap-2 min-h-[42px] px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shadow-sm transition">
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
      const myTotalSec = computeLiveTotalSec(myMember, now);
      const myClockDisplay =
        myMember.mode !== 'stopwatch'
          ? formatDuration(
              myMember.status === 'studying' && myMember.pomodoroEndsAtMs > 0
                ? Math.max(0, Math.ceil((myMember.pomodoroEndsAtMs - now) / 1000))
                : getPomodoroDurationSec(myMember.mode)
            )
          : formatDuration(myTotalSec);

      const quickSubjects = getTodayQuickSubjects();
      const canCloseRoom = session.hash === activeRoom.creatorKey || session.isAdmin;

      bodyEl.innerHTML = `
        <div class="space-y-3">
          <!-- Room Meta & Code Bar -->
          <div class="sr-room-banner">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(activeRoom.name)}</span>
                ${
                  activeRoom.topic
                    ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 truncate max-w-[160px]">${escapeHtml(activeRoom.topic)}</span>`
                    : ''
                }
              </div>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                ${studyingCount} ${en ? 'studying now' : 'kişi çalışıyor'} · ${sorted.length} ${en ? 'online' : 'kişi odada'} · ${en ? 'Total' : 'Toplam'}: <strong id="srCombinedTime" class="tabular-nums text-slate-700 dark:text-slate-200">${formatDuration(combinedSec)}</strong>
              </p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button id="btnSrCopyCode" type="button" class="ios-press sr-code-pill" title="${en ? 'Copy invite code' : 'Davet kodunu kopyala'}">
                <span class="font-mono font-bold tracking-wider">#${escapeHtml(activeRoom.code)}</span>
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
              </button>
              <button id="btnSrLeaveRoom" type="button" class="ios-press px-2.5 h-8 rounded-full ios-pill-control text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                ${en ? 'Leave' : 'Ayrıl'}
              </button>
              ${
                canCloseRoom
                  ? `<button id="btnSrDeleteRoom" type="button" class="ios-press px-2.5 h-8 rounded-full bg-rose-500/15 text-[11px] font-bold text-rose-700 dark:text-rose-300" title="${en ? 'Close room for everyone' : 'Odayı kapat'}">
                      ${en ? 'Close' : 'Kapat'}
                    </button>`
                  : ''
              }
            </div>
          </div>

          <!-- Personal Timer Card -->
          <div class="sr-timer-card">
            <div class="sr-mode-row">
              <button type="button" data-sr-mode="stopwatch" class="ios-press sr-mode-btn ${myMember.mode === 'stopwatch' ? 'is-active' : ''}">${en ? 'Stopwatch' : 'Kronometre'}</button>
              <button type="button" data-sr-mode="pomodoro25" class="ios-press sr-mode-btn ${myMember.mode === 'pomodoro25' ? 'is-active' : ''}">Pomodoro 25/5</button>
              <button type="button" data-sr-mode="pomodoro50" class="ios-press sr-mode-btn ${myMember.mode === 'pomodoro50' ? 'is-active' : ''}">50/10</button>
            </div>

            <div class="text-center py-2">
              <div id="srMyClockDisplay" class="sr-clock-digits tabular-nums">${myClockDisplay}</div>
              <div class="flex items-center justify-center gap-2 mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span class="sr-status-badge is-${myMember.status}">
                  ${
                    myMember.status === 'studying'
                      ? en
                        ? 'Studying'
                        : 'Çalışıyor'
                      : myMember.status === 'break'
                        ? en
                          ? 'On Break'
                          : 'Molada'
                        : en
                          ? 'Paused'
                          : 'Duraklatıldı'
                  }
                </span>
                ${
                  myMember.mode !== 'stopwatch'
                    ? `<span>${en ? 'Room total' : 'Oda toplamı'}: <strong id="srMyTotalDisplay" class="tabular-nums text-slate-800 dark:text-slate-200">${formatDuration(myTotalSec)}</strong></span>`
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

            <!-- Current Subject Input -->
            <div class="pt-2 space-y-1.5">
              <div class="flex items-center gap-1.5">
                <input
                  id="srSubjectInput"
                  type="text"
                  maxlength="80"
                  value="${escapeHtml(myMember.subject)}"
                  placeholder="${en ? 'What are you studying? (e.g. Histology)' : 'Şu an ne çalışıyorsun? (ör. Histoloji)'}"
                  class="flex-1 min-w-0 ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
                <button id="btnSrSaveSubject" type="button" class="ios-press px-3 py-2 rounded-xl bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold shrink-0">
                  ${en ? 'Set' : 'Kaydet'}
                </button>
              </div>
              ${
                quickSubjects.length > 0
                  ? `<div class="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                      ${quickSubjects
                        .map(
                          (sub) => `
                        <button type="button" data-sr-quick-sub="${escapeHtml(sub)}" class="ios-press px-2 py-1 rounded-full ios-pill-control text-[10.5px] font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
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

          <!-- Friends Live Leaderboard -->
          <div class="space-y-1.5">
            <div class="flex items-center justify-between px-1">
              <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ${en ? 'Live Study Board' : 'Canlı Çalışma Listesi'}
              </span>
              <span class="text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                ● ${en ? 'Real-time' : 'Anlık'}
              </span>
            </div>
            <div class="space-y-1.5">
              ${sorted
                .map((m, idx) => {
                  const isMe = m.memberKey === session.hash;
                  const stale = isMemberStaleStudying(m, now);
                  const effStatus = stale ? 'paused' : m.status;
                  const total = computeLiveTotalSec(m, now);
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
                  return `
                    <div class="sr-member-row ${isMe ? 'is-me' : ''}">
                      <div class="flex items-center gap-2.5 min-w-0">
                        <span class="sr-rank-badge ${idx === 0 ? 'is-gold' : idx === 1 ? 'is-silver' : idx === 2 ? 'is-bronze' : ''}">
                          ${idx + 1}
                        </span>
                        <div class="sr-avatar">
                          <span>${escapeHtml(getInitials(m.name))}</span>
                          <span class="sr-avatar-dot is-${effStatus}"></span>
                        </div>
                        <div class="min-w-0">
                          <div class="flex items-center gap-1.5">
                            <span class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(m.name)}</span>
                            ${isMe ? `<span class="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">(${en ? 'You' : 'Sen'})</span>` : ''}
                            ${m.group ? `<span class="px-1.5 py-0.2 rounded-md text-[9.5px] font-semibold bg-slate-500/12 text-slate-600 dark:text-slate-300 shrink-0">${escapeHtml(m.group)}</span>` : ''}
                          </div>
                          <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            <span class="sr-inline-status is-${effStatus}">${statusText}</span>${m.subject ? ` · ${escapeHtml(m.subject)}` : ''}
                          </p>
                        </div>
                      </div>
                      <div class="text-right shrink-0">
                        <span data-sr-member-time="${escapeHtml(m.memberKey)}" class="text-xs sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white">${formatDuration(total)}</span>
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

    // 3) Lobby View (Join by Code + Create Room + Public Rooms)
    bodyEl.innerHTML = `
      <div class="space-y-3.5">
        <!-- Join by Invite Code -->
        <form id="srJoinCodeForm" class="sr-lobby-card" novalidate>
          <p class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            ${en ? 'Join with Invite Code' : 'Davet Koduyla Katıl'}
          </p>
          <div class="flex items-center gap-2">
            <input
              id="srCodeInput"
              type="text"
              maxlength="6"
              autocomplete="off"
              placeholder="ÖRN: TIP482"
              class="flex-1 min-w-0 ios-pill-control rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-mono uppercase tracking-widest text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
            <button type="submit" ${busyAction ? 'disabled' : ''} class="ios-press px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shrink-0 transition">
              ${en ? 'Join' : 'Katıl'}
            </button>
          </div>
          ${
            lobbyError
              ? `<p class="text-[11.5px] font-semibold text-rose-600 dark:text-rose-400 mt-2">${escapeHtml(lobbyError)}</p>`
              : ''
          }
        </form>

        <!-- Create New Room -->
        <div class="sr-lobby-card">
          <button id="btnSrToggleCreate" type="button" class="ios-press w-full flex items-center justify-between gap-2 text-left">
            <div class="flex items-center gap-2">
              <span class="w-7 h-7 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-sm">+</span>
              <div>
                <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">${en ? 'Create Study Room' : 'Yeni Çalışma Odası Oluştur'}</p>
                <p class="text-[11px] text-slate-500 dark:text-slate-400">${en ? 'Get a 6-character code to share with friends' : 'Arkadaşlarınla paylaşacağın 6 haneli oda kodu al'}</p>
              </div>
            </div>
            <span class="text-xs font-bold text-emerald-600 dark:text-emerald-400">${showCreateForm ? '−' : '+'}</span>
          </button>

          ${
            showCreateForm
              ? `<form id="srCreateRoomForm" class="mt-3 pt-3 border-t border-slate-200/60 dark:border-slate-800/80 space-y-2.5" novalidate>
                  <input
                    id="srRoomNameInput"
                    type="text"
                    maxlength="60"
                    placeholder="${en ? 'Room name (e.g. Committee 2 Biochem)' : 'Oda adı (ör. Kurul 2 Biyokimya Kampı)'}"
                    class="w-full ios-pill-control rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                  <input
                    id="srRoomTopicInput"
                    type="text"
                    maxlength="80"
                    placeholder="${en ? 'Topic / Committee (optional)' : 'Konu / Kurul etiketi (isteğe bağlı)'}"
                    class="w-full ios-pill-control rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                  <label class="flex items-center justify-between gap-2 px-1 py-0.5 cursor-pointer select-none">
                    <span class="text-xs font-medium text-slate-700 dark:text-slate-300">
                      ${en ? 'List in public rooms (friends can also join by code)' : 'Açık odalarda göster (gizli odalara sadece kodla girilir)'}
                    </span>
                    <input id="srRoomPublicInput" type="checkbox" checked class="w-4 h-4 accent-emerald-600 rounded" />
                  </label>
                  <button type="submit" ${busyAction ? 'disabled' : ''} class="ios-press w-full min-h-[40px] py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shadow-sm transition">
                    ${busyAction ? (en ? 'Creating...' : 'Oluşturuluyor...') : en ? 'Create & Enter Room' : 'Odayı Kur ve Gir'}
                  </button>
                </form>`
              : ''
          }
        </div>

        <!-- Active Public Rooms -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between px-1">
            <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              ${en ? 'Active Class Rooms' : 'Aktif Çalışma Odaları'}
            </span>
            <span class="text-[11px] font-semibold text-slate-400 tabular-nums">${publicRooms.length}</span>
          </div>
          ${
            publicRooms.length === 0
              ? `<div class="sr-empty-rooms">
                  <p class="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    ${en ? 'No active public rooms yet' : 'Şu an açık çalışma odası yok'}
                  </p>
                  <p class="text-[11px] text-slate-400 mt-0.5">
                    ${en ? 'Create the first room and invite your classmates!' : 'İlk odayı sen kur ve arkadaşlarını davet et!'}
                  </p>
                </div>`
              : `<div class="space-y-2">
                  ${publicRooms
                    .map(
                      (r) => `
                    <button type="button" data-sr-join-id="${escapeHtml(r.id)}" class="ios-press sr-public-room-item">
                      <div class="min-w-0 text-left">
                        <div class="flex items-center gap-1.5">
                          <span class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(r.name)}</span>
                          <span class="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-slate-500/12 text-slate-600 dark:text-slate-300 shrink-0">#${escapeHtml(r.code)}</span>
                        </div>
                        <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          ${escapeHtml(r.creatorName)}${r.topic ? ` · ${escapeHtml(r.topic)}` : ''}
                        </p>
                      </div>
                      <span class="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold shrink-0 tabular-nums">
                        ${r.activeCount} ${en ? 'online' : 'kişi'}
                      </span>
                    </button>
                  `
                    )
                    .join('')}
                </div>`
          }
        </div>
      </div>
    `;

    document.getElementById('srJoinCodeForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('srCodeInput') as HTMLInputElement | null;
      if (input) void joinByCode(input.value);
    });

    document.getElementById('btnSrToggleCreate')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      showCreateForm = !showCreateForm;
      lobbyError = '';
      render();
      if (showCreateForm) {
        (document.getElementById('srRoomNameInput') as HTMLInputElement | null)?.focus();
      }
    });

    document.getElementById('srCreateRoomForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameEl = document.getElementById('srRoomNameInput') as HTMLInputElement | null;
      const topicEl = document.getElementById('srRoomTopicInput') as HTMLInputElement | null;
      const pubEl = document.getElementById('srRoomPublicInput') as HTMLInputElement | null;
      void createRoom(nameEl?.value || '', topicEl?.value || '', Boolean(pubEl?.checked ?? true));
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

  // Auto-reconnect if student was in a room before refresh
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

  // Pause active timer cleanly on page hide / tab close so elapsed time is saved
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
