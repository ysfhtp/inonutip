import {
  getLocalVisitorDeviceId,
  getServerDeviceBlockState,
} from '../firebaseSync.ts';
import { getBridge } from './bridge.ts';
import {
  getBlockedDeviceFallback,
  getLiveStore,
  getMaintenanceStatus,
  getStudentAdminMeta,
  isMaintenanceCurrentlyActive,
  isStudentCurrentlyRestricted,
  subscribeLiveStore,
} from './liveStore.ts';
import { checkDeviceBlockStatusNow } from './presenceAnalytics.ts';
import { hashStudentId, isAdminStudentId, normalizeStudentId } from '../studentAllowlist.ts';

let initialized = false;
let scheduleTimerId: number | null = null;
let secretPanelVisible = false;
let needAdminPasswordStep = false;
let pendingAdminStudentId = '';

const BYPASS_HASH_LS_KEY = 'inonu_maint_bypass_hash_v1';

function getStoredBypassHash(): string {
  try {
    const v = localStorage.getItem(BYPASS_HASH_LS_KEY) || '';
    return /^[a-f0-9]{32}$/.test(v) ? v : '';
  } catch {
    return '';
  }
}

function setStoredBypassHash(hash: string): void {
  try {
    if (!hash) localStorage.removeItem(BYPASS_HASH_LS_KEY);
    else localStorage.setItem(BYPASS_HASH_LS_KEY, hash);
  } catch {
    // ignore storage errors
  }
}

