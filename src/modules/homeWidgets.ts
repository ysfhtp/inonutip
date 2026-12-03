import { getBridge, type BridgeScheduleSlot, type BridgeFoodDish } from './bridge.ts';

let initialized = false;
let modalEl: HTMLElement | null = null;
let cardEl: HTMLElement | null = null;
let pinnedToDashboard = false;

export function openHomeWidgetsModal(): void {
  const bridge = getBridge();
  if (!bridge || bridge.isSiteLocked()) return;
  
  if (!modalEl) {
    createHomeWidgetsModal();
  }
  if (!modalEl || !cardEl) return;

  renderWidgetContent();
  bridge.triggerHaptic('selection');
  modalEl.classList.remove('hidden');
  modalEl.setAttribute('aria-hidden', 'false');
  void modalEl.offsetWidth;
  modalEl.classList.add('is-open', 'modal-backdrop-in');
  cardEl.classList.add('modal-card-in');
  bridge.syncModalScrollLock();
  window.__INONU_BACK_NAV__?.sync('open');
}

export function closeHomeWidgetsModal(): void {
  const bridge = getBridge();
  if (!modalEl || !cardEl || modalEl.classList.contains('hidden')) return;

  bridge?.triggerHaptic('selection');
  modalEl.classList.remove('modal-backdrop-in');
  modalEl.classList.add('modal-backdrop-out');
  cardEl.classList.remove('modal-card-in');
  cardEl.classList.add('modal-card-out');
  window.__INONU_BACK_NAV__?.sync('close');

  window.setTimeout(() => {
    if (!modalEl) return;
    modalEl.classList.remove('is-open', 'modal-backdrop-out');
    modalEl.classList.add('hidden');
    cardEl?.classList.remove('modal-card-out');
    bridge?.syncModalScrollLock();
  }, 260);
}

