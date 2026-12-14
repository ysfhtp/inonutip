import { cfStoreRequest } from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';

export interface PushCategoryPrefs {
  announcements: boolean;
  cancellations: boolean;
  overrides: boolean;
  polls: boolean;
  custom: boolean;
}

export interface PushSubscriberItem {
  id: string;
  studentHash: string;
  studentName: string;
  studentLast4: string;
  prog: string;
  mbu: string;
  lab: string;
  deviceLabel: string;
  isStandalone: boolean;
  deviceId: string;
  prefs: Partial<PushCategoryPrefs>;
  createdAtMs?: number;
  updatedAtMs: number;
}

export interface PushBroadcastHistoryItem {
  id: string;
  title: string;
  body: string;
  category: string;
  targetProg: string;
  targetMbu: string;
  targetLab: string;
  targetLabel?: string;
  targeted: number;
  delivered: number;
  failed: number;
  pruned: number;
  sentAtMs: number;
}

export interface ScheduledPushItem {
  id: string;
  title: string;
  body: string;
  category: string;
  targetProg: string;
  targetMbu: string;
  targetLab: string;
  targetSubIds?: string[];
  targetLabel?: string;
  urgency?: string;
  url?: string;
  scheduledForMs: number;
  createdAtMs: number;
}

export interface NotificationInboxItem {
  id: string;
  title: string;
  body: string;
  category: string;
  targetProg: string;
  targetMbu: string;
  targetLab: string;
  url?: string;
  sentAtMs: number;
  source?: 'push' | 'announcement' | 'cancellation';
}

export interface AdminPushStats {
  vapidConfigured: boolean;
  total: number;
  trCount: number;
  enCount: number;
  unknownCount: number;
  subscribers: PushSubscriberItem[];
  history: PushBroadcastHistoryItem[];
  scheduled: ScheduledPushItem[];
  personalReminderCount?: number;
}

const PUSH_PREFS_LS_KEY = 'inonu_tip_push_prefs_v1';
const PUSH_PROMPT_BROWSER_REJECTED_KEY = 'inonu_tip_push_prompt_v2_browser_rejected';
const PUSH_PROMPT_PWA_REJECTED_KEY = 'inonu_tip_push_prompt_v2_pwa_rejected';

const DEFAULT_PREFS: PushCategoryPrefs = {
  announcements: true,
  cancellations: true,
  overrides: true,
  polls: true,
  custom: true,
};

let initialized = false;
let cachedVapidEnabled: boolean | null = null;
let cachedVapidPublicKey = '';
let isBusy = false;
let currentSubscribed = false;

