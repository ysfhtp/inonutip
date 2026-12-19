import { getBridge } from './bridge.ts';
import { ensurePdfArchive } from './lazyLoaders.ts';

const SHORTCUTS_STORAGE_KEY = 'inonu_admin_quick_shortcuts_v1';
const DRAFTS_STORAGE_KEY = 'inonu_admin_form_drafts_v1';

interface AdminShortcutDef {
  id: string;
  labelTr: string;
  labelEn: string;
  subTr: string;
  subEn: string;
  tone: 'rose' | 'amber' | 'emerald' | 'accent';
  tabKey?: string;
  subTab?: string;
  nativeBtnId?: string;
  iconSvg: string;
}

const UNLOCK_ICON_SVG =
  '<path stroke-linecap="round" stroke-linejoin="round" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z"/>';
const LOCK_ICON_SVG =
  '<path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>';

const ADMIN_SHORTCUT_CATALOG: AdminShortcutDef[] = [
  {
    id: 'cancel-today',
    labelTr: 'Bugün İptal',
    labelEn: 'Cancel Today',
    subTr: 'Hızlı iptal et',
    subEn: 'Quick cancel',
    tone: 'rose',
    tabKey: 'cancellations',
    nativeBtnId: 'btnAdminQuickCancelToday',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/>',
  },
  {
    id: 'urgent-ann',
    labelTr: 'Acil Duyuru',
    labelEn: 'Urgent Notice',
    subTr: 'Hemen yayınla',
    subEn: 'Publish now',
    tone: 'accent',
    tabKey: 'announcements',
    nativeBtnId: 'btnAdminQuickUrgentAnn',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"/>',
  },
  {
    id: 'site-lock',
    labelTr: 'Site Kilidi',
    labelEn: 'Site Lock',
    subTr: 'Herkese Açık',
    subEn: 'Public',
    tone: 'emerald',
    tabKey: 'settings',
    nativeBtnId: 'btnAdminQuickSiteLock',
    iconSvg: UNLOCK_ICON_SVG,
  },
  {
    id: 'sessions',
    labelTr: 'Aktif Oturumlar',
    labelEn: 'Live Sessions',
    subTr: 'Canlı izle',
    subEn: 'Monitor live',
    tone: 'emerald',
    tabKey: 'sessions',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>',
  },
  {
    id: 'materials',
    labelTr: "Ders PDF'leri",
    labelEn: 'Lesson PDFs',
    subTr: 'Arşiv & yükle',
    subEn: 'Upload & manage',
    tone: 'accent',
    tabKey: 'materials',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/>',
  },
  {
    id: 'add-student',
    labelTr: 'Öğrenci Ekle',
    labelEn: 'Add Student',
    subTr: 'Yeni kayıt',
    subEn: 'Register new',
    tone: 'accent',
    tabKey: 'students',
    subTab: 'add',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z"/>',
  },
  {
    id: 'overrides',
    labelTr: 'Saat / Amfi',
    labelEn: 'Time / Hall',
    subTr: 'Değişiklik yap',
    subEn: 'Override slot',
    tone: 'amber',
    tabKey: 'extras-overrides',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>',
  },
  {
    id: 'extra-lessons',
    labelTr: 'Ek / Telafi',
    labelEn: 'Extra Class',
    subTr: 'Ders ekle',
    subEn: 'Add make-up',
    tone: 'emerald',
    tabKey: 'extras-extra-lessons',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/>',
  },
  {
    id: 'polls',
    labelTr: 'Canlı Anket',
    labelEn: 'Live Poll',
    subTr: 'Oylama başlat',
    subEn: 'Start poll',
    tone: 'accent',
    tabKey: 'extras-polls',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>',
  },
  {
    id: 'feedback',
    labelTr: 'Temsilciye İlet',
    labelEn: 'Feedback',
    subTr: 'Mesajları gör',
    subEn: 'View messages',
    tone: 'accent',
    tabKey: 'extras-feedback',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"/>',
  },
  {
    id: 'exams',
    labelTr: 'Sınav Sayacı',
    labelEn: 'Exam Counter',
    subTr: 'Tarih ekle',
    subEn: 'Add countdown',
    tone: 'rose',
    tabKey: 'exams',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/>',
  },
  {
    id: 'quota',
    labelTr: 'Kota & Hata',
    labelEn: 'Quota & Logs',
    subTr: 'Sistem durumu',
    subEn: 'System status',
    tone: 'amber',
    tabKey: 'quota',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>',
  },
];

const DEFAULT_SHORTCUT_IDS = ['cancel-today', 'urgent-ann', 'site-lock'];

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getLangIsEn(): boolean {
  return getBridge()?.getState().lang === 'en';
}

