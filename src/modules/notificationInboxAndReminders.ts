import { getBridge, type BridgeScheduleSlot } from './bridge.ts';
import {
  deletePersonalReminderPush,
  fetchNotificationInbox,
  syncPersonalReminderPush,
  type NotificationInboxItem,
} from './pushNotifications.ts';
import {
  getLiveStore,
  isBannerCurrentlyActive,
  isLessonOverrideCurrentlyActive,
} from './liveStore.ts';

export type ReminderOffsetKey = '15m' | '30m' | 'eve21' | 'custom';

export interface PersonalReminderRecord {
  id: string;
  targetKey: string; // e.g. "lesson:12.11.2026_3", "exam:20.11.2026|KURUL 1 SINAVI", or "custom:..."
  kind: 'lesson' | 'exam' | 'custom';
  title: string;
  date: string; // DD.MM.YYYY
  time: string;
  slotNo?: number;
  offset: ReminderOffsetKey;
  eventStartMs: number;
  fireAtMs: number;
  fired?: boolean;
  cloudSynced?: boolean;
  createdAtMs: number;
}

const INBOX_READ_LS_KEY = 'inonu_tip_inbox_read_ids_v1';
const INBOX_CACHE_LS_KEY = 'inonu_tip_inbox_cache_v1';
const REMINDERS_LS_KEY = 'inonu_tip_personal_reminders_v1';

