import { getBridge } from './bridge.ts';
import {
  clearAdminPollVoters,
  deleteExtraLesson,
  deleteLessonOverride,
  deleteLivePoll,
  deleteStudentFeedback,
  fetchAdminPollVoters,
  getAdminPollVoters,
  getBannerReadCount,
  getBannerRuntimeStatus,
  getLessonOverrideForSlot,
  getLiveStore,
  getMaintenanceStatus,
  getOverrideRuntimeStatus,
  isAdminPollVotersEndpointMissing,
  saveEmergencyBanner,
  saveExtraLesson,
  saveLessonOverride,
  saveLivePoll,
  saveLoginOnlyConfig,
  saveMaintenanceConfig,
  subscribeLiveStore,
  updateStudentFeedback,
  type BannerTone,
  type LoginOnlyConfig,
  type PollVoterRecord,
} from './liveStore.ts';
import { hashStudentId, normalizeStudentId } from '../studentAllowlist.ts';
import { renderRevealableStudentIdHtml } from './adminBiometricAndLock.ts';
import {
  renderAdminBulkBar,
  hideAdminBulkBar,
  createBulkCheckboxHtml,
} from './adminBulkBar.ts';
import {
  cancelAdminScheduledPush,
  deleteAdminPushHistory,
  deleteAdminPushSubscriber,
  fetchAdminPushStats,
  scheduleAdminPushBroadcast,
  sendAdminPushBroadcast,
  type AdminPushStats,
  type PushCategoryPrefs,
  type PushSubscriberItem,
} from './pushNotifications.ts';
import { refreshAdminAnalytics, type AppVisitorDoc } from './presenceAnalytics.ts';