/* ==================== 1. ADMIN CUSTOM TOP-3 QUICK SHORTCUTS ==================== */
function readSavedShortcutIds(): string[] {
  try {
    const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_SHORTCUT_IDS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SHORTCUT_IDS];
    const valid = parsed.filter((id): id is string => typeof id === 'string' && ADMIN_SHORTCUT_CATALOG.some((s) => s.id === id));
    const unique = Array.from(new Set(valid)).slice(0, 3);
    while (unique.length < 3) {
      const next = DEFAULT_SHORTCUT_IDS.find((d) => !unique.includes(d)) || ADMIN_SHORTCUT_CATALOG.find((c) => !unique.includes(c.id))?.id;
      if (!next) break;
      unique.push(next);
    }
    return unique;
  } catch {
    return [...DEFAULT_SHORTCUT_IDS];
  }
}

function saveShortcutIds(ids: string[]): void {
  try {
    localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(ids.slice(0, 3)));
  } catch {
    // ignore
  }
}

function initAdminCustomQuickShortcuts(): void {
  const nativeCancelBtn = document.getElementById('btnAdminQuickCancelToday');
  const nativeGrid = nativeCancelBtn?.closest('.grid') as HTMLElement | null;
  if (!nativeGrid || nativeGrid.dataset.customShortcutsInit === '1') return;
  nativeGrid.dataset.customShortcutsInit = '1';

  // Hide native heading & native 3 buttons so there is only ONE heading while keeping native handlers intact
  const nativeHeading = document.getElementById('lblAdminQuickActions');
  if (nativeHeading) nativeHeading.classList.add('hidden');
  nativeGrid.classList.add('hidden');

  const wrapper = document.createElement('div');
  wrapper.id = 'adminCustomShortcutsWrap';
  wrapper.className = 'space-y-2';
  wrapper.innerHTML = `
    <div class="flex items-center justify-between gap-2 px-1">
      <span id="lblAdminQuickShortcutsHeading" class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Hızlı İşlemler</span>
      <button id="btnAdminEditQuickShortcuts" type="button" class="ios-press px-2.5 py-0.5 rounded-full ios-pill-control text-[10.5px] font-bold text-blue-600 dark:text-blue-400 transition">Düzenle</button>
    </div>
    <div id="adminCustomShortcutsGrid" class="grid grid-cols-3 gap-2"></div>
    <div id="adminShortcutPickerPanel" class="admin-shortcut-picker hidden ios-glass rounded-2xl p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <span id="lblAdminShortcutPickerHint" class="text-[11px] font-bold text-slate-800 dark:text-slate-100">En çok kullandığın 3 kısayolu seç</span>
        <span id="adminShortcutPickerCount" class="text-[10.5px] font-bold tabular-nums text-blue-600 dark:text-blue-400">3 / 3</span>
      </div>
      <div id="adminShortcutPickerChips" class="flex flex-wrap gap-1.5"></div>
      <div class="flex items-center justify-between gap-2 pt-1">
        <button id="btnAdminShortcutReset" type="button" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-600 dark:text-slate-300">Varsayılan</button>
        <button id="btnAdminShortcutDone" type="button" class="ios-press px-3.5 py-1 rounded-full vibrant-cta-btn text-[11px] font-bold">Tamam</button>
      </div>
    </div>
  `;
  nativeGrid.insertAdjacentElement('afterend', wrapper);

  let selectedIds = readSavedShortcutIds();
  let pickerOpen = false;
  let animateLockOnNextRender = false;

  const canUseShortcut = (def: AdminShortcutDef): boolean => {
    const bridge = getBridge();
    if (!bridge) return true;
    const sess = bridge.getSession();
    if (!sess || sess.isAdmin) return true;
    if (def.id === 'site-lock') return Boolean(sess.isAdmin);
    if (!def.tabKey) return true;
    if (typeof bridge.canAccessAdminTab === 'function') {
      return bridge.canAccessAdminTab(def.tabKey);
    }
    return true;
  };

  const getToneIconCls = (tone: AdminShortcutDef['tone']): string => {
    if (tone === 'rose') return 'vibrant-icon-badge vibrant-tone-rose';
    if (tone === 'amber') return 'vibrant-icon-badge vibrant-tone-amber';
    if (tone === 'emerald') return 'vibrant-icon-badge vibrant-tone-emerald';
    return 'bg-blue-500/15 text-blue-600 dark:text-blue-400';
  };

  const getSiteLockLiveStatus = (isEn: boolean) => {
    const nativeLockIcon = document.getElementById('iconAdminQuickLock');
    const nativeStateEl = document.getElementById('lblAdminQuickLockState');
    const isLocked = nativeLockIcon
      ? !nativeLockIcon.classList.contains('hidden')
      : Boolean(getBridge()?.isSiteLocked());
    const stateText =
      nativeStateEl?.textContent?.trim() ||
      (isLocked ? (isEn ? 'Login Only' : 'Giriş Kilitli') : (isEn ? 'Public' : 'Herkese Açık'));
    return { isLocked, stateText };
  };

  const renderGrid = () => {
    const gridEl = document.getElementById('adminCustomShortcutsGrid');
    if (!gridEl) return;
    const isEn = getLangIsEn();
    const headingEl = document.getElementById('lblAdminQuickShortcutsHeading');
    const editBtn = document.getElementById('btnAdminEditQuickShortcuts');
    if (headingEl) headingEl.textContent = isEn ? 'Quick Actions' : 'Hızlı İşlemler';
    if (editBtn) editBtn.textContent = pickerOpen ? (isEn ? 'Done' : 'Kapat') : (isEn ? 'Customize' : 'Düzenle');

    const { isLocked, stateText } = getSiteLockLiveStatus(isEn);
    const playLockAnim = animateLockOnNextRender;
    animateLockOnNextRender = false;

    gridEl.innerHTML = selectedIds
      .map((id) => {
        const def = ADMIN_SHORTCUT_CATALOG.find((c) => c.id === id);
        if (!def) return '';
        const allowed = canUseShortcut(def);
        const isSiteLock = def.id === 'site-lock';
        const title = isEn ? def.labelEn : def.labelTr;
        const subText = isSiteLock ? stateText : isEn ? def.subEn : def.subTr;
        const subCls = isSiteLock
          ? isLocked
            ? 'font-semibold text-amber-600 dark:text-amber-300'
            : 'font-semibold text-emerald-600 dark:text-emerald-400'
          : 'font-medium text-slate-500 dark:text-slate-400';
        const iconToneCls = isSiteLock
          ? isLocked
            ? 'vibrant-icon-badge vibrant-tone-amber'
            : 'vibrant-icon-badge vibrant-tone-emerald'
          : getToneIconCls(def.tone);
        const iconPath = isSiteLock ? (isLocked ? LOCK_ICON_SVG : UNLOCK_ICON_SVG) : def.iconSvg;
        const lockAnimBadgeCls = isSiteLock && playLockAnim ? 'admin-lock-badge-pop' : '';
        const lockAnimSvgCls = isSiteLock && playLockAnim ? 'admin-lock-svg-pop' : '';

        return `
          <button type="button" data-custom-shortcut-id="${escapeHtml(def.id)}" ${allowed ? '' : 'disabled'}
            class="admin-quick-tile admin-glass-section p-3 flex flex-col items-start gap-2 text-left ${allowed ? '' : 'opacity-40 pointer-events-none'}">
            <span class="w-8 h-8 rounded-xl ${iconToneCls} ${lockAnimBadgeCls} flex items-center justify-center shrink-0 transition-colors">
              <svg class="w-4 h-4 ${lockAnimSvgCls}" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">${iconPath}</svg>
            </span>
            <div class="min-w-0 w-full">
              <span class="block text-xs font-bold text-slate-900 dark:text-white leading-tight truncate">${escapeHtml(title)}</span>
              <span class="block text-[10.5px] ${subCls} truncate mt-0.5">${escapeHtml(subText)}</span>
            </div>
          </button>
        `;
      })
      .join('');
  };

  const renderPicker = () => {
    const chipsEl = document.getElementById('adminShortcutPickerChips');
    const countEl = document.getElementById('adminShortcutPickerCount');
    const hintEl = document.getElementById('lblAdminShortcutPickerHint');
    if (!chipsEl) return;
    const isEn = getLangIsEn();
    if (hintEl) hintEl.textContent = isEn ? 'Pick your 3 favorite shortcuts' : 'En çok kullandığın 3 kısayolu seç';
    if (countEl) countEl.textContent = `${selectedIds.length} / 3`;

    chipsEl.innerHTML = ADMIN_SHORTCUT_CATALOG.filter((c) => canUseShortcut(c))
      .map((def) => {
        const active = selectedIds.includes(def.id);
        return `
          <button type="button" data-pick-shortcut="${escapeHtml(def.id)}"
            class="ios-press admin-shortcut-chip ${active ? 'is-selected' : ''}">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">${def.iconSvg}</svg>
            <span>${escapeHtml(isEn ? def.labelEn : def.labelTr)}</span>
          </button>
        `;
      })
      .join('');
  };

  const togglePicker = (next?: boolean) => {
    pickerOpen = next !== undefined ? next : !pickerOpen;
    const panel = document.getElementById('adminShortcutPickerPanel');
    if (panel) panel.classList.toggle('hidden', !pickerOpen);
    if (pickerOpen) renderPicker();
    renderGrid();
  };

  document.getElementById('btnAdminEditQuickShortcuts')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    togglePicker();
  });

  document.getElementById('btnAdminShortcutDone')?.addEventListener('click', () => {
    if (selectedIds.length < 3) {
      getBridge()?.showToast(getLangIsEn() ? 'Select 3 shortcuts' : 'Lütfen 3 kısayol seçin');
      return;
    }
    saveShortcutIds(selectedIds);
    getBridge()?.triggerHaptic('success');
    togglePicker(false);
  });

  document.getElementById('btnAdminShortcutReset')?.addEventListener('click', () => {
    selectedIds = [...DEFAULT_SHORTCUT_IDS];
    saveShortcutIds(selectedIds);
    getBridge()?.triggerHaptic('selection');
    renderPicker();
    renderGrid();
  });

  document.getElementById('adminShortcutPickerChips')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-pick-shortcut]');
    if (!btn) return;
    const id = btn.dataset.pickShortcut || '';
    if (!id) return;
    getBridge()?.triggerHaptic('selection');
    if (selectedIds.includes(id)) {
      if (selectedIds.length <= 1) return;
      selectedIds = selectedIds.filter((x) => x !== id);
    } else {
      if (selectedIds.length >= 3) {
        selectedIds = [...selectedIds.slice(1), id];
      } else {
        selectedIds = [...selectedIds, id];
      }
    }
    if (selectedIds.length === 3) saveShortcutIds(selectedIds);
    renderPicker();
    renderGrid();
  });

  document.getElementById('adminCustomShortcutsGrid')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-custom-shortcut-id]');
    if (!btn) return;
    const id = btn.dataset.customShortcutId || '';
    const def = ADMIN_SHORTCUT_CATALOG.find((c) => c.id === id);
    if (!def) return;
    const bridge = getBridge();
    bridge?.triggerHaptic('light');

    if (def.nativeBtnId) {
      const nativeBtn = document.getElementById(def.nativeBtnId) as HTMLButtonElement | null;
      if (nativeBtn) {
        if (def.id === 'site-lock') {
          animateLockOnNextRender = true;
        }
        nativeBtn.click();
        renderGrid();
        setTimeout(renderGrid, 180);
        return;
      }
    }
    if (def.tabKey?.startsWith('extras-') && window.__INONU_ADMIN_EXTRAS__) {
      window.__INONU_ADMIN_EXTRAS__.openPane(def.tabKey);
      return;
    }
    if (def.tabKey) {
      bridge?.switchAdminTab(def.tabKey, true);
      if (def.subTab === 'add') {
        setTimeout(() => {
          const addTabBtn = document.querySelector<HTMLButtonElement>('[data-students-subtab="add"], #btnAdminStudentsSubAdd');
          addTabBtn?.click();
        }, 90);
      }
    }
  });

  // Sync lock state & icon changes from native hidden tile (#lblAdminQuickLockState & #adminQuickLockIconWrap)
  const lockStateEl = document.getElementById('lblAdminQuickLockState');
  const lockIconWrapEl = document.getElementById('adminQuickLockIconWrap');
  let gridRenderRaf = 0;
  const scheduleGridRender = () => {
    if (gridRenderRaf) return;
    gridRenderRaf = requestAnimationFrame(() => {
      gridRenderRaf = 0;
      renderGrid();
    });
  };
  const obs = new MutationObserver(scheduleGridRender);
  if (lockStateEl) {
    obs.observe(lockStateEl, { childList: true, characterData: true, subtree: true, attributes: true });
  }
  if (lockIconWrapEl) {
    obs.observe(lockIconWrapEl, { attributes: true, subtree: true });
  }
  window.addEventListener('inonu-ui-sync', renderGrid);
  renderGrid();
}