let initialized = false;
let inboxItems: NotificationInboxItem[] = [];
let inboxLoading = false;
let activeInboxTab: 'inbox' | 'reminders' = 'inbox';
let inboxCloseTimer: number | null = null;
let pickerCloseTimer: number | null = null;
let lastToggledOffset: ReminderOffsetKey | null = null;
let customComposerOpen = false;
let customDraftTitle = '';
let customDraftIso = '';
let pickerTarget:
  | {
      kind: 'lesson' | 'exam';
      targetKey: string;
      title: string;
      date: string;
      time: string;
      slotNo?: number;
      eventStartMs: number;
    }
  | null = null;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseDMYStartMs(dateStr: string, timeStr: string): number | null {
  const mDate = String(dateStr || '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!mDate) return null;
  const dd = Number(mDate[1]);
  const mm = Number(mDate[2]);
  const yyyy = Number(mDate[3]);
  const mTime = String(timeStr || '09:00').match(/(\d{1,2})[.:](\d{2})/);
  const hh = mTime ? Number(mTime[1]) : 9;
  const min = mTime ? Number(mTime[2]) : 0;
  const dt = new Date(yyyy, mm - 1, dd, hh, min, 0, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function computeFireAtMs(eventStartMs: number, offset: ReminderOffsetKey): number {
  if (offset === '15m') return eventStartMs - 15 * 60 * 1000;
  if (offset === '30m') return eventStartMs - 30 * 60 * 1000;
  if (offset === 'custom') return eventStartMs;
  const ev = new Date(eventStartMs);
  const prevEve = new Date(ev.getFullYear(), ev.getMonth(), ev.getDate() - 1, 21, 0, 0, 0);
  return prevEve.getTime();
}

function getOffsetLabel(offset: ReminderOffsetKey, isEn: boolean): string {
  if (offset === '15m') return isEn ? '15 min before' : '15 dk önce';
  if (offset === '30m') return isEn ? '30 min before' : '30 dk önce';
  if (offset === 'custom') return isEn ? 'Custom time' : 'Özel saat';
  return isEn ? 'Night before (21:00)' : '1 akşam önce (21:00)';
}

function toLocalDateTimeIso(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function roundToNext5MinMs(ms: number): number {
  const step = 5 * 60 * 1000;
  return Math.ceil(ms / step) * step;
}

function formatDateDMY(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(dt.getDate())}.${pad(dt.getMonth() + 1)}.${dt.getFullYear()}`;
}

function formatTimeHM(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function parseLocalDateTimeIso(val: string): number | null {
  const m = String(val || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function loadReadIds(): Set<string> {
  try {
    const raw = localStorage.getItem(INBOX_READ_LS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map((x) => String(x))) : new Set();
  } catch {
    return new Set();
  }
}

function saveReadIds(set: Set<string>): void {
  try {
    const arr = Array.from(set).slice(-120);
    localStorage.setItem(INBOX_READ_LS_KEY, JSON.stringify(arr));
  } catch {}
}

function loadCachedInbox(): NotificationInboxItem[] {
  try {
    const raw = localStorage.getItem(INBOX_CACHE_LS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.slice(0, 40) : [];
  } catch {
    return [];
  }
}

function saveCachedInbox(items: NotificationInboxItem[]): void {
  try {
    localStorage.setItem(INBOX_CACHE_LS_KEY, JSON.stringify(items.slice(0, 40)));
  } catch {}
}

function loadReminders(): PersonalReminderRecord[] {
  try {
    const raw = localStorage.getItem(REMINDERS_LS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return arr
      .filter((r) => r && typeof r === 'object' && r.id && r.targetKey && Number(r.eventStartMs) > cutoff)
      .sort((a, b) => Number(a.fireAtMs) - Number(b.fireAtMs));
  } catch {
    return [];
  }
}

function saveReminders(list: PersonalReminderRecord[]): void {
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const cleaned = list
      .filter((r) => r && r.id && Number(r.eventStartMs) > cutoff)
      .sort((a, b) => Number(a.fireAtMs) - Number(b.fireAtMs))
      .slice(0, 40);
    localStorage.setItem(REMINDERS_LS_KEY, JSON.stringify(cleaned));
  } catch {}
}

function getActiveReminders(): PersonalReminderRecord[] {
  const now = Date.now();
  return loadReminders().filter((r) => !r.fired && r.eventStartMs > now - 5 * 60 * 1000);
}

function hasReminderForKey(targetKey: string): boolean {
  return getActiveReminders().some((r) => r.targetKey === targetKey);
}

function syncCardReminderIcons(): void {
  const activeKeys = new Set(getActiveReminders().map((r) => r.targetKey));
  document.querySelectorAll<HTMLButtonElement>('[data-reminder-key]').forEach((btn) => {
    const key = btn.getAttribute('data-reminder-key') || '';
    const isActive = activeKeys.has(key);
    btn.classList.toggle('bg-blue-500/18', isActive);
    btn.classList.toggle('text-blue-600', isActive);
    btn.classList.toggle('dark:text-blue-400', isActive);
    btn.classList.toggle('bg-slate-500/10', !isActive);
    btn.classList.toggle('text-slate-500', !isActive);
    btn.classList.toggle('dark:text-slate-300', !isActive);
  });
}

function buildFallbackLocalInboxItems(): NotificationInboxItem[] {
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const curProg = isEn ? 'en' : 'tr';
  const items: NotificationInboxItem[] = [];

  try {
    const liveSnap = getLiveStore();
    const banner = liveSnap?.banner;
    if (banner && isBannerCurrentlyActive(banner)) {
      items.push({
        id: `live_banner_${banner.updatedAtMs || 1}`,
        title: isEn ? 'Active Announcement Banner' : 'Öne Çıkan Duyuru',
        body: banner.text,
        category: 'announcements',
        targetProg: '',
        targetMbu: '',
        targetLab: '',
        url: './?shortcut=daily',
        sentAtMs: Number(banner.updatedAtMs) || Date.now(),
        source: 'announcement',
      });
    }
    const overrides = Array.isArray(liveSnap?.overrides) ? liveSnap.overrides : [];
    for (const ov of overrides.slice(0, 8)) {
      if (!ov || !isLessonOverrideCurrentlyActive(ov)) continue;
      if (ov.targetProg && ov.targetProg !== curProg) continue;
      const details = [
        ov.newDate ? `${isEn ? 'New Date' : 'Yeni Tarih'}: ${ov.newDate}` : '',
        ov.newTime ? `${isEn ? 'New Time' : 'Yeni Saat'}: ${ov.newTime}` : '',
        ov.newLocation ? `${isEn ? 'Hall' : 'Amfi'}: ${ov.newLocation}` : '',
        ov.note || '',
      ]
        .filter(Boolean)
        .join(' · ');
      if (!details) continue;
      items.push({
        id: `live_ov_${ov.id}`,
        title: `${ov.date} (${ov.slotNo}. ${isEn ? 'Lesson' : 'Ders'}) — ${isEn ? 'Schedule Update' : 'Ders Değişikliği'}`,
        body: details,
        category: 'overrides',
        targetProg: ov.targetProg || '',
        targetMbu: '',
        targetLab: '',
        url: './?shortcut=daily',
        sentAtMs: Number(ov.updatedAtMs) || Date.now() - 3600_000,
        source: 'announcement',
      });
    }
  } catch {}

  return items;
}

function getMergedInboxItems(): NotificationInboxItem[] {
  const map = new Map<string, NotificationInboxItem>();
  for (const it of inboxItems) {
    if (it && it.id) map.set(it.id, it);
  }
  for (const fb of buildFallbackLocalInboxItems()) {
    if (fb && fb.id && !map.has(fb.id)) {
      map.set(fb.id, fb);
    }
  }
  return Array.from(map.values())
    .sort((a, b) => (Number(b.sentAtMs) || 0) - (Number(a.sentAtMs) || 0))
    .slice(0, 35);
}

function updateHeaderBellBadge(): void {
  const badge = document.getElementById('notificationInboxBadge');
  if (!badge) return;
  const readSet = loadReadIds();
  const merged = getMergedInboxItems();
  const unreadCount = merged.filter((it) => !readSet.has(it.id)).length;
  if (unreadCount > 0) {
    badge.textContent = unreadCount > 9 ? '9+' : String(unreadCount);
    badge.classList.remove('hidden');
  } else {
    badge.textContent = '';
    badge.classList.add('hidden');
  }
}

async function refreshInboxFromServer(animateSpin = false): Promise<void> {
  if (inboxLoading) return;
  inboxLoading = true;
  const spinIcon = document.querySelector<SVGElement>('#btnInboxRefresh svg');
  if (animateSpin && spinIcon) spinIcon.classList.add('animate-spin');
  try {
    const bridge = getBridge();
    const st = bridge?.getState();
    const prog = st?.lang === 'en' ? 'en' : st?.lang === 'tr' ? 'tr' : '';
    const mbu = st?.myMbuGroup || '';
    const lab = st?.myLabGroup || '';
    const fetched = await fetchNotificationInbox({ prog, mbu, lab });
    if (fetched) {
      inboxItems = fetched;
      saveCachedInbox(fetched);
    }
  } finally {
    inboxLoading = false;
    if (spinIcon) spinIcon.classList.remove('animate-spin');
    updateHeaderBellBadge();
    const modal = document.getElementById('notificationInboxModal');
    if (modal && !modal.classList.contains('hidden') && !modal.classList.contains('modal-backdrop-out')) {
      renderInboxModalBody(null);
    }
  }
}

function formatRelativeTime(ms: number, isEn: boolean): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const diff = Date.now() - ms;
  const absMin = Math.round(Math.abs(diff) / 60_000);
  if (diff >= 0) {
    if (absMin < 1) return isEn ? 'Just now' : 'Az önce';
    if (absMin < 60) return isEn ? `${absMin}m ago` : `${absMin} dk önce`;
    const hrs = Math.round(absMin / 60);
    if (hrs < 24) return isEn ? `${hrs}h ago` : `${hrs} sa önce`;
  } else {
    if (absMin < 60) return isEn ? `in ${absMin}m` : `${absMin} dk sonra`;
    const hrs = Math.floor(absMin / 60);
    const remM = absMin % 60;
    if (hrs < 24) {
      return isEn
        ? `in ${hrs}h${remM ? ` ${remM}m` : ''}`
        : `${hrs} sa${remM ? ` ${remM} dk` : ''} sonra`;
    }
  }
  return new Date(ms).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getCategoryMeta(cat: string, isEn: boolean): { label: string; cls: string; dot: string } {
  switch (cat) {
    case 'cancellations':
      return {
        label: isEn ? 'Cancellation' : 'Ders İptali',
        cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25',
        dot: 'bg-rose-500',
      };
    case 'overrides':
      return {
        label: isEn ? 'Schedule Update' : 'Saat / Amfi Değişikliği',
        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
        dot: 'bg-amber-500',
      };
    case 'announcements':
      return {
        label: isEn ? 'Announcement' : 'Duyuru',
        cls: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/25',
        dot: 'bg-blue-500',
      };
    case 'polls':
      return {
        label: isEn ? 'Live Poll' : 'Canlı Anket',
        cls: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/25',
        dot: 'bg-purple-500',
      };
    default:
      return {
        label: isEn ? 'Notification' : 'Bildirim',
        cls: 'bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-500/20',
        dot: 'bg-slate-500',
      };
  }
}

// ==================== SHARED GLASS MODAL OPEN/CLOSE ANIMATION HELPERS ====================
function openGlassSheetModal(
  modal: HTMLElement,
  card: HTMLElement,
  originEl: HTMLElement | null,
  clearPendingClose: () => void,
  uniformScale = false,
): void {
  clearPendingClose();
  modal.style.removeProperty('opacity');
  modal.style.removeProperty('transition');
  card.style.removeProperty('animation');
  card.style.removeProperty('transition');
  card.style.removeProperty('transform');
  card.style.removeProperty('opacity');
  card.classList.remove('modal-card-in', 'modal-card-out', 'is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');

  if (
    originEl &&
    originEl.isConnected &&
    window.__INONU_FX__?.openSharedElement(modal, card, { originEl, uniformScale })
  ) {
    getBridge()?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
    return;
  }

  modal.classList.remove('hidden', 'modal-backdrop-out', 'modal-backdrop-in');
  modal.setAttribute('aria-hidden', 'false');
  void modal.offsetWidth;
  modal.classList.add('modal-backdrop-in', 'is-open');
  card.classList.add('modal-card-in');
  getBridge()?.syncModalScrollLock();
  window.__INONU_BACK_NAV__?.sync('open');
}

function closeGlassSheetModal(
  modal: HTMLElement | null,
  card: HTMLElement | null,
  setTimer: (id: number | null) => void,
  clearTimer: () => void,
  onFinalHidden?: () => void,
): void {
  if (!modal || modal.classList.contains('hidden')) {
    (window.__INONU_FX__ as any)?.clearSharedOrigin?.(modal);
    return;
  }
  clearTimer();

  if (card && !card.classList.contains('is-sheet-dismissing')) {
    if (
      window.__INONU_FX__?.closeSharedElement(modal, card, () => {
        modal.setAttribute('aria-hidden', 'true');
        onFinalHidden?.();
        getBridge()?.syncModalScrollLock();
      })
    ) {
      window.__INONU_BACK_NAV__?.sync('close');
      return;
    }
  }

  modal.classList.remove('modal-backdrop-in', 'is-open');
  modal.classList.add('modal-backdrop-out');
  modal.setAttribute('aria-hidden', 'true');
  if (card) {
    card.classList.remove('modal-card-in');
    card.classList.add('modal-card-out');
  }
  window.__INONU_BACK_NAV__?.sync('close');

  const tid = window.setTimeout(() => {
    setTimer(null);
    modal.classList.add('hidden');
    modal.classList.remove('modal-backdrop-out', 'modal-backdrop-in', 'is-open');
    if (card) {
      card.classList.remove('modal-card-out', 'modal-card-in', 'is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
    }
    onFinalHidden?.();
    getBridge()?.syncModalScrollLock();
  }, 210);
  setTimer(tid);
}

// ==================== GLIDING SEGMENTED PILL INDICATOR ====================
function positionInboxSegIndicator(animate = true): void {
  const seg = document.getElementById('inboxTabSeg');
  const ind = document.getElementById('inboxTabSegIndicator');
  if (!seg || !ind) return;
  const activeBtn = seg.querySelector<HTMLButtonElement>(`[data-inbox-tab="${activeInboxTab}"]`);
  if (!activeBtn) return;

  const applyPos = () => {
    if (activeBtn.offsetWidth <= 0) return;
    if (!animate) {
      const prevTrans = ind.style.transition;
      ind.style.transition = 'none';
      ind.style.width = `${activeBtn.offsetWidth}px`;
      ind.style.height = `${activeBtn.offsetHeight}px`;
      ind.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0)`;
      ind.style.opacity = '1';
      void ind.offsetWidth;
      ind.style.transition = prevTrans;
    } else {
      ind.style.width = `${activeBtn.offsetWidth}px`;
      ind.style.height = `${activeBtn.offsetHeight}px`;
      ind.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0)`;
      ind.style.opacity = '1';
    }
  };

  if (activeBtn.offsetWidth <= 0) {
    requestAnimationFrame(() => requestAnimationFrame(applyPos));
  } else {
    applyPos();
  }
}

// ==================== NOTIFICATION INBOX MODAL ====================
function ensureInboxModalDom(): HTMLElement {
  let modal = document.getElementById('notificationInboxModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'notificationInboxModal';
  modal.className =
    'fixed inset-0 z-[60] hidden bg-black/40 backdrop-blur-md ios-safe-modal flex items-center justify-center p-3 min-[360px]:p-4';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div id="notificationInboxCard" role="dialog" aria-modal="true" aria-labelledby="notificationInboxTitle" class="ios-glass rounded-3xl max-w-md w-full shadow-2xl flex flex-col max-h-[86dvh] overflow-hidden">
      <div class="shrink-0 flex items-center justify-between gap-2 px-4 min-[360px]:px-5 pt-4 pb-3 border-b border-slate-200/60 dark:border-slate-800/80">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="vibrant-icon-badge vibrant-tone-blue w-8 h-8 rounded-2xl flex items-center justify-center shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"></path>
            </svg>
          </span>
          <div class="min-w-0">
            <h3 id="notificationInboxTitle" class="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight truncate">Bildirimler</h3>
            <p id="notificationInboxSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Duyurular ve kişisel ders hatırlatıcıların</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button id="btnInboxRefresh" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 flex items-center justify-center transition" aria-label="Yenile" title="Yenile">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
          </button>
          <button id="btnCloseNotificationInbox" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition" aria-label="Kapat">✕</button>
        </div>
      </div>

      <div class="shrink-0 px-4 min-[360px]:px-5 pt-3 pb-2">
        <div id="inboxTabSeg" class="admin-seg-group sr-seg-bar w-full grid grid-cols-2" role="tablist">
          <div id="inboxTabSegIndicator" class="segmented-pill-indicator segmented-pill-indicator-blue"></div>
          <button id="btnInboxTabMessages" type="button" role="tab" data-inbox-tab="inbox" class="admin-seg-chip is-active ios-press text-center inline-flex items-center justify-center gap-1.5">
            <span id="lblInboxTabMessages">Gelen Kutusu</span>
            <span id="badgeInboxTabMessages" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums">0</span>
          </button>
          <button id="btnInboxTabReminders" type="button" role="tab" data-inbox-tab="reminders" class="admin-seg-chip ios-press text-center inline-flex items-center justify-center gap-1.5">
            <span id="lblInboxTabReminders">Hatırlatıcılarım</span>
            <span id="badgeInboxTabReminders" class="hidden px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums">0</span>
          </button>
        </div>
      </div>

      <div id="notificationInboxBody" class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 min-[360px]:px-5 pb-4 pt-1"></div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeInboxModal();
  });
  modal.querySelector('#btnCloseNotificationInbox')?.addEventListener('click', () => closeInboxModal());
  modal.querySelector('#btnInboxRefresh')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    void refreshInboxFromServer(true);
  });
  modal.querySelector('#btnInboxTabMessages')?.addEventListener('click', () => {
    if (activeInboxTab === 'inbox') return;
    getBridge()?.triggerHaptic('selection');
    activeInboxTab = 'inbox';
    renderInboxModalBody('left');
  });
  modal.querySelector('#btnInboxTabReminders')?.addEventListener('click', () => {
    if (activeInboxTab === 'reminders') return;
    getBridge()?.triggerHaptic('selection');
    activeInboxTab = 'reminders';
    renderInboxModalBody('right');
  });

  return modal;
}

function renderInboxModalBody(slideDir: 'left' | 'right' | null = null): void {
  const modal = document.getElementById('notificationInboxModal');
  const bodyEl = document.getElementById('notificationInboxBody');
  const tabMsg = document.getElementById('btnInboxTabMessages');
  const tabRem = document.getElementById('btnInboxTabReminders');
  const lblMsg = document.getElementById('lblInboxTabMessages');
  const lblRem = document.getElementById('lblInboxTabReminders');
  const badgeMsg = document.getElementById('badgeInboxTabMessages');
  const badgeRem = document.getElementById('badgeInboxTabReminders');
  const titleEl = document.getElementById('notificationInboxTitle');
  const subEl = document.getElementById('notificationInboxSub');
  if (!modal || !bodyEl) return;

  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const merged = getMergedInboxItems();
  const activeRems = getActiveReminders();
  const readSet = loadReadIds();

  if (titleEl) {
    titleEl.textContent = isEn ? 'Notifications & Reminders' : 'Bildirimler & Hatırlatıcılar';
  }
  if (subEl) {
    subEl.textContent = isEn
      ? 'Missed announcements & personal lesson alerts'
      : 'Kaçırılan duyurular ve kişisel ders hatırlatıcıların';
  }
  if (lblMsg) lblMsg.textContent = isEn ? 'Inbox' : 'Gelen Kutusu';
  if (lblRem) lblRem.textContent = isEn ? 'Reminders' : 'Hatırlatıcılarım';

  if (tabMsg) tabMsg.classList.toggle('is-active', activeInboxTab === 'inbox');
  if (tabRem) tabRem.classList.toggle('is-active', activeInboxTab === 'reminders');

  if (badgeMsg) {
    if (merged.length > 0) {
      badgeMsg.textContent = String(merged.length);
      badgeMsg.classList.remove('hidden');
      badgeMsg.className =
        activeInboxTab === 'inbox'
          ? 'px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-white/25 text-white tabular-nums'
          : 'px-1.5 py-0.5 rounded-full text-[10px] font-bold vibrant-pill-badge tabular-nums';
    } else {
      badgeMsg.classList.add('hidden');
    }
  }
  if (badgeRem) {
    if (activeRems.length > 0) {
      badgeRem.textContent = String(activeRems.length);
      badgeRem.classList.remove('hidden');
      badgeRem.className =
        activeInboxTab === 'reminders'
          ? 'px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-white/25 text-white tabular-nums'
          : 'px-1.5 py-0.5 rounded-full text-[10px] font-bold vibrant-pill-badge tabular-nums';
    } else {
      badgeRem.classList.add('hidden');
    }
  }

  positionInboxSegIndicator(slideDir !== null);

  const paneAnimClass =
    slideDir === 'right'
      ? 'ios-ctx-pane ios-ctx-pane-in-right'
      : slideDir === 'left'
        ? 'ios-ctx-pane ios-ctx-pane-in-left'
        : '';

  if (activeInboxTab === 'inbox') {
    if (merged.length === 0) {
      bodyEl.innerHTML = `
        <div class="${paneAnimClass} space-y-2.5">
          <div class="ios-stagger-item ios-pill-control rounded-2xl p-6 text-center space-y-2" style="--stagger-delay: 20ms">
            <div class="w-10 h-10 mx-auto rounded-2xl bg-blue-500/12 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"></path></svg>
            </div>
            <p class="text-xs font-bold text-slate-800 dark:text-slate-100">${isEn ? 'No notifications yet' : 'Henüz bildirim yok'}</p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">${
              isEn
                ? 'Announcements, cancellations, and schedule alerts sent by admins will appear here.'
                : 'Yönetici tarafından gönderilen duyuru, ders iptali ve program değişiklikleri burada birikir.'
            }</p>
          </div>
        </div>
      `;
      return;
    }

    const unreadItems = merged.filter((it) => !readSet.has(it.id));
    const headerRow =
      unreadItems.length > 0
        ? `<div class="flex items-center justify-between px-0.5 pb-0.5">
             <span class="text-[10.5px] font-bold text-blue-600 dark:text-blue-400">${unreadItems.length} ${isEn ? 'unread' : 'okunmamış'}</span>
             <button id="btnInboxMarkAllRead" type="button" class="ios-press text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline">${isEn ? 'Mark all read' : 'Tümünü okundu işaretle'}</button>
           </div>`
        : '';

    const cardsHtml = merged
      .map((it, idx) => {
        const isUnread = !readSet.has(it.id);
        const cat = getCategoryMeta(it.category, isEn);
        const relTime = formatRelativeTime(it.sentAtMs, isEn);
        const scopeParts = [
          it.targetProg ? it.targetProg.toUpperCase() : '',
          it.targetMbu ? `MBU ${it.targetMbu}` : '',
          it.targetLab ? `Lab ${it.targetLab}` : '',
        ].filter(Boolean);
        const delayMs = Math.min(idx, 8) * 32;
        return `
          <button type="button" data-inbox-item-id="${escapeHtml(it.id)}" data-inbox-item-cat="${escapeHtml(it.category)}" class="ios-stagger-item ios-press w-full text-left ios-pill-control rounded-2xl p-3.5 space-y-1.5 transition hover:bg-slate-500/10 ${isUnread ? 'ring-1 ring-blue-500/45' : 'opacity-90'}" style="--stagger-delay: ${delayMs}ms">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 min-w-0">
                ${isUnread ? `<span class="w-2 h-2 rounded-full ${cat.dot} shrink-0 animate-pulse"></span>` : ''}
                <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold border ${cat.cls}">${escapeHtml(cat.label)}</span>
                ${scopeParts.length ? `<span class="text-[10px] font-semibold text-slate-400 truncate">${escapeHtml(scopeParts.join(' · '))}</span>` : ''}
              </div>
              <span class="text-[10px] font-semibold text-slate-400 tabular-nums shrink-0">${escapeHtml(relTime)}</span>
            </div>
            <p class="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(it.title)}</p>
            <p class="text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed">${escapeHtml(it.body)}</p>
          </button>
        `;
      })
      .join('');

    bodyEl.innerHTML = `<div class="${paneAnimClass} space-y-2.5">${headerRow}${cardsHtml}</div>`;

    bodyEl.querySelector('#btnInboxMarkAllRead')?.addEventListener('click', () => {
      const next = loadReadIds();
      merged.forEach((it) => next.add(it.id));
      saveReadIds(next);
      updateHeaderBellBadge();
      getBridge()?.triggerHaptic('selection');
      renderInboxModalBody(null);
    });

    bodyEl.querySelectorAll<HTMLButtonElement>('[data-inbox-item-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-inbox-item-id') || '';
        if (id) {
          const next = loadReadIds();
          next.add(id);
          saveReadIds(next);
          updateHeaderBellBadge();
        }
        getBridge()?.triggerHaptic('selection');
        closeInboxModal();
        bridge?.switchTab('daily');
      });
    });
    return;
  }

  // Reminders Tab
  const draftMs = parseLocalDateTimeIso(customDraftIso);
  const draftDisplay = draftMs
    ? new Date(draftMs).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : isEn
      ? 'Pick date & time...'
      : 'Tarih ve saat seç...';

  const composerToggleHtml = `
    <div class="flex items-center justify-between gap-2 px-0.5">
      <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">${
        activeRems.length > 0
          ? isEn
            ? `${activeRems.length} active`
            : `${activeRems.length} aktif hatırlatıcı`
          : isEn
            ? 'Personal alerts'
            : 'Kişisel alarmlar'
      }</span>
      <button id="btnInboxToggleCustomRem" type="button" class="ios-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
        customComposerOpen
          ? 'bg-slate-500/15 text-slate-700 dark:text-slate-200'
          : 'bg-blue-500/14 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20'
      }">
        ${
          customComposerOpen
            ? `<span>✕</span><span>${isEn ? 'Close' : 'Kapat'}</span>`
            : `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg><span>${isEn ? 'Custom Reminder' : 'Özel Hatırlatıcı'}</span>`
        }
      </button>
    </div>
  `;

  const composerCardHtml = customComposerOpen
    ? `
      <div class="ios-stagger-item ios-pill-control rounded-2xl p-3.5 space-y-2.5 border border-blue-500/25" style="--stagger-delay: 10ms">
        <div class="space-y-1">
          <label for="inpInboxCustomRemTitle" class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Reminder Title' : 'Hatırlatıcı Başlığı'}</label>
          <input id="inpInboxCustomRemTitle" type="text" maxlength="90" autocomplete="off" value="${escapeHtml(customDraftTitle)}" placeholder="${isEn ? 'e.g. Anatomy review, bring lab coat...' : 'Örn: Anatomi tekrarı, lab önlüğü...'}" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
        </div>
        <div class="space-y-1">
          <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Date & Time' : 'Tarih ve Saat'}</span>
          <button id="btnInboxCustomRemPickDt" type="button" class="ios-press w-full ios-pill-control rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-500/10 transition">
            <span class="inline-flex items-center gap-2 min-w-0">
              <svg class="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
              <span class="text-xs font-bold truncate tabular-nums ${draftMs ? 'text-slate-900 dark:text-white' : 'text-slate-400 dark:text-slate-500'}">${escapeHtml(draftDisplay)}</span>
            </span>
            <span class="text-[10.5px] font-bold text-blue-600 dark:text-blue-400 shrink-0">${isEn ? 'Pick' : 'Seç'}</span>
          </button>
        </div>
        <div class="flex items-center justify-end gap-2 pt-0.5">
          <button id="btnInboxCustomRemSave" type="button" class="ios-press vibrant-cta-blue px-4 py-1.5 rounded-full text-xs font-bold">${isEn ? 'Set Reminder' : 'Hatırlatıcı Kur'}</button>
        </div>
      </div>
    `
    : '';

  const bindComposerEvents = () => {
    bodyEl.querySelector('#btnInboxToggleCustomRem')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      customComposerOpen = !customComposerOpen;
      if (customComposerOpen && !customDraftIso) {
        customDraftIso = toLocalDateTimeIso(roundToNext5MinMs(Date.now() + 60 * 60 * 1000));
      }
      renderInboxModalBody(null);
      if (customComposerOpen) {
        window.setTimeout(() => document.getElementById('inpInboxCustomRemTitle')?.focus(), 40);
      }
    });

    const titleInp = bodyEl.querySelector<HTMLInputElement>('#inpInboxCustomRemTitle');
    titleInp?.addEventListener('input', () => {
      customDraftTitle = titleInp.value;
    });

    bodyEl.querySelector('#btnInboxCustomRemPickDt')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      const initVal = customDraftIso || toLocalDateTimeIso(roundToNext5MinMs(Date.now() + 60 * 60 * 1000));
      bridge?.openDateTimePicker({
        mode: 'datetime',
        title: isEn ? 'Reminder Date & Time' : 'Hatırlatıcı Tarihi ve Saati',
        initialValue: initVal,
        onApply: (val) => {
          customDraftIso = val || '';
          renderInboxModalBody(null);
        },
      });
    });

    bodyEl.querySelector('#btnInboxCustomRemSave')?.addEventListener('click', () => {
      const cleanTitle = (titleInp?.value || customDraftTitle || '').trim();
      const fireAtMs = parseLocalDateTimeIso(customDraftIso);
      if (!cleanTitle) {
        bridge?.showToast(isEn ? 'Enter a reminder title' : 'Hatırlatıcı başlığı yaz');
        titleInp?.focus();
        return;
      }
      if (!fireAtMs || fireAtMs <= Date.now() + 10_000) {
        bridge?.showToast(isEn ? 'Please choose a future date & time' : 'Lütfen gelecek bir tarih ve saat seç');
        return;
      }
      void createStandaloneCustomReminder(cleanTitle, fireAtMs).then(() => {
        customDraftTitle = '';
        customDraftIso = '';
        customComposerOpen = false;
        renderInboxModalBody(null);
      });
    });
  };

  if (activeRems.length === 0) {
    bodyEl.innerHTML = `
      <div class="${paneAnimClass} space-y-2.5">
        ${composerToggleHtml}
        ${composerCardHtml}
        ${
          !customComposerOpen
            ? `<div class="ios-stagger-item ios-pill-control rounded-2xl p-6 text-center space-y-2" style="--stagger-delay: 20ms">
                 <div class="w-10 h-10 mx-auto rounded-2xl bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                   <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
                 </div>
                 <p class="text-xs font-bold text-slate-800 dark:text-slate-100">${isEn ? 'No personal reminders yet' : 'Henüz kişisel hatırlatıcı yok'}</p>
                 <p class="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">${
                   isEn
                     ? 'Long-press any upcoming lesson card, tap the bell on an exam, or create a custom reminder at any date & time.'
                     : 'Yaklaşan bir ders kartına basılı tutarak, sınav kartındaki zile dokunarak veya yukarıdan kendi istediğin tarih ve saate özel hatırlatıcı kurabilirsin.'
                 }</p>
               </div>`
            : ''
        }
      </div>
    `;
    bindComposerEvents();
    return;
  }

  const remsHtml = activeRems
    .map((rem, idx) => {
      const fireStr = new Date(rem.fireAtMs).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      const countdown = formatRelativeTime(rem.fireAtMs, isEn);
      const kindBadge =
        rem.kind === 'exam'
          ? `<span class="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[9.5px] font-bold">${isEn ? 'EXAM' : 'SINAV'}</span>`
          : rem.kind === 'custom'
            ? `<span class="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-600 dark:text-purple-300 text-[9.5px] font-bold">${isEn ? 'CUSTOM' : 'ÖZEL'}</span>`
            : `<span class="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-300 text-[9.5px] font-bold">${isEn ? 'LESSON' : 'DERS'}</span>`;
      const delayMs = Math.min(idx, 8) * 32;
      return `
        <div data-rem-row="${escapeHtml(rem.id)}" class="ios-stagger-item ios-pill-control rounded-2xl p-3.5 space-y-2 transition-all duration-200" style="--stagger-delay: ${delayMs}ms">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${kindBadge}
                <span class="text-[10px] font-bold text-amber-600 dark:text-amber-400">${escapeHtml(getOffsetLabel(rem.offset, isEn))}</span>
                ${rem.cloudSynced ? `<span class="inline-flex items-center gap-0.5 text-[9.5px] font-semibold text-emerald-600 dark:text-emerald-400">• Push</span>` : ''}
              </div>
              <p class="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(rem.title)}</p>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">${escapeHtml(rem.date)} ${rem.time ? `• ${escapeHtml(rem.time)}` : ''}</p>
            </div>
            <button type="button" data-rem-delete="${escapeHtml(rem.id)}" class="ios-press px-2.5 py-1 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-[10.5px] font-bold shrink-0 transition">${isEn ? 'Remove' : 'Sil'}</button>
          </div>
          <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/40 dark:border-slate-800/60 text-[10.5px]">
            <span class="text-slate-500 dark:text-slate-400 tabular-nums">${isEn ? 'Alert' : 'Alarm'}: <strong class="text-slate-700 dark:text-slate-200">${escapeHtml(fireStr)}</strong> (${escapeHtml(countdown)})</span>
            ${
              rem.kind === 'lesson' && rem.slotNo
                ? `<button type="button" data-rem-jump-date="${escapeHtml(rem.date)}" data-rem-jump-slot="${rem.slotNo}" class="ios-press font-bold text-blue-600 dark:text-blue-400 hover:underline">${isEn ? 'Open' : 'Derse Git →'}</button>`
                : rem.kind === 'exam'
                  ? `<button type="button" data-rem-jump-info="1" class="ios-press font-bold text-blue-600 dark:text-blue-400 hover:underline">${isEn ? 'Exams' : 'Sınavlar →'}</button>`
                  : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  bodyEl.innerHTML = `<div class="${paneAnimClass} space-y-2.5">${composerToggleHtml}${composerCardHtml}${remsHtml}</div>`;
  bindComposerEvents();

  bodyEl.querySelectorAll<HTMLButtonElement>('[data-rem-delete]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-rem-delete') || '';
      if (!id) return;
      getBridge()?.triggerHaptic('selection');
      const row = btn.closest<HTMLElement>('[data-rem-row]');
      if (row) {
        row.style.opacity = '0';
        row.style.transform = 'scale(0.95) translateY(-4px)';
        window.setTimeout(() => {
          removeReminderById(id);
          renderInboxModalBody(null);
        }, 170);
      } else {
        removeReminderById(id);
        renderInboxModalBody(null);
      }
    });
  });

  bodyEl.querySelectorAll<HTMLButtonElement>('[data-rem-jump-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dt = btn.getAttribute('data-rem-jump-date') || '';
      const sl = Number(btn.getAttribute('data-rem-jump-slot') || 0);
      getBridge()?.triggerHaptic('selection');
      closeInboxModal();
      if (dt && bridge?.openLessonByDateSlot) {
        bridge.openLessonByDateSlot(dt, sl);
      } else {
        bridge?.switchTab('daily');
      }
    });
  });

  bodyEl.querySelectorAll<HTMLButtonElement>('[data-rem-jump-info]').forEach((btn) => {
    btn.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      closeInboxModal();
      bridge?.switchTab('info');
    });
  });
}