function loadLocalPrefs(): PushCategoryPrefs {
  try {
    const raw = localStorage.getItem(PUSH_PREFS_LS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<PushCategoryPrefs>;
    return {
      announcements: parsed.announcements !== false,
      cancellations: parsed.cancellations !== false,
      overrides: parsed.overrides !== false,
      polls: parsed.polls !== false,
      custom: parsed.custom !== false,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function saveLocalPrefs(prefs: PushCategoryPrefs): void {
  try {
    localStorage.setItem(PUSH_PREFS_LS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function getPromptRejectKey(): string {
  return isStandaloneMode() ? PUSH_PROMPT_PWA_REJECTED_KEY : PUSH_PROMPT_BROWSER_REJECTED_KEY;
}

function isPromptPermanentlyRejected(): boolean {
  try {
    return localStorage.getItem(getPromptRejectKey()) === '1';
  } catch {
    return false;
  }
}

function markPromptPermanentlyRejected(): void {
  try {
    localStorage.setItem(getPromptRejectKey(), '1');
  } catch {
    // ignore storage errors
  }
}

function clearAppIconBadge(): void {
  try {
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    if (typeof nav.clearAppBadge === 'function') {
      nav.clearAppBadge().catch(() => {});
    }
  } catch {
    // ignore unsupported badge API
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function isIosDevice(): boolean {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isSamsungInternetBrowser(): boolean {
  return /SamsungBrowser/i.test(navigator.userAgent || '');
}

function isStandaloneMode(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone) ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
  );
}

function isPushApiSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function getReadableDeviceLabel(): string {
  const ua = navigator.userAgent || '';
  let os = 'Bilinmeyen Cihaz';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) os = 'iPad';
  else if (/Android/i.test(ua)) {
    const smMatch = ua.match(/;\s*(SM-[A-Z0-9]+|Pixel\s*\d*[a-zA-Z]*|Redmi[^;)]*|Mi\s[^;)]*|POCO[^;)]*)/i);
    os = smMatch ? `Android (${smMatch[1].trim()})` : 'Android';
  } else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Tarayıcı';
  if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/EdgA?|Edge/i.test(ua)) browser = 'Edge';
  else if (/OPR|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  else if (/CriOS|Chrome/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  const mode = isStandaloneMode() ? 'Uygulama' : browser;
  return `${os} · ${mode}`.slice(0, 80);
}

function requestNotificationPermissionCompat(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') return Promise.resolve('denied');
  try {
    const maybePromise = Notification.requestPermission((cbResult) => {
      void cbResult;
    });
    if (maybePromise && typeof (maybePromise as Promise<NotificationPermission>).then === 'function') {
      return maybePromise as Promise<NotificationPermission>;
    }
  } catch {
    // Fallback for browsers that don't accept callback argument
  }
  return new Promise<NotificationPermission>((resolve) => {
    try {
      const res = Notification.requestPermission();
      if (res && typeof res.then === 'function') {
        res.then(resolve).catch(() => resolve('denied'));
      } else {
        resolve(Notification.permission || 'default');
      }
    } catch {
      resolve('denied');
    }
  });
}

function getCurrentStudentTargetMeta(): {
  prog: '' | 'tr' | 'en';
  mbu: string;
  lab: string;
  studentHash: string;
  studentName: string;
  studentLast4: string;
  deviceLabel: string;
  isStandalone: boolean;
} {
  const bridge = getBridge();
  const st = bridge?.getState();
  const session = bridge?.getSession();
  const progRaw = String(session?.prog || st?.lang || '').toLowerCase();
  const prog: '' | 'tr' | 'en' = progRaw === 'en' ? 'en' : progRaw === 'tr' ? 'tr' : '';
  const mbu = String(st?.myMbuGroup || session?.group || '').trim().toUpperCase();
  const lab = String(st?.myLabGroup || '').trim();
  const studentHash = String(session?.hash || '').trim().toLowerCase();
  const studentName = String(session?.name || '').trim().slice(0, 80);
  const studentLast4 = String(session?.last4 || '').replace(/\D+/g, '').slice(-4);
  return {
    prog,
    mbu,
    lab,
    studentHash,
    studentName,
    studentLast4,
    deviceLabel: getReadableDeviceLabel(),
    isStandalone: isStandaloneMode(),
  };
}

async function fetchVapidConfig(force = false): Promise<{ enabled: boolean; publicKey: string }> {
  if (!force && cachedVapidEnabled !== null && cachedVapidPublicKey) {
    return { enabled: cachedVapidEnabled, publicKey: cachedVapidPublicKey };
  }
  const res = await cfStoreRequest<{ ok?: boolean; enabled?: boolean; publicKey?: string }>('push/public-key', {
    method: 'GET',
    silentNotFound: true,
  });
  if (res.ok && res.data) {
    cachedVapidEnabled = Boolean(res.data.enabled && res.data.publicKey);
    cachedVapidPublicKey = String(res.data.publicKey || '').trim();
    return { enabled: cachedVapidEnabled, publicKey: cachedVapidPublicKey };
  }
  cachedVapidEnabled = false;
  cachedVapidPublicKey = '';
  return { enabled: false, publicKey: '' };
}

async function getActiveRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    let existing = await navigator.serviceWorker.getRegistration();
    if (existing && existing.active) return existing;

    // On Samsung Internet PWA / freshly updated PWAs, explicitly ensure sw.js is registered in production
    if (!existing && !import.meta.env.DEV) {
      try {
        existing = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      } catch {
        // ignore if SW registration path differs
      }
    }

    const ready = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration | null>((resolve) =>
        window.setTimeout(() => resolve(existing || null), 4000),
      ),
    ]);
    return ready || existing || null;
  } catch {
    return null;
  }
}

async function syncSubscriptionWithServer(sub: PushSubscription, prefs: PushCategoryPrefs): Promise<boolean> {
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false;
  const meta = getCurrentStudentTargetMeta();
  const res = await cfStoreRequest('push/subscribe', {
    method: 'POST',
    body: {
      subscription: {
        endpoint: json.endpoint,
        keys: {
          p256dh: json.keys.p256dh,
          auth: json.keys.auth,
        },
      },
      prog: meta.prog,
      mbu: meta.mbu,
      lab: meta.lab,
      studentHash: meta.studentHash,
      studentName: meta.studentName,
      studentLast4: meta.studentLast4,
      deviceLabel: meta.deviceLabel,
      isStandalone: meta.isStandalone,
      prefs,
    },
  });
  return res.ok;
}

export async function fetchAdminPushStats(): Promise<AdminPushStats | null> {
  const res = await cfStoreRequest<AdminPushStats & { ok?: boolean }>('push/stats', {
    method: 'GET',
    admin: true,
    silentNotFound: true,
  });
  if (!res.ok || !res.data) return null;
  return {
    vapidConfigured: Boolean(res.data.vapidConfigured),
    total: Number(res.data.total) || 0,
    trCount: Number(res.data.trCount) || 0,
    enCount: Number(res.data.enCount) || 0,
    unknownCount: Number(res.data.unknownCount) || 0,
    subscribers: Array.isArray(res.data.subscribers) ? res.data.subscribers : [],
    history: Array.isArray(res.data.history) ? res.data.history : [],
    scheduled: Array.isArray(res.data.scheduled) ? res.data.scheduled : [],
    personalReminderCount: Number(res.data.personalReminderCount) || 0,
  };
}

export async function deleteAdminPushHistory(idOrAll: string): Promise<boolean> {
  const res = await cfStoreRequest('push/delete-history', {
    method: 'POST',
    admin: true,
    body: idOrAll === 'all' ? { clearAll: true } : { id: idOrAll },
  });
  return res.ok;
}

export async function deleteAdminPushSubscriber(subId: string): Promise<boolean> {
  const res = await cfStoreRequest('push/delete-subscriber', {
    method: 'POST',
    admin: true,
    body: { id: subId },
  });
  return res.ok;
}

export async function sendAdminPushBroadcast(input: {
  title: string;
  body: string;
  targetProg: '' | 'tr' | 'en';
  targetMbu: string;
  targetLab: string;
  targetSubIds?: string[];
  targetLabel?: string;
  category: 'announcements' | 'cancellations' | 'overrides' | 'polls' | 'custom';
  urgency?: 'normal' | 'high';
}): Promise<{ ok: boolean; error?: string; targeted?: number; delivered?: number; failed?: number; pruned?: number }> {
  const res = await cfStoreRequest<{
    ok?: boolean;
    error?: string;
    targeted?: number;
    delivered?: number;
    failed?: number;
    pruned?: number;
  }>('push/send', {
    method: 'POST',
    admin: true,
    body: input,
  });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.data?.error || (res.status === 503 ? 'VAPID_NOT_CONFIGURED' : 'SEND_FAILED') };
  }
  return {
    ok: true,
    targeted: Number(res.data.targeted) || 0,
    delivered: Number(res.data.delivered) || 0,
    failed: Number(res.data.failed) || 0,
    pruned: Number(res.data.pruned) || 0,
  };
}