/* ==================== 2. ADMIN FORM DRAFT MEMORY ==================== */
interface DraftFormSpec {
  key: string;
  formId: string;
  fields: string[];
  dynamicSelector?: string;
  isEditingCheck?: () => boolean;
}

const ADMIN_DRAFT_SPECS: DraftFormSpec[] = [
  {
    key: 'ann',
    formId: 'adminAnnForm',
    fields: ['adminAnnTitleInput', 'adminAnnMsgInput'],
    isEditingCheck: () => Boolean(getBridge()?.isAdminEditingExisting?.()?.ann),
  },
  {
    key: 'poll',
    formId: 'adminPollForm',
    fields: ['adminPollQuestionInput'],
    dynamicSelector: '[data-poll-opt-inp]',
  },
  {
    key: 'override',
    formId: 'adminOverrideForm',
    fields: ['adminOvTimeInput', 'adminOvLocationInput', 'adminOvInstructorInput', 'adminOvNoteInput'],
  },
  {
    key: 'extraLesson',
    formId: 'adminExtraLessonForm',
    fields: ['adminExTimeInput', 'adminExTitleInput', 'adminExLocationInput', 'adminExInstructorInput'],
  },
  {
    key: 'exam',
    formId: 'adminExamForm',
    fields: ['adminExamTitleInput', 'adminExamDateInput', 'adminExamTimeInput', 'adminExamNoteInput'],
    isEditingCheck: () => Boolean(getBridge()?.isAdminEditingExisting?.()?.exam),
  },
  {
    key: 'material',
    formId: 'adminMaterialForm',
    fields: ['adminMatTitleInput', 'adminMatUrlInput'],
    isEditingCheck: () => Boolean(getBridge()?.isAdminEditingExisting?.()?.mat),
  },
];