function openInboxModal(initialTab: 'inbox' | 'reminders' = 'inbox', _originEl: HTMLElement | null = null): void {
  const modal = ensureInboxModalDom();
  const card = document.getElementById('notificationInboxCard')!;
  activeInboxTab = initialTab;
  renderInboxModalBody(null);

  openGlassSheetModal(
    modal,
    card,
    null,
    () => {
      if (inboxCloseTimer !== null) {
        window.clearTimeout(inboxCloseTimer);
        inboxCloseTimer = null;
      }
    },
    false,
  );
  requestAnimationFrame(() => positionInboxSegIndicator(false));

  if (initialTab === 'inbox') {
    const merged = getMergedInboxItems();
    const readSet = loadReadIds();
    let changed = false;
    for (const it of merged) {
      if (!readSet.has(it.id)) {
        readSet.add(it.id);
        changed = true;
      }
    }
    if (changed) {
      saveReadIds(readSet);
      updateHeaderBellBadge();
    }
  }
  void refreshInboxFromServer(false);
}

function closeInboxModal(): void {
  const modal = document.getElementById('notificationInboxModal');
  const card = document.getElementById('notificationInboxCard');
  closeGlassSheetModal(
    modal,
    card,
    (id) => {
      inboxCloseTimer = id;
    },
    () => {
      if (inboxCloseTimer !== null) {
        window.clearTimeout(inboxCloseTimer);
        inboxCloseTimer = null;
      }
    },
  );
}