export async function scheduleAdminPushBroadcast(input: {
  title: string;
  body: string;
  scheduledForMs: number;
  targetProg: '' | 'tr' | 'en';
  targetMbu: string;
  targetLab: string;
  targetSubIds?: string[];
  targetLabel?: string;
  category: 'announcements' | 'cancellations' | 'overrides' | 'polls' | 'custom';
  urgency?: 'normal' | 'high';
}): Promise<{ ok: boolean; error?: string; item?: ScheduledPushItem }> {
  const res = await cfStoreRequest<{
    ok?: boolean;
    error?: string;
    item?: ScheduledPushItem;
  }>('push/schedule', {
    method: 'POST',
    admin: true,
    body: input,
  });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.data?.error || 'SCHEDULE_FAILED' };
  }
  return { ok: true, item: res.data.item };
}

export async function cancelAdminScheduledPush(id: string): Promise<boolean> {
  const res = await cfStoreRequest('push/cancel-scheduled', {
    method: 'POST',
    admin: true,
    body: { id },
  });
  return res.ok;
}

export async function fetchNotificationInbox(params?: {
  prog?: '' | 'tr' | 'en';
  mbu?: string;
  lab?: string;
}): Promise<NotificationInboxItem[] | null> {
  const qs = new URLSearchParams();
  if (params?.prog) qs.set('prog', params.prog);
  if (params?.mbu) qs.set('mbu', params.mbu);
  if (params?.lab) qs.set('lab', params.lab);
  const path = qs.toString() ? `push/inbox?${qs.toString()}` : 'push/inbox';
  const res = await cfStoreRequest<{ ok?: boolean; items?: NotificationInboxItem[] }>(path, {
    method: 'GET',
    silentNotFound: true,
  });
  if (!res.ok || !res.data || !Array.isArray(res.data.items)) return null;
  return res.data.items.map((item) => ({ ...item, source: 'push' as const }));
}