function readAllDrafts(): Record<string, { fields: Record<string, string>; dyn?: string[]; ts: number }> {
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllDrafts(map: Record<string, { fields: Record<string, string>; dyn?: string[]; ts: number }>): void {
  try {
    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function initAdminFormDrafts(): void {
  const timers = new Map<string, number>();

  const showDraftBar = (form: HTMLFormElement, specKey: string, visible: boolean) => {
    let bar = form.querySelector<HTMLElement>('.admin-draft-bar');
    if (!visible) {
      bar?.remove();
      return;
    }
    const isEn = getLangIsEn();
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'admin-draft-bar';
      bar.innerHTML = `
        <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold">
          <span class="w-1.5 h-1.5 rounded-full bg-current opacity-85"></span>
          <span>${isEn ? 'Draft restored' : 'Taslak korundu'}</span>
        </span>
        <button type="button" data-clear-draft="${escapeHtml(specKey)}" class="ios-press admin-draft-clear-btn">${isEn ? 'Clear' : 'Temizle'}</button>
      `;
      form.insertBefore(bar, form.firstChild);
    }
  };

  const clearDraftForSpec = (spec: DraftFormSpec, resetInputs: boolean) => {
    const map = readAllDrafts();
    delete map[spec.key];
    writeAllDrafts(map);
    const form = document.getElementById(spec.formId) as HTMLFormElement | null;
    if (form) {
      showDraftBar(form, spec.key, false);
      if (resetInputs) {
        spec.fields.forEach((fid) => {
          const el = document.getElementById(fid) as HTMLInputElement | HTMLTextAreaElement | null;
          if (el) {
            el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        });
        if (spec.dynamicSelector) {
          form.querySelectorAll<HTMLInputElement>(spec.dynamicSelector).forEach((el) => {
            el.value = '';
          });
        }
      }
    }
  };

  const saveDraftForSpec = (spec: DraftFormSpec) => {
    if (spec.isEditingCheck && spec.isEditingCheck()) return;
    const form = document.getElementById(spec.formId) as HTMLFormElement | null;
    if (!form) return;
    const fieldValues: Record<string, string> = {};
    let hasAny = false;
    spec.fields.forEach((fid) => {
      const el = document.getElementById(fid) as HTMLInputElement | HTMLTextAreaElement | null;
      const val = el ? el.value : '';
      fieldValues[fid] = val;
      if (val.trim()) hasAny = true;
    });
    let dyn: string[] | undefined;
    if (spec.dynamicSelector) {
      dyn = Array.from(form.querySelectorAll<HTMLInputElement>(spec.dynamicSelector)).map((el) => el.value);
      if (dyn.some((v) => v.trim())) hasAny = true;
    }
    const map = readAllDrafts();
    if (!hasAny) {
      delete map[spec.key];
    } else {
      map[spec.key] = { fields: fieldValues, dyn, ts: Date.now() };
    }
    writeAllDrafts(map);
  };

  const restoreDraftsIfEmpty = () => {
    const map = readAllDrafts();
    const now = Date.now();
    ADMIN_DRAFT_SPECS.forEach((spec) => {
      const saved = map[spec.key];
      if (!saved || now - (saved.ts || 0) > 7 * 86400 * 1000) return;
      if (spec.isEditingCheck && spec.isEditingCheck()) return;
      const form = document.getElementById(spec.formId) as HTMLFormElement | null;
      if (!form) return;

      // Only restore if form currently has empty text fields
      const currentlyFilled = spec.fields.some((fid) => {
        const el = document.getElementById(fid) as HTMLInputElement | HTMLTextAreaElement | null;
        return Boolean(el && el.value.trim());
      });
      if (currentlyFilled) return;

      let restoredAny = false;
      spec.fields.forEach((fid) => {
        const el = document.getElementById(fid) as HTMLInputElement | HTMLTextAreaElement | null;
        const v = saved.fields?.[fid] || '';
        if (el && v.trim()) {
          el.value = v;
          restoredAny = true;
        }
      });
      if (spec.dynamicSelector && Array.isArray(saved.dyn)) {
        const dynEls = form.querySelectorAll<HTMLInputElement>(spec.dynamicSelector);
        saved.dyn.forEach((v, idx) => {
          if (dynEls[idx] && v.trim()) {
            dynEls[idx].value = v;
            restoredAny = true;
          }
        });
      }
      if (restoredAny) {
        showDraftBar(form, spec.key, true);
      }
    });
  };

  const bindForms = () => {
    ADMIN_DRAFT_SPECS.forEach((spec) => {
      const form = document.getElementById(spec.formId) as HTMLFormElement | null;
      if (!form || form.dataset.draftBound === '1') return;
      form.dataset.draftBound = '1';

      const scheduleSave = () => {
        const prev = timers.get(spec.key);
        if (prev) window.clearTimeout(prev);
        timers.set(
          spec.key,
          window.setTimeout(() => {
            timers.delete(spec.key);
            saveDraftForSpec(spec);
          }, 260)
        );
      };

      form.addEventListener('input', scheduleSave);
      form.addEventListener('change', scheduleSave);
      form.addEventListener('click', (e) => {
        const clearBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-clear-draft]');
        if (clearBtn && clearBtn.dataset.clearDraft === spec.key) {
          clearDraftForSpec(spec, true);
          getBridge()?.triggerHaptic('light');
          getBridge()?.showToast(getLangIsEn() ? 'Draft cleared' : 'Taslak temizlendi');
        }
      });
      form.addEventListener('submit', () => {
        // After submit handler completes, clear saved draft if inputs were reset
        window.setTimeout(() => {
          const stillHasText = spec.fields.some((fid) => {
            const el = document.getElementById(fid) as HTMLInputElement | HTMLTextAreaElement | null;
            return Boolean(el && el.value.trim());
          });
          if (!stillHasText) {
            clearDraftForSpec(spec, false);
          }
        }, 450);
      });
    });
    restoreDraftsIfEmpty();
  };

  bindForms();
  // Re-bind when lazy admin extras panes mount or when Admin Modal opens
  const adminScrollBody = document.getElementById('adminModalScrollBody');
  if (adminScrollBody) {
    const obs = new MutationObserver(() => bindForms());
    obs.observe(adminScrollBody, { childList: true, subtree: false });
  }
  const adminModal = document.getElementById('adminModal');
  if (adminModal) {
    const obs = new MutationObserver(() => {
      if (!adminModal.classList.contains('hidden')) {
        bindForms();
      }
    });
    obs.observe(adminModal, { attributes: true, attributeFilter: ['class'] });
  }
}

/* ==================== 3. SETTINGS -> TÜM DERS PDF'LERİ ==================== */
function initSettingsAllPdfsRow(): void {
  const syncPdfsRow = () => {
    const bridge = getBridge();
    const isEn = getLangIsEn();
    const lblEl = document.getElementById('lblSettingsAllPdfs');
    const countEl = document.getElementById('settingsAllPdfsCount');
    const btnEl = document.getElementById('btnOpenAllPdfsFromSettings');
    if (lblEl) lblEl.textContent = isEn ? 'All Lesson PDFs' : "Tüm Ders PDF'leri";
    if (btnEl) btnEl.textContent = isEn ? 'Open' : 'Aç';
    if (countEl && bridge) {
      const mats = bridge.getAllMaterials?.() || [];
      const n = mats.length;
      countEl.textContent =
        n > 0
          ? isEn
            ? `${n} lesson PDF${n > 1 ? 's' : ''} available`
            : `${n} ders PDF'i mevcut`
          : isEn
            ? 'All course notes & PDF archive'
            : 'Tüm ders notları ve PDF arşivi';
    }
  };

  document.getElementById('btnOpenAllPdfsFromSettings')?.addEventListener('click', () => {
    const bridge = getBridge();
    bridge?.triggerHaptic('light');
    bridge?.closeModalById('settingsMenuModal');
    void ensurePdfArchive()
      .then(() => {
        window.__INONU_PDF_ARCHIVE__?.open();
      })
      .catch(() => {
        bridge?.showToast(getLangIsEn() ? 'Could not open PDF archive.' : 'PDF arşivi açılamadı.');
      });
  });

  window.addEventListener('inonu-ui-sync', syncPdfsRow);
  syncPdfsRow();
}

/* ==================== 4 & 5. TOP-CENTER "BUGÜNE DÖN" PILL + OPTIONAL "EN ÜSTE ÇIK" ARROW ==================== */
function initTopCenterFloatingPills(): void {
  if (document.getElementById('floatingTopCenterStack')) return;

  // Main page top-center stack (sits cleanly below header, horizontally centered)
  const stack = document.createElement('div');
  stack.id = 'floatingTopCenterStack';
  stack.className = 'top-center-float-stack';
  stack.innerHTML = `
    <button id="btnFloatingTodayJump" type="button" class="ios-press top-center-float-pill is-hidden" aria-label="Bugün">
      <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/>
      </svg>
      <span id="lblFloatingTodayJump">Bugün</span>
    </button>
    <button id="btnMainScrollTop" type="button" class="ios-press top-center-float-pill top-center-scroll-pill is-hidden" aria-label="En Üste Çık" title="En Üste Çık">
      <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M5 15l7-7 7 7"/>
      </svg>
    </button>
  `;
  document.body.appendChild(stack);

  // Modal-level top-center scroll-to-top arrow pill (for Admin 349 students, Sessions, PDF Archive, All Notes, Quick Search)
  const modalTopBtn = document.createElement('button');
  modalTopBtn.id = 'btnModalScrollTop';
  modalTopBtn.type = 'button';
  modalTopBtn.className = 'ios-press modal-scroll-top-pill is-hidden';
  modalTopBtn.setAttribute('aria-label', 'En Üste Çık');
  modalTopBtn.innerHTML = `
    <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" d="M5 15l7-7 7 7"/>
    </svg>
  `;
  document.body.appendChild(modalTopBtn);

  const todayBtn = document.getElementById('btnFloatingTodayJump') as HTMLButtonElement;
  const todayLbl = document.getElementById('lblFloatingTodayJump') as HTMLElement;
  const mainUpBtn = document.getElementById('btnMainScrollTop') as HTMLButtonElement;

  let activeModalScroller: HTMLElement | null = null;
  let mainUpVisible = false;

  const isAnyFullOverlayBlocking = (): boolean => {
    if (document.documentElement.classList.contains('site-locked-locked')) return true;
    const modalIds = [
      'adminModal',
      'pdfViewerModal',
      'pdfArchiveModal',
      'allNotesModal',
      'settingsMenuModal',
      'dailyDateModal',
      'foodDateModal',
      'groupModal',
      'noteModal',
      'instructorModal',
      'lessonPdfsModal',
      'foodPhotoModal',
      'studyRoomsModal',
      'studentFeedbackModal',
      'notificationInboxModal',
      'paletteModal',
      'kvkkModal',
      'adminSlotQuickModal',
      'inonuStudent360Modal',
      'authGate',
      'maintenanceGateOverlay',
    ];
    return modalIds.some((id) => {
      const el = document.getElementById(id);
      return Boolean(el && !el.classList.contains('hidden') && el.getAttribute('aria-hidden') !== 'true');
    });
  };

  const syncHeaderOffset = () => {
    const header = document.getElementById('appHeader');
    const h = header ? Math.max(52, Math.round(header.getBoundingClientRect().height)) : 62;
    stack.style.top = `${h + 10}px`;
  };

  const setPillVisible = (btn: HTMLButtonElement, visible: boolean) => {
    btn.classList.toggle('is-hidden', !visible);
    btn.tabIndex = visible ? 0 : -1;
    btn.setAttribute('aria-hidden', visible ? 'false' : 'true');
  };

  const syncMainPills = () => {
    const bridge = getBridge();
    const isEn = getLangIsEn();

    const blocked = isAnyFullOverlayBlocking();
    if (blocked || !bridge) {
      mainUpVisible = false;
      setPillVisible(todayBtn, false);
      setPillVisible(mainUpBtn, false);
      return;
    }

    const tab = bridge.getActiveTab?.() || bridge.getState().activeTab || 'daily';
    let showToday = false;
    if (tab === 'daily') {
      showToday = bridge.isDailyOnToday ? !bridge.isDailyOnToday() : false;
    } else if (tab === 'weekly') {
      showToday = bridge.isWeeklyOnToday ? !bridge.isWeeklyOnToday() : false;
    } else if (tab === 'food') {
      showToday = bridge.isFoodOnToday ? !bridge.isFoodOnToday() : false;
    }
    const pillLabel =
      tab === 'weekly'
        ? isEn
          ? 'This Week'
          : 'Bu Hafta'
        : isEn
          ? 'Today'
          : 'Bugün';
    if (todayLbl) todayLbl.textContent = pillLabel;
    todayBtn.setAttribute('aria-label', pillLabel);
    setPillVisible(todayBtn, showToday);

    const scrolledY = window.scrollY || document.documentElement.scrollTop || 0;
    if (!mainUpVisible && scrolledY >= 380) {
      mainUpVisible = true;
    } else if (mainUpVisible && scrolledY <= 320) {
      mainUpVisible = false;
    }
    setPillVisible(mainUpBtn, mainUpVisible);
  };

  const MODAL_SCROLLER_SPECS: Array<{ modalId: string; scrollerId: string }> = [
    { modalId: 'pdfViewerModal', scrollerId: 'pdfViewerPages' },
    { modalId: 'pdfArchiveModal', scrollerId: 'pdfArchList' },
    { modalId: 'adminModal', scrollerId: 'adminCommandResults' },
    { modalId: 'adminModal', scrollerId: 'adminModalScrollBody' },
  ];

  const TRACKED_SCROLLER_IDS = new Set(MODAL_SCROLLER_SPECS.map((s) => s.scrollerId));

  const syncModalScrollPill = () => {
    if (!document.documentElement.classList.contains('modal-open')) {
      if (activeModalScroller || !modalTopBtn.classList.contains('is-hidden')) {
        activeModalScroller = null;
        modalTopBtn.classList.add('is-hidden');
      }
      return;
    }

    let foundScroller: HTMLElement | null = null;
    let foundTop = 76;

    for (const spec of MODAL_SCROLLER_SPECS) {
      const mEl = document.getElementById(spec.modalId);
      if (!mEl || mEl.classList.contains('hidden') || mEl.getAttribute('aria-hidden') === 'true') continue;
      const scroller = document.getElementById(spec.scrollerId);
      if (!scroller || scroller.scrollTop <= 360) continue;
      const rect = scroller.getBoundingClientRect();
      if (rect.height < 120 || rect.width < 120) continue;
      foundScroller = scroller;
      foundTop = Math.max(18, Math.round(rect.top) + 10);
      break;
    }

    activeModalScroller = foundScroller;
    if (foundScroller) {
      modalTopBtn.style.top = `${foundTop}px`;
      modalTopBtn.classList.remove('is-hidden');
      modalTopBtn.setAttribute('aria-hidden', 'false');
    } else {
      modalTopBtn.classList.add('is-hidden');
      modalTopBtn.setAttribute('aria-hidden', 'true');
    }
  };

  todayBtn.addEventListener('click', () => {
    const bridge = getBridge();
    if (!bridge) return;
    bridge.triggerHaptic('selection');
    const tab = bridge.getActiveTab?.() || bridge.getState().activeTab || 'daily';
    if (tab === 'weekly') {
      bridge.jumpWeeklyToToday?.();
    } else if (tab === 'food') {
      bridge.jumpFoodToToday?.();
    } else {
      bridge.jumpDailyToToday?.();
    }
    window.setTimeout(syncMainPills, 120);
  });

  mainUpBtn.addEventListener('click', () => {
    getBridge()?.triggerHaptic('light');
    mainUpVisible = false;
    setPillVisible(mainUpBtn, false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(syncMainPills, 450);
  });

  modalTopBtn.addEventListener('click', () => {
    if (!activeModalScroller) return;
    getBridge()?.triggerHaptic('light');
    modalTopBtn.classList.add('is-hidden');
    activeModalScroller.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(syncModalScrollPill, 450);
  });

  // Catch iOS momentum scroll finish so scroll-to-top arrow never sticks at top
  window.addEventListener('scrollend', () => scheduleScrollSync(true, true), { passive: true });
  window.addEventListener(
    'touchend',
    () => {
      window.setTimeout(() => scheduleScrollSync(true, true), 260);
    },
    { passive: true },
  );

  let scrollRaf = 0;
  let needMainSync = false;
  let needModalSync = false;
  const scheduleScrollSync = (main: boolean, modal: boolean) => {
    if (main) needMainSync = true;
    if (modal) needModalSync = true;
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      const doMain = needMainSync;
      const doModal = needModalSync;
      needMainSync = false;
      needModalSync = false;
      if (doMain) syncMainPills();
      if (doModal) syncModalScrollPill();
    });
  };

  window.addEventListener('scroll', () => scheduleScrollSync(true, false), { passive: true });
  document.addEventListener(
    'scroll',
    (e) => {
      const target = e.target as HTMLElement | null;
      if (target && target.id && TRACKED_SCROLLER_IDS.has(target.id)) {
        scheduleScrollSync(false, true);
      }
    },
    { passive: true, capture: true }
  );
  window.addEventListener('resize', () => {
    syncHeaderOffset();
    syncMainPills();
    syncModalScrollPill();
  }, { passive: true });

  window.addEventListener('inonu-ui-sync', () => {
    syncHeaderOffset();
    syncMainPills();
    syncModalScrollPill();
  });

  // Lightweight re-sync after user clicks on date/week/tab/modal controls
  document.addEventListener('click', () => {
    window.setTimeout(() => {
      syncMainPills();
      syncModalScrollPill();
    }, 110);
  }, true);

  syncHeaderOffset();
  syncMainPills();
}

export function initUxEnhancements(): void {
  initAdminCustomQuickShortcuts();
  initAdminFormDrafts();
  initSettingsAllPdfsRow();
  initTopCenterFloatingPills();
}