export function initMaintenanceGate(): void {
  if (initialized) return;
  initialized = true;

  // 1) Full-screen Maintenance Gate Overlay (zero visible login buttons!)
  const overlay = document.createElement('div');
  overlay.id = 'maintenanceGateOverlay';
  overlay.className = 'maint-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="maintGateCard" class="maint-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="maintGateTitle">
      <button id="maintSecretIcon" type="button" class="maint-icon-wrap" aria-label="Bakım durumu">
        <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>
          <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
        </svg>
      </button>

      <div class="maint-status-pill">
        <span id="maintStatusText">Bakım Çalışması</span>
      </div>

      <h2 id="maintGateTitle" class="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-2">Sistem Bakımda</h2>
      <p id="maintGateMessage" class="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed mt-2 max-w-sm mx-auto">Kısa süreli bakım ve güncelleme çalışması yapılıyor. Lütfen daha sonra tekrar deneyin.</p>

      <!-- Live Auto-Open Countdown Box (shown when endAtMs is scheduled) -->
      <div id="maintCountdownWrap" class="hidden mt-3.5 px-3.5 py-2.5 rounded-2xl ios-pill-control text-center space-y-1 max-w-xs mx-auto">
        <span id="maintCountdownLabel" class="block text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">Tahmini Açılış Kalan Süre</span>
        <div id="maintCountdownValue" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums tracking-tight">00:00:00</div>
        <span id="maintCountdownTarget" class="block text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums"></span>
      </div>

      <!-- Hidden Secret Access Form (revealed only via 5 taps on maintenance icon or Ctrl+Shift+M) -->
      <form id="maintSecretAccessForm" class="maint-secret-box hidden" novalidate>
        <div class="flex items-center justify-between gap-2 mb-2.5">
          <span id="maintSecretHeading" class="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">Özel Erişim</span>
          <button id="btnMaintSecretClose" type="button" class="text-[11px] font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">Gizle</button>
        </div>

        <div id="maintSecretIdStep" class="space-y-2">
          <input id="maintStudentIdInput" type="text" inputmode="numeric" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" maxlength="20" placeholder="Öğrenci Numaranız" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-sm font-semibold text-center tracking-wider text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/45" />
        </div>

        <div id="maintSecretPwdStep" class="hidden space-y-2">
          <p id="maintSecretAdminHint" class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Yönetici doğrulaması için şifre girin</p>
          <input id="maintAdminUsernameInput" type="text" name="username" autocomplete="username" value="inonu-tip-admin" readonly tabindex="-1" aria-hidden="true" class="sr-only" disabled />
          <input id="maintAdminPwdInput" type="password" name="password" autocomplete="current-password" disabled placeholder="Yönetici Şifresi" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-sm font-semibold text-center text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/45" />
        </div>

        <p id="maintSecretError" class="hidden text-[11.5px] font-semibold text-rose-600 dark:text-rose-400 mt-2"></p>

        <div class="flex items-center gap-2 mt-3">
          <button id="btnMaintSecretBack" type="button" class="hidden ios-press px-3 py-2.5 rounded-2xl ios-pill-control text-xs font-bold text-slate-600 dark:text-slate-300">Geri</button>
          <button id="btnMaintSecretSubmit" type="submit" class="ios-press vibrant-cta-amber flex-1 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition">Giriş Yap</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);

  // 1b) Student Account Restriction Overlay (never blocks Super Admin)
  const restrictOverlay = document.createElement('div');
  restrictOverlay.id = 'studentRestrictionOverlay';
  restrictOverlay.className = 'maint-overlay hidden';
  restrictOverlay.setAttribute('aria-hidden', 'true');
  restrictOverlay.innerHTML = `
    <div class="maint-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="restrictGateTitle">
      <div class="maint-icon-wrap !text-rose-600 dark:!text-rose-400">
        <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
        </svg>
      </div>
      <div class="maint-status-pill !text-rose-700 dark:!text-rose-300">
        <span id="restrictStatusPill">Erişim Kısıtlaması</span>
      </div>
      <h2 id="restrictGateTitle" class="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-2">Hesabınız Geçici Olarak Kısıtlandı</h2>
      <p id="restrictGateMessage" class="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed mt-2 max-w-sm mx-auto">Yönetici tarafından hesabınıza geçici erişim kısıtlaması uygulanmıştır.</p>
      <div id="restrictCountdownWrap" class="hidden mt-3.5 px-3.5 py-2.5 rounded-2xl ios-pill-control text-center space-y-1 max-w-xs mx-auto">
        <span id="restrictCountdownLabel" class="block text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">Kısıtlama Bitişine Kalan</span>
        <div id="restrictCountdownValue" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums tracking-tight">00:00:00</div>
        <span id="restrictCountdownTarget" class="block text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums"></span>
      </div>
      <button id="btnRestrictLogout" type="button" class="ios-press mt-4 px-5 py-2.5 rounded-2xl ios-pill-control text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100">Çıkış Yap</button>
    </div>
  `;
  document.body.appendChild(restrictOverlay);
  const restrictTitleEl = document.getElementById('restrictGateTitle')!;
  const restrictMsgEl = document.getElementById('restrictGateMessage')!;
  const restrictPillEl = document.getElementById('restrictStatusPill')!;
  const restrictCountdownWrap = document.getElementById('restrictCountdownWrap')!;
  const restrictCountdownLabel = document.getElementById('restrictCountdownLabel')!;
  const restrictCountdownVal = document.getElementById('restrictCountdownValue')!;
  const restrictCountdownTarget = document.getElementById('restrictCountdownTarget')!;
  document.getElementById('btnRestrictLogout')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    getBridge()?.logoutSession?.();
  });

  // 1c) Device / IP Block Overlay (blocks ONLY this phone/device — never the student's account on other devices)
  const devBlockOverlay = document.createElement('div');
  devBlockOverlay.id = 'deviceBlockedOverlay';
  devBlockOverlay.className = 'maint-overlay hidden';
  devBlockOverlay.setAttribute('aria-hidden', 'true');
  devBlockOverlay.innerHTML = `
    <div id="deviceBlockCard" class="maint-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="deviceBlockTitle">
      <button id="deviceBlockSecretIcon" type="button" class="maint-icon-wrap !text-rose-600 dark:!text-rose-400" aria-label="Cihaz erişim durumu">
        <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z"/>
          <path stroke-linecap="round" stroke-linejoin="round" d="M4 4l16 16"/>
        </svg>
      </button>
      <div class="maint-status-pill !text-rose-700 dark:!text-rose-300">
        <span id="deviceBlockStatusPill">Cihaz Erişimi Engellendi</span>
      </div>
      <h2 id="deviceBlockTitle" class="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-2">Bu Cihazın Erişimi Engellendi</h2>
      <p id="deviceBlockMessage" class="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed mt-2 max-w-sm mx-auto">Bu cihazın uygulamaya bağlantısı yönetici tarafından durdurulmuştur.</p>
      <p id="deviceBlockAccountNote" class="text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-snug mt-2 max-w-xs mx-auto">Hesabınız kısıtlanmamıştır; başka bir cihazdan giriş yapmaya devam edebilirsiniz.</p>

      <div id="deviceBlockCountdownWrap" class="hidden mt-3.5 px-3.5 py-2.5 rounded-2xl ios-pill-control text-center space-y-1 max-w-xs mx-auto">
        <span id="deviceBlockCountdownLabel" class="block text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">Engel Bitişine Kalan</span>
        <div id="deviceBlockCountdownValue" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums tracking-tight">00:00:00</div>
        <span id="deviceBlockCountdownTarget" class="block text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums"></span>
      </div>

      <div class="mt-4 flex items-center justify-center gap-2">
        <button id="btnDeviceBlockRecheck" type="button" class="ios-press px-5 py-2.5 rounded-2xl ios-pill-control text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100">Durumu Kontrol Et</button>
      </div>

      <!-- Super Admin emergency bypass ONLY (5 taps on icon) -->
      <form id="deviceBlockAdminForm" class="maint-secret-box hidden" novalidate>
        <div class="flex items-center justify-between gap-2 mb-2">
          <span class="text-[11px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">Yönetici Doğrulaması</span>
          <button id="btnDevBlockFormClose" type="button" class="text-[11px] font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">Gizle</button>
        </div>
        <div class="space-y-2">
          <input id="devBlockAdminIdInput" type="text" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="Yönetici Numarası" class="w-full ios-pill-control rounded-2xl px-3.5 py-2 text-xs sm:text-sm font-semibold text-center text-slate-900 dark:text-white placeholder:text-slate-400" />
          <input id="devBlockAdminPwdInput" type="password" autocomplete="current-password" placeholder="Yönetici Şifresi" class="w-full ios-pill-control rounded-2xl px-3.5 py-2 text-xs sm:text-sm font-semibold text-center text-slate-900 dark:text-white placeholder:text-slate-400" />
        </div>
        <p id="devBlockAdminError" class="hidden text-[11px] font-semibold text-rose-600 dark:text-rose-400 mt-2"></p>
        <button id="btnDevBlockAdminSubmit" type="submit" class="mt-3 ios-press vibrant-cta-btn w-full py-2.5 rounded-2xl text-xs sm:text-sm font-bold">Yönetici Girişi</button>
      </form>
    </div>
  `;
  document.body.appendChild(devBlockOverlay);
  const devBlockCard = document.getElementById('deviceBlockCard')!;
  const devBlockIcon = document.getElementById('deviceBlockSecretIcon')!;
  const devBlockPillEl = document.getElementById('deviceBlockStatusPill')!;
  const devBlockTitleEl = document.getElementById('deviceBlockTitle')!;
  const devBlockMsgEl = document.getElementById('deviceBlockMessage')!;
  const devBlockAccountNoteEl = document.getElementById('deviceBlockAccountNote')!;
  const devBlockCountdownWrap = document.getElementById('deviceBlockCountdownWrap')!;
  const devBlockCountdownLabel = document.getElementById('deviceBlockCountdownLabel')!;
  const devBlockCountdownVal = document.getElementById('deviceBlockCountdownValue')!;
  const devBlockCountdownTarget = document.getElementById('deviceBlockCountdownTarget')!;
  const devBlockRecheckBtn = document.getElementById('btnDeviceBlockRecheck') as HTMLButtonElement;
  const devBlockAdminForm = document.getElementById('deviceBlockAdminForm') as HTMLFormElement;
  const devBlockAdminIdInp = document.getElementById('devBlockAdminIdInput') as HTMLInputElement;
  const devBlockAdminPwdInp = document.getElementById('devBlockAdminPwdInput') as HTMLInputElement;
  const devBlockAdminErr = document.getElementById('devBlockAdminError')!;
  const devBlockAdminSubmitBtn = document.getElementById('btnDevBlockAdminSubmit') as HTMLButtonElement;

  let devTapCount = 0;
  let devLastTapMs = 0;
  devBlockIcon.addEventListener('click', () => {
    const now = Date.now();
    if (now - devLastTapMs > 2800) devTapCount = 0;
    devLastTapMs = now;
    devTapCount += 1;
    if (devTapCount >= 5) {
      devTapCount = 0;
      const show = devBlockAdminForm.classList.contains('hidden');
      devBlockAdminForm.classList.toggle('hidden', !show);
      devBlockAdminErr.classList.add('hidden');
      if (show) {
        setTimeout(() => devBlockAdminIdInp.focus(), 60);
      }
    }
  });
  document.getElementById('btnDevBlockFormClose')?.addEventListener('click', () => {
    devBlockAdminForm.classList.add('hidden');
    devBlockAdminErr.classList.add('hidden');
    devBlockAdminIdInp.value = '';
    devBlockAdminPwdInp.value = '';
  });
  devBlockAdminForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bridge = getBridge();
    const cleaned = normalizeStudentId(devBlockAdminIdInp.value);
    const pwd = devBlockAdminPwdInp.value;
    if (!cleaned || !isAdminStudentId(cleaned)) {
      devBlockAdminErr.textContent = 'Bu cihaz engelli olduğu için sadece Yönetici hesabı giriş yapabilir.';
      devBlockAdminErr.classList.remove('hidden');
      devBlockCard.classList.remove('ios-shake');
      void devBlockCard.offsetWidth;
      devBlockCard.classList.add('ios-shake');
      return;
    }
    if (!pwd) {
      devBlockAdminErr.textContent = 'Yönetici şifresini girin.';
      devBlockAdminErr.classList.remove('hidden');
      return;
    }
    devBlockAdminSubmitBtn.disabled = true;
    try {
      const res = await bridge?.loginWithStudentId(cleaned, pwd);
      if (!res || !res.ok) {
        devBlockAdminErr.textContent = res?.error || 'Yönetici doğrulaması başarısız.';
        devBlockAdminErr.classList.remove('hidden');
        devBlockAdminPwdInp.value = '';
        return;
      }
      devBlockAdminForm.classList.add('hidden');
      devBlockAdminIdInp.value = '';
      devBlockAdminPwdInp.value = '';
      bridge?.triggerHaptic('success');
      bridge?.showToast('Yönetici erişimi doğrulandı.');
      syncMaintenanceUI();
    } finally {
      devBlockAdminSubmitBtn.disabled = false;
    }
  });
  devBlockRecheckBtn.addEventListener('click', async () => {
    const bridge = getBridge();
    const isEn = bridge?.getState().lang === 'en';
    devBlockRecheckBtn.disabled = true;
    bridge?.triggerHaptic('selection');
    try {
      const stillBlocked = await checkDeviceBlockStatusNow();
      syncMaintenanceUI();
      if (!stillBlocked) {
        bridge?.showToast(isEn ? 'Device access restored.' : 'Cihaz erişimi tekrar açıldı.');
      } else {
        bridge?.showToast(isEn ? 'This device is still blocked.' : 'Bu cihazın engeli hâlâ devam ediyor.');
      }
    } finally {
      devBlockRecheckBtn.disabled = false;
    }
  });

  // 2) Subtle Admin indicator banner inside app when Maintenance Mode is active (so Admin remembers it's ON)
  let adminMaintBar = document.getElementById('maintAdminNoticeHost');
  const mainEl = document.querySelector('main');
  if (mainEl && !adminMaintBar) {
    adminMaintBar = document.createElement('div');
    adminMaintBar.id = 'maintAdminNoticeHost';
    adminMaintBar.className = 'hidden mb-2.5';
    mainEl.insertBefore(adminMaintBar, mainEl.firstChild);
  }

  const cardEl = document.getElementById('maintGateCard')!;
  const secretIconBtn = document.getElementById('maintSecretIcon')!;
  const titleEl = document.getElementById('maintGateTitle')!;
  const msgEl = document.getElementById('maintGateMessage')!;
  const statusTxtEl = document.getElementById('maintStatusText')!;
  const countdownWrap = document.getElementById('maintCountdownWrap')!;
  const countdownLabelEl = document.getElementById('maintCountdownLabel')!;
  const countdownValEl = document.getElementById('maintCountdownValue')!;
  const countdownTargetEl = document.getElementById('maintCountdownTarget')!;
  const secretForm = document.getElementById('maintSecretAccessForm') as HTMLFormElement;
  const secretCloseBtn = document.getElementById('btnMaintSecretClose')!;
  const idStepEl = document.getElementById('maintSecretIdStep')!;
  const pwdStepEl = document.getElementById('maintSecretPwdStep')!;
  const idInput = document.getElementById('maintStudentIdInput') as HTMLInputElement;
  const userInput = document.getElementById('maintAdminUsernameInput') as HTMLInputElement;
  const pwdInput = document.getElementById('maintAdminPwdInput') as HTMLInputElement;
  const errEl = document.getElementById('maintSecretError')!;
  const backBtn = document.getElementById('btnMaintSecretBack')!;
  const submitBtn = document.getElementById('btnMaintSecretSubmit') as HTMLButtonElement;

  const setError = (msg: string) => {
    if (!msg) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
      return;
    }
    errEl.textContent = msg;
    errEl.classList.remove('hidden');
    cardEl.classList.remove('ios-shake');
    void cardEl.offsetWidth;
    cardEl.classList.add('ios-shake');
    getBridge()?.triggerHaptic('error');
  };

  const resetSecretForm = () => {
    needAdminPasswordStep = false;
    pendingAdminStudentId = '';
    idStepEl.classList.remove('hidden');
    pwdStepEl.classList.add('hidden');
    backBtn.classList.add('hidden');
    idInput.disabled = false;
    userInput.disabled = true;
    pwdInput.disabled = true;
    idInput.value = '';
    pwdInput.value = '';
    setError('');
  };

  const setSecretVisible = (open: boolean) => {
    secretPanelVisible = open;
    secretForm.classList.toggle('hidden', !open);
    if (open) {
      secretForm.classList.remove('admin-card-reveal');
      void secretForm.offsetWidth;
      secretForm.classList.add('admin-card-reveal');
      getBridge()?.triggerHaptic('selection');
      setTimeout(() => idInput.focus(), 60);
    } else {
      resetSecretForm();
    }
  };

  // Secret Gesture: 5 quick taps on the maintenance gear icon within 2.8 seconds
  let tapCount = 0;
  let lastTapMs = 0;
  secretIconBtn.addEventListener('click', () => {
    const now = Date.now();
    if (now - lastTapMs > 2800) {
      tapCount = 0;
    }
    lastTapMs = now;
    tapCount += 1;
    secretIconBtn.classList.remove('maint-icon-tap');
    void secretIconBtn.offsetWidth;
    secretIconBtn.classList.add('maint-icon-tap');
    if (tapCount >= 5) {
      tapCount = 0;
      setSecretVisible(!secretPanelVisible);
    }
  });

  // Desktop shortcut: Ctrl+Shift+M
  document.addEventListener('keydown', (e) => {
    if (!overlay.classList.contains('hidden') && e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      setSecretVisible(!secretPanelVisible);
    }
  });

  secretCloseBtn.addEventListener('click', () => setSecretVisible(false));
  backBtn.addEventListener('click', () => {
    needAdminPasswordStep = false;
    pendingAdminStudentId = '';
    idStepEl.classList.remove('hidden');
    pwdStepEl.classList.add('hidden');
    backBtn.classList.add('hidden');
    idInput.disabled = false;
    userInput.disabled = true;
    pwdInput.disabled = true;
    pwdInput.value = '';
    setError('');
    idInput.focus();
  });

  const formatRemainingClock = (remainMs: number): string => {
    const totalSec = Math.max(0, Math.floor(remainMs / 1000));
    const days = Math.floor(totalSec / 86400);
    const hrs = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    if (days > 0) return `${days}g ${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  };

  const formatShortDate = (ms: number): string => {
    if (!ms) return '';
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const isCurrentVisitorAllowed = (): boolean => {
    const { maintenance } = getLiveStore();
    if (!isMaintenanceCurrentlyActive(maintenance)) return true;
    const session = getBridge()?.getSession();
    if (session?.isAdmin) return true;
    if (session?.hash && maintenance.allowedHashes.includes(session.hash)) return true;
    const bypass = getStoredBypassHash();
    if (bypass && maintenance.allowedHashes.includes(bypass)) return true;
    return false;
  };

  const ensureScheduleTicker = (shouldTick: boolean) => {
    if (shouldTick && scheduleTimerId === null) {
      scheduleTimerId = window.setInterval(() => {
        syncMaintenanceUI();
      }, 1000);
    } else if (!shouldTick && scheduleTimerId !== null) {
      window.clearInterval(scheduleTimerId);
      scheduleTimerId = null;
    }
  };

  const syncMaintenanceUI = () => {
    const bridge = getBridge();
    const isEn = bridge?.getState().lang === 'en';
    const { maintenance } = getLiveStore();
    const now = Date.now();
    const status = getMaintenanceStatus(maintenance, now);
    const isActiveNow = status === 'active';
    const allowed = isCurrentVisitorAllowed();
    const blocked = isActiveNow && !allowed;

    const session = bridge?.getSession();
    const devServerBlock = getServerDeviceBlockState();
    const devFallbackBlock = getBlockedDeviceFallback(getLocalVisitorDeviceId());
    const activeDevBlock = devServerBlock.blocked
      ? devServerBlock.blockInfo
      : devFallbackBlock
        ? {
            scope: 'device',
            reason: devFallbackBlock.reason,
            untilMs: devFallbackBlock.untilMs,
            blockedAtMs: devFallbackBlock.blockedAtMs,
          }
        : null;
    const isDeviceBlocked = Boolean(!session?.isAdmin && activeDevBlock);
    const devBlockUntilMs = Number(activeDevBlock?.untilMs) || 0;

    const studentMeta = session && !session.isAdmin && session.hash ? getStudentAdminMeta(session.hash) : null;
    const isRestrictedStudent = Boolean(studentMeta && isStudentCurrentlyRestricted(studentMeta, now));
    const anyBlocked = blocked || isRestrictedStudent || isDeviceBlocked;

    // Keep 1-second timer running whenever maintenance, device block, or student restriction has a countdown
    const needsTick =
      (status === 'scheduled' && maintenance.startAtMs > now) ||
      (status === 'active' && maintenance.endAtMs > now) ||
      (isDeviceBlocked && devBlockUntilMs > now) ||
      (isRestrictedStudent && Boolean(studentMeta && studentMeta.restrictedUntilMs > now));
    ensureScheduleTicker(needsTick);

    // Clear stale bypass hash if maintenance is active and user was removed from whitelist
    const storedBypass = getStoredBypassHash();
    if (storedBypass && isActiveNow && !maintenance.allowedHashes.includes(storedBypass)) {
      setStoredBypassHash('');
    }

    titleEl.textContent = maintenance.title || (isEn ? 'Under Maintenance' : 'Sistem Bakımda');
    msgEl.textContent =
      maintenance.message ||
      (isEn
        ? 'Maintenance is currently in progress. Please check back soon.'
        : 'Kısa süreli bakım ve güncelleme çalışması yapılıyor. Lütfen daha sonra tekrar deneyin.');
    statusTxtEl.textContent = isEn ? 'Maintenance Mode' : 'Bakım Çalışması';

    if (isActiveNow && maintenance.endAtMs > now) {
      countdownWrap.classList.remove('hidden');
      countdownLabelEl.textContent = isEn ? 'Estimated Reopening' : 'Tahmini Açılış Kalan Süre';
      countdownValEl.textContent = formatRemainingClock(maintenance.endAtMs - now);
      countdownTargetEl.textContent = isEn
        ? `Reopens at ${formatShortDate(maintenance.endAtMs)}`
        : `Otomatik açılış: ${formatShortDate(maintenance.endAtMs)}`;
    } else {
      countdownWrap.classList.add('hidden');
    }

    // Update Device / IP Block Overlay (takes precedence over student restriction when device is blocked)
    if (isDeviceBlocked && activeDevBlock) {
      const isIpScope = activeDevBlock.scope === 'ip';
      devBlockPillEl.textContent = isEn
        ? isIpScope ? 'Network Access Blocked' : 'Device Access Blocked'
        : isIpScope ? 'Cihaz / Ağ Engellendi' : 'Cihaz Erişimi Engellendi';
      devBlockTitleEl.textContent = isEn
        ? 'Access Blocked on This Device'
        : 'Bu Cihazın Erişimi Engellendi';
      devBlockMsgEl.textContent =
        activeDevBlock.reason ||
        (isEn
          ? 'This device has been blocked from connecting to the app by the administrator.'
          : 'Bu cihazın uygulamaya bağlanması yönetici tarafından engellenmiştir.');
      devBlockAccountNoteEl.textContent = isEn
        ? 'Your student account is not restricted; you can still sign in from another device.'
        : 'Öğrenci hesabınız kısıtlanmamıştır; başka bir cihazdan bağlanmaya devam edebilirsiniz.';
      devBlockRecheckBtn.textContent = isEn ? 'Check Status' : 'Durumu Kontrol Et';

      if (devBlockUntilMs > now) {
        devBlockCountdownWrap.classList.remove('hidden');
        devBlockCountdownLabel.textContent = isEn ? 'Time Remaining' : 'Engel Bitişine Kalan';
        devBlockCountdownVal.textContent = formatRemainingClock(devBlockUntilMs - now);
        devBlockCountdownTarget.textContent = isEn
          ? `Ends at ${formatShortDate(devBlockUntilMs)}`
          : `Bitiş: ${formatShortDate(devBlockUntilMs)}`;
      } else {
        devBlockCountdownWrap.classList.add('hidden');
      }

      if (devBlockOverlay.classList.contains('hidden')) {
        devBlockOverlay.classList.remove('hidden');
        devBlockOverlay.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => devBlockOverlay.classList.add('is-open'));
      } else if (!devBlockOverlay.classList.contains('is-open')) {
        devBlockOverlay.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => devBlockOverlay.classList.add('is-open'));
      }
    } else if (!devBlockOverlay.classList.contains('hidden') && devBlockOverlay.classList.contains('is-open')) {
      devBlockOverlay.classList.remove('is-open');
      devBlockOverlay.setAttribute('aria-hidden', 'true');
      devBlockAdminForm.classList.add('hidden');
      window.setTimeout(() => {
        if (!devBlockOverlay.classList.contains('is-open')) {
          devBlockOverlay.classList.add('hidden');
          bridge?.syncModalScrollLock();
        }
      }, 230);
    }

    // Update Student Restriction Overlay
    const showRestrictOverlay = isRestrictedStudent && !blocked && !isDeviceBlocked;
    if (showRestrictOverlay && studentMeta) {
      restrictPillEl.textContent = isEn ? 'Account Restricted' : 'Erişim Kısıtlaması';
      restrictTitleEl.textContent = isEn
        ? 'Your Account Is Temporarily Restricted'
        : 'Hesabınız Geçici Olarak Kısıtlandı';
      restrictMsgEl.textContent =
        studentMeta.restrictedReason ||
        (isEn
          ? 'Your account access has been temporarily paused by the administrator.'
          : 'Yönetici tarafından hesabınıza geçici erişim kısıtlaması uygulanmıştır.');
      if (studentMeta.restrictedUntilMs > now) {
        restrictCountdownWrap.classList.remove('hidden');
        restrictCountdownLabel.textContent = isEn ? 'Time Remaining' : 'Kısıtlama Bitişine Kalan';
        restrictCountdownVal.textContent = formatRemainingClock(studentMeta.restrictedUntilMs - now);
        restrictCountdownTarget.textContent = isEn
          ? `Ends at ${formatShortDate(studentMeta.restrictedUntilMs)}`
          : `Bitiş: ${formatShortDate(studentMeta.restrictedUntilMs)}`;
      } else {
        restrictCountdownWrap.classList.add('hidden');
      }
      if (restrictOverlay.classList.contains('hidden')) {
        restrictOverlay.classList.remove('hidden');
        restrictOverlay.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => restrictOverlay.classList.add('is-open'));
      } else if (!restrictOverlay.classList.contains('is-open')) {
        restrictOverlay.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => restrictOverlay.classList.add('is-open'));
      }
    } else if (!restrictOverlay.classList.contains('hidden') && restrictOverlay.classList.contains('is-open')) {
      restrictOverlay.classList.remove('is-open');
      restrictOverlay.setAttribute('aria-hidden', 'true');
      window.setTimeout(() => {
        if (!restrictOverlay.classList.contains('is-open')) {
          restrictOverlay.classList.add('hidden');
          bridge?.syncModalScrollLock();
        }
      }, 230);
    }

    document.documentElement.classList.toggle('site-maintenance-locked', anyBlocked);
    const appShellIds = ['appHeader', 'headerSpacer', 'appMain', 'appNav'];
    appShellIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('maint-hidden-shell', anyBlocked);
    });

    if (blocked && !isDeviceBlocked) {
      if (overlay.classList.contains('hidden')) {
        overlay.classList.remove('hidden');
        overlay.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => overlay.classList.add('is-open'));
      } else if (!overlay.classList.contains('is-open')) {
        overlay.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => overlay.classList.add('is-open'));
      }
      bridge?.syncModalScrollLock();
    } else {
      if (!overlay.classList.contains('hidden') && overlay.classList.contains('is-open')) {
        overlay.classList.remove('is-open');
        overlay.setAttribute('aria-hidden', 'true');
        setSecretVisible(false);
        window.setTimeout(() => {
          if (!overlay.classList.contains('is-open')) {
            overlay.classList.add('hidden');
            bridge?.syncModalScrollLock();
          }
        }, 230);
      }
      if (showRestrictOverlay || isDeviceBlocked) bridge?.syncModalScrollLock();
    }

    // Show subtle top notice for Admin / whitelisted user while Maintenance Mode is active or scheduled
    if (adminMaintBar) {
      const isAdmin = Boolean(bridge?.isAdmin());
      const showNotice = (isActiveNow && !blocked) || (isAdmin && status === 'scheduled');
      if (showNotice) {
        let noticeText = '';
        if (status === 'scheduled') {
          const remain = formatRemainingClock(maintenance.startAtMs - now);
          noticeText = isEn
            ? `Scheduled Maintenance in ${remain}`
            : `Planlı Bakım · ${remain} sonra başlayacak`;
        } else if (isAdmin) {
          const endSuffix = maintenance.endAtMs > now ? ` · ${formatRemainingClock(maintenance.endAtMs - now)}` : '';
          noticeText = isEn
            ? `Maintenance ON (${maintenance.allowedHashes.length} allowed)${endSuffix}`
            : `Bakım Modu Açık (${maintenance.allowedHashes.length} izinli)${endSuffix}`;
        } else {
          noticeText = isEn
            ? 'Authorized Maintenance Access'
            : 'Bakım Modu · Özel Erişimle Giriş Yapıldı';
        }

        adminMaintBar.classList.remove('hidden');
        adminMaintBar.innerHTML = `
          <div class="maint-active-chip ios-glass">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-2 h-2 rounded-full ${status === 'scheduled' ? 'bg-blue-500' : 'bg-amber-500'} shrink-0"></span>
              <span class="text-[11.5px] font-bold text-amber-800 dark:text-amber-200 truncate tabular-nums">
                ${noticeText}
              </span>
            </div>
            ${
              isAdmin
                ? `<button type="button" data-maint-manage="1" class="ios-press px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-bold shrink-0">${isEn ? 'Manage' : 'Yönet'}</button>`
                : ''
            }
          </div>
        `;
        adminMaintBar.querySelector('[data-maint-manage]')?.addEventListener('click', () => {
          bridge?.triggerHaptic('selection');
          window.__INONU_ADMIN_EXTRAS__?.openPane('site-settings');
        });
      } else {
        adminMaintBar.classList.add('hidden');
        adminMaintBar.innerHTML = '';
      }
    }
  };

  secretForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bridge = getBridge();
    const isEn = bridge?.getState().lang === 'en';
    const { maintenance } = getLiveStore();
    setError('');

    if (needAdminPasswordStep) {
      const pwd = pwdInput.value;
      if (!pwd) {
        setError(isEn ? 'Enter admin password.' : 'Yönetici şifresini girin.');
        pwdInput.focus();
        return;
      }
      submitBtn.disabled = true;
      try {
        const res = await bridge?.loginWithStudentId(pendingAdminStudentId, pwd);
        if (!res || !res.ok) {
          setError(res?.error || (isEn ? 'Wrong admin password.' : 'Yönetici şifresi hatalı.'));
          pwdInput.value = '';
          pwdInput.focus();
          return;
        }
        bridge?.triggerHaptic('success');
        bridge?.showToast(isEn ? 'Admin maintenance access granted.' : 'Yönetici bakım erişimi açıldı.');
        syncMaintenanceUI();
      } finally {
        submitBtn.disabled = false;
      }
      return;
    }

    const cleaned = normalizeStudentId(idInput.value);
    if (!cleaned || cleaned.length < 4) {
      setError(isEn ? 'Enter a valid student number.' : 'Geçerli bir öğrenci numarası girin.');
      idInput.focus();
      return;
    }

    // 1) Admin ID check -> step 2 password
    if (isAdminStudentId(cleaned)) {
      needAdminPasswordStep = true;
      pendingAdminStudentId = cleaned;
      idStepEl.classList.add('hidden');
      pwdStepEl.classList.remove('hidden');
      backBtn.classList.remove('hidden');
      idInput.disabled = true;
      userInput.disabled = false;
      pwdInput.disabled = false;
      pwdInput.value = '';
      pwdInput.focus();
      bridge?.triggerHaptic('selection');
      return;
    }

    // 2) Whitelisted student number check
    const hashed = hashStudentId(cleaned);
    if (!maintenance.allowedHashes.includes(hashed)) {
      setError(
        isEn
          ? 'This student number is not authorized during maintenance.'
          : 'Bu öğrenci numarası bakım modunda erişime yetkili değil.'
      );
      idInput.focus();
      return;
    }

    submitBtn.disabled = true;
    try {
      setStoredBypassHash(hashed);
      // Also sign into their student account automatically if present in directory
      await bridge?.loginWithStudentId(cleaned).catch(() => null);
      bridge?.triggerHaptic('success');
      bridge?.showToast(isEn ? 'Special access granted!' : 'Özel bakım erişimi onaylandı!');
      syncMaintenanceUI();
    } finally {
      submitBtn.disabled = false;
    }
  });

  subscribeLiveStore(syncMaintenanceUI);
  window.addEventListener('inonu-ui-sync', syncMaintenanceUI);
  window.addEventListener('inonu-device-block-changed', syncMaintenanceUI);
  syncMaintenanceUI();
}
