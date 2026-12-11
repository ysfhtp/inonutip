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
  if (!force && cachedVapidEnabled !== null) {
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
    if (existing) return existing;
    const ready = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2500)),
    ]);
    return ready;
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

export function initPushNotifications(): void {
  if (initialized) return;
  initialized = true;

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
  };

  const syncExistingSubscriptionMeta = async () => {
    if (!isPushApiSupported()) return;
    const reg = await getActiveRegistration();
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (!sub) return;
    await syncSubscriptionWithServer(sub, loadLocalPrefs());
  };

  toggleBtn?.addEventListener('click', async () => {
    if (isBusy) return;
    const bridge = getBridge();
    const en = isEn();

    if (isIosDevice() && !isStandaloneMode()) {
      bridge?.showToast(
        en
          ? 'Add this app to your Home Screen first to enable iOS notifications.'
          : "iPhone'da önce Paylaş → Ana Ekrana Ekle ile uygulamayı yükleyin.",
      );
      return;
    }
    if (!isPushApiSupported()) {
      bridge?.showToast(en ? 'Push notifications are not supported here.' : 'Bu cihazda bildirim desteklenmiyor.');
      return;
    }

    isBusy = true;
    toggleBtn.disabled = true;
    try {
      const reg = await getActiveRegistration();
      if (!reg) {
        setHint(
          en
            ? 'Service worker is not active yet. Reload the app once and try again.'
            : 'Uygulama servisi henüz aktif değil. Sayfayı bir kez yenileyip tekrar deneyin.',
        );
        return;
      }

      if (currentSubscribed) {
        const existing = await reg.pushManager.getSubscription().catch(() => null);
        if (existing) {
          const endpoint = existing.endpoint;
          await existing.unsubscribe().catch(() => {});
          await cfStoreRequest('push/unsubscribe', { method: 'POST', body: { endpoint }, silentNotFound: true });
        }
        currentSubscribed = false;
        toggleBtn.setAttribute('aria-checked', 'false');
        catsEl?.classList.add('hidden');
        setHint('');
        bridge?.showToast(en ? 'Notifications turned off.' : 'Bildirimler kapatıldı.');
        return;
      }

      const vapid = await fetchVapidConfig(true);
      if (!vapid.enabled || !vapid.publicKey) {
        setHint(
          en
            ? 'Notification server key is not configured yet by the admin.'
            : 'Sunucu bildirim anahtarı henüz yönetici tarafından yapılandırılmadı.',
        );
        return;
      }

      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        await renderState();
        bridge?.showToast(en ? 'Notification permission denied.' : 'Bildirim izni verilmedi.');
        return;
      }

      const existing = await reg.pushManager.getSubscription().catch(() => null);
      const sub =
        existing ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
        }));

      const saved = await syncSubscriptionWithServer(sub, loadLocalPrefs());
      if (!saved) {
        bridge?.showToast(en ? 'Could not register device for notifications.' : 'Bildirim aboneliği sunucuya kaydedilemedi.');
        return;
      }

      currentSubscribed = true;
      toggleBtn.setAttribute('aria-checked', 'true');
      catsEl?.classList.remove('hidden');
      setHint('');
      bridge?.showToast(en ? 'Push notifications enabled!' : 'Anlık bildirimler açıldı!');
    } catch (err) {
      console.warn('Web Push toggle error:', err);
      bridge?.showToast(en ? 'Could not enable notifications.' : 'Bildirimler açılamadı.');
    } finally {
      isBusy = false;
      toggleBtn.disabled = false;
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

  window.addEventListener('inonu-ui-sync', () => {
    void renderState();
  });

  // Sync targeting metadata silently once after load if already subscribed
  window.setTimeout(() => {
    void renderState();
    void syncExistingSubscriptionMeta();
  }, 1500);
}