// ==================== PERSONAL REMINDER PICKER SHEET ====================
function ensureReminderPickerDom(): HTMLElement {
  let modal = document.getElementById('personalReminderPickerModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'personalReminderPickerModal';
  modal.className =
    'fixed inset-0 z-[65] hidden bg-black/40 backdrop-blur-md ios-safe-modal flex items-center justify-center p-3 min-[360px]:p-4';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div id="personalReminderPickerCard" role="dialog" aria-modal="true" aria-labelledby="remPickerTitle" class="ios-glass rounded-3xl max-w-sm w-full shadow-2xl overflow-hidden flex flex-col">
      <div class="px-4 sm:px-5 pt-4 pb-3 border-b border-slate-200/50 dark:border-slate-800/70 flex items-start justify-between gap-2.5">
        <div class="flex items-start gap-2.5 min-w-0">
          <span class="vibrant-icon-badge vibrant-tone-blue w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 mt-0.5">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"></path>
            </svg>
          </span>
          <div class="min-w-0">
            <p id="remPickerKicker" class="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">Kişisel Hatırlatıcı</p>
            <h3 id="remPickerTitle" class="text-sm sm:text-[15px] font-bold text-slate-900 dark:text-white leading-snug mt-0.5"></h3>
            <p id="remPickerMeta" class="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums mt-0.5"></p>
          </div>
        </div>
        <button id="btnCloseRemPicker" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0 transition" aria-label="Kapat">✕</button>
      </div>

      <div class="p-4 sm:p-5 space-y-3">
        <div id="remPickerOptions" class="space-y-2"></div>

        <p id="remPickerHint" class="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug px-0.5"></p>

        <div class="flex items-center justify-between gap-2 pt-1">
          <button id="btnRemPickerManageAll" type="button" class="ios-press text-[11.5px] font-bold text-blue-600 dark:text-blue-400 hover:underline">Hatırlatıcılarımı Gör</button>
          <button id="btnRemPickerDone" type="button" class="ios-press vibrant-cta-blue px-4 py-1.5 rounded-full text-xs font-bold">Tamam</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeReminderPicker();
  });
  modal.querySelector('#btnCloseRemPicker')?.addEventListener('click', () => closeReminderPicker());
  modal.querySelector('#btnRemPickerDone')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    closeReminderPicker();
  });
  modal.querySelector('#btnRemPickerManageAll')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    closeReminderPicker();
    window.setTimeout(() => openInboxModal('reminders'), 220);
  });

  return modal;
}

