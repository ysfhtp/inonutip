import { cfStoreRequest } from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';

export interface PushCategoryPrefs {
  announcements: boolean;
  cancellations: boolean;
  overrides: boolean;
  polls: boolean;
  custom: boolean;
}

export interface PushBroadcastHistoryItem {
  id: string;
  title: string;
  body: string;
  category: string;
  targetProg: string;
  targetMbu: string;
  targetLab: string;
  targeted: number;
  delivered: number;
  failed: number;
  pruned: number;
  sentAtMs: number;
}

export interface AdminPushStats {
  vapidConfigured: boolean;
  total: number;
  trCount: number;
  enCount: number;
  unknownCount: number;
  history: PushBroadcastHistoryItem[];
}

const PUSH_PREFS_LS_KEY = 'inonu_tip_push_prefs_v1';
const PUSH_PROMPT_BROWSER_DISMISSED_KEY = 'inonu_tip_push_prompt_browser_dismissed_v1';
const PUSH_PROMPT_PWA_DISMISSED_KEY = 'inonu_tip_push_prompt_pwa_dismissed_v1';
const PROMPT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 gün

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

function getPromptDismissKey(): string {
  return isStandaloneMode() ? PUSH_PROMPT_PWA_DISMISSED_KEY : PUSH_PROMPT_BROWSER_DISMISSED_KEY;
}

function isPromptDismissedRecently(): boolean {
  try {
    const raw = localStorage.getItem(getPromptDismissKey());
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return Date.now() - ts < PROMPT_COOLDOWN_MS;
  } catch {
    return false;
  }
}

function markPromptDismissed(): void {
  try {
    localStorage.setItem(getPromptDismissKey(), String(Date.now()));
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

function getCurrentStudentTargetMeta(): {
  prog: '' | 'tr' | 'en';
  mbu: string;
  lab: string;
  studentHash: string;
} {
  const bridge = getBridge();
  const st = bridge?.getState();
  const session = bridge?.getSession();
  const progRaw = String(session?.prog || st?.lang || '').toLowerCase();
  const prog: '' | 'tr' | 'en' = progRaw === 'en' ? 'en' : progRaw === 'tr' ? 'tr' : '';
  const mbu = String(st?.myMbuGroup || session?.group || '').trim().toUpperCase();
  const lab = String(st?.myLabGroup || '').trim();
  const studentHash = String(session?.hash || '').trim().toLowerCase();
  return { prog, mbu, lab, studentHash };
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
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing && existing.active) return existing;
    const ready = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration | null>((resolve) => window.setTimeout(() => resolve(existing || null), 3000)),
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
    history: Array.isArray(res.data.history) ? res.data.history : [],
  };
}