function createHomeWidgetsModal(): void {
  if (document.getElementById('homeWidgetsModal')) return;

  modalEl = document.createElement('div');
  modalEl.id = 'homeWidgetsModal';
  modalEl.className = 'fixed inset-0 z-50 hidden bg-black/50 backdrop-blur-md ios-safe-modal px-3 min-[360px]:px-4 py-3 min-[360px]:py-4 flex items-center justify-center';
  modalEl.setAttribute('aria-hidden', 'true');
  modalEl.innerHTML = `
    <div id="homeWidgetsCard" class="ios-glass rounded-3xl max-w-lg w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden ios-sheet-card border border-white/20 dark:border-white/10">
      <div class="ios-sheet-grab" aria-hidden="true"><span></span></div>
      
      <!-- Header -->
      <div class="px-5 pt-4 pb-3.5 border-b border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between gap-3 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-9 h-9 rounded-2xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM14 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-5zM14 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-5z"/></svg>
          </span>
          <div class="min-w-0">
            <h2 id="lblWidgetsTitle" class="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">Ana Ekran Widget Merkezi</h2>
            <p id="lblWidgetsSub" class="text-xs text-slate-500 dark:text-slate-400 truncate">Canlı widgetler ve ana ekrana hızlı kurulum</p>
          </div>
        </div>
        <button id="btnCloseWidgetsModal" type="button" class="w-8 h-8 rounded-full ios-pill-control text-slate-500 dark:text-slate-300 flex items-center justify-center transition active:scale-95 shrink-0" aria-label="Kapat">✕</button>
      </div>

      <!-- Body / Widget Feed -->
      <div id="homeWidgetsBody" class="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4.5">
        <!-- Dynamic content inserted here -->
      </div>

      <!-- Footer / Install Guide -->
      <div class="px-5 py-3.5 border-t border-slate-200/60 dark:border-slate-800/80 bg-slate-50/60 dark:bg-slate-900/50 flex items-center justify-between gap-3 shrink-0">
        <button id="btnPinToDash" type="button" class="ios-press px-3.5 py-2 rounded-2xl bg-slate-200/70 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition">
          📌 Ana Sayfaya Sabitle
        </button>
        <button id="btnInstantAddToHomeScreen" type="button" class="ios-press px-4 py-2 rounded-2xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white transition shadow-sm flex items-center gap-1.5">
          <span>📲 Ana Ekrana Ekle</span>
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(modalEl);
  cardEl = document.getElementById('homeWidgetsCard');

  modalEl.addEventListener('click', (e) => {
    if (e.target === modalEl) closeHomeWidgetsModal();
  });
  document.getElementById('btnCloseWidgetsModal')?.addEventListener('click', closeHomeWidgetsModal);
  
  document.getElementById('btnInstantAddToHomeScreen')?.addEventListener('click', () => {
    closeHomeWidgetsModal();
    window.setTimeout(() => {
      // Try triggering native install prompt if available, otherwise open install modal
      const btnInstall = document.getElementById('btnInstallApp') || document.getElementById('btnOpenInstallModal');
      if (btnInstall) {
        (btnInstall as HTMLElement).click();
      } else {
        document.getElementById('btnOpenInstallModal')?.click();
      }
    }, 200);
  });

  document.getElementById('btnPinToDash')?.addEventListener('click', () => {
    pinnedToDashboard = !pinnedToDashboard;
    const btn = document.getElementById('btnPinToDash');
    if (btn) {
      btn.textContent = pinnedToDashboard ? '✅ Sabitlendi' : '📌 Ana Sayfaya Sabitle';
      btn.className = pinnedToDashboard
        ? 'ios-press px-3.5 py-2 rounded-2xl bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold transition'
        : 'ios-press px-3.5 py-2 rounded-2xl bg-slate-200/70 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition';
    }
    getBridge()?.showToast(pinnedToDashboard ? 'Widget ana sayfaya sabitlendi' : 'Sabitleme kaldırıldı');
    updateDashboardPinnedWidget(pinnedToDashboard);
  });
}

function updateDashboardPinnedWidget(pinned: boolean): void {
  const existing = document.getElementById('dashboardPinnedWidgetBanner');
  if (pinned) {
    if (!existing) {
      const appMain = document.getElementById('appMain');
      if (appMain) {
        const banner = document.createElement('div');
        banner.id = 'dashboardPinnedWidgetBanner';
        banner.className = 'mb-4 ios-glass rounded-2xl p-4 border border-blue-500/30 shadow-md bg-gradient-to-r from-blue-500/10 via-indigo-500/10 to-transparent flex items-center justify-between gap-3 animate-fade-in';
        banner.innerHTML = `
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center text-sm font-bold shadow-sm shrink-0">⭐</span>
            <div class="min-w-0">
              <h4 class="text-xs font-bold text-slate-900 dark:text-white truncate">Sabitlenmiş Canlı Widget Paneli</h4>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Tüm gün dersleri ve hızlı erişim aktif</p>
            </div>
          </div>
          <button id="btnOpenWidgetsFromBanner" type="button" class="ios-press px-3 py-1.5 rounded-xl bg-blue-600 text-white text-[11px] font-semibold shrink-0 transition">
            Widgetlar ↗
          </button>
        `;
        appMain.insertBefore(banner, appMain.firstChild);
        banner.querySelector('#btnOpenWidgetsFromBanner')?.addEventListener('click', openHomeWidgetsModal);
      }
    }
  } else {
    existing?.remove();
  }
}

function renderWidgetContent(): void {
  const bridge = getBridge();
  if (!bridge) return;
  const body = document.getElementById('homeWidgetsBody');
  if (!body) return;

  const st = bridge.getState();
  const isEn = st.lang === 'en';
  const todayIso = st.selectedDate || new Date().toISOString().slice(0, 10);
  const days = bridge.getScheduleDays(st.lang) || [];
  const targetDay = days.find((d) => d.date === todayIso) || days[0];
  const slots: BridgeScheduleSlot[] = targetDay ? targetDay.slots : [];

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  let activeOrNextSlot: BridgeScheduleSlot | null = null;
  for (const s of slots) {
    const [startH, startM] = (s.time || '09:00').split(':').map((x) => parseInt(x, 10) || 0);
    const startMin = startH * 60 + startM;
    if (startMin >= currentMinutes - 45) {
      activeOrNextSlot = s;
      break;
    }
  }
  if (!activeOrNextSlot && slots.length > 0) {
    activeOrNextSlot = slots[slots.length - 1];
  }

  let mainDish: BridgeFoodDish | null = null;
  let allDishes: BridgeFoodDish[] = [];
  try {
    const foodStore = (window as unknown as { __INONU_FOOD_STORE__?: { getDishesForDate?: (d: string) => BridgeFoodDish[] } }).__INONU_FOOD_STORE__;
    if (foodStore && typeof foodStore.getDishesForDate === 'function') {
      allDishes = foodStore.getDishesForDate(todayIso) || [];
      mainDish = allDishes[0] || null;
    }
  } catch {}

  const slotsListHtml = slots.length > 0
    ? slots.map((s, idx) => {
        const [sh = '', eh = ''] = (s.time || '').split('-');
        const isCurrent = activeOrNextSlot === s;
        return `
          <div class="flex items-center gap-3 p-2.5 rounded-xl ${isCurrent ? 'bg-blue-600/15 border border-blue-500/30' : 'bg-white/60 dark:bg-slate-800/60 border border-slate-200/50 dark:border-slate-700/50'} transition">
            <div class="w-12 shrink-0 text-right">
              <div class="text-[11px] font-bold tabular-nums text-slate-900 dark:text-white">${escapeHtml(sh.trim())}</div>
              <div class="text-[9.5px] font-medium tabular-nums text-slate-500 dark:text-slate-400">${escapeHtml(eh.trim())}</div>
            </div>
            <div class="w-1.5 h-7 rounded-full bg-blue-500 shrink-0"></div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-1">
                <span class="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">${escapeHtml(s.code || `${idx + 1}. Ders`)}</span>
                ${s.location ? `<span class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">${escapeHtml(s.location)}</span>` : ''}
              </div>
              <p class="text-xs font-bold text-slate-900 dark:text-white truncate mt-0.5">${escapeHtml(s.title || '')}</p>
            </div>
          </div>
        `;
      }).join('')
    : `<div class="bg-white/60 dark:bg-slate-800/60 rounded-xl p-3 text-xs text-slate-600 dark:text-slate-300 font-medium text-center">${isEn ? 'No classes scheduled for this date.' : 'Bu tarih için ders programı bulunmuyor.'}</div>`;

  const foodListHtml = allDishes.length > 0
    ? allDishes.map((d) => `
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="font-bold text-slate-900 dark:text-white truncate">${escapeHtml(d.title)}</span>
          ${d.calories ? `<span class="text-[10px] font-mono text-amber-600 dark:text-amber-400 shrink-0">${escapeHtml(d.calories)}</span>` : ''}
        </div>
      `).join('')
    : `<div class="bg-white/60 dark:bg-slate-800/60 rounded-xl p-3 text-xs text-slate-600 dark:text-slate-300 font-medium text-center">${isEn ? 'Cafeteria menu not published for today yet.' : 'Bugün için yemekhane menüsü henüz yayınlanmadı.'}</div>`;

  body.innerHTML = `
    <!-- One-Tap Add to Home Screen Banner inside modal -->
    <div class="bg-gradient-to-r from-blue-600 to-indigo-600 rounded-2xl p-4 text-white shadow-lg space-y-2.5">
      <div class="flex items-center justify-between">
        <span class="text-xs font-bold uppercase tracking-wider bg-white/20 px-2.5 py-0.5 rounded-full">PWA Widget Hub</span>
        <span class="text-xs font-mono">İnönü Tıp D1</span>
      </div>
      <h3 class="text-sm sm:text-base font-bold leading-snug">Bu Programı Telefonun Ana Ekranına Uygulama Olarak Ekleyin</h3>
      <p class="text-xs text-white/80 leading-relaxed">
        Tek dokunuşla ana ekranınıza ekleyerek tam ekran, çevrimdışı ve widget görünümlü hızlı erişime sahip olun.
      </p>
      <button id="btnModalTriggerPrompt" type="button" class="ios-press w-full py-2.5 rounded-xl bg-white text-blue-700 font-bold text-xs shadow transition active:scale-95">
        📲 Şimdi Ana Ekrana Ekle
      </button>
    </div>

    <!-- Section 2: iOS Widget Pinned Cards -->
    <div class="space-y-4">
      <div class="flex items-center justify-between">
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          ${isEn ? 'Interactive Site Widgets' : 'Site Uyumlu Canlı Widgetlar'}
        </h3>
        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400">
          ● ${targetDay ? targetDay.date : todayIso}
        </span>
      </div>

      <!-- Widget 1: Tüm Günün Dersleri (Full Day Schedule Widget) -->
      <div class="ios-glass rounded-2xl p-4 border border-blue-500/25 shadow-md bg-gradient-to-br from-blue-500/10 via-transparent to-transparent space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-7 h-7 rounded-xl bg-blue-600 text-white flex items-center justify-center text-xs font-bold shadow-sm">📅</span>
            <div>
              <h4 class="text-xs font-bold text-slate-900 dark:text-white">${isEn ? "Full Day's Lessons Widget" : 'Tüm Günün Dersleri Widgeti'}</h4>
              <p class="text-[10px] text-slate-500 dark:text-slate-400">${slots.length} ${isEn ? 'classes scheduled' : 'ders saati planlandı'}</p>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-xl bg-blue-500/15 text-blue-700 dark:text-blue-300 text-[10px] font-bold tabular-nums">
            ${targetDay ? (isEn ? `Week ${targetDay.haftaNo}` : `${targetDay.haftaNo}. Hafta`) : ''}
          </span>
        </div>
        <div class="space-y-2 max-h-[220px] overflow-y-auto pr-1">
          ${slotsListHtml}
        </div>
      </div>

      <!-- Widget 2: Sıradaki / Canlı Ders Widgeti (Next Lesson Widget) -->
      <div class="ios-glass rounded-2xl p-4 border border-indigo-500/20 shadow-sm bg-gradient-to-br from-indigo-500/5 via-transparent to-transparent space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-6 h-6 rounded-lg bg-indigo-500 text-white flex items-center justify-center text-xs font-bold">⏰</span>
            <span class="text-xs font-bold text-slate-900 dark:text-white">${isEn ? 'Next Lesson Widget' : 'Sıradaki Ders Widgeti'}</span>
          </div>
          <span class="text-[10.5px] font-mono font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">${activeOrNextSlot ? (activeOrNextSlot.time || '') : (isEn ? 'No more classes' : 'Ders bitti')}</span>
        </div>
        ${
          activeOrNextSlot
            ? `
          <div class="bg-white/60 dark:bg-slate-800/60 rounded-xl p-3 space-y-1">
            <div class="flex items-center justify-between gap-2">
              <span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">${escapeHtml(activeOrNextSlot.code || 'TIP')}</span>
              <span class="text-[11px] font-medium text-slate-500 dark:text-slate-400">${escapeHtml(activeOrNextSlot.location || 'Anfi')}</span>
            </div>
            <h4 class="text-sm font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(activeOrNextSlot.title || '')}</h4>
            ${activeOrNextSlot.instructor ? `<p class="text-xs text-slate-600 dark:text-slate-300 font-medium">${escapeHtml(activeOrNextSlot.instructor)}</p>` : ''}
          </div>
        `
            : `
          <div class="bg-white/60 dark:bg-slate-800/60 rounded-xl p-3 text-xs text-slate-600 dark:text-slate-300 font-medium text-center">
            ${isEn ? 'No upcoming classes scheduled for today.' : 'Bugün için planlanan başka ders bulunmuyor.'}
          </div>
        `
        }
      </div>

      <!-- Widget 3: Günün Yemekhane Menüsü Widgeti -->
      <div class="ios-glass rounded-2xl p-4 border border-amber-500/20 shadow-sm bg-gradient-to-br from-amber-500/5 via-transparent to-transparent space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-6 h-6 rounded-lg bg-amber-500 text-white flex items-center justify-center text-xs font-bold">🍽️</span>
            <span class="text-xs font-bold text-slate-900 dark:text-white">${isEn ? 'Cafeteria Menu Widget' : 'Yemekhane Menü Widgeti'}</span>
          </div>
          <span class="text-[10.5px] font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums">${mainDish && mainDish.calories ? mainDish.calories : (isEn ? 'Today' : 'Bugün')}</span>
        </div>
        <div class="bg-white/60 dark:bg-slate-800/60 rounded-xl p-3 space-y-1.5">
          ${foodListHtml}
        </div>
      </div>
    </div>
  `;

  document.getElementById('btnModalTriggerPrompt')?.addEventListener('click', () => {
    closeHomeWidgetsModal();
    window.setTimeout(() => {
      document.getElementById('btnOpenInstallModal')?.click();
    }, 200);
  });
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initHomeWidgets(): void {
  if (initialized) return;
  initialized = true;

  createHomeWidgetsModal();

  const injectSettingsLauncher = () => {
    const settingsCard = document.getElementById('settingsMenuCard');
    if (!settingsCard || document.getElementById('settingsHomeWidgetsRow')) return;

    const row = document.createElement('div');
    row.id = 'settingsHomeWidgetsRow';
    row.className = 'pt-2.5 border-t border-slate-200/60 dark:border-slate-800/80 flex items-center justify-between gap-2.5';
    row.innerHTML = `
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="w-8 h-8 rounded-2xl ios-pill-control flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM14 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-5zM14 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-5z"/></svg>
        </span>
        <div class="min-w-0">
          <p class="text-xs font-bold text-slate-900 dark:text-white truncate">Ana Ekran Widget Merkezi</p>
          <p class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">Tüm gün dersleri ve tek dokunuşla ekleme</p>
        </div>
      </div>
      <button id="btnOpenHomeWidgetsSettings" type="button" class="ios-press min-h-[44px] px-3.5 py-2 rounded-2xl bg-blue-500/15 hover:bg-blue-500/25 text-xs font-semibold text-blue-700 dark:text-blue-300 shrink-0 transition whitespace-nowrap">
        Aç
      </button>
    `;
    settingsCard.appendChild(row);
    row.querySelector('#btnOpenHomeWidgetsSettings')?.addEventListener('click', () => {
      document.getElementById('btnCloseSettingsMenu')?.click();
      window.setTimeout(() => openHomeWidgetsModal(), 140);
    });
  };

  window.setTimeout(injectSettingsLauncher, 300);

  window.__INONU_WIDGETS__ = {
    open: openHomeWidgetsModal,
    close: closeHomeWidgetsModal,
  };
}
