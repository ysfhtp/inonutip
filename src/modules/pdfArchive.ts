import { getBridge, type BridgeMaterialItem } from './bridge.ts';
import { getLiveStore, subscribeLiveStore } from './liveStore.ts';

let initialized = false;
let modalOpen = false;
let searchQuery = '';
let filterProg: '' | 'tr' | 'en' = '';
let onlyCached = false;
let bulkMode = false;
const bulkSelectedIds = new Set<string>();

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseDmyScore(dateStr: string): number {
  const parts = String(dateStr || '').split('.');
  if (parts.length !== 3) return 0;
  return Number(parts[2]) * 10000 + Number(parts[1]) * 100 + Number(parts[0]);
}

export function initPdfArchive(): void {
  if (initialized) return;
  initialized = true;

  // Create Liquid Glass Modal for Consolidated PDF Archive (#9)
  const overlay = document.createElement('div');
  overlay.id = 'pdfArchiveModal';
  overlay.className = 'pdf-arch-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="pdfArchiveCard" class="pdf-arch-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="pdfArchTitle">
      <div class="sheet-grabber-wrap sm:hidden"><span class="bs-grabber"></span></div>
      <div class="pdf-arch-header">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-9 h-9 rounded-2xl vibrant-icon-badge vibrant-tone-palette shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>
          </span>
          <div class="min-w-0">
            <h3 id="pdfArchTitle" class="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight truncate">Kurul PDF Arşivi</h3>
            <p id="pdfArchSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Tüm yüklenen ders notları tek yerde</p>
          </div>
        </div>
        <button id="btnClosePdfArchive" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 transition" aria-label="Kapat">✕</button>
      </div>

      <div class="pdf-arch-controls">
        <input id="pdfArchSearchInput" type="search" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Ders, konu veya tarih ara..." class="w-full ios-pill-control sr-focus-input rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400" />
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div id="pdfArchProgChips" class="flex items-center gap-1">
            <button type="button" data-arch-prog="" class="ios-press pdf-arch-chip is-active">Tümü</button>
            <button type="button" data-arch-prog="tr" class="ios-press pdf-arch-chip">TR</button>
            <button type="button" data-arch-prog="en" class="ios-press pdf-arch-chip">EN</button>
          </div>
          <div class="flex items-center gap-1.5">
            <button id="btnPdfArchCachedOnly" type="button" class="ios-press pdf-arch-chip">İndirilenler</button>
            <button id="btnPdfArchBulkToggle" type="button" class="admin-bulk-toggle-btn ios-press pdf-arch-chip">Seç</button>
          </div>
        </div>
      </div>

      <div id="pdfArchList" class="pdf-arch-list"></div>
      <div id="pdfArchBulkBar" class="pdf-arch-bulk-bar hidden shrink-0 px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const titleEl = document.getElementById('pdfArchTitle')!;
  const subEl = document.getElementById('pdfArchSub')!;
  const searchInp = document.getElementById('pdfArchSearchInput') as HTMLInputElement;
  const cachedBtn = document.getElementById('btnPdfArchCachedOnly')!;
  const bulkToggleBtn = document.getElementById('btnPdfArchBulkToggle')!;
  const bulkBarEl = document.getElementById('pdfArchBulkBar')!;
  const listEl = document.getElementById('pdfArchList')!;
  const closeBtn = document.getElementById('btnClosePdfArchive')!;

  let currentItems: BridgeMaterialItem[] = [];

  let pdfBulkHideTimer: number | null = null;

  const syncPdfBulkBar = () => {
    const isEn = getBridge()?.getState().lang === 'en';
    bulkToggleBtn.textContent = bulkMode ? (isEn ? 'Cancel' : 'Vazgeç') : (isEn ? 'Select' : 'Seç');
    bulkToggleBtn.classList.toggle('is-active', bulkMode);
    if (!bulkMode) {
      bulkBarEl.classList.remove('is-open');
      if (pdfBulkHideTimer !== null) window.clearTimeout(pdfBulkHideTimer);
      pdfBulkHideTimer = window.setTimeout(() => {
        pdfBulkHideTimer = null;
        if (!bulkMode) {
          bulkBarEl.classList.add('hidden');
          bulkBarEl.innerHTML = '';
        }
      }, 220);
      return;
    }
    if (pdfBulkHideTimer !== null) {
      window.clearTimeout(pdfBulkHideTimer);
      pdfBulkHideTimer = null;
    }
    const visIds = currentItems.map((m) => m.id);
    const visSet = new Set(visIds);
    Array.from(bulkSelectedIds).forEach((id) => {
      if (!visSet.has(id)) bulkSelectedIds.delete(id);
    });
    const count = bulkSelectedIds.size;
    const allSel = visIds.length > 0 && count >= visIds.length;
    const wasHidden = bulkBarEl.classList.contains('hidden');
    bulkBarEl.innerHTML = `
      <div class="flex items-center gap-1.5">
        <span class="px-2.5 py-1 rounded-full text-[11px] font-extrabold tabular-nums transition ${count > 0 ? 'admin-bulk-count-active' : 'bg-slate-500/12 text-slate-600 dark:text-slate-300'}">${count} ${isEn ? 'selected' : 'seçildi'}</span>
        <button type="button" data-pdf-bulk-all ${visIds.length === 0 ? 'disabled' : ''} class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 transition">${allSel ? (isEn ? 'Clear' : 'Temizle') : (isEn ? 'Select All' : 'Tümünü Seç')}</button>
      </div>
      <div class="flex items-center gap-1.5">
        <button type="button" data-pdf-bulk-dl ${count === 0 ? 'disabled' : ''} class="ios-press px-3 py-1.5 rounded-full vibrant-cta-btn text-[11.5px] font-bold disabled:opacity-40 transition">${isEn ? `Download (${count})` : `Toplu İndir (${count})`}</button>
        <button type="button" data-pdf-bulk-done class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-bold text-slate-700 dark:text-slate-200 transition">${isEn ? 'Cancel' : 'Vazgeç'}</button>
      </div>
    `;
    if (wasHidden) {
      bulkBarEl.classList.remove('hidden', 'is-open');
      void bulkBarEl.offsetWidth;
      requestAnimationFrame(() => {
        if (bulkMode) bulkBarEl.classList.add('is-open');
      });
    } else {
      bulkBarEl.classList.add('is-open');
    }
  };

  const renderList = () => {
    const savedListScroll = listEl.scrollTop;
    const bridge = getBridge();
    const isEn = bridge?.getState().lang === 'en';
    titleEl.textContent = isEn ? 'Lesson PDF Archive' : 'Kurul PDF Arşivi';
    searchInp.placeholder = isEn ? 'Search title, lesson, instructor, or date...' : 'Başlık, ders, hoca veya tarih ara...';
    cachedBtn.textContent = isEn ? 'Offline Cached' : 'Cihazda Kayıtlı';
    cachedBtn.classList.toggle('is-active', onlyCached);

    overlay.querySelectorAll<HTMLButtonElement>('[data-arch-prog]').forEach((b) => {
      const val = b.getAttribute('data-arch-prog') || '';
      if (val === '') b.textContent = isEn ? 'All' : 'Tümü';
      b.classList.toggle('is-active', val === filterProg);
    });

    const all = bridge ? bridge.getAllMaterials() : [];
    const isMaterialsLoading = Boolean((window as unknown as Record<string, unknown>).__INONU_MATERIALS_LOADING__);
    const q = searchQuery.trim().toLowerCase();

    currentItems = all
      .filter((m) => {
        if (filterProg && m.targetProg !== filterProg) return false;
        if (onlyCached && !m.cached) return false;
        if (!q) return true;
        const hay = `${m.title} ${m.pdfName || ''} ${m.lessonTitle || ''} ${m.lessonCode || ''} ${m.instructor || ''} ${m.date}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => parseDmyScore(b.date) - parseDmyScore(a.date) || a.slotNo - b.slotNo);

    if (all.length === 0 && isMaterialsLoading) {
      subEl.textContent = isEn ? 'Loading archive...' : 'Arşiv yükleniyor...';
      listEl.innerHTML = [1, 2, 3]
        .map(
          () => `
          <div class="pdf-arch-item pointer-events-none">
            <div class="skeleton-shimmer w-9 h-9 rounded-xl shrink-0"></div>
            <div class="min-w-0 flex-1 space-y-2">
              <div class="flex items-center gap-1.5">
                <div class="skeleton-shimmer h-3.5 w-16 rounded-full"></div>
                <div class="skeleton-shimmer h-3.5 w-8 rounded-full"></div>
              </div>
              <div class="skeleton-shimmer h-4 w-3/4 rounded-lg"></div>
              <div class="skeleton-shimmer h-3 w-1/2 rounded-lg"></div>
            </div>
          </div>`
        )
        .join('');
      return;
    }

    subEl.textContent = isEn
      ? `${currentItems.length} of ${all.length} PDFs`
      : `Toplam ${all.length} PDF • ${currentItems.length} gösteriliyor`;

    if (currentItems.length === 0) {
      listEl.innerHTML = `
        <div class="ios-pill-control rounded-2xl p-6 text-center space-y-1">
          <p class="text-xs font-bold text-slate-700 dark:text-slate-200">${isEn ? 'No PDFs found' : 'PDF bulunamadı'}</p>
          <p class="text-[11px] text-slate-500 dark:text-slate-400">${isEn ? 'Uploaded lesson notes will appear here automatically.' : 'Yüklenen ders notları ve sunumlar burada listelenir.'}</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = currentItems
      .map((mat, idx) => {
        const sizeLabel = formatSize(mat.fileSize);
        const progTag = mat.targetProg === 'en' ? 'EN' : 'TR';
        const isSel = bulkMode && bulkSelectedIds.has(mat.id);
        return `
          <div data-arch-row-id="${escapeHtml(mat.id)}" class="pdf-arch-item flex items-center gap-2 ${isSel ? 'is-bulk-selected' : ''}">
            ${
              bulkMode
                ? `<span class="admin-bulk-check ${isSel ? 'is-checked' : ''}" aria-hidden="true">${
                    isSel
                      ? '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'
                      : ''
                  }</span>`
                : ''
            }
            <button type="button" data-arch-open-idx="${idx}" class="ios-press flex-1 min-w-0 flex items-center gap-2.5 text-left">
              <span class="w-9 h-9 rounded-xl vibrant-icon-badge vibrant-tone-rose shrink-0">
                <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-slate-500/12 text-slate-600 dark:text-slate-300 tabular-nums">${escapeHtml(mat.date)}</span>
                  <span class="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400">${progTag}</span>
                  ${
                    mat.cached
                      ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">✓ ${isEn ? 'Saved' : 'Kayıtlı'}</span>`
                      : ''
                  }
                  ${sizeLabel ? `<span class="text-[10px] font-medium text-slate-400 tabular-nums">${sizeLabel}</span>` : ''}
                </div>
                <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-snug truncate mt-0.5">${escapeHtml(mat.title || mat.pdfName || 'PDF')}</p>
                ${
                  mat.lessonTitle || mat.instructor
                    ? `<p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">${escapeHtml([mat.lessonTitle, mat.instructor].filter(Boolean).join(' · '))}</p>`
                    : ''
                }
              </div>
            </button>
            ${
              bulkMode
                ? ''
                : `<button type="button" data-arch-dl-idx="${idx}" class="ios-press min-w-[40px] min-h-[40px] rounded-xl ios-pill-control text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0" aria-label="${isEn ? 'Download' : 'İndir'}" title="${isEn ? 'Download' : 'İndir'}">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                  </button>`
            }
          </div>
        `;
      })
      .join('');
    syncPdfBulkBar();
    if (savedListScroll > 0 && Math.abs(listEl.scrollTop - savedListScroll) > 2) {
      listEl.scrollTop = savedListScroll;
    }
  };

  const cardEl = document.getElementById('pdfArchiveCard');
  let closeAnimTimer: number | null = null;

  const openModal = (originEl?: HTMLElement | null) => {
    const bridge = getBridge();
    if (bridge?.isSiteLocked()) return;
    if (getLiveStore().loginOnly?.pdfArchive && !bridge?.getSession()) {
      const isEn = bridge?.getState().lang === 'en';
      bridge?.showToast(
        isEn
          ? 'Please sign in with your student ID to open the PDF Archive.'
          : 'PDF Arşivini açmak için öğrenci numaranla giriş yapmalısın.'
      );
      bridge?.openAuthModal();
      return;
    }
    if (closeAnimTimer !== null) {
      window.clearTimeout(closeAnimTimer);
      closeAnimTimer = null;
    }
    overlay.style.removeProperty('opacity');
    overlay.style.removeProperty('transition');
    if (cardEl) {
      cardEl.style.removeProperty('animation');
      cardEl.style.removeProperty('transition');
      cardEl.style.removeProperty('transform');
      cardEl.style.removeProperty('opacity');
      cardEl.classList.remove('is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
    }
    modalOpen = true;
    renderList();
    const usedShared = Boolean(
      originEl &&
        window.__INONU_FX__?.openSharedElement(overlay, cardEl, {
          originEl,
          durationMs: 330,
        })
    );
    if (!usedShared) {
      overlay.classList.remove('hidden', 'is-open');
      overlay.setAttribute('aria-hidden', 'false');
      void overlay.offsetWidth;
      requestAnimationFrame(() => {
        if (modalOpen) overlay.classList.add('is-open');
      });
    }
    bridge?.syncModalScrollLock();
    bridge?.triggerHaptic('light');
    window.__INONU_BACK_NAV__?.sync('open');
  };

  const closeModal = () => {
    if (!modalOpen) return;
    modalOpen = false;
    bulkMode = false;
    bulkSelectedIds.clear();
    syncPdfBulkBar();
    window.__INONU_BACK_NAV__?.sync('close');
    const usedShared = Boolean(
      window.__INONU_FX__?.closeSharedElement(overlay, cardEl, () => {
        if (!modalOpen) getBridge()?.syncModalScrollLock();
      })
    );
    if (usedShared) return;

    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    if (closeAnimTimer !== null) window.clearTimeout(closeAnimTimer);
    closeAnimTimer = window.setTimeout(() => {
      closeAnimTimer = null;
      if (!modalOpen) {
        overlay.classList.add('hidden');
        getBridge()?.syncModalScrollLock();
      }
    }, 235);
  };

  closeBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  searchInp.addEventListener('input', () => {
    searchQuery = searchInp.value;
    renderList();
  });

  overlay.querySelectorAll<HTMLButtonElement>('[data-arch-prog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filterProg = (btn.getAttribute('data-arch-prog') || '') as '' | 'tr' | 'en';
      getBridge()?.triggerHaptic('selection');
      renderList();
    });
  });

  cachedBtn.addEventListener('click', () => {
    onlyCached = !onlyCached;
    getBridge()?.triggerHaptic('selection');
    renderList();
  });

  bulkToggleBtn.addEventListener('click', () => {
    bulkMode = !bulkMode;
    if (!bulkMode) bulkSelectedIds.clear();
    getBridge()?.triggerHaptic('selection');
    renderList();
  });

  bulkBarEl.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-pdf-bulk-done]')) {
      bulkMode = false;
      bulkSelectedIds.clear();
      getBridge()?.triggerHaptic('selection');
      renderList();
      return;
    }
    if (t.closest('[data-pdf-bulk-all]')) {
      if (bulkSelectedIds.size >= currentItems.length && currentItems.length > 0) {
        bulkSelectedIds.clear();
      } else {
        currentItems.forEach((m) => bulkSelectedIds.add(m.id));
      }
      getBridge()?.triggerHaptic('selection');
      renderList();
      return;
    }
    if (t.closest('[data-pdf-bulk-dl]')) {
      const bridge = getBridge();
      const targets = currentItems.filter((m) => bulkSelectedIds.has(m.id));
      if (!targets.length || !bridge) return;
      bridge.triggerHaptic('light');
      const isEn = bridge.getState().lang === 'en';
      bridge.showToast(
        isEn ? `Downloading ${targets.length} PDFs...` : `${targets.length} PDF indiriliyor...`
      );
      targets.forEach((mat, i) => {
        window.setTimeout(() => bridge.openMaterial(mat), i * 280);
      });
      bulkMode = false;
      bulkSelectedIds.clear();
      renderList();
    }
  });

  listEl.addEventListener('click', (e) => {
    const targetEl = e.target as HTMLElement;
    if (bulkMode) {
      const row = targetEl.closest<HTMLElement>('[data-arch-row-id]');
      if (!row) return;
      const id = row.getAttribute('data-arch-row-id') || '';
      if (!id) return;
      if (bulkSelectedIds.has(id)) bulkSelectedIds.delete(id);
      else bulkSelectedIds.add(id);
      getBridge()?.triggerHaptic('selection');
      renderList();
      return;
    }
    const dlBtn = targetEl.closest<HTMLButtonElement>('[data-arch-dl-idx]');
    if (dlBtn) {
      const idx = Number(dlBtn.getAttribute('data-arch-dl-idx'));
      const mat = currentItems[idx];
      if (!mat) return;
      const bridge = getBridge();
      bridge?.triggerHaptic('selection');
      bridge?.openMaterial(mat);
      return;
    }
    const btn = targetEl.closest<HTMLButtonElement>('[data-arch-open-idx]');
    if (!btn) return;
    const idx = Number(btn.getAttribute('data-arch-open-idx'));
    const mat = currentItems[idx];
    if (!mat) return;
    const bridge = getBridge();
    bridge?.triggerHaptic('selection');
    if (typeof bridge?.previewMaterial === 'function') {
      bridge.previewMaterial(mat);
    } else {
      bridge?.openMaterial(mat);
    }
  });

  const syncPdfArchiveAccess = () => {
    const store = getLiveStore();
    const isLoggedIn = Boolean(getBridge()?.getSession());
    const locked = store.modules?.pdfArchive === false || (Boolean(store.loginOnly?.pdfArchive) && !isLoggedIn);
    const headerBtn = document.getElementById('btnOpenPdfArchive');
    if (headerBtn) headerBtn.classList.toggle('hidden', locked);
    if (locked && modalOpen) closeModal();
  };

  window.addEventListener('inonu-materials-updated', () => {
    if (modalOpen) renderList();
  });
  window.addEventListener('inonu-ui-sync', syncPdfArchiveAccess);
  window.addEventListener('inonu-login-only-changed', syncPdfArchiveAccess);
  window.addEventListener('inonu-modules-changed', syncPdfArchiveAccess);
  subscribeLiveStore(syncPdfArchiveAccess);

  window.__INONU_PDF_ARCHIVE__ = {
    open: openModal,
    close: closeModal,
  };
}