function renderReminderPickerOptions(animateEntry = false): void {
  if (!pickerTarget) return;
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const titleEl = document.getElementById('remPickerTitle');
  const metaEl = document.getElementById('remPickerMeta');
  const kickerEl = document.getElementById('remPickerKicker');
  const optsEl = document.getElementById('remPickerOptions');
  const hintEl = document.getElementById('remPickerHint');
  const manageBtn = document.getElementById('btnRemPickerManageAll');
  const doneBtn = document.getElementById('btnRemPickerDone');

  if (kickerEl) {
    kickerEl.textContent =
      pickerTarget.kind === 'exam'
        ? isEn
          ? 'Exam Reminder'
          : 'Sınav Hatırlatıcısı'
        : isEn
          ? 'Lesson Reminder'
          : 'Ders Hatırlatıcısı';
  }
  if (titleEl) titleEl.textContent = pickerTarget.title;
  if (metaEl) metaEl.textContent = `${pickerTarget.date}${pickerTarget.time ? ` • ${pickerTarget.time}` : ''}`;
  if (manageBtn) manageBtn.textContent = isEn ? 'View All Reminders' : 'Hatırlatıcılarımı Gör';
  if (doneBtn) doneBtn.textContent = isEn ? 'Done' : 'Tamam';
  if (hintEl) {
    hintEl.textContent = isEn
      ? 'Notifies in-app and via background Web Push if notifications are enabled in Settings.'
      : 'Uygulama açıkken anında uyarır; Ayarlar’dan bildirimler açıksa kapalıyken de push bildirimi gelir.';
  }

  if (!optsEl) return;
  const existing = getActiveReminders().filter((r) => r.targetKey === pickerTarget!.targetKey);
  const now = Date.now();
  const offsets: ReminderOffsetKey[] = ['15m', '30m', 'eve21'];

  const presetHtml = offsets
    .map((off, idx) => {
      const fireAtMs = computeFireAtMs(pickerTarget!.eventStartMs, off);
      const isPast = fireAtMs <= now + 15_000;
      const activeRec = existing.find((r) => r.offset === off);
      const fireLabel = new Date(fireAtMs).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      const staggerCls = animateEntry ? 'ios-stagger-item ' : '';
      const popCls = lastToggledOffset === off ? 'micro-badge-pop' : '';
      return `
        <button type="button" data-rem-toggle-offset="${off}" ${isPast && !activeRec ? 'disabled' : ''} class="${staggerCls}ios-press w-full ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 transition-all duration-200 ${
          activeRec
            ? 'ring-2 ring-blue-500/60 bg-blue-500/10'
            : isPast
              ? 'opacity-45 cursor-not-allowed'
              : 'hover:bg-slate-500/10'
        }" style="--stagger-delay: ${idx * 45}ms">
          <div class="flex items-center gap-2.5 text-left min-w-0">
            <span class="w-7 h-7 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
              activeRec
                ? 'bg-blue-600 text-white'
                : 'bg-slate-500/10 text-slate-500 dark:text-slate-400'
            }">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l2.5 1.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
            </span>
            <div class="min-w-0">
              <div class="text-xs font-bold text-slate-900 dark:text-white">${escapeHtml(getOffsetLabel(off, isEn))}</div>
              <div class="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">${
                isPast && !activeRec ? (isEn ? 'Time already passed' : 'Zamanı geçti') : escapeHtml(fireLabel)
              }</div>
            </div>
          </div>
          <span class="${popCls} px-2.5 py-1 rounded-full text-[10.5px] font-bold shrink-0 transition-colors ${
            activeRec
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-slate-500/12 text-slate-600 dark:text-slate-300'
          }">${activeRec ? (isEn ? 'Active ✓' : 'Kurulu ✓') : isEn ? 'Add' : 'Kur'}</span>
        </button>
      `;
    })
    .join('');

  const customRec = existing.find((r) => r.offset === 'custom');
  const customFireLabel = customRec
    ? new Date(customRec.fireAtMs).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : isEn
      ? 'Choose any date & time'
      : 'İstediğin tarih ve saati seç';
  const customStaggerCls = animateEntry ? 'ios-stagger-item ' : '';
  const customPopCls = lastToggledOffset === 'custom' ? 'micro-badge-pop' : '';

  const customHtml = `
    <div class="${customStaggerCls}w-full ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 transition-all duration-200 ${
      customRec ? 'ring-2 ring-blue-500/60 bg-blue-500/10' : 'hover:bg-slate-500/10'
    }" style="--stagger-delay: 135ms">
      <button type="button" id="btnRemPickCustomTime" class="ios-press flex items-center gap-2.5 text-left min-w-0 flex-1">
        <span class="w-7 h-7 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
          customRec
            ? 'bg-blue-600 text-white'
            : 'bg-blue-500/12 text-blue-600 dark:text-blue-400'
        }">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path></svg>
        </span>
        <div class="min-w-0">
          <div class="text-xs font-bold text-slate-900 dark:text-white">${isEn ? 'Custom Date & Time' : 'Özel Tarih & Saat'}</div>
          <div class="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums truncate">${escapeHtml(customFireLabel)}</div>
        </div>
      </button>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" id="btnRemPickCustomAction" class="${customPopCls} ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold transition-colors ${
          customRec
            ? 'bg-blue-600 text-white shadow-xs'
            : 'bg-blue-500/14 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20'
        }">${customRec ? (isEn ? 'Edit' : 'Değiştir') : isEn ? 'Pick' : 'Seç'}</button>
        ${
          customRec
            ? `<button type="button" id="btnRemRemoveCustom" class="ios-press w-6 h-6 rounded-full bg-rose-500/14 hover:bg-rose-500/22 text-rose-600 dark:text-rose-400 text-[11px] font-bold flex items-center justify-center transition" aria-label="${isEn ? 'Remove' : 'Kaldır'}" title="${isEn ? 'Remove' : 'Kaldır'}">✕</button>`
            : ''
        }
      </div>
    </div>
  `;

  optsEl.innerHTML = `${presetHtml}${customHtml}`;

  lastToggledOffset = null;

  optsEl.querySelectorAll<HTMLButtonElement>('[data-rem-toggle-offset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const off = btn.getAttribute('data-rem-toggle-offset') as ReminderOffsetKey;
      if (!off || !pickerTarget) return;
      void togglePersonalReminder(pickerTarget, off);
    });
  });

  const openCustomPicker = () => {
    if (!pickerTarget) return;
    const target = pickerTarget;
    bridge?.triggerHaptic('selection');
    const suggestedMs = customRec
      ? customRec.fireAtMs
      : target.eventStartMs - 60 * 60 * 1000 > Date.now() + 5 * 60 * 1000
        ? roundToNext5MinMs(target.eventStartMs - 60 * 60 * 1000)
        : roundToNext5MinMs(Date.now() + 15 * 60 * 1000);
    bridge?.openDateTimePicker({
      mode: 'datetime',
      title: isEn ? 'Custom Reminder Time' : 'Özel Hatırlatıcı Zamanı',
      initialValue: toLocalDateTimeIso(suggestedMs),
      onApply: (val) => {
        if (!val) {
          if (customRec) {
            void togglePersonalReminder(target, 'custom');
          }
          return;
        }
        const fireAtMs = parseLocalDateTimeIso(val);
        if (!fireAtMs || fireAtMs <= Date.now() + 10_000) {
          bridge?.showToast(isEn ? 'Selected date & time is in the past' : 'Seçtiğin tarih ve saat geçmişte kaldı');
          return;
        }
        void saveCustomReminderForTarget(target, fireAtMs);
      },
    });
  };

  optsEl.querySelector('#btnRemPickCustomTime')?.addEventListener('click', openCustomPicker);
  optsEl.querySelector('#btnRemPickCustomAction')?.addEventListener('click', openCustomPicker);
  optsEl.querySelector('#btnRemRemoveCustom')?.addEventListener('click', () => {
    if (!pickerTarget) return;
    void togglePersonalReminder(pickerTarget, 'custom');
  });
}