export async function sendAdminPushBroadcast(input: {
  title: string;
  body: string;
  targetProg: '' | 'tr' | 'en';
  targetMbu: string;
  targetLab: string;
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

function isAnyBlockingOverlayOpen(): boolean {
  if (document.documentElement.classList.contains('site-locked-locked')) return true;
  const ids = ['authGate', 'settingsMenuModal', 'adminModal', 'installModal', 'groupModal', 'paletteModal'];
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
        <label class="ios-pill-control rounded-xl px-2.5 py-1.5 flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          <input type="checkbox" data-push-cat="announcements" class="accent-blue-600 rounded" checked />
          <span class="truncate" data-push-cat-lbl="announcements">Duyurular</span>
        </label>
        <label class="ios-pill-control rounded-xl px-2.5 py-1.5 flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          <input type="checkbox" data-push-cat="cancellations" class="accent-blue-600 rounded" checked />
          <span class="truncate" data-push-cat-lbl="cancellations">Ders İptalleri</span>
        </label>
        <label class="ios-pill-control rounded-xl px-2.5 py-1.5 flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          <input type="checkbox" data-push-cat="overrides" class="accent-blue-600 rounded" checked />
          <span class="truncate" data-push-cat-lbl="overrides">Saat / Amfi</span>
        </label>
        <label class="ios-pill-control rounded-xl px-2.5 py-1.5 flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          <input type="checkbox" data-push-cat="polls" class="accent-blue-600 rounded" checked />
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

  const removeFloatingPrompt = () => {
    const existing = document.getElementById('webPushPromptBanner');
    if (existing) {
      existing.classList.add('opacity-0', 'translate-y-3');
      window.setTimeout(() => existing.remove(), 220);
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
      removeFloatingPrompt();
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
   * CRITICAL FOR iOS SAFARI PWA:
   * Notification.requestPermission() MUST be invoked directly inside the user click handler
   * BEFORE any awaited network call so Safari never drops the transient user-gesture token.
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
      bridge?.showToast(en ? 'Push notifications are not supported here.' : 'Bu cihazda bildirim desteklenmiyor.');
      return false;
    }

    isBusy = true;
    if (toggleBtn) toggleBtn.disabled = true;
    try {
      // 1. Trigger native OS permission prompt IMMEDIATELY while user gesture is active
      let perm: NotificationPermission = Notification.permission;
      if (perm === 'default') {
        perm = await Notification.requestPermission();
      }
      if (perm !== 'granted') {
        await renderState();
        bridge?.showToast(en ? 'Notification permission was not granted.' : 'Bildirim izni verilmedi.');
        return false;
      }

      // 2. Now safely await Service Worker registration & VAPID public key
      const [reg, vapid] = await Promise.all([
        getActiveRegistration(),
        fetchVapidConfig(!cachedVapidPublicKey),
      ]);

      if (!reg) {
        setHint(
          en
            ? 'Service worker is not active yet. Reload the app once and try again.'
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
      removeFloatingPrompt();
      bridge?.showToast(en ? 'Push notifications enabled!' : 'Anlık bildirimler açıldı!');
      return true;
    } catch (err) {
      console.warn('Web Push enable error:', err);
      bridge?.showToast(en ? 'Could not enable notifications.' : 'Bildirimler açılamadı.');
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

  const maybeShowFloatingPrompt = async () => {
    if (document.getElementById('webPushPromptBanner')) return;
    if (isPromptDismissedRecently()) return;
    if (isAnyBlockingOverlayOpen()) return;

    const vapid = await fetchVapidConfig();
    if (!vapid.enabled || !vapid.publicKey) return;

    const iosBrowser = isIosDevice() && !isStandaloneMode();
    if (!iosBrowser) {
      if (!isPushApiSupported()) return;
      if (Notification.permission !== 'default') return;
      const reg = await getActiveRegistration();
      const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
      if (sub) return;
    }

    // Re-check overlay state after async calls
    if (isAnyBlockingOverlayOpen() || document.getElementById('webPushPromptBanner')) return;

    const en = isEn();
    const banner = document.createElement('div');
    banner.id = 'webPushPromptBanner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', en ? 'Push notification prompt' : 'Bildirim izni önerisi');
    banner.className =
      'fixed left-3 right-3 sm:left-auto sm:right-4 bottom-[calc(env(safe-area-inset-bottom,0px)+4.75rem)] sm:bottom-5 z-40 sm:w-[360px] ios-glass rounded-3xl p-3.5 shadow-2xl border border-blue-500/20 transition-all duration-200 opacity-0 translate-y-3';

    const titleText = iosBrowser
      ? en
        ? 'Enable iPhone Notifications'
        : "iPhone'da Anlık Bildirim Al"
      : en
        ? 'Stay Updated Instantly'
        : 'Anlık Bildirimleri Aç';
    const bodyText = iosBrowser
      ? en
        ? 'Add this app via Share → Add to Home Screen, then open it from your Home Screen for instant alerts.'
        : 'Ders iptali ve duyuruların anında gelmesi için Paylaş → Ana Ekrana Ekle ile uygulamayı kurup oradan aç.'
      : en
        ? 'Get instant alerts for class cancellations, room/time changes, and announcements.'
        : 'Ders iptali, saat/amfi değişikliği ve önemli duyurular telefonuna anında düşsün.';
    const primaryLabel = iosBrowser
      ? en
        ? 'How to Add'
        : 'Nasıl Kurulur?'
      : en
        ? 'Enable Notifications'
        : 'Bildirimleri Aç';
    const laterLabel = en ? 'Later' : 'Sonra';

    banner.innerHTML = `
      <div class="flex items-start gap-3">
        <img src="./pwa-192x192.png" alt="" class="w-10 h-10 rounded-2xl shadow-sm shrink-0 object-cover border border-white/20" />
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex items-start justify-between gap-2">
            <p class="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white leading-snug">${titleText}</p>
            <button id="btnWebPushPromptClose" type="button" class="ios-press -mr-1 -mt-1 w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white transition" aria-label="${laterLabel}">✕</button>
          </div>
          <p class="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">${bodyText}</p>
          <div class="flex items-center gap-2 pt-1.5">
            <button id="btnWebPushPromptAction" type="button" class="ios-press vibrant-cta-btn flex-1 min-h-[34px] px-3 py-1.5 rounded-2xl text-[11.5px] font-semibold transition">${primaryLabel}</button>
            <button id="btnWebPushPromptLater" type="button" class="ios-press ios-pill-control min-h-[34px] px-3 py-1.5 rounded-2xl text-[11.5px] font-semibold text-slate-600 dark:text-slate-300 transition">${laterLabel}</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(banner);
    window.requestAnimationFrame(() => {
      banner.classList.remove('opacity-0', 'translate-y-3');
    });

    const dismiss = () => {
      markPromptDismissed();
      removeFloatingPrompt();
    };

    banner.querySelector('#btnWebPushPromptClose')?.addEventListener('click', dismiss);
    banner.querySelector('#btnWebPushPromptLater')?.addEventListener('click', dismiss);
    banner.querySelector('#btnWebPushPromptAction')?.addEventListener('click', () => {
      if (iosBrowser) {
        dismiss();
        const installBtn = document.getElementById('btnOpenInstallModal') as HTMLButtonElement | null;
        if (installBtn) {
          installBtn.click();
        } else {
          const modal = document.getElementById('installModal');
          modal?.classList.remove('hidden');
        }
        return;
      }
      const actionBtn = banner.querySelector('#btnWebPushPromptAction') as HTMLButtonElement | null;
      if (actionBtn) actionBtn.disabled = true;
      void enableNotificationsFromGesture().then((ok) => {
        if (!ok && actionBtn) actionBtn.disabled = false;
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
  }, 1200);

  // Show sleek one-tap notification prompt card once app settles (and re-check after login unlock)
  window.setTimeout(() => {
    void maybeShowFloatingPrompt();
  }, 2800);

  window.addEventListener('inonu-auth-changed', () => {
    window.setTimeout(() => {
      void syncExistingSubscriptionMeta();
      void maybeShowFloatingPrompt();
    }, 1200);
  });
}
