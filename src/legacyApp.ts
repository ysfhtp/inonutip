// @ts-nocheck
import { SCHEDULE_DAYS_TR, SCHEDULE_DAYS_EN } from './data/schedules.ts';
import {
  MONTHS_TR,
  MONTHS_SHORT_TR,
  DAYS_TR,
  DAYS_SHORT_TR,
  MONTHS_EN,
  MONTHS_SHORT_EN,
  DAYS_EN,
  DAYS_SHORT_EN,
  getTimeBasedGreeting,
  I18N,
} from './data/i18n.ts';
import {
  getAnnouncementReadCount,
  deleteAnnouncementReadStat,
  getModuleToggles,
  getScoreFormula,
  LAST_SYNC_LS_KEY,
} from './modules/liveStore.ts';
import { createFoodPhotoZoomController } from './modules/foodPhotoZoom.ts';
import { tagPdfBlobWithCanary } from './modules/pdfCanary.ts';
import { reportHoneypotAttempt } from './modules/presenceAnalytics.ts';
import {
  clearProgramAdminToken,
  clearStudentSessionToken,
  ensureStudentSessionToken,
  getLocalVisitorDeviceId,
  getWorkerAuthHeadersForUrl,
} from './firebaseSync.ts';
import {
  renderAdminBulkBar,
  hideAdminBulkBar,
  createBulkCheckboxHtml,
} from './modules/adminBulkBar.ts';
import {
  doesLabTargetMatch,
  getDefaultLabGroupForHash,
  getLabParentGroup,
  normalizeLabGroupValue,
  upgradeLegacyLabGroupForHash,
} from './studentLabDefaults.ts';

let inonuAppInitialized = false;

function onDomReady(cb) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', cb, { once: true });
  } else {
    cb();
  }
}

export function initInonuApp() {
  if (inonuAppInitialized) return;
  inonuAppInitialized = true;
  const STORE_KEY = 'inonu_tip_d1_ios_v3_';
  function loadStore(k, def) {
    try {
      const val = localStorage.getItem(STORE_KEY + k);
      return val ? JSON.parse(val) : def;
    } catch (e) {
      return def;
    }
  }
  function saveStore(k, v) {
    try {
      localStorage.setItem(STORE_KEY + k, JSON.stringify(v));
    } catch (e) {}
  }
  function loadSessionStore(k, def) {
    try {
      const val = sessionStorage.getItem(STORE_KEY + k);
      return val ? JSON.parse(val) : def;
    } catch (e) {
      return def;
    }
  }
  function saveSessionStore(k, v) {
    try {
      sessionStorage.setItem(STORE_KEY + k, JSON.stringify(v));
    } catch (e) {}
  }

  try {
    const glassMigKey = `${STORE_KEY}glassDefaultUltraMigrated_v1`;
    if (!localStorage.getItem(glassMigKey)) {
      if (loadStore('glassDensity', 'ultra') === 'balanced') {
        saveStore('glassDensity', 'ultra');
      }
      localStorage.setItem(glassMigKey, '1');
    }
  } catch (e) {}

  const state = {
    lang: loadStore('lang', 'tr') === 'en' ? 'en' : 'tr',
    notes: loadStore('notes', {}),
    activeTab: 'daily',
    selectedDate: '07.09.2026',
    foodDateISO: '',
    foodViewMode: 'daily',
    weeklyFilterKurul: 'all',
    weeklySelectedWeekKey: null,
    weeklyDisplayMode: loadStore('weeklyDisplayMode', 'cards') === 'compact' ? 'compact' : 'cards',
    modalSlotKey: null,
    darkMode: loadStore('darkMode', true),
    palette: loadStore('palette', 'medical-blue'),
    glassDensity: loadStore('glassDensity', 'ultra'),
    cardDensity: loadStore('cardDensity', 'comfortable') === 'compact' ? 'compact' : 'comfortable',
    pdfClickMode: loadStore('pdfClickMode', 'preview') === 'download' ? 'download' : 'preview',
    spotlightCategory: 'all',
    searchScope: 'all',
    recentSearches: Array.isArray(loadStore('recentSearches', [])) ? loadStore('recentSearches', []) : [],
    hapticsEnabled: loadStore('hapticsEnabled', true) !== false,
    myMbuGroup: loadStore('myMbuGroup', ''),
    myLabGroup: normalizeLabGroupValue(loadStore('myLabGroup', '')),
    otherGroupMode: loadStore('otherGroupMode', 'dim') === 'hide' ? 'hide' : 'dim',
    calcMbu: loadStore('calcMbu', 4.0),
    calcAra: loadStore('calcAra', 80),
    calcTeorik: loadStore('calcTeorik', 80),
    calcPratik: loadStore('calcPratik', 4.0),
    calcKurulOrt: loadStore('calcKurulOrt', null),
    calcHedefYil: loadStore('calcHedefYil', 60)
  };

  // Seamless one-time migration to official 1A/1B/2A/2B lab sub-group for already logged-in TR students
  try {
    const bootAuth = loadStore('authSession', null);
    if (bootAuth && bootAuth.hash && state.lang !== 'en') {
      const defLab = getDefaultLabGroupForHash(bootAuth.hash);
      if (defLab) {
        const migKey = `${STORE_KEY}labSubMigrated_v1_${bootAuth.hash}`;
        const curLab = normalizeLabGroupValue(state.myLabGroup);
        if ((curLab === '1' || curLab === '2') && getLabParentGroup(defLab) === curLab) {
          state.myLabGroup = defLab;
          saveStore('myLabGroup', defLab);
          localStorage.setItem(migKey, '1');
        } else if (!curLab && !localStorage.getItem(migKey)) {
          state.myLabGroup = defLab;
          saveStore('myLabGroup', defLab);
          localStorage.setItem(migKey, '1');
        }
      }
    }
  } catch (e) {}

  function fxRollText(el, text) {
    if (!el) return;
    const str = String(text ?? '');
    if (window.__INONU_FX__ && typeof window.__INONU_FX__.rollText === 'function') {
      window.__INONU_FX__.rollText(el, str);
    } else {
      el.textContent = str;
    }
  }

  const VALID_NAV_TABS = new Set(['daily', 'weekly', 'food', 'search', 'info']);
  let navStateReady = false;

  function persistNavViewState() {
    if (!navStateReady) return;
    const qInp = document.getElementById('inputSearchQuery');
    saveSessionStore('navViewState', {
      activeTab: VALID_NAV_TABS.has(state.activeTab) ? state.activeTab : 'daily',
      selectedDate: typeof state.selectedDate === 'string' ? state.selectedDate : '',
      weeklyFilterKurul: state.weeklyFilterKurul || 'all',
      weeklySelectedWeekKey: state.weeklySelectedWeekKey || null,
      foodDateISO: typeof state.foodDateISO === 'string' ? state.foodDateISO : '',
      foodViewMode: state.foodViewMode === 'weekly' ? 'weekly' : 'daily',
      searchQuery: qInp ? qInp.value : '',
      scrollY: Math.max(0, Math.round(window.scrollY || window.pageYOffset || 0))
    });
  }

  function getScheduleDays() {
    return state.lang === 'en' ? SCHEDULE_DAYS_EN : SCHEDULE_DAYS_TR;
  }

  function t(key) {
    return I18N[state.lang][key];
  }

  function parseDMY(str) {
    if (!str) return new Date();
    const s = String(str).trim();
    if (s.includes('-')) {
      const [y, m, d] = s.split('-').map(Number);
      if (!isNaN(y) && !isNaN(m) && !isNaN(d)) return new Date(y, m - 1, d);
    }
    const [d, m, y] = s.split('.').map(Number);
    if (!isNaN(y) && !isNaN(m) && !isNaN(d)) return new Date(y, m - 1, d);
    return new Date();
  }

  function formatDMY(date) {
    const d = String(date.getDate()).padStart(2, '0');
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const y = date.getFullYear();
    return `${d}.${m}.${y}`;
  }

  function formatDateLong(dateStr) {
    const dt = parseDMY(dateStr);
    const loc = I18N[state.lang];
    return `${dt.getDate()} ${loc.months[dt.getMonth()]} ${dt.getFullYear()} ${loc.days[dt.getDay()]}`;
  }

  function formatDateDayMonthYear(dateStr) {
    const dt = parseDMY(dateStr);
    const loc = I18N[state.lang];
    return `${dt.getDate()} ${loc.months[dt.getMonth()]} ${dt.getFullYear()}`;
  }

  function formatDateWeekday(dateStr) {
    const dt = parseDMY(dateStr);
    const loc = I18N[state.lang];
    return loc.days[dt.getDay()];
  }

  function getTodayDateObj() {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }

  function getTodayIso() {
    return formatISODate(getTodayDateObj());
  }

  function getBestDefaultDate() {
    const days = getScheduleDays();
    const today = getTodayDateObj();
    const todayStr = formatDMY(today);
    if (!Array.isArray(days) || days.length === 0) return todayStr;
    if (days.some((d) => d.date === todayStr)) return todayStr;
    for (const day of days) {
      if (parseDMY(day.date) >= today) return day.date;
    }
    return days[0] ? days[0].date : todayStr;
  }

  function getTomorrowTargetDate() {
    const days = getScheduleDays();
    const today = getTodayDateObj();
    const tom = new Date(today);
    tom.setDate(tom.getDate() + 1);
    const tomStr = formatDMY(tom);
    if (!Array.isArray(days) || days.length === 0) return tomStr;
    if (days.some((d) => d.date === tomStr)) return tomStr;
    for (const day of days) {
      if (parseDMY(day.date) > today) return day.date;
    }
    const lastDay = days[days.length - 1];
    return lastDay ? lastDay.date : tomStr;
  }

  function formatRelativeDay(dateStr) {
    const target = parseDMY(dateStr);
    const today = getTodayDateObj();
    const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
    const loc = I18N[state.lang];
    if (diffDays === 0) return loc.today;
    if (diffDays === 1) return loc.tomorrow;
    if (diffDays === -1) return loc.yesterday;
    if (diffDays > 1) return loc.daysLater(diffDays);
    return loc.daysAgo(Math.abs(diffDays));
  }

  function getCurrentActiveTimeString() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `${hh}.${mm}`;
  }

  function isSlotCurrentlyLive(slot) {
    if (slot.date !== formatDMY(getTodayDateObj())) return false;
    const nowStr = getCurrentActiveTimeString();
    const [start, end] = slot.time.split('-');
    return nowStr >= start && nowStr <= end;
  }

  function createLiveSlotDot() {
    const isEn = state.lang === 'en';
    const liveLabel = isEn ? 'In progress' : 'Ders işleniyor';
    const dot = document.createElement('span');
    dot.className = 'live-slot-dot';
    dot.setAttribute('role', 'status');
    dot.setAttribute('aria-label', liveLabel);
    dot.setAttribute('title', liveLabel);
    return dot;
  }

  function isActualLabSlot(codeUpper, titleUpper) {
    if (codeUpper.startsWith('LAB')) return true;
    return /(?:^|[\s(/])LAB(?=$|[\s():/])/i.test(titleUpper);
  }

  function getSlotCategory(slot) {
    const c = (slot.code || '').toUpperCase().trim();
    const titleUpper = (slot.title || '').toLocaleUpperCase('tr-TR').trim();
    if (
      c === 'SINAV' ||
      c === 'EXAM' ||
      c === 'DEĞERLENDİRME' ||
      titleUpper.includes('SINAV') ||
      titleUpper.includes('DEĞERLENDİRME') ||
      /\bEXAMS?\b/i.test(slot.title || '') ||
      /\bQUIZ\b/i.test(slot.title || '') ||
      titleUpper.includes('EVALUATION')
    ) {
      return 'exam';
    }
    if (c.startsWith('MBU') || c.startsWith('PSP')) {
      return 'mbu';
    }
    if (isActualLabSlot(c, titleUpper)) {
      return 'lab';
    }
    if (c === 'BÇ' || titleUpper.includes('SELF STUDY') || titleUpper.includes('BAĞIMSIZ ÇALIŞMA')) {
      return 'self';
    }
    if (c === 'UYUM' || c.includes('ORIENTATION')) {
      return 'orientation';
    }
    return 'lecture';
  }

  function getCalmAccent(slot, category = getSlotCategory(slot)) {
    if (category === 'exam') {
      return {
        barBg: 'bg-rose-500',
        slotText: 'text-rose-500 dark:text-rose-400',
        groupBadge: ''
      };
    }
    if (category === 'mbu') {
      return {
        barBg: 'slot-mbu-bar',
        slotText: 'slot-mbu-text',
        groupBadge: 'slot-mbu-badge'
      };
    }
    if (category === 'lab') {
      return {
        barBg: 'bg-emerald-500',
        slotText: 'text-emerald-600 dark:text-emerald-400',
        groupBadge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
      };
    }
    if (category === 'self') {
      return {
        barBg: 'bg-slate-400 dark:bg-slate-600',
        slotText: 'text-slate-500 dark:text-slate-400',
        groupBadge: ''
      };
    }
    if (category === 'orientation') {
      return {
        barBg: 'bg-blue-500',
        slotText: 'text-blue-600 dark:text-blue-400',
        groupBadge: ''
      };
    }
    return {
      barBg: 'bg-blue-500',
      slotText: 'text-blue-600 dark:text-blue-400',
      groupBadge: ''
    };
  }

  function normalizeMbuGroup(raw) {
    const cleaned = String(raw || '').toUpperCase().replace(/GROUP|GRUP|[-_\s]/g, '');
    if (cleaned === 'I' || cleaned === '1') return 'I';
    if (cleaned === 'II' || cleaned === '2') return 'II';
    if (cleaned === 'III' || cleaned === '3') return 'III';
    if (cleaned === 'IV' || cleaned === '4') return 'IV';
    if (cleaned === 'V' || cleaned === '5') return 'V';
    return '';
  }

  function normalizeLabGroup(raw) {
    return normalizeLabGroupValue(raw);
  }

  function getSlotGroupStatus(slot, category = getSlotCategory(slot)) {
    if (!slot || !slot.group) return 'neutral';
    if (category === 'mbu' && state.myMbuGroup) {
      const g = normalizeMbuGroup(slot.group);
      if (!g) return 'neutral';
      return g === state.myMbuGroup ? 'match' : 'other';
    }
    if (category === 'lab' && state.lang !== 'en' && state.myLabGroup) {
      const slotLab = normalizeLabGroup(slot.group);
      if (!slotLab) return 'neutral';
      const userLab = normalizeLabGroup(state.myLabGroup);
      if (!userLab) return 'neutral';
      // If a schedule entry specifies an exact sub-group (1A/1B/2A/2B)
      if (slotLab === '1A' || slotLab === '1B' || slotLab === '2A' || slotLab === '2B') {
        if (userLab === slotLab) return 'match';
        if (userLab === '1' || userLab === '2') {
          return getLabParentGroup(slotLab) === userLab ? 'match' : 'other';
        }
        return 'other';
      }
      // Schedule entry specifies Grup 1 or Grup 2:
      // 1A & 1B map to Grup 1 (Grup 2 dimmed/hidden); 2A & 2B map to Grup 2 (Grup 1 dimmed/hidden)
      return getLabParentGroup(userLab) === slotLab ? 'match' : 'other';
    }
    return 'neutral';
  }

  function normLessonMatKey(d, slotNo) {
    if (!d) return '';
    const s = String(d).trim().replace(/-/g, '.');
    const parts = s.split('.');
    let cleanD = s;
    if (parts.length === 3 && parts[0].length === 4) {
      cleanD = `${parts[2].padStart(2, '0')}.${parts[1].padStart(2, '0')}.${parts[0]}`;
    } else if (parts.length === 3) {
      cleanD = `${parts[0].padStart(2, '0')}.${parts[1].padStart(2, '0')}.${parts[2]}`;
    }
    return `${cleanD}_${Number(slotNo) || 1}`;
  }

  function getSlotMaterials(slot, explicitProg = '') {
    if (!slot || typeof lessonMaterialsMap === 'undefined' || !lessonMaterialsMap) return [];
    const k1 = `${slot.date}_${slot.slotNo}`;
    const k2 = normLessonMatKey(slot.date, slot.slotNo);
    const listA = Array.isArray(lessonMaterialsMap[k1]) ? lessonMaterialsMap[k1] : [];
    const listB = k2 && k2 !== k1 && Array.isArray(lessonMaterialsMap[k2]) ? lessonMaterialsMap[k2] : [];
    const arr = listA.length > 0 && listB.length > 0 ? [...listA, ...listB] : (listA.length > 0 ? listA : listB);
    if (arr.length === 0) return [];
    const activeProg = explicitProg === 'en' || explicitProg === 'tr'
      ? explicitProg
      : (state.lang === 'en' ? 'en' : 'tr');
    const seen = new Set();
    return arr.filter((m) => {
      if (!m || !(m.pdfData || m.pdfUrl || Number(m.chunkCount) > 0 || m.sourceType === 'chunks' || m.id)) return false;
      const mProg = m.targetProg === 'en' ? 'en' : 'tr';
      if (mProg !== activeProg) return false;
      const dedupeKey = String(m.id || `${m.date}_${m.slotNo}_${m.title || ''}_${m.pdfUrl || ''}`);
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      return true;
    });
  }

  function slotHasSharedMaterials(slot) {
    return getSlotMaterials(slot).length > 0;
  }

  function filterSlotsForGroupPreference(slots) {
    const activeLabGroup = state.lang === 'en' ? '' : state.myLabGroup;
    if (state.otherGroupMode !== 'hide' || (!state.myMbuGroup && !activeLabGroup)) {
      return { visibleSlots: slots, hiddenCount: 0 };
    }
    const visibleSlots = [];
    let hiddenCount = 0;
    for (const s of slots) {
      if (getSlotGroupStatus(s) === 'other' && !slotHasSharedMaterials(s)) {
        hiddenCount++;
      } else {
        visibleSlots.push(s);
      }
    }
    return { visibleSlots, hiddenCount };
  }

  function updateGroupFilterButtonUI() {
    const lbl = document.getElementById('btnGroupFilterLabel');
    const btn = document.getElementById('btnOpenGroupModal');
    if (!lbl || !btn) return;
    const loc = I18N[state.lang];
    const mbuPrefix = state.lang === 'en' ? 'PSP' : 'MBU';
    const hasMbu = Boolean(state.myMbuGroup);
    const hasLab = state.lang !== 'en' && Boolean(state.myLabGroup);
    let labelText = loc.groupSelectDefault;
    if (hasMbu && hasLab) {
      labelText = `${mbuPrefix} ${state.myMbuGroup} • LAB ${state.myLabGroup}`;
    } else if (hasMbu) {
      labelText = `${mbuPrefix}: ${state.myMbuGroup}`;
    } else if (hasLab) {
      labelText = `LAB: ${state.myLabGroup}`;
    }
    lbl.textContent = labelText;
    btn.title = labelText;
    btn.setAttribute('aria-label', labelText);
    btn.classList.toggle('text-blue-600', hasMbu || hasLab);
    btn.classList.toggle('dark:text-blue-400', hasMbu || hasLab);
  }

  function syncGroupModalUI() {
    const loc = I18N[state.lang];
    const labSection = document.getElementById('labGroupSection');
    if (labSection) labSection.classList.toggle('hidden', state.lang === 'en');
    document.querySelectorAll('[data-mbu-group]').forEach((b) => {
      const val = b.getAttribute('data-mbu-group');
      if (val === '') b.textContent = loc.groupAllLabel;
      b.classList.toggle('group-chip-active', val === state.myMbuGroup);
    });
    document.querySelectorAll('[data-lab-group]').forEach((b) => {
      const val = b.getAttribute('data-lab-group');
      if (val === '') b.textContent = loc.groupAllLabel;
      b.classList.toggle('group-chip-active', val === state.myLabGroup);
    });
    document.querySelectorAll('[data-other-mode]').forEach((b) => {
      const val = b.getAttribute('data-other-mode');
      b.textContent = val === 'hide' ? loc.otherModeHide : loc.otherModeDim;
      b.classList.toggle('group-chip-active', val === state.otherGroupMode);
    });
  }

  const modalCloseTimers = new WeakMap();

  const IS_IOS_HAPTIC_DEVICE = typeof navigator !== 'undefined' && (
    /iPhone|iPad|iPod|CriOS|FxiOS|EdgiOS|OPiOS/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
  );
  const IS_TOUCH_DEVICE = typeof window !== 'undefined' && (
    'ontouchstart' in window || (typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0)
  );

  let iosHapticInputEl = null;
  let iosHapticLabelEl = null;
  let iosHapticSecondaryTimer = null;

  function ensureIosHapticSwitch() {
    if (iosHapticLabelEl && iosHapticInputEl && document.body && document.body.contains(iosHapticLabelEl)) {
      return iosHapticLabelEl;
    }
    if (!document.body) return null;
    const existingInput = document.getElementById('iosHapticSwitchInput');
    const existingLabel = document.getElementById('iosHapticSwitchLabel');
    if (existingInput && existingLabel) {
      iosHapticInputEl = existingInput;
      iosHapticLabelEl = existingLabel;
      return existingLabel;
    }

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = 'iosHapticSwitchInput';
    input.className = 'sr-only ios-haptic-native-switch';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    // Keep native UIKit UISwitch rendering intact (never appearance: none!) so iOS 17.4+ fires real Taptic Engine
    input.style.cssText =
      'position:fixed;bottom:0;left:-9999px;width:28px;height:16px;opacity:0.0001;pointer-events:none;margin:0;padding:0;border:0;-webkit-appearance:auto;appearance:auto;';

    const label = document.createElement('label');
    label.id = 'iosHapticSwitchLabel';
    label.htmlFor = input.id;
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText =
      'position:fixed;bottom:0;left:-9999px;width:28px;height:16px;opacity:0.0001;pointer-events:none;margin:0;padding:0;border:0;';

    document.body.appendChild(input);
    document.body.appendChild(label);
    iosHapticInputEl = input;
    iosHapticLabelEl = label;
    return label;
  }

  // Pre-mount native iOS switch on boot so the VERY FIRST tap triggers Taptic Engine immediately
  if (IS_IOS_HAPTIC_DEVICE) {
    if (document.body) {
      ensureIosHapticSwitch();
    } else {
      document.addEventListener('DOMContentLoaded', () => ensureIosHapticSwitch(), { once: true });
    }
  }

  function triggerIosHapticPulse(kind = 'light') {
    try {
      const label = ensureIosHapticSwitch();
      if (!label) return false;
      label.click();
      // Multi-beat feedback for success/error/warning on iOS
      if (kind === 'success' || kind === 'error' || kind === 'warning') {
        if (iosHapticSecondaryTimer) clearTimeout(iosHapticSecondaryTimer);
        iosHapticSecondaryTimer = setTimeout(() => {
          iosHapticSecondaryTimer = null;
          try {
            const lbl2 = ensureIosHapticSwitch();
            if (lbl2) lbl2.click();
          } catch {}
        }, kind === 'error' ? 75 : 65);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  let lastHapticAt = 0;
  const HAPTIC_PATTERNS = {
    tick: 14,
    selection: 16,
    light: 22,
    medium: 34,
    warning: [26, 44, 26],
    success: [20, 44, 32],
    error: [36, 48, 36],
  };

  function triggerHaptic(kind = 'light', force = false) {
    if (!force && !state.hapticsEnabled) return;
    const now = Date.now();
    if (!force && now - lastHapticAt < 34) return;
    lastHapticAt = now;

    // On iOS (Safari, iOS PWA, Chrome/Firefox/Edge on iOS), always use native Taptic Engine switch
    if (IS_IOS_HAPTIC_DEVICE) {
      triggerIosHapticPulse(kind);
      return;
    }

    // Android Chrome, Samsung Internet, Firefox, Edge & Chromium touch devices
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        const pattern = HAPTIC_PATTERNS[kind] ?? HAPTIC_PATTERNS.light;
        const ok = navigator.vibrate(pattern);
        if (ok) return;
      } catch (e) {}
    }

    // Fallback for WebKit-based touch devices that support <input switch>
    if (IS_TOUCH_DEVICE) {
      triggerIosHapticPulse(kind);
    }
  }

  function syncModalScrollLock() {
    const hasOpenModal = Boolean(document.querySelector('.ios-safe-modal:not(.hidden), .ios-popover-backdrop:not(.hidden), #foodPhotoModal:not(.hidden), #adminModal:not(.hidden), #adminSlotQuickModal:not(.hidden), #adminDateTimeModal:not(.hidden), #adminAnalyticsMapModal:not(.hidden), #webPushPromptModal:not(.hidden), #kvkkModalOverlay:not(.hidden), #studentFeedbackModal.is-open, #pdfArchiveModal.is-open, #pdfViewerModal.is-open, #studyRoomsModal.is-open, #studentSlotContextModal:not(.hidden), #maintenanceGateOverlay:not(.hidden)'));
    document.documentElement.classList.toggle('modal-open', hasOpenModal);
    window.__INONU_IOS__?.syncSheetStackDepth();
  }

  function openAnimatedModal(modal, card, onOpenFocus) {
    if (!modal) return;
    const prevTimer = modalCloseTimers.get(modal);
    if (prevTimer) {
      clearTimeout(prevTimer);
      modalCloseTimers.delete(modal);
    }
    modal.style.removeProperty('opacity');
    modal.style.removeProperty('transition');
    modal.style.removeProperty('background-color');
    if (card) {
      card.style.removeProperty('animation');
      card.style.removeProperty('transition');
      card.style.removeProperty('transform');
    }
    modal.classList.remove('hidden', 'modal-backdrop-out', 'modal-backdrop-in');
    if (card) card.classList.remove('modal-card-out', 'modal-card-in');
    syncModalScrollLock();
    void modal.offsetWidth;
    modal.classList.add('modal-backdrop-in');
    if (card) card.classList.add('modal-card-in');
    window.__INONU_BACK_NAV__?.sync('open');
    if (typeof onOpenFocus === 'function') {
      requestAnimationFrame(onOpenFocus);
    }
  }

  function closeAnimatedModal(modal, card, onClosed) {
    if (!modal || modal.classList.contains('hidden')) {
      syncModalScrollLock();
      if (typeof onClosed === 'function') onClosed();
      return;
    }
    const prevTimer = modalCloseTimers.get(modal);
    if (prevTimer) clearTimeout(prevTimer);

    modal.classList.remove('modal-backdrop-in');
    modal.classList.add('modal-backdrop-out');
    if (card) {
      card.classList.remove('modal-card-in');
      card.classList.add('modal-card-out');
    }
    window.__INONU_BACK_NAV__?.sync('close');
    const timer = setTimeout(() => {
      modalCloseTimers.delete(modal);
      modal.classList.add('hidden');
      modal.classList.remove('modal-backdrop-out');
      if (card) card.classList.remove('modal-card-out');
      syncModalScrollLock();
      if (typeof onClosed === 'function') onClosed();
    }, 210);
    modalCloseTimers.set(modal, timer);
  }

  function openGroupModal() {
    syncGroupModalUI();
    openAnimatedModal(document.getElementById('groupModal'), document.getElementById('groupModalCard'));
  }

  function closeGroupModal() {
    closeAnimatedModal(document.getElementById('groupModal'), document.getElementById('groupModalCard'));
  }

  function openInstallModal() {
    openAnimatedModal(document.getElementById('installModal'), document.getElementById('installModalCard'));
  }

  function closeInstallModal() {
    closeAnimatedModal(document.getElementById('installModal'), document.getElementById('installModalCard'));
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    const toast = document.getElementById('toastBanner');
    const text = String(msg || '').trim();
    if (!toast || !text) return;
    const isBenignConfirmToast = /(temizlendi|kopyalandı|yenilendi|sıfırlandı|cleared|copied|refreshed)/i.test(text);
    if (
      !isBenignConfirmToast &&
      /(hata|başarısız|silinemedi|yüklenemedi|kaydedilemedi|kota|quota|failed|error|yetkisiz|reddedildi|ulaşılamadı)/i.test(text)
    ) {
      window.__INONU_ERRORS__?.report({
        source: 'Arayüz Bildirimi',
        action: 'İşlem Hatası',
        message: text,
      });
    }
    clearTimeout(toast._t);
    clearTimeout(toast._hideT);
    const pdfBanner = document.getElementById('pdfDownloadBanner');
    const pdfBannerVisible = Boolean(pdfBanner && !pdfBanner.classList.contains('hidden'));
    toast.classList.toggle('toast-above-pdf-banner', pdfBannerVisible);
    toast.textContent = text;
    toast.classList.remove('hidden', 'ios-toast-out', 'ios-toast-in');
    void toast.offsetWidth;
    toast.classList.add('ios-toast-in');
    toast._t = setTimeout(() => {
      toast.classList.remove('ios-toast-in');
      toast.classList.add('ios-toast-out');
      toast._hideT = setTimeout(() => {
        toast.classList.add('hidden');
        toast.classList.remove('ios-toast-out', 'toast-above-pdf-banner');
      }, 190);
    }, 2400);
  }

  const VALID_PALETTES = [
    'medical-blue',
    'surgical-navy',
    'biochem-mint',
    'anatomy-crimson',
    'royal-violet',
    'sakura-pink',
  ];

  const PALETTE_SWATCH_GRADIENTS: Record<string, string> = {
    'medical-blue': 'linear-gradient(135deg, #2563eb 0%, #60a5fa 100%)',
    'surgical-navy': 'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%)',
    'biochem-mint': 'linear-gradient(135deg, #0d9488 0%, #34d399 100%)',
    'anatomy-crimson': 'linear-gradient(135deg, #9f1239 0%, #fb7185 100%)',
    'royal-violet': 'linear-gradient(135deg, #7c3aed 0%, #c084fc 100%)',
    'sakura-pink': 'linear-gradient(135deg, #db2777 0%, #f472b6 100%)',
  };

  function normalizePaletteKey(raw) {
    return VALID_PALETTES.includes(raw) ? raw : 'medical-blue';
  }

  const PALETTE_STATUS_BAR_COLORS = {
    'medical-blue': {
      lightTop: '#e7effd',
      lightWeekly: '#e2f2fc',
      lightScrolled: '#eff4fc',
      lightWeeklyScrolled: '#ebf5fc',
      darkTop: '#07152e',
      darkWeekly: '#061a2e',
      darkSearch: '#0a0d24',
      darkInfo: '#080e22',
      darkFood: '#141008',
      darkScrolled: '#0b1526',
      darkWeeklyScrolled: '#091826',
    },
    'surgical-navy': {
      lightTop: '#e4ecfb',
      lightWeekly: '#e1effd',
      lightScrolled: '#eef4fd',
      lightWeeklyScrolled: '#ecf4fd',
      darkTop: '#050d24',
      darkWeekly: '#05122e',
      darkSearch: '#080e28',
      darkInfo: '#060d24',
      darkFood: '#120e09',
      darkScrolled: '#0a1533',
      darkWeeklyScrolled: '#091734',
    },
    'biochem-mint': {
      lightTop: '#e2f5f1',
      lightWeekly: '#def4f3',
      lightScrolled: '#ecf9f6',
      lightWeeklyScrolled: '#eaf8f7',
      darkTop: '#041b18',
      darkWeekly: '#041f1f',
      darkSearch: '#07191a',
      darkInfo: '#051a17',
      darkFood: '#111309',
      darkScrolled: '#092421',
      darkWeeklyScrolled: '#082524',
    },
    'anatomy-crimson': {
      lightTop: '#fbe8ec',
      lightWeekly: '#fae7f0',
      lightScrolled: '#fdf1f4',
      lightWeeklyScrolled: '#fcf0f6',
      darkTop: '#1f060e',
      darkWeekly: '#210714',
      darkSearch: '#1b0714',
      darkInfo: '#1d070f',
      darkFood: '#180b0b',
      darkScrolled: '#290b16',
      darkWeeklyScrolled: '#2a0b19',
    },
    'royal-violet': {
      lightTop: '#eee8fd',
      lightWeekly: '#f1e8fe',
      lightScrolled: '#f5f2fe',
      lightWeeklyScrolled: '#f6f1fe',
      darkTop: '#140928',
      darkWeekly: '#160a2c',
      darkSearch: '#170a2b',
      darkInfo: '#130924',
      darkFood: '#140e16',
      darkScrolled: '#1c0e36',
      darkWeeklyScrolled: '#1e0f38',
    },
    'sakura-pink': {
      lightTop: '#fce7f3',
      lightWeekly: '#fbe7f5',
      lightScrolled: '#fdf2f8',
      lightWeeklyScrolled: '#fdf1f8',
      darkTop: '#210615',
      darkWeekly: '#230719',
      darkSearch: '#1f071a',
      darkInfo: '#1e0614',
      darkFood: '#190b0f',
      darkScrolled: '#2b0a1c',
      darkWeeklyScrolled: '#2d0b20',
    },
  };

  const TAB_AMBIENT_STATUS_BAR_COLORS = {
    search: {
      lightTop: '#eeeff8',
      lightScrolled: '#f4f7fc',
      darkTop: '#0a0d24',
      darkScrolled: '#0d1022',
    },
    info: {
      lightTop: '#edeff8',
      lightScrolled: '#f4f7fc',
      darkTop: '#080e22',
      darkScrolled: '#0b1021',
    },
    food: {
      lightTop: '#f6f1e8',
      lightScrolled: '#f8f5ef',
      darkTop: '#141008',
      darkScrolled: '#120f09',
    },
  };

  function getSystemThemeColor() {
    const y = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
    const tab = state.activeTab || 'daily';
    if (tab === 'food') {
      const tabTheme = TAB_AMBIENT_STATUS_BAR_COLORS.food;
      if (!state.darkMode) {
        return y > 15 ? tabTheme.lightScrolled : tabTheme.lightTop;
      }
      return y > 20 ? tabTheme.darkScrolled : tabTheme.darkTop;
    }
    const pal = PALETTE_STATUS_BAR_COLORS[normalizePaletteKey(state.palette)] || PALETTE_STATUS_BAR_COLORS['medical-blue'];
    const isWeekly = tab === 'weekly';
    if (!state.darkMode) {
      if (y > 15) {
        return isWeekly ? (pal.lightWeeklyScrolled || pal.lightScrolled) : pal.lightScrolled;
      }
      return isWeekly ? (pal.lightWeekly || pal.lightTop) : pal.lightTop;
    }
    if (y > 20) {
      return isWeekly ? (pal.darkWeeklyScrolled || pal.darkScrolled) : pal.darkScrolled;
    }
    if (tab === 'search' && pal.darkSearch) return pal.darkSearch;
    if (tab === 'info' && pal.darkInfo) return pal.darkInfo;
    return isWeekly ? pal.darkWeekly : pal.darkTop;
  }

  let lastSyncedThemeColor = '';
  function syncSystemBarsThemeColor() {
    const color = getSystemThemeColor();
    if (color === lastSyncedThemeColor) return;
    lastSyncedThemeColor = color;
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', color);
    });
  }

  let themeTransitionTimer = null;
  function triggerThemeTransitionWindow() {
    const html = document.documentElement;
    clearTimeout(themeTransitionTimer);
    html.classList.add('theme-transitioning');
    themeTransitionTimer = setTimeout(() => {
      html.classList.remove('theme-transitioning');
    }, 340);
  }

  function applyTheme(animate = false) {
    const html = document.documentElement;
    const sun = document.getElementById('iconSun');
    const moon = document.getElementById('iconMoon');
    const appearanceSun = document.getElementById('appearanceSunIcon');
    const appearanceMoon = document.getElementById('appearanceMoonIcon');

    if (animate) triggerThemeTransitionWindow();

    if (state.darkMode) {
      html.classList.add('dark');
      if (sun) sun.classList.remove('hidden');
      if (moon) moon.classList.add('hidden');
      if (animate && sun) {
        sun.classList.remove('theme-icon-morph');
        void sun.offsetWidth;
        sun.classList.add('theme-icon-morph');
      }
      if (animate && appearanceMoon) {
        appearanceMoon.classList.remove('theme-icon-morph');
        void appearanceMoon.offsetWidth;
        appearanceMoon.classList.add('theme-icon-morph');
      }
    } else {
      html.classList.remove('dark');
      if (sun) sun.classList.add('hidden');
      if (moon) moon.classList.remove('hidden');
      if (animate && moon) {
        moon.classList.remove('theme-icon-morph');
        void moon.offsetWidth;
        moon.classList.add('theme-icon-morph');
      }
      if (animate && appearanceSun) {
        appearanceSun.classList.remove('theme-icon-morph');
        void appearanceSun.offsetWidth;
        appearanceSun.classList.add('theme-icon-morph');
      }
    }
    syncSystemBarsThemeColor();
    saveStore('darkMode', state.darkMode);
    syncPaletteModalUI();
    syncSettingsMenuUI(animate);
  }

  function applyPalette(paletteKey, animate = false) {
    const key = normalizePaletteKey(paletteKey);
    state.palette = key;
    if (animate) triggerThemeTransitionWindow();
    document.documentElement.setAttribute('data-palette', key);
    if (animate && state.activeTab !== 'food') {
      triggerAmbientBloom();
    }
    saveStore('palette', key);
    syncSystemBarsThemeColor();
    syncPaletteModalUI();
  }

  const GLASS_DENSITY_LEVELS = ['ultra', 'balanced', 'frosted'];
  function normalizeGlassDensity(val) {
    if (val === 'ultra' || val === 'balanced' || val === 'frosted') return val;
    const idx = Number(val);
    if (Number.isInteger(idx) && idx >= 0 && idx < GLASS_DENSITY_LEVELS.length) {
      return GLASS_DENSITY_LEVELS[idx];
    }
    return 'ultra';
  }

  function applyGlassDensity(densityKey, animate = false) {
    const key = normalizeGlassDensity(densityKey);
    state.glassDensity = key;
    if (animate) triggerThemeTransitionWindow();
    document.documentElement.setAttribute('data-glass-density', key);
    saveStore('glassDensity', key);
    syncGlassDensityUI();
  }

  function normalizeCardDensity(val) {
    return val === 'compact' ? 'compact' : 'comfortable';
  }

  function applyCardDensity(mode, animate = false) {
    const nextMode = normalizeCardDensity(mode);
    state.cardDensity = nextMode;
    document.documentElement.setAttribute('data-card-density', nextMode);
    saveStore('cardDensity', nextMode);
    syncCardDensityUI(animate);
  }

  function syncCardDensityUI(animate = false) {
    const mode = normalizeCardDensity(state.cardDensity);
    const bar = document.getElementById('cardDensitySegmentedBar');
    const ind = document.getElementById('cardDensitySegmentedIndicator');
    const btnComf = document.getElementById('btnCardDensityComfortable');
    const btnComp = document.getElementById('btnCardDensityCompact');
    const activeCls = 'py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 font-semibold text-slate-900 dark:text-white transition-colors';
    const inactiveCls = 'py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 font-medium text-slate-600 dark:text-slate-300 transition-colors';
    const isCompact = mode === 'compact';
    if (btnComf && btnComp) {
      btnComf.className = isCompact ? inactiveCls : activeCls;
      btnComp.className = isCompact ? activeCls : inactiveCls;
      btnComf.setAttribute('aria-pressed', String(!isCompact));
      btnComp.setAttribute('aria-pressed', String(isCompact));
      updateSegmentedIndicator(bar, ind, isCompact ? btnComp : btnComf, animate, '!rounded-xl');
    }
  }

  function normalizePdfClickMode(val) {
    return val === 'download' ? 'download' : 'preview';
  }

  function applyPdfClickMode(mode, animate = false) {
    const nextMode = normalizePdfClickMode(mode);
    state.pdfClickMode = nextMode;
    saveStore('pdfClickMode', nextMode);
    syncPdfClickModeUI(animate);
  }

  function syncPdfClickModeUI(animate = false) {
    const mode = normalizePdfClickMode(state.pdfClickMode);
    const isEn = state.lang === 'en';
    const isDl = mode === 'download';
    const titleEl = document.getElementById('lblSettingsPdfClickMode');
    const descEl = document.getElementById('descSettingsPdfClickMode');
    const lblPrev = document.getElementById('lblPdfModePreview');
    const lblDl = document.getElementById('lblPdfModeDownload');
    const bar = document.getElementById('pdfClickModeSegmentedBar');
    const ind = document.getElementById('pdfClickModeSegmentedIndicator');
    const btnPrev = document.getElementById('btnPdfModePreview');
    const btnDl = document.getElementById('btnPdfModeDownload');
    if (titleEl) titleEl.textContent = isEn ? 'PDF Tap Action' : 'PDF Açma Davranışı';
    if (descEl) {
      descEl.textContent = isDl
        ? (isEn ? 'Save directly to device' : 'Doğrudan cihaza indir')
        : (isEn ? 'View without downloading' : 'İndirmeden görüntüle');
    }
    if (lblPrev) lblPrev.textContent = isEn ? 'Preview' : 'Önizle';
    if (lblDl) lblDl.textContent = isEn ? 'Download' : 'İndir';
    const activeCls = 'py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 font-semibold text-slate-900 dark:text-white transition-colors';
    const inactiveCls = 'py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 font-medium text-slate-600 dark:text-slate-300 transition-colors';
    if (btnPrev && btnDl) {
      btnPrev.className = isDl ? inactiveCls : activeCls;
      btnDl.className = isDl ? activeCls : inactiveCls;
      btnPrev.setAttribute('aria-pressed', String(!isDl));
      btnDl.setAttribute('aria-pressed', String(isDl));
      updateSegmentedIndicator(bar, ind, isDl ? btnDl : btnPrev, animate, '!rounded-xl');
    }
  }

  function syncGlassDensityUI() {
    const key = normalizeGlassDensity(state.glassDensity);
    const idx = GLASS_DENSITY_LEVELS.indexOf(key);
    const isEn = state.lang === 'en';
    const labels = isEn
      ? { title: 'Glass Density', ultra: 'Ultra Clear', balanced: 'Balanced', frosted: 'Deep Frost' }
      : { title: 'Cam Yoğunluğu', ultra: 'Ultra Saydam', balanced: 'Dengeli', frosted: 'Yoğun Buzlu' };
    const titleEl = document.getElementById('lblSettingsGlassDensity');
    if (titleEl) titleEl.textContent = labels.title;
    const curEl = document.getElementById('lblGlassDensityCurrent');
    if (curEl) curEl.textContent = labels[key] || labels.ultra;
    const stopUltra = document.getElementById('lblGlassStopUltra');
    const stopBalanced = document.getElementById('lblGlassStopBalanced');
    const stopFrosted = document.getElementById('lblGlassStopFrosted');
    if (stopUltra) { stopUltra.textContent = labels.ultra; stopUltra.classList.toggle('is-active', idx === 0); }
    if (stopBalanced) { stopBalanced.textContent = labels.balanced; stopBalanced.classList.toggle('is-active', idx === 1); }
    if (stopFrosted) { stopFrosted.textContent = labels.frosted; stopFrosted.classList.toggle('is-active', idx === 2); }
    const slider = document.getElementById('glassDensitySlider') as HTMLInputElement | null;
    if (slider && slider.value !== String(idx)) {
      slider.value = String(idx);
    }
  }

  function syncPaletteModalUI() {
    const key = normalizePaletteKey(state.palette);
    const loc = I18N[state.lang];

    document.querySelectorAll('[data-palette-choice]').forEach((btn) => {
      const choice = btn.getAttribute('data-palette-choice');
      const active = choice === key;
      btn.classList.toggle('border-blue-500/60', active);
      btn.classList.toggle('bg-blue-500/15', active);
      btn.classList.toggle('border-transparent', !active);
      const chk = btn.querySelector('.palette-check');
      if (chk) chk.style.opacity = active ? '1' : '0';
    });

    const activeNameEl = document.getElementById('settingsPaletteActiveName');
    if (activeNameEl) {
      activeNameEl.textContent = (loc.paletteNames && loc.paletteNames[key]) || key;
    }
    const activeSwatchEl = document.getElementById('settingsPaletteActiveSwatch');
    if (activeSwatchEl) {
      activeSwatchEl.style.background =
        PALETTE_SWATCH_GRADIENTS[key] || PALETTE_SWATCH_GRADIENTS['medical-blue'];
    }
  }

  function syncSettingsMenuUI(animate = false) {
    const bar = document.getElementById('appearanceSegmentedBar');
    const ind = document.getElementById('appearanceSegmentedIndicator');
    const btnLight = document.getElementById('btnAppearanceLight');
    const btnDark = document.getElementById('btnAppearanceDark');
    const sunIcon = document.getElementById('appearanceSunIcon');
    const moonIcon = document.getElementById('appearanceMoonIcon');
    const activeText = 'py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 font-semibold text-slate-900 dark:text-white transition-colors';
    const inactiveText = 'py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 font-medium text-slate-600 dark:text-slate-300 transition-colors';

    if (btnLight && btnDark) {
      btnLight.className = state.darkMode ? inactiveText : activeText;
      btnDark.className = state.darkMode ? activeText : inactiveText;
      btnLight.setAttribute('aria-pressed', String(!state.darkMode));
      btnDark.setAttribute('aria-pressed', String(Boolean(state.darkMode)));
      if (sunIcon) {
        sunIcon.classList.toggle('text-amber-500', !state.darkMode);
      }
      if (moonIcon) {
        moonIcon.classList.toggle('text-blue-400', Boolean(state.darkMode));
      }
      updateSegmentedIndicator(bar, ind, state.darkMode ? btnDark : btnLight, animate, '!rounded-xl');
    }

    const hapticsBtn = document.getElementById('btnToggleHaptics');
    if (hapticsBtn) {
      hapticsBtn.setAttribute('aria-checked', state.hapticsEnabled ? 'true' : 'false');
    }
    renderPdfCacheSettingsRow();
    syncPaletteModalUI();
    syncGlassDensityUI();
    syncCardDensityUI(animate);
    syncPdfClickModeUI(animate);
  }

  let cachedPdfIds = new Set();
  let cachedPdfStats = { count: 0, totalBytes: 0 };

  function isPdfCachedOnDevice(materialId) {
    const cleanId = String(materialId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100);
    return Boolean(cleanId && cachedPdfIds.has(cleanId));
  }

  function renderPdfCacheSettingsRow() {
    const loc = I18N[state.lang];
    const lbl = document.getElementById('lblSettingsPdfCache');
    const statsEl = document.getElementById('settingsPdfCacheStats');
    const clearBtn = document.getElementById('btnClearPdfCache');
    if (lbl) lbl.textContent = loc.settingsPdfCacheLabel;
    if (clearBtn) {
      clearBtn.textContent = loc.settingsPdfCacheClearBtn;
      clearBtn.disabled = cachedPdfStats.count === 0;
    }
    if (statsEl) {
      statsEl.textContent =
        cachedPdfStats.count > 0
          ? loc.settingsPdfCacheStats(cachedPdfStats.count, formatPdfBytesLabel(cachedPdfStats.totalBytes))
          : loc.settingsPdfCacheEmpty;
    }
  }

  async function refreshPdfCacheStatsUI(rerenderIfChanged = true) {
    const api = window.__INONU_AUTH__;
    if (!api || typeof api.getLessonPdfCacheStats !== 'function') {
      renderPdfCacheSettingsRow();
      return;
    }
    try {
      const prevSig = Array.from(cachedPdfIds).sort().join(',');
      const res = await api.getLessonPdfCacheStats();
      const nextIds = new Set(Array.isArray(res && res.cachedIds) ? res.cachedIds : []);
      cachedPdfIds = nextIds;
      cachedPdfStats = {
        count: Number(res && res.count) || nextIds.size,
        totalBytes: Number(res && res.totalBytes) || 0,
      };
      renderPdfCacheSettingsRow();
      const nextSig = Array.from(cachedPdfIds).sort().join(',');
      if (rerenderIfChanged && prevSig !== nextSig) {
        invalidateScheduleRenderCache();
        runWithStaggerSuppressed(() => {
          if (state.activeTab === 'daily') renderDailyView();
          if (state.activeTab === 'weekly') renderWeeklyView();
        });
      }
    } catch {
      renderPdfCacheSettingsRow();
    }
  }

  function updateOfflineBannerUI() {
    const banner = document.getElementById('offlineStatusBanner');
    const txt = document.getElementById('offlineStatusBannerText');
    if (!banner) return;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (txt) {
      let baseText = I18N[state.lang].offlineBannerText;
      try {
        const lastMs = Number(localStorage.getItem(LAST_SYNC_LS_KEY) || 0);
        if (lastMs > 0) {
          const d = new Date(lastMs);
          const hh = String(d.getHours()).padStart(2, '0');
          const mm = String(d.getMinutes()).padStart(2, '0');
          baseText += state.lang === 'en' ? ` · Synced ${hh}:${mm}` : ` · Son eşitleme ${hh}:${mm}`;
        }
      } catch (e) {}
      txt.textContent = baseText;
    }
    banner.classList.toggle('hidden', !isOffline);
    banner.classList.toggle('is-visible', isOffline);
  }

  function openSettingsMenu() {
    const modal = document.getElementById('settingsMenuModal');
    const card = document.getElementById('settingsMenuCard');
    const trigger = document.getElementById('btnOpenSettingsMenu');
    if (!modal || !card) return;
    if (trigger) {
      trigger.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
    }
    void refreshPdfCacheStatsUI(false);
    openAnimatedModal(modal, card, () => syncSettingsMenuUI(false));
  }

  function setSettingsPaletteAccordionOpen(open: boolean) {
    const toggleBtn = document.getElementById('btnSettingsPaletteToggle');
    const acc = document.getElementById('settingsPaletteAccordion');
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-open', open);
      toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (acc) {
      acc.classList.toggle('is-open', open);
    }
  }

  function closeSettingsMenu() {
    const modal = document.getElementById('settingsMenuModal');
    const card = document.getElementById('settingsMenuCard');
    const trigger = document.getElementById('btnOpenSettingsMenu');
    if (trigger) {
      trigger.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
    }
    setSettingsPaletteAccordionOpen(false);
    closeAnimatedModal(modal, card);
  }

  function toggleSettingsMenu() {
    const modal = document.getElementById('settingsMenuModal');
    if (!modal || modal.classList.contains('hidden')) {
      openSettingsMenu();
    } else {
      closeSettingsMenu();
    }
  }

  function openPaletteModal() {
    syncPaletteModalUI();
    openAnimatedModal(document.getElementById('paletteModal'), document.getElementById('paletteModalCard'));
  }

  function closePaletteModal() {
    closeAnimatedModal(document.getElementById('paletteModal'), document.getElementById('paletteModalCard'));
  }

  function updateSegmentedIndicator(barEl, indicatorEl, activeBtn, animate = true, extraClass = '') {
    if (!barEl || !indicatorEl) return;
    if (!activeBtn || activeBtn.offsetWidth === 0 || activeBtn.offsetHeight === 0) {
      indicatorEl.style.opacity = '0';
      return;
    }
    const left = activeBtn.offsetLeft;
    const top = activeBtn.offsetTop;
    const width = activeBtn.offsetWidth;
    const height = activeBtn.offsetHeight;
    const prev = barEl._lastSegPos;
    barEl._lastSegPos = { left, top, width, height };

    indicatorEl.className = `segmented-pill-indicator${extraClass ? ' ' + extraClass : ''}`;
    indicatorEl.style.opacity = '1';

    if (animate && prev && (prev.left !== left || prev.width !== width)) {
      indicatorEl.style.transition = 'none';
      indicatorEl.style.width = `${prev.width}px`;
      indicatorEl.style.height = `${prev.height}px`;
      indicatorEl.style.transform = `translate3d(${prev.left}px, ${prev.top}px, 0)`;
      indicatorEl.getBoundingClientRect();
      indicatorEl.style.transition = '';
      requestAnimationFrame(() => {
        indicatorEl.style.width = `${width}px`;
        indicatorEl.style.height = `${height}px`;
        indicatorEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      });
    } else {
      if (!animate) indicatorEl.style.transition = 'none';
      indicatorEl.style.width = `${width}px`;
      indicatorEl.style.height = `${height}px`;
      indicatorEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      if (!animate) {
        indicatorEl.getBoundingClientRect();
        indicatorEl.style.transition = '';
      }
    }
  }

  function syncLiveSlotHighlightsInPlace() {
    const cards = document.querySelectorAll('[data-slot-key]');
    cards.forEach((card) => {
      const slotDate = card.getAttribute('data-slot-date') || '';
      const slotTime = card.getAttribute('data-slot-time') || '';
      if (!slotDate || !slotTime) return;
      const isCancelled = card.getAttribute('data-slot-cancelled') === '1';
      const nowLive = !isCancelled && isSlotCurrentlyLive({ date: slotDate, time: slotTime });
      const wasLive = card.getAttribute('data-slot-live') === '1';

      if (nowLive === wasLive) return;
      card.setAttribute('data-slot-live', nowLive ? '1' : '0');
      card.classList.toggle('ring-2', nowLive);
      card.classList.toggle('ring-emerald-500/45', nowLive);
      card.classList.remove('ring-blue-500/50');

      const existingDot = card.querySelector('.live-slot-dot');
      if (nowLive && !existingDot) {
        const titleEl = card.querySelector('h3.slot-title-wrap');
        if (titleEl) titleEl.append(createLiveSlotDot());
      } else if (!nowLive) {
        existingDot?.remove();
      }
    });
  }

  function updateHeaderClock() {
    const now = new Date();
    const loc = I18N[state.lang];
    const text = `${loc.todayPrefix}${now.getDate()} ${loc.months[now.getMonth()].toUpperCase()} ${now.getFullYear()} ${loc.days[now.getDay()].toUpperCase()}`;
    document.getElementById('headerLiveClock').textContent = text;
    syncLiveSlotHighlightsInPlace();
  }

  // ==================== LANGUAGE SWITCHER ====================
  function applyLanguageUI(animateLangIndicator = false) {
    const loc = I18N[state.lang];
    document.documentElement.lang = state.lang;
    document.title = loc.pageTitle;

    const btnTr = document.getElementById('btnLangTr');
    const btnEn = document.getElementById('btnLangEn');
    const btnAuthTr = document.getElementById('btnAuthLangTr');
    const btnAuthEn = document.getElementById('btnAuthLangEn');
    const activeLangCls = 'px-2 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors';
    const inactiveLangCls = 'px-2 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors';
    if (btnTr && btnEn) {
      btnTr.className = state.lang === 'tr' ? activeLangCls : inactiveLangCls;
      btnEn.className = state.lang === 'en' ? activeLangCls : inactiveLangCls;
      updateSegmentedIndicator(
        document.getElementById('langSegmentedBar'),
        document.getElementById('langSegmentedIndicator'),
        state.lang === 'tr' ? btnTr : btnEn,
        animateLangIndicator
      );
    }
    if (btnAuthTr && btnAuthEn) {
      btnAuthTr.className = state.lang === 'tr' ? activeLangCls : inactiveLangCls;
      btnAuthEn.className = state.lang === 'en' ? activeLangCls : inactiveLangCls;
      updateSegmentedIndicator(
        document.getElementById('authLangSegmentedBar'),
        document.getElementById('authLangSegmentedIndicator'),
        state.lang === 'tr' ? btnAuthTr : btnAuthEn,
        animateLangIndicator
      );
    }

    const authBadgeEl = document.getElementById('authFacultyBadge');
    if (authBadgeEl) authBadgeEl.textContent = loc.authFacultyBadge;
    const authTitleEl = document.getElementById('authTitle');
    if (authTitleEl) authTitleEl.textContent = loc.authTitle;
    const authLabelEl = document.getElementById('authInputLabel');
    if (authLabelEl) authLabelEl.textContent = loc.authInputLabel;
    const authInputEl = document.getElementById('authStudentIdInput');
    if (authInputEl) authInputEl.placeholder = loc.authInputPlaceholder;
    const authPrivacyEl = document.getElementById('authPrivacyHint');
    if (authPrivacyEl) authPrivacyEl.textContent = loc.authPrivacyHint;
    const authAdminPwdLbl = document.getElementById('authAdminPwdLabel');
    if (authAdminPwdLbl) authAdminPwdLbl.textContent = loc.authAdminPwdLabel;
    const authAdminPwdBdg = document.getElementById('authAdminPwdBadge');
    if (authAdminPwdBdg) authAdminPwdBdg.textContent = loc.authAdminPwdBadge;
    const authBackBtnEl = document.getElementById('btnAuthBackToId');
    if (authBackBtnEl) authBackBtnEl.textContent = loc.authAdminChangeIdBtn;
    if (typeof syncAuthStepUI === 'function') syncAuthStepUI();
    const adminCardTitleEl = document.getElementById('adminCardTitle');
    if (adminCardTitleEl) adminCardTitleEl.textContent = loc.adminCardTitle;
    const adminCardDescEl = document.getElementById('adminCardDesc');
    if (adminCardDescEl) adminCardDescEl.textContent = loc.adminCardDesc;
    const btnOpenAdminEl = document.getElementById('btnOpenAdminModal');
    if (btnOpenAdminEl) btnOpenAdminEl.textContent = loc.adminOpenBtn;
    if (typeof syncAdminModalLanguageUI === 'function') syncAdminModalLanguageUI();
    if (typeof renderDailyAnnouncements === 'function') renderDailyAnnouncements();
    updateAuthSessionSummary();

    document.getElementById('headerAppTitle').textContent = loc.headerTitle;
    document.getElementById('btnJumpTodayTop').textContent = loc.today;
    document.getElementById('btnBannerToday').textContent = loc.today;
    document.getElementById('btnBannerTomorrow').textContent = loc.tomorrow;
    document.getElementById('carouselSwipeHint').textContent = loc.swipeHint;
    document.getElementById('btnExportDayIcsLabel').textContent = loc.exportDayIcs;
    document.getElementById('btnExportWeekIcsLabel').textContent = loc.exportWeekIcs;

    document.getElementById('weeklyViewTitle').textContent = loc.weeklyTitle;
    document.getElementById('weeklyViewSubtitle').textContent = loc.weeklySubtitle;
    document.getElementById('btnFilterKurulAll').textContent = loc.filterAll;
    document.getElementById('btnFilterKurul1').textContent = loc.filterK1Short || loc.filterK1;
    document.getElementById('btnFilterKurul2').textContent = loc.filterK2Short || loc.filterK2;
    const btnFK3 = document.getElementById('btnFilterKurul3');
    if (btnFK3) btnFK3.textContent = loc.filterK3Short || loc.filterK3;
    const btnFK4 = document.getElementById('btnFilterKurul4');
    if (btnFK4) btnFK4.textContent = loc.filterK4Short || loc.filterK4;
    const btnFK5 = document.getElementById('btnFilterKurul5');
    if (btnFK5) btnFK5.textContent = loc.filterK5Short || loc.filterK5;
    const btnWeeklyCards = document.getElementById('btnWeeklyModeCards');
    if (btnWeeklyCards) btnWeeklyCards.textContent = state.lang === 'en' ? 'Cards' : 'Kartlar';
    const btnWeeklyCompact = document.getElementById('btnWeeklyModeCompact');
    if (btnWeeklyCompact) btnWeeklyCompact.textContent = state.lang === 'en' ? 'Week Grid' : 'Özet Izgara';

    document.getElementById('inputSearchQuery').placeholder = loc.searchPlaceholder;
    document.getElementById('btnClearSearch')?.setAttribute('aria-label', loc.clearSearch);
    const cancelSearchBtn = document.getElementById('btnCancelSearch');
    if (cancelSearchBtn) cancelSearchBtn.textContent = state.lang === 'en' ? 'Cancel' : 'Vazgeç';

    const calcTitleEl = document.getElementById('infoCalcTitle'); if (calcTitleEl) calcTitleEl.textContent = loc.infoCalcTitle;
    const lblMbuEl = document.getElementById('lblMbuKatilim'); if (lblMbuEl) lblMbuEl.textContent = loc.lblMbuKatilim;
    const lblAraEl = document.getElementById('lblAraSinav'); if (lblAraEl) lblAraEl.textContent = loc.lblAraSinav;
    const lblTeorikEl = document.getElementById('lblTeorikSinav'); if (lblTeorikEl) lblTeorikEl.textContent = loc.lblTeorikSinav;
    const lblPratikEl = document.getElementById('lblPratikSinav'); if (lblPratikEl) lblPratikEl.textContent = loc.lblPratikSinav;
    const lblKurulPuanEl = document.getElementById('lblKurulPuan'); if (lblKurulPuanEl) lblKurulPuanEl.textContent = loc.lblKurulPuan;
    const lblFinalSecEl = document.getElementById('lblFinalSectionTitle'); if (lblFinalSecEl) lblFinalSecEl.textContent = loc.lblFinalSectionTitle;
    const btnSyncEl = document.getElementById('btnSyncKurulOrt'); if (btnSyncEl) btnSyncEl.textContent = loc.btnSyncKurulOrt;
    const lblKurulOrtEl = document.getElementById('lblKurullarOrt'); if (lblKurulOrtEl) lblKurulOrtEl.textContent = loc.lblKurullarOrt;
    const lblHedefYilEl = document.getElementById('lblHedefYil'); if (lblHedefYilEl) lblHedefYilEl.textContent = loc.lblHedefYil;
    renderScoreCalculator(false);
    const infoExamsEl = document.getElementById('infoExamsTitle'); if (infoExamsEl) infoExamsEl.textContent = loc.infoExamsTitle;

    document.getElementById('groupModalTitle').textContent = loc.groupModalTitle;
    document.getElementById('groupModalDesc').textContent = loc.groupModalDesc;
    document.getElementById('lblMyMbuGroup').textContent = loc.lblMyMbuGroup;
    document.getElementById('lblMyLabGroup').textContent = loc.lblMyLabGroup;
    document.getElementById('lblOtherGroupMode').textContent = loc.lblOtherGroupMode;
    document.getElementById('btnResetGroupFilter').textContent = loc.groupReset;
    document.getElementById('btnDoneGroupModal').textContent = loc.groupDone;
    updateGroupFilterButtonUI();
    syncGroupModalUI();

    document.getElementById('installBadge').textContent = loc.installBadge;
    document.getElementById('installTitle').textContent = loc.installTitle;
    document.getElementById('installDesc').textContent = loc.installDesc;
    document.getElementById('btnInstallAppLabel').textContent = loc.installBtn;
    document.getElementById('installStepsList').innerHTML = loc.installStepsHtml;

    document.getElementById('noteModalTitle').textContent = loc.noteModalTitle;
    document.getElementById('noteModalTextarea').placeholder = loc.notePlaceholder;
    document.getElementById('btnDeleteNote').textContent = loc.noteDelete;
    document.getElementById('btnSaveNote').textContent = loc.noteSave;

    const openInstallBtn = document.getElementById('btnOpenInstallModal');
    if (openInstallBtn) {
      openInstallBtn.setAttribute('aria-label', loc.installBtn);
      openInstallBtn.setAttribute('title', loc.installBtn);
    }

    document.getElementById('navLabelDaily').textContent = loc.navDaily;
    document.getElementById('navLabelWeekly').textContent = loc.navWeekly;
    document.getElementById('navLabelFood').textContent = loc.navFood;
    document.getElementById('navLabelSearch').textContent = loc.navSearch;
    document.getElementById('navLabelInfo').textContent = loc.navInfo;

    document.getElementById('btnFoodModeDaily').textContent = loc.foodModeDaily;
    document.getElementById('btnFoodModeWeekly').textContent = loc.foodModeWeekly;
    document.getElementById('foodCarouselSwipeHint').textContent = loc.swipeHint;
    document.getElementById('btnFoodPrevLabel').textContent = loc.prevDay;
    document.getElementById('btnFoodNextLabel').textContent = loc.nextDay;
    document.getElementById('foodReserveLink').textContent = loc.foodReserveLabel;

    const dailyDatePickerBtn = document.getElementById('btnDailyDatePicker');
    if (dailyDatePickerBtn) dailyDatePickerBtn.setAttribute('aria-label', loc.dailyDatePickerTitle);
    const dailyDateTitle = document.getElementById('dailyDateModalTitle');
    if (dailyDateTitle) dailyDateTitle.textContent = loc.dailyDatePickerTitle;
    const btnDailyCalToday = document.getElementById('btnDailyCalJumpToday');
    if (btnDailyCalToday) btnDailyCalToday.textContent = loc.today;
    const btnDailyCalK1 = document.getElementById('btnDailyCalJumpK1');
    if (btnDailyCalK1) btnDailyCalK1.textContent = loc.filterK1;
    const btnDailyCalK2 = document.getElementById('btnDailyCalJumpK2');
    if (btnDailyCalK2) btnDailyCalK2.textContent = loc.filterK2;
    const btnDailyCalK3 = document.getElementById('btnDailyCalJumpK3');
    if (btnDailyCalK3) btnDailyCalK3.textContent = loc.filterK3;
    const btnDailyCalK4 = document.getElementById('btnDailyCalJumpK4');
    if (btnDailyCalK4) btnDailyCalK4.textContent = loc.filterK4;
    const btnDailyCalK5 = document.getElementById('btnDailyCalJumpK5');
    if (btnDailyCalK5) btnDailyCalK5.textContent = loc.filterK5;
    const dailyLegendCls = document.getElementById('dailyCalLegendClass');
    if (dailyLegendCls) dailyLegendCls.textContent = loc.dailyCalLegendClass;
    const dailyLegendEx = document.getElementById('dailyCalLegendExam');
    if (dailyLegendEx) dailyLegendEx.textContent = loc.dailyCalLegendExam;
    const dailyPrevMonthBtn = document.getElementById('btnDailyCalPrevMonth');
    if (dailyPrevMonthBtn) dailyPrevMonthBtn.setAttribute('aria-label', loc.foodPrevMonthAria);
    const dailyNextMonthBtn = document.getElementById('btnDailyCalNextMonth');
    if (dailyNextMonthBtn) dailyNextMonthBtn.setAttribute('aria-label', loc.foodNextMonthAria);
    const dailyDateModalEl = document.getElementById('dailyDateModal');
    if (dailyDateModalEl && !dailyDateModalEl.classList.contains('hidden')) {
      renderDailyDateModalCarousel(true);
    }

    const palModalTitle = document.getElementById('paletteModalTitle');
    if (palModalTitle) palModalTitle.textContent = loc.paletteModalTitle;
    const palModalDesc = document.getElementById('paletteModalDesc');
    if (palModalDesc) palModalDesc.textContent = loc.paletteModalDesc;
    const setPalTxt = (id, val) => { const el = document.getElementById(id); if (el && val) el.textContent = val; };
    setPalTxt('palNameMedicalBlue', loc.paletteNames['medical-blue']);
    setPalTxt('palDescMedicalBlue', loc.paletteDescs['medical-blue']);
    setPalTxt('palNameSurgicalNavy', loc.paletteNames['surgical-navy']);
    setPalTxt('palDescSurgicalNavy', loc.paletteDescs['surgical-navy']);
    setPalTxt('palNameBiochemMint', loc.paletteNames['biochem-mint']);
    setPalTxt('palDescBiochemMint', loc.paletteDescs['biochem-mint']);
    setPalTxt('palNameAnatomyCrimson', loc.paletteNames['anatomy-crimson']);
    setPalTxt('palDescAnatomyCrimson', loc.paletteDescs['anatomy-crimson']);
    setPalTxt('palNameRoyalViolet', loc.paletteNames['royal-violet']);
    setPalTxt('palDescRoyalViolet', loc.paletteDescs['royal-violet']);
    setPalTxt('palNameSakuraPink', loc.paletteNames['sakura-pink']);
    setPalTxt('palDescSakuraPink', loc.paletteDescs['sakura-pink']);
    setPalTxt('palMenuNameMedicalBlue', loc.paletteNames['medical-blue']);
    setPalTxt('palMenuNameSurgicalNavy', loc.paletteNames['surgical-navy']);
    setPalTxt('palMenuNameBiochemMint', loc.paletteNames['biochem-mint']);
    setPalTxt('palMenuNameAnatomyCrimson', loc.paletteNames['anatomy-crimson']);
    setPalTxt('palMenuNameRoyalViolet', loc.paletteNames['royal-violet']);
    setPalTxt('palMenuNameSakuraPink', loc.paletteNames['sakura-pink']);
    syncPaletteModalUI();
    setPalTxt('settingsMenuTitle', loc.settingsTitle);
    setPalTxt('lblSettingsAppearance', loc.settingsAppearanceLabel);
    setPalTxt('lblAppearanceLight', loc.settingsLight);
    setPalTxt('lblAppearanceDark', loc.settingsDark);
    setPalTxt('lblSettingsPalette', loc.settingsPaletteLabel);
    setPalTxt('lblSettingsCardDensity', loc.settingsDensityLabel);
    setPalTxt('lblCardDensityComfortable', loc.settingsDensityComfortable);
    setPalTxt('lblCardDensityCompact', loc.settingsDensityCompact);
    setPalTxt('lblSearchRecentTitle', loc.searchRecentTitle);
    setPalTxt('btnClearRecentSearches', loc.searchRecentClear);
    setPalTxt('lblSettingsHaptics', loc.settingsHapticsLabel);
    setPalTxt('descSettingsHaptics', loc.settingsHapticsDesc);
    setPalTxt('lblSettingsPdfCache', loc.settingsPdfCacheLabel);
    setPalTxt('offlineStatusBannerText', loc.offlineBannerText);
    const openSettingsBtn = document.getElementById('btnOpenSettingsMenu');
    if (openSettingsBtn) {
      openSettingsBtn.setAttribute('aria-label', loc.settingsTitle);
      openSettingsBtn.setAttribute('title', loc.settingsTitle);
    }
    syncSettingsMenuUI(false);
    syncPaletteModalUI();
    syncSpotlightCategoryChips();
    syncSearchScopeChips();
    syncSearchPlaceholder();
    renderRecentSearchChips();
    updateOfflineBannerUI();

    const foodDatePickerBtn = document.getElementById('btnFoodDatePicker');
    if (foodDatePickerBtn) {
      foodDatePickerBtn.setAttribute('aria-label', loc.foodDatePickerTitle);
    }
    const foodDateTitle = document.getElementById('foodDateModalTitle');
    if (foodDateTitle) foodDateTitle.textContent = loc.foodDatePickerTitle;
    const foodPrevMonthBtn = document.getElementById('btnFoodCalPrevMonth');
    if (foodPrevMonthBtn) foodPrevMonthBtn.setAttribute('aria-label', loc.foodPrevMonthAria);
    const foodNextMonthBtn = document.getElementById('btnFoodCalNextMonth');
    if (foodNextMonthBtn) foodNextMonthBtn.setAttribute('aria-label', loc.foodNextMonthAria);
    const foodDateModal = document.getElementById('foodDateModal');
    if (foodDateModal && !foodDateModal.classList.contains('hidden')) {
      renderFoodDateModalCarousel(true);
    }

    updateHeaderClock();
  }

  function animateActiveViewLanguageSwitch() {
    triggerAmbientBloom();
    const activeSection = document.getElementById('view' + state.activeTab.charAt(0).toUpperCase() + state.activeTab.slice(1));
    if (!activeSection) return;
    activeSection.querySelectorAll('.ios-tab-card').forEach((card, idx) => {
      card.classList.remove('ios-stagger-item', 'ios-lang-swap');
      card.style.setProperty('--lang-delay', `${Math.min(idx, 4) * 35}ms`);
      requestAnimationFrame(() => {
        card.classList.add('ios-lang-swap');
        card.addEventListener('animationend', () => {
          card.classList.remove('ios-lang-swap');
          card.style.removeProperty('--lang-delay');
        }, { once: true });
      });
    });
  }

  function setLanguage(lang) {
    if (lang !== 'tr' && lang !== 'en') return;
    if (state.lang === lang) return;
    state.lang = lang;
    saveStore('lang', lang);
    saveCurrentStudentPrefs(true);
    applyLanguageUI(true);
    renderDailyAnnouncements();
    if (!announcementsInitialFetchDone) {
      void refreshDailyAnnouncements(false);
    }
    if (state.activeTab === 'daily') renderDailyView();
    if (state.activeTab === 'weekly') renderWeeklyView();
    if (state.activeTab === 'food') renderFoodView();
    if (state.activeTab === 'search') renderSearchView();
    if (state.activeTab === 'info') renderInfoView();
    animateActiveViewLanguageSwitch();
    requestAnimationFrame(() => updateTabIndicator(state.activeTab, false));
  }

  // ==================== iOS 18 LIQUID GLASS DOCK INDICATOR ====================
  const TAB_ORDER = ['daily', 'weekly', 'search', 'info', 'food'];

  const PILL_SPRING = 'transform 0.42s cubic-bezier(0.32, 0.72, 0, 1), top 0.34s cubic-bezier(0.32, 0.72, 0, 1), bottom 0.34s cubic-bezier(0.32, 0.72, 0, 1)';
  let lastVisualActiveTab = null;

  function getDockPillBounds(dock, btn) {
    const left = btn.offsetLeft;
    const width = btn.offsetWidth;
    return { left, width, center: left + width / 2 };
  }

  function updateTabIndicator(tabName, animate = true) {
    const dock = document.getElementById('dockContainer');
    const pill = document.getElementById('tabIndicatorPill');
    const btn = dock && dock.querySelector(`.nav-tab-btn[data-tab="${tabName}"]`);
    if (!btn || !pill) return;

    setDockActiveVisual(tabName, !animate);
    if (animate) {
      window.__INONU_FX__?.triggerTabIconMorph(btn as HTMLElement);
    }
    const tabIndex = Math.max(0, TAB_ORDER.indexOf(tabName));

    pill.setAttribute('data-active-tab', tabName);
    pill.classList.remove('is-dragging');
    pill.style.width = '';

    if (!animate) {
      pill.style.transition = 'none';
    } else {
      pill.style.transition = PILL_SPRING;
    }

    pill.style.transform = `translate3d(${tabIndex * 100}%, 0, 0)`;

    if (!animate) {
      pill.getBoundingClientRect();
      pill.style.transition = PILL_SPRING;
    }
  }

  let forceInstantCarouselSync = false;
  let isTabSwitchRender = false;
  let suppressEntryStagger = false;

  function runWithStaggerSuppressed(fn) {
    const prev = suppressEntryStagger;
    suppressEntryStagger = true;
    try {
      return fn();
    } finally {
      suppressEntryStagger = prev;
    }
  }

  let scrollRafId: number | null = null;
  let lastDockScrollY = 0;
  let dockScrollDelta = 0;
  let isDockCompact = false;

  function setDockCompactState(compact: boolean) {
    if (isDockCompact === compact) return;
    isDockCompact = compact;
    const navEl = document.getElementById('appNav');
    if (navEl) {
      navEl.classList.toggle('is-dock-compact', compact);
    }
  }

  let cachedScrollHeight = 0;
  let cachedScrollHeightAt = 0;
  let lastHeaderScrollP = -1;
  let lastAuraScrollPx = -1;

  function updateHeaderScrollState() {
    if (scrollRafId !== null) return;
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      // READ PHASE FIRST (prevents forced synchronous layout reflow during scroll)
      const y = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
      const isModalOpen = document.documentElement.classList.contains('modal-open');
      const isPerfLite = document.documentElement.classList.contains('perf-lite');
      const now = Date.now();
      if (!cachedScrollHeight || now - cachedScrollHeightAt > 450) {
        cachedScrollHeight = document.documentElement.scrollHeight;
        cachedScrollHeightAt = now;
      }
      const maxScroll = Math.max(0, cachedScrollHeight - window.innerHeight);

      // WRITE PHASE
      const headerEl = document.getElementById('appHeader');
      if (headerEl) {
        const p = Math.round(Math.max(0, Math.min(1, y / 40)) * 50) / 50;
        if (p !== lastHeaderScrollP) {
          lastHeaderScrollP = p;
          headerEl.style.setProperty('--header-scroll-p', p.toFixed(2));
        }
        headerEl.classList.toggle('is-scrolled', y > 8);
      }
      if (!isPerfLite) {
        const auraPx = Math.round(Math.min(1000, y));
        if (auraPx !== lastAuraScrollPx) {
          lastAuraScrollPx = auraPx;
          const auraEl = document.getElementById('ambientAura');
          if (auraEl) {
            auraEl.style.setProperty('--amb-scroll-px', `${auraPx}px`);
          }
        }
      }

      // iOS Instagram-style bottom dock compaction on downward scroll
      const dy = y - lastDockScrollY;
      lastDockScrollY = y;
      if (isModalOpen || maxScroll < 140 || y <= 40) {
        dockScrollDelta = 0;
        setDockCompactState(false);
      } else if (dy > 0) {
        if (dockScrollDelta < 0) dockScrollDelta = 0;
        dockScrollDelta += dy;
        if (y > 64 && dockScrollDelta >= 22) {
          setDockCompactState(true);
        }
      } else if (dy < 0) {
        if (dockScrollDelta > 0) dockScrollDelta = 0;
        dockScrollDelta += dy;
        if (dockScrollDelta <= -12) {
          setDockCompactState(false);
        }
      }

      syncSystemBarsThemeColor();
    });
  }

  let ambientBloomRaf = 0;
  const tabEnterCleanupTimers = new WeakMap<HTMLElement, number>();

  function triggerAmbientBloom() {
    const aura = document.getElementById('ambientAura');
    if (!aura) return;
    if (ambientBloomRaf) {
      cancelAnimationFrame(ambientBloomRaf);
      ambientBloomRaf = 0;
    }
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      aura.style.opacity = '0.99';
      aura.style.setProperty('--amb-bloom-shift', '0px');
      return;
    }
    const startOpacity = 0.03;
    const endOpacity = 0.99;
    const startShift = 22;
    const durationMs = 800;
    const startTime = performance.now();

    aura.style.opacity = startOpacity.toFixed(3);
    aura.style.setProperty('--amb-bloom-shift', `${startShift}px`);

    const step = (now: number) => {
      const elapsed = now - startTime;
      const p = Math.max(0, Math.min(1, elapsed / durationMs));
      const eased = 0.5 - 0.5 * Math.cos(p * Math.PI);
      const curOpacity = startOpacity + (endOpacity - startOpacity) * eased;
      const curShift = startShift * (1 - eased);
      aura.style.opacity = curOpacity.toFixed(3);
      aura.style.setProperty('--amb-bloom-shift', `${curShift.toFixed(2)}px`);
      if (p < 1) {
        ambientBloomRaf = requestAnimationFrame(step);
      } else {
        ambientBloomRaf = 0;
        aura.style.opacity = endOpacity.toFixed(3);
        aura.style.setProperty('--amb-bloom-shift', '0px');
      }
    };
    ambientBloomRaf = requestAnimationFrame(step);
  }

  const tabScrollPositions: Record<string, number> = {};
  const visitedNavTabs = new Set<string>();

  function setInstantWindowScroll(y: number) {
    const safeY = Math.max(0, Math.round(Number(y) || 0));
    try {
      window.scrollTo({ top: safeY, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, safeY);
    }
  }

  function activateTabView(tabName, preserveScroll = false) {
    const prevTab = state.activeTab;
    const changed = prevTab !== tabName;
    const prevTabIdx = TAB_ORDER.indexOf(prevTab);
    const nextTabIdx = TAB_ORDER.indexOf(tabName);
    const tabDir = (changed && !preserveScroll && prevTabIdx >= 0 && nextTabIdx >= 0)
      ? (nextTabIdx > prevTabIdx ? 1 : -1)
      : 0;

    if (changed && !preserveScroll) {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && typeof activeEl.blur === 'function' && activeEl.closest && activeEl.closest('#appMain')) {
        activeEl.blur();
      }
      document.getElementById('appNav')?.classList.remove('is-keyboard-open');
      if (prevTab) {
        tabScrollPositions[prevTab] = window.scrollY || document.documentElement.scrollTop || 0;
        visitedNavTabs.add(prevTab);
      }
      if (tabName === 'daily' || tabName === 'food') {
        forceInstantCarouselSync = true;
      }
    } else if (preserveScroll && (tabName === 'daily' || tabName === 'food')) {
      forceInstantCarouselSync = true;
    }

    const targetScrollY = changed && !preserveScroll ? (tabScrollPositions[tabName] || 0) : (window.scrollY || 0);
    const returningToVisitedOrScrolled = Boolean(preserveScroll || visitedNavTabs.has(tabName) || targetScrollY > 0);

    state.activeTab = tabName;
    document.body.setAttribute('data-active-tab', tabName);
    syncSystemBarsThemeColor();
    if (changed && !preserveScroll) {
      triggerAmbientBloom();
    }
    let wasTargetHidden = false;
    ['daily', 'weekly', 'food', 'search', 'info'].forEach((tKey) => {
      const el = document.getElementById('view' + tKey.charAt(0).toUpperCase() + tKey.slice(1));
      if (!el) return;
      const isTarget = tKey === tabName;
      const wasHidden = el.classList.contains('hidden');
      if (isTarget && wasHidden) wasTargetHidden = true;
      const prevEnterTimer = tabEnterCleanupTimers.get(el);
      if (prevEnterTimer) {
        window.clearTimeout(prevEnterTimer);
        tabEnterCleanupTimers.delete(el);
      }
      el.classList.remove('tab-enter-right', 'tab-enter-left');
      el.classList.toggle('hidden', !isTarget);
      if (isTarget && tabDir !== 0) {
        void el.offsetWidth;
        el.classList.add(tabDir > 0 ? 'tab-enter-right' : 'tab-enter-left');
        const cleanupTimer = window.setTimeout(() => {
          tabEnterCleanupTimers.delete(el);
          el.classList.remove('tab-enter-right', 'tab-enter-left');
        }, 320);
        tabEnterCleanupTimers.set(el, cleanupTimer);
      }
      if (isTarget && returningToVisitedOrScrolled) {
        el.querySelectorAll('.is-scroll-pending, .ios-scroll-card').forEach((node) => {
          node.classList.remove('ios-scroll-card', 'is-scroll-pending', 'is-scroll-visible');
        });
      }
      el.querySelectorAll('.ios-tab-card').forEach((card) => {
        if (!isTarget || returningToVisitedOrScrolled) {
          card.classList.remove('ios-stagger-item', 'ios-lang-swap');
          card.style.removeProperty('--stagger-delay');
        } else if (changed || wasHidden) {
          const rawStep = card.getAttribute('data-tab-stagger');
          const delayMs = rawStep === 'last' ? 190 : (Number(rawStep) || 0) * 45;
          card.classList.remove('ios-lang-swap');
          card.style.setProperty('--stagger-delay', `${delayMs}ms`);
          card.classList.add('ios-stagger-item');
        }
      });
    });

    const prevSuppress = suppressEntryStagger;
    if (returningToVisitedOrScrolled) suppressEntryStagger = true;
    isTabSwitchRender = (changed || wasTargetHidden) && !returningToVisitedOrScrolled;
    try {
      if (tabName === 'daily') renderDailyView();
      if (tabName === 'weekly') renderWeeklyView();
      if (tabName === 'food') renderFoodView();
      if (tabName === 'search') renderSearchView();
      if (tabName === 'info') renderInfoView();
    } finally {
      isTabSwitchRender = false;
      forceInstantCarouselSync = false;
      suppressEntryStagger = prevSuppress;
    }

    visitedNavTabs.add(tabName);
    persistNavViewState();
    if (changed && !preserveScroll) {
      dockScrollDelta = 0;
      lastDockScrollY = targetScrollY;
      setDockCompactState(false);
      // Restore synchronously BEFORE paint so browser never flashes top-of-page then jumps down
      setInstantWindowScroll(targetScrollY);
      lastDockScrollY = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
      updateHeaderScrollState();
      // Safety check after layout settles (only corrects if height wasn't ready yet, still instant)
      requestAnimationFrame(() => {
        if (state.activeTab !== tabName) return;
        const curY = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
        if (Math.abs(curY - targetScrollY) > 2) {
          setInstantWindowScroll(targetScrollY);
        }
        lastDockScrollY = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
        updateHeaderScrollState();
      });
    } else {
      requestAnimationFrame(() => {
        updateHeaderScrollState();
      });
    }
  }

  function setDockActiveVisual(tabName, syncOnly = false) {
    if (!syncOnly && lastVisualActiveTab === tabName) return;
    lastVisualActiveTab = tabName;
    const pill = document.getElementById('tabIndicatorPill');
    if (pill) pill.setAttribute('data-active-tab', tabName);

    document.querySelectorAll('.nav-tab-btn').forEach((b) => {
      const isAct = b.getAttribute('data-tab') === tabName;
      const svg = b.querySelector('svg');
      b.classList.toggle('is-active', isAct);
      if (svg) svg.setAttribute('stroke-width', isAct ? '2.2' : '1.9');
      if (!isAct && typeof b.blur === 'function') {
        b.blur();
      }
    });
  }

  function setupDockInteractiveDrag() {
    const dock = document.getElementById('dockContainer');
    const pill = document.getElementById('tabIndicatorPill');
    if (!dock || !pill) return;

    // Prevent sticky focus or outline on dock buttons
    dock.querySelectorAll('.nav-tab-btn').forEach((btn) => {
      btn.setAttribute('tabindex', '-1');
      btn.addEventListener('focus', () => {
        if (document.activeElement === btn) btn.blur();
      });
    });

    const navEl = document.getElementById('appNav');
    let isDragging = false;
    let didMove = false;
    let isAdminVerticalSwipe = false;
    let startX = 0;
    let startY = 0;
    let currentTargetTab = state.activeTab;
    let metrics = null;
    let currentPillX = 0;
    let targetPillX = 0;
    let pillWidth = 0;
    let rafId = null;

    function resetNavVerticalLift() {
      if (!navEl) return;
      navEl.style.transition = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
      navEl.style.transform = '';
      window.setTimeout(() => {
        if (!isAdminVerticalSwipe && navEl) navEl.style.transition = '';
      }, 260);
    }

    function measureDock() {
      const rect = dock.getBoundingClientRect();
      const btns = Array.from(dock.querySelectorAll('.nav-tab-btn')).map((btn) => {
        const b = getDockPillBounds(dock, btn);
        return {
          el: btn,
          tab: btn.getAttribute('data-tab'),
          left: b.left,
          width: b.width,
          center: b.center
        };
      });
      return { rectLeft: rect.left, width: rect.width, btns };
    }

    function getClosestBtn(clientX) {
      if (!metrics || !metrics.btns || metrics.btns.length === 0) return null;
      const relX = Math.max(4, Math.min(metrics.width - 4, clientX - metrics.rectLeft));
      let closest = metrics.btns[0];
      let minDist = Infinity;
      for (let i = 0; i < metrics.btns.length; i++) {
        const d = Math.abs(relX - metrics.btns[i].center);
        if (d < minDist) {
          minDist = d;
          closest = metrics.btns[i];
        }
      }
      return closest;
    }

    function tickDrag() {
      if (!isDragging || !didMove || isAdminVerticalSwipe) {
        rafId = null;
        return;
      }
      const diff = targetPillX - currentPillX;
      currentPillX += Math.abs(diff) < 0.2 ? diff : diff * 0.45;
      const pct = pillWidth > 0 ? Math.max(0, Math.min(400, ((currentPillX - 4) / pillWidth) * 100)) : 0;
      pill.style.transform = `translate3d(${pct.toFixed(2)}%, 0, 0)`;
      rafId = requestAnimationFrame(tickDrag);
    }

    dock.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      isDragging = true;
      didMove = false;
      isAdminVerticalSwipe = false;
      startX = e.clientX;
      startY = e.clientY;
      currentTargetTab = state.activeTab;
      metrics = measureDock();

      const activeInfo = metrics.btns.find((b) => b.tab === state.activeTab) || metrics.btns[0];
      currentPillX = activeInfo.left;
      targetPillX = activeInfo.left;
      pillWidth = activeInfo.width;

      try { dock.setPointerCapture(e.pointerId); } catch (err) {}
    }, { passive: true });

    dock.addEventListener('pointermove', (e) => {
      if (!isDragging || !metrics) return;
      const dx = Math.abs(e.clientX - startX);
      const dy = Math.abs(e.clientY - startY);
      const upwardDy = startY - e.clientY;
      const activeSes = getActiveAuthSession();
      const isAdminNow = Boolean(activeSes?.isAdmin || activeSes?.isProgramAdmin) && !isSiteLoginLocked();

      // Admin-only upward swipe gesture: lift dock smoothly & prevent tab pill switching
      if (isAdminNow && !isAdminVerticalSwipe && upwardDy > 12 && upwardDy > dx * 1.15) {
        isAdminVerticalSwipe = true;
        didMove = false;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        dock.classList.remove('is-dock-dragging');
        pill.classList.remove('is-dragging');
        currentTargetTab = state.activeTab;
        setDockActiveVisual(state.activeTab);
        updateTabIndicator(state.activeTab, false);
      }

      if (isAdminVerticalSwipe) {
        if (navEl) {
          const lift = Math.max(0, Math.min(24, Math.round((upwardDy - 10) * 0.42)));
          navEl.style.transition = 'none';
          navEl.style.transform = `translate3d(0, -${lift}px, 0)`;
        }
        return;
      }

      if (!didMove) {
        if (dx <= 6 && dy <= 6) return;
        didMove = true;
        dock.classList.add('is-dock-dragging');
        metrics = measureDock();
        const activeDragInfo = metrics.btns.find((b) => b.tab === currentTargetTab) || metrics.btns[0];
        if (activeDragInfo) {
          currentPillX = activeDragInfo.left;
          targetPillX = activeDragInfo.left;
          pillWidth = activeDragInfo.width;
        }
        pill.style.transition = 'none';
        pill.classList.add('is-dragging');
        if (!rafId) rafId = requestAnimationFrame(tickDrag);
      }

      const hoverBtn = getClosestBtn(e.clientX);
      if (hoverBtn) {
        targetPillX = Math.max(4, Math.min(metrics.width - pillWidth - 4, e.clientX - metrics.rectLeft - pillWidth / 2));
        if (hoverBtn.tab && hoverBtn.tab !== currentTargetTab) {
          currentTargetTab = hoverBtn.tab;
          setDockActiveVisual(currentTargetTab);
          triggerHaptic('tick');
        }
      }
    }, { passive: true });

    function endDrag(e) {
      if (!isDragging) return;
      isDragging = false;
      const wasVerticalSwipe = isAdminVerticalSwipe;
      isAdminVerticalSwipe = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      try { dock.releasePointerCapture(e.pointerId); } catch (err) {}

      if (wasVerticalSwipe) {
        resetNavVerticalLift();
      }

      dock.classList.remove('is-dock-dragging');
      pill.classList.remove('is-dragging');
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      document.querySelectorAll('.nav-tab-btn').forEach((b) => {
        const isTarget = b.getAttribute('data-tab') === currentTargetTab;
        if (!isTarget) {
          b.classList.remove('is-active');
        }
        if (typeof b.blur === 'function') b.blur();
      });

      const upwardDy = startY - e.clientY;
      const horizontalDx = Math.abs(e.clientX - startX);
      const endSes = getActiveAuthSession();
      const isAdminUpwardSwipe =
        Boolean(endSes?.isAdmin || endSes?.isProgramAdmin) &&
        !isSiteLoginLocked() &&
        upwardDy > 34 &&
        upwardDy > horizontalDx * 1.15;

      if (isAdminUpwardSwipe) {
        setDockActiveVisual(state.activeTab);
        updateTabIndicator(state.activeTab, true);
        metrics = null;
        if (window.__INONU_BOTTOM_SHEET__?.open) {
          window.__INONU_BOTTOM_SHEET__.open();
        } else {
          triggerHaptic('selection');
          openAdminModal('hub');
        }
        return;
      }

      if (wasVerticalSwipe) {
        setDockActiveVisual(state.activeTab);
        updateTabIndicator(state.activeTab, true);
        metrics = null;
        return;
      }

      if (isDockCompact) {
        dockScrollDelta = 0;
        setDockCompactState(false);
      }

      if (didMove) {
        triggerHaptic('tick');
        if (currentTargetTab === state.activeTab) {
          if (window.scrollY > 12) {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
          updateTabIndicator(state.activeTab, true);
        } else {
          switchTab(currentTargetTab, true);
        }
      } else if (e.type !== 'pointercancel') {
        const hit = (e.target && e.target.closest && e.target.closest('.nav-tab-btn'));
        const closestBtn = metrics && getClosestBtn(e.clientX);
        const clickedTab = (hit && hit.getAttribute('data-tab')) || (closestBtn && closestBtn.tab);
        if (clickedTab) {
          if (clickedTab === state.activeTab) {
            if (window.scrollY > 12) {
              triggerHaptic('selection');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }
          } else {
            triggerHaptic('tick');
            switchTab(clickedTab, true);
          }
        }
      }
      metrics = null;
    }

    dock.addEventListener('pointerup', endDrag);
    dock.addEventListener('pointercancel', endDrag);
  }

  function switchTab(tabName, animate = true, preserveScroll = false) {
    updateTabIndicator(tabName, animate);
    activateTabView(tabName, preserveScroll);
    window.__INONU_BACK_NAV__?.sync('tab');
    window.dispatchEvent(new CustomEvent('inonu-tab-changed', { detail: { tab: tabName } }));
  }

  function isSecondaryCourseSlot(slot) {
    if (!slot) return false;
    const code = String(slot.code || '').trim().toLocaleUpperCase('tr-TR');
    const title = String(slot.title || '').trim().toLocaleUpperCase('tr-TR');
    if (
      code === 'BÇ' ||
      code === 'BC' ||
      /^(İNG|ING|ENG|TD|TL|AİİT|AIIT|APHR)\s*10[1-5]\b/.test(code)
    ) {
      return true;
    }
    if (
      title === 'BAĞIMSIZ ÇALIŞMA' ||
      title === 'SELF STUDY' ||
      title.startsWith('BAĞIMSIZ ÇALIŞMA ') ||
      title.startsWith('SELF STUDY ') ||
      /^TÜRK DİLİ\b/.test(title) ||
      /^TURKISH LANGUAGE\b/.test(title) ||
      /^İNGİLİZCE\b/.test(title) ||
      /^ENGLISH\b/.test(title) ||
      title.includes('ATATÜRK İLKELERİ VE İNKILAP TARİHİ') ||
      title.includes("ATURK'S PRINCIPLES") ||
      title.includes("ATATURK'S PRINCIPLES AND HISTORY OF REVOLUTION") ||
      title.includes('PRINCIPLES AND HISTORY OF REVOLUTION')
    ) {
      return true;
    }
    return false;
  }

  function splitInstructorNameSegments(rawName) {
    const clean = String(rawName || '').trim();
    if (!clean) return [];
    const parts = clean.split(/(\s*[-,/]\s*)/);
    if (parts.length >= 3) {
      const nameParts = parts.filter((_, idx) => idx % 2 === 0).map((p) => p.trim());
      const allLookLikeFullNames = nameParts.length >= 2 && nameParts.every((p) => p.includes(' ') && p.length >= 4);
      if (allLookLikeFullNames) {
        return parts
          .filter((p) => p.length > 0)
          .map((p, idx) => ({
            text: p,
            clickable: idx % 2 === 0 && Boolean(p.trim())
          }));
      }
    }
    return [{ text: clean, clickable: true }];
  }

  let activeInstructorModalName = '';
  let activeDetailModalMode = 'instructor';
  let activeDetailModalValue = '';

  function closeInstructorModal() {
    const modal = document.getElementById('instructorModal');
    const card = document.getElementById('instructorModalCard');
    activeInstructorModalName = '';
    activeDetailModalValue = '';
    activeInstructorSearchQuery = '';
    if (!modal || modal.classList.contains('hidden') || card?.classList.contains('is-sheet-dismissing')) {
      (window.__INONU_FX__ as any)?.clearSharedOrigin?.(modal);
      syncModalScrollLock();
      return;
    }
    if (window.__INONU_FX__?.closeSharedElement(modal, card, () => syncModalScrollLock())) {
      window.__INONU_BACK_NAV__?.sync('close');
      return;
    }
    closeAnimatedModal(modal, card);
  }

  let activeInstructorTimeFilter: 'all' | 'upcoming' | 'past' = 'all';
  let activeInstructorCommitteeFilter: number | null = null;
  let activeInstructorSearchQuery = '';
  let activeAvesisLookupKey = '';

  function extractInstructorTitleAndInitials(rawName: string, isEn: boolean) {
    const clean = String(rawName || '').trim();
    const titlePatterns: Array<{ rx: RegExp; tr: string; en: string }> = [
      { rx: /^prof\.?\s*dr\.?\s+/i, tr: 'Prof. Dr.', en: 'Prof. Dr.' },
      { rx: /^do[çc]\.?\s*dr\.?\s+/i, tr: 'Doç. Dr.', en: 'Assoc. Prof.' },
      { rx: /^dr\.?\s*[öo][ğg]r\.?\s*[üu]yesi\.?\s+/i, tr: 'Dr. Öğr. Üyesi', en: 'Asst. Prof.' },
      { rx: /^[öo][ğg]r\.?\s*g[öo]r\.?\s*(dr\.?)?\s+/i, tr: 'Öğr. Gör.', en: 'Lecturer' },
      { rx: /^ar[şs]\.?\s*g[öo]r\.?\s*(dr\.?)?\s+/i, tr: 'Arş. Gör.', en: 'Res. Asst.' },
      { rx: /^dr\.?\s+/i, tr: 'Dr.', en: 'Dr.' },
    ];
    let badge = isEn ? 'Instructor' : 'Öğretim Üyesi';
    let bareName = clean;
    for (const p of titlePatterns) {
      if (p.rx.test(bareName)) {
        badge = isEn ? p.en : p.tr;
        bareName = bareName.replace(p.rx, '').trim();
        break;
      }
    }
    const words = bareName.split(/\s+/).filter(Boolean);
    const initials =
      words.length >= 2
        ? `${words[0][0] || ''}${words[words.length - 1][0] || ''}`.toLocaleUpperCase('tr-TR')
        : (words[0] || clean).slice(0, 2).toLocaleUpperCase('tr-TR');
    return { badge, initials: initials || 'ÖÜ' };
  }

  function renderSlotDetailModalContent(mode, value, resetFilters = true, keepFocus = false) {
    const cleanVal = String(value || '').trim();
    if (!cleanVal) return;
    const modalMode = mode === 'code' ? 'code' : 'instructor';
    activeDetailModalMode = modalMode;
    activeDetailModalValue = cleanVal;
    activeInstructorModalName = cleanVal;
    if (resetFilters) {
      activeInstructorTimeFilter = 'all';
      activeInstructorCommitteeFilter = null;
      activeInstructorSearchQuery = '';
      activeAvesisLookupKey = '';
    }

    const isEn = state.lang === 'en';
    const avesisApi = window.__INONU_AVESIS__;
    const avesisProfile = modalMode === 'instructor' ? avesisApi?.getSync(cleanVal) || null : null;
    if (modalMode === 'instructor' && !avesisProfile && avesisApi && activeAvesisLookupKey !== cleanVal) {
      activeAvesisLookupKey = cleanVal;
      void avesisApi.find(cleanVal).then((loadedProf) => {
        if (
          loadedProf &&
          activeDetailModalMode === 'instructor' &&
          activeDetailModalValue === cleanVal
        ) {
          renderSlotDetailModalContent('instructor', cleanVal, false);
        }
      });
    }

    const normTarget = cleanVal.toLocaleLowerCase('tr-TR');
    const days = getScheduleDays();
    const matches: Array<{ day: any; slot: any }> = [];

    days.forEach((d) => {
      (d.slots || []).forEach((s) => {
        if (!s) return;
        if (modalMode === 'code') {
          const slotCodeNorm = String(s.code || '').trim().toLocaleLowerCase('tr-TR');
          if (slotCodeNorm && slotCodeNorm === normTarget) {
            matches.push({ day: d, slot: s });
          }
          return;
        }
        if (!s.instructor) return;
        const segments = splitInstructorNameSegments(s.instructor);
        const exactSegMatch = segments.some((seg) => seg.clickable && seg.text.trim().toLocaleLowerCase('tr-TR') === normTarget);
        const rawLower = String(s.instructor).toLocaleLowerCase('tr-TR');
        if (exactSegMatch || rawLower === normTarget || rawLower.includes(normTarget)) {
          matches.push({ day: d, slot: s });
        }
      });
    });

    const avatarEl = document.getElementById('instructorModalAvatar');
    const badgeEl = document.getElementById('instructorModalBadge');
    const titleEl = document.getElementById('instructorModalTitle');
    const subtitleEl = document.getElementById('instructorModalSubtitle');
    const metaEl = document.getElementById('instructorModalMeta');
    const nextBannerEl = document.getElementById('instructorNextBanner');
    const avesisHeaderLinkEl = document.getElementById('instructorAvesisHeaderLink') as HTMLAnchorElement | null;
    const avesisLinkTextEl = document.getElementById('instructorAvesisLinkText');
    const searchBtnEl = document.getElementById('btnInstructorShowInSearch');
    const summaryEl = document.getElementById('instructorProfileSummary');
    const filterBarEl = document.getElementById('instructorFilterBar');
    const listEl = document.getElementById('instructorLessonsList');

    const instrOverride =
      modalMode === 'instructor'
        ? (window as any).__INONU_LIVE_EXTRAS__?.getInstructorOverride?.(cleanVal) || null
        : null;

    const displayName =
      (instrOverride?.displayName && modalMode === 'instructor' ? instrOverride.displayName : '') ||
      (avesisProfile && avesisApi
        ? avesisApi.formatName(avesisProfile) || cleanVal
        : cleanVal);
    const { badge: parsedTitleBadge, initials } = extractInstructorTitleAndInitials(displayName, isEn);

    if (avatarEl) {
      avatarEl.textContent =
        modalMode === 'code' ? cleanVal.slice(0, 3).toLocaleUpperCase('tr-TR') : initials;
    }

    if (badgeEl) {
      if (modalMode === 'code') {
        badgeEl.textContent = isEn ? 'Course Code' : 'Ders Kodu';
      } else if (instrOverride && (isEn ? instrOverride.titleEn || instrOverride.titleTr : instrOverride.titleTr)) {
        badgeEl.textContent = isEn ? instrOverride.titleEn || instrOverride.titleTr : instrOverride.titleTr;
      } else if (avesisProfile) {
        badgeEl.textContent =
          (isEn ? avesisProfile.titleEn || avesisProfile.titleTr : avesisProfile.titleTr) ||
          parsedTitleBadge;
      } else {
        badgeEl.textContent = parsedTitleBadge;
      }
    }
    if (titleEl) titleEl.textContent = displayName;
    if (subtitleEl) {
      const deptLine =
        (modalMode === 'instructor' && instrOverride?.department) ||
        (modalMode === 'instructor' && avesisProfile && avesisApi
          ? avesisApi.buildDepartmentLine(avesisProfile)
          : '');
      if (deptLine) {
        subtitleEl.textContent = deptLine;
        subtitleEl.classList.remove('hidden');
      } else {
        subtitleEl.textContent = '';
        subtitleEl.classList.add('hidden');
      }
    }
    if (metaEl) {
      metaEl.textContent = isEn
        ? `${matches.length} ${matches.length === 1 ? 'Hour' : 'Hours'} • EN`
        : `${matches.length} Ders Saati • TR`;
    }
    if (avesisHeaderLinkEl) {
      const customAvesisUrl =
        modalMode === 'instructor' && instrOverride?.avesisUrl && /^https?:\/\//i.test(instrOverride.avesisUrl)
          ? instrOverride.avesisUrl
          : '';
      const finalAvesisUrl = customAvesisUrl || (modalMode === 'instructor' ? avesisProfile?.url || '' : '');
      if (finalAvesisUrl) {
        avesisHeaderLinkEl.href = finalAvesisUrl;
        if (avesisLinkTextEl) {
          avesisLinkTextEl.textContent = isEn ? 'Open AVESİS Profile' : 'AVESİS Profilini Aç';
        }
        avesisHeaderLinkEl.classList.remove('hidden');
      } else {
        avesisHeaderLinkEl.classList.add('hidden');
      }
    }
    if (searchBtnEl) {
      searchBtnEl.textContent = isEn ? 'Show in Search' : 'Aramada Göster';
    }

    const todayObj = getTodayDateObj();
    todayObj.setHours(0, 0, 0, 0);

    // Sort all matched lessons chronologically across the entire term
    matches.sort((a, b) => {
      const ta = parseDMY(a.slot?.date)?.getTime() || 0;
      const tb = parseDMY(b.slot?.date)?.getTime() || 0;
      if (ta !== tb) return ta - tb;
      return (Number(a.slot?.slotNo) || 0) - (Number(b.slot?.slotNo) || 0);
    });

    // Aggregate committee hours, past vs upcoming, and unique uploaded PDFs with chronological metadata
    const committeeCounts = new Map<number, number>();
    const uniquePdfs = new Map<
      string,
      { mat: any; date: string; kurulNo: number; lessonTitle: string; sortMs: number }
    >();
    let pastCount = 0;
    let upcomingCount = 0;

    matches.forEach(({ day, slot }) => {
      const kNo = Number(day?.kurulNo) || 0;
      committeeCounts.set(kNo, (committeeCounts.get(kNo) || 0) + 1);

      const dt = parseDMY(slot.date);
      const sortMs = dt ? dt.getTime() : 0;
      if (dt && dt < todayObj) pastCount += 1;
      else upcomingCount += 1;

      const mats = getSlotMaterials(slot);
      mats.forEach((mat) => {
        if (!mat) return;
        const mKey = String(mat.id || mat.pdfUrl || mat.pdfName || mat.title || '');
        if (mKey && !uniquePdfs.has(mKey)) {
          uniquePdfs.set(mKey, {
            mat,
            date: slot.date || mat.date || '',
            kurulNo: kNo,
            lessonTitle: slot.title || '',
            sortMs,
          });
        }
      });
    });

    const sortedCommittees = Array.from(committeeCounts.entries()).sort((a, b) => a[0] - b[0]);
    const pdfEntries = Array.from(uniquePdfs.values()).sort((a, b) => a.sortMs - b.sortMs);
    const maxCommHours = Math.max(1, ...sortedCommittees.map(([, c]) => c));

    const nextUpcoming = matches.find((m) => {
      const dt = parseDMY(m.slot.date);
      if (!dt || dt < todayObj) return false;
      return !getCancelledLessonInfo(m.slot);
    });
    if (nextBannerEl) {
      if (nextUpcoming) {
        nextBannerEl.textContent = isEn
          ? `Next: ${nextUpcoming.slot.date} (${nextUpcoming.slot.time})`
          : `Sonraki: ${nextUpcoming.slot.date} (${nextUpcoming.slot.time})`;
        nextBannerEl.classList.remove('hidden');
        nextBannerEl.classList.add('cursor-pointer');
        nextBannerEl.title = isEn ? 'Jump to next lesson' : 'Sonraki derse git';
        nextBannerEl.onclick = () => {
          triggerHaptic('selection');
          closeInstructorModal();
          state.selectedDate = nextUpcoming.slot.date;
          switchTab('daily');
        };
      } else {
        nextBannerEl.classList.add('hidden');
        nextBannerEl.onclick = null;
      }
    }

    // Render Profile Summary: Custom Office/Email/Note + 3-stat grid + Committee Distribution + Chronological Uploaded PDFs
    if (summaryEl) {
      summaryEl.innerHTML = '';
      if (instrOverride && (instrOverride.office || instrOverride.email || instrOverride.note)) {
        const infoCard = document.createElement('div');
        infoCard.className = 'ios-pill-control rounded-2xl p-3 space-y-1.5 text-xs mb-2.5';
        const rowsHtml: string[] = [];
        if (instrOverride.office) {
          rowsHtml.push(`<div class="flex items-center gap-2"><span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 shrink-0">${isEn ? 'Office' : 'Ofis'}:</span><span class="font-semibold text-slate-800 dark:text-slate-100">${escapeHtml(instrOverride.office)}</span></div>`);
        }
        if (instrOverride.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(instrOverride.email)) {
          rowsHtml.push(`<div class="flex items-center gap-2"><span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 shrink-0">${isEn ? 'Email' : 'E-posta'}:</span><a href="mailto:${escapeHtml(instrOverride.email)}" class="font-semibold text-blue-600 dark:text-blue-400 hover:underline truncate">${escapeHtml(instrOverride.email)}</a></div>`);
        }
        if (instrOverride.note) {
          rowsHtml.push(`<p class="text-[11.5px] text-slate-600 dark:text-slate-300 leading-snug pt-0.5">${escapeHtml(instrOverride.note)}</p>`);
        }
        infoCard.innerHTML = rowsHtml.join('');
        summaryEl.appendChild(infoCard);
      }
      if (matches.length > 0) {
        // 1) Compact single-row stat summary pill
        const statRow = document.createElement('div');
        statRow.className = 'ios-pill-control rounded-2xl px-3.5 py-2 flex items-center justify-between gap-2 text-xs mb-2';
        statRow.innerHTML = `
          <span class="font-bold text-slate-900 dark:text-white tabular-nums">${matches.length} <span class="font-semibold text-slate-500 dark:text-slate-400">${isEn ? 'hrs' : 'saat'}</span></span>
          <span class="text-slate-300 dark:text-slate-600">·</span>
          <span class="font-bold text-blue-600 dark:text-blue-400 tabular-nums">${sortedCommittees.length} <span class="font-semibold text-slate-500 dark:text-slate-400">${isEn ? 'comm.' : 'kurul'}</span></span>
          <span class="text-slate-300 dark:text-slate-600">·</span>
          <span class="font-bold text-rose-600 dark:text-rose-400 tabular-nums">${pdfEntries.length} <span class="font-semibold text-slate-500 dark:text-slate-400">PDF</span></span>
        `;
        summaryEl.appendChild(statRow);

        // 2) Committee Distribution Breakdown (click a committee row to filter lessons)
        if (sortedCommittees.length > 0) {
          const commSec = document.createElement('div');
          commSec.className = 'inst-comm-section';
          const commHdr = document.createElement('div');
          commHdr.className = 'flex items-center justify-between gap-2 px-1';
          commHdr.innerHTML = `
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Hours by Committee' : 'Kurullara Göre Ders Dağılımı'}</span>
            ${
              activeInstructorCommitteeFilter !== null
                ? `<button type="button" id="btnClearInstCommFilter" class="text-[10.5px] font-bold text-blue-600 dark:text-blue-400">${isEn ? 'All' : 'Tümünü Gör'}</button>`
                : `<span class="text-[10px] font-medium text-slate-400 dark:text-slate-500">${isEn ? 'Tap to filter' : 'Filtrelemek için bas'}</span>`
            }
          `;
          commSec.appendChild(commHdr);

          sortedCommittees.forEach(([kNo, hrs]) => {
            const pct = Math.max(8, Math.round((hrs / maxCommHours) * 100));
            const isSelected = activeInstructorCommitteeFilter === kNo;
            const kLabel = kNo > 0
              ? (isEn ? `Committee ${kNo}` : `Kurul ${kNo}`)
              : (isEn ? 'General' : 'Genel');
            const rowBtn = document.createElement('button');
            rowBtn.type = 'button';
            rowBtn.className = `inst-comm-row ${isSelected ? 'is-active' : ''}`;
            rowBtn.innerHTML = `
              <div class="flex items-center justify-between gap-2 text-[11.5px]">
                <span class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(kLabel)}</span>
                <span class="font-bold tabular-nums text-slate-600 dark:text-slate-300">${hrs} ${isEn ? (hrs === 1 ? 'hr' : 'hrs') : 'saat'}</span>
              </div>
              <div class="inst-comm-bar-track" aria-hidden="true">
                <div class="inst-comm-bar-fill" style="width:${pct}%"></div>
              </div>
            `;
            rowBtn.addEventListener('click', () => {
              triggerHaptic('selection');
              activeInstructorCommitteeFilter = isSelected ? null : kNo;
              renderSlotDetailModalContent(modalMode, cleanVal, false);
            });
            commSec.appendChild(rowBtn);
          });
          summaryEl.appendChild(commSec);
          commSec.querySelector('#btnClearInstCommFilter')?.addEventListener('click', () => {
            triggerHaptic('selection');
            activeInstructorCommitteeFilter = null;
            renderSlotDetailModalContent(modalMode, cleanVal, false);
          });
        }

        // 3) Chronological Uploaded Slides & PDFs for this Instructor / Course
        const pdfSec = document.createElement('div');
        pdfSec.className = 'inst-comm-section';
        const pdfHdr = document.createElement('div');
        pdfHdr.className = 'flex items-center justify-between gap-2 px-1';
        pdfHdr.innerHTML = `
          <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'All Slides & PDFs (Chronological)' : 'Tüm Slaytlar & PDF’ler (Kronolojik)'}</span>
          <span class="text-[10.5px] font-bold tabular-nums text-rose-600 dark:text-rose-400">${pdfEntries.length}</span>
        `;
        pdfSec.appendChild(pdfHdr);

        if (pdfEntries.length === 0) {
          const emptyPdf = document.createElement('div');
          emptyPdf.className = 'rounded-xl ios-pill-control px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400 text-center';
          emptyPdf.textContent = isEn
            ? 'No slides or PDFs uploaded for this instructor yet.'
            : 'Bu hoca için henüz yüklenmiş slayt / PDF bulunmuyor.';
          pdfSec.appendChild(emptyPdf);
        } else {
          pdfEntries.forEach(({ mat, date, kurulNo }) => {
            const pdfLabel = mat.title || mat.pdfName || (isEn ? 'Lesson PDF' : 'Ders PDF');
            const sizeTxt = typeof mat.fileSize === 'number' && mat.fileSize > 0 ? formatPdfBytesLabel(mat.fileSize) : '';
            const cached = isPdfCachedOnDevice(mat.id);
            const metaLine = [
              date,
              kurulNo > 0 ? (isEn ? `Comm ${kurulNo}` : `Kurul ${kurulNo}`) : '',
            ]
              .filter(Boolean)
              .join(' • ');
            const pBtn = document.createElement('button');
            pBtn.type = 'button';
            pBtn.className = 'inst-pdf-chip ios-press';
            pBtn.innerHTML = `
              <div class="flex items-center gap-2 min-w-0 text-left">
                <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>
                <div class="min-w-0">
                  <div class="text-xs font-bold truncate">${escapeHtml(pdfLabel)}</div>
                  ${metaLine ? `<div class="text-[10px] opacity-75 tabular-nums truncate">${escapeHtml(metaLine)}</div>` : ''}
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                ${cached ? `<span title="${escapeHtml(I18N[state.lang].pdfCachedBadge)}" class="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-500/18 text-emerald-600 dark:text-emerald-300 shrink-0"><svg class="w-2.5 h-2.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg></span>` : ''}
                ${sizeTxt ? `<span class="text-[10px] opacity-80 tabular-nums font-semibold">${escapeHtml(sizeTxt)}</span>` : ''}
              </div>
            `;
            pBtn.addEventListener('click', () => {
              triggerHaptic('selection');
              handleLessonMaterialPrimaryAction(mat);
            });
            pdfSec.appendChild(pBtn);
          });
        }
        summaryEl.appendChild(pdfSec);
      }
    }

    // 4) Filter & Quick Search Bar (Search Input + Committee Pills + Time Segments)
    if (filterBarEl) {
      if (matches.length > 0) {
        filterBarEl.classList.remove('hidden');
        filterBarEl.className = 'space-y-2 pt-0.5';

        const commChipsHtml = sortedCommittees.length > 0
          ? `<div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5" role="group" aria-label="${isEn ? 'Committees' : 'Kurullar'}">
              <button type="button" data-inst-k="all" class="ios-press text-xs px-2.5 py-1 rounded-full shrink-0 transition ${activeInstructorCommitteeFilter === null ? 'bg-blue-600 text-white font-bold shadow-xs' : 'bg-slate-500/10 hover:bg-slate-500/15 text-slate-700 dark:text-slate-300 font-semibold'}">
                ${isEn ? 'All Committees' : 'Tüm Kurullar'} (${matches.length})
              </button>
              ${sortedCommittees.map(([kNo, count]) => {
                const isSelected = activeInstructorCommitteeFilter === kNo;
                const kLabel = kNo > 0 ? (isEn ? `Comm ${kNo}` : `Kurul ${kNo}`) : (isEn ? 'General' : 'Genel');
                return `<button type="button" data-inst-k="${kNo}" class="ios-press text-xs px-2.5 py-1 rounded-full shrink-0 transition ${isSelected ? 'bg-blue-600 text-white font-bold shadow-xs' : 'bg-slate-500/10 hover:bg-slate-500/15 text-slate-700 dark:text-slate-300 font-semibold'}">
                  ${kLabel} (${count})
                </button>`;
              }).join('')}
            </div>`
          : '';

        const showQuickSearch = matches.length > 8 || Boolean(activeInstructorSearchQuery.trim());

        filterBarEl.innerHTML = `
          <div class="flex items-center justify-between gap-2 px-1 pt-0.5">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Term Lesson Timeline' : 'Dönem Ders Zaman Çizelgesi'}</span>
            <span class="text-[10px] font-semibold text-slate-400 tabular-nums">${upcomingCount} ${isEn ? 'upcoming' : 'gelecek'} • ${pastCount} ${isEn ? 'past' : 'geçmiş'}</span>
          </div>
          ${showQuickSearch ? `<div class="relative w-full">
            <div class="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400 dark:text-slate-500">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path></svg>
            </div>
            <input id="inputInstQuickSearch" type="search" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" value="${escapeHtml(activeInstructorSearchQuery)}" placeholder="${isEn ? 'Search lessons, dates, or committees...' : 'Ders adı, kurul veya tarih ile ara...'}" class="w-full pl-8 pr-7 py-1.5 text-xs rounded-xl bg-slate-500/10 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500/50" />
            ${activeInstructorSearchQuery ? `<button type="button" id="btnClearInstQuickSearch" class="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs" aria-label="${isEn ? 'Clear' : 'Temizle'}">✕</button>` : ''}
          </div>` : ''}
          <div class="admin-seg-group w-full grid grid-cols-3" role="tablist">
            <button type="button" data-inst-tf="all" class="admin-seg-chip ios-press text-center ${activeInstructorTimeFilter === 'all' ? 'is-active' : ''}">${isEn ? 'All' : 'Tümü'} (${matches.length})</button>
            <button type="button" data-inst-tf="upcoming" class="admin-seg-chip ios-press text-center ${activeInstructorTimeFilter === 'upcoming' ? 'is-active' : ''}">${isEn ? 'Upcoming' : 'Gelecek'} (${upcomingCount})</button>
            <button type="button" data-inst-tf="past" class="admin-seg-chip ios-press text-center ${activeInstructorTimeFilter === 'past' ? 'is-active' : ''}">${isEn ? 'Past' : 'Geçmiş'} (${pastCount})</button>
          </div>
        `;

        const searchInp = filterBarEl.querySelector<HTMLInputElement>('#inputInstQuickSearch');
        if (searchInp) {
          searchInp.addEventListener('input', () => {
            activeInstructorSearchQuery = searchInp.value;
            renderSlotDetailModalContent(modalMode, cleanVal, false, true);
          });
        }
        filterBarEl.querySelector('#btnClearInstQuickSearch')?.addEventListener('click', () => {
          activeInstructorSearchQuery = '';
          renderSlotDetailModalContent(modalMode, cleanVal, false);
        });

        filterBarEl.querySelectorAll<HTMLButtonElement>('[data-inst-k]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const rawK = btn.getAttribute('data-inst-k');
            const kNo = rawK === 'all' ? null : Number(rawK);
            if (kNo !== activeInstructorCommitteeFilter) {
              triggerHaptic('selection');
              activeInstructorCommitteeFilter = kNo;
              renderSlotDetailModalContent(modalMode, cleanVal, false);
            }
          });
        });

        filterBarEl.querySelectorAll<HTMLButtonElement>('[data-inst-tf]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const tf = btn.getAttribute('data-inst-tf') as 'all' | 'upcoming' | 'past';
            if (tf && tf !== activeInstructorTimeFilter) {
              triggerHaptic('selection');
              activeInstructorTimeFilter = tf;
              renderSlotDetailModalContent(modalMode, cleanVal, false);
            }
          });
        });
      } else {
        filterBarEl.classList.add('hidden');
        filterBarEl.innerHTML = '';
      }
    }

    if (!listEl) return;
    listEl.innerHTML = '';

    const qNorm = activeInstructorSearchQuery.trim().toLocaleLowerCase('tr-TR');
    const filteredMatches = matches.filter(({ day, slot }) => {
      if (activeInstructorCommitteeFilter !== null) {
        const kNo = Number(day?.kurulNo) || 0;
        if (kNo !== activeInstructorCommitteeFilter) return false;
      }
      if (activeInstructorTimeFilter !== 'all') {
        const dt = parseDMY(slot.date);
        const isPastSlot = Boolean(dt && dt < todayObj);
        if (activeInstructorTimeFilter === 'past' && !isPastSlot) return false;
        if (activeInstructorTimeFilter === 'upcoming' && isPastSlot) return false;
      }
      if (qNorm) {
        const titleNorm = String(slot.title || '').toLocaleLowerCase('tr-TR');
        const codeNorm = String(slot.code || '').toLocaleLowerCase('tr-TR');
        const dateNorm = String(slot.date || '').toLocaleLowerCase('tr-TR');
        const kStr = day?.kurulNo ? `kurul ${day.kurulNo} komite ${day.kurulNo}` : '';
        if (
          !titleNorm.includes(qNorm) &&
          !codeNorm.includes(qNorm) &&
          !dateNorm.includes(qNorm) &&
          !kStr.includes(qNorm)
        ) {
          return false;
        }
      }
      return true;
    });

    if (filteredMatches.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'text-xs text-slate-500 dark:text-slate-400 text-center py-6';
      empty.textContent = isEn ? 'No lessons in this filter.' : 'Bu filtrede ders bulunamadı.';
      listEl.appendChild(empty);
      if (keepFocus) {
        const inp = document.getElementById('inputInstQuickSearch') as HTMLInputElement | null;
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      }
      return;
    }

    const timelineWrap = document.createElement('div');
    timelineWrap.className = 'relative pl-4 space-y-2 before:content-[""] before:absolute before:left-[5px] before:top-3 before:bottom-3 before:w-[2px] before:rounded-full before:bg-slate-300/60 dark:before:bg-slate-700/70';

    filteredMatches.forEach(({ day, slot }) => {
      const cancelInfo = getCancelledLessonInfo(slot);
      const isCancelled = Boolean(cancelInfo);
      const dt = parseDMY(slot.date);
      const isPastSlot = Boolean(dt && dt < todayObj);
      const isTodaySlot = Boolean(dt && dt.getTime() === todayObj.getTime());
      const slotPdfs = getSlotMaterials(slot);

      const nodeWrap = document.createElement('div');
      nodeWrap.className = 'relative';

      const dotEl = document.createElement('span');
      dotEl.setAttribute('aria-hidden', 'true');
      dotEl.className = `absolute -left-[15px] top-3.5 w-2.5 h-2.5 rounded-full ring-2 ring-white/80 dark:ring-slate-900/90 ${
        isCancelled
          ? 'bg-rose-500'
          : isTodaySlot
            ? 'bg-emerald-500'
            : isPastSlot
              ? 'bg-slate-400/70 dark:bg-slate-600'
              : 'bg-blue-500'
      }`;
      nodeWrap.appendChild(dotEl);

      const cardBox = document.createElement('div');
      cardBox.setAttribute('role', 'button');
      cardBox.setAttribute('tabindex', '0');
      cardBox.className = `ios-press w-full text-left ios-pill-control rounded-2xl px-3 py-2.5 transition hover:bg-slate-500/10 space-y-1 cursor-pointer ${isCancelled ? 'slot-card-cancelled' : ''} ${isPastSlot && !isCancelled ? 'opacity-80' : ''}`;

      const topLine = document.createElement('div');
      topLine.className = 'flex items-center justify-between gap-2 flex-wrap';
      const dateSpan = document.createElement('span');
      dateSpan.className = `text-[11px] font-bold tabular-nums ${
        isTodaySlot
          ? 'text-emerald-600 dark:text-emerald-400'
          : isPastSlot
            ? 'text-slate-500 dark:text-slate-400'
            : 'text-blue-600 dark:text-blue-400'
      }`;
      dateSpan.textContent = `${slot.date} • ${day.dayName}${isTodaySlot ? (isEn ? ' (Today)' : ' (Bugün)') : ''}`;
      const timeSpan = document.createElement('span');
      timeSpan.className = 'text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums';
      timeSpan.textContent = `${slot.time || ''} • ${I18N[state.lang].slotLabel(slot.slotNo)}`;
      topLine.appendChild(dateSpan);
      topLine.appendChild(timeSpan);

      const lessonTitle = document.createElement('div');
      lessonTitle.className = `text-xs sm:text-[13px] font-bold leading-snug ${isCancelled ? 'line-through opacity-70 text-slate-700 dark:text-slate-300' : 'text-slate-900 dark:text-white'}`;
      lessonTitle.textContent = slot.title;

      cardBox.appendChild(topLine);
      cardBox.appendChild(lessonTitle);

      if (isCancelled) {
        const cancelRow = document.createElement('div');
        cancelRow.className = 'flex items-center gap-1.5 flex-wrap pt-0.5';
        const cBadge = document.createElement('span');
        cBadge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25';
        cBadge.textContent = isEn ? 'CANCELLED' : 'İPTAL EDİLDİ';
        cancelRow.appendChild(cBadge);
        if (cancelInfo.reason) {
          const rSpan = document.createElement('span');
          rSpan.className = 'text-[11px] font-medium text-rose-700 dark:text-rose-300 truncate';
          rSpan.textContent = cancelInfo.reason;
          cancelRow.appendChild(rSpan);
        }
        cardBox.appendChild(cancelRow);
      }

      const subParts: string[] = [];
      if (day?.kurulNo) subParts.push(isEn ? `Committee ${day.kurulNo}` : `Kurul ${day.kurulNo}`);
      if (modalMode === 'code') {
        if (slot.instructor) subParts.push(slot.instructor);
      } else {
        if (slot.code) subParts.push(slot.code);
      }
      if (slot.group) subParts.push(slot.group.toUpperCase());
      if (isPastSlot) subParts.push(isEn ? 'Past' : 'Geçti');
      if (subParts.length > 0) {
        const subEl = document.createElement('div');
        subEl.className = 'text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate';
        subEl.textContent = subParts.join(' • ');
        cardBox.appendChild(subEl);
      }

      if (slotPdfs.length > 0) {
        const pdfChipsRow = document.createElement('div');
        pdfChipsRow.className = 'flex items-center flex-wrap gap-1.5 pt-1';
        slotPdfs.forEach((mat) => {
          const chipBtn = document.createElement('button');
          chipBtn.type = 'button';
          chipBtn.className = 'ios-press inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/25 text-rose-600 dark:text-rose-300 text-[10.5px] font-bold max-w-full transition';
          chipBtn.innerHTML = `<svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg><span class="truncate max-w-[180px]">${escapeHtml(mat.title || mat.pdfName || 'PDF')}</span>`;
          chipBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            triggerHaptic('selection');
            handleLessonMaterialPrimaryAction(mat);
          });
          pdfChipsRow.appendChild(chipBtn);
        });
        cardBox.appendChild(pdfChipsRow);
      }

      const jumpToSlotDay = () => {
        closeInstructorModal();
        state.selectedDate = slot.date;
        switchTab('daily');
      };
      cardBox.addEventListener('click', jumpToSlotDay);
      cardBox.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          jumpToSlotDay();
        }
      });

      nodeWrap.appendChild(cardBox);
      timelineWrap.appendChild(nodeWrap);
    });
    listEl.appendChild(timelineWrap);
    if (keepFocus) {
      const inp = document.getElementById('inputInstQuickSearch') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }

  function renderInstructorModalContent(instructorName) {
    renderSlotDetailModalContent('instructor', instructorName);
  }

  function openInstructorModal(instructorName, originEl = null) {
    const cleanName = String(instructorName || '').trim();
    if (!cleanName) return;
    renderSlotDetailModalContent('instructor', cleanName);
    const modal = document.getElementById('instructorModal');
    const card = document.getElementById('instructorModalCard');
    if (originEl && window.__INONU_FX__?.openSharedElement(modal, card, { originEl })) {
      syncModalScrollLock();
      window.__INONU_BACK_NAV__?.sync('open');
      return;
    }
    openAnimatedModal(modal, card);
  }

  function openCourseCodeModal(courseCode, originEl = null) {
    const cleanCode = String(courseCode || '').trim();
    if (!cleanCode) return;
    renderSlotDetailModalContent('code', cleanCode);
    const modal = document.getElementById('instructorModal');
    const card = document.getElementById('instructorModalCard');
    if (originEl && window.__INONU_FX__?.openSharedElement(modal, card, { originEl })) {
      syncModalScrollLock();
      window.__INONU_BACK_NAV__?.sync('open');
      return;
    }
    openAnimatedModal(modal, card);
  }

  // ==================== CLEAN SLOT CARD ====================
  function createSlotCardElement(slot, options = {}) {
    const key = `${slot.date}_${slot.slotNo}`;
    const noteText = state.notes[key] || '';
    const cancelInfo = getCancelledLessonInfo(slot);
    const isCancelled = Boolean(cancelInfo);
    const isLive = !isCancelled && isSlotCurrentlyLive(slot);
    const category = getSlotCategory(slot);
    const accent = getCalmAccent(slot, category);
    const isMbuOrLab = category === 'mbu' || category === 'lab';
    const groupStatus = getSlotGroupStatus(slot, category);
    const matList = getSlotMaterials(slot);
    const hasMaterials = matList.length > 0;
    const isSecondaryCourse = groupStatus !== 'other' && isSecondaryCourseSlot(slot);
    const [startTime = '', endTime = ''] = (slot.time || '').split('-');

    const isMovedAway = Boolean(!isCancelled && slot._overrideMovedAway);
    const isMovedHere = Boolean(!isCancelled && slot._overrideMovedHere);
    const isSameDayOverride = Boolean(!isCancelled && slot._overridden && !isMovedAway && !isMovedHere);
    const timeChanged = Boolean(isSameDayOverride && slot._overrideOrigTime && slot._overrideOrigTime !== slot.time);

    const card = document.createElement('div');
    card.setAttribute('data-slot-key', key);
    card.setAttribute('data-slot-date', slot.date || '');
    card.setAttribute('data-slot-time', slot.time || '');
    card.setAttribute('data-slot-live', isLive && !isMovedAway ? '1' : '0');
    card.setAttribute('data-slot-cancelled', isCancelled ? '1' : '0');
    const cardStateRing = isCancelled
      ? 'slot-card-cancelled'
      : isMovedAway
        ? 'ring-1 ring-amber-500/35 opacity-90'
        : isMovedHere
          ? 'ring-1 ring-amber-500/45'
          : isLive
            ? 'ring-2 ring-emerald-500/45'
            : '';
    card.className = `ios-glass slot-tilt-card rounded-[18px] px-3 py-2 ${cardStateRing} ${groupStatus === 'other' ? 'slot-card-dimmed' : (isSecondaryCourse ? 'slot-card-secondary' : '')}`;

    const row = document.createElement('div');
    row.className = 'slot-card-row flex items-stretch gap-2.5';

    const leftCol = document.createElement('div');
    leftCol.className = 'w-[52px] shrink-0 text-right flex flex-col justify-center';

    if (timeChanged && slot._overrideOrigTime) {
      const oldTimeEl = document.createElement('div');
      oldTimeEl.className = 'text-[9.5px] font-semibold tabular-nums text-slate-400 dark:text-slate-500 line-through leading-tight mb-0.5';
      oldTimeEl.textContent = String(slot._overrideOrigTime).split('-')[0] || slot._overrideOrigTime;
      leftCol.appendChild(oldTimeEl);
    }

    const startEl = document.createElement('div');
    startEl.className = isMovedAway
      ? 'text-[13px] font-bold tabular-nums text-slate-500 dark:text-slate-400 line-through opacity-75 leading-tight'
      : timeChanged || isMovedHere
        ? 'text-[13px] font-bold tabular-nums text-amber-600 dark:text-amber-400 leading-tight'
        : 'text-[13px] font-bold tabular-nums text-slate-900 dark:text-white leading-tight';
    startEl.textContent = startTime;

    const endEl = document.createElement('div');
    endEl.className = isMovedAway
      ? 'text-[11px] font-medium tabular-nums text-slate-400 dark:text-slate-500 line-through opacity-75 leading-tight'
      : timeChanged || isMovedHere
        ? 'text-[11px] font-semibold tabular-nums text-amber-600/85 dark:text-amber-300/85 leading-tight'
        : 'text-[11px] font-medium tabular-nums text-slate-500 dark:text-slate-400 leading-tight';
    endEl.textContent = endTime;

    const slotNoEl = document.createElement('div');
    slotNoEl.className = `text-[10px] font-bold leading-tight mt-0.5 ${isCancelled ? 'text-rose-600 dark:text-rose-400' : (isMovedAway || isMovedHere ? 'text-amber-600 dark:text-amber-400' : (slot._isExtraLesson ? 'text-emerald-600 dark:text-emerald-400' : accent.slotText))}`;
    slotNoEl.textContent = slot._isExtraLesson
      ? (state.lang === 'en' ? 'EXTRA' : 'EK DERS')
      : isMovedHere
        ? (state.lang === 'en' ? 'MOVED' : 'TAŞINDI')
        : I18N[state.lang].slotLabel(slot.slotNo);

    leftCol.appendChild(startEl);
    leftCol.appendChild(endEl);
    leftCol.appendChild(slotNoEl);

    const dividerBar = document.createElement('div');
    dividerBar.className = `w-1 rounded-full shrink-0 ${isCancelled ? 'bg-rose-500/80 dark:bg-rose-400/80' : (isMovedAway || isMovedHere || isSameDayOverride ? 'bg-amber-500/85 dark:bg-amber-400/85' : accent.barBg)} my-0.5`;

    const rightCol = document.createElement('div');
    rightCol.className = 'flex-1 min-w-0 flex flex-col justify-center';

    const titleEl = document.createElement('h3');
    titleEl.className = isCancelled || isMovedAway
      ? 'slot-title-wrap text-[13.5px] sm:text-sm font-bold text-slate-600 dark:text-slate-300 line-through opacity-75 leading-snug'
      : 'slot-title-wrap text-[13.5px] sm:text-sm font-bold text-slate-900 dark:text-white leading-snug';
    titleEl.appendChild(document.createTextNode(slot.title));
    if (isLive && !isCancelled && !isMovedAway) {
      titleEl.appendChild(createLiveSlotDot());
    }
    rightCol.appendChild(titleEl);

    if (isCancelled) {
      const cancelWrap = document.createElement('div');
      cancelWrap.className = 'mt-1 flex items-center flex-wrap gap-1.5';
      const cancelBadge = document.createElement('span');
      cancelBadge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
      const cancelLabelText = state.lang === 'en' ? 'CANCELLED' : 'İPTAL EDİLDİ';
      cancelBadge.innerHTML = `<svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span>${cancelLabelText}</span>`;
      cancelWrap.appendChild(cancelBadge);
      if (cancelInfo && cancelInfo.reason) {
        const reasonSpan = document.createElement('span');
        reasonSpan.className = 'text-[11px] font-semibold text-rose-700 dark:text-rose-300 leading-snug';
        reasonSpan.textContent = cancelInfo.reason;
        cancelWrap.appendChild(reasonSpan);
      }
      rightCol.appendChild(cancelWrap);
    }

    if (isMovedAway) {
      const movedWrap = document.createElement('div');
      movedWrap.className = 'mt-1 flex items-center flex-wrap gap-1.5';
      const movedBadge = document.createElement('span');
      movedBadge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
      movedBadge.textContent = state.lang === 'en' ? 'MOVED TO ANOTHER DAY' : 'BAŞKA GÜNE ALINDI';
      movedWrap.appendChild(movedBadge);

      const targetSummary = [
        slot._overrideNewDate ? (state.lang === 'en' ? `New: ${slot._overrideNewDate}` : `Yeni: ${slot._overrideNewDate}`) : '',
        slot._overrideNewTime || '',
        slot._overrideNewLocation || '',
      ].filter(Boolean).join(' · ');

      if (targetSummary && slot._overrideNewDate) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'ios-press inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 text-[10.5px] font-bold tabular-nums transition';
        jumpBtn.textContent = `${targetSummary} →`;
        jumpBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          triggerHaptic('selection');
          state.selectedDate = slot._overrideNewDate;
          renderDailyView();
        });
        movedWrap.appendChild(jumpBtn);
      }
      if (slot._overrideNote) {
        const noteSpan = document.createElement('span');
        noteSpan.className = 'text-[11px] font-medium text-amber-700/90 dark:text-amber-300/90 leading-snug';
        noteSpan.textContent = slot._overrideNote;
        movedWrap.appendChild(noteSpan);
      }
      rightCol.appendChild(movedWrap);
    } else if (isMovedHere) {
      const movedInWrap = document.createElement('div');
      movedInWrap.className = 'mt-1 flex items-center flex-wrap gap-1.5';
      const movedInBadge = document.createElement('span');
      movedInBadge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-amber-500/18 text-amber-800 dark:text-amber-200 border-amber-500/35';
      movedInBadge.textContent = state.lang === 'en' ? 'RESCHEDULED LESSON' : 'DEĞİŞTİRİLMİŞ DERS';
      movedInWrap.appendChild(movedInBadge);

      const origSummary = [
        slot._overrideOrigDate ? (state.lang === 'en' ? `From: ${slot._overrideOrigDate}` : `Eski: ${slot._overrideOrigDate}`) : '',
        slot._overrideOrigTime || '',
      ].filter(Boolean).join(' · ');
      if (origSummary) {
        const origSpan = document.createElement('span');
        origSpan.className = 'text-[10.5px] font-semibold tabular-nums text-slate-500 dark:text-slate-400 line-through';
        origSpan.textContent = origSummary;
        movedInWrap.appendChild(origSpan);
      }
      const newDetail = [
        slot.location ? `${state.lang === 'en' ? 'New Room' : 'Yeni Yer'}: ${slot.location}` : '',
        slot._overrideNote || '',
      ].filter(Boolean).join(' · ');
      if (newDetail) {
        const detSpan = document.createElement('span');
        detSpan.className = 'text-[11px] font-bold text-amber-700 dark:text-amber-300 leading-snug';
        detSpan.textContent = newDetail;
        movedInWrap.appendChild(detSpan);
      }
      rightCol.appendChild(movedInWrap);
    } else if (isSameDayOverride) {
      const ovWrap = document.createElement('div');
      ovWrap.className = 'mt-1 flex items-center flex-wrap gap-1.5';
      const ovBadge = document.createElement('span');
      ovBadge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
      const ovLbl =
        timeChanged && slot._overrideLocationChanged
          ? (state.lang === 'en' ? 'TIME & ROOM CHANGED' : 'SAAT & YER DEĞİŞTİ')
          : timeChanged
            ? (state.lang === 'en' ? 'TIME CHANGED' : 'SAAT DEĞİŞTİ')
            : slot._overrideLocationChanged
              ? (state.lang === 'en' ? 'ROOM CHANGED' : 'YER DEĞİŞTİ')
              : (state.lang === 'en' ? 'UPDATED' : 'DEĞİŞTİRİLDİ');
      ovBadge.textContent = ovLbl;
      ovWrap.appendChild(ovBadge);

      if (timeChanged && slot._overrideOrigTime) {
        const oldT = document.createElement('span');
        oldT.className = 'text-[10.5px] font-medium tabular-nums text-slate-400 dark:text-slate-500 line-through';
        oldT.textContent = slot._overrideOrigTime;
        ovWrap.appendChild(oldT);
      }
      const newParts = [
        timeChanged ? `${state.lang === 'en' ? 'New' : 'Yeni'}: ${slot.time}` : '',
        slot._overrideLocationChanged && slot.location
          ? `${state.lang === 'en' ? 'New Room' : 'Yeni Yer'}: ${slot.location}`
          : (!slot._overrideLocationChanged && slot.location ? slot.location : ''),
        slot._overrideNote || '',
      ].filter(Boolean);
      if (newParts.length > 0) {
        const detSpan = document.createElement('span');
        detSpan.className = 'text-[11px] font-bold text-amber-700 dark:text-amber-300 leading-snug tabular-nums';
        detSpan.textContent = newParts.join(' · ');
        ovWrap.appendChild(detSpan);
      }
      rightCol.appendChild(ovWrap);
    }

    if (slot._isExtraLesson) {
      const exWrap = document.createElement('div');
      exWrap.className = 'mt-1 flex items-center flex-wrap gap-1.5';
      const exBadge = document.createElement('span');
      exBadge.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
      exBadge.textContent = state.lang === 'en' ? 'EXTRA LESSON' : 'EK DERS';
      exWrap.appendChild(exBadge);
      const exDetail = [slot.location, slot._extraNote].filter(Boolean).join(' · ');
      if (exDetail) {
        const detSpan = document.createElement('span');
        detSpan.className = 'text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 leading-snug';
        detSpan.textContent = exDetail;
        exWrap.appendChild(detSpan);
      }
      rightCol.appendChild(exWrap);
    }

    if (isMbuOrLab && slot.group) {
      const groupWrap = document.createElement('div');
      groupWrap.className = 'mt-1 flex items-center flex-wrap gap-1';
      const groupSpan = document.createElement('span');
      groupSpan.className = `inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${accent.groupBadge}`;
      groupSpan.innerHTML = `<svg class="w-3 h-3 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path d="M9 6a3 3 0 11-6 0 3 3 0 016 0zM17 6a3 3 0 11-6 0 3 3 0 016 0zM12.93 17c.046-.327.07-.66.07-1a6.97 6.97 0 00-1.5-4.33A5 5 0 0119 16v1h-6.07zM6 11a5 5 0 015 5v1H1v-1a5 5 0 015-5z"/></svg><span>${escapeHtml(slot.group.toUpperCase())}</span>`;
      groupWrap.appendChild(groupSpan);
      rightCol.appendChild(groupWrap);
    }

    // Lesson PDF button is rendered compactly beside the Note button in actionsCol below.

    const hasCode = Boolean(slot.code);
    const hasInstructor = Boolean(slot.instructor && String(slot.instructor).trim());

    if (hasCode || hasInstructor) {
      const metaRow = document.createElement('div');
      metaRow.className = 'slot-meta-row flex items-center gap-1.5 mt-0.5 min-w-0';
      const metaText = document.createElement('p');
      metaText.className = 'text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate min-w-0';
      if (hasCode) {
        const codeBtn = document.createElement('button');
        codeBtn.type = 'button';
        codeBtn.className = 'instructor-inline-btn font-semibold';
        codeBtn.textContent = slot.code;
        codeBtn.setAttribute('title', state.lang === 'en' ? `View all ${slot.code} lessons` : `${slot.code} derslerini gör`);
        codeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openCourseCodeModal(slot.code, codeBtn);
        });
        metaText.appendChild(codeBtn);
      }
      if (hasCode && hasInstructor) {
        metaText.appendChild(document.createTextNode(' • '));
      }
      if (hasInstructor) {
        const segments = splitInstructorNameSegments(slot.instructor);
        segments.forEach((seg) => {
          if (seg.clickable) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'instructor-inline-btn';
            btn.textContent = seg.text;
            btn.setAttribute('title', state.lang === 'en' ? `View all lessons by ${seg.text}` : `${seg.text} derslerini gör`);
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              openInstructorModal(seg.text, btn);
            });
            metaText.appendChild(btn);
          } else {
            metaText.appendChild(document.createTextNode(seg.text));
          }
        });
      }
      metaRow.appendChild(metaText);
      rightCol.appendChild(metaRow);
    }

    if (noteText && !options.hideNotePreview) {
      const notePreview = document.createElement('p');
      notePreview.className = 'slot-title-wrap mt-1 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-lg px-2 py-0.5';
      notePreview.textContent = noteText;
      rightCol.appendChild(notePreview);
    }

    if (options.showDayFooter) {
      const footerBtn = document.createElement('button');
      footerBtn.type = 'button';
      footerBtn.className = 'touch-target-44 mt-1 self-start text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline';
      footerBtn.textContent = `${formatDateLong(slot.date)} • ${t('openBtn')}`;
      footerBtn.addEventListener('click', () => {
        state.selectedDate = slot.date;
        switchTab('daily');
      });
      rightCol.appendChild(footerBtn);
    }

    const actionsCol = document.createElement('div');
    actionsCol.className = 'slot-actions-col self-center shrink-0';

    if (matList.length > 0) {
      const firstMat = matList[0];
      const hasMultiplePdfs = matList.length > 1;
      const anyCachedPdf = matList.some((m) => isPdfCachedOnDevice(m.id));
      const pdfTitleText = hasMultiplePdfs
        ? (state.lang === 'en' ? `${matList.length} PDFs` : `${matList.length} PDF`)
        : (firstMat.title || firstMat.pdfName || 'PDF');
      const sizeHint = !hasMultiplePdfs && typeof firstMat.fileSize === 'number' && firstMat.fileSize > 0
        ? ` (${formatPdfBytesLabel(firstMat.fileSize)})`
        : '';
      const cachedHint = anyCachedPdf ? ` • ${I18N[state.lang].pdfCachedBadge}` : '';

      const pdfBtn = document.createElement('button');
      pdfBtn.type = 'button';
      pdfBtn.className = 'slot-pdf-action-btn ios-press touch-target-44 relative h-8 px-2 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/20 text-rose-600 dark:text-rose-300 flex items-center justify-center gap-1 transition shrink-0';
      pdfBtn.setAttribute('title', `${pdfTitleText}${sizeHint}${cachedHint}`);
      pdfBtn.setAttribute('aria-label', `${pdfTitleText}${cachedHint}`);
      pdfBtn.innerHTML = `
        <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>
        <span class="text-[10.5px] font-bold tracking-tight leading-none">PDF${hasMultiplePdfs ? `<span class="ml-0.5 opacity-80 tabular-nums">${matList.length}</span>` : ''}</span>
        ${anyCachedPdf ? '<span class="slot-pdf-cached-dot" aria-hidden="true"><svg class="w-2.5 h-2.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg></span>' : ''}
      `;
      pdfBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (hasMultiplePdfs) {
          openLessonPdfsModal(slot, matList, pdfBtn);
        } else {
          handleLessonMaterialPrimaryAction(firstMat);
        }
      });
      if (recentSavedPdfSlotKey && recentSavedPdfSlotKey === `${slot.date}|${slot.slotNo}`) {
        pdfBtn.classList.add('micro-badge-pop');
        recentSavedPdfSlotKey = '';
      }
      actionsCol.appendChild(pdfBtn);
    }

    const noteBtn = document.createElement('button');
    noteBtn.type = 'button';
    noteBtn.setAttribute('aria-label', t('noteModalTitle'));
    noteBtn.className = `slot-note-btn touch-target-44 shrink-0 w-8 h-8 rounded-xl flex items-center justify-center transition ${noteText ? 'text-amber-500 dark:text-amber-400 bg-amber-500/12' : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-500/10'}`;
    noteBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>';
    if (recentSavedNoteSlotKey && recentSavedNoteSlotKey === slotKey) {
      noteBtn.classList.add('micro-badge-pop');
      recentSavedNoteSlotKey = '';
    }
    noteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openNoteModal(slot, noteBtn);
    });
    actionsCol.appendChild(noteBtn);

    row.appendChild(leftCol);
    row.appendChild(dividerBar);
    row.appendChild(rightCol);

    row.appendChild(actionsCol);

    bindAdminLongPress(card, () => {
      if (window.__INONU_IOS__?.openStudentSlotMenu) {
        window.__INONU_IOS__.openStudentSlotMenu(slot, card);
      } else {
        const activeAdminSession = getActiveAuthSession();
        if (activeAdminSession && (activeAdminSession.isAdmin || activeAdminSession.isProgramAdmin)) {
          openAdminSlotQuickModal(slot);
        }
      }
    });

    card.appendChild(row);

    return card;
  }

  function bindAdminLongPress(card, onTrigger) {
    if (!card || typeof onTrigger !== 'function') return;
    card.classList.add('admin-lp-target');
    let lpTimer = null;
    let armTickTimer = null;
    let lpStartX = 0;
    let lpStartY = 0;
    let suppressClickUntil = 0;

    const clearTextSelection = () => {
      try {
        const sel = window.getSelection && window.getSelection();
        if (sel && typeof sel.removeAllRanges === 'function') sel.removeAllRanges();
      } catch {}
    };

    const cancelArming = () => {
      if (lpTimer) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
      if (armTickTimer) {
        clearTimeout(armTickTimer);
        armTickTimer = null;
      }
      card.classList.remove('slot-card-arming');
    };

    const startArming = (clientX, clientY, targetEl) => {
      if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('button, a, input, textarea')) return;
      cancelArming();
      clearTextSelection();
      lpStartX = clientX;
      lpStartY = clientY;
      card.classList.add('slot-card-arming');
      armTickTimer = setTimeout(() => {
        armTickTimer = null;
        triggerHaptic('tick');
      }, 145);
      lpTimer = setTimeout(() => {
        lpTimer = null;
        if (armTickTimer) {
          clearTimeout(armTickTimer);
          armTickTimer = null;
        }
        card.classList.remove('slot-card-arming');
        clearTextSelection();
        suppressClickUntil = Date.now() + 450;
        triggerHaptic('selection');
        onTrigger();
      }, 420);
    };

    card.addEventListener('dragstart', (e) => e.preventDefault());
    card.addEventListener('touchstart', (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      startArming(e.touches[0].clientX, e.touches[0].clientY, e.target);
    }, { passive: true });
    card.addEventListener('touchmove', (e) => {
      if (!lpTimer || !e.touches || e.touches.length !== 1) return;
      if (Math.abs(e.touches[0].clientX - lpStartX) > 10 || Math.abs(e.touches[0].clientY - lpStartY) > 10) {
        cancelArming();
      }
    }, { passive: true });
    card.addEventListener('touchend', cancelArming, { passive: true });
    card.addEventListener('touchcancel', cancelArming, { passive: true });

    card.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      startArming(e.clientX, e.clientY, e.target);
    });
    card.addEventListener('mousemove', (e) => {
      if (!lpTimer) return;
      if (Math.abs(e.clientX - lpStartX) > 10 || Math.abs(e.clientY - lpStartY) > 10) {
        cancelArming();
      }
    });
    card.addEventListener('mouseup', cancelArming);
    card.addEventListener('mouseleave', cancelArming);
    card.addEventListener('contextmenu', (e) => {
      const tgt = e.target;
      if (tgt && typeof tgt.closest === 'function' && tgt.closest('button, a, input, textarea')) return;
      e.preventDefault();
      cancelArming();
      clearTextSelection();
      triggerHaptic('selection');
      onTrigger();
    });
    card.addEventListener('click', (e) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  // ==================== WEEK CAROUSEL (5-DAY SLIDES, LOCKED PERFECTLY) ====================
  function getUniqueWeeks() {
    const weeks = [];
    const seen = new Set();
    for (const day of getScheduleDays()) {
      const key = `${day.kurulNo}-${day.haftaNo}`;
      if (!seen.has(key)) {
        seen.add(key);
        weeks.push({
          key,
          kurulNo: day.kurulNo,
          haftaNo: day.haftaNo,
          days: getScheduleDays().filter((d) => `${d.kurulNo}-${d.haftaNo}` === key)
        });
      }
    }
    return weeks;
  }

  function renderWeekCarousel(currentDayObj) {
    const carousel = document.getElementById('weekCarousel');
    const weeks = getUniqueWeeks();
    const loc = I18N[state.lang];
    const activeWeekKey = `${currentDayObj.kurulNo}-${currentDayObj.haftaNo}`;

    document.getElementById('carouselWeekIndicator').textContent = `${loc.committeeShort(currentDayObj.kurulNo)} • ${loc.weekLabel(currentDayObj.haftaNo)}`;

    const needsBuild = carousel.children.length === 0 || carousel.getAttribute('data-lang') !== state.lang;
    if (needsBuild) {
      carousel.innerHTML = '';
      carousel.setAttribute('data-lang', state.lang);
      for (const week of weeks) {
        const slide = document.createElement('div');
        slide.className = 'week-slide w-full shrink-0 snap-center grid grid-cols-5 gap-1.5 px-1.5 py-1 box-border';
        slide.setAttribute('data-week-key', week.key);

        for (const d of week.days) {
          const dt = parseDMY(d.date);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('data-date', d.date);
          btn.className = 'week-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none';

          const dayShort = document.createElement('span');
          dayShort.className = 'text-[10px] font-semibold uppercase tracking-wide opacity-75 leading-tight';
          dayShort.textContent = loc.daysShort[dt.getDay()];

          const dayNum = document.createElement('span');
          dayNum.className = 'text-sm font-bold leading-tight mt-0.5 tabular-nums';
          dayNum.textContent = dt.getDate();

          const monthShort = document.createElement('span');
          monthShort.className = 'text-[9px] font-medium opacity-75 leading-tight';
          monthShort.textContent = loc.monthsShort[dt.getMonth()];

          btn.appendChild(dayShort);
          btn.appendChild(dayNum);
          btn.appendChild(monthShort);

          btn.addEventListener('click', () => {
            state.selectedDate = d.date;
            renderDailyView();
          });

          slide.appendChild(btn);
        }
        carousel.appendChild(slide);
      }
    }

    const todayStr = formatDMY(getTodayDateObj());
    carousel.querySelectorAll('.week-day-btn').forEach((btn) => {
      const dStr = btn.getAttribute('data-date');
      const isSelected = dStr === state.selectedDate;
      const isToday = dStr === todayStr;

      if (isSelected) {
        btn.className = 'week-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none bg-blue-600 text-white shadow-sm';
      } else if (isToday) {
        btn.className = 'week-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/35';
      } else {
        btn.className = 'week-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none ios-pill-control text-slate-700 dark:text-slate-200 hover:bg-slate-500/15';
      }
    });

    const targetSlideIndex = weeks.findIndex((w) => w.key === activeWeekKey);
    if (targetSlideIndex >= 0 && carousel.clientWidth > 0) {
      const expectedLeft = targetSlideIndex * carousel.clientWidth;
      if (needsBuild || forceInstantCarouselSync) {
        carousel.scrollLeft = expectedLeft;
      } else if (Math.abs(carousel.scrollLeft - expectedLeft) > 8) {
        carousel.scrollTo({ left: expectedLeft, behavior: 'smooth' });
      }
    }
  }

  function setupCarouselScrollIndicator() {
    const carousel = document.getElementById('weekCarousel');
    let scrollTimer = null;
    carousel.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const width = carousel.clientWidth;
        if (!width) return;
        const idx = Math.round(carousel.scrollLeft / width);
        const weeks = getUniqueWeeks();
        const loc = I18N[state.lang];
        if (weeks[idx]) {
          document.getElementById('carouselWeekIndicator').textContent = `${loc.committeeShort(weeks[idx].kurulNo)} • ${loc.weekLabel(weeks[idx].haftaNo)}`;
        }
      }, 80);
    }, { passive: true });
  }

  // ==================== DAILY VIEW & QUICK SCHEDULE CALENDAR ====================
  let lastDailyRenderedDate = '';
  let lastDailyRenderSig = '';
  let lastWeeklyRenderSig = '';
  let lastWeeklyPillsSig = '';

  function invalidateScheduleRenderCache() {
    lastDailyRenderSig = '';
    lastWeeklyRenderSig = '';
  }

  function buildDaySlotsRenderSignature(dayObj) {
    const slotSig = dayObj.slots.map((s) => {
      const k = `${s.date}_${s.slotNo}`;
      const note = state.notes[k] || '';
      const mats = getSlotMaterials(s);
      const matSig = mats.map((m) => `${m.id || ''}:${m.title || ''}:${m.fileSize || 0}:${isPdfCachedOnDevice(m.id) ? 1 : 0}`).join(',');
      const cInfo = getCancelledLessonInfo(s);
      const cancelSig = cInfo ? `1:${cInfo.reason || ''}` : '0';
      return `${s.slotNo}|${note}|${matSig}|${cancelSig}`;
    }).join(';');
    const extrasSig = (window as any).__INONU_LIVE_EXTRAS__?.getScheduleExtrasSignature
      ? (window as any).__INONU_LIVE_EXTRAS__.getScheduleExtrasSignature(dayObj.date, state.lang === 'en' ? 'en' : 'tr')
      : '';
    return `${dayObj.date}::${state.lang}::${state.myMbuGroup}::${state.myLabGroup}::${state.otherGroupMode}::${extrasSig}::${slotSig}`;
  }

  function renderDailyView() {
    const days = getScheduleDays();
    const loc = I18N[state.lang];
    const idx = days.findIndex((d) => d.date === state.selectedDate);
    const dayObj = idx >= 0 ? days[idx] : days[0];
    if (!dayObj) return;
    const prevDate = lastDailyRenderedDate;
    let dailyDir = 0;
    if (prevDate && prevDate !== dayObj.date && !suppressEntryStagger && !isTabSwitchRender) {
      dailyDir = parseDMY(dayObj.date) > parseDMY(prevDate) ? 1 : -1;
    }
    lastDailyRenderedDate = dayObj.date;
    state.selectedDate = dayObj.date;
    persistNavViewState();

    const hdrTitle = document.getElementById('selectedDayHeaderTitle');
    const hdrWeekday = document.getElementById('selectedDayHeaderWeekday');
    hdrTitle.textContent = formatDateDayMonthYear(dayObj.date);
    hdrWeekday.textContent = formatDateWeekday(dayObj.date);
    fxRollText(
      document.getElementById('selectedDaySubInfo'),
      `${loc.committeeShort(dayObj.kurulNo)} • ${loc.weekLabel(dayObj.haftaNo)} • ${loc.slotCount(dayObj.slots.length)}`
    );

    const dailyDateBtnLabel = document.getElementById('dailyDateBtnLabel');
    if (dailyDateBtnLabel) {
      const dt = parseDMY(dayObj.date);
      dailyDateBtnLabel.textContent = `${dt.getDate()} ${loc.monthsShort[dt.getMonth()]} ${dt.getFullYear()}`;
    }

    const tomTarget = getTomorrowTargetDate();
    const todayTarget = getBestDefaultDate();
    const isToday = state.selectedDate === todayTarget;
    const isTomorrow = state.selectedDate === tomTarget;

    const relBadge = document.getElementById('selectedDayRelativeBadge');
    if (relBadge) {
      relBadge.textContent = formatRelativeDay(dayObj.date);
      relBadge.classList.toggle('hidden', isToday || isTomorrow);
    }

    if (dailyDir !== 0) {
      const hCls = dailyDir > 0 ? 'food-header-next' : 'food-header-prev';
      [hdrTitle, hdrWeekday, relBadge].forEach((el) => {
        if (!el || el.classList.contains('hidden')) return;
        el.classList.remove('food-header-next', 'food-header-prev');
        void el.offsetWidth;
        el.classList.add(hCls);
      });
    }

    const btnToday = document.getElementById('btnBannerToday');
    const btnTom = document.getElementById('btnBannerTomorrow');

    const activePill = 'px-2 min-[360px]:px-2.5 sm:px-3.5 py-1 rounded-full text-xs font-semibold text-slate-900 dark:text-white transition-colors whitespace-nowrap';
    const inactivePill = 'px-2 min-[360px]:px-2.5 sm:px-3.5 py-1 rounded-full text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap';
    btnToday.className = isToday ? activePill : inactivePill;
    btnTom.className = isTomorrow ? activePill : inactivePill;
    updateSegmentedIndicator(
      document.getElementById('dailyBannerSegmentedBar'),
      document.getElementById('dailyBannerSegmentedIndicator'),
      isToday ? btnToday : (isTomorrow ? btnTom : null),
      !suppressEntryStagger && !isTabSwitchRender
    );

    renderWeekCarousel(dayObj);

    const container = document.getElementById('dailySlotsContainer');
    const nextDailySig = buildDaySlotsRenderSignature(dayObj);
    if (container.children.length > 0 && lastDailyRenderSig === nextDailySig) {
      syncLiveSlotHighlightsInPlace();
      updateGroupFilterButtonUI();
      return;
    }
    lastDailyRenderSig = nextDailySig;

    container.classList.remove('daily-slots-next', 'daily-slots-prev');
    container.innerHTML = '';

    const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
    const activeProg = state.lang === 'en' ? 'en' : 'tr';
    const rawWithOverrides = dayObj.slots.map((s) => {
      const ov = liveExtras?.getLessonOverrideForSlot ? liveExtras.getLessonOverrideForSlot(dayObj.date, s.slotNo, activeProg) : null;
      if (!ov) return s;
      const isMovedAway = Boolean(ov.newDate && ov.newDate !== dayObj.date);
      if (isMovedAway) {
        return {
          ...s,
          _overridden: true,
          _overrideId: ov.id,
          _overrideOrigDate: dayObj.date,
          _overrideOrigSlotNo: s.slotNo,
          _overrideMovedAway: true,
          _overrideNewDate: ov.newDate,
          _overrideNewTime: ov.newTime || s.time,
          _overrideNewLocation: ov.newLocation || s.location || '',
          _overrideNote: ov.note || '',
        };
      }
      return {
        ...s,
        time: ov.newTime || s.time,
        location: ov.newLocation || s.location || '',
        instructor: ov.newInstructor || s.instructor,
        _overridden: true,
        _overrideId: ov.id,
        _overrideOrigDate: dayObj.date,
        _overrideOrigSlotNo: s.slotNo,
        _overrideOrigTime: s.time || '',
        _overrideOrigLocation: s.location || '',
        _overrideLocationChanged: Boolean(ov.newLocation),
        _overrideNote: ov.note || '',
      };
    });

    const movedInRaw = liveExtras?.getMovedOverridesForTargetDate
      ? liveExtras.getMovedOverridesForTargetDate(dayObj.date, activeProg)
      : [];
    const mappedMovedIn = movedInRaw.map((ov: any, mIdx: number) => {
      const origDay = days.find((d) => d.date === ov.date);
      const origSlot = origDay?.slots?.find((s) => Number(s.slotNo) === Number(ov.slotNo));
      return {
        ...(origSlot || {}),
        date: dayObj.date,
        slotNo: origSlot ? origSlot.slotNo : (80 + mIdx),
        time: ov.newTime || origSlot?.time || '',
        title: origSlot?.title || (state.lang === 'en' ? `Moved Lesson #${ov.slotNo}` : `Taşınan Ders #${ov.slotNo}`),
        instructor: ov.newInstructor || origSlot?.instructor || '',
        location: ov.newLocation || origSlot?.location || '',
        code: origSlot?.code || '',
        group: origSlot?.group || '',
        _overridden: true,
        _overrideId: ov.id,
        _overrideMovedHere: true,
        _overrideOrigDate: ov.date,
        _overrideOrigSlotNo: ov.slotNo,
        _overrideOrigTime: origSlot?.time || '',
        _overrideLocationChanged: Boolean(ov.newLocation),
        _overrideNote: ov.note || '',
      };
    });

    const extraForDay = liveExtras?.getExtraLessonsForDate ? liveExtras.getExtraLessonsForDate(dayObj.date, activeProg) : [];
    const mappedExtras = extraForDay.map((ex, eIdx) => ({
      date: dayObj.date,
      slotNo: 90 + eIdx,
      time: ex.time || '',
      title: ex.title || '',
      instructor: ex.instructor || '',
      location: ex.location || '',
      code: '',
      group: '',
      _isExtraLesson: true,
      _extraNote: ex.note || '',
    }));

    const parseSlotStartMinutes = (timeStr, fallbackSlotNo) => {
      const m = String(timeStr || '').match(/(\d{1,2})[.:](\d{2})/);
      if (m) {
        const hh = Number(m[1]);
        const mm = Number(m[2]);
        if (Number.isFinite(hh) && Number.isFinite(mm) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
          return hh * 60 + mm;
        }
      }
      const sn = Number(fallbackSlotNo) || 0;
      if (sn >= 1 && sn <= 4) return 8 * 60 + 30 + (sn - 1) * 55;
      if (sn >= 5 && sn <= 12) return 13 * 60 + 10 + (sn - 5) * 55;
      return 24 * 60 + sn;
    };

    const { visibleSlots, hiddenCount } = filterSlotsForGroupPreference(rawWithOverrides);
    const { visibleSlots: visibleMovedIn } = filterSlotsForGroupPreference(mappedMovedIn);
    const combinedSlots = [...visibleSlots, ...visibleMovedIn, ...mappedExtras]
      .map((slot, origIdx) => ({
        slot,
        origIdx,
        startMin: parseSlotStartMinutes(slot.time, slot.slotNo),
      }))
      .sort((a, b) => {
        if (a.startMin !== b.startMin) return a.startMin - b.startMin;
        return a.origIdx - b.origIdx;
      })
      .map((entry) => entry.slot);

    const LUNCH_SPLIT_MIN = 12 * 60 + 30;
    const hasMorning = combinedSlots.some((s) => parseSlotStartMinutes(s.time, s.slotNo) < LUNCH_SPLIT_MIN);
    let lunchInserted = false;

    const baseDelay = isTabSwitchRender ? 45 : 0;
    const dailySlideCls = dailyDir > 0 ? 'day-card-slide-next' : (dailyDir < 0 ? 'day-card-slide-prev' : '');
    const frag = document.createDocumentFragment();
    combinedSlots.forEach((slot, idx) => {
      const slotStartMin = parseSlotStartMinutes(slot.time, slot.slotNo);
      if (!lunchInserted && hasMorning && slotStartMin >= LUNCH_SPLIT_MIN) {
        lunchInserted = true;
        const prevSlot = dayObj.slots.find((s) => s.slotNo === 4);
        const slot5 = dayObj.slots.find((s) => s.slotNo === 5) || slot;
        const lunchStart = prevSlot && prevSlot.time ? prevSlot.time.split('-')[1] : '12.00';
        const lunchEnd = slot5 && slot5.time ? slot5.time.split('-')[0] : '13.10';
        const lunch = document.createElement('div');
        const lunchAnimCls = suppressEntryStagger ? '' : (dailySlideCls ? `${dailySlideCls} ` : 'ios-stagger-item ');
        lunch.className = `${lunchAnimCls}flex items-center gap-3 py-1 px-2`;
        if (!suppressEntryStagger) {
          if (dailySlideCls) {
            lunch.style.setProperty('--slide-delay', `${Math.min(idx, 9) * 24}ms`);
          } else {
            lunch.style.setProperty('--stagger-delay', `${baseDelay + Math.min(idx, 9) * 28}ms`);
          }
        }
        lunch.innerHTML = `<div class="h-px flex-1 bg-slate-300/60 dark:bg-slate-800"></div><span class="text-[11px] font-medium text-slate-400 dark:text-slate-500 tabular-nums">${loc.lunchBreak} (${escapeHtml(lunchStart)} - ${escapeHtml(lunchEnd)})</span><div class="h-px flex-1 bg-slate-300/60 dark:bg-slate-800"></div>`;
        frag.appendChild(lunch);
      }
      const cardEl = createSlotCardElement(slot);
      if (!suppressEntryStagger) {
        const orderIdx = Math.min(idx + (lunchInserted ? 1 : 0), 10);
        if (dailySlideCls) {
          cardEl.classList.add(dailySlideCls);
          cardEl.style.setProperty('--slide-delay', `${orderIdx * 24}ms`);
        } else {
          cardEl.classList.add('ios-stagger-item');
          cardEl.style.setProperty('--stagger-delay', `${baseDelay + orderIdx * 28}ms`);
        }
      }
      frag.appendChild(cardEl);
    });

    if (hiddenCount > 0) {
      const hiddenNote = document.createElement('div');
      hiddenNote.className = 'flex items-center justify-center pt-1';
      const hiddenBtn = document.createElement('button');
      hiddenBtn.type = 'button';
      hiddenBtn.className = 'ios-press min-h-[44px] px-3.5 py-2 rounded-full ios-pill-control text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition';
      hiddenBtn.textContent = `${loc.hiddenGroupsBanner(hiddenCount)} • ${loc.hiddenGroupsShowBtn}`;
      hiddenBtn.addEventListener('click', openGroupModal);
      hiddenNote.appendChild(hiddenBtn);
      frag.appendChild(hiddenNote);
    }
    container.appendChild(frag);
    updateGroupFilterButtonUI();
  }

  const DAILY_CAL_RADIUS = 5;
  let dailyPickerYear = 2026;
  let dailyPickerMonth = 8;
  let dailyCalAnchorMonthNum = 2026 * 12 + 8;
  let dailyCalNavTargetMonthNum = null;
  let dailyCalSuppressClick = false;
  let dailyCalFocusedDmy: string | null = null;
  let dailyCalActiveKurulNo: number | null = null;

  function syncDailyCalKurulPills() {
    [1, 2, 3, 4, 5].forEach((kNo) => {
      const btn = document.getElementById(`btnDailyCalJumpK${kNo}`);
      if (!btn) return;
      const isActive = dailyCalActiveKurulNo === kNo;
      btn.className = isActive
        ? 'ios-press px-2.5 py-1 rounded-full bg-blue-500/20 text-blue-600 dark:text-blue-400 ring-1 ring-blue-500/45 text-[11px] font-bold transition'
        : 'ios-press px-2.5 py-1 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 text-[11px] font-semibold transition';
    });
  }

  function getDailyCalDayClassName(isSelected: boolean, isFocused: boolean, isToday: boolean, isClassDay: boolean) {
    let cls = 'food-cal-day ';
    if (isSelected) {
      cls += isFocused
        ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-300 dark:ring-blue-400/90'
        : 'bg-blue-600 text-white shadow-sm';
    } else if (isFocused) {
      cls += 'bg-blue-500/20 text-blue-600 dark:text-blue-400 ring-2 ring-blue-500/80 font-bold shadow-sm';
    } else if (isToday) {
      cls += 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/35';
    } else if (isClassDay) {
      cls += 'text-slate-800 dark:text-slate-100 hover:bg-slate-500/15';
    } else {
      cls += 'text-slate-400/65 dark:text-slate-600 cursor-default';
    }
    return cls;
  }

  function getScheduleDaysLookupMap() {
    const map = Object.create(null);
    for (const day of getScheduleDays()) {
      const hasExam = Array.isArray(day.slots) && day.slots.some((s) => getSlotCategory(s) === 'exam');
      map[day.date] = { day, hasExam };
    }
    return map;
  }

  function updateDailyCalMonthLabel(direction = 0) {
    const monthLabel = document.getElementById('dailyCalMonthLabel');
    if (!monthLabel) return;
    const loc = I18N[state.lang];
    const nextText = `${loc.months[dailyPickerMonth]} ${dailyPickerYear}`;
    if (monthLabel.textContent === nextText) return;
    monthLabel.textContent = nextText;
    monthLabel.classList.remove('food-cal-label-next', 'food-cal-label-prev');
    if (direction !== 0) {
      void monthLabel.offsetWidth;
      monthLabel.classList.add(direction > 0 ? 'food-cal-label-next' : 'food-cal-label-prev');
    }
  }

  function createDailyCalMonthSlide(year, month, selectedDmy, todayDmy, dayMap) {
    const slide = document.createElement('div');
    slide.className = 'w-full shrink-0 snap-center food-cal-grid px-1.5 py-1 box-border';
    slide.setAttribute('data-month-num', String(year * 12 + month));

    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    for (let i = 0; i < startOffset; i++) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      slide.appendChild(spacer);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dt = new Date(year, month, day);
      const dmy = formatDMY(dt);
      const info = dayMap[dmy] || null;
      const isClassDay = Boolean(info);
      const isSelected = dmy === selectedDmy;
      const isFocused = Boolean(dailyCalFocusedDmy && dmy === dailyCalFocusedDmy);
      const isToday = dmy === todayDmy;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-dmy', dmy);
      btn.setAttribute('data-class-day', isClassDay ? '1' : '0');
      if (!isClassDay && !isSelected && !isToday && !isFocused) {
        btn.disabled = true;
      }
      btn.className = getDailyCalDayClassName(isSelected, isFocused, isToday, isClassDay);

      const numSpan = document.createElement('span');
      numSpan.textContent = String(day);
      btn.appendChild(numSpan);

      if (isClassDay) {
        const dot = document.createElement('span');
        if (info.hasExam) {
          dot.className = `food-cal-dot ${isSelected ? 'bg-white/95' : 'bg-rose-500'}`;
        } else {
          dot.className = `food-cal-dot ${isSelected ? 'bg-white/90' : 'bg-blue-500'}`;
        }
        btn.appendChild(dot);

        btn.addEventListener('click', () => {
          if (dailyCalSuppressClick) return;
          state.selectedDate = dmy;
          closeDailyDateModal();
          renderDailyView();
        });
      }

      slide.appendChild(btn);
    }

    const trailingCount = 42 - (startOffset + daysInMonth);
    for (let i = 0; i < trailingCount; i++) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      slide.appendChild(spacer);
    }

    return slide;
  }

  function renderDailyDateModalCarousel(instantSync = true, labelDirection = 0) {
    const loc = I18N[state.lang];
    const weekdaysEl = document.getElementById('dailyCalWeekdays');
    const carousel = document.getElementById('dailyCalCarousel');
    if (!weekdaysEl || !carousel) return;

    const mondayFirstOrder = [1, 2, 3, 4, 5, 6, 0];
    weekdaysEl.innerHTML = '';
    mondayFirstOrder.forEach((dow) => {
      const sp = document.createElement('span');
      sp.textContent = loc.daysShort[dow];
      if (dow === 0 || dow === 6) sp.className = 'opacity-65';
      weekdaysEl.appendChild(sp);
    });

    const activeMonthNum = dailyPickerYear * 12 + dailyPickerMonth;
    dailyCalAnchorMonthNum = activeMonthNum;
    updateDailyCalMonthLabel(labelDirection);

    const selectedDmy = state.selectedDate || getBestDefaultDate();
    const todayDmy = formatDMY(getTodayDateObj());
    const dayMap = getScheduleDaysLookupMap();

    carousel.innerHTML = '';
    for (let offset = -DAILY_CAL_RADIUS; offset <= DAILY_CAL_RADIUS; offset++) {
      const mNum = dailyCalAnchorMonthNum + offset;
      const yr = Math.floor(mNum / 12);
      const mo = ((mNum % 12) + 12) % 12;
      carousel.appendChild(createDailyCalMonthSlide(yr, mo, selectedDmy, todayDmy, dayMap));
    }

    if (instantSync && carousel.clientWidth > 0) {
      const prevSnap = carousel.style.scrollSnapType;
      const prevBeh = carousel.style.scrollBehavior;
      carousel.style.scrollSnapType = 'none';
      carousel.style.scrollBehavior = 'auto';
      carousel.scrollLeft = DAILY_CAL_RADIUS * carousel.clientWidth;
      void carousel.offsetWidth;
      carousel.style.scrollSnapType = prevSnap || '';
      carousel.style.scrollBehavior = prevBeh || '';
    }
  }

  function pulseDailyCalDayButton(dmy: string) {
    const carousel = document.getElementById('dailyCalCarousel');
    if (!carousel) return;
    const btn = carousel.querySelector(`[data-dmy="${dmy}"]`) as HTMLElement | null;
    if (!btn || typeof btn.animate !== 'function') return;
    try {
      btn.animate(
        [
          { transform: 'scale(1)' },
          { transform: 'scale(1.16)' },
          { transform: 'scale(1)' },
        ],
        { duration: 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    } catch {}
  }

  function focusDailyCalDateInModal(targetDmy: string, kurulNo: number | null = null) {
    const carousel = document.getElementById('dailyCalCarousel');
    const dt = parseDMY(targetDmy);
    const targetMonthNum = dt.getFullYear() * 12 + dt.getMonth();
    const curMonthNum = dailyPickerYear * 12 + dailyPickerMonth;
    const dir = targetMonthNum === curMonthNum ? 0 : (targetMonthNum > curMonthNum ? 1 : -1);
    const prevFocusedDmy = dailyCalFocusedDmy;

    dailyCalFocusedDmy = targetDmy;
    dailyCalActiveKurulNo = kurulNo;
    syncDailyCalKurulPills();

    const targetIdx = targetMonthNum - (dailyCalAnchorMonthNum - DAILY_CAL_RADIUS);
    if (carousel && carousel.clientWidth > 0 && targetIdx >= 0 && targetIdx <= DAILY_CAL_RADIUS * 2) {
      const selectedDmy = state.selectedDate || getBestDefaultDate();
      const todayDmy = formatDMY(getTodayDateObj());
      [prevFocusedDmy, targetDmy].forEach((dmy) => {
        if (!dmy) return;
        const btn = carousel.querySelector(`[data-dmy="${dmy}"]`) as HTMLButtonElement | null;
        if (!btn) return;
        const isClassDay = btn.getAttribute('data-class-day') === '1';
        btn.className = getDailyCalDayClassName(
          dmy === selectedDmy,
          dmy === dailyCalFocusedDmy,
          dmy === todayDmy,
          isClassDay
        );
      });

      if (targetMonthNum !== curMonthNum) {
        dailyCalNavTargetMonthNum = targetMonthNum;
        carousel.scrollTo({ left: targetIdx * carousel.clientWidth, behavior: 'smooth' });
        setTimeout(() => pulseDailyCalDayButton(targetDmy), 260);
      } else {
        pulseDailyCalDayButton(targetDmy);
      }
    } else {
      dailyCalNavTargetMonthNum = null;
      dailyPickerYear = dt.getFullYear();
      dailyPickerMonth = dt.getMonth();
      renderDailyDateModalCarousel(true, dir);
      pulseDailyCalDayButton(targetDmy);
    }
  }

  function setupDailyCalSwipe() {
    const carousel = document.getElementById('dailyCalCarousel');
    if (!carousel) return;
    let settleTimer = null;

    carousel.addEventListener('scroll', () => {
      const width = carousel.clientWidth;
      if (!width) return;
      const idx = Math.max(0, Math.min(DAILY_CAL_RADIUS * 2, Math.round(carousel.scrollLeft / width)));
      const newMonthNum = dailyCalAnchorMonthNum - DAILY_CAL_RADIUS + idx;
      const curMonthNum = dailyPickerYear * 12 + dailyPickerMonth;
      if (newMonthNum !== curMonthNum) {
        const dir = newMonthNum > curMonthNum ? 1 : -1;
        dailyPickerYear = Math.floor(newMonthNum / 12);
        dailyPickerMonth = ((newMonthNum % 12) + 12) % 12;
        updateDailyCalMonthLabel(dir);
      }
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        dailyCalNavTargetMonthNum = null;
        const settledIdx = Math.max(0, Math.min(DAILY_CAL_RADIUS * 2, Math.round(carousel.scrollLeft / width)));
        if (settledIdx <= 1 || settledIdx >= DAILY_CAL_RADIUS * 2 - 1) {
          renderDailyDateModalCarousel(true);
        }
      }, 140);
    }, { passive: true });

    let isMouseDown = false;
    let dragStartX = 0;
    let dragStartScrollLeft = 0;
    let didDrag = false;

    carousel.addEventListener('pointerdown', (e) => {
      dailyCalNavTargetMonthNum = null;
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      isMouseDown = true;
      didDrag = false;
      dragStartX = e.clientX;
      dragStartScrollLeft = carousel.scrollLeft;
    });
    carousel.addEventListener('pointermove', (e) => {
      if (!isMouseDown) return;
      const dx = e.clientX - dragStartX;
      if (!didDrag && Math.abs(dx) > 6) {
        didDrag = true;
        carousel.style.scrollSnapType = 'none';
        try { carousel.setPointerCapture(e.pointerId); } catch (err) {}
      }
      if (didDrag) carousel.scrollLeft = dragStartScrollLeft - dx;
    });
    const endMouseDrag = (e) => {
      if (!isMouseDown) return;
      isMouseDown = false;
      if (didDrag) {
        dailyCalSuppressClick = true;
        setTimeout(() => { dailyCalSuppressClick = false; }, 60);
        try { carousel.releasePointerCapture(e.pointerId); } catch (err) {}
        const width = carousel.clientWidth;
        const targetIdx = width > 0 ? Math.max(0, Math.min(DAILY_CAL_RADIUS * 2, Math.round(carousel.scrollLeft / width))) : DAILY_CAL_RADIUS;
        carousel.style.scrollSnapType = '';
        if (width > 0) carousel.scrollTo({ left: targetIdx * width, behavior: 'smooth' });
      }
    };
    carousel.addEventListener('pointerup', endMouseDrag);
    carousel.addEventListener('pointercancel', endMouseDrag);
  }

  function stepDailyCalMonth(delta) {
    const carousel = document.getElementById('dailyCalCarousel');
    const baseMonthNum = dailyCalNavTargetMonthNum !== null ? dailyCalNavTargetMonthNum : (dailyPickerYear * 12 + dailyPickerMonth);
    const targetMonthNum = baseMonthNum + delta;
    const targetIdx = targetMonthNum - (dailyCalAnchorMonthNum - DAILY_CAL_RADIUS);

    if (carousel && carousel.clientWidth > 0 && targetIdx >= 0 && targetIdx <= DAILY_CAL_RADIUS * 2) {
      dailyCalNavTargetMonthNum = targetMonthNum;
      carousel.scrollTo({ left: targetIdx * carousel.clientWidth, behavior: 'smooth' });
    } else {
      dailyCalNavTargetMonthNum = null;
      dailyPickerYear = Math.floor(targetMonthNum / 12);
      dailyPickerMonth = ((targetMonthNum % 12) + 12) % 12;
      renderDailyDateModalCarousel(true);
    }
  }

  function openDailyDateModal() {
    const activeDmy = state.selectedDate || getBestDefaultDate();
    const dt = parseDMY(activeDmy);
    dailyPickerYear = dt.getFullYear();
    dailyPickerMonth = dt.getMonth();
    dailyCalNavTargetMonthNum = null;
    dailyCalFocusedDmy = null;
    dailyCalActiveKurulNo = null;
    syncDailyCalKurulPills();
    const modal = document.getElementById('dailyDateModal');
    const card = document.getElementById('dailyDateModalCard');
    openAnimatedModal(modal, card);
    renderDailyDateModalCarousel(true);
  }

  function closeDailyDateModal() {
    closeAnimatedModal(document.getElementById('dailyDateModal'), document.getElementById('dailyDateModalCard'));
  }

  // ==================== WEEKLY VIEW ====================
  function renderWeeklyView() {
    const days = getScheduleDays();
    const loc = I18N[state.lang];
    const weeks = [];
    const seen = new Set();
    for (const d of days) {
      if (state.weeklyFilterKurul !== 'all' && String(d.kurulNo) !== state.weeklyFilterKurul) continue;
      const wkKey = `${d.kurulNo}-${d.haftaNo}`;
      if (!seen.has(wkKey)) {
        seen.add(wkKey);
        weeks.push({ key: wkKey, kurulNo: d.kurulNo, haftaNo: d.haftaNo });
      }
    }

    const bestDate = getBestDefaultDate();
    const bestDay = days.find((d) => d.date === bestDate) || days.find((d) => d.date === state.selectedDate);
    const bestWeekKey = bestDay ? `${bestDay.kurulNo}-${bestDay.haftaNo}` : (weeks[0] ? weeks[0].key : '');

    if (!state.weeklySelectedWeekKey || !weeks.some((w) => w.key === state.weeklySelectedWeekKey)) {
      state.weeklySelectedWeekKey = weeks.some((w) => w.key === bestWeekKey) ? bestWeekKey : (weeks[0] ? weeks[0].key : '');
    }
    persistNavViewState();

    const pillsContainer = document.getElementById('weekSelectorPills');
    const hadWeekPillPos = Boolean(pillsContainer._lastSegPos);
    const nextPillsSig = `${state.lang}::${state.weeklyFilterKurul}::${weeks.map((w) => w.key).join(',')}`;
    let weekIndicator = document.getElementById('weekSelectorIndicator');
    let activeWeekBtn = null;

    if (lastWeeklyPillsSig !== nextPillsSig || !weekIndicator) {
      lastWeeklyPillsSig = nextPillsSig;
      pillsContainer.innerHTML = '';
      weekIndicator = document.createElement('div');
      weekIndicator.id = 'weekSelectorIndicator';
      weekIndicator.className = 'segmented-pill-indicator segmented-pill-indicator-blue';
      pillsContainer.appendChild(weekIndicator);

      for (const wk of weeks) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-week-pill', wk.key);
        const isSel = wk.key === state.weeklySelectedWeekKey;
        btn.className = `ios-press shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
          isSel ? 'text-white' : 'ios-pill-control text-slate-700 dark:text-slate-200'
        }`;
        btn.textContent = `K${wk.kurulNo} • ${state.lang === 'en' ? 'W' : 'H'}${wk.haftaNo}`;
        btn.addEventListener('click', () => {
          state.weeklySelectedWeekKey = wk.key;
          renderWeeklyView();
        });
        pillsContainer.appendChild(btn);
        if (isSel) activeWeekBtn = btn;
      }
    } else {
      pillsContainer.querySelectorAll('[data-week-pill]').forEach((btn) => {
        const isSel = btn.getAttribute('data-week-pill') === state.weeklySelectedWeekKey;
        btn.className = `ios-press shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
          isSel ? 'text-white' : 'ios-pill-control text-slate-700 dark:text-slate-200'
        }`;
        if (isSel) activeWeekBtn = btn;
      });
    }

    const activeBtnCls = 'px-2 min-[360px]:px-2.5 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors shrink-0';
    const inactBtnCls = 'px-2 min-[360px]:px-2.5 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors shrink-0';
    const kurulFilterBtns = {
      all: document.getElementById('btnFilterKurulAll'),
      '1': document.getElementById('btnFilterKurul1'),
      '2': document.getElementById('btnFilterKurul2'),
      '3': document.getElementById('btnFilterKurul3'),
      '4': document.getElementById('btnFilterKurul4'),
      '5': document.getElementById('btnFilterKurul5'),
    };
    Object.entries(kurulFilterBtns).forEach(([k, el]) => {
      if (el) el.className = state.weeklyFilterKurul === k ? activeBtnCls : inactBtnCls;
    });

    const modeActiveCls = 'px-2.5 py-1 rounded-full font-semibold text-slate-900 dark:text-white transition-colors shrink-0';
    const modeInactCls = 'px-2.5 py-1 rounded-full font-medium text-slate-600 dark:text-slate-300 transition-colors shrink-0';
    const btnModeCards = document.getElementById('btnWeeklyModeCards');
    const btnModeCompact = document.getElementById('btnWeeklyModeCompact');
    const isCompactWeek = state.weeklyDisplayMode === 'compact';
    if (btnModeCards) btnModeCards.className = isCompactWeek ? modeInactCls : modeActiveCls;
    if (btnModeCompact) btnModeCompact.className = isCompactWeek ? modeActiveCls : modeInactCls;

    const animateWeeklyControls = !suppressEntryStagger && !isTabSwitchRender;
    updateSegmentedIndicator(
      document.getElementById('weeklyViewModeBar'),
      document.getElementById('weeklyViewModeIndicator'),
      isCompactWeek ? btnModeCompact : btnModeCards,
      animateWeeklyControls
    );
    updateSegmentedIndicator(
      document.getElementById('weeklyKurulSegmentedBar'),
      document.getElementById('weeklyKurulSegmentedIndicator'),
      kurulFilterBtns[state.weeklyFilterKurul] || kurulFilterBtns.all,
      animateWeeklyControls
    );

    requestAnimationFrame(() => {
      updateSegmentedIndicator(
        pillsContainer,
        weekIndicator,
        activeWeekBtn,
        hadWeekPillPos && animateWeeklyControls,
        'segmented-pill-indicator-blue'
      );
      if (activeWeekBtn && pillsContainer.scrollWidth > pillsContainer.clientWidth) {
        const targetScroll = Math.max(0, activeWeekBtn.offsetLeft - (pillsContainer.clientWidth - activeWeekBtn.offsetWidth) / 2);
        pillsContainer.scrollTo({ left: targetScroll, behavior: (hadWeekPillPos && animateWeeklyControls) ? 'smooth' : 'auto' });
      }
    });

    const weekDays = days.filter((d) => `${d.kurulNo}-${d.haftaNo}` === state.weeklySelectedWeekKey);
    const container = document.getElementById('weeklyDaysContainer');
    const nextWeeklySig = `${state.weeklyDisplayMode}::${state.weeklySelectedWeekKey}::${weekDays.map((d) => buildDaySlotsRenderSignature(d)).join('||')}`;
    if (container.children.length > 0 && lastWeeklyRenderSig === nextWeeklySig) {
      syncLiveSlotHighlightsInPlace();
      return;
    }
    lastWeeklyRenderSig = nextWeeklySig;
    container.innerHTML = '';

    const weekSwitchOffset = isTabSwitchRender ? 45 : 0;
    const frag = document.createDocumentFragment();
    const todayStr = formatDMY(getTodayDateObj());

    if (isCompactWeek) {
      const gridWrap = document.createElement('div');
      gridWrap.className = 'weekly-compact-grid';
      const isEn = state.lang === 'en';
      weekDays.forEach((day, dayIdx) => {
        const { visibleSlots, hiddenCount } = filterSlotsForGroupPreference(day.slots);
        const dayCard = document.createElement('div');
        const isToday = day.date === todayStr;
        dayCard.className = `ios-glass weekly-compact-day${isToday ? ' is-today' : ''}${!suppressEntryStagger && dayIdx < 5 ? ' ios-stagger-item' : ''}`;
        if (!suppressEntryStagger && dayIdx < 5) {
          dayCard.style.setProperty('--stagger-delay', `${weekSwitchOffset + dayIdx * 35}ms`);
        }

        const headBtn = document.createElement('button');
        headBtn.type = 'button';
        headBtn.className = 'weekly-compact-day-head';
        headBtn.innerHTML = `
          <div class="min-w-0 flex items-center gap-1.5">
            <h3 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(formatDateLong(day.date))}</h3>
            ${isToday ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0">${escapeHtml(loc.today)}</span>` : ''}
          </div>
          <span class="text-[10.5px] font-semibold text-blue-600 dark:text-blue-400 tabular-nums shrink-0">${visibleSlots.length} ${isEn ? 'cls' : 'ders'} →</span>
        `;
        headBtn.addEventListener('click', () => {
          triggerHaptic('selection');
          state.selectedDate = day.date;
          switchTab('daily');
        });
        dayCard.appendChild(headBtn);

        const slotList = document.createElement('div');
        slotList.className = 'weekly-compact-slots';
        visibleSlots.forEach((slot) => {
          const cancelInfo = getCancelledLessonInfo(slot);
          const isCancelled = Boolean(cancelInfo);
          const isLive = !isCancelled && isSlotCurrentlyLive(slot);
          const cat = getSlotCategory(slot);
          const rowBtn = document.createElement('button');
          rowBtn.type = 'button';
          rowBtn.className = `weekly-compact-slot${isLive ? ' is-live' : ''}${cat === 'exam' ? ' is-exam' : cat === 'mbu' ? ' is-mbu' : ''}${isCancelled ? ' is-cancelled' : ''}`;
          const startTime = String(slot.time || '').split('-')[0] || '';
          const codeTag = slot.code ? `<span class="px-1.5 py-0.5 rounded-md bg-slate-500/10 text-[9.5px] font-bold text-slate-600 dark:text-slate-300 shrink-0">${escapeHtml(slot.code)}</span>` : '';
          rowBtn.innerHTML = `
            <span class="text-[11px] font-bold tabular-nums text-slate-500 dark:text-slate-400 shrink-0 w-10">${escapeHtml(startTime)}</span>
            ${codeTag}
            <span class="text-[11.5px] font-semibold text-slate-800 dark:text-slate-100 truncate min-w-0 flex-1">${escapeHtml(slot.title)}</span>
          `;
          rowBtn.addEventListener('click', () => {
            triggerHaptic('selection');
            if (window.__INONU_IOS__?.openStudentSlotMenu) {
              window.__INONU_IOS__.openStudentSlotMenu(slot, rowBtn);
            } else {
              state.selectedDate = day.date;
              switchTab('daily');
            }
          });
          slotList.appendChild(rowBtn);
        });
        if (hiddenCount > 0) {
          const hBtn = document.createElement('button');
          hBtn.type = 'button';
          hBtn.className = 'text-[10.5px] font-medium text-slate-400 dark:text-slate-500 hover:text-blue-500 text-left px-1 pt-0.5';
          hBtn.textContent = `+${hiddenCount} ${isEn ? 'other group slots' : 'diğer grup saati'}`;
          hBtn.addEventListener('click', openGroupModal);
          slotList.appendChild(hBtn);
        }
        dayCard.appendChild(slotList);
        gridWrap.appendChild(dayCard);
      });
      frag.appendChild(gridWrap);
      container.appendChild(frag);
      return;
    }

    weekDays.forEach((day, dayIdx) => {
      const sec = document.createElement('div');
      sec.className = 'space-y-2';
      const animateDay = !suppressEntryStagger && dayIdx < 2;
      const baseDelay = weekSwitchOffset + dayIdx * 55;

      const header = document.createElement('div');
      header.className = `${animateDay ? 'ios-stagger-item ' : ''}flex items-center justify-between px-1.5 pt-0.5`;
      if (animateDay) {
        header.style.setProperty('--stagger-delay', `${baseDelay}ms`);
      }
      header.innerHTML = `<h3 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">${escapeHtml(formatDateLong(day.date))}</h3>`;

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ios-press touch-target-44 text-xs font-semibold text-blue-600 dark:text-blue-400';
      openBtn.textContent = loc.openDayBtn;
      openBtn.addEventListener('click', () => {
        state.selectedDate = day.date;
        switchTab('daily');
      });
      header.appendChild(openBtn);
      sec.appendChild(header);

      const list = document.createElement('div');
      list.className = 'space-y-2';
      const { visibleSlots, hiddenCount } = filterSlotsForGroupPreference(day.slots);
      visibleSlots.forEach((slot, sIdx) => {
        const cardEl = createSlotCardElement(slot, { hideNotePreview: true });
        if (animateDay && sIdx < 8) {
          cardEl.classList.add('ios-stagger-item');
          cardEl.style.setProperty('--stagger-delay', `${Math.min(baseDelay + sIdx * 24, 260)}ms`);
        }
        list.appendChild(cardEl);
      });
      if (hiddenCount > 0) {
        const hiddenEl = document.createElement('button');
        hiddenEl.type = 'button';
        hiddenEl.className = `${animateDay ? 'ios-stagger-item ' : ''}touch-target-44 text-[11px] font-medium text-slate-400 dark:text-slate-500 px-1.5 hover:text-blue-600 dark:hover:text-blue-400 transition text-left`;
        if (animateDay) {
          hiddenEl.style.setProperty('--stagger-delay', `${Math.min(baseDelay + 70, 260)}ms`);
        }
        hiddenEl.textContent = `${loc.hiddenGroupsBanner(hiddenCount)} • ${loc.hiddenGroupsShowBtn}`;
        hiddenEl.addEventListener('click', openGroupModal);
        list.appendChild(hiddenEl);
      }
      sec.appendChild(list);
      frag.appendChild(sec);
    });
    container.appendChild(frag);
  }

  // ==================== SEARCH VIEW ====================
  const SEARCH_INDEX_CACHE = { tr: null, en: null };
  let searchRenderSeq = 0;
  let lastSearchTotalCount = 0;

  function extractSlotLocationTokens(slot) {
    const parts = [];
    if (slot.location) parts.push(String(slot.location));
    const titleStr = String(slot.title || '');
    const parens = titleStr.match(/\(([^)]+)\)/g);
    if (parens) {
      parens.forEach((p) => parts.push(p.slice(1, -1)));
    }
    if (/(?:amfi|salon|derslik|kongre|kültür|merkez|lab|laboratuvar|oda|kat|bina|hall|room|auditorium|center)/i.test(titleStr)) {
      parts.push(titleStr);
    }
    return parts.join(' ').trim();
  }

  function getSearchIndex(lang) {
    if (SEARCH_INDEX_CACHE[lang]) return SEARCH_INDEX_CACHE[lang];
    const days = lang === 'en' ? SCHEDULE_DAYS_EN : SCHEDULE_DAYS_TR;
    const locale = lang === 'tr' ? 'tr-TR' : 'en-US';
    const loc = I18N[lang];
    const items = [];
    for (const day of days) {
      const dt = parseDMY(day.date);
      const longStr = `${dt.getDate()} ${loc.months[dt.getMonth()]} ${dt.getFullYear()} ${loc.days[dt.getDay()]}`;
      for (const slot of day.slots) {
        const locTokens = extractSlotLocationTokens(slot);
        items.push({
          slot,
          hay: `${slot.code} ${slot.title} ${slot.instructor} ${slot.location || ''} ${slot.date} ${longStr} ${slot.group}`.toLocaleLowerCase(locale),
          codeHay: String(slot.code || '').toLocaleLowerCase(locale),
          instHay: String(slot.instructor || '').toLocaleLowerCase(locale),
          locHay: locTokens.toLocaleLowerCase(locale),
        });
      }
    }
    SEARCH_INDEX_CACHE[lang] = items;
    return items;
  }

  function normalizeSearchScope(scope) {
    return scope === 'code' || scope === 'instructor' || scope === 'location' ? scope : 'all';
  }

  function syncSearchScopeChips() {
    const scope = normalizeSearchScope(state.searchScope);
    const loc = I18N[state.lang];
    const labels = {
      all: loc.searchScopeAll,
      code: loc.searchScopeCode,
      instructor: loc.searchScopeInstructor,
      location: loc.searchScopeLocation,
    };
    document.querySelectorAll('#searchScopeFilterBar [data-search-scope]').forEach((btn) => {
      const s = btn.getAttribute('data-search-scope') || 'all';
      const active = s === scope;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (labels[s]) btn.textContent = labels[s];
    });
  }

  function syncSearchPlaceholder() {
    const inp = document.getElementById('inputSearchQuery') as HTMLInputElement | null;
    if (!inp) return;
    const loc = I18N[state.lang];
    const scope = normalizeSearchScope(state.searchScope);
    if (scope === 'code') inp.placeholder = loc.searchPlaceholderCode;
    else if (scope === 'instructor') inp.placeholder = loc.searchPlaceholderInstructor;
    else if (scope === 'location') inp.placeholder = loc.searchPlaceholderLocation;
    else inp.placeholder = loc.searchPlaceholder;
  }

  function renderRecentSearchChips() {
    const wrap = document.getElementById('searchRecentChipsWrap');
    const list = document.getElementById('searchRecentChipsList');
    if (!wrap || !list) return;
    const items = Array.isArray(state.recentSearches) ? state.recentSearches.filter((x) => typeof x === 'string' && x.trim().length >= 2) : [];
    if (items.length === 0) {
      wrap.classList.add('hidden');
      list.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    list.innerHTML = '';
    const frag = document.createDocumentFragment();
    items.forEach((term) => {
      const chip = document.createElement('div');
      chip.className = 'search-recent-chip';
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'search-recent-chip-btn';
      applyBtn.textContent = term;
      applyBtn.addEventListener('click', () => {
        const inp = document.getElementById('inputSearchQuery') as HTMLInputElement | null;
        if (inp) {
          inp.value = term;
          inp.closest('.ios-search-row')?.classList.add('is-search-active');
        }
        triggerHaptic('selection');
        renderSearchView();
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'search-recent-chip-del';
      delBtn.setAttribute('aria-label', state.lang === 'en' ? `Remove ${term}` : `${term} aramasını kaldır`);
      delBtn.textContent = '×';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerHaptic('light');
        removeRecentSearch(term);
      });
      chip.appendChild(applyBtn);
      chip.appendChild(delBtn);
      frag.appendChild(chip);
    });
    list.appendChild(frag);
  }

  function addRecentSearch(rawTerm) {
    const clean = String(rawTerm || '').trim().replace(/\s+/g, ' ');
    if (clean.length < 2) return;
    const locale = state.lang === 'en' ? 'en-US' : 'tr-TR';
    const cleanLower = clean.toLocaleLowerCase(locale);
    const cur = Array.isArray(state.recentSearches) ? state.recentSearches : [];
    const next = [clean, ...cur.filter((x) => String(x).trim().toLocaleLowerCase(locale) !== cleanLower)].slice(0, 8);
    state.recentSearches = next;
    saveStore('recentSearches', next);
    renderRecentSearchChips();
  }

  function removeRecentSearch(term) {
    const locale = state.lang === 'en' ? 'en-US' : 'tr-TR';
    const targetLower = String(term || '').trim().toLocaleLowerCase(locale);
    const next = (Array.isArray(state.recentSearches) ? state.recentSearches : []).filter(
      (x) => String(x).trim().toLocaleLowerCase(locale) !== targetLower
    );
    state.recentSearches = next;
    saveStore('recentSearches', next);
    renderRecentSearchChips();
  }

  function clearRecentSearches() {
    state.recentSearches = [];
    saveStore('recentSearches', []);
    renderRecentSearchChips();
  }

  let searchLazyObserver: IntersectionObserver | null = null;
  let searchLazyScrollHandler: (() => void) | null = null;

  function teardownSearchLazyLoader() {
    if (searchLazyObserver) {
      searchLazyObserver.disconnect();
      searchLazyObserver = null;
    }
    if (searchLazyScrollHandler) {
      window.removeEventListener('scroll', searchLazyScrollHandler);
      searchLazyScrollHandler = null;
    }
  }

  function syncSpotlightCategoryChips(counts = null) {
    const isEn = state.lang === 'en';
    const labels = isEn
      ? { all: 'All', lessons: 'Lessons', instructors: 'Instructors', pdfs: 'PDFs', notes: 'Notes', food: 'Dining' }
      : { all: 'Tümü', lessons: 'Dersler', instructors: 'Hocalar', pdfs: 'PDF', notes: 'Notlar', food: 'Yemekhane' };
    document.querySelectorAll('#spotlightCategoryBar [data-spotlight-cat]').forEach((btn) => {
      const cat = btn.getAttribute('data-spotlight-cat') || 'all';
      const isActive = cat === (state.spotlightCategory || 'all');
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      const baseLabel = labels[cat] || cat;
      const cnt = counts && typeof counts[cat] === 'number' ? counts[cat] : null;
      if (cnt !== null && cnt > 0 && cat !== 'all') {
        btn.innerHTML = `${escapeHtml(baseLabel)} <span class="spotlight-cat-count">${cnt}</span>`;
      } else {
        btn.textContent = baseLabel;
      }
    });
  }

  function renderSearchView() {
    const lang = state.lang;
    const isEn = lang === 'en';
    const loc = I18N[lang];
    const q = document.getElementById('inputSearchQuery').value.trim();
    const locale = isEn ? 'en-US' : 'tr-TR';
    const norm = q.toLocaleLowerCase(locale);
    const activeCat = state.spotlightCategory || 'all';
    const scope = normalizeSearchScope(state.searchScope);
    syncSearchScopeChips();
    syncSearchPlaceholder();
    renderRecentSearchChips();
    persistNavViewState();
    const clearBtn = document.getElementById('btnClearSearch');
    clearBtn.classList.toggle('hidden', q.length === 0);

    const resultsContainer = document.getElementById('searchResultsContainer');
    const statsBar = document.getElementById('searchStatsBar');
    const seq = ++searchRenderSeq;
    teardownSearchLazyLoader();

    const shouldAnimateReflow = !isTabSwitchRender && !suppressEntryStagger && resultsContainer.children.length > 0;
    const prevSearchRects = new Map<string, DOMRect>();
    if (shouldAnimateReflow) {
      const vh = window.innerHeight || 800;
      resultsContainer.querySelectorAll<HTMLElement>('[data-search-key]').forEach((el) => {
        const key = el.getAttribute('data-search-key');
        if (!key) return;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > -80 && r.top < vh + 160) {
          prevSearchRects.set(key, r);
        }
      });
    }

    resultsContainer.innerHTML = '';

    const index = getSearchIndex(lang);
    const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
    const slotByKey = new Map();

    // 1. Lessons matches (with live overrides/location enrichment + scope filter)
    const lessonMatches = [];
    for (let i = 0; i < index.length; i++) {
      const entry = index[i];
      const baseSlot = entry.slot;
      const ov = liveExtras?.getLessonOverrideForSlot ? liveExtras.getLessonOverrideForSlot(baseSlot.date, baseSlot.slotNo, lang) : null;
      const slot = ov
        ? {
            ...baseSlot,
            time: ov.newTime || baseSlot.time,
            location: ov.newLocation || baseSlot.location || '',
            instructor: ov.newInstructor || baseSlot.instructor,
            _overridden: true,
            _overrideLocationChanged: Boolean(ov.newLocation),
            _overrideNote: ov.note || '',
          }
        : baseSlot;
      slotByKey.set(`${slot.date}_${slot.slotNo}`, slot);

      const liveLocHay = ov?.newLocation
        ? `${entry.locHay} ${String(ov.newLocation).toLocaleLowerCase(locale)}`
        : entry.locHay;
      const liveInstHay = ov?.newInstructor
        ? String(ov.newInstructor).toLocaleLowerCase(locale)
        : entry.instHay;
      const liveHay = ov
        ? `${entry.hay} ${String(ov.newLocation || '').toLocaleLowerCase(locale)} ${String(ov.newInstructor || '').toLocaleLowerCase(locale)}`
        : entry.hay;

      if (scope === 'code') {
        if (!entry.codeHay) continue;
        if (!q || entry.codeHay.includes(norm)) lessonMatches.push(slot);
      } else if (scope === 'instructor') {
        if (!liveInstHay) continue;
        if (!q || liveInstHay.includes(norm)) lessonMatches.push(slot);
      } else if (scope === 'location') {
        if (!liveLocHay) continue;
        if (!q || liveLocHay.includes(norm)) lessonMatches.push(slot);
      } else {
        if (!q || liveHay.includes(norm)) lessonMatches.push(slot);
      }
    }

    // 2. Instructors (unique from schedule index)
    const instructorCounts = new Map();
    if (scope === 'all' || scope === 'instructor') {
      for (let i = 0; i < index.length; i++) {
        const s = slotByKey.get(`${index[i].slot.date}_${index[i].slot.slotNo}`) || index[i].slot;
        const rawInst = String(s.instructor || '').trim();
        if (!rawInst) continue;
        const parts = rawInst.split(/\s*(?:,|\/|;|\s+-\s+|\s+ve\s+|\s+&\s+)\s*/i).map((p) => p.trim()).filter((p) => p.length > 2);
        const names = parts.length > 0 ? parts : [rawInst];
        for (const n of names) {
          if (!q || n.toLocaleLowerCase(locale).includes(norm)) {
            instructorCounts.set(n, (instructorCounts.get(n) || 0) + 1);
          }
        }
      }
    }
    const instructorMatches = Array.from(instructorCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale));

    // 3. Uploaded PDFs
    const allMats = lessonMaterialsMap ? Object.values(lessonMaterialsMap).flat() : [];
    const seenMatIds = new Set();
    const pdfMatches = [];
    if (scope !== 'location') {
      for (const mat of allMats) {
        if (!mat) continue;
        const idKey = mat.id || `${mat.pdfName || ''}_${mat.lessonTitle || ''}_${mat.date || ''}`;
        if (seenMatIds.has(idKey)) continue;
        seenMatIds.add(idKey);
        const hay = scope === 'code'
          ? `${mat.code || ''} ${mat.lessonCode || ''}`.toLocaleLowerCase(locale)
          : scope === 'instructor'
            ? `${mat.instructor || ''} ${mat.title || ''} ${mat.pdfName || ''}`.toLocaleLowerCase(locale)
            : `${mat.title || ''} ${mat.pdfName || ''} ${mat.lessonTitle || ''} ${mat.code || ''} ${mat.date || ''}`.toLocaleLowerCase(locale);
        if (!q || (hay && hay.includes(norm))) {
          pdfMatches.push(mat);
        }
      }
    }

    // 4. Student Notes
    const noteMatches = [];
    const notesObj = state.notes || {};
    if (scope !== 'location' || q.length > 0) {
      for (const [key, rawText] of Object.entries(notesObj)) {
        const text = String(rawText || '').trim();
        if (!text) continue;
        const slot = slotByKey.get(key) || null;
        let hay = '';
        if (scope === 'code') {
          hay = `${slot?.code || ''}`.toLocaleLowerCase(locale);
        } else if (scope === 'instructor') {
          hay = `${slot?.instructor || ''}`.toLocaleLowerCase(locale);
        } else if (scope === 'location') {
          hay = slot ? extractSlotLocationTokens(slot).toLocaleLowerCase(locale) : '';
        } else {
          hay = `${text} ${slot ? `${slot.title || ''} ${slot.code || ''} ${slot.instructor || ''} ${slot.location || ''} ${slot.date || ''}` : key}`.toLocaleLowerCase(locale);
        }
        if (scope !== 'all' && !hay) continue;
        if (!q || hay.includes(norm)) {
          noteMatches.push({ key, text, slot });
        }
      }
    }

    // 5. Cafeteria Menus (from cached days, only in general scope)
    const foodCache = getFoodCacheMap() || {};
    const foodMatches = [];
    if (scope === 'all') {
      for (const [iso, entry] of Object.entries(foodCache)) {
        if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) continue;
        const dmy = isoToDMY(iso);
        const dateLbl = formatDateLong(dmy);
        const dishNames = entry.items.map((it) => String(it.food_name || '').trim()).filter(Boolean);
        const matchedDishes = q
          ? entry.items.filter((it) =>
              `${it.food_name || ''} ${it.food_desc || ''} ${dateLbl} ${dmy}`.toLocaleLowerCase(locale).includes(norm)
            )
          : entry.items;
        if (matchedDishes.length > 0) {
          const { totalKcal } = computeFoodDayStats(entry.items);
          foodMatches.push({
            iso,
            dateLbl,
            dishes: matchedDishes.map((it) => String(it.food_name || '').trim()).filter(Boolean),
            allDishes: dishNames,
            totalKcal,
          });
        }
      }
      foodMatches.sort((a, b) => b.iso.localeCompare(a.iso));
    }

    const totalAll = lessonMatches.length + instructorMatches.length + pdfMatches.length + noteMatches.length + foodMatches.length;
    lastSearchTotalCount = totalAll;
    syncSpotlightCategoryChips({
      all: totalAll,
      lessons: lessonMatches.length,
      instructors: instructorMatches.length,
      pdfs: pdfMatches.length,
      notes: noteMatches.length,
      food: foodMatches.length,
    });

    if (!q && activeCat === 'all') {
      fxRollText(statsBar, loc.searchAllStats(lessonMatches.length));
    } else if (activeCat === 'all') {
      fxRollText(
        statsBar,
        isEn
          ? `"${q}" • ${totalAll} Spotlight results (${lessonMatches.length} lessons, ${instructorMatches.length} instructors, ${pdfMatches.length} PDFs, ${noteMatches.length} notes, ${foodMatches.length} dining)`
          : `"${q}" • ${totalAll} sonuç (${lessonMatches.length} ders, ${instructorMatches.length} hoca, ${pdfMatches.length} PDF, ${noteMatches.length} not, ${foodMatches.length} yemek)`
      );
    } else {
      const activeCountMap = {
        lessons: lessonMatches.length,
        instructors: instructorMatches.length,
        pdfs: pdfMatches.length,
        notes: noteMatches.length,
        food: foodMatches.length,
      };
      const c = activeCountMap[activeCat] ?? 0;
      fxRollText(statsBar, q ? loc.searchStats(q, c) : (isEn ? `${c} items` : `${c} kayıt`));
    }

    const appendSectionHeader = (title, count, targetCat) => {
      const hdr = document.createElement('div');
      hdr.className = 'spotlight-section-hdr';
      hdr.innerHTML = `<span>${escapeHtml(title)} (${count})</span>`;
      if (activeCat === 'all' && count > 4 && targetCat) {
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'text-[11px] font-bold text-blue-600 dark:text-blue-400 normal-case tracking-normal cursor-pointer';
        moreBtn.textContent = isEn ? 'See all →' : 'Tümünü gör →';
        moreBtn.addEventListener('click', () => {
          state.spotlightCategory = targetCat;
          triggerHaptic('selection');
          renderSearchView();
        });
        hdr.appendChild(moreBtn);
      }
      resultsContainer.appendChild(hdr);
    };

    const showSpotlightExtras = activeCat !== 'lessons' && (q.length > 0 || activeCat !== 'all' || scope === 'instructor');
    let renderedAnything = false;

    // Render Instructors
    if (showSpotlightExtras && (activeCat === 'all' || activeCat === 'instructors') && instructorMatches.length > 0) {
      renderedAnything = true;
      appendSectionHeader(isEn ? 'Instructors' : 'Öğretim Üyeleri', instructorMatches.length, 'instructors');
      const limit = activeCat === 'all' ? 4 : 60;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < Math.min(limit, instructorMatches.length); i++) {
        const inst = instructorMatches[i];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ios-glass spotlight-card';
        btn.setAttribute('data-search-key', `inst:${inst.name}`);
        btn.innerHTML = `
          <span class="spotlight-card-icon vibrant-tone-indigo">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path></svg>
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(inst.name)}</p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">${isEn ? `${inst.count} scheduled lessons` : `${inst.count} ders saati`}</p>
          </div>
          <span class="text-xs font-semibold text-blue-600 dark:text-blue-400 shrink-0">›</span>
        `;
        btn.addEventListener('click', () => {
          triggerHaptic('selection');
          if (q.length >= 2) addRecentSearch(q);
          openInstructorModal(inst.name, btn);
        });
        frag.appendChild(btn);
      }
      resultsContainer.appendChild(frag);
    }

    // Render PDFs
    if (showSpotlightExtras && (activeCat === 'all' || activeCat === 'pdfs') && pdfMatches.length > 0) {
      renderedAnything = true;
      appendSectionHeader(isEn ? 'Uploaded PDFs' : 'Yüklü PDF\'ler', pdfMatches.length, 'pdfs');
      const limit = activeCat === 'all' ? 4 : 60;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < Math.min(limit, pdfMatches.length); i++) {
        const mat = pdfMatches[i];
        const label = mat.title || mat.pdfName || 'PDF';
        const sub = [mat.lessonTitle, mat.date, mat.fileSize ? formatPdfBytesLabel(mat.fileSize) : ''].filter(Boolean).join(' • ');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ios-glass spotlight-card';
        btn.setAttribute('data-search-key', `pdf:${mat.id || `${mat.pdfName || ''}_${mat.date || ''}`}`);
        btn.innerHTML = `
          <span class="spotlight-card-icon vibrant-tone-rose">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"></path></svg>
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(label)}</p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">${escapeHtml(sub)}</p>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 shrink-0">PDF</span>
        `;
        btn.addEventListener('click', () => {
          triggerHaptic('selection');
          if (q.length >= 2) addRecentSearch(q);
          handleLessonMaterialPrimaryAction(mat);
        });
        frag.appendChild(btn);
      }
      resultsContainer.appendChild(frag);
    }

    // Render Student Notes
    if (showSpotlightExtras && (activeCat === 'all' || activeCat === 'notes') && noteMatches.length > 0) {
      renderedAnything = true;
      appendSectionHeader(isEn ? 'My Lesson Notes' : 'Ders Notlarım', noteMatches.length, 'notes');
      const limit = activeCat === 'all' ? 4 : 60;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < Math.min(limit, noteMatches.length); i++) {
        const item = noteMatches[i];
        const title = item.slot ? item.slot.title : item.key;
        const meta = item.slot ? `${item.slot.date} • ${item.slot.time}` : '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ios-glass spotlight-card';
        btn.setAttribute('data-search-key', `note:${item.key}`);
        btn.innerHTML = `
          <span class="spotlight-card-icon vibrant-tone-emerald">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(title)}</p>
            <p class="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2">${escapeHtml(item.text)}</p>
            ${meta ? `<p class="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums">${escapeHtml(meta)}</p>` : ''}
          </div>
        `;
        btn.addEventListener('click', () => {
          triggerHaptic('selection');
          if (q.length >= 2) addRecentSearch(q);
          if (item.slot) {
            openNoteModal(item.slot, btn);
          }
        });
        frag.appendChild(btn);
      }
      resultsContainer.appendChild(frag);
    }

    // Render Lessons (with fast lazy infinite scroll!)
    const shouldRenderLessons = activeCat === 'all' || activeCat === 'lessons';
    if (shouldRenderLessons && lessonMatches.length > 0) {
      renderedAnything = true;
      if (activeCat === 'all' && (q.length > 0 || scope !== 'all')) {
        appendSectionHeader(isEn ? 'Lessons' : 'Ders Programı', lessonMatches.length, 'lessons');
      }

      const FIRST_BATCH = 24;
      const SCROLL_BATCH = 32;
      const firstFrag = document.createDocumentFragment();
      const firstLimit = Math.min(FIRST_BATCH, lessonMatches.length);
      const searchBaseDelay = isTabSwitchRender ? 36 : 0;
      for (let i = 0; i < firstLimit; i++) {
        const mSlot = lessonMatches[i];
        const cardEl = createSlotCardElement(mSlot, { showDayFooter: true });
        cardEl.setAttribute('data-search-key', `lesson:${mSlot.date}_${mSlot.slotNo}`);
        cardEl.addEventListener('click', () => {
          if (q.length >= 2) addRecentSearch(q);
        });
        if (!suppressEntryStagger && !shouldAnimateReflow && i < 8) {
          cardEl.classList.add('ios-stagger-item');
          cardEl.style.setProperty('--stagger-delay', `${searchBaseDelay + i * 24}ms`);
        }
        firstFrag.appendChild(cardEl);
      }
      resultsContainer.appendChild(firstFrag);

      if (lessonMatches.length > FIRST_BATCH) {
        let cursor = FIRST_BATCH;
        const sentinel = document.createElement('div');
        sentinel.id = 'searchLazySentinel';
        sentinel.setAttribute('aria-hidden', 'true');
        sentinel.style.cssText = 'height:1px;width:100%;pointer-events:none;';
        resultsContainer.appendChild(sentinel);

        const loadMoreIfNeeded = () => {
          if (seq !== searchRenderSeq || state.activeTab !== 'search') return;
          if (cursor >= lessonMatches.length) {
            teardownSearchLazyLoader();
            if (sentinel.parentNode) sentinel.remove();
            return;
          }
          const end = Math.min(cursor + SCROLL_BATCH, lessonMatches.length);
          const frag = document.createDocumentFragment();
          for (let i = cursor; i < end; i++) {
            frag.appendChild(createSlotCardElement(lessonMatches[i], { showDayFooter: true }));
          }
          if (sentinel.parentNode === resultsContainer) {
            resultsContainer.insertBefore(frag, sentinel);
          } else {
            resultsContainer.appendChild(frag);
          }
          cursor = end;
          if (cursor >= lessonMatches.length) {
            teardownSearchLazyLoader();
            if (sentinel.parentNode) sentinel.remove();
          }
        };

        const checkNearBottom = () => {
          if (seq !== searchRenderSeq || state.activeTab !== 'search' || cursor >= lessonMatches.length) return;
          const rect = sentinel.getBoundingClientRect();
          if (rect.top <= window.innerHeight + 1150) {
            loadMoreIfNeeded();
          }
        };

        if (typeof IntersectionObserver !== 'undefined') {
          searchLazyObserver = new IntersectionObserver(
            (entries) => {
              if (entries.some((e) => e.isIntersecting)) {
                loadMoreIfNeeded();
              }
            },
            { rootMargin: '1150px 0px' }
          );
          searchLazyObserver.observe(sentinel);
        }

        let scrollTicking = false;
        searchLazyScrollHandler = () => {
          if (scrollTicking) return;
          scrollTicking = true;
          requestAnimationFrame(() => {
            scrollTicking = false;
            checkNearBottom();
          });
        };
        window.addEventListener('scroll', searchLazyScrollHandler, { passive: true });
      }
    }

    // Render Cafeteria Menus (always pinned at the very bottom of search results)
    if (showSpotlightExtras && (activeCat === 'all' || activeCat === 'food') && foodMatches.length > 0) {
      renderedAnything = true;
      appendSectionHeader(isEn ? 'Cafeteria Menus' : 'Yemekhane Menüleri', foodMatches.length, 'food');
      const limit = activeCat === 'all' ? 4 : 40;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < Math.min(limit, foodMatches.length); i++) {
        const fm = foodMatches[i];
        const preview = (q ? fm.dishes : fm.allDishes).slice(0, 3).join(' • ');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ios-glass spotlight-card';
        btn.setAttribute('data-search-key', `food:${fm.iso}`);
        btn.innerHTML = `
          <span class="spotlight-card-icon vibrant-tone-amber">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 14h18M5 14a7 7 0 0114 0M12 4v3"></path></svg>
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(fm.dateLbl)}</p>
              ${fm.totalKcal > 0 ? `<span class="text-[10px] font-bold text-amber-600 dark:text-amber-300 tabular-nums shrink-0">${fm.totalKcal} kcal</span>` : ''}
            </div>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(preview)}</p>
          </div>
        `;
        btn.addEventListener('click', () => {
          triggerHaptic('selection');
          if (q.length >= 2) addRecentSearch(q);
          state.foodDateISO = fm.iso;
          state.foodViewMode = 'daily';
          switchTab('food', true);
        });
        frag.appendChild(btn);
      }
      resultsContainer.appendChild(frag);
    }

    if (!renderedAnything) {
      const emptyMsg =
        !q && activeCat === 'notes'
          ? (isEn ? 'You have not saved any lesson notes yet.' : 'Henüz kayıtlı ders notun bulunmuyor.')
          : !q && activeCat === 'food'
            ? (isEn ? 'Open the Dining tab first to cache menus for Spotlight search.' : 'Yemekhane menülerini aramak için önce Yemekhane sekmesini açın.')
            : loc.searchNoResults;
      resultsContainer.innerHTML = `<div class="ios-glass search-reflow-in rounded-3xl p-6 text-center text-xs text-slate-500">${escapeHtml(emptyMsg)}</div>`;
      return;
    }

    if (shouldAnimateReflow && prevSearchRects.size > 0) {
      const vh = window.innerHeight || 800;
      const cards = resultsContainer.querySelectorAll<HTMLElement>('[data-search-key]');
      let enterIdx = 0;
      cards.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.top > vh + 140 || r.bottom < -60) return;
        const key = el.getAttribute('data-search-key') || '';
        const prevRect = prevSearchRects.get(key);
        if (prevRect && typeof el.animate === 'function') {
          const dx = prevRect.left - r.left;
          const dy = prevRect.top - r.top;
          if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
            el.animate(
              [
                { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
                { transform: 'translate3d(0, 0, 0)' },
              ],
              {
                duration: 300,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }
            );
          }
        } else if (!prevRect && enterIdx < 14) {
          el.style.setProperty('--search-enter-delay', `${enterIdx * 18}ms`);
          el.classList.add('search-reflow-in');
          enterIdx += 1;
        }
      });
    }
  }

  // ==================== INFO VIEW ====================
  function renderInfoView() {
    const days = getScheduleDays();
    const loc = I18N[state.lang];
    const examsContainer = document.getElementById('examsListContainer');
    const countdownBanner = document.getElementById('examCountdownBanner');
    if (!examsContainer) return;
    examsContainer.innerHTML = '';

    const toMinutes = (t) => {
      const m = String(t || '').match(/(\d{1,2})[.:](\d{2})/);
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };

    const activeProg = state.lang === 'en' ? 'en' : 'tr';
    const isEn = state.lang === 'en';
    const mergedExams = [];
    for (const day of days) {
      for (const slot of day.slots) {
        const codeUpper = (slot.code || '').toUpperCase();
        const titleText = String(slot.title || '').trim();
        const isEvaluation =
          codeUpper === 'DEĞERLENDİRME' ||
          /DEĞERLENDİRME|EVALUATION/i.test(titleText);
        const isExam =
          !isEvaluation &&
          (codeUpper === 'SINAV' ||
            codeUpper === 'EXAM' ||
            /SINAV|\bEXAMS?\b|\bQUIZ\b/i.test(titleText));
        if (isExam) {
          const titleKey = titleText.toLocaleUpperCase(isEn ? 'en-US' : 'tr-TR');
          const parts = String(slot.time || '').split('-').map((p) => p.trim());
          const startTime = parts[0] || '';
          const endTime = parts[1] || '';

          const existing = mergedExams.find(
            (item) => item.date === day.date && item.titleKey === titleKey
          );

          if (existing) {
            const sMin = toMinutes(startTime);
            const eMin = toMinutes(endTime);
            const curSMin = toMinutes(existing.startTime);
            const curEMin = toMinutes(existing.endTime);
            if (sMin !== null && (curSMin === null || sMin < curSMin)) {
              existing.startTime = startTime;
            }
            if (eMin !== null && (curEMin === null || eMin > curEMin)) {
              existing.endTime = endTime;
            }
          } else {
            mergedExams.push({
              date: day.date,
              hasScheduleDay: true,
              title: titleText,
              titleKey,
              startTime,
              endTime,
              rawTime: String(slot.time || '').trim(),
              note: '',
              managed: false,
            });
          }
        }
      }
    }

    // Merge Admin-managed exam countdowns
    const customExams = (Array.isArray(managedExamsList) ? managedExamsList : []).filter(
      (ex) =>
        ex &&
        (!ex.targetProg || ex.targetProg === activeProg) &&
        !/DEĞERLENDİRME|EVALUATION/i.test(ex.title || '')
    );
    customExams.forEach((ex) => {
      const parts = String(ex.time || '').split('-').map((p) => p.trim());
      const tKey = String(ex.title || '').trim().toLocaleUpperCase(isEn ? 'en-US' : 'tr-TR');
      const existing = mergedExams.find((m) => {
        if (m.titleKey !== tKey) return false;
        if (m.date === ex.date) return true;
        const dtM = parseDMY(m.date);
        const dtEx = parseDMY(ex.date);
        return dtM && dtEx && dtM.getTime() === dtEx.getTime();
      });
      if (existing) {
        if (ex.time) {
          existing.startTime = parts[0] || '';
          existing.endTime = parts[1] || '';
          existing.rawTime = ex.time;
        }
        if (ex.note) existing.note = ex.note;
        existing.managed = true;
        existing.examId = ex.id || '';
        existing.targetProg = ex.targetProg || '';
      } else {
        mergedExams.push({
          date: ex.date,
          hasScheduleDay: days.some((d) => d.date === ex.date),
          title: ex.title,
          titleKey: tKey,
          startTime: parts[0] || '',
          endTime: parts[1] || '',
          rawTime: ex.time || '',
          note: ex.note || '',
          managed: true,
          examId: ex.id || '',
          targetProg: ex.targetProg || '',
        });
      }
    });

    const parseExamTargetMs = (item) => {
      if (!item) return null;
      const dt = parseDMY(item.date);
      if (!dt || isNaN(dt.getTime())) return null;
      const tMatch = String(item.startTime || item.rawTime || '09:00').match(/(\d{1,2})[.:](\d{2})/);
      const hh = tMatch ? Number(tMatch[1]) : 9;
      const mm = tMatch ? Number(tMatch[2]) : 0;
      return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), hh, mm, 0, 0).getTime();
    };

    mergedExams.sort((a, b) => {
      const tA = parseExamTargetMs(a) ?? (parseDMY(a.date)?.getTime() ?? 0);
      const tB = parseExamTargetMs(b) ?? (parseDMY(b.date)?.getTime() ?? 0);
      if (tA !== tB) return tA - tB;
      return (a.startTime || '').localeCompare(b.startTime || '');
    });

    if (countdownBanner) {
      countdownBanner.classList.add('hidden');
      countdownBanner.innerHTML = '';
      delete countdownBanner.dataset.targetMs;
    }

    const nowMs = Date.now();
    const examBaseDelay = isTabSwitchRender ? 85 : 0;
    mergedExams.forEach((item, examIdx) => {
      const rawTimeClean = String(item.rawTime || '').replace(/-/g, '\u2011').replace(/\s+/g, '\u00A0');
      const timeFormatted = item.startTime && item.endTime
        ? `${item.startTime}\u00A0\u2011\u00A0${item.endTime}`
        : rawTimeClean;
      const targetMs = parseExamTargetMs(item);
      let countdownTag = '';
      if (targetMs !== null && targetMs > nowMs) {
        const daysLeft = Math.ceil((targetMs - nowMs) / (24 * 60 * 60 * 1000));
        countdownTag = daysLeft <= 1
          ? (isEn ? 'Soon' : 'Yakın')
          : (isEn ? `${daysLeft}d` : `${daysLeft} gün`);
      }
      const row = document.createElement('div');
      row.className = `${suppressEntryStagger ? '' : 'ios-stagger-item '}ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2`;
      if (!suppressEntryStagger) {
        row.style.setProperty('--stagger-delay', `${examBaseDelay + Math.min(examIdx, 8) * 28}ms`);
      }
      const isUpcomingExam = Boolean(targetMs !== null && targetMs > nowMs);
      const examRemKey = `exam:${item.date}|${item.titleKey}`;
      const hasExamRem = Boolean((window as any).__INONU_REMINDERS__?.hasReminderForKey?.(examRemKey));
      row.innerHTML = `
        <div class="min-w-0 flex-1 pr-1.5">
          <p class="text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums flex items-center flex-wrap gap-x-1.5 gap-y-0.5">
            <span>${escapeHtml(formatDateLong(item.date))}</span>
            ${timeFormatted ? `<span class="inline-flex items-center gap-1 whitespace-nowrap shrink-0 opacity-95"><span class="opacity-60">•</span><span>${escapeHtml(timeFormatted)}</span></span>` : ''}
          </p>
          <p class="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate mt-0.5">${escapeHtml(item.title)}</p>
          ${item.note ? `<p class="text-[11px] font-medium text-amber-700 dark:text-amber-300 mt-0.5 leading-snug">${escapeHtml(item.note)}</p>` : ''}
        </div>
        <div class="shrink-0 flex items-center justify-end gap-1.5 ml-2">
          ${countdownTag ? `<span class="px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">${escapeHtml(countdownTag)}</span>` : ''}
          ${isUpcomingExam ? `<button type="button" data-reminder-key="${escapeHtml(examRemKey)}" class="btn-exam-reminder ios-press touch-target-44 w-7 h-7 rounded-full flex items-center justify-center transition ${hasExamRem ? 'bg-blue-500/18 text-blue-600 dark:text-blue-400' : 'bg-slate-500/10 hover:bg-slate-500/18 text-slate-500 dark:text-slate-300'}" aria-label="${isEn ? 'Set exam reminder' : 'Sınav hatırlatıcısı kur'}" title="${isEn ? 'Set exam reminder' : 'Hatırlatıcı kur'}"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"></path></svg></button>` : ''}
          <button type="button" class="btn-exam-open ios-press shrink-0 min-w-[44px] px-2.5 py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 active:scale-95 text-blue-600 dark:text-blue-400 text-xs font-semibold text-center transition">
            ${loc.openBtn}
          </button>
        </div>
      `;
      const examRemBtnEl = row.querySelector<HTMLButtonElement>('.btn-exam-reminder');
      if (examRemBtnEl) {
        examRemBtnEl.addEventListener('click', (e) => {
          e.stopPropagation();
          triggerHaptic('selection');
          (window as any).__INONU_REMINDERS__?.openExamReminderPicker?.(
            {
              key: examRemKey,
              title: item.title,
              date: item.date,
              time: item.startTime || item.rawTime || '09:00',
              targetMs,
            },
            examRemBtnEl,
          );
        });
      }
      const openBtnEl = row.querySelector('.btn-exam-open');
      if (openBtnEl) {
        openBtnEl.addEventListener('click', (e) => {
          e.stopPropagation();
          state.selectedDate = item.date;
          switchTab('daily');
        });
      }
      if (getActiveAuthSession()?.isAdmin || canAccessAdminTab('exams')) {
        bindAdminLongPress(row, () => openAdminExamQuickModal(item));
      }
      examsContainer.appendChild(row);
    });
    renderScoreCalculator(false);
  }

  // ==================== KURUL & GEÇME HESAPLAYICI ====================
  function clampCalcNum(v: number, min: number, max: number): number {
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function parseCalcOptional(raw: string, min: number, max: number): number | null {
    const trimmed = String(raw || '').replace(/,/g, '.').trim();
    if (!trimmed) return null;
    const parsed = parseFloat(trimmed);
    return Number.isFinite(parsed) ? clampCalcNum(parsed, min, max) : null;
  }

  function computeCurrentCommitteeScore(liveOverrides?: {
    mbu?: number;
    ara?: number;
    teorik?: number;
    pratik?: number;
  }): {
    mbuPts: number;
    araPts: number;
    teorikPts: number;
    pratikPts: number;
    total: number;
    formula: ReturnType<typeof getScoreFormula>;
  } {
    const formula = getScoreFormula();
    const mbuVal = clampCalcNum(Number(liveOverrides?.mbu ?? state.calcMbu ?? 4), 0, formula.mbuWeight);
    const araVal = clampCalcNum(Number(liveOverrides?.ara ?? state.calcAra ?? 80), 0, 100);
    const teorikVal = clampCalcNum(Number(liveOverrides?.teorik ?? state.calcTeorik ?? 80), 0, formula.teorikQuestions);
    const pratikVal = clampCalcNum(Number(liveOverrides?.pratik ?? state.calcPratik ?? 4), 0, formula.pratikWeight);

    const mbuPts = mbuVal;
    const araPts = (araVal / 100) * formula.araWeight;
    const teorikPts = (teorikVal / Math.max(1, formula.teorikQuestions)) * formula.teorikWeight;
    const pratikPts = pratikVal;
    const total = Math.round((mbuPts + araPts + teorikPts + pratikPts) * 100) / 100;
    return { mbuPts, araPts, teorikPts, pratikPts, total, formula };
  }

  function syncCalculatorInputsFromState(forceAll = false): void {
    const formula = getScoreFormula();
    const mbuEl = document.getElementById('inpMbuKatilim') as HTMLInputElement | null;
    const araEl = document.getElementById('inpAraSinav') as HTMLInputElement | null;
    const teorikEl = document.getElementById('inpTeorikSinav') as HTMLInputElement | null;
    const pratikEl = document.getElementById('inpPratikSinav') as HTMLInputElement | null;
    const ortEl = document.getElementById('inpKurulOrt') as HTMLInputElement | null;
    const hedefEl = document.getElementById('inpHedefYil') as HTMLInputElement | null;

    if (mbuEl) {
      mbuEl.max = String(formula.mbuWeight);
      if (forceAll || document.activeElement !== mbuEl) {
        mbuEl.value = String(clampCalcNum(Number(state.calcMbu ?? 4), 0, formula.mbuWeight));
      }
    }
    if (araEl && (forceAll || document.activeElement !== araEl)) {
      araEl.value = String(clampCalcNum(Number(state.calcAra ?? 80), 0, 100));
    }
    if (teorikEl) {
      teorikEl.max = String(formula.teorikQuestions);
      if (forceAll || document.activeElement !== teorikEl) {
        teorikEl.value = String(clampCalcNum(Number(state.calcTeorik ?? 80), 0, formula.teorikQuestions));
      }
    }
    if (pratikEl) {
      pratikEl.max = String(formula.pratikWeight);
      if (forceAll || document.activeElement !== pratikEl) {
        pratikEl.value = String(clampCalcNum(Number(state.calcPratik ?? 4), 0, formula.pratikWeight));
      }
    }
    if (ortEl && state.calcKurulOrt !== null && (forceAll || document.activeElement !== ortEl)) {
      ortEl.value = clampCalcNum(Number(state.calcKurulOrt), 0, 100).toFixed(2);
    }
    if (hedefEl && (forceAll || document.activeElement !== hedefEl)) {
      hedefEl.value = String(clampCalcNum(Number(state.calcHedefYil ?? formula.passThreshold), 0, 100));
    }
  }

  function renderScoreCalculator(fromManualKurulOrt = false): void {
    const cardEl = document.getElementById('scoreCalcCard');
    if (!cardEl) return;
    const toggles = getModuleToggles();
    cardEl.classList.toggle('hidden', toggles.scoreCalc === false);
    if (toggles.scoreCalc === false) return;

    const loc = I18N[state.lang];
    const isEn = state.lang === 'en';
    const mbuEl = document.getElementById('inpMbuKatilim') as HTMLInputElement | null;
    const araEl = document.getElementById('inpAraSinav') as HTMLInputElement | null;
    const teorikEl = document.getElementById('inpTeorikSinav') as HTMLInputElement | null;
    const pratikEl = document.getElementById('inpPratikSinav') as HTMLInputElement | null;
    const ortEl = document.getElementById('inpKurulOrt') as HTMLInputElement | null;
    const hedefEl = document.getElementById('inpHedefYil') as HTMLInputElement | null;
    const outTotal = document.getElementById('outKurulNotu');
    const hintEl = document.getElementById('calcKurulHint');
    const btnSync = document.getElementById('btnSyncKurulOrt');
    const finalBox = document.getElementById('finalNeedBox');
    if (!mbuEl || !araEl || !teorikEl || !pratikEl || !ortEl || !hedefEl || !outTotal || !hintEl || !btnSync || !finalBox) {
      return;
    }

    const formula = getScoreFormula();
    const parsedMbu = parseCalcOptional(mbuEl.value, 0, formula.mbuWeight);
    const parsedAra = parseCalcOptional(araEl.value, 0, 100);
    const parsedTeorik = parseCalcOptional(teorikEl.value, 0, formula.teorikQuestions);
    const parsedPratik = parseCalcOptional(pratikEl.value, 0, formula.pratikWeight);

    if (parsedMbu !== null) {
      state.calcMbu = parsedMbu;
      saveStore('calcMbu', parsedMbu);
    }
    if (parsedAra !== null) {
      state.calcAra = parsedAra;
      saveStore('calcAra', parsedAra);
    }
    if (parsedTeorik !== null) {
      state.calcTeorik = parsedTeorik;
      saveStore('calcTeorik', parsedTeorik);
    }
    if (parsedPratik !== null) {
      state.calcPratik = parsedPratik;
      saveStore('calcPratik', parsedPratik);
    }

    // Update formula labels only if admin customized weights
    const lblMbu = document.getElementById('lblMbuKatilim');
    const lblPratik = document.getElementById('lblPratikSinav');
    const lblAra = document.getElementById('lblAraSinav');
    const lblTeorik = document.getElementById('lblTeorikSinav');
    const lblKurulOrt = document.getElementById('lblKurullarOrt');
    if (lblMbu && formula.mbuWeight !== 4) {
      lblMbu.textContent = isEn ? `PSP Attendance (${formula.mbuWeight} P.)` : `MBU Katılım (${formula.mbuWeight} P.)`;
    }
    if (lblPratik && formula.pratikWeight !== 4) {
      lblPratik.textContent = isEn ? `Practical Exam (${formula.pratikWeight} P.)` : `Pratik Sınav (${formula.pratikWeight} P.)`;
    }
    if (lblAra && formula.araWeight !== 13.8) {
      lblAra.textContent = isEn ? `Midterm (${formula.araWeight} P.)` : `Ara Sınav (${formula.araWeight} P.)`;
    }
    if (lblTeorik && (formula.teorikQuestions !== 109 || formula.teorikWeight !== 78.2)) {
      lblTeorik.textContent = isEn
        ? `Theoretical Exam (${formula.teorikQuestions} Q / ${formula.teorikWeight} P.)`
        : `Teorik Sınav (${formula.teorikQuestions} Soru / ${formula.teorikWeight} P.)`;
    }
    if (lblKurulOrt && Math.round(formula.kurulRatio * 100) !== 60) {
      lblKurulOrt.textContent = isEn
        ? `Committees Avg. (%${Math.round(formula.kurulRatio * 100)})`
        : `Kurullar Ort. (%${Math.round(formula.kurulRatio * 100)})`;
    }

    const { mbuPts, araPts, pratikPts, total } = computeCurrentCommitteeScore({
      mbu: parsedMbu !== null ? parsedMbu : mbuEl.value.trim() === '' ? 0 : undefined,
      ara: parsedAra !== null ? parsedAra : araEl.value.trim() === '' ? 0 : undefined,
      teorik: parsedTeorik !== null ? parsedTeorik : teorikEl.value.trim() === '' ? 0 : undefined,
      pratik: parsedPratik !== null ? parsedPratik : pratikEl.value.trim() === '' ? 0 : undefined,
    });
    const totalStr = total.toFixed(2);
    fxRollText(outTotal, totalStr);

    const fixedPts = mbuPts + araPts + pratikPts;
    const neededPts = formula.passThreshold - fixedPts;
    if (neededPts <= 0) {
      hintEl.textContent = loc.calcKurulHintPassed;
    } else {
      const reqKurulSonu = (neededPts / Math.max(0.01, formula.teorikWeight)) * 100;
      if (reqKurulSonu > 100) {
        hintEl.textContent = loc.calcKurulHintImpossible;
      } else {
        hintEl.textContent = loc.calcKurulHintNeeded(reqKurulSonu.toFixed(1));
      }
    }

    if (!fromManualKurulOrt && state.calcKurulOrt === null) {
      if (document.activeElement !== ortEl) ortEl.value = totalStr;
    } else if (!fromManualKurulOrt && ortEl.value === '' && state.calcKurulOrt !== null) {
      ortEl.value = Number(state.calcKurulOrt).toFixed(2);
    }

    const parsedKurulOrt = parseCalcOptional(ortEl.value, 0, 100);
    const parsedHedef = parseCalcOptional(hedefEl.value, 0, 100);
    const kurulOrt = parsedKurulOrt !== null
      ? parsedKurulOrt
      : (state.calcKurulOrt !== null ? clampCalcNum(Number(state.calcKurulOrt), 0, 100) : total);
    const hedef = parsedHedef !== null
      ? parsedHedef
      : clampCalcNum(Number(state.calcHedefYil ?? formula.passThreshold), 0, 100);

    if (parsedHedef !== null) {
      state.calcHedefYil = hedef;
      saveStore('calcHedefYil', hedef);
    }

    if (state.calcKurulOrt !== null) {
      btnSync.classList.remove('hidden');
    } else {
      btnSync.classList.add('hidden');
    }

    const reqFinal = (hedef - kurulOrt * formula.kurulRatio) / Math.max(0.01, formula.finalRatio);
    const projAt50 = (kurulOrt * formula.kurulRatio + formula.finalMinPass * formula.finalRatio).toFixed(2);

    finalBox.classList.remove('calc-status-pass', 'calc-status-warn', 'calc-status-fail');
    if (reqFinal <= formula.finalMinPass) {
      finalBox.classList.add('calc-status-pass');
      finalBox.textContent = loc.finalStatusEasy(Math.max(0, reqFinal).toFixed(1), projAt50);
    } else if (reqFinal <= 100) {
      finalBox.classList.add(reqFinal <= 75 ? 'calc-status-pass' : 'calc-status-warn');
      finalBox.textContent = loc.finalStatusNeed(reqFinal.toFixed(1), hedef.toFixed(0));
    } else {
      finalBox.classList.add('calc-status-fail');
      finalBox.textContent = loc.finalStatusHard(reqFinal.toFixed(1), hedef.toFixed(0));
    }
  }

  let scoreCalcEventsBound = false;
  function bindScoreCalculatorEvents(): void {
    if (scoreCalcEventsBound) return;
    scoreCalcEventsBound = true;

    syncCalculatorInputsFromState(true);
    renderScoreCalculator(false);

    const inpMbu = document.getElementById('inpMbuKatilim') as HTMLInputElement | null;
    const inpAra = document.getElementById('inpAraSinav') as HTMLInputElement | null;
    const inpTeorik = document.getElementById('inpTeorikSinav') as HTMLInputElement | null;
    const inpPratik = document.getElementById('inpPratikSinav') as HTMLInputElement | null;
    const inpOrt = document.getElementById('inpKurulOrt') as HTMLInputElement | null;
    const inpHedef = document.getElementById('inpHedefYil') as HTMLInputElement | null;
    const btnSync = document.getElementById('btnSyncKurulOrt');

    const bindLiveInput = (el: HTMLInputElement | null, cb: () => void) => {
      if (!el) return;
      el.addEventListener('input', cb);
      el.addEventListener('change', cb);
    };

    bindLiveInput(inpMbu, () => renderScoreCalculator(false));
    bindLiveInput(inpAra, () => renderScoreCalculator(false));
    bindLiveInput(inpTeorik, () => renderScoreCalculator(false));
    bindLiveInput(inpPratik, () => renderScoreCalculator(false));
    bindLiveInput(inpHedef, () => renderScoreCalculator(true));
    bindLiveInput(inpOrt, () => {
      if (!inpOrt) return;
      const v = parseCalcOptional(inpOrt.value, 0, 100);
      state.calcKurulOrt = v;
      saveStore('calcKurulOrt', v);
      renderScoreCalculator(v !== null);
    });
    if (btnSync) {
      btnSync.addEventListener('click', () => {
        state.calcKurulOrt = null;
        saveStore('calcKurulOrt', null);
        triggerHaptic('selection');
        renderScoreCalculator(false);
      });
    }
  }

  // ==================== FOOD / CAFETERIA VIEW (LIVE) ====================
  const INONU_PANEL_BASE = 'https://panel.inonu.edu.tr/';
  let foodFetchSeq = 0;
  let foodAnnouncementsLoaded = false;

  function formatISODate(dt) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseISODate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function isoToDMY(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}.${m}.${y}`;
  }

  function shiftISODate(iso, deltaDays) {
    const dt = parseISODate(iso);
    dt.setDate(dt.getDate() + deltaDays);
    return formatISODate(dt);
  }

  const FOOD_CACHE_MAX_ENTRIES = 90;
  let serverFoodProxySkipUntil = 0;

  function parseFoodJsonArray(rawText: string): any[] | null {
    if (!rawText || typeof rawText !== 'string') return null;
    const trimmed = rawText.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object' && typeof (parsed as any).contents === 'string') {
        const inner = JSON.parse((parsed as any).contents.trim());
        if (Array.isArray(inner)) return inner;
      }
    } catch {}
    return null;
  }

  function getFoodCacheMap() {
    return loadStore('food_cache_v1', {});
  }

  function setFoodCacheForDate(iso, items) {
    if (!iso || !Array.isArray(items)) return;
    const cache = getFoodCacheMap();
    const prev = cache[iso];
    // Never overwrite a previously saved valid menu with an empty array
    if (items.length === 0 && prev && Array.isArray(prev.items) && prev.items.length > 0) {
      return;
    }
    cache[iso] = { items, ts: Date.now() };
    const keys = Object.keys(cache);
    if (keys.length > FOOD_CACHE_MAX_ENTRIES) {
      // Evict empty entries first, then oldest entries so fetched daily & weekly menus stay saved
      keys.sort((a, b) => {
        const aHas = Array.isArray(cache[a]?.items) && cache[a].items.length > 0 ? 1 : 0;
        const bHas = Array.isArray(cache[b]?.items) && cache[b].items.length > 0 ? 1 : 0;
        if (aHas !== bHas) return aHas - bHas;
        return (cache[a]?.ts || 0) - (cache[b]?.ts || 0);
      });
      for (let i = 0; i < keys.length - FOOD_CACHE_MAX_ENTRIES; i++) {
        delete cache[keys[i]];
      }
    }
    saveStore('food_cache_v1', cache);
  }

  function getWeekdaysForISO(iso) {
    const dt = parseISODate(iso);
    const dayOfWeek = dt.getDay();
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(dt);
    monday.setDate(dt.getDate() + diffToMon);
    const result = [];
    for (let i = 0; i < 5; i++) {
      const cur = new Date(monday);
      cur.setDate(monday.getDate() + i);
      result.push({ dateObj: cur, iso: formatISODate(cur) });
    }
    return result;
  }

  function formatFoodWeekRange(weekdays) {
    const loc = I18N[state.lang];
    const mon = weekdays[0].dateObj;
    const fri = weekdays[4].dateObj;
    if (mon.getMonth() === fri.getMonth()) {
      return `${mon.getDate()} - ${fri.getDate()} ${loc.months[mon.getMonth()]} ${fri.getFullYear()}`;
    }
    return `${mon.getDate()} ${loc.monthsShort[mon.getMonth()]} - ${fri.getDate()} ${loc.monthsShort[fri.getMonth()]} ${fri.getFullYear()}`;
  }

  function getFoodWeekRelativeLabel(mondayDateObj) {
    const loc = I18N[state.lang];
    const todayMon = getWeekdaysForISO(formatISODate(getTodayDateObj()))[0].dateObj;
    const diffWeeks = Math.round((mondayDateObj - todayMon) / (1000 * 60 * 60 * 24 * 7));
    if (diffWeeks === 0) return loc.foodThisWeek;
    if (diffWeeks === 1) return loc.foodNextWeek;
    if (diffWeeks === -1) return loc.foodPrevWeek;
    return loc.foodOtherWeek;
  }

  async function fetchFoodFromUrl(url: string, timeoutMs = 6000): Promise<any[] | null> {
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(tid);
      if (!res.ok) return null;
      const text = await res.text();
      return parseFoodJsonArray(text);
    } catch {
      clearTimeout(tid);
      return null;
    }
  }

  async function fetchFoodViaPublicProxies(targetUrl: string): Promise<any[] | null> {
    const proxyUrls = [
      `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
      `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(targetUrl)}`,
      `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
    ];
    return new Promise((resolve) => {
      let settled = false;
      let remaining = proxyUrls.length;
      let emptyFallback: any[] | null = null;
      proxyUrls.forEach((pUrl) => {
        fetchFoodFromUrl(pUrl, 6000)
          .then((arr) => {
            if (settled) return;
            if (Array.isArray(arr)) {
              if (arr.length > 0) {
                settled = true;
                resolve(arr);
                return;
              }
              if (emptyFallback === null) emptyFallback = arr;
            }
          })
          .finally(() => {
            remaining -= 1;
            if (!settled && remaining <= 0) {
              settled = true;
              resolve(emptyFallback);
            }
          });
      });
    });
  }

  async function fetchFoodDay(iso) {
    const authApi = window.__INONU_AUTH__;
    const isStatic = authApi && typeof authApi.isStaticDeployment === 'function'
      ? await authApi.isStaticDeployment()
      : false;

    const targetUrl = `${INONU_PANEL_BASE}servlet/food?type=list&date=${encodeURIComponent(iso)}`;

    // Tier 1: Same-origin API proxy (when backend can reach panel.inonu.edu.tr)
    if (!isStatic && Date.now() >= serverFoodProxySkipUntil) {
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 4500);
        const res = await fetch(`/api/food?type=list&date=${encodeURIComponent(iso)}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(tid);
        if (res.ok) {
          const srcHeader = (res.headers.get('X-Food-Source') || '').toLowerCase();
          const data = parseFoodJsonArray(await res.text());
          if (Array.isArray(data)) {
            if (data.length > 0 || srcHeader === 'upstream' || srcHeader === 'cache') {
              setFoodCacheForDate(iso, data);
              return data;
            }
          }
        } else if (res.status >= 500) {
          // Backend cannot reach Inonu upstream right now — skip straight to direct fetch for 5 min
          serverFoodProxySkipUntil = Date.now() + 5 * 60 * 1000;
        }
      } catch {
        serverFoodProxySkipUntil = Date.now() + 2 * 60 * 1000;
      }
    }

    // Tier 2: Direct browser fetch from Inonu University panel (CORS simple request, no preflight)
    const directItems = await fetchFoodFromUrl(targetUrl, 6500);
    if (Array.isArray(directItems)) {
      setFoodCacheForDate(iso, directItems);
      return directItems;
    }

    // Tier 3: Free public CORS proxy mirrors (raced in parallel)
    const proxyItems = await fetchFoodViaPublicProxies(targetUrl);
    if (Array.isArray(proxyItems)) {
      setFoodCacheForDate(iso, proxyItems);
      return proxyItems;
    }

    throw new Error(`FOOD_FETCH_FAILED_${iso}`);
  }

  function getFoodImageUrl(item) {
    if (!item || !item.type || !item.path || !item.name || !item.extension) return '';
    const safePath = String(item.path).replace(/^\/+|\/+$/g, '');
    const safeName = String(item.name).trim();
    const rawExt = String(item.extension).trim();
    const extLower = rawExt.toLowerCase();
    if (!safePath || safePath.includes('..') || !/^[a-zA-Z0-9_/-]+$/.test(safePath)) return '';
    if (!/^[a-zA-Z0-9_.-]+$/.test(safeName) || safeName.includes('..')) return '';
    if (!/^(jpg|jpeg|png|webp|gif)$/.test(extLower)) return '';
    return `${INONU_PANEL_BASE}servlet/image/${safePath}/${safeName}_960x540.${rawExt}`;
  }

  function getFoodTypeLabel(typeCode) {
    const loc = I18N[state.lang];
    if (typeCode === 'C') return loc.foodSpecialC;
    if (typeCode === 'D') return loc.foodSpecialD;
    return loc.foodSpecialOther(typeCode);
  }

  let foodCarouselAnchorMonISO = '';

  function getFoodCarouselWeeks(activeIso) {
    const activeMondayIso = getWeekdaysForISO(activeIso)[0].iso;
    if (!foodCarouselAnchorMonISO) {
      foodCarouselAnchorMonISO = activeMondayIso;
    } else {
      const anchorDt = parseISODate(foodCarouselAnchorMonISO);
      const activeDt = parseISODate(activeMondayIso);
      const diffWeeks = Math.round((activeDt - anchorDt) / (1000 * 60 * 60 * 24 * 7));
      if (Math.abs(diffWeeks) > 6) {
        foodCarouselAnchorMonISO = activeMondayIso;
      }
    }
    const baseMon = parseISODate(foodCarouselAnchorMonISO);
    const weeks = [];
    for (let w = -6; w <= 6; w++) {
      const mon = new Date(baseMon);
      mon.setDate(baseMon.getDate() + w * 7);
      weeks.push(getWeekdaysForISO(formatISODate(mon)));
    }
    return weeks;
  }

  function renderFoodWeekCarousel(activeIso) {
    const carousel = document.getElementById('foodWeekCarousel');
    if (!carousel) return;
    const loc = I18N[state.lang];
    const todayIso = formatISODate(getTodayDateObj());
    const activeWeekdays = getWeekdaysForISO(activeIso);
    const activeWeekKey = activeWeekdays[0].iso;

    document.getElementById('foodCarouselWeekIndicator').textContent = `${getFoodWeekRelativeLabel(activeWeekdays[0].dateObj)} • ${formatFoodWeekRange(activeWeekdays)}`;

    const weeks = getFoodCarouselWeeks(activeIso);
    const needsBuild =
      carousel.children.length === 0 ||
      carousel.getAttribute('data-lang') !== state.lang ||
      carousel.getAttribute('data-anchor') !== foodCarouselAnchorMonISO;

    if (needsBuild) {
      carousel.innerHTML = '';
      carousel.setAttribute('data-lang', state.lang);
      carousel.setAttribute('data-anchor', foodCarouselAnchorMonISO);

      weeks.forEach((week) => {
        const slide = document.createElement('div');
        slide.className = 'week-slide w-full shrink-0 snap-center grid grid-cols-5 gap-1.5 px-1.5 py-1 box-border';
        slide.setAttribute('data-week-key', week[0].iso);

        week.forEach(({ dateObj: cur, iso: curIso }) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('data-iso', curIso);
          btn.className = 'food-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none';

          const dShort = document.createElement('span');
          dShort.className = 'text-[10px] font-semibold uppercase tracking-wide opacity-75 leading-tight';
          dShort.textContent = loc.daysShort[cur.getDay()];

          const dNum = document.createElement('span');
          dNum.className = 'text-sm font-bold leading-tight mt-0.5 tabular-nums';
          dNum.textContent = cur.getDate();

          const mShort = document.createElement('span');
          mShort.className = 'text-[9px] font-medium opacity-75 leading-tight';
          mShort.textContent = loc.monthsShort[cur.getMonth()];

          btn.appendChild(dShort);
          btn.appendChild(dNum);
          btn.appendChild(mShort);

          btn.addEventListener('click', () => {
            const prevMon = getWeekdaysForISO(state.foodDateISO || todayIso)[0].iso;
            const clickedMon = getWeekdaysForISO(curIso)[0].iso;
            state.foodDateISO = curIso;
            if (state.foodViewMode === 'weekly' && prevMon === clickedMon) {
              const targetCard = document.getElementById(`foodWeekDay_${curIso}`);
              if (targetCard) {
                targetCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
                return;
              }
            }
            renderFoodView();
          });

          slide.appendChild(btn);
        });

        carousel.appendChild(slide);
      });
    }

    carousel.querySelectorAll('.food-day-btn').forEach((btn) => {
      const curIso = btn.getAttribute('data-iso');
      const isSel = state.foodViewMode === 'daily' && curIso === activeIso;
      const isToday = curIso === todayIso;

      if (isSel) {
        btn.className = 'food-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none bg-blue-600 text-white shadow-sm';
      } else if (isToday) {
        btn.className = 'food-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/35';
      } else {
        btn.className = 'food-day-btn rounded-2xl py-1.5 px-1 flex flex-col items-center justify-center select-none ios-pill-control text-slate-700 dark:text-slate-200 hover:bg-slate-500/15';
      }
    });

    const targetSlideIndex = weeks.findIndex((w) => w[0].iso === activeWeekKey);
    if (targetSlideIndex >= 0 && carousel.clientWidth > 0) {
      const expectedLeft = targetSlideIndex * carousel.clientWidth;
      if (needsBuild || forceInstantCarouselSync) {
        carousel.scrollLeft = expectedLeft;
      } else if (Math.abs(carousel.scrollLeft - expectedLeft) > 8) {
        carousel.scrollTo({ left: expectedLeft, behavior: 'smooth' });
      }
    }
  }

  function setupFoodCarouselScrollIndicator() {
    const carousel = document.getElementById('foodWeekCarousel');
    if (!carousel) return;
    let scrollTimer = null;
    carousel.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const width = carousel.clientWidth;
        if (!width) return;
        const idx = Math.round(carousel.scrollLeft / width);
        const weeks = getFoodCarouselWeeks(state.foodDateISO || formatISODate(getTodayDateObj()));
        if (weeks[idx]) {
          const mon = weeks[idx][0].dateObj;
          document.getElementById('foodCarouselWeekIndicator').textContent = `${getFoodWeekRelativeLabel(mon)} • ${formatFoodWeekRange(weeks[idx])}`;
          if (state.foodViewMode === 'weekly') {
            const curMon = getWeekdaysForISO(state.foodDateISO || formatISODate(getTodayDateObj()))[0].iso;
            if (weeks[idx][0].iso !== curMon) {
              state.foodDateISO = weeks[idx][0].iso;
              renderFoodView();
            }
          }
        }
      }, 90);
    }, { passive: true });
  }

  let foodPhotoZoomCtrl = null;
  let foodPhotoCloseTimer = 0;
  let foodPhotoReturnOriginEl = null;
  let foodPhotoMorphAnim = null;

  function cancelFoodPhotoMorph() {
    if (foodPhotoMorphAnim) {
      try {
        foodPhotoMorphAnim.onfinish = null;
        foodPhotoMorphAnim.cancel();
      } catch {}
      foodPhotoMorphAnim = null;
    }
  }

  function ensureFoodPhotoZoomController() {
    if (foodPhotoZoomCtrl) return foodPhotoZoomCtrl;
    const modal = document.getElementById('foodPhotoModal');
    const stage = document.getElementById('foodPhotoZoomStage');
    const img = document.getElementById('foodPhotoModalImg');
    const resetBtn = document.getElementById('btnResetFoodPhotoZoom');
    if (!modal || !stage || !img) return null;
    foodPhotoZoomCtrl = createFoodPhotoZoomController(modal, stage, img, resetBtn, (viaSwipe) => closeFoodPhotoModal(Boolean(viaSwipe)));
    return foodPhotoZoomCtrl;
  }

  function openFoodPhotoModal(imgUrl, title, _desc, _isoDate, originEl = null, sourcePhotoRect = null) {
    const modal = document.getElementById('foodPhotoModal');
    const img = document.getElementById('foodPhotoModalImg');
    const titleEl = document.getElementById('foodPhotoModalTitle');
    if (!modal || !img) return;

    if (foodPhotoCloseTimer) {
      clearTimeout(foodPhotoCloseTimer);
      foodPhotoCloseTimer = 0;
    }
    cancelFoodPhotoMorph();

    const zoomCtrl = ensureFoodPhotoZoomController();
    foodPhotoReturnOriginEl = originEl || null;
    img.src = imgUrl;
    img.alt = title || '';
    if (titleEl) {
      titleEl.textContent = title || '';
      titleEl.classList.toggle('hidden', !title);
    }

    modal.style.removeProperty('opacity');
    modal.classList.remove('hidden', 'is-open', 'is-zoomed', 'is-chrome-hidden');
    modal.setAttribute('aria-hidden', 'false');
    zoomCtrl?.setOpenState(true);
    syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');

    const playOpenMorph = () => {
      const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const targetRect = img.getBoundingClientRect();
      const canMorph = Boolean(
        !reducedMotion &&
          sourcePhotoRect &&
          sourcePhotoRect.width > 16 &&
          sourcePhotoRect.height > 16 &&
          targetRect.width > 16 &&
          targetRect.height > 16 &&
          typeof img.animate === 'function'
      );

      if (canMorph) {
        const s = Math.max(0.18, Math.min(1.15, sourcePhotoRect.width / targetRect.width));
        const dx = sourcePhotoRect.left + sourcePhotoRect.width / 2 - (targetRect.left + targetRect.width / 2);
        const dy = sourcePhotoRect.top + sourcePhotoRect.height / 2 - (targetRect.top + targetRect.height / 2);
        foodPhotoMorphAnim = img.animate(
          [
            {
              transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${s.toFixed(4)}, ${s.toFixed(4)})`,
              borderRadius: '20px 20px 0px 0px',
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1, 1)',
              borderRadius: '14px',
            },
          ],
          {
            duration: 390,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        );
        foodPhotoMorphAnim.onfinish = () => {
          foodPhotoMorphAnim = null;
        };
      } else if (!reducedMotion && typeof img.animate === 'function') {
        foodPhotoMorphAnim = img.animate(
          [
            { transform: 'scale(0.92)', opacity: 0.7 },
            { transform: 'scale(1)', opacity: 1 },
          ],
          {
            duration: 300,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        );
        foodPhotoMorphAnim.onfinish = () => {
          foodPhotoMorphAnim = null;
        };
      }

      requestAnimationFrame(() => {
        modal.classList.add('is-open');
      });
    };

    if (img.complete && img.naturalWidth > 0) {
      playOpenMorph();
    } else {
      let played = false;
      const runOnce = () => {
        if (played) return;
        played = true;
        playOpenMorph();
      };
      img.addEventListener('load', runOnce, { once: true });
      window.setTimeout(runOnce, 90);
    }
  }

  function closeFoodPhotoModal(viaSwipe = false) {
    const modal = document.getElementById('foodPhotoModal');
    const img = document.getElementById('foodPhotoModalImg');
    if (!modal || modal.classList.contains('hidden')) return;
    if (foodPhotoCloseTimer) {
      clearTimeout(foodPhotoCloseTimer);
      foodPhotoCloseTimer = 0;
    }
    cancelFoodPhotoMorph();

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let closeDuration = 260;

    if (img && !reducedMotion && typeof img.animate === 'function') {
      const currentRect = img.getBoundingClientRect();
      if (viaSwipe) {
        closeDuration = 220;
        const currentTransform = getComputedStyle(img).transform;
        const startT = currentTransform && currentTransform !== 'none' ? currentTransform : 'translate3d(0, 0, 0) scale(1)';
        foodPhotoMorphAnim = img.animate(
          [
            { transform: startT, opacity: 1 },
            { transform: 'translate3d(0, 220px, 0) scale(0.86)', opacity: 0 },
          ],
          {
            duration: closeDuration,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards',
          }
        );
      } else {
        const destPhotoEl =
          foodPhotoReturnOriginEl && foodPhotoReturnOriginEl.isConnected
            ? foodPhotoReturnOriginEl.querySelector('img') || foodPhotoReturnOriginEl
            : null;
        const destRect = destPhotoEl ? destPhotoEl.getBoundingClientRect() : null;
        const hasValidDest = Boolean(
          destRect &&
            destRect.width > 16 &&
            destRect.height > 16 &&
            destRect.bottom > -120 &&
            destRect.top < window.innerHeight + 120 &&
            currentRect.width > 16 &&
            currentRect.height > 16
        );
        if (hasValidDest && destRect) {
          closeDuration = 310;
          foodPhotoZoomCtrl?.reset(false);
          const restingRect = img.getBoundingClientRect();
          const startS = Math.max(0.2, Math.min(5, currentRect.width / Math.max(1, restingRect.width)));
          const startDx = currentRect.left + currentRect.width / 2 - (restingRect.left + restingRect.width / 2);
          const startDy = currentRect.top + currentRect.height / 2 - (restingRect.top + restingRect.height / 2);
          const endS = Math.max(0.18, Math.min(1.1, destRect.width / Math.max(1, restingRect.width)));
          const endDx = destRect.left + destRect.width / 2 - (restingRect.left + restingRect.width / 2);
          const endDy = destRect.top + destRect.height / 2 - (restingRect.top + restingRect.height / 2);
          foodPhotoMorphAnim = img.animate(
            [
              {
                transform: `translate3d(${startDx.toFixed(2)}px, ${startDy.toFixed(2)}px, 0) scale(${startS.toFixed(4)}, ${startS.toFixed(4)})`,
                opacity: 1,
                borderRadius: '14px',
              },
              {
                transform: `translate3d(${endDx.toFixed(2)}px, ${endDy.toFixed(2)}px, 0) scale(${endS.toFixed(4)}, ${endS.toFixed(4)})`,
                opacity: 0.15,
                borderRadius: '16px',
              },
            ],
            {
              duration: closeDuration,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              fill: 'forwards',
            }
          );
        }
      }
    }

    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');

    foodPhotoCloseTimer = window.setTimeout(() => {
      foodPhotoCloseTimer = 0;
      cancelFoodPhotoMorph();
      modal.classList.add('hidden');
      modal.classList.remove('is-zoomed', 'is-chrome-hidden');
      modal.style.removeProperty('opacity');
      foodPhotoReturnOriginEl = null;
      foodPhotoZoomCtrl?.setOpenState(false);
      syncModalScrollLock();
    }, closeDuration);
  }

  function createFoodDishCard(item, isoDate = '', animIndex = 0, options: any = {}) {
    const card = document.createElement('div');
    const slideDir = Number(options.slideDir) || 0;
    if (options.skipStagger || suppressEntryStagger) {
      card.className = 'ios-glass rounded-2xl overflow-hidden flex flex-col';
    } else if (slideDir !== 0) {
      card.className = `ios-glass ${slideDir > 0 ? 'day-card-slide-next' : 'day-card-slide-prev'} rounded-2xl overflow-hidden flex flex-col`;
      const baseDelay = Number(options.baseDelay) || 0;
      card.style.setProperty('--slide-delay', `${baseDelay + Math.min(animIndex, 10) * 26}ms`);
    } else {
      card.className = 'ios-glass ios-stagger-item rounded-2xl overflow-hidden flex flex-col';
      const baseDelay = Number(options.baseDelay) || 0;
      card.style.setProperty('--stagger-delay', `${baseDelay + Math.min(animIndex, 10) * 28}ms`);
    }

    const imgWrap = document.createElement('div');
    imgWrap.className = 'relative w-full overflow-hidden bg-slate-200/60 dark:bg-slate-800/60';
    imgWrap.style.aspectRatio = '16 / 10';

    const placeholder = document.createElement('div');
    placeholder.className = 'w-full h-full flex items-center justify-center text-slate-400 dark:text-slate-500';
    placeholder.innerHTML = '<svg class="w-8 h-8 opacity-60" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 14h18M5 14a7 7 0 0114 0M12 4v3m-6 7v2a3 3 0 003 3h6a3 3 0 003-3v-2"></path></svg>';

    const titleStr = (item.food_name || '').trim();
    const descStr = (item.food_desc || '').trim();
    const imgUrl = getFoodImageUrl(item);
    let hasValidPhoto = Boolean(imgUrl);
    let dishImgEl = null;

    if (imgUrl) {
      placeholder.style.display = 'none';
      imgWrap.classList.add('cursor-zoom-in');
      const img = document.createElement('img');
      dishImgEl = img;
      img.src = imgUrl;
      img.alt = titleStr;
      img.loading = 'lazy';
      img.className = 'food-card-img w-full h-full object-cover';
      const markLoaded = () => img.classList.add('is-loaded');
      if (img.complete && img.naturalWidth > 0) {
        markLoaded();
      } else {
        img.addEventListener('load', markLoaded);
      }

      let fallbackAttempt = 0;
      img.addEventListener('error', () => {
        fallbackAttempt++;
        const safePath = String(item.path || '').replace(/^\/+|\/+$/g, '');
        const safeName = String(item.name || '').trim();
        const rawExt = String(item.extension || '').trim();
        const extLower = rawExt.toLowerCase();

        if (fallbackAttempt === 1) {
          // Case fallback: try inverted case (e.g. JPG vs jpg)
          const altExt = rawExt === extLower ? extLower.toUpperCase() : extLower;
          img.src = `${INONU_PANEL_BASE}servlet/image/${safePath}/${safeName}_960x540.${altExt}`;
          return;
        }
        if (fallbackAttempt === 2) {
          // Unresized fallback
          img.src = `${INONU_PANEL_BASE}servlet/image/${safePath}/${safeName}.${rawExt}`;
          return;
        }
        if (fallbackAttempt === 3) {
          // Unresized with inverted case
          const altExt = rawExt === extLower ? extLower.toUpperCase() : extLower;
          img.src = `${INONU_PANEL_BASE}servlet/image/${safePath}/${safeName}.${altExt}`;
          return;
        }
        const isStaticEnv = (() => {
          try {
            return sessionStorage.getItem('inonu_api_backend_static') === '1' || /\.(github\.io|pages\.dev|netlify\.app|vercel\.app)$/i.test(window.location.hostname);
          } catch {
            return false;
          }
        })();
        if (fallbackAttempt === 4 && !isStaticEnv) {
          // Local same-origin proxy fallback
          img.src = `/api/food/image/${safePath}/${safeName}_960x540.${rawExt}`;
          return;
        }

        hasValidPhoto = false;
        imgWrap.classList.remove('cursor-zoom-in');
        img.style.display = 'none';
        placeholder.style.display = 'flex';
      });
      imgWrap.appendChild(img);
    }
    imgWrap.appendChild(placeholder);

    imgWrap.addEventListener('click', (e) => {
      if (e.defaultPrevented || !hasValidPhoto) return;
      const activeSrc = dishImgEl?.currentSrc || dishImgEl?.src || imgUrl || '';
      if (!activeSrc) return;
      triggerHaptic('selection');
      openFoodPhotoModal(activeSrc, titleStr, descStr, isoDate, card, imgWrap.getBoundingClientRect());
    });

    const body = document.createElement('div');
    body.className = 'p-2.5 flex-1 flex flex-col justify-between gap-1';

    const title = document.createElement('h4');
    title.className = 'text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white leading-snug';
    title.textContent = titleStr;
    body.appendChild(title);

    if (descStr) {
      const badge = document.createElement('span');
      badge.className = 'self-start inline-block px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300 text-[10px] font-semibold tabular-nums';
      badge.textContent = descStr;
      body.appendChild(badge);
    }

    card.appendChild(imgWrap);
    card.appendChild(body);

    bindAdminLongPress(card, () => {
      const fDt = parseISODate(isoDate);
      const loc = I18N[state.lang];
      const dateLabel = fDt ? `${fDt.getDate()} ${loc.months[fDt.getMonth()]} ${fDt.getFullYear()}` : isoDate;
      window.__INONU_IOS__?.openFoodDishMenu(
        {
          title: titleStr,
          calories: descStr,
          isoDate,
          dateLabel,
          imageUrl: hasValidPhoto ? (dishImgEl?.currentSrc || dishImgEl?.src || imgUrl || '') : '',
          hasPhoto: hasValidPhoto,
        },
        card
      );
    });

    return card;
  }

  function computeFoodDayStats(items) {
    const regular = items.filter((x) => !x.food_type || x.food_type === 'G');
    const grouped = {};
    items.forEach((x) => {
      if (x.food_type && x.food_type !== 'G') {
        if (!grouped[x.food_type]) grouped[x.food_type] = [];
        grouped[x.food_type].push(x);
      }
    });
    const primaryList = regular.length > 0 ? regular : items;
    let totalKcal = 0;
    primaryList.forEach((x) => {
      const m = String(x.food_desc || '').match(/(\d+)/);
      if (m) totalKcal += parseInt(m[1], 10);
    });
    return { regular, grouped, primaryList, totalKcal };
  }

  function formatFoodCacheTimestamp(ts) {
    const dt = new Date(Number(ts) || Date.now());
    const loc = I18N[state.lang];
    const hh = String(dt.getHours()).padStart(2, '0');
    const mm = String(dt.getMinutes()).padStart(2, '0');
    return `${dt.getDate()} ${loc.monthsShort[dt.getMonth()]} ${hh}:${mm}`;
  }

  function createFoodCachedNoticeBanner(cacheMeta) {
    if (!cacheMeta || !cacheMeta.ts) return null;
    const loc = I18N[state.lang];
    const tsStr = formatFoodCacheTimestamp(cacheMeta.ts);
    let label = loc.foodOfflineCachedLabel(tsStr);
    if (cacheMeta.fallbackIso && cacheMeta.requestedIso && cacheMeta.fallbackIso !== cacheMeta.requestedIso) {
      const fDt = parseISODate(cacheMeta.fallbackIso);
      const dateStr = `${fDt.getDate()} ${loc.monthsShort[fDt.getMonth()]}`;
      label = loc.foodOfflineFallbackDayLabel(dateStr, tsStr);
    }
    const bar = document.createElement('div');
    bar.className = 'mb-2 px-3 py-2 rounded-2xl bg-amber-500/12 border border-amber-500/25 flex items-center gap-2 text-[11px] font-semibold text-amber-800 dark:text-amber-200';
    bar.innerHTML = `<svg class="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg><span class="truncate">${escapeHtml(label)}</span>`;
    return bar;
  }

  function findBestCachedFoodDayFallback(cache, targetIso) {
    if (!cache || typeof cache !== 'object') return null;
    const exact = cache[targetIso];
    if (exact && Array.isArray(exact.items) && exact.items.length > 0) {
      return { iso: targetIso, items: exact.items, ts: Number(exact.ts) || Date.now(), isFallbackDay: false };
    }
    let best = null;
    for (const [iso, entry] of Object.entries(cache)) {
      if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) continue;
      const ts = Number(entry.ts) || 0;
      if (!best || ts > best.ts) {
        best = { iso, items: entry.items, ts, isFallbackDay: iso !== targetIso };
      }
    }
    return best;
  }

  function findBestCachedFoodWeekFallback(cache, weekdays) {
    if (!cache || typeof cache !== 'object') return null;
    const curWeekItems = weekdays.map((w) => {
      const e = cache[w.iso];
      return e && Array.isArray(e.items) ? e.items : [];
    });
    const curWeekHasAny = curWeekItems.some((arr) => arr.length > 0);
    if (curWeekHasAny) {
      const maxTs = weekdays.reduce((acc, w) => Math.max(acc, Number(cache[w.iso] && cache[w.iso].ts) || 0), 0);
      return { weekdays, weekResults: curWeekItems, ts: maxTs || Date.now(), isFallbackWeek: false };
    }
    const latestDay = findBestCachedFoodDayFallback(cache, weekdays[0].iso);
    if (!latestDay) return null;
    const fbWeekdays = getWeekdaysForISO(latestDay.iso);
    const fbWeekItems = fbWeekdays.map((w) => {
      const e = cache[w.iso];
      return e && Array.isArray(e.items) ? e.items : [];
    });
    const maxTs = fbWeekdays.reduce((acc, w) => Math.max(acc, Number(cache[w.iso] && cache[w.iso].ts) || 0), latestDay.ts);
    return { weekdays: fbWeekdays, weekResults: fbWeekItems, ts: maxTs || latestDay.ts, isFallbackWeek: true };
  }

  let activeFoodSlideDir = 0;
  let recentSavedNoteSlotKey = '';
  let recentSavedPdfSlotKey = '';

  function flashButtonSavedMicroFeedback(btn: HTMLButtonElement | null, savedLabel: string, durationMs = 900, onRestore?: () => void) {
    if (!btn) return;
    if ((btn as any)._microRestoreTimer) {
      clearTimeout((btn as any)._microRestoreTimer);
      (btn as any)._microRestoreTimer = null;
    }
    const prevHtml = btn.dataset.microOrigHtml ?? btn.innerHTML;
    btn.dataset.microOrigHtml = prevHtml;
    btn.classList.remove('micro-btn-saved');
    void btn.offsetWidth;
    btn.classList.add('micro-btn-saved');
    btn.innerHTML = `<span class="inline-flex items-center justify-center gap-1.5"><svg class="w-4 h-4 micro-check-svg shrink-0" fill="none" stroke="currentColor" stroke-width="2.7" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg><span>${escapeHtml(savedLabel)}</span></span>`;
    (btn as any)._microRestoreTimer = setTimeout(() => {
      (btn as any)._microRestoreTimer = null;
      btn.classList.remove('micro-btn-saved');
      if (typeof onRestore === 'function') {
        delete btn.dataset.microOrigHtml;
        onRestore();
      } else if (btn.dataset.microOrigHtml !== undefined) {
        btn.innerHTML = btn.dataset.microOrigHtml;
        delete btn.dataset.microOrigHtml;
      }
    }, durationMs);
  }

  function renderFoodItems(items, isoDate, cacheMeta = null, slideDir = 0) {
    const container = document.getElementById('foodMenuContainer');
    const subInfo = document.getElementById('foodSubInfo');
    const loc = I18N[state.lang];
    container.innerHTML = '';

    const noticeBanner = createFoodCachedNoticeBanner(cacheMeta);
    if (noticeBanner) container.appendChild(noticeBanner);

    const cardSlideCls = slideDir > 0 ? 'day-card-slide-next' : (slideDir < 0 ? 'day-card-slide-prev' : '');

    if (!Array.isArray(items) || items.length === 0) {
      container.dataset.foodState = 'empty';
      container.dataset.foodIso = String(isoDate || '');
      subInfo.textContent = loc.foodSourceSub;
      const dt = parseISODate(isoDate);
      const isWeekend = dt.getDay() === 0 || dt.getDay() === 6;

      const emptyBox = document.createElement('div');
      const emptyAnimCls = suppressEntryStagger ? '' : (cardSlideCls ? `${cardSlideCls} ` : 'ios-stagger-item ');
      emptyBox.className = `ios-glass ${emptyAnimCls}rounded-3xl p-6 text-center space-y-2.5`;
      emptyBox.innerHTML = `
        <div class="w-10 h-10 rounded-2xl ios-pill-control mx-auto flex items-center justify-center text-amber-600 dark:text-amber-300">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 14h18M5 14a7 7 0 0114 0M12 4v3m-6 7v2a3 3 0 003 3h6a3 3 0 003-3v-2"></path></svg>
        </div>
        <h3 class="text-sm font-bold text-slate-900 dark:text-white">${escapeHtml(isWeekend ? loc.foodEmptyWeekendTitle : loc.foodEmptyTitle)}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(isWeekend ? loc.foodEmptyWeekendDesc : loc.foodEmptyDesc)}</p>
      `;
      if (isWeekend) {
        const mondayBtn = document.createElement('button');
        mondayBtn.type = 'button';
        mondayBtn.className = 'inline-flex items-center px-3.5 py-1.5 rounded-full bg-blue-600 text-white text-xs font-semibold shadow-sm active:scale-95 transition';
        mondayBtn.textContent = loc.foodGoMonday;
        mondayBtn.addEventListener('click', () => {
          const nextMon = new Date(dt);
          nextMon.setDate(dt.getDate() + (dt.getDay() === 6 ? 2 : 1));
          state.foodDateISO = formatISODate(nextMon);
          renderFoodView();
        });
        emptyBox.appendChild(mondayBtn);
      }
      container.appendChild(emptyBox);
      window.dispatchEvent(new CustomEvent('inonu-food-menu-sync'));
      return;
    }

    container.dataset.foodState = 'ready';
    container.dataset.foodIso = String(isoDate || '');
    const { regular, grouped, primaryList, totalKcal } = computeFoodDayStats(items);
    const statsParts = [loc.foodDishCount(primaryList.length)];
    if (totalKcal > 0) statsParts.push(loc.foodCalorieTotal(totalKcal));
    fxRollText(subInfo, statsParts.join(' • '));

    const foodBaseDelay = isTabSwitchRender ? 45 : 0;
    if (regular.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'space-y-2';
      const hdr = document.createElement('h3');
      const hdrAnimCls = suppressEntryStagger ? '' : (cardSlideCls ? `${cardSlideCls} ` : 'ios-stagger-item ');
      hdr.className = `${hdrAnimCls}text-xs sm:text-sm font-bold text-slate-900 dark:text-white px-1.5`;
      if (!suppressEntryStagger) {
        if (cardSlideCls) {
          hdr.style.setProperty('--slide-delay', '0ms');
        } else {
          hdr.style.setProperty('--stagger-delay', `${foodBaseDelay}ms`);
        }
      }
      hdr.textContent = loc.foodMainMenu;
      sec.appendChild(hdr);

      const grid = document.createElement('div');
      grid.className = 'grid grid-cols-2 sm:grid-cols-3 gap-2.5';
      regular.forEach((item, idx) => grid.appendChild(createFoodDishCard(item, isoDate, idx, { baseDelay: foodBaseDelay, slideDir })));
      sec.appendChild(grid);
      container.appendChild(sec);
    }

    Object.keys(grouped).forEach((typeKey, gIdx) => {
      const sec = document.createElement('div');
      sec.className = 'space-y-2 pt-1';
      const hdr = document.createElement('h3');
      const hdrAnimCls = suppressEntryStagger ? '' : (cardSlideCls ? `${cardSlideCls} ` : 'ios-stagger-item ');
      hdr.className = `${hdrAnimCls}text-xs sm:text-sm font-bold text-slate-900 dark:text-white px-1.5`;
      if (!suppressEntryStagger) {
        if (cardSlideCls) {
          hdr.style.setProperty('--slide-delay', `${(gIdx + 1) * 32}ms`);
        } else {
          hdr.style.setProperty('--stagger-delay', `${foodBaseDelay + (gIdx + 1) * 35}ms`);
        }
      }
      hdr.textContent = getFoodTypeLabel(typeKey);
      sec.appendChild(hdr);

      const grid = document.createElement('div');
      grid.className = 'grid grid-cols-2 sm:grid-cols-3 gap-2.5';
      grouped[typeKey].forEach((item, idx) => grid.appendChild(createFoodDishCard(item, isoDate, idx, { baseDelay: foodBaseDelay + (gIdx + 1) * 32, slideDir })));
      sec.appendChild(grid);
      container.appendChild(sec);
    });
    window.dispatchEvent(new CustomEvent('inonu-food-menu-sync'));
  }

  function renderFoodWeeklyItems(weekResults, weekdays, cacheMeta = null) {
    const container = document.getElementById('foodMenuContainer');
    const subInfo = document.getElementById('foodSubInfo');
    const loc = I18N[state.lang];
    const todayIso = formatISODate(getTodayDateObj());
    container.dataset.foodState = 'weekly';
    container.innerHTML = '';
    window.dispatchEvent(new CustomEvent('inonu-food-menu-sync'));

    const noticeBanner = createFoodCachedNoticeBanner(cacheMeta);
    if (noticeBanner) container.appendChild(noticeBanner);

    let activeDaysCount = 0;
    let totalPrimaryDishes = 0;

    weekdays.forEach(({ iso }, idx) => {
      const items = Array.isArray(weekResults[idx]) ? weekResults[idx] : [];
      if (items.length > 0) {
        activeDaysCount++;
        const { primaryList } = computeFoodDayStats(items);
        totalPrimaryDishes += primaryList.length;
      }
    });

    if (activeDaysCount === 0) {
      subInfo.textContent = loc.foodSourceSub;
      const emptyBox = document.createElement('div');
      emptyBox.className = `ios-glass ${suppressEntryStagger ? '' : 'ios-stagger-item '}rounded-3xl p-6 text-center space-y-2.5`;
      emptyBox.innerHTML = `
        <div class="w-10 h-10 rounded-2xl ios-pill-control mx-auto flex items-center justify-center text-amber-600 dark:text-amber-300">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 14h18M5 14a7 7 0 0114 0M12 4v3m-6 7v2a3 3 0 003 3h6a3 3 0 003-3v-2"></path></svg>
        </div>
        <h3 class="text-sm font-bold text-slate-900 dark:text-white">${escapeHtml(loc.foodWeekEmptyTitle)}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(loc.foodWeekEmptyDesc)}</p>
      `;
      container.appendChild(emptyBox);
      return;
    }

    fxRollText(subInfo, loc.foodWeekSummary(activeDaysCount, totalPrimaryDishes));

    const weekFoodOffset = isTabSwitchRender ? 45 : 0;
    weekdays.forEach(({ iso }, idx) => {
      const items = Array.isArray(weekResults[idx]) ? weekResults[idx] : [];
      const dmy = isoToDMY(iso);
      const isToday = iso === todayIso;

      const daySection = document.createElement('div');
      daySection.id = `foodWeekDay_${iso}`;
      daySection.className = `ios-glass ${suppressEntryStagger ? '' : 'ios-stagger-item '}food-week-card rounded-3xl p-3.5 space-y-2.5${isToday ? ' ring-1 ring-blue-500/40' : ''}`;
      if (!suppressEntryStagger) {
        daySection.style.setProperty('--stagger-delay', `${weekFoodOffset + Math.min(idx, 4) * 45}ms`);
      }

      const header = document.createElement('div');
      header.className = 'flex items-center justify-between gap-2';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'flex items-center gap-2 min-w-0 flex-wrap';

      const h3 = document.createElement('h3');
      h3.className = 'text-xs sm:text-sm font-bold text-slate-900 dark:text-white';
      h3.textContent = formatDateLong(dmy);
      titleWrap.appendChild(h3);

      if (isToday) {
        const todayBadge = document.createElement('span');
        todayBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-400';
        todayBadge.textContent = loc.today;
        titleWrap.appendChild(todayBadge);
      }

      header.appendChild(titleWrap);

      const rightMeta = document.createElement('div');
      rightMeta.className = 'flex items-center gap-2 shrink-0';

      if (items.length > 0) {
        const { primaryList, totalKcal } = computeFoodDayStats(items);
        if (totalKcal > 0) {
          const kcalPill = document.createElement('span');
          kcalPill.className = 'text-[10px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums';
          kcalPill.textContent = `~${totalKcal} kcal`;
          rightMeta.appendChild(kcalPill);
        } else {
          const countPill = document.createElement('span');
          countPill.className = 'text-[10px] font-semibold text-slate-500 dark:text-slate-400';
          countPill.textContent = loc.foodDishCount(primaryList.length);
          rightMeta.appendChild(countPill);
        }

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline';
        openBtn.textContent = loc.openDayBtn;
        openBtn.addEventListener('click', () => {
          state.foodDateISO = iso;
          state.foodViewMode = 'daily';
          renderFoodView();
        });
        rightMeta.appendChild(openBtn);
      }

      header.appendChild(rightMeta);
      daySection.appendChild(header);

      if (items.length === 0) {
        const emptyLine = document.createElement('p');
        emptyLine.className = 'text-xs text-slate-500 dark:text-slate-400 py-1';
        emptyLine.textContent = loc.foodDayUnpublished;
        daySection.appendChild(emptyLine);
      } else {
        const { regular, grouped } = computeFoodDayStats(items);
        const mainItems = regular.length > 0 ? regular : items;
        const grid = document.createElement('div');
        grid.className = 'grid grid-cols-2 sm:grid-cols-4 gap-2';
        mainItems.forEach((item) => grid.appendChild(createFoodDishCard(item, iso, 0, { skipStagger: true })));
        daySection.appendChild(grid);

        Object.keys(grouped).forEach((typeKey) => {
          const spTitle = document.createElement('p');
          spTitle.className = 'text-[11px] font-semibold text-slate-600 dark:text-slate-300 pt-1';
          spTitle.textContent = getFoodTypeLabel(typeKey);
          daySection.appendChild(spTitle);

          const spGrid = document.createElement('div');
          spGrid.className = 'grid grid-cols-2 sm:grid-cols-4 gap-2';
          grouped[typeKey].forEach((item) => spGrid.appendChild(createFoodDishCard(item, iso, 0, { skipStagger: true })));
          daySection.appendChild(spGrid);
        });
      }

      container.appendChild(daySection);
    });
  }

  function renderFoodSkeleton(isWeekly = false) {
    const container = document.getElementById('foodMenuContainer');
    const subInfo = document.getElementById('foodSubInfo');
    const loc = I18N[state.lang];
    container.dataset.foodState = 'loading';
    subInfo.textContent = isWeekly ? loc.foodWeekLoading : loc.foodLoading;
    container.innerHTML = '';
    window.dispatchEvent(new CustomEvent('inonu-food-menu-sync'));

    if (isWeekly) {
      for (let d = 0; d < 3; d++) {
        const daySk = document.createElement('div');
        daySk.className = 'ios-glass rounded-3xl p-3.5 space-y-2.5';
        daySk.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <div class="skeleton-shimmer h-4 rounded-full w-40"></div>
            <div class="skeleton-shimmer h-3.5 rounded-full w-16"></div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="skeleton-shimmer h-24 rounded-2xl"></div>
            <div class="skeleton-shimmer h-24 rounded-2xl"></div>
            <div class="skeleton-shimmer h-24 rounded-2xl"></div>
            <div class="skeleton-shimmer h-24 rounded-2xl"></div>
          </div>
        `;
        container.appendChild(daySk);
      }
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-2 sm:grid-cols-3 gap-2.5';
    for (let i = 0; i < 4; i++) {
      const sk = document.createElement('div');
      sk.className = 'ios-glass rounded-2xl overflow-hidden';
      sk.innerHTML = `<div class="skeleton-shimmer w-full" style="aspect-ratio: 16 / 10;"></div><div class="p-2.5 space-y-2"><div class="skeleton-shimmer h-3.5 rounded-lg w-4/5"></div><div class="skeleton-shimmer h-2.5 rounded-lg w-1/2"></div></div>`;
      grid.appendChild(sk);
    }
    container.appendChild(grid);
  }

  function renderFoodErrorCard() {
    const loc = I18N[state.lang];
    const container = document.getElementById('foodMenuContainer');
    container.dataset.foodState = 'error';
    document.getElementById('foodSubInfo').textContent = loc.foodSourceSub;
    container.innerHTML = '';
    const errBox = document.createElement('div');
    errBox.className = 'ios-glass ios-stagger-item rounded-3xl p-6 text-center space-y-2.5';
    errBox.innerHTML = `
      <h3 class="text-sm font-bold text-slate-900 dark:text-white">${escapeHtml(loc.foodErrorTitle)}</h3>
      <p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(loc.foodErrorDesc)}</p>
    `;
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'inline-flex items-center px-3.5 py-1.5 rounded-full bg-blue-600 text-white text-xs font-semibold shadow-sm active:scale-95 transition';
    retryBtn.textContent = loc.foodRetry;
    retryBtn.addEventListener('click', () => renderFoodView(true));
    errBox.appendChild(retryBtn);
    container.appendChild(errBox);
    window.dispatchEvent(new CustomEvent('inonu-food-menu-sync'));
  }

  function stripHtmlText(raw) {
    return String(raw || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function renderFoodAnnouncements(list) {
    const box = document.getElementById('foodAnnouncementsContainer');
    if (!box) return;
    if (!Array.isArray(list) || list.length === 0) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const loc = I18N[state.lang];
    box.innerHTML = '';
    list.slice(0, 3).forEach((ann) => {
      if (!ann) return;
      const titleStr = stripHtmlText(ann.title);
      const contentStr = stripHtmlText(ann.content);
      if (!titleStr && !contentStr) return;
      const card = document.createElement('div');
      card.className = 'ios-glass ios-stagger-item rounded-2xl px-3.5 py-2.5 space-y-1 border border-amber-500/25';
      card.innerHTML = `
        <span class="inline-block text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-300">${escapeHtml(loc.foodAnnouncementBadge)}</span>
        ${titleStr ? `<p class="text-xs font-bold text-slate-900 dark:text-white">${escapeHtml(titleStr)}</p>` : ''}
        ${contentStr ? `<p class="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">${escapeHtml(contentStr)}</p>` : ''}
      `;
      box.appendChild(card);
    });
    box.classList.toggle('hidden', box.children.length === 0);
  }

  async function loadFoodAnnouncementsOnce(force = false) {
    if (foodAnnouncementsLoaded && !force) return;
    foodAnnouncementsLoaded = true;
    try {
      const cachedAnn = loadStore('food_announcements_v1', null);
      if (Array.isArray(cachedAnn) && cachedAnn.length > 0) {
        renderFoodAnnouncements(cachedAnn);
      }

      let data: any[] | null = null;
      const authApi = window.__INONU_AUTH__;
      const isStatic = authApi && typeof authApi.isStaticDeployment === 'function'
        ? await authApi.isStaticDeployment()
        : false;
      if (!isStatic && Date.now() >= serverFoodProxySkipUntil) {
        try {
          const res = await fetch('/api/food?type=announcements', { signal: AbortSignal.timeout(3500) });
          if (res.ok) {
            const srcHeader = (res.headers.get('X-Food-Source') || '').toLowerCase();
            const parsed = parseFoodJsonArray(await res.text());
            if (Array.isArray(parsed) && (parsed.length > 0 || srcHeader === 'upstream' || srcHeader === 'cache')) {
              data = parsed;
            }
          } else if (res.status >= 500) {
            serverFoodProxySkipUntil = Date.now() + 5 * 60 * 1000;
          }
        } catch {}
      }

      const annUrl = `${INONU_PANEL_BASE}servlet/food?type=announcements`;
      if (!data) {
        data = await fetchFoodFromUrl(annUrl, 4500);
      }
      if (!data) {
        data = await fetchFoodViaPublicProxies(annUrl);
      }

      if (Array.isArray(data) && data.length > 0) {
        saveStore('food_announcements_v1', data);
        renderFoodAnnouncements(data);
      }
    } catch {}
  }

  let lastFoodRenderedISO = '';
  let lastFoodRenderedMode = '';
  let foodNearestLookupSeq = 0;

  function findNearestCachedFoodIso(cache: Record<string, any>, anchorIso: string): string | null {
    if (!cache || typeof cache !== 'object') return null;
    const exact = cache[anchorIso];
    if (exact && Array.isArray(exact.items) && exact.items.length > 0) return anchorIso;
    const anchorMs = parseISODate(anchorIso).getTime();
    let bestIso: string | null = null;
    let bestAbsDiff = Infinity;
    let bestIsFuture = false;
    for (const [iso, entry] of Object.entries(cache)) {
      if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
      const diff = parseISODate(iso).getTime() - anchorMs;
      const absDiff = Math.abs(diff);
      const isFuture = diff >= 0;
      if (absDiff < bestAbsDiff || (absDiff === bestAbsDiff && isFuture && !bestIsFuture)) {
        bestAbsDiff = absDiff;
        bestIsFuture = isFuture;
        bestIso = iso;
      }
    }
    return bestIso;
  }

  async function refreshFoodToTodayOrNearest() {
    const lookupSeq = ++foodNearestLookupSeq;
    const startFetchSeq = foodFetchSeq;
    const todayIso = getTodayIso();
    const refreshIcon = document.getElementById('iconFoodRefresh');
    if (refreshIcon) refreshIcon.classList.add('animate-spin-ios');
    foodAnnouncementsLoaded = false;

    const isStale = () => lookupSeq !== foodNearestLookupSeq || foodFetchSeq !== startFetchSeq;

    try {
      const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (isOfflineNow) {
        const cache = getFoodCacheMap();
        state.foodDateISO = findNearestCachedFoodIso(cache, todayIso) || todayIso;
        await renderFoodView(true);
        return;
      }

      let resolvedIso = todayIso;
      let resolvedItems: any[] | null = null;
      let todayReachable = false;

      try {
        const todayItems = await fetchFoodDay(todayIso);
        todayReachable = true;
        if (isStale()) return;
        if (Array.isArray(todayItems) && todayItems.length > 0) {
          resolvedIso = todayIso;
          resolvedItems = todayItems;
        }
      } catch {}

      if (resolvedItems === null && todayReachable) {
        const waves = [
          [1, -1, 2, -2, 3, -3],
          [4, -4, 5, -5, 6, -6],
          [7, -7, 8, -8, 9, -9, 10, -10],
          [11, -11, 12, -12, 13, -13, 14, -14],
        ];
        for (const offsets of waves) {
          if (isStale()) return;
          const candidates = offsets.map((delta) => shiftISODate(todayIso, delta));
          let waveAnyReachable = false;
          const results = await Promise.all(
            candidates.map(async (iso) => {
              try {
                const items = await fetchFoodDay(iso);
                waveAnyReachable = true;
                return { iso, items: Array.isArray(items) ? items : [] };
              } catch {
                return { iso, items: [] as any[] };
              }
            })
          );
          if (isStale()) return;
          const hit = results.find((r) => r.items.length > 0);
          if (hit) {
            resolvedIso = hit.iso;
            resolvedItems = hit.items;
            break;
          }
          if (!waveAnyReachable) break;
        }
      }

      if (isStale()) return;

      if (resolvedItems === null) {
        const nearestCached = findNearestCachedFoodIso(getFoodCacheMap(), todayIso);
        resolvedIso = nearestCached || todayIso;
      }

      state.foodDateISO = resolvedIso;
      await renderFoodView(
        true,
        resolvedItems !== null ? { iso: resolvedIso, items: resolvedItems } : null
      );
    } finally {
      if (refreshIcon && lookupSeq === foodNearestLookupSeq) {
        refreshIcon.classList.remove('animate-spin-ios');
      }
    }
  }

  async function renderFoodView(forceRefresh = false, prefetchedDaily: { iso: string; items: any[] } | null = null) {
    const todayDate = getTodayDateObj();
    const todayIso = formatISODate(todayDate);

    if (!state.foodDateISO) {
      state.foodDateISO = todayIso;
    }
    const targetIso = state.foodDateISO;
    const dmy = isoToDMY(targetIso);
    const loc = I18N[state.lang];
    const isWeekly = state.foodViewMode === 'weekly';
    const weekdays = getWeekdaysForISO(targetIso);
    const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

    let foodAnimClass = '';
    let foodHdrAnimClass = '';
    activeFoodSlideDir = 0;
    if (!suppressEntryStagger && !isTabSwitchRender) {
      if (!forceRefresh && lastFoodRenderedMode && lastFoodRenderedMode !== state.foodViewMode) {
        foodAnimClass = 'food-mode-morph';
      } else if (lastFoodRenderedISO && lastFoodRenderedISO !== targetIso) {
        const isNext = targetIso > lastFoodRenderedISO;
        activeFoodSlideDir = isNext ? 1 : -1;
        foodAnimClass = isNext ? 'food-slide-next' : 'food-slide-prev';
        foodHdrAnimClass = isNext ? 'food-header-next' : 'food-header-prev';
      }
    }
    const foodSlideDir = activeFoodSlideDir;
    lastFoodRenderedISO = targetIso;
    lastFoodRenderedMode = state.foodViewMode;

    persistNavViewState();

    const activePill = 'px-2.5 min-[360px]:px-3 py-1 rounded-full text-xs font-semibold text-slate-900 dark:text-white transition-colors';
    const inactivePill = 'px-2.5 min-[360px]:px-3 py-1 rounded-full text-xs font-medium text-slate-600 dark:text-slate-300 transition-colors';
    const btnFoodDaily = document.getElementById('btnFoodModeDaily');
    const btnFoodWeekly = document.getElementById('btnFoodModeWeekly');
    btnFoodDaily.className = isWeekly ? inactivePill : activePill;
    btnFoodWeekly.className = isWeekly ? activePill : inactivePill;
    updateSegmentedIndicator(
      document.getElementById('foodModeSegmentedBar'),
      document.getElementById('foodModeSegmentedIndicator'),
      isWeekly ? btnFoodWeekly : btnFoodDaily,
      !suppressEntryStagger && !isTabSwitchRender
    );

    const foodDateBtnLabel = document.getElementById('foodDateBtnLabel');
    if (foodDateBtnLabel) {
      const dt = parseISODate(targetIso);
      foodDateBtnLabel.textContent = `${dt.getDate()} ${loc.monthsShort[dt.getMonth()]} ${dt.getFullYear()}`;
    }

    renderFoodWeekCarousel(targetIso);
    if (!isOfflineNow) {
      loadFoodAnnouncementsOnce(forceRefresh);
    }

    const cache = getFoodCacheMap();
    const seq = ++foodFetchSeq;
    const refreshIcon = document.getElementById('iconFoodRefresh');
    if (refreshIcon && forceRefresh) refreshIcon.classList.add('animate-spin-ios');

    const foodHeaderTitleEl = document.getElementById('foodHeaderTitle');
    const foodWeekdayEl = document.getElementById('foodHeaderWeekday');
    const foodRelBadgeEl = document.getElementById('foodRelativeBadge');
    const foodContainerEl = document.getElementById('foodMenuContainer');

    const triggerFoodTransition = (perCardDailySlide = false) => {
      if (foodHdrAnimClass) {
        [foodHeaderTitleEl, foodWeekdayEl, foodRelBadgeEl].forEach((el) => {
          if (!el) return;
          el.classList.remove('food-header-next', 'food-header-prev');
          void el.offsetWidth;
          el.classList.add(foodHdrAnimClass);
        });
      }
      const foodRatingHostEl = document.getElementById('foodRatingCardHost');
      const targets = perCardDailySlide ? [foodRatingHostEl] : [foodContainerEl, foodRatingHostEl];
      targets.forEach((targetEl) => {
        if (!targetEl || !foodAnimClass) return;
        targetEl.classList.remove('food-slide-next', 'food-slide-prev', 'food-mode-morph');
        void targetEl.offsetWidth;
        targetEl.classList.add(foodAnimClass);
        targetEl.addEventListener('animationend', () => {
          targetEl.classList.remove('food-slide-next', 'food-slide-prev', 'food-mode-morph');
        }, { once: true });
      });
    };

    if (isWeekly) {
      foodHeaderTitleEl.textContent = formatFoodWeekRange(weekdays);
      if (foodWeekdayEl) foodWeekdayEl.classList.add('hidden');
      foodRelBadgeEl.textContent = getFoodWeekRelativeLabel(weekdays[0].dateObj);

      const cachedWeek = weekdays.map((w) => {
        const entry = cache[w.iso];
        return entry && Array.isArray(entry.items) ? entry.items : null;
      });
      const cachedWeekNormalized = cachedWeek.map((arr) => (Array.isArray(arr) ? arr : []));
      const hasFullWeekCached = cachedWeek.every((arr) => arr !== null);
      const hasAnyWeekCached = cachedWeekNormalized.some((arr) => arr.length > 0);
      const bestWeekFallback = findBestCachedFoodWeekFallback(cache, weekdays);

      if (isOfflineNow) {
        if (hasAnyWeekCached) {
          const maxTs = weekdays.reduce((acc, w) => Math.max(acc, Number(cache[w.iso]?.ts) || 0), 0);
          renderFoodWeeklyItems(cachedWeekNormalized, weekdays, {
            ts: maxTs || Date.now(),
            isOfflineFallback: true,
          });
        } else if (bestWeekFallback) {
          renderFoodWeeklyItems(bestWeekFallback.weekResults, bestWeekFallback.weekdays, {
            ts: bestWeekFallback.ts,
            isOfflineFallback: true,
          });
        } else {
          renderFoodErrorCard();
        }
        triggerFoodTransition();
        if (refreshIcon) refreshIcon.classList.remove('animate-spin-ios');
        return;
      }

      // Always keep previously fetched week visible in the background (even during refresh)
      if (hasAnyWeekCached || (hasFullWeekCached && !forceRefresh)) {
        renderFoodWeeklyItems(cachedWeekNormalized, weekdays);
      } else {
        renderFoodSkeleton(true);
      }
      triggerFoodTransition();

      try {
        let anyLiveSuccess = false;
        const liveWeek = await Promise.all(
          weekdays.map(async (w, idx) => {
            const prevCachedDay = cachedWeekNormalized[idx];
            try {
              const res = await fetchFoodDay(w.iso);
              anyLiveSuccess = true;
              if (Array.isArray(res) && res.length > 0) return res;
              // Preserve previously cached day if live came back empty
              return prevCachedDay.length > 0 ? prevCachedDay : [];
            } catch {
              return prevCachedDay.length > 0 ? prevCachedDay : null;
            }
          })
        );
        if (seq === foodFetchSeq && state.foodDateISO === targetIso && state.foodViewMode === 'weekly') {
          const normalizedLive = liveWeek.map((arr, idx) =>
            Array.isArray(arr) ? arr : cachedWeekNormalized[idx]
          );
          const liveHasAnyDishes = normalizedLive.some((arr) => arr.length > 0);

          if (anyLiveSuccess && (liveHasAnyDishes || !bestWeekFallback)) {
            const changed = JSON.stringify(cachedWeekNormalized) !== JSON.stringify(normalizedLive);
            if (!hasAnyWeekCached || changed) {
              runWithStaggerSuppressed(() => renderFoodWeeklyItems(normalizedLive, weekdays));
            }
            if (forceRefresh) showToast(loc.foodRefreshedToast);
          } else if (hasAnyWeekCached) {
            const maxTs = weekdays.reduce((acc, w) => Math.max(acc, Number(cache[w.iso]?.ts) || 0), 0);
            runWithStaggerSuppressed(() =>
              renderFoodWeeklyItems(cachedWeekNormalized, weekdays, {
                ts: maxTs || Date.now(),
                isOfflineFallback: true,
              })
            );
          } else if (bestWeekFallback) {
            runWithStaggerSuppressed(() =>
              renderFoodWeeklyItems(bestWeekFallback.weekResults, bestWeekFallback.weekdays, {
                ts: bestWeekFallback.ts,
                isOfflineFallback: true,
              })
            );
          } else {
            renderFoodErrorCard();
          }
        }
      } catch {
        if (seq === foodFetchSeq && state.foodDateISO === targetIso && state.foodViewMode === 'weekly') {
          if (hasAnyWeekCached) {
            const maxTs = weekdays.reduce((acc, w) => Math.max(acc, Number(cache[w.iso]?.ts) || 0), 0);
            runWithStaggerSuppressed(() =>
              renderFoodWeeklyItems(cachedWeekNormalized, weekdays, {
                ts: maxTs || Date.now(),
                isOfflineFallback: true,
              })
            );
          } else if (bestWeekFallback) {
            runWithStaggerSuppressed(() =>
              renderFoodWeeklyItems(bestWeekFallback.weekResults, bestWeekFallback.weekdays, {
                ts: bestWeekFallback.ts,
                isOfflineFallback: true,
              })
            );
          } else {
            renderFoodErrorCard();
          }
        }
      } finally {
        if (refreshIcon) refreshIcon.classList.remove('animate-spin-ios');
      }
      return;
    }

    foodHeaderTitleEl.textContent = formatDateDayMonthYear(dmy);
    if (foodWeekdayEl) {
      foodWeekdayEl.textContent = formatDateWeekday(dmy);
      foodWeekdayEl.classList.remove('hidden');
    }
    foodRelBadgeEl.textContent = formatRelativeDay(dmy);

    const cachedEntry = cache[targetIso];
    const hasCached = Boolean(cachedEntry && Array.isArray(cachedEntry.items));
    const hasCachedDishes = Boolean(hasCached && cachedEntry.items.length > 0);
    const bestDayFallback = findBestCachedFoodDayFallback(cache, targetIso);

    const warmRemainingWeekdays = () => {
      const freshCache = getFoodCacheMap();
      weekdays.forEach((w) => {
        const existing = freshCache[w.iso];
        const alreadyHasDishes = Boolean(existing && Array.isArray(existing.items) && existing.items.length > 0);
        if (w.iso !== targetIso && !alreadyHasDishes) {
          fetchFoodDay(w.iso).catch(() => {});
        }
      });
    };

    if (isOfflineNow) {
      if (hasCachedDishes) {
        renderFoodItems(cachedEntry.items, targetIso, {
          ts: Number(cachedEntry.ts) || Date.now(),
          requestedIso: targetIso,
          fallbackIso: targetIso,
          isOfflineFallback: true,
        }, foodSlideDir);
      } else if (bestDayFallback) {
        renderFoodItems(bestDayFallback.items, bestDayFallback.iso, {
          ts: bestDayFallback.ts,
          requestedIso: targetIso,
          fallbackIso: bestDayFallback.iso,
          isOfflineFallback: true,
        }, foodSlideDir);
      } else {
        renderFoodErrorCard();
      }
      triggerFoodTransition(foodSlideDir !== 0 && (hasCachedDishes || Boolean(bestDayFallback)));
      if (refreshIcon) refreshIcon.classList.remove('animate-spin-ios');
      return;
    }

    if (prefetchedDaily && prefetchedDaily.iso === targetIso) {
      const effectiveItems =
        prefetchedDaily.items.length > 0 ? prefetchedDaily.items : (hasCachedDishes ? cachedEntry.items : prefetchedDaily.items);
      renderFoodItems(effectiveItems, targetIso, null, foodSlideDir);
      triggerFoodTransition(foodSlideDir !== 0);
      if (forceRefresh) showToast(loc.foodRefreshedToast);
      if (refreshIcon) refreshIcon.classList.remove('animate-spin-ios');
      warmRemainingWeekdays();
      return;
    }

    // Keep previously fetched daily menu visible immediately (even during refresh)
    if (hasCachedDishes || (hasCached && !forceRefresh)) {
      renderFoodItems(cachedEntry.items, targetIso, null, foodSlideDir);
      triggerFoodTransition(foodSlideDir !== 0);
    } else {
      renderFoodSkeleton(false);
      triggerFoodTransition(false);
    }

    try {
      const liveItems = await fetchFoodDay(targetIso);
      if (seq === foodFetchSeq && state.foodDateISO === targetIso && state.foodViewMode === 'daily') {
        // Never wipe a previously saved valid menu with an empty live array
        const finalItems = liveItems.length > 0 ? liveItems : (hasCachedDishes ? cachedEntry.items : liveItems);
        const prevStr = hasCached ? JSON.stringify(cachedEntry.items) : '';
        const nextStr = JSON.stringify(finalItems);
        if (!hasCachedDishes && !hasCached) {
          if (foodSlideDir !== 0) {
            renderFoodItems(finalItems, targetIso, null, foodSlideDir);
          } else {
            runWithStaggerSuppressed(() => renderFoodItems(finalItems, targetIso));
          }
        } else if (prevStr !== nextStr) {
          runWithStaggerSuppressed(() => renderFoodItems(finalItems, targetIso));
        }
        if (forceRefresh && (liveItems.length > 0 || !hasCachedDishes)) {
          showToast(loc.foodRefreshedToast);
        }
      }
      warmRemainingWeekdays();
    } catch {
      if (seq === foodFetchSeq && state.foodDateISO === targetIso && state.foodViewMode === 'daily') {
        if (hasCachedDishes) {
          runWithStaggerSuppressed(() =>
            renderFoodItems(cachedEntry.items, targetIso, {
              ts: Number(cachedEntry.ts) || Date.now(),
              requestedIso: targetIso,
              fallbackIso: targetIso,
              isOfflineFallback: true,
            })
          );
        } else if (bestDayFallback) {
          runWithStaggerSuppressed(() =>
            renderFoodItems(bestDayFallback.items, bestDayFallback.iso, {
              ts: bestDayFallback.ts,
              requestedIso: targetIso,
              fallbackIso: bestDayFallback.iso,
              isOfflineFallback: true,
            })
          );
        } else {
          renderFoodErrorCard();
        }
      }
    } finally {
      if (refreshIcon) refreshIcon.classList.remove('animate-spin-ios');
    }
  }

  // ==================== FOOD DATE PICKER MODAL ====================
  const FOOD_CAL_RADIUS = 6;
  let foodPickerYear = 2026;
  let foodPickerMonth = 10;
  let foodCalAnchorMonthNum = 2026 * 12 + 10;
  let foodCalSuppressClick = false;

  function updateFoodCalMonthLabel(direction = 0) {
    const monthLabel = document.getElementById('foodCalMonthLabel');
    if (!monthLabel) return;
    const loc = I18N[state.lang];
    const nextText = `${loc.months[foodPickerMonth]} ${foodPickerYear}`;
    if (monthLabel.textContent === nextText) return;
    monthLabel.textContent = nextText;
    monthLabel.classList.remove('food-cal-label-next', 'food-cal-label-prev');
    if (direction !== 0) {
      void monthLabel.offsetWidth;
      monthLabel.classList.add(direction > 0 ? 'food-cal-label-next' : 'food-cal-label-prev');
    }
  }

  function createFoodCalMonthSlide(year, month, selectedIso, todayIso, cache) {
    const slide = document.createElement('div');
    slide.className = 'w-full shrink-0 snap-center food-cal-grid px-1.5 py-1 box-border';
    slide.setAttribute('data-month-num', String(year * 12 + month));

    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    for (let i = 0; i < startOffset; i++) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      slide.appendChild(spacer);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dt = new Date(year, month, day);
      const iso = formatISODate(dt);
      const dow = dt.getDay();
      const isWeekend = dow === 0 || dow === 6;
      const isSelected = iso === selectedIso;
      const isToday = iso === todayIso;
      const hasCachedMenu = Boolean(cache[iso] && Array.isArray(cache[iso].items) && cache[iso].items.length > 0);

      const btn = document.createElement('button');
      btn.type = 'button';
      let cls = 'food-cal-day ';
      if (isSelected) {
        cls += 'bg-blue-600 text-white shadow-sm';
      } else if (isToday) {
        cls += 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/35';
      } else if (isWeekend) {
        cls += 'text-slate-400 dark:text-slate-500 hover:bg-slate-500/10';
      } else {
        cls += 'text-slate-800 dark:text-slate-100 hover:bg-slate-500/15';
      }
      btn.className = cls;

      const numSpan = document.createElement('span');
      numSpan.textContent = String(day);
      btn.appendChild(numSpan);

      if (hasCachedMenu) {
        const dot = document.createElement('span');
        dot.className = `food-cal-dot ${isSelected ? 'bg-white/90' : 'bg-emerald-500'}`;
        btn.appendChild(dot);
      }

      btn.addEventListener('click', () => {
        if (foodCalSuppressClick) return;
        state.foodDateISO = iso;
        closeFoodDateModal();
        renderFoodView();
      });

      slide.appendChild(btn);
    }

    const trailingCount = 42 - (startOffset + daysInMonth);
    for (let i = 0; i < trailingCount; i++) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      slide.appendChild(spacer);
    }

    return slide;
  }

  function renderFoodDateModalCarousel(instantSync = true) {
    const loc = I18N[state.lang];
    const weekdaysEl = document.getElementById('foodCalWeekdays');
    const carousel = document.getElementById('foodCalCarousel');
    if (!weekdaysEl || !carousel) return;

    const mondayFirstOrder = [1, 2, 3, 4, 5, 6, 0];
    weekdaysEl.innerHTML = '';
    mondayFirstOrder.forEach((dow) => {
      const sp = document.createElement('span');
      sp.textContent = loc.daysShort[dow];
      if (dow === 0 || dow === 6) sp.className = 'opacity-65';
      weekdaysEl.appendChild(sp);
    });

    const activeMonthNum = foodPickerYear * 12 + foodPickerMonth;
    foodCalAnchorMonthNum = activeMonthNum;
    updateFoodCalMonthLabel(0);

    const selectedIso = state.foodDateISO || formatISODate(getTodayDateObj());
    const todayIso = formatISODate(getTodayDateObj());
    const cache = getFoodCacheMap();

    carousel.innerHTML = '';
    for (let offset = -FOOD_CAL_RADIUS; offset <= FOOD_CAL_RADIUS; offset++) {
      const mNum = foodCalAnchorMonthNum + offset;
      const yr = Math.floor(mNum / 12);
      const mo = ((mNum % 12) + 12) % 12;
      carousel.appendChild(createFoodCalMonthSlide(yr, mo, selectedIso, todayIso, cache));
    }

    if (instantSync && carousel.clientWidth > 0) {
      const prevSnap = carousel.style.scrollSnapType;
      const prevBeh = carousel.style.scrollBehavior;
      carousel.style.scrollSnapType = 'none';
      carousel.style.scrollBehavior = 'auto';
      carousel.scrollLeft = FOOD_CAL_RADIUS * carousel.clientWidth;
      void carousel.offsetWidth;
      carousel.style.scrollSnapType = prevSnap || '';
      carousel.style.scrollBehavior = prevBeh || '';
    }
  }

  let foodCalNavTargetMonthNum = null;

  function setupFoodCalSwipe() {
    const carousel = document.getElementById('foodCalCarousel');
    if (!carousel) return;

    let settleTimer = null;
    const syncFromScroll = () => {
      const width = carousel.clientWidth;
      if (!width) return;
      const idx = Math.max(0, Math.min(FOOD_CAL_RADIUS * 2, Math.round(carousel.scrollLeft / width)));
      const newMonthNum = foodCalAnchorMonthNum - FOOD_CAL_RADIUS + idx;
      const curMonthNum = foodPickerYear * 12 + foodPickerMonth;
      if (newMonthNum !== curMonthNum) {
        const dir = newMonthNum > curMonthNum ? 1 : -1;
        foodPickerYear = Math.floor(newMonthNum / 12);
        foodPickerMonth = ((newMonthNum % 12) + 12) % 12;
        updateFoodCalMonthLabel(dir);
      }

      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        foodCalNavTargetMonthNum = null;
        const settledIdx = Math.max(0, Math.min(FOOD_CAL_RADIUS * 2, Math.round(carousel.scrollLeft / width)));
        if (settledIdx <= 1 || settledIdx >= FOOD_CAL_RADIUS * 2 - 1) {
          renderFoodDateModalCarousel(true);
        }
      }, 140);
    };

    carousel.addEventListener('scroll', syncFromScroll, { passive: true });

    // Smooth mouse-drag support for desktop alongside native touch swipe
    let isMouseDown = false;
    let dragStartX = 0;
    let dragStartScrollLeft = 0;
    let didDrag = false;

    carousel.addEventListener('pointerdown', (e) => {
      foodCalNavTargetMonthNum = null;
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      isMouseDown = true;
      didDrag = false;
      dragStartX = e.clientX;
      dragStartScrollLeft = carousel.scrollLeft;
    });

    carousel.addEventListener('pointermove', (e) => {
      if (!isMouseDown) return;
      const dx = e.clientX - dragStartX;
      if (!didDrag && Math.abs(dx) > 6) {
        didDrag = true;
        carousel.style.scrollSnapType = 'none';
        try { carousel.setPointerCapture(e.pointerId); } catch (err) {}
      }
      if (didDrag) {
        carousel.scrollLeft = dragStartScrollLeft - dx;
      }
    });

    const endMouseDrag = (e) => {
      if (!isMouseDown) return;
      isMouseDown = false;
      if (didDrag) {
        foodCalSuppressClick = true;
        setTimeout(() => { foodCalSuppressClick = false; }, 60);
        try { carousel.releasePointerCapture(e.pointerId); } catch (err) {}
        const width = carousel.clientWidth;
        const targetIdx = width > 0 ? Math.max(0, Math.min(FOOD_CAL_RADIUS * 2, Math.round(carousel.scrollLeft / width))) : FOOD_CAL_RADIUS;
        carousel.style.scrollSnapType = '';
        if (width > 0) {
          carousel.scrollTo({ left: targetIdx * width, behavior: 'smooth' });
        }
      }
    };

    carousel.addEventListener('pointerup', endMouseDrag);
    carousel.addEventListener('pointercancel', endMouseDrag);
  }

  function stepFoodCalMonth(delta) {
    const carousel = document.getElementById('foodCalCarousel');
    const baseMonthNum = foodCalNavTargetMonthNum !== null ? foodCalNavTargetMonthNum : (foodPickerYear * 12 + foodPickerMonth);
    const targetMonthNum = baseMonthNum + delta;
    const targetIdx = targetMonthNum - (foodCalAnchorMonthNum - FOOD_CAL_RADIUS);

    if (carousel && carousel.clientWidth > 0 && targetIdx >= 0 && targetIdx <= FOOD_CAL_RADIUS * 2) {
      foodCalNavTargetMonthNum = targetMonthNum;
      carousel.scrollTo({ left: targetIdx * carousel.clientWidth, behavior: 'smooth' });
    } else {
      foodCalNavTargetMonthNum = null;
      foodPickerYear = Math.floor(targetMonthNum / 12);
      foodPickerMonth = ((targetMonthNum % 12) + 12) % 12;
      renderFoodDateModalCarousel(true);
    }
  }

  function openFoodDateModal() {
    const activeIso = state.foodDateISO || formatISODate(getTodayDateObj());
    const dt = parseISODate(activeIso);
    foodPickerYear = dt.getFullYear();
    foodPickerMonth = dt.getMonth();
    foodCalNavTargetMonthNum = null;
    const modal = document.getElementById('foodDateModal');
    const card = document.getElementById('foodDateModalCard');
    openAnimatedModal(modal, card);
    renderFoodDateModalCarousel(true);
  }

  function closeFoodDateModal() {
    closeAnimatedModal(document.getElementById('foodDateModal'), document.getElementById('foodDateModalCard'));
  }

  // ==================== NOTE MODAL ====================
  function openNoteModal(slot, originEl = null) {
    state.modalSlotKey = `${slot.date}_${slot.slotNo}`;
    document.getElementById('noteModalSubtitle').textContent = `${formatDateLong(slot.date)} • ${slot.time} — ${slot.title}`;
    const modal = document.getElementById('noteModal');
    const card = document.getElementById('noteModalCard');
    const textarea = document.getElementById('noteModalTextarea') as HTMLTextAreaElement | null;
    if (textarea) textarea.value = state.notes[state.modalSlotKey] || '';
    if (originEl && window.__INONU_FX__?.openSharedElement(modal, card, { originEl })) {
      syncModalScrollLock();
      window.__INONU_BACK_NAV__?.sync('open');
      return;
    }
    openAnimatedModal(modal, card);
  }

  function closeNoteModal() {
    const modal = document.getElementById('noteModal');
    const card = document.getElementById('noteModalCard');
    if (!modal || modal.classList.contains('hidden') || card?.classList.contains('is-sheet-dismissing')) {
      (window.__INONU_FX__ as any)?.clearSharedOrigin?.(modal);
      state.modalSlotKey = null;
      syncModalScrollLock();
      return;
    }
    if (window.__INONU_FX__?.closeSharedElement(modal, card, () => {
      state.modalSlotKey = null;
      syncModalScrollLock();
    })) {
      window.__INONU_BACK_NAV__?.sync('close');
      return;
    }
    closeAnimatedModal(modal, card, () => {
      state.modalSlotKey = null;
    });
  }

  // ==================== MULTIPLE LESSON PDFs MODAL ====================
  function openLessonPdfsModal(slot, matList, originEl = null) {
    const modal = document.getElementById('lessonPdfsModal');
    const card = document.getElementById('lessonPdfsModalCard');
    const titleEl = document.getElementById('lessonPdfsModalTitle');
    const countEl = document.getElementById('lessonPdfsModalCount');
    const subEl = document.getElementById('lessonPdfsModalSubtitle');
    const listEl = document.getElementById('lessonPdfsModalList');
    if (!modal || !card || !listEl || !Array.isArray(matList) || matList.length === 0) return;

    if (titleEl) {
      titleEl.textContent = state.lang === 'en' ? 'Lesson PDFs' : 'Ders PDF\'leri';
    }
    if (countEl) {
      countEl.textContent = `${matList.length} PDF`;
    }
    if (subEl && slot) {
      subEl.textContent = `${formatDateLong(slot.date)} • ${slot.time} — ${slot.title}`;
    }

    listEl.innerHTML = '';
    matList.forEach((material, idx) => {
      const pdfLabel = material.title || material.pdfName || (state.lang === 'en' ? `PDF ${idx + 1}` : `PDF ${idx + 1}`);
      const sizeLabel = typeof material.fileSize === 'number' && material.fileSize > 0
        ? formatPdfBytesLabel(material.fileSize)
        : '';
      const isDirectDownload = Boolean(material.pdfData) || Number(material.chunkCount) > 0 || material.sourceType === 'chunks' || (typeof material.pdfUrl === 'string' && material.pdfUrl.startsWith('/api/lesson-pdf/'));
      const metaTxt = isDirectDownload
        ? `${material.pdfName || pdfLabel}${sizeLabel ? ` • ${sizeLabel}` : ''}`
        : material.pdfUrl;
      const isCachedPdf = isPdfCachedOnDevice(material.id);

      const row = document.createElement('div');
      row.className = 'ios-pill-control rounded-2xl p-2.5 flex items-center justify-between gap-2.5';
      row.innerHTML = `
        <div class="flex items-center gap-2.5 min-w-0 flex-1">
          <span class="w-8 h-8 rounded-xl ${isCachedPdf ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-600 dark:text-rose-300'} flex items-center justify-center shrink-0">
            ${isCachedPdf
              ? '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg>'
              : '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>'
            }
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <p class="slot-title-wrap text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(pdfLabel)}</p>
              ${isCachedPdf ? `<span title="${escapeHtml(I18N[state.lang].pdfCachedBadge)}" class="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-500/18 text-emerald-600 dark:text-emerald-300 shrink-0"><svg class="w-2.5 h-2.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg></span>` : ''}
            </div>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">${escapeHtml(metaTxt || '')}</p>
          </div>
        </div>
      `;

      const btnWrap = document.createElement('div');
      btnWrap.className = 'flex items-center gap-1.5 shrink-0';

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'ios-press min-h-[44px] px-3 py-2 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 text-xs font-semibold transition';
      prevBtn.textContent = state.lang === 'en' ? 'Preview' : 'Önizle';
      prevBtn.addEventListener('click', () => {
        void previewLessonMaterial(material);
      });
      btnWrap.appendChild(prevBtn);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ios-press min-h-[44px] shrink-0 px-3.5 py-2 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/20 text-rose-600 dark:text-rose-300 text-xs font-bold transition';
      openBtn.textContent = state.lang === 'en' ? 'Download' : 'İndir';
      openBtn.addEventListener('click', () => {
        openOrDownloadLessonMaterial(material);
      });
      btnWrap.appendChild(openBtn);
      row.appendChild(btnWrap);
      listEl.appendChild(row);
    });

    if (originEl && window.__INONU_FX__?.openSharedElement(modal, card, { originEl })) {
      syncModalScrollLock();
      window.__INONU_BACK_NAV__?.sync('open');
      return;
    }
    openAnimatedModal(modal, card);
  }

  function closeLessonPdfsModal() {
    const modal = document.getElementById('lessonPdfsModal');
    const card = document.getElementById('lessonPdfsModalCard');
    if (!modal || modal.classList.contains('hidden') || card?.classList.contains('is-sheet-dismissing')) {
      (window.__INONU_FX__ as any)?.clearSharedOrigin?.(modal);
      syncModalScrollLock();
      return;
    }
    if (window.__INONU_FX__?.closeSharedElement(modal, card, () => syncModalScrollLock())) {
      window.__INONU_BACK_NAV__?.sync('close');
      return;
    }
    closeAnimatedModal(modal, card);
  }

  // ==================== CALENDAR (.ics) ====================
  function exportSlotsToIcs(slots, filename) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Inonu Tip Donem I//TR', 'CALSCALE:GREGORIAN'];
    for (const slot of slots) {
      const [d, m, y] = slot.date.split('.');
      const [startT, endT] = slot.time.split('-');
      const [sh, sm] = startT.split('.');
      const [eh, em] = endT.split('.');
      const locStr = state.lang === 'en' ? 'İnönü University Faculty of Medicine' : 'İnönü Üniversitesi Tıp Fakültesi';
      const codePrefix = slot.code ? `${slot.code} - ` : '';
      lines.push(
        'BEGIN:VEVENT',
        `UID:${y}${m}${d}-${slot.slotNo}-${state.lang}@inonu-tip`,
        `DTSTART:${y}${m}${d}T${sh}${sm}00`,
        `DTEND:${y}${m}${d}T${eh}${em}00`,
        `SUMMARY:${codePrefix}${slot.title}`.replace(/[,;]/g, ' '),
        `DESCRIPTION:${slot.instructor ? slot.instructor + ' ' : ''}${slot.group || ''}`.trim().replace(/[,;]/g, ' '),
        `LOCATION:${locStr}`,
        'END:VEVENT'
      );
    }
    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(t('icsSavedToast'));
  }

  // ==================== OPTIONAL STUDENT AUTH MODAL & ADMIN CONTROLLER ====================
  let activeAnnouncementsList = [];
  let announcementsInitialFetchDone = false;
  let cancelledLessonsList = loadStore('cancelledLessonsCache', []);
  let cancelledLessonsMap = {};
  let cancelledLessonsUnsub = null;
  let lessonMaterialsMap = {};
  let lessonMaterialsInitialFetchDone = false;
  let lessonMaterialsInFlightPromise = null;
  let lessonMaterialsUnsub = null;
  let lessonMaterialsRetryTimer = null;

  function buildCancelledMapKey(prog, dateStr, slotNo) {
    const cleanProg = prog === 'en' ? 'en' : 'tr';
    const cleanDate = String(dateStr || '').trim();
    const cleanSlot = Number(slotNo) || 0;
    return `${cleanProg}|${cleanDate}|${cleanSlot}`;
  }

  function rebuildCancelledLessonsMap(list) {
    const nextMap = {};
    (Array.isArray(list) ? list : []).forEach((item) => {
      if (!item || !item.date || !item.slotNo) return;
      const key = buildCancelledMapKey(item.targetProg, item.date, item.slotNo);
      nextMap[key] = item;
    });
    cancelledLessonsMap = nextMap;
  }
  rebuildCancelledLessonsMap(cancelledLessonsList);

  function getCancelledLessonInfo(slot, progOverride) {
    if (!slot || !slot.date || !slot.slotNo) return null;
    const prog = progOverride || (state.lang === 'en' ? 'en' : 'tr');
    return cancelledLessonsMap[buildCancelledMapKey(prog, slot.date, slot.slotNo)] || null;
  }

  function applyLoadedCancelledLessonsList(list) {
    cancelledLessonsList = Array.isArray(list) ? list : [];
    rebuildCancelledLessonsMap(cancelledLessonsList);
    saveStore('cancelledLessonsCache', cancelledLessonsList);
    if (typeof adminState !== 'undefined' && adminState) {
      adminState.cancelledLessons = [...cancelledLessonsList];
    }
    invalidateScheduleRenderCache();
    runWithStaggerSuppressed(() => {
      if (state.activeTab === 'daily') renderDailyView();
      if (state.activeTab === 'weekly') renderWeeklyView();
      if (state.activeTab === 'search') renderSearchView();
    });
    const adminModalEl = document.getElementById('adminModal');
    if (adminModalEl && !adminModalEl.classList.contains('hidden')) {
      renderAdminCancelDaySlots();
      renderAdminCancelledList();
    }
    const instModalEl = document.getElementById('instructorModal');
    if (instModalEl && !instModalEl.classList.contains('hidden') && activeDetailModalValue) {
      renderSlotDetailModalContent(activeDetailModalMode, activeDetailModalValue);
    }
  }

  async function refreshCancelledLessons() {
    const api = window.__INONU_AUTH__;
    if (!api || typeof api.loadCancelledLessons !== 'function') return;
    try {
      const list = await api.loadCancelledLessons();
      applyLoadedCancelledLessonsList(list);
    } catch {}
  }

  function buildLessonMaterialsMap(list) {
    const nextMap = {};
    (Array.isArray(list) ? list : []).forEach((m) => {
      if (!m || !m.date) return;
      const k1 = `${m.date}_${m.slotNo}`;
      const k2 = normLessonMatKey(m.date, m.slotNo);
      if (!Array.isArray(nextMap[k1])) nextMap[k1] = [];
      nextMap[k1].push(m);
      if (k2 && k2 !== k1) {
        if (!Array.isArray(nextMap[k2])) nextMap[k2] = [];
        nextMap[k2].push(m);
      }
    });
    return nextMap;
  }

  function saveCachedLessonMaterialsMeta(list) {
    try {
      const slim = (Array.isArray(list) ? list : []).map((m) => ({
        id: m.id,
        date: m.date,
        slotNo: m.slotNo,
        targetProg: m.targetProg || '',
        title: m.title || '',
        sourceType: m.sourceType || '',
        pdfUrl: m.pdfUrl || '',
        chunkCount: Number(m.chunkCount) || 0,
        pdfName: m.pdfName || '',
        fileSize: Number(m.fileSize) || 0,
        hasInlinePdfData: Boolean(m.pdfData),
        createdAtMs: m.createdAtMs || 0,
        updatedAtMs: m.updatedAtMs || 0
      }));
      saveStore('lessonMaterialsMetaCache', slim);
    } catch {}
  }

  function hydrateCachedLessonMaterials() {
    try {
      const fullCached = loadStore('lessonMaterialsFullCache', null);
      if (Array.isArray(fullCached) && fullCached.length > 0) {
        lessonMaterialsMap = buildLessonMaterialsMap(fullCached);
        return;
      }
    } catch {}
    const cached = loadStore('lessonMaterialsMetaCache', null);
    if (!Array.isArray(cached) || cached.length === 0) return;
    if (Object.keys(lessonMaterialsMap).length > 0) return;
    lessonMaterialsMap = buildLessonMaterialsMap(cached);
  }

  function applyLoadedLessonMaterialsList(list) {
    const safeList = Array.isArray(list) ? list : [];
    lessonMaterialsMap = buildLessonMaterialsMap(safeList);
    lessonMaterialsInitialFetchDone = true;
    (window as any).__INONU_MATERIALS_LOADING__ = false;
    if (lessonMaterialsRetryTimer) {
      clearTimeout(lessonMaterialsRetryTimer);
      lessonMaterialsRetryTimer = null;
    }
    saveCachedLessonMaterialsMeta(safeList);
    try {
      saveStore('lessonMaterialsFullCache', safeList);
    } catch {}
    window.dispatchEvent(new Event('inonu-materials-updated'));
    lastDailyRenderSig = '';
    lastWeeklyRenderSig = '';
    runWithStaggerSuppressed(() => {
      if (state.activeTab === 'daily') renderDailyView();
      else if (state.activeTab === 'weekly') renderWeeklyView();
      else if (state.activeTab === 'search') renderSearchView();
    });
  }

  async function refreshLessonMaterials(force = false) {
    const api = window.__INONU_AUTH__;
    if (!lessonMaterialsInitialFetchDone) {
      (window as any).__INONU_MATERIALS_LOADING__ = true;
    }
    if (!api || typeof api.loadAllLessonMaterials !== 'function') {
      try {
        const resp = await fetch('/api/materials', { cache: 'no-store' });
        if (resp.ok) {
          const json = await resp.json();
          if (json && Array.isArray(json.materials)) {
            applyLoadedLessonMaterialsList(json.materials);
          }
        }
      } catch {}
      (window as any).__INONU_MATERIALS_LOADING__ = false;
      window.dispatchEvent(new Event('inonu-materials-updated'));
      return;
    }
    if (lessonMaterialsInFlightPromise && !force) {
      return lessonMaterialsInFlightPromise;
    }
    if (lessonMaterialsInitialFetchDone && !force) {
      (window as any).__INONU_MATERIALS_LOADING__ = false;
      runWithStaggerSuppressed(() => {
        if (state.activeTab === 'daily') renderDailyView();
        else if (state.activeTab === 'weekly') renderWeeklyView();
        else if (state.activeTab === 'search') renderSearchView();
      });
      return;
    }
    const req = (async () => {
      try {
        const list = await api.loadAllLessonMaterials();
        applyLoadedLessonMaterialsList(list);
        return list;
      } catch {
        (window as any).__INONU_MATERIALS_LOADING__ = false;
        window.dispatchEvent(new Event('inonu-materials-updated'));
        if (!lessonMaterialsInitialFetchDone && !lessonMaterialsRetryTimer) {
          lessonMaterialsRetryTimer = setTimeout(() => {
            lessonMaterialsRetryTimer = null;
            void refreshLessonMaterials(true);
          }, 1800);
        }
        return [];
      } finally {
        if (lessonMaterialsInFlightPromise === req) {
          lessonMaterialsInFlightPromise = null;
        }
      }
    })();
    lessonMaterialsInFlightPromise = req;
    return req;
  }

  function renderDailyAnnouncements() {
    const container = document.getElementById('dailyAnnouncementsContainer');
    if (!container) return;
    const loc = I18N[state.lang];
    const isEn = state.lang === 'en';
    container.innerHTML = '';

    const session = getActiveAuthSession();
    const studentGroup = state.myMbuGroup || (session ? session.group : '');
    const studentLab = state.myLabGroup || '';
    const activeProg = state.lang === 'en' ? 'en' : 'tr';
    const isAdminAllPreview = Boolean(session && session.isAdmin && !state.myMbuGroup);
    const nowMs = Date.now();
    const visibleAnns = (activeAnnouncementsList || []).filter((ann) => {
      if (ann.publishAtMs && Number(ann.publishAtMs) > nowMs) return false;
      if (ann.expiresAtMs && Number(ann.expiresAtMs) > 0 && Number(ann.expiresAtMs) <= nowMs) return false;
      if (ann.targetStudentHash) {
        if (isAdminAllPreview) return true;
        return Boolean(session?.hash && session.hash.toLowerCase() === String(ann.targetStudentHash).toLowerCase());
      }
      if (ann.targetGroup && !isAdminAllPreview && ann.targetGroup !== studentGroup) return false;
      if (ann.targetLab && !isAdminAllPreview && !doesLabTargetMatch(ann.targetLab, studentLab)) return false;
      if (ann.targetProg && ann.targetProg !== activeProg) return false;
      return true;
    });

    if (!announcementsInitialFetchDone && (!Array.isArray(visibleAnns) || visibleAnns.length === 0)) {
      container.classList.remove('hidden');
      const skCard = document.createElement('div');
      skCard.className = 'ios-glass rounded-2xl px-3.5 py-3 space-y-2';
      skCard.innerHTML = `
        <div class="flex items-center gap-2">
          <div class="skeleton-shimmer h-4 w-14 rounded-full"></div>
          <div class="skeleton-shimmer h-4 w-40 rounded-lg"></div>
        </div>
        <div class="skeleton-shimmer h-3 w-4/5 rounded-lg"></div>
      `;
      container.appendChild(skCard);
      return;
    }

    delete document.documentElement.dataset.annMood;

    if (!Array.isArray(visibleAnns) || visibleAnns.length === 0) {
      container.classList.add('hidden');
      return;
    }
    container.classList.remove('hidden');

    const READ_ANN_STORAGE_KEY = 'inonu_read_ann_ids_v1';
    const loadReadAnnMap = (): Record<string, string> => {
      try {
        const raw = localStorage.getItem(READ_ANN_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    };
    const saveReadAnnMap = (map: Record<string, string>) => {
      try {
        localStorage.setItem(READ_ANN_STORAGE_KEY, JSON.stringify(map));
      } catch {
        // ignore
      }
    };
    const getAnnReadStamp = (a: any) =>
      String(a.updatedAtMs || a.createdAtMs || `${a.title || ''}|${a.message || ''}`).slice(0, 120);

    const readMap = loadReadAnnMap();
    const unreadAnns: any[] = [];
    const readAnns: any[] = [];
    visibleAnns.forEach((ann) => {
      const id = String(ann.id || '');
      if (id && readMap[id] === getAnnReadStamp(ann)) {
        readAnns.push(ann);
      } else {
        unreadAnns.push(ann);
      }
    });

    const buildAnnCard = (ann: any, idx: number, isRead: boolean) => {
      const tone = ann.tone === 'urgent' ? 'urgent' : ann.tone === 'warn' ? 'warn' : 'info';
      const badgeCls =
        tone === 'urgent'
          ? 'bg-rose-500/20 text-rose-700 dark:text-rose-200 border border-rose-500/30'
          : tone === 'warn'
            ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/30'
            : 'bg-blue-500/18 text-blue-700 dark:text-blue-300 border border-blue-500/25';
      const badgeLabel =
        tone === 'urgent' ? loc.adminAnnBadgeUrgent : tone === 'warn' ? loc.adminAnnBadgeWarn : loc.adminAnnBadgeInfo;

      const scopeChips = [];
      if (ann.targetStudentHash) {
        scopeChips.push(isEn ? 'Personal' : 'Sana Özel');
      } else {
        if (ann.targetGroup) scopeChips.push(`MBU ${ann.targetGroup}`);
        if (ann.targetLab) scopeChips.push(`LAB ${ann.targetLab}`);
      }
      const scopeBadgeHtml = scopeChips.length > 0
        ? `<span class="px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 shrink-0">${escapeHtml(scopeChips.join(' · '))}</span>`
        : '';

      const justRestoredId = container.dataset.justRestoredAnnId || '';
      const isJustRestored = !isRead && justRestoredId && String(ann.id || '') === justRestoredId;
      const card = document.createElement('div');
      card.dataset.annId = String(ann.id || '');
      card.dataset.annTone = tone;
      card.className = `ios-glass ann-card-${tone} ${isJustRestored ? 'ann-card-enter-up ' : !isRead && !suppressEntryStagger ? 'ios-stagger-item ' : isRead ? 'ann-read-item-stagger ' : ''}rounded-2xl px-3.5 py-3 space-y-1 transition-all duration-300`;
      if (!isRead && !suppressEntryStagger && !isJustRestored) {
        card.style.setProperty('--stagger-delay', `${Math.min(idx, 4) * 35}ms`);
      } else if (isRead) {
        card.style.setProperty('--ann-read-delay', `${Math.min(idx, 5) * 35}ms`);
      }
      const newBadgeHtml = !isRead
        ? `<span class="ann-new-badge">${isEn ? 'NEW' : 'YENİ'}</span>`
        : '';
      const markReadBtnHtml = ann.id
        ? `<div class="ann-controls"><button type="button" data-ann-mark-read="${escapeHtml(String(ann.id))}" class="ann-ctrl-btn ann-btn-read ios-press ${isRead ? 'is-active' : ''}" aria-label="${isRead ? (isEn ? 'Mark unread' : 'Okunmadı yap') : (isEn ? 'Mark as read' : 'Okundu olarak işaretle')}" title="${isRead ? (isEn ? 'Mark unread' : 'Okunmadı yap') : (isEn ? 'Mark as read' : 'Okundu olarak işaretle')}"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg></button></div>`
        : '';
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
            ${newBadgeHtml}
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${badgeCls}">${escapeHtml(badgeLabel)}</span>
            ${scopeBadgeHtml}
            <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(ann.title)}</h4>
          </div>
          ${markReadBtnHtml}
        </div>
        <p class="text-xs text-slate-700 dark:text-slate-200/95 leading-relaxed whitespace-pre-line">${escapeHtml(ann.message)}</p>
      `;
      const markBtn = card.querySelector<HTMLButtonElement>('[data-ann-mark-read]');
      if (markBtn) {
        const stopTouch = (ev: Event) => ev.stopPropagation();
        markBtn.addEventListener('touchstart', stopTouch, { passive: true });
        markBtn.addEventListener('mousedown', stopTouch);
        markBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (card.dataset.animatingRead === '1') return;
          card.dataset.animatingRead = '1';
          triggerHaptic('light');
          const key = String(ann.id);
          if (isRead) {
            markBtn.classList.remove('is-active');
            card.classList.add('ann-card-exit-up');
            container.dataset.justRestoredAnnId = key;
            window.setTimeout(() => {
              const nextMap = loadReadAnnMap();
              delete nextMap[key];
              saveReadAnnMap(nextMap);
              runWithStaggerSuppressed(() => renderDailyAnnouncements());
            }, 220);
          } else {
            markBtn.classList.add('is-active');
            card.classList.add('ann-card-exit-down');
            container.dataset.justMovedToRead = '1';
            window.setTimeout(() => {
              const nextMap = loadReadAnnMap();
              nextMap[key] = getAnnReadStamp(ann);
              saveReadAnnMap(nextMap);
              runWithStaggerSuppressed(() => renderDailyAnnouncements());
            }, 240);
          }
        });
      }
      if (session && (session.isAdmin || canAccessAdminTab('announcements'))) {
        bindAdminLongPress(card, () => openAdminAnnQuickModal(ann));
      }
      return card;
    };

    unreadAnns.forEach((ann, idx) => {
      container.appendChild(buildAnnCard(ann, idx, false));
    });
    delete container.dataset.justRestoredAnnId;

    if (readAnns.length > 0) {
      const wasExpanded = container.dataset.readAnnsOpen === '1';
      const shouldPulse = container.dataset.justMovedToRead === '1';
      delete container.dataset.justMovedToRead;

      const groupWrap = document.createElement('div');
      groupWrap.className = 'ann-read-group';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = `ios-press ios-glass ann-read-toggle w-full rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition ${wasExpanded ? 'is-open ' : ''}${shouldPulse ? 'ann-read-pulse' : ''}`;
      toggleBtn.setAttribute('aria-expanded', wasExpanded ? 'true' : 'false');
      const countLabel = isEn
        ? `Read Announcements (${readAnns.length})`
        : `Okunan Duyurular (${readAnns.length})`;
      toggleBtn.innerHTML = `
        <span class="flex items-center gap-2 min-w-0">
          <span class="w-6 h-6 rounded-full ios-pill-control flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
            </svg>
          </span>
          <span class="text-xs font-bold text-slate-700 dark:text-slate-200 truncate">${escapeHtml(countLabel)}</span>
        </span>
        <svg class="ann-read-chevron w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/>
        </svg>
      `;

      const accordionWrap = document.createElement('div');
      accordionWrap.className = `ann-read-accordion ${wasExpanded ? 'is-open' : ''}`;

      const accordionInner = document.createElement('div');
      accordionInner.className = 'ann-read-accordion-inner';

      const listWrap = document.createElement('div');
      listWrap.className = 'ann-read-list space-y-2 pt-0.5';
      readAnns.forEach((ann, idx) => {
        listWrap.appendChild(buildAnnCard(ann, idx, true));
      });

      accordionInner.appendChild(listWrap);
      accordionWrap.appendChild(accordionInner);

      toggleBtn.addEventListener('click', () => {
        const nextOpen = !accordionWrap.classList.contains('is-open');
        container.dataset.readAnnsOpen = nextOpen ? '1' : '0';
        if (nextOpen) {
          listWrap.querySelectorAll<HTMLElement>('.ann-read-item-stagger').forEach((el) => {
            el.style.animation = 'none';
            void el.offsetWidth;
            el.style.animation = '';
          });
        }
        accordionWrap.classList.toggle('is-open', nextOpen);
        toggleBtn.classList.toggle('is-open', nextOpen);
        toggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        triggerHaptic('selection');
      });

      groupWrap.appendChild(toggleBtn);
      groupWrap.appendChild(accordionWrap);
      container.appendChild(groupWrap);
    } else {
      delete container.dataset.justMovedToRead;
    }
  }

  async function refreshDailyAnnouncements(force = false) {
    const api = window.__INONU_AUTH__;
    if (!api || typeof api.loadActiveAnnouncements !== 'function') {
      announcementsInitialFetchDone = true;
      runWithStaggerSuppressed(() => renderDailyAnnouncements());
      return;
    }
    void refreshLessonMaterials(force);
    try {
      activeAnnouncementsList = await api.loadActiveAnnouncements();
    } catch (e) {
      activeAnnouncementsList = [];
    }
    announcementsInitialFetchDone = true;
    runWithStaggerSuppressed(() => renderDailyAnnouncements());
  }

  function getActiveAuthSession() {
    const api = window.__INONU_AUTH__;
    if (!api || typeof api.verifyStudentHash !== 'function') return null;
    const saved = loadStore('authSession', null);
    if (!saved || typeof saved.hash !== 'string') return null;
    if (typeof saved.name !== 'string' || !saved.name.trim()) return null;

    const allowMeta = api.verifyStudentHash(saved.hash);
    let resolvedGroup = allowMeta ? allowMeta.group : '';
    let resolvedProg = allowMeta ? allowMeta.prog : '';
    let source = 'allowlist';

    if (!allowMeta) {
      const validHash = typeof api.isValidAuthHash === 'function' ? api.isValidAuthHash(saved.hash) : /^[a-f0-9]{32}$/.test(saved.hash);
      const validCustomGroup = typeof saved.group === 'string' && ['I', 'II', 'III', 'IV', 'V'].includes(saved.group);
      if (saved.source === 'custom' && validHash && validCustomGroup) {
        resolvedGroup = saved.group;
        resolvedProg = saved.prog === 'en' ? 'en' : 'tr';
        source = 'custom';
      } else {
        return null;
      }
    }

    const cloudKey = (typeof saved.cloudKey === 'string' && typeof api.isValidCloudDocId === 'function' && api.isValidCloudDocId(saved.cloudKey))
      ? saved.cloudKey
      : '';
    const isAdmin = Boolean(
      saved.isAdmin === true &&
      typeof api.isAdminStudentHash === 'function' &&
      api.isAdminStudentHash(saved.hash)
    );

    const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
    const progRole = !isAdmin
      ? (liveExtras?.getProgramAdminRoleForHash?.(saved.hash) || null)
      : null;
    const expectedPaSig = progRole?.isProgramAdmin
      ? String(liveExtras?.getProgramAdminPasswordSigForHash?.(saved.hash) || '')
      : '';
    const paVerified = Boolean(
      saved.programAdminVerified === true &&
      expectedPaSig &&
      typeof saved.programAdminPwdSig === 'string' &&
      saved.programAdminPwdSig === expectedPaSig
    );
    const isProgramAdmin = Boolean(!isAdmin && progRole && progRole.isProgramAdmin && paVerified);
    const programAdminProgs = isProgramAdmin && Array.isArray(progRole?.progs) ? progRole.progs : [];
    const programAdminLockedProg = isProgramAdmin ? (progRole?.lockedProg || '') : '';
    const programAdminPermissions = isProgramAdmin && progRole?.permissions ? progRole.permissions : undefined;

    const canUseCloudSecret = isAdmin || isProgramAdmin;
    const adminSecret = (canUseCloudSecret && typeof saved.adminSecret === 'string' && /^[a-f0-9]{64}$/.test(saved.adminSecret))
      ? saved.adminSecret
      : '';
    if (adminSecret && typeof api.setAdminWriteSecret === 'function') {
      api.setAdminWriteSecret(adminSecret);
    } else if (!canUseCloudSecret && typeof api.clearAdminWriteSecret === 'function') {
      api.clearAdminWriteSecret();
    }

    return {
      hash: saved.hash,
      cloudKey,
      last4: typeof saved.last4 === 'string' ? saved.last4 : '••••',
      group: resolvedGroup,
      prog: resolvedProg,
      name: saved.name.trim().toLocaleUpperCase('tr-TR'),
      source,
      isAdmin,
      isProgramAdmin,
      programAdminProgs,
      programAdminLockedProg,
      programAdminPermissions,
      isAssistant: isProgramAdmin,
      assistantPermissions: programAdminPermissions,
      adminSecret
    };
  }

  function canAccessAdminTab(tabKey) {
    const session = getActiveAuthSession();
    if (!session) return false;
    if (session.isAdmin) return true;
    if (!session.isProgramAdmin || !session.programAdminPermissions) return false;
    if (!tabKey || tabKey === 'hub') return true;
    const p = session.programAdminPermissions;
    if (tabKey === 'announcements') return Boolean(p.announcements);
    if (tabKey === 'cancellations') return Boolean(p.cancellations);
    if (tabKey === 'materials') return Boolean(p.materials);
    if (tabKey === 'exams') return Boolean(p.exams);
    if (tabKey === 'extras-overrides') return Boolean(p.overrides);
    if (tabKey === 'extras-extra-lessons') return Boolean(p.extraLessons);
    if (tabKey === 'extras-polls') return Boolean(p.polls);
    if (tabKey === 'extras-feedback') return Boolean(p.feedback);
    return false;
  }

  function updateAuthSessionSummary() {
    const titleEl = document.getElementById('authSessionTitle');
    const descEl = document.getElementById('authSessionDesc');
    const infoBtn = document.getElementById('btnAuthActionInfo');
    const dailyBtn = document.getElementById('btnAuthActionDaily');
    const dailyIcon = document.getElementById('authActionDailyIcon');
    const dailyLabel = document.getElementById('btnAuthActionDailyLabel');
    const welcomeBarEl = document.getElementById('dailyWelcomeBar');
    const welcomeTextEl = document.getElementById('dailyWelcomeText');
    const welcomeGroupEl = document.getElementById('dailyWelcomeGroupPill');
    const adminCardEl = document.getElementById('adminSettingsCard');
    const adminCardTitleEl = document.getElementById('adminCardTitle');
    const adminCardDescEl = document.getElementById('adminCardDesc');
    const btnOpenAdminEl = document.getElementById('btnOpenAdminModal');
    const loc = I18N[state.lang];
    const isEn = state.lang === 'en';
    const session = getActiveAuthSession();

    if (adminCardEl) {
      const hasAdminCard = Boolean(session && (session.isAdmin || session.isProgramAdmin));
      adminCardEl.classList.toggle('hidden', !hasAdminCard);
      if (session?.isAdmin) {
        if (adminCardTitleEl) adminCardTitleEl.textContent = loc.adminCardTitle;
        if (adminCardDescEl) adminCardDescEl.textContent = loc.adminCardDesc;
        if (btnOpenAdminEl) btnOpenAdminEl.textContent = loc.adminOpenBtn;
      } else if (session?.isProgramAdmin) {
        const progTag = (session.programAdminProgs || []).map((p) => p.toUpperCase()).join(' & ') || 'TR';
        if (adminCardTitleEl) adminCardTitleEl.textContent = isEn ? `Admin Settings (${progTag})` : `Admin Ayarları (${progTag})`;
        if (adminCardDescEl) adminCardDescEl.textContent = isEn ? 'Restricted program management tools' : `${progTag} programı için kısıtlı yönetim araçları`;
        if (btnOpenAdminEl) btnOpenAdminEl.textContent = isEn ? 'Admin Settings' : 'Admin Ayarları';
      }
      (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
    }

    if (!session) {
      if (titleEl) titleEl.textContent = loc.authGuestTitle;
      if (descEl) descEl.textContent = loc.authGuestDesc;
      if (infoBtn) {
        infoBtn.textContent = loc.authLoginShortBtn;
        infoBtn.className = 'ios-press w-full min-[360px]:w-auto min-h-[44px] justify-center px-3.5 py-2 rounded-full bg-blue-500/15 hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 text-xs font-semibold transition text-center';
      }
      if (dailyBtn) {
        dailyBtn.className = 'daily-action-pill ios-press rounded-full ios-pill-control hover:bg-blue-500/15 font-semibold text-blue-600 dark:text-blue-400 shadow-2xs transition';
      }
      if (dailyIcon) {
        dailyIcon.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1"></path>';
      }
      if (dailyLabel) dailyLabel.textContent = loc.authLoginShortBtn;
      if (welcomeBarEl) welcomeBarEl.classList.add('hidden');
      if (welcomeTextEl) welcomeTextEl.textContent = '';
      if (welcomeGroupEl) welcomeGroupEl.textContent = '';
      return;
    }

    if (titleEl) titleEl.textContent = loc.authSessionTitle;
    if (descEl) {
      const revealFn = (window as any).__INONU_ADMIN_SECURITY__?.renderRevealableIdHtml;
      const maskedHtml = (session.isAdmin && typeof revealFn === 'function')
        ? revealFn({
            maskedText: `•••••••${session.last4}`,
            authHash: session.hash,
            last4: session.last4,
            studentName: session.name,
            className: 'font-mono font-bold text-slate-800 dark:text-slate-100 tabular-nums',
          })
        : `<span class="masked-id-dots">•••••••</span><span class="font-mono font-bold">${escapeHtml(session.last4)}</span>`;
      const groupText = loc.authWelcomeGroupBadge ? loc.authWelcomeGroupBadge(session.group) : `Grup ${session.group}`;
      const progTag = (session.programAdminProgs || []).map((p) => p.toUpperCase()).join('+');
      const adminTag = session.isAdmin
        ? ` • ${loc.authAdminPwdBadge}`
        : session.isProgramAdmin
          ? ` • ${progTag} ADMIN`
          : '';
      descEl.innerHTML = session.name
        ? `${escapeHtml(session.name)} • ${maskedHtml} • ${escapeHtml(groupText)}${escapeHtml(adminTag)}`
        : `${maskedHtml} • ${escapeHtml(groupText)}${escapeHtml(adminTag)}`;
    }
    if (infoBtn) {
      infoBtn.textContent = loc.authLogoutBtn;
      infoBtn.className = 'ios-press w-full min-[360px]:w-auto min-h-[44px] justify-center px-3.5 py-2 rounded-full bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-semibold transition text-center';
    }
    if (dailyBtn) {
      dailyBtn.className = 'daily-action-pill ios-press rounded-full ios-pill-control hover:bg-rose-500/15 font-semibold text-rose-600 dark:text-rose-400 shadow-2xs transition';
    }
    if (dailyIcon) {
      dailyIcon.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"></path>';
    }
    if (dailyLabel) dailyLabel.textContent = loc.authLogoutBtn;

    if (welcomeBarEl && welcomeTextEl) {
      welcomeTextEl.textContent = loc.authWelcomeGreeting(session.name);
      if (welcomeGroupEl) {
        welcomeGroupEl.textContent = session.isAdmin
          ? `${loc.authWelcomeGroupBadge(session.group)} • ${loc.authAdminPwdBadge}`
          : session.isProgramAdmin
            ? `${loc.authWelcomeGroupBadge(session.group)} • Admin`
            : loc.authWelcomeGroupBadge(session.group);
      }
      welcomeBarEl.classList.remove('hidden');
    }
  }

  function showAuthError(msg) {
    const errEl = document.getElementById('authErrorMsg');
    const cardEl = document.getElementById('authGateCard');
    if (errEl) {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
    if (cardEl) {
      cardEl.classList.remove('ios-shake');
      void cardEl.offsetWidth;
      cardEl.classList.add('ios-shake');
    }
    triggerHaptic('error');
  }

  function clearAuthError() {
    const errEl = document.getElementById('authErrorMsg');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
  }

  let authLoginStep = 'id';
  let authPendingAdminId = '';
  let authPendingRole = 'admin';
  let authPendingProgs: string[] = [];
  let siteRequireStudentLogin = loadStore('siteRequireLoginCache', false) === true;
  let siteRequireLoginForPdf = loadStore('siteRequireLoginForPdfCache', true) !== false;
  let siteAccessUpdatedAtMs = Number(loadStore('siteAccessUpdatedAtMs', 0)) || 0;
  let siteAccessSettingsUnsub = null;
  let authGateOpenedByLock = false;

  function isSiteLoginLocked() {
    if (!siteRequireStudentLogin) return false;
    const session = getActiveAuthSession();
    return !session;
  }

  function storeAdminPasswordCredential(password: string) {
    const cleanPwd = String(password || '').trim();
    if (!cleanPwd || typeof window === 'undefined' || typeof navigator === 'undefined') return;
    try {
      const Ctor = (window as unknown as {
        PasswordCredential?: new (data: { id: string; name?: string; password: string }) => Credential;
      }).PasswordCredential;
      if (typeof Ctor === 'function' && navigator.credentials && typeof navigator.credentials.store === 'function') {
        const cred = new Ctor({
          id: 'inonu-tip-admin',
          name: 'İnönü Tıp Yönetici',
          password: cleanPwd,
        });
        void navigator.credentials.store(cred).catch(() => undefined);
      }
    } catch {
      // Ignore browsers without Credential Management API
    }
  }

  function syncAdminPwdFormFieldState(visible: boolean) {
    const userInp = document.getElementById('adminNewPwdUsernameInput') as HTMLInputElement | null;
    const pwdInp = document.getElementById('adminNewPwdInput') as HTMLInputElement | null;
    if (userInp) userInp.disabled = !visible;
    if (pwdInp) {
      pwdInp.disabled = !visible;
      if (!visible) pwdInp.value = '';
    }
  }

  function syncAuthStepUI() {
    const loc = I18N[state.lang];
    const isEn = state.lang === 'en';
    const idWrap = document.getElementById('authStudentIdWrap');
    const pwdWrap = document.getElementById('authAdminPasswordWrap');
    const idInp = document.getElementById('authStudentIdInput') as HTMLInputElement | null;
    const userInp = document.getElementById('authAdminUsernameInput') as HTMLInputElement | null;
    const pwdInp = document.getElementById('authAdminPasswordInput') as HTMLInputElement | null;
    const subtitleEl = document.getElementById('authSubtitle');
    const submitEl = document.getElementById('btnAuthSubmit');
    const backBtnEl = document.getElementById('btnAuthBackToId');
    const chipEl = document.getElementById('authStep2IdChip');
    const badgeEl = document.getElementById('authAdminPwdBadge');
    const pwdLblEl = document.getElementById('authAdminPwdLabel');
    const isPwdStep = authLoginStep === 'password';
    const isProgramAdminStep = isPwdStep && authPendingRole === 'program-admin';
    const isLockedGate = isSiteLoginLocked();

    if (idWrap) idWrap.classList.toggle('hidden', isPwdStep);
    if (pwdWrap) pwdWrap.classList.toggle('hidden', !isPwdStep);
    if (idInp) idInp.disabled = isPwdStep;
    if (userInp) {
      userInp.disabled = !isPwdStep;
      userInp.value = isProgramAdminStep ? 'inonu-tip-program-admin' : 'inonu-tip-admin';
    }
    if (pwdInp) pwdInp.disabled = !isPwdStep;
    if (badgeEl) {
      if (isProgramAdminStep) {
        const tag = authPendingProgs.length > 0 ? `${authPendingProgs.map((p) => p.toUpperCase()).join('/')} Admin` : 'Admin';
        badgeEl.textContent = tag;
      } else {
        badgeEl.textContent = loc.authAdminPwdBadge;
      }
    }
    if (pwdLblEl) {
      pwdLblEl.textContent = isProgramAdminStep
        ? (isEn ? 'Admin Password' : 'Admin Şifresi')
        : loc.authAdminPwdLabel;
    }
    if (subtitleEl) {
      subtitleEl.textContent = isPwdStep
        ? (isProgramAdminStep
            ? (isEn ? 'Enter the program admin password to continue.' : 'Admin yetkisiyle giriş yapmak için şifreni gir.')
            : loc.authAdminStepSubtitle)
        : (isLockedGate ? loc.authLockedSubtitle : loc.authSubtitle);
    }
    if (submitEl) submitEl.textContent = isPwdStep ? loc.authAdminVerifyBtn : loc.authSubmitBtn;
    if (backBtnEl) backBtnEl.textContent = loc.authAdminChangeIdBtn;
    if (chipEl && authPendingAdminId) {
      chipEl.textContent = `•••••••${authPendingAdminId.slice(-4)}`;
    }
    (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
  }

  function setAuthLoginStep(step, cleanedId = '', role = 'admin', progs: string[] = []) {
    const nextStep = step === 'password' ? 'password' : 'id';
    const idWrap = document.getElementById('authStudentIdWrap');
    const pwdWrap = document.getElementById('authAdminPasswordWrap');
    const idInp = document.getElementById('authStudentIdInput');
    const pwdInp = document.getElementById('authAdminPasswordInput');

    authLoginStep = nextStep;
    authPendingAdminId = nextStep === 'password' ? String(cleanedId || '') : '';
    authPendingRole = nextStep === 'password' ? (role === 'program-admin' ? 'program-admin' : 'admin') : 'admin';
    authPendingProgs = nextStep === 'password' && Array.isArray(progs) ? progs : [];
    syncAuthStepUI();

    if (nextStep === 'password') {
      if (pwdInp) pwdInp.value = '';
      if (pwdWrap) {
        pwdWrap.classList.remove('ios-stagger-item');
        void pwdWrap.offsetWidth;
        pwdWrap.classList.add('ios-stagger-item');
      }
    } else {
      if (pwdInp) {
        pwdInp.value = '';
        pwdInp.type = 'password';
      }
      const eyeOpen = document.getElementById('iconPwdEyeOpen');
      const eyeClosed = document.getElementById('iconPwdEyeClosed');
      if (eyeOpen) eyeOpen.classList.remove('hidden');
      if (eyeClosed) eyeClosed.classList.add('hidden');
      if (idWrap) {
        idWrap.classList.remove('ios-stagger-item');
        void idWrap.offsetWidth;
        idWrap.classList.add('ios-stagger-item');
      }
      if (cleanedId && idInp) {
        idInp.value = cleanedId;
      }
    }
  }

  function getStudentPrefs(hash) {
    if (!hash) return {};
    const all = loadStore('studentPrefs', {});
    return (all && typeof all === 'object' && all[hash] && typeof all[hash] === 'object') ? all[hash] : {};
  }

  function saveLocalStudentPrefs(hash, prefs) {
    if (!hash || !prefs || typeof prefs !== 'object') return;
    const all = loadStore('studentPrefs', {});
    const next = (all && typeof all === 'object') ? all : {};
    next[hash] = {
      myMbuGroup: typeof prefs.myMbuGroup === 'string' ? prefs.myMbuGroup : '',
      myLabGroup: typeof prefs.myLabGroup === 'string' ? prefs.myLabGroup : '',
      otherGroupMode: prefs.otherGroupMode === 'hide' ? 'hide' : 'dim',
      lang: prefs.lang === 'en' ? 'en' : prefs.lang === 'tr' ? 'tr' : '',
      updatedAtMs: typeof prefs.updatedAtMs === 'number' && prefs.updatedAtMs > 0 ? prefs.updatedAtMs : Date.now()
    };
    saveStore('studentPrefs', next);
  }

  let lastLocalPrefsWriteAt = 0;
  let studentPrefsCloudUnsub = null;
  let studentPrefsWatchedKey = '';

  function stopStudentPrefsCloudSubscription() {
    if (typeof studentPrefsCloudUnsub === 'function') {
      try { studentPrefsCloudUnsub(); } catch (e) {}
    }
    studentPrefsCloudUnsub = null;
    studentPrefsWatchedKey = '';
  }

  function syncStudentPrefsCloudSubscription() {
    const session = getActiveAuthSession();
    const api = window.__INONU_AUTH__;
    if (!session || !session.hash || !session.cloudKey || !api || typeof api.subscribeCloudStudentPrefs !== 'function') {
      if (!session) stopStudentPrefsCloudSubscription();
      return;
    }
    if (studentPrefsWatchedKey === session.cloudKey && studentPrefsCloudUnsub) return;
    stopStudentPrefsCloudSubscription();
    studentPrefsWatchedKey = session.cloudKey;
    studentPrefsCloudUnsub = api.subscribeCloudStudentPrefs(session.cloudKey, (cloudPrefs) => {
      if (!cloudPrefs || typeof cloudPrefs !== 'object') return;
      const incomingTs = Number(cloudPrefs.updatedAtMs) || 0;
      if (lastLocalPrefsWriteAt > 0 && Date.now() - lastLocalPrefsWriteAt < 1200 && incomingTs < lastLocalPrefsWriteAt) {
        return;
      }
      applySyncedCloudPrefs(session.hash, cloudPrefs);
    });
  }

  async function ensureSessionCloudKey() {
    const session = getActiveAuthSession();
    if (!session || !session.hash) return '';
    if (session.cloudKey && /^[a-f0-9]{64}$/.test(String(session.cloudKey).trim().toLowerCase())) {
      return String(session.cloudKey).trim().toLowerCase();
    }
    const api = window.__INONU_AUTH__;
    if (!api || typeof api.resolveStudentCloudKey !== 'function') return '';
    try {
      const resolved = await api.resolveStudentCloudKey(session.hash);
      if (resolved && /^[a-f0-9]{64}$/.test(resolved)) {
        const updatedSession = { ...session, cloudKey: resolved };
        saveStore('authSession', updatedSession);
        return resolved;
      }
    } catch {}
    return '';
  }

  function hasNonEmptyGroupOrDisplayPrefs() {
    return Boolean(state.myMbuGroup || state.myLabGroup || state.otherGroupMode === 'hide');
  }

  let cloudPrefsDebounceTimer: number | null = null;

  function saveCurrentStudentPrefs(syncToCloud = true) {
    const session = getActiveAuthSession();
    if (!session || !session.hash) return;
    const nowTs = Date.now();
    lastLocalPrefsWriteAt = nowTs;
    const compactNotes: Record<string, string> = {};
    if (state.notes && typeof state.notes === 'object') {
      let cnt = 0;
      for (const [k, v] of Object.entries(state.notes)) {
        if (cnt >= 50) break;
        if (typeof v === 'string' && v.trim()) {
          compactNotes[k] = v.trim().slice(0, 500);
          cnt++;
        }
      }
    }
    const payload = {
      myMbuGroup: state.myMbuGroup || '',
      myLabGroup: state.myLabGroup || '',
      otherGroupMode: state.otherGroupMode === 'hide' ? 'hide' : 'dim',
      lang: state.lang === 'en' ? 'en' : 'tr',
      palette: normalizePaletteKey(state.palette),
      themeMode: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      notes: compactNotes,
      last4: session.last4 || '',
      updatedAtMs: nowTs
    };
    saveLocalStudentPrefs(session.hash, payload);
    if (syncToCloud) {
      if (cloudPrefsDebounceTimer !== null) {
        window.clearTimeout(cloudPrefsDebounceTimer);
      }
      cloudPrefsDebounceTimer = window.setTimeout(() => {
        cloudPrefsDebounceTimer = null;
        const api = window.__INONU_AUTH__;
        if (!api || typeof api.saveCloudStudentPrefs !== 'function') return;
        if (session.cloudKey) {
          api.saveCloudStudentPrefs(session.hash, session.cloudKey, payload).catch(() => false);
        } else {
          void ensureSessionCloudKey().then((resolvedKey) => {
            if (resolvedKey) {
              api.saveCloudStudentPrefs(session.hash, resolvedKey, payload).catch(() => false);
            }
          });
        }
      }, 4500);
    }
  }

  function sanitizeStudentPrefsTs(rawTs) {
    const n = Number(rawTs) || 0;
    if (!Number.isFinite(n) || n <= 1) return 0;
    return n > Date.now() + 5 * 60 * 1000 ? 0 : Math.floor(n);
  }

  function applySyncedCloudPrefs(expectedHash, cloudPrefs) {
    if (!expectedHash || !cloudPrefs || typeof cloudPrefs !== 'object') return false;
    const curSession = getActiveAuthSession();
    if (!curSession || curSession.hash !== expectedHash) return false;
    const nextMbu = typeof cloudPrefs.myMbuGroup === 'string' ? cloudPrefs.myMbuGroup : '';
    const nextLab = typeof cloudPrefs.myLabGroup === 'string'
      ? upgradeLegacyLabGroupForHash(expectedHash, cloudPrefs.myLabGroup)
      : '';
    const nextMode = cloudPrefs.otherGroupMode === 'hide' ? 'hide' : 'dim';
    const nextLang = cloudPrefs.lang === 'tr' || cloudPrefs.lang === 'en' ? cloudPrefs.lang : '';
    const incomingTs = sanitizeStudentPrefsTs(cloudPrefs.updatedAtMs);
    const localPrefs = getStudentPrefs(expectedHash);
    const localTs = sanitizeStudentPrefsTs(localPrefs && localPrefs.updatedAtMs);

    // Never let a stale or poisoned (future-clock / ts=0) cloud snapshot wipe newer local group/lab selections
    if ((localTs > 0 && incomingTs < localTs) || (incomingTs === 0 && hasNonEmptyGroupOrDisplayPrefs())) {
      saveCurrentStudentPrefs(true);
      return false;
    }

    const nextPalette = typeof cloudPrefs.palette === 'string' && VALID_PALETTES.includes(cloudPrefs.palette)
      ? cloudPrefs.palette
      : '';
    const nextThemeMode = cloudPrefs.themeMode === 'dark' || cloudPrefs.themeMode === 'light'
      ? cloudPrefs.themeMode
      : '';
    let notesMerged = false;
    if (cloudPrefs.notes && typeof cloudPrefs.notes === 'object') {
      state.notes = state.notes && typeof state.notes === 'object' ? state.notes : {};
      for (const [nk, nv] of Object.entries(cloudPrefs.notes)) {
        if (typeof nv === 'string' && nv.trim() && !state.notes[nk]) {
          state.notes[nk] = nv.trim().slice(0, 500);
          notesMerged = true;
        }
      }
      if (notesMerged) saveStore('notes', state.notes);
    }
    if (nextPalette && state.palette !== nextPalette) {
      state.palette = nextPalette;
      saveStore('palette', nextPalette);
      applyPalette(nextPalette, false);
    }
    if (nextThemeMode) {
      const wantDark = nextThemeMode === 'dark';
      if (state.darkMode !== wantDark || document.documentElement.classList.contains('dark') !== wantDark) {
        state.darkMode = wantDark;
        saveStore('darkMode', wantDark);
        applyTheme(false);
      }
    }

    const effectiveTs = incomingTs || Date.now();
    const changed =
      state.myMbuGroup !== nextMbu ||
      state.myLabGroup !== nextLab ||
      state.otherGroupMode !== nextMode ||
      (nextLang && state.lang !== nextLang) ||
      notesMerged;
    saveLocalStudentPrefs(expectedHash, {
      myMbuGroup: nextMbu,
      myLabGroup: nextLab,
      otherGroupMode: nextMode,
      lang: nextLang || state.lang,
      updatedAtMs: effectiveTs
    });
    if (!changed) return false;
    state.myMbuGroup = nextMbu;
    state.myLabGroup = nextLab;
    state.otherGroupMode = nextMode;
    if (nextLang) {
      state.lang = nextLang;
      saveStore('lang', state.lang);
    }
    saveStore('myMbuGroup', state.myMbuGroup);
    saveStore('myLabGroup', state.myLabGroup);
    saveStore('otherGroupMode', state.otherGroupMode);
    invalidateScheduleRenderCache();
    refreshAllVisibleTabsAfterAuthChange();
    return true;
  }

  let cloudStartupSyncDoneForHash = '';
  let cloudStartupSyncInFlight = null;
  async function syncActiveStudentCloudPrefs(force = false) {
    const session = getActiveAuthSession();
    const api = window.__INONU_AUTH__;
    if (!session || !session.hash || !api || typeof api.loadCloudStudentPrefs !== 'function') return;
    if (!force && cloudStartupSyncDoneForHash === session.hash) return;
    if (cloudStartupSyncInFlight) return cloudStartupSyncInFlight;
    cloudStartupSyncInFlight = (async () => {
      try {
        if (typeof api.flushPendingStudentPrefsSync === 'function') {
          await api.flushPendingStudentPrefsSync().catch(() => 0);
        }
        const cloudKey = session.cloudKey || (await ensureSessionCloudKey());
        if (!cloudKey) return;
        const cloudPrefs = await api.loadCloudStudentPrefs(session.hash, cloudKey, { force: Boolean(force) });
        cloudStartupSyncDoneForHash = session.hash;
        if (cloudPrefs && typeof cloudPrefs === 'object') {
          applySyncedCloudPrefs(session.hash, cloudPrefs);
        } else if (cloudPrefs === null && hasNonEmptyGroupOrDisplayPrefs()) {
          // Only seed cloud on authoritative empty doc if student actually has a selected group
          saveCurrentStudentPrefs(true);
        }
      } catch (e) {
        // Leave cloudStartupSyncDoneForHash unset if offline/unreachable so online recovery can run once
      } finally {
        cloudStartupSyncInFlight = null;
      }
    })();
    return cloudStartupSyncInFlight;
  }

  function openAuthModal(byLock = false) {
    authGateOpenedByLock = Boolean(byLock);
    clearAuthError();
    const authGate = document.getElementById('authGate');
    const authGateCard = document.getElementById('authGateCard');
    const closeBtn = document.getElementById('btnCloseAuthModal');
    if (closeBtn) closeBtn.classList.toggle('hidden', isSiteLoginLocked());
    try { (document.activeElement as HTMLElement | null)?.blur?.(); } catch {}
    setAuthLoginStep('id');
    document.documentElement.classList.add('overflow-hidden');
    document.body.classList.add('overflow-hidden');
    openAnimatedModal(authGate, authGateCard);
    (window as any).__INONU_ADMIN_SECURITY__?.syncBruteForceUI?.();
  }

  function closeAuthModal(force = false) {
    if (!force && isSiteLoginLocked()) return;
    authGateOpenedByLock = false;
    const authGate = document.getElementById('authGate');
    const authGateCard = document.getElementById('authGateCard');
    closeAnimatedModal(authGate, authGateCard, () => {
      document.documentElement.classList.remove('overflow-hidden');
      document.body.classList.remove('overflow-hidden');
      clearAuthError();
      setAuthLoginStep('id');
    });
  }

  function syncAdminSiteAccessUI() {
    const loc = I18N[state.lang];
    const lockedOnly = Boolean(siteRequireStudentLogin);
    const titleEl = document.getElementById('lblAdminSiteAccessTitle');
    const descEl = document.getElementById('lblAdminSiteAccessDesc');
    const badgeEl = document.getElementById('adminSiteAccessStatusBadge');
    const iconWrap = document.getElementById('adminSiteAccessIconWrap');
    const iconPublic = document.getElementById('iconSiteAccessPublic');
    const iconLocked = document.getElementById('iconSiteAccessLocked');
    const toggleBtn = document.getElementById('btnToggleSiteRequireLogin');
    const knobEl = document.getElementById('siteAccessSwitchKnob');

    if (titleEl) titleEl.textContent = loc.adminSiteAccessTitle;
    if (descEl) descEl.textContent = lockedOnly ? loc.adminSiteAccessDescLocked : loc.adminSiteAccessDescPublic;
    if (badgeEl) {
      badgeEl.textContent = lockedOnly ? loc.adminSiteAccessBadgeLocked : loc.adminSiteAccessBadgePublic;
      badgeEl.className = lockedOnly
        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0'
        : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0';
    }
    if (iconWrap) {
      iconWrap.className = lockedOnly
        ? 'w-9 h-9 rounded-2xl vibrant-icon-badge vibrant-tone-amber shrink-0 transition'
        : 'w-9 h-9 rounded-2xl vibrant-icon-badge vibrant-tone-emerald shrink-0 transition';
    }
    if (iconPublic) iconPublic.classList.toggle('hidden', lockedOnly);
    if (iconLocked) iconLocked.classList.toggle('hidden', !lockedOnly);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-checked', lockedOnly ? 'true' : 'false');
      toggleBtn.className = lockedOnly
        ? 'ios-press relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full vibrant-cta-amber p-0.5 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40'
        : 'ios-press relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full bg-slate-300 dark:bg-slate-700 p-0.5 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-blue-500/40';
    }
    if (knobEl) {
      knobEl.className = lockedOnly
        ? 'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform duration-200 translate-x-5'
        : 'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform duration-200 translate-x-0';
    }
    if (typeof syncAdminHubSummary === 'function') syncAdminHubSummary();
  }

  function syncAdminPdfAccessUI() {
    const loc = I18N[state.lang];
    const pdfLocked = Boolean(siteRequireLoginForPdf);
    const titleEl = document.getElementById('lblAdminPdfAccessTitle');
    const descEl = document.getElementById('lblAdminPdfAccessDesc');
    const badgeEl = document.getElementById('adminPdfAccessStatusBadge');
    const iconWrap = document.getElementById('adminPdfAccessIconWrap');
    const iconPublic = document.getElementById('iconPdfAccessPublic');
    const iconLocked = document.getElementById('iconPdfAccessLocked');
    const toggleBtn = document.getElementById('btnTogglePdfRequireLogin');
    const knobEl = document.getElementById('pdfAccessSwitchKnob');

    if (titleEl) titleEl.textContent = loc.adminPdfAccessTitle;
    if (descEl) descEl.textContent = pdfLocked ? loc.adminPdfAccessDescLocked : loc.adminPdfAccessDescPublic;
    if (badgeEl) {
      badgeEl.textContent = pdfLocked ? loc.adminPdfAccessBadgeLocked : loc.adminPdfAccessBadgePublic;
      badgeEl.className = pdfLocked
        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0'
        : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0';
    }
    if (iconWrap) {
      iconWrap.className = pdfLocked
        ? 'w-9 h-9 rounded-2xl vibrant-icon-badge vibrant-tone-amber shrink-0 transition'
        : 'w-9 h-9 rounded-2xl vibrant-icon-badge vibrant-tone-emerald shrink-0 transition';
    }
    if (iconPublic) iconPublic.classList.toggle('hidden', pdfLocked);
    if (iconLocked) iconLocked.classList.toggle('hidden', !pdfLocked);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-checked', pdfLocked ? 'true' : 'false');
      toggleBtn.className = pdfLocked
        ? 'ios-press relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full vibrant-cta-amber p-0.5 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-amber-500/40'
        : 'ios-press relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full bg-slate-300 dark:bg-slate-700 p-0.5 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-blue-500/40';
    }
    if (knobEl) {
      knobEl.className = pdfLocked
        ? 'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform duration-200 translate-x-5'
        : 'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform duration-200 translate-x-0';
    }
    window.dispatchEvent(new CustomEvent('inonu-login-only-changed'));
  }

  function syncSiteAccessGateUI() {
    const wasLocked = document.documentElement.classList.contains('site-locked-locked');
    const locked = isSiteLoginLocked();
    const headerEl = document.getElementById('appHeader');
    const spacerEl = document.getElementById('headerSpacer');
    const mainEl = document.getElementById('appMain');
    const navEl = document.getElementById('appNav');
    const closeBtn = document.getElementById('btnCloseAuthModal');
    const authGate = document.getElementById('authGate');

    const headerMatches = !headerEl || headerEl.classList.contains('hidden') === locked;
    const gateMatches = locked
      ? Boolean(authGate && !authGate.classList.contains('hidden') && !authGate.classList.contains('modal-backdrop-out'))
      : !authGateOpenedByLock;
    if (wasLocked === locked && headerMatches && gateMatches) {
      return;
    }

    document.documentElement.classList.toggle('site-locked-locked', locked);
    if (headerEl) headerEl.classList.toggle('hidden', locked);
    if (spacerEl) spacerEl.classList.toggle('hidden', locked);
    if (mainEl) mainEl.classList.toggle('hidden', locked);
    if (navEl) navEl.classList.toggle('hidden', locked);
    if (closeBtn) closeBtn.classList.toggle('hidden', locked);

    syncAuthStepUI();

    if (locked) {
      authGateOpenedByLock = true;
      closeAdminModal();
      closeSettingsMenu();
      closeGroupModal();
      closeNoteModal();
      closeLessonPdfsModal();
      closeFoodDateModal();
      closeFoodPhotoModal();
      closeInstallModal();
      if (authGate && (authGate.classList.contains('hidden') || authGate.classList.contains('modal-backdrop-out'))) {
        openAuthModal(true);
      }
    } else {
      if (authGate && !authGate.classList.contains('hidden') && authGateOpenedByLock) {
        closeAuthModal(true);
      }
      if (wasLocked) {
        refreshAllVisibleTabsAfterAuthChange();
        void refreshDailyAnnouncements(true);
        void refreshLessonMaterials(true);
      }
      requestAnimationFrame(() => updateTabIndicator(state.activeTab || 'daily', false));
    }
  }

  function applySiteAccessSettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    const nextVal = Boolean(settings.requireStudentLogin);
    const nextPdfVal = settings.requireLoginForPdf !== false;
    const nextTs = Number(settings.updatedAtMs) || 0;
    if (nextTs === 0 && siteAccessUpdatedAtMs > 0) return;
    if (siteAccessUpdatedAtMs > 0 && nextTs > 0 && nextTs < siteAccessUpdatedAtMs) return;
    const stateChanged =
      siteRequireStudentLogin !== nextVal ||
      siteRequireLoginForPdf !== nextPdfVal ||
      nextTs > siteAccessUpdatedAtMs;
    siteRequireStudentLogin = nextVal;
    siteRequireLoginForPdf = nextPdfVal;
    if (nextTs > 0) {
      siteAccessUpdatedAtMs = nextTs;
      if (stateChanged) saveStore('siteAccessUpdatedAtMs', nextTs);
    }
    if (stateChanged) {
      saveStore('siteRequireLoginCache', nextVal);
      saveStore('siteRequireLoginForPdfCache', nextPdfVal);
    }
    syncAdminSiteAccessUI();
    syncAdminPdfAccessUI();
    syncSiteAccessGateUI();
  }

  function refreshAllVisibleTabsAfterAuthChange() {
    runWithStaggerSuppressed(() => {
      applyLanguageUI();
      renderDailyAnnouncements();
      if (state.activeTab === 'daily') renderDailyView();
      if (state.activeTab === 'weekly') renderWeeklyView();
      if (state.activeTab === 'food') renderFoodView();
      if (state.activeTab === 'search') renderSearchView();
      if (state.activeTab === 'info') renderInfoView();
    });
    requestAnimationFrame(() => updateTabIndicator(state.activeTab || 'daily', false));
    window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
  }

  let studentAccountStatusUnsub = null;
  let studentAccountWatchedHash = '';
  let studentAccountCheckTimer = null;

  function stopActiveStudentAccountWatch() {
    if (typeof studentAccountStatusUnsub === 'function') {
      try { studentAccountStatusUnsub(); } catch (e) {}
    }
    studentAccountStatusUnsub = null;
    studentAccountWatchedHash = '';
    if (studentAccountCheckTimer) {
      clearInterval(studentAccountCheckTimer);
      studentAccountCheckTimer = null;
    }
  }

  function handleForcedStudentSignOut(reason) {
    if (reason !== 'inactive' && reason !== 'deleted') return;
    const session = getActiveAuthSession();
    if (!session || session.isAdmin) return;
    const loc = I18N[state.lang];
    const msg = reason === 'deleted' ? loc.authForcedLogoutDeleted : loc.authForcedLogoutInactive;
    cloudStartupSyncDoneForHash = '';
    signOutStudent(msg);
  }

  async function verifyActiveStudentSessionNow() {
    const session = getActiveAuthSession();
    const api = window.__INONU_AUTH__;
    if (!session || session.isAdmin || !session.hash || !api || typeof api.checkStudentSessionActive !== 'function') return;
    try {
      const status = await api.checkStudentSessionActive(session.hash);
      const current = getActiveAuthSession();
      if (!current || current.hash !== session.hash) return;
      if (status === 'inactive' || status === 'deleted') {
        handleForcedStudentSignOut(status);
      }
    } catch (e) {}
  }

  function syncActiveStudentAccountWatch() {
    const session = getActiveAuthSession();
    const api = window.__INONU_AUTH__;
    if (!session || session.isAdmin || !session.hash || !api) {
      stopActiveStudentAccountWatch();
      return;
    }
    if (studentAccountWatchedHash !== session.hash) {
      stopActiveStudentAccountWatch();
      studentAccountWatchedHash = session.hash;
      if (typeof api.subscribeStudentAccountStatus === 'function') {
        studentAccountStatusUnsub = api.subscribeStudentAccountStatus(session.hash, (status) => {
          const current = getActiveAuthSession();
          if (current && current.hash === session.hash && !current.isAdmin) {
            if (status === 'inactive' || status === 'deleted') {
              handleForcedStudentSignOut(status);
            }
          }
        });
      }
      studentAccountCheckTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        void verifyActiveStudentSessionNow();
      }, 30000);
    }
    void verifyActiveStudentSessionNow();
  }

  function signOutStudent(customToastMsg) {
    const prevSession = getActiveAuthSession();
    stopActiveStudentAccountWatch();
    stopStudentPrefsCloudSubscription();
    cloudStartupSyncDoneForHash = '';
    try {
      localStorage.removeItem(STORE_KEY + 'authSession');
    } catch (e) {}
    const api = window.__INONU_AUTH__;
    if (api && typeof api.clearStudentPrefsSessionSync === 'function') {
      api.clearStudentPrefsSessionSync(prevSession && prevSession.cloudKey ? prevSession.cloudKey : '');
    }
    if (api && typeof api.clearAdminWriteSecret === 'function') {
      api.clearAdminWriteSecret();
    }
    clearStudentSessionToken();
    clearProgramAdminToken();
    (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
    closeAdminModal();
    closeGroupModal();
    closeNoteModal();
    closeLessonPdfsModal();
    try { (window as any).__INONU_PDF_VIEWER__?.close?.(); } catch {}
    state.myMbuGroup = '';
    state.myLabGroup = '';
    state.otherGroupMode = 'dim';
    saveStore('myMbuGroup', '');
    saveStore('myLabGroup', '');
    saveStore('otherGroupMode', 'dim');

    const inp = document.getElementById('authStudentIdInput');
    if (inp) inp.value = '';
    setAuthLoginStep('id');
    refreshAllVisibleTabsAfterAuthChange();
    syncSiteAccessGateUI();
    showToast(customToastMsg || t('authLogoutToast'));
  }

  function formatPdfBytesLabel(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 1 : 2)} MB`;
  }

  let activePdfDownloadHideTimer = null;
  let activePdfDownloadBlobUrl = '';
  let activePdfDownloadBlob = null;
  let activePdfDownloadExternalUrl = '';
  let activePdfDownloadFileName = 'ders.pdf';
  let activePdfDownloadTitle = 'PDF';
  const activePdfDownloadInFlight = new Set();

  function schedulePdfDownloadBannerAutoHide(delayMs = 4500) {
    if (activePdfDownloadHideTimer) clearTimeout(activePdfDownloadHideTimer);
    activePdfDownloadHideTimer = setTimeout(() => {
      closePdfDownloadBanner(true);
    }, delayMs);
  }

  function closePdfDownloadBanner(revokeUrl = true) {
    if (activePdfDownloadHideTimer) {
      clearTimeout(activePdfDownloadHideTimer);
      activePdfDownloadHideTimer = null;
    }
    const banner = document.getElementById('pdfDownloadBanner');
    if (banner) {
      banner.classList.add('hidden');
      banner.classList.remove('ios-toast-in', 'ios-toast-out');
    }
    const toast = document.getElementById('toastBanner');
    if (toast) toast.classList.remove('toast-above-pdf-banner');
    if (revokeUrl && activePdfDownloadBlobUrl) {
      const oldUrl = activePdfDownloadBlobUrl;
      activePdfDownloadBlobUrl = '';
      activePdfDownloadBlob = null;
      activePdfDownloadExternalUrl = '';
      setTimeout(() => {
        try { URL.revokeObjectURL(oldUrl); } catch {}
      }, 5000);
    } else if (revokeUrl) {
      activePdfDownloadBlob = null;
      activePdfDownloadExternalUrl = '';
    }
  }

  function showPdfDownloadProgressBanner(title, statusText, pct) {
    if (activePdfDownloadHideTimer) {
      clearTimeout(activePdfDownloadHideTimer);
      activePdfDownloadHideTimer = null;
    }
    const banner = document.getElementById('pdfDownloadBanner');
    const titleEl = document.getElementById('pdfDownloadBannerTitle');
    const statusEl = document.getElementById('pdfDownloadBannerStatus');
    const progWrap = document.getElementById('pdfDownloadProgressWrap');
    const progBar = document.getElementById('pdfDownloadProgressBar');
    const readyWrap = document.getElementById('pdfDownloadReadyActions');
    if (!banner) return;
    if (titleEl) titleEl.textContent = title || 'PDF';
    if (statusEl) statusEl.textContent = statusText || '';
    if (progWrap) progWrap.classList.remove('hidden');
    if (readyWrap) readyWrap.classList.add('hidden');
    if (progBar) progBar.style.width = `${Math.min(100, Math.max(2, Number(pct) || 0))}%`;
    const wasHidden = banner.classList.contains('hidden');
    banner.classList.remove('hidden', 'ios-toast-out');
    if (wasHidden) {
      banner.classList.remove('ios-toast-in');
      void banner.offsetWidth;
      banner.classList.add('ios-toast-in');
    }
    const toast = document.getElementById('toastBanner');
    if (toast && !toast.classList.contains('hidden')) {
      toast.classList.add('toast-above-pdf-banner');
    }
  }

  function buildCleanPdfFileName(material) {
    const cleanCandidate = (raw) => {
      let s = String(raw || '').trim();
      if (!s) return '';
      // Remove .pdf temporarily to inspect stem cleanly
      s = s.replace(/\.pdf$/i, '').trim();
      // Strip generated upload prefixes like "1764928172-x9k2-" or "mat_1764..."
      s = s.replace(/^(?:mat[_-])?\d{10,14}(?:[-_][a-z0-9]{3,10})*[-_]?/i, '').trim();
      // Reject pure hex/UUID/random-number-only stems
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return '';
      if (/^[0-9_\-.]+$/.test(s)) return '';
      // Replace illegal filesystem characters while preserving readable Turkish letters & spaces
      s = s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s._-]+|[\s._-]+$/g, '');
      return s.slice(0, 96);
    };

    const titleStem = cleanCandidate(material?.title);
    const pdfNameStem = cleanCandidate(material?.pdfName);
    const lessonStem = cleanCandidate(material?.lessonTitle);
    const dateSlotFallback = [material?.date, material?.slotNo ? `${material.slotNo}-Ders` : '']
      .filter(Boolean)
      .join('_')
      .replace(/[^\w.-]+/g, '_');

    const stem =
      (titleStem && titleStem.toLowerCase() !== 'pdf' ? titleStem : '') ||
      (pdfNameStem && pdfNameStem.toLowerCase() !== 'pdf' ? pdfNameStem : '') ||
      lessonStem ||
      (dateSlotFallback ? `Ders_Notu_${dateSlotFallback}` : 'Ders_Notu');

    return stem.toLowerCase().endsWith('.pdf') ? stem : `${stem}.pdf`;
  }

  function buildNamedPdfUrl(rawUrl, fileName, forceDownload = false) {
    const urlStr = String(rawUrl || '').trim();
    if (!urlStr) return '';
    try {
      const u = new URL(urlStr, window.location.origin);
      const isWorkerOrLocal =
        u.pathname.startsWith('/api/lesson-pdf/') ||
        /inonu-pdf-uploader.*\.workers\.dev$/i.test(u.hostname);
      if (isWorkerOrLocal) {
        if (fileName) u.searchParams.set('filename', fileName);
        if (forceDownload) u.searchParams.set('download', '1');
        return u.toString();
      }
      return u.toString();
    } catch {
      return urlStr;
    }
  }

  function ensurePdfBlob(blob) {
    if (!blob) return null;
    if (blob.type === 'application/pdf') return blob;
    return new Blob([blob], { type: 'application/pdf' });
  }

  function handleLessonMaterialPrimaryAction(material) {
    if (!material) return;
    if (normalizePdfClickMode(state.pdfClickMode) === 'download') {
      void openOrDownloadLessonMaterial(material);
    } else {
      void previewLessonMaterial(material);
    }
  }

  function openPdfBlobInNewTabFallback(url) {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function isAndroidDevice() {
    return /android/i.test(navigator.userAgent || '');
  }

  function isTopLevelWindow() {
    try {
      return window.self === window.top;
    } catch {
      return false;
    }
  }

  function buildAndroidPdfOpenWithIntentUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, window.location.href);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      const scheme = u.protocol.replace(':', '');
      const hostAndPath = `${u.host}${u.pathname}${u.search}`;
      const fallback = encodeURIComponent(u.toString());
      return `intent://${hostAndPath}#Intent;scheme=${scheme};action=android.intent.action.VIEW;type=application/pdf;S.browser_fallback_url=${fallback};end`;
    } catch {
      return '';
    }
  }

  function configurePdfDownloadOpenLink(openLink, namedOpenHref) {
    if (!openLink) return;
    const isHttpUrl = Boolean(namedOpenHref && /^https?:\/\//i.test(namedOpenHref));
    const intentUrl = isAndroidDevice() && isHttpUrl && isTopLevelWindow()
      ? buildAndroidPdfOpenWithIntentUrl(namedOpenHref)
      : '';
    openLink.removeAttribute('download');
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    if (intentUrl) {
      openLink.href = intentUrl;
      openLink.dataset.useNativeIntent = '1';
    } else {
      openLink.href = namedOpenHref || '#';
      openLink.dataset.useNativeIntent = '0';
    }
    openLink.textContent = state.lang === 'en' ? 'Open' : 'Aç';
  }

  function triggerBlobDownloadWithReadyBanner(blob, fileName, displayTitle, triggerAnchorClick = true, directOpenUrl = '') {
    if (activePdfDownloadBlobUrl) {
      const staleUrl = activePdfDownloadBlobUrl;
      setTimeout(() => {
        try { URL.revokeObjectURL(staleUrl); } catch {}
      }, 10000);
    }
    const cleanPdfBlob = ensurePdfBlob(blob);
    const cleanName = fileName && fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName || 'Ders_Notu'}.pdf`;
    const blobUrl = URL.createObjectURL(cleanPdfBlob);
    activePdfDownloadBlobUrl = blobUrl;
    activePdfDownloadBlob = cleanPdfBlob;
    activePdfDownloadExternalUrl = directOpenUrl ? buildNamedPdfUrl(directOpenUrl, cleanName, false) : '';
    activePdfDownloadFileName = cleanName;
    activePdfDownloadTitle = displayTitle || cleanName;

    const openLink = document.getElementById('pdfDownloadOpenLink');
    const shareBtn = document.getElementById('pdfDownloadShareBtn');
    const banner = document.getElementById('pdfDownloadBanner');
    const titleEl = document.getElementById('pdfDownloadBannerTitle');
    const statusEl = document.getElementById('pdfDownloadBannerStatus');
    const progWrap = document.getElementById('pdfDownloadProgressWrap');
    const readyWrap = document.getElementById('pdfDownloadReadyActions');

    configurePdfDownloadOpenLink(openLink, activePdfDownloadExternalUrl);
    if (shareBtn) {
      shareBtn.textContent = state.lang === 'en' ? 'Share' : 'Paylaş';
    }
    if (titleEl) titleEl.textContent = activePdfDownloadTitle;
    if (statusEl) {
      const sizeTxt = cleanPdfBlob.size > 0 ? ` (${formatPdfBytesLabel(cleanPdfBlob.size)})` : '';
      statusEl.textContent = state.lang === 'en' ? `Ready${sizeTxt}` : `PDF hazır${sizeTxt}`;
    }
    if (progWrap) progWrap.classList.add('hidden');
    if (readyWrap) readyWrap.classList.remove('hidden');
    if (banner) {
      const wasHidden = banner.classList.contains('hidden');
      banner.classList.remove('hidden', 'ios-toast-out');
      if (wasHidden) {
        banner.classList.remove('ios-toast-in');
        void banner.offsetWidth;
        banner.classList.add('ios-toast-in');
      }
      const toast = document.getElementById('toastBanner');
      if (toast && !toast.classList.contains('hidden')) {
        toast.classList.add('toast-above-pdf-banner');
      }
    }

    if (triggerAnchorClick) {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = activePdfDownloadFileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    schedulePdfDownloadBannerAutoHide(6500);
  }

  function showExternalUrlDownloadReadyBanner(downloadHref, openHref, fileName, displayTitle) {
    if (activePdfDownloadBlobUrl) {
      const staleUrl = activePdfDownloadBlobUrl;
      activePdfDownloadBlobUrl = '';
      setTimeout(() => {
        try { URL.revokeObjectURL(staleUrl); } catch {}
      }, 5000);
    }
    const cleanName = fileName && fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName || 'Ders_Notu'}.pdf`;
    const namedOpenHref = buildNamedPdfUrl(openHref || downloadHref || '', cleanName, false);
    activePdfDownloadBlob = null;
    activePdfDownloadExternalUrl = namedOpenHref;
    activePdfDownloadFileName = cleanName;
    activePdfDownloadTitle = displayTitle || cleanName;

    const openLink = document.getElementById('pdfDownloadOpenLink');
    const shareBtn = document.getElementById('pdfDownloadShareBtn');
    const banner = document.getElementById('pdfDownloadBanner');
    const titleEl = document.getElementById('pdfDownloadBannerTitle');
    const statusEl = document.getElementById('pdfDownloadBannerStatus');
    const progWrap = document.getElementById('pdfDownloadProgressWrap');
    const readyWrap = document.getElementById('pdfDownloadReadyActions');

    configurePdfDownloadOpenLink(openLink, namedOpenHref);
    if (shareBtn) {
      shareBtn.textContent = state.lang === 'en' ? 'Share' : 'Paylaş';
    }
    if (titleEl) titleEl.textContent = activePdfDownloadTitle;
    if (statusEl) {
      statusEl.textContent = state.lang === 'en' ? 'Ready to open or share' : 'Açmaya veya paylaşmaya hazır';
    }
    if (progWrap) progWrap.classList.add('hidden');
    if (readyWrap) readyWrap.classList.remove('hidden');
    if (banner) {
      const wasHidden = banner.classList.contains('hidden');
      banner.classList.remove('hidden', 'ios-toast-out');
      if (wasHidden) {
        banner.classList.remove('ios-toast-in');
        void banner.offsetWidth;
        banner.classList.add('ios-toast-in');
      }
      const toast = document.getElementById('toastBanner');
      if (toast && !toast.classList.contains('hidden')) {
        toast.classList.add('toast-above-pdf-banner');
      }
    }

    schedulePdfDownloadBannerAutoHide(6500);
  }

  function getGoogleDriveDirectDownloadUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (!/^(drive|docs)\.google\.com$/i.test(u.hostname)) return '';
      const pathMatch = u.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const fileId = (pathMatch && pathMatch[1]) || u.searchParams.get('id') || '';
      return fileId ? `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}` : '';
    } catch {
      return '';
    }
  }

  function createShareablePdfFile(blob, fileName) {
    const pdfBlob = ensurePdfBlob(blob);
    if (!pdfBlob) return null;
    const cleanName = (fileName || 'Ders_Notu.pdf').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim() || 'Ders_Notu.pdf';
    const finalName = cleanName.toLowerCase().endsWith('.pdf') ? cleanName : `${cleanName}.pdf`;
    try {
      return new File([pdfBlob], finalName, { type: 'application/pdf', lastModified: Date.now() });
    } catch {
      return null;
    }
  }

  function handlePdfBannerOpenClick(e) {
    const openLinkEl = (e && e.currentTarget) || document.getElementById('pdfDownloadOpenLink');
    // On Android (top-level browser/PWA), let the real user-gestured <a href="intent://...ACTION_VIEW;type=application/pdf"> launch Android's native "Birlikte aç" app chooser
    if (openLinkEl && openLinkEl.dataset && openLinkEl.dataset.useNativeIntent === '1') {
      schedulePdfDownloadBannerAutoHide(6500);
      return;
    }

    if (e) e.preventDefault();
    const blob = activePdfDownloadBlob;
    const extUrl = activePdfDownloadExternalUrl;
    const fileName = activePdfDownloadFileName || 'Ders_Notu.pdf';
    const title = activePdfDownloadTitle || fileName;
    const viewer = (window as any).__INONU_PDF_VIEWER__;

    // On iOS / touch browsers without Android intent:// (or blob-only cached PDFs), invoke OS chooser directly with the named PDF file
    if (blob && typeof navigator.share === 'function') {
      const pdfFile = createShareablePdfFile(blob, fileName);
      if (pdfFile) {
        let canShareFiles = false;
        try {
          canShareFiles = typeof navigator.canShare === 'function' ? navigator.canShare({ files: [pdfFile] }) : true;
        } catch {
          canShareFiles = false;
        }
        if (canShareFiles) {
          if (activePdfDownloadHideTimer) {
            clearTimeout(activePdfDownloadHideTimer);
            activePdfDownloadHideTimer = null;
          }
          Promise.resolve(
            navigator.share({
              files: [pdfFile],
              title
            })
          )
            .catch((err) => {
              if (err && err.name === 'AbortError') return;
              if (extUrl) {
                openPdfBlobInNewTabFallback(buildNamedPdfUrl(extUrl, fileName, false));
              } else if (viewer && typeof viewer.open === 'function') {
                void viewer.open({ blob, title, fileName });
              }
            })
            .finally(() => {
              schedulePdfDownloadBannerAutoHide(6500);
            });
          return;
        }
      }
    }

    // Desktop / non-WebShare fallback: open named HTTPS PDF URL (never unnamed blob download) or in-app viewer
    if (extUrl) {
      openPdfBlobInNewTabFallback(buildNamedPdfUrl(extUrl, fileName, false));
    } else if (blob && viewer && typeof viewer.open === 'function') {
      void viewer.open({ blob, title, fileName });
    }
    schedulePdfDownloadBannerAutoHide(6500);
  }

  function handlePdfBannerShareClick(e) {
    if (e) e.preventDefault();
    const isEn = state.lang === 'en';
    const blob = activePdfDownloadBlob;
    const extUrl = activePdfDownloadExternalUrl;
    const fileName = activePdfDownloadFileName || 'Ders_Notu.pdf';
    const title = activePdfDownloadTitle || fileName;
    const namedUrl = extUrl ? buildNamedPdfUrl(extUrl, fileName, false) : '';

    const fallbackCopyLinkOrToast = () => {
      if (namedUrl && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(namedUrl).then(() => {
          showToast(isEn ? 'PDF link copied' : 'PDF bağlantısı kopyalandı');
        }).catch(() => {
          showToast(isEn ? 'Share menu is not available in this browser' : 'Bu tarayıcıda paylaşım menüsü desteklenmiyor');
        });
      } else {
        showToast(isEn ? 'Share menu is not available in this browser' : 'Bu tarayıcıda paylaşım menüsü desteklenmiyor');
      }
    };

    if (blob && typeof navigator.share === 'function') {
      const pdfFile = createShareablePdfFile(blob, fileName);
      if (pdfFile) {
        let canShareFiles = false;
        try {
          canShareFiles = typeof navigator.canShare === 'function' ? navigator.canShare({ files: [pdfFile] }) : true;
        } catch {
          canShareFiles = false;
        }
        if (canShareFiles) {
          if (activePdfDownloadHideTimer) {
            clearTimeout(activePdfDownloadHideTimer);
            activePdfDownloadHideTimer = null;
          }
          Promise.resolve(
            navigator.share({
              files: [pdfFile],
              title
            })
          )
            .catch((err) => {
              if (err && err.name === 'AbortError') return;
              if (namedUrl) {
                Promise.resolve(navigator.share({ title, url: namedUrl })).catch((err2) => {
                  if (err2 && err2.name === 'AbortError') return;
                  fallbackCopyLinkOrToast();
                });
              } else {
                fallbackCopyLinkOrToast();
              }
            })
            .finally(() => {
              schedulePdfDownloadBannerAutoHide(6500);
            });
          return;
        }
      }
    }

    if (namedUrl && typeof navigator.share === 'function') {
      if (activePdfDownloadHideTimer) {
        clearTimeout(activePdfDownloadHideTimer);
        activePdfDownloadHideTimer = null;
      }
      Promise.resolve(
        navigator.share({
          title,
          url: namedUrl
        })
      )
        .catch((err) => {
          if (err && err.name === 'AbortError') return;
          fallbackCopyLinkOrToast();
        })
        .finally(() => {
          schedulePdfDownloadBannerAutoHide(6500);
        });
      return;
    }

    fallbackCopyLinkOrToast();
    schedulePdfDownloadBannerAutoHide(6500);
  }

  function ensureStudentLoggedInForPdf() {
    if (!siteRequireLoginForPdf) return true;
    const session = getActiveAuthSession();
    if (session) return true;
    triggerHaptic('warning');
    showToast(I18N[state.lang].pdfLoginRequiredToast);
    openAuthModal(false);
    return false;
  }

  async function deliverCanaryPdfBlob(rawBlob, material, fileName, displayTitle, triggerAnchorClick = true, directOpenUrl = '') {
    const cleanRaw = ensurePdfBlob(rawBlob);
    const session = getActiveAuthSession();
    const deviceId = getLocalVisitorDeviceId();
    const taggedBlob = await tagPdfBlobWithCanary(cleanRaw, {
      studentHash: session?.hash || 'guest',
      studentName: session?.name || (session?.isAdmin ? 'Yönetici' : 'Misafir'),
      last4: session?.last4 || '',
      deviceId,
      materialId: String(material?.id || ''),
      materialTitle: String(material?.title || displayTitle || fileName || ''),
    }).catch(() => cleanRaw);
    triggerBlobDownloadWithReadyBanner(taggedBlob, fileName, displayTitle, triggerAnchorClick, directOpenUrl);
  }

  async function openOrDownloadLessonMaterial(material) {
    if (!material) return;
    if (!ensureStudentLoggedInForPdf()) return;
    let mat = material;

    if (!mat.pdfData && mat.hasInlinePdfData && mat.id) {
      const api = window.__INONU_AUTH__;
      if (api && typeof api.loadAllLessonMaterials === 'function') {
        showPdfDownloadProgressBanner(mat.title || mat.pdfName || 'PDF', state.lang === 'en' ? 'Preparing...' : 'Hazırlanıyor...', 25);
        try {
          const freshList = await api.loadAllLessonMaterials();
          applyLoadedLessonMaterialsList(freshList);
          const found = freshList.find((x) => x.id === mat.id);
          if (found) mat = found;
        } catch {}
      }
    }

    const fileName = buildCleanPdfFileName(mat);
    const displayTitle = mat.title || fileName.replace(/\.pdf$/i, '');
    const shouldAutoSaveDownload = !(/iPad|iPhone|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

    if (mat.pdfData) {
      try {
        const cleanB64 = String(mat.pdfData).replace(/^data:[^;]+;base64,/i, '');
        const bin = atob(cleanB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: 'application/pdf' });
        await deliverCanaryPdfBlob(blob, mat, fileName, displayTitle, shouldAutoSaveDownload);
        return;
      } catch (err) {
        console.warn('PDF blob decode failed:', err);
        closePdfDownloadBanner(true);
        showToast(state.lang === 'en' ? 'Could not download PDF.' : 'PDF indirilemedi.');
        return;
      }
    }

    const chunkTotal = Number(mat.chunkCount) || 0;
    const authApi = window.__INONU_AUTH__;

    // 1. Instant local IndexedDB cache check (0 network overhead)
    if (mat.id && authApi && typeof authApi.getCachedLessonPdfBlob === 'function') {
      try {
        const cachedBlob = await authApi.getCachedLessonPdfBlob(mat.id);
        if (cachedBlob && cachedBlob.size > 0) {
          await deliverCanaryPdfBlob(ensurePdfBlob(cachedBlob), mat, fileName, displayTitle, shouldAutoSaveDownload, mat.pdfUrl);
          return;
        }
      } catch {}
    }

    async function readResponseBlobWithProgress(resp, fallbackMime, onProgress) {
      const totalHeader = Number(resp.headers.get('content-length')) || 0;
      if (!resp.body || typeof resp.body.getReader !== 'function') {
        const rawB = await resp.blob();
        return ensurePdfBlob(rawB);
      }
      const reader = resp.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.byteLength;
          if (typeof onProgress === 'function') {
            const pct = totalHeader > 0
              ? Math.min(99, Math.max(5, Math.round((received / totalHeader) * 100)))
              : Math.min(92, Math.max(15, Math.round(15 + Math.log10(1 + received / 16384) * 38)));
            onProgress(pct, received, totalHeader);
          }
        }
      }
      return new Blob(chunks, { type: fallbackMime || 'application/pdf' });
    }

    // 2. Express server / local API URL
    if (mat.pdfUrl && mat.pdfUrl.startsWith('/api/lesson-pdf/')) {
      const dlUrl = buildNamedPdfUrl(mat.pdfUrl, fileName, true);
      if (activePdfDownloadInFlight.has(dlUrl)) return;
      activePdfDownloadInFlight.add(dlUrl);
      showPdfDownloadProgressBanner(displayTitle, state.lang === 'en' ? 'Fetching PDF...' : 'Sunucudan alınıyor...', 8);
      try {
        const resp = await fetch(dlUrl, { cache: 'no-store' });
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (!resp.ok || ct.includes('text/html')) {
          throw new Error(resp.status === 404 || ct.includes('text/html') ? 'LEGACY_SERVER_FILE_MISSING' : `HTTP_${resp.status}`);
        }
        const blob = await readResponseBlobWithProgress(resp, 'application/pdf', (pct, received, total) => {
          const sizeTxt = total > 0
            ? `${formatPdfBytesLabel(received)} / ${formatPdfBytesLabel(total)}`
            : formatPdfBytesLabel(received);
          showPdfDownloadProgressBanner(
            displayTitle,
            state.lang === 'en'
              ? `Downloading... %${pct} (${sizeTxt})`
              : `İndiriliyor... %${pct} (${sizeTxt})`,
            pct
          );
        });
        if (mat.id && authApi && typeof authApi.cacheLessonPdfBlob === 'function') {
          void authApi.cacheLessonPdfBlob(mat.id, fileName, blob).then(() => refreshPdfCacheStatsUI(true));
        }
        await deliverCanaryPdfBlob(blob, mat, fileName, displayTitle, shouldAutoSaveDownload, mat.pdfUrl);
        return;
      } catch (err) {
        if (mat.id && authApi && typeof authApi.downloadLessonMaterialChunks === 'function') {
          try {
            const fallbackBlob = await authApi.downloadLessonMaterialChunks(
              mat.id,
              Math.max(1, chunkTotal),
              (pct, done, total) => {
                const safePct = Math.min(99, Math.max(0, Math.round(Number(pct) || 0)));
                showPdfDownloadProgressBanner(
                  displayTitle,
                  state.lang === 'en'
                    ? `Downloading... %${safePct} (${done}/${total})`
                    : `İndiriliyor... %${safePct} (${done}/${total})`,
                  safePct
                );
              }
            );
            void refreshPdfCacheStatsUI(true);
            await deliverCanaryPdfBlob(ensurePdfBlob(fallbackBlob), mat, fileName, displayTitle, shouldAutoSaveDownload);
            return;
          } catch {}
        }
        console.warn('Server PDF download failed:', err);
        closePdfDownloadBanner(true);
        const msg = err instanceof Error && err.message === 'LEGACY_SERVER_FILE_MISSING'
          ? (state.lang === 'en'
              ? 'This older PDF needs to be re-uploaded from the admin panel.'
              : 'Bu eski PDF dosyası bulunamadı. Yönetici panelinden yeniden yükleyin.')
          : (state.lang === 'en' ? 'Could not download PDF.' : 'PDF indirilemedi.');
        showToast(msg);
        return;
      } finally {
        activePdfDownloadInFlight.delete(dlUrl);
      }
    }

    // 3. Fallback: IndexedDB / server lookup when pdfUrl isn't set
    if (chunkTotal > 0 && mat.id) {
      if (!authApi || typeof authApi.downloadLessonMaterialChunks !== 'function') {
        showToast(state.lang === 'en' ? 'Downloader module not ready.' : 'İndirme modülü henüz hazır değil.');
        return;
      }
      if (activePdfDownloadInFlight.has(mat.id)) return;
      activePdfDownloadInFlight.add(mat.id);
      showPdfDownloadProgressBanner(displayTitle, state.lang === 'en' ? 'Preparing PDF...' : 'PDF hazırlanıyor...', 4);
      try {
        const blob = await authApi.downloadLessonMaterialChunks(mat.id, chunkTotal, (pct, done, total) => {
          showPdfDownloadProgressBanner(
            displayTitle,
            state.lang === 'en'
              ? `Downloading... %${pct} (${done}/${total})`
              : `İndiriliyor... %${pct} (${done}/${total})`,
            pct
          );
        });
        void refreshPdfCacheStatsUI(true);
        await deliverCanaryPdfBlob(ensurePdfBlob(blob), mat, fileName, displayTitle, shouldAutoSaveDownload);
      } catch (err) {
        console.warn('Cloud chunk PDF download failed:', err);
        closePdfDownloadBanner(true);
        showToast(state.lang === 'en' ? 'Could not download PDF from cloud.' : 'PDF buluttan indirilemedi. Bağlantınızı kontrol edin.');
      } finally {
        activePdfDownloadInFlight.delete(mat.id);
      }
      return;
    }

    if (mat.pdfUrl) {
      const safeUrl = /^https?:\/\//i.test(mat.pdfUrl) ? mat.pdfUrl : `https://${mat.pdfUrl}`;
      const namedFetchUrl = buildNamedPdfUrl(safeUrl, fileName, false);
      const driveDl = getGoogleDriveDirectDownloadUrl(safeUrl);
      if (!driveDl) {
        try {
          showPdfDownloadProgressBanner(displayTitle, state.lang === 'en' ? 'Downloading PDF...' : 'PDF indiriliyor...', 12);
          const workerAuthHeaders = await getWorkerAuthHeadersForUrl(namedFetchUrl);
          const resp = await fetch(namedFetchUrl, { mode: 'cors', headers: workerAuthHeaders });
          if (resp.status === 401) {
            closePdfDownloadBanner(true);
            showToast(
              state.lang === 'en'
                ? 'Student login is required to access this PDF.'
                : "Bu PDF'e erişmek için öğrenci girişi yapmanız gerekiyor."
            );
            return;
          }
          if (resp.ok) {
            const ct = (resp.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('pdf') || ct.includes('octet-stream') || /\.pdf(\?|$)/i.test(safeUrl)) {
              const blob = await readResponseBlobWithProgress(resp, 'application/pdf', (pct, received, total) => {
                const sizeTxt = total > 0
                  ? `${formatPdfBytesLabel(received)} / ${formatPdfBytesLabel(total)}`
                  : formatPdfBytesLabel(received);
                showPdfDownloadProgressBanner(
                  displayTitle,
                  state.lang === 'en'
                    ? `Downloading... %${pct} (${sizeTxt})`
                    : `İndiriliyor... %${pct} (${sizeTxt})`,
                  pct
                );
              });
              if (mat.id && authApi && typeof authApi.cacheLessonPdfBlob === 'function') {
                void authApi.cacheLessonPdfBlob(mat.id, fileName, blob).then(() => refreshPdfCacheStatsUI(true));
              }
              await deliverCanaryPdfBlob(blob, mat, fileName, displayTitle, shouldAutoSaveDownload, namedFetchUrl);
              return;
            }
          }
        } catch {}
        closePdfDownloadBanner(true);
      }
      showExternalUrlDownloadReadyBanner(driveDl || buildNamedPdfUrl(safeUrl, fileName, true), namedFetchUrl, fileName, displayTitle);
    }
  }

  async function previewLessonMaterial(material) {
    if (!material) return;
    if (!ensureStudentLoggedInForPdf()) return;
    const viewer = (window as any).__INONU_PDF_VIEWER__;
    if (!viewer || typeof viewer.open !== 'function') {
      return openOrDownloadLessonMaterial(material);
    }

    const fileName = buildCleanPdfFileName(material);
    const displayTitle = material.title || fileName.replace(/\.pdf$/i, '');
    const materialId = String(material.id || '');
    const lessonTitle = String(material.lessonTitle || material.title || displayTitle);
    const onDownload = () => { void openOrDownloadLessonMaterial(material); };

    let mat = material;
    if (!mat.pdfData && mat.hasInlinePdfData && mat.id) {
      const api = window.__INONU_AUTH__;
      if (api && typeof api.loadAllLessonMaterials === 'function') {
        try {
          const freshList = await api.loadAllLessonMaterials();
          applyLoadedLessonMaterialsList(freshList);
          const found = freshList.find((x) => x.id === mat.id);
          if (found) mat = found;
        } catch {}
      }
    }

    if (mat.pdfData) {
      try {
        const cleanB64 = String(mat.pdfData).replace(/^data:[^;]+;base64,/i, '');
        const bin = atob(cleanB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'application/pdf' });
        await viewer.open({ blob, title: displayTitle, fileName, materialId, lessonTitle, onDownload });
        return;
      } catch {}
    }

    const authApi = window.__INONU_AUTH__;
    if (mat.id && authApi && typeof authApi.getCachedLessonPdfBlob === 'function') {
      try {
        const cachedBlob = await authApi.getCachedLessonPdfBlob(mat.id);
        if (cachedBlob && cachedBlob.size > 0) {
          const safeUrl = mat.pdfUrl
            ? buildNamedPdfUrl(/^https?:\/\//i.test(mat.pdfUrl) ? mat.pdfUrl : `https://${mat.pdfUrl}`, fileName, false)
            : undefined;
          await viewer.open({ blob: ensurePdfBlob(cachedBlob), url: safeUrl, title: displayTitle, fileName, materialId, lessonTitle, onDownload });
          return;
        }
      } catch {}
    }

    const chunkTotal = Number(mat.chunkCount) || 0;
    if (chunkTotal > 0 && mat.id && authApi && typeof authApi.downloadLessonMaterialChunks === 'function') {
      try {
        showPdfDownloadProgressBanner(displayTitle, state.lang === 'en' ? 'Preparing preview...' : 'Önizleme hazırlanıyor...', 15);
        const blob = await authApi.downloadLessonMaterialChunks(mat.id, chunkTotal, (pct) => {
          showPdfDownloadProgressBanner(displayTitle, `${pct}%`, pct);
        });
        closePdfDownloadBanner(true);
        await viewer.open({ blob: ensurePdfBlob(blob), title: displayTitle, fileName, materialId, lessonTitle, onDownload });
        return;
      } catch {
        closePdfDownloadBanner(true);
      }
    }

    if (mat.pdfUrl) {
      const safeUrl = /^https?:\/\//i.test(mat.pdfUrl) || mat.pdfUrl.startsWith('/') ? mat.pdfUrl : `https://${mat.pdfUrl}`;
      const driveDl = getGoogleDriveDirectDownloadUrl(safeUrl);
      if (driveDl) {
        return openOrDownloadLessonMaterial(mat);
      }
      // Stream directly into the in-app PDF viewer without downloading to device storage
      const previewUrl = buildNamedPdfUrl(safeUrl, fileName, false);
      await viewer.open({ url: previewUrl, title: displayTitle, fileName, materialId, lessonTitle, onDownload });
      return;
    }

    return openOrDownloadLessonMaterial(mat);
  }

  let managedExamsList = [];
  let examCountdownsUnsub = null;
  let adminQuickSlotTarget = null;
  let adminQuickAnnTarget = null;
  let adminQuickExamTarget = null;

  function applyLoadedExamCountdownsList(list) {
    managedExamsList = Array.isArray(list) ? list : [];
    adminState.exams = [...managedExamsList];
    if (typeof renderInfoView === 'function' && state.activeTab === 'info') {
      runWithStaggerSuppressed(() => renderInfoView());
    }
    if (typeof renderAdminExamsList === 'function') renderAdminExamsList();
    if (typeof syncAdminHubSummary === 'function') syncAdminHubSummary();
  }

  // ==================== ADMIN SETTINGS MODAL CONTROLLER ====================
  const adminState = {
    activeTab: 'hub',
    studentsSubTab: 'roster',
    annTargetOpen: false,
    ghConfigOpen: false,
    editingAnnId: '',
    annTone: 'info',
    annActive: true,
    annTargetScope: 'group',
    annTargetGroup: '',
    annTargetLab: '',
    annTargetProg: '',
    annTargetStudentHash: '',
    annTargetStudentLabel: '',
    annExpiresAtMs: 0,
    annPublishAtMs: 0,
    annListFilter: '',
    annStatusFilter: 'all',
    cancelProg: 'tr',
    cancelDate: '',
    cancelListFilterProg: '',
    cancelStatusFilter: 'all',
    cancelledLessons: [],
    lastCancelAnimKey: '',
    lastCancelAnimType: '',
    exams: [],
    editingExamId: '',
    examProg: '',
    deleteConfirmExamId: '',
    matProg: 'tr',
    matMode: 'file',
    matFileObj: null,
    matFileQueue: [] as any[],
    matFileData: '',
    matFileName: '',
    matFileSize: 0,
    matExistingUrl: '',
    matExistingChunkCount: 0,
    matListFilterProg: '',
    matSlotLocked: false,
    editingMatId: '',
    addGroup: 'I',
    addLab: '',
    addLang: 'tr',
    announcements: [],
    materials: [],
    students: [],
    studentFilterGroup: '',
    editingStudent: null,
    deleteConfirmAnnId: '',
    deleteConfirmStudentHash: '',
    deleteConfirmMatId: ''
  };

  // ==================== BULK SELECT & BULK ACTIONS (CORE ADMIN LISTS) ====================
  const coreBulkState = {
    scope: '' as '' | 'announcements' | 'materials' | 'cancellations' | 'students' | 'exams',
    selected: new Set<string>(),
    popover: '' as '' | 'prog' | 'group',
    busy: false,
  };

  const CORE_BULK_META: Record<
    'announcements' | 'materials' | 'cancellations' | 'students' | 'exams',
    { listId: string; btnId: string }
  > = {
    announcements: { listId: 'adminAnnouncementsList', btnId: 'btnBulkAnnToggle' },
    materials: { listId: 'adminMaterialsList', btnId: 'btnBulkMatToggle' },
    cancellations: { listId: 'adminCancelledList', btnId: 'btnBulkCancelToggle' },
    students: { listId: 'adminStudentsList', btnId: 'btnBulkStudentToggle' },
    exams: { listId: 'adminExamsList', btnId: 'btnBulkExamToggle' },
  };

  function getCoreBulkVisibleIds(scope: 'announcements' | 'materials' | 'cancellations' | 'students' | 'exams'): string[] {
    const listEl = document.getElementById(CORE_BULK_META[scope].listId);
    if (!listEl) return [];
    return Array.from(listEl.querySelectorAll<HTMLElement>('[data-bulk-id]'))
      .map((el) => el.dataset.bulkId || '')
      .filter(Boolean);
  }

  function syncCoreBulkToggleButtons() {
    const isEn = state.lang === 'en';
    (Object.keys(CORE_BULK_META) as Array<keyof typeof CORE_BULK_META>).forEach((sc) => {
      const btn = document.getElementById(CORE_BULK_META[sc].btnId);
      if (!btn) return;
      const isAct = coreBulkState.scope === sc;
      btn.textContent = isAct ? (isEn ? 'Cancel' : 'Vazgeç') : (isEn ? 'Select' : 'Seç');
      btn.classList.toggle('is-active', isAct);
    });
  }

  function applyCoreBulkRowVisuals(scope: 'announcements' | 'materials' | 'cancellations' | 'students' | 'exams') {
    const listEl = document.getElementById(CORE_BULK_META[scope].listId);
    if (!listEl) return;
    const isActive = coreBulkState.scope === scope;
    listEl.classList.toggle('admin-bulk-list-active', isActive);
    listEl.querySelectorAll<HTMLElement>('[data-bulk-id]').forEach((row) => {
      const id = row.dataset.bulkId || '';
      const isSel = isActive && coreBulkState.selected.has(id);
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
  }

  function exitCoreBulkMode(rerenderList = false) {
    const prev = coreBulkState.scope;
    coreBulkState.scope = '';
    coreBulkState.selected.clear();
    coreBulkState.popover = '';
    coreBulkState.busy = false;
    syncCoreBulkToggleButtons();
    if (prev) {
      applyCoreBulkRowVisuals(prev);
      hideAdminBulkBar(`core:${prev}`);
      if (rerenderList) {
        if (prev === 'announcements') renderAdminAnnouncementsList(false);
        else if (prev === 'materials') renderAdminMaterialsList(false);
        else if (prev === 'cancellations') renderAdminCancelledList(false);
        else if (prev === 'students') renderAdminStudentsList();
        else if (prev === 'exams') renderAdminExamsList();
      }
    }
  }

  function syncCoreBulkBar() {
    const sc = coreBulkState.scope;
    if (!sc) {
      hideAdminBulkBar();
      return;
    }
    const isEn = state.lang === 'en';
    const visibleIds = getCoreBulkVisibleIds(sc);
    const visibleSet = new Set(visibleIds);
    Array.from(coreBulkState.selected).forEach((id) => {
      if (!visibleSet.has(id)) coreBulkState.selected.delete(id);
    });
    const selCount = coreBulkState.selected.size;
    const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';

    const onToggleSelectAll = () => {
      if (selCount >= visibleIds.length && visibleIds.length > 0) {
        coreBulkState.selected.clear();
      } else {
        visibleIds.forEach((id) => coreBulkState.selected.add(id));
      }
      triggerHaptic('selection');
      applyCoreBulkRowVisuals(sc);
      syncCoreBulkBar();
    };

    const actions: any[] = [];
    let popover: any = null;

    if (sc === 'announcements') {
      actions.push({
        id: 'ann_ext_24',
        label: isEn ? '+24h' : '+24 Saat',
        tone: 'amber',
        onRun: () => runBulkExtendAnnouncements(24 * 60 * 60 * 1000, '+24 saat'),
      });
      actions.push({
        id: 'ann_ext_7d',
        label: isEn ? '+7 Days' : '+7 Gün',
        tone: 'amber',
        onRun: () => runBulkExtendAnnouncements(7 * 24 * 60 * 60 * 1000, '+7 gün'),
      });
      if (!lockedProg) {
        actions.push({
          id: 'ann_prog',
          label: isEn ? 'Move Program ▾' : 'Programa Taşı ▾',
          tone: 'blue',
          onRun: () => {
            coreBulkState.popover = coreBulkState.popover === 'prog' ? '' : 'prog';
            syncCoreBulkBar();
          },
        });
      }
      actions.push({
        id: 'ann_toggle_active',
        label: isEn ? 'Show / Hide' : 'Aktif / Gizle',
        tone: 'neutral',
        onRun: () => runBulkToggleAnnouncementsActive(),
      });
      actions.push({
        id: 'ann_del',
        label: isEn ? 'Delete' : 'Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: () => runBulkDeleteAnnouncements(),
      });
      if (coreBulkState.popover === 'prog' && !lockedProg) {
        popover = {
          id: 'ann_prog_pop',
          title: isEn ? 'Move selected to:' : 'Seçilenleri taşı:',
          options: [
            { label: 'TR + EN', value: '' },
            { label: 'TR', value: 'tr' },
            { label: 'EN', value: 'en' },
          ],
          onSelect: (val: string) => runBulkMoveAnnouncementsProg(val),
        };
      }
    } else if (sc === 'materials') {
      if (!lockedProg) {
        actions.push({
          id: 'mat_prog',
          label: isEn ? 'Move Program ▾' : 'Programa Taşı ▾',
          tone: 'blue',
          onRun: () => {
            coreBulkState.popover = coreBulkState.popover === 'prog' ? '' : 'prog';
            syncCoreBulkBar();
          },
        });
      }
      actions.push({
        id: 'mat_del',
        label: isEn ? 'Delete PDFs' : 'Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: () => runBulkDeleteMaterials(),
      });
      if (coreBulkState.popover === 'prog' && !lockedProg) {
        popover = {
          id: 'mat_prog_pop',
          title: isEn ? 'Move PDFs to:' : "PDF'leri programa taşı:",
          options: [
            { label: 'TR', value: 'tr' },
            { label: 'EN', value: 'en' },
          ],
          onSelect: (val: string) => runBulkMoveMaterialsProg(val === 'en' ? 'en' : 'tr'),
        };
      }
    } else if (sc === 'cancellations') {
      actions.push({
        id: 'cancel_restore',
        label: isEn ? 'Restore Lessons' : 'İptali Kaldır (Geri Al)',
        confirmLabel: isEn ? 'Confirm Restore' : 'Emin misin? Geri Al',
        tone: 'emerald',
        onRun: () => runBulkRestoreCancelled(),
      });
    } else if (sc === 'students') {
      actions.push({
        id: 'stu_prog',
        label: isEn ? 'TR / EN ▾' : 'Programa Taşı ▾',
        tone: 'blue',
        onRun: () => {
          coreBulkState.popover = coreBulkState.popover === 'prog' ? '' : 'prog';
          syncCoreBulkBar();
        },
      });
      actions.push({
        id: 'stu_group',
        label: isEn ? 'Group ▾' : 'Grup Taşı ▾',
        tone: 'violet',
        onRun: () => {
          coreBulkState.popover = coreBulkState.popover === 'group' ? '' : 'group';
          syncCoreBulkBar();
        },
      });
      actions.push({
        id: 'stu_active_on',
        label: isEn ? 'Activate' : 'Aktifleştir',
        tone: 'emerald',
        onRun: () => runBulkSetStudentsActive(true),
      });
      actions.push({
        id: 'stu_active_off',
        label: isEn ? 'Deactivate' : 'Pasifleştir',
        tone: 'amber',
        onRun: () => runBulkSetStudentsActive(false),
      });
      actions.push({
        id: 'stu_del',
        label: isEn ? 'Delete Custom' : 'Özel Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: () => runBulkDeleteCustomStudents(),
      });
      if (coreBulkState.popover === 'prog') {
        popover = {
          id: 'stu_prog_pop',
          title: isEn ? 'Move students to:' : 'Öğrencileri programa taşı:',
          options: [
            { label: 'TR', value: 'tr' },
            { label: 'EN', value: 'en' },
          ],
          onSelect: (val: string) => runBulkMoveStudentsProg(val === 'en' ? 'en' : 'tr'),
        };
      } else if (coreBulkState.popover === 'group') {
        popover = {
          id: 'stu_group_pop',
          title: isEn ? 'Assign MBU Group:' : 'MBU Grubu ata:',
          options: ['I', 'II', 'III', 'IV', 'V'].map((g) => ({ label: `Grup ${g}`, value: g })),
          onSelect: (val: string) => runBulkMoveStudentsGroup(val),
        };
      }
    } else if (sc === 'exams') {
      if (!lockedProg) {
        actions.push({
          id: 'exam_prog',
          label: isEn ? 'Move Program ▾' : 'Programa Taşı ▾',
          tone: 'blue',
          onRun: () => {
            coreBulkState.popover = coreBulkState.popover === 'prog' ? '' : 'prog';
            syncCoreBulkBar();
          },
        });
      }
      actions.push({
        id: 'exam_del',
        label: isEn ? 'Delete' : 'Sil',
        confirmLabel: isEn ? 'Confirm Delete' : 'Emin misin? Sil',
        tone: 'rose',
        onRun: () => runBulkDeleteExams(),
      });
      if (coreBulkState.popover === 'prog' && !lockedProg) {
        popover = {
          id: 'exam_prog_pop',
          title: isEn ? 'Move exams to:' : 'Sınavları programa taşı:',
          options: [
            { label: 'TR + EN', value: '' },
            { label: 'TR', value: 'tr' },
            { label: 'EN', value: 'en' },
          ],
          onSelect: (val: string) => runBulkMoveExamsProg(val),
        };
      }
    }

    renderAdminBulkBar({
      scope: `core:${sc}`,
      selectedCount: selCount,
      totalCount: visibleIds.length,
      busy: coreBulkState.busy,
      isEn,
      onToggleSelectAll,
      onExit: () => {
        triggerHaptic('selection');
        exitCoreBulkMode(false);
      },
      actions,
      popover,
    });
  }

  function decorateCoreBulkRows(scope: 'announcements' | 'materials' | 'cancellations' | 'students' | 'exams') {
    syncCoreBulkToggleButtons();
    applyCoreBulkRowVisuals(scope);
    if (coreBulkState.scope === scope) {
      syncCoreBulkBar();
    }
  }

  function toggleCoreBulkScope(scope: 'announcements' | 'materials' | 'cancellations' | 'students' | 'exams') {
    triggerHaptic('selection');
    if (coreBulkState.scope === scope) {
      exitCoreBulkMode(false);
      return;
    }
    const prev = coreBulkState.scope;
    coreBulkState.scope = scope;
    coreBulkState.selected.clear();
    coreBulkState.popover = '';
    coreBulkState.busy = false;
    if (prev) applyCoreBulkRowVisuals(prev);
    syncCoreBulkToggleButtons();
    applyCoreBulkRowVisuals(scope);
    syncCoreBulkBar();
  }

  async function runBulkDeleteAnnouncements() {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = Array.from(coreBulkState.selected);
    if (!ids.length) return;
    coreBulkState.busy = true;
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    let okCount = 0;
    const deletedIds = new Set<string>();
    for (const id of ids) {
      try {
        await api.deleteAnnouncement(id, secArg);
        deletedIds.add(id);
        okCount++;
      } catch (err) {
        console.warn('Bulk delete announcement error:', id, err);
      }
    }
    adminState.announcements = (adminState.announcements || []).filter((a) => !deletedIds.has(a.id));
    const nowMs = Date.now();
    activeAnnouncementsList = (adminState.announcements || []).filter((a) => a && a.active && (!a.expiresAtMs || a.expiresAtMs > nowMs));
    exitCoreBulkMode(false);
    renderAdminAnnouncementsList(false);
    runWithStaggerSuppressed(() => renderDailyAnnouncements());
    syncAdminHubSummary();
    if (okCount > 0) {
      recordAdminCloudAudit('notice', 'Toplu duyuru silindi', `${okCount} duyuru silindi`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(state.lang === 'en' ? `${okCount} announcements deleted.` : `${okCount} duyuru silindi.`);
  }

  async function runBulkExtendAnnouncements(addMs: number, label: string) {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const targets = (adminState.announcements || []).filter((a) => ids.has(a.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    coreBulkState.popover = '';
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    const nowMs = Date.now();
    let okCount = 0;
    for (const ann of targets) {
      const baseMs = ann.expiresAtMs && Number(ann.expiresAtMs) > nowMs ? Number(ann.expiresAtMs) : nowMs;
      try {
        const updated = await api.saveAnnouncement({ ...ann, expiresAtMs: baseMs + addMs, active: true }, secArg);
        if (updated && updated.id) {
          const idx = adminState.announcements.findIndex((x) => x.id === updated.id);
          if (idx >= 0) adminState.announcements[idx] = updated;
          okCount++;
        }
      } catch (err) {
        console.warn('Bulk extend announcement error:', ann.id, err);
      }
    }
    activeAnnouncementsList = (adminState.announcements || []).filter((a) => a && a.active && (!a.expiresAtMs || a.expiresAtMs > Date.now()));
    exitCoreBulkMode(false);
    renderAdminAnnouncementsList(false);
    runWithStaggerSuppressed(() => renderDailyAnnouncements());
    syncAdminHubSummary();
    if (okCount > 0) {
      recordAdminCloudAudit('notice', `Toplu duyuru süresi uzatıldı (${label})`, `${okCount} duyuru`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(state.lang === 'en' ? `${okCount} announcements extended.` : `${okCount} duyurunun süresi ${label} uzatıldı.`);
  }

  async function runBulkMoveAnnouncementsProg(targetProg: string) {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const targets = (adminState.announcements || []).filter((a) => ids.has(a.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    coreBulkState.popover = '';
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    let okCount = 0;
    for (const ann of targets) {
      try {
        const updated = await api.saveAnnouncement({ ...ann, targetProg }, secArg);
        if (updated && updated.id) {
          const idx = adminState.announcements.findIndex((x) => x.id === updated.id);
          if (idx >= 0) adminState.announcements[idx] = updated;
          okCount++;
        }
      } catch (err) {
        console.warn('Bulk move announcement error:', ann.id, err);
      }
    }
    activeAnnouncementsList = (adminState.announcements || []).filter((a) => a && a.active && (!a.expiresAtMs || a.expiresAtMs > Date.now()));
    exitCoreBulkMode(false);
    renderAdminAnnouncementsList(false);
    runWithStaggerSuppressed(() => renderDailyAnnouncements());
    const progLbl = targetProg ? targetProg.toUpperCase() : 'TR+EN';
    if (okCount > 0) {
      recordAdminCloudAudit('notice', `Toplu duyuru taşındı (${progLbl})`, `${okCount} duyuru`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(state.lang === 'en' ? `${okCount} announcements moved to ${progLbl}.` : `${okCount} duyuru ${progLbl} programına taşındı.`);
  }

  async function runBulkToggleAnnouncementsActive() {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const targets = (adminState.announcements || []).filter((a) => ids.has(a.id));
    if (!targets.length) return;
    const anyActive = targets.some((a) => a.active);
    const nextActive = !anyActive;
    coreBulkState.busy = true;
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    let okCount = 0;
    for (const ann of targets) {
      try {
        const updated = await api.saveAnnouncement({ ...ann, active: nextActive }, secArg);
        if (updated && updated.id) {
          const idx = adminState.announcements.findIndex((x) => x.id === updated.id);
          if (idx >= 0) adminState.announcements[idx] = updated;
          okCount++;
        }
      } catch (err) {
        console.warn('Bulk toggle announcement error:', ann.id, err);
      }
    }
    activeAnnouncementsList = (adminState.announcements || []).filter((a) => a && a.active && (!a.expiresAtMs || a.expiresAtMs > Date.now()));
    exitCoreBulkMode(false);
    renderAdminAnnouncementsList(false);
    runWithStaggerSuppressed(() => renderDailyAnnouncements());
    syncAdminHubSummary();
    showToast(nextActive ? `${okCount} duyuru yayına alındı.` : `${okCount} duyuru gizlendi.`);
  }

  async function runBulkDeleteMaterials() {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const targets = (adminState.materials || []).filter((m) => ids.has(m.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    const deletedIds = new Set<string>();
    let okCount = 0;
    for (const mat of targets) {
      try {
        await api.deleteLessonMaterial(mat.id, secArg, mat.pdfUrl || '');
        deletedIds.add(mat.id);
        okCount++;
      } catch (err) {
        console.warn('Bulk delete material error:', mat.id, err);
      }
    }
    const nextMats = (adminState.materials || []).filter((m) => !deletedIds.has(m.id));
    adminState.materials = nextMats;
    applyLoadedLessonMaterialsList(nextMats);
    exitCoreBulkMode(false);
    renderAdminMaterialsList(false);
    syncAdminHubSummary();
    if (okCount > 0) {
      recordAdminCloudAudit('material', "Toplu ders PDF'i silindi", `${okCount} PDF silindi`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(state.lang === 'en' ? `${okCount} PDFs deleted.` : `${okCount} PDF silindi.`);
  }

  async function runBulkMoveMaterialsProg(targetProg: 'tr' | 'en') {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const targets = (adminState.materials || []).filter((m) => ids.has(m.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    coreBulkState.popover = '';
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    let okCount = 0;
    for (const mat of targets) {
      try {
        const saved = await api.saveLessonMaterial({ ...mat, targetProg }, secArg);
        const idx = adminState.materials.findIndex((x) => x.id === mat.id);
        if (idx >= 0) adminState.materials[idx] = saved || { ...mat, targetProg };
        okCount++;
      } catch (err) {
        console.warn('Bulk move material error:', mat.id, err);
      }
    }
    applyLoadedLessonMaterialsList(adminState.materials);
    exitCoreBulkMode(false);
    renderAdminMaterialsList(false);
    if (okCount > 0) {
      recordAdminCloudAudit('material', `Toplu PDF taşındı (${targetProg.toUpperCase()})`, `${okCount} PDF`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(`${okCount} PDF ${targetProg.toUpperCase()} programına taşındı.`);
  }

  async function runBulkRestoreCancelled() {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const source = Array.isArray(adminState.cancelledLessons) && adminState.cancelledLessons.length > 0
      ? adminState.cancelledLessons
      : (cancelledLessonsList || []);
    const targets = source.filter((c) => ids.has(c.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    const removedIds = new Set<string>();
    let okCount = 0;
    for (const item of targets) {
      try {
        await api.deleteCancelledLesson(item.id, secArg);
        removedIds.add(item.id);
        okCount++;
      } catch (err) {
        console.warn('Bulk restore cancelled error:', item.id, err);
      }
    }
    const nextList = (cancelledLessonsList || []).filter((x) => !removedIds.has(x.id));
    applyLoadedCancelledLessonsList(nextList);
    exitCoreBulkMode(false);
    renderAdminCancelledList(false);
    renderAdminCancelDaySlots('none');
    syncAdminHubSummary();
    if (okCount > 0) {
      recordAdminCloudAudit('cancel', 'Toplu ders iptali kaldırıldı', `${okCount} ders geri alındı`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(state.lang === 'en' ? `${okCount} cancellations restored.` : `${okCount} ders iptali kaldırıldı.`);
  }

  function getSelectedStudentObjects() {
    const ids = coreBulkState.selected;
    return (adminState.students || []).filter((st) => {
      const k = String(st.authHash || st.cloudKey || st.studentId || '');
      return k && ids.has(k);
    });
  }

  async function runBulkUpdateStudents(
    patchFn: (st: any) => any,
    auditTitle: string,
    toastText: (ok: number, skipped: number) => string
  ) {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const targets = getSelectedStudentObjects();
    if (!targets.length) return;
    coreBulkState.busy = true;
    coreBulkState.popover = '';
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    let okCount = 0;
    let skipped = 0;
    for (const st of targets) {
      const next = patchFn(st);
      try {
        await api.adminSaveStudentSettings({
          cloudKey: next.cloudKey,
          authHash: next.authHash,
          studentId: next.studentId,
          last4: next.last4,
          fullName: String(next.fullName || '').trim().toLocaleUpperCase('tr-TR'),
          myMbuGroup: next.myMbuGroup || '',
          myLabGroup: next.myLabGroup || '',
          otherGroupMode: next.otherGroupMode === 'hide' ? 'hide' : 'dim',
          lang: next.lang === 'en' ? 'en' : 'tr',
          source: next.source,
          active: next.active !== false,
        }, secArg);
        const idx = adminState.students.findIndex((x) =>
          (st.authHash && x.authHash === st.authHash) || (st.cloudKey && x.cloudKey === st.cloudKey)
        );
        if (idx >= 0) {
          adminState.students[idx] = { ...adminState.students[idx], ...next, updatedAtMs: Date.now() };
        }
        okCount++;
      } catch (err) {
        skipped++;
        console.warn('Bulk update student error:', st.fullName, err);
      }
    }
    exitCoreBulkMode(false);
    renderAdminStudentsList();
    if (okCount > 0) {
      recordAdminCloudAudit('student', auditTitle, `${okCount} öğrenci güncellendi`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(toastText(okCount, skipped));
  }

  function runBulkMoveStudentsProg(lang: 'tr' | 'en') {
    return runBulkUpdateStudents(
      (st) => ({ ...st, lang }),
      `Toplu öğrenci taşındı (${lang.toUpperCase()})`,
      (ok) => `${ok} öğrenci ${lang.toUpperCase()} programına taşındı.`
    );
  }

  function runBulkMoveStudentsGroup(group: string) {
    return runBulkUpdateStudents(
      (st) => ({ ...st, myMbuGroup: group }),
      `Toplu öğrenci grubu güncellendi (MBU ${group})`,
      (ok) => `${ok} öğrenci Grup ${group} olarak güncellendi.`
    );
  }

  function runBulkSetStudentsActive(active: boolean) {
    return runBulkUpdateStudents(
      (st) => ({ ...st, active }),
      active ? 'Toplu öğrenci aktifleştirildi' : 'Toplu öğrenci pasifleştirildi',
      (ok, skipped) =>
        `${ok} öğrenci ${active ? 'aktifleştirildi' : 'pasifleştirildi'}${skipped > 0 ? ` (${skipped} atlandı)` : ''}.`
    );
  }

  async function runBulkDeleteCustomStudents() {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const targets = getSelectedStudentObjects();
    if (!targets.length) return;
    const customTargets = targets.filter((st) => st.source === 'custom');
    const allowSkipped = targets.length - customTargets.length;
    if (customTargets.length === 0) {
      showToast('Sadece sonradan eklenen (Özel) öğrenciler silinebilir.');
      return;
    }
    coreBulkState.busy = true;
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    const deletedKeys = new Set<string>();
    let okCount = 0;
    for (const st of customTargets) {
      try {
        await api.deleteCustomStudent(st.cloudKey || st.authHash, secArg);
        deletedKeys.add(String(st.authHash || st.cloudKey || st.studentId || ''));
        okCount++;
      } catch (err) {
        console.warn('Bulk delete custom student error:', st.fullName, err);
      }
    }
    adminState.students = (adminState.students || []).filter((st) => {
      const k = String(st.authHash || st.cloudKey || st.studentId || '');
      return !deletedKeys.has(k);
    });
    exitCoreBulkMode(false);
    renderAdminStudentsList();
    syncAdminHubSummary();
    if (okCount > 0) {
      recordAdminCloudAudit('student', 'Toplu özel öğrenci silindi', `${okCount} öğrenci silindi`);
      void queueAutoPushDataJsonToGitHub(false);
    }
    showToast(
      allowSkipped > 0
        ? `${okCount} özel öğrenci silindi (${allowSkipped} Dönem I kaydı korundu).`
        : `${okCount} özel öğrenci silindi.`
    );
  }

  async function runBulkDeleteExams() {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const source = Array.isArray(adminState.exams) && adminState.exams.length > 0 ? adminState.exams : (managedExamsList || []);
    const targets = source.filter((ex) => ids.has(ex.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    const deletedIds = new Set<string>();
    let okCount = 0;
    for (const ex of targets) {
      try {
        await api.deleteExamCountdown(ex.id, secArg);
        deletedIds.add(ex.id);
        okCount++;
      } catch (err) {
        console.warn('Bulk delete exam error:', ex.id, err);
      }
    }
    applyLoadedExamCountdownsList((managedExamsList || []).filter((x) => !deletedIds.has(x.id)));
    exitCoreBulkMode(false);
    renderAdminExamsList();
    showToast(state.lang === 'en' ? `${okCount} exams deleted.` : `${okCount} sınav silindi.`);
  }

  async function runBulkMoveExamsProg(targetProg: string) {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret) return;
    const ids = new Set(coreBulkState.selected);
    const source = Array.isArray(adminState.exams) && adminState.exams.length > 0 ? adminState.exams : (managedExamsList || []);
    const targets = source.filter((ex) => ids.has(ex.id));
    if (!targets.length) return;
    coreBulkState.busy = true;
    coreBulkState.popover = '';
    syncCoreBulkBar();
    const secArg = secret === 'active' ? undefined : secret;
    const updatedMap = new Map<string, any>();
    let okCount = 0;
    for (const ex of targets) {
      try {
        const saved = await api.saveExamCountdown({ ...ex, targetProg }, secArg);
        if (saved && saved.id) {
          updatedMap.set(saved.id, saved);
          okCount++;
        }
      } catch (err) {
        console.warn('Bulk move exam error:', ex.id, err);
      }
    }
    const nextList = source.map((ex) => updatedMap.get(ex.id) || ex);
    applyLoadedExamCountdownsList(nextList);
    exitCoreBulkMode(false);
    renderAdminExamsList();
    const progLbl = targetProg ? targetProg.toUpperCase() : 'TR+EN';
    showToast(`${okCount} sınav ${progLbl} programına taşındı.`);
  }

  function bindCoreBulkControls() {
    (Object.keys(CORE_BULK_META) as Array<keyof typeof CORE_BULK_META>).forEach((sc) => {
      const { listId, btnId } = CORE_BULK_META[sc];
      const toggleBtn = document.getElementById(btnId);
      if (toggleBtn && !toggleBtn.dataset.bulkBound) {
        toggleBtn.dataset.bulkBound = '1';
        toggleBtn.addEventListener('click', () => toggleCoreBulkScope(sc));
      }
      const listEl = document.getElementById(listId);
      if (listEl && !listEl.dataset.bulkBound) {
        listEl.dataset.bulkBound = '1';
        listEl.addEventListener(
          'click',
          (e) => {
            if (coreBulkState.scope !== sc) return;
            const target = e.target as HTMLElement | null;
            const row = target?.closest<HTMLElement>('[data-bulk-id]');
            if (!row || !listEl.contains(row)) return;
            e.preventDefault();
            e.stopPropagation();
            const id = row.dataset.bulkId || '';
            if (!id) return;
            if (coreBulkState.selected.has(id)) {
              coreBulkState.selected.delete(id);
            } else {
              coreBulkState.selected.add(id);
            }
            triggerHaptic('selection');
            applyCoreBulkRowVisuals(sc);
            syncCoreBulkBar();
          },
          true
        );
      }
    });
  }

  // Feature 7: Recent Admin Actions + One-Tap Undo History
  const ADMIN_HISTORY_KEY = 'adminRecentHistoryV1';
  function loadAdminHistory() {
    const arr = loadStore(ADMIN_HISTORY_KEY, []);
    return Array.isArray(arr) ? arr.slice(0, 8) : [];
  }
  function saveAdminHistory(items) {
    saveStore(ADMIN_HISTORY_KEY, Array.isArray(items) ? items.slice(0, 8) : []);
  }
  function pushAdminHistory(entry) {
    if (!entry || !entry.label) return;
    const list = loadAdminHistory();
    const item = {
      id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      label: String(entry.label),
      sub: String(entry.sub || ''),
      undoType: entry.undoType || '',
      undoData: entry.undoData || null,
    };
    list.unshift(item);
    saveAdminHistory(list);
    renderAdminRecentActivity();
    const uType = String(entry.undoType || '');
    const cat =
      entry.category ||
      (uType.includes('slot') || uType.includes('day')
        ? 'schedule'
        : uType.includes('ann') || uType.includes('exam')
          ? 'notice'
          : uType.includes('mat') || uType.includes('pdf')
            ? 'material'
            : uType.includes('student')
              ? 'student'
              : 'settings');
    window.dispatchEvent(
      new CustomEvent('inonu-record-audit', {
        detail: {
          category: cat,
          actionLabel: item.label,
          detail: item.sub,
          undoType: uType ? `legacy_${uType}` : '',
          undoData: item.undoData,
        },
      }),
    );
  }
  function recordAdminCloudAudit(category, actionLabel, detail = '') {
    if (!actionLabel) return;
    window.dispatchEvent(
      new CustomEvent('inonu-record-audit', {
        detail: {
          category: category || 'settings',
          actionLabel: String(actionLabel),
          detail: String(detail || ''),
          undoType: '',
          undoData: null,
        },
      }),
    );
  }
  function formatRelativeShort(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 1000));
    const isEn = state.lang === 'en';
    if (diffSec < 60) return isEn ? 'just now' : 'az önce';
    const m = Math.floor(diffSec / 60);
    if (m < 60) return isEn ? `${m}m` : `${m} dk`;
    const h = Math.floor(m / 60);
    if (h < 24) return isEn ? `${h}h` : `${h} sa`;
    const d = Math.floor(h / 24);
    return isEn ? `${d}d` : `${d} g`;
  }
  async function executeAdminHistoryUndo(item) {
    const api = window.__INONU_AUTH__;
    const secret = ensureAdminSecretReady();
    if (!api || !secret || !item || !item.undoType) return;
    const isEn = state.lang === 'en';
    const secArg = secret === 'active' ? undefined : secret;
    try {
      if (item.undoType === 'cancel_slot' && item.undoData?.id) {
        await api.deleteCancelledLesson(item.undoData.id, secArg);
        applyLoadedCancelledLessonsList(cancelledLessonsList.filter((x) => x.id !== item.undoData.id));
      } else if (item.undoType === 'restore_slot' && item.undoData) {
        const saved = await api.saveCancelledLesson(item.undoData, secArg);
        applyLoadedCancelledLessonsList([...cancelledLessonsList.filter((x) => x.id !== saved.id), saved]);
      } else if (item.undoType === 'bulk_cancel_day' && Array.isArray(item.undoData?.ids)) {
        await Promise.all(item.undoData.ids.map((id) => api.deleteCancelledLesson(id, secArg)));
        const idSet = new Set(item.undoData.ids);
        applyLoadedCancelledLessonsList(cancelledLessonsList.filter((x) => !idSet.has(x.id)));
      } else if (item.undoType === 'bulk_restore_day' && Array.isArray(item.undoData?.items)) {
        const restored = await Promise.all(item.undoData.items.map((x) => api.saveCancelledLesson(x, secArg)));
        const nextIds = new Set(restored.map((x) => x.id));
        applyLoadedCancelledLessonsList([...cancelledLessonsList.filter((x) => !nextIds.has(x.id)), ...restored]);
      } else if (item.undoType === 'ann_create' && item.undoData?.id) {
        await api.deleteAnnouncement(item.undoData.id, secArg);
        await refreshAdminCloudData('announcements');
        await refreshDailyAnnouncements(true);
      } else if (item.undoType === 'ann_delete' && item.undoData) {
        await api.saveAnnouncement(item.undoData, secArg);
        await refreshAdminCloudData('announcements');
        await refreshDailyAnnouncements(true);
      } else if (item.undoType === 'exam_create' && item.undoData?.id) {
        await api.deleteExamCountdown(item.undoData.id, secArg);
        applyLoadedExamCountdownsList(managedExamsList.filter((x) => x.id !== item.undoData.id));
      } else if (item.undoType === 'exam_delete' && item.undoData) {
        const saved = await api.saveExamCountdown(item.undoData, secArg);
        applyLoadedExamCountdownsList([...managedExamsList.filter((x) => x.id !== saved.id), saved]);
      } else if (item.undoType === 'site_lock' && typeof item.undoData?.prevVal === 'boolean') {
        if (typeof api.saveSiteAccessSettings === 'function') {
          const saved = await api.saveSiteAccessSettings(item.undoData.prevVal, secArg, siteRequireLoginForPdf);
          if (saved && typeof saved === 'object') applySiteAccessSettings(saved);
        }
      } else if (item.undoType === 'pdf_lock' && typeof item.undoData?.prevVal === 'boolean') {
        if (typeof api.saveSiteAccessSettings === 'function') {
          const saved = await api.saveSiteAccessSettings(siteRequireStudentLogin, secArg, item.undoData.prevVal);
          if (saved && typeof saved === 'object') applySiteAccessSettings(saved);
        }
      }
      const remaining = loadAdminHistory().filter((x) => x.id !== item.id);
      saveAdminHistory(remaining);
      renderAdminRecentActivity();
      syncAdminHubSummary();
      showToast(isEn ? 'Action undone.' : 'İşlem geri alındı.');
    } catch (err) {
      console.warn('Undo action failed:', err);
      showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
    }
  }
  function renderAdminRecentActivity() {
    const wrap = document.getElementById('adminRecentActivityWrap');
    const listEl = document.getElementById('adminRecentActivityList');
    if (!wrap || !listEl) return;
    const items = loadAdminHistory();
    if (items.length === 0) {
      wrap.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }
    const isEn = state.lang === 'en';
    wrap.classList.remove('hidden');
    listEl.innerHTML = '';
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'admin-hub-row px-3.5 py-2.5 flex items-center justify-between gap-2.5';
      row.innerHTML = `
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(item.label)}</span>
            <span class="text-[10px] font-semibold text-slate-400 dark:text-slate-500 shrink-0 tabular-nums">${escapeHtml(formatRelativeShort(item.ts))}</span>
          </div>
          ${item.sub ? `<p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(item.sub)}</p>` : ''}
        </div>
      `;
      if (item.undoType) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'ios-press min-h-[30px] px-2.5 py-1 rounded-full bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 text-[11px] font-bold shrink-0 transition';
        undoBtn.textContent = isEn ? 'Undo' : 'Geri Al';
        undoBtn.addEventListener('click', async () => {
          undoBtn.disabled = true;
          await executeAdminHistoryUndo(item);
        });
        row.appendChild(undoBtn);
      }
      listEl.appendChild(row);
    });
  }

  function syncAdminUnlockBarUI() {
    const bar = document.getElementById('adminReunlockBar');
    if (!bar) return;
    const session = getActiveAuthSession();
    const stuList = Array.isArray(adminState.students) ? adminState.students : [];
    const hasLockedRoster = Boolean(
      session &&
      session.isAdmin &&
      !session.adminSecret &&
      stuList.length > 0 &&
      stuList.some((st: any) => /^DÖNEM I •••|^ÖZEL ÖĞRENCİ •••/.test(String(st?.fullName || '')))
    );
    bar.classList.toggle('hidden', !hasLockedRoster);
    const isHidden = bar.classList.contains('hidden');
    const uInp = document.getElementById('adminUnlockUsernameInput') as HTMLInputElement | null;
    const pInp = document.getElementById('adminUnlockPwdInput') as HTMLInputElement | null;
    if (uInp) uInp.disabled = isHidden;
    if (pInp) {
      pInp.disabled = isHidden;
      if (isHidden) pInp.value = '';
    }
  }

  const GH_PUBLISH_STORE_KEY = 'inonu_tip_gh_publish_v1';
  function loadGhPublishConfig() {
    let cfg = { repo: '', branch: 'main', path: 'public/data.json', token: '' };
    try {
      const raw = localStorage.getItem(GH_PUBLISH_STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          cfg = {
            repo: String(parsed.repo || '').trim(),
            branch: String(parsed.branch || 'main').trim() || 'main',
            path: String(parsed.path || 'public/data.json').trim() || 'public/data.json',
            token: String(parsed.token || '').trim(),
          };
        }
      }
    } catch (e) {}
    if (!cfg.repo && typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
      const owner = window.location.hostname.replace(/\.github\.io$/i, '').trim();
      const seg = window.location.pathname.split('/').filter(Boolean)[0] || `${owner}.github.io`;
      if (owner && seg) cfg.repo = `${owner}/${seg}`;
    }
    return cfg;
  }
  function saveGhPublishConfig(cfg) {
    try {
      localStorage.setItem(GH_PUBLISH_STORE_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  function readLiveGhPublishConfig() {
    const stored = loadGhPublishConfig();
    const repoEl = document.getElementById('adminGhRepoInput');
    const branchEl = document.getElementById('adminGhBranchInput');
    const pathEl = document.getElementById('adminGhPathInput');
    const tokenEl = document.getElementById('adminGhTokenInput');
    return {
      repo: ((repoEl && repoEl.value) || stored.repo || '').trim(),
      branch: ((branchEl && branchEl.value) || stored.branch || 'main').trim() || 'main',
      path: ((pathEl && pathEl.value) || stored.path || 'public/data.json').trim() || 'public/data.json',
      token: ((tokenEl && tokenEl.value) || stored.token || '').trim(),
    };
  }

  function isGistInput(repoStr) {
    const clean = String(repoStr || '').trim();
    return clean.includes('gist.github.com') || /^[a-f0-9]{32}$/i.test(clean) || clean.startsWith('gist:');
  }

  function isValidGhOrGistConfig(cfg) {
    if (!cfg || !cfg.repo || !cfg.token) return false;
    const cleanRepo = String(cfg.repo).trim();
    if (isGistInput(cleanRepo)) {
      const id = cleanRepo.replace(/^gist:/i, '').split('/').pop() || '';
      return Boolean(id);
    }
    const parts = cleanRepo.split('/').map((s) => s.trim()).filter(Boolean);
    return parts.length === 2;
  }

  let ghAutoPushInFlight = false;
  let ghAutoPushPending = false;
  let ghAutoPushPendingNotify = false;

  async function queueAutoPushDataJsonToGitHub(showFeedbackToast = false) {
    const api = window.__INONU_AUTH__;
    const loc = I18N[state.lang];
    if (!api || typeof api.publishDataJsonToGitHub !== 'function') return false;

    const cfg = readLiveGhPublishConfig();
    if (!isValidGhOrGistConfig(cfg)) {
      if (showFeedbackToast) {
        setAdminGhConfigOpen(true);
        showToast(loc.adminDataJsonAutoPushNoCfgToast);
      }
      return false;
    }

    saveGhPublishConfig(cfg);

    ghAutoPushPendingNotify = ghAutoPushPendingNotify || showFeedbackToast;
    if (ghAutoPushInFlight) {
      ghAutoPushPending = true;
      return true;
    }

    ghAutoPushInFlight = true;
    let notifyAny = false;
    try {
      do {
        ghAutoPushPending = false;
        notifyAny = notifyAny || ghAutoPushPendingNotify;
        const notifyThisRun = ghAutoPushPendingNotify;
        ghAutoPushPendingNotify = false;

        const latestCfg = readLiveGhPublishConfig();
        if (!isValidGhOrGistConfig(latestCfg)) break;

        const cleanRepo = latestCfg.repo.trim();
        const isGist = isGistInput(cleanRepo);
        const parts = cleanRepo.split('/').map((s) => s.trim()).filter(Boolean);

        await api.publishDataJsonToGitHub({
          owner: isGist ? '' : (parts[0] || ''),
          repo: cleanRepo,
          branch: latestCfg.branch,
          path: latestCfg.path,
          token: latestCfg.token,
        });
        if (notifyThisRun) {
          showToast(loc.adminDataJsonAutoPushedToast);
        }
      } while (ghAutoPushPending);
      return true;
    } catch (err) {
      console.warn('Auto-push data.json to GitHub failed:', err);
      if (notifyAny || ghAutoPushPendingNotify || showFeedbackToast) {
        showToast(loc.adminDataJsonAutoPushFailedToast);
      }
      return false;
    } finally {
      ghAutoPushInFlight = false;
      ghAutoPushPending = false;
      ghAutoPushPendingNotify = false;
    }
  }

  async function syncAdminDataJsonUI() {
    const loc = I18N[state.lang];
    const api = window.__INONU_AUTH__;
    const titleEl = document.getElementById('lblAdminDataJsonTitle');
    const badgeEl = document.getElementById('adminDataJsonModeBadge');
    const textEl = document.getElementById('adminDataJsonModeText');
    const syncBtn = document.getElementById('btnAdminSyncRemoteDataJson');
    const pushBtn = document.getElementById('btnAdminPushGitHubDataJson');
    const hintEl = document.getElementById('adminGhHelpHint');
    const quotaBanner = document.getElementById('adminFirebaseQuotaBanner');

    if (titleEl) titleEl.textContent = loc.adminDataJsonTitle;
    if (syncBtn) syncBtn.textContent = loc.adminDataJsonSyncBtn;
    if (pushBtn) pushBtn.textContent = loc.adminDataJsonGhPushBtn;
    if (hintEl) hintEl.textContent = loc.adminDataJsonGhHint;

    const isQuotaExceeded = api && typeof api.isFirebaseQuotaExceeded === 'function' ? api.isFirebaseQuotaExceeded() : false;
    if (quotaBanner) {
      quotaBanner.classList.toggle('hidden', !isQuotaExceeded);
    }

    const ghCfg = loadGhPublishConfig();
    const repoInp = document.getElementById('adminGhRepoInput');
    const branchInp = document.getElementById('adminGhBranchInput');
    const pathInp = document.getElementById('adminGhPathInput');
    const tokenInp = document.getElementById('adminGhTokenInput');
    if (repoInp && !repoInp.value && ghCfg.repo) repoInp.value = ghCfg.repo;
    if (branchInp && ghCfg.branch) branchInp.value = ghCfg.branch;
    if (pathInp && ghCfg.path) pathInp.value = ghCfg.path;
    if (tokenInp && !tokenInp.value && ghCfg.token) tokenInp.value = ghCfg.token;

    const isStatic = api && typeof api.isStaticDeployment === 'function' ? await api.isStaticDeployment().catch(() => true) : true;
    if (badgeEl) {
      if (isQuotaExceeded) {
        badgeEl.textContent = 'Yedek: data.json';
        badgeEl.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0';
      } else {
        badgeEl.textContent = isStatic ? 'Firebase Canlı (WebSocket)' : 'Sunucu + Firebase';
        badgeEl.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0';
      }
    }
    if (textEl) {
      if (isQuotaExceeded) {
        textEl.textContent = 'Firebase kotası dolduğu için sistem kesintisiz olarak GitHub Gist / data.json yedek hattına geçti.';
      } else {
        textEl.textContent = isStatic ? loc.adminDataJsonDescStatic : loc.adminDataJsonDescServer;
      }
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('inonu-firebase-quota-changed', () => {
      void syncAdminDataJsonUI();
    });
  }

  function getAdminSaveErrorMsg(err, fallbackMsg) {
    const raw = err instanceof Error ? err.message : String(err || '');
    if (raw === 'CLOUDFLARE_AUTH_FAILED') {
      return state.lang === 'en'
        ? 'Cloud write permission expired or missing. Log out and sign in again with your Admin password.'
        : 'Bulut yazma yetkisi aktif değil. Çıkış yapıp Admin şifrenizle yeniden giriş yapın (yönetici şifreyi yenilememişse güncellemeli).';
    }
    return fallbackMsg;
  }

  function ensureAdminSecretReady() {
    const api = window.__INONU_AUTH__;
    const session = getActiveAuthSession();
    if (!api || !session) {
      showToast('Yönetici oturumu aktif değil. Lütfen yönetici numarasıyla tekrar giriş yapın.');
      return '';
    }
    if (session.isAdmin) {
      if (session.adminSecret && typeof api.setAdminWriteSecret === 'function') {
        api.setAdminWriteSecret(session.adminSecret);
        return session.adminSecret;
      }
      return 'active';
    }
    if ((session.isProgramAdmin || session.isAssistant) && canAccessAdminTab(adminState.activeTab || 'hub')) {
      if (session.adminSecret && typeof api.setAdminWriteSecret === 'function') {
        api.setAdminWriteSecret(session.adminSecret);
        return session.adminSecret;
      }
      return 'active';
    }
    showToast('Bu işlem için yetkiniz bulunmuyor.');
    return '';
  }

  const ADMIN_TAB_ORDER = ['announcements', 'materials', 'cancellations', 'exams', 'students', 'site-settings', 'error-logs'];

  function syncAdminSegmentedControl(barId, indicatorId, attrName, activeValue, animate = true, extraClass = '') {
    const bar = document.getElementById(barId);
    const ind = document.getElementById(indicatorId);
    if (!bar) return;
    let activeBtn = null;
    bar.querySelectorAll(`[${attrName}]`).forEach((btn) => {
      const val = btn.getAttribute(attrName) || '';
      const isAct = val === String(activeValue ?? '');
      if (isAct) activeBtn = btn;
      btn.classList.toggle('font-semibold', isAct);
      btn.classList.toggle('font-medium', !isAct);
      btn.classList.toggle('text-slate-900', isAct);
      btn.classList.toggle('dark:text-white', isAct);
      btn.classList.toggle('text-slate-600', !isAct);
      btn.classList.toggle('dark:text-slate-300', !isAct);
    });
    if (ind) {
      updateSegmentedIndicator(bar, ind, activeBtn, animate, extraClass);
    }
  }

  function setAdminAnnTargetOpen(isOpen) {
    adminState.annTargetOpen = Boolean(isOpen);
    const panel = document.getElementById('adminAnnTargetCollapse');
    const btn = document.getElementById('btnAdminAnnToggleTarget');
    if (panel) {
      panel.classList.toggle('is-collapsed', !adminState.annTargetOpen);
      panel.setAttribute('aria-hidden', adminState.annTargetOpen ? 'false' : 'true');
    }
    if (btn) {
      btn.setAttribute('aria-expanded', adminState.annTargetOpen ? 'true' : 'false');
      const arrow = btn.querySelector('svg');
      if (arrow) arrow.style.transform = adminState.annTargetOpen ? 'rotate(180deg)' : '';
    }
    if (adminState.annTargetOpen) {
      requestAnimationFrame(() => {
        const isStuScope = adminState.annTargetScope === 'student';
        syncAdminSegmentedControl('adminAnnTargetScopeBar', 'adminAnnTargetScopeIndicator', 'data-ann-target-scope', isStuScope ? 'student' : 'group', false, '!rounded-xl');
        syncAdminSegmentedControl('adminAnnTargetProgChips', 'adminAnnTargetProgIndicator', 'data-ann-target-prog', adminState.annTargetProg || '', false);
      });
    }
  }

  function setAdminGhConfigOpen(isOpen) {
    adminState.ghConfigOpen = Boolean(isOpen);
    const panel = document.getElementById('adminGitHubPushConfigWrap');
    const btn = document.getElementById('btnAdminToggleGhConfig');
    if (panel) {
      panel.classList.toggle('is-collapsed', !adminState.ghConfigOpen);
      panel.setAttribute('aria-hidden', adminState.ghConfigOpen ? 'false' : 'true');
    }
    if (btn) {
      btn.setAttribute('aria-expanded', adminState.ghConfigOpen ? 'true' : 'false');
      const arrow = btn.querySelector('.admin-gh-chevron');
      if (arrow) arrow.style.transform = adminState.ghConfigOpen ? 'rotate(180deg)' : '';
    }
  }

  const adminTabScrollPositions: Record<string, number> = {};
  const adminStudentsSubScrollPositions: Record<string, number> = {};
  const visitedAdminTabs = new Set<string>();

  function switchAdminStudentsSubTab(subKey, animate = true) {
    const nextKey = subKey === 'add' ? 'add' : 'roster';
    const prevKey = adminState.studentsSubTab || 'roster';
    const scrollBody = document.getElementById('adminModalScrollBody');
    const modalEl = document.getElementById('adminModal');
    if (scrollBody && modalEl && !modalEl.classList.contains('hidden') && prevKey !== nextKey && adminState.activeTab === 'students') {
      adminStudentsSubScrollPositions[prevKey] = scrollBody.scrollTop;
    }
    adminState.studentsSubTab = nextKey;

    const pRoster = document.getElementById('adminSubPaneRoster');
    const pAdd = document.getElementById('adminSubPaneAdd');
    const dir = nextKey === prevKey ? 'none' : (nextKey === 'add' ? 'right' : 'left');

    if (pRoster) {
      pRoster.classList.toggle('hidden', nextKey !== 'roster');
      if (nextKey === 'roster' && animate && dir !== 'none') replayAdminPaneEnter(pRoster, dir);
    }
    if (pAdd) {
      pAdd.classList.toggle('hidden', nextKey !== 'add');
      if (nextKey === 'add') {
        syncAdminAddStudentChips(false);
        requestAnimationFrame(() => {
          syncAdminSegmentedControl('adminAddLangChips', 'adminAddLangIndicator', 'data-add-lang', adminState.addLang === 'en' ? 'en' : 'tr', false);
        });
        if (animate && dir !== 'none') replayAdminPaneEnter(pAdd, dir);
      }
    }
    if (scrollBody && prevKey !== nextKey && adminState.activeTab === 'students') {
      const targetTop = adminStudentsSubScrollPositions[nextKey] || 0;
      scrollBody.scrollTop = targetTop;
    }
    syncAdminSegmentedControl('adminStudentsSubBar', 'adminStudentsSubIndicator', 'data-admin-students-subtab', nextKey, animate, '!rounded-xl');
  }

  function syncAllAdminSegmentedIndicators(animate = false) {
    updateAdminTabIndicator(adminState.activeTab || 'announcements', animate);
    syncAdminSegmentedControl('adminAnnToneChips', 'adminAnnToneIndicator', 'data-ann-tone', adminState.annTone || 'info', animate);
    syncAdminSegmentedControl('adminAnnTargetProgChips', 'adminAnnTargetProgIndicator', 'data-ann-target-prog', adminState.annTargetProg || '', animate);
    syncAdminSegmentedControl('adminAnnListFilterChips', 'adminAnnListFilterIndicator', 'data-ann-list-filter', adminState.annListFilter || '', animate);
    syncAdminSegmentedControl('adminCancelProgChips', 'adminCancelProgIndicator', 'data-cancel-prog', adminState.cancelProg === 'en' ? 'en' : 'tr', animate);
    syncAdminSegmentedControl('adminCancelledListFilterChips', 'adminCancelledListFilterIndicator', 'data-cancel-list-filter', adminState.cancelListFilterProg || '', animate);
    syncAdminSegmentedControl('adminMatProgChips', 'adminMatProgIndicator', 'data-mat-prog', adminState.matProg === 'en' ? 'en' : 'tr', animate);
    syncAdminSegmentedControl('adminMatModeBar', 'adminMatModeIndicator', 'data-mat-mode', adminState.matMode === 'url' ? 'url' : 'file', animate);
    syncAdminSegmentedControl('adminMatListFilterChips', 'adminMatListFilterIndicator', 'data-mat-list-filter', adminState.matListFilterProg || '', animate);
    syncAdminSegmentedControl('adminExamProgChips', 'adminExamProgIndicator', 'data-exam-prog', adminState.examProg || '', animate);
    syncAdminSegmentedControl('adminAddLangChips', 'adminAddLangIndicator', 'data-add-lang', adminState.addLang === 'en' ? 'en' : 'tr', animate);
    syncAdminSegmentedControl('adminStudentsSubBar', 'adminStudentsSubIndicator', 'data-admin-students-subtab', adminState.studentsSubTab || 'roster', animate, '!rounded-xl');
  }

  function syncAdminModalLanguageUI() {
    const loc = I18N[state.lang];
    const isEn = state.lang === 'en';
    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    const setPh = (id, val) => { const el = document.getElementById(id); if (el) el.placeholder = val; };

    setTxt('adminModalBadge', loc.adminModalBadge);
    setTxt('adminModalTitle', loc.adminModalTitle);
    setTxt('adminUnlockBannerText', loc.adminUnlockBanner);
    setPh('adminUnlockPwdInput', loc.adminUnlockPlaceholder);
    setTxt('btnAdminUnlockSubmit', loc.adminUnlockBtn);

    document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
      const key = btn.getAttribute('data-admin-tab');
      const lbl = btn.querySelector('.admin-tab-label') || btn;
      if (key === 'announcements') lbl.textContent = loc.adminTabAnn;
      if (key === 'materials') lbl.textContent = isEn ? 'PDFs' : "PDF'ler";
      if (key === 'cancellations') lbl.textContent = isEn ? 'Cancel' : 'Ders İptali';
      if (key === 'add-student') lbl.textContent = loc.adminTabAdd;
      if (key === 'students') lbl.textContent = isEn ? 'Settings' : 'Ayarlar';
    });

    document.querySelectorAll('[data-admin-students-subtab]').forEach((btn) => {
      const key = btn.getAttribute('data-admin-students-subtab');
      if (key === 'roster') btn.textContent = isEn ? 'Student Settings' : 'Öğrenci Ayarları';
      if (key === 'add') btn.textContent = isEn ? 'Add Student' : 'Öğrenci Ekle';
    });

    setTxt('btnAdminAnnCancelEdit', loc.adminAnnCancelBtn);
    setPh('adminAnnTitleInput', loc.adminAnnTitlePlaceholder);
    setPh('adminAnnMsgInput', loc.adminAnnMsgPlaceholder);
    setTxt('lblAdminAnnTargetGroup', isEn ? 'Target Group' : 'Hedef Grup');
    setTxt('lblAdminAnnTargetProg', isEn ? 'Target Program' : 'Hedef Program');
    setTxt('adminAnnListHeading', loc.adminAnnListHeading);
    document.querySelectorAll('[data-ann-target-group=""], [data-ann-target-prog=""], [data-ann-list-filter=""]').forEach((b) => {
      b.textContent = loc.groupAllLabel;
    });
    document.querySelectorAll('[data-ann-tone]').forEach((b) => {
      const tKey = b.getAttribute('data-ann-tone');
      if (tKey === 'info') b.textContent = loc.adminAnnToneInfo;
      if (tKey === 'warn') b.textContent = loc.adminAnnBadgeWarn;
      if (tKey === 'urgent') b.textContent = loc.adminAnnBadgeUrgent;
    });

    setTxt('adminCancelFormHeading', isEn ? 'Cancel / Restore Lesson' : 'Ders İptal Et / Geri Al');
    setTxt('lblAdminCancelProg', isEn ? 'Program' : 'Program');
    setTxt('lblAdminCancelDate', isEn ? 'Lesson Date' : 'Ders Tarihi');
    setTxt('lblAdminCancelReason', isEn ? 'Reason (Optional)' : 'İptal Notu (Opsiyonel)');
    setPh('adminCancelReasonInput', isEn ? 'Note (optional) — e.g. Instructor excused...' : 'İptal notu (opsiyonel) — Örn: Hoca mazeretli...');
    setPh('adminCancelDateSearch', loc.adminMatSearchDatePlaceholder);
    setTxt('lblAdminCancelDaySlots', isEn ? 'Lessons on Selected Date' : 'Seçili Günün Dersleri');
    setTxt('adminCancelledListHeading', isEn ? 'Cancelled Lessons' : 'İptal Edilen Dersler');
    document.querySelectorAll('[data-cancel-list-filter=""], [data-mat-list-filter=""]').forEach((b) => {
      b.textContent = loc.groupAllLabel;
    });

    setTxt('lblAdminAddSid', loc.adminAddSidLabel);
    setTxt('lblAdminAddName', loc.adminAddNameLabel);
    setPh('adminAddName', loc.adminAddNamePlaceholder);
    setTxt('lblAdminAddGroup', loc.adminAddGroupLabel);
    document.querySelectorAll('[data-add-group]').forEach((b) => {
      const g = b.getAttribute('data-add-group') || '';
      b.textContent = isEn ? `Group ${g}` : `Grup ${g}`;
    });
    setTxt('lblAdminAddLab', loc.adminAddLabLabel);
    const addLabAllBtn = document.querySelector('[data-add-lab=""]');
    if (addLabAllBtn) addLabAllBtn.textContent = loc.groupAllLabel;
    setTxt('lblAdminAddLang', loc.adminAddLangLabel);
    setTxt('btnAdminSaveNewStudent', loc.adminAddSaveBtn);

    setTxt('btnAdminCancelStudentEdit', loc.adminEditCloseBtn);
    setTxt('lblAdminEditName', loc.adminAddNameLabel);
    const editMbuAll = document.querySelector('[data-edit-mbu=""]');
    if (editMbuAll) editMbuAll.textContent = loc.groupAllLabel;
    const editLabAll = document.querySelector('[data-edit-lab=""]');
    if (editLabAll) editLabAll.textContent = loc.groupAllLabel;
    setTxt('lblAdminEditMode', loc.adminEditModeLabel);
    const editDim = document.querySelector('[data-edit-mode="dim"]');
    if (editDim) editDim.textContent = loc.otherModeDim;
    const editHide = document.querySelector('[data-edit-mode="hide"]');
    if (editHide) editHide.textContent = loc.otherModeHide;
    setTxt('lblAdminEditLang', loc.adminEditLangLabel);
    setTxt('btnAdminSaveStudentEdit', loc.adminEditSaveBtn);

    setPh('adminStudentFilterInput', loc.adminStudentFilterPlaceholder);
    setPh('adminMatDateSearch', loc.adminMatSearchDatePlaceholder);
    const clearStudentBtnEl = document.getElementById('btnClearAdminStudentFilter');
    if (clearStudentBtnEl) {
      clearStudentBtnEl.setAttribute('aria-label', loc.clearSearch);
    }
    document.querySelectorAll('[data-filter-sgroup]').forEach((b) => {
      const g = b.getAttribute('data-filter-sgroup') || '';
      b.textContent = g ? (isEn ? `Group ${g}` : `Grup ${g}`) : loc.groupAllLabel;
    });
    setTxt('lblAdminPwdChangeTitle', loc.adminPwdChangeTitle);
    setPh('adminNewPwdInput', loc.adminPwdChangePlaceholder);
    setTxt('btnAdminSaveNewPwd', loc.adminPwdSaveBtn);

    syncAdminUnlockBarUI();
    syncAdminAnnFormUI(false);
    syncAdminExamDateDisplay();
    syncAdminSiteAccessUI();
    syncAdminPdfAccessUI();
    syncAdminHubLanguageUI();
    syncAdminHubSummary();
    void syncAdminDataJsonUI();

    const modalEl = document.getElementById('adminModal');
    if (modalEl && !modalEl.classList.contains('hidden')) {
      renderAdminAnnouncementsList(false);
      renderAdminCancelDaySlots('none');
      renderAdminCancelledList(false);
      renderAdminStudentsList();
      syncAdminStudentEditorUI();
      updateAdminHeaderForTab(adminState.activeTab || 'hub');
      requestAnimationFrame(() => syncAllAdminSegmentedIndicators(false));
    }
  }

  function syncAdminHubLanguageUI() {
    const isEn = state.lang === 'en';
    const setTxt = (id, text) => {
      const el = document.getElementById(id);
      if (el && typeof text === 'string') el.textContent = text;
    };
    setTxt('lblAdminBackBtn', 'Admin');
    setTxt('lblAdminQuickActions', isEn ? 'Quick Actions' : 'Hızlı İşlemler');
    setTxt('lblAdminQuickCancelTitle', isEn ? 'Cancel Today' : 'Bugün İptal');
    setTxt('lblAdminQuickCancelSub', isEn ? 'Quick cancel' : 'Hızlı iptal et');
    setTxt('lblAdminQuickAnnTitle', isEn ? 'Urgent Notice' : 'Acil Duyuru');
    setTxt('lblAdminQuickAnnSub', isEn ? 'Post now' : 'Hemen yayınla');
    setTxt('lblAdminQuickLockTitle', isEn ? 'Site Lock' : 'Site Kilidi');
    setTxt('lblAdminHubGroupContent', isEn ? 'Schedule & Content' : 'Dersler & İçerik');
    setTxt('lblAdminHubGroupSystem', isEn ? 'Students & System' : 'Öğrenciler & Sistem');
    setTxt('lblHubAnnouncements', isEn ? 'Announcements' : 'Duyurular');
    setTxt('subHubAnnouncements', isEn ? 'Publish, target & edit' : 'Yayınla, hedefle ve düzenle');
    setTxt('lblHubCancellations', isEn ? 'Cancellations' : 'Ders İptali');
    setTxt('subHubCancellations', isEn ? 'Cancel or restore lessons' : 'İptal et veya geri al');
    setTxt('lblHubMaterials', isEn ? 'Lesson PDFs' : "Ders PDF'leri");
    setTxt('subHubMaterials', isEn ? 'Upload PDF files or links' : 'PDF dosyası veya bağlantı ekle');
    setTxt('lblHubExams', isEn ? 'Exam Countdowns' : 'Sınav Geri Sayımı');
    setTxt('subHubExams', isEn ? 'Exam dates, times & urgent notes' : 'Sınav tarih, saat ve acil notları');
    setTxt('lblHubStudents', isEn ? 'Student Settings & Add' : 'Öğrenci Ayarları & Ekleme');
    setTxt('subHubStudents', isEn ? 'Manage students & add new student' : 'Öğrenci listesi, ayarları ve yeni öğrenci ekle');
    setTxt('lblHubSiteSettings', isEn ? 'Site Settings' : 'Site Ayarları');
    setTxt('lblHubErrorLogs', isEn ? 'Quota & Error Logs' : 'Kota & Hata Kayıtları');
    setTxt('subHubErrorLogs', isEn ? 'Live quota meter, PDF, announcement & site errors' : 'Canlı kota sayacı, PDF, duyuru ve tüm hatalar');
    setTxt('lblAdminErrorLogsTitle', isEn ? 'Live Error & Diagnostic Logs' : 'Anlık Hata & Tanılama Kayıtları');
    setTxt('lblAdminErrorLogsSub', isEn ? 'Stored locally — shows all errors even if quota is exceeded.' : 'Cihazda yerel saklanır — kota dolsa bile tüm hataları gösterir.');
    setTxt('btnAdminCopyErrorLogs', isEn ? 'Copy Report' : 'Raporu Kopyala');
    setTxt('btnAdminClearErrorLogs', isEn ? 'Clear' : 'Temizle');
    setTxt('subHubSiteSettings', isEn ? 'Maintenance mode, site lock, password & sync' : 'Bakım modu, site kilidi, şifre ve yayın');
    setTxt('lblAdminRecentActivity', isEn ? 'Recent Activity' : 'Son İşlemler');
    setTxt('btnAdminClearHistory', isEn ? 'Clear' : 'Temizle');
    setTxt('lblAdminAnnExpires', isEn ? 'Auto-Expire (Optional)' : 'Otomatik Bitiş (Opsiyonel)');
    setTxt('lblAdminAnnPreview', isEn ? 'Student Preview' : 'Öğrenci Önizlemesi');
    setTxt('lblAdminExamProg', isEn ? 'Target Program' : 'Hedef Program');
    setTxt('adminExamsListHeading', isEn ? 'Managed Exams' : 'Yönetilen Sınavlar');
  }

  function syncAdminHubSummary() {
    const isEn = state.lang === 'en';
    const nowMs = Date.now();
    const activeAnns = (adminState.announcements && adminState.announcements.length > 0
      ? adminState.announcements
      : (Array.isArray(activeAnnouncementsList) ? activeAnnouncementsList : [])
    ).filter((a) => a && a.active !== false && (!a.expiresAtMs || Number(a.expiresAtMs) > nowMs)).length;
    const cancelCount = (adminState.cancelledLessons && adminState.cancelledLessons.length > 0
      ? adminState.cancelledLessons.length
      : (Array.isArray(cancelledLessonsList) ? cancelledLessonsList.length : 0));
    const matCount = (adminState.materials && adminState.materials.length > 0
      ? adminState.materials.length
      : (lessonMaterialsMap ? Object.values(lessonMaterialsMap).flat().length : 0));
    const examCount = (adminState.exams && adminState.exams.length > 0
      ? adminState.exams.length
      : (Array.isArray(managedExamsList) ? managedExamsList.length : 0));
    const stuCount = (adminState.students && adminState.students.length > 0)
      ? adminState.students.length
      : (typeof STUDENT_ROSTER === 'object' && STUDENT_ROSTER ? Object.keys(STUDENT_ROSTER).length : 0);

    const setBadge = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    setBadge('countHubAnnouncements', isEn ? `${activeAnns} active` : `${activeAnns} aktif`);
    setBadge('countHubCancellations', isEn ? `${cancelCount}` : `${cancelCount} iptal`);
    setBadge('countHubMaterials', isEn ? `${matCount}` : `${matCount} PDF`);
    setBadge('countHubExams', `${examCount}`);
    setBadge('countHubStudents', `${stuCount}`);
    window.__INONU_ERRORS__?.syncHubBadge();

    const lockedOnly = Boolean(siteRequireStudentLogin);
    const lockIconWrap = document.getElementById('adminQuickLockIconWrap');
    const iconUnlock = document.getElementById('iconAdminQuickUnlock');
    const iconLock = document.getElementById('iconAdminQuickLock');
    const stateEl = document.getElementById('lblAdminQuickLockState');
    if (lockIconWrap) {
      lockIconWrap.className = lockedOnly
        ? 'w-8 h-8 rounded-xl vibrant-icon-badge vibrant-tone-amber shrink-0 transition-colors'
        : 'w-8 h-8 rounded-xl vibrant-icon-badge vibrant-tone-emerald shrink-0 transition-colors';
    }
    if (iconUnlock) iconUnlock.classList.toggle('hidden', lockedOnly);
    if (iconLock) iconLock.classList.toggle('hidden', !lockedOnly);
    if (stateEl) {
      stateEl.textContent = lockedOnly
        ? (isEn ? 'Login Only' : 'Giriş Kilitli')
        : (isEn ? 'Public' : 'Herkese Açık');
      stateEl.className = lockedOnly
        ? 'block text-[10.5px] font-semibold text-amber-600 dark:text-amber-300 truncate mt-0.5'
        : 'block text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 truncate mt-0.5';
    }
    renderAdminRecentActivity();
  }

  function updateAdminHeaderForTab(tabKey) {
    const isHub = !tabKey || tabKey === 'hub';
    const isEn = state.lang === 'en';
    const loc = I18N[state.lang];
    const session = getActiveAuthSession();
    const backBtn = document.getElementById('btnAdminBackToHub');
    const backLbl = document.getElementById('lblAdminBackBtn');
    const brandIcon = document.getElementById('adminHeaderBrandIcon');
    const badgeEl = document.getElementById('adminModalBadge');
    const titleEl = document.getElementById('adminModalTitle');

    const progTag = (session?.programAdminProgs || []).map((p) => p.toUpperCase()).join(' & ') || 'TR';
    const hubTitle = session?.isAdmin
      ? loc.adminModalTitle
      : (isEn ? `Admin Settings (${progTag})` : `Admin Ayarları (${progTag})`);

    if (backLbl) {
      backLbl.textContent = session?.isAdmin
        ? (isEn ? 'Manager' : 'Yönetici')
        : 'Admin';
    }
    if (badgeEl) {
      badgeEl.classList.toggle('hidden', !isHub);
      if (session?.isAdmin) {
        badgeEl.textContent = loc.adminModalBadge;
      } else if (session?.isProgramAdmin) {
        badgeEl.textContent = `•••••••${session.last4 || '••••'} • ${progTag} ADMİN`;
      }
    }

    if (backBtn) {
      const wasHidden = backBtn.classList.contains('hidden');
      backBtn.classList.toggle('hidden', isHub);
      backBtn.classList.toggle('inline-flex', !isHub);
      if (!isHub && wasHidden) {
        backBtn.classList.remove('admin-back-pop');
        void backBtn.offsetWidth;
        backBtn.classList.add('admin-back-pop');
      }
    }
    if (brandIcon) {
      brandIcon.classList.toggle('hidden', !isHub);
      brandIcon.classList.toggle('flex', isHub);
    }
    if (titleEl) {
      const titles = {
        hub: hubTitle,
        announcements: isEn ? 'Announcements' : 'Duyurular',
        cancellations: isEn ? 'Cancellations' : 'Ders İptali',
        materials: isEn ? 'Lesson PDFs' : "Ders PDF'leri",
        exams: isEn ? 'Exam Countdowns' : 'Sınav Geri Sayımı',
        students: isEn ? 'Student Settings & Add' : 'Öğrenci Ayarları & Ekleme',
        'site-settings': isEn ? 'Site Settings' : 'Site Ayarları',
        'error-logs': isEn ? 'Quota & Error Logs' : 'Kota & Hata Kayıtları',
        'extras-feedback': isEn ? 'Anonymous Feedback' : 'Temsilciye İlet',
        'extras-polls': isEn ? 'Live Polls' : 'Canlı Anketler',
        'extras-overrides': isEn ? 'Lesson Overrides' : 'Saat / Amfi Değişikliği',
        'extras-extra-lessons': isEn ? 'Extra Lessons' : 'Ek / Telafi Ders',
        'extras-banner': isEn ? 'Emergency Banner' : 'Acil / Bakım Bannerı',
        'extras-push': isEn ? 'Push Notifications' : 'Bildirim Gönder',
        'extras-program-admins': isEn ? 'TR & EN Admin Settings' : 'Admin Ayarları (TR & EN)',
        'extras-analytics': isEn ? 'Active & Past Sessions' : 'Aktif & Geçmiş Oturumlar',
        'extras-audit': isEn ? 'Audit Log & Export' : 'İşlem Geçmişi & Excel',
      };
      const nextTitle = titles[tabKey] || hubTitle;
      if (titleEl.textContent !== nextTitle) {
        titleEl.textContent = nextTitle;
        titleEl.classList.remove('admin-title-swap');
        void titleEl.offsetWidth;
        titleEl.classList.add('admin-title-swap');
      }
    }
  }

  function updateAdminTabIndicator(_tabKey, _animate = true) {
    // Legacy no-op: navigation now uses iOS Settings Hub + Back header.
  }

  function replayAdminPaneEnter(paneEl, direction = 'up') {
    if (!paneEl) return;
    paneEl.classList.remove('admin-pane-enter', 'admin-pane-enter-right', 'admin-pane-enter-left');
    void paneEl.offsetWidth;
    if (direction === 'right') {
      paneEl.classList.add('admin-pane-enter-right');
    } else if (direction === 'left') {
      paneEl.classList.add('admin-pane-enter-left');
    } else {
      paneEl.classList.add('admin-pane-enter');
    }
  }

  function switchAdminTab(tabKey, animate = true) {
    const requestedTab = tabKey || 'hub';
    const nextTab = canAccessAdminTab(requestedTab) ? requestedTab : 'hub';
    const prevTab = adminState.activeTab || 'hub';
    const scrollBody = document.getElementById('adminModalScrollBody');
    const modalEl = document.getElementById('adminModal');
    if (scrollBody && modalEl && !modalEl.classList.contains('hidden') && prevTab !== nextTab) {
      adminTabScrollPositions[prevTab] = scrollBody.scrollTop;
      if (prevTab === 'students') {
        adminStudentsSubScrollPositions[adminState.studentsSubTab || 'roster'] = scrollBody.scrollTop;
      }
    }
    if (prevTab !== nextTab) {
      exitCoreBulkMode(false);
      hideAdminBulkBar();
    }
    const targetAdminScrollTop = nextTab === 'students'
      ? (adminStudentsSubScrollPositions[adminState.studentsSubTab || 'roster'] ?? adminTabScrollPositions[nextTab] ?? 0)
      : (adminTabScrollPositions[nextTab] || 0);
    const skipAdminStagger = visitedAdminTabs.has(nextTab) || targetAdminScrollTop > 0;
    let dir = 'up';
    if (animate && prevTab !== nextTab) {
      if (nextTab === 'hub') dir = 'left';
      else if (prevTab === 'hub') dir = 'right';
      else {
        const prevIdx = ADMIN_TAB_ORDER.indexOf(prevTab);
        const nextIdx = ADMIN_TAB_ORDER.indexOf(nextTab);
        dir = (prevIdx >= 0 && nextIdx >= 0) ? (nextIdx > prevIdx ? 'right' : 'left') : 'right';
      }
    }
    adminState.activeTab = nextTab;
    updateAdminHeaderForTab(nextTab);
    window.__INONU_BACK_NAV__?.sync('tab');

    const pHub = document.getElementById('adminPaneHub');
    const pAnn = document.getElementById('adminPaneAnnouncements');
    const pMat = document.getElementById('adminPaneMaterials');
    const pCan = document.getElementById('adminPaneCancellations');
    const pExm = document.getElementById('adminPaneExams');
    const pStu = document.getElementById('adminPaneStudents');
    const pSet = document.getElementById('adminPaneSiteSettings');
    const pErr = document.getElementById('adminPaneErrorLogs');

    const allPanes = [pHub, pAnn, pMat, pCan, pExm, pStu, pSet, pErr];
    allPanes.forEach((p) => {
      if (!p) return;
      p.style.transition = '';
      p.style.transform = '';
      p.style.opacity = '';
    });

    if (pHub) {
      pHub.classList.toggle('hidden', nextTab !== 'hub');
      if (nextTab === 'hub') {
        syncAdminHubSummary();
        replayAdminPaneEnter(pHub, dir);
        pHub.querySelectorAll('.admin-quick-tile, .admin-hub-row').forEach((el, idx) => {
          const hEl = el as HTMLElement;
          if (skipAdminStagger) {
            hEl.classList.remove('admin-stagger-item');
            hEl.style.removeProperty('--admin-delay');
          } else {
            hEl.style.setProperty('--admin-delay', `${Math.min(idx * 24, 240)}ms`);
            hEl.classList.remove('admin-stagger-item');
            void hEl.offsetWidth;
            hEl.classList.add('admin-stagger-item');
          }
        });
      }
    }
    const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
    const applyLockedProgBar = (barId, attrName) => {
      const bar = document.getElementById(barId);
      if (!bar) return;
      bar.querySelectorAll(`[${attrName}]`).forEach((btn) => {
        const val = btn.getAttribute(attrName) || '';
        const shouldDisable = Boolean(lockedProg && val !== lockedProg);
        (btn as HTMLButtonElement).disabled = shouldDisable;
        btn.classList.toggle('opacity-40', shouldDisable);
        btn.classList.toggle('pointer-events-none', shouldDisable);
      });
    };

    if (pAnn) {
      pAnn.classList.toggle('hidden', nextTab !== 'announcements');
      if (nextTab === 'announcements') {
        if (lockedProg) {
          adminState.annTargetProg = lockedProg;
          adminState.annListFilter = lockedProg;
        }
        applyLockedProgBar('adminAnnTargetProgChips', 'data-ann-target-prog');
        applyLockedProgBar('adminAnnListFilterChips', 'data-ann-list-filter');
        syncAdminAnnFormUI(false);
        syncAdminAnnExpiresDisplay();
        syncAdminAnnPublishAtDisplay();
        renderAdminAnnLivePreview();
        renderAdminAnnouncementsList(false);
        replayAdminPaneEnter(pAnn, dir);
      }
    }
    window.dispatchEvent(new CustomEvent('inonu-admin-tab-changed', { detail: { tabKey: nextTab, dir } }));
    if (pMat) {
      pMat.classList.toggle('hidden', nextTab !== 'materials');
      if (nextTab === 'materials') {
        if (lockedProg) {
          adminState.matProg = lockedProg;
          adminState.matListFilterProg = lockedProg;
        }
        applyLockedProgBar('adminMatProgChips', 'data-mat-prog');
        applyLockedProgBar('adminMatListFilterChips', 'data-mat-list-filter');
        if (adminState.materials.length === 0 && lessonMaterialsMap && Object.keys(lessonMaterialsMap).length > 0) {
          adminState.materials = Object.values(lessonMaterialsMap).flat();
        }
        syncAdminMaterialFormDefaults();
        renderAdminMaterialsList(false);
        replayAdminPaneEnter(pMat, dir);
        if (adminCloudDirty.materials) {
          void refreshAdminCloudData('materials');
        }
      }
    }
    if (pCan) {
      pCan.classList.toggle('hidden', nextTab !== 'cancellations');
      if (nextTab === 'cancellations') {
        if (lockedProg) {
          adminState.cancelProg = lockedProg;
          adminState.cancelListFilterProg = lockedProg;
        }
        applyLockedProgBar('adminCancelProgChips', 'data-cancel-prog');
        applyLockedProgBar('adminCancelledListFilterChips', 'data-cancel-list-filter');
        if (adminState.cancelledLessons.length === 0 && Array.isArray(cancelledLessonsList) && cancelledLessonsList.length > 0) {
          adminState.cancelledLessons = [...cancelledLessonsList];
        }
        syncAdminCancelFormDefaults(false);
        renderAdminCancelDaySlots('none');
        renderAdminCancelledList(false);
        renderAdminCancelLivePreview();
        replayAdminPaneEnter(pCan, dir);
        if (adminCloudDirty.cancellations) {
          void refreshAdminCloudData('cancellations');
        }
      }
    }
    if (pExm) {
      pExm.classList.toggle('hidden', nextTab !== 'exams');
      if (nextTab === 'exams') {
        if (lockedProg) {
          adminState.examProg = lockedProg;
        }
        applyLockedProgBar('adminExamProgChips', 'data-exam-prog');
        syncAdminExamFormUI(false);
        renderAdminExamsList();
        replayAdminPaneEnter(pExm, dir);
      }
    }
    if (pStu) {
      pStu.classList.toggle('hidden', nextTab !== 'students');
      if (nextTab === 'students') {
        switchAdminStudentsSubTab(adminState.studentsSubTab || 'roster', false);
        replayAdminPaneEnter(pStu, dir);
        if (adminCloudDirty.students) {
          void refreshAdminCloudData('students');
        } else {
          renderAdminStudentsList();
        }
      }
    }
    if (pSet) {
      const showSiteSettings = nextTab === 'site-settings';
      pSet.classList.toggle('hidden', !showSiteSettings);
      syncAdminPwdFormFieldState(showSiteSettings);
      if (showSiteSettings) {
        replayAdminPaneEnter(pSet, dir);
        pSet.querySelectorAll('.site-settings-section, .admin-glass-section').forEach((el, idx) => {
          const hEl = el as HTMLElement;
          if (skipAdminStagger) {
            hEl.classList.remove('admin-stagger-item');
            hEl.style.removeProperty('--admin-delay');
          } else {
            hEl.style.setProperty('--admin-delay', `${Math.min(idx * 42, 260)}ms`);
            hEl.classList.remove('admin-stagger-item');
            void hEl.offsetWidth;
            hEl.classList.add('admin-stagger-item');
          }
        });
      }
    }
    if (pErr) {
      pErr.classList.toggle('hidden', nextTab !== 'error-logs');
      if (nextTab === 'error-logs') {
        window.__INONU_ERRORS__?.renderAdminPane();
        replayAdminPaneEnter(pErr, dir);
        pErr.querySelectorAll('.site-settings-section, .admin-glass-section').forEach((el, idx) => {
          const hEl = el as HTMLElement;
          if (skipAdminStagger) {
            hEl.classList.remove('admin-stagger-item');
            hEl.style.removeProperty('--admin-delay');
          } else {
            hEl.style.setProperty('--admin-delay', `${Math.min(idx * 42, 260)}ms`);
            hEl.classList.remove('admin-stagger-item');
            void hEl.offsetWidth;
            hEl.classList.add('admin-stagger-item');
          }
        });
      }
    }
    if (nextTab === 'announcements' && adminCloudDirty.announcements) {
      void refreshAdminCloudData('announcements');
    }
    visitedAdminTabs.add(nextTab);
    if (scrollBody) {
      scrollBody.scrollTop = targetAdminScrollTop;
    }
    requestAnimationFrame(() => {
      if (scrollBody && adminState.activeTab === nextTab && Math.abs(scrollBody.scrollTop - targetAdminScrollTop) > 2) {
        scrollBody.scrollTop = targetAdminScrollTop;
      }
      syncAllAdminSegmentedIndicators(false);
    });
    setTimeout(() => {
      const mEl = document.getElementById('adminModal');
      if (mEl && !mEl.classList.contains('hidden')) {
        syncAllAdminSegmentedIndicators(false);
      }
    }, 340);
  }

  // Feature 5: Student Live Previews (Announcements + Cancellations)
  function formatDateTimeLocalInput(ms) {
    if (!ms || ms <= 0) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function formatShortDateTime(ms) {
    if (!ms || ms <= 0) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function syncAdminAnnExpiresDisplay() {
    const expInp = document.getElementById('adminAnnExpiresInput');
    const disp = document.getElementById('adminAnnExpiresDisplay');
    if (!disp) return;
    const isEn = state.lang === 'en';
    const raw = (expInp?.value || '').trim();
    if (!raw) {
      disp.textContent = isEn ? 'Pick date & time (Never expires)' : 'Tarih ve saat seç (Süresiz)';
      disp.className = 'truncate tabular-nums text-slate-500 dark:text-slate-400';
      return;
    }
    const ms = new Date(raw).getTime();
    if (!Number.isNaN(ms) && ms > 0) {
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      const months = isEn
        ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
        : ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
      disp.textContent = `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      disp.className = 'truncate tabular-nums text-slate-900 dark:text-white font-bold';
    }
  }
  function syncAdminAnnPublishAtDisplay() {
    const pubInp = document.getElementById('adminAnnPublishAtInput');
    const disp = document.getElementById('adminAnnPublishAtDisplay');
    if (!disp) return;
    const isEn = state.lang === 'en';
    const raw = (pubInp?.value || '').trim();
    if (!raw) {
      disp.textContent = isEn ? 'Publish immediately' : 'Hemen yayınla';
      disp.className = 'truncate tabular-nums text-slate-500 dark:text-slate-400';
      return;
    }
    const ms = new Date(raw).getTime();
    if (!Number.isNaN(ms) && ms > 0) {
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      const months = isEn
        ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
        : ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
      disp.textContent = `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      disp.className = 'truncate tabular-nums text-blue-600 dark:text-blue-400 font-bold';
    }
  }
  function syncAdminExamDateDisplay() {
    const dateInp = document.getElementById('adminExamDateInput');
    const disp = document.getElementById('adminExamDateDisplay');
    if (!disp) return;
    const isEn = state.lang === 'en';
    const raw = (dateInp?.value || '').trim();
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      disp.textContent = isEn ? 'Pick exam date...' : 'Sınav tarihi seç...';
      disp.className = 'truncate tabular-nums text-slate-500 dark:text-slate-400';
      return;
    }
    const [y, m, d] = raw.split('-').map(Number);
    const months = isEn
      ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      : ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
    disp.textContent = `${d} ${months[Math.max(0, m - 1)]} ${y}`;
    disp.className = 'truncate tabular-nums text-slate-900 dark:text-white font-bold';
  }

  // Themed In-Site Liquid Glass Date & Time Picker Modal Controller (with 3D Scroll Wheel)
  const DT_WHEEL_ITEM_H = 32;
  let adminDtWheelsBuilt = false;
  let adminDtProgrammaticSync = false;
  let adminDtLensTimer = 0;

  const adminDtPickerState = {
    mode: 'date',
    viewYear: new Date().getFullYear(),
    viewMonth: new Date().getMonth(),
    selectedDate: '',
    hour: 23,
    minute: 59,
    onApply: null
  };

  function pulseAdminDtWheelLens() {
    const lens = document.getElementById('adminDtWheelLens');
    const colon = document.getElementById('adminDtWheelColon');
    if (lens) {
      lens.classList.remove('is-wheel-pulse');
      void lens.offsetWidth;
      lens.classList.add('is-wheel-pulse');
    }
    if (colon) {
      colon.classList.add('is-tick');
      if (adminDtLensTimer) window.clearTimeout(adminDtLensTimer);
      adminDtLensTimer = window.setTimeout(() => {
        colon.classList.remove('is-tick');
      }, 170);
    }
  }

  function applyWheel3dTransforms(colEl, activeVal) {
    if (!colEl) return;
    const scrollPos = colEl.scrollTop;
    const items = colEl.querySelectorAll('.ios-time-wheel-item');
    items.forEach((item, idx) => {
      const dist = (idx * DT_WHEEL_ITEM_H - scrollPos) / DT_WHEEL_ITEM_H;
      const absD = Math.abs(dist);
      const clamped = Math.min(absD, 2.2);
      const scale = Math.max(0.76, 1.12 - clamped * 0.19);
      const rotX = Math.max(-52, Math.min(52, -dist * 24));
      const opacity = absD < 0.45 ? 1 : Math.max(0.16, 0.72 - clamped * 0.28);
      item.style.transform = `perspective(360px) rotateX(${rotX.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
      item.style.opacity = opacity.toFixed(3);
      item.classList.toggle('is-selected', idx === activeVal);
      item.setAttribute('aria-selected', idx === activeVal ? 'true' : 'false');
    });
  }

  function attachWheelColumnBehavior(colEl, count, getVal, setVal) {
    if (!colEl) return;
    colEl.innerHTML = '';

    const topSpacer = document.createElement('div');
    topSpacer.className = 'ios-time-wheel-spacer';
    colEl.appendChild(topSpacer);

    for (let i = 0; i < count; i += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ios-time-wheel-item';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-wheel-val', String(i));
      btn.textContent = String(i).padStart(2, '0');
      btn.addEventListener('click', () => {
        if (colEl.dataset.wasDragged === '1') {
          colEl.dataset.wasDragged = '0';
          return;
        }
        colEl.scrollTo({ top: i * DT_WHEEL_ITEM_H, behavior: 'smooth' });
      });
      colEl.appendChild(btn);
    }

    const botSpacer = document.createElement('div');
    botSpacer.className = 'ios-time-wheel-spacer';
    colEl.appendChild(botSpacer);

    let rafId = 0;
    const onScrollFrame = () => {
      rafId = 0;
      const rawIdx = Math.round(colEl.scrollTop / DT_WHEEL_ITEM_H);
      const clamped = Math.max(0, Math.min(count - 1, rawIdx));
      const prev = getVal();
      if (clamped !== prev) {
        setVal(clamped);
        if (!adminDtProgrammaticSync) {
          triggerHaptic('selection');
          pulseAdminDtWheelLens();
        }
      }
      applyWheel3dTransforms(colEl, clamped);
    };

    colEl.addEventListener('scroll', () => {
      if (!rafId) rafId = requestAnimationFrame(onScrollFrame);
    }, { passive: true });

    // Desktop mouse-drag support for smooth drum dragging
    let mouseDown = false;
    let startY = 0;
    let startScrollTop = 0;
    let movedPx = 0;

    colEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      mouseDown = true;
      movedPx = 0;
      startY = e.clientY;
      startScrollTop = colEl.scrollTop;
      colEl.classList.add('is-dragging');
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!mouseDown) return;
      const dy = e.clientY - startY;
      movedPx = Math.max(movedPx, Math.abs(dy));
      colEl.scrollTop = startScrollTop - dy;
    });

    window.addEventListener('mouseup', () => {
      if (!mouseDown) return;
      mouseDown = false;
      colEl.classList.remove('is-dragging');
      if (movedPx > 4) {
        colEl.dataset.wasDragged = '1';
        window.setTimeout(() => { colEl.dataset.wasDragged = '0'; }, 80);
      }
      const snapIdx = Math.max(0, Math.min(count - 1, Math.round(colEl.scrollTop / DT_WHEEL_ITEM_H)));
      colEl.scrollTo({ top: snapIdx * DT_WHEEL_ITEM_H, behavior: 'smooth' });
    });
  }

  function ensureAdminDtWheelsBuilt() {
    if (adminDtWheelsBuilt) return;
    const hourWheel = document.getElementById('adminDtHourWheel');
    const minWheel = document.getElementById('adminDtMinWheel');
    if (!hourWheel || !minWheel) return;
    adminDtWheelsBuilt = true;
    attachWheelColumnBehavior(
      hourWheel,
      24,
      () => adminDtPickerState.hour,
      (v) => { adminDtPickerState.hour = v; }
    );
    attachWheelColumnBehavior(
      minWheel,
      60,
      () => adminDtPickerState.minute,
      (v) => { adminDtPickerState.minute = v; }
    );
  }

  function syncAdminDtWheels(smooth = false) {
    ensureAdminDtWheelsBuilt();
    const hourWheel = document.getElementById('adminDtHourWheel');
    const minWheel = document.getElementById('adminDtMinWheel');
    if (!hourWheel || !minWheel) return;
    const targetH = Math.max(0, Math.min(23, Number(adminDtPickerState.hour) || 0));
    const targetM = Math.max(0, Math.min(59, Number(adminDtPickerState.minute) || 0));
    adminDtProgrammaticSync = true;
    if (smooth) {
      hourWheel.scrollTo({ top: targetH * DT_WHEEL_ITEM_H, behavior: 'smooth' });
      minWheel.scrollTo({ top: targetM * DT_WHEEL_ITEM_H, behavior: 'smooth' });
      window.setTimeout(() => {
        adminDtProgrammaticSync = false;
        applyWheel3dTransforms(hourWheel, adminDtPickerState.hour);
        applyWheel3dTransforms(minWheel, adminDtPickerState.minute);
      }, 320);
    } else {
      hourWheel.scrollTop = targetH * DT_WHEEL_ITEM_H;
      minWheel.scrollTop = targetM * DT_WHEEL_ITEM_H;
      applyWheel3dTransforms(hourWheel, targetH);
      applyWheel3dTransforms(minWheel, targetM);
      requestAnimationFrame(() => {
        adminDtProgrammaticSync = false;
      });
    }
  }

  function renderAdminDateTimeModal() {
    const isEn = state.lang === 'en';
    const monthLabel = document.getElementById('adminDtMonthLabel');
    const weekdaysEl = document.getElementById('adminDtWeekdays');
    const gridEl = document.getElementById('adminDtDaysGrid');
    const timeSec = document.getElementById('adminDtTimeSection');
    const btnToday = document.getElementById('btnAdminDtToday');
    const btnClear = document.getElementById('btnAdminDtClear');
    const btnConfirm = document.getElementById('btnAdminDtConfirm');
    const lblHourCol = document.getElementById('lblAdminDtHourCol');
    const lblMinCol = document.getElementById('lblAdminDtMinCol');

    const monthNames = isEn
      ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
      : ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
    const wkDays = isEn
      ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
      : ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

    if (monthLabel) monthLabel.textContent = `${monthNames[adminDtPickerState.viewMonth]} ${adminDtPickerState.viewYear}`;
    if (weekdaysEl) weekdaysEl.innerHTML = wkDays.map((w) => `<div>${w}</div>`).join('');
    if (timeSec) timeSec.classList.toggle('hidden', adminDtPickerState.mode !== 'datetime');
    if (btnConfirm) {
      btnConfirm.classList.toggle('hidden', adminDtPickerState.mode !== 'datetime');
      btnConfirm.textContent = isEn ? 'Apply' : 'Uygula';
    }
    if (btnToday) btnToday.textContent = isEn ? 'Today' : 'Bugün';
    if (btnClear) btnClear.textContent = isEn ? 'Clear' : 'Temizle';
    if (lblHourCol) lblHourCol.textContent = isEn ? 'Hour' : 'Saat';
    if (lblMinCol) lblMinCol.textContent = isEn ? 'Min' : 'Dakika';
    if (adminDtPickerState.mode === 'datetime') {
      ensureAdminDtWheelsBuilt();
    }

    if (!gridEl) return;
    gridEl.innerHTML = '';
    const firstDay = new Date(adminDtPickerState.viewYear, adminDtPickerState.viewMonth, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(adminDtPickerState.viewYear, adminDtPickerState.viewMonth + 1, 0).getDate();
    const todayIso = getTodayIso();
    const pad = (n) => String(n).padStart(2, '0');

    for (let i = 0; i < startOffset; i += 1) {
      const empty = document.createElement('div');
      empty.className = 'h-[38px]';
      gridEl.appendChild(empty);
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = `${adminDtPickerState.viewYear}-${pad(adminDtPickerState.viewMonth + 1)}-${pad(d)}`;
      const isSelected = adminDtPickerState.selectedDate === iso;
      const isToday = iso === todayIso;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `food-cal-day ${
        isSelected
          ? 'admin-dt-day-selected font-bold'
          : isToday
            ? 'admin-dt-day-today bg-blue-500/15'
            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-500/12'
      }`;
      btn.textContent = String(d);
      btn.addEventListener('click', () => {
        adminDtPickerState.selectedDate = iso;
        if (adminDtPickerState.mode === 'date') {
          if (typeof adminDtPickerState.onApply === 'function') {
            adminDtPickerState.onApply(iso);
          }
          closeAdminDateTimeModal();
        } else {
          renderAdminDateTimeModal();
        }
      });
      gridEl.appendChild(btn);
    }
  }

  function openAdminDateTimeModal(opts) {
    const isEn = state.lang === 'en';
    const mode = opts?.mode === 'datetime' ? 'datetime' : 'date';
    adminDtPickerState.mode = mode;
    adminDtPickerState.onApply = typeof opts?.onApply === 'function' ? opts.onApply : null;

    const titleEl = document.getElementById('adminDateTimeModalTitle');
    if (titleEl) {
      titleEl.textContent = opts?.title || (mode === 'datetime'
        ? (isEn ? 'Select Expiry Date & Time' : 'Bitiş Tarihi ve Saati')
        : (isEn ? 'Select Date' : 'Tarih Seç'));
    }

    const now = new Date();
    let parsedDate = '';
    let hr = 23;
    let mn = 59;
    const initVal = String(opts?.initialValue || '').trim();
    if (mode === 'datetime' && initVal) {
      const dt = new Date(initVal);
      if (!Number.isNaN(dt.getTime())) {
        const pad = (n) => String(n).padStart(2, '0');
        parsedDate = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
        hr = dt.getHours();
        mn = dt.getMinutes();
      }
    } else if (mode === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(initVal)) {
      parsedDate = initVal;
    }

    if (parsedDate) {
      const [y, m] = parsedDate.split('-').map(Number);
      adminDtPickerState.viewYear = y;
      adminDtPickerState.viewMonth = Math.max(0, m - 1);
      adminDtPickerState.selectedDate = parsedDate;
    } else {
      adminDtPickerState.viewYear = now.getFullYear();
      adminDtPickerState.viewMonth = now.getMonth();
      adminDtPickerState.selectedDate = getTodayIso();
    }
    adminDtPickerState.hour = hr;
    adminDtPickerState.minute = mn;

    renderAdminDateTimeModal();
    openAnimatedModal(
      document.getElementById('adminDateTimeModal'),
      document.getElementById('adminDateTimeModalCard')
    );
    if (mode === 'datetime') {
      requestAnimationFrame(() => {
        syncAdminDtWheels(false);
        requestAnimationFrame(() => syncAdminDtWheels(false));
      });
    }
  }

  function closeAdminDateTimeModal() {
    closeAnimatedModal(
      document.getElementById('adminDateTimeModal'),
      document.getElementById('adminDateTimeModalCard')
    );
  }
  function renderAdminAnnLivePreview() {
    const wrap = document.getElementById('adminAnnLivePreviewWrap');
    const card = document.getElementById('adminAnnLivePreview');
    if (!wrap || !card) return;
    const titleVal = (document.getElementById('adminAnnTitleInput')?.value || '').trim();
    const msgVal = (document.getElementById('adminAnnMsgInput')?.value || '').trim();
    if (!titleVal && !msgVal) {
      wrap.classList.add('hidden');
      return;
    }
    const loc = I18N[state.lang];
    const tone = adminState.annTone === 'urgent' ? 'urgent' : adminState.annTone === 'warn' ? 'warn' : 'info';
    const badgeCls =
      tone === 'urgent'
        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
        : tone === 'warn'
          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
          : 'bg-blue-500/15 text-blue-600 dark:text-blue-400';
    const badgeLabel =
      tone === 'urgent' ? loc.adminAnnBadgeUrgent : tone === 'warn' ? loc.adminAnnBadgeWarn : loc.adminAnnBadgeInfo;
    const expStr = document.getElementById('adminAnnExpiresInput')?.value || '';
    const expMs = expStr ? new Date(expStr).getTime() : 0;
    const expNote = expMs > 0 && !Number.isNaN(expMs)
      ? `<span class="text-[10px] font-semibold text-slate-400 dark:text-slate-500 tabular-nums ml-auto shrink-0">⏱ ${escapeHtml(formatShortDateTime(expMs))}</span>`
      : '';
    wrap.classList.remove('hidden');
    card.innerHTML = `
      <div class="flex items-center gap-2 min-w-0">
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${badgeCls}">${escapeHtml(badgeLabel)}</span>
        <h5 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(titleVal || (state.lang === 'en' ? 'Untitled announcement' : 'Başlıksız duyuru'))}</h5>
        ${expNote}
      </div>
      ${msgVal ? `<p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">${escapeHtml(msgVal)}</p>` : ''}
    `;
  }
  function renderAdminCancelLivePreview() {
    const wrap = document.getElementById('adminCancelLivePreview');
    const txt = document.getElementById('adminCancelLivePreviewText');
    const inp = document.getElementById('adminCancelReasonInput');
    if (!wrap || !txt || !inp) return;
    const val = inp.value.trim();
    if (!val) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    txt.textContent = val;
  }

  // Feature 2: Admin Exam Countdown Manager UI
  function syncAdminExamFormUI(animateSeg = true) {
    const isEn = state.lang === 'en';
    const titleEl = document.getElementById('adminExamFormTitle');
    const cancelBtn = document.getElementById('btnAdminExamCancelEdit');
    const submitBtn = document.getElementById('btnAdminExamSubmit');
    if (titleEl) {
      titleEl.textContent = adminState.editingExamId
        ? (isEn ? 'Edit Exam Countdown' : 'Sınavı Düzenle')
        : (isEn ? 'Add Exam / Committee Countdown' : 'Sınav / Kurul Geri Sayımı Ekle');
    }
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !adminState.editingExamId);
    if (submitBtn) {
      submitBtn.textContent = adminState.editingExamId
        ? (isEn ? 'Update Exam' : 'Sınavı Güncelle')
        : (isEn ? 'Save Exam' : 'Sınavı Kaydet');
    }
    syncAdminExamDateDisplay();
    syncAdminSegmentedControl('adminExamProgChips', 'adminExamProgIndicator', 'data-exam-prog', adminState.examProg || '', animateSeg);
  }
  function renderAdminExamsList() {
    const listEl = document.getElementById('adminExamsList');
    if (!listEl) return;
    const savedScrolls = captureAncestorScrollTops(listEl);
    const isEn = state.lang === 'en';
    const items = Array.isArray(adminState.exams) && adminState.exams.length > 0
      ? adminState.exams
      : (managedExamsList || []);
    listEl.innerHTML = '';
    if (items.length === 0) {
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400 admin-card-reveal">${isEn ? 'No managed exam countdowns yet.' : 'Henüz özel sınav geri sayımı eklenmedi.'}</div>`;
      restoreAncestorScrollTops(savedScrolls);
      return;
    }
    items.forEach((ex, idx) => {
      const row = document.createElement('div');
      row.className = 'ios-pill-control rounded-2xl p-3.5 flex items-start justify-between gap-2.5 flex-wrap admin-stagger-item';
      row.dataset.bulkId = String(ex.id || '');
      row.style.setProperty('--admin-delay', `${Math.min(idx, 10) * 28}ms`);
      const progLbl = ex.targetProg ? ex.targetProg.toUpperCase() : 'TR+EN';
      row.innerHTML = `
        <div class="min-w-0 flex-1 space-y-0.5">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400">${progLbl}</span>
            <span class="text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums">${escapeHtml(ex.date)}${ex.time ? ` · ${escapeHtml(ex.time)}` : ''}</span>
          </div>
          <h5 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(ex.title)}</h5>
          ${ex.note ? `<p class="text-[11px] font-medium text-amber-700 dark:text-amber-300 leading-snug">${escapeHtml(ex.note)}</p>` : ''}
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" class="btn-edit-exam ios-press min-h-[32px] px-3 py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 text-blue-600 dark:text-blue-400 text-xs font-semibold transition">${isEn ? 'Edit' : 'Düzenle'}</button>
          <button type="button" class="btn-del-exam ios-press min-h-[32px] px-3 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-xs font-semibold transition">${adminState.deleteConfirmExamId === ex.id ? (isEn ? 'Sure?' : 'Emin misin?') : (isEn ? 'Delete' : 'Sil')}</button>
        </div>
      `;
      row.querySelector('.btn-edit-exam').addEventListener('click', () => {
        adminState.editingExamId = ex.id;
        adminState.examProg = ex.targetProg || '';
        const t = document.getElementById('adminExamTitleInput');
        const d = document.getElementById('adminExamDateInput');
        const tm = document.getElementById('adminExamTimeInput');
        const n = document.getElementById('adminExamNoteInput');
        if (t) t.value = ex.title || '';
        if (d) d.value = ex.date || '';
        if (tm) tm.value = ex.time || '';
        if (n) n.value = ex.note || '';
        syncAdminExamFormUI();
      });
      row.querySelector('.btn-del-exam').addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        if (adminState.deleteConfirmExamId !== ex.id) {
          adminState.deleteConfirmExamId = ex.id;
          renderAdminExamsList();
          return;
        }
        adminState.deleteConfirmExamId = '';
        row.classList.add('admin-row-exit');
        try {
          await api.deleteExamCountdown(ex.id, secret === 'active' ? undefined : secret);
          applyLoadedExamCountdownsList(managedExamsList.filter((x) => x.id !== ex.id));
          pushAdminHistory({
            label: isEn ? 'Exam deleted' : 'Sınav silindi',
            sub: `${ex.title} (${ex.date})`,
            undoType: 'exam_delete',
            undoData: { ...ex }
          });
          showToast(isEn ? 'Exam removed.' : 'Sınav silindi.');
        } catch (err) {
          row.classList.remove('admin-row-exit');
          console.warn('Delete exam error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        }
      });
      listEl.appendChild(row);
    });
    decorateCoreBulkRows('exams');
    restoreAncestorScrollTops(savedScrolls);
  }

  // Feature 6: iPhone WhatsApp-Style Long-Press Context Menu for Lesson & Announcement Cards
  let adminSlotQuickCloseTimer = null;
  function showAdminQuickContextModal() {
    const modal = document.getElementById('adminSlotQuickModal');
    if (!modal) return;
    if (adminSlotQuickCloseTimer) {
      clearTimeout(adminSlotQuickCloseTimer);
      adminSlotQuickCloseTimer = null;
    }
    modal.classList.remove('hidden', 'is-leaving', 'is-entering');
    syncModalScrollLock();
    void modal.offsetWidth;
    modal.classList.add('is-entering');
    window.__INONU_BACK_NAV__?.sync('open');
  }
  function openAdminSlotQuickModal(slot) {
    const session = getActiveAuthSession();
    if (!session || (!session.isAdmin && !session.isProgramAdmin) || !slot) return;
    const lockedProg = session.programAdminLockedProg || '';
    adminQuickSlotTarget = slot;
    adminQuickAnnTarget = null;
    adminQuickExamTarget = null;
    const isEn = state.lang === 'en';
    const prog = lockedProg || (state.lang === 'en' ? 'en' : 'tr');
    const cancelInfo = getCancelledLessonInfo(slot, prog);
    const isCancelled = Boolean(cancelInfo);
    const metaEl = document.getElementById('adminSlotQuickMeta');
    const titleEl = document.getElementById('adminSlotQuickTitle');
    const subEl = document.getElementById('adminSlotQuickSub');
    const previewEl = document.getElementById('adminSlotQuickPreview');
    const reasonWrap = document.getElementById('adminSlotQuickReasonWrap');
    const reasonInp = document.getElementById('adminSlotQuickReasonInput');
    const slotActions = document.getElementById('adminSlotQuickActionsSlot');
    const annActions = document.getElementById('adminSlotQuickActionsAnn');
    const examActions = document.getElementById('adminSlotQuickActionsExam');
    const cancelLbl = document.getElementById('lblAdminSlotQuickCancel');
    const cancelIconWrap = document.getElementById('iconWrapSlotQuickCancel');
    const pdfLbl = document.getElementById('lblAdminSlotQuickPdf');
    const annLbl = document.getElementById('lblAdminSlotQuickAnn');
    const closeLbl = document.getElementById('lblAdminSlotQuickClose');

    if (slotActions) {
      slotActions.classList.remove('hidden');
      slotActions.classList.add('flex');
    }
    if (annActions) {
      annActions.classList.add('hidden');
      annActions.classList.remove('flex');
    }
    if (examActions) {
      examActions.classList.add('hidden');
      examActions.classList.remove('flex');
    }

    if (metaEl) {
      metaEl.textContent = `${slot.date} • ${slot.slotNo}. ${isEn ? 'Hour' : 'Ders'}${slot.time ? ` • ${slot.time}` : ''}${isCancelled ? ` • ${isEn ? 'CANCELLED' : 'İPTAL'}` : ''}`;
      metaEl.className = isCancelled
        ? 'block text-[10.5px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400 tabular-nums'
        : 'block text-[10.5px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 tabular-nums';
    }
    if (titleEl) titleEl.textContent = slot.title || '';
    if (subEl) {
      const subParts = [slot.instructor, slot.group ? `${isEn ? 'Group' : 'Grup'} ${slot.group}` : ''].filter(Boolean);
      subEl.textContent = subParts.join(' · ');
      subEl.classList.toggle('hidden', subParts.length === 0);
    }
    if (previewEl) {
      previewEl.classList.toggle('slot-card-cancelled', isCancelled);
    }
    if (reasonWrap) {
      reasonWrap.classList.toggle('hidden', isCancelled);
    }
    if (reasonInp) {
      reasonInp.value = cancelInfo?.reason || '';
      reasonInp.placeholder = isEn ? 'Cancellation note (optional)...' : 'İptal notu (opsiyonel)...';
    }
    if (cancelLbl) {
      cancelLbl.textContent = isCancelled
        ? (isEn ? 'Restore This Lesson' : 'Bu Dersin İptalini Geri Al')
        : (isEn ? 'Cancel This Lesson' : 'Bu Dersi İptal Et');
      cancelLbl.className = isCancelled
        ? 'text-[14px] font-semibold text-emerald-600 dark:text-emerald-400'
        : 'text-[14px] font-semibold text-rose-600 dark:text-rose-400';
    }
    if (cancelIconWrap) {
      cancelIconWrap.className = isCancelled
        ? 'text-emerald-600 dark:text-emerald-400 shrink-0'
        : 'text-rose-600 dark:text-rose-400 shrink-0';
    }
    if (pdfLbl) pdfLbl.textContent = isEn ? 'Add PDF to This Lesson' : 'Bu Derse PDF Ekle';
    if (annLbl) annLbl.textContent = isEn ? 'Post Announcement for Lesson' : 'Bu Ders İçin Duyuru Geç';
    if (closeLbl) closeLbl.textContent = isEn ? 'Cancel' : 'Vazgeç';

    const btnToggleCancel = document.getElementById('btnAdminSlotQuickToggleCancel');
    const btnQuickPdf = document.getElementById('btnAdminSlotQuickAddPdf');
    const btnQuickAnn = document.getElementById('btnAdminSlotQuickAnnounce');
    if (btnToggleCancel) btnToggleCancel.classList.toggle('hidden', !session.isAdmin && !canAccessAdminTab('cancellations'));
    if (btnQuickPdf) btnQuickPdf.classList.toggle('hidden', !session.isAdmin && !canAccessAdminTab('materials'));
    if (btnQuickAnn) btnQuickAnn.classList.toggle('hidden', !session.isAdmin && !canAccessAdminTab('announcements'));
    if (reasonWrap && !session.isAdmin && !canAccessAdminTab('cancellations')) {
      reasonWrap.classList.add('hidden');
    }

    const delPdfWrap = document.getElementById('adminSlotQuickDeletePdfWrap');
    const canDelPdf = session.isAdmin || canAccessAdminTab('materials');
    if (delPdfWrap) {
      const slotMats = canDelPdf ? getSlotMaterials(slot) : [];
      if (Array.isArray(slotMats) && slotMats.length > 0) {
        delPdfWrap.classList.remove('hidden');
        delPdfWrap.innerHTML = `<div class="text-[10px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400 px-1">${isEn ? 'Delete Lesson PDFs' : 'Ders PDF\'lerini Sil'}</div>`;
        slotMats.forEach((mat) => {
          const row = document.createElement('div');
          row.className = 'flex items-center justify-between gap-2 rounded-xl bg-rose-500/8 dark:bg-rose-500/12 px-2.5 py-2';
          const sizeTxt = typeof mat.fileSize === 'number' && mat.fileSize > 0 ? ` · ${formatPdfBytesLabel(mat.fileSize)}` : '';
          row.innerHTML = `
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold text-slate-900 dark:text-white truncate">${escapeHtml(mat.title || mat.pdfName || 'PDF')}</div>
              <div class="text-[10px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml((mat.pdfName || 'PDF') + sizeTxt)}</div>
            </div>
            <button type="button" class="ios-press shrink-0 min-h-[30px] px-2.5 rounded-full bg-rose-600 text-white text-[11px] font-bold transition">${isEn ? 'Delete' : 'Sil'}</button>
          `;
          const delBtn = row.querySelector('button');
          if (delBtn) {
            let armed = false;
            delBtn.addEventListener('click', async () => {
              if (!armed) {
                armed = true;
                delBtn.textContent = isEn ? 'Confirm?' : 'Emin misin?';
                delBtn.classList.add('bg-rose-700');
                return;
              }
              delBtn.disabled = true;
              const ok = await window.__INONU_BRIDGE__?.deleteLessonMaterialById?.(mat.id, mat.pdfUrl || '');
              if (ok) {
                openAdminSlotQuickModal(slot);
              } else {
                delBtn.disabled = false;
                armed = false;
                delBtn.textContent = isEn ? 'Delete' : 'Sil';
              }
            });
          }
          delPdfWrap.appendChild(row);
        });
      } else {
        delPdfWrap.classList.add('hidden');
        delPdfWrap.innerHTML = '';
      }
    }

    showAdminQuickContextModal();
  }
  function openAdminAnnQuickModal(ann) {
    const session = getActiveAuthSession();
    if (!session || (!session.isAdmin && !canAccessAdminTab('announcements')) || !ann) return;
    if (!session.isAdmin && session.programAdminLockedProg && ann.targetProg && ann.targetProg !== session.programAdminLockedProg) {
      showToast(state.lang === 'en' ? 'This announcement belongs to the other program.' : 'Bu duyuru diğer programa ait.');
      return;
    }
    adminQuickAnnTarget = ann;
    adminQuickSlotTarget = null;
    const isEn = state.lang === 'en';
    const loc = I18N[state.lang];
    const tone = ann.tone === 'urgent' ? 'urgent' : ann.tone === 'warn' ? 'warn' : 'info';
    const badgeLabel = tone === 'urgent' ? loc.adminAnnBadgeUrgent : tone === 'warn' ? loc.adminAnnBadgeWarn : loc.adminAnnBadgeInfo;

    const metaEl = document.getElementById('adminSlotQuickMeta');
    const titleEl = document.getElementById('adminSlotQuickTitle');
    const subEl = document.getElementById('adminSlotQuickSub');
    const previewEl = document.getElementById('adminSlotQuickPreview');
    const reasonWrap = document.getElementById('adminSlotQuickReasonWrap');
    const slotActions = document.getElementById('adminSlotQuickActionsSlot');
    const annActions = document.getElementById('adminSlotQuickActionsAnn');
    const examActions = document.getElementById('adminSlotQuickActionsExam');
    const editLbl = document.getElementById('lblAdminAnnQuickEdit');
    const hideLbl = document.getElementById('lblAdminAnnQuickHide');
    const delLbl = document.getElementById('lblAdminAnnQuickDelete');
    const closeLbl = document.getElementById('lblAdminSlotQuickClose');

    if (slotActions) {
      slotActions.classList.add('hidden');
      slotActions.classList.remove('flex');
    }
    if (examActions) {
      examActions.classList.add('hidden');
      examActions.classList.remove('flex');
    }
    if (annActions) {
      annActions.classList.remove('hidden');
      annActions.classList.add('flex');
    }
    if (reasonWrap) reasonWrap.classList.add('hidden');
    if (previewEl) previewEl.classList.remove('slot-card-cancelled');

    if (metaEl) {
      const targetParts = [badgeLabel];
      if (ann.targetProg) targetParts.push(ann.targetProg.toUpperCase());
      if (ann.targetGroup) targetParts.push(`${isEn ? 'Group' : 'Grup'} ${ann.targetGroup}`);
      metaEl.textContent = targetParts.join(' • ');
      metaEl.className = tone === 'urgent'
        ? 'block text-[10.5px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400'
        : tone === 'warn'
          ? 'block text-[10.5px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400'
          : 'block text-[10.5px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400';
    }
    if (titleEl) titleEl.textContent = ann.title || '';
    if (subEl) {
      subEl.textContent = ann.message || '';
      subEl.classList.toggle('hidden', !ann.message);
    }
    if (editLbl) editLbl.textContent = isEn ? 'Edit Announcement' : 'Duyuruyu Düzenle';
    if (hideLbl) hideLbl.textContent = isEn ? 'Move to Draft (Hide)' : 'Taslağa Al (Gizle)';
    if (delLbl) delLbl.textContent = isEn ? 'Delete Announcement' : 'Duyuruyu Sil';
    if (closeLbl) closeLbl.textContent = isEn ? 'Cancel' : 'Vazgeç';

    showAdminQuickContextModal();
  }
  function openAdminExamQuickModal(exam) {
    const session = getActiveAuthSession();
    if (!session || (!session.isAdmin && !canAccessAdminTab('exams')) || !exam) return;
    adminQuickExamTarget = exam;
    adminQuickSlotTarget = null;
    adminQuickAnnTarget = null;
    const isEn = state.lang === 'en';
    const dispTime = exam.startTime && exam.endTime ? `${exam.startTime}-${exam.endTime}` : (exam.rawTime || '');

    const metaEl = document.getElementById('adminSlotQuickMeta');
    const titleEl = document.getElementById('adminSlotQuickTitle');
    const subEl = document.getElementById('adminSlotQuickSub');
    const previewEl = document.getElementById('adminSlotQuickPreview');
    const reasonWrap = document.getElementById('adminSlotQuickReasonWrap');
    const slotActions = document.getElementById('adminSlotQuickActionsSlot');
    const annActions = document.getElementById('adminSlotQuickActionsAnn');
    const examActions = document.getElementById('adminSlotQuickActionsExam');
    const editLbl = document.getElementById('lblAdminExamQuickEdit');
    const annLbl = document.getElementById('lblAdminExamQuickAnn');
    const delBtn = document.getElementById('btnAdminExamQuickDelete');
    const delLbl = document.getElementById('lblAdminExamQuickDelete');
    const closeLbl = document.getElementById('lblAdminSlotQuickClose');

    if (slotActions) {
      slotActions.classList.add('hidden');
      slotActions.classList.remove('flex');
    }
    if (annActions) {
      annActions.classList.add('hidden');
      annActions.classList.remove('flex');
    }
    if (examActions) {
      examActions.classList.remove('hidden');
      examActions.classList.add('flex');
    }
    if (reasonWrap) reasonWrap.classList.add('hidden');
    if (previewEl) previewEl.classList.remove('slot-card-cancelled');

    if (metaEl) {
      metaEl.textContent = `${formatDateLong(exam.date)}${dispTime ? ` • ${dispTime}` : ''}`;
      metaEl.className = 'block text-[10.5px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 tabular-nums';
    }
    if (titleEl) titleEl.textContent = exam.title || '';
    if (subEl) {
      subEl.textContent = exam.note || (exam.managed ? (isEn ? 'Managed exam countdown' : 'Özel sınav geri sayımı') : (isEn ? 'From class schedule' : 'Ders programından'));
      subEl.classList.remove('hidden');
    }
    if (editLbl) {
      editLbl.textContent = exam.managed
        ? (isEn ? 'Edit Exam / Note' : 'Sınavı Düzenle / Not Ekle')
        : (isEn ? 'Add Note / Override Exam' : 'Sınava Not Ekle / Özelleştir');
    }
    if (annLbl) annLbl.textContent = isEn ? 'Post Exam Announcement' : 'Sınav İçin Duyuru Geç';
    if (delBtn) delBtn.classList.toggle('hidden', !(exam.managed && exam.examId));
    if (delLbl) delLbl.textContent = isEn ? 'Delete Exam' : 'Sınavı Sil';
    if (closeLbl) closeLbl.textContent = isEn ? 'Cancel' : 'Vazgeç';

    showAdminQuickContextModal();
  }
  function closeAdminSlotQuickModal() {
    const modal = document.getElementById('adminSlotQuickModal');
    if (!modal || modal.classList.contains('hidden')) return;
    if (adminSlotQuickCloseTimer) clearTimeout(adminSlotQuickCloseTimer);
    modal.classList.remove('is-entering');
    modal.classList.add('is-leaving');
    window.__INONU_BACK_NAV__?.sync('close');
    adminSlotQuickCloseTimer = setTimeout(() => {
      adminSlotQuickCloseTimer = null;
      modal.classList.add('hidden');
      modal.classList.remove('is-leaving');
      syncModalScrollLock();
    }, 195);
  }

  function renderAdminAnnStudentResults() {
    const resEl = document.getElementById('adminAnnStudentResults');
    const searchInp = document.getElementById('adminAnnStudentSearch') as HTMLInputElement | null;
    const chipEl = document.getElementById('adminAnnSelectedStudentChip');
    const clearBtn = document.getElementById('btnAdminAnnClearStudent');
    if (chipEl) {
      const hasSel = Boolean(adminState.annTargetStudentHash);
      chipEl.classList.toggle('hidden', !hasSel);
      if (hasSel) chipEl.textContent = `Seçili Öğrenci: ${adminState.annTargetStudentLabel || adminState.annTargetStudentHash.slice(0, 8)}`;
    }
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !adminState.annTargetStudentHash);
    }
    if (!resEl) return;
    const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
    const q = (searchInp?.value || '').trim().toLocaleLowerCase('tr-TR');
    const all = (adminState.students || []).filter((st) => {
      if (lockedProg && (st.lang || st.prog || 'tr') !== lockedProg) return false;
      return true;
    });
    const matches = all.filter((st) => {
      if (!q) return true;
      const hay = `${st.fullName || ''} ${st.studentId || ''} ${st.last4 || ''} ${st.myMbuGroup || st.group || ''}`.toLocaleLowerCase('tr-TR');
      return hay.includes(q);
    }).slice(0, 12);

    if (matches.length === 0) {
      const digitsOnly = (searchInp?.value || '').replace(/\D+/g, '');
      if (/^01\d{9}$/.test(digitsOnly)) {
        resEl.innerHTML = `
          <button type="button" data-ann-pick-sid="${escapeHtml(digitsOnly)}" class="w-full text-left px-2.5 py-2 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 flex items-center justify-between gap-2 transition">
            <span class="min-w-0">
              <span class="block text-xs font-bold text-slate-900 dark:text-white font-mono tabular-nums">${escapeHtml(digitsOnly)}</span>
              <span class="block text-[10px] text-slate-500 dark:text-slate-400">Öğrenci numarasıyla doğrula ve seç</span>
            </span>
            <span class="text-[10.5px] font-bold text-blue-600 dark:text-blue-400 shrink-0">Seç</span>
          </button>
        `;
        return;
      }
      resEl.innerHTML = `<p class="text-[11px] text-slate-400 px-1 py-1">${all.length === 0 ? '11 haneli öğrenci numarasını yazarak doğrudan seçebilirsin.' : 'Eşleşen öğrenci bulunamadı.'}</p>`;
      return;
    }
    resEl.innerHTML = matches.map((st) => {
      const upperName = String(st.fullName || '').trim().toLocaleUpperCase('tr-TR');
      const sidText = st.studentId ? st.studentId : `•••••••${st.last4 || '••••'}`;
      const isSelected = adminState.annTargetStudentHash === st.authHash;
      return `
        <button type="button" data-ann-pick-student="${escapeHtml(st.authHash)}" class="w-full text-left px-2.5 py-1.5 rounded-xl ${isSelected ? 'bg-blue-500/15 ring-1 ring-blue-500/35' : 'hover:bg-slate-500/10'} flex items-center justify-between gap-2 transition">
          <span class="min-w-0">
            <span class="block text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(upperName)}</span>
            <span class="block text-[10px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">${escapeHtml(sidText)} · ${(st.lang || st.prog || 'tr').toUpperCase()}${st.myMbuGroup || st.group ? ` · MBU ${escapeHtml(st.myMbuGroup || st.group)}` : ''}</span>
          </span>
          <span class="text-[10.5px] font-bold ${isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400'} shrink-0">${isSelected ? 'Seçili' : 'Seç'}</span>
        </button>
      `;
    }).join('');
  }

  function syncAdminAnnFormUI(animateSeg = true) {
    const loc = I18N[state.lang];
    const isEn = state.lang === 'en';
    const heading = document.getElementById('adminAnnFormTitle');
    const cancelBtn = document.getElementById('btnAdminAnnCancelEdit');
    const submitBtn = document.getElementById('btnAdminAnnSubmit');
    const activeToggle = document.getElementById('btnAdminAnnActiveToggle');
    const summaryEl = document.getElementById('lblAdminAnnTargetSummary');

    const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
    if (lockedProg && adminState.annTargetScope !== 'student') {
      adminState.annTargetProg = lockedProg;
    }

    if (heading) heading.textContent = adminState.editingAnnId ? loc.adminAnnEditTitle : loc.adminAnnNewTitle;
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !adminState.editingAnnId);
    if (submitBtn) submitBtn.textContent = adminState.editingAnnId ? loc.adminAnnUpdateBtn : loc.adminAnnPublishBtn;
    if (activeToggle) {
      activeToggle.textContent = adminState.annActive ? loc.adminAnnLive : loc.adminAnnDraft;
      activeToggle.className = adminState.annActive
        ? 'ios-press min-h-[32px] px-3 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
        : 'ios-press min-h-[32px] px-3 py-1 rounded-full text-[11px] font-semibold ios-pill-control text-slate-500 dark:text-slate-400';
    }
    syncAdminSegmentedControl('adminAnnToneChips', 'adminAnnToneIndicator', 'data-ann-tone', adminState.annTone || 'info', animateSeg);

    const isStudentScope = adminState.annTargetScope === 'student';
    syncAdminSegmentedControl(
      'adminAnnTargetScopeBar',
      'adminAnnTargetScopeIndicator',
      'data-ann-target-scope',
      isStudentScope ? 'student' : 'group',
      animateSeg,
      '!rounded-xl'
    );
    const grpBox = document.getElementById('adminAnnGroupScopeBox');
    const stuBox = document.getElementById('adminAnnStudentScopeBox');
    const wasGrpHidden = grpBox ? grpBox.classList.contains('hidden') : false;
    const wasStuHidden = stuBox ? stuBox.classList.contains('hidden') : true;
    if (grpBox) {
      grpBox.classList.toggle('hidden', isStudentScope);
      if (!isStudentScope && wasGrpHidden && animateSeg) {
        grpBox.classList.remove('admin-subpanel-enter');
        void grpBox.offsetWidth;
        grpBox.classList.add('admin-subpanel-enter');
      }
    }
    if (stuBox) {
      stuBox.classList.toggle('hidden', !isStudentScope);
      if (isStudentScope && wasStuHidden && animateSeg) {
        stuBox.classList.remove('admin-subpanel-enter');
        void stuBox.offsetWidth;
        stuBox.classList.add('admin-subpanel-enter');
      }
    }

    document.querySelectorAll('[data-ann-target-group]').forEach((b) => {
      const grp = b.getAttribute('data-ann-target-group') || '';
      b.classList.toggle('group-chip-active', grp === (adminState.annTargetGroup || ''));
    });
    document.querySelectorAll('[data-ann-target-lab]').forEach((b) => {
      const lab = b.getAttribute('data-ann-target-lab') || '';
      b.classList.toggle('group-chip-active', lab === (adminState.annTargetLab || ''));
    });
    syncAdminSegmentedControl('adminAnnTargetProgChips', 'adminAnnTargetProgIndicator', 'data-ann-target-prog', adminState.annTargetProg || '', animateSeg);
    if (!isStudentScope && wasGrpHidden) {
      requestAnimationFrame(() => {
        syncAdminSegmentedControl('adminAnnTargetProgChips', 'adminAnnTargetProgIndicator', 'data-ann-target-prog', adminState.annTargetProg || '', false);
      });
    }
    if (isStudentScope) {
      renderAdminAnnStudentResults();
    }
    if (summaryEl) {
      if (isStudentScope && adminState.annTargetStudentHash) {
        summaryEl.textContent = `${isEn ? 'Student' : 'Kişi'}: ${adminState.annTargetStudentLabel || 'Seçili'}`;
      } else {
        const parts = [];
        if (adminState.annTargetProg) parts.push(adminState.annTargetProg.toUpperCase());
        if (adminState.annTargetGroup) parts.push(`MBU ${adminState.annTargetGroup}`);
        if (adminState.annTargetLab) parts.push(`LAB ${adminState.annTargetLab}`);
        summaryEl.textContent = parts.length > 0
          ? `${isEn ? 'Target' : 'Hedef'}: ${parts.join(' · ')}`
          : (isEn ? 'Target: All' : 'Hedef: Tümü');
      }
    }
    syncAdminAnnExpiresDisplay();
    syncAdminAnnPublishAtDisplay();
    renderAdminAnnLivePreview();
  }

  function syncAdminAddStudentChips(animateSeg = true) {
    const isEnglish = adminState.addLang === 'en';
    if (isEnglish) {
      adminState.addLab = '';
    }
    document.querySelectorAll('[data-add-group]').forEach((b) => {
      b.classList.toggle('group-chip-active', b.getAttribute('data-add-group') === adminState.addGroup);
    });
    document.querySelectorAll('[data-add-lab]').forEach((b) => {
      b.classList.toggle('group-chip-active', b.getAttribute('data-add-lab') === adminState.addLab);
      b.disabled = isEnglish;
      b.tabIndex = isEnglish ? -1 : 0;
    });
    syncAdminSegmentedControl('adminAddLangChips', 'adminAddLangIndicator', 'data-add-lang', adminState.addLang === 'en' ? 'en' : 'tr', animateSeg);
    const labSection = document.getElementById('adminAddLabSection');
    if (labSection) {
      labSection.classList.toggle('is-collapsed', isEnglish);
      labSection.setAttribute('aria-hidden', isEnglish ? 'true' : 'false');
    }
  }

  function renderAdminAnnouncementsList(animateSeg = true) {
    const listEl = document.getElementById('adminAnnouncementsList');
    if (!listEl) return;
    const savedScrolls = captureAncestorScrollTops(listEl);
    const loc = I18N[state.lang];
    listEl.innerHTML = '';

    const activeFilter = adminState.annListFilter || '';
    const statusFilter = adminState.annStatusFilter || 'all';
    syncAdminSegmentedControl('adminAnnListFilterChips', 'adminAnnListFilterIndicator', 'data-ann-list-filter', activeFilter, animateSeg);
    document.querySelectorAll<HTMLButtonElement>('[data-ann-status-filter]').forEach((b) => {
      b.classList.toggle('is-active', (b.getAttribute('data-ann-status-filter') || 'all') === statusFilter);
    });

    const nowMs = Date.now();
    const filteredAnns = (adminState.announcements || []).filter((ann) => {
      if (activeFilter && ann.targetProg && ann.targetProg !== activeFilter) return false;
      const isExpired = !ann.active || (Number(ann.expiresAtMs) > 0 && Number(ann.expiresAtMs) <= nowMs);
      if (statusFilter === 'active' && isExpired) return false;
      if (statusFilter === 'expired' && !isExpired) return false;
      return true;
    });

    if (!filteredAnns || filteredAnns.length === 0) {
      const emptyMsg =
        statusFilter === 'expired'
          ? (state.lang === 'en' ? 'No expired announcements.' : 'Süresi dolan duyuru yok.')
          : statusFilter === 'active'
            ? (state.lang === 'en' ? 'No active announcements.' : 'Aktif duyuru bulunmuyor.')
            : loc.adminAnnEmpty;
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400 admin-card-reveal">${escapeHtml(emptyMsg)}</div>`;
      restoreAncestorScrollTops(savedScrolls);
      return;
    }

    filteredAnns.forEach((ann, idx) => {
      const row = document.createElement('div');
      row.className = 'ios-pill-control rounded-2xl p-3.5 space-y-2 admin-stagger-item';
      row.dataset.bulkId = String(ann.id || '');
      row.style.setProperty('--admin-delay', `${Math.min(idx, 10) * 28}ms`);

      const toneBadgeCls =
        ann.tone === 'urgent'
          ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
          : ann.tone === 'warn'
            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
            : 'bg-blue-500/15 text-blue-600 dark:text-blue-400';
      const toneLabel =
        ann.tone === 'urgent'
          ? loc.adminAnnBadgeUrgent
          : ann.tone === 'warn'
            ? loc.adminAnnBadgeWarn
            : loc.adminAnnBadgeInfo;
      const statusLabel = ann.active ? loc.adminAnnLive : loc.adminAnnDraft;
      const metaParts = [statusLabel];
      if (ann.targetStudentHash) {
        metaParts.push(`Kişi: ${String(ann.targetStudentLabel || 'Tek Öğrenci').toLocaleUpperCase('tr-TR')}`);
      } else {
        const targetProgLabel = ann.targetProg ? ann.targetProg.toUpperCase() : 'TR+EN';
        metaParts.push(targetProgLabel);
        if (ann.targetGroup) metaParts.push(`MBU ${ann.targetGroup}`);
        if (ann.targetLab) metaParts.push(`LAB ${ann.targetLab}`);
      }
      if (ann.publishAtMs && Number(ann.publishAtMs) > Date.now()) {
        metaParts.push(`🗓 ${formatShortDateTime(Number(ann.publishAtMs))}`);
      }
      if (ann.expiresAtMs && Number(ann.expiresAtMs) > 0) {
        const isExpired = Number(ann.expiresAtMs) <= Date.now();
        metaParts.push(
          isExpired
            ? (state.lang === 'en' ? 'Expired' : 'Süresi Doldu')
            : `⏱ ${formatShortDateTime(Number(ann.expiresAtMs))}`
        );
      }

      const readCount = getAnnouncementReadCount(ann.id);
      const readLabel = state.lang === 'en' ? `${readCount} views` : `${readCount} okunma`;

      const header = document.createElement('div');
      header.className = 'flex items-start justify-between gap-2';
      header.innerHTML = `
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${toneBadgeCls}">${escapeHtml(toneLabel)}</span>
            <span data-ann-read-count="${escapeHtml(ann.id)}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 tabular-nums shrink-0" title="${state.lang === 'en' ? 'Unique student views' : 'Tekil öğrenci görüntülenmesi'}">
              <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
              <span>${escapeHtml(readLabel)}</span>
            </span>
            <span class="text-[11px] font-medium ${ann.active ? 'text-slate-500 dark:text-slate-400' : 'text-slate-400 dark:text-slate-500'}">${escapeHtml(metaParts.join(' · '))}</span>
          </div>
          <h5 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(ann.title)}</h5>
        </div>
      `;
      const msg = document.createElement('p');
      msg.className = 'text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line';
      msg.textContent = ann.message;

      const actions = document.createElement('div');
      actions.className = 'flex items-center justify-end gap-1.5 flex-wrap pt-1';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ios-press min-h-[34px] px-3 py-1 rounded-full ios-pill-control hover:bg-slate-500/15 text-xs font-semibold text-slate-700 dark:text-slate-200 transition';
      toggleBtn.textContent = ann.active ? loc.adminAnnHideAction : loc.adminAnnShowAction;
      toggleBtn.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        try {
          const updatedAnn = await api.saveAnnouncement({ ...ann, active: !ann.active }, secret === 'active' ? undefined : secret);
          if (updatedAnn && updatedAnn.id) {
            const idx = (adminState.announcements || []).findIndex((a) => a.id === updatedAnn.id);
            if (idx >= 0) adminState.announcements[idx] = updatedAnn;
            const nowMs = Date.now();
            activeAnnouncementsList = (adminState.announcements || []).filter((a) => a && a.active && (!a.expiresAtMs || a.expiresAtMs > nowMs));
            renderAdminAnnouncementsList(false);
            runWithStaggerSuppressed(() => renderDailyAnnouncements());
            syncAdminHubSummary();
            recordAdminCloudAudit(
              'notice',
              updatedAnn.active ? 'Duyuru aktifleştirildi' : 'Duyuru gizlendi',
              `${updatedAnn.targetProg ? `${updatedAnn.targetProg.toUpperCase()} · ` : ''}${updatedAnn.title}`
            );
          }
          showToast(loc.adminAnnSavedToast);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          console.warn('Announcement toggle error:', err);
          showToast(getAdminSaveErrorMsg(err, loc.adminSaveErrorToast));
        }
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'ios-press min-h-[34px] px-3 py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 text-blue-600 dark:text-blue-400 text-xs font-semibold transition';
      editBtn.textContent = loc.adminAnnEditAction;
      editBtn.addEventListener('click', () => {
        adminState.editingAnnId = ann.id;
        adminState.annTone = ann.tone;
        adminState.annActive = ann.active;
        adminState.annTargetScope = ann.targetStudentHash ? 'student' : 'group';
        adminState.annTargetGroup = ann.targetGroup || '';
        adminState.annTargetLab = ann.targetLab || '';
        adminState.annTargetProg = ann.targetProg || '';
        adminState.annTargetStudentHash = ann.targetStudentHash || '';
        adminState.annTargetStudentLabel = ann.targetStudentLabel || '';
        adminState.annExpiresAtMs = Number(ann.expiresAtMs) || 0;
        adminState.annPublishAtMs = Number(ann.publishAtMs) || 0;
        document.getElementById('adminAnnTitleInput').value = ann.title;
        document.getElementById('adminAnnMsgInput').value = ann.message;
        const expInp = document.getElementById('adminAnnExpiresInput');
        if (expInp) expInp.value = formatDateTimeLocalInput(adminState.annExpiresAtMs);
        const pubInp = document.getElementById('adminAnnPublishAtInput');
        if (pubInp) pubInp.value = formatDateTimeLocalInput(adminState.annPublishAtMs);
        syncAdminAnnPublishAtDisplay();
        if (ann.targetStudentHash || ann.targetGroup || ann.targetLab || ann.targetProg || adminState.annExpiresAtMs > 0 || adminState.annPublishAtMs > 0) {
          setAdminAnnTargetOpen(true);
        }
        syncAdminAnnFormUI();
        const formEl = document.getElementById('adminAnnForm');
        if (formEl && typeof formEl.scrollIntoView === 'function') {
          formEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      const isConfirming = adminState.deleteConfirmAnnId === ann.id;
      delBtn.className = isConfirming
        ? 'ios-press min-h-[34px] px-3 py-1 rounded-full bg-rose-600 text-white text-xs font-bold'
        : 'ios-press min-h-[34px] px-3 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-xs font-semibold transition';
      delBtn.textContent = isConfirming ? loc.adminAnnConfirmDeleteAction : loc.adminAnnDeleteAction;
      delBtn.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        if (adminState.deleteConfirmAnnId !== ann.id) {
          adminState.deleteConfirmAnnId = ann.id;
          renderAdminAnnouncementsList(false);
          return;
        }
        adminState.deleteConfirmAnnId = '';
        delBtn.disabled = true;
        row.classList.add('admin-row-exit');
        try {
          await api.deleteAnnouncement(ann.id, secret === 'active' ? undefined : secret);
          void deleteAnnouncementReadStat(ann.id);
          adminState.announcements = (adminState.announcements || []).filter((a) => a.id !== ann.id);
          activeAnnouncementsList = (activeAnnouncementsList || []).filter((a) => a.id !== ann.id);
          renderAdminAnnouncementsList(false);
          runWithStaggerSuppressed(() => renderDailyAnnouncements());
          syncAdminHubSummary();
          pushAdminHistory({
            label: state.lang === 'en' ? 'Announcement deleted' : 'Duyuru silindi',
            sub: ann.title,
            undoType: 'ann_delete',
            undoData: { ...ann }
          });
          showToast(loc.adminAnnDeletedToast);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          delBtn.disabled = false;
          row.classList.remove('admin-row-exit');
          console.warn('Announcement delete error:', err);
          showToast(getAdminSaveErrorMsg(err, loc.adminSaveErrorToast));
        }
      });

      actions.appendChild(toggleBtn);
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);

      row.appendChild(header);
      row.appendChild(msg);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
    decorateCoreBulkRows('announcements');
    restoreAncestorScrollTops(savedScrolls);
  }

  function openStudentEditorInAdmin(item) {
    if (!item) return;
    const effLang = item.lang === 'en' ? 'en' : item.prog === 'en' ? 'en' : 'tr';
    adminState.editingStudent = {
      ...item,
      myMbuGroup: item.myMbuGroup || '',
      myLabGroup: item.myLabGroup || '',
      otherGroupMode: item.otherGroupMode === 'hide' ? 'hide' : 'dim',
      lang: effLang,
      active: item.active !== false
    };
    adminState.deleteConfirmStudentHash = '';
    syncAdminStudentEditorUI(true);
    window.dispatchEvent(
      new CustomEvent('inonu-student-editor-opened', {
        detail: {
          authHash: adminState.editingStudent.authHash || '',
          name: adminState.editingStudent.fullName || '',
          maskedId: adminState.editingStudent.studentId || `•••••••${adminState.editingStudent.last4 || '••••'}`,
          last4: adminState.editingStudent.last4 || '••••',
          mbu: adminState.editingStudent.myMbuGroup || '',
          lab: adminState.editingStudent.myLabGroup || '',
          lang: adminState.editingStudent.lang === 'en' ? 'en' : 'tr',
          active: adminState.editingStudent.active !== false,
          source: adminState.editingStudent.source || 'allowlist',
          updatedAtMs: Number(adminState.editingStudent.updatedAtMs) || 0,
        },
      }),
    );
    const card = document.getElementById('adminStudentEditorCard');
    if (card && typeof card.scrollIntoView === 'function') {
      requestAnimationFrame(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  }

  function syncAdminStudentEditorUI(animateOpen = false) {
    const card = document.getElementById('adminStudentEditorCard');
    if (!card) return;
    const loc = I18N[state.lang];
    const item = adminState.editingStudent;
    if (!item) {
      card.classList.add('hidden');
      card.classList.remove('admin-card-reveal');
      return;
    }
    const isEnglish = item.lang === 'en';

    card.classList.remove('hidden');
    if (animateOpen) {
      card.classList.remove('admin-card-reveal');
      void card.offsetWidth;
      card.classList.add('admin-card-reveal');
    }

    const badgeEl = document.getElementById('adminEditStudentBadge');
    const titleEl = document.getElementById('adminEditStudentTitle');
    const nameInp = document.getElementById('adminEditNameInput');
    const activeToggle = document.getElementById('btnAdminEditActiveToggle');
    const delBtn = document.getElementById('btnAdminDeleteCustomStudent');
    const editLabSec = document.getElementById('adminEditLabSection');

    const srcLabel = item.source === 'custom'
      ? (state.lang === 'en' ? 'Custom' : 'Özel Kayıt')
      : (state.lang === 'en' ? 'Term I' : 'Dönem I');
    const idLabel = item.studentId ? item.studentId : `•••••••${item.last4 || '••••'}`;
    if (badgeEl) badgeEl.textContent = `${srcLabel} • ${idLabel}`;
    if (titleEl) titleEl.textContent = item.fullName || `Öğrenci ${idLabel}`;
    if (nameInp) nameInp.value = item.fullName || '';

    document.querySelectorAll('[data-edit-mbu]').forEach((b) => {
      b.classList.toggle('group-chip-active', (b.getAttribute('data-edit-mbu') || '') === item.myMbuGroup);
    });
    document.querySelectorAll('[data-edit-lab]').forEach((b) => {
      b.classList.toggle('group-chip-active', (b.getAttribute('data-edit-lab') || '') === item.myLabGroup);
      b.disabled = isEnglish;
      b.tabIndex = isEnglish ? -1 : 0;
    });
    if (editLabSec) {
      editLabSec.classList.toggle('is-collapsed', isEnglish);
      editLabSec.setAttribute('aria-hidden', isEnglish ? 'true' : 'false');
    }
    document.querySelectorAll('[data-edit-mode]').forEach((b) => {
      b.classList.toggle('group-chip-active', b.getAttribute('data-edit-mode') === item.otherGroupMode);
    });
    document.querySelectorAll('[data-edit-lang]').forEach((b) => {
      b.classList.toggle('group-chip-active', b.getAttribute('data-edit-lang') === item.lang);
    });

    const api = window.__INONU_AUTH__;
    const isSelfAdmin = Boolean(
      item.authHash &&
      api &&
      typeof api.isAdminStudentHash === 'function' &&
      api.isAdminStudentHash(item.authHash)
    );
    if (isSelfAdmin) {
      item.active = true;
    }

    if (activeToggle) {
      activeToggle.textContent = item.active ? loc.adminEditActiveText : loc.adminEditInactiveText;
      activeToggle.disabled = isSelfAdmin;
      activeToggle.className = item.active
        ? `ios-press min-h-[44px] px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300${isSelfAdmin ? ' opacity-60 cursor-not-allowed' : ''}`
        : 'ios-press min-h-[44px] px-3 py-1.5 rounded-full text-xs font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400';
    }
    if (delBtn) {
      const canDelete = Boolean(item.authHash && !isSelfAdmin);
      delBtn.classList.toggle('hidden', !canDelete);
      delBtn.textContent = adminState.deleteConfirmStudentHash === item.authHash ? loc.adminAnnConfirmDeleteAction : loc.adminEditDeleteBtn;
    }
  }

  function renderAdminStudentsList() {
    const listEl = document.getElementById('adminStudentsList');
    const countEl = document.getElementById('adminStudentsCountLabel');
    const filterInp = document.getElementById('adminStudentFilterInput');
    if (!listEl) return;
    const savedScrolls = captureAncestorScrollTops(listEl);
    const loc = I18N[state.lang];

    document.querySelectorAll('[data-filter-sgroup]').forEach((b) => {
      b.classList.toggle('group-chip-active', (b.getAttribute('data-filter-sgroup') || '') === adminState.studentFilterGroup);
    });

    const allStudents = adminState.students || [];
    const rawQuery = (filterInp ? filterInp.value : '').trim();
    const clearStudentBtn = document.getElementById('btnClearAdminStudentFilter');
    if (clearStudentBtn) {
      clearStudentBtn.classList.toggle('hidden', rawQuery.length === 0);
    }
    const q = rawQuery.toLocaleLowerCase('tr-TR');
    const filtered = allStudents.filter((st) => {
      const effGroup = st.myMbuGroup || st.group || '';
      if (adminState.studentFilterGroup && effGroup !== adminState.studentFilterGroup) return false;
      if (!q) return true;
      const hay = `${st.fullName} ${st.studentId || ''} ${st.last4} ${effGroup} ${st.myLabGroup ? `lab ${st.myLabGroup}` : ''} ${st.lang} ${st.source}`.toLocaleLowerCase('tr-TR');
      return hay.includes(q);
    });

    if (countEl) {
      countEl.textContent = loc.adminStudentsCountLabel(filtered.length, allStudents.length);
    }

    listEl.innerHTML = '';
    if (filtered.length === 0) {
      const emptyWrap = document.createElement('div');
      emptyWrap.className = 'ios-pill-control rounded-2xl p-5 text-center space-y-2.5 admin-card-reveal';
      const emptyMsg = document.createElement('p');
      emptyMsg.className = 'text-xs text-slate-500 dark:text-slate-400';
      emptyMsg.textContent = loc.adminStudentsEmpty;
      emptyWrap.appendChild(emptyMsg);

      const cleanNumeric = rawQuery.replace(/\D+/g, '');
      if (/^01\d{9}$/.test(cleanNumeric) && typeof loc.adminStudentsLookupFallbackBtn === 'function') {
        const fallbackBtn = document.createElement('button');
        fallbackBtn.type = 'button';
        fallbackBtn.className = 'ios-press min-h-[40px] px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition';
        fallbackBtn.textContent = loc.adminStudentsLookupFallbackBtn(cleanNumeric);
        fallbackBtn.addEventListener('click', async () => {
          const api = window.__INONU_AUTH__;
          if (!api || typeof api.lookupStudentForAdmin !== 'function') return;
          fallbackBtn.disabled = true;
          try {
            const found = await api.lookupStudentForAdmin(cleanNumeric);
            if (!found) {
              showToast(loc.adminStudentNotFound);
              return;
            }
            openStudentEditorInAdmin(found);
          } finally {
            fallbackBtn.disabled = false;
          }
        });
        emptyWrap.appendChild(fallbackBtn);
      }
      listEl.appendChild(emptyWrap);
      return;
    }

    const frag = document.createDocumentFragment();
    filtered.forEach((st, idx) => {
      const card = document.createElement('div');
      card.className = idx < 18
        ? 'ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 flex-wrap admin-stagger-item'
        : 'ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 flex-wrap';
      card.dataset.bulkId = String(st.authHash || st.cloudKey || st.studentId || '');
      if (idx < 18) {
        card.style.setProperty('--admin-delay', `${Math.min(idx, 10) * 18}ms`);
      }
      const effGroup = st.myMbuGroup || st.group || loc.groupAllLabel;
      const effLang = (st.lang || st.prog || 'tr').toUpperCase();
      const effLab = effLang === 'EN'
        ? ''
        : (st.myLabGroup ? `LAB ${st.myLabGroup}` : `LAB ${loc.groupAllLabel}`);
      const effMode = st.otherGroupMode === 'hide' ? loc.otherModeHide : loc.otherModeDim;
      const groupWord = state.lang === 'en' ? 'Group' : 'Grup';
      const customBadgeText = state.lang === 'en' ? 'Custom' : 'Özel';
      const allowBadgeText = state.lang === 'en' ? 'Term I' : 'Dönem I';
      const inactiveText = state.lang === 'en' ? 'Inactive' : 'Pasif';

      const srcLabel = st.source === 'custom' ? customBadgeText : allowBadgeText;
      const sidDisplay = st.studentId ? st.studentId : `•••••••${st.last4}`;
      const metaParts = [
        `<span class="font-mono font-semibold text-slate-700 dark:text-slate-200">${escapeHtml(sidDisplay)}</span>`,
        `${escapeHtml(groupWord)} ${escapeHtml(effGroup)}`,
      ];
      if (effLab) metaParts.push(escapeHtml(effLab));
      metaParts.push(escapeHtml(effLang), escapeHtml(effMode));
      if (st.active === false) {
        metaParts.push(`<span class="font-semibold text-rose-600 dark:text-rose-400">${escapeHtml(inactiveText)}</span>`);
      }

      const badgeCls = st.source === 'custom'
        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
        : 'bg-blue-500/15 text-blue-600 dark:text-blue-400';

      const left = document.createElement('div');
      left.className = 'min-w-0 flex-1 space-y-0.5';
      left.innerHTML = `
        <div class="flex items-center gap-1.5 min-w-0">
          <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(String(st.fullName || '').trim().toLocaleUpperCase('tr-TR'))}</p>
          <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0 ${badgeCls}">${escapeHtml(srcLabel)}</span>
        </div>
        <p class="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums truncate">${metaParts.join(' · ')}</p>
      `;

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'ios-press min-h-[34px] px-3.5 py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 text-blue-600 dark:text-blue-400 text-xs font-semibold shrink-0 transition';
      editBtn.textContent = loc.adminAnnEditAction;
      editBtn.addEventListener('click', () => openStudentEditorInAdmin(st));

      card.appendChild(left);
      card.appendChild(editBtn);
      frag.appendChild(card);
    });
    listEl.appendChild(frag);
    decorateCoreBulkRows('students');
    restoreAncestorScrollTops(savedScrolls);
  }

  const adminCloudDirty = {
    announcements: true,
    materials: true,
    cancellations: true,
    students: true
  };

  function getAdminCancelScheduleDays(progOverride) {
    const p = progOverride || adminState.cancelProg || state.lang || 'tr';
    return p === 'en' ? SCHEDULE_DAYS_EN : SCHEDULE_DAYS_TR;
  }

  function toggleAdminCancelDatePicker(forceOpen) {
    const datePanel = document.getElementById('adminCancelDatePickerPanel');
    const dateBtn = document.getElementById('btnAdminCancelDateTrigger');
    if (!datePanel || !dateBtn) return;
    const wasOpen = !datePanel.classList.contains('hidden');
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : !wasOpen;
    datePanel.classList.toggle('hidden', !nextOpen);
    dateBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    const arrow = dateBtn.querySelector('.admin-picker-chevron') || dateBtn.querySelector('svg:last-child');
    if (arrow) arrow.style.transform = nextOpen ? 'rotate(180deg)' : '';
    if (nextOpen) {
      datePanel.classList.remove('admin-dropdown-enter');
      void datePanel.offsetWidth;
      datePanel.classList.add('admin-dropdown-enter');
      renderAdminCancelDateOptions(document.getElementById('adminCancelDateSearch')?.value || '', true);
      const listEl = document.getElementById('adminCancelDateOptions');
      if (listEl) listEl.scrollTop = 0;
    }
    if (wasOpen !== nextOpen) {
      window.__INONU_BACK_NAV__?.sync(nextOpen ? 'open' : 'close');
    }
  }

  function setAdminCancelSelectedDate(dateStr, animDir = 'none') {
    const dateInp = document.getElementById('adminCancelDateSelect');
    const dateLbl = document.getElementById('adminCancelDateLabel');
    const days = getAdminCancelScheduleDays();
    const match = days.find((d) => d.date === dateStr) || days[0];
    const finalDate = match ? match.date : (dateStr || '');
    adminState.cancelDate = finalDate;
    if (dateInp) dateInp.value = finalDate;
    if (dateLbl) {
      dateLbl.textContent = match
        ? `${match.date} • ${match.dayName}`
        : (finalDate || (state.lang === 'en' ? 'Select date...' : 'Tarih seç...'));
      if (animDir === 'next' || animDir === 'prev') {
        dateLbl.classList.remove('food-cal-label-next', 'food-cal-label-prev');
        void dateLbl.offsetWidth;
        dateLbl.classList.add(animDir === 'next' ? 'food-cal-label-next' : 'food-cal-label-prev');
      }
    }
  }

  function stepAdminCancelDate(delta) {
    const days = getAdminCancelScheduleDays();
    if (!days || days.length === 0) return;
    const curIdx = days.findIndex((d) => d.date === adminState.cancelDate);
    const safeIdx = curIdx >= 0 ? curIdx : 0;
    const nextIdx = (safeIdx + delta + days.length) % days.length;
    const nextDay = days[nextIdx];
    if (!nextDay) return;
    const dir = delta >= 0 ? 'next' : 'prev';
    toggleAdminCancelDatePicker(false);
    setAdminCancelSelectedDate(nextDay.date, dir);
    renderAdminCancelDaySlots(dir);
  }

  function renderAdminCancelDateOptions(query = '', forceRender = false) {
    const datePanel = document.getElementById('adminCancelDatePickerPanel');
    if (!forceRender && datePanel && datePanel.classList.contains('hidden')) return;
    const listEl = document.getElementById('adminCancelDateOptions');
    if (!listEl) return;
    const days = getAdminCancelScheduleDays();
    const curVal = adminState.cancelDate || '';
    const norm = String(query || '').trim().toLocaleLowerCase('tr-TR');
    const todayStr = getBestDefaultDate();

    let orderedDays = days;
    if (!norm) {
      const todayIdx = days.findIndex((d) => d.date === todayStr);
      if (todayIdx > 0) {
        orderedDays = [...days.slice(todayIdx), ...days.slice(0, todayIdx)];
      }
    }

    const filtered = norm
      ? orderedDays.filter((d) => {
          const hay = `${d.date} ${d.dayName} K${d.kurulNo} H${d.haftaNo} W${d.haftaNo} ${formatDateLong(d.date)}`.toLocaleLowerCase('tr-TR');
          return hay.includes(norm);
        })
      : orderedDays;

    listEl.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'text-[11px] text-slate-500 dark:text-slate-400 text-center py-3';
      empty.textContent = I18N[state.lang].searchNoResults;
      listEl.appendChild(empty);
      return;
    }

    const todayTag = state.lang === 'en' ? 'Today' : 'Bugün';
    const frag = document.createDocumentFragment();
    filtered.forEach((d) => {
      const isSel = d.date === curVal;
      const isTodayDate = d.date === todayStr;
      const cancelCount = (d.slots || []).reduce((acc, s) => acc + (getCancelledLessonInfo(s, adminState.cancelProg) ? 1 : 0), 0);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ios-press w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition ${
        isSel
          ? 'bg-rose-600 text-white shadow-xs'
          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-500/12'
      }`;
      btn.innerHTML = `
        <span class="truncate tabular-nums flex items-center gap-1.5 min-w-0">
          <span class="truncate">${escapeHtml(d.date)} • ${escapeHtml(d.dayName)}</span>
          ${isTodayDate ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0 ${isSel ? 'bg-white/20 text-white' : 'bg-blue-500/15 text-blue-600 dark:text-blue-400'}">${todayTag}</span>` : ''}
          ${cancelCount > 0 ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0 ${isSel ? 'bg-white/25 text-white' : 'bg-rose-500/15 text-rose-600 dark:text-rose-300'}">${cancelCount} iptal</span>` : ''}
        </span>
        <span class="text-[10px] font-bold shrink-0 ${isSel ? 'text-white/85' : 'text-slate-400 dark:text-slate-500'}">K${d.kurulNo}•${adminState.cancelProg === 'en' ? 'W' : 'H'}${d.haftaNo}</span>
      `;
      btn.addEventListener('click', () => {
        const oldIdx = days.findIndex((x) => x.date === adminState.cancelDate);
        const newIdx = days.findIndex((x) => x.date === d.date);
        const dir = oldIdx >= 0 && newIdx >= 0 && oldIdx !== newIdx ? (newIdx > oldIdx ? 'next' : 'prev') : 'next';
        setAdminCancelSelectedDate(d.date, dir);
        toggleAdminCancelDatePicker(false);
        renderAdminCancelDaySlots(dir);
      });
      frag.appendChild(btn);
    });
    listEl.appendChild(frag);
    if (!norm) listEl.scrollTop = 0;
  }

  function syncAdminCancelFormDefaults(animateSeg = true) {
    syncAdminSegmentedControl('adminCancelProgChips', 'adminCancelProgIndicator', 'data-cancel-prog', adminState.cancelProg === 'en' ? 'en' : 'tr', animateSeg);
    const days = getAdminCancelScheduleDays();
    const preferred = (adminState.cancelDate && days.some((d) => d.date === adminState.cancelDate))
      ? adminState.cancelDate
      : ((state.selectedDate && days.some((d) => d.date === state.selectedDate))
          ? state.selectedDate
          : (days[0] ? days[0].date : ''));
    setAdminCancelSelectedDate(preferred, 'none');
  }

  function renderAdminCancelDaySlots(slideDir = 'none') {
    const listEl = document.getElementById('adminCancelDaySlotsList');
    const countEl = document.getElementById('adminCancelDaySlotCount');
    if (!listEl) return;
    const isEn = state.lang === 'en';
    const prog = adminState.cancelProg === 'en' ? 'en' : 'tr';
    const days = getAdminCancelScheduleDays(prog);
    const dayObj = days.find((d) => d.date === adminState.cancelDate) || days[0];

    listEl.classList.remove('admin-slide-next', 'admin-slide-prev');
    listEl.innerHTML = '';

    if (slideDir === 'next' || slideDir === 'prev') {
      void listEl.offsetWidth;
      listEl.classList.add(slideDir === 'next' ? 'admin-slide-next' : 'admin-slide-prev');
    }

    if (!dayObj || !Array.isArray(dayObj.slots) || dayObj.slots.length === 0) {
      if (countEl) countEl.textContent = '';
      const allDayBtnEmpty = document.getElementById('btnAdminCancelAllDay');
      if (allDayBtnEmpty) allDayBtnEmpty.classList.add('hidden');
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-4 text-center text-xs text-slate-500 dark:text-slate-400 admin-card-reveal">${isEn ? 'No lessons on this date.' : 'Bu tarihte ders bulunamadı.'}</div>`;
      return;
    }

    const cancelledInDay = dayObj.slots.filter((s) => Boolean(getCancelledLessonInfo(s, prog))).length;
    if (countEl) {
      countEl.textContent = cancelledInDay > 0
        ? (isEn ? `${dayObj.slots.length} lessons · ${cancelledInDay} cancelled` : `${dayObj.slots.length} ders · ${cancelledInDay} iptal`)
        : (isEn ? `${dayObj.slots.length} lessons` : `${dayObj.slots.length} ders`);
    }
    const allDayBtn = document.getElementById('btnAdminCancelAllDay');
    if (allDayBtn) {
      const allCancelled = cancelledInDay >= dayObj.slots.length && dayObj.slots.length > 0;
      allDayBtn.classList.remove('hidden');
      allDayBtn.textContent = allCancelled
        ? (isEn ? 'Restore Full Day' : 'Tümünü Geri Al')
        : (isEn ? 'Cancel Full Day' : 'Tüm Günü İptal Et');
      allDayBtn.className = allCancelled
        ? 'ios-press min-h-[30px] px-3 py-1 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold transition'
        : 'ios-press min-h-[30px] px-3 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 text-[11px] font-bold transition';
    }

    const animKey = adminState.lastCancelAnimKey || '';
    const animType = adminState.lastCancelAnimType || '';

    const frag = document.createDocumentFragment();
    dayObj.slots.forEach((slot, idx) => {
      const cancelInfo = getCancelledLessonInfo(slot, prog);
      const isCancelled = Boolean(cancelInfo);
      const slotAnimKey = `${dayObj.date}_${slot.slotNo}_${prog}`;
      const isJustChanged = Boolean(animKey && animKey === slotAnimKey);

      const row = document.createElement('div');
      let animCls = 'admin-stagger-item';
      if (isJustChanged) {
        animCls = animType === 'cancel' ? 'admin-cancel-pop' : 'admin-restore-pop';
      } else if (animKey) {
        animCls = '';
      }
      row.className = `ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 transition-all duration-200 ${isCancelled ? 'slot-card-cancelled' : ''} ${animCls}`;
      if (animCls === 'admin-stagger-item') {
        row.style.setProperty('--admin-delay', `${Math.min(idx, 10) * 28}ms`);
      }

      const info = document.createElement('div');
      info.className = 'min-w-0 flex-1 space-y-0.5';
      const meta = document.createElement('div');
      meta.className = 'flex items-center gap-1.5 flex-wrap text-[10.5px] font-bold text-slate-500 dark:text-slate-400 tabular-nums';
      meta.innerHTML = `<span>${slot.slotNo}. ${isEn ? 'Hour' : 'Ders'}${slot.time ? ` · ${escapeHtml(slot.time)}` : ''}${slot.group ? ` · ${escapeHtml(slot.group.toUpperCase())}` : ''}</span>${isCancelled ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300">${isEn ? 'CANCELLED' : 'İPTAL'}</span>` : ''}`;
      const title = document.createElement('div');
      title.className = `text-xs sm:text-[13px] font-bold leading-snug transition-opacity ${isCancelled ? 'line-through opacity-75 text-slate-600 dark:text-slate-300' : 'text-slate-900 dark:text-white'}`;
      title.textContent = slot.title;
      info.appendChild(meta);
      info.appendChild(title);
      if (slot.instructor) {
        const inst = document.createElement('div');
        inst.className = 'text-[11px] text-slate-500 dark:text-slate-400 truncate';
        inst.textContent = slot.instructor;
        info.appendChild(inst);
      }
      if (isCancelled && cancelInfo.reason) {
        const rEl = document.createElement('div');
        rEl.className = 'text-[11px] font-semibold text-rose-600 dark:text-rose-300';
        rEl.textContent = cancelInfo.reason;
        info.appendChild(rEl);
      }

      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = isCancelled
        ? 'ios-press min-h-[36px] px-3.5 py-1.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-xs font-bold shrink-0 transition'
        : 'ios-press min-h-[36px] px-3.5 py-1.5 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 text-xs font-bold shrink-0 transition';
      actionBtn.textContent = isCancelled
        ? (isEn ? 'Restore' : 'Geri Al')
        : (isEn ? 'Cancel' : 'İptal Et');

      actionBtn.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        actionBtn.disabled = true;
        try {
          if (isCancelled && cancelInfo) {
            adminState.lastCancelAnimKey = slotAnimKey;
            adminState.lastCancelAnimType = 'restore';
            await api.deleteCancelledLesson(cancelInfo.id, secret === 'active' ? undefined : secret);
            const nextList = cancelledLessonsList.filter((x) => x.id !== cancelInfo.id);
            applyLoadedCancelledLessonsList(nextList);
            pushAdminHistory({
              label: isEn ? 'Lesson restored' : 'Ders geri alındı',
              sub: `${slot.title} (${dayObj.date} · ${slot.slotNo}.)`,
              undoType: 'restore_slot',
              undoData: { date: dayObj.date, slotNo: slot.slotNo, targetProg: prog, reason: cancelInfo.reason || '' }
            });
            showToast(isEn ? 'Lesson restored.' : 'Ders iptali kaldırıldı.');
          } else {
            adminState.lastCancelAnimKey = slotAnimKey;
            adminState.lastCancelAnimType = 'cancel';
            const reasonVal = (document.getElementById('adminCancelReasonInput')?.value || '').trim();
            const saved = await api.saveCancelledLesson({
              date: dayObj.date,
              slotNo: slot.slotNo,
              targetProg: prog,
              reason: reasonVal
            }, secret === 'active' ? undefined : secret);
            const nextList = [...cancelledLessonsList.filter((x) => x.id !== saved.id), saved];
            applyLoadedCancelledLessonsList(nextList);
            pushAdminHistory({
              label: isEn ? 'Lesson cancelled' : 'Ders iptal edildi',
              sub: `${slot.title} (${dayObj.date} · ${slot.slotNo}.)`,
              undoType: 'cancel_slot',
              undoData: { id: saved.id }
            });
            showToast(isEn ? 'Lesson marked as cancelled.' : 'Ders iptal edildi.');
          }
          setTimeout(() => {
            if (adminState.lastCancelAnimKey === slotAnimKey) {
              adminState.lastCancelAnimKey = '';
              adminState.lastCancelAnimType = '';
            }
          }, 520);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          adminState.lastCancelAnimKey = '';
          adminState.lastCancelAnimType = '';
          console.warn('Toggle cancel lesson error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          actionBtn.disabled = false;
        }
      });

      row.appendChild(info);
      row.appendChild(actionBtn);
      frag.appendChild(row);
    });
    listEl.appendChild(frag);
  }

  function renderAdminCancelledList(animateSeg = true) {
    const listEl = document.getElementById('adminCancelledList');
    const badgeEl = document.getElementById('adminCancelledCountBadge');
    if (!listEl) return;
    const savedScrolls = captureAncestorScrollTops(listEl);
    const isEn = state.lang === 'en';
    const filterProg = adminState.cancelListFilterProg || '';
    const cancelStatus = adminState.cancelStatusFilter || 'all';
    syncAdminSegmentedControl('adminCancelledListFilterChips', 'adminCancelledListFilterIndicator', 'data-cancel-list-filter', filterProg, animateSeg);
    document.querySelectorAll<HTMLButtonElement>('[data-cancel-status-filter]').forEach((b) => {
      b.classList.toggle('is-active', (b.getAttribute('data-cancel-status-filter') || 'all') === cancelStatus);
    });

    const source = Array.isArray(adminState.cancelledLessons) && adminState.cancelledLessons.length > 0
      ? adminState.cancelledLessons
      : (cancelledLessonsList || []);
    const todayDate = getTodayDateObj();
    const todayStartMs = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()).getTime();
    const filtered = source.filter((item) => {
      if (filterProg && item.targetProg !== filterProg) return false;
      if (cancelStatus !== 'all') {
        const dt = parseDMY(item.date);
        const itemMs = dt ? new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime() : todayStartMs;
        const isPast = itemMs < todayStartMs;
        if (cancelStatus === 'active' && isPast) return false;
        if (cancelStatus === 'expired' && !isPast) return false;
      }
      return true;
    });

    if (badgeEl) {
      badgeEl.textContent = String(filtered.length);
      badgeEl.classList.toggle('hidden', filtered.length === 0);
    }

    listEl.innerHTML = '';
    if (filtered.length === 0) {
      const emptyTxt =
        cancelStatus === 'expired'
          ? (isEn ? 'No past cancellations.' : 'Geçmiş ders iptali bulunmuyor.')
          : cancelStatus === 'active'
            ? (isEn ? 'No upcoming/current cancellations.' : 'Güncel ders iptali bulunmuyor.')
            : (isEn ? 'No cancelled lessons.' : 'İptal edilmiş ders bulunmuyor.');
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400 admin-card-reveal">${emptyTxt}</div>`;
      restoreAncestorScrollTops(savedScrolls);
      return;
    }

    const animKey = adminState.lastCancelAnimKey || '';
    const animType = adminState.lastCancelAnimType || '';

    const frag = document.createDocumentFragment();
    filtered.forEach((item, idx) => {
      const days = getAdminCancelScheduleDays(item.targetProg);
      const dayObj = days.find((d) => d.date === item.date);
      const slotObj = dayObj && Array.isArray(dayObj.slots) ? dayObj.slots.find((s) => Number(s.slotNo) === Number(item.slotNo)) : null;
      const itemKey = `${item.date}_${item.slotNo}_${item.targetProg}`;
      const isJustAdded = Boolean(animKey && animType === 'cancel' && animKey === itemKey);

      const row = document.createElement('div');
      row.className = `ios-pill-control slot-card-cancelled rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 ${isJustAdded ? 'admin-cancel-pop' : (animKey ? '' : 'admin-stagger-item')}`;
      row.dataset.bulkId = String(item.id || '');
      if (!isJustAdded && !animKey) {
        row.style.setProperty('--admin-delay', `${Math.min(idx, 10) * 28}ms`);
      }

      const info = document.createElement('div');
      info.className = 'min-w-0 flex-1 space-y-0.5';
      const top = document.createElement('div');
      top.className = 'flex items-center gap-1.5 flex-wrap';
      top.innerHTML = `
        <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-rose-500/18 text-rose-700 dark:text-rose-300 shrink-0">${escapeHtml(item.targetProg.toUpperCase())}</span>
        <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200 tabular-nums truncate">${escapeHtml(item.date)} · ${item.slotNo}. ${isEn ? 'Hour' : 'Ders'}${slotObj && slotObj.time ? ` (${escapeHtml(slotObj.time)})` : ''}</span>
      `;
      const title = document.createElement('div');
      title.className = 'text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white truncate';
      title.textContent = slotObj ? slotObj.title : `${item.slotNo}. ${isEn ? 'Lesson' : 'Ders'}`;
      info.appendChild(top);
      info.appendChild(title);
      if (item.reason) {
        const reasonEl = document.createElement('div');
        reasonEl.className = 'text-[11px] font-medium text-rose-700 dark:text-rose-300';
        reasonEl.textContent = item.reason;
        info.appendChild(reasonEl);
      }

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'ios-press min-h-[36px] px-3.5 py-1.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-xs font-bold shrink-0 transition';
      restoreBtn.textContent = isEn ? 'Restore' : 'Geri Al';
      restoreBtn.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        restoreBtn.disabled = true;
        row.classList.add('admin-row-exit');
        adminState.lastCancelAnimKey = itemKey;
        adminState.lastCancelAnimType = 'restore';
        try {
          await Promise.all([
            api.deleteCancelledLesson(item.id, secret === 'active' ? undefined : secret),
            new Promise((resolve) => setTimeout(resolve, 210))
          ]);
          const nextList = cancelledLessonsList.filter((x) => x.id !== item.id);
          applyLoadedCancelledLessonsList(nextList);
          pushAdminHistory({
            label: isEn ? 'Cancellation removed' : 'Ders iptali kaldırıldı',
            sub: `${item.date} · ${item.slotNo}. Ders (${item.targetProg.toUpperCase()})`,
            undoType: 'restore_slot',
            undoData: {
              date: item.date,
              slotNo: item.slotNo,
              targetProg: item.targetProg,
              reason: item.reason || ''
            }
          });
          showToast(isEn ? 'Lesson restored.' : 'Ders iptali kaldırıldı.');
          setTimeout(() => {
            if (adminState.lastCancelAnimKey === itemKey) {
              adminState.lastCancelAnimKey = '';
              adminState.lastCancelAnimType = '';
            }
          }, 520);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          row.classList.remove('admin-row-exit');
          adminState.lastCancelAnimKey = '';
          adminState.lastCancelAnimType = '';
          console.warn('Restore cancelled lesson error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          restoreBtn.disabled = false;
        }
      });

      row.appendChild(info);
      row.appendChild(restoreBtn);
      frag.appendChild(row);
    });
    listEl.appendChild(frag);
    decorateCoreBulkRows('cancellations');
    restoreAncestorScrollTops(savedScrolls);
  }

  function getAdminMatScheduleDays(progOverride) {
    const p = progOverride || adminState.matProg || state.lang || 'tr';
    return p === 'en' ? SCHEDULE_DAYS_EN : SCHEDULE_DAYS_TR;
  }

  function toggleAdminMatPicker(which, forceOpen) {
    const datePanel = document.getElementById('adminMatDatePickerPanel');
    const slotPanel = document.getElementById('adminMatSlotPickerPanel');
    const dateBtn = document.getElementById('btnAdminMatDateTrigger');
    const slotBtn = document.getElementById('btnAdminMatSlotTrigger');

    const setState = (panel, btn, open) => {
      if (!panel || !btn) return;
      panel.classList.toggle('hidden', !open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      const arrow = btn.querySelector('svg');
      if (arrow) arrow.style.transform = open ? 'rotate(180deg)' : '';
      if (open) {
        panel.classList.remove('admin-dropdown-enter');
        void panel.offsetWidth;
        panel.classList.add('admin-dropdown-enter');
      }
    };

    if (!which) {
      const anyWasOpen =
        Boolean(datePanel && !datePanel.classList.contains('hidden')) ||
        Boolean(slotPanel && !slotPanel.classList.contains('hidden'));
      setState(datePanel, dateBtn, false);
      setState(slotPanel, slotBtn, false);
      if (anyWasOpen) window.__INONU_BACK_NAV__?.sync('close');
      return;
    }

    if (which === 'date') {
      const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : (datePanel ? datePanel.classList.contains('hidden') : false);
      setState(slotPanel, slotBtn, false);
      setState(datePanel, dateBtn, nextOpen);
      if (nextOpen) {
        renderAdminMatDateOptions(document.getElementById('adminMatDateSearch')?.value || '', true);
        const listEl = document.getElementById('adminMatDateOptions');
        if (listEl) listEl.scrollTop = 0;
      }
      window.__INONU_BACK_NAV__?.sync(nextOpen ? 'open' : 'close');
      return;
    }

    if (which === 'slot') {
      const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : (slotPanel ? slotPanel.classList.contains('hidden') : false);
      setState(datePanel, dateBtn, false);
      setState(slotPanel, slotBtn, nextOpen);
      if (nextOpen) {
        populateAdminMatSlotSelect(
          document.getElementById('adminMatDateSelect')?.value || '',
          document.getElementById('adminMatSlotSelect')?.value || '1',
          true
        );
      }
      window.__INONU_BACK_NAV__?.sync(nextOpen ? 'open' : 'close');
    }
  }

  function setAdminMatSelectedDate(dateStr) {
    const dateInp = document.getElementById('adminMatDateSelect');
    const dateLbl = document.getElementById('adminMatDateLabel');
    const days = getAdminMatScheduleDays();
    const match = days.find((d) => d.date === dateStr);
    if (dateInp) dateInp.value = dateStr || '';
    if (dateLbl) {
      dateLbl.textContent = match ? `${match.date} • ${match.dayName}` : (dateStr || (state.lang === 'en' ? 'Select date...' : 'Tarih seç...'));
    }
  }

  function renderAdminMatDateOptions(query = '', forceRender = false) {
    const datePanel = document.getElementById('adminMatDatePickerPanel');
    if (!forceRender && datePanel && datePanel.classList.contains('hidden')) return;
    const listEl = document.getElementById('adminMatDateOptions');
    const dateInp = document.getElementById('adminMatDateSelect');
    if (!listEl) return;
    const days = getAdminMatScheduleDays();
    const curVal = dateInp ? dateInp.value : '';
    const norm = String(query || '').trim().toLocaleLowerCase('tr-TR');
    const todayStr = getBestDefaultDate();

    let orderedDays = days;
    if (!norm) {
      const todayIdx = days.findIndex((d) => d.date === todayStr);
      if (todayIdx > 0) {
        orderedDays = [...days.slice(todayIdx), ...days.slice(0, todayIdx)];
      }
    }

    const filtered = norm
      ? orderedDays.filter((d) => {
          const hay = `${d.date} ${d.dayName} K${d.kurulNo} H${d.haftaNo} W${d.haftaNo} ${formatDateLong(d.date)}`.toLocaleLowerCase('tr-TR');
          return hay.includes(norm);
        })
      : orderedDays;

    listEl.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'text-[11px] text-slate-500 dark:text-slate-400 text-center py-3';
      empty.textContent = I18N[state.lang].searchNoResults;
      listEl.appendChild(empty);
      return;
    }

    const todayTag = state.lang === 'en' ? 'Today' : 'Bugün';
    const frag = document.createDocumentFragment();
    filtered.forEach((d) => {
      const isSel = d.date === curVal;
      const isTodayDate = d.date === todayStr;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ios-press w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition ${
        isSel
          ? 'bg-blue-600 text-white shadow-xs'
          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-500/12'
      }`;
      btn.innerHTML = `
        <span class="truncate tabular-nums flex items-center gap-1.5 min-w-0">
          <span class="truncate">${escapeHtml(d.date)} • ${escapeHtml(d.dayName)}</span>
          ${isTodayDate ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0 ${isSel ? 'bg-white/20 text-white' : 'bg-blue-500/15 text-blue-600 dark:text-blue-400'}">${todayTag}</span>` : ''}
        </span>
        <span class="text-[10px] font-bold shrink-0 ${isSel ? 'text-white/85' : 'text-slate-400 dark:text-slate-500'}">K${d.kurulNo}•${adminState.matProg === 'en' ? 'W' : 'H'}${d.haftaNo}</span>
      `;
      btn.addEventListener('click', () => {
        adminState.matSlotLocked = false;
        setAdminMatSelectedDate(d.date);
        populateAdminMatSlotSelect(d.date, '1');
        toggleAdminMatPicker(null, false);
      });
      frag.appendChild(btn);
    });
    listEl.appendChild(frag);
    if (!norm) listEl.scrollTop = 0;
  }

  function populateAdminMatSlotSelect(dateStr, selectedSlotNo, forceRender = false) {
    const slotInp = document.getElementById('adminMatSlotSelect');
    const slotLbl = document.getElementById('adminMatSlotLabel');
    const slotPanel = document.getElementById('adminMatSlotPickerPanel');
    const slotOptsEl = document.getElementById('adminMatSlotOptions');
    const days = getAdminMatScheduleDays();
    const dayObj = days.find((d) => d.date === dateStr) || days[0];
    const slots = dayObj && Array.isArray(dayObj.slots) ? dayObj.slots : [];

    const items = slots.length > 0
      ? slots.map((s) => ({
          value: String(s.slotNo),
          title: String(s.title || ''),
          time: String(s.time || ''),
          label: `${s.slotNo}. Ders (${s.time}) • ${String(s.title || '').slice(0, 46)}`
        }))
      : Array.from({ length: 10 }, (_, idx) => ({
          value: String(idx + 1),
          title: `${idx + 1}. Ders`,
          time: '',
          label: `${idx + 1}. Ders`
        }));

    const targetVal = selectedSlotNo && items.some((x) => x.value === String(selectedSlotNo))
      ? String(selectedSlotNo)
      : (items[0] ? items[0].value : '1');
    const selectedItem = items.find((x) => x.value === targetVal) || items[0];

    if (slotInp) slotInp.value = targetVal;
    if (slotLbl) slotLbl.textContent = selectedItem ? selectedItem.label : `${targetVal}. Ders`;

    if (!slotOptsEl) return;
    if (!forceRender && slotPanel && slotPanel.classList.contains('hidden')) return;

    slotOptsEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    items.forEach((item) => {
      const isSel = item.value === targetVal;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ios-press w-full text-left px-3 py-2 rounded-xl text-xs transition flex items-start justify-between gap-2 ${
        isSel
          ? 'bg-blue-600 text-white shadow-xs'
          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-500/12'
      }`;
      btn.innerHTML = `
        <div class="min-w-0 flex-1">
          <div class="font-bold tabular-nums">${escapeHtml(item.value)}. Ders ${item.time ? `<span class="opacity-80 font-semibold">(${escapeHtml(item.time)})</span>` : ''}</div>
          ${item.title && item.title !== `${item.value}. Ders` ? `<div class="text-[11px] truncate ${isSel ? 'text-white/90' : 'text-slate-500 dark:text-slate-400'}">${escapeHtml(item.title)}</div>` : ''}
        </div>
        ${isSel ? '<span class="text-xs font-bold shrink-0">✓</span>' : ''}
      `;
      btn.addEventListener('click', () => {
        adminState.matSlotLocked = true;
        populateAdminMatSlotSelect(dateStr, item.value);
        toggleAdminMatPicker(null, false);
      });
      frag.appendChild(btn);
    });
    slotOptsEl.appendChild(frag);
  }

  function setAdminMatUploadProgress(visible, pct = 0, loadedBytes = 0, totalBytes = 0, statusLabel = '') {
    const wrap = document.getElementById('adminMatUploadProgressWrap');
    const bar = document.getElementById('adminMatUploadProgressBar');
    const pctEl = document.getElementById('adminMatUploadPctText');
    const statusEl = document.getElementById('adminMatUploadStatusText');
    if (!wrap) return;
    wrap.classList.toggle('hidden', !visible);
    if (bar) bar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
    if (statusEl) {
      if (statusLabel) {
        statusEl.textContent = statusLabel;
      } else if (totalBytes > 0) {
        statusEl.textContent = `Yükleniyor (${formatPdfBytesLabel(loadedBytes)} / ${formatPdfBytesLabel(totalBytes)})`;
      } else {
        statusEl.textContent = 'Yükleniyor...';
      }
    }
  }

  function deriveCleanTitleFromPdfFileName(fileName) {
    return String(fileName || '')
      .replace(/\.pdf$/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s*-\s*/g, ' - ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'Ders Notu';
  }

  function updateAdminMatQueueRowStatus(itemId, status, pct = 0) {
    const listEl = document.getElementById('adminMatQueueList');
    if (!listEl) return;
    const badge = listEl.querySelector<HTMLElement>(`[data-queue-status-id="${itemId}"]`);
    if (!badge) return;
    if (status === 'done') {
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0';
      badge.textContent = '✓ Yüklendi';
    } else if (status === 'uploading') {
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap shrink-0';
      badge.textContent = `%${Math.round(pct)}`;
    } else if (status === 'error') {
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400 whitespace-nowrap shrink-0';
      badge.textContent = 'Hata';
    } else {
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/12 text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0';
      badge.textContent = 'Bekliyor';
    }
  }

  function renderAdminMatQueue(isUploading = false) {
    const wrap = document.getElementById('adminMatQueueWrap');
    const summaryEl = document.getElementById('adminMatQueueSummary');
    const listEl = document.getElementById('adminMatQueueList');
    const clearBtn = document.getElementById('btnAdminMatClearQueue') as HTMLButtonElement | null;
    if (!wrap || !listEl) return;

    const queue = Array.isArray(adminState.matFileQueue) ? adminState.matFileQueue : [];
    const showQueue = adminState.matMode !== 'url' && !adminState.editingMatId && queue.length >= 2;
    wrap.classList.toggle('hidden', !showQueue);
    if (!showQueue) {
      listEl.innerHTML = '';
      return;
    }

    const totalSize = queue.reduce((acc, q) => acc + (Number(q.size) || 0), 0);
    if (summaryEl) {
      summaryEl.textContent = `${queue.length} PDF sıraya alındı (${formatPdfBytesLabel(totalSize)})`;
    }
    if (clearBtn) {
      clearBtn.disabled = isUploading;
      clearBtn.classList.toggle('opacity-40', isUploading);
    }

    listEl.innerHTML = '';
    queue.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'ios-pill-control rounded-xl px-2.5 py-2 flex items-center gap-2';
      const statusText = item.status === 'done'
        ? '✓ Yüklendi'
        : item.status === 'uploading'
          ? `%${Math.round(item.pct || 0)}`
          : item.status === 'error'
            ? 'Hata'
            : 'Bekliyor';
      const statusCls = item.status === 'done'
        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0'
        : item.status === 'uploading'
          ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap shrink-0'
          : item.status === 'error'
            ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400 whitespace-nowrap shrink-0'
            : 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/12 text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0';

      row.innerHTML = `
        <span class="text-[10.5px] font-bold text-slate-400 tabular-nums shrink-0 w-4 text-center">${idx + 1}.</span>
        <div class="min-w-0 flex-1 space-y-0.5">
          <input type="text" maxlength="120" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" value="${escapeHtml(item.title)}" ${isUploading || item.status === 'done' ? 'disabled' : ''} class="queue-title-input w-full bg-transparent text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-blue-500/50 rounded px-1 -mx-1" placeholder="PDF başlığı">
          <div class="text-[10px] text-slate-400 dark:text-slate-500 truncate tabular-nums">${escapeHtml(item.file.name)} · ${formatPdfBytesLabel(item.size)}</div>
        </div>
        <span data-queue-status-id="${escapeHtml(item.id)}" class="${statusCls}">${statusText}</span>
        <button type="button" class="btn-remove-queue-item ios-press w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 text-xs font-bold shrink-0 transition${isUploading ? ' hidden' : ''}" aria-label="Listeden çıkar">✕</button>
      `;

      const titleInp = row.querySelector<HTMLInputElement>('.queue-title-input');
      if (titleInp) {
        titleInp.addEventListener('input', () => {
          item.title = titleInp.value;
        });
      }
      const removeBtn = row.querySelector<HTMLButtonElement>('.btn-remove-queue-item');
      if (removeBtn) {
        removeBtn.addEventListener('click', () => {
          adminState.matFileQueue = adminState.matFileQueue.filter((q) => q.id !== item.id);
          if (adminState.matFileQueue.length === 1) {
            const single = adminState.matFileQueue[0];
            adminState.matFileQueue = [];
            adminState.matFileObj = single.file;
            adminState.matFileName = single.file.name;
            adminState.matFileSize = single.size;
            const mainTitleEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
            if (mainTitleEl) mainTitleEl.value = single.title || deriveCleanTitleFromPdfFileName(single.file.name);
          }
          syncAdminMaterialModeUI(false);
        });
      }
      listEl.appendChild(row);
    });
  }

  function syncAdminMaterialModeUI(animateSeg = true) {
    const isFile = adminState.matMode !== 'url';
    const queue = Array.isArray(adminState.matFileQueue) ? adminState.matFileQueue : [];
    const isMultiQueue = isFile && !adminState.editingMatId && queue.length >= 2;
    const fileWrap = document.getElementById('adminMatFileWrap');
    const urlWrap = document.getElementById('adminMatUrlWrap');
    const fileLabel = document.getElementById('adminMatFileLabel');
    const fileInputEl = document.getElementById('adminMatFileInput') as HTMLInputElement | null;
    const titleInputEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
    const heading = document.getElementById('adminMatFormHeading');
    const cancelBtn = document.getElementById('btnAdminMatCancelEdit');
    const submitBtn = document.getElementById('btnAdminMatSubmit');
    syncAdminSegmentedControl('adminMatProgChips', 'adminMatProgIndicator', 'data-mat-prog', adminState.matProg === 'en' ? 'en' : 'tr', animateSeg);
    syncAdminSegmentedControl('adminMatModeBar', 'adminMatModeIndicator', 'data-mat-mode', isFile ? 'file' : 'url', animateSeg);
    if (fileInputEl) {
      fileInputEl.multiple = !adminState.editingMatId;
    }
    if (titleInputEl) {
      titleInputEl.classList.toggle('hidden', isMultiQueue);
    }
    if (fileWrap) {
      const wasHidden = fileWrap.classList.contains('hidden');
      fileWrap.classList.toggle('hidden', !isFile);
      if (isFile && wasHidden && animateSeg) {
        fileWrap.classList.remove('admin-card-reveal');
        void fileWrap.offsetWidth;
        fileWrap.classList.add('admin-card-reveal');
      }
    }
    if (urlWrap) {
      const wasHidden = urlWrap.classList.contains('hidden');
      urlWrap.classList.toggle('hidden', isFile);
      if (!isFile && wasHidden && animateSeg) {
        urlWrap.classList.remove('admin-card-reveal');
        void urlWrap.offsetWidth;
        urlWrap.classList.add('admin-card-reveal');
      }
    }
    if (fileLabel) {
      if (isMultiQueue) {
        const totalBytes = queue.reduce((acc, q) => acc + (Number(q.size) || 0), 0);
        fileLabel.textContent = `${queue.length} PDF seçildi (${formatPdfBytesLabel(totalBytes)}) · + Daha ekle`;
      } else if (adminState.matFileName) {
        const sizeTxt = adminState.matFileSize > 0 ? ` (${formatPdfBytesLabel(adminState.matFileSize)})` : '';
        fileLabel.textContent = `Seçili PDF: ${adminState.matFileName}${sizeTxt}`;
      } else {
        fileLabel.textContent = adminState.editingMatId
          ? 'Cihazdan yeni PDF dosyası seç (maks. 50 MB)...'
          : 'Cihazdan 1 veya birden fazla PDF seç (maks. 50 MB)...';
      }
    }
    if (heading) {
      heading.textContent = adminState.editingMatId ? 'Ders PDF\'ini Güncelle' : 'Ders Notu / PDF Ekle';
    }
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !adminState.editingMatId);
    if (submitBtn) {
      if (adminState.editingMatId) {
        submitBtn.textContent = 'PDF Değişikliklerini Kaydet';
      } else if (isMultiQueue) {
        const pendingCount = queue.filter((q) => q.status !== 'done').length;
        submitBtn.textContent = `${pendingCount > 0 ? pendingCount : queue.length} PDF'i Sırayla Yükle`;
      } else {
        submitBtn.textContent = 'PDF Materyalini Kaydet';
      }
    }
    renderAdminMatQueue(false);
  }

  function syncAdminMaterialFormDefaults() {
    const dateSel = document.getElementById('adminMatDateSelect');
    if (!dateSel) return;
    if (adminState.matProg !== 'tr' && adminState.matProg !== 'en') {
      adminState.matProg = state.lang === 'en' ? 'en' : 'tr';
    }
    const days = getAdminMatScheduleDays();
    const prevDate = adminState.editingMatId ? dateSel.value : '';
    const targetDate =
      (prevDate && days.some((d) => d.date === prevDate) ? prevDate : '') ||
      (state.selectedDate && days.some((d) => d.date === state.selectedDate) ? state.selectedDate : '') ||
      (dateSel.value && days.some((d) => d.date === dateSel.value) ? dateSel.value : '') ||
      (days[0] ? days[0].date : '');
    setAdminMatSelectedDate(targetDate);
    renderAdminMatDateOptions(document.getElementById('adminMatDateSearch')?.value || '');
    const slotSel = document.getElementById('adminMatSlotSelect');
    populateAdminMatSlotSelect(targetDate, slotSel ? slotSel.value : '1');
    syncAdminMaterialModeUI(false);
  }

  function captureAncestorScrollTops(el) {
    const saved = [];
    let cur = el ? el.parentElement : null;
    while (cur && cur !== document.body) {
      if (cur.scrollTop > 0) {
        saved.push({ node: cur, top: cur.scrollTop });
      }
      if (cur.id === 'adminModalCard' || cur.id === 'adminModal') break;
      cur = cur.parentElement;
    }
    return saved;
  }

  function restoreAncestorScrollTops(saved) {
    if (!Array.isArray(saved) || saved.length === 0) return;
    for (const entry of saved) {
      if (entry.node) entry.node.scrollTop = entry.top;
    }
    requestAnimationFrame(() => {
      for (const entry of saved) {
        if (entry.node) entry.node.scrollTop = entry.top;
      }
    });
  }

  function renderAdminMaterialsList(animateSeg = true) {
    const listEl = document.getElementById('adminMaterialsList');
    if (!listEl) return;
    const savedScrolls = captureAncestorScrollTops(listEl);
    listEl.innerHTML = '';
    const filterProg = adminState.matListFilterProg || '';
    syncAdminSegmentedControl('adminMatListFilterChips', 'adminMatListFilterIndicator', 'data-mat-list-filter', filterProg, animateSeg);
    const allMats = adminState.materials || [];
    const mats = filterProg
      ? allMats.filter((m) => (m.targetProg || '') === filterProg)
      : allMats;
    if (mats.length === 0) {
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400 admin-card-reveal">Bu filtre için eklenmiş ders PDF'i yok.</div>`;
      restoreAncestorScrollTops(savedScrolls);
      return;
    }
    const delIdleCls = 'btn-del-mat ios-press min-h-[34px] px-3 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-xs font-semibold whitespace-nowrap shrink-0 transition';
    const delArmedCls = 'btn-del-mat ios-press min-h-[34px] px-3.5 py-1 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold whitespace-nowrap shrink-0 transition';

    const syncDeleteArmVisuals = (armedId: string) => {
      listEl.querySelectorAll<HTMLElement>('.admin-mat-row').forEach((itemRow) => {
        const isArmed = Boolean(armedId) && itemRow.dataset.matId === armedId;
        const normalActions = itemRow.querySelector<HTMLElement>('.mat-normal-actions');
        const cancelDelBtn = itemRow.querySelector<HTMLElement>('.btn-cancel-del-mat');
        const rowDelBtn = itemRow.querySelector<HTMLButtonElement>('.btn-del-mat');
        if (normalActions) normalActions.classList.toggle('hidden', isArmed);
        if (cancelDelBtn) cancelDelBtn.classList.toggle('hidden', !isArmed);
        if (rowDelBtn) {
          rowDelBtn.textContent = isArmed ? 'Emin misin?' : 'Sil';
          rowDelBtn.className = isArmed ? delArmedCls : delIdleCls;
        }
      });
    };

    mats.forEach((mat, idx) => {
      const progDays = mat.targetProg === 'en' ? SCHEDULE_DAYS_EN : (mat.targetProg === 'tr' ? SCHEDULE_DAYS_TR : getScheduleDays());
      const dayMatch = progDays.find((d) => d.date === mat.date);
      const slotMatch = dayMatch && Array.isArray(dayMatch.slots) ? dayMatch.slots.find((s) => s.slotNo === mat.slotNo) : null;
      const lessonInfo = slotMatch ? slotMatch.title : '';
      const isFile = Boolean(mat.pdfData) || Number(mat.chunkCount) > 0 || mat.sourceType === 'chunks' || mat.sourceType === 'file' || mat.sourceType === 'server' || (typeof mat.pdfUrl === 'string' && mat.pdfUrl.startsWith('/api/lesson-pdf/'));
      const sizeLabel = typeof mat.fileSize === 'number' && mat.fileSize > 0 ? formatPdfBytesLabel(mat.fileSize) : '';
      const progText = mat.targetProg === 'en' ? 'EN' : (mat.targetProg === 'tr' ? 'TR' : 'TR/EN');
      const subInfo = isFile
        ? `${mat.pdfName || mat.title || 'ders.pdf'}${sizeLabel ? ` · ${sizeLabel}` : ''}`
        : mat.pdfUrl;
      const isConfirming = adminState.deleteConfirmMatId === mat.id;

      const row = document.createElement('div');
      row.className = 'admin-mat-row ios-pill-control rounded-2xl px-3.5 py-3 flex flex-col gap-2.5 admin-stagger-item';
      row.dataset.matId = String(mat.id || '');
      row.dataset.bulkId = String(mat.id || '');
      row.style.setProperty('--admin-delay', `${Math.min(idx, 10) * 28}ms`);
      row.innerHTML = `
        <div class="min-w-0 w-full space-y-0.5">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0 ${isFile ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300' : 'bg-blue-500/15 text-blue-600 dark:text-blue-400'}">${isFile ? 'PDF' : 'URL'}</span>
            <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">${progText} · ${escapeHtml(mat.date)} · ${mat.slotNo}. Ders</span>
          </div>
          <h5 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(mat.title)}</h5>
          ${lessonInfo ? `<p class="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">${escapeHtml(lessonInfo)}</p>` : ''}
          <p class="text-[11px] text-slate-400 dark:text-slate-500 truncate">${escapeHtml(subInfo)}</p>
        </div>
        <div class="w-full flex items-center justify-end gap-1.5 flex-wrap pt-2 border-t border-slate-200/50 dark:border-slate-800/70">
          <div class="mat-normal-actions flex items-center gap-1.5 flex-wrap${isConfirming ? ' hidden' : ''}">
            <button type="button" class="btn-preview-mat ios-press min-h-[34px] px-3 py-1 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 text-xs font-semibold whitespace-nowrap shrink-0 transition">Önizle</button>
            <button type="button" class="btn-view-mat ios-press min-h-[34px] px-3 py-1 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-xs font-semibold whitespace-nowrap shrink-0 transition">İndir</button>
            <button type="button" class="btn-edit-mat ios-press min-h-[34px] px-3 py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 text-blue-600 dark:text-blue-400 text-xs font-semibold whitespace-nowrap shrink-0 transition">Düzenle</button>
          </div>
          <button type="button" class="btn-cancel-del-mat ios-press min-h-[34px] px-3 py-1 rounded-full ios-pill-control text-slate-600 dark:text-slate-300 text-xs font-semibold whitespace-nowrap shrink-0 transition${isConfirming ? '' : ' hidden'}">Vazgeç</button>
          <button type="button" class="${isConfirming ? delArmedCls : delIdleCls}" data-mat-id="${escapeHtml(mat.id)}">${isConfirming ? 'Emin misin?' : 'Sil'}</button>
        </div>
      `;
      row.querySelector('.btn-preview-mat').addEventListener('click', () => {
        void previewLessonMaterial(mat);
      });
      row.querySelector('.btn-view-mat').addEventListener('click', () => {
        openOrDownloadLessonMaterial(mat);
      });
      row.querySelector('.btn-edit-mat').addEventListener('click', () => {
        adminState.editingMatId = mat.id;
        adminState.matSlotLocked = true;
        adminState.matProg = mat.targetProg === 'en' ? 'en' : 'tr';
        adminState.matMode = isFile ? 'file' : 'url';
        adminState.matFileObj = null;
        adminState.matFileQueue = [];
        adminState.matFileData = mat.pdfData || '';
        adminState.matFileSize = mat.fileSize || 0;
        adminState.matExistingUrl = isFile && mat.pdfUrl ? mat.pdfUrl : '';
        adminState.matExistingChunkCount = Number(mat.chunkCount) || 0;
        adminState.matFileName = mat.pdfName || (isFile ? `${mat.title}.pdf` : '');
        syncAdminMaterialFormDefaults();
        setAdminMatSelectedDate(mat.date);
        renderAdminMatDateOptions(document.getElementById('adminMatDateSearch')?.value || '');
        populateAdminMatSlotSelect(mat.date, mat.slotNo);
        toggleAdminMatPicker(null, false);
        const titleEl = document.getElementById('adminMatTitleInput');
        const urlEl = document.getElementById('adminMatUrlInput');
        if (titleEl) titleEl.value = mat.title || '';
        if (urlEl) urlEl.value = !isFile ? (mat.pdfUrl || '') : '';
        setAdminMatUploadProgress(false);
        syncAdminMaterialModeUI();
        const formEl = document.getElementById('adminMaterialForm');
        if (formEl && typeof formEl.scrollIntoView === 'function') {
          formEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
      row.querySelector('.btn-cancel-del-mat')?.addEventListener('click', () => {
        adminState.deleteConfirmMatId = '';
        syncDeleteArmVisuals('');
      });
      const delBtn = row.querySelector('.btn-del-mat');
      delBtn.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        if (adminState.deleteConfirmMatId !== mat.id) {
          adminState.deleteConfirmMatId = mat.id;
          // Update confirmation state in-place without rebuilding DOM so scroll never jumps and buttons never collide
          syncDeleteArmVisuals(mat.id);
          return;
        }
        adminState.deleteConfirmMatId = '';
        const prevMats = Array.isArray(adminState.materials) ? [...adminState.materials] : [];
        row.classList.add('admin-row-exit');
        setTimeout(() => {
          adminState.materials = prevMats.filter((m) => m.id !== mat.id);
          applyLoadedLessonMaterialsList(adminState.materials);
          renderAdminMaterialsList(false);
          syncAdminHubSummary();
        }, 200);
        showToast('Ders PDF\'i silindi');
        try {
          await api.deleteLessonMaterial(mat.id, secret === 'active' ? undefined : secret, mat.pdfUrl || '');
          recordAdminCloudAudit(
            'material',
            "Ders PDF'i silindi",
            `${mat.date || ''} · ${mat.slotNo}. Ders (${(mat.targetProg || 'tr').toUpperCase()}) — ${mat.title || mat.id}`
          );
        } catch (err) {
          adminState.materials = prevMats;
          applyLoadedLessonMaterialsList(prevMats);
          renderAdminMaterialsList(false);
          console.warn('Lesson material delete error:', err);
          showToast('Silme başarısız oldu');
        }
      });
      listEl.appendChild(row);
    });
    decorateCoreBulkRows('materials');
    restoreAncestorScrollTops(savedScrolls);
  }

  async function refreshAdminCloudData(scope = 'all', options = {}) {
    const api = window.__INONU_AUTH__;
    const session = getActiveAuthSession();
    const icon = document.getElementById('iconAdminRefresh');
    if (!api || !session || (!session.isAdmin && !session.isProgramAdmin)) {
      if (scope === 'all' || scope === 'announcements') renderAdminAnnouncementsList();
      if (scope === 'all' || scope === 'materials') renderAdminMaterialsList();
      if (scope === 'all' || scope === 'cancellations') {
        renderAdminCancelDaySlots();
        renderAdminCancelledList();
      }
      if (scope === 'all' || scope === 'students') renderAdminStudentsList();
      return;
    }
    if ((session.isAdmin || session.isProgramAdmin) && session.adminSecret && typeof api.setAdminWriteSecret === 'function') {
      api.setAdminWriteSecret(session.adminSecret);
    }
    if (options && options.markAllDirty) {
      adminCloudDirty.announcements = true;
      adminCloudDirty.materials = true;
      adminCloudDirty.cancellations = true;
      adminCloudDirty.students = true;
    }
    const wantAnn = scope === 'all' || scope === 'announcements';
    const wantMat = scope === 'all' || scope === 'materials';
    const wantCan = scope === 'all' || scope === 'cancellations';
    const wantStu = (scope === 'all' || scope === 'students') && session.isAdmin;
    const wantAccess = session.isAdmin && (scope === 'all' || scope === 'students' || (options && options.includeAccess));

    if (icon) icon.classList.add('animate-spin-ios');
    try {
      const [anns, mats, cancels, exams, students, accessSettings] = await Promise.all([
        wantAnn ? api.listAllAnnouncements().catch((err) => { console.warn('Admin announcements load failed:', err); return null; }) : Promise.resolve(null),
        wantMat ? api.loadAllLessonMaterials().catch((err) => { console.warn('Admin materials load failed:', err); return null; }) : Promise.resolve(null),
        wantCan && typeof api.loadCancelledLessons === 'function'
          ? api.loadCancelledLessons().catch((err) => { console.warn('Admin cancelled lessons load failed:', err); return null; })
          : Promise.resolve(null),
        (scope === 'all' || scope === 'exams') && typeof api.loadExamCountdowns === 'function'
          ? api.loadExamCountdowns().catch(() => null)
          : Promise.resolve(null),
        wantStu ? api.loadAllAdminStudents(session.adminSecret || undefined).catch((err) => { console.warn('Admin students load failed:', err); return null; }) : Promise.resolve(null),
        wantAccess && typeof api.loadSiteAccessSettings === 'function'
          ? api.loadSiteAccessSettings().catch(() => null)
          : Promise.resolve(null)
      ]);
      if (accessSettings && typeof accessSettings === 'object') {
        applySiteAccessSettings(accessSettings);
      }
      if (Array.isArray(anns)) {
        adminState.announcements = anns;
        adminCloudDirty.announcements = false;
        renderAdminAnnouncementsList();
      }
      if (Array.isArray(mats)) {
        adminState.materials = mats;
        adminCloudDirty.materials = false;
        applyLoadedLessonMaterialsList(mats);
        renderAdminMaterialsList();
      }
      if (Array.isArray(cancels)) {
        adminState.cancelledLessons = cancels;
        adminCloudDirty.cancellations = false;
        applyLoadedCancelledLessonsList(cancels);
      }
      if (Array.isArray(exams)) {
        applyLoadedExamCountdownsList(exams);
      }
      if (Array.isArray(students)) {
        adminState.students = students;
        adminCloudDirty.students = false;
        renderAdminStudentsList();
      }
      syncAdminHubSummary();
      syncAdminUnlockBarUI();
      window.dispatchEvent(new CustomEvent('inonu-admin-data-loaded'));
    } finally {
      if (icon) icon.classList.remove('animate-spin-ios');
    }
  }

  function openAdminModal() {
    const session = getActiveAuthSession();
    if (!session || (!session.isAdmin && !session.isProgramAdmin)) return;
    if (session.adminSecret && window.__INONU_AUTH__ && typeof window.__INONU_AUTH__.setAdminWriteSecret === 'function') {
      window.__INONU_AUTH__.setAdminWriteSecret(session.adminSecret);
    }
    const cardEl = document.getElementById('adminModalCard');
    if (cardEl) {
      cardEl.classList.remove('is-dragging', 'is-snapping-back');
      cardEl.style.transform = '';
    }
    const overlayEl = document.getElementById('adminModal');
    if (overlayEl) overlayEl.style.backgroundColor = '';

    (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
    adminCloudDirty.announcements = true;
    adminCloudDirty.materials = true;
    adminCloudDirty.cancellations = true;
    adminCloudDirty.students = true;
    const lockedProg = session.programAdminLockedProg || '';
    adminState.cancelProg = lockedProg || (state.lang === 'en' ? 'en' : 'tr');
    if (lockedProg) {
      adminState.annTargetProg = lockedProg;
      adminState.annListFilter = lockedProg;
      adminState.matProg = lockedProg;
      adminState.matListFilterProg = lockedProg;
      adminState.cancelListFilterProg = lockedProg;
      adminState.examProg = lockedProg;
    }
    toggleAdminMatPicker(null, false);
    toggleAdminCancelDatePicker(false);
    const sFilterEl = document.getElementById('adminStudentFilterInput');
    const sClearBtn = document.getElementById('btnClearAdminStudentFilter');
    if (sClearBtn) sClearBtn.classList.toggle('hidden', !String(sFilterEl?.value || '').trim());
    syncAdminModalLanguageUI();
    syncAdminAddStudentChips();
    switchAdminTab('hub', false);
    openAnimatedModal(overlayEl, cardEl, () => {
      const sb = document.getElementById('adminModalScrollBody');
      const hubTop = adminTabScrollPositions[adminState.activeTab || 'hub'] || 0;
      if (sb && Math.abs(sb.scrollTop - hubTop) > 2) {
        sb.scrollTop = hubTop;
      }
      syncAllAdminSegmentedIndicators(false);
      (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
    });
    const sbNow = document.getElementById('adminModalScrollBody');
    const hubTopNow = adminTabScrollPositions[adminState.activeTab || 'hub'] || 0;
    if (sbNow) sbNow.scrollTop = hubTopNow;
    bindCoreBulkControls();
    requestAnimationFrame(() => syncAllAdminSegmentedIndicators(false));
    (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
    void refreshAdminCloudData('all', { includeAccess: true });
  }

  function closeAdminModal() {
    const scrollBody = document.getElementById('adminModalScrollBody');
    const overlayEl = document.getElementById('adminModal');
    if (scrollBody && overlayEl && !overlayEl.classList.contains('hidden')) {
      const activeKey = adminState.activeTab || 'hub';
      adminTabScrollPositions[activeKey] = scrollBody.scrollTop;
      if (activeKey === 'students') {
        adminStudentsSubScrollPositions[adminState.studentsSubTab || 'roster'] = scrollBody.scrollTop;
      }
    }
    (window as any).__INONU_ADMIN_CMD__?.close?.(true);
    exitCoreBulkMode(false);
    hideAdminBulkBar(undefined, true);
    syncAdminPwdFormFieldState(false);
    const cardEl = document.getElementById('adminModalCard');
    if (cardEl) {
      cardEl.classList.remove('is-dragging', 'is-snapping-back');
      cardEl.style.transform = '';
    }
    if (overlayEl) overlayEl.style.backgroundColor = '';
    closeAnimatedModal(overlayEl, cardEl);
  }

  // ==================== BOOTSTRAP ====================
  onDomReady(() => {
    applyPalette(state.palette, false);
    applyGlassDensity(state.glassDensity, false);
    applyCardDensity(state.cardDensity, false);
    applyPdfClickMode(state.pdfClickMode, false);
    applyTheme();
    try { localStorage.removeItem(STORE_KEY + 'navViewState'); } catch (e) {}
    const savedNav = loadSessionStore('navViewState', null);
    const scheduleDays = getScheduleDays();
    const restoredTab = (savedNav && typeof savedNav.activeTab === 'string' && VALID_NAV_TABS.has(savedNav.activeTab))
      ? savedNav.activeTab
      : 'daily';
    const restoredDate = (savedNav && typeof savedNav.selectedDate === 'string' && scheduleDays.some((d) => d.date === savedNav.selectedDate))
      ? savedNav.selectedDate
      : getBestDefaultDate();
    state.selectedDate = restoredDate;
    if (savedNav && typeof savedNav === 'object') {
      if (savedNav.weeklyFilterKurul === 'all' || savedNav.weeklyFilterKurul === '1' || savedNav.weeklyFilterKurul === '2') {
        state.weeklyFilterKurul = savedNav.weeklyFilterKurul;
      }
      if (typeof savedNav.weeklySelectedWeekKey === 'string' && savedNav.weeklySelectedWeekKey) {
        state.weeklySelectedWeekKey = savedNav.weeklySelectedWeekKey;
      }
      if (typeof savedNav.foodDateISO === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(savedNav.foodDateISO)) {
        state.foodDateISO = savedNav.foodDateISO;
      }
      if (savedNav.foodViewMode === 'weekly' || savedNav.foodViewMode === 'daily') {
        state.foodViewMode = savedNav.foodViewMode;
      }
      if (typeof savedNav.searchQuery === 'string' && savedNav.searchQuery) {
        const qInp = document.getElementById('inputSearchQuery');
        if (qInp) qInp.value = savedNav.searchQuery;
      }
    }
    applyLanguageUI();

    const appHeaderEl = document.getElementById('appHeader');
    const syncHeaderSpacer = () => {};
    const scheduleLayoutResync = () => {
      syncHeaderSpacer();
      updateHeaderScrollState();
      updateTabIndicator(state.activeTab, false);
      requestAnimationFrame(() => {
        syncHeaderSpacer();
        updateTabIndicator(state.activeTab, false);
      });
    };
    scheduleLayoutResync();
    setTimeout(scheduleLayoutResync, 80);
    setTimeout(scheduleLayoutResync, 300);
    if (typeof ResizeObserver !== 'undefined' && appHeaderEl) {
      new ResizeObserver(syncHeaderSpacer).observe(appHeaderEl);
    }
    window.addEventListener('scroll', updateHeaderScrollState, { passive: true });
    let headerResizeRaf = 0;
    window.addEventListener('resize', () => {
      if (headerResizeRaf) return;
      headerResizeRaf = requestAnimationFrame(() => {
        headerResizeRaf = 0;
        syncHeaderSpacer();
        updateHeaderScrollState();
        syncCardDensityUI(false);
      });
    }, { passive: true });
    window.addEventListener('load', scheduleLayoutResync);
    window.addEventListener('pageshow', scheduleLayoutResync);
    window.addEventListener('orientationchange', () => {
      setTimeout(scheduleLayoutResync, 120);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncHeaderSpacer, { passive: true });
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(scheduleLayoutResync);
    }

    setInterval(() => {
      if (document.hidden) return;
      updateHeaderClock();
    }, 60000);

    document.getElementById('btnLangTr').addEventListener('click', () => setLanguage('tr'));
    document.getElementById('btnLangEn').addEventListener('click', () => setLanguage('en'));
    const btnAuthLangTr = document.getElementById('btnAuthLangTr');
    const btnAuthLangEn = document.getElementById('btnAuthLangEn');
    if (btnAuthLangTr) btnAuthLangTr.addEventListener('click', () => setLanguage('tr'));
    if (btnAuthLangEn) btnAuthLangEn.addEventListener('click', () => setLanguage('en'));

    setupDockInteractiveDrag();
    setupCarouselScrollIndicator();
    setupFoodCarouselScrollIndicator();
    setupDailyCalSwipe();

    // Hide fixed bottom dock ONLY while virtual keyboard is actually open + keep modals keyboard-aware across iOS & Android
    (() => {
      const navEl = document.getElementById('appNav');
      let lastWidth = window.innerWidth;
      let baseViewportHeight = window.innerHeight;
      let wasKeyboardOpen = false;
      const isEditable = (el) => Boolean(
        el && el.tagName && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !/^(checkbox|radio|file|button|submit|reset)$/i.test(el.type || '')))
      );
      const isElementVisible = (el) => Boolean(el && el.isConnected && !el.closest('.hidden') && el.getClientRects().length > 0);
      const detectKeyboardOpen = (editableFocused) => {
        const vv = window.visualViewport;
        const winH = window.innerHeight;
        const vvh = vv ? Math.round(vv.height) : winH;
        if (Math.abs(window.innerWidth - lastWidth) > 40) {
          lastWidth = window.innerWidth;
          baseViewportHeight = Math.max(winH, vvh);
        } else if (!editableFocused || vvh > baseViewportHeight) {
          baseViewportHeight = Math.max(winH, vvh);
        }
        const kbInset = vv ? Math.max(0, Math.round(winH - vv.height - vv.offsetTop)) : 0;
        const heightDrop = baseViewportHeight - vvh > 110;
        const keyboardOpen = Boolean(editableFocused && (kbInset > 60 || heightDrop));
        return { keyboardOpen };
      };
      const syncKeyboardDock = () => {
        const activeEl = document.activeElement as HTMLElement | null;
        const editableFocused = isEditable(activeEl) && isElementVisible(activeEl);
        const { keyboardOpen } = detectKeyboardOpen(editableFocused);
        // When Android hardware Back or keyboard-hide dismisses keyboard without blurring input, blur cleanly so dock always returns
        if (wasKeyboardOpen && !keyboardOpen && editableFocused && activeEl && activeEl.closest && activeEl.closest('#appMain')) {
          activeEl.blur();
        }
        wasKeyboardOpen = keyboardOpen;
        if (!navEl) return;
        navEl.classList.toggle('is-keyboard-open', keyboardOpen);
      };
      let kbDockRaf = 0;
      const scheduleKeyboardDockSync = () => {
        if (kbDockRaf) return;
        kbDockRaf = requestAnimationFrame(() => {
          kbDockRaf = 0;
          syncKeyboardDock();
        });
      };
      document.addEventListener('focusin', (e) => {
        syncKeyboardDock();
        const target = e.target as HTMLElement | null;
        const isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        if (isTouch && target && isEditable(target) && target.closest('.ios-safe-modal, .fb-card, .pdf-arch-card, #adminModalCard')) {
          setTimeout(() => {
            if (document.activeElement === target && typeof target.scrollIntoView === 'function') {
              target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
          }, 220);
        }
      }, { passive: true });
      document.addEventListener('focusout', () => setTimeout(syncKeyboardDock, 36), { passive: true });
      window.addEventListener('resize', scheduleKeyboardDockSync, { passive: true });
      window.addEventListener('orientationchange', () => setTimeout(syncKeyboardDock, 150), { passive: true });
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleKeyboardDockSync, { passive: true });
        window.visualViewport.addEventListener('scroll', scheduleKeyboardDockSync, { passive: true });
      }
      // iOS-style tap outside main inputs dismisses lingering focus & restores bottom dock
      document.addEventListener('pointerdown', (e) => {
        const activeEl = document.activeElement as HTMLElement | null;
        if (!activeEl || !isEditable(activeEl) || !activeEl.closest || !activeEl.closest('#appMain')) return;
        const target = e.target as HTMLElement | null;
        if (target && target.closest && target.closest('input, textarea, select, label, #btnClearSearch, #btnCancelSearch, .cs-slot')) return;
        activeEl.blur();
        if (navEl) navEl.classList.remove('is-keyboard-open');
      }, { passive: true });
      // Native iOS tap-top-header-to-scroll-to-top
      const appHeader = document.getElementById('appHeader');
      if (appHeader) {
        appHeader.addEventListener('click', (e) => {
          const target = e.target as HTMLElement | null;
          if (target && target.closest && target.closest('button, a, input, select')) return;
          if (window.scrollY > 12) {
            triggerHaptic('selection');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        });
      }
      syncKeyboardDock();
    })();

    // Global subtle micro-haptics on interactive taps (capture phase so DOM re-renders don't cancel bubbling; zero buzz on scroll/drag)
    document.addEventListener('click', (e) => {
      if (!e.isTrusted || !state.hapticsEnabled) return;
      const rawTarget = e.target;
      if (!rawTarget || !rawTarget.closest) return;
      if (rawTarget.id === 'iosHapticSwitchLabel' || rawTarget.id === 'iosHapticSwitchInput') return;
      const target = rawTarget.closest('button:not(:disabled), a[href], [role="button"]:not([aria-disabled="true"]), [role="switch"], .ios-press, .group-chip, .food-cal-day, .palette-card, .week-day-btn, .food-day-btn, summary');
      if (!target) return;
      if (
        target.id === 'btnToggleHaptics' ||
        target.id === 'btnAppearanceLight' ||
        target.id === 'btnAppearanceDark' ||
        target.id === 'btnCardDensityComfortable' ||
        target.id === 'btnCardDensityCompact' ||
        target.hasAttribute('data-palette-choice')
      ) {
        return;
      }
      triggerHaptic('light');
    }, true);

    const btnOpenSettingsMenu = document.getElementById('btnOpenSettingsMenu');
    if (btnOpenSettingsMenu) {
      btnOpenSettingsMenu.addEventListener('click', () => {
        triggerHaptic('tick');
        toggleSettingsMenu();
      });
    }
    const btnCloseSettingsMenu = document.getElementById('btnCloseSettingsMenu');
    if (btnCloseSettingsMenu) {
      btnCloseSettingsMenu.addEventListener('click', () => {
        triggerHaptic('tick');
        closeSettingsMenu();
      });
    }
    const settingsMenuModalEl = document.getElementById('settingsMenuModal');
    if (settingsMenuModalEl) {
      settingsMenuModalEl.addEventListener('click', (e) => {
        if (e.target && !e.target.closest('#settingsMenuCard')) {
          closeSettingsMenu();
        }
      });
    }

    const btnAppearanceLight = document.getElementById('btnAppearanceLight');
    const btnAppearanceDark = document.getElementById('btnAppearanceDark');
    if (btnAppearanceLight) {
      btnAppearanceLight.addEventListener('click', () => {
        if (state.darkMode) {
          state.darkMode = false;
          triggerHaptic('medium');
          applyTheme(true);
        }
      });
    }
    if (btnAppearanceDark) {
      btnAppearanceDark.addEventListener('click', () => {
        if (!state.darkMode) {
          state.darkMode = true;
          triggerHaptic('medium');
          applyTheme(true);
        }
      });
    }

    const btnToggleHaptics = document.getElementById('btnToggleHaptics');
    if (btnToggleHaptics) {
      btnToggleHaptics.addEventListener('click', () => {
        state.hapticsEnabled = !state.hapticsEnabled;
        saveStore('hapticsEnabled', state.hapticsEnabled);
        syncSettingsMenuUI(false);
        if (state.hapticsEnabled) {
          triggerHaptic('medium', true);
        }
        const loc = I18N[state.lang];
        showToast(state.hapticsEnabled ? loc.hapticsEnabledToast : loc.hapticsDisabledToast);
      });
    }

    const btnClearPdfCache = document.getElementById('btnClearPdfCache');
    if (btnClearPdfCache) {
      btnClearPdfCache.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        if (!api || typeof api.clearLessonPdfCache !== 'function') return;
        btnClearPdfCache.disabled = true;
        triggerHaptic('medium');
        await api.clearLessonPdfCache();
        cachedPdfIds = new Set();
        cachedPdfStats = { count: 0, totalBytes: 0 };
        renderPdfCacheSettingsRow();
        invalidateScheduleRenderCache();
        runWithStaggerSuppressed(() => {
          if (state.activeTab === 'daily') renderDailyView();
          if (state.activeTab === 'weekly') renderWeeklyView();
        });
        showToast(I18N[state.lang].settingsPdfCacheClearedToast);
      });
    }

    const btnClosePaletteModal = document.getElementById('btnClosePaletteModal');
    if (btnClosePaletteModal) btnClosePaletteModal.addEventListener('click', closePaletteModal);
    const paletteModalEl = document.getElementById('paletteModal');
    if (paletteModalEl) {
      paletteModalEl.addEventListener('click', (e) => {
        if (e.target.id === 'paletteModal') closePaletteModal();
      });
    }
    const btnSettingsPaletteToggle = document.getElementById('btnSettingsPaletteToggle');
    if (btnSettingsPaletteToggle) {
      btnSettingsPaletteToggle.addEventListener('click', () => {
        const acc = document.getElementById('settingsPaletteAccordion');
        const nextOpen = !acc?.classList.contains('is-open');
        setSettingsPaletteAccordionOpen(nextOpen);
        triggerHaptic('selection');
      });
    }
    document.querySelectorAll('[data-palette-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const choice = normalizePaletteKey(btn.getAttribute('data-palette-choice'));
        triggerHaptic('medium');
        applyPalette(choice, true);
        const loc = I18N[state.lang];
        const pName = (loc.paletteNames && loc.paletteNames[choice]) || choice;
        showToast(loc.paletteChangedToast(pName));
      });
    });

    const glassSlider = document.getElementById('glassDensitySlider') as HTMLInputElement | null;
    if (glassSlider) {
      glassSlider.addEventListener('input', () => {
        const nextLevel = normalizeGlassDensity(glassSlider.value);
        triggerHaptic('selection');
        applyGlassDensity(nextLevel, true);
      });
    }
    document.querySelectorAll('[data-glass-stop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = btn.getAttribute('data-glass-stop');
        const nextLevel = normalizeGlassDensity(idx);
        triggerHaptic('selection');
        applyGlassDensity(nextLevel, true);
      });
    });

    const btnCardComf = document.getElementById('btnCardDensityComfortable');
    const btnCardComp = document.getElementById('btnCardDensityCompact');
    if (btnCardComf) {
      btnCardComf.addEventListener('click', () => {
        if (state.cardDensity !== 'comfortable') {
          triggerHaptic('selection');
          applyCardDensity('comfortable', true);
          showToast(I18N[state.lang].settingsDensityToast('comfortable'));
        }
      });
    }
    if (btnCardComp) {
      btnCardComp.addEventListener('click', () => {
        if (state.cardDensity !== 'compact') {
          triggerHaptic('selection');
          applyCardDensity('compact', true);
          showToast(I18N[state.lang].settingsDensityToast('compact'));
        }
      });
    }

    const btnPdfModePrev = document.getElementById('btnPdfModePreview');
    const btnPdfModeDl = document.getElementById('btnPdfModeDownload');
    if (btnPdfModePrev) {
      btnPdfModePrev.addEventListener('click', () => {
        if (normalizePdfClickMode(state.pdfClickMode) !== 'preview') {
          triggerHaptic('selection');
          applyPdfClickMode('preview', true);
          showToast(state.lang === 'en' ? 'PDFs will preview without downloading' : 'PDF\'ler indirilmeden önizlenecek');
        }
      });
    }
    if (btnPdfModeDl) {
      btnPdfModeDl.addEventListener('click', () => {
        if (normalizePdfClickMode(state.pdfClickMode) !== 'download') {
          triggerHaptic('selection');
          applyPdfClickMode('download', true);
          showToast(state.lang === 'en' ? 'PDFs will download directly' : 'PDF\'ler doğrudan indirilecek');
        }
      });
    }

    const authInputEl = document.getElementById('authStudentIdInput');
    const authPwdInputEl = document.getElementById('authAdminPasswordInput');
    const btnToggleAdminPwdVis = document.getElementById('btnToggleAdminPwdVis');
    const btnAuthBackToId = document.getElementById('btnAuthBackToId');
    const authFormEl = document.getElementById('authLoginForm');
    if (authInputEl) {
      authInputEl.addEventListener('input', () => {
        const digitsOnly = authInputEl.value.replace(/\D+/g, '').slice(0, 11);
        if (authInputEl.value !== digitsOnly) {
          authInputEl.value = digitsOnly;
        }
        clearAuthError();
      });
    }
    if (btnAuthBackToId) {
      btnAuthBackToId.addEventListener('click', () => {
        const prevId = authPendingAdminId;
        clearAuthError();
        setAuthLoginStep('id', prevId);
      });
    }
    if (btnToggleAdminPwdVis && authPwdInputEl) {
      btnToggleAdminPwdVis.addEventListener('click', () => {
        const isPwd = authPwdInputEl.type === 'password';
        authPwdInputEl.type = isPwd ? 'text' : 'password';
        const eyeOpen = document.getElementById('iconPwdEyeOpen');
        const eyeClosed = document.getElementById('iconPwdEyeClosed');
        if (eyeOpen) eyeOpen.classList.toggle('hidden', isPwd);
        if (eyeClosed) eyeClosed.classList.toggle('hidden', !isPwd);
      });
    }
    if (authPwdInputEl) {
      authPwdInputEl.addEventListener('input', clearAuthError);
    }

    if (authFormEl) {
      authFormEl.addEventListener('submit', async (e) => {
        e.preventDefault();
        const loc = I18N[state.lang];
        const secApi = (window as any).__INONU_ADMIN_SECURITY__;
        const bfStatus = secApi?.getBruteForceStatus?.();
        if (bfStatus?.locked) {
          secApi?.syncBruteForceUI?.();
          return;
        }
        const api = window.__INONU_AUTH__;
        if (!api || typeof api.verifyStudentId !== 'function') {
          showAuthError(loc.authErrSystem);
          return;
        }

        const raw = authLoginStep === 'password'
          ? (authPendingAdminId || (authInputEl ? authInputEl.value : ''))
          : (authInputEl ? authInputEl.value : '');
        const cleaned = api.normalizeStudentId(raw);
        if (!cleaned) {
          setAuthLoginStep('id');
          showAuthError(loc.authErrEmpty);
          if (authInputEl) authInputEl.focus();
          return;
        }
        if (!/^01\d{9}$/.test(cleaned)) {
          setAuthLoginStep('id');
          showAuthError(loc.authErrFormat);
          if (authInputEl) authInputEl.focus();
          return;
        }

        const isAdminAttempt = typeof api.isAdminStudentId === 'function'
          ? api.isAdminStudentId(cleaned)
          : cleaned === '01260102038';
        const candHash = !isAdminAttempt && typeof api.hashStudentId === 'function'
          ? api.hashStudentId(cleaned)
          : '';
        const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
        const progAdminRole = (!isAdminAttempt && candHash)
          ? (liveExtras?.getProgramAdminRoleForHash?.(candHash) || null)
          : null;
        const isProgramAdminAttempt = Boolean(progAdminRole && progAdminRole.isProgramAdmin);

        // Step 1 -> Step 2 transition for Super Admin or TR/EN Program Admin ID
        if ((isAdminAttempt || isProgramAdminAttempt) && authLoginStep === 'id') {
          clearAuthError();
          setAuthLoginStep(
            'password',
            cleaned,
            isAdminAttempt ? 'admin' : 'program-admin',
            isProgramAdminAttempt ? (progAdminRole?.progs || []) : []
          );
          return;
        }

        const submitBtn = document.getElementById('btnAuthSubmit') as HTMLButtonElement | null;
        if (submitBtn) submitBtn.disabled = true;

        let verifiedAdminSecret = '';
        let verifiedAdminPwdVal = '';
        let verifiedProgramAdmin = false;
        let verifiedProgramAdminPwdSig = '';
        let verifiedProgramAdminSecret = '';
        try {
          if (isAdminAttempt) {
            const pwdVal = authPwdInputEl ? authPwdInputEl.value : '';
            verifiedAdminPwdVal = pwdVal;
            if (!pwdVal) {
              showAuthError(loc.authErrAdminPwdRequired);
              if (authPwdInputEl) authPwdInputEl.focus();
              return;
            }
            let pwdOk = false;
            if (typeof api.verifyAndUnlockAdmin === 'function') {
              const unlockRes = await api.verifyAndUnlockAdmin(pwdVal);
              pwdOk = Boolean(unlockRes && unlockRes.ok);
              verifiedAdminSecret = (unlockRes && unlockRes.writeSecret) || '';
            } else if (typeof api.verifyAdminPassword === 'function') {
              pwdOk = await api.verifyAdminPassword(pwdVal);
            }
            if (!pwdOk) {
              if (secApi?.recordFailedAdminAttempt) {
                secApi.recordFailedAdminAttempt({
                  role: 'admin',
                  idLast4: cleaned.slice(-4),
                  source: 'login',
                });
              } else {
                void reportHoneypotAttempt({ attemptedRole: 'admin', attemptedIdLast4: cleaned.slice(-4) });
              }
              const failRes = secApi?.recordLoginFailure?.();
              if (failRes?.lockedNow) {
                clearAuthError();
              } else {
                const remTxt = failRes && typeof failRes.remainingAttempts === 'number'
                  ? (state.lang === 'en'
                      ? ` (${failRes.remainingAttempts} tries left)`
                      : ` (Kalan deneme: ${failRes.remainingAttempts})`)
                  : '';
                showAuthError(`${loc.authErrAdminPwdWrong}${remTxt}`);
              }
              if (authPwdInputEl) {
                authPwdInputEl.value = '';
                if (!failRes?.lockedNow) authPwdInputEl.focus();
              }
              return;
            }
          } else if (isProgramAdminAttempt) {
            const pwdVal = authPwdInputEl ? authPwdInputEl.value : '';
            if (!pwdVal) {
              showAuthError(state.lang === 'en' ? 'Please enter your admin password.' : 'Lütfen admin şifresini girin.');
              if (authPwdInputEl) authPwdInputEl.focus();
              return;
            }
            const paRes = typeof liveExtras?.verifyProgramAdminPassword === 'function'
              ? await liveExtras.verifyProgramAdminPassword(candHash, pwdVal)
              : { ok: false, noPasswordSet: true, pwdSig: '' };
            if (paRes?.noPasswordSet) {
              showAuthError(
                state.lang === 'en'
                  ? 'No admin password has been set for this program yet. Ask the manager to set one.'
                  : 'Bu program için henüz admin şifresi tanımlanmamış. Yönetici ayarlarından şifre belirlenmelidir.'
              );
              return;
            }
            if (!paRes?.ok) {
              if (secApi?.recordFailedAdminAttempt) {
                secApi.recordFailedAdminAttempt({
                  role: 'program_admin',
                  idLast4: cleaned.slice(-4),
                  source: 'login',
                });
              } else {
                void reportHoneypotAttempt({ attemptedRole: 'program_admin', attemptedIdLast4: cleaned.slice(-4) });
              }
              const failRes = secApi?.recordLoginFailure?.();
              if (failRes?.lockedNow) {
                clearAuthError();
              } else {
                const remTxt = failRes && typeof failRes.remainingAttempts === 'number'
                  ? (state.lang === 'en'
                      ? ` (${failRes.remainingAttempts} tries left)`
                      : ` (Kalan deneme: ${failRes.remainingAttempts})`)
                  : '';
                showAuthError(`${state.lang === 'en' ? 'Incorrect admin password.' : 'Admin şifresi hatalı.'}${remTxt}`);
              }
              if (authPwdInputEl) {
                authPwdInputEl.value = '';
                if (!failRes?.lockedNow) authPwdInputEl.focus();
              }
              return;
            }
            verifiedProgramAdmin = true;
            verifiedProgramAdminPwdSig = String(paRes.pwdSig || '');
            verifiedProgramAdminSecret = (typeof paRes.writeSecret === 'string' && /^[a-f0-9]{64}$/.test(paRes.writeSecret))
              ? paRes.writeSecret.toLowerCase()
              : '';
          }

          let match = null;
          let loginDeniedReason = 'not_found';
          if (typeof api.checkStudentLoginStatus === 'function') {
            const statusRes = await api.checkStudentLoginStatus(cleaned);
            if (statusRes && statusRes.ok) {
              match = statusRes.match;
            } else {
              loginDeniedReason = (statusRes && statusRes.reason) || 'not_found';
            }
          } else if (typeof api.lookupStudentWithCloud === 'function') {
            match = await api.lookupStudentWithCloud(cleaned);
          } else {
            match = api.verifyStudentId(cleaned);
          }
          if (!match) {
            const failRes = secApi?.recordLoginFailure?.();
            if (failRes?.lockedNow) {
              clearAuthError();
            } else if (loginDeniedReason === 'inactive') {
              showAuthError(loc.authErrAccountInactive);
            } else {
              const remTxt = failRes && typeof failRes.remainingAttempts === 'number'
                ? (state.lang === 'en'
                    ? ` (${failRes.remainingAttempts} tries left)`
                    : ` (Kalan deneme: ${failRes.remainingAttempts})`)
                : '';
              showAuthError(`${loc.authErrDenied}${remTxt}`);
            }
            if (authInputEl && !failRes?.lockedNow) authInputEl.focus();
            return;
          }
          secApi?.clearBruteForce?.();

          const cloudKey = typeof api.deriveCloudDocId === 'function'
            ? await api.deriveCloudDocId(cleaned).catch(() => '')
            : '';

          if (match.prog === 'tr' || match.prog === 'en') {
            state.lang = match.prog;
            saveStore('lang', state.lang);
          }

          const localPrefs = getStudentPrefs(match.hash);
          const hasLocalMbu = Object.prototype.hasOwnProperty.call(localPrefs, 'myMbuGroup');
          state.myMbuGroup = hasLocalMbu && typeof localPrefs.myMbuGroup === 'string'
            ? localPrefs.myMbuGroup
            : (match.group || '');
          const defaultMatchLab = state.lang === 'en'
            ? ''
            : (typeof match.labGroup === 'string' && match.labGroup
                ? normalizeLabGroupValue(match.labGroup)
                : getDefaultLabGroupForHash(match.hash));
          const hasLocalLab = Object.prototype.hasOwnProperty.call(localPrefs, 'myLabGroup') && typeof localPrefs.myLabGroup === 'string';
          state.myLabGroup = state.lang === 'en'
            ? ''
            : (hasLocalLab
                ? upgradeLegacyLabGroupForHash(match.hash, localPrefs.myLabGroup)
                : defaultMatchLab);
          state.otherGroupMode = localPrefs.otherGroupMode === 'hide' ? 'hide' : 'dim';

          let cloudPromise = null;
          let resolvedCloudPrefs = undefined;
          let loginCloudApplied = false;
          if (cloudKey && typeof api.loadCloudStudentPrefs === 'function') {
            cloudPromise = api.loadCloudStudentPrefs(match.hash, cloudKey, { force: true }).catch(() => undefined);
            try {
              resolvedCloudPrefs = await Promise.race([
                cloudPromise,
                new Promise((resolve) => setTimeout(() => resolve(undefined), 3000))
              ]);
              if (resolvedCloudPrefs && typeof resolvedCloudPrefs === 'object') {
                const localTs = sanitizeStudentPrefsTs(localPrefs && localPrefs.updatedAtMs);
                const cloudTs = sanitizeStudentPrefsTs(resolvedCloudPrefs.updatedAtMs);
                const cloudBeatsLocal =
                  (cloudTs > 0 && cloudTs >= localTs) ||
                  (localTs === 0 && (!state.myLabGroup || Boolean(resolvedCloudPrefs.myLabGroup)));
                if (cloudBeatsLocal) {
                  loginCloudApplied = true;
                  state.myMbuGroup = typeof resolvedCloudPrefs.myMbuGroup === 'string'
                    ? resolvedCloudPrefs.myMbuGroup
                    : (match.group || '');
                  const hasCloudLab = typeof resolvedCloudPrefs.myLabGroup === 'string';
                  const cloudLabNorm = hasCloudLab
                    ? upgradeLegacyLabGroupForHash(match.hash, resolvedCloudPrefs.myLabGroup)
                    : '';
                  state.myLabGroup = cloudTs > 0 && hasCloudLab ? cloudLabNorm : (cloudLabNorm || defaultMatchLab);
                  state.otherGroupMode = resolvedCloudPrefs.otherGroupMode === 'hide' ? 'hide' : 'dim';
                  if (resolvedCloudPrefs.lang === 'tr' || resolvedCloudPrefs.lang === 'en') {
                    state.lang = resolvedCloudPrefs.lang;
                    saveStore('lang', state.lang);
                  }
                  saveLocalStudentPrefs(match.hash, {
                    myMbuGroup: state.myMbuGroup,
                    myLabGroup: state.myLabGroup,
                    otherGroupMode: state.otherGroupMode,
                    lang: state.lang,
                    updatedAtMs: cloudTs || Date.now()
                  });
                }
              }
            } catch (err) {}
          }

          saveStore('myMbuGroup', state.myMbuGroup);
          saveStore('myLabGroup', state.myLabGroup);
          saveStore('otherGroupMode', state.otherGroupMode);
          saveStore('authSession', {
            hash: match.hash,
            cloudKey,
            last4: match.last4,
            group: match.group,
            prog: match.prog,
            name: match.name,
            source: match.source === 'custom' ? 'custom' : 'allowlist',
            isAdmin: Boolean(isAdminAttempt || match.isAdmin),
            adminSecret: (isAdminAttempt && verifiedAdminSecret)
              ? verifiedAdminSecret
              : (verifiedProgramAdmin && verifiedProgramAdminSecret)
                ? verifiedProgramAdminSecret
                : '',
            programAdminVerified: verifiedProgramAdmin,
            programAdminPwdSig: verifiedProgramAdminPwdSig,
            at: Date.now()
          });
          if (verifiedProgramAdmin && verifiedProgramAdminSecret && typeof api.setAdminWriteSecret === 'function') {
            api.setAdminWriteSecret(verifiedProgramAdminSecret);
          }
          void ensureStudentSessionToken(true);
          if (isAdminAttempt && verifiedAdminPwdVal) {
            storeAdminPasswordCredential(verifiedAdminPwdVal);
          }
          (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
          cloudStartupSyncDoneForHash = match.hash;

          if (resolvedCloudPrefs === null || (resolvedCloudPrefs && !loginCloudApplied)) {
            if (hasNonEmptyGroupOrDisplayPrefs()) {
              saveCurrentStudentPrefs(true);
            }
          } else if (resolvedCloudPrefs === undefined && cloudPromise) {
            cloudPromise.then((lateCloudPrefs) => {
              if (lateCloudPrefs && typeof lateCloudPrefs === 'object') {
                applySyncedCloudPrefs(match.hash, lateCloudPrefs);
              } else if (lateCloudPrefs === null && hasNonEmptyGroupOrDisplayPrefs()) {
                saveCurrentStudentPrefs(true);
              }
            });
          }

          clearAuthError();
          if (authInputEl) authInputEl.value = '';
          if (authPwdInputEl) authPwdInputEl.value = '';
          setAuthLoginStep('id');
          closeAuthModal(true);
          syncSiteAccessGateUI();
          syncActiveStudentAccountWatch();
          syncStudentPrefsCloudSubscription();
          refreshAllVisibleTabsAfterAuthChange();
          void refreshDailyAnnouncements(true);
          void refreshLessonMaterials(true);
          showToast(I18N[state.lang].authWelcomeToast(match.group, match.name));
        } finally {
          const isStillLocked = Boolean((window as any).__INONU_ADMIN_SECURITY__?.getBruteForceStatus?.()?.locked);
          if (submitBtn && !isStillLocked) submitBtn.disabled = false;
        }
      });
    }

    const handleAuthActionClick = () => {
      if (getActiveAuthSession()) {
        cloudStartupSyncDoneForHash = '';
        signOutStudent();
      } else {
        openAuthModal(false);
      }
    };
    const btnAuthActionInfo = document.getElementById('btnAuthActionInfo');
    if (btnAuthActionInfo) {
      btnAuthActionInfo.addEventListener('click', handleAuthActionClick);
    }
    const btnAuthActionDaily = document.getElementById('btnAuthActionDaily');
    if (btnAuthActionDaily) {
      btnAuthActionDaily.addEventListener('click', handleAuthActionClick);
    }
    const btnCloseAuthModal = document.getElementById('btnCloseAuthModal');
    if (btnCloseAuthModal) {
      btnCloseAuthModal.addEventListener('click', () => closeAuthModal());
    }
    const authGateOverlay = document.getElementById('authGate');
    if (authGateOverlay) {
      authGateOverlay.addEventListener('click', (e) => {
        if (e.target.id === 'authGate') closeAuthModal();
      });
    }

    const jumpToday = () => {
      state.selectedDate = getBestDefaultDate();
      switchTab('daily');
    };

    document.getElementById('btnJumpTodayTop').addEventListener('click', jumpToday);
    document.getElementById('btnBannerToday').addEventListener('click', jumpToday);
    document.getElementById('btnBannerTomorrow').addEventListener('click', () => {
      state.selectedDate = getTomorrowTargetDate();
      switchTab('daily');
    });

    const btnDailyDatePicker = document.getElementById('btnDailyDatePicker');
    if (btnDailyDatePicker) btnDailyDatePicker.addEventListener('click', openDailyDateModal);
    const btnCloseDailyDateModal = document.getElementById('btnCloseDailyDateModal');
    if (btnCloseDailyDateModal) btnCloseDailyDateModal.addEventListener('click', closeDailyDateModal);
    const dailyDateModalEl = document.getElementById('dailyDateModal');
    if (dailyDateModalEl) {
      dailyDateModalEl.addEventListener('click', (e) => {
        if (e.target.id === 'dailyDateModal') closeDailyDateModal();
      });
    }
    const btnDailyCalPrevMonth = document.getElementById('btnDailyCalPrevMonth');
    if (btnDailyCalPrevMonth) btnDailyCalPrevMonth.addEventListener('click', () => stepDailyCalMonth(-1));
    const btnDailyCalNextMonth = document.getElementById('btnDailyCalNextMonth');
    if (btnDailyCalNextMonth) btnDailyCalNextMonth.addEventListener('click', () => stepDailyCalMonth(1));
    const btnDailyCalJumpToday = document.getElementById('btnDailyCalJumpToday');
    if (btnDailyCalJumpToday) {
      btnDailyCalJumpToday.addEventListener('click', () => {
        state.selectedDate = getBestDefaultDate();
        closeDailyDateModal();
        renderDailyView();
      });
    }
    [1, 2, 3, 4, 5].forEach((kNo) => {
      const jumpBtn = document.getElementById(`btnDailyCalJumpK${kNo}`);
      if (jumpBtn) {
        jumpBtn.addEventListener('click', () => {
          const firstK = getScheduleDays().find((d) => Number(d.kurulNo) === kNo);
          if (firstK) {
            focusDailyCalDateInModal(firstK.date, kNo);
          }
        });
      }
    });

    document.getElementById('btnExportDayIcs').addEventListener('click', () => {
      const dayObj = getScheduleDays().find((d) => d.date === state.selectedDate);
      if (dayObj) {
        const { visibleSlots } = filterSlotsForGroupPreference(dayObj.slots);
        exportSlotsToIcs(visibleSlots, `inonu-tip-${dayObj.date}-${state.lang}.ics`);
      }
    });

    document.getElementById('btnExportWeekIcs').addEventListener('click', () => {
      const weekDays = getScheduleDays().filter((d) => `${d.kurulNo}-${d.haftaNo}` === state.weeklySelectedWeekKey);
      const weekSlots = filterSlotsForGroupPreference(weekDays.flatMap((d) => d.slots)).visibleSlots;
      if (weekSlots.length > 0) {
        exportSlotsToIcs(weekSlots, `inonu-tip-hafta-${state.weeklySelectedWeekKey}-${state.lang}.ics`);
      }
    });

    const refreshActiveScheduleViews = () => {
      updateGroupFilterButtonUI();
      syncGroupModalUI();
      if (state.activeTab === 'daily') renderDailyView();
      if (state.activeTab === 'weekly') renderWeeklyView();
      if (state.activeTab === 'search') renderSearchView();
    };

    document.getElementById('btnOpenGroupModal').addEventListener('click', openGroupModal);
    document.getElementById('btnCloseGroupModal').addEventListener('click', closeGroupModal);
    document.getElementById('btnDoneGroupModal').addEventListener('click', closeGroupModal);
    document.getElementById('groupModal').addEventListener('click', (e) => {
      if (e.target.id === 'groupModal') closeGroupModal();
    });
    document.querySelectorAll('[data-mbu-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.myMbuGroup = btn.getAttribute('data-mbu-group') || '';
        saveStore('myMbuGroup', state.myMbuGroup);
        saveCurrentStudentPrefs(true);
        invalidateScheduleRenderCache();
        refreshActiveScheduleViews();
      });
    });
    document.querySelectorAll('[data-lab-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.myLabGroup = btn.getAttribute('data-lab-group') || '';
        saveStore('myLabGroup', state.myLabGroup);
        try {
          const s = getActiveAuthSession();
          if (s && s.hash) localStorage.setItem(`${STORE_KEY}labSubMigrated_v1_${s.hash}`, '1');
        } catch (e) {}
        saveCurrentStudentPrefs(true);
        invalidateScheduleRenderCache();
        refreshActiveScheduleViews();
      });
    });
    document.querySelectorAll('[data-other-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.otherGroupMode = btn.getAttribute('data-other-mode') === 'hide' ? 'hide' : 'dim';
        saveStore('otherGroupMode', state.otherGroupMode);
        saveCurrentStudentPrefs(true);
        invalidateScheduleRenderCache();
        refreshActiveScheduleViews();
      });
    });
    document.getElementById('btnResetGroupFilter').addEventListener('click', () => {
      state.myMbuGroup = '';
      state.myLabGroup = '';
      state.otherGroupMode = 'dim';
      saveStore('myMbuGroup', '');
      saveStore('myLabGroup', '');
      saveStore('otherGroupMode', 'dim');
      try {
        const s = getActiveAuthSession();
        if (s && s.hash) localStorage.setItem(`${STORE_KEY}labSubMigrated_v1_${s.hash}`, '1');
      } catch (e) {}
      saveCurrentStudentPrefs(true);
      invalidateScheduleRenderCache();
      refreshActiveScheduleViews();
    });

    document.getElementById('btnFilterKurulAll').addEventListener('click', () => { state.weeklyFilterKurul = 'all'; renderWeeklyView(); });
    ['1', '2', '3', '4', '5'].forEach((kVal) => {
      const btn = document.getElementById(`btnFilterKurul${kVal}`);
      if (btn) btn.addEventListener('click', () => { state.weeklyFilterKurul = kVal; renderWeeklyView(); });
    });
    const btnWeeklyModeCards = document.getElementById('btnWeeklyModeCards');
    const btnWeeklyModeCompact = document.getElementById('btnWeeklyModeCompact');
    if (btnWeeklyModeCards) {
      btnWeeklyModeCards.addEventListener('click', () => {
        if (state.weeklyDisplayMode !== 'cards') {
          state.weeklyDisplayMode = 'cards';
          saveStore('weeklyDisplayMode', 'cards');
          renderWeeklyView();
        }
      });
    }
    if (btnWeeklyModeCompact) {
      btnWeeklyModeCompact.addEventListener('click', () => {
        if (state.weeklyDisplayMode !== 'compact') {
          state.weeklyDisplayMode = 'compact';
          saveStore('weeklyDisplayMode', 'compact');
          renderWeeklyView();
        }
      });
    }

    document.getElementById('btnFoodModeDaily').addEventListener('click', () => {
      if (state.foodViewMode !== 'daily') {
        state.foodViewMode = 'daily';
        renderFoodView();
      }
    });
    document.getElementById('btnFoodModeWeekly').addEventListener('click', () => {
      if (state.foodViewMode !== 'weekly') {
        state.foodViewMode = 'weekly';
        renderFoodView();
      }
    });
    document.getElementById('btnFoodPrev').addEventListener('click', () => {
      const cur = state.foodDateISO || formatISODate(getTodayDateObj());
      state.foodDateISO = shiftISODate(cur, state.foodViewMode === 'weekly' ? -7 : -1);
      renderFoodView();
    });
    document.getElementById('btnFoodNext').addEventListener('click', () => {
      const cur = state.foodDateISO || formatISODate(getTodayDateObj());
      state.foodDateISO = shiftISODate(cur, state.foodViewMode === 'weekly' ? 7 : 1);
      renderFoodView();
    });
    setupFoodCalSwipe();
    document.getElementById('btnFoodDatePicker').addEventListener('click', openFoodDateModal);
    document.getElementById('btnCloseFoodDateModal').addEventListener('click', closeFoodDateModal);
    document.getElementById('foodDateModal').addEventListener('click', (e) => {
      if (e.target.id === 'foodDateModal') closeFoodDateModal();
    });
    document.getElementById('btnFoodCalPrevMonth').addEventListener('click', () => stepFoodCalMonth(-1));
    document.getElementById('btnFoodCalNextMonth').addEventListener('click', () => stepFoodCalMonth(1));
    document.getElementById('btnFoodRefresh').addEventListener('click', () => {
      refreshFoodToTodayOrNearest();
    });

    const searchInputEl = document.getElementById('inputSearchQuery') as HTMLInputElement | null;
    const searchCancelBtn = document.getElementById('btnCancelSearch') as HTMLButtonElement | null;
    const searchRowEl = searchInputEl?.closest('.ios-search-row') as HTMLElement | null;
    const syncSearchBarState = () => {
      if (!searchInputEl || !searchRowEl) return;
      const isActive = document.activeElement === searchInputEl || searchInputEl.value.trim().length > 0;
      searchRowEl.classList.toggle('is-search-active', isActive);
      if (searchCancelBtn) {
        searchCancelBtn.textContent = state.lang === 'en' ? 'Cancel' : 'Vazgeç';
      }
    };
    if (searchInputEl) {
      searchInputEl.addEventListener('input', () => {
        renderSearchView();
        syncSearchBarState();
      });
      searchInputEl.addEventListener('focus', syncSearchBarState);
      searchInputEl.addEventListener('blur', () => {
        const qVal = searchInputEl.value.trim();
        if (qVal.length >= 2 && lastSearchTotalCount > 0) {
          addRecentSearch(qVal);
        }
        setTimeout(syncSearchBarState, 80);
      });
      searchInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const qVal = searchInputEl.value.trim();
          if (qVal.length >= 2) addRecentSearch(qVal);
          searchInputEl.blur();
          document.getElementById('appNav')?.classList.remove('is-keyboard-open');
        }
      });
    }
    document.getElementById('btnClearSearch')?.addEventListener('click', () => {
      if (searchInputEl) {
        searchInputEl.value = '';
      }
      renderSearchView();
      syncSearchBarState();
    });
    if (searchCancelBtn) {
      searchCancelBtn.addEventListener('click', () => {
        if (searchInputEl) {
          searchInputEl.value = '';
          searchInputEl.blur();
        }
        document.getElementById('appNav')?.classList.remove('is-keyboard-open');
        renderSearchView();
        syncSearchBarState();
        triggerHaptic('selection');
      });
    }
    document.querySelectorAll('#spotlightCategoryBar [data-spotlight-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.getAttribute('data-spotlight-cat') || 'all';
        if (state.spotlightCategory === cat) return;
        state.spotlightCategory = cat;
        triggerHaptic('selection');
        renderSearchView();
      });
    });
    document.querySelectorAll('#searchScopeFilterBar [data-search-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextScope = normalizeSearchScope(btn.getAttribute('data-search-scope'));
        if (state.searchScope === nextScope) return;
        state.searchScope = nextScope;
        triggerHaptic('selection');
        renderSearchView();
      });
    });
    document.getElementById('btnClearRecentSearches')?.addEventListener('click', () => {
      triggerHaptic('light');
      clearRecentSearches();
    });
    // iOS keyboardDismissMode = .onDrag inside search results
    const searchResultsEl = document.getElementById('searchResultsContainer');
    if (searchResultsEl && searchInputEl) {
      const dismissSearchKeyboard = () => {
        if (document.activeElement === searchInputEl) {
          searchInputEl.blur();
          document.getElementById('appNav')?.classList.remove('is-keyboard-open');
        }
      };
      searchResultsEl.addEventListener('touchmove', dismissSearchKeyboard, { passive: true });
      searchResultsEl.addEventListener('wheel', dismissSearchKeyboard, { passive: true });
    }

    bindScoreCalculatorEvents();

    document.getElementById('btnCloseNoteModal').addEventListener('click', closeNoteModal);
    document.getElementById('noteModal').addEventListener('click', (e) => {
      if (e.target.id === 'noteModal') closeNoteModal();
    });
    const btnCloseLessonPdfsModal = document.getElementById('btnCloseLessonPdfsModal');
    if (btnCloseLessonPdfsModal) {
      btnCloseLessonPdfsModal.addEventListener('click', closeLessonPdfsModal);
    }
    const lessonPdfsModalEl = document.getElementById('lessonPdfsModal');
    if (lessonPdfsModalEl) {
      lessonPdfsModalEl.addEventListener('click', (e) => {
        if (e.target.id === 'lessonPdfsModal') closeLessonPdfsModal();
      });
    }
    document.getElementById('btnSaveNote').addEventListener('click', () => {
      if (!state.modalSlotKey) return;
      const slotKey = state.modalSlotKey;
      const saveBtn = document.getElementById('btnSaveNote') as HTMLButtonElement | null;
      const val = document.getElementById('noteModalTextarea').value.trim();
      if (val) {
        state.notes[slotKey] = val;
        recentSavedNoteSlotKey = slotKey;
      } else {
        delete state.notes[slotKey];
        recentSavedNoteSlotKey = '';
      }
      saveStore('notes', state.notes);
      triggerHaptic('success');
      if (saveBtn && val) {
        saveBtn.disabled = true;
        flashButtonSavedMicroFeedback(saveBtn, state.lang === 'en' ? 'Saved' : 'Kaydedildi', 420, () => {
          saveBtn.textContent = I18N[state.lang].noteSave;
          saveBtn.disabled = false;
        });
        setTimeout(() => {
          closeNoteModal();
          showToast(t('noteSavedToast'));
          if (state.activeTab === 'daily') renderDailyView();
          if (state.activeTab === 'weekly') renderWeeklyView();
          if (state.activeTab === 'search') renderSearchView();
        }, 360);
      } else {
        closeNoteModal();
        showToast(t('noteSavedToast'));
        if (state.activeTab === 'daily') renderDailyView();
        if (state.activeTab === 'weekly') renderWeeklyView();
        if (state.activeTab === 'search') renderSearchView();
      }
    });
    document.getElementById('btnDeleteNote').addEventListener('click', () => {
      if (!state.modalSlotKey) return;
      const slotKey = state.modalSlotKey;
      delete state.notes[slotKey];
      saveStore('notes', state.notes);
      closeNoteModal();
      showToast(t('noteDeletedToast'));
      if (state.activeTab === 'daily') renderDailyView();
      if (state.activeTab === 'weekly') renderWeeklyView();
      if (state.activeTab === 'search') renderSearchView();
    });

    let deferredInstallPrompt = null;
    const installActionWrap = document.getElementById('pwaInstallActionWrap');
    const btnInstallApp = document.getElementById('btnInstallApp');
    const btnOpenInstallModal = document.getElementById('btnOpenInstallModal');
    const installModal = document.getElementById('installModal');
    const btnCloseInstallModal = document.getElementById('btnCloseInstallModal');

    function checkIsStandalone() {
      return Boolean(
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches ||
        window.navigator.standalone === true ||
        (document.referrer && document.referrer.includes('android-app://'))
      );
    }

    function isAppInstalled() {
      if (checkIsStandalone()) return true;
      try {
        return localStorage.getItem('inonu_pwa_installed') === 'true';
      } catch (e) {
        return false;
      }
    }

    function hideInstallUI() {
      document.body.classList.add('is-app-installed');
      if (btnOpenInstallModal) {
        btnOpenInstallModal.classList.add('is-installed-hidden');
        btnOpenInstallModal.style.setProperty('display', 'none', 'important');
      }
      if (installActionWrap) {
        installActionWrap.classList.add('hidden');
      }
      closeInstallModal();
    }

    function showInstallUI() {
      if (isAppInstalled()) {
        hideInstallUI();
        return;
      }
      document.body.classList.remove('is-app-installed');
      if (btnOpenInstallModal) {
        btnOpenInstallModal.classList.remove('is-installed-hidden');
        btnOpenInstallModal.style.removeProperty('display');
      }
    }

    // Initial check on page load: show on web, hide when installed/standalone
    if (isAppInstalled()) {
      hideInstallUI();
    } else {
      showInstallUI();
    }

    // Dynamically react to display-mode changes
    const standaloneMql = window.matchMedia('(display-mode: standalone)');
    if (standaloneMql && standaloneMql.addEventListener) {
      standaloneMql.addEventListener('change', (e) => {
        if (e.matches) hideInstallUI();
        else if (!isAppInstalled()) showInstallUI();
      });
    }

    if (btnOpenInstallModal && installModal) {
      btnOpenInstallModal.addEventListener('click', openInstallModal);
    }
    if (btnCloseInstallModal && installModal) {
      btnCloseInstallModal.addEventListener('click', closeInstallModal);
    }
    if (installModal) {
      installModal.addEventListener('click', (e) => {
        if (e.target.id === 'installModal') closeInstallModal();
      });
    }

    const btnCloseFoodPhotoModal = document.getElementById('btnCloseFoodPhotoModal');
    const foodPhotoModal = document.getElementById('foodPhotoModal');
    if (btnCloseFoodPhotoModal) {
      btnCloseFoodPhotoModal.addEventListener('click', closeFoodPhotoModal);
    }
    if (foodPhotoModal) {
      foodPhotoModal.addEventListener('click', (e) => {
        if (e.target.id === 'foodPhotoModal') closeFoodPhotoModal();
      });
    }

    // ==================== ADMIN MODAL EVENT BINDINGS ====================
    const btnOpenAdminModal = document.getElementById('btnOpenAdminModal');
    if (btnOpenAdminModal) btnOpenAdminModal.addEventListener('click', openAdminModal);
    const btnCloseAdminModal = document.getElementById('btnCloseAdminModal');
    if (btnCloseAdminModal) btnCloseAdminModal.addEventListener('click', closeAdminModal);
    const adminModalOverlay = document.getElementById('adminModal');
    if (adminModalOverlay) {
      adminModalOverlay.addEventListener('click', (e) => {
        if (e.target.id === 'adminModal') closeAdminModal();
      });
    }

    // Hub Navigation & Back Button
    const btnAdminBackToHub = document.getElementById('btnAdminBackToHub');
    if (btnAdminBackToHub) {
      btnAdminBackToHub.addEventListener('click', () => {
        switchAdminTab('hub', true);
      });
    }
    document.querySelectorAll('[data-admin-hub-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tKey = btn.getAttribute('data-admin-hub-open') || 'announcements';
        switchAdminTab(tKey, true);
      });
    });

    // Feature 5: Quick Actions
    const btnAdminQuickCancelToday = document.getElementById('btnAdminQuickCancelToday');
    if (btnAdminQuickCancelToday) {
      btnAdminQuickCancelToday.addEventListener('click', () => {
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        adminState.cancelProg = lockedProg || (state.lang === 'en' ? 'en' : 'tr');
        adminState.cancelDate = '';
        switchAdminTab('cancellations', true);
        const days = getAdminCancelScheduleDays(adminState.cancelProg);
        const todayObj = getTodayDateObj();
        const todayDmy = formatDMY(todayObj);
        const preferred = (days.find((d) => d.date === todayDmy) || days.find((d) => parseDMY(d.date) >= todayObj) || days[0]);
        if (preferred) {
          setAdminCancelSelectedDate(preferred.date, 'none');
          renderAdminCancelDaySlots('next');
        }
      });
    }

    const btnAdminQuickUrgentAnn = document.getElementById('btnAdminQuickUrgentAnn');
    if (btnAdminQuickUrgentAnn) {
      btnAdminQuickUrgentAnn.addEventListener('click', () => {
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        adminState.editingAnnId = '';
        adminState.annTone = 'urgent';
        adminState.annActive = true;
        adminState.annTargetGroup = '';
        adminState.annTargetProg = lockedProg || '';
        adminState.annExpiresAtMs = 0;
        const tInp = document.getElementById('adminAnnTitleInput');
        const mInp = document.getElementById('adminAnnMsgInput');
        const expInp = document.getElementById('adminAnnExpiresInput');
        if (tInp) tInp.value = '';
        if (mInp) mInp.value = '';
        if (expInp) expInp.value = '';
        switchAdminTab('announcements', true);
        syncAdminAnnFormUI(false);
      });
    }

    const btnAdminQuickSiteLock = document.getElementById('btnAdminQuickSiteLock');
    if (btnAdminQuickSiteLock) {
      btnAdminQuickSiteLock.addEventListener('click', () => {
        const toggleBtn = document.getElementById('btnToggleSiteRequireLogin');
        if (toggleBtn) toggleBtn.click();
      });
    }

    // Mobile bottom-sheet swipe-to-dismiss for #adminModalCard is handled centrally by iosEnhancements.ts

    const adminReunlockBar = document.getElementById('adminReunlockBar');
    if (adminReunlockBar) {
      adminReunlockBar.addEventListener('submit', async (e) => {
        e.preventDefault();
        const loc = I18N[state.lang];
        const api = window.__INONU_AUTH__;
        const inp = document.getElementById('adminUnlockPwdInput');
        const btn = document.getElementById('btnAdminUnlockSubmit');
        const pwd = inp ? inp.value : '';
        if (!api || typeof api.verifyAndUnlockAdmin !== 'function' || !pwd) {
          showToast(loc.authErrAdminPwdRequired);
          return;
        }
        if (btn) btn.disabled = true;
        try {
          const res = await api.verifyAndUnlockAdmin(pwd);
          if (!res || !res.ok || !res.writeSecret) {
            showToast(loc.authErrAdminPwdWrong);
            if (inp) { inp.value = ''; inp.focus(); }
            return;
          }
          const curSaved = loadStore('authSession', null);
          if (curSaved && typeof curSaved === 'object') {
            saveStore('authSession', { ...curSaved, adminSecret: res.writeSecret });
          }
          storeAdminPasswordCredential(pwd);
          if (inp) inp.value = '';
          syncAdminUnlockBarUI();
          void refreshAdminCloudData('all', { markAllDirty: true, includeAccess: true });
          showToast(loc.adminUnlockedToast);
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    const btnAdminRefreshAll = document.getElementById('btnAdminRefreshAll');
    if (btnAdminRefreshAll) {
      btnAdminRefreshAll.addEventListener('click', () => {
        const curScope = adminState.activeTab === 'hub' ? 'all' : (adminState.activeTab || 'all');
        void refreshAdminCloudData(curScope, { markAllDirty: true, includeAccess: true });
      });
    }

    document.querySelectorAll('[data-ann-tone]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.annTone = btn.getAttribute('data-ann-tone') || 'info';
        syncAdminAnnFormUI();
      });
    });
    document.querySelectorAll('[data-ann-target-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.annTargetScope = btn.getAttribute('data-ann-target-scope') === 'student' ? 'student' : 'group';
        if (adminState.annTargetScope === 'student' && adminState.students.length === 0) {
          void refreshAdminCloudData('students').then(() => renderAdminAnnStudentResults());
        }
        syncAdminAnnFormUI();
      });
    });
    document.querySelectorAll('[data-ann-target-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.annTargetGroup = btn.getAttribute('data-ann-target-group') || '';
        syncAdminAnnFormUI();
      });
    });
    document.querySelectorAll('[data-ann-target-lab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.annTargetLab = btn.getAttribute('data-ann-target-lab') || '';
        syncAdminAnnFormUI();
      });
    });
    document.querySelectorAll('[data-ann-target-prog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        if (lockedProg) {
          adminState.annTargetProg = lockedProg;
        } else {
          adminState.annTargetProg = btn.getAttribute('data-ann-target-prog') || '';
        }
        syncAdminAnnFormUI();
      });
    });
    const adminAnnStudentSearch = document.getElementById('adminAnnStudentSearch');
    if (adminAnnStudentSearch) {
      adminAnnStudentSearch.addEventListener('input', () => renderAdminAnnStudentResults());
    }
    const adminAnnStudentResults = document.getElementById('adminAnnStudentResults');
    if (adminAnnStudentResults) {
      adminAnnStudentResults.addEventListener('click', async (e) => {
        const sidBtn = (e.target as HTMLElement)?.closest?.('[data-ann-pick-sid]');
        if (sidBtn) {
          const sid = sidBtn.getAttribute('data-ann-pick-sid') || '';
          const api = window.__INONU_AUTH__;
          if (!api || !/^01\d{9}$/.test(sid)) return;
          try {
            const verified = await api.verifyStudentId(sid);
            if (!verified) {
              showToast('Bu öğrenci numarası kayıtlı listede bulunamadı.');
              return;
            }
            const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
            if (lockedProg && verified.prog !== lockedProg) {
              showToast(`Sadece ${lockedProg.toUpperCase()} programı öğrencilerini seçebilirsin.`);
              return;
            }
            const hash = await api.hashStudentId(sid);
            const upperName = String(verified.name || '').trim().toLocaleUpperCase('tr-TR');
            adminState.annTargetStudentHash = hash;
            adminState.annTargetStudentLabel = `${upperName} (${sid})`;
            syncAdminAnnFormUI();
          } catch {
            showToast('Öğrenci doğrulanamadı.');
          }
          return;
        }
        const btn = (e.target as HTMLElement)?.closest?.('[data-ann-pick-student]');
        if (!btn) return;
        const hash = btn.getAttribute('data-ann-pick-student') || '';
        const found = (adminState.students || []).find((st) => st.authHash === hash);
        if (!found) return;
        adminState.annTargetStudentHash = found.authHash;
        const upperName = String(found.fullName || '').trim().toLocaleUpperCase('tr-TR');
        const idDisp = found.studentId ? found.studentId : `•••${found.last4 || '••••'}`;
        adminState.annTargetStudentLabel = `${upperName} (${idDisp})`;
        syncAdminAnnFormUI();
      });
    }
    const btnAdminAnnClearStudent = document.getElementById('btnAdminAnnClearStudent');
    if (btnAdminAnnClearStudent) {
      btnAdminAnnClearStudent.addEventListener('click', () => {
        adminState.annTargetStudentHash = '';
        adminState.annTargetStudentLabel = '';
        syncAdminAnnFormUI();
      });
    }
    const btnAdminAnnActiveToggle = document.getElementById('btnAdminAnnActiveToggle');
    if (btnAdminAnnActiveToggle) {
      btnAdminAnnActiveToggle.addEventListener('click', () => {
        adminState.annActive = !adminState.annActive;
        syncAdminAnnFormUI();
      });
    }
    const btnAdminAnnCancelEdit = document.getElementById('btnAdminAnnCancelEdit');
    if (btnAdminAnnCancelEdit) {
      btnAdminAnnCancelEdit.addEventListener('click', () => {
        adminState.editingAnnId = '';
        adminState.annTone = 'info';
        adminState.annActive = true;
        adminState.annTargetScope = 'group';
        adminState.annTargetGroup = '';
        adminState.annTargetLab = '';
        adminState.annTargetProg = getActiveAuthSession()?.programAdminLockedProg || '';
        adminState.annTargetStudentHash = '';
        adminState.annTargetStudentLabel = '';
        adminState.annExpiresAtMs = 0;
        adminState.annPublishAtMs = 0;
        document.getElementById('adminAnnTitleInput').value = '';
        document.getElementById('adminAnnMsgInput').value = '';
        const expInp = document.getElementById('adminAnnExpiresInput');
        if (expInp) expInp.value = '';
        const pubInp = document.getElementById('adminAnnPublishAtInput');
        if (pubInp) pubInp.value = '';
        syncAdminAnnFormUI();
      });
    }

    // Feature 4 & 5: Expiry Presets, Themed Date/Time Pickers & Live Preview Listeners
    document.querySelectorAll('[data-ann-exp-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawPreset = btn.getAttribute('data-ann-exp-preset') || '0';
        const expInp = document.getElementById('adminAnnExpiresInput');
        if (rawPreset === 'fri18') {
          const now = new Date();
          let diff = (5 - now.getDay() + 7) % 7;
          if (diff === 0 && now.getHours() >= 18) diff = 7;
          const targetMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff, 18, 0, 0, 0).getTime();
          adminState.annExpiresAtMs = targetMs;
          if (expInp) expInp.value = formatDateTimeLocalInput(targetMs);
        } else {
          const hrs = Number(rawPreset);
          if (hrs <= 0 || Number.isNaN(hrs)) {
            adminState.annExpiresAtMs = 0;
            if (expInp) expInp.value = '';
          } else {
            const targetMs = Date.now() + hrs * 60 * 60 * 1000;
            adminState.annExpiresAtMs = targetMs;
            if (expInp) expInp.value = formatDateTimeLocalInput(targetMs);
          }
        }
        syncAdminAnnExpiresDisplay();
        renderAdminAnnLivePreview();
      });
    });

    const btnAdminAnnExpiresTrigger = document.getElementById('btnAdminAnnExpiresTrigger');
    if (btnAdminAnnExpiresTrigger) {
      btnAdminAnnExpiresTrigger.addEventListener('click', () => {
        const expInp = document.getElementById('adminAnnExpiresInput');
        openAdminDateTimeModal({
          mode: 'datetime',
          title: state.lang === 'en' ? 'Auto-Expire Date & Time' : 'Otomatik Bitiş Tarihi & Saati',
          initialValue: expInp?.value || '',
          onApply: (val) => {
            if (expInp) expInp.value = val || '';
            const ms = val ? new Date(val).getTime() : 0;
            adminState.annExpiresAtMs = ms > 0 && !Number.isNaN(ms) ? ms : 0;
            syncAdminAnnExpiresDisplay();
            renderAdminAnnLivePreview();
          }
        });
      });
    }

    document.querySelectorAll('[data-ann-pub-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawPreset = btn.getAttribute('data-ann-pub-preset') || '0';
        const pubInp = document.getElementById('adminAnnPublishAtInput');
        if (rawPreset === 'tomorrow8') {
          const now = new Date();
          const targetMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0, 0).getTime();
          adminState.annPublishAtMs = targetMs;
          if (pubInp) pubInp.value = formatDateTimeLocalInput(targetMs);
        } else {
          const hrs = Number(rawPreset) || 0;
          if (hrs <= 0) {
            adminState.annPublishAtMs = 0;
            if (pubInp) pubInp.value = '';
          } else {
            const targetMs = Date.now() + hrs * 60 * 60 * 1000;
            adminState.annPublishAtMs = targetMs;
            if (pubInp) pubInp.value = formatDateTimeLocalInput(targetMs);
          }
        }
        syncAdminAnnPublishAtDisplay();
      });
    });

    const btnAdminAnnPublishAtTrigger = document.getElementById('btnAdminAnnPublishAtTrigger');
    if (btnAdminAnnPublishAtTrigger) {
      btnAdminAnnPublishAtTrigger.addEventListener('click', () => {
        const pubInp = document.getElementById('adminAnnPublishAtInput');
        openAdminDateTimeModal({
          mode: 'datetime',
          title: state.lang === 'en' ? 'Schedule Publish Date & Time' : 'Yayın Başlangıç Tarihi & Saati',
          initialValue: pubInp?.value || '',
          onApply: (val) => {
            if (pubInp) pubInp.value = val || '';
            const ms = val ? new Date(val).getTime() : 0;
            adminState.annPublishAtMs = ms > 0 && !Number.isNaN(ms) ? ms : 0;
            syncAdminAnnPublishAtDisplay();
          }
        });
      });
    }

    const btnAdminExamDateTrigger = document.getElementById('btnAdminExamDateTrigger');
    if (btnAdminExamDateTrigger) {
      btnAdminExamDateTrigger.addEventListener('click', () => {
        const dateInp = document.getElementById('adminExamDateInput');
        openAdminDateTimeModal({
          mode: 'date',
          title: state.lang === 'en' ? 'Select Exam Date' : 'Sınav Tarihini Seç',
          initialValue: dateInp?.value || '',
          onApply: (val) => {
            if (dateInp) dateInp.value = val || '';
            syncAdminExamDateDisplay();
          }
        });
      });
    }

    // Themed Admin Date & Time Modal Bindings
    const adminDateTimeModal = document.getElementById('adminDateTimeModal');
    if (adminDateTimeModal) {
      adminDateTimeModal.addEventListener('click', (e) => {
        if (e.target.id === 'adminDateTimeModal') closeAdminDateTimeModal();
      });
    }
    const btnCloseAdminDateTimeModal = document.getElementById('btnCloseAdminDateTimeModal');
    if (btnCloseAdminDateTimeModal) btnCloseAdminDateTimeModal.addEventListener('click', closeAdminDateTimeModal);
    const btnAdminDtPrevMonth = document.getElementById('btnAdminDtPrevMonth');
    if (btnAdminDtPrevMonth) {
      btnAdminDtPrevMonth.addEventListener('click', () => {
        adminDtPickerState.viewMonth -= 1;
        if (adminDtPickerState.viewMonth < 0) {
          adminDtPickerState.viewMonth = 11;
          adminDtPickerState.viewYear -= 1;
        }
        renderAdminDateTimeModal();
        const gridEl = document.getElementById('adminDtDaysGrid');
        const lblEl = document.getElementById('adminDtMonthLabel');
        if (gridEl) { gridEl.classList.remove('admin-slide-prev', 'admin-slide-next'); void gridEl.offsetWidth; gridEl.classList.add('admin-slide-prev'); }
        if (lblEl) { lblEl.classList.remove('food-cal-label-prev', 'food-cal-label-next'); void lblEl.offsetWidth; lblEl.classList.add('food-cal-label-prev'); }
      });
    }
    const btnAdminDtNextMonth = document.getElementById('btnAdminDtNextMonth');
    if (btnAdminDtNextMonth) {
      btnAdminDtNextMonth.addEventListener('click', () => {
        adminDtPickerState.viewMonth += 1;
        if (adminDtPickerState.viewMonth > 11) {
          adminDtPickerState.viewMonth = 0;
          adminDtPickerState.viewYear += 1;
        }
        renderAdminDateTimeModal();
        const gridEl = document.getElementById('adminDtDaysGrid');
        const lblEl = document.getElementById('adminDtMonthLabel');
        if (gridEl) { gridEl.classList.remove('admin-slide-prev', 'admin-slide-next'); void gridEl.offsetWidth; gridEl.classList.add('admin-slide-next'); }
        if (lblEl) { lblEl.classList.remove('food-cal-label-prev', 'food-cal-label-next'); void lblEl.offsetWidth; lblEl.classList.add('food-cal-label-next'); }
      });
    }
    const btnAdminDtToday = document.getElementById('btnAdminDtToday');
    if (btnAdminDtToday) {
      btnAdminDtToday.addEventListener('click', () => {
        const today = getTodayIso();
        const [y, m] = today.split('-').map(Number);
        adminDtPickerState.viewYear = y;
        adminDtPickerState.viewMonth = Math.max(0, m - 1);
        adminDtPickerState.selectedDate = today;
        if (adminDtPickerState.mode === 'date') {
          if (typeof adminDtPickerState.onApply === 'function') adminDtPickerState.onApply(today);
          closeAdminDateTimeModal();
        } else {
          renderAdminDateTimeModal();
        }
      });
    }
    const btnAdminDtClear = document.getElementById('btnAdminDtClear');
    if (btnAdminDtClear) {
      btnAdminDtClear.addEventListener('click', () => {
        if (typeof adminDtPickerState.onApply === 'function') adminDtPickerState.onApply('');
        closeAdminDateTimeModal();
      });
    }
    const btnAdminDtConfirm = document.getElementById('btnAdminDtConfirm');
    if (btnAdminDtConfirm) {
      btnAdminDtConfirm.addEventListener('click', () => {
        const baseDate = adminDtPickerState.selectedDate || getTodayIso();
        const pad = (n) => String(n).padStart(2, '0');
        const val = adminDtPickerState.mode === 'datetime'
          ? `${baseDate}T${pad(adminDtPickerState.hour)}:${pad(adminDtPickerState.minute)}`
          : baseDate;
        if (typeof adminDtPickerState.onApply === 'function') adminDtPickerState.onApply(val);
        closeAdminDateTimeModal();
      });
    }

    ['adminAnnTitleInput', 'adminAnnMsgInput', 'adminAnnExpiresInput'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', renderAdminAnnLivePreview);
    });
    const adminCancelReasonInp = document.getElementById('adminCancelReasonInput');
    if (adminCancelReasonInp) {
      adminCancelReasonInp.addEventListener('input', renderAdminCancelLivePreview);
    }

    // Feature 1 (iOS Edge Swipe Back): Left edge swipe right pops back to Hub
    (() => {
      const scrollBody = document.getElementById('adminModalScrollBody');
      if (!scrollBody) return;
      let edgeTracking = false;
      let sx = 0;
      let sy = 0;
      let curDx = 0;

      const getActiveSubPane = () => {
        const map = {
          announcements: 'adminPaneAnnouncements',
          cancellations: 'adminPaneCancellations',
          materials: 'adminPaneMaterials',
          exams: 'adminPaneExams',
          students: 'adminPaneStudents',
          'site-settings': 'adminPaneSiteSettings',
          'error-logs': 'adminPaneErrorLogs',
          'extras-feedback': 'adminPaneExtrasFeedback',
          'extras-polls': 'adminPaneExtrasPolls',
          'extras-overrides': 'adminPaneExtrasOverrides',
          'extras-extra-lessons': 'adminPaneExtrasExtraLessons',
          'extras-banner': 'adminPaneExtrasBanner',
          'extras-push': 'adminPaneExtrasPush'
        };
        const id = map[adminState.activeTab];
        return id ? document.getElementById(id) : null;
      };

      scrollBody.addEventListener('touchstart', (e) => {
        if (adminState.activeTab === 'hub' || !e.touches || e.touches.length !== 1) return;
        const targetEl = e.target as HTMLElement | null;
        if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('.overflow-x-auto, input, textarea, select, button, a, label')) return;
        const rect = scrollBody.getBoundingClientRect();
        const relX = e.touches[0].clientX - rect.left;
        if (relX > 26) return;
        edgeTracking = true;
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
        curDx = 0;
      }, { passive: true });

      scrollBody.addEventListener('touchmove', (e) => {
        if (!edgeTracking || !e.touches || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - sx;
        const dy = e.touches[0].clientY - sy;
        if (Math.abs(dy) > Math.abs(dx) * 1.1 && curDx < 12) {
          edgeTracking = false;
          return;
        }
        if (dx > 6) {
          curDx = dx;
          const pane = getActiveSubPane();
          if (pane) {
            pane.style.transition = 'none';
            pane.style.transform = `translate3d(${Math.min(dx * 0.48, 120)}px, 0, 0)`;
            pane.style.opacity = String(Math.max(0.55, 1 - dx / 420));
          }
          if (e.cancelable) e.preventDefault();
        }
      }, { passive: false });

      const finishEdge = () => {
        if (!edgeTracking) return;
        edgeTracking = false;
        const pane = getActiveSubPane();
        if (pane) {
          pane.style.transition = '';
          pane.style.transform = '';
          pane.style.opacity = '';
        }
        if (curDx > 64) {
          triggerHaptic('selection');
          switchAdminTab('hub', true);
        }
      };
      scrollBody.addEventListener('touchend', finishEdge, { passive: true });
      scrollBody.addEventListener('touchcancel', finishEdge, { passive: true });
    })();

    // Feature 3: Bulk Full-Day Cancel / Restore Button
    const btnAdminCancelAllDay = document.getElementById('btnAdminCancelAllDay');
    if (btnAdminCancelAllDay) {
      btnAdminCancelAllDay.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        const isEn = state.lang === 'en';
        const prog = adminState.cancelProg === 'en' ? 'en' : 'tr';
        const days = getAdminCancelScheduleDays(prog);
        const dayObj = days.find((d) => d.date === adminState.cancelDate) || days[0];
        if (!dayObj || !Array.isArray(dayObj.slots) || dayObj.slots.length === 0) return;

        const secArg = secret === 'active' ? undefined : secret;
        const activeSlots = dayObj.slots.filter((s) => !getCancelledLessonInfo(s, prog));
        const cancelledInfos = dayObj.slots.map((s) => getCancelledLessonInfo(s, prog)).filter(Boolean);
        btnAdminCancelAllDay.disabled = true;
        try {
          if (activeSlots.length > 0) {
            const reasonVal = (document.getElementById('adminCancelReasonInput')?.value || '').trim();
            const savedArr = await Promise.all(
              activeSlots.map((s) => api.saveCancelledLesson({
                date: dayObj.date,
                slotNo: s.slotNo,
                targetProg: prog,
                reason: reasonVal
              }, secArg))
            );
            const savedIds = new Set(savedArr.map((x) => x.id));
            applyLoadedCancelledLessonsList([...cancelledLessonsList.filter((x) => !savedIds.has(x.id)), ...savedArr]);
            pushAdminHistory({
              label: isEn ? `Full day cancelled (${savedArr.length})` : `Tüm gün iptal edildi (${savedArr.length} ders)`,
              sub: `${dayObj.date} · ${prog.toUpperCase()}`,
              undoType: 'bulk_cancel_day',
              undoData: { ids: savedArr.map((x) => x.id) }
            });
            showToast(isEn ? 'All lessons on this day cancelled.' : 'Günün tüm dersleri iptal edildi.');
          } else if (cancelledInfos.length > 0) {
            await Promise.all(cancelledInfos.map((info) => api.deleteCancelledLesson(info.id, secArg)));
            const delIds = new Set(cancelledInfos.map((x) => x.id));
            applyLoadedCancelledLessonsList(cancelledLessonsList.filter((x) => !delIds.has(x.id)));
            pushAdminHistory({
              label: isEn ? `Full day restored (${cancelledInfos.length})` : `Tüm gün geri alındı (${cancelledInfos.length} ders)`,
              sub: `${dayObj.date} · ${prog.toUpperCase()}`,
              undoType: 'bulk_restore_day',
              undoData: { items: cancelledInfos.map((x) => ({ date: x.date, slotNo: x.slotNo, targetProg: x.targetProg, reason: x.reason || '' })) }
            });
            showToast(isEn ? 'All lessons on this day restored.' : 'Günün tüm iptalleri geri alındı.');
          }
          renderAdminCancelDaySlots('next');
          renderAdminCancelledList(false);
          syncAdminHubSummary();
        } catch (err) {
          console.warn('Bulk day cancel error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          btnAdminCancelAllDay.disabled = false;
        }
      });
    }

    // Feature 2: Admin Exam Countdown Form Handlers
    document.querySelectorAll('[data-exam-prog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.examProg = btn.getAttribute('data-exam-prog') || '';
        syncAdminExamFormUI();
      });
    });
    const btnAdminExamCancelEdit = document.getElementById('btnAdminExamCancelEdit');
    if (btnAdminExamCancelEdit) {
      btnAdminExamCancelEdit.addEventListener('click', () => {
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        adminState.editingExamId = '';
        adminState.examProg = lockedProg || '';
        ['adminExamTitleInput', 'adminExamDateInput', 'adminExamTimeInput', 'adminExamNoteInput'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.value = '';
        });
        syncAdminExamFormUI();
      });
    }
    const adminExamForm = document.getElementById('adminExamForm');
    if (adminExamForm) {
      adminExamForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        const isEn = state.lang === 'en';
        const title = (document.getElementById('adminExamTitleInput')?.value || '').trim();
        const date = (document.getElementById('adminExamDateInput')?.value || '').trim();
        const time = (document.getElementById('adminExamTimeInput')?.value || '').trim();
        const note = (document.getElementById('adminExamNoteInput')?.value || '').trim();
        if (!title || !date) {
          showToast(isEn ? 'Exam title and date are required.' : 'Sınav adı ve tarihi zorunludur.');
          return;
        }
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        const effExamProg = lockedProg || adminState.examProg || '';
        const btn = document.getElementById('btnAdminExamSubmit');
        if (btn) btn.disabled = true;
        try {
          const wasNew = !adminState.editingExamId;
          const saved = await api.saveExamCountdown({
            id: adminState.editingExamId || undefined,
            title,
            date,
            time,
            note,
            targetProg: effExamProg
          }, secret === 'active' ? undefined : secret);
          applyLoadedExamCountdownsList([...managedExamsList.filter((x) => x.id !== saved.id), saved]);
          if (wasNew) {
            pushAdminHistory({
              label: isEn ? 'Exam added' : 'Sınav eklendi',
              sub: `${saved.title} (${saved.date})`,
              undoType: 'exam_create',
              undoData: { id: saved.id }
            });
          } else {
            recordAdminCloudAudit('notice', isEn ? 'Exam updated' : 'Sınav güncellendi', `${saved.title} (${saved.date})`);
          }
          adminState.editingExamId = '';
          adminState.examProg = lockedProg || '';
          ['adminExamTitleInput', 'adminExamDateInput', 'adminExamTimeInput', 'adminExamNoteInput'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.value = '';
          });
          syncAdminExamFormUI();
          showToast(isEn ? 'Exam countdown saved.' : 'Sınav geri sayımı kaydedildi.');
        } catch (err) {
          console.warn('Exam save error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    // Feature 6: Lesson Card Quick Admin Action Sheet Handlers
    const btnCloseAdminSlotQuick = document.getElementById('btnCloseAdminSlotQuick');
    if (btnCloseAdminSlotQuick) btnCloseAdminSlotQuick.addEventListener('click', closeAdminSlotQuickModal);
    const adminSlotQuickModal = document.getElementById('adminSlotQuickModal');
    if (adminSlotQuickModal) {
      adminSlotQuickModal.addEventListener('click', (e) => {
        if (e.target.id === 'adminSlotQuickModal' || e.target.id === 'adminSlotQuickStage') {
          closeAdminSlotQuickModal();
        }
      });
    }
    const btnAdminSlotQuickToggleCancel = document.getElementById('btnAdminSlotQuickToggleCancel');
    if (btnAdminSlotQuickToggleCancel) {
      btnAdminSlotQuickToggleCancel.addEventListener('click', async () => {
        const slot = adminQuickSlotTarget;
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!slot || !api || !secret) return;
        const lockedProg = session.programAdminLockedProg || '';
        const isEn = state.lang === 'en';
        const prog = lockedProg || (state.lang === 'en' ? 'en' : 'tr');
        const existing = getCancelledLessonInfo(slot, prog);
        const secArg = secret === 'active' ? undefined : secret;
        btnAdminSlotQuickToggleCancel.disabled = true;
        try {
          if (existing) {
            await api.deleteCancelledLesson(existing.id, secArg);
            applyLoadedCancelledLessonsList(cancelledLessonsList.filter((x) => x.id !== existing.id));
            pushAdminHistory({
              label: isEn ? 'Lesson restored' : 'Ders geri alındı',
              sub: `${slot.title} (${slot.date} · ${slot.slotNo}.)`,
              undoType: 'restore_slot',
              undoData: { date: slot.date, slotNo: slot.slotNo, targetProg: prog, reason: existing.reason || '' }
            });
            showToast(isEn ? 'Lesson restored.' : 'Ders iptali kaldırıldı.');
          } else {
            const reasonVal = (document.getElementById('adminSlotQuickReasonInput')?.value || '').trim();
            const saved = await api.saveCancelledLesson({
              date: slot.date,
              slotNo: slot.slotNo,
              targetProg: prog,
              reason: reasonVal
            }, secArg);
            applyLoadedCancelledLessonsList([...cancelledLessonsList.filter((x) => x.id !== saved.id), saved]);
            pushAdminHistory({
              label: isEn ? 'Lesson cancelled' : 'Ders iptal edildi',
              sub: `${slot.title} (${slot.date} · ${slot.slotNo}.)`,
              undoType: 'cancel_slot',
              undoData: { id: saved.id }
            });
            showToast(isEn ? 'Lesson marked as cancelled.' : 'Ders iptal edildi.');
          }
          closeAdminSlotQuickModal();
        } catch (err) {
          console.warn('Quick slot cancel error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          btnAdminSlotQuickToggleCancel.disabled = false;
        }
      });
    }
    const btnAdminSlotQuickOverride = document.getElementById('btnAdminSlotQuickOverride');
    if (btnAdminSlotQuickOverride) {
      btnAdminSlotQuickOverride.addEventListener('click', () => {
        const slot = adminQuickSlotTarget;
        closeAdminSlotQuickModal();
        if (!slot) return;
        (window as any).__INONU_LIVE_EXTRAS__?.openOverrideEditor?.(slot);
      });
    }
    const btnAdminSlotQuickAddPdf = document.getElementById('btnAdminSlotQuickAddPdf');
    if (btnAdminSlotQuickAddPdf) {
      btnAdminSlotQuickAddPdf.addEventListener('click', () => {
        const slot = adminQuickSlotTarget;
        closeAdminSlotQuickModal();
        if (!slot) return;
        adminState.editingMatId = '';
        adminState.matProg = state.lang === 'en' ? 'en' : 'tr';
        adminState.matMode = 'file';
        adminState.matSlotLocked = true;
        adminState.matFileObj = null;
        adminState.matFileQueue = [];
        adminState.matFileData = '';
        adminState.matFileName = '';
        adminState.matFileSize = 0;
        adminState.matExistingUrl = '';
        adminState.matExistingChunkCount = 0;
        const fileInp = document.getElementById('adminMatFileInput') as HTMLInputElement | null;
        const urlInp = document.getElementById('adminMatUrlInput') as HTMLInputElement | null;
        if (fileInp) fileInp.value = '';
        if (urlInp) urlInp.value = '';
        openAdminModal();
        switchAdminTab('materials', false);
        setAdminMatSelectedDate(slot.date);
        populateAdminMatSlotSelect(slot.date, slot.slotNo);
        syncAdminMaterialModeUI(false);
        const titleEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
        if (titleEl) titleEl.value = slot.title || '';
      });
    }
    const btnAdminSlotQuickAnnounce = document.getElementById('btnAdminSlotQuickAnnounce');
    if (btnAdminSlotQuickAnnounce) {
      btnAdminSlotQuickAnnounce.addEventListener('click', () => {
        const slot = adminQuickSlotTarget;
        closeAdminSlotQuickModal();
        if (!slot) return;
        adminState.editingAnnId = '';
        adminState.annTone = 'warn';
        adminState.annActive = true;
        adminState.annTargetGroup = '';
        adminState.annTargetProg = state.lang === 'en' ? 'en' : 'tr';
        openAdminModal();
        switchAdminTab('announcements', false);
        const tInp = document.getElementById('adminAnnTitleInput');
        const mInp = document.getElementById('adminAnnMsgInput');
        if (tInp) tInp.value = `${slot.title}`;
        if (mInp) {
          mInp.value = state.lang === 'en'
            ? `${slot.date} (${slot.time || ''}) - `
            : `${slot.date} (${slot.time || ''}) dersi hakkında: `;
        }
        syncAdminAnnFormUI(false);
      });
    }

    // Home Announcement Long-Press Context Menu Handlers
    const btnAdminAnnQuickEdit = document.getElementById('btnAdminAnnQuickEdit');
    if (btnAdminAnnQuickEdit) {
      btnAdminAnnQuickEdit.addEventListener('click', () => {
        const ann = adminQuickAnnTarget;
        closeAdminSlotQuickModal();
        if (!ann) return;
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        adminState.editingAnnId = ann.id;
        adminState.annTone = ann.tone || 'info';
        adminState.annActive = ann.active !== false;
        adminState.annTargetScope = ann.targetStudentHash ? 'student' : 'group';
        adminState.annTargetGroup = ann.targetGroup || '';
        adminState.annTargetLab = ann.targetLab || '';
        adminState.annTargetProg = lockedProg || ann.targetProg || '';
        adminState.annTargetStudentHash = ann.targetStudentHash || '';
        adminState.annTargetStudentLabel = ann.targetStudentLabel || '';
        adminState.annExpiresAtMs = Number(ann.expiresAtMs) || 0;
        adminState.annPublishAtMs = Number(ann.publishAtMs) || 0;
        openAdminModal();
        switchAdminTab('announcements', false);
        const tInp = document.getElementById('adminAnnTitleInput');
        const mInp = document.getElementById('adminAnnMsgInput');
        const expInp = document.getElementById('adminAnnExpiresInput');
        const pubInp = document.getElementById('adminAnnPublishAtInput');
        if (tInp) tInp.value = ann.title || '';
        if (mInp) mInp.value = ann.message || '';
        if (expInp) expInp.value = formatDateTimeLocalInput(adminState.annExpiresAtMs);
        if (pubInp) pubInp.value = formatDateTimeLocalInput(adminState.annPublishAtMs);
        syncAdminAnnPublishAtDisplay();
        if (ann.targetStudentHash || ann.targetGroup || ann.targetLab || ann.targetProg || adminState.annExpiresAtMs > 0 || adminState.annPublishAtMs > 0) {
          setAdminAnnTargetOpen(true);
        }
        syncAdminAnnFormUI(false);
      });
    }
    const btnAdminAnnQuickHide = document.getElementById('btnAdminAnnQuickHide');
    if (btnAdminAnnQuickHide) {
      btnAdminAnnQuickHide.addEventListener('click', async () => {
        const ann = adminQuickAnnTarget;
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!ann || !api || !secret) return;
        btnAdminAnnQuickHide.disabled = true;
        try {
          await api.saveAnnouncement({
            id: ann.id,
            title: ann.title,
            message: ann.message,
            tone: ann.tone || 'info',
            active: false,
            targetGroup: ann.targetGroup || '',
            targetProg: ann.targetProg || '',
            expiresAtMs: Number(ann.expiresAtMs) || 0
          }, secret === 'active' ? undefined : secret);
          activeAnnouncementsList = (activeAnnouncementsList || []).filter((a) => a.id !== ann.id);
          renderDailyAnnouncements();
          closeAdminSlotQuickModal();
          recordAdminCloudAudit('notice', state.lang === 'en' ? 'Announcement hidden' : 'Duyuru gizlendi', ann.title);
          showToast(state.lang === 'en' ? 'Announcement moved to draft.' : 'Duyuru gizlendi (taslağa alındı).');
          void refreshAdminCloudData('announcements');
          void refreshDailyAnnouncements(true);
        } catch (err) {
          console.warn('Quick hide announcement error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          btnAdminAnnQuickHide.disabled = false;
        }
      });
    }
    const btnAdminAnnQuickDelete = document.getElementById('btnAdminAnnQuickDelete');
    if (btnAdminAnnQuickDelete) {
      btnAdminAnnQuickDelete.addEventListener('click', async () => {
        const ann = adminQuickAnnTarget;
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!ann || !api || !secret) return;
        btnAdminAnnQuickDelete.disabled = true;
        try {
          await api.deleteAnnouncement(ann.id, secret === 'active' ? undefined : secret);
          void deleteAnnouncementReadStat(ann.id);
          activeAnnouncementsList = (activeAnnouncementsList || []).filter((a) => a.id !== ann.id);
          adminState.announcements = (adminState.announcements || []).filter((a) => a.id !== ann.id);
          runWithStaggerSuppressed(() => renderDailyAnnouncements());
          renderAdminAnnouncementsList(false);
          closeAdminSlotQuickModal();
          pushAdminHistory({
            label: state.lang === 'en' ? 'Announcement deleted' : 'Duyuru silindi',
            sub: ann.title,
            undoType: 'ann_delete',
            undoData: { ...ann }
          });
          showToast(state.lang === 'en' ? 'Announcement deleted.' : 'Duyuru silindi.');
          void refreshAdminCloudData('announcements');
          void refreshDailyAnnouncements(true);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          console.warn('Quick delete announcement error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          btnAdminAnnQuickDelete.disabled = false;
        }
      });
    }

    // Exam Card Long-Press Context Menu Handlers (Feature #2)
    const normalizeExamIsoDate = (rawDate) => {
      const s = String(rawDate || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const dmy = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
      if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
      return getTodayIso();
    };
    const btnAdminExamQuickEdit = document.getElementById('btnAdminExamQuickEdit');
    if (btnAdminExamQuickEdit) {
      btnAdminExamQuickEdit.addEventListener('click', () => {
        const exam = adminQuickExamTarget;
        closeAdminSlotQuickModal();
        if (!exam) return;
        adminState.editingExamId = exam.managed && exam.examId ? exam.examId : '';
        adminState.examProg = exam.targetProg || (state.lang === 'en' ? 'en' : 'tr');
        openAdminModal();
        switchAdminTab('exams', false);
        const t = document.getElementById('adminExamTitleInput');
        const d = document.getElementById('adminExamDateInput');
        const tm = document.getElementById('adminExamTimeInput');
        const n = document.getElementById('adminExamNoteInput');
        const dispTime = exam.startTime && exam.endTime ? `${exam.startTime}-${exam.endTime}` : (exam.rawTime || '');
        if (t) t.value = exam.title || '';
        if (d) d.value = normalizeExamIsoDate(exam.date);
        if (tm) tm.value = dispTime;
        if (n) n.value = exam.note || '';
        syncAdminExamFormUI(false);
      });
    }
    const btnAdminExamQuickAnnounce = document.getElementById('btnAdminExamQuickAnnounce');
    if (btnAdminExamQuickAnnounce) {
      btnAdminExamQuickAnnounce.addEventListener('click', () => {
        const exam = adminQuickExamTarget;
        closeAdminSlotQuickModal();
        if (!exam) return;
        const isEn = state.lang === 'en';
        const dispTime = exam.startTime && exam.endTime ? `${exam.startTime}-${exam.endTime}` : (exam.rawTime || '');
        adminState.editingAnnId = '';
        adminState.annTone = 'warn';
        adminState.annActive = true;
        adminState.annTargetGroup = '';
        adminState.annTargetProg = getActiveAuthSession()?.programAdminLockedProg || exam.targetProg || (isEn ? 'en' : 'tr');
        adminState.annExpiresAtMs = 0;
        openAdminModal();
        switchAdminTab('announcements', false);
        const tInp = document.getElementById('adminAnnTitleInput');
        const mInp = document.getElementById('adminAnnMsgInput');
        if (tInp) tInp.value = exam.title || '';
        if (mInp) {
          mInp.value = `${formatDateLong(exam.date)}${dispTime ? ` • ${dispTime}` : ''}${exam.note ? `\n${exam.note}` : ''}`;
        }
        syncAdminAnnFormUI(false);
      });
    }
    const btnAdminExamQuickDelete = document.getElementById('btnAdminExamQuickDelete');
    if (btnAdminExamQuickDelete) {
      btnAdminExamQuickDelete.addEventListener('click', async () => {
        const exam = adminQuickExamTarget;
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!exam || !exam.examId || !api || !secret) return;
        btnAdminExamQuickDelete.disabled = true;
        try {
          await api.deleteExamCountdown(exam.examId, secret === 'active' ? undefined : secret);
          applyLoadedExamCountdownsList(managedExamsList.filter((x) => x.id !== exam.examId));
          closeAdminSlotQuickModal();
          recordAdminCloudAudit('notice', state.lang === 'en' ? 'Exam deleted' : 'Sınav silindi', `${exam.title} (${exam.date})`);
          showToast(state.lang === 'en' ? 'Exam deleted.' : 'Sınav silindi.');
        } catch (err) {
          console.warn('Quick delete exam error:', err);
          showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
        } finally {
          btnAdminExamQuickDelete.disabled = false;
        }
      });
    }

    const adminAnnForm = document.getElementById('adminAnnForm');
    if (adminAnnForm) {
      adminAnnForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const loc = I18N[state.lang];
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        const titleVal = document.getElementById('adminAnnTitleInput').value.trim();
        const msgVal = document.getElementById('adminAnnMsgInput').value.trim();
        if (!titleVal || !msgVal) {
          showToast(loc.adminTitleMsgRequired);
          return;
        }
        const expRaw = document.getElementById('adminAnnExpiresInput')?.value || '';
        const parsedExp = expRaw ? new Date(expRaw).getTime() : 0;
        const expiresAtMs = parsedExp > 0 && !Number.isNaN(parsedExp) ? parsedExp : 0;
        const pubRaw = document.getElementById('adminAnnPublishAtInput')?.value || '';
        const parsedPub = pubRaw ? new Date(pubRaw).getTime() : 0;
        const publishAtMs = parsedPub > 0 && !Number.isNaN(parsedPub) ? parsedPub : 0;
        const isStudentScope = adminState.annTargetScope === 'student';
        if (isStudentScope && !adminState.annTargetStudentHash) {
          showToast(state.lang === 'en' ? 'Please pick a student first.' : 'Lütfen önce bir öğrenci seçin.');
          return;
        }
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        const effTargetProg = isStudentScope ? '' : (lockedProg || adminState.annTargetProg || '');
        const btn = document.getElementById('btnAdminAnnSubmit');
        if (btn) btn.disabled = true;
        try {
          const wasNew = !adminState.editingAnnId;
          const savedAnn = await api.saveAnnouncement({
            id: adminState.editingAnnId || undefined,
            title: titleVal,
            message: msgVal,
            tone: adminState.annTone,
            active: adminState.annActive,
            targetGroup: isStudentScope ? '' : (adminState.annTargetGroup || ''),
            targetLab: isStudentScope ? '' : (adminState.annTargetLab || ''),
            targetProg: effTargetProg,
            targetStudentHash: isStudentScope ? adminState.annTargetStudentHash : '',
            targetStudentLabel: isStudentScope ? adminState.annTargetStudentLabel : '',
            expiresAtMs,
            publishAtMs
          }, secret === 'active' ? undefined : secret);
          if (savedAnn && savedAnn.id) {
            const existingIdx = adminState.announcements.findIndex((a) => a.id === savedAnn.id);
            if (existingIdx >= 0) {
              adminState.announcements[existingIdx] = savedAnn;
            } else {
              adminState.announcements.unshift(savedAnn);
            }
            if (adminState.annListFilter && savedAnn.targetProg && adminState.annListFilter !== savedAnn.targetProg) {
              adminState.annListFilter = savedAnn.targetProg;
            }
            if (wasNew) {
              pushAdminHistory({
                label: state.lang === 'en' ? 'Announcement published' : 'Duyuru yayınlandı',
                sub: savedAnn.title,
                undoType: 'ann_create',
                undoData: { id: savedAnn.id }
              });
            } else {
              recordAdminCloudAudit('notice', state.lang === 'en' ? 'Announcement updated' : 'Duyuru güncellendi', savedAnn.title);
            }
            const nowMs = Date.now();
            activeAnnouncementsList = adminState.announcements.filter((a) => a && a.active && (!a.expiresAtMs || a.expiresAtMs > nowMs));
            renderAdminAnnouncementsList(false);
            renderDailyAnnouncements();
            syncAdminHubSummary();
          }
          adminState.editingAnnId = '';
          adminState.annTone = 'info';
          adminState.annActive = true;
          adminState.annTargetScope = 'group';
          adminState.annTargetGroup = '';
          adminState.annTargetLab = '';
          adminState.annTargetProg = lockedProg || '';
          adminState.annTargetStudentHash = '';
          adminState.annTargetStudentLabel = '';
          adminState.annExpiresAtMs = 0;
          adminState.annPublishAtMs = 0;
          document.getElementById('adminAnnTitleInput').value = '';
          document.getElementById('adminAnnMsgInput').value = '';
          const expInp = document.getElementById('adminAnnExpiresInput');
          if (expInp) expInp.value = '';
          const pubInp = document.getElementById('adminAnnPublishAtInput');
          if (pubInp) pubInp.value = '';
          syncAdminAnnPublishAtDisplay();
          syncAdminAnnFormUI();
          showToast(loc.adminAnnSavedToast);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          console.warn('Announcement save error:', err);
          showToast(getAdminSaveErrorMsg(err, loc.adminSaveErrorToast));
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    const btnAdminAnnToggleTarget = document.getElementById('btnAdminAnnToggleTarget');
    if (btnAdminAnnToggleTarget) {
      btnAdminAnnToggleTarget.addEventListener('click', () => {
        setAdminAnnTargetOpen(!adminState.annTargetOpen);
      });
    }

    document.querySelectorAll('[data-admin-students-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const subKey = btn.getAttribute('data-admin-students-subtab') || 'roster';
        switchAdminStudentsSubTab(subKey, true);
      });
    });

    const btnAdminToggleGhConfig = document.getElementById('btnAdminToggleGhConfig');
    if (btnAdminToggleGhConfig) {
      btnAdminToggleGhConfig.addEventListener('click', () => {
        setAdminGhConfigOpen(!adminState.ghConfigOpen);
      });
    }

    document.querySelectorAll('[data-ann-list-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.annListFilter = btn.getAttribute('data-ann-list-filter') || '';
        renderAdminAnnouncementsList(true);
      });
    });

    document.querySelectorAll('[data-ann-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.annStatusFilter = btn.getAttribute('data-ann-status-filter') || 'all';
        renderAdminAnnouncementsList(false);
      });
    });

    document.querySelectorAll('[data-cancel-prog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextProg = btn.getAttribute('data-cancel-prog') === 'en' ? 'en' : 'tr';
        const dir = nextProg === adminState.cancelProg ? 'none' : (nextProg === 'en' ? 'next' : 'prev');
        adminState.cancelProg = nextProg;
        toggleAdminCancelDatePicker(false);
        syncAdminCancelFormDefaults(true);
        renderAdminCancelDaySlots(dir);
      });
    });

    const btnAdminCancelPrevDay = document.getElementById('btnAdminCancelPrevDay');
    if (btnAdminCancelPrevDay) {
      btnAdminCancelPrevDay.addEventListener('click', () => stepAdminCancelDate(-1));
    }
    const btnAdminCancelNextDay = document.getElementById('btnAdminCancelNextDay');
    if (btnAdminCancelNextDay) {
      btnAdminCancelNextDay.addEventListener('click', () => stepAdminCancelDate(1));
    }

    const btnAdminCancelDateTrigger = document.getElementById('btnAdminCancelDateTrigger');
    if (btnAdminCancelDateTrigger) {
      btnAdminCancelDateTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAdminCancelDatePicker();
      });
    }

    const adminCancelDateSearch = document.getElementById('adminCancelDateSearch');
    if (adminCancelDateSearch) {
      adminCancelDateSearch.addEventListener('input', () => {
        renderAdminCancelDateOptions(adminCancelDateSearch.value || '', true);
      });
    }

    document.querySelectorAll('[data-cancel-list-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.cancelListFilterProg = btn.getAttribute('data-cancel-list-filter') || '';
        renderAdminCancelledList(true);
      });
    });

    document.querySelectorAll('[data-cancel-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.cancelStatusFilter = btn.getAttribute('data-cancel-status-filter') || 'all';
        renderAdminCancelledList(false);
      });
    });

    const btnCloseInstructorModal = document.getElementById('btnCloseInstructorModal');
    if (btnCloseInstructorModal) {
      btnCloseInstructorModal.addEventListener('click', () => closeInstructorModal());
    }
    const instructorModalEl = document.getElementById('instructorModal');
    if (instructorModalEl) {
      instructorModalEl.addEventListener('click', (e) => {
        if (e.target === instructorModalEl) closeInstructorModal();
      });
    }
    const btnInstructorShowInSearch = document.getElementById('btnInstructorShowInSearch');
    if (btnInstructorShowInSearch) {
      btnInstructorShowInSearch.addEventListener('click', () => {
        const q = activeDetailModalValue || activeInstructorModalName;
        closeInstructorModal();
        if (!q) return;
        const searchInp = document.getElementById('inputSearchQuery');
        if (searchInp) searchInp.value = q;
        state.searchScope = 'all';
        switchTab('search');
        renderSearchView();
      });
    }

    document.querySelectorAll('[data-mat-prog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.matProg = btn.getAttribute('data-mat-prog') === 'en' ? 'en' : 'tr';
        syncAdminMaterialFormDefaults();
        syncAdminSegmentedControl('adminMatProgChips', 'adminMatProgIndicator', 'data-mat-prog', adminState.matProg, true);
      });
    });

    document.querySelectorAll('[data-mat-list-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.matListFilterProg = btn.getAttribute('data-mat-list-filter') || '';
        renderAdminMaterialsList(true);
      });
    });

    document.querySelectorAll('[data-mat-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.matMode = btn.getAttribute('data-mat-mode') === 'url' ? 'url' : 'file';
        syncAdminMaterialModeUI(true);
      });
    });

    const btnAdminMatDateTrigger = document.getElementById('btnAdminMatDateTrigger');
    if (btnAdminMatDateTrigger) {
      btnAdminMatDateTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAdminMatPicker('date');
      });
    }
    const btnAdminMatSlotTrigger = document.getElementById('btnAdminMatSlotTrigger');
    if (btnAdminMatSlotTrigger) {
      btnAdminMatSlotTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAdminMatPicker('slot');
      });
    }
    const adminMatDateSearch = document.getElementById('adminMatDateSearch');
    if (adminMatDateSearch) {
      adminMatDateSearch.addEventListener('input', () => {
        renderAdminMatDateOptions(adminMatDateSearch.value, true);
      });
    }
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (
        !target.closest('#adminMatDatePickerPanel') &&
        !target.closest('#btnAdminMatDateTrigger') &&
        !target.closest('#adminMatSlotPickerPanel') &&
        !target.closest('#btnAdminMatSlotTrigger')
      ) {
        toggleAdminMatPicker(null, false);
      }
      if (
        !target.closest('#adminCancelDatePickerPanel') &&
        !target.closest('#btnAdminCancelDateTrigger')
      ) {
        toggleAdminCancelDatePicker(false);
      }
    });

    const btnAdminMatClearQueue = document.getElementById('btnAdminMatClearQueue');
    if (btnAdminMatClearQueue) {
      btnAdminMatClearQueue.addEventListener('click', () => {
        adminState.matFileQueue = [];
        adminState.matFileObj = null;
        adminState.matFileName = '';
        adminState.matFileSize = 0;
        const fileInp = document.getElementById('adminMatFileInput') as HTMLInputElement | null;
        if (fileInp) fileInp.value = '';
        setAdminMatUploadProgress(false);
        syncAdminMaterialModeUI(false);
      });
    }

    const adminMatFileInput = document.getElementById('adminMatFileInput') as HTMLInputElement | null;
    if (adminMatFileInput) {
      adminMatFileInput.addEventListener('change', () => {
        const pickedFiles = Array.from(adminMatFileInput.files || []);
        if (pickedFiles.length === 0) return;

        const validFiles: File[] = [];
        let invalidCount = 0;
        let oversizeCount = 0;
        for (const f of pickedFiles) {
          const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
          if (!isPdf) {
            invalidCount += 1;
            continue;
          }
          if (f.size > 50 * 1024 * 1024) {
            oversizeCount += 1;
            continue;
          }
          validFiles.push(f);
        }

        if (invalidCount > 0) {
          showToast(invalidCount === 1 ? 'Geçersiz dosya atlandı (yalnızca PDF).' : `${invalidCount} geçersiz dosya atlandı (yalnızca PDF).`);
        }
        if (oversizeCount > 0) {
          showToast('50 MB üzerindeki PDF dosyaları atlandı. Büyük dosyalar için URL modunu kullanın.');
        }
        if (validFiles.length === 0) {
          adminMatFileInput.value = '';
          return;
        }

        const autoMatchSlotFromName = (sampleName: string) => {
          if (adminState.matSlotLocked || adminState.editingMatId) return;
          try {
            const curDate = document.getElementById('adminMatDateSelect')?.value || state.selectedDate || '';
            const dayObj = getAdminMatScheduleDays().find((d) => d.date === curDate);
            if (dayObj && Array.isArray(dayObj.slots)) {
              const lowerName = (sampleName || '').toLocaleLowerCase('tr-TR');
              const keywordToCode = [
                ['biyofizik', 'BF'],
                ['biophysics', 'BF'],
                ['fizyoloji', 'FİZ'],
                ['physiology', 'FİZ'],
                ['histoloji', 'HE'],
                ['embriyoloji', 'HE'],
                ['histology', 'HE'],
                ['biyokimya', 'TB'],
                ['biochemistry', 'TB'],
                ['anatomi', 'ANA'],
                ['anatomy', 'ANA'],
                ['mikrobiyoloji', 'TMB'],
                ['microbiology', 'TMB'],
                ['biyoistatistik', 'Bİ'],
                ['biostatistics', 'Bİ'],
                ['davranış', 'DB'],
                ['tıp tarihi', 'TT'],
                ['tıbbi biyoloji', 'TB'],
              ];
              let matchedSlot = null;
              for (const [kw, code] of keywordToCode) {
                if (lowerName.includes(kw)) {
                  matchedSlot = dayObj.slots.find((s) => String(s.code || '').toUpperCase().includes(code) || String(s.title || '').toLocaleLowerCase('tr-TR').includes(kw));
                  if (matchedSlot) break;
                }
              }
              if (matchedSlot) {
                populateAdminMatSlotSelect(curDate, matchedSlot.slotNo);
              }
            }
          } catch {}
        };

        // Single-file mode when editing existing PDF or picking 1 file with empty queue & no prior file
        if (adminState.editingMatId || (validFiles.length === 1 && adminState.matFileQueue.length === 0 && !adminState.matFileObj)) {
          const file = validFiles[0];
          adminState.matFileQueue = [];
          adminState.matFileObj = file;
          adminState.matFileData = '';
          adminState.matFileName = file.name;
          adminState.matFileSize = file.size;
          const titleEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
          if (titleEl && !titleEl.value.trim()) {
            titleEl.value = deriveCleanTitleFromPdfFileName(file.name);
          }
          autoMatchSlotFromName(file.name);
          setAdminMatUploadProgress(false);
          syncAdminMaterialModeUI();
          return;
        }

        // Multi-PDF queue mode (2+ files picked, or adding more files onto an existing selection)
        const nextQueue = Array.isArray(adminState.matFileQueue) ? [...adminState.matFileQueue] : [];
        if (nextQueue.length === 0 && adminState.matFileObj) {
          const existingTitle = (document.getElementById('adminMatTitleInput') as HTMLInputElement | null)?.value.trim() || deriveCleanTitleFromPdfFileName(adminState.matFileObj.name);
          nextQueue.push({
            id: `q_${Date.now()}_0_${Math.random().toString(36).slice(2, 6)}`,
            file: adminState.matFileObj,
            title: existingTitle,
            size: adminState.matFileObj.size,
            status: 'pending',
            pct: 0,
          });
        }

        validFiles.forEach((file, idx) => {
          const dup = nextQueue.some((q) => q.file && q.file.name === file.name && q.size === file.size && q.status !== 'done');
          if (dup) return;
          nextQueue.push({
            id: `q_${Date.now()}_${idx + 1}_${Math.random().toString(36).slice(2, 6)}`,
            file,
            title: deriveCleanTitleFromPdfFileName(file.name),
            size: file.size,
            status: 'pending',
            pct: 0,
          });
        });

        adminState.matFileQueue = nextQueue;
        adminState.matFileObj = null;
        adminState.matFileData = '';
        adminState.matFileName = '';
        adminState.matFileSize = 0;
        adminMatFileInput.value = '';
        autoMatchSlotFromName(validFiles[0].name);
        setAdminMatUploadProgress(false);
        syncAdminMaterialModeUI(false);
      });
    }

    const btnClosePdfBanner = document.getElementById('btnClosePdfBanner');
    if (btnClosePdfBanner) {
      btnClosePdfBanner.addEventListener('click', () => closePdfDownloadBanner(true));
    }

    const pdfDownloadOpenLink = document.getElementById('pdfDownloadOpenLink');
    if (pdfDownloadOpenLink) {
      pdfDownloadOpenLink.addEventListener('click', handlePdfBannerOpenClick);
    }
    const pdfDownloadShareBtn = document.getElementById('pdfDownloadShareBtn');
    if (pdfDownloadShareBtn) {
      pdfDownloadShareBtn.addEventListener('click', handlePdfBannerShareClick);
    }

    const btnAdminMatCancelEdit = document.getElementById('btnAdminMatCancelEdit');
    if (btnAdminMatCancelEdit) {
      btnAdminMatCancelEdit.addEventListener('click', () => {
        adminState.editingMatId = '';
        adminState.matSlotLocked = false;
        adminState.matFileObj = null;
        adminState.matFileQueue = [];
        adminState.matFileData = '';
        adminState.matFileName = '';
        adminState.matFileSize = 0;
        adminState.matExistingUrl = '';
        adminState.matExistingChunkCount = 0;
        const titleEl = document.getElementById('adminMatTitleInput');
        const urlEl = document.getElementById('adminMatUrlInput');
        if (titleEl) titleEl.value = '';
        if (urlEl) urlEl.value = '';
        if (adminMatFileInput) adminMatFileInput.value = '';
        setAdminMatUploadProgress(false);
        syncAdminMaterialModeUI();
      });
    }

    const adminMaterialForm = document.getElementById('adminMaterialForm');
    const btnAdminMatCancelUpload = document.getElementById('btnAdminMatCancelUpload') as HTMLButtonElement | null;
    let adminMatUploadAbortController: AbortController | null = null;

    if (btnAdminMatCancelUpload) {
      btnAdminMatCancelUpload.addEventListener('click', () => {
        if (adminMatUploadAbortController) {
          try {
            adminMatUploadAbortController.abort();
          } catch {
            // ignore abort errors
          }
        }
      });
    }

    if (adminMaterialForm) {
      adminMaterialForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const api = window.__INONU_AUTH__;
        if (!api) {
          showToast('Uygulama modülü yüklenemedi. Sayfayı yenileyin.');
          return;
        }
        const secret = ensureAdminSecretReady();
        if (!secret) return;
        const dateVal = (document.getElementById('adminMatDateSelect')?.value || state.selectedDate || '').trim();
        const slotVal = parseInt(document.getElementById('adminMatSlotSelect')?.value || '1', 10) || 1;
        const lockedProg = getActiveAuthSession()?.programAdminLockedProg || '';
        const targetProg = lockedProg || (adminState.matProg === 'en' ? 'en' : 'tr');
        const titleVal = (document.getElementById('adminMatTitleInput')?.value || '').trim();
        const urlVal = (document.getElementById('adminMatUrlInput')?.value || '').trim();
        const isFile = adminState.matMode !== 'url';
        const isMultiQueue = isFile && !adminState.editingMatId && Array.isArray(adminState.matFileQueue) && adminState.matFileQueue.length >= 2;

        if (!dateVal) {
          showToast('Lütfen ders tarihi ve saatini seçin.');
          return;
        }
        if (!isMultiQueue && !titleVal) {
          showToast('Lütfen ders tarihi, saati ve PDF başlığını girin.');
          return;
        }
        if (isFile && !isMultiQueue && !adminState.matFileObj && !adminState.matFileData && !adminState.matExistingUrl && !(adminState.matExistingChunkCount > 0)) {
          showToast('Lütfen cihazdan bir PDF dosyası seçin veya Web Bağlantısı moduna geçin.');
          return;
        }
        if (!isFile && !urlVal) {
          showToast('Lütfen geçerli bir PDF web bağlantısı (URL) girin.');
          return;
        }

        const btn = document.getElementById('btnAdminMatSubmit') as HTMLButtonElement | null;
        const uploadAbort = new AbortController();
        adminMatUploadAbortController = uploadAbort;
        let uploadedUrlToCleanupIfAborted = '';
        const explicitSecret = secret === 'active' ? undefined : secret;

        // Multi-PDF sequential queue upload flow
        if (isMultiQueue) {
          const pendingItems = adminState.matFileQueue.filter((q) => q.status !== 'done');
          if (pendingItems.length === 0) {
            adminState.matFileQueue = [];
            syncAdminMaterialModeUI(false);
            return;
          }
          if (btn) {
            btn.disabled = true;
            btn.textContent = `Yükleniyor (1/${pendingItems.length})`;
          }
          if (btnAdminMatCancelUpload) {
            btnAdminMatCancelUpload.classList.remove('hidden');
          }
          renderAdminMatQueue(true);

          let uploadedCount = 0;
          let failedCount = 0;
          let wasCancelled = false;

          try {
            for (let idx = 0; idx < pendingItems.length; idx += 1) {
              if (uploadAbort.signal.aborted) {
                wasCancelled = true;
                break;
              }
              const qItem = pendingItems[idx];
              const cleanTitle = (qItem.title || '').trim() || deriveCleanTitleFromPdfFileName(qItem.file.name);
              qItem.title = cleanTitle;
              qItem.status = 'uploading';
              qItem.pct = 2;
              updateAdminMatQueueRowStatus(qItem.id, 'uploading', 2);
              setAdminMatUploadProgress(
                true,
                Math.round((idx / pendingItems.length) * 100),
                0,
                qItem.size,
                `Yükleniyor (${idx + 1}/${pendingItems.length}): ${cleanTitle}`
              );
              if (btn) {
                btn.textContent = `Yükleniyor (${idx + 1}/${pendingItems.length} · %0)`;
              }

              try {
                const targetMatId =
                  typeof api.generateLessonMaterialId === 'function'
                    ? api.generateLessonMaterialId(dateVal, slotVal)
                    : `mat_${Date.now()}_${idx}`;
                const uploaded = await api.uploadLessonPdfFile(
                  qItem.file,
                  targetMatId,
                  explicitSecret,
                  (pct, loaded, total) => {
                    if (uploadAbort.signal.aborted) return;
                    qItem.pct = pct;
                    updateAdminMatQueueRowStatus(qItem.id, 'uploading', pct);
                    const overallPct = Math.min(99, Math.round(((idx + pct / 100) / pendingItems.length) * 100));
                    setAdminMatUploadProgress(
                      true,
                      overallPct,
                      loaded,
                      total,
                      `(${idx + 1}/${pendingItems.length}) ${cleanTitle}`
                    );
                    if (btn) {
                      btn.textContent = `Yükleniyor (${idx + 1}/${pendingItems.length} · %${Math.round(pct)})`;
                    }
                  },
                  uploadAbort.signal
                );

                if (uploaded.url) {
                  uploadedUrlToCleanupIfAborted = uploaded.url;
                }
                if (uploadAbort.signal.aborted) {
                  wasCancelled = true;
                  break;
                }

                const savePayload = {
                  id: uploaded.materialId || targetMatId,
                  date: dateVal,
                  slotNo: slotVal,
                  targetProg,
                  title: cleanTitle,
                  sourceType: uploaded.sourceType === 'server' ? 'server' : 'url',
                  pdfUrl: uploaded.url,
                  pdfData: '',
                  chunkCount: 0,
                  pdfName: uploaded.fileName || qItem.file.name,
                  fileSize: uploaded.size || qItem.size,
                };

                const savedMat = await api.saveLessonMaterial(savePayload, explicitSecret);
                uploadedUrlToCleanupIfAborted = '';
                if (savedMat && savedMat.id) {
                  const existingIdx = adminState.materials.findIndex((m) => m.id === savedMat.id);
                  if (existingIdx >= 0) adminState.materials[existingIdx] = savedMat;
                  else adminState.materials.unshift(savedMat);
                  if (adminState.matListFilterProg && savedMat.targetProg && adminState.matListFilterProg !== savedMat.targetProg) {
                    adminState.matListFilterProg = savedMat.targetProg;
                  }
                  applyLoadedLessonMaterialsList(adminState.materials);
                  renderAdminMaterialsList(false);
                  syncAdminHubSummary();
                }
                qItem.status = 'done';
                qItem.pct = 100;
                updateAdminMatQueueRowStatus(qItem.id, 'done', 100);
                uploadedCount += 1;
              } catch (itemErr) {
                const rawErr = itemErr instanceof Error ? itemErr.message : String(itemErr || '');
                if (rawErr === 'UPLOAD_CANCELLED' || uploadAbort.signal.aborted) {
                  qItem.status = 'pending';
                  qItem.pct = 0;
                  updateAdminMatQueueRowStatus(qItem.id, 'pending', 0);
                  wasCancelled = true;
                  break;
                }
                console.warn('Multi PDF item failed:', qItem.file.name, itemErr);
                qItem.status = 'error';
                updateAdminMatQueueRowStatus(qItem.id, 'error', 0);
                failedCount += 1;
              }
            }
          } finally {
            setAdminMatUploadProgress(false);
            if (adminMatUploadAbortController === uploadAbort) {
              adminMatUploadAbortController = null;
            }
            if (btnAdminMatCancelUpload) {
              btnAdminMatCancelUpload.classList.add('hidden');
            }
            if (btn) btn.disabled = false;
          }

          if (wasCancelled) {
            if (uploadedUrlToCleanupIfAborted && typeof api.deleteServerPdfByUrl === 'function') {
              void api.deleteServerPdfByUrl(uploadedUrlToCleanupIfAborted, explicitSecret);
            }
            // Keep unfinished items in queue so admin can resume or clear
            adminState.matFileQueue = adminState.matFileQueue.filter((q) => q.status !== 'done');
            if (adminState.matFileQueue.length === 1) {
              const single = adminState.matFileQueue[0];
              adminState.matFileQueue = [];
              adminState.matFileObj = single.file;
              adminState.matFileName = single.file.name;
              adminState.matFileSize = single.size;
              const mainTitleEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
              if (mainTitleEl) mainTitleEl.value = single.title;
            }
            if (uploadedCount > 0) {
              renderAdminMaterialsList(false);
              syncAdminHubSummary();
            }
            syncAdminMaterialModeUI(false);
            triggerHaptic('light');
            showToast(uploadedCount > 0 ? `İptal edildi (${uploadedCount} PDF kaydedildi)` : 'PDF yükleme iptal edildi');
            return;
          }

          if (uploadedCount > 0) {
            recentSavedPdfSlotKey = `${dateVal}|${slotVal}`;
            renderAdminMaterialsList(false);
            syncAdminHubSummary();
            recordAdminCloudAudit(
              'material',
              `${uploadedCount} Ders PDF'i yüklendi`,
              `${dateVal} · ${slotVal}. Ders (${targetProg.toUpperCase()})`
            );
          }

          if (failedCount === 0) {
            adminState.matFileQueue = [];
            adminState.matSlotLocked = false;
            const titleEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
            if (titleEl) titleEl.value = '';
            if (adminMatFileInput) adminMatFileInput.value = '';
            triggerHaptic('success');
            syncAdminMaterialModeUI(false);
            flashButtonSavedMicroFeedback(btn, `${uploadedCount} PDF Kaydedildi`, 1150, () => {
              syncAdminMaterialModeUI(false);
            });
            showToast(`${uploadedCount} PDF (${targetProg.toUpperCase()}) sırayla kaydedildi`);
          } else {
            adminState.matFileQueue = adminState.matFileQueue.filter((q) => q.status !== 'done');
            syncAdminMaterialModeUI(false);
            showToast(`${uploadedCount} PDF kaydedildi, ${failedCount} PDF yüklenemedi.`);
          }
          return;
        }

        if (btn) {
          btn.disabled = true;
          btn.textContent = isFile && adminState.matFileObj ? 'Yükleniyor...' : 'Kaydediliyor...';
        }
        if (btnAdminMatCancelUpload) {
          btnAdminMatCancelUpload.classList.remove('hidden');
        }
        try {
          const targetMatId =
            adminState.editingMatId ||
            (typeof api.generateLessonMaterialId === 'function' ? api.generateLessonMaterialId(dateVal, slotVal) : undefined);

          const savePayload = {
            id: targetMatId,
            date: dateVal,
            slotNo: slotVal,
            targetProg,
            title: titleVal,
            sourceType: isFile ? 'file' : 'url',
            pdfUrl: isFile ? '' : urlVal,
            pdfData: isFile ? adminState.matFileData : '',
            chunkCount: 0,
            pdfName: isFile ? (adminState.matFileName || `${titleVal}.pdf`) : titleVal,
            fileSize: adminState.matFileSize || undefined
          };

          if (isFile && adminState.matFileObj) {
            setAdminMatUploadProgress(true, 1, 0, adminState.matFileObj.size, 'Cloudflare R2\'ye yükleniyor...');
            await new Promise((r) => requestAnimationFrame(() => r()));
            if (uploadAbort.signal.aborted) {
              throw new Error('UPLOAD_CANCELLED');
            }
            const uploaded = await api.uploadLessonPdfFile(
              adminState.matFileObj,
              targetMatId,
              explicitSecret,
              (pct, loaded, total) => {
                if (uploadAbort.signal.aborted) return;
                setAdminMatUploadProgress(true, pct, loaded, total, pct >= 95 ? 'Kaydediliyor...' : 'Cloudflare R2\'ye yükleniyor...');
                if (btn) {
                  btn.textContent = pct >= 95 ? 'Kaydediliyor...' : `Yükleniyor %${Math.round(pct)}`;
                }
              },
              uploadAbort.signal
            );
            if (uploaded.url) {
              uploadedUrlToCleanupIfAborted = uploaded.url;
            }
            if (uploadAbort.signal.aborted) {
              throw new Error('UPLOAD_CANCELLED');
            }
            savePayload.id = uploaded.materialId || targetMatId;
            if (
              adminState.matExistingUrl &&
              (adminState.matExistingUrl.startsWith('/api/lesson-pdf/') ||
                (typeof api.isR2ManagedPdfUrl === 'function' && api.isR2ManagedPdfUrl(adminState.matExistingUrl)))
            ) {
              void api.deleteServerPdfByUrl(adminState.matExistingUrl, explicitSecret);
            }
            if (uploaded.url) {
              savePayload.sourceType = uploaded.sourceType === 'server' ? 'server' : 'url';
              savePayload.chunkCount = 0;
              savePayload.pdfUrl = uploaded.url;
              savePayload.pdfData = '';
              savePayload.pdfName = uploaded.fileName;
              savePayload.fileSize = uploaded.size;
            } else {
              throw new Error('CLOUDFLARE_UPLOAD_FAILED');
            }
            setAdminMatUploadProgress(true, 100, uploaded.size, uploaded.size, 'Veritabanına kaydediliyor...');
          } else if (isFile && adminState.matExistingChunkCount > 0) {
            savePayload.sourceType = 'chunks';
            savePayload.chunkCount = adminState.matExistingChunkCount;
            savePayload.pdfUrl = '';
            savePayload.pdfData = '';
          } else if (isFile && adminState.matExistingUrl) {
            savePayload.sourceType = adminState.matExistingUrl.startsWith('/api/lesson-pdf/') ? 'server' : 'url';
            savePayload.chunkCount = 0;
            savePayload.pdfUrl = adminState.matExistingUrl;
            savePayload.pdfData = '';
          }

          if (uploadAbort.signal.aborted) {
            throw new Error('UPLOAD_CANCELLED');
          }

          const wasEditingMat = Boolean(adminState.editingMatId);
          const savedMat = await api.saveLessonMaterial(savePayload, explicitSecret);
          uploadedUrlToCleanupIfAborted = '';
          if (savedMat && savedMat.id) {
            const existingIdx = adminState.materials.findIndex((m) => m.id === savedMat.id);
            if (existingIdx >= 0) {
              adminState.materials[existingIdx] = savedMat;
            } else {
              adminState.materials.unshift(savedMat);
            }
            if (adminState.matListFilterProg && savedMat.targetProg && adminState.matListFilterProg !== savedMat.targetProg) {
              adminState.matListFilterProg = savedMat.targetProg;
            }
            applyLoadedLessonMaterialsList(adminState.materials);
            renderAdminMaterialsList(false);
            syncAdminHubSummary();
            recordAdminCloudAudit(
              'material',
              wasEditingMat ? "Ders PDF'i güncellendi" : "Ders PDF'i eklendi",
              `${dateVal} · ${slotVal}. Ders (${targetProg.toUpperCase()}) — ${titleVal}`
            );
          }
          adminState.editingMatId = '';
          adminState.matSlotLocked = false;
          adminState.matFileObj = null;
          adminState.matFileQueue = [];
          adminState.matFileData = '';
          adminState.matFileName = '';
          adminState.matFileSize = 0;
          adminState.matExistingUrl = '';
          adminState.matExistingChunkCount = 0;
          const titleEl = document.getElementById('adminMatTitleInput');
          const urlEl = document.getElementById('adminMatUrlInput');
          if (titleEl) titleEl.value = '';
          if (urlEl) urlEl.value = '';
          if (adminMatFileInput) adminMatFileInput.value = '';
          setAdminMatUploadProgress(false);
          recentSavedPdfSlotKey = `${dateVal}|${slotVal}`;
          triggerHaptic('success');
          syncAdminMaterialModeUI();
          flashButtonSavedMicroFeedback(btn, 'Kaydedildi', 1050, () => {
            syncAdminMaterialModeUI(false);
          });
          showToast(`Ders PDF'i (${targetProg.toUpperCase()}) kaydedildi`);
        } catch (err) {
          setAdminMatUploadProgress(false);
          const rawErr = err instanceof Error ? err.message : String(err || '');
          if (rawErr === 'UPLOAD_CANCELLED' || uploadAbort.signal.aborted) {
            if (uploadedUrlToCleanupIfAborted && typeof api.deleteServerPdfByUrl === 'function') {
              void api.deleteServerPdfByUrl(uploadedUrlToCleanupIfAborted, explicitSecret);
            }
            syncAdminMaterialModeUI(false);
            triggerHaptic('light');
            showToast('PDF yükleme iptal edildi');
          } else {
            console.warn('Lesson material save error:', err);
            syncAdminMaterialModeUI(false);
            if (rawErr === 'FILE_TOO_LARGE' || rawErr === 'PDF_TOO_LARGE' || rawErr === 'FILE_TOO_LARGE_STATIC') {
              showToast('PDF dosyası en fazla 50 MB olabilir. Daha büyük dosyalar için URL modunu kullanın.');
            } else if (rawErr === 'INVALID_PDF_FILE' || rawErr === 'INVALID_PDF_SIGNATURE') {
              showToast('Lütfen geçerli bir PDF dosyası seçin.');
            } else if (rawErr === 'CLOUDFLARE_WORKER_NOT_DEPLOYED') {
              showToast('Cloudflare Worker kodu henüz yüklenmemiş (varsayılan Hello World dönüyor).');
            } else if (rawErr === 'CLOUDFLARE_AUTH_FAILED') {
              showToast('Cloudflare ADMIN_SECRET eşleşmiyor. Worker gizli anahtarını kontrol edin.');
            } else if (rawErr === 'CLOUDFLARE_BUCKET_NOT_BOUND') {
              showToast('Cloudflare R2 bağlantısı (MY_BUCKET) tanımlı değil.');
            } else if (rawErr === 'CLOUDFLARE_UPLOAD_FAILED') {
              showToast('Cloudflare R2 yüklemesi başarısız oldu. Worker ayarlarını ve bağlantınızı kontrol edin.');
            } else if (rawErr === 'FIREBASE_QUOTA_EXCEEDED') {
              showToast('Günlük veritabanı kotası doldu. Daha sonra tekrar deneyin.');
            } else if (rawErr === 'ADMIN_AUTH_FAILED') {
              showToast('Yönetici oturumu doğrulanamadı.');
            } else {
              showToast('PDF yüklenemedi. Lütfen tekrar deneyin.');
            }
          }
        } finally {
          if (adminMatUploadAbortController === uploadAbort) {
            adminMatUploadAbortController = null;
          }
          if (btnAdminMatCancelUpload) {
            btnAdminMatCancelUpload.classList.add('hidden');
          }
          if (btn) btn.disabled = false;
        }
      });
    }

    document.querySelectorAll('[data-add-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.addGroup = btn.getAttribute('data-add-group') || 'I';
        syncAdminAddStudentChips();
      });
    });
    document.querySelectorAll('[data-add-lab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.addLab = btn.getAttribute('data-add-lab') || '';
        syncAdminAddStudentChips();
      });
    });
    document.querySelectorAll('[data-add-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.addLang = btn.getAttribute('data-add-lang') === 'en' ? 'en' : 'tr';
        if (adminState.addLang === 'en') {
          adminState.addLab = '';
        }
        syncAdminAddStudentChips();
      });
    });

    const adminAddSidEl = document.getElementById('adminAddSid');
    if (adminAddSidEl) {
      adminAddSidEl.addEventListener('input', () => {
        adminAddSidEl.value = adminAddSidEl.value.replace(/\D+/g, '').slice(0, 11);
      });
    }
    const adminAddStudentForm = document.getElementById('adminAddStudentForm');
    if (adminAddStudentForm) {
      adminAddStudentForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const loc = I18N[state.lang];
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        const sid = api.normalizeStudentId(document.getElementById('adminAddSid').value);
        const fullName = document.getElementById('adminAddName').value.trim().toLocaleUpperCase('tr-TR');
        if (!/^01\d{9}$/.test(sid)) {
          showToast(loc.authErrFormat);
          return;
        }
        if (!fullName) {
          showToast(loc.adminNameRequired);
          return;
        }
        const btn = document.getElementById('btnAdminSaveNewStudent');
        if (btn) btn.disabled = true;
        try {
          const existsLocally = Array.isArray(adminState.students) && adminState.students.some((st) => st.studentId === sid);
          if (existsLocally) {
            showToast(loc.adminDuplicateStudentToast);
            return;
          }
          if (typeof api.isStudentAlreadyRegistered === 'function') {
            const alreadyRegistered = await api.isStudentAlreadyRegistered(sid);
            if (alreadyRegistered) {
              showToast(loc.adminDuplicateStudentToast);
              return;
            }
          }
          await api.addOrUpdateCustomStudent({
            studentId: sid,
            fullName,
            group: adminState.addGroup,
            labGroup: adminState.addLang === 'en' ? '' : adminState.addLab,
            prog: adminState.addLang,
            active: true
          }, secret === 'active' ? undefined : secret, { rejectIfExists: true });
          document.getElementById('adminAddSid').value = '';
          document.getElementById('adminAddName').value = '';
          adminCloudDirty.students = true;
          await refreshAdminCloudData('students');
          recordAdminCloudAudit(
            'student',
            'Öğrenci eklendi',
            `${fullName.toLocaleUpperCase('tr-TR')} (•••${sid.slice(-4)} · ${adminState.addLang.toUpperCase()} · MBU ${adminState.addGroup})`
          );
          showToast(loc.adminStudentSavedToast);
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          if (err && err.message === 'DUPLICATE_STUDENT_ID') {
            showToast(loc.adminDuplicateStudentToast);
          } else {
            console.warn('Add student error:', err);
            showToast(loc.adminSaveErrorToast);
          }
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    const btnAdminCancelStudentEdit = document.getElementById('btnAdminCancelStudentEdit');
    if (btnAdminCancelStudentEdit) {
      btnAdminCancelStudentEdit.addEventListener('click', () => {
        adminState.editingStudent = null;
        adminState.deleteConfirmStudentHash = '';
        syncAdminStudentEditorUI();
      });
    }
    document.querySelectorAll('[data-edit-mbu]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!adminState.editingStudent) return;
        adminState.editingStudent.myMbuGroup = btn.getAttribute('data-edit-mbu') || '';
        syncAdminStudentEditorUI();
      });
    });
    document.querySelectorAll('[data-edit-lab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!adminState.editingStudent) return;
        adminState.editingStudent.myLabGroup = btn.getAttribute('data-edit-lab') || '';
        syncAdminStudentEditorUI();
      });
    });
    document.querySelectorAll('[data-edit-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!adminState.editingStudent) return;
        adminState.editingStudent.otherGroupMode = btn.getAttribute('data-edit-mode') === 'hide' ? 'hide' : 'dim';
        syncAdminStudentEditorUI();
      });
    });
    document.querySelectorAll('[data-edit-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!adminState.editingStudent) return;
        const nextLang = btn.getAttribute('data-edit-lang') === 'en' ? 'en' : 'tr';
        adminState.editingStudent.lang = nextLang;
        syncAdminStudentEditorUI();
      });
    });
    const btnAdminEditActiveToggle = document.getElementById('btnAdminEditActiveToggle');
    if (btnAdminEditActiveToggle) {
      btnAdminEditActiveToggle.addEventListener('click', () => {
        if (!adminState.editingStudent) return;
        const api = window.__INONU_AUTH__;
        if (api && typeof api.isAdminStudentHash === 'function' && api.isAdminStudentHash(adminState.editingStudent.authHash)) {
          showToast(I18N[state.lang].adminCannotModifyAdminToast);
          return;
        }
        adminState.editingStudent.active = !adminState.editingStudent.active;
        syncAdminStudentEditorUI();
      });
    }
    const btnAdminSaveStudentEdit = document.getElementById('btnAdminSaveStudentEdit');
    if (btnAdminSaveStudentEdit) {
      btnAdminSaveStudentEdit.addEventListener('click', async () => {
        const loc = I18N[state.lang];
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        if (!adminState.editingStudent) return;
        const target = { ...adminState.editingStudent };
        const editedName = document.getElementById('adminEditNameInput').value.trim().toLocaleUpperCase('tr-TR');
        const effLang = target.lang === 'en' ? 'en' : 'tr';
        const effLab = target.myLabGroup || '';
        const finalName = (editedName || String(target.fullName || '')).trim().toLocaleUpperCase('tr-TR');
        const prevStudents = Array.isArray(adminState.students) ? [...adminState.students] : [];

        // Optimistic local update: update in adminState.students immediately
        const targetIndex = adminState.students.findIndex((st) => (
          (target.authHash && st.authHash === target.authHash) ||
          (target.cloudKey && st.cloudKey === target.cloudKey) ||
          (target.studentId && st.studentId === target.studentId)
        ));
        if (targetIndex >= 0) {
          adminState.students[targetIndex] = {
            ...adminState.students[targetIndex],
            fullName: finalName,
            myMbuGroup: target.myMbuGroup,
            myLabGroup: effLab,
            otherGroupMode: target.otherGroupMode,
            lang: effLang,
            source: target.source,
            active: target.active,
            updatedAtMs: Date.now()
          };
        }

        // Instant UI feedback: close card, re-render and show toast with 0ms delay
        adminState.editingStudent = null;
        syncAdminStudentEditorUI();
        renderAdminStudentsList();
        showToast(loc.adminStudentUpdatedToast);

        // Background cloud save (non-blocking)
        try {
          await api.adminSaveStudentSettings({
            cloudKey: target.cloudKey,
            authHash: target.authHash,
            studentId: target.studentId,
            last4: target.last4,
            fullName: finalName,
            myMbuGroup: target.myMbuGroup,
            myLabGroup: effLab,
            otherGroupMode: target.otherGroupMode,
            lang: effLang,
            source: target.source,
            active: target.active
          }, secret === 'active' ? undefined : secret);
          recordAdminCloudAudit(
            'student',
            'Öğrenci bilgileri güncellendi',
            `${finalName} (${effLang.toUpperCase()}${target.myMbuGroup ? ` · MBU ${target.myMbuGroup}` : ''}${target.active === false ? ' · Pasif' : ''})`
          );
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          // Revert optimistic state on unexpected failure
          adminState.students = prevStudents;
          renderAdminStudentsList();
          if (err && err.message === 'CANNOT_DEACTIVATE_ADMIN') {
            showToast(loc.adminCannotModifyAdminToast);
          } else {
            console.warn('Student save error:', err);
            showToast(loc.adminSaveErrorToast);
          }
        }
      });
    }
    const btnAdminDeleteCustomStudent = document.getElementById('btnAdminDeleteCustomStudent');
    if (btnAdminDeleteCustomStudent) {
      btnAdminDeleteCustomStudent.addEventListener('click', async () => {
        const loc = I18N[state.lang];
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret || !adminState.editingStudent) return;
        const hash = adminState.editingStudent.authHash;
        if (!hash) return;
        if (typeof api.isAdminStudentHash === 'function' && api.isAdminStudentHash(hash)) {
          showToast(loc.adminCannotModifyAdminToast);
          return;
        }
        if (adminState.deleteConfirmStudentHash !== hash) {
          adminState.deleteConfirmStudentHash = hash;
          syncAdminStudentEditorUI();
          return;
        }
        adminState.deleteConfirmStudentHash = '';
        const target = { ...adminState.editingStudent };
        const prevStudents = Array.isArray(adminState.students) ? [...adminState.students] : [];

        // Optimistic local deletion: remove immediately from list
        adminState.students = adminState.students.filter((st) => (
          !(target.authHash && st.authHash === target.authHash) &&
          !(target.cloudKey && st.cloudKey === target.cloudKey)
        ));
        adminState.editingStudent = null;
        syncAdminStudentEditorUI();
        renderAdminStudentsList();
        showToast(loc.adminStudentDeletedToast);

        try {
          await api.deleteCustomStudent(
            hash,
            target.cloudKey,
            secret === 'active' ? undefined : secret,
            target
          );
          recordAdminCloudAudit(
            'student',
            'Öğrenci silindi',
            `${String(target.fullName || '').toLocaleUpperCase('tr-TR')} (${target.maskedId || `•••${target.last4 || ''}`})`
          );
          void queueAutoPushDataJsonToGitHub(false);
        } catch (err) {
          // Revert on failure
          adminState.students = prevStudents;
          renderAdminStudentsList();
          if (err && err.message === 'CANNOT_DELETE_ADMIN') {
            showToast(loc.adminCannotModifyAdminToast);
          } else {
            console.warn('Delete student error:', err);
            showToast(loc.adminSaveErrorToast);
          }
        }
      });
    }

    const adminStudentFilterInput = document.getElementById('adminStudentFilterInput');
    if (adminStudentFilterInput) {
      adminStudentFilterInput.addEventListener('input', renderAdminStudentsList);
    }
    const btnClearAdminStudentFilter = document.getElementById('btnClearAdminStudentFilter');
    if (btnClearAdminStudentFilter) {
      btnClearAdminStudentFilter.addEventListener('click', () => {
        if (adminStudentFilterInput) {
          adminStudentFilterInput.value = '';
        }
        renderAdminStudentsList();
      });
    }
    document.querySelectorAll('[data-filter-sgroup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminState.studentFilterGroup = btn.getAttribute('data-filter-sgroup') || '';
        renderAdminStudentsList();
      });
    });

    const adminPwdForm = document.getElementById('adminPwdForm');
    if (adminPwdForm) {
      adminPwdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const loc = I18N[state.lang];
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!api || !secret) return;
        const newPwd = document.getElementById('adminNewPwdInput').value.trim();
        if (newPwd.length < 4) {
          showToast(loc.adminPwdInvalidToast);
          return;
        }
        const btn = document.getElementById('btnAdminSaveNewPwd');
        if (btn) btn.disabled = true;
        try {
          const res = await api.updateAdminPassword(newPwd, secret === 'active' ? undefined : secret);
          if (res.ok) {
            if (res.newWriteSecret) {
              const curSaved = loadStore('authSession', null);
              if (curSaved && typeof curSaved === 'object') {
                saveStore('authSession', { ...curSaved, adminSecret: res.newWriteSecret });
              }
            }
            storeAdminPasswordCredential(newPwd);
            document.getElementById('adminNewPwdInput').value = '';
            showToast(loc.adminPwdUpdatedToast);
          } else {
            showToast(loc.adminSaveErrorToast);
          }
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    async function setAdminSiteRequireLoginMode(nextVal) {
      const loc = I18N[state.lang];
      const api = window.__INONU_AUTH__;
      const secret = ensureAdminSecretReady();
      if (!api || !secret || typeof api.saveSiteAccessSettings !== 'function') return;

      const prevVal = siteRequireStudentLogin;
      const prevTs = siteAccessUpdatedAtMs;
      const nowTs = Math.max(Date.now(), prevTs + 1);
      siteRequireStudentLogin = Boolean(nextVal);
      siteAccessUpdatedAtMs = nowTs;
      saveStore('siteRequireLoginCache', siteRequireStudentLogin);
      saveStore('siteAccessUpdatedAtMs', siteAccessUpdatedAtMs);
      syncAdminSiteAccessUI();
      syncSiteAccessGateUI();
      showToast(siteRequireStudentLogin ? loc.adminSiteAccessToastLocked : loc.adminSiteAccessToastPublic);

      const toggleBtn = document.getElementById('btnToggleSiteRequireLogin');
      if (toggleBtn) toggleBtn.disabled = true;
      try {
        const saved = await api.saveSiteAccessSettings(
          siteRequireStudentLogin,
          secret === 'active' ? undefined : secret,
          siteRequireLoginForPdf,
        );
        if (saved && typeof saved === 'object') {
          applySiteAccessSettings(saved);
        }
        pushAdminHistory({
          label: siteRequireStudentLogin
            ? (state.lang === 'en' ? 'Site locked (login required)' : 'Site kilidi açıldı (giriş zorunlu)')
            : (state.lang === 'en' ? 'Site unlocked (public access)' : 'Site kilidi kapatıldı (herkese açık)'),
          undoType: 'site_lock',
          undoData: { prevVal }
        });
        void queueAutoPushDataJsonToGitHub(false);
      } catch (err) {
        siteRequireStudentLogin = prevVal;
        siteAccessUpdatedAtMs = prevTs;
        saveStore('siteRequireLoginCache', prevVal);
        saveStore('siteAccessUpdatedAtMs', prevTs);
        syncAdminSiteAccessUI();
        syncSiteAccessGateUI();
        console.warn('Site access toggle save error:', err);
        showToast(loc.adminSaveErrorToast);
      } finally {
        if (toggleBtn) toggleBtn.disabled = false;
      }
    }

    const btnToggleSiteRequireLogin = document.getElementById('btnToggleSiteRequireLogin');
    if (btnToggleSiteRequireLogin) {
      btnToggleSiteRequireLogin.addEventListener('click', () => {
        void setAdminSiteRequireLoginMode(!siteRequireStudentLogin);
      });
    }

    async function setAdminPdfRequireLoginMode(nextVal) {
      const loc = I18N[state.lang];
      const api = window.__INONU_AUTH__;
      const secret = ensureAdminSecretReady();
      if (!api || !secret || typeof api.saveSiteAccessSettings !== 'function') return;

      const prevVal = siteRequireLoginForPdf;
      const prevTs = siteAccessUpdatedAtMs;
      const nowTs = Math.max(Date.now(), prevTs + 1);
      siteRequireLoginForPdf = Boolean(nextVal);
      siteAccessUpdatedAtMs = nowTs;
      saveStore('siteRequireLoginForPdfCache', siteRequireLoginForPdf);
      saveStore('siteAccessUpdatedAtMs', siteAccessUpdatedAtMs);
      syncAdminPdfAccessUI();
      showToast(siteRequireLoginForPdf ? loc.adminPdfAccessToastLocked : loc.adminPdfAccessToastPublic);

      const toggleBtn = document.getElementById('btnTogglePdfRequireLogin');
      if (toggleBtn) toggleBtn.disabled = true;
      try {
        const saved = await api.saveSiteAccessSettings(
          siteRequireStudentLogin,
          secret === 'active' ? undefined : secret,
          siteRequireLoginForPdf,
        );
        if (saved && typeof saved === 'object') {
          applySiteAccessSettings(saved);
        }
        pushAdminHistory({
          label: siteRequireLoginForPdf
            ? (state.lang === 'en' ? 'PDF download locked (login required)' : 'PDF indirme kilidi açıldı (giriş zorunlu)')
            : (state.lang === 'en' ? 'PDF download unlocked (public access)' : 'PDF indirme kilidi kapatıldı (herkese açık)'),
          undoType: 'pdf_lock',
          undoData: { prevVal }
        });
        void queueAutoPushDataJsonToGitHub(false);
      } catch (err) {
        siteRequireLoginForPdf = prevVal;
        siteAccessUpdatedAtMs = prevTs;
        saveStore('siteRequireLoginForPdfCache', prevVal);
        saveStore('siteAccessUpdatedAtMs', prevTs);
        syncAdminPdfAccessUI();
        console.warn('PDF access toggle save error:', err);
        showToast(loc.adminSaveErrorToast);
      } finally {
        if (toggleBtn) toggleBtn.disabled = false;
      }
    }

    const btnTogglePdfRequireLogin = document.getElementById('btnTogglePdfRequireLogin');
    if (btnTogglePdfRequireLogin) {
      btnTogglePdfRequireLogin.addEventListener('click', () => {
        void setAdminPdfRequireLoginMode(!siteRequireLoginForPdf);
      });
    }

    const btnAdminSyncRemoteDataJson = document.getElementById('btnAdminSyncRemoteDataJson');
    if (btnAdminSyncRemoteDataJson) {
      btnAdminSyncRemoteDataJson.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const loc = I18N[state.lang];
        if (!api || typeof api.syncStaticCacheWithRemoteDataJson !== 'function') return;
        btnAdminSyncRemoteDataJson.disabled = true;
        try {
          const ok = await api.syncStaticCacheWithRemoteDataJson();
          await refreshAdminCloudData('all', { includeAccess: true, markAllDirty: true });
          await refreshDailyAnnouncements(true);
          showToast(ok ? loc.adminDataJsonSyncedToast : loc.adminDataJsonSyncEmptyToast);
        } finally {
          btnAdminSyncRemoteDataJson.disabled = false;
        }
      });
    }

    const ghPersistInputs = ['adminGhRepoInput', 'adminGhBranchInput', 'adminGhPathInput', 'adminGhTokenInput'];
    ghPersistInputs.forEach((inputId) => {
      const el = document.getElementById(inputId);
      if (el) {
        el.addEventListener('input', () => {
          saveGhPublishConfig(readLiveGhPublishConfig());
        });
      }
    });

    const btnAdminPushGitHubDataJson = document.getElementById('btnAdminPushGitHubDataJson');
    if (btnAdminPushGitHubDataJson) {
      btnAdminPushGitHubDataJson.addEventListener('click', async () => {
        const api = window.__INONU_AUTH__;
        const loc = I18N[state.lang];
        if (!api || typeof api.publishDataJsonToGitHub !== 'function') return;
        const liveCfg = readLiveGhPublishConfig();
        if (!isValidGhOrGistConfig(liveCfg)) {
          showToast(loc.adminDataJsonGhMissingToast);
          return;
        }
        saveGhPublishConfig(liveCfg);
        btnAdminPushGitHubDataJson.disabled = true;
        try {
          const cleanRepo = liveCfg.repo.trim();
          const isGist = isGistInput(cleanRepo);
          const parts = cleanRepo.split('/').map((s) => s.trim()).filter(Boolean);
          await api.publishDataJsonToGitHub({
            owner: isGist ? '' : (parts[0] || ''),
            repo: cleanRepo,
            branch: liveCfg.branch,
            path: liveCfg.path,
            token: liveCfg.token,
          });
          showToast(loc.adminDataJsonGhPushedToast);
        } catch (err) {
          console.warn('GitHub data.json push failed:', err);
          showToast(loc.adminDataJsonGhErrorToast);
        } finally {
          btnAdminPushGitHubDataJson.disabled = false;
        }
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      // Primary centralized topmost-only Escape handling runs in backNavigation.ts
      if (window.__INONU_BACK_NAV__?.closeTopmost) return;
      const dtModal = document.getElementById('adminDateTimeModal');
      if (dtModal && !dtModal.classList.contains('hidden')) {
        closeAdminDateTimeModal();
        return;
      }
      const quickModal = document.getElementById('adminSlotQuickModal');
      if (quickModal && !quickModal.classList.contains('hidden')) {
        closeAdminSlotQuickModal();
        return;
      }
      toggleAdminMatPicker(null, false);
      toggleAdminCancelDatePicker(false);
      closeSettingsMenu();
      closePaletteModal();
      closeAdminModal();
      closeAuthModal();
      closeFoodPhotoModal();
      closeFoodDateModal();
      closeNoteModal();
      closeLessonPdfsModal();
      closeGroupModal();
      closeInstallModal();
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (!checkIsStandalone()) {
        try { localStorage.removeItem('inonu_pwa_installed'); } catch (err) {}
        showInstallUI();
        if (installActionWrap) {
          installActionWrap.classList.remove('hidden');
        }
      }
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      try { localStorage.setItem('inonu_pwa_installed', 'true'); } catch (err) {}
      hideInstallUI();
    });

    if (btnInstallApp) {
      btnInstallApp.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        await deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          deferredInstallPrompt = null;
          try { localStorage.setItem('inonu_pwa_installed', 'true'); } catch (err) {}
          hideInstallUI();
        }
      });
    }

    window.addEventListener('online', () => {
      updateOfflineBannerUI();
      showToast(t('onlineToast'));
      const api = window.__INONU_AUTH__;
      if (api && typeof api.flushPendingStudentPrefsSync === 'function') {
        void api.flushPendingStudentPrefsSync();
      }
      void verifyActiveStudentSessionNow();
      void syncActiveStudentCloudPrefs(false);
      if (state.activeTab === 'food') {
        void renderFoodView(true);
      }
    });
    window.addEventListener('offline', () => {
      updateOfflineBannerUI();
      showToast(t('offlineToast'));
    });
    window.addEventListener('inonu-read-stats-changed', () => {
      const modal = document.getElementById('adminModal');
      if (modal && !modal.classList.contains('hidden') && adminState.activeTab === 'announcements') {
        renderAdminAnnouncementsList(false);
      }
    });
    window.addEventListener('inonu-cloud-synced', () => {
      updateOfflineBannerUI();
    });
    let lastVisibleTodayIso = getTodayIso();
    let lastVisibleDefaultDate = getBestDefaultDate();
    let lastResumeRefreshAt = Date.now();

    const handleAppResume = () => {
      if (document.hidden) return;
      void verifyActiveStudentSessionNow();

      const now = Date.now();
      const nowTodayIso = getTodayIso();
      const nowDefaultDate = getBestDefaultDate();
      const dayRolledOver = nowTodayIso !== lastVisibleTodayIso;

      if (dayRolledOver) {
        if (state.selectedDate === lastVisibleDefaultDate) {
          state.selectedDate = nowDefaultDate;
        }
        if (state.foodDateISO === lastVisibleTodayIso) {
          state.foodDateISO = nowTodayIso;
        }
        lastVisibleTodayIso = nowTodayIso;
        lastVisibleDefaultDate = nowDefaultDate;
      }

      if (dayRolledOver || now - lastResumeRefreshAt > 45000) {
        lastResumeRefreshAt = now;
        lastDailyRenderSig = '';
        if (state.activeTab === 'daily') renderDailyView();
        else if (state.activeTab === 'weekly') renderWeeklyView();
        else if (state.activeTab === 'food') renderFoodView();
        else if (state.activeTab === 'info') renderInfoView();

        if (navigator.onLine) {
          void refreshDailyAnnouncements(false);
          void refreshLessonMaterials(false);
        }
      }
    };

    document.addEventListener('visibilitychange', handleAppResume);
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) handleAppResume();
    });

    let indicatorsResizeRaf = 0;
    window.addEventListener('resize', () => {
      if (indicatorsResizeRaf) return;
      indicatorsResizeRaf = requestAnimationFrame(() => {
        indicatorsResizeRaf = 0;
        updateTabIndicator(state.activeTab, false);
        updateSegmentedIndicator(
          document.getElementById('langSegmentedBar'),
          document.getElementById('langSegmentedIndicator'),
          state.lang === 'tr' ? document.getElementById('btnLangTr') : document.getElementById('btnLangEn'),
          false
        );
        updateSegmentedIndicator(
          document.getElementById('authLangSegmentedBar'),
          document.getElementById('authLangSegmentedIndicator'),
          state.lang === 'tr' ? document.getElementById('btnAuthLangTr') : document.getElementById('btnAuthLangEn'),
          false
        );
        const days = getScheduleDays();
        const curDay = days.find((d) => d.date === state.selectedDate);
        if (state.activeTab === 'daily') {
          const todayTarget = getBestDefaultDate();
          const tomTarget = getTomorrowTargetDate();
          const activeBannerBtn = state.selectedDate === todayTarget
            ? document.getElementById('btnBannerToday')
            : (state.selectedDate === tomTarget ? document.getElementById('btnBannerTomorrow') : null);
          updateSegmentedIndicator(
            document.getElementById('dailyBannerSegmentedBar'),
            document.getElementById('dailyBannerSegmentedIndicator'),
            activeBannerBtn,
            false
          );
        }
        if (state.activeTab === 'weekly') {
          const activeKBtn = ['1', '2', '3', '4', '5'].includes(state.weeklyFilterKurul)
            ? document.getElementById(`btnFilterKurul${state.weeklyFilterKurul}`)
            : document.getElementById('btnFilterKurulAll');
          updateSegmentedIndicator(
            document.getElementById('weeklyViewModeBar'),
            document.getElementById('weeklyViewModeIndicator'),
            state.weeklyDisplayMode === 'compact'
              ? document.getElementById('btnWeeklyModeCompact')
              : document.getElementById('btnWeeklyModeCards'),
            false
          );
          updateSegmentedIndicator(
            document.getElementById('weeklyKurulSegmentedBar'),
            document.getElementById('weeklyKurulSegmentedIndicator'),
            activeKBtn,
            false
          );
          const pillsEl = document.getElementById('weekSelectorPills');
          const weekIndEl = document.getElementById('weekSelectorIndicator');
          const activeWeekPill = pillsEl && Array.from(pillsEl.querySelectorAll('button')).find((b) => b.classList.contains('text-white'));
          updateSegmentedIndicator(pillsEl, weekIndEl, activeWeekPill || null, false, 'segmented-pill-indicator-blue');
        }
        if (state.activeTab === 'food') {
          updateSegmentedIndicator(
            document.getElementById('foodModeSegmentedBar'),
            document.getElementById('foodModeSegmentedIndicator'),
            state.foodViewMode === 'weekly' ? document.getElementById('btnFoodModeWeekly') : document.getElementById('btnFoodModeDaily'),
            false
          );
        }
        const adminModalEl = document.getElementById('adminModal');
        if (adminModalEl && !adminModalEl.classList.contains('hidden')) {
          syncAllAdminSegmentedIndicators(false);
        }
        const carousel = document.getElementById('weekCarousel');
        if (curDay && carousel.clientWidth > 0) {
          const weeks = getUniqueWeeks();
          const idx = weeks.findIndex((w) => w.key === `${curDay.kurulNo}-${curDay.haftaNo}`);
          if (idx >= 0) carousel.scrollLeft = idx * carousel.clientWidth;
        }
        const foodCarousel = document.getElementById('foodWeekCarousel');
        if (foodCarousel && foodCarousel.clientWidth > 0 && state.foodDateISO) {
          const foodWeeks = getFoodCarouselWeeks(state.foodDateISO);
          const activeMon = getWeekdaysForISO(state.foodDateISO)[0].iso;
          const fIdx = foodWeeks.findIndex((w) => w[0].iso === activeMon);
          if (fIdx >= 0) foodCarousel.scrollLeft = fIdx * foodCarousel.clientWidth;
        }
      });
    }, { passive: true });

    let navScrollPersistTimer = null;
    window.addEventListener('scroll', () => {
      if (!navStateReady) return;
      clearTimeout(navScrollPersistTimer);
      navScrollPersistTimer = setTimeout(persistNavViewState, 220);
    }, { passive: true });
    window.addEventListener('pagehide', persistNavViewState);
    window.addEventListener('beforeunload', persistNavViewState);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) persistNavViewState();
    });

    const initialScrollY = (savedNav && typeof savedNav.scrollY === 'number' && savedNav.scrollY > 0) ? savedNav.scrollY : 0;
    navStateReady = true;
    hydrateCachedLessonMaterials();
    switchTab(restoredTab, false, true);
    updateAuthSessionSummary();
    syncAdminSiteAccessUI();
    syncAdminPdfAccessUI();
    syncSiteAccessGateUI();
    syncActiveStudentCloudPrefs();
    refreshDailyAnnouncements(true);
    void refreshLessonMaterials(true);
    requestAnimationFrame(() => {
      if (!isSiteLoginLocked()) {
        updateTabIndicator(restoredTab, false);
      }
      if (initialScrollY > 0 && !isSiteLoginLocked()) {
        setInstantWindowScroll(initialScrollY);
        updateHeaderScrollState();
      }
    });

    let inonuAuthHooksBound = false;
    let announcementsUnsub = null;

    function bindInonuAuthHooks() {
      const api = window.__INONU_AUTH__;
      if (!api || inonuAuthHooksBound) return;
      inonuAuthHooksBound = true;
      const session = getActiveAuthSession();
      if (session && (session.isAdmin || session.isProgramAdmin) && session.adminSecret && typeof api.setAdminWriteSecret === 'function') {
        api.setAdminWriteSecret(session.adminSecret);
      }
      updateAuthSessionSummary();
      syncActiveStudentAccountWatch();
      syncStudentPrefsCloudSubscription();
      syncActiveStudentCloudPrefs();
      refreshDailyAnnouncements(true);
      void refreshCancelledLessons();
      void refreshLessonMaterials(true);
      window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
      if (typeof api.subscribeAnnouncements === 'function' && !announcementsUnsub) {
        announcementsUnsub = api.subscribeAnnouncements((list) => {
          activeAnnouncementsList = Array.isArray(list) ? list : [];
          announcementsInitialFetchDone = true;
          runWithStaggerSuppressed(() => renderDailyAnnouncements());
          const adminModalEl = document.getElementById('adminModal');
          if (adminModalEl && !adminModalEl.classList.contains('hidden')) {
            if (typeof api.listCachedAnnouncements === 'function') {
              const cachedAll = api.listCachedAnnouncements();
              if (Array.isArray(cachedAll)) {
                adminState.announcements = cachedAll;
                renderAdminAnnouncementsList(false);
                syncAdminHubSummary();
              }
            }
          }
        });
      }
      if (typeof api.subscribeCancelledLessons === 'function' && !cancelledLessonsUnsub) {
        cancelledLessonsUnsub = api.subscribeCancelledLessons((list) => {
          applyLoadedCancelledLessonsList(list);
        });
      }
      if (typeof api.subscribeExamCountdowns === 'function' && !examCountdownsUnsub) {
        examCountdownsUnsub = api.subscribeExamCountdowns((list) => {
          applyLoadedExamCountdownsList(list);
        });
      }
      if (typeof api.subscribeLessonMaterials === 'function' && !lessonMaterialsUnsub) {
        lessonMaterialsUnsub = api.subscribeLessonMaterials((list) => {
          const safeList = Array.isArray(list) ? list : [];
          applyLoadedLessonMaterialsList(safeList);
          const adminModalEl = document.getElementById('adminModal');
          if (adminModalEl && !adminModalEl.classList.contains('hidden')) {
            adminState.materials = safeList;
            renderAdminMaterialsList(false);
            syncAdminHubSummary();
          }
        });
      }
      if (typeof api.loadSiteAccessSettings === 'function') {
        api.loadSiteAccessSettings()
          .then((settings) => applySiteAccessSettings(settings))
          .catch(() => {});
      }
      if (typeof api.subscribeSiteAccessSettings === 'function' && !siteAccessSettingsUnsub) {
        siteAccessSettingsUnsub = api.subscribeSiteAccessSettings((settings) => {
          applySiteAccessSettings(settings);
        });
      }
    }

    // ==================== ELASTIC PULL-TO-REFRESH (ALL TABS & MENUS) ====================
    function setupPullToRefresh() {
      const mainEl = document.getElementById('appMain');
      const indicator = document.getElementById('ptrIndicator');
      const ringEl = document.getElementById('ptrRingProgress');
      const labelEl = document.getElementById('ptrLabel');
      if (!mainEl || !indicator || !ringEl || !labelEl) return;

      const CIRCUMFERENCE = 69.115;
      const THRESHOLD = 60;
      let startY = 0;
      let startX = 0;
      let pulling = false;
      let refreshing = false;
      let thresholdHapticFired = false;
      let currentPull = 0;

      const isAnyModalOpen = () => {
        if (document.documentElement.classList.contains('modal-open')) return true;
        return Boolean(
          document.querySelector(
            '.ios-safe-modal:not(.hidden), #foodPhotoModal:not(.hidden), #adminModal:not(.hidden), .bs-overlay.is-open, .fb-overlay.is-open, .pdf-arch-overlay.is-open, .maint-overlay.is-open, .wa-ctx-overlay:not(.hidden), .ios-ctx-overlay:not(.hidden)'
          )
        );
      };

      const resetIndicator = () => {
        indicator.classList.add('is-settling');
        indicator.classList.remove('is-refreshing', 'is-done');
        indicator.style.height = '0px';
        indicator.style.opacity = '0';
        ringEl.style.strokeDashoffset = String(CIRCUMFERENCE);
        currentPull = 0;
      };

      document.addEventListener('touchstart', (e) => {
        if (refreshing || e.touches.length !== 1) return;
        if (window.scrollY > 2 || isAnyModalOpen()) return;
        const target = e.target as Element | null;
        if (target && target.closest && target.closest('#appHeader, #appNav, input, textarea, select, [data-no-ptr]')) return;
        startY = e.touches[0].clientY;
        startX = e.touches[0].clientX;
        pulling = true;
        thresholdHapticFired = false;
        currentPull = 0;
        indicator.classList.remove('is-settling', 'is-refreshing', 'is-done');
      }, { passive: true });

      document.addEventListener('touchmove', (e) => {
        if (!pulling || refreshing || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - startY;
        const dx = e.touches[0].clientX - startX;
        if (dy <= 0 || window.scrollY > 2) {
          if (currentPull > 0) resetIndicator();
          pulling = false;
          return;
        }
        // Cancel immediately on horizontal swipe (e.g. carousels)
        if (Math.abs(dx) > Math.abs(dy) * 1.1 && currentPull < 10) {
          pulling = false;
          return;
        }
        if (dy > 8 && e.cancelable) {
          e.preventDefault();
        }
        const pullPx = Math.min(92, Math.pow(dy, 0.85) * 1.15);
        currentPull = pullPx;
        const progress = Math.min(1, pullPx / THRESHOLD);
        const loc = I18N[state.lang];
        indicator.style.height = `${Math.round(pullPx)}px`;
        indicator.style.opacity = String(Math.min(1, pullPx / 32));
        ringEl.style.strokeDashoffset = String((CIRCUMFERENCE * (1 - progress)).toFixed(2));
        labelEl.textContent = progress >= 1 ? loc.ptrRelease : loc.ptrPull;
        if (progress >= 1 && !thresholdHapticFired) {
          thresholdHapticFired = true;
          triggerHaptic('light');
        } else if (progress < 0.92 && thresholdHapticFired) {
          thresholdHapticFired = false;
        }
      }, { passive: false });

      const finishGesture = async () => {
        if (!pulling || refreshing) return;
        pulling = false;
        if (currentPull < THRESHOLD) {
          resetIndicator();
          return;
        }
        refreshing = true;
        const loc = I18N[state.lang];
        indicator.classList.add('is-settling', 'is-refreshing');
        indicator.style.height = '54px';
        indicator.style.opacity = '1';
        labelEl.textContent = loc.ptrRefreshing;

        const minSpinnerDelay = new Promise((r) => setTimeout(r, 380));
        const activeTab = state.activeTab || 'daily';
        try {
          const tasks: Promise<any>[] = [minSpinnerDelay];
          const api = window.__INONU_AUTH__;
          if (api && typeof api.loadSiteAccessSettings === 'function') {
            tasks.push(api.loadSiteAccessSettings().then((s) => applySiteAccessSettings(s)).catch(() => {}));
          }
          if (api && typeof api.syncStaticCacheWithRemoteDataJson === 'function') {
            tasks.push(api.syncStaticCacheWithRemoteDataJson().catch(() => {}));
          }
          if ('serviceWorker' in navigator) {
            tasks.push(
              navigator.serviceWorker.getRegistration().then(async (reg) => {
                if (reg) {
                  await reg.update();
                  if (reg.waiting) {
                    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                  }
                }
              }).catch(() => {})
            );
          }
          if (activeTab === 'daily') {
            tasks.push(
              refreshDailyAnnouncements(true),
              refreshCancelledLessons(),
              refreshLessonMaterials(true)
            );
          } else if (activeTab === 'weekly') {
            tasks.push(
              refreshDailyAnnouncements(true),
              refreshCancelledLessons(),
              refreshLessonMaterials(true)
            );
          } else if (activeTab === 'food') {
            tasks.push(
              renderFoodView(true),
              loadFoodAnnouncementsOnce(true)
            );
          } else if (activeTab === 'search') {
            tasks.push(
              refreshCancelledLessons(),
              refreshLessonMaterials(true)
            );
          } else if (activeTab === 'info') {
            tasks.push(
              refreshDailyAnnouncements(true),
              refreshLessonMaterials(true),
              refreshPdfCacheStatsUI(true)
            );
          }
          await Promise.all(tasks);
          runWithStaggerSuppressed(() => {
            if (activeTab === 'daily') renderDailyView();
            else if (activeTab === 'weekly') renderWeeklyView();
            else if (activeTab === 'search') renderSearchView();
            else if (activeTab === 'info') renderInfoView();
          });
          window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
          window.dispatchEvent(new CustomEvent('inonu-ptr-refresh', { detail: { tab: activeTab } }));
        } catch {}

        indicator.classList.remove('is-refreshing');
        indicator.classList.add('is-done');
        labelEl.textContent = I18N[state.lang].ptrDone;
        triggerHaptic('medium');
        setTimeout(() => {
          resetIndicator();
          refreshing = false;
        }, 560);
      };

      document.addEventListener('touchend', () => { void finishGesture(); }, { passive: true });
      document.addEventListener('touchcancel', () => {
        pulling = false;
        if (!refreshing) resetIndicator();
      }, { passive: true });
    }

    updateOfflineBannerUI();
    setupPullToRefresh();
    void refreshPdfCacheStatsUI(false);

    if (window.__INONU_AUTH__) {
      bindInonuAuthHooks();
    }
    window.addEventListener('inonu-auth-ready', bindInonuAuthHooks);
    window.addEventListener('online', () => {
      void refreshLessonMaterials(true);
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => updateTabIndicator(state.activeTab, false));
    }

    (window as any).__INONU_BRIDGE__ = {
      getState: () => ({
        lang: state.lang === 'en' ? 'en' : 'tr',
        activeTab: state.activeTab,
        darkMode: !!state.darkMode,
        selectedDate: state.selectedDate,
        myMbuGroup: state.myMbuGroup || '',
        myLabGroup: state.myLabGroup || '',
        foodDateISO: state.foodDateISO || '',
        foodViewMode: state.foodViewMode || 'daily',
      }),
      getSession: () => {
        const s = getActiveAuthSession();
        if (!s) return null;
        return {
          hash: s.hash,
          last4: s.last4,
          name: s.name,
          studentName: s.name,
          group: s.group,
          prog: s.prog,
          isAdmin: Boolean(s.isAdmin),
          isProgramAdmin: Boolean(s.isProgramAdmin),
          programAdminProgs: s.programAdminProgs || [],
          programAdminLockedProg: s.programAdminLockedProg || '',
          programAdminPermissions: s.programAdminPermissions,
          isAssistant: Boolean(s.isAssistant),
          assistantPermissions: s.assistantPermissions,
        };
      },
      openAuthModal: () => openAuthModal(false),
      logoutSession: (customToastMsg?: string) => signOutStudent(customToastMsg),
      loginWithStudentId: async (studentId: string, adminPassword?: string) => {
        const api = window.__INONU_AUTH__;
        if (!api) return { ok: false, error: 'Auth hazır değil.' };
        const cleaned = api.normalizeStudentId(studentId || '');
        if (!cleaned) return { ok: false, error: 'Geçerli bir öğrenci numarası girin.' };
        const isAdminAttempt = typeof api.isAdminStudentId === 'function' && api.isAdminStudentId(cleaned);
        const candHash = !isAdminAttempt && typeof api.hashStudentId === 'function' ? api.hashStudentId(cleaned) : '';
        const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
        const progAdminRole = (!isAdminAttempt && candHash)
          ? (liveExtras?.getProgramAdminRoleForHash?.(candHash) || null)
          : null;
        const isProgramAdminAttempt = Boolean(progAdminRole && progAdminRole.isProgramAdmin);
        let verifiedAdminSecret = '';
        let verifiedProgramAdmin = false;
        let verifiedProgramAdminPwdSig = '';
        let verifiedProgramAdminSecret = '';
        if (isAdminAttempt) {
          if (!adminPassword) {
            return { ok: false, needAdminPassword: true };
          }
          if (typeof api.verifyAndUnlockAdmin === 'function') {
            const res = await api.verifyAndUnlockAdmin(adminPassword);
            if (!res || !res.ok) return { ok: false, error: 'Yönetici şifresi hatalı.' };
            verifiedAdminSecret = res.writeSecret || '';
          } else if (typeof api.verifyAdminPassword === 'function') {
            const ok = await api.verifyAdminPassword(adminPassword);
            if (!ok) return { ok: false, error: 'Yönetici şifresi hatalı.' };
          }
        } else if (isProgramAdminAttempt) {
          if (!adminPassword) {
            return { ok: false, needAdminPassword: true };
          }
          const paRes = typeof liveExtras?.verifyProgramAdminPassword === 'function'
            ? await liveExtras.verifyProgramAdminPassword(candHash, adminPassword)
            : { ok: false, noPasswordSet: true, pwdSig: '' };
          if (paRes?.noPasswordSet) {
            return { ok: false, error: 'Bu program için henüz admin şifresi tanımlanmamış.' };
          }
          if (!paRes?.ok) {
            return { ok: false, error: 'Admin şifresi hatalı.' };
          }
          verifiedProgramAdmin = true;
          verifiedProgramAdminPwdSig = String(paRes.pwdSig || '');
          verifiedProgramAdminSecret = (typeof paRes.writeSecret === 'string' && /^[a-f0-9]{64}$/.test(paRes.writeSecret))
            ? paRes.writeSecret.toLowerCase()
            : '';
        }
        let match: any = null;
        if (typeof api.checkStudentLoginStatus === 'function') {
          const stRes = await api.checkStudentLoginStatus(cleaned);
          if (stRes && stRes.ok) match = stRes.match;
        } else if (typeof api.lookupStudentWithCloud === 'function') {
          match = await api.lookupStudentWithCloud(cleaned);
        } else if (typeof api.verifyStudentId === 'function') {
          match = api.verifyStudentId(cleaned);
        }
        if (!match) return { ok: false, error: 'Öğrenci numarası sistemde bulunamadı.' };
        const cloudKey = typeof api.deriveCloudDocId === 'function'
          ? await api.deriveCloudDocId(cleaned).catch(() => '')
          : '';
        if (match.prog === 'tr' || match.prog === 'en') {
          state.lang = match.prog;
          saveStore('lang', state.lang);
        }
        const bridgeLocalPrefs = getStudentPrefs(match.hash);
        const hasBridgeLocalMbu = Object.prototype.hasOwnProperty.call(bridgeLocalPrefs, 'myMbuGroup');
        state.myMbuGroup = hasBridgeLocalMbu && typeof bridgeLocalPrefs.myMbuGroup === 'string'
          ? bridgeLocalPrefs.myMbuGroup
          : (match.group || state.myMbuGroup || '');
        const bridgeDefaultLab = state.lang === 'en'
          ? ''
          : (typeof match.labGroup === 'string' && match.labGroup
              ? normalizeLabGroupValue(match.labGroup)
              : getDefaultLabGroupForHash(match.hash));
        state.myLabGroup = state.lang === 'en'
          ? ''
          : (typeof bridgeLocalPrefs.myLabGroup === 'string' && bridgeLocalPrefs.myLabGroup
              ? upgradeLegacyLabGroupForHash(match.hash, bridgeLocalPrefs.myLabGroup)
              : (bridgeDefaultLab || normalizeLabGroupValue(state.myLabGroup)));
        state.otherGroupMode = bridgeLocalPrefs.otherGroupMode === 'hide' ? 'hide' : (state.otherGroupMode === 'hide' ? 'hide' : 'dim');
        saveStore('myMbuGroup', state.myMbuGroup);
        saveStore('myLabGroup', state.myLabGroup);
        saveStore('otherGroupMode', state.otherGroupMode);
        saveStore('authSession', {
          hash: match.hash,
          cloudKey,
          last4: match.last4,
          group: match.group,
          prog: match.prog,
          name: match.name,
          source: match.source === 'custom' ? 'custom' : 'allowlist',
          isAdmin: Boolean(isAdminAttempt || match.isAdmin),
          adminSecret: (isAdminAttempt && verifiedAdminSecret)
            ? verifiedAdminSecret
            : (verifiedProgramAdmin && verifiedProgramAdminSecret)
              ? verifiedProgramAdminSecret
              : '',
          programAdminVerified: verifiedProgramAdmin,
          programAdminPwdSig: verifiedProgramAdminPwdSig,
          at: Date.now()
        });
        void ensureStudentSessionToken(true);
        if (verifiedProgramAdmin && verifiedProgramAdminSecret && typeof api.setAdminWriteSecret === 'function') {
          api.setAdminWriteSecret(verifiedProgramAdminSecret);
        }
        if (isAdminAttempt && adminPassword) {
          storeAdminPasswordCredential(adminPassword);
        }
        (window as any).__INONU_ADMIN_SECURITY__?.syncAllUI?.();
        cloudStartupSyncDoneForHash = '';
        syncSiteAccessGateUI();
        syncActiveStudentAccountWatch();
        syncStudentPrefsCloudSubscription();
        void syncActiveStudentCloudPrefs(true);
        refreshAllVisibleTabsAfterAuthChange();
        void refreshDailyAnnouncements(true);
        void refreshLessonMaterials(true);
        return { ok: true };
      },
      isAdmin: () => Boolean(getActiveAuthSession()?.isAdmin),
      isProgramAdmin: () => Boolean(getActiveAuthSession()?.isProgramAdmin),
      getProgramAdminLockedProg: () => getActiveAuthSession()?.programAdminLockedProg || '',
      isAssistant: () => Boolean(getActiveAuthSession()?.isProgramAdmin),
      canAccessAdminTab: (tabKey: string) => canAccessAdminTab(tabKey),
      isSiteLocked: () => isSiteLoginLocked(),
      switchTab: (tabName: string) => switchTab(tabName, true),
      jumpToToday: () => {
        state.selectedDate = getBestDefaultDate();
        switchTab('daily', true);
      },
      openDailyDateModal: () => openDailyDateModal(),
      openGroupModal: () => openGroupModal(),
      openSettingsMenu: () => openSettingsMenu(),
      openAdminModal: (tabKey?: string) => {
        const s = getActiveAuthSession();
        if (!s || (!s.isAdmin && !s.isProgramAdmin)) return false;
        openAdminModal();
        if (tabKey) switchAdminTab(tabKey, false);
        return true;
      },
      switchAdminTab: (tabKey: string, animate: boolean = true) => switchAdminTab(tabKey, animate),
      getAdminActiveTab: () => adminState.activeTab || 'hub',
      closeModalById: (id: string) => {
        switch (id) {
          case 'adminDateTimeModal': closeAdminDateTimeModal(); return true;
          case 'adminSlotQuickModal': closeAdminSlotQuickModal(); return true;
          case 'studentSlotContextModal':
            window.__INONU_IOS__?.closeStudentSlotMenu();
            return true;
          case 'adminPickers':
            toggleAdminMatPicker(null, false);
            toggleAdminCancelDatePicker(false);
            return true;
          case 'foodPhotoModal': closeFoodPhotoModal(); return true;
          case 'instructorModal': closeInstructorModal(); return true;
          case 'lessonPdfsModal': closeLessonPdfsModal(); return true;
          case 'noteModal': closeNoteModal(); return true;
          case 'dailyDateModal': closeDailyDateModal(); return true;
          case 'foodDateModal': closeFoodDateModal(); return true;
          case 'groupModal': closeGroupModal(); return true;
          case 'paletteModal': closePaletteModal(); return true;
          case 'settingsMenuModal': closeSettingsMenu(); return true;
          case 'installModal': closeInstallModal(); return true;
          case 'authGate': closeAuthModal(); return true;
          case 'adminModal': closeAdminModal(); return true;
          default: return false;
        }
      },
      triggerAdminQuickAction: (action: 'urgent-ann' | 'cancel-today') => {
        const s = getActiveAuthSession();
        const allowed = Boolean(s?.isAdmin || canAccessAdminTab(action === 'urgent-ann' ? 'announcements' : 'cancellations'));
        if (!allowed) return false;
        openAdminModal();
        const id = action === 'urgent-ann' ? 'btnAdminQuickUrgentAnn' : 'btnAdminQuickCancelToday';
        document.getElementById(id)?.click();
        return true;
      },
      toggleDarkMode: () => {
        state.darkMode = !state.darkMode;
        saveStore('darkMode', state.darkMode);
        applyTheme(true);
        syncSettingsMenuUI(true);
        saveCurrentStudentPrefs(true);
        window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
      },
      triggerHaptic: (kind: string = 'light') => triggerHaptic(kind),
      showToast: (msg: string) => showToast(msg),
      syncModalScrollLock: () => syncModalScrollLock(),
      refreshDailyView: () => {
        lastDailyRenderSig = '';
        if (state.activeTab === 'daily') renderDailyView();
      },
      refreshInfoView: () => {
        if (state.activeTab === 'info') renderInfoView();
      },
      refreshAdminStudents: () => {
        renderAdminStudentsList();
      },
      getAdminStudents: () => {
        return (adminState.students || []).map((st: any) => ({
          authHash: String(st.authHash || ''),
          name: String(st.fullName || '').trim().toLocaleUpperCase('tr-TR'),
          maskedId: st.studentId ? String(st.studentId) : `•••••••${st.last4 || '••••'}`,
          studentId: typeof st.studentId === 'string' && /^01\d{9}$/.test(st.studentId) ? st.studentId : undefined,
          last4: String(st.last4 || '••••'),
          mbu: String(st.myMbuGroup || ''),
          lab: String(st.myLabGroup || ''),
          lang: st.lang === 'en' ? 'en' : 'tr',
          active: st.active !== false,
          source: String(st.source || 'allowlist'),
          updatedAtMs: Number(st.updatedAtMs) || 0,
        }));
      },
      resolveFullStudentId: async (opts: { authHash?: string; last4?: string; studentName?: string }) => {
        const session = getActiveAuthSession();
        if (!session || !session.isAdmin) return '';
        const api = window.__INONU_AUTH__;
        const cleanHash = String(opts?.authHash || '').trim().toLowerCase();
        const cleanLast4 = String(opts?.last4 || '').replace(/\D+/g, '').slice(-4);
        const normName = String(opts?.studentName || '').trim().toLocaleUpperCase('tr-TR');

        if (
          (cleanHash && typeof api?.isAdminStudentHash === 'function' && api.isAdminStudentHash(cleanHash)) ||
          (cleanLast4 === '2038' && (!normName || normName.includes('YÖNETİCİ') || normName === session.name))
        ) {
          return '01260102038';
        }

        if ((!Array.isArray(adminState.students) || adminState.students.length === 0) && api && typeof api.loadAllAdminStudents === 'function') {
          try {
            const loaded = await api.loadAllAdminStudents(session.adminSecret || undefined);
            if (Array.isArray(loaded) && loaded.length > 0) {
              adminState.students = loaded;
              adminCloudDirty.students = false;
            }
          } catch {
            // ignore
          }
        }

        const list = Array.isArray(adminState.students) ? adminState.students : [];
        if (cleanHash) {
          const byHash = list.find((st: any) => String(st.authHash || '').toLowerCase() === cleanHash && typeof st.studentId === 'string' && /^01\d{9}$/.test(st.studentId));
          if (byHash?.studentId) return String(byHash.studentId);
        }
        if (normName && cleanLast4) {
          const byNameAndLast4 = list.find(
            (st: any) =>
              String(st.fullName || '').trim().toLocaleUpperCase('tr-TR') === normName &&
              String(st.last4 || '').slice(-4) === cleanLast4 &&
              typeof st.studentId === 'string' &&
              /^01\d{9}$/.test(st.studentId)
          );
          if (byNameAndLast4?.studentId) return String(byNameAndLast4.studentId);
        }
        if (normName) {
          const byName = list.filter(
            (st: any) =>
              String(st.fullName || '').trim().toLocaleUpperCase('tr-TR') === normName &&
              typeof st.studentId === 'string' &&
              /^01\d{9}$/.test(st.studentId)
          );
          if (byName.length === 1) return String(byName[0].studentId);
        }
        if (cleanLast4) {
          const byLast4 = list.filter(
            (st: any) =>
              String(st.last4 || '').slice(-4) === cleanLast4 &&
              typeof st.studentId === 'string' &&
              /^01\d{9}$/.test(st.studentId)
          );
          if (byLast4.length === 1) return String(byLast4[0].studentId);
        }
        return '';
      },
      getEditingStudent: () => {
        const st = adminState.editingStudent;
        if (!st) return null;
        return {
          authHash: String(st.authHash || ''),
          name: String(st.fullName || '').trim().toLocaleUpperCase('tr-TR'),
          maskedId: st.studentId ? String(st.studentId) : `•••••••${st.last4 || '••••'}`,
          studentId: typeof st.studentId === 'string' && /^01\d{9}$/.test(st.studentId) ? st.studentId : undefined,
          last4: String(st.last4 || '••••'),
          mbu: String(st.myMbuGroup || ''),
          lab: String(st.myLabGroup || ''),
          lang: st.lang === 'en' ? 'en' : 'tr',
          active: st.active !== false,
          source: String(st.source || 'allowlist'),
          updatedAtMs: Number(st.updatedAtMs) || 0,
        };
      },
      getAdminCommandData: () => ({
        announcements: Array.isArray(adminState.announcements) && adminState.announcements.length > 0
          ? adminState.announcements
          : (activeAnnouncementsList || []),
        materials: Array.isArray(adminState.materials) && adminState.materials.length > 0
          ? adminState.materials
          : (lessonMaterialsMap ? Object.values(lessonMaterialsMap).flat() : []),
        cancelledLessons: Array.isArray(adminState.cancelledLessons) && adminState.cancelledLessons.length > 0
          ? adminState.cancelledLessons
          : (cancelledLessonsList || []),
        exams: Array.isArray(adminState.exams) && adminState.exams.length > 0
          ? adminState.exams
          : (managedExamsList || []),
        students: Array.isArray(adminState.students) ? adminState.students : [],
      }),
      ensureAdminCommandDataLoaded: () => {
        const ses = getActiveAuthSession();
        if (!ses || (!ses.isAdmin && !ses.isProgramAdmin)) return;
        const needAny =
          adminCloudDirty.announcements ||
          adminCloudDirty.materials ||
          adminCloudDirty.cancellations ||
          (ses.isAdmin && (adminCloudDirty.students || !Array.isArray(adminState.students) || adminState.students.length === 0));
        if (needAny) {
          void refreshAdminCloudData('all');
        }
      },
      openAdminAnnouncementById: (annId: string) => {
        const target = (adminState.announcements || activeAnnouncementsList || []).find((a: any) => a.id === annId);
        if (!target) return;
        adminState.editingAnnId = target.id;
        adminState.annTone = target.tone || 'info';
        adminState.annActive = target.active !== false;
        adminState.annTargetScope = target.targetStudentHash ? 'student' : 'group';
        adminState.annTargetGroup = target.targetGroup || '';
        adminState.annTargetLab = target.targetLab || '';
        adminState.annTargetProg = target.targetProg || '';
        adminState.annTargetStudentHash = target.targetStudentHash || '';
        adminState.annTargetStudentLabel = target.targetStudentLabel || '';
        adminState.annExpiresAtMs = Number(target.expiresAtMs) || 0;
        adminState.annPublishAtMs = Number(target.publishAtMs) || 0;
        const tInp = document.getElementById('adminAnnTitleInput');
        const mInp = document.getElementById('adminAnnMsgInput');
        if (tInp) tInp.value = target.title || '';
        if (mInp) mInp.value = target.message || '';
        const expInp = document.getElementById('adminAnnExpiresInput');
        if (expInp) expInp.value = formatDateTimeLocalInput(adminState.annExpiresAtMs);
        const pubInp = document.getElementById('adminAnnPublishAtInput');
        if (pubInp) pubInp.value = formatDateTimeLocalInput(adminState.annPublishAtMs);
        syncAdminAnnPublishAtDisplay();
        syncAdminAnnFormUI();
        document.getElementById('adminAnnForm')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      },
      openAdminStudentByHashOrId: (opts: { authHash?: string; studentId?: string; query?: string }) => {
        if (!canAccessAdminTab('students')) return;
        switchAdminTab('students', true);
        switchAdminStudentsSubTab('roster', false);
        const list = Array.isArray(adminState.students) ? adminState.students : [];
        const match = list.find(
          (st: any) =>
            (opts?.authHash && st.authHash === opts.authHash) ||
            (opts?.studentId && st.studentId === opts.studentId)
        );
        const filterInp = document.getElementById('adminStudentFilterInput');
        if (filterInp && opts?.query) {
          filterInp.value = opts.query;
          renderAdminStudentsList();
        }
        if (match) {
          openStudentEditorInAdmin(match);
        }
      },
      openAdminExamById: (examId: string) => {
        const list = Array.isArray(adminState.exams) && adminState.exams.length > 0 ? adminState.exams : (managedExamsList || []);
        const ex = list.find((x: any) => x.id === examId);
        if (!ex) return;
        adminState.editingExamId = ex.id;
        adminState.examProg = ex.targetProg || '';
        const t = document.getElementById('adminExamTitleInput');
        const d = document.getElementById('adminExamDateInput');
        const tm = document.getElementById('adminExamTimeInput');
        const n = document.getElementById('adminExamNoteInput');
        if (t) t.value = ex.title || '';
        if (d) d.value = ex.date || '';
        if (tm) tm.value = ex.time || '';
        if (n) n.value = ex.note || '';
        syncAdminExamFormUI();
      },
      openAdminMaterialById: (matId: string) => {
        const list = Array.isArray(adminState.materials) && adminState.materials.length > 0
          ? adminState.materials
          : (lessonMaterialsMap ? Object.values(lessonMaterialsMap).flat() : []);
        const mat = list.find((m: any) => m.id === matId);
        if (!mat) return;
        const row = document.querySelector<HTMLElement>(`#adminMaterialsList [data-mat-id="${matId}"]`);
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          row.classList.add('is-bulk-selected');
          setTimeout(() => row.classList.remove('is-bulk-selected'), 1400);
        }
      },
      getScheduleDays: (prog?: 'tr' | 'en') => {
        if (prog === 'en') return SCHEDULE_DAYS_EN;
        if (prog === 'tr') return SCHEDULE_DAYS_TR;
        return getScheduleDays();
      },
      getAllMaterials: () => {
        const flat: any[] = lessonMaterialsMap ? Object.values(lessonMaterialsMap).flat() : [];
        const seen = new Set<string>();
        const daysTr = SCHEDULE_DAYS_TR || [];
        const daysEn = SCHEDULE_DAYS_EN || [];
        const lookupSlot = (date: string, slotNo: number, prog: string) => {
          const src = prog === 'en' ? daysEn : daysTr;
          const d = src.find((x: any) => x.date === date);
          return d ? d.slots.find((s: any) => Number(s.slotNo) === Number(slotNo)) : null;
        };
        const out: any[] = [];
        for (const m of flat) {
          if (!m || !m.id || seen.has(m.id)) continue;
          seen.add(m.id);
          const prog = m.targetProg === 'en' ? 'en' : 'tr';
          const slot = lookupSlot(m.date, m.slotNo, prog);
          out.push({
            ...m,
            targetProg: prog,
            cached: isPdfCachedOnDevice(m.id),
            lessonTitle: slot?.title || '',
            lessonCode: slot?.code || '',
            instructor: slot?.instructor || '',
          });
        }
        return out;
      },
      openMaterial: (mat: any) => {
        if (mat) openOrDownloadLessonMaterial(mat);
      },
      previewMaterial: (mat: any) => {
        if (mat) void previewLessonMaterial(mat);
      },
      openNoteModalForSlot: (slot: any, originEl?: HTMLElement | null) => {
        if (slot) openNoteModal(slot, originEl || null);
      },
      openInstructorModalByName: (name: string, originEl?: HTMLElement | null) => {
        const clean = String(name || '').trim();
        if (!clean) return;
        const segments = splitInstructorNameSegments(clean);
        const firstClickable = segments.find((s: any) => s.clickable);
        openInstructorModal(firstClickable ? firstClickable.text : clean, originEl || null);
      },
      openLessonPdfsForSlot: (slot: any, originEl?: HTMLElement | null) => {
        if (!slot) return false;
        const mats = getSlotMaterials(slot);
        if (!Array.isArray(mats) || mats.length === 0) return false;
        if (mats.length === 1) {
          handleLessonMaterialPrimaryAction(mats[0]);
        } else {
          openLessonPdfsModal(slot, mats, originEl || null);
        }
        return true;
      },
      getMaterialsCountForSlot: (slot: any) => {
        if (!slot) return 0;
        const mats = getSlotMaterials(slot);
        return Array.isArray(mats) ? mats.length : 0;
      },
      getMaterialsForSlot: (slot: any) => {
        if (!slot) return [];
        const mats = getSlotMaterials(slot);
        if (!Array.isArray(mats)) return [];
        return mats.map((m: any) => ({
          ...m,
          targetProg: m.targetProg === 'en' ? 'en' : 'tr',
          url: m.pdfUrl || '',
          cached: isPdfCachedOnDevice(m.id),
          lessonTitle: slot.title || '',
          lessonCode: slot.code || '',
          instructor: slot.instructor || '',
        }));
      },
      deleteLessonMaterialById: async (matId: string, pdfUrl?: string) => {
        const session = getActiveAuthSession();
        const api = window.__INONU_AUTH__;
        const secret = ensureAdminSecretReady();
        if (!session || (!session.isAdmin && !canAccessAdminTab('materials')) || !api || !secret || !matId) return false;
        const isEn = state.lang === 'en';
        const flatExisting: any[] =
          Array.isArray(adminState.materials) && adminState.materials.length > 0
            ? [...adminState.materials]
            : lessonMaterialsMap
              ? Object.values(lessonMaterialsMap).flat()
              : [];
        const seen = new Set<string>();
        const prevMats = flatExisting.filter((m) => {
          if (!m || !m.id || seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        });
        const targetMat = prevMats.find((m) => m.id === matId);
        const resolvedUrl = pdfUrl || targetMat?.pdfUrl || '';
        const nextMats = prevMats.filter((m) => m.id !== matId);
        adminState.materials = nextMats;
        applyLoadedLessonMaterialsList(nextMats);
        renderAdminMaterialsList(false);
        syncAdminHubSummary();
        showToast(isEn ? 'Lesson PDF deleted' : "Ders PDF'i silindi");
        try {
          await api.deleteLessonMaterial(matId, secret === 'active' ? undefined : secret, resolvedUrl);
          recordAdminCloudAudit(
            'material',
            "Ders PDF'i silindi",
            `${targetMat?.date || ''} · ${targetMat?.title || matId}`.trim()
          );
          return true;
        } catch (err) {
          adminState.materials = prevMats;
          applyLoadedLessonMaterialsList(prevMats);
          renderAdminMaterialsList(false);
          console.warn('Quick slot PDF delete error:', err);
          showToast(isEn ? 'Delete failed' : 'Silme başarısız oldu');
          return false;
        }
      },
      hasNoteForSlot: (slot: any) => {
        if (!slot) return false;
        return Boolean(state.notes[`${slot.date}_${slot.slotNo}`]);
      },
      getNoteForSlot: (slot: any) => {
        if (!slot) return '';
        return String(state.notes[`${slot.date}_${slot.slotNo}`] || '').trim();
      },
      openFoodPhotoForDish: (dish: any, originEl?: HTMLElement | null, sourcePhotoRect?: DOMRect | null) => {
        if (!dish || !dish.imageUrl) return;
        openFoodPhotoModal(
          dish.imageUrl,
          dish.title || '',
          dish.calories || '',
          dish.isoDate || '',
          originEl || null,
          sourcePhotoRect || null
        );
      },
      openAdminSlotQuickForSlot: (slot: any) => {
        const session = getActiveAuthSession();
        if (!session || (!session.isAdmin && !session.isProgramAdmin) || !slot) return;
        openAdminSlotQuickModal(slot);
      },
      getSlotAdminCancelInfo: (slot: any) => {
        if (!slot) return { isCancelled: false, reason: '' };
        const prog = state.lang === 'en' ? 'en' : 'tr';
        const effectiveSlot = slot._overrideOrigDate
          ? { ...slot, date: slot._overrideOrigDate, slotNo: slot._overrideOrigSlotNo || slot.slotNo }
          : slot;
        const info = getCancelledLessonInfo(effectiveSlot, prog);
        return {
          isCancelled: Boolean(info),
          reason: info?.reason || '',
        };
      },
      getSlotAdminOverrideInfo: (slot: any) => {
        if (!slot) return { hasOverride: false, id: '', summary: '', origDate: '', origSlotNo: 0 };
        const prog = state.lang === 'en' ? 'en' : 'tr';
        const origDate = String(slot._overrideOrigDate || slot.date || '');
        const origSlotNo = Number(slot._overrideOrigSlotNo || slot.slotNo || 0);
        const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
        const ov = liveExtras?.getLessonOverrideForSlot
          ? liveExtras.getLessonOverrideForSlot(origDate, origSlotNo, prog, true)
          : null;
        if (!ov) return { hasOverride: false, id: '', summary: '', origDate, origSlotNo };
        const summary = [ov.newDate ? `→ ${ov.newDate}` : '', ov.newTime, ov.newLocation].filter(Boolean).join(' · ');
        return {
          hasOverride: true,
          id: ov.id,
          summary,
          origDate: ov.date,
          origSlotNo: ov.slotNo,
        };
      },
      runAdminSlotQuickAction: async (
        slot: any,
        action: 'toggle-cancel' | 'override' | 'revert-override' | 'add-pdf' | 'announce',
        reason?: string
      ) => {
        const session = getActiveAuthSession();
        if (!session || !slot) return false;
        const requiredTab =
          action === 'toggle-cancel'
            ? 'cancellations'
            : action === 'override' || action === 'revert-override'
              ? 'extras-overrides'
              : action === 'add-pdf'
                ? 'materials'
                : 'announcements';
        if (!session.isAdmin && !canAccessAdminTab(requiredTab)) return false;
        const isEn = state.lang === 'en';
        const prog = isEn ? 'en' : 'tr';
        const effectiveDate = String(slot._overrideOrigDate || slot.date || '');
        const effectiveSlotNo = Number(slot._overrideOrigSlotNo || slot.slotNo || 0);
        const effectiveSlot = { ...slot, date: effectiveDate, slotNo: effectiveSlotNo };

        if (action === 'toggle-cancel') {
          const api = window.__INONU_AUTH__;
          const secret = ensureAdminSecretReady();
          if (!api || !secret) return false;
          const existing = getCancelledLessonInfo(effectiveSlot, prog);
          const secArg = secret === 'active' ? undefined : secret;
          try {
            if (existing) {
              await api.deleteCancelledLesson(existing.id, secArg);
              applyLoadedCancelledLessonsList(cancelledLessonsList.filter((x) => x.id !== existing.id));
              pushAdminHistory({
                label: isEn ? 'Lesson restored' : 'Ders geri alındı',
                sub: `${slot.title} (${effectiveDate} · ${effectiveSlotNo}.)`,
                undoType: 'restore_slot',
                undoData: { date: effectiveDate, slotNo: effectiveSlotNo, targetProg: prog, reason: existing.reason || '' }
              });
              showToast(isEn ? 'Lesson restored.' : 'Ders iptali kaldırıldı.');
            } else {
              const reasonVal = String(reason || '').trim();
              const saved = await api.saveCancelledLesson({
                date: effectiveDate,
                slotNo: effectiveSlotNo,
                targetProg: prog,
                reason: reasonVal
              }, secArg);
              applyLoadedCancelledLessonsList([...cancelledLessonsList.filter((x) => x.id !== saved.id), saved]);
              pushAdminHistory({
                label: isEn ? 'Lesson cancelled' : 'Ders iptal edildi',
                sub: `${slot.title} (${effectiveDate} · ${effectiveSlotNo}.)`,
                undoType: 'cancel_slot',
                undoData: { id: saved.id }
              });
              showToast(isEn ? 'Lesson marked as cancelled.' : 'Ders iptal edildi.');
            }
            return true;
          } catch (err) {
            console.warn('Unified quick slot cancel error:', err);
            showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
            return false;
          }
        }

        if (action === 'revert-override') {
          const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;
          const ov = liveExtras?.getLessonOverrideForSlot
            ? liveExtras.getLessonOverrideForSlot(effectiveDate, effectiveSlotNo, prog, true)
            : null;
          if (!ov || !liveExtras?.deleteLessonOverride) return false;
          try {
            await liveExtras.deleteLessonOverride(ov.id);
            lastDailyRenderSig = '';
            if (state.activeTab === 'daily') renderDailyView();
            showToast(isEn ? 'Lesson change reverted.' : 'Ders değişikliği geri alındı.');
            return true;
          } catch (err) {
            console.warn('Revert override error:', err);
            showToast(getAdminSaveErrorMsg(err, I18N[state.lang].adminSaveErrorToast));
            return false;
          }
        }

        if (action === 'override') {
          (window as any).__INONU_LIVE_EXTRAS__?.openOverrideEditor?.(effectiveSlot);
          return true;
        }

        if (action === 'add-pdf') {
          adminState.editingMatId = '';
          adminState.matProg = prog;
          adminState.matMode = 'file';
          adminState.matSlotLocked = true;
          adminState.matFileObj = null;
          adminState.matFileQueue = [];
          adminState.matFileData = '';
          adminState.matFileName = '';
          adminState.matFileSize = 0;
          adminState.matExistingUrl = '';
          adminState.matExistingChunkCount = 0;
          const fileInp = document.getElementById('adminMatFileInput') as HTMLInputElement | null;
          const urlInp = document.getElementById('adminMatUrlInput') as HTMLInputElement | null;
          if (fileInp) fileInp.value = '';
          if (urlInp) urlInp.value = '';
          openAdminModal();
          switchAdminTab('materials', false);
          setAdminMatSelectedDate(slot.date);
          populateAdminMatSlotSelect(slot.date, slot.slotNo);
          syncAdminMaterialModeUI(false);
          const titleEl = document.getElementById('adminMatTitleInput') as HTMLInputElement | null;
          if (titleEl) titleEl.value = slot.title || '';
          return true;
        }

        if (action === 'announce') {
          adminState.editingAnnId = '';
          adminState.annTone = 'warn';
          adminState.annActive = true;
          adminState.annTargetGroup = '';
          adminState.annTargetProg = prog;
          openAdminModal();
          switchAdminTab('announcements', false);
          const tInp = document.getElementById('adminAnnTitleInput') as HTMLInputElement | null;
          const mInp = document.getElementById('adminAnnMsgInput') as HTMLTextAreaElement | null;
          if (tInp) tInp.value = `${slot.title}`;
          if (mInp) {
            mInp.value = isEn
              ? `${slot.date} (${slot.time || ''}) - `
              : `${slot.date} (${slot.time || ''}) dersi hakkında: `;
          }
          syncAdminAnnFormUI(false);
          return true;
        }

        return false;
      },
      openDateTimePicker: (opts: any) => openAdminDateTimeModal(opts),
      getLiveSummary: () => {
        const todayDate = getTodayDateObj();
        const todayStr = formatDMY(todayDate);
        const days = getScheduleDays();
        const todayObj = days.find((d) => d.date === todayStr) || null;
        const nowTime = getCurrentActiveTimeString();
        const prog = state.lang === 'en' ? 'en' : 'tr';
        const liveExtras = (window as any).__INONU_LIVE_EXTRAS__;

        const enrichSlot = (slot: any, kurulNo?: number) => {
          const ov = liveExtras?.getLessonOverrideForSlot
            ? liveExtras.getLessonOverrideForSlot(slot.date, slot.slotNo, prog)
            : null;
          let start = slot.start || '';
          let end = slot.end || '';
          if (ov?.newTime) {
            const tm = String(ov.newTime).match(/(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})/);
            if (tm) {
              start = tm[1].padStart(5, '0');
              end = tm[2].padStart(5, '0');
            }
          }
          return {
            title: slot.title,
            start,
            end,
            location: (ov?.newLocation || slot.location || '').trim(),
            instructor: (ov?.newInstructor || slot.instructor || '').trim(),
            date: slot.date || '',
            code: slot.code || '',
            kurulNo: Number(kurulNo) || 0,
          };
        };

        let liveSlot: any = null;
        let nextSlot: any = null;
        let todayTotalCount = 0;
        let todayRemainingCount = 0;

        if (todayObj && Array.isArray(todayObj.slots)) {
          const filtered = filterSlotsForGroupPreference(todayObj.slots);
          const visibleSlots = Array.isArray(filtered?.visibleSlots) ? filtered.visibleSlots : todayObj.slots;
          for (const slot of visibleSlots) {
            if (getCancelledLessonInfo(slot)) continue;
            todayTotalCount += 1;
            const enriched = enrichSlot(slot, todayObj.kurulNo);
            const sStart = enriched.start;
            const sEnd = enriched.end;
            const isLive = Boolean(sStart && sEnd && nowTime >= sStart && nowTime < sEnd);
            if (!liveSlot && isLive) {
              liveSlot = enriched;
              todayRemainingCount += 1;
              continue;
            }
            if (sStart && sStart > nowTime) {
              todayRemainingCount += 1;
              if (!nextSlot) {
                nextSlot = enriched;
              }
            }
          }
        }

        // If today has no remaining upcoming slot, find the first valid slot of the next upcoming school day
        if (!nextSlot) {
          const todayMidnight = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()).getTime();
          for (const dayObj of days) {
            const dt = parseDMY(dayObj.date);
            if (!dt || dt.getTime() <= todayMidnight) continue;
            if (!Array.isArray(dayObj.slots) || dayObj.slots.length === 0) continue;
            const filtered = filterSlotsForGroupPreference(dayObj.slots);
            const visibleSlots = Array.isArray(filtered?.visibleSlots) ? filtered.visibleSlots : dayObj.slots;
            const firstActive = visibleSlots.find((s: any) => s && !getCancelledLessonInfo(s));
            if (firstActive) {
              nextSlot = enrichSlot(firstActive, dayObj.kurulNo);
              break;
            }
          }
        }

        const todayIso = getTodayIso();
        const upcomingExams = (Array.isArray(managedExamsList) ? managedExamsList : [])
          .filter((ex: any) => ex && ex.date && ex.date >= todayIso && (!ex.program || ex.program === prog) && !/DEĞERLENDİRME|EVALUATION/i.test(ex.title || ''))
          .sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)));
        const nextExam = upcomingExams[0] || null;
        let nextExamDays: number | null = null;
        if (nextExam && nextExam.date) {
          const t0 = new Date(todayIso + 'T00:00:00').getTime();
          const t1 = new Date(nextExam.date + 'T00:00:00').getTime();
          if (Number.isFinite(t0) && Number.isFinite(t1)) {
            nextExamDays = Math.max(0, Math.round((t1 - t0) / 86400000));
          }
        }
        return {
          todayStr,
          liveSlot,
          nextSlot,
          nextExam: nextExam ? { title: nextExam.title, date: nextExam.date, time: nextExam.time || '', daysLeft: nextExamDays } : null,
          todayRemainingCount,
          todayTotalCount,
        };
      },
      getActiveTab: () => String(state.activeTab || 'daily'),
      isDailyOnToday: () => {
        const best = getBestDefaultDate();
        return Boolean(best && state.selectedDate === best);
      },
      jumpDailyToToday: () => {
        const best = getBestDefaultDate();
        if (!best) return;
        state.selectedDate = best;
        if (state.activeTab !== 'daily') {
          setActiveTab('daily', true);
        } else {
          renderDailyView();
        }
        window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
      },
      isWeeklyOnToday: () => {
        const days = getScheduleDays();
        const best = getBestDefaultDate();
        const bestDay = days.find((d) => d.date === best);
        if (!bestDay) return true;
        const bestKey = `${bestDay.kurulNo}-${bestDay.haftaNo}`;
        return state.weeklyFilterKurul === 'all'
          ? state.weeklySelectedWeekKey === bestKey
          : state.weeklySelectedWeekKey === bestKey;
      },
      jumpWeeklyToToday: () => {
        const days = getScheduleDays();
        const best = getBestDefaultDate();
        const bestDay = days.find((d) => d.date === best);
        if (!bestDay) return;
        state.weeklyFilterKurul = 'all';
        state.weeklySelectedWeekKey = `${bestDay.kurulNo}-${bestDay.haftaNo}`;
        if (state.activeTab !== 'weekly') {
          setActiveTab('weekly', true);
        } else {
          renderWeeklyView();
        }
        window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
      },
      isFoodOnToday: () => {
        const todayIso = formatISODate(getTodayDateObj());
        const curIso = state.foodDateISO || todayIso;
        return curIso === todayIso;
      },
      jumpFoodToToday: () => {
        const todayIso = formatISODate(getTodayDateObj());
        state.foodDateISO = todayIso;
        if (state.activeTab !== 'food') {
          setActiveTab('food', true);
        } else {
          void renderFoodView(false);
        }
        window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
      },
      getAllNotes: () => {
        const notesObj = state.notes || {};
        const days = getScheduleDays();
        const otherDays = state.lang === 'en' ? SCHEDULE_DAYS_TR : SCHEDULE_DAYS_EN;
        const entries: any[] = [];
        for (const [key, rawVal] of Object.entries(notesObj)) {
          const text = String(rawVal || '').trim();
          if (!text) continue;
          const idx = key.lastIndexOf('_');
          if (idx <= 0) continue;
          const date = key.slice(0, idx);
          const slotNo = Number(key.slice(idx + 1));
          const day = days.find((d: any) => d.date === date) || otherDays.find((d: any) => d.date === date) || null;
          const slot = day && Array.isArray(day.slots) ? day.slots.find((s: any) => Number(s.slotNo) === slotNo) : null;
          const dt = parseDMY(date);
          entries.push({
            key,
            date,
            slotNo,
            text,
            title: slot?.title || `${slotNo}. Ders`,
            time: slot?.time || '',
            location: slot?.location || '',
            instructor: slot?.instructor || '',
            kurulNo: day?.kurulNo || 0,
            dayName: day?.dayName || '',
            sortMs: dt ? dt.getTime() : 0,
          });
        }
        entries.sort((a, b) => (b.sortMs - a.sortMs) || (a.slotNo - b.slotNo));
        return entries;
      },
      openLessonByDateSlot: (date: string, slotNo: number) => {
        if (!date) return;
        state.selectedDate = date;
        setActiveTab('daily', true);
        renderDailyView();
        setTimeout(() => {
          const card = document.querySelector(`[data-slot-key="${date}_${slotNo}"]`) as HTMLElement | null;
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('ring-2', 'ring-blue-500/60');
            setTimeout(() => card.classList.remove('ring-2', 'ring-blue-500/60'), 1400);
          }
        }, 220);
      },
      openNoteEditorByKey: (date: string, slotNo: number) => {
        const days = getScheduleDays();
        const day = days.find((d: any) => d.date === date);
        const slot = day && Array.isArray(day.slots) ? day.slots.find((s: any) => Number(s.slotNo) === Number(slotNo)) : null;
        if (slot) {
          openNoteModal(slot, null);
        } else {
          openNoteModal({ date, slotNo, title: `${slotNo}. Ders`, time: '' }, null);
        }
      },
      deleteNoteByKey: (key: string) => {
        if (!key || !state.notes || !Object.prototype.hasOwnProperty.call(state.notes, key)) return false;
        delete state.notes[key];
        saveStore('notes', state.notes);
        if (state.activeTab === 'daily') renderDailyView();
        if (state.activeTab === 'weekly') renderWeeklyView();
        window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
        return true;
      },
      isAdminEditingExisting: () => ({
        ann: Boolean(adminState.editingAnnId),
        exam: Boolean(adminState.editingExamId),
        mat: Boolean(adminState.editingMatId),
      }),
    };
    window.addEventListener('inonu-schedule-extras-changed', () => {
      lastDailyRenderSig = '';
      if (state.activeTab === 'daily') renderDailyView();
    });
    window.addEventListener('inonu-score-formula-changed', () => {
      syncCalculatorInputsFromState(false);
      renderScoreCalculator();
      if (state.activeTab === 'info') renderInfoView();
    });
    window.addEventListener('inonu-modules-changed', () => {
      renderScoreCalculator();
    });
    window.addEventListener('inonu-instructor-overrides-changed', () => {
      const instModal = document.getElementById('instructorModal');
      if (instModal && !instModal.classList.contains('hidden') && activeDetailModalMode && activeDetailModalValue) {
        renderSlotDetailModalContent(activeDetailModalMode, activeDetailModalValue, false);
      }
    });
    window.addEventListener('inonu-undo-legacy-action', (ev: Event) => {
      const detail = (ev as CustomEvent<{ undoType?: string; undoData?: unknown }>).detail;
      if (!detail || !detail.undoType) return;
      void executeAdminHistoryUndo({ id: '', undoType: detail.undoType, undoData: detail.undoData });
    });
    window.addEventListener('inonu-cloud-synced', () => {
      updateAuthSessionSummary();
    });
    window.addEventListener('inonu-program-admins-changed', () => {
      updateAuthSessionSummary();
      updateAdminHeaderForTab(adminState.activeTab || 'hub');
      syncAdminUnlockBarUI();
      runWithStaggerSuppressed(() => renderDailyAnnouncements());
      if (state.activeTab === 'info') renderInfoView();
      const modalEl = document.getElementById('adminModal');
      if (modalEl && !modalEl.classList.contains('hidden')) {
        const s = getActiveAuthSession();
        if (!s || (!s.isAdmin && !s.isProgramAdmin)) {
          closeAdminModal();
        } else if (!canAccessAdminTab(adminState.activeTab || 'hub')) {
          switchAdminTab('hub', false);
        }
      }
      window.dispatchEvent(new CustomEvent('inonu-ui-sync'));
    });
    setInterval(() => {
      if (document.hidden) return;
      const nowMs = Date.now();
      const hasUpcomingOrJustPublished = (activeAnnouncementsList || []).some(
        (a) => a && a.publishAtMs && Number(a.publishAtMs) > nowMs - 35000
      );
      if (hasUpcomingOrJustPublished) {
        runWithStaggerSuppressed(() => renderDailyAnnouncements());
      }
    }, 30000);
    window.dispatchEvent(new CustomEvent('inonu-bridge-ready'));
  });
}