async function togglePersonalReminder(
  target: NonNullable<typeof pickerTarget>,
  offset: ReminderOffsetKey,
): Promise<void> {
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const remId = `${target.targetKey}::${offset}`;
  const list = loadReminders();
  const existingIdx = list.findIndex((r) => r.id === remId);

  if (existingIdx >= 0) {
    list.splice(existingIdx, 1);
    saveReminders(list);
    syncCardReminderIcons();
    lastToggledOffset = offset;
    renderReminderPickerOptions(false);
    bridge?.triggerHaptic('selection');
    bridge?.showToast(isEn ? 'Reminder removed' : 'Hatırlatıcı kaldırıldı');
    void deletePersonalReminderPush(remId);
    return;
  }

  const fireAtMs = computeFireAtMs(target.eventStartMs, offset);
  if (fireAtMs <= Date.now() + 10_000) {
    bridge?.showToast(isEn ? 'That reminder time has already passed' : 'Bu hatırlatıcı zamanı geçmiş');
    return;
  }

  const rec: PersonalReminderRecord = {
    id: remId,
    targetKey: target.targetKey,
    kind: target.kind,
    title: target.title,
    date: target.date,
    time: target.time,
    slotNo: target.slotNo,
    offset,
    eventStartMs: target.eventStartMs,
    fireAtMs,
    fired: false,
    cloudSynced: false,
    createdAtMs: Date.now(),
  };
  list.push(rec);
  saveReminders(list);
  syncCardReminderIcons();
  lastToggledOffset = offset;
  renderReminderPickerOptions(false);
  bridge?.triggerHaptic('success');
  bridge?.showToast(
    isEn
      ? `Reminder set (${getOffsetLabel(offset, true)})`
      : `Hatırlatıcı kuruldu (${getOffsetLabel(offset, false)})`,
  );

  const pushTitle =
    target.kind === 'exam'
      ? `Sınav Hatırlatıcısı: ${target.title}`
      : `Ders Hatırlatıcısı: ${target.title}`;
  const pushBody = `${getOffsetLabel(offset, false)} • ${target.date}${target.time ? ` (${target.time})` : ''}`;
  const synced = await syncPersonalReminderPush({
    id: remId,
    title: pushTitle,
    body: pushBody,
    fireAtMs,
    url: target.kind === 'exam' ? './?shortcut=info' : './?shortcut=daily',
  });
  if (synced) {
    const updated = loadReminders();
    const found = updated.find((r) => r.id === remId);
    if (found) {
      found.cloudSynced = true;
      saveReminders(updated);
    }
  }
}