let initialized = false;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isoToDmy(iso: string): string {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function dmyToIso(dmy: string): string {
  const m = String(dmy || '').match(/^(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return '';
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function formatFeedbackTime(ms: number): string {
  if (!ms) return '';
  try {
    const d = new Date(ms);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mm} ${hh}:${mi}`;
  } catch {
    return '';
  }
}

const FEEDBACK_CAT_STYLES: Record<string, string> = {
  'Ders / Program': 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  'Amfi / Lab': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  'Sınav': 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  'Öneri': 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  'Diğer': 'bg-slate-500/15 text-slate-600 dark:text-slate-300',
};

const EXTRA_PANE_IDS: Record<string, string> = {
  'extras-feedback': 'adminPaneExtrasFeedback',
  'extras-polls': 'adminPaneExtrasPolls',
  'extras-overrides': 'adminPaneExtrasOverrides',
  'extras-extra-lessons': 'adminPaneExtrasExtraLessons',
  'extras-banner': 'adminPaneExtrasBanner',
  'extras-push': 'adminPaneExtrasPush',
};

function replayExtraPaneEnter(el: HTMLElement | null, dir: string): void {
  if (!el) return;
  el.classList.remove('admin-pane-enter', 'admin-pane-enter-right', 'admin-pane-enter-left');
  void el.offsetWidth;
  if (dir === 'right') el.classList.add('admin-pane-enter-right');
  else if (dir === 'left') el.classList.add('admin-pane-enter-left');
  else el.classList.add('admin-pane-enter');
}

export function initAdminExtras(): void {
  if (initialized) return;
  initialized = true;

  const hubEl = document.getElementById('adminPaneHub');
  const scrollBody = document.getElementById('adminModalScrollBody');
  if (!hubEl || !scrollBody) return;

  // 1) Inject iOS Settings Group into #adminPaneHub
  if (!document.getElementById('adminHubGroupExtras')) {
    const groupWrap = document.createElement('div');
    groupWrap.id = 'adminHubGroupExtras';
    groupWrap.className = 'space-y-2';
    groupWrap.innerHTML = `
      <span id="lblAdminHubGroupExtras" class="block px-1 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Canlı Araçlar</span>
      <div class="admin-glass-section overflow-hidden">
        <button type="button" data-admin-hub-open="extras-feedback" class="admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left">
          <span class="w-9 h-9 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"/></svg>
          </span>
          <div class="min-w-0 flex-1">
            <span id="lblHubExtrasFeedback" class="block text-sm font-bold text-slate-900 dark:text-white leading-tight">Temsilciye İlet Kutusu</span>
            <span id="subHubExtrasFeedback" class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Anonim öğrenci istek ve şikayetleri</span>
          </div>
          <span id="countHubFeedback" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 tabular-nums shrink-0">0</span>
          <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </button>

        <button type="button" data-admin-hub-open="extras-polls" class="admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left">
          <span class="w-9 h-9 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg>
          </span>
          <div class="min-w-0 flex-1">
            <span id="lblHubExtrasPolls" class="block text-sm font-bold text-slate-900 dark:text-white leading-tight">Canlı Anketler</span>
            <span id="subHubExtrasPolls" class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Sınıf içi hızlı oylama başlat</span>
          </div>
          <span id="countHubPolls" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 tabular-nums shrink-0">0</span>
          <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </button>

        <button type="button" data-admin-hub-open="extras-overrides" class="admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left">
          <span class="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>
          </span>
          <div class="min-w-0 flex-1">
            <span id="lblHubExtrasOverrides" class="block text-sm font-bold text-slate-900 dark:text-white leading-tight">Ders Saati / Amfi Değişikliği</span>
            <span id="subHubExtrasOverrides" class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Saat, derslik veya hoca güncelle</span>
          </div>
          <span id="countHubOverrides" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/12 text-amber-700 dark:text-amber-300 tabular-nums shrink-0">0</span>
          <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </button>

        <button type="button" data-admin-hub-open="extras-extra-lessons" class="admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left">
          <span class="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg>
          </span>
          <div class="min-w-0 flex-1">
            <span id="lblHubExtrasExtraLessons" class="block text-sm font-bold text-slate-900 dark:text-white leading-tight">Ek / Telafi Ders Ekle</span>
            <span id="subHubExtrasExtraLessons" class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Seçili güne yeni ders ekle</span>
          </div>
          <span id="countHubExtraLessons" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 tabular-nums shrink-0">0</span>
          <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </button>

        <button type="button" data-admin-hub-open="extras-banner" class="admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left">
          <span class="w-9 h-9 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
          </span>
          <div class="min-w-0 flex-1">
            <span id="lblHubExtrasBanner" class="block text-sm font-bold text-slate-900 dark:text-white leading-tight">Acil / Bakım Bannerı</span>
            <span id="subHubExtrasBanner" class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Kaldırılamaz sabit acil şerit</span>
          </div>
          <span id="statusHubBanner" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-500/12 text-slate-500 dark:text-slate-300 shrink-0">Kapalı</span>
          <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
    `;
    const auditGroup = document.getElementById('adminHubGroupAuditOnly');
    if (auditGroup && auditGroup.parentElement === hubEl) {
      hubEl.insertBefore(groupWrap, auditGroup);
    } else {
      hubEl.appendChild(groupWrap);
    }

    groupWrap.querySelectorAll<HTMLButtonElement>('[data-admin-hub-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-admin-hub-open') || '';
        getBridge()?.switchAdminTab(key, true);
      });
    });
  }

  // 2) Mount the 5 Admin Panes inside #adminModalScrollBody (identical to native Admin panes)
  const panesWrapper = document.createElement('div');
  panesWrapper.innerHTML = `
    <!-- PANE: ANONİM TEMSİLCİYE İLET KUTUSU (#1) -->
    <div id="adminPaneExtrasFeedback" class="hidden space-y-4">
      <div class="admin-glass-section p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Anonim İstek &amp; Şikayetler</h4>
          <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Öğrencilerden kimlik bilgisi olmadan gelen iletiler</p>
        </div>
        <div id="adminFbFilterSeg" class="segmented-pill-bar ios-pill-control p-0.5 rounded-full inline-flex items-center text-[11px]">
          <div class="segmented-pill-indicator"></div>
          <button type="button" data-fb-filter="all" class="px-3 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors">Tümü</button>
          <button type="button" data-fb-filter="pending" class="px-3 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">Bekleyen</button>
          <button type="button" data-fb-filter="resolved" class="px-3 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">Çözülen</button>
        </div>
      </div>
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 px-1">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Gelen İletiler</h4>
          <button id="btnBulkFbToggle" type="button" class="admin-bulk-toggle-btn ios-press px-2.5 py-0.5 rounded-full ios-pill-control text-[10.5px] font-bold transition">Seç</button>
        </div>
        <div id="adminFeedbackList" class="space-y-2.5"></div>
      </div>
    </div>

    <!-- PANE: CANLI ANKETLER -->
    <div id="adminPaneExtrasPolls" class="hidden space-y-4">
      <form id="adminPollForm" autocomplete="off" class="admin-glass-section p-3.5 sm:p-4 space-y-3" novalidate>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Yeni Canlı Anket</h4>
          <div id="adminPollProgSeg" class="segmented-pill-bar ios-pill-control p-0.5 rounded-full inline-flex items-center text-[11px]">
            <div class="segmented-pill-indicator"></div>
            <button type="button" data-poll-prog="" class="px-3 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors">Tümü</button>
            <button type="button" data-poll-prog="tr" class="px-3 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">TR</button>
            <button type="button" data-poll-prog="en" class="px-3 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">EN</button>
          </div>
        </div>
        <input id="adminPollQuestionInput" type="text" maxlength="200" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Anket sorusu (örn. Telafi dersi hangi gün olsun?)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
        <div id="adminPollOptionsWrap" class="space-y-2">
          <input type="text" maxlength="80" data-poll-opt-inp autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Seçenek 1" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
          <input type="text" maxlength="80" data-poll-opt-inp autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Seçenek 2 (opsiyonel)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
          <input type="text" maxlength="80" data-poll-opt-inp autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Seçenek 3 (opsiyonel)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
        </div>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="btnAdminPollLoginOnly" type="button" role="switch" aria-checked="false" class="ios-toggle-switch shrink-0" aria-label="Sadece giriş yapan öğrenciler görebilsin">
              <span class="ios-toggle-knob"></span>
            </button>
            <div class="min-w-0">
              <span class="block text-[11.5px] font-bold text-slate-800 dark:text-slate-100 leading-tight">Sadece giriş yapan öğrenciler</span>
              <span class="block text-[10px] font-medium text-slate-500 dark:text-slate-400">Misafir ziyaretçiler bu anketi görmez</span>
            </div>
          </div>
          <button id="btnAdminPollAddOpt" type="button" class="ios-press min-h-[32px] px-3 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-600 dark:text-slate-300 shrink-0">+ Seçenek Ekle</button>
        </div>
        <button type="submit" class="ios-press vibrant-cta-btn w-full min-h-[42px] py-2.5 rounded-2xl text-xs sm:text-sm font-semibold transition">Anketi Yayınla</button>
      </form>
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 px-1">
          <div class="flex items-center gap-2">
            <h4 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Aktif &amp; Geçmiş Anketler</h4>
            <button id="btnBulkPollToggle" type="button" class="admin-bulk-toggle-btn ios-press px-2.5 py-0.5 rounded-full ios-pill-control text-[10.5px] font-bold transition">Seç</button>
          </div>
          <button id="btnAdminPollsExportCsv" type="button" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-blue-600 dark:text-blue-400">CSV İndir</button>
        </div>
        <div id="adminPollsStatusFilterChips" class="admin-status-filter-row flex items-center gap-1.5 flex-wrap px-0.5">
          <button type="button" data-poll-status-filter="all" class="admin-status-chip is-active ios-press">Tümü</button>
          <button type="button" data-poll-status-filter="active" class="admin-status-chip ios-press">Aktif</button>
          <button type="button" data-poll-status-filter="expired" class="admin-status-chip ios-press">Kapalı</button>
        </div>
        <div id="adminPollsList" class="space-y-2"></div>
      </div>
    </div>

    <!-- PANE: DERS SAATİ / AMFİ DEĞİŞİKLİĞİ -->
    <div id="adminPaneExtrasOverrides" class="hidden space-y-4">
      <form id="adminOverrideForm" autocomplete="off" class="admin-glass-section relative z-30 overflow-visible p-3.5 sm:p-4 space-y-3" novalidate>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Saat / Amfi / Hoca Değiştir</h4>
          <div id="adminOvProgSeg" class="segmented-pill-bar ios-pill-control p-0.5 rounded-full inline-flex items-center text-[11px]">
            <div class="segmented-pill-indicator"></div>
            <button type="button" data-ov-prog="tr" class="px-3 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors">TR</button>
            <button type="button" data-ov-prog="en" class="px-3 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">EN</button>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <input id="adminOvDateInput" type="hidden" value="" />
            <button id="btnAdminOvDateTrigger" type="button" class="ios-press w-full ios-pill-control hover:bg-slate-500/15 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 transition">
              <span class="flex items-center gap-2 min-w-0">
                <svg class="w-4 h-4 text-amber-500 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                <span id="lblAdminOvDate" class="truncate tabular-nums">Tarih Seç</span>
              </span>
              <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
            </button>
          </div>
          <div class="relative z-30">
            <input id="adminOvSlotInput" type="hidden" value="" />
            <button id="btnAdminOvSlotTrigger" type="button" aria-expanded="false" class="ios-press w-full ios-pill-control hover:bg-slate-500/15 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40 transition">
              <span id="lblAdminOvSlot" class="truncate">Ders Saati Seç</span>
              <svg id="iconAdminOvSlotChevron" class="w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
            </button>
            <div id="adminOvSlotPickerPanel" class="admin-in-site-picker hidden">
              <div id="adminOvSlotOptions" class="max-h-56 overflow-y-auto p-1.5 space-y-1"></div>
            </div>
          </div>
        </div>
        <div class="ios-pill-control rounded-2xl p-2 flex items-center justify-between gap-2">
          <input id="adminOvNewDateInput" type="hidden" value="" />
          <button id="btnAdminOvNewDateTrigger" type="button" class="ios-press flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200">
            <span class="flex items-center gap-1.5 min-w-0">
              <svg class="w-4 h-4 text-amber-500 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>
              <span class="text-slate-500 dark:text-slate-400 shrink-0">Yeni Gün:</span>
              <span id="lblAdminOvNewDate" class="truncate tabular-nums text-amber-700 dark:text-amber-300">Aynı gün (opsiyonel)</span>
            </span>
          </button>
          <button id="btnAdminOvClearNewDate" type="button" class="hidden ios-press px-2.5 py-1 rounded-full bg-rose-500/12 text-rose-600 dark:text-rose-400 text-[10.5px] font-bold shrink-0">Aynı Gün</button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input id="adminOvTimeInput" type="text" maxlength="32" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Yeni Saat (örn. 14.00-14.50)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40" />
          <input id="adminOvLocationInput" type="text" maxlength="120" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Yeni Amfi / Yer (örn. Amfi 2)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40" />
        </div>
        <input id="adminOvInstructorInput" type="text" maxlength="140" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Yeni Öğretim Üyesi (opsiyonel)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40" />
        <input id="adminOvNoteInput" type="text" maxlength="200" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Kısa not (örn. Derslik değişikliği)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40" />
        <div class="ios-pill-control rounded-2xl p-2.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Zamanlama (Opsiyonel)</span>
            <button id="btnAdminOvClearSched" type="button" class="ios-press text-[10.5px] font-semibold text-slate-500 hover:text-rose-500">Temizle</button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            <button id="btnAdminOvStartTrigger" type="button" class="ios-press w-full ios-pill-control rounded-xl px-2.5 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              <span class="text-slate-400">Başlangıç:</span>
              <span id="lblAdminOvStart" class="tabular-nums truncate">Hemen</span>
            </button>
            <button id="btnAdminOvEndTrigger" type="button" class="ios-press w-full ios-pill-control rounded-xl px-2.5 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              <span class="text-slate-400">Bitiş:</span>
              <span id="lblAdminOvEnd" class="tabular-nums truncate">Süresiz</span>
            </button>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <button type="button" data-ov-preset="tomorrow8" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">Yarın 08:00</button>
            <button type="button" data-ov-preset="plus24h" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">+24 saat</button>
            <button type="button" data-ov-preset="fri18" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">Cuma 18:00 bitiş</button>
          </div>
        </div>
        <button type="submit" class="ios-press vibrant-cta-amber w-full min-h-[42px] py-2.5 rounded-2xl text-xs sm:text-sm font-semibold transition">Değişikliği Kaydet</button>
      </form>
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 px-1">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Kayıtlı Değişiklikler</h4>
          <button id="btnBulkOvToggle" type="button" class="admin-bulk-toggle-btn ios-press px-2.5 py-0.5 rounded-full ios-pill-control text-[10.5px] font-bold transition">Seç</button>
        </div>
        <div id="adminOvStatusFilterChips" class="admin-status-filter-row flex items-center gap-1.5 flex-wrap px-0.5">
          <button type="button" data-ov-status-filter="all" class="admin-status-chip is-active ios-press">Tümü</button>
          <button type="button" data-ov-status-filter="active" class="admin-status-chip ios-press">Aktif</button>
          <button type="button" data-ov-status-filter="expired" class="admin-status-chip ios-press">Süresi Dolan</button>
        </div>
        <div id="adminOverridesList" class="space-y-2"></div>
      </div>
    </div>

    <!-- PANE: EK / TELAFİ DERS EKLEME -->
    <div id="adminPaneExtrasExtraLessons" class="hidden space-y-4">
      <form id="adminExtraLessonForm" autocomplete="off" class="admin-glass-section p-3.5 sm:p-4 space-y-3" novalidate>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Ek / Telafi Ders Ekle</h4>
          <div id="adminExProgSeg" class="segmented-pill-bar ios-pill-control p-0.5 rounded-full inline-flex items-center text-[11px]">
            <div class="segmented-pill-indicator"></div>
            <button type="button" data-ex-prog="tr" class="px-3 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors">TR</button>
            <button type="button" data-ex-prog="en" class="px-3 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">EN</button>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <input id="adminExDateInput" type="hidden" value="" />
            <button id="btnAdminExDateTrigger" type="button" class="ios-press w-full ios-pill-control hover:bg-slate-500/15 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 transition">
              <span class="flex items-center gap-2 min-w-0">
                <svg class="w-4 h-4 text-emerald-500 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                <span id="lblAdminExDate" class="truncate tabular-nums">Tarih Seç</span>
              </span>
              <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
            </button>
          </div>
          <input id="adminExTimeInput" type="text" maxlength="32" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Saat (örn. 16.00-16.50)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
        </div>
        <input id="adminExTitleInput" type="text" maxlength="160" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Ders Adı (örn. Anatomi Telafi Dersi)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input id="adminExLocationInput" type="text" maxlength="120" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Amfi / Derslik (örn. Amfi 1)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
          <input id="adminExInstructorInput" type="text" maxlength="140" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Öğretim Üyesi (opsiyonel)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
        </div>
        <input id="adminExNoteInput" type="text" maxlength="200" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Açıklama / Not (opsiyonel)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
        <button type="submit" class="ios-press vibrant-cta-emerald w-full min-h-[42px] py-2.5 rounded-2xl text-xs sm:text-sm font-semibold transition">Ek Dersi Kaydet</button>
      </form>
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 px-1">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Eklenen Telafi / Ek Dersler</h4>
          <button id="btnBulkExToggle" type="button" class="admin-bulk-toggle-btn ios-press px-2.5 py-0.5 rounded-full ios-pill-control text-[10.5px] font-bold transition">Seç</button>
        </div>
        <div id="adminExtraLessonsList" class="space-y-2"></div>
      </div>
    </div>

    <!-- PANE: ACİL / BAKIM BANNERI -->
    <div id="adminPaneExtrasBanner" class="hidden space-y-4">
      <form id="adminBannerForm" autocomplete="off" class="admin-glass-section p-3.5 sm:p-4 space-y-3" novalidate>
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Site Üstü Acil / Bakım Bannerı</h4>
              <span id="adminBannerReadStatBadge" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 tabular-nums shrink-0">
                <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                <span id="adminBannerReadStatText">0 okunma</span>
              </span>
            </div>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Aktif edildiğinde tüm öğrencilerin ekranının en üstünde sabit görünür ve öğrenci tarafından kapatılamaz.</p>
          </div>
          <button id="btnAdminBannerToggle" type="button" role="switch" aria-checked="false" class="ios-toggle-switch shrink-0">
            <span class="ios-toggle-knob"></span>
          </button>
        </div>
        <div id="adminBannerToneSeg" class="segmented-pill-bar ios-pill-control p-0.5 rounded-full inline-flex items-center text-[11px]">
          <div class="segmented-pill-indicator"></div>
          <button type="button" data-banner-tone="urgent" class="px-3 py-1.5 rounded-full font-semibold text-slate-900 dark:text-white transition-colors">Acil</button>
          <button type="button" data-banner-tone="warn" class="px-3 py-1.5 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">Uyarı</button>
          <button type="button" data-banner-tone="info" class="px-3 py-1.5 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors">Bilgi</button>
        </div>
        <textarea id="adminBannerTextInput" rows="3" maxlength="280" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Banner mesajı (örn. Bugün 13.30 sonrası dersler Amfi 2'ye alınmıştır!)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40"></textarea>
        <div class="ios-pill-control rounded-2xl p-2.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">İleri Tarihli Yayın / Otomatik Kaldırma</span>
            <button id="btnAdminBannerClearSched" type="button" class="ios-press text-[10.5px] font-semibold text-slate-500 hover:text-rose-500">Temizle</button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            <button id="btnAdminBannerStartTrigger" type="button" class="ios-press w-full ios-pill-control rounded-xl px-2.5 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              <span class="text-slate-400">Başlangıç:</span>
              <span id="lblAdminBannerStart" class="tabular-nums truncate">Hemen</span>
            </button>
            <button id="btnAdminBannerEndTrigger" type="button" class="ios-press w-full ios-pill-control rounded-xl px-2.5 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              <span class="text-slate-400">Bitiş:</span>
              <span id="lblAdminBannerEnd" class="tabular-nums truncate">Süresiz</span>
            </button>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <button type="button" data-banner-preset="tomorrow8" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">Yarın 08:00</button>
            <button type="button" data-banner-preset="plus24h" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">+24 saat</button>
            <button type="button" data-banner-preset="fri18" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">Cuma 18:00 bitiş</button>
          </div>
        </div>
        <button type="submit" class="ios-press vibrant-cta-rose w-full min-h-[42px] py-2.5 rounded-2xl text-xs sm:text-sm font-semibold transition">Bannerı Güncelle</button>
      </form>
    </div>

    <!-- PANE: ANLIK BİLDİRİM GÖNDER (SADECE ANA YÖNETİCİ) -->
    <div id="adminPaneExtrasPush" class="hidden space-y-4">
      <div class="admin-glass-section p-3.5 sm:p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Abone Cihazlar &amp; Durum</h4>
            <p id="adminPushStatsLine" class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Yükleniyor...</p>
          </div>
          <button id="btnAdminPushRefresh" type="button" class="ios-press px-2.5 py-1.5 rounded-xl ios-pill-control text-[11px] font-semibold text-slate-700 dark:text-slate-200 shrink-0">Yenile</button>
        </div>
        <div id="adminPushVapidWarn" class="hidden rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
          Cloudflare Worker kodunuz henüz güncel değil. Güncel Worker kodunu yüklediğinizde bildirim anahtarları otomatik olarak oluşturulur, ek ayar gerekmez.
        </div>

        <div class="flex items-center gap-1.5">
          <button id="btnAdminPushTabSub" type="button" class="ios-press flex-1 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-blue-600 text-white transition">Açanlar (<span id="adminPushSubCountBadge">0</span>)</button>
          <button id="btnAdminPushTabUnsub" type="button" class="ios-press flex-1 px-3 py-1.5 rounded-xl text-[11px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition">Açmayanlar (<span id="adminPushUnsubCountBadge">0</span>)</button>
        </div>

        <input id="adminPushSubSearch" type="search" autocomplete="off" placeholder="İsim, son 4 hane, cihaz veya cihaz kodu ara..." class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />

        <div id="adminPushSubList" class="space-y-1.5 max-h-60 overflow-y-auto overscroll-contain pr-0.5"></div>
      </div>

      <form id="adminPushForm" autocomplete="off" class="admin-glass-section p-3.5 sm:p-4 space-y-3" novalidate>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Yeni Bildirim Gönder</h4>
          <div class="flex items-center gap-1">
            <button id="btnAdminPushModeAll" type="button" class="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-600 text-white transition">Toplu</button>
            <button id="btnAdminPushModeDirect" type="button" class="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition">Kişiye Özel</button>
          </div>
        </div>

        <div id="adminPushDirectBox" class="hidden rounded-2xl ios-pill-control p-2.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">Seçili Alıcılar</span>
            <button id="btnAdminPushClearDirect" type="button" class="ios-press text-[10.5px] font-semibold text-rose-500 hover:underline">Temizle</button>
          </div>
          <div id="adminPushDirectChips" class="flex flex-wrap gap-1.5"></div>
        </div>

        <input id="adminPushTitleInput" type="text" maxlength="100" required placeholder="Başlık (örn. Ders Saati Değişikliği)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
        <textarea id="adminPushBodyInput" rows="3" maxlength="280" required placeholder="Bildirim mesajı (örn. Bugünkü 14:30 Anatomi dersi Amfi 2'ye alınmıştır.)" class="w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40"></textarea>

        <div id="adminPushBulkFilters" class="space-y-2">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1 px-0.5">Kategori</label>
              <select id="adminPushCategorySelect" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-none">
                <option value="custom">Genel Bildirim</option>
                <option value="announcements">Duyuru</option>
                <option value="cancellations">Ders İptali (Yüksek Öncelik)</option>
                <option value="overrides">Saat / Amfi Değişikliği</option>
                <option value="polls">Canlı Anket</option>
              </select>
            </div>
            <div>
              <label class="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1 px-0.5">Hedef Program</label>
              <select id="adminPushProgSelect" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-none">
                <option value="">Tümü (TR + EN)</option>
                <option value="tr">Sadece Türkçe (TR)</option>
                <option value="en">Sadece İngilizce (EN)</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1 px-0.5">MBU Grubu</label>
              <select id="adminPushMbuSelect" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-none">
                <option value="">Tüm Gruplar</option>
                <option value="I">Grup I</option>
                <option value="II">Grup II</option>
                <option value="III">Grup III</option>
                <option value="IV">Grup IV</option>
                <option value="V">Grup V</option>
              </select>
            </div>
            <div>
              <label class="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1 px-0.5">Lab Grubu</label>
              <select id="adminPushLabSelect" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-none">
                <option value="">Tüm Lablar</option>
                <option value="1">Lab 1 (1A + 1B)</option>
                <option value="1A">Lab 1A</option>
                <option value="1B">Lab 1B</option>
                <option value="2">Lab 2 (2A + 2B)</option>
                <option value="2A">Lab 2A</option>
                <option value="2B">Lab 2B</option>
              </select>
            </div>
          </div>
        </div>

        <div class="rounded-2xl ios-pill-control p-2.5 space-y-2">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Gönderim Zamanı</span>
            <div class="flex items-center gap-1">
              <button id="btnAdminPushTimeNow" type="button" class="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-600 text-white transition">Şimdi</button>
              <button id="btnAdminPushTimeSched" type="button" class="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition">Planla</button>
            </div>
          </div>
          <div id="adminPushScheduleBox" class="hidden space-y-2 pt-1">
            <input id="adminPushScheduleInput" type="hidden" value="" />
            <button id="btnAdminPushSchedulePicker" type="button" class="ios-press w-full ios-pill-control rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-500/10 transition">
              <span class="inline-flex items-center gap-2 min-w-0">
                <svg class="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                <span id="adminPushScheduleDisplay" class="text-xs font-bold text-slate-900 dark:text-white truncate tabular-nums">Tarih ve saat seç...</span>
              </span>
              <span class="text-[10.5px] font-bold text-blue-600 dark:text-blue-400 shrink-0">Seç</span>
            </button>
            <div class="grid grid-cols-3 gap-1.5">
              <button type="button" data-push-sched-preset="tom-0815" class="ios-press w-full py-1.5 rounded-full bg-blue-500/12 text-blue-700 dark:text-blue-300 text-[10.5px] font-semibold text-center hover:bg-blue-500/20 transition">Yarın 08:15</button>
              <button type="button" data-push-sched-preset="tonight-2100" class="ios-press w-full py-1.5 rounded-full bg-blue-500/12 text-blue-700 dark:text-blue-300 text-[10.5px] font-semibold text-center hover:bg-blue-500/20 transition">Bu Akşam 21:00</button>
              <button type="button" data-push-sched-preset="plus-1h" class="ios-press w-full py-1.5 rounded-full bg-blue-500/12 text-blue-700 dark:text-blue-300 text-[10.5px] font-semibold text-center hover:bg-blue-500/20 transition">+1 Saat</button>
            </div>
            <p class="text-[10px] text-slate-500 dark:text-slate-400 leading-snug text-center">Planlanan bildirimler zamanı geldiğinde Cloudflare Worker tarafından otomatik gönderilir.</p>
          </div>
        </div>

        <button id="btnAdminPushSubmit" type="submit" class="ios-press vibrant-cta-blue w-full min-h-[42px] py-2.5 rounded-2xl text-xs sm:text-sm font-semibold transition">Bildirimi Gönder</button>
      </form>

      <div id="adminPushScheduledWrap" class="hidden space-y-2">
        <div class="flex items-center justify-between gap-2 px-1">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">Planlanmış Bildirimler (<span id="adminPushScheduledCount">0</span>)</h4>
        </div>
        <div id="adminPushScheduledList" class="space-y-2"></div>
      </div>

      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2 px-1">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Son Gönderimler</h4>
          <button id="btnAdminPushClearHistory" type="button" class="hidden ios-press text-[11px] font-semibold text-rose-500 hover:underline">Geçmişi Temizle</button>
        </div>
        <div id="adminPushHistoryList" class="space-y-2"></div>
      </div>
    </div>
  `;
  while (panesWrapper.firstElementChild) {
    scrollBody.appendChild(panesWrapper.firstElementChild);
  }

  // ==================== IN-SITE SEGMENTED CONTROLS STATE (GLIDING NATIVE INDICATOR) ====================
  let pollProgDraft: '' | 'tr' | 'en' = '';
  let ovProgDraft: 'tr' | 'en' = 'tr';
  let exProgDraft: 'tr' | 'en' = 'tr';
  let fbFilterDraft: 'all' | 'pending' | 'resolved' = 'all';

  const positionSegIndicator = (wrap: HTMLElement, activeBtn: HTMLButtonElement | null) => {
    const ind = wrap.querySelector<HTMLElement>('.segmented-pill-indicator');
    if (!ind || !activeBtn) return;
    if (activeBtn.offsetWidth <= 0) {
      requestAnimationFrame(() => {
        if (activeBtn.offsetWidth > 0) {
          ind.style.width = `${activeBtn.offsetWidth}px`;
          ind.style.height = `${activeBtn.offsetHeight}px`;
          ind.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0)`;
        }
      });
      return;
    }
    ind.style.width = `${activeBtn.offsetWidth}px`;
    ind.style.height = `${activeBtn.offsetHeight}px`;
    ind.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0)`;
  };

  const setSegActive = (containerId: string, attr: string, value: string) => {
    const wrap = document.getElementById(containerId);
    if (!wrap) return;
    let activeBtn: HTMLButtonElement | null = null;
    wrap.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach((btn) => {
      const isMatch = btn.getAttribute(attr) === value;
      btn.classList.toggle('is-active', isMatch);
      btn.classList.toggle('font-semibold', isMatch);
      btn.classList.toggle('text-slate-900', isMatch);
      btn.classList.toggle('dark:text-white', isMatch);
      btn.classList.toggle('font-medium', !isMatch);
      btn.classList.toggle('text-slate-600', !isMatch);
      btn.classList.toggle('dark:text-slate-300', !isMatch);
      if (isMatch) activeBtn = btn;
    });
    positionSegIndicator(wrap, activeBtn);
  };

  const syncExtrasHubLabels = () => {
    const isEn = getBridge()?.getState().lang === 'en';
    const setTxt = (id: string, tr: string, en: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = isEn ? en : tr;
    };
    setTxt('lblAdminHubGroupExtras', 'Canlı Araçlar', 'Live Tools');
    setTxt('lblHubExtrasFeedback', 'Temsilciye İlet Kutusu', 'Student Inbox');
    setTxt('subHubExtrasFeedback', 'Anonim öğrenci istek ve şikayetleri', 'Anonymous student requests & notes');
    setTxt('lblHubExtrasPolls', 'Canlı Anketler', 'Live Polls');
    setTxt('subHubExtrasPolls', 'Sınıf içi hızlı oylama başlat', 'Launch quick class polls');
    setTxt('lblHubExtrasOverrides', 'Ders Saati / Amfi Değişikliği', 'Time / Room Overrides');
    setTxt('subHubExtrasOverrides', 'Saat, derslik veya hoca güncelle', 'Update time, lecture hall or instructor');
    setTxt('lblHubExtrasExtraLessons', 'Ek / Telafi Ders Ekle', 'Add Extra / Makeup Class');
    setTxt('subHubExtrasExtraLessons', 'Seçili güne yeni ders ekle', 'Add a new lesson to a chosen date');
    setTxt('lblHubExtrasBanner', 'Acil / Bakım Bannerı', 'Urgent / Notice Banner');
    setTxt('subHubExtrasBanner', 'Kaldırılamaz sabit acil şerit', 'Pinned top notice bar for all students');
  };
  syncExtrasHubLabels();
  window.addEventListener('inonu-ui-sync', syncExtrasHubLabels);
  window.addEventListener('resize', () => {
    setSegActive('adminFbFilterSeg', 'data-fb-filter', fbFilterDraft);
    setSegActive('adminPollProgSeg', 'data-poll-prog', pollProgDraft);
    setSegActive('adminOvProgSeg', 'data-ov-prog', ovProgDraft);
    setSegActive('adminExProgSeg', 'data-ex-prog', exProgDraft);
    const activeBannerTone =
      document.querySelector<HTMLButtonElement>('#adminBannerToneSeg [data-banner-tone].is-active')?.getAttribute('data-banner-tone') || 'urgent';
    setSegActive('adminBannerToneSeg', 'data-banner-tone', activeBannerTone);
  });

  document.getElementById('adminPollProgSeg')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-poll-prog]');
    if (!btn) return;
    const val = btn.getAttribute('data-poll-prog') || '';
    pollProgDraft = val === 'tr' || val === 'en' ? val : '';
    setSegActive('adminPollProgSeg', 'data-poll-prog', pollProgDraft);
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('adminFbFilterSeg')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-fb-filter]');
    if (!btn) return;
    const val = btn.getAttribute('data-fb-filter');
    fbFilterDraft = val === 'pending' || val === 'resolved' ? val : 'all';
    setSegActive('adminFbFilterSeg', 'data-fb-filter', fbFilterDraft);
    getBridge()?.triggerHaptic('selection');
    renderAdminLists();
  });

  // ==================== OVERRIDE DATE + IN-SITE SLOT PICKER ====================
  const ovDateInp = document.getElementById('adminOvDateInput') as HTMLInputElement;
  const ovDateLbl = document.getElementById('lblAdminOvDate')!;
  const ovSlotInp = document.getElementById('adminOvSlotInput') as HTMLInputElement;
  const ovSlotLbl = document.getElementById('lblAdminOvSlot')!;
  const ovSlotTrigger = document.getElementById('btnAdminOvSlotTrigger') as HTMLButtonElement;
  const ovSlotChevron = document.getElementById('iconAdminOvSlotChevron')!;
  const ovSlotPanel = document.getElementById('adminOvSlotPickerPanel')!;
  const ovSlotOptionsEl = document.getElementById('adminOvSlotOptions')!;
  const ovTimeInp = document.getElementById('adminOvTimeInput') as HTMLInputElement;
  const ovLocInp = document.getElementById('adminOvLocationInput') as HTMLInputElement;
  const ovInstInp = document.getElementById('adminOvInstructorInput') as HTMLInputElement;
  const ovNoteInp = document.getElementById('adminOvNoteInput') as HTMLInputElement;

  const setOvSlotPickerOpen = (open: boolean) => {
    const wasOpen = !ovSlotPanel.classList.contains('hidden');
    ovSlotPanel.classList.toggle('hidden', !open);
    ovSlotTrigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    ovSlotChevron.style.transform = open ? 'rotate(180deg)' : '';
    if (open) {
      ovSlotPanel.classList.remove('admin-dropdown-enter');
      void ovSlotPanel.offsetWidth;
      ovSlotPanel.classList.add('admin-dropdown-enter');
    }
    if (wasOpen !== open) {
      window.__INONU_BACK_NAV__?.sync(open ? 'open' : 'close');
    }
  };

  ovSlotTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = ovSlotPanel.classList.contains('hidden');
    setOvSlotPickerOpen(isHidden);
    getBridge()?.triggerHaptic('selection');
  });

  document.addEventListener('click', (e) => {
    if (ovSlotPanel.classList.contains('hidden')) return;
    const t = e.target as HTMLElement;
    if (!t.closest('#adminOvSlotPickerPanel') && !t.closest('#btnAdminOvSlotTrigger')) {
      setOvSlotPickerOpen(false);
    }
  });

  let ovStartAtDraft = 0;
  let ovEndAtDraft = 0;
  const ovStartLbl = document.getElementById('lblAdminOvStart');
  const ovEndLbl = document.getElementById('lblAdminOvEnd');

  const formatQuickDt = (ms: number): string => {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  const toQuickLocalIso = (ms: number): string => {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  const computeQuickPresetRange = (preset: string): { startAtMs?: number; endAtMs?: number } => {
    const now = new Date();
    if (preset === 'tomorrow8') {
      const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0, 0);
      return { startAtMs: t.getTime() };
    }
    if (preset === 'plus24h') {
      return { endAtMs: Date.now() + 24 * 60 * 60 * 1000 };
    }
    if (preset === 'fri18') {
      const day = now.getDay();
      let diff = (5 - day + 7) % 7;
      if (diff === 0 && now.getHours() >= 18) diff = 7;
      const fri = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff, 18, 0, 0, 0);
      return { endAtMs: fri.getTime() };
    }
    return {};
  };

  const renderOvScheduleLabels = () => {
    if (ovStartLbl) ovStartLbl.textContent = ovStartAtDraft > 0 ? formatQuickDt(ovStartAtDraft) : 'Hemen';
    if (ovEndLbl) ovEndLbl.textContent = ovEndAtDraft > 0 ? formatQuickDt(ovEndAtDraft) : 'Süresiz';
  };

  document.getElementById('btnAdminOvStartTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Değişiklik Başlangıç Zamanı',
      initialValue: toQuickLocalIso(ovStartAtDraft || Date.now()),
      onApply: (val) => {
        const ms = val ? new Date(val).getTime() : 0;
        ovStartAtDraft = Number.isFinite(ms) ? ms : 0;
        renderOvScheduleLabels();
      },
    });
  });

  document.getElementById('btnAdminOvEndTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Değişiklik Otomatik Bitiş Zamanı',
      initialValue: toQuickLocalIso(ovEndAtDraft || Date.now() + 24 * 3600 * 1000),
      onApply: (val) => {
        const ms = val ? new Date(val).getTime() : 0;
        ovEndAtDraft = Number.isFinite(ms) ? ms : 0;
        renderOvScheduleLabels();
      },
    });
  });

  document.getElementById('btnAdminOvClearSched')?.addEventListener('click', () => {
    ovStartAtDraft = 0;
    ovEndAtDraft = 0;
    renderOvScheduleLabels();
    getBridge()?.triggerHaptic('selection');
  });

  document.querySelectorAll<HTMLButtonElement>('[data-ov-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = computeQuickPresetRange(btn.dataset.ovPreset || '');
      if (r.startAtMs !== undefined) ovStartAtDraft = r.startAtMs;
      if (r.endAtMs !== undefined) ovEndAtDraft = r.endAtMs;
      renderOvScheduleLabels();
      getBridge()?.triggerHaptic('selection');
    });
  });

  const ovNewDateInp = document.getElementById('adminOvNewDateInput') as HTMLInputElement;
  const ovNewDateLbl = document.getElementById('lblAdminOvNewDate');
  const ovClearNewDateBtn = document.getElementById('btnAdminOvClearNewDate');

  const renderOvNewDateLabel = () => {
    const val = (ovNewDateInp?.value || '').trim();
    const isMoved = Boolean(val && val !== ovDateInp.value);
    if (ovNewDateLbl) {
      ovNewDateLbl.textContent = isMoved ? `${val} (Başka güne taşınır)` : 'Aynı gün (opsiyonel)';
    }
    ovClearNewDateBtn?.classList.toggle('hidden', !isMoved);
  };

  document.getElementById('btnAdminOvNewDateTrigger')?.addEventListener('click', () => {
    setOvSlotPickerOpen(false);
    getBridge()?.openDateTimePicker({
      mode: 'date',
      title: 'Dersin Taşınacağı Yeni Gün',
      initialValue: dmyToIso(ovNewDateInp.value || ovDateInp.value),
      onApply: (val) => {
        if (!val) return;
        const nextDmy = isoToDmy(val);
        ovNewDateInp.value = nextDmy === ovDateInp.value ? '' : nextDmy;
        renderOvNewDateLabel();
      },
    });
  });

  ovClearNewDateBtn?.addEventListener('click', () => {
    ovNewDateInp.value = '';
    renderOvNewDateLabel();
    getBridge()?.triggerHaptic('selection');
  });

  const syncOvFieldsFromSelection = () => {
    const dmy = ovDateInp.value;
    const slotNo = Number(ovSlotInp.value) || 0;
    const existing = getLessonOverrideForSlot(dmy, slotNo, ovProgDraft, true);
    if (existing) {
      ovNewDateInp.value = existing.newDate || '';
      ovTimeInp.value = existing.newTime;
      ovLocInp.value = existing.newLocation;
      ovInstInp.value = existing.newInstructor;
      ovNoteInp.value = existing.note;
      ovStartAtDraft = existing.startAtMs || 0;
      ovEndAtDraft = existing.endAtMs || 0;
    } else {
      ovNewDateInp.value = '';
      ovTimeInp.value = '';
      ovLocInp.value = '';
      ovInstInp.value = '';
      ovNoteInp.value = '';
      ovStartAtDraft = 0;
      ovEndAtDraft = 0;
    }
    renderOvNewDateLabel();
    renderOvScheduleLabels();
  };

  const populateOvSlots = (preferredSlotNo?: number) => {
    const bridge = getBridge();
    const dmy = ovDateInp.value || bridge?.getState().selectedDate || '';
    ovDateInp.value = dmy;
    ovDateLbl.textContent = dmy || 'Tarih Seç';
    const days = bridge?.getScheduleDays(ovProgDraft) || [];
    const dayObj = days.find((d) => d.date === dmy);

    if (!dayObj || !dayObj.slots.length) {
      ovSlotInp.value = '';
      ovSlotLbl.textContent = 'Bu tarihte ders yok';
      ovSlotOptionsEl.innerHTML = `<div class="px-3 py-3 text-center text-xs text-slate-500 dark:text-slate-400">Bu tarihte kayıtlı ders bulunmuyor.</div>`;
      syncOvFieldsFromSelection();
      return;
    }

    const chosenSlot =
      (preferredSlotNo ? dayObj.slots.find((s) => Number(s.slotNo) === Number(preferredSlotNo)) : null) ||
      dayObj.slots.find((s) => String(s.slotNo) === ovSlotInp.value) ||
      dayObj.slots[0];

    ovSlotInp.value = String(chosenSlot.slotNo);
    ovSlotLbl.textContent = `${chosenSlot.slotNo}. Ders (${chosenSlot.time}) — ${chosenSlot.title.slice(0, 26)}`;

    ovSlotOptionsEl.innerHTML = dayObj.slots
      .map((s) => {
        const active = String(s.slotNo) === ovSlotInp.value;
        return `
          <button type="button" data-ov-slot-pick="${s.slotNo}" class="admin-in-site-opt ${active ? 'is-selected' : ''} ios-press">
            <span class="block text-xs font-bold truncate">${s.slotNo}. Ders · ${escapeHtml(s.time)}</span>
            <span class="block text-[11px] opacity-80 truncate mt-0.5">${escapeHtml(s.title)}</span>
          </button>
        `;
      })
      .join('');

    syncOvFieldsFromSelection();
  };

  ovSlotOptionsEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ov-slot-pick]');
    if (!btn) return;
    const slotNo = Number(btn.getAttribute('data-ov-slot-pick')) || 0;
    if (!slotNo) return;
    ovSlotInp.value = String(slotNo);
    setOvSlotPickerOpen(false);
    populateOvSlots(slotNo);
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('adminOvProgSeg')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ov-prog]');
    if (!btn) return;
    ovProgDraft = btn.getAttribute('data-ov-prog') === 'en' ? 'en' : 'tr';
    setSegActive('adminOvProgSeg', 'data-ov-prog', ovProgDraft);
    setOvSlotPickerOpen(false);
    populateOvSlots();
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('btnAdminOvDateTrigger')?.addEventListener('click', () => {
    setOvSlotPickerOpen(false);
    getBridge()?.openDateTimePicker({
      mode: 'date',
      title: 'Ders Tarihi Seç',
      initialValue: dmyToIso(ovDateInp.value),
      onApply: (val) => {
        if (!val) return;
        ovDateInp.value = isoToDmy(val);
        populateOvSlots();
      },
    });
  });

  // Extra lesson segmented + in-site date trigger
  const exDateInp = document.getElementById('adminExDateInput') as HTMLInputElement;
  const exDateLbl = document.getElementById('lblAdminExDate')!;
  const syncExDateDefault = () => {
    if (!exDateInp.value) {
      exDateInp.value = getBridge()?.getState().selectedDate || '';
    }
    exDateLbl.textContent = exDateInp.value || 'Tarih Seç';
  };

  document.getElementById('adminExProgSeg')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ex-prog]');
    if (!btn) return;
    exProgDraft = btn.getAttribute('data-ex-prog') === 'en' ? 'en' : 'tr';
    setSegActive('adminExProgSeg', 'data-ex-prog', exProgDraft);
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('btnAdminExDateTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'date',
      title: 'Ek Ders Tarihi Seç',
      initialValue: dmyToIso(exDateInp.value),
      onApply: (val) => {
        if (!val) return;
        exDateInp.value = isoToDmy(val);
        exDateLbl.textContent = exDateInp.value;
      },
    });
  });

  // ==================== BANNER CONTROLS ====================
  let bannerActiveDraft = false;
  let bannerToneDraft: BannerTone = 'urgent';
  let bannerStartAtDraft = 0;
  let bannerEndAtDraft = 0;
  const bannerToggleBtn = document.getElementById('btnAdminBannerToggle')!;
  const bannerTextInp = document.getElementById('adminBannerTextInput') as HTMLTextAreaElement;
  const bannerStartLbl = document.getElementById('lblAdminBannerStart');
  const bannerEndLbl = document.getElementById('lblAdminBannerEnd');

  const renderBannerScheduleLabels = () => {
    if (bannerStartLbl) bannerStartLbl.textContent = bannerStartAtDraft > 0 ? formatQuickDt(bannerStartAtDraft) : 'Hemen';
    if (bannerEndLbl) bannerEndLbl.textContent = bannerEndAtDraft > 0 ? formatQuickDt(bannerEndAtDraft) : 'Süresiz';
  };

  document.getElementById('btnAdminBannerStartTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Banner Yayın Başlangıcı',
      initialValue: toQuickLocalIso(bannerStartAtDraft || Date.now()),
      onApply: (val) => {
        const ms = val ? new Date(val).getTime() : 0;
        bannerStartAtDraft = Number.isFinite(ms) ? ms : 0;
        renderBannerScheduleLabels();
      },
    });
  });

  document.getElementById('btnAdminBannerEndTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Banner Otomatik Kaldırma',
      initialValue: toQuickLocalIso(bannerEndAtDraft || Date.now() + 24 * 3600 * 1000),
      onApply: (val) => {
        const ms = val ? new Date(val).getTime() : 0;
        bannerEndAtDraft = Number.isFinite(ms) ? ms : 0;
        renderBannerScheduleLabels();
      },
    });
  });

  document.getElementById('btnAdminBannerClearSched')?.addEventListener('click', () => {
    bannerStartAtDraft = 0;
    bannerEndAtDraft = 0;
    renderBannerScheduleLabels();
    getBridge()?.triggerHaptic('selection');
  });

  document.querySelectorAll<HTMLButtonElement>('[data-banner-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = computeQuickPresetRange(btn.dataset.bannerPreset || '');
      if (r.startAtMs !== undefined) bannerStartAtDraft = r.startAtMs;
      if (r.endAtMs !== undefined) bannerEndAtDraft = r.endAtMs;
      renderBannerScheduleLabels();
      getBridge()?.triggerHaptic('selection');
    });
  });

  const syncBannerFormFromStore = () => {
    const { banner } = getLiveStore();
    bannerActiveDraft = banner.active;
    bannerToneDraft = banner.tone;
    bannerStartAtDraft = banner.startAtMs || 0;
    bannerEndAtDraft = banner.endAtMs || 0;
    bannerToggleBtn.setAttribute('aria-checked', bannerActiveDraft ? 'true' : 'false');
    bannerToggleBtn.classList.toggle('is-on', bannerActiveDraft);
    if (document.activeElement !== bannerTextInp) {
      bannerTextInp.value = banner.text;
    }
    setSegActive('adminBannerToneSeg', 'data-banner-tone', bannerToneDraft);
    renderBannerScheduleLabels();
    const readTextEl = document.getElementById('adminBannerReadStatText');
    if (readTextEl) {
      const reads = getBannerReadCount(banner.updatedAtMs);
      readTextEl.textContent = `${reads} okunma`;
    }
  };

  bannerToggleBtn.addEventListener('click', () => {
    bannerActiveDraft = !bannerActiveDraft;
    bannerToggleBtn.setAttribute('aria-checked', bannerActiveDraft ? 'true' : 'false');
    bannerToggleBtn.classList.toggle('is-on', bannerActiveDraft);
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('adminBannerToneSeg')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-banner-tone]');
    if (!b) return;
    bannerToneDraft = (b.getAttribute('data-banner-tone') as BannerTone) || 'urgent';
    setSegActive('adminBannerToneSeg', 'data-banner-tone', bannerToneDraft);
    getBridge()?.triggerHaptic('selection');
  });

  const showExtrasWriteError = (err: unknown, fallback = 'İşlem buluta kaydedilemedi. Bağlantınızı kontrol edin.') => {
    const raw = err instanceof Error ? err.message : String(err || '');
    if (raw === 'CLOUDFLARE_AUTH_FAILED') {
      getBridge()?.showToast('Bulut yazma yetkisi aktif değil. Çıkış yapıp Admin şifrenizle tekrar giriş yapın.');
    } else {
      getBridge()?.showToast(fallback);
    }
  };

  document.getElementById('adminBannerForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = bannerTextInp.value.trim();
    if (bannerActiveDraft && !text) {
      getBridge()?.showToast('Aktif banner için mesaj yazın.');
      return;
    }
    if (bannerStartAtDraft > 0 && bannerEndAtDraft > 0 && bannerEndAtDraft <= bannerStartAtDraft) {
      getBridge()?.showToast('Bitiş zamanı başlangıçtan sonra olmalıdır.');
      return;
    }
    try {
      await saveEmergencyBanner({
        active: bannerActiveDraft,
        text,
        tone: bannerToneDraft,
        startAtMs: bannerStartAtDraft,
        endAtMs: bannerEndAtDraft,
      });
      const status = getBannerRuntimeStatus(getLiveStore().banner);
      getBridge()?.showToast(
        status === 'scheduled'
          ? 'Banner ileri tarihli olarak planlandı.'
          : bannerActiveDraft
            ? 'Acil banner yayınlandı.'
            : 'Banner kapatıldı.',
      );
    } catch (err) {
      showExtrasWriteError(err, 'Banner kaydedilemedi.');
    }
  });

  // ==================== MAINTENANCE MODE & SCHEDULED CONTROLS (#9) ====================
  let maintActiveDraft = false;
  let maintStartAtDraft = 0;
  let maintEndAtDraft = 0;
  let maintDraftDirty = false;
  const maintToggleBtn = document.getElementById('btnAdminMaintToggle')!;
  const maintTitleInp = document.getElementById('adminMaintTitleInput') as HTMLInputElement;
  const maintMsgInp = document.getElementById('adminMaintMsgInput') as HTMLTextAreaElement;
  const maintStatusBadge = document.getElementById('adminMaintStatusBadge');
  const maintSchedSummary = document.getElementById('adminMaintScheduleSummary');
  const maintSchedSummaryText = document.getElementById('adminMaintScheduleSummaryText');
  const maintStartLbl = document.getElementById('lblAdminMaintStart');
  const maintEndLbl = document.getElementById('lblAdminMaintEnd');

  const formatDateTimeShort = (ms: number): string => {
    if (!ms) return '';
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const toDateTimeLocalIso = (ms: number): string => {
    if (!ms) return '';
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const setupCollapsibleDrawer = (btnId: string, wrapId: string, chevronId: string) => {
    const btn = document.getElementById(btnId);
    const wrap = document.getElementById(wrapId);
    const chev = document.getElementById(chevronId);
    if (!btn || !wrap) return;
    btn.addEventListener('click', () => {
      const willOpen = wrap.classList.contains('is-collapsed');
      wrap.classList.toggle('is-collapsed', !willOpen);
      wrap.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
      btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (chev) chev.style.transform = willOpen ? 'rotate(180deg)' : '';
      getBridge()?.triggerHaptic('selection');
    });
  };
  setupCollapsibleDrawer('btnToggleMaintDetails', 'adminMaintDetailsWrap', 'iconMaintDetailsChevron');
  setupCollapsibleDrawer('btnToggleMaintWhitelist', 'adminMaintWhitelistWrap', 'iconMaintWhitelistChevron');
  setupCollapsibleDrawer('btnToggleLoginOnlyDrawer', 'adminLoginOnlyWrap', 'iconLoginOnlyChevron');

  const syncLoginOnlySettingsUI = () => {
    const cfg = getLiveStore().loginOnly;
    const badge = document.getElementById('adminLoginOnlyStatusBadge');
    const keys: Array<keyof LoginOnlyConfig> = ['pdfArchive', 'polls', 'foodRatings', 'feedback', 'studyRooms'];
    let lockedCount = 0;
    const pdfDlBtn = document.getElementById('btnTogglePdfRequireLogin');
    if (pdfDlBtn?.getAttribute('aria-checked') === 'true') {
      lockedCount += 1;
    }
    keys.forEach((k) => {
      const on = Boolean(cfg?.[k]);
      if (on) lockedCount += 1;
      const btn = document.querySelector<HTMLButtonElement>(`[data-login-only-key="${k}"]`);
      if (btn) {
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        btn.classList.toggle('is-on', on);
      }
    });
    if (badge) {
      if (lockedCount > 0) {
        badge.textContent = `${lockedCount}/6 Kilitli`;
        badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/18 text-indigo-700 dark:text-indigo-300 shrink-0';
      } else {
        badge.textContent = 'Herkese Açık';
        badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0';
      }
    }
  };

  document.getElementById('adminLoginOnlyWrap')?.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-login-only-key]');
    if (!btn) return;
    const key = btn.getAttribute('data-login-only-key') as keyof LoginOnlyConfig | null;
    if (!key) return;
    const currentVal = Boolean(getLiveStore().loginOnly?.[key]);
    const nextVal = !currentVal;
    getBridge()?.triggerHaptic('selection');
    try {
      await saveLoginOnlyConfig({ [key]: nextVal });
      syncLoginOnlySettingsUI();
      const labels: Record<keyof LoginOnlyConfig, string> = {
        pdfArchive: 'PDF Arşivi menüsü',
        polls: 'Canlı anketler',
        foodRatings: 'Yemekhane puanlama',
        feedback: 'Anonim iletişim',
        studyRooms: 'Çalışma odaları',
      };
      getBridge()?.showToast(
        nextVal
          ? `${labels[key]} sadece giriş yapan öğrencilere açıldı.`
          : `${labels[key]} herkese açıldı.`
      );
    } catch (err) {
      syncLoginOnlySettingsUI();
      showExtrasWriteError(err, 'Giriş kilidi güncellenemedi.');
    }
  });
  window.addEventListener('inonu-login-only-changed', syncLoginOnlySettingsUI);

  const renderMaintScheduleLabels = () => {
    if (maintStartLbl) {
      maintStartLbl.textContent = maintStartAtDraft > 0 ? formatDateTimeShort(maintStartAtDraft) : 'Hemen başla';
    }
    if (maintEndLbl) {
      maintEndLbl.textContent = maintEndAtDraft > 0 ? formatDateTimeShort(maintEndAtDraft) : 'Manuel kapat';
    }
    if (maintSchedSummary && maintSchedSummaryText) {
      if (maintStartAtDraft > 0 || maintEndAtDraft > 0) {
        const parts: string[] = [];
        if (maintStartAtDraft > 0) parts.push(`Başlangıç: ${formatDateTimeShort(maintStartAtDraft)}`);
        if (maintEndAtDraft > 0) parts.push(`Oto Açılış: ${formatDateTimeShort(maintEndAtDraft)}`);
        maintSchedSummaryText.textContent = parts.join(' · ');
        maintSchedSummary.classList.remove('hidden');
      } else {
        maintSchedSummary.classList.add('hidden');
        maintSchedSummaryText.textContent = '';
      }
    }
  };

  const syncMaintenanceFormFromStore = (force = false) => {
    const { maintenance } = getLiveStore();
    const status = getMaintenanceStatus(maintenance);
    maintActiveDraft = maintenance.active;
    if (force || !maintDraftDirty) {
      maintStartAtDraft = maintenance.startAtMs || 0;
      maintEndAtDraft = maintenance.endAtMs || 0;
    }
    maintToggleBtn.setAttribute('aria-checked', maintActiveDraft ? 'true' : 'false');
    maintToggleBtn.classList.toggle('is-on', maintActiveDraft);
    if (document.activeElement !== maintTitleInp) {
      maintTitleInp.value = maintenance.title;
    }
    if (document.activeElement !== maintMsgInp) {
      maintMsgInp.value = maintenance.message;
    }
    if (maintStatusBadge) {
      if (status === 'active') {
        maintStatusBadge.textContent = 'Aktif';
        maintStatusBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 shrink-0';
      } else if (status === 'scheduled') {
        maintStatusBadge.textContent = 'Planlı';
        maintStatusBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0';
      } else if (status === 'expired') {
        maintStatusBadge.textContent = 'Süresi Doldu';
        maintStatusBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0';
      } else {
        maintStatusBadge.textContent = 'Kapalı';
        maintStatusBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-500/12 text-slate-500 dark:text-slate-300 shrink-0';
      }
    }
    const countBadge = document.getElementById('adminMaintAllowedCountBadge');
    if (countBadge) countBadge.textContent = String(maintenance.allowedHashes.length);
    renderMaintScheduleLabels();
  };

  maintToggleBtn.addEventListener('click', async () => {
    const prevActive = maintActiveDraft;
    const prevStart = maintStartAtDraft;
    const prevEnd = maintEndAtDraft;
    maintActiveDraft = !maintActiveDraft;
    maintToggleBtn.setAttribute('aria-checked', maintActiveDraft ? 'true' : 'false');
    maintToggleBtn.classList.toggle('is-on', maintActiveDraft);
    getBridge()?.triggerHaptic('selection');

    // If turning ON while previous endAtMs is already in the past, clear stale endAtMs so it doesn't stay expired
    const now = Date.now();
    let nextStart = maintStartAtDraft;
    let nextEnd = maintEndAtDraft;
    if (maintActiveDraft && nextEnd > 0 && nextEnd <= now) {
      nextStart = 0;
      nextEnd = 0;
      maintStartAtDraft = 0;
      maintEndAtDraft = 0;
    }

    const cur = getLiveStore().maintenance;
    maintDraftDirty = false;
    try {
      await saveMaintenanceConfig({
        active: maintActiveDraft,
        title: maintTitleInp.value.trim() || cur.title || 'Sistem Bakımda',
        message:
          maintMsgInp.value.trim() ||
          cur.message ||
          'Kısa süreli bakım ve güncelleme çalışması yapılıyor. Lütfen daha sonra tekrar deneyin.',
        allowedHashes: cur.allowedHashes,
        allowedLabels: cur.allowedLabels,
        startAtMs: nextStart,
        endAtMs: nextEnd,
      });
      const statusAfter = getMaintenanceStatus(getLiveStore().maintenance);
      getBridge()?.showToast(
        !maintActiveDraft
          ? 'Bakım modu kapatıldı.'
          : statusAfter === 'scheduled'
            ? 'Planlı bakım zamanlandı.'
            : 'Bakım modu aktif edildi.'
      );
    } catch (err) {
      maintActiveDraft = prevActive;
      maintStartAtDraft = prevStart;
      maintEndAtDraft = prevEnd;
      syncMaintenanceFormFromStore(true);
      showExtrasWriteError(err, 'Bakım ayarı kaydedilemedi.');
    }
  });

  document.getElementById('btnAdminMaintStartTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Bakım Başlangıç Zamanı',
      initialValue: toDateTimeLocalIso(maintStartAtDraft || Date.now()),
      onApply: (val) => {
        if (!val) return;
        const ms = new Date(val).getTime();
        if (!Number.isNaN(ms)) {
          maintStartAtDraft = ms;
          maintDraftDirty = true;
          renderMaintScheduleLabels();
          getBridge()?.triggerHaptic('selection');
        }
      },
    });
  });

  document.getElementById('btnAdminMaintEndTrigger')?.addEventListener('click', () => {
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Otomatik Açılış (Bitiş) Zamanı',
      initialValue: toDateTimeLocalIso(maintEndAtDraft || Date.now() + 60 * 60 * 1000),
      onApply: (val) => {
        if (!val) return;
        const ms = new Date(val).getTime();
        if (!Number.isNaN(ms)) {
          maintEndAtDraft = ms;
          maintDraftDirty = true;
          renderMaintScheduleLabels();
          getBridge()?.triggerHaptic('selection');
        }
      },
    });
  });

  document.getElementById('btnAdminMaintClearSchedule')?.addEventListener('click', () => {
    maintStartAtDraft = 0;
    maintEndAtDraft = 0;
    maintDraftDirty = true;
    renderMaintScheduleLabels();
    getBridge()?.triggerHaptic('selection');
  });

  document.querySelectorAll<HTMLButtonElement>('[data-maint-quick-min]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.getAttribute('data-maint-quick-min')) || 0;
      if (mins <= 0) return;
      const base = maintStartAtDraft > Date.now() ? maintStartAtDraft : Date.now();
      maintEndAtDraft = base + mins * 60 * 1000;
      maintActiveDraft = true;
      maintDraftDirty = true;
      maintToggleBtn.setAttribute('aria-checked', 'true');
      maintToggleBtn.classList.add('is-on');
      renderMaintScheduleLabels();
      getBridge()?.triggerHaptic('selection');
    });
  });

  document.getElementById('adminMaintForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (maintStartAtDraft > 0 && maintEndAtDraft > 0 && maintEndAtDraft <= maintStartAtDraft) {
      getBridge()?.showToast('Bitiş zamanı başlangıçtan sonra olmalıdır.');
      return;
    }
    const cur = getLiveStore().maintenance;
    maintDraftDirty = false;
    try {
      await saveMaintenanceConfig({
        active: maintActiveDraft,
        title: maintTitleInp.value.trim() || 'Sistem Bakımda',
        message:
          maintMsgInp.value.trim() ||
          'Kısa süreli bakım ve güncelleme çalışması yapılıyor. Lütfen daha sonra tekrar deneyin.',
        allowedHashes: cur.allowedHashes,
        allowedLabels: cur.allowedLabels,
        startAtMs: maintStartAtDraft,
        endAtMs: maintEndAtDraft,
      });
      const statusAfter = getMaintenanceStatus(getLiveStore().maintenance);
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(
        !maintActiveDraft
          ? 'Bakım ayarları kaydedildi (kapalı).'
          : statusAfter === 'scheduled'
            ? 'Planlı bakım kaydedildi.'
            : 'Bakım ayarları kaydedildi ve aktif edildi.'
      );
    } catch (err) {
      showExtrasWriteError(err, 'Bakım ayarları kaydedilemedi.');
    }
  });

  document.getElementById('adminMaintAllowForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const idInp = document.getElementById('adminMaintAllowIdInput') as HTMLInputElement;
    const lblInp = document.getElementById('adminMaintAllowLabelInput') as HTMLInputElement;
    const cleaned = normalizeStudentId(idInp.value);
    if (!cleaned || cleaned.length < 4) {
      getBridge()?.showToast('Geçerli bir öğrenci numarası girin.');
      idInp.focus();
      return;
    }
    const cur = getLiveStore().maintenance;
    if (cur.allowedHashes.length >= 50) {
      getBridge()?.showToast('En fazla 50 izinli numara eklenebilir.');
      return;
    }
    const h = hashStudentId(cleaned);
    if (cur.allowedHashes.includes(h)) {
      getBridge()?.showToast('Bu numara zaten izinli listede.');
      return;
    }
    const masked = `••••••${cleaned.slice(-4)}`;
    const extraLbl = lblInp.value.trim().slice(0, 40);
    const label = extraLbl ? `${masked} · ${extraLbl}` : masked;
    try {
      await saveMaintenanceConfig({
        active: cur.active,
        title: cur.title,
        message: cur.message,
        allowedHashes: [...cur.allowedHashes, h],
        allowedLabels: [...cur.allowedLabels, label],
        startAtMs: cur.startAtMs,
        endAtMs: cur.endAtMs,
      });
      idInp.value = '';
      lblInp.value = '';
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast('Numara bakım izin listesine eklendi.');
    } catch (err) {
      showExtrasWriteError(err, 'İzinli numara eklenemedi.');
    }
  });

  // ==================== POLLS FORM ====================
  const expandedPollVoters = new Set<string>();
  const pollOptsWrap = document.getElementById('adminPollOptionsWrap')!;
  document.getElementById('btnAdminPollAddOpt')?.addEventListener('click', () => {
    const existingCount = pollOptsWrap.querySelectorAll('[data-poll-opt-inp]').length;
    if (existingCount >= 6) {
      getBridge()?.showToast('En fazla 6 seçenek eklenebilir.');
      return;
    }
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 80;
    inp.setAttribute('data-poll-opt-inp', '');
    inp.placeholder = `Seçenek ${existingCount + 1}`;
    inp.className = 'w-full ios-pill-control rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 admin-card-reveal';
    pollOptsWrap.appendChild(inp);
  });

  let pollLoginOnlyDraft = false;
  const pollLoginOnlyBtn = document.getElementById('btnAdminPollLoginOnly') as HTMLButtonElement | null;
  const syncPollLoginOnlyDraftBtn = () => {
    if (!pollLoginOnlyBtn) return;
    pollLoginOnlyBtn.setAttribute('aria-checked', pollLoginOnlyDraft ? 'true' : 'false');
    pollLoginOnlyBtn.classList.toggle('is-on', pollLoginOnlyDraft);
  };
  pollLoginOnlyBtn?.addEventListener('click', () => {
    pollLoginOnlyDraft = !pollLoginOnlyDraft;
    syncPollLoginOnlyDraftBtn();
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('adminPollForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const qInp = document.getElementById('adminPollQuestionInput') as HTMLInputElement;
    const question = qInp.value.trim();
    const options = Array.from(pollOptsWrap.querySelectorAll<HTMLInputElement>('[data-poll-opt-inp]'))
      .map((i) => i.value.trim())
      .filter(Boolean);
    if (!question || options.length < 1) {
      getBridge()?.showToast('Soru ve en az 1 seçenek girin.');
      return;
    }
    const lockedProg = getBridge()?.getProgramAdminLockedProg?.() || '';
    try {
      await saveLivePoll({
        question,
        options,
        targetProg: lockedProg || pollProgDraft,
        active: true,
        loginOnly: pollLoginOnlyDraft,
      });
      qInp.value = '';
      pollOptsWrap.querySelectorAll<HTMLInputElement>('[data-poll-opt-inp]').forEach((i) => (i.value = ''));
      pollLoginOnlyDraft = false;
      syncPollLoginOnlyDraftBtn();
      getBridge()?.showToast('Canlı anket yayınlandı.');
    } catch (err) {
      showExtrasWriteError(err, 'Anket yayınlanamadı.');
    }
  });

  document.getElementById('btnAdminPollsExportCsv')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    window.dispatchEvent(new CustomEvent('inonu-export-csv', { detail: { kind: 'polls' } }));
  });

  document.querySelectorAll<HTMLButtonElement>('[data-poll-status-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const list = document.getElementById('adminPollsList');
      if (list) list.dataset.statusFilter = btn.dataset.pollStatusFilter || 'all';
      getBridge()?.triggerHaptic('selection');
      renderAdminLists();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-ov-status-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const list = document.getElementById('adminOverridesList');
      if (list) list.dataset.statusFilter = btn.dataset.ovStatusFilter || 'all';
      getBridge()?.triggerHaptic('selection');
      renderAdminLists();
    });
  });

  // ==================== OVERRIDE FORM ====================
  document.getElementById('adminOverrideForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const date = ovDateInp.value.trim();
    const slotNo = Number(ovSlotInp.value) || 0;
    if (!date || slotNo < 1) {
      getBridge()?.showToast('Geçerli tarih ve ders saati seçin.');
      return;
    }
    const newDateVal = (ovNewDateInp?.value || '').trim();
    const movedDate = newDateVal && newDateVal !== date ? newDateVal : '';
    if (!movedDate && !ovTimeInp.value.trim() && !ovLocInp.value.trim() && !ovInstInp.value.trim() && !ovNoteInp.value.trim()) {
      getBridge()?.showToast('En az bir değişiklik alanı doldurun.');
      return;
    }
    if (ovStartAtDraft > 0 && ovEndAtDraft > 0 && ovEndAtDraft <= ovStartAtDraft) {
      getBridge()?.showToast('Bitiş zamanı başlangıçtan sonra olmalıdır.');
      return;
    }
    const lockedProg = getBridge()?.getProgramAdminLockedProg?.() || '';
    try {
      await saveLessonOverride({
        date,
        slotNo,
        targetProg: lockedProg || ovProgDraft,
        newDate: movedDate,
        newTime: ovTimeInp.value.trim(),
        newLocation: ovLocInp.value.trim(),
        newInstructor: ovInstInp.value.trim(),
        note: ovNoteInp.value.trim(),
        startAtMs: ovStartAtDraft,
        endAtMs: ovEndAtDraft,
      });
      getBridge()?.showToast(
        ovStartAtDraft > Date.now()
          ? 'Ders değişikliği ileri tarihli planlandı.'
          : movedDate
            ? `Ders ${movedDate} tarihine taşındı.`
            : 'Ders değişikliği kaydedildi.',
      );
    } catch (err) {
      showExtrasWriteError(err, 'Ders değişikliği kaydedilemedi.');
    }
  });

  // ==================== EXTRA LESSON FORM ====================
  document.getElementById('adminExtraLessonForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const date = exDateInp.value.trim();
    const titleInp = document.getElementById('adminExTitleInput') as HTMLInputElement;
    const timeInp = document.getElementById('adminExTimeInput') as HTMLInputElement;
    const locInp = document.getElementById('adminExLocationInput') as HTMLInputElement;
    const instInp = document.getElementById('adminExInstructorInput') as HTMLInputElement;
    const noteInp = document.getElementById('adminExNoteInput') as HTMLInputElement;
    if (!date || !titleInp.value.trim() || !timeInp.value.trim()) {
      getBridge()?.showToast('Tarih, ders adı ve saat zorunludur.');
      return;
    }
    const lockedProg = getBridge()?.getProgramAdminLockedProg?.() || '';
    try {
      await saveExtraLesson({
        date,
        targetProg: lockedProg || exProgDraft,
        title: titleInp.value.trim(),
        time: timeInp.value.trim(),
        location: locInp.value.trim(),
        instructor: instInp.value.trim(),
        note: noteInp.value.trim(),
      });
      titleInp.value = '';
      timeInp.value = '';
      locInp.value = '';
      instInp.value = '';
      noteInp.value = '';
      getBridge()?.showToast('Ek / telafi ders eklendi.');
    } catch (err) {
      showExtrasWriteError(err, 'Ek ders eklenemedi.');
    }
  });

  // ==================== RENDER ALL ADMIN LISTS + HUB COUNTS ====================
  const renderAdminLists = (force = false) => {
    const modalEl = document.getElementById('adminModal');
    if (!force && (!modalEl || modalEl.classList.contains('hidden'))) return;
    const savedScrollTop = scrollBody.scrollTop;
    const snap = getLiveStore();

    // Hub counts
    const cFb = document.getElementById('countHubFeedback');
    const cPolls = document.getElementById('countHubPolls');
    const cOv = document.getElementById('countHubOverrides');
    const cEx = document.getElementById('countHubExtraLessons');
    const sBan = document.getElementById('statusHubBanner');
    const sMaint = document.getElementById('statusHubMaintenance');
    const pendingFb = snap.feedbacks.filter((f) => f.status === 'pending').length;
    if (cFb) {
      cFb.textContent = String(pendingFb);
      cFb.className = pendingFb > 0
        ? 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-600 text-white shadow-sm tabular-nums shrink-0'
        : 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-500/12 text-slate-500 dark:text-slate-300 tabular-nums shrink-0';
    }
    if (cPolls) cPolls.textContent = String(snap.polls.filter((p) => p.active).length);
    if (cOv) cOv.textContent = String(snap.overrides.length);
    if (cEx) cEx.textContent = String(snap.extraLessons.length);
    if (sBan) {
      const bStatus = getBannerRuntimeStatus(snap.banner);
      if (bStatus === 'active') {
        sBan.textContent = 'Aktif';
        sBan.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 shrink-0';
      } else if (bStatus === 'scheduled') {
        sBan.textContent = 'Planlı';
        sBan.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0';
      } else if (bStatus === 'expired') {
        sBan.textContent = 'Süresi Doldu';
        sBan.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0';
      } else {
        sBan.textContent = 'Kapalı';
        sBan.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-500/12 text-slate-500 dark:text-slate-300 shrink-0';
      }
    }
    if (sMaint) {
      const mStatus = getMaintenanceStatus(snap.maintenance);
      if (mStatus === 'active') {
        sMaint.textContent = 'Açık';
        sMaint.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 shrink-0';
      } else if (mStatus === 'scheduled') {
        sMaint.textContent = 'Planlı';
        sMaint.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0';
      } else {
        sMaint.textContent = 'Kapalı';
        sMaint.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-500/12 text-slate-500 dark:text-slate-300 shrink-0';
      }
    }

    syncBannerFormFromStore();
    syncMaintenanceFormFromStore(false);

    // Maintenance allowed list
    const maintList = document.getElementById('adminMaintAllowedList');
    if (maintList) {
      const { allowedHashes, allowedLabels } = snap.maintenance;
      if (allowedHashes.length === 0) {
        maintList.innerHTML = `<div class="ios-pill-control rounded-2xl p-3.5 text-center text-xs text-slate-500 dark:text-slate-400">Henüz izinli öğrenci numarası eklenmedi (yöneticiler her zaman girebilir).</div>`;
      } else {
        maintList.innerHTML = allowedHashes
          .map(
            (h, idx) => `
            <div class="ios-pill-control rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2 admin-stagger-item" style="--admin-delay:${Math.min(idx * 35, 240)}ms">
              <div class="min-w-0">
                <p class="text-xs font-bold text-slate-900 dark:text-white truncate">${renderRevealableStudentIdHtml({ maskedText: allowedLabels[idx] || '••••', authHash: h, className: 'font-mono text-xs font-bold text-slate-900 dark:text-white tabular-nums' })}</p>
                <p class="text-[10px] font-mono text-slate-400 truncate">Hash: ${escapeHtml(h.slice(0, 12))}…</p>
              </div>
              <button type="button" data-maint-del-hash="${escapeHtml(h)}" class="ios-press px-3 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold shrink-0">Kaldır</button>
            </div>
          `
          )
          .join('');
      }
    }

    // Student Feedback list
    const fbList = document.getElementById('adminFeedbackList');
    if (fbList) {
      const filteredFb = snap.feedbacks.filter((f) =>
        fbFilterDraft === 'all' ? true : f.status === fbFilterDraft
      );
      if (filteredFb.length === 0) {
        fbList.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400">Bu filtrede anonim ileti bulunmuyor.</div>`;
      } else {
        fbList.innerHTML = filteredFb
          .map((fb, idx) => {
            const catCls = FEEDBACK_CAT_STYLES[fb.category] || 'bg-slate-500/15 text-slate-600 dark:text-slate-300';
            const isResolved = fb.status === 'resolved';
            const delay = Math.min(idx * 42, 300);
            return `
              <div data-bulk-id="${escapeHtml(fb.id)}" class="ios-pill-control rounded-2xl p-3.5 space-y-2.5 admin-stagger-item" style="--admin-delay:${delay}ms">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${catCls}">${escapeHtml(fb.category || 'Genel')}</span>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${isResolved ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'}">${isResolved ? 'Çözüldü' : 'Bekliyor'}</span>
                  </div>
                  <span class="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">${formatFeedbackTime(fb.createdAtMs)}</span>
                </div>
                <p class="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-slate-100 leading-relaxed whitespace-pre-wrap break-words">${escapeHtml(fb.message)}</p>
                <div class="flex items-center gap-1.5">
                  <input type="text" maxlength="240" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-fb-note-inp="${escapeHtml(fb.id)}" value="${escapeHtml(fb.adminNote || '')}" placeholder="Öğrenciye anonim geri dönüt / yanıt yaz..." class="flex-1 min-w-0 ios-pill-control rounded-xl px-2.5 py-1.5 text-[11.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none" />
                  <button type="button" data-fb-save-note="${escapeHtml(fb.id)}" class="ios-press px-3 py-1.5 rounded-xl vibrant-cta-btn text-[11px] font-bold shrink-0">Yanıt Gönder</button>
                </div>
                <div class="flex items-center justify-end gap-1.5 pt-0.5">
                  <button type="button" data-fb-toggle="${escapeHtml(fb.id)}" class="ios-press px-3 py-1 rounded-full text-[11px] font-semibold ${isResolved ? 'ios-pill-control text-slate-700 dark:text-slate-200' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'}">${isResolved ? 'Bekleyene Al' : 'Çözüldü İşaretle'}</button>
                  <button type="button" data-fb-del="${escapeHtml(fb.id)}" class="ios-press px-3 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold">Sil</button>
                </div>
              </div>
            `;
          })
          .join('');
      }
    }

    syncLoginOnlySettingsUI();

    // Polls list
    const pollsList = document.getElementById('adminPollsList');
    if (pollsList) {
      const isMainAdmin = Boolean(getBridge()?.isAdmin());
      if (!isMainAdmin && expandedPollVoters.size > 0) {
        expandedPollVoters.clear();
      }
      const pollFilter = pollsList.dataset.statusFilter || 'all';
      document.querySelectorAll<HTMLButtonElement>('[data-poll-status-filter]').forEach((b) => {
        b.classList.toggle('is-active', (b.dataset.pollStatusFilter || 'all') === pollFilter);
      });
      const filteredPolls = snap.polls.filter((p) => {
        if (pollFilter === 'active') return Boolean(p.active);
        if (pollFilter === 'expired') return !p.active;
        return true;
      });
      if (filteredPolls.length === 0) {
        const emptyTxt =
          pollFilter === 'active'
            ? 'Aktif anket bulunmuyor.'
            : pollFilter === 'expired'
              ? 'Kapalı anket bulunmuyor.'
              : 'Henüz anket yok.';
        pollsList.innerHTML = `<div class="ios-pill-control rounded-2xl p-4 text-center text-xs text-slate-500 dark:text-slate-400">${emptyTxt}</div>`;
      } else {
        pollsList.innerHTML = filteredPolls
          .map((p, idx) => {
            const total = p.counts.reduce((a, b) => a + b, 0);
            const delay = Math.min(idx * 42, 300);
            const isLoginOnly = Boolean(p.loginOnly);
            const votersList: PollVoterRecord[] = isMainAdmin ? Object.values(getAdminPollVoters(p.id)) : [];
            const isVotersOpen = isMainAdmin && expandedPollVoters.has(p.id);

            let votersPanelHtml = '';
            if (isVotersOpen) {
              const groupsHtml = p.options
                .map((optLabel, optIdx) => {
                  const optVoters = votersList
                    .filter((v) => v.optionIndex === optIdx)
                    .sort((a, b) => (b.votedAtMs || 0) - (a.votedAtMs || 0));
                  const rowsHtml =
                    optVoters.length === 0
                      ? `<div class="text-[10.5px] text-slate-400 dark:text-slate-500 italic px-1 py-0.5">Kayıtlı oy veren yok.</div>`
                      : optVoters
                          .map((v) => {
                            const metaParts: string[] = [];
                            if (v.last4) metaParts.push(`••••${escapeHtml(v.last4)}`);
                            if (v.prog) metaParts.push(v.prog.toUpperCase());
                            if (v.group) metaParts.push(`Grup ${escapeHtml(v.group)}`);
                            if (v.isGuest) metaParts.push('Misafir');
                            const timeTxt = v.votedAtMs ? formatFeedbackTime(v.votedAtMs) : '';
                            return `
                              <div class="flex items-center justify-between gap-2 px-2 py-1 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] text-[10.5px]">
                                <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
                                  <span class="font-bold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(v.name || 'Misafir')}</span>
                                  ${
                                    metaParts.length > 0
                                      ? `<span class="text-[9.5px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">${metaParts.join(' · ')}</span>`
                                      : ''
                                  }
                                </div>
                                ${
                                  timeTxt
                                    ? `<span class="text-[9.5px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">${escapeHtml(timeTxt)}</span>`
                                    : ''
                                }
                              </div>
                            `;
                          })
                          .join('');
                  return `
                    <div class="space-y-1">
                      <div class="flex items-center justify-between gap-2 text-[10.5px] font-bold text-slate-700 dark:text-slate-200 px-0.5">
                        <span class="truncate">${escapeHtml(optLabel)}</span>
                        <span class="text-[10px] text-blue-600 dark:text-blue-400 tabular-nums shrink-0">${optVoters.length} kişi</span>
                      </div>
                      <div class="space-y-1">${rowsHtml}</div>
                    </div>
                  `;
                })
                .join('');

              const untrackedCount = Math.max(0, total - votersList.length);
              const workerOutdated = isAdminPollVotersEndpointMissing();
              votersPanelHtml = `
                <div class="mt-2 pt-2.5 border-t border-slate-200/70 dark:border-white/10 space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">Oy Verenler (Sadece Ana Yönetici)</span>
                    <button type="button" data-poll-voters-refresh="1" class="ios-press px-2 py-0.5 rounded-full ios-pill-control text-[10px] font-semibold text-slate-600 dark:text-slate-300">Yenile</button>
                  </div>
                  ${
                    workerOutdated
                      ? `<div class="rounded-xl bg-amber-500/12 border border-amber-500/25 px-2.5 py-1.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-300">Cloudflare Worker henüz güncellenmedi. Yeni ve senkronize oyların burada görünmesi için güncel Worker dosyasını yayınlayın.</div>`
                      : ''
                  }
                  <div class="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                    ${groupsHtml}
                  </div>
                  ${
                    untrackedCount > 0
                      ? `<div class="text-[10px] text-slate-400 dark:text-slate-500">Not: ${untrackedCount} oy kimlik takibi gelmeden önce anonim kaydedildi — o öğrenciler siteyi tekrar açtığında seçimleri otomatik olarak buraya düşer.</div>`
                      : ''
                  }
                </div>
              `;
            }

            return `
              <div data-bulk-id="${escapeHtml(p.id)}" class="ios-pill-control rounded-2xl p-3 space-y-2 admin-stagger-item" style="--admin-delay:${delay}ms">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${p.active ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-slate-500/15 text-slate-500'}">${p.active ? 'Aktif' : 'Kapalı'}</span>
                      ${isLoginOnly ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">Sadece Öğrenciler</span>` : ''}
                      <span class="text-[10.5px] text-slate-500 tabular-nums">${total} oy · ${p.targetProg ? p.targetProg.toUpperCase() : 'TR+EN'}</span>
                    </div>
                    <h5 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white mt-1">${escapeHtml(p.question)}</h5>
                  </div>
                </div>
                <div class="space-y-1">
                  ${p.options
                    .map((o, i) => {
                      const c = p.counts[i] || 0;
                      const pct = total > 0 ? Math.round((c / total) * 100) : 0;
                      return `<div class="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300"><span>${escapeHtml(o)}</span><span class="font-bold tabular-nums">${pct}% (${c})</span></div>`;
                    })
                    .join('')}
                </div>
                <div class="flex items-center justify-end gap-1.5 flex-wrap pt-1">
                  ${
                    isMainAdmin
                      ? `<button type="button" data-poll-voters-toggle="${escapeHtml(p.id)}" class="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold ${isVotersOpen ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400' : 'ios-pill-control text-slate-600 dark:text-slate-300'}">${isVotersOpen ? 'Oy Verenleri Gizle' : `Oy Verenler (${votersList.length})`}</button>`
                      : ''
                  }
                  <button type="button" data-poll-login-toggle="${escapeHtml(p.id)}" class="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold ${isLoginOnly ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'ios-pill-control text-slate-600 dark:text-slate-300'}">${isLoginOnly ? 'Herkese Aç' : 'Sadece Öğrenciler'}</button>
                  <button type="button" data-poll-toggle="${escapeHtml(p.id)}" class="ios-press px-3 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-700 dark:text-slate-200">${p.active ? 'Kapat' : 'Aç'}</button>
                  <button type="button" data-poll-del="${escapeHtml(p.id)}" class="ios-press px-3 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold">Sil</button>
                </div>
                ${votersPanelHtml}
              </div>
            `;
          })
          .join('');
      }
    }

    // Overrides list
    const ovList = document.getElementById('adminOverridesList');
    if (ovList) {
      const ovFilter = ovList.dataset.statusFilter || 'all';
      document.querySelectorAll<HTMLButtonElement>('[data-ov-status-filter]').forEach((b) => {
        b.classList.toggle('is-active', (b.dataset.ovStatusFilter || 'all') === ovFilter);
      });
      const filteredOverrides = snap.overrides.filter((o) => {
        const st = getOverrideRuntimeStatus(o);
        if (ovFilter === 'active') return st !== 'expired';
        if (ovFilter === 'expired') return st === 'expired';
        return true;
      });
      if (filteredOverrides.length === 0) {
        const emptyTxt =
          ovFilter === 'expired'
            ? 'Süresi dolan ders değişikliği yok.'
            : ovFilter === 'active'
              ? 'Aktif ders değişikliği yok.'
              : 'Kayıtlı ders değişikliği yok.';
        ovList.innerHTML = `<div class="ios-pill-control rounded-2xl p-4 text-center text-xs text-slate-500 dark:text-slate-400">${emptyTxt}</div>`;
      } else {
        ovList.innerHTML = filteredOverrides
          .map((o, idx) => {
            const oStatus = getOverrideRuntimeStatus(o);
            const schedTag =
              oStatus === 'scheduled'
                ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400">Planlı · ${escapeHtml(formatQuickDt(o.startAtMs))}</span>`
                : oStatus === 'expired'
                  ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-slate-500/15 text-slate-500">Süresi Doldu</span>`
                  : o.endAtMs > 0
                    ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">Bitiş: ${escapeHtml(formatQuickDt(o.endAtMs))}</span>`
                    : '';
            return `
            <div data-bulk-id="${escapeHtml(o.id)}" class="ios-pill-control rounded-2xl p-3 flex items-center justify-between gap-2 admin-stagger-item" style="--admin-delay:${Math.min(idx * 40, 280)}ms">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <p class="text-xs font-bold text-slate-900 dark:text-white">${escapeHtml(o.date)} • ${o.slotNo}. Ders (${o.targetProg.toUpperCase()})</p>
                  ${schedTag}
                </div>
                <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml([o.newDate ? `Yeni Gün: ${o.newDate}` : '', o.newTime, o.newLocation, o.newInstructor, o.note].filter(Boolean).join(' · '))}</p>
              </div>
              <button type="button" data-ov-del="${escapeHtml(o.id)}" class="ios-press px-3 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold shrink-0">Kaldır</button>
            </div>
          `;
          })
          .join('');
      }
    }

    // Extra lessons list
    const exList = document.getElementById('adminExtraLessonsList');
    if (exList) {
      if (snap.extraLessons.length === 0) {
        exList.innerHTML = `<div class="ios-pill-control rounded-2xl p-4 text-center text-xs text-slate-500 dark:text-slate-400">Henüz ek / telafi ders eklenmedi.</div>`;
      } else {
        exList.innerHTML = snap.extraLessons
          .map(
            (ex, idx) => `
            <div data-bulk-id="${escapeHtml(ex.id)}" class="ios-pill-control rounded-2xl p-3 flex items-center justify-between gap-2 admin-stagger-item" style="--admin-delay:${Math.min(idx * 40, 280)}ms">
              <div class="min-w-0">
                <p class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(ex.title)}</p>
                <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(`${ex.date} • ${ex.time} (${ex.targetProg.toUpperCase()})${ex.location ? ` · ${ex.location}` : ''}`)}</p>
              </div>
              <button type="button" data-ex-del="${escapeHtml(ex.id)}" class="ios-press px-3 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold shrink-0">Sil</button>
            </div>
          `
          )
          .join('');
      }
    }
    syncExtrasBulkAfterRender();
    if (savedScrollTop > 0 && Math.abs(scrollBody.scrollTop - savedScrollTop) > 2) {
      scrollBody.scrollTop = savedScrollTop;
    }
  };

  // ==================== BULK SELECT & BULK ACTIONS (EXTRAS LISTS) ====================
  type ExtrasBulkScope = '' | 'feedback' | 'polls' | 'overrides' | 'extra-lessons';
  const extrasBulk = {
    scope: '' as ExtrasBulkScope,
    selected: new Set<string>(),
    busy: false,
  };
  const EXTRAS_BULK_META: Record<Exclude<ExtrasBulkScope, ''>, { listId: string; btnId: string }> = {
    feedback: { listId: 'adminFeedbackList', btnId: 'btnBulkFbToggle' },
    polls: { listId: 'adminPollsList', btnId: 'btnBulkPollToggle' },
    overrides: { listId: 'adminOverridesList', btnId: 'btnBulkOvToggle' },
    'extra-lessons': { listId: 'adminExtraLessonsList', btnId: 'btnBulkExToggle' },
  };

  const syncExtrasBulkToggleBtns = () => {
    const isEn = getBridge()?.getState().lang === 'en';
    (Object.keys(EXTRAS_BULK_META) as Array<Exclude<ExtrasBulkScope, ''>>).forEach((sc) => {
      const btn = document.getElementById(EXTRAS_BULK_META[sc].btnId);
      if (!btn) return;
      const act = extrasBulk.scope === sc;
      btn.textContent = act ? (isEn ? 'Cancel' : 'Vazgeç') : (isEn ? 'Select' : 'Seç');
      btn.classList.toggle('is-active', act);
    });
  };

  const applyExtrasBulkVisuals = (sc: Exclude<ExtrasBulkScope, ''>) => {
    const listEl = document.getElementById(EXTRAS_BULK_META[sc].listId);
    if (!listEl) return;
    const isActive = extrasBulk.scope === sc;
    listEl.classList.toggle('admin-bulk-list-active', isActive);
    listEl.querySelectorAll<HTMLElement>('[data-bulk-id]').forEach((row) => {
      const id = row.dataset.bulkId || '';
      const isSel = isActive && extrasBulk.selected.has(id);
      row.classList.toggle('is-bulk-selected', isSel);
      let wrap = row.querySelector<HTMLElement>(':scope > .admin-bulk-check-wrap');
      if (isActive) {
        if (!wrap) {
          wrap = document.createElement('div');
          wrap.className = 'admin-bulk-check-wrap';
          row.prepend(wrap);
        }
        wrap.innerHTML = createBulkCheckboxHtml(isSel);
      } else if (wrap) {
        wrap.remove();
      }
    });
  };

  const exitExtrasBulkMode = () => {
    const prev = extrasBulk.scope;
    extrasBulk.scope = '';
    extrasBulk.selected.clear();
    extrasBulk.busy = false;
    syncExtrasBulkToggleBtns();
    if (prev) {
      applyExtrasBulkVisuals(prev);
      hideAdminBulkBar(`extras:${prev}`);
    }
  };

  const syncExtrasBulkBar = () => {
    const sc = extrasBulk.scope;
    if (!sc) return;
    const listEl = document.getElementById(EXTRAS_BULK_META[sc].listId);
    const visibleIds = listEl
      ? Array.from(listEl.querySelectorAll<HTMLElement>('[data-bulk-id]')).map((r) => r.dataset.bulkId || '').filter(Boolean)
      : [];
    const visSet = new Set(visibleIds);
    Array.from(extrasBulk.selected).forEach((id) => {
      if (!visSet.has(id)) extrasBulk.selected.delete(id);
    });
    const isEn = getBridge()?.getState().lang === 'en';
    const actions: Array<{
      id: string;
      label: string;
      tone?: 'neutral' | 'blue' | 'amber' | 'emerald' | 'rose' | 'violet';
      confirmLabel?: string;
      onRun: () => Promise<void>;
    }> = [];

    if (sc === 'feedback') {
      actions.push({
        id: 'fb_resolve',
        label: isEn ? 'Mark Resolved' : 'Çözüldü İşaretle',
        tone: 'emerald',
        onRun: async () => {
          const ids = Array.from(extrasBulk.selected);
          extrasBulk.busy = true;
          syncExtrasBulkBar();
          let ok = 0;
          for (const id of ids) {
            try {
              await updateStudentFeedback(id, { status: 'resolved' });
              ok++;
            } catch { /* ignore */ }
          }
          exitExtrasBulkMode();
          getBridge()?.showToast(`${ok} ileti çözüldü olarak işaretlendi.`);
        },
      });
      actions.push({
        id: 'fb_del',
        label: isEn ? 'Delete' : 'Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: async () => {
          const ids = Array.from(extrasBulk.selected);
          extrasBulk.busy = true;
          syncExtrasBulkBar();
          let ok = 0;
          for (const id of ids) {
            try {
              await deleteStudentFeedback(id);
              ok++;
            } catch { /* ignore */ }
          }
          exitExtrasBulkMode();
          getBridge()?.showToast(`${ok} ileti silindi.`);
        },
      });
    } else if (sc === 'polls') {
      actions.push({
        id: 'poll_close',
        label: isEn ? 'Close Polls' : 'Kapat',
        tone: 'amber',
        onRun: async () => {
          const ids = new Set(extrasBulk.selected);
          const targets = getLiveStore().polls.filter((p) => ids.has(p.id));
          extrasBulk.busy = true;
          syncExtrasBulkBar();
          let ok = 0;
          for (const p of targets) {
            try {
              await saveLivePoll({
                id: p.id,
                question: p.question,
                options: p.options,
                targetProg: p.targetProg,
                active: false,
              });
              ok++;
            } catch { /* ignore */ }
          }
          exitExtrasBulkMode();
          getBridge()?.showToast(`${ok} anket kapatıldı.`);
        },
      });
      actions.push({
        id: 'poll_del',
        label: isEn ? 'Delete' : 'Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: async () => {
          const ids = Array.from(extrasBulk.selected);
          extrasBulk.busy = true;
          syncExtrasBulkBar();
          let ok = 0;
          for (const id of ids) {
            try {
              await deleteLivePoll(id);
              ok++;
            } catch { /* ignore */ }
          }
          exitExtrasBulkMode();
          getBridge()?.showToast(`${ok} anket silindi.`);
        },
      });
    } else if (sc === 'overrides') {
      const extendOv = async (addMs: number, lbl: string) => {
        const ids = new Set(extrasBulk.selected);
        const targets = getLiveStore().overrides.filter((o) => ids.has(o.id));
        extrasBulk.busy = true;
        syncExtrasBulkBar();
        const now = Date.now();
        let ok = 0;
        for (const o of targets) {
          const base = o.endAtMs && o.endAtMs > now ? o.endAtMs : now;
          try {
            await saveLessonOverride({ ...o, endAtMs: base + addMs });
            ok++;
          } catch { /* ignore */ }
        }
        exitExtrasBulkMode();
        getBridge()?.showToast(`${ok} değişikliğin süresi ${lbl} uzatıldı.`);
      };
      actions.push({
        id: 'ov_24h',
        label: isEn ? '+24h' : '+24 Saat',
        tone: 'amber',
        onRun: () => extendOv(24 * 60 * 60 * 1000, '+24 saat'),
      });
      actions.push({
        id: 'ov_7d',
        label: isEn ? '+7 Days' : '+7 Gün',
        tone: 'amber',
        onRun: () => extendOv(7 * 24 * 60 * 60 * 1000, '+7 gün'),
      });
      actions.push({
        id: 'ov_del',
        label: isEn ? 'Remove' : 'Kaldır',
        confirmLabel: isEn ? 'Confirm Remove' : 'Emin misin? Kaldır',
        tone: 'rose',
        onRun: async () => {
          const ids = Array.from(extrasBulk.selected);
          extrasBulk.busy = true;
          syncExtrasBulkBar();
          let ok = 0;
          for (const id of ids) {
            try {
              await deleteLessonOverride(id);
              ok++;
            } catch { /* ignore */ }
          }
          exitExtrasBulkMode();
          getBridge()?.showToast(`${ok} ders değişikliği kaldırıldı.`);
        },
      });
    } else if (sc === 'extra-lessons') {
      actions.push({
        id: 'ex_del',
        label: isEn ? 'Delete' : 'Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: async () => {
          const ids = Array.from(extrasBulk.selected);
          extrasBulk.busy = true;
          syncExtrasBulkBar();
          let ok = 0;
          for (const id of ids) {
            try {
              await deleteExtraLesson(id);
              ok++;
            } catch { /* ignore */ }
          }
          exitExtrasBulkMode();
          getBridge()?.showToast(`${ok} ek ders silindi.`);
        },
      });
    }

    renderAdminBulkBar({
      scope: `extras:${sc}`,
      selectedCount: extrasBulk.selected.size,
      totalCount: visibleIds.length,
      busy: extrasBulk.busy,
      isEn,
      onToggleSelectAll: () => {
        if (extrasBulk.selected.size >= visibleIds.length && visibleIds.length > 0) {
          extrasBulk.selected.clear();
        } else {
          visibleIds.forEach((id) => extrasBulk.selected.add(id));
        }
        getBridge()?.triggerHaptic('selection');
        applyExtrasBulkVisuals(sc);
        syncExtrasBulkBar();
      },
      onExit: () => {
        getBridge()?.triggerHaptic('selection');
        exitExtrasBulkMode();
      },
      actions,
    });
  };

  function syncExtrasBulkAfterRender() {
    syncExtrasBulkToggleBtns();
    if (extrasBulk.scope) {
      applyExtrasBulkVisuals(extrasBulk.scope);
      syncExtrasBulkBar();
    }
  }

  (Object.keys(EXTRAS_BULK_META) as Array<Exclude<ExtrasBulkScope, ''>>).forEach((sc) => {
    const { listId, btnId } = EXTRAS_BULK_META[sc];
    document.getElementById(btnId)?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      if (extrasBulk.scope === sc) {
        exitExtrasBulkMode();
        return;
      }
      const prev = extrasBulk.scope;
      extrasBulk.scope = sc;
      extrasBulk.selected.clear();
      extrasBulk.busy = false;
      if (prev) applyExtrasBulkVisuals(prev);
      syncExtrasBulkToggleBtns();
      applyExtrasBulkVisuals(sc);
      syncExtrasBulkBar();
    });

    const listEl = document.getElementById(listId);
    listEl?.addEventListener(
      'click',
      (e) => {
        if (extrasBulk.scope !== sc) return;
        const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-bulk-id]');
        if (!row || !listEl.contains(row)) return;
        e.preventDefault();
        e.stopPropagation();
        const id = row.dataset.bulkId || '';
        if (!id) return;
        if (extrasBulk.selected.has(id)) extrasBulk.selected.delete(id);
        else extrasBulk.selected.add(id);
        getBridge()?.triggerHaptic('selection');
        applyExtrasBulkVisuals(sc);
        syncExtrasBulkBar();
      },
      true
    );
  });

  window.addEventListener('inonu-admin-tab-changed', () => {
    if (extrasBulk.scope) exitExtrasBulkMode();
  });

  // Delegated actions for delete/toggle/feedback
  scrollBody.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;

    try {
      const fbToggle = t.closest<HTMLButtonElement>('[data-fb-toggle]');
      if (fbToggle) {
        const id = fbToggle.getAttribute('data-fb-toggle') || '';
        const fb = getLiveStore().feedbacks.find((x) => x.id === id);
        if (fb) {
          const nextStatus = fb.status === 'resolved' ? 'pending' : 'resolved';
          await updateStudentFeedback(id, { status: nextStatus });
          getBridge()?.triggerHaptic('selection');
          getBridge()?.showToast(nextStatus === 'resolved' ? 'Çözüldü olarak işaretlendi.' : 'Bekleyene alındı.');
        }
        return;
      }

      const fbSaveNote = t.closest<HTMLButtonElement>('[data-fb-save-note]');
      if (fbSaveNote) {
        const id = fbSaveNote.getAttribute('data-fb-save-note') || '';
        const inp = scrollBody.querySelector<HTMLInputElement>(`[data-fb-note-inp="${CSS.escape(id)}"]`);
        if (inp) {
          await updateStudentFeedback(id, { adminNote: inp.value.trim() });
          getBridge()?.triggerHaptic('selection');
          getBridge()?.showToast('Geri dönüt öğrenciye iletildi.');
        }
        return;
      }

      const maintDelHash = t.closest<HTMLButtonElement>('[data-maint-del-hash]');
      if (maintDelHash) {
        const hashToRemove = maintDelHash.getAttribute('data-maint-del-hash') || '';
        const cur = getLiveStore().maintenance;
        const idx = cur.allowedHashes.indexOf(hashToRemove);
        if (idx >= 0) {
          const nextHashes = cur.allowedHashes.filter((_, i) => i !== idx);
          const nextLabels = cur.allowedLabels.filter((_, i) => i !== idx);
          await saveMaintenanceConfig({
            active: cur.active,
            title: cur.title,
            message: cur.message,
            allowedHashes: nextHashes,
            allowedLabels: nextLabels,
          });
          getBridge()?.triggerHaptic('selection');
          getBridge()?.showToast('Numara izinli listeden kaldırıldı.');
        }
        return;
      }

      const fbDel = t.closest<HTMLButtonElement>('[data-fb-del]');
      if (fbDel) {
        await deleteStudentFeedback(fbDel.getAttribute('data-fb-del') || '');
        getBridge()?.showToast('İleti silindi.');
        return;
      }

      const pollVotersToggle = t.closest<HTMLButtonElement>('[data-poll-voters-toggle]');
      if (pollVotersToggle) {
        if (!getBridge()?.isAdmin()) return;
        const id = pollVotersToggle.getAttribute('data-poll-voters-toggle') || '';
        if (!id) return;
        getBridge()?.triggerHaptic('selection');
        if (expandedPollVoters.has(id)) {
          expandedPollVoters.delete(id);
          renderAdminLists(true);
        } else {
          expandedPollVoters.add(id);
          renderAdminLists(true);
          void fetchAdminPollVoters();
        }
        return;
      }

      const pollVotersRefresh = t.closest<HTMLButtonElement>('[data-poll-voters-refresh]');
      if (pollVotersRefresh) {
        if (!getBridge()?.isAdmin()) return;
        getBridge()?.triggerHaptic('selection');
        await fetchAdminPollVoters();
        getBridge()?.showToast('Oy veren listesi güncellendi.');
        return;
      }

      const pollLoginToggle = t.closest<HTMLButtonElement>('[data-poll-login-toggle]');
      if (pollLoginToggle) {
        const id = pollLoginToggle.getAttribute('data-poll-login-toggle') || '';
        const poll = getLiveStore().polls.find((p) => p.id === id);
        if (poll) {
          const nextLoginOnly = !poll.loginOnly;
          await saveLivePoll({ ...poll, loginOnly: nextLoginOnly });
          getBridge()?.triggerHaptic('selection');
          getBridge()?.showToast(
            nextLoginOnly
              ? 'Anket sadece giriş yapan öğrencilere açıldı.'
              : 'Anket herkese açıldı.'
          );
        }
        return;
      }

      const pollToggle = t.closest<HTMLButtonElement>('[data-poll-toggle]');
      if (pollToggle) {
        const id = pollToggle.getAttribute('data-poll-toggle') || '';
        const poll = getLiveStore().polls.find((p) => p.id === id);
        if (poll) {
          await saveLivePoll({ ...poll, active: !poll.active });
          getBridge()?.showToast(poll.active ? 'Anket kapatıldı.' : 'Anket açıldı.');
        }
        return;
      }
      const pollDel = t.closest<HTMLButtonElement>('[data-poll-del]');
      if (pollDel) {
        await deleteLivePoll(pollDel.getAttribute('data-poll-del') || '');
        getBridge()?.showToast('Anket silindi.');
        return;
      }
      const ovDel = t.closest<HTMLButtonElement>('[data-ov-del]');
      if (ovDel) {
        await deleteLessonOverride(ovDel.getAttribute('data-ov-del') || '');
        getBridge()?.showToast('Ders değişikliği kaldırıldı.');
        return;
      }
      const exDel = t.closest<HTMLButtonElement>('[data-ex-del]');
      if (exDel) {
        await deleteExtraLesson(exDel.getAttribute('data-ex-del') || '');
        getBridge()?.showToast('Ek ders silindi.');
        return;
      }
    } catch (err) {
      showExtrasWriteError(err);
    }
  });

  // Sync extra pane visibility + directional animation whenever switchAdminTab runs in legacyApp.ts
  const syncExtraPanesVisibility = (activeTab: string, dir: string = 'right') => {
    setOvSlotPickerOpen(false);
    Object.entries(EXTRA_PANE_IDS).forEach(([tabKey, domId]) => {
      const el = document.getElementById(domId);
      if (!el) return;
      const isMatch = activeTab === tabKey;
      el.classList.toggle('hidden', !isMatch);
      if (isMatch) {
        replayExtraPaneEnter(el, dir);
      }
    });
    const applyLockedProgToSeg = (segId: string, attr: string, locked: '' | 'tr' | 'en') => {
      const seg = document.getElementById(segId);
      if (!seg) return;
      seg.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach((btn) => {
        const val = btn.getAttribute(attr) || '';
        const shouldDisable = Boolean(locked && val !== locked);
        btn.disabled = shouldDisable;
        btn.classList.toggle('opacity-40', shouldDisable);
        btn.classList.toggle('pointer-events-none', shouldDisable);
      });
    };

    const lockedProg = getBridge()?.getProgramAdminLockedProg?.() || '';
    if (activeTab === 'hub') {
      renderAdminLists(true);
    } else if (activeTab === 'extras-overrides') {
      if (lockedProg) ovProgDraft = lockedProg;
      populateOvSlots();
      setSegActive('adminOvProgSeg', 'data-ov-prog', ovProgDraft);
      applyLockedProgToSeg('adminOvProgSeg', 'data-ov-prog', lockedProg);
      renderAdminLists(true);
    } else if (activeTab === 'extras-extra-lessons') {
      if (lockedProg) exProgDraft = lockedProg;
      syncExDateDefault();
      setSegActive('adminExProgSeg', 'data-ex-prog', exProgDraft);
      applyLockedProgToSeg('adminExProgSeg', 'data-ex-prog', lockedProg);
      renderAdminLists(true);
    } else if (activeTab === 'extras-banner') {
      syncBannerFormFromStore();
      renderAdminLists(true);
    } else if (activeTab === 'extras-polls') {
      if (lockedProg) pollProgDraft = lockedProg;
      setSegActive('adminPollProgSeg', 'data-poll-prog', pollProgDraft);
      applyLockedProgToSeg('adminPollProgSeg', 'data-poll-prog', lockedProg);
      if (getBridge()?.isAdmin()) {
        void fetchAdminPollVoters();
      } else {
        clearAdminPollVoters();
        expandedPollVoters.clear();
      }
      renderAdminLists(true);
    } else if (activeTab === 'site-settings') {
      maintDraftDirty = false;
      syncMaintenanceFormFromStore(true);
      renderAdminLists(true);
    } else if (activeTab === 'extras-feedback') {
      setSegActive('adminFbFilterSeg', 'data-fb-filter', fbFilterDraft);
      renderAdminLists(true);
    } else if (activeTab === 'extras-push') {
      if (!getBridge()?.isAdmin()) {
        getBridge()?.switchAdminTab('hub', true);
        return;
      }
      void refreshAdminPushPanel();
    }
  };

  // ==================== ADMIN WEB PUSH SENDER (MAIN ADMIN ONLY) ====================
  let lastPushStats: AdminPushStats | null = null;
  let pushSubTab: 'subscribed' | 'unsubscribed' = 'subscribed';
  let pushSendMode: 'bulk' | 'direct' = 'bulk';
  let pushScheduleMode: 'now' | 'schedule' = 'now';
  const selectedDirectSubIds = new Set<string>();

  const formatLocalDateTimeInput = (d: Date): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const syncPushScheduleDisplay = () => {
    const inp = document.getElementById('adminPushScheduleInput') as HTMLInputElement | null;
    const disp = document.getElementById('adminPushScheduleDisplay');
    if (!disp) return;
    const raw = (inp?.value || '').trim();
    const dt = raw ? new Date(raw) : null;
    if (dt && !Number.isNaN(dt.getTime())) {
      disp.textContent = dt.toLocaleString('tr-TR', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      disp.className = 'text-xs font-bold text-slate-900 dark:text-white truncate tabular-nums';
    } else {
      disp.textContent = 'Tarih ve saat seç...';
      disp.className = 'text-xs font-semibold text-slate-400 dark:text-slate-500 truncate tabular-nums';
    }
  };

  const syncPushScheduleModeUi = () => {
    const btnNow = document.getElementById('btnAdminPushTimeNow');
    const btnSched = document.getElementById('btnAdminPushTimeSched');
    const box = document.getElementById('adminPushScheduleBox');
    const submitBtn = document.getElementById('btnAdminPushSubmit') as HTMLButtonElement | null;
    const isSched = pushScheduleMode === 'schedule';

    if (btnNow) {
      btnNow.className = isSched
        ? 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition'
        : 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-600 text-white transition';
    }
    if (btnSched) {
      btnSched.className = isSched
        ? 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-600 text-white transition'
        : 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition';
    }
    box?.classList.toggle('hidden', !isSched);
    if (submitBtn && !submitBtn.disabled) {
      submitBtn.textContent = isSched ? 'Bildirimi Planla' : 'Bildirimi Gönder';
    }
    if (isSched) {
      const inp = document.getElementById('adminPushScheduleInput') as HTMLInputElement | null;
      if (inp && !inp.value) {
        const tom = new Date();
        tom.setDate(tom.getDate() + 1);
        tom.setHours(8, 15, 0, 0);
        inp.value = formatLocalDateTimeInput(tom);
      }
      syncPushScheduleDisplay();
    }
  };

  const syncPushHubVisibility = () => {
    const btn = document.getElementById('btnHubExtrasPush');
    if (btn) btn.classList.toggle('hidden', !Boolean(getBridge()?.isAdmin()));
  };

  let cachedPushVisitors: AppVisitorDoc[] = [];
  let resolvedSubSessionMap = new Map<string, { deviceId: string; visitor: AppVisitorDoc | null }>();

  const parseSubDeviceHints = (deviceLabel: string) => {
    const lbl = String(deviceLabel || '').toLowerCase();
    let platform: '' | 'ios' | 'android' | 'desktop' = '';
    if (/iphone|ipad/.test(lbl)) platform = 'ios';
    else if (/android/.test(lbl)) platform = 'android';
    else if (/windows|mac|linux/.test(lbl)) platform = 'desktop';
    const modelMatch = lbl.match(/\(([^)]+)\)/);
    const modelHint = modelMatch ? modelMatch[1].trim() : '';
    const parts = lbl.split('·').map((p) => p.trim());
    const browserHint = parts.length > 1 && parts[1] !== 'uygulama' && parts[1] !== 'tarayıcı' ? parts[1] : '';
    return { platform, modelHint, browserHint };
  };

  const rebuildResolvedSubSessions = (subs: PushSubscriberItem[], visitors: AppVisitorDoc[]) => {
    const nextMap = new Map<string, { deviceId: string; visitor: AppVisitorDoc | null }>();
    const visitorById = new Map<string, AppVisitorDoc>();
    for (const v of visitors) {
      if (v.id) visitorById.set(v.id.toLowerCase(), v);
    }

    const claimedVisitorIds = new Set<string>();
    const unmatchedSubs: PushSubscriberItem[] = [];

    // Pass 1: exact deviceId matches
    for (const sub of subs) {
      const cleanDevId = String(sub.deviceId || '').trim().toLowerCase();
      if (/^[a-f0-9]{32}$/.test(cleanDevId)) {
        const matched = visitorById.get(cleanDevId) || null;
        if (matched) claimedVisitorIds.add(matched.id.toLowerCase());
        nextMap.set(sub.id, { deviceId: cleanDevId, visitor: matched });
      } else {
        unmatchedSubs.push(sub);
      }
    }

    // Pass 2: match any older subscription without deviceId against existing sessions immediately
    for (const sub of unmatchedSubs) {
      const subHash = String(sub.studentHash || '').trim().toLowerCase();
      const hints = parseSubDeviceHints(sub.deviceLabel);
      const subTime = Number(sub.updatedAtMs) || Number(sub.createdAtMs) || 0;

      let bestVisitor: AppVisitorDoc | null = null;
      let bestScore = 0;

      for (const v of visitors) {
        const vId = v.id.toLowerCase();
        if (hints.platform && v.platform && hints.platform !== v.platform) continue;

        const vHash = String(v.studentHash || '').trim().toLowerCase();
        const vLoginHashes = (v.recentLogins || []).map((r) => String(r.studentHash || '').trim().toLowerCase());

        let score = 0;
        if (subHash) {
          if (vHash === subHash || vLoginHashes.includes(subHash)) {
            score += 100;
          } else if (vHash) {
            continue;
          }
        } else {
          if (!vHash) score += 25;
          else if (v.role === 'guest') score += 15;
        }

        if (v.pwa === Boolean(sub.isStandalone)) score += 20;
        if (hints.modelHint && v.deviceBrandModel.toLowerCase().includes(hints.modelHint)) score += 35;
        if (hints.browserHint && v.browser.toLowerCase().includes(hints.browserHint)) score += 20;
        if (sub.prog && v.prog && sub.prog === v.prog) score += 15;

        if (subTime > 0) {
          if (v.firstSeenAtMs > 0 && subTime >= v.firstSeenAtMs - 180_000 && subTime <= v.lastSeenAtMs + 180_000) {
            score += 35;
          } else if (v.lastSeenAtMs > 0 && Math.abs(v.lastSeenAtMs - subTime) <= 24 * 60 * 60 * 1000) {
            score += 18;
          } else if (v.lastSeenAtMs > 0 && Math.abs(v.lastSeenAtMs - subTime) <= 7 * 24 * 60 * 60 * 1000) {
            score += 6;
          }
        }

        if (!claimedVisitorIds.has(vId)) score += 12;

        if (score > bestScore) {
          bestScore = score;
          bestVisitor = v;
        }
      }

      if (bestVisitor && bestScore >= 35) {
        const matchedId = bestVisitor.id.toLowerCase();
        claimedVisitorIds.add(matchedId);
        nextMap.set(sub.id, { deviceId: matchedId, visitor: bestVisitor });
      } else {
        nextMap.set(sub.id, { deviceId: '', visitor: null });
      }
    }

    resolvedSubSessionMap = nextMap;
  };

  const resolveSubscriberDisplayName = (
    sub: PushSubscriberItem
  ): {
    name: string;
    last4: string;
    isGuest: boolean;
    shortCode: string;
    resolvedDeviceId: string;
    matchedVisitor: AppVisitorDoc | null;
  } => {
    const resolved = resolvedSubSessionMap.get(sub.id);
    const matchedVisitor = resolved?.visitor || null;
    const resolvedDeviceId = resolved?.deviceId || String(sub.deviceId || '').trim().toLowerCase();
    const students = getBridge()?.getAdminStudents?.() || [];
    const lookupHash = (sub.studentHash || matchedVisitor?.studentHash || '').toLowerCase();
    const matched = lookupHash
      ? students.find((st) => String(st.authHash || '').toLowerCase() === lookupHash)
      : undefined;
    const resolvedName = (sub.studentName || matched?.name || matchedVisitor?.studentName || '').trim();
    const isGuest = !resolvedName;
    const name = resolvedName || 'Anonim Cihaz';
    const last4 = sub.studentLast4 || matched?.last4 || matchedVisitor?.last4 || '';
    const rawCode = (resolvedDeviceId || sub.id || '').trim();
    const shortCode = rawCode ? rawCode.slice(0, 8) : '';
    return { name, last4, isGuest, shortCode, resolvedDeviceId, matchedVisitor };
  };

  let activePushSubDetailId = '';

  const closePushSubDetailModal = () => {
    const overlay = document.getElementById('adminPushSubDetailModal');
    if (!overlay || overlay.classList.contains('hidden')) return;
    activePushSubDetailId = '';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.classList.add('opacity-0');
    const card = document.getElementById('adminPushSubDetailCard');
    card?.classList.add('scale-95', 'translate-y-2');
    window.setTimeout(() => {
      overlay.classList.add('hidden');
      getBridge()?.syncModalScrollLock();
    }, 180);
  };

  const copyTextSafe = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall back below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  };

  const ensurePushSubDetailModal = (): HTMLElement => {
    let overlay = document.getElementById('adminPushSubDetailModal');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'adminPushSubDetailModal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.className =
      'fixed inset-0 z-[74] hidden bg-black/40 backdrop-blur-md ios-safe-modal flex items-center justify-center p-3 min-[360px]:p-4 opacity-0 transition-opacity duration-200';
    overlay.innerHTML = `
      <div id="adminPushSubDetailCard" class="ios-glass rounded-3xl max-w-[360px] w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl transform scale-95 translate-y-2 transition-transform duration-200">
        <div class="shrink-0 grid grid-cols-[32px_1fr_32px] items-center gap-2 px-4 pt-3.5 pb-2.5 border-b border-slate-200/50 dark:border-slate-800/70">
          <span class="w-8 h-8" aria-hidden="true"></span>
          <h3 class="text-[13.5px] font-bold text-slate-900 dark:text-white truncate text-center">Cihaz Detayı</h3>
          <button id="btnCloseAdminPushSubDetail" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 transition" aria-label="Kapat">✕</button>
        </div>
        <div id="adminPushSubDetailBody" class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3.5 space-y-3"></div>
        <div id="adminPushSubDetailFooter" class="shrink-0 px-4 py-3 border-t border-slate-200/60 dark:border-slate-800/80 space-y-2"></div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) closePushSubDetailModal();
    });
    overlay.querySelector('#btnCloseAdminPushSubDetail')?.addEventListener('click', closePushSubDetailModal);

    overlay.addEventListener('click', async (ev) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest<HTMLButtonElement>('[data-push-detail-copy]');
      if (copyBtn) {
        const val = copyBtn.getAttribute('data-push-detail-copy') || '';
        if (!val) return;
        const ok = await copyTextSafe(val);
        getBridge()?.triggerHaptic('selection');
        getBridge()?.showToast(ok ? 'Cihaz kodu kopyalandı.' : 'Kopyalanamadı.');
        return;
      }

      const findSessionBtn = target.closest<HTMLButtonElement>('[data-push-detail-find-session]');
      if (findSessionBtn) {
        const devId = (findSessionBtn.getAttribute('data-push-detail-find-session') || '').trim().toLowerCase();
        if (!devId) return;
        getBridge()?.triggerHaptic('selection');
        closePushSubDetailModal();
        window.dispatchEvent(
          new CustomEvent('inonu-open-analytics-search', { detail: { query: devId, deviceId: devId } })
        );
        getBridge()?.switchAdminTab('extras-analytics', true);
        return;
      }

      const directBtn = target.closest<HTMLButtonElement>('[data-push-detail-direct]');
      if (directBtn) {
        const subId = directBtn.getAttribute('data-push-detail-direct') || '';
        if (!subId) return;
        selectedDirectSubIds.add(subId);
        pushSendMode = 'direct';
        renderPushSubscribersList();
        syncPushModeUi();
        getBridge()?.triggerHaptic('selection');
        closePushSubDetailModal();
        const titleInp = document.getElementById('adminPushTitleInput') as HTMLInputElement | null;
        titleInp?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        window.setTimeout(() => titleInp?.focus(), 220);
        return;
      }

      const delBtn = target.closest<HTMLButtonElement>('[data-push-detail-del]');
      if (delBtn) {
        const subId = delBtn.getAttribute('data-push-detail-del') || '';
        if (!subId) return;
        delBtn.disabled = true;
        const ok = await deleteAdminPushSubscriber(subId);
        if (ok) {
          selectedDirectSubIds.delete(subId);
          closePushSubDetailModal();
          getBridge()?.showToast('Abone cihaz listeden silindi.');
          void refreshAdminPushPanel();
        } else {
          delBtn.disabled = false;
          getBridge()?.showToast('Abone cihaz silinemedi.');
        }
      }
    });

    return overlay;
  };

  const openPushSubDetailModal = (sub: PushSubscriberItem) => {
    const overlay = ensurePushSubDetailModal();
    const bodyEl = document.getElementById('adminPushSubDetailBody');
    const footerEl = document.getElementById('adminPushSubDetailFooter');
    if (!bodyEl || !footerEl) return;

    activePushSubDetailId = sub.id;
    const info = resolveSubscriberDisplayName(sub);
    const v = info.matchedVisitor;
    const effectiveDeviceId = info.resolvedDeviceId;
    const displayCode = effectiveDeviceId || sub.id || '—';
    const deviceTxt = v?.deviceBrandModel
      ? `${v.deviceBrandModel}${v.browser ? ` · ${v.browser}` : ''}`
      : sub.deviceLabel || (sub.isStandalone ? 'Uygulama (PWA)' : 'Web Tarayıcı');
    const metaParts = [
      (sub.prog || v?.prog) ? String(sub.prog || v?.prog).toUpperCase() : '',
      (sub.mbu || v?.mbu) ? `MBU ${sub.mbu || v?.mbu}` : '',
      (sub.lab || v?.lab) ? `Lab ${sub.lab || v?.lab}` : '',
    ].filter(Boolean);

    const fmtFullDt = (ms?: number) =>
      ms && ms > 0
        ? new Date(ms).toLocaleString('tr-TR', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '—';

    const showCreated = Boolean(sub.createdAtMs && sub.createdAtMs > 0 && Math.abs((sub.updatedAtMs || 0) - sub.createdAtMs) > 60_000);
    const isSessionLive = Boolean(v && v.isOnline && Date.now() - v.lastSeenAtMs <= 120_000);
    const lastKnownLogin = info.isGuest && v?.recentLogins?.length ? v.recentLogins[0] : null;
    const prefs = sub.prefs || {};
    const catSpecs: Array<{ key: keyof PushCategoryPrefs; label: string }> = [
      { key: 'announcements', label: 'Duyurular' },
      { key: 'cancellations', label: 'Ders İptalleri' },
      { key: 'overrides', label: 'Saat / Amfi' },
      { key: 'polls', label: 'Canlı Anketler' },
    ];

    bodyEl.innerHTML = `
      <div class="ios-pill-control rounded-2xl p-3 flex items-center gap-3">
        <span class="w-10 h-10 rounded-2xl ${info.isGuest ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300' : 'bg-blue-500/15 text-blue-600 dark:text-blue-400'} flex items-center justify-center shrink-0">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            ${
              info.isGuest
                ? '<path stroke-linecap="round" stroke-linejoin="round" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z"/>'
                : '<path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>'
            }
          </svg>
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 flex-wrap">
            <p class="text-[13px] font-bold text-slate-900 dark:text-white truncate">${escapeHtml(info.name)}</p>
            ${info.last4 ? `<span class="text-[10.5px] font-mono text-slate-400">••${escapeHtml(info.last4)}</span>` : ''}
          </div>
          <div class="flex items-center gap-1.5 flex-wrap mt-1">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${info.isGuest ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'}">${info.isGuest ? 'Anonim / Misafir' : 'Kayıtlı Öğrenci'}</span>
            ${isSessionLive ? `<span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">Çevrimiçi</span>` : ''}
            ${metaParts.length ? `<span class="px-2 py-0.5 rounded-full bg-slate-500/12 text-slate-600 dark:text-slate-300 text-[10px] font-semibold">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
          </div>
          ${
            lastKnownLogin?.studentName
              ? `<p class="text-[10.5px] text-amber-700 dark:text-amber-300 font-semibold mt-1 truncate">Son giriş: ${escapeHtml(lastKnownLogin.studentName)}${lastKnownLogin.maskedId ? ` (${escapeHtml(lastKnownLogin.maskedId)})` : ''}</p>`
              : ''
          }
        </div>
      </div>

      <div class="ios-pill-control rounded-2xl p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Cihaz Kodu (Device ID)</span>
          <button type="button" data-push-detail-copy="${escapeHtml(displayCode)}" class="ios-press px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-300 text-[10.5px] font-bold hover:bg-blue-500/25 transition">Kopyala</button>
        </div>
        <div class="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100 break-all select-all leading-relaxed bg-slate-500/8 rounded-xl px-2.5 py-2">${escapeHtml(displayCode)}</div>
        ${
          effectiveDeviceId && sub.id && effectiveDeviceId !== sub.id
            ? `<p class="text-[10px] text-slate-400 font-mono truncate">Abonelik ID: ${escapeHtml(sub.id.slice(0, 16))}…</p>`
            : ''
        }
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="ios-pill-control rounded-2xl p-2.5 space-y-0.5">
          <span class="block text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Cihaz &amp; Mod</span>
          <span class="block text-[11.5px] font-bold text-slate-900 dark:text-white leading-snug break-words">${escapeHtml(deviceTxt)}</span>
          <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded-md bg-slate-500/10 text-[9.5px] font-semibold text-slate-500 dark:text-slate-300">${sub.isStandalone || v?.pwa ? 'Uygulama (PWA)' : 'Web Tarayıcı'}</span>
        </div>
        <div class="ios-pill-control rounded-2xl p-2.5 space-y-0.5">
          <span class="block text-[9.5px] font-bold uppercase tracking-wider text-slate-400">${v?.lastSeenAtMs ? 'Son Görülme' : 'Son Güncelleme'}</span>
          <span class="block text-[11px] font-bold text-slate-900 dark:text-white tabular-nums leading-snug">${escapeHtml(fmtFullDt(v?.lastSeenAtMs || sub.updatedAtMs))}</span>
          ${showCreated ? `<span class="block text-[9.5px] text-slate-400 tabular-nums pt-0.5">İlk: ${escapeHtml(fmtFullDt(sub.createdAtMs))}</span>` : v?.visitCount ? `<span class="block text-[9.5px] text-slate-400 tabular-nums pt-0.5">${v.visitCount} ziyaret</span>` : ''}
        </div>
      </div>

      ${
        v && (v.geoLabel || v.lastIp)
          ? `<div class="ios-pill-control rounded-2xl px-3 py-2 flex items-center justify-between gap-2 text-[10.5px]">
              <span class="text-slate-500 dark:text-slate-400 truncate">${escapeHtml(v.geoLabel || 'Konum bilgisi yok')}</span>
              ${v.lastIp ? `<span class="font-mono font-semibold text-slate-700 dark:text-slate-200 shrink-0 tabular-nums">${escapeHtml(v.lastIp)}</span>` : ''}
            </div>`
          : ''
      }

      <div class="ios-pill-control rounded-2xl p-3 space-y-2">
        <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Bildirim Tercihleri</span>
        <div class="grid grid-cols-2 gap-1.5">
          ${catSpecs
            .map((c) => {
              const on = prefs[c.key] !== false;
              return `
                <div class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl ${on ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-slate-500/10 text-slate-400 line-through'} text-[10.5px] font-semibold">
                  <span class="w-1.5 h-1.5 rounded-full shrink-0 ${on ? 'bg-emerald-500' : 'bg-slate-400'}"></span>
                  <span class="truncate">${escapeHtml(c.label)}</span>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;

    footerEl.innerHTML = `
      <div class="flex items-center gap-2">
        ${
          effectiveDeviceId
            ? `<button type="button" data-push-detail-find-session="${escapeHtml(effectiveDeviceId)}" class="ios-press flex-1 min-w-0 py-2 px-2.5 rounded-full ios-pill-control text-[11px] font-bold text-slate-800 dark:text-slate-100 text-center whitespace-nowrap">Oturumlarda Bul</button>`
            : ''
        }
        <button type="button" data-push-detail-direct="${escapeHtml(sub.id)}" class="ios-press flex-1 min-w-0 vibrant-cta-btn py-2 px-2.5 rounded-full text-[11px] font-bold text-center whitespace-nowrap">Özel Bildirim</button>
      </div>
      <button type="button" data-push-detail-del="${escapeHtml(sub.id)}" class="ios-press w-full py-1.5 px-3 rounded-full bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-[11px] font-semibold transition">Aboneliği Sil</button>
    `;

    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    getBridge()?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
    window.requestAnimationFrame(() => {
      overlay.classList.remove('opacity-0');
      const card = document.getElementById('adminPushSubDetailCard');
      card?.classList.remove('scale-95', 'translate-y-2');
    });
  };

  const syncPushModeUi = () => {
    const btnAll = document.getElementById('btnAdminPushModeAll');
    const btnDir = document.getElementById('btnAdminPushModeDirect');
    const directBox = document.getElementById('adminPushDirectBox');
    const bulkFilters = document.getElementById('adminPushBulkFilters');
    const chipsWrap = document.getElementById('adminPushDirectChips');
    const isDirect = pushSendMode === 'direct';

    if (btnAll) {
      btnAll.className = isDirect
        ? 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition'
        : 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-600 text-white transition';
    }
    if (btnDir) {
      btnDir.className = isDirect
        ? 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-600 text-white transition'
        : 'ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition';
    }
    directBox?.classList.toggle('hidden', !isDirect);
    bulkFilters?.classList.toggle('hidden', isDirect);

    if (chipsWrap) {
      const subs = lastPushStats?.subscribers || [];
      const chosen = subs.filter((s) => selectedDirectSubIds.has(s.id));
      if (!chosen.length) {
        chipsWrap.innerHTML = `<span class="text-[11px] text-slate-400">Yukarıdaki <strong>Açanlar</strong> listesinden kişi veya cihaz seçin.</span>`;
      } else {
        chipsWrap.innerHTML = chosen
          .map((s) => {
            const info = resolveSubscriberDisplayName(s);
            const label = info.last4
              ? `${info.name} (••${info.last4})`
              : info.isGuest && info.shortCode
                ? `${info.name} (#${info.shortCode})`
                : info.name;
            return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-[11px] font-semibold">
              <span class="truncate max-w-[180px]">${escapeHtml(label)}</span>
              <button type="button" data-push-chip-remove="${escapeHtml(s.id)}" class="hover:text-rose-500 font-bold" aria-label="Kaldır">×</button>
            </span>`;
          })
          .join('');
      }
    }
  };

  const renderPushSubscribersList = () => {
    const listEl = document.getElementById('adminPushSubList');
    const subBadge = document.getElementById('adminPushSubCountBadge');
    const unsubBadge = document.getElementById('adminPushUnsubCountBadge');
    const tabSub = document.getElementById('btnAdminPushTabSub');
    const tabUnsub = document.getElementById('btnAdminPushTabUnsub');
    const searchInp = document.getElementById('adminPushSubSearch') as HTMLInputElement | null;
    const q = (searchInp?.value || '').trim().toLocaleLowerCase('tr');

    const subs = lastPushStats?.subscribers || [];
    const students = (getBridge()?.getAdminStudents?.() || []).filter((st) => st.active !== false);
    const subscribedHashSet = new Set(subs.map((s) => s.studentHash.toLowerCase()).filter(Boolean));
    const unsubscribedStudents = students.filter((st) => !subscribedHashSet.has(String(st.authHash || '').toLowerCase()));

    if (subBadge) subBadge.textContent = String(subs.length);
    if (unsubBadge) unsubBadge.textContent = String(unsubscribedStudents.length);

    if (tabSub) {
      tabSub.className =
        pushSubTab === 'subscribed'
          ? 'ios-press flex-1 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-blue-600 text-white transition'
          : 'ios-press flex-1 px-3 py-1.5 rounded-xl text-[11px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition';
    }
    if (tabUnsub) {
      tabUnsub.className =
        pushSubTab === 'unsubscribed'
          ? 'ios-press flex-1 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-blue-600 text-white transition'
          : 'ios-press flex-1 px-3 py-1.5 rounded-xl text-[11px] font-semibold ios-pill-control text-slate-600 dark:text-slate-300 transition';
    }

    if (!listEl) return;

    if (pushSubTab === 'subscribed') {
      const filtered = subs.filter((s) => {
        if (!q) return true;
        const info = resolveSubscriberDisplayName(s);
        const v = info.matchedVisitor;
        const hay = `${info.name} ${info.last4} ${info.resolvedDeviceId} ${s.deviceId} ${s.id} ${s.deviceLabel} ${v?.deviceBrandModel || ''} ${v?.lastIp || ''} ${v?.geoLabel || ''} ${s.prog} ${s.mbu} ${s.lab}`.toLocaleLowerCase('tr');
        return hay.includes(q);
      });
      if (!filtered.length) {
        listEl.innerHTML = `<div class="rounded-2xl ios-pill-control p-3 text-center text-[11px] text-slate-400">${subs.length ? 'Aramaya uygun abone bulunamadı.' : 'Henüz bildirimleri açan cihaz yok.'}</div>`;
        return;
      }
      listEl.innerHTML = filtered
        .map((s) => {
          const info = resolveSubscriberDisplayName(s);
          const isChecked = selectedDirectSubIds.has(s.id);
          const metaParts = [
            s.prog ? s.prog.toUpperCase() : '',
            s.mbu ? `MBU ${s.mbu}` : '',
            s.lab ? `Lab ${s.lab}` : '',
          ].filter(Boolean);
          const deviceTxt = s.deviceLabel || (s.isStandalone ? 'Uygulama (PWA)' : 'Tarayıcı');
          const dt = s.updatedAtMs
            ? new Date(s.updatedAtMs).toLocaleString('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
            : '';
          return `
            <div class="ios-pill-control rounded-2xl px-3 py-2 flex items-center gap-2.5 hover:bg-slate-500/8 transition">
              <input type="checkbox" data-push-sub-select="${escapeHtml(s.id)}" ${isChecked ? 'checked' : ''} aria-label="${escapeHtml(info.name)} seç" />
              <button type="button" data-push-sub-detail="${escapeHtml(s.id)}" class="min-w-0 flex-1 text-left cursor-pointer focus:outline-none">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(info.name)}</span>
                  ${
                    info.last4
                      ? `<span class="text-[10px] font-mono text-slate-400">••${escapeHtml(info.last4)}</span>`
                      : info.isGuest && info.shortCode
                        ? `<span class="px-1.5 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-300 text-[9.5px] font-mono font-bold">#${escapeHtml(info.shortCode)}</span>`
                        : ''
                  }
                  ${metaParts.length ? `<span class="px-1.5 py-0.5 rounded-md bg-blue-500/12 text-blue-600 dark:text-blue-300 text-[9.5px] font-bold">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
                </div>
                <div class="flex items-center gap-2 text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  <span class="truncate">${escapeHtml(deviceTxt)}</span>
                  ${dt ? `<span class="text-[10px] text-slate-400 shrink-0 tabular-nums">· ${escapeHtml(dt)}</span>` : ''}
                </div>
              </button>
              <button type="button" data-push-sub-detail="${escapeHtml(s.id)}" class="ios-press p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0 transition" aria-label="Cihaz detayını aç">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
              </button>
              <button type="button" data-push-sub-del="${escapeHtml(s.id)}" class="ios-press px-2 py-1 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 text-[10.5px] font-semibold shrink-0 hover:bg-rose-500/20 transition">Sil</button>
            </div>
          `;
        })
        .join('');
    } else {
      const filtered = unsubscribedStudents.filter((st) => {
        if (!q) return true;
        const hay = `${st.name} ${st.last4} ${st.lang} ${st.mbu} ${st.lab}`.toLocaleLowerCase('tr');
        return hay.includes(q);
      });
      if (!students.length) {
        listEl.innerHTML = `<div class="rounded-2xl ios-pill-control p-3 text-center text-[11px] text-slate-400">Öğrenci listesi yükleniyor...</div>`;
        return;
      }
      if (!filtered.length) {
        listEl.innerHTML = `<div class="rounded-2xl ios-pill-control p-3 text-center text-[11px] text-slate-400">${unsubscribedStudents.length ? 'Aramaya uygun öğrenci bulunamadı.' : 'Tüm kayıtlı öğrenciler bildirimleri açmış!'}</div>`;
        return;
      }
      listEl.innerHTML = filtered
        .slice(0, 120)
        .map((st) => {
          const metaParts = [
            st.lang ? st.lang.toUpperCase() : '',
            st.mbu ? `MBU ${st.mbu}` : '',
            st.lab ? `Lab ${st.lab}` : '',
          ].filter(Boolean);
          return `
            <div class="ios-pill-control rounded-2xl px-3 py-2 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(st.name)}</span>
                  ${st.last4 ? `<span class="text-[10px] font-mono text-slate-400">••${escapeHtml(st.last4)}</span>` : ''}
                </div>
                ${metaParts.length ? `<p class="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(metaParts.join(' · '))}</p>` : ''}
              </div>
              <span class="px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-500 dark:text-slate-400 text-[10px] font-semibold shrink-0">Kapalı</span>
            </div>
          `;
        })
        .join('');
    }
  };

  const renderPushStats = (stats: AdminPushStats | null) => {
    lastPushStats = stats;
    const countHub = document.getElementById('countHubPush');
    const statsLine = document.getElementById('adminPushStatsLine');
    const vapidWarn = document.getElementById('adminPushVapidWarn');
    const histList = document.getElementById('adminPushHistoryList');
    const clearHistBtn = document.getElementById('btnAdminPushClearHistory');

    if (!stats) {
      if (statsLine) statsLine.textContent = 'Abone bilgisi alınamadı (Worker güncellemesi gerekebilir).';
      return;
    }

    // Drop any selected direct IDs that no longer exist
    const validIds = new Set((stats.subscribers || []).map((s) => s.id));
    for (const id of Array.from(selectedDirectSubIds)) {
      if (!validIds.has(id)) selectedDirectSubIds.delete(id);
    }

    if (countHub) countHub.textContent = String(stats.total);
    if (statsLine) {
      statsLine.textContent = `Toplam ${stats.total} abone cihaz (TR: ${stats.trCount}, EN: ${stats.enCount}${stats.unknownCount ? `, Misafir/Diğer: ${stats.unknownCount}` : ''})`;
    }
    if (vapidWarn) vapidWarn.classList.toggle('hidden', stats.vapidConfigured);
    rebuildResolvedSubSessions(stats.subscribers || [], cachedPushVisitors);
    renderPushSubscribersList();
    syncPushModeUi();

    const schedWrap = document.getElementById('adminPushScheduledWrap');
    const schedList = document.getElementById('adminPushScheduledList');
    const schedCount = document.getElementById('adminPushScheduledCount');
    const scheduledItems = Array.isArray(stats.scheduled) ? stats.scheduled : [];
    if (schedCount) schedCount.textContent = String(scheduledItems.length);
    if (schedWrap) schedWrap.classList.toggle('hidden', scheduledItems.length === 0);
    if (schedList && scheduledItems.length > 0) {
      schedList.innerHTML = scheduledItems
        .map((item) => {
          const dt = new Date(item.scheduledForMs).toLocaleString('tr-TR', {
            day: '2-digit',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          });
          const scopeText = item.targetLabel
            ? item.targetLabel
            : [
                item.targetProg ? item.targetProg.toUpperCase() : 'TR+EN',
                item.targetMbu ? `MBU ${item.targetMbu}` : '',
                item.targetLab ? `Lab ${item.targetLab}` : '',
              ]
                .filter(Boolean)
                .join(' · ');
          return `
            <div class="admin-glass-section p-3 space-y-1 border border-amber-500/25">
              <div class="flex items-start justify-between gap-2">
                <p class="text-xs font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(item.title)}</p>
                <div class="flex items-center gap-1.5 shrink-0">
                  <span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold tabular-nums">${escapeHtml(dt)}</span>
                  <button type="button" data-push-sched-cancel="${escapeHtml(item.id)}" class="ios-press px-2 py-0.5 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 text-[10px] font-semibold hover:bg-rose-500/20 transition">İptal</button>
                </div>
              </div>
              <p class="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">${escapeHtml(item.body)}</p>
              <div class="text-[10px] text-slate-400 pt-0.5 truncate">${escapeHtml(scopeText)}</div>
            </div>
          `;
        })
        .join('');
    }

    if (clearHistBtn) clearHistBtn.classList.toggle('hidden', !stats.history.length);
    if (histList) {
      if (!stats.history.length) {
        histList.innerHTML = `<div class="admin-glass-section p-4 text-center text-xs text-slate-400">Henüz bildirim gönderilmedi.</div>`;
      } else {
        histList.innerHTML = stats.history
          .map((h) => {
            const dt = new Date(h.sentAtMs || Date.now()).toLocaleString('tr-TR', {
              day: '2-digit',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            });
            const scopeText = h.targetLabel
              ? h.targetLabel
              : [
                  h.targetProg ? h.targetProg.toUpperCase() : 'TR+EN',
                  h.targetMbu ? `MBU ${h.targetMbu}` : '',
                  h.targetLab ? `Lab ${h.targetLab}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
            return `
              <div class="admin-glass-section p-3 space-y-1">
                <div class="flex items-start justify-between gap-2">
                  <p class="text-xs font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(h.title)}</p>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">${h.delivered}/${h.targeted}</span>
                    <button type="button" data-push-hist-del="${escapeHtml(h.id)}" class="ios-press px-2 py-0.5 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 text-[10px] font-semibold hover:bg-rose-500/20 transition">Sil</button>
                  </div>
                </div>
                <p class="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">${escapeHtml(h.body)}</p>
                <div class="flex items-center justify-between gap-2 text-[10px] text-slate-400 pt-0.5">
                  <span class="truncate">${escapeHtml(scopeText)}</span>
                  <span class="tabular-nums shrink-0">${escapeHtml(dt)}</span>
                </div>
              </div>
            `;
          })
          .join('');
      }
    }
  };

  const refreshAdminPushPanel = async () => {
    if (!getBridge()?.isAdmin()) return;
    getBridge()?.ensureAdminCommandDataLoaded?.();
    const [stats, analytics] = await Promise.all([
      fetchAdminPushStats(),
      refreshAdminAnalytics(false).catch(() => null),
    ]);
    if (analytics && Array.isArray(analytics.allVisitors)) {
      cachedPushVisitors = analytics.allVisitors;
    }
    renderPushStats(stats);
  };

  document.getElementById('btnAdminPushRefresh')?.addEventListener('click', () => {
    void refreshAdminPushPanel();
  });

  document.getElementById('btnAdminPushTabSub')?.addEventListener('click', () => {
    pushSubTab = 'subscribed';
    renderPushSubscribersList();
  });

  document.getElementById('btnAdminPushTabUnsub')?.addEventListener('click', () => {
    pushSubTab = 'unsubscribed';
    getBridge()?.ensureAdminCommandDataLoaded?.();
    renderPushSubscribersList();
  });

  document.getElementById('adminPushSubSearch')?.addEventListener('input', () => {
    renderPushSubscribersList();
  });

  document.getElementById('btnAdminPushModeAll')?.addEventListener('click', () => {
    pushSendMode = 'bulk';
    syncPushModeUi();
  });

  document.getElementById('btnAdminPushModeDirect')?.addEventListener('click', () => {
    pushSendMode = 'direct';
    syncPushModeUi();
  });

  document.getElementById('btnAdminPushClearDirect')?.addEventListener('click', () => {
    selectedDirectSubIds.clear();
    renderPushSubscribersList();
    syncPushModeUi();
  });

  document.getElementById('adminPushDirectChips')?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-push-chip-remove]');
    if (!btn) return;
    const id = btn.getAttribute('data-push-chip-remove') || '';
    if (id) {
      selectedDirectSubIds.delete(id);
      renderPushSubscribersList();
      syncPushModeUi();
    }
  });

  document.getElementById('adminPushSubList')?.addEventListener('change', (ev) => {
    const cb = (ev.target as HTMLElement | null)?.closest<HTMLInputElement>('input[data-push-sub-select]');
    if (!cb) return;
    const id = cb.getAttribute('data-push-sub-select') || '';
    if (!id) return;
    if (cb.checked) {
      selectedDirectSubIds.add(id);
      pushSendMode = 'direct';
    } else {
      selectedDirectSubIds.delete(id);
    }
    syncPushModeUi();
  });

  document.getElementById('adminPushSubList')?.addEventListener('click', async (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const delBtn = target.closest<HTMLButtonElement>('[data-push-sub-del]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-push-sub-del') || '';
      if (!id) return;
      delBtn.disabled = true;
      const ok = await deleteAdminPushSubscriber(id);
      if (ok) {
        selectedDirectSubIds.delete(id);
        if (activePushSubDetailId === id) closePushSubDetailModal();
        getBridge()?.showToast('Abone cihaz listeden silindi.');
        void refreshAdminPushPanel();
      } else {
        delBtn.disabled = false;
        getBridge()?.showToast('Abone cihaz silinemedi.');
      }
      return;
    }

    const detailBtn = target.closest<HTMLElement>('[data-push-sub-detail]');
    if (detailBtn) {
      const id = detailBtn.getAttribute('data-push-sub-detail') || '';
      const sub = (lastPushStats?.subscribers || []).find((s) => s.id === id);
      if (sub) {
        getBridge()?.triggerHaptic('selection');
        openPushSubDetailModal(sub);
      }
    }
  });

  document.getElementById('adminPushHistoryList')?.addEventListener('click', async (ev) => {
    const delBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-push-hist-del]');
    if (!delBtn) return;
    const id = delBtn.getAttribute('data-push-hist-del') || '';
    if (!id) return;
    delBtn.disabled = true;
    const ok = await deleteAdminPushHistory(id);
    if (ok) {
      getBridge()?.showToast('Bildirim kaydı silindi.');
      void refreshAdminPushPanel();
    } else {
      delBtn.disabled = false;
      getBridge()?.showToast('Bildirim kaydı silinemedi.');
    }
  });

  document.getElementById('btnAdminPushClearHistory')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnAdminPushClearHistory') as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    const ok = await deleteAdminPushHistory('all');
    if (btn) btn.disabled = false;
    if (ok) {
      getBridge()?.showToast('Tüm bildirim geçmişi temizlendi.');
      void refreshAdminPushPanel();
    } else {
      getBridge()?.showToast('Geçmiş temizlenemedi.');
    }
  });

  document.getElementById('btnAdminPushTimeNow')?.addEventListener('click', () => {
    pushScheduleMode = 'now';
    syncPushScheduleModeUi();
  });

  document.getElementById('btnAdminPushTimeSched')?.addEventListener('click', () => {
    pushScheduleMode = 'schedule';
    syncPushScheduleModeUi();
  });

  document.getElementById('btnAdminPushSchedulePicker')?.addEventListener('click', () => {
    const inp = document.getElementById('adminPushScheduleInput') as HTMLInputElement | null;
    getBridge()?.triggerHaptic('selection');
    getBridge()?.openDateTimePicker({
      mode: 'datetime',
      title: 'Bildirim Gönderim Zamanı',
      initialValue: inp?.value || '',
      onApply: (val) => {
        if (inp) inp.value = val || '';
        syncPushScheduleDisplay();
      },
    });
  });

  document.getElementById('adminPushScheduleBox')?.addEventListener('click', (ev) => {
    const presetBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-push-sched-preset]');
    if (!presetBtn) return;
    const preset = presetBtn.getAttribute('data-push-sched-preset');
    const inp = document.getElementById('adminPushScheduleInput') as HTMLInputElement | null;
    if (!inp) return;
    const d = new Date();
    if (preset === 'tom-0815') {
      d.setDate(d.getDate() + 1);
      d.setHours(8, 15, 0, 0);
    } else if (preset === 'tonight-2100') {
      d.setHours(21, 0, 0, 0);
      if (d.getTime() <= Date.now() + 60_000) d.setDate(d.getDate() + 1);
    } else if (preset === 'plus-1h') {
      d.setTime(Date.now() + 60 * 60 * 1000);
    }
    inp.value = formatLocalDateTimeInput(d);
    syncPushScheduleDisplay();
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('adminPushScheduledList')?.addEventListener('click', async (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-push-sched-cancel]');
    if (!btn) return;
    const id = btn.getAttribute('data-push-sched-cancel') || '';
    if (!id) return;
    btn.disabled = true;
    const ok = await cancelAdminScheduledPush(id);
    if (ok) {
      getBridge()?.showToast('Planlanmış bildirim iptal edildi.');
      void refreshAdminPushPanel();
    } else {
      btn.disabled = false;
      getBridge()?.showToast('İptal edilemedi.');
    }
  });

  document.getElementById('adminPushForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const bridge = getBridge();
    if (!bridge?.isAdmin()) {
      bridge?.showToast('Sadece ana yönetici bildirim gönderebilir.');
      return;
    }
    const titleInp = document.getElementById('adminPushTitleInput') as HTMLInputElement | null;
    const bodyInp = document.getElementById('adminPushBodyInput') as HTMLTextAreaElement | null;
    const catSel = document.getElementById('adminPushCategorySelect') as HTMLSelectElement | null;
    const progSel = document.getElementById('adminPushProgSelect') as HTMLSelectElement | null;
    const mbuSel = document.getElementById('adminPushMbuSelect') as HTMLSelectElement | null;
    const labSel = document.getElementById('adminPushLabSelect') as HTMLSelectElement | null;
    const schedInp = document.getElementById('adminPushScheduleInput') as HTMLInputElement | null;
    const submitBtn = document.getElementById('btnAdminPushSubmit') as HTMLButtonElement | null;

    const title = (titleInp?.value || '').trim();
    const body = (bodyInp?.value || '').trim();
    if (!title || !body) {
      bridge.showToast('Lütfen başlık ve bildirim mesajı girin.');
      return;
    }
    if (pushSendMode === 'direct' && selectedDirectSubIds.size === 0) {
      bridge.showToast('Kişiye özel gönderim için listeden en az bir alıcı seçin.');
      return;
    }

    let scheduledForMs = 0;
    if (pushScheduleMode === 'schedule') {
      const rawDt = (schedInp?.value || '').trim();
      const parsedMs = rawDt ? new Date(rawDt).getTime() : NaN;
      if (!Number.isFinite(parsedMs) || parsedMs < Date.now() + 30_000) {
        bridge.showToast('Lütfen gelecekte geçerli bir tarih ve saat seçin.');
        return;
      }
      scheduledForMs = parsedMs;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = pushScheduleMode === 'schedule' ? 'Planlanıyor...' : 'Gönderiliyor...';
    }
    try {
      const category = (catSel?.value || 'custom') as 'announcements' | 'cancellations' | 'overrides' | 'polls' | 'custom';
      const targetProg = (progSel?.value || '') as '' | 'tr' | 'en';
      let targetLabel = '';
      if (pushSendMode === 'direct') {
        const subs = lastPushStats?.subscribers || [];
        const names = subs
          .filter((s) => selectedDirectSubIds.has(s.id))
          .map((s) => {
            const info = resolveSubscriberDisplayName(s);
            return info.isGuest && info.shortCode ? `${info.name} (#${info.shortCode})` : info.name;
          });
        targetLabel =
          names.length === 1
            ? `Kişiye Özel: ${names[0]}`
            : `Kişiye Özel (${names.length} cihaz)`;
      }

      if (pushScheduleMode === 'schedule') {
        const res = await scheduleAdminPushBroadcast({
          title,
          body,
          scheduledForMs,
          category: pushSendMode === 'direct' ? 'custom' : category,
          targetProg: pushSendMode === 'direct' ? '' : targetProg,
          targetMbu: pushSendMode === 'direct' ? '' : mbuSel?.value || '',
          targetLab: pushSendMode === 'direct' ? '' : labSel?.value || '',
          targetSubIds: pushSendMode === 'direct' ? Array.from(selectedDirectSubIds) : undefined,
          targetLabel: targetLabel || undefined,
          urgency: category === 'cancellations' ? 'high' : 'normal',
        });
        if (!res.ok) {
          bridge.showToast(
            res.error === 'INVALID_SCHEDULE_TIME'
              ? 'Geçerli bir gelecek tarih/saat seçin.'
              : 'Bildirim planlanamadı (Worker güncellemesi gerekebilir).',
          );
          return;
        }
        if (titleInp) titleInp.value = '';
        if (bodyInp) bodyInp.value = '';
        const dtLabel = new Date(scheduledForMs).toLocaleString('tr-TR', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
        bridge.showToast(`Bildirim ${dtLabel} için sıraya alındı.`);
        void refreshAdminPushPanel();
      } else {
        const res = await sendAdminPushBroadcast({
          title,
          body,
          category: pushSendMode === 'direct' ? 'custom' : category,
          targetProg: pushSendMode === 'direct' ? '' : targetProg,
          targetMbu: pushSendMode === 'direct' ? '' : mbuSel?.value || '',
          targetLab: pushSendMode === 'direct' ? '' : labSel?.value || '',
          targetSubIds: pushSendMode === 'direct' ? Array.from(selectedDirectSubIds) : undefined,
          targetLabel: targetLabel || undefined,
          urgency: category === 'cancellations' ? 'high' : 'normal',
        });
        if (!res.ok) {
          bridge.showToast(
            res.error === 'VAPID_NOT_CONFIGURED'
              ? 'Güncel Cloudflare Worker kodunu yüklemeniz gerekiyor.'
              : 'Bildirim gönderilemedi.',
          );
          return;
        }
        if (titleInp) titleInp.value = '';
        if (bodyInp) bodyInp.value = '';
        bridge.showToast(
          res.targeted === 0
            ? 'Hedef filtreye uyan abone cihaz bulunamadı.'
            : `${res.delivered}/${res.targeted} cihaza bildirim gönderildi.`,
        );
        void refreshAdminPushPanel();
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = pushScheduleMode === 'schedule' ? 'Bildirimi Planla' : 'Bildirimi Gönder';
      }
    }
  });

  syncPushScheduleModeUi();
  syncPushHubVisibility();

  window.addEventListener('inonu-admin-tab-changed', (ev: Event) => {
    const detail = (ev as CustomEvent<{ tabKey?: string; dir?: string }>).detail;
    const tabKey = detail?.tabKey || 'hub';
    const dir = detail?.dir || 'right';
    syncExtraPanesVisibility(tabKey, dir);
  });

  const openOverrideForSlot = (slot: {
    date: string;
    slotNo: number;
    time?: string;
    location?: string;
    instructor?: string;
    _overrideOrigDate?: string;
    _overrideOrigSlotNo?: number;
  }) => {
    const bridge = getBridge();
    if (!bridge || !(bridge.isAdmin() || bridge.canAccessAdminTab?.('extras-overrides'))) return;
    const targetDate = slot._overrideOrigDate || slot.date;
    const targetSlotNo = slot._overrideOrigSlotNo || slot.slotNo;
    const lockedProg = bridge.getProgramAdminLockedProg?.() || '';
    ovProgDraft = lockedProg || (bridge.getState().lang === 'en' ? 'en' : 'tr');
    setSegActive('adminOvProgSeg', 'data-ov-prog', ovProgDraft);
    ovDateInp.value = targetDate;
    bridge.openAdminModal('extras-overrides');
    populateOvSlots(targetSlotNo);
    if (!ovTimeInp.value && slot.time) ovTimeInp.placeholder = `Yeni Saat (şu an: ${slot.time})`;
  };

  window.addEventListener('inonu-open-override-editor', (ev: Event) => {
    const slot = (ev as CustomEvent).detail;
    if (slot && (slot._overrideOrigDate || slot.date) && (slot._overrideOrigSlotNo || slot.slotNo)) {
      openOverrideForSlot(slot);
    }
  });

  window.__INONU_ADMIN_EXTRAS__ = {
    openPane: (paneKey: string) => {
      const bridge = getBridge();
      if (!bridge || !(bridge.isAdmin() || bridge.canAccessAdminTab?.(paneKey))) return;
      bridge.openAdminModal(paneKey);
    },
    openOverrideForSlot,
    closePushSubDetail: closePushSubDetailModal,
  };

  window.addEventListener('inonu-ui-sync', () => {
    syncPushHubVisibility();
    if (!getBridge()?.isAdmin()) {
      clearAdminPollVoters();
      expandedPollVoters.clear();
    }
  });

  subscribeLiveStore(() => renderAdminLists(false));
}