export async function syncPersonalReminderPush(input: {
  id: string;
  title: string;
  body: string;
  fireAtMs: number;
  url?: string;
}): Promise<boolean> {
  try {
    const reg = await getActiveRegistration();
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (!sub?.endpoint) return false;
    const res = await cfStoreRequest('push/personal-reminder', {
      method: 'POST',
      silentNotFound: true,
      body: {
        endpoint: sub.endpoint,
        id: input.id,
        title: input.title,
        body: input.body,
        fireAtMs: input.fireAtMs,
        url: input.url || './',
      },
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deletePersonalReminderPush(id: string): Promise<boolean> {
  try {
    const reg = await getActiveRegistration();
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (!sub?.endpoint) return false;
    const res = await cfStoreRequest('push/delete-personal-reminder', {
      method: 'POST',
      silentNotFound: true,
      body: { endpoint: sub.endpoint, id },
    });
    return res.ok;
  } catch {
    return false;
  }
}

function isAnyBlockingOverlayOpen(): boolean {
  if (document.documentElement.classList.contains('site-locked-locked')) return true;
  const ids = ['authGate', 'settingsMenuModal', 'adminModal', 'installModal', 'groupModal', 'paletteModal', 'kvkkModal'];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) return true;
  }
  return false;
}

export function initPushNotifications(): void {
  if (initialized) return;
  initialized = true;

  clearAppIconBadge();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      clearAppIconBadge();
    }
  });

  const settingsBody = document.getElementById('settingsMenuBody');
  if (!settingsBody) return;

  if (!document.getElementById('settingsWebPushSection')) {
    const section = document.createElement('div');
    section.id = 'settingsWebPushSection';
    section.className = 'pt-2 border-t border-slate-200/60 dark:border-slate-800/80 space-y-2.5';
    section.innerHTML = `
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-2xl ios-pill-control flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
            </svg>
          </span>
          <div class="min-w-0">
            <p id="lblSettingsWebPush" class="text-xs font-bold text-slate-900 dark:text-white">Anlık Bildirimler</p>
            <p id="descSettingsWebPush" class="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug">Duyuru, iptal ve değişiklik bildirimleri</p>
          </div>
        </div>
        <button id="btnToggleWebPush" type="button" role="switch" aria-checked="false" aria-labelledby="lblSettingsWebPush" class="ios-toggle-switch shrink-0">
          <span class="ios-toggle-knob"></span>
        </button>
      </div>
      <div id="settingsWebPushHint" class="hidden text-[10.5px] leading-snug text-amber-700 dark:text-amber-300 ios-pill-control rounded-xl px-2.5 py-2"></div>
      <div id="settingsWebPushCats" class="hidden grid grid-cols-2 gap-1.5 pt-0.5">
        <label class="ios-press ios-pill-control rounded-2xl px-3 py-2 flex items-center gap-2.5 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200 select-none">
          <input type="checkbox" data-push-cat="announcements" checked />
          <span class="truncate" data-push-cat-lbl="announcements">Duyurular</span>
        </label>
        <label class="ios-press ios-pill-control rounded-2xl px-3 py-2 flex items-center gap-2.5 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200 select-none">
          <input type="checkbox" data-push-cat="cancellations" checked />
          <span class="truncate" data-push-cat-lbl="cancellations">Ders İptalleri</span>
        </label>
        <label class="ios-press ios-pill-control rounded-2xl px-3 py-2 flex items-center gap-2.5 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200 select-none">
          <input type="checkbox" data-push-cat="overrides" checked />
          <span class="truncate" data-push-cat-lbl="overrides">Saat / Amfi</span>
        </label>
        <label class="ios-press ios-pill-control rounded-2xl px-3 py-2 flex items-center gap-2.5 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200 select-none">
          <input type="checkbox" data-push-cat="polls" checked />
          <span class="truncate" data-push-cat-lbl="polls">Canlı Anketler</span>
        </label>
      </div>
    `;
    const hapticsBtn = document.getElementById('btnToggleHaptics');
    const hapticsRow = hapticsBtn?.closest('div.border-t');
    if (hapticsRow && hapticsRow.parentElement === settingsBody) {
      hapticsRow.insertAdjacentElement('afterend', section);
    } else {
      settingsBody.appendChild(section);
    }
  }

  const toggleBtn = document.getElementById('btnToggleWebPush') as HTMLButtonElement | null;
  const hintEl = document.getElementById('settingsWebPushHint') as HTMLElement | null;
  const catsEl = document.getElementById('settingsWebPushCats') as HTMLElement | null;
  const titleEl = document.getElementById('lblSettingsWebPush') as HTMLElement | null;
  const descEl = document.getElementById('descSettingsWebPush') as HTMLElement | null;

  const isEn = () => getBridge()?.getState()?.lang === 'en';

  const setHint = (msg: string) => {
    if (!hintEl) return;
    if (!msg) {
      hintEl.classList.add('hidden');
      hintEl.textContent = '';
    } else {
      hintEl.textContent = msg;
      hintEl.classList.remove('hidden');
    }
  };

  const removePromptPopup = () => {
    const existing = document.getElementById('webPushPromptModal');
    if (existing) {
      existing.classList.add('opacity-0');
      const card = existing.querySelector<HTMLElement>('#webPushPromptCard');
      card?.classList.add('scale-95', 'translate-y-2');
      window.setTimeout(() => existing.remove(), 200);
    }
  };

  const applyLocaleLabels = () => {
    const en = isEn();
    if (titleEl) titleEl.textContent = en ? 'Push Notifications' : 'Anlık Bildirimler';
    if (descEl) descEl.textContent = en ? 'Alerts for announcements & changes' : 'Duyuru, iptal ve değişiklik bildirimleri';
    const labels: Record<string, string> = en
      ? { announcements: 'Announcements', cancellations: 'Cancellations', overrides: 'Time / Room', polls: 'Live Polls' }
      : { announcements: 'Duyurular', cancellations: 'Ders İptalleri', overrides: 'Saat / Amfi', polls: 'Canlı Anketler' };
    catsEl?.querySelectorAll<HTMLElement>('[data-push-cat-lbl]').forEach((el) => {
      const k = el.getAttribute('data-push-cat-lbl') || '';
      if (labels[k]) el.textContent = labels[k];
    });
  };

  const renderState = async () => {
    applyLocaleLabels();
    const prefs = loadLocalPrefs();
    catsEl?.querySelectorAll<HTMLInputElement>('input[data-push-cat]').forEach((cb) => {
      const k = cb.getAttribute('data-push-cat') as keyof PushCategoryPrefs;
      cb.checked = prefs[k] !== false;
    });

    const iosNeedPwa = isIosDevice() && !isStandaloneMode();
    if (iosNeedPwa) {
      currentSubscribed = false;
      toggleBtn?.setAttribute('aria-checked', 'false');
      catsEl?.classList.add('hidden');
      setHint(
        isEn()
          ? 'On iPhone/iPad, tap Share → Add to Home Screen and open the app to enable notifications.'
          : "iPhone'da bildirimler için Paylaş → Ana Ekrana Ekle yapıp uygulamayı ana ekrandan açın.",
      );
      return;
    }

    if (!isPushApiSupported()) {
      currentSubscribed = false;
      toggleBtn?.setAttribute('aria-checked', 'false');
      catsEl?.classList.add('hidden');
      setHint(
        isEn()
          ? 'This browser does not support push notifications.'
          : 'Bu tarayıcı anlık bildirimleri desteklemiyor.',
      );
      return;
    }

    if (Notification.permission === 'denied') {
      currentSubscribed = false;
      toggleBtn?.setAttribute('aria-checked', 'false');
      catsEl?.classList.add('hidden');
      setHint(
        isEn()
          ? 'Notification permission is blocked in browser settings.'
          : isSamsungInternetBrowser()
            ? 'Samsung Internet ayarlarında (Site ve İndirmeler → Bildirimler) bu siteye izin verin.'
            : 'Bildirim izni tarayıcı ayarlarında engellenmiş. Site ayarlarından izin verin.',
      );
      return;
    }

    const reg = await getActiveRegistration();
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    currentSubscribed = Boolean(sub);
    toggleBtn?.setAttribute('aria-checked', currentSubscribed ? 'true' : 'false');
    catsEl?.classList.toggle('hidden', !currentSubscribed);
    setHint('');
    if (currentSubscribed) {
      removePromptPopup();
    }
  };

  const subscribeWithFreshVapid = async (reg: ServiceWorkerRegistration, publicKey: string): Promise<PushSubscription> => {
    const appServerKey = urlBase64ToUint8Array(publicKey);
    const existing = await reg.pushManager.getSubscription().catch(() => null);
    if (existing) {
      return existing;
    }
    try {
      return await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      });
    } catch (err) {
      // If a stale subscription with an old applicationServerKey blocks subscribe, clean and retry once
      const stale = await reg.pushManager.getSubscription().catch(() => null);
      if (stale) {
        await stale.unsubscribe().catch(() => {});
        return reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey,
        });
      }
      throw err;
    }
  };

  /**
   * CRITICAL FOR iOS SAFARI PWA & SAMSUNG INTERNET:
   * Notification.requestPermission() MUST be invoked directly inside the user click handler
   * BEFORE any awaited network call so mobile browsers never drop transient user activation.
   */
  const enableNotificationsFromGesture = async (): Promise<boolean> => {
    if (isBusy) return false;
    const bridge = getBridge();
    const en = isEn();

    if (isIosDevice() && !isStandaloneMode()) {
      bridge?.showToast(
        en
          ? 'Add this app to your Home Screen first to enable iOS notifications.'
          : "iPhone'da önce Paylaş → Ana Ekrana Ekle ile uygulamayı yükleyin.",
      );
      return false;
    }
    if (!isPushApiSupported()) {
      bridge?.showToast(
        en
          ? 'Push notifications are not supported in this browser.'
          : isSamsungInternetBrowser()
            ? 'Samsung Internet bu görünümde bildirimi kısıtlıyor. Chrome ile kurmanız önerilir.'
            : 'Bu tarayıcıda anlık bildirim desteklenmiyor.',
      );
      return false;
    }

    isBusy = true;
    if (toggleBtn) toggleBtn.disabled = true;
    try {
      // 1. Trigger native OS permission prompt IMMEDIATELY while user gesture is active
      let perm: NotificationPermission = Notification.permission;
      if (perm === 'default') {
        perm = await requestNotificationPermissionCompat();
      }
      if (perm !== 'granted') {
        markPromptPermanentlyRejected();
        removePromptPopup();
        await renderState();
        bridge?.showToast(
          perm === 'denied'
            ? en
              ? 'Notification permission is blocked in browser settings.'
              : isSamsungInternetBrowser()
                ? 'Samsung Internet bildirim iznini engellemiş. Site ayarlarından açabilirsiniz.'
                : 'Bildirim izni tarayıcıda engellenmiş. Ayarlardan izin verebilirsiniz.'
            : en
              ? 'Notification permission was not granted.'
              : 'Bildirim izni verilmedi.',
        );
        return false;
      }

      // 2. Now safely await Service Worker registration & VAPID public key
      const [reg, vapid] = await Promise.all([
        getActiveRegistration(),
        fetchVapidConfig(!cachedVapidPublicKey),
      ]);

      if (!reg || !reg.pushManager) {
        setHint(
          en
            ? 'Service worker is not active yet. Reload the app once and try again.'
            : isSamsungInternetBrowser()
              ? 'Samsung Internet uygulama servisi henüz hazır değil. Sayfayı yenileyip tekrar deneyin veya Chrome kullanın.'
              : 'Uygulama servisi henüz aktif değil. Sayfayı bir kez yenileyip tekrar deneyin.',
        );
        bridge?.showToast(
          en ? 'Reload once and try enabling notifications again.' : 'Sayfayı yenileyip tekrar deneyin.',
        );
        return false;
      }

      if (!vapid.enabled || !vapid.publicKey) {
        setHint(
          en
            ? 'Notification server is not ready yet. Please try again shortly.'
            : 'Bildirim sunucusu henüz hazır değil. Güncel Worker kodu yüklendiğinde otomatik aktif olur.',
        );
        bridge?.showToast(en ? 'Notification server is not ready yet.' : 'Bildirim sunucusu henüz aktif değil.');
        return false;
      }

      const sub = await subscribeWithFreshVapid(reg, vapid.publicKey);
      const saved = await syncSubscriptionWithServer(sub, loadLocalPrefs());
      if (!saved) {
        bridge?.showToast(en ? 'Could not register device for notifications.' : 'Bildirim aboneliği sunucuya kaydedilemedi.');
        return false;
      }

      currentSubscribed = true;
      toggleBtn?.setAttribute('aria-checked', 'true');
      catsEl?.classList.remove('hidden');
      setHint('');
      removePromptPopup();
      bridge?.showToast(en ? 'Push notifications enabled!' : 'Anlık bildirimler açıldı!');
      return true;
    } catch (err) {
      console.warn('Web Push enable error:', err);
      const msg = isSamsungInternetBrowser()
        ? en
          ? 'Samsung Internet blocked push registration. Try enabling notifications in site settings.'
          : 'Samsung Internet bildirim kaydını engelledi. Tarayıcı site ayarlarından bildirimlere izin verip tekrar deneyin.'
        : en
          ? 'Could not enable notifications.'
          : 'Bildirimler açılamadı.';
      setHint(msg);
      bridge?.showToast(msg);
      return false;
    } finally {
      isBusy = false;
      if (toggleBtn) toggleBtn.disabled = false;
    }
  };

  const disableNotifications = async (): Promise<void> => {
    if (isBusy) return;
    const bridge = getBridge();
    const en = isEn();
    isBusy = true;
    if (toggleBtn) toggleBtn.disabled = true;
    try {
      const reg = await getActiveRegistration();
      const existing = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
      if (existing) {
        const endpoint = existing.endpoint;
        await existing.unsubscribe().catch(() => {});
        await cfStoreRequest('push/unsubscribe', { method: 'POST', body: { endpoint }, silentNotFound: true });
      }
      currentSubscribed = false;
      toggleBtn?.setAttribute('aria-checked', 'false');
      catsEl?.classList.add('hidden');
      setHint('');
      bridge?.showToast(en ? 'Notifications turned off.' : 'Bildirimler kapatıldı.');
    } catch (err) {
      console.warn('Web Push disable error:', err);
    } finally {
      isBusy = false;
      if (toggleBtn) toggleBtn.disabled = false;
    }
  };

  const syncExistingSubscriptionMeta = async () => {
    if (!isPushApiSupported()) return;
    const reg = await getActiveRegistration();
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (!sub) return;
    await syncSubscriptionWithServer(sub, loadLocalPrefs());
  };

  const maybeShowInAppPromptPopup = async () => {
    if (document.getElementById('webPushPromptModal')) return;
    if (isPromptPermanentlyRejected()) return;
    if (isAnyBlockingOverlayOpen()) return;

    const vapid = await fetchVapidConfig();
    if (!vapid.enabled || !vapid.publicKey) return;

    const iosBrowser = isIosDevice() && !isStandaloneMode();
    if (!iosBrowser) {
      if (!isPushApiSupported()) return;
      if (Notification.permission === 'denied') return;
      const reg = await getActiveRegistration();
      const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
      if (sub) return;
    }

    if (isAnyBlockingOverlayOpen() || document.getElementById('webPushPromptModal')) return;

    const en = isEn();
    const overlay = document.createElement('div');
    overlay.id = 'webPushPromptModal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.className =
      'fixed inset-0 z-[65] bg-black/35 backdrop-blur-sm ios-safe-modal flex items-end sm:items-center justify-center p-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom,0px))] sm:p-4 opacity-0 transition-opacity duration-200';

    const titleText = iosBrowser
      ? en
        ? 'Enable Instant Alerts on iPhone'
        : "iPhone'da Anlık Bildirimleri Aç"
      : en
        ? "Don't Miss Schedule Updates"
        : 'Bildirimleri Kaçırma';
    const bodyText = iosBrowser
      ? en
        ? 'To receive instant class cancellation and announcement alerts on iPhone, tap Share → Add to Home Screen and open the app from there.'
        : 'Ders iptali, saat/amfi değişikliği ve duyuruların telefonuna anında gelmesi için Paylaş → Ana Ekrana Ekle ile uygulamayı ana ekrana ekleyip oradan aç.'
      : en
        ? 'Allow notifications so class cancellations, room/time changes, and announcements reach your device instantly. You can change this anytime in Settings.'
        : 'Ders iptali, saat/amfi değişikliği ve önemli duyuruları kaçırmamak için bildirimlere izin ver. İstediğin zaman Ayarlar menüsünden değiştirebilirsin.';
    const allowLabel = iosBrowser
      ? en
        ? 'How to Install'
        : 'Nasıl Kurulur?'
      : en
        ? 'Allow Notifications'
        : 'Bildirimlere İzin Ver';
    const rejectLabel = en ? 'No Thanks' : 'İstemiyorum';

    overlay.innerHTML = `
      <div id="webPushPromptCard" class="ios-glass rounded-3xl max-w-sm w-full p-4 sm:p-5 space-y-3.5 shadow-2xl transform scale-95 translate-y-2 transition-transform transition-opacity duration-200">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-10 h-10 rounded-2xl vibrant-icon-badge vibrant-tone-blue shrink-0 flex items-center justify-center">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
              </svg>
            </span>
            <h3 class="text-sm sm:text-[15px] font-bold text-slate-900 dark:text-white leading-snug">${titleText}</h3>
          </div>
          <button id="btnWebPushPromptClose" type="button" class="ios-press w-7 h-7 rounded-full ios-pill-control flex items-center justify-center text-slate-500 dark:text-slate-300 shrink-0" aria-label="${rejectLabel}">✕</button>
        </div>
        <p class="text-xs sm:text-[12.5px] text-slate-600 dark:text-slate-300 leading-relaxed">${bodyText}</p>
        <div class="flex flex-col gap-2 pt-0.5">
          <button id="btnWebPushPromptAllow" type="button" class="ios-press vibrant-cta-btn w-full min-h-[42px] px-4 py-2.5 rounded-2xl text-xs sm:text-sm font-semibold transition">${allowLabel}</button>
          <button id="btnWebPushPromptReject" type="button" class="ios-press ios-pill-control w-full min-h-[38px] px-4 py-2 rounded-2xl text-xs font-semibold text-slate-600 dark:text-slate-300 transition">${rejectLabel}</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    getBridge()?.syncModalScrollLock();
    window.requestAnimationFrame(() => {
      overlay.classList.remove('opacity-0');
      const card = overlay.querySelector<HTMLElement>('#webPushPromptCard');
      card?.classList.remove('scale-95', 'translate-y-2');
    });

    const rejectForever = () => {
      markPromptPermanentlyRejected();
      removePromptPopup();
      window.setTimeout(() => getBridge()?.syncModalScrollLock(), 220);
    };

    overlay.querySelector('#btnWebPushPromptClose')?.addEventListener('click', rejectForever);
    overlay.querySelector('#btnWebPushPromptReject')?.addEventListener('click', rejectForever);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) rejectForever();
    });

    overlay.querySelector('#btnWebPushPromptAllow')?.addEventListener('click', () => {
      if (iosBrowser) {
        rejectForever();
        const installBtn = document.getElementById('btnOpenInstallModal') as HTMLButtonElement | null;
        if (installBtn) {
          installBtn.click();
        } else {
          document.getElementById('installModal')?.classList.remove('hidden');
        }
        return;
      }
      const allowBtn = overlay.querySelector('#btnWebPushPromptAllow') as HTMLButtonElement | null;
      if (allowBtn) {
        allowBtn.disabled = true;
        allowBtn.textContent = en ? 'Enabling...' : 'Açılıyor...';
      }
      void enableNotificationsFromGesture().then((ok) => {
        if (!ok && allowBtn) {
          allowBtn.disabled = false;
          allowBtn.textContent = allowLabel;
        }
      });
    });
  };

  toggleBtn?.addEventListener('click', () => {
    if (currentSubscribed) {
      void disableNotifications();
    } else {
      void enableNotificationsFromGesture();
    }
  });

  catsEl?.addEventListener('change', async (ev) => {
    const input = ev.target as HTMLInputElement | null;
    const key = input?.getAttribute('data-push-cat') as keyof PushCategoryPrefs | null;
    if (!input || !key) return;
    const prefs = loadLocalPrefs();
    prefs[key] = Boolean(input.checked);
    saveLocalPrefs(prefs);
    await syncExistingSubscriptionMeta();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'INONU_PUSH_SUBSCRIPTION_CHANGED') {
        void syncExistingSubscriptionMeta();
      }
    });
  }

  window.addEventListener('inonu-ui-sync', () => {
    void renderState();
  });

  // Pre-warm VAPID key & sync existing subscription shortly after boot
  window.setTimeout(() => {
    void fetchVapidConfig();
    void renderState();
    void syncExistingSubscriptionMeta();
  }, 1000);

  // Show in-app popup once app settles (and retry once later if user was on auth gate/modal)
  window.setTimeout(() => {
    void maybeShowInAppPromptPopup();
  }, 2200);

  window.addEventListener('inonu-auth-changed', () => {
    window.setTimeout(() => {
      void syncExistingSubscriptionMeta();
      void maybeShowInAppPromptPopup();
    }, 1000);
  });
}