function removeReminderById(remId: string): void {
  const list = loadReminders().filter((r) => r.id !== remId);
  saveReminders(list);
  syncCardReminderIcons();
  void deletePersonalReminderPush(remId);
}

async function saveCustomReminderForTarget(
  target: NonNullable<typeof pickerTarget>,
  fireAtMs: number,
): Promise<void> {
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const remId = `${target.targetKey}::custom`;
  const list = loadReminders().filter((r) => r.id !== remId);

  const rec: PersonalReminderRecord = {
    id: remId,
    targetKey: target.targetKey,
    kind: target.kind,
    title: target.title,
    date: target.date,
    time: target.time,
    slotNo: target.slotNo,
    offset: 'custom',
    eventStartMs: Math.max(target.eventStartMs, fireAtMs),
    fireAtMs,
    fired: false,
    cloudSynced: false,
    createdAtMs: Date.now(),
  };
  list.push(rec);
  saveReminders(list);
  syncCardReminderIcons();
  lastToggledOffset = 'custom';
  renderReminderPickerOptions(false);
  bridge?.triggerHaptic('success');

  const fireLabel = new Date(fireAtMs).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  bridge?.showToast(
    isEn ? `Custom reminder set (${fireLabel})` : `Özel hatırlatıcı kuruldu (${fireLabel})`,
  );

  const pushTitle =
    target.kind === 'exam'
      ? `Sınav Hatırlatıcısı: ${target.title}`
      : `Ders Hatırlatıcısı: ${target.title}`;
  const pushBody = `Özel saat (${fireLabel}) • ${target.date}${target.time ? ` (${target.time})` : ''}`;
  const synced = await syncPersonalReminderPush({
    id: remId,
    title: pushTitle,
    body: pushBody,
    fireAtMs,
    url: target.kind === 'exam' ? './?shortcut=info' : './?shortcut=daily',
  });
  if (synced) {
    const updated = loadReminders();
    const found = updated.find((r) => r.id === remId);
    if (found) {
      found.cloudSynced = true;
      saveReminders(updated);
    }
  }
}

async function createStandaloneCustomReminder(title: string, fireAtMs: number): Promise<void> {
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const targetKey = `custom:${uid}`;
  const remId = `${targetKey}::custom`;
  const list = loadReminders();

  const rec: PersonalReminderRecord = {
    id: remId,
    targetKey,
    kind: 'custom',
    title,
    date: formatDateDMY(fireAtMs),
    time: formatTimeHM(fireAtMs),
    offset: 'custom',
    eventStartMs: fireAtMs,
    fireAtMs,
    fired: false,
    cloudSynced: false,
    createdAtMs: Date.now(),
  };
  list.push(rec);
  saveReminders(list);
  bridge?.triggerHaptic('success');

  const fireLabel = new Date(fireAtMs).toLocaleString(isEn ? 'en-US' : 'tr-TR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  bridge?.showToast(
    isEn ? `Reminder set for ${fireLabel}` : `Hatırlatıcı kuruldu (${fireLabel})`,
  );

  const synced = await syncPersonalReminderPush({
    id: remId,
    title: `Hatırlatıcı: ${title}`,
    body: `${rec.date} • ${rec.time}`,
    fireAtMs,
    url: './?shortcut=daily',
  });
  if (synced) {
    const updated = loadReminders();
    const found = updated.find((r) => r.id === remId);
    if (found) {
      found.cloudSynced = true;
      saveReminders(updated);
      const modal = document.getElementById('notificationInboxModal');
      if (modal && !modal.classList.contains('hidden') && activeInboxTab === 'reminders') {
        renderInboxModalBody(null);
      }
    }
  }
}

function openLessonReminderPicker(slot: BridgeScheduleSlot, _originEl?: HTMLElement | null): void {
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const startTime = String(slot.time || '').split('-')[0]?.trim() || '09:00';
  const startMs = parseDMYStartMs(slot.date, startTime);
  if (!startMs || startMs <= Date.now()) {
    bridge?.showToast(isEn ? 'This lesson has already started or passed' : 'Bu dersin saati geçmiş');
    return;
  }
  pickerTarget = {
    kind: 'lesson',
    targetKey: `lesson:${slot.date}_${slot.slotNo}`,
    title: slot.title || (isEn ? 'Lesson' : 'Ders'),
    date: slot.date,
    time: slot.time || startTime,
    slotNo: slot.slotNo,
    eventStartMs: startMs,
  };
  const modal = ensureReminderPickerDom();
  const card = document.getElementById('personalReminderPickerCard')!;
  renderReminderPickerOptions(true);
  openGlassSheetModal(
    modal,
    card,
    null,
    () => {
      if (pickerCloseTimer !== null) {
        window.clearTimeout(pickerCloseTimer);
        pickerCloseTimer = null;
      }
    },
    false,
  );
}

function openExamReminderPicker(
  exam: {
    key: string;
    title: string;
    date: string;
    time?: string;
    targetMs?: number | null;
  },
  _originEl?: HTMLElement | null,
): void {
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';
  const startMs = exam.targetMs || parseDMYStartMs(exam.date, exam.time || '09:00');
  if (!startMs || startMs <= Date.now()) {
    bridge?.showToast(isEn ? 'This exam has already passed' : 'Bu sınavın zamanı geçmiş');
    return;
  }
  pickerTarget = {
    kind: 'exam',
    targetKey: exam.key,
    title: exam.title,
    date: exam.date,
    time: exam.time || '09:00',
    eventStartMs: startMs,
  };
  const modal = ensureReminderPickerDom();
  const card = document.getElementById('personalReminderPickerCard')!;
  renderReminderPickerOptions(true);
  openGlassSheetModal(
    modal,
    card,
    null,
    () => {
      if (pickerCloseTimer !== null) {
        window.clearTimeout(pickerCloseTimer);
        pickerCloseTimer = null;
      }
    },
    false,
  );
}

function closeReminderPicker(): void {
  const modal = document.getElementById('personalReminderPickerModal');
  const card = document.getElementById('personalReminderPickerCard');
  closeGlassSheetModal(
    modal,
    card,
    (id) => {
      pickerCloseTimer = id;
    },
    () => {
      if (pickerCloseTimer !== null) {
        window.clearTimeout(pickerCloseTimer);
        pickerCloseTimer = null;
      }
    },
    () => {
      pickerTarget = null;
    },
  );
}

// ==================== LOCAL REMINDER DISPATCH ENGINE ====================
function checkAndFireDueLocalReminders(): void {
  const now = Date.now();
  const list = loadReminders();
  let changed = false;
  const bridge = getBridge();
  const isEn = bridge?.getState().lang === 'en';

  for (const rem of list) {
    if (rem.fired) continue;
    if (rem.fireAtMs <= now && rem.eventStartMs + 5 * 60 * 1000 >= now) {
      rem.fired = true;
      changed = true;
      const heading =
        rem.kind === 'exam'
          ? isEn
            ? `Exam Reminder: ${rem.title}`
            : `Sınav Hatırlatıcısı: ${rem.title}`
          : rem.kind === 'custom'
            ? isEn
              ? `Reminder: ${rem.title}`
              : `Hatırlatıcı: ${rem.title}`
            : isEn
              ? `Lesson Reminder: ${rem.title}`
              : `Ders Hatırlatıcısı: ${rem.title}`;
      const bodyTxt =
        rem.kind === 'custom'
          ? `${rem.date}${rem.time ? ` • ${rem.time}` : ''}`
          : `${getOffsetLabel(rem.offset, isEn)} • ${rem.date}${rem.time ? ` (${rem.time})` : ''}`;

      bridge?.triggerHaptic('success');
      bridge?.showToast(`${heading} — ${bodyTxt}`);

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && 'serviceWorker' in navigator) {
        void navigator.serviceWorker.ready
          .then((reg) => {
            const origin = window.location.origin;
            return reg.showNotification(heading, {
              body: bodyTxt,
              icon: `${origin}/pwa-192x192.png`,
              badge: `${origin}/push-badge-96.png`,
              tag: `inonu-local-rem-${rem.id}`,
              data: { url: rem.kind === 'exam' ? './?shortcut=info' : './?shortcut=daily' },
            });
          })
          .catch(() => {});
      }
    } else if (rem.eventStartMs + 5 * 60 * 1000 < now) {
      rem.fired = true;
      changed = true;
    }
  }

  if (changed) {
    saveReminders(list);
    syncCardReminderIcons();
  }
}

// ==================== PWA APP ICON LONG-PRESS SHORTCUT ROUTER ====================
function handlePwaShortcutOnBoot(): void {
  try {
    const url = new URL(window.location.href);
    const shortcut = (url.searchParams.get('shortcut') || '').trim().toLowerCase();
    if (!shortcut) return;

    url.searchParams.delete('shortcut');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);

    const bridge = getBridge();
    if (!bridge || bridge.isSiteLocked()) return;

    const applyShortcut = () => {
      if (shortcut === 'daily') {
        bridge.jumpToToday();
        bridge.switchTab('daily');
      } else if (shortcut === 'food') {
        bridge.switchTab('food');
      } else if (shortcut === 'info') {
        bridge.switchTab('info');
      } else if (shortcut === 'pdfs') {
        if (window.__INONU_PDF_ARCHIVE__?.open) {
          window.__INONU_PDF_ARCHIVE__.open();
        } else {
          document.getElementById('btnOpenAllPdfsFromSettings')?.click();
        }
      }
    };

    window.setTimeout(applyShortcut, 140);
  } catch {}
}

export function initNotificationInboxAndReminders(): void {
  if (initialized) return;
  initialized = true;

  inboxItems = loadCachedInbox();
  updateHeaderBellBadge();

  const bellBtn = document.getElementById('btnOpenNotificationInbox');
  bellBtn?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    openInboxModal('inbox', bellBtn);
  });

  window.__INONU_INBOX__ = {
    open: (tab?: 'inbox' | 'reminders') => openInboxModal(tab || 'inbox'),
    close: closeInboxModal,
    refresh: () => void refreshInboxFromServer(true),
  };

  window.__INONU_REMINDERS__ = {
    hasReminderForKey,
    openLessonReminderPicker,
    openExamReminderPicker,
    closePicker: closeReminderPicker,
    syncIcons: syncCardReminderIcons,
  };

  window.setTimeout(() => {
    void refreshInboxFromServer(false);
    syncCardReminderIcons();
    checkAndFireDueLocalReminders();
  }, 1500);

  window.addEventListener('inonu-live-store-updated', () => {
    updateHeaderBellBadge();
  });

  window.addEventListener('resize', () => {
    const modal = document.getElementById('notificationInboxModal');
    if (modal && !modal.classList.contains('hidden')) {
      positionInboxSegIndicator(false);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkAndFireDueLocalReminders();
      void refreshInboxFromServer(false);
    }
  });

  window.setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    checkAndFireDueLocalReminders();
  }, 30_000);

  handlePwaShortcutOnBoot();
}
