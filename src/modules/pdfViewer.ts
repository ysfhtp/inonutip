import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getBridge } from './bridge.ts';
import { getLocalVisitorDeviceId, getWorkerAuthHeadersForUrl } from '../firebaseSync.ts';
import { tagPdfBlobWithCanary } from './pdfCanary.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerOpenOptions {
  blob?: Blob;
  url?: string;
  title?: string;
  fileName?: string;
  materialId?: string;
  lessonTitle?: string;
  onDownload?: () => void;
  onShare?: () => void;
}

const BASE_SCALE = 1.15;
const MIN_SCALE = 0.75;
const MAX_SCALE = 2.5;

let initialized = false;
let modalOpen = false;
let currentDoc: pdfjsLib.PDFDocumentProxy | null = null;
let currentLoadedBlob: Blob | null = null;
let currentCanaryTaggedBlob: Blob | null = null;
let currentScale = BASE_SCALE;
let currentOpts: PdfViewerOpenOptions | null = null;
let renderGeneration = 0;
let resizeTimer = 0;
let lastMeasuredWidth = 0;
let isPinching = false;
let pageHudHideTimer = 0;
let pageHudScrollRaf = 0;
let currentVisiblePage = 1;
let totalRenderedPages = 0;
let jumpPopoverOpen = false;

function openUrlSafely(url: string, fileName?: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (fileName) a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function ensureViewerModal(): HTMLElement {
  const existing = document.getElementById('pdfViewerModal');
  if (existing) return existing;

  const overlay = document.createElement('div');
  overlay.id = 'pdfViewerModal';
  overlay.className = 'fb-overlay pdf-viewer-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="pdfViewerCard" class="pdf-viewer-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="pdfViewerTitle">
      <div class="sheet-grabber-wrap" aria-hidden="true"><span class="bs-grabber"></span></div>
      <div class="pdf-viewer-topbar">
        <div class="min-w-0 flex-1">
          <h3 id="pdfViewerTitle" class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">PDF Önizleme</h3>
          <button id="pdfViewerMeta" type="button" class="text-[10.5px] text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 truncate tabular-nums text-left transition">Yükleniyor...</button>
        </div>
        <div class="pdf-viewer-controls">
          <button id="btnPdfZoomOut" type="button" class="ios-press min-w-[32px] min-h-[32px] sm:min-w-[34px] sm:min-h-[34px] rounded-full ios-pill-control hover:bg-slate-500/15 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center transition" aria-label="Küçült">−</button>
          <span id="pdfViewerZoomVal" class="text-[11px] font-bold text-slate-600 dark:text-slate-300 tabular-nums min-w-[38px] text-center">100%</span>
          <button id="btnPdfZoomIn" type="button" class="ios-press min-w-[32px] min-h-[32px] sm:min-w-[34px] sm:min-h-[34px] rounded-full ios-pill-control hover:bg-slate-500/15 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center transition" aria-label="Büyüt">+</button>
          <button id="btnPdfViewerShare" type="button" class="ios-press min-w-[32px] min-h-[32px] sm:min-w-[34px] sm:min-h-[34px] rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 transition" aria-label="Paylaş" title="Paylaş">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 12v7a2 2 0 002 2h12a2 2 0 002-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>
          </button>
          <button id="btnPdfViewerDownload" type="button" class="ios-press min-h-[32px] sm:min-h-[34px] px-2.5 sm:px-3 rounded-full vibrant-cta-btn text-[11px] font-bold flex items-center gap-1.5">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            <span id="lblPdfViewerDownload">İndir</span>
          </button>
          <button id="btnClosePdfViewer" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control hover:bg-slate-500/15 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 transition" aria-label="Kapat">✕</button>
        </div>
      </div>

      <div class="pdf-viewer-stage">
        <div id="pdfViewerPages" class="pdf-viewer-pages">
          <div id="pdfViewerPagesInner" class="pdf-viewer-pages-inner"></div>
        </div>

        <button id="pdfViewerPageHud" type="button" class="pdf-viewer-page-hud tabular-nums" aria-live="polite" title="Sayfaya gitmek için dokun"></button>

        <!-- In-App Quick Page Jump Popover -->
        <div id="pdfViewerJumpPopover" class="pdf-jump-popover hidden" role="dialog" aria-label="Sayfaya Git">
          <div class="flex items-center justify-between gap-2 mb-2">
            <span id="lblPdfJumpTitle" class="text-[11px] font-bold text-slate-800 dark:text-slate-100">Sayfaya Git</span>
            <span id="lblPdfJumpRange" class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">1 - 1</span>
          </div>
          <form id="pdfViewerJumpForm" class="flex items-center gap-1.5" novalidate>
            <input id="pdfViewerJumpInput" type="number" inputmode="numeric" min="1" max="999" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Sayfa..." class="w-20 ios-pill-control rounded-xl px-2.5 py-1.5 text-xs font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/45" />
            <button id="btnPdfJumpSubmit" type="submit" class="ios-press px-3 py-1.5 rounded-xl vibrant-cta-btn text-xs font-bold shrink-0">Git</button>
          </form>
          <div id="pdfViewerJumpQuickChips" class="flex items-center gap-1 flex-wrap mt-2"></div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  return overlay;
}

function updateLabels(): void {
  const isEn = getBridge()?.getState().lang === 'en';
  const dlLabel = document.getElementById('lblPdfViewerDownload');
  if (dlLabel) dlLabel.textContent = isEn ? 'Download' : 'İndir';
}

async function disposePdfDoc(doc: pdfjsLib.PDFDocumentProxy | null): Promise<void> {
  if (!doc) return;
  try {
    await doc.cleanup();
  } catch {
    // ignore cleanup error
  }
  const maybeDestroy = (doc as unknown as { destroy?: () => Promise<void> | void }).destroy;
  if (typeof maybeDestroy === 'function') {
    try {
      await maybeDestroy.call(doc);
    } catch {
      // ignore destroy error
    }
  }
}

function resetViewerDragStyles(): void {
  const overlay = document.getElementById('pdfViewerModal');
  const card = document.getElementById('pdfViewerCard');
  if (overlay) {
    overlay.style.removeProperty('opacity');
    overlay.style.removeProperty('transition');
  }
  if (card) {
    card.style.removeProperty('transform');
    card.style.removeProperty('transition');
    card.classList.remove('is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
  }
}

function hidePageHudImmediate(): void {
  if (pageHudHideTimer) {
    window.clearTimeout(pageHudHideTimer);
    pageHudHideTimer = 0;
  }
  const hud = document.getElementById('pdfViewerPageHud');
  if (hud) hud.classList.remove('is-visible');
}

const PDF_RESUME_STORAGE_KEY = 'inonu_pdf_resume_pages_v1';

function getPdfResumeKey(opts: PdfViewerOpenOptions | null): string {
  if (!opts) return '';
  const raw = String(opts.materialId || opts.url || opts.fileName || opts.title || '').trim();
  return raw ? raw.slice(0, 180) : '';
}

function readPdfResumeMap(): Record<string, { page: number; ts: number }> {
  try {
    const raw = localStorage.getItem(PDF_RESUME_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getSavedPdfPage(opts: PdfViewerOpenOptions | null): number {
  const key = getPdfResumeKey(opts);
  if (!key) return 1;
  const entry = readPdfResumeMap()[key];
  const pg = Number(entry?.page || 1);
  return Number.isFinite(pg) && pg >= 1 ? Math.floor(pg) : 1;
}

function savePdfPageProgress(opts: PdfViewerOpenOptions | null, pageNum: number): void {
  const key = getPdfResumeKey(opts);
  if (!key || !Number.isFinite(pageNum) || pageNum < 1) return;
  try {
    const map = readPdfResumeMap();
    if (pageNum <= 1) {
      delete map[key];
    } else {
      map[key] = { page: Math.floor(pageNum), ts: Date.now() };
      const keys = Object.keys(map);
      if (keys.length > 75) {
        keys
          .sort((a, b) => (map[a]?.ts || 0) - (map[b]?.ts || 0))
          .slice(0, keys.length - 60)
          .forEach((k) => delete map[k]);
      }
    }
    localStorage.setItem(PDF_RESUME_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function showPageHud(pageNum: number, total: number, holdMs = 3400): void {
  const hud = document.getElementById('pdfViewerPageHud');
  if (!hud || total <= 0) return;
  const clamped = Math.max(1, Math.min(total, pageNum));
  currentVisiblePage = clamped;
  savePdfPageProgress(currentOpts, clamped);
  hud.innerHTML = `<span>${clamped} / ${total}</span><span class="pdf-hud-caret" aria-hidden="true">▾</span>`;
  hud.classList.add('is-visible');
  if (pageHudHideTimer) {
    window.clearTimeout(pageHudHideTimer);
  }
  if (holdMs > 0 && !jumpPopoverOpen) {
    pageHudHideTimer = window.setTimeout(() => {
      pageHudHideTimer = 0;
      if (!jumpPopoverOpen) hud.classList.remove('is-visible');
    }, holdMs);
  }
}

function scrollToPdfPage(targetPage: number, smooth = true): void {
  if (totalRenderedPages <= 0) return;
  const clamped = Math.max(1, Math.min(totalRenderedPages, Math.floor(targetPage)));
  const innerEl = document.getElementById('pdfViewerPagesInner');
  const pagesEl = document.getElementById('pdfViewerPages');
  if (!innerEl || !pagesEl) return;
  const wraps = innerEl.querySelectorAll<HTMLElement>('.pdf-viewer-page-wrap');
  const targetWrap = wraps[clamped - 1];
  if (targetWrap) {
    pagesEl.scrollTo({
      top: Math.max(0, targetWrap.offsetTop - 10),
      behavior: smooth ? 'smooth' : 'auto',
    });
    showPageHud(clamped, totalRenderedPages, 3200);
    getBridge()?.triggerHaptic('light');
  }
}

function closeJumpPopover(): void {
  jumpPopoverOpen = false;
  const pop = document.getElementById('pdfViewerJumpPopover');
  if (pop) pop.classList.add('hidden');
}

function toggleJumpPopover(forceOpen?: boolean): void {
  if (totalRenderedPages <= 0) return;
  const pop = document.getElementById('pdfViewerJumpPopover');
  const inp = document.getElementById('pdfViewerJumpInput') as HTMLInputElement | null;
  const rangeEl = document.getElementById('lblPdfJumpRange');
  const titleEl = document.getElementById('lblPdfJumpTitle');
  const submitBtn = document.getElementById('btnPdfJumpSubmit');
  const chipsEl = document.getElementById('pdfViewerJumpQuickChips');
  if (!pop || !inp) return;

  const nextOpen = forceOpen !== undefined ? forceOpen : !jumpPopoverOpen;
  jumpPopoverOpen = nextOpen;
  if (!nextOpen) {
    pop.classList.add('hidden');
    return;
  }

  const isEn = getBridge()?.getState().lang === 'en';
  if (titleEl) titleEl.textContent = isEn ? 'Jump to Page' : 'Sayfaya Git';
  if (rangeEl) rangeEl.textContent = `1 - ${totalRenderedPages}`;
  if (submitBtn) submitBtn.textContent = isEn ? 'Go' : 'Git';

  inp.min = '1';
  inp.max = String(totalRenderedPages);
  inp.value = String(currentVisiblePage);

  if (chipsEl) {
    const mid = Math.max(1, Math.round(totalRenderedPages / 2));
    const chipHtml: string[] = [
      `<button type="button" data-jump-chip="1" class="ios-press pdf-jump-chip">1. ${isEn ? 'Start' : 'Baş'}</button>`,
    ];
    if (totalRenderedPages > 2) {
      chipHtml.push(
        `<button type="button" data-jump-chip="${mid}" class="ios-press pdf-jump-chip">${mid}. ${isEn ? 'Mid' : 'Orta'}</button>`
      );
    }
    if (totalRenderedPages > 1) {
      chipHtml.push(
        `<button type="button" data-jump-chip="${totalRenderedPages}" class="ios-press pdf-jump-chip">${totalRenderedPages}. ${isEn ? 'End' : 'Son'}</button>`
      );
    }
    chipsEl.innerHTML = chipHtml.join('');
  }

  pop.classList.remove('hidden');
  showPageHud(currentVisiblePage, totalRenderedPages, 0);
}

function detectAndShowCurrentPage(holdMs = 3000): void {
  const pagesEl = document.getElementById('pdfViewerPages');
  const innerEl = document.getElementById('pdfViewerPagesInner');
  if (!pagesEl || !innerEl || totalRenderedPages <= 0) return;
  const wraps = innerEl.querySelectorAll<HTMLElement>('.pdf-viewer-page-wrap');
  if (wraps.length === 0) return;

  const viewportMid = pagesEl.scrollTop + pagesEl.clientHeight * 0.42;
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < wraps.length; i += 1) {
    const w = wraps[i];
    const center = w.offsetTop + w.offsetHeight * 0.5;
    const dist = Math.abs(center - viewportMid);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  showPageHud(bestIdx + 1, totalRenderedPages, holdMs);
}

function closePdfViewer(): void {
  if (!modalOpen) return;
  if (currentVisiblePage > 1 && totalRenderedPages > 1) {
    savePdfPageProgress(currentOpts, currentVisiblePage);
  }
  modalOpen = false;
  isPinching = false;
  totalRenderedPages = 0;
  currentVisiblePage = 1;
  renderGeneration += 1;
  closeJumpPopover();
  hidePageHudImmediate();
  if (resizeTimer) {
    window.clearTimeout(resizeTimer);
    resizeTimer = 0;
  }
  const overlay = document.getElementById('pdfViewerModal');
  if (overlay) {
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.setTimeout(() => {
      if (!modalOpen) {
        overlay.classList.add('hidden');
        resetViewerDragStyles();
        const pagesEl = document.getElementById('pdfViewerPages');
        const innerEl = document.getElementById('pdfViewerPagesInner');
        if (innerEl) {
          innerEl.innerHTML = '';
          innerEl.style.removeProperty('transform');
          innerEl.style.removeProperty('transform-origin');
        }
        if (pagesEl) {
          pagesEl.classList.remove('is-zoomed');
        }
        if (currentDoc) {
          void disposePdfDoc(currentDoc);
          currentDoc = null;
        }
        currentLoadedBlob = null;
        getBridge()?.syncModalScrollLock();
      }
    }, 235);
  }
  window.__INONU_BACK_NAV__?.sync('close');
  getBridge()?.syncModalScrollLock();
}

async function renderAllPages(
  doc: pdfjsLib.PDFDocumentProxy,
  gen: number,
  preserveScroll?: { ratioX: number; ratioY: number }
): Promise<void> {
  const pagesEl = document.getElementById('pdfViewerPages');
  const innerEl = document.getElementById('pdfViewerPagesInner');
  const metaEl = document.getElementById('pdfViewerMeta');
  const zoomEl = document.getElementById('pdfViewerZoomVal');
  if (!pagesEl || !innerEl) return;

  if (pagesEl.clientWidth < 60) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (!modalOpen || gen !== renderGeneration) return;
  }

  const isEn = getBridge()?.getState().lang === 'en';
  const total = doc.numPages;
  totalRenderedPages = total;
  const zoomFactor = currentScale / BASE_SCALE;
  const isZoomed = zoomFactor > 1.02;

  if (metaEl) {
    metaEl.textContent = isEn ? `${total} page${total > 1 ? 's' : ''}` : `${total} sayfa`;
  }
  if (zoomEl) {
    zoomEl.textContent = `${Math.round(zoomFactor * 100)}%`;
  }

  pagesEl.classList.toggle('is-zoomed', isZoomed);
  innerEl.style.removeProperty('transform');
  innerEl.style.removeProperty('transform-origin');
  innerEl.innerHTML = '';

  const styles = window.getComputedStyle(pagesEl);
  const padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
  const availableWidth = Math.max(200, Math.floor((pagesEl.clientWidth || window.innerWidth) - padX));
  lastMeasuredWidth = availableWidth;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  let scrollRestored = false;
  const restoreScrollPosition = () => {
    if (!preserveScroll || scrollRestored) return;
    scrollRestored = true;
    requestAnimationFrame(() => {
      if (!modalOpen || gen !== renderGeneration) return;
      const maxY = Math.max(0, pagesEl.scrollHeight - pagesEl.clientHeight);
      const maxX = Math.max(0, pagesEl.scrollWidth - pagesEl.clientWidth);
      pagesEl.scrollTop = Math.round(maxY * preserveScroll.ratioY);
      pagesEl.scrollLeft = Math.round(maxX * preserveScroll.ratioX);
      detectAndShowCurrentPage(1200);
    });
  };

  const resumeTargetPage = !preserveScroll
    ? Math.min(total, Math.max(1, getSavedPdfPage(currentOpts)))
    : 1;
  let resumedDone = false;

  for (let p = 1; p <= total; p += 1) {
    if (!modalOpen || gen !== renderGeneration) return;
    const page = await doc.getPage(p);
    if (!modalOpen || gen !== renderGeneration) return;

    const baseViewport = page.getViewport({ scale: 1 });
    const fitScale = (availableWidth / Math.max(1, baseViewport.width)) * zoomFactor;
    const cssWidth = Math.max(160, Math.floor(baseViewport.width * fitScale));
    const cssHeight = Math.max(120, Math.floor(baseViewport.height * fitScale));
    const renderViewport = page.getViewport({ scale: fitScale * dpr });

    const wrap = document.createElement('div');
    wrap.className = 'pdf-viewer-page-wrap';
    wrap.dataset.pageNumber = String(p);
    wrap.style.width = `${cssWidth}px`;
    wrap.style.height = `${cssHeight}px`;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(renderViewport.width));
    canvas.height = Math.max(1, Math.floor(renderViewport.height));
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.className = 'pdf-viewer-canvas';

    const pageTag = document.createElement('button');
    pageTag.type = 'button';
    pageTag.className = 'pdf-viewer-page-num tabular-nums';
    pageTag.dataset.openPageJump = String(p);
    pageTag.title = isEn ? 'Tap to jump to a page' : 'Sayfaya gitmek için dokun';
    pageTag.innerHTML = `<span>${p} / ${total}</span>`;

    wrap.appendChild(canvas);
    wrap.appendChild(pageTag);
    innerEl.appendChild(wrap);

    if (p === 1 && !preserveScroll && resumeTargetPage <= 1) {
      showPageHud(1, total, 3400);
    }

    if (resumeTargetPage > 1 && p === resumeTargetPage && !resumedDone) {
      resumedDone = true;
      pagesEl.scrollTop = Math.max(0, wrap.offsetTop - 10);
      showPageHud(resumeTargetPage, total, 3600);
      pagesEl.dispatchEvent(new Event('scroll'));
    }

    const ctx = canvas.getContext('2d');
    if (ctx) {
      await page.render({ canvasContext: ctx, viewport: renderViewport, canvas }).promise;
    }
  }

  restoreScrollPosition();
}

export async function openPdfPreview(opts: PdfViewerOpenOptions): Promise<void> {
  initPdfViewer();
  const overlay = ensureViewerModal();
  const titleEl = document.getElementById('pdfViewerTitle');
  const metaEl = document.getElementById('pdfViewerMeta');
  const pagesEl = document.getElementById('pdfViewerPages');
  const innerEl = document.getElementById('pdfViewerPagesInner');
  const isEn = getBridge()?.getState().lang === 'en';

  const preTagCurrentBlob = (rawBlob: Blob | null, genSnapshot: number) => {
    currentCanaryTaggedBlob = null;
    if (!rawBlob || rawBlob.size === 0) return;
    const bridge = getBridge();
    const session = bridge?.getSession();
    void tagPdfBlobWithCanary(rawBlob, {
      studentHash: session?.hash || 'guest',
      studentName: session?.name || (session?.isAdmin ? 'Yönetici' : 'Misafir'),
      last4: session?.last4 || '',
      deviceId: getLocalVisitorDeviceId(),
      materialId: String(opts.materialId || ''),
      materialTitle: String(opts.lessonTitle || opts.title || opts.fileName || ''),
    })
      .then((tagged) => {
        if (modalOpen && genSnapshot === renderGeneration) {
          currentCanaryTaggedBlob = tagged;
        }
      })
      .catch(() => {});
  };

  currentOpts = opts;
  currentLoadedBlob = opts.blob
    ? (opts.blob.type === 'application/pdf' ? opts.blob : new Blob([opts.blob], { type: 'application/pdf' }))
    : null;
  currentScale = BASE_SCALE;
  totalRenderedPages = 0;
  currentVisiblePage = 1;
  closeJumpPopover();
  hidePageHudImmediate();
  renderGeneration += 1;
  const gen = renderGeneration;
  preTagCurrentBlob(currentLoadedBlob, gen);

  if (currentDoc) {
    void disposePdfDoc(currentDoc);
    currentDoc = null;
  }

  if (titleEl) titleEl.textContent = opts.title || opts.fileName || 'PDF';
  if (metaEl) metaEl.textContent = isEn ? 'Loading document...' : 'PDF yükleniyor...';
  if (pagesEl) {
    pagesEl.classList.remove('is-zoomed');
    pagesEl.scrollTop = 0;
    pagesEl.scrollLeft = 0;
  }
  if (innerEl) {
    innerEl.style.removeProperty('transform');
    innerEl.style.removeProperty('transform-origin');
    innerEl.innerHTML = `
      <div class="w-full max-w-lg mx-auto space-y-3 py-6 shrink-0">
        <div class="skeleton-shimmer h-56 rounded-2xl"></div>
        <div class="skeleton-shimmer h-56 rounded-2xl"></div>
      </div>
    `;
  }

  updateLabels();
  resetViewerDragStyles();
  modalOpen = true;
  overlay.classList.remove('hidden', 'is-open');
  overlay.setAttribute('aria-hidden', 'false');
  void overlay.offsetWidth;
  requestAnimationFrame(() => {
    if (modalOpen) overlay.classList.add('is-open');
  });
  getBridge()?.syncModalScrollLock();
  window.__INONU_BACK_NAV__?.sync('open');

  try {
    let source: Parameters<typeof pdfjsLib.getDocument>[0];
    if (opts.blob) {
      const buf = await opts.blob.arrayBuffer();
      source = { data: new Uint8Array(buf) };
    } else if (opts.url) {
      try {
        const authHeaders = await getWorkerAuthHeadersForUrl(opts.url);
        const resp = await fetch(opts.url, { mode: 'cors', headers: authHeaders });
        if (resp.status === 401) {
          throw new Error('STUDENT_LOGIN_REQUIRED');
        }
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          if (!modalOpen || gen !== renderGeneration) return;
          currentLoadedBlob = new Blob([buf], { type: 'application/pdf' });
          preTagCurrentBlob(currentLoadedBlob, gen);
          source = { data: new Uint8Array(buf) };
        } else {
          source = { url: opts.url };
        }
      } catch (fetchErr) {
        if (fetchErr instanceof Error && fetchErr.message === 'STUDENT_LOGIN_REQUIRED') {
          throw fetchErr;
        }
        source = { url: opts.url };
      }
    } else {
      throw new Error('NO_PDF_SOURCE');
    }

    const loadingTask = pdfjsLib.getDocument(source);
    const doc = await loadingTask.promise;
    if (!modalOpen || gen !== renderGeneration) {
      void disposePdfDoc(doc);
      return;
    }
    currentDoc = doc;
    await renderAllPages(doc, gen);
  } catch (err) {
    console.warn('In-app PDF preview failed:', err);
    if (!modalOpen || gen !== renderGeneration) return;
    if (metaEl) metaEl.textContent = isEn ? 'Preview unavailable' : 'Önizleme açılamadı';
    if (innerEl) {
      innerEl.innerHTML = `
        <div class="ios-pill-control rounded-2xl p-6 max-w-sm mx-auto text-center space-y-3 my-8 shrink-0">
          <p class="text-xs font-bold text-slate-800 dark:text-slate-100">${
            isEn ? 'Could not render PDF inline.' : 'Bu PDF uygulama içinde önizlenemedi.'
          }</p>
          <p class="text-[11px] text-slate-500 dark:text-slate-400">${
            isEn
              ? 'You can download or open it externally using the button below.'
              : 'Aşağıdaki buton ile dosyayı cihazınıza indirip açabilirsiniz.'
          }</p>
          <button id="btnPdfFallbackDownload" type="button" class="ios-press px-4 py-2 rounded-full vibrant-cta-btn text-xs font-bold">
            ${isEn ? 'Download / Open PDF' : 'PDF İndir / Aç'}
          </button>
        </div>
      `;
      innerEl.querySelector('#btnPdfFallbackDownload')?.addEventListener('click', () => {
        if (currentOpts?.onDownload) currentOpts.onDownload();
        else if (currentOpts?.url) openUrlSafely(currentOpts.url, currentOpts.fileName);
      });
    }
  }
}

function attachPdfViewerSwipeToDismiss(overlay: HTMLElement): void {
  const card = document.getElementById('pdfViewerCard');
  if (!card || card.dataset.pdfSwipeBound === '1') return;
  card.dataset.pdfSwipeBound = '1';

  let tracking = false;
  let dragging = false;
  let dismissing = false;
  let startX = 0;
  let startY = 0;
  let dragOriginY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocityY = 0;
  let currentDy = 0;
  let currentOpacity = 1;
  let cachedHeight = 520;
  let activeCardAnim: Animation | null = null;
  let activeOverlayAnim: Animation | null = null;
  let settleTimer = 0;

  const cancelAnims = () => {
    if (settleTimer) {
      window.clearTimeout(settleTimer);
      settleTimer = 0;
    }
    if (activeCardAnim) {
      try {
        activeCardAnim.onfinish = null;
        activeCardAnim.cancel();
      } catch {
        // ignore
      }
      activeCardAnim = null;
    }
    if (activeOverlayAnim) {
      try {
        activeOverlayAnim.onfinish = null;
        activeOverlayAnim.cancel();
      } catch {
        // ignore
      }
      activeOverlayAnim = null;
    }
  };

  const isScrollAtTop = (targetEl: HTMLElement | null): boolean => {
    const pagesEl = document.getElementById('pdfViewerPages');
    if (pagesEl && pagesEl.scrollTop > 2) return false;
    let node: HTMLElement | null = targetEl;
    while (node && node !== card) {
      if (node.scrollTop > 2) return false;
      node = node.parentElement;
    }
    return true;
  };

  const beginTrack = (clientX: number, clientY: number, target: HTMLElement | null, allowBody: boolean): boolean => {
    if (dismissing || !modalOpen) return false;
    const onGrabOrHeader = Boolean(target?.closest('.sheet-grabber-wrap, .pdf-viewer-topbar'));
    if (onGrabOrHeader) {
      if (target?.closest('button, a, input, textarea, select')) return false;
    } else {
      if (!allowBody) return false;
      if (target?.closest('button, a, input, textarea, select')) return false;
      if (!isScrollAtTop(target)) return false;
    }
    cancelAnims();
    tracking = true;
    dragging = false;
    startX = clientX;
    startY = clientY;
    dragOriginY = clientY;
    lastY = clientY;
    lastTime = performance.now();
    velocityY = 0;
    currentDy = 0;
    currentOpacity = 1;
    cachedHeight = Math.max(360, card.offsetHeight || 520);
    return true;
  };

  const moveTrack = (clientX: number, clientY: number, cancelable: boolean, preventDefault: () => void) => {
    if (!tracking || dismissing) return;
    const dx = Math.abs(clientX - startX);
    const dyFromStart = clientY - startY;
    if (!dragging) {
      if (Math.abs(dyFromStart) < 6 && dx < 6) return;
      if (dx > Math.abs(dyFromStart) * 0.9 || dyFromStart < -4) {
        tracking = false;
        return;
      }
      dragging = true;
      dragOriginY = clientY;
      lastY = clientY;
      lastTime = performance.now();
      velocityY = 0;
      overlay.style.transition = 'none';
      card.classList.remove('is-sheet-snapping', 'is-sheet-dismissing');
      card.classList.add('is-sheet-dragging');
    }
    const now = performance.now();
    const dt = now - lastTime;
    if (dt > 0) {
      const instV = (clientY - lastY) / dt;
      velocityY = velocityY * 0.45 + instV * 0.55;
      lastY = clientY;
      lastTime = now;
    }
    const rawDy = clientY - dragOriginY;
    if (rawDy <= 0) {
      currentDy = -Math.pow(Math.abs(rawDy), 0.72) * 0.5;
      currentOpacity = 1;
    } else {
      currentDy = rawDy;
      const progress = Math.max(0, Math.min(1, currentDy / Math.max(320, cachedHeight * 0.85)));
      currentOpacity = Math.max(0.32, 1 - progress * 0.65);
      if (cancelable) preventDefault();
    }
    card.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
    overlay.style.opacity = currentOpacity.toFixed(3);
  };

  const endTrack = () => {
    tracking = false;
    if (!dragging) return;
    dragging = false;
    card.classList.remove('is-sheet-dragging');
    const idleMs = performance.now() - lastTime;
    const exitVelocity = idleMs > 90 ? 0 : Math.max(0, velocityY);
    const shouldDismiss = currentDy > Math.min(110, cachedHeight * 0.22) || (currentDy > 30 && exitVelocity > 0.36);

    if (shouldDismiss) {
      dismissing = true;
      getBridge()?.triggerHaptic('light');
      card.classList.add('is-sheet-dismissing');
      const targetY = Math.ceil(Math.max(cachedHeight, card.offsetHeight || 480) + 48);
      const remainingPx = Math.max(60, targetY - currentDy);
      const speed = Math.max(1.45, Math.min(3.5, exitVelocity * 1.15));
      const duration = Math.round(Math.max(175, Math.min(310, remainingPx / speed)));
      const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

      let finalized = false;
      const finalize = () => {
        if (finalized) return;
        finalized = true;
        cancelAnims();
        dismissing = false;
        closePdfViewer();
      };

      if (typeof card.animate === 'function') {
        cancelAnims();
        activeCardAnim = card.animate(
          [
            { transform: `translate3d(0, ${currentDy.toFixed(1)}px, 0)` },
            { transform: `translate3d(0, ${targetY}px, 0)` },
          ],
          { duration, easing, fill: 'forwards' }
        );
        activeOverlayAnim = overlay.animate(
          [{ opacity: currentOpacity }, { opacity: 0 }],
          { duration: Math.round(duration * 0.94), easing, fill: 'forwards' }
        );
        activeCardAnim.onfinish = finalize;
        settleTimer = window.setTimeout(finalize, duration + 120);
      } else {
        finalize();
      }
    } else {
      card.classList.add('is-sheet-snapping');
      const duration = Math.round(Math.max(220, Math.min(330, 220 + Math.abs(currentDy) * 0.45)));
      const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

      let snapped = false;
      const finalizeSnap = () => {
        if (snapped || dragging || dismissing) return;
        snapped = true;
        cancelAnims();
        resetViewerDragStyles();
      };

      if (typeof card.animate === 'function') {
        cancelAnims();
        activeCardAnim = card.animate(
          [
            { transform: `translate3d(0, ${currentDy.toFixed(1)}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration, easing, fill: 'forwards' }
        );
        activeOverlayAnim = overlay.animate(
          [{ opacity: currentOpacity }, { opacity: 1 }],
          { duration: Math.round(duration * 0.82), easing: 'ease-out', fill: 'forwards' }
        );
        activeCardAnim.onfinish = finalizeSnap;
        settleTimer = window.setTimeout(finalizeSnap, duration + 90);
      } else {
        finalizeSnap();
      }
    }
  };

  card.addEventListener(
    'touchstart',
    (e) => {
      if (isPinching || !e.touches || e.touches.length !== 1) return;
      beginTrack(e.touches[0].clientX, e.touches[0].clientY, e.target as HTMLElement | null, true);
    },
    { passive: true }
  );

  card.addEventListener(
    'touchmove',
    (e) => {
      if (isPinching || !e.touches || e.touches.length !== 1) {
        if (tracking || dragging) endTrack();
        return;
      }
      moveTrack(e.touches[0].clientX, e.touches[0].clientY, e.cancelable, () => e.preventDefault());
    },
    { passive: false }
  );

  card.addEventListener('touchend', endTrack, { passive: true });
  card.addEventListener('touchcancel', endTrack, { passive: true });

  // Also support pointer/mouse drag down from grabber or topbar
  let mouseTracking = false;
  card.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (beginTrack(e.clientX, e.clientY, e.target as HTMLElement | null, false)) {
      mouseTracking = true;
    }
  });
  window.addEventListener('mousemove', (e) => {
    if (!mouseTracking) return;
    moveTrack(e.clientX, e.clientY, true, () => e.preventDefault());
  });
  window.addEventListener('mouseup', () => {
    if (!mouseTracking) return;
    mouseTracking = false;
    endTrack();
  });
}

function captureCurrentScrollRatios(pagesEl: HTMLElement): { ratioX: number; ratioY: number } {
  const maxY = Math.max(1, pagesEl.scrollHeight - pagesEl.clientHeight);
  const maxX = Math.max(1, pagesEl.scrollWidth - pagesEl.clientWidth);
  return {
    ratioX: pagesEl.scrollWidth > pagesEl.clientWidth ? pagesEl.scrollLeft / maxX : 0.5,
    ratioY: pagesEl.scrollHeight > pagesEl.clientHeight ? pagesEl.scrollTop / maxY : 0,
  };
}

function attachPdfViewerScrollAndPinch(): void {
  const pagesEl = document.getElementById('pdfViewerPages');
  const innerEl = document.getElementById('pdfViewerPagesInner');
  if (!pagesEl || !innerEl || pagesEl.dataset.pdfGesturesBound === '1') return;
  pagesEl.dataset.pdfGesturesBound = '1';

  // Floating page progress pill (e.g. "3 / 19") while scrolling
  pagesEl.addEventListener(
    'scroll',
    () => {
      if (!modalOpen || totalRenderedPages <= 0 || isPinching) return;
      if (pageHudScrollRaf) return;
      pageHudScrollRaf = requestAnimationFrame(() => {
        pageHudScrollRaf = 0;
        detectAndShowCurrentPage(1150);
      });
    },
    { passive: true }
  );

  // Two-finger pinch-to-zoom with live GPU transform + crisp re-render on release
  let pinchStartDist = 0;
  let pinchStartScale = BASE_SCALE;
  let pinchTargetScale = BASE_SCALE;
  let pinchScrollRatios = { ratioX: 0.5, ratioY: 0 };
  let pinchRaf = 0;

  const getTouchDistance = (t0: Touch, t1: Touch): number => {
    const dx = t1.clientX - t0.clientX;
    const dy = t1.clientY - t0.clientY;
    return Math.hypot(dx, dy);
  };

  const applyPinchPreview = () => {
    pinchRaf = 0;
    if (!isPinching) return;
    const liveFactor = pinchTargetScale / Math.max(0.1, currentScale);
    innerEl.style.transform = `scale(${liveFactor.toFixed(3)})`;
    const zoomEl = document.getElementById('pdfViewerZoomVal');
    if (zoomEl) {
      zoomEl.textContent = `${Math.round((pinchTargetScale / BASE_SCALE) * 100)}%`;
    }
  };

  const commitPinch = () => {
    if (!isPinching) return;
    isPinching = false;
    if (pinchRaf) {
      cancelAnimationFrame(pinchRaf);
      pinchRaf = 0;
    }
    innerEl.style.removeProperty('transform');
    innerEl.style.removeProperty('transform-origin');
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number(pinchTargetScale.toFixed(2))));
    if (currentDoc && Math.abs(nextScale - currentScale) >= 0.04) {
      currentScale = nextScale;
      getBridge()?.triggerHaptic('light');
      renderGeneration += 1;
      void renderAllPages(currentDoc, renderGeneration, pinchScrollRatios);
    } else {
      const zoomEl = document.getElementById('pdfViewerZoomVal');
      if (zoomEl) {
        zoomEl.textContent = `${Math.round((currentScale / BASE_SCALE) * 100)}%`;
      }
    }
  };

  // Double-tap zoom toggle (100% <-> 160%)
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  pagesEl.addEventListener(
    'touchstart',
    (e) => {
      if (!modalOpen || !currentDoc) return;
      if (e.touches.length === 2) {
        isPinching = true;
        pinchStartDist = Math.max(12, getTouchDistance(e.touches[0], e.touches[1]));
        pinchStartScale = currentScale;
        pinchTargetScale = currentScale;
        pinchScrollRatios = captureCurrentScrollRatios(pagesEl);
        const rect = pagesEl.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5 - rect.left + pagesEl.scrollLeft;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5 - rect.top + pagesEl.scrollTop;
        innerEl.style.transformOrigin = `${Math.max(0, midX).toFixed(0)}px ${Math.max(0, midY).toFixed(0)}px`;
        return;
      }
      if (e.touches.length === 1 && !isPinching) {
        const now = Date.now();
        const tx = e.touches[0].clientX;
        const ty = e.touches[0].clientY;
        if (now - lastTapTime < 280 && Math.hypot(tx - lastTapX, ty - lastTapY) < 30) {
          lastTapTime = 0;
          const ratios = captureCurrentScrollRatios(pagesEl);
          const isZoomedIn = currentScale / BASE_SCALE > 1.15;
          currentScale = isZoomedIn ? BASE_SCALE : Number((BASE_SCALE * 1.6).toFixed(2));
          getBridge()?.triggerHaptic('light');
          renderGeneration += 1;
          void renderAllPages(currentDoc, renderGeneration, ratios);
        } else {
          lastTapTime = now;
          lastTapX = tx;
          lastTapY = ty;
        }
      }
    },
    { passive: true }
  );

  pagesEl.addEventListener(
    'touchmove',
    (e) => {
      if (!isPinching) return;
      if (e.touches.length < 2) {
        commitPinch();
        return;
      }
      if (e.cancelable) e.preventDefault();
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      const ratio = dist / Math.max(12, pinchStartDist);
      pinchTargetScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, pinchStartScale * ratio));
      if (!pinchRaf) {
        pinchRaf = requestAnimationFrame(applyPinchPreview);
      }
    },
    { passive: false }
  );

  pagesEl.addEventListener(
    'touchend',
    (e) => {
      if (isPinching && e.touches.length < 2) {
        commitPinch();
      }
    },
    { passive: true }
  );

  pagesEl.addEventListener(
    'touchcancel',
    () => {
      if (isPinching) commitPinch();
    },
    { passive: true }
  );
}

export function initPdfViewer(): void {
  if (initialized) return;
  initialized = true;
  const overlay = ensureViewerModal();
  attachPdfViewerSwipeToDismiss(overlay);
  attachPdfViewerScrollAndPinch();

  document.getElementById('btnClosePdfViewer')?.addEventListener('click', closePdfViewer);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closePdfViewer();
  });

  document.getElementById('btnPdfZoomIn')?.addEventListener('click', () => {
    if (!currentDoc || currentScale >= MAX_SCALE) return;
    const pagesEl = document.getElementById('pdfViewerPages');
    const ratios = pagesEl ? captureCurrentScrollRatios(pagesEl) : undefined;
    currentScale = Math.min(MAX_SCALE, Number((currentScale + 0.22).toFixed(2)));
    renderGeneration += 1;
    void renderAllPages(currentDoc, renderGeneration, ratios);
  });

  document.getElementById('btnPdfZoomOut')?.addEventListener('click', () => {
    if (!currentDoc || currentScale <= MIN_SCALE) return;
    const pagesEl = document.getElementById('pdfViewerPages');
    const ratios = pagesEl ? captureCurrentScrollRatios(pagesEl) : undefined;
    currentScale = Math.max(MIN_SCALE, Number((currentScale - 0.22).toFixed(2)));
    renderGeneration += 1;
    void renderAllPages(currentDoc, renderGeneration, ratios);
  });

  document.getElementById('btnPdfViewerShare')?.addEventListener('click', () => {
    const isEn = getBridge()?.getState().lang === 'en';
    const cleanName = currentOpts?.fileName || 'ders-notu.pdf';
    const title = currentOpts?.title || cleanName;
    const blob = currentCanaryTaggedBlob || currentLoadedBlob || currentOpts?.blob || null;

    if (blob && typeof navigator.share === 'function') {
      try {
        const pdfFile = new File([blob], cleanName, { type: 'application/pdf', lastModified: Date.now() });
        const canShareFiles = typeof navigator.canShare === 'function' ? navigator.canShare({ files: [pdfFile] }) : true;
        if (canShareFiles) {
          void navigator.share({ files: [pdfFile], title }).catch((err) => {
            if (err && (err as { name?: string }).name === 'AbortError') return;
            if (currentOpts?.url) {
              void navigator.share({ title, url: currentOpts.url }).catch(() => {
                if (navigator.clipboard?.writeText) {
                  void navigator.clipboard.writeText(currentOpts!.url!).then(() => {
                    getBridge()?.showToast(isEn ? 'PDF link copied' : 'PDF bağlantısı kopyalandı');
                  });
                }
              });
            }
          });
          return;
        }
      } catch {
        // fallback below
      }
    }

    if (currentOpts?.onShare) {
      currentOpts.onShare();
      return;
    }

    if (currentOpts?.url) {
      if (typeof navigator.share === 'function') {
        void navigator.share({ title, url: currentOpts.url }).catch((err) => {
          if (err && (err as { name?: string }).name === 'AbortError') return;
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(currentOpts!.url!).then(() => {
              getBridge()?.showToast(isEn ? 'PDF link copied' : 'PDF bağlantısı kopyalandı');
            });
          }
        });
        return;
      }
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(currentOpts.url).then(() => {
          getBridge()?.showToast(isEn ? 'PDF link copied' : 'PDF bağlantısı kopyalandı');
        });
        return;
      }
    }
    getBridge()?.showToast(isEn ? 'Share is not supported in this browser' : 'Bu tarayıcıda paylaşım desteklenmiyor');
  });

  document.getElementById('btnPdfViewerDownload')?.addEventListener('click', () => {
    if (currentOpts?.onDownload) {
      currentOpts.onDownload();
    } else if (currentCanaryTaggedBlob || currentLoadedBlob || currentOpts?.blob) {
      const b = currentCanaryTaggedBlob || currentLoadedBlob || currentOpts!.blob!;
      const a = document.createElement('a');
      const u = URL.createObjectURL(b);
      a.href = u;
      a.download = currentOpts?.fileName || 'ders-notu.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(u), 2000);
    } else if (currentOpts?.url) {
      openUrlSafely(currentOpts.url, currentOpts.fileName);
    }
  });

  // Page Jump Popover bindings (HUD pill, meta subtitle, per-page badge, quick chips, form submit)
  document.getElementById('pdfViewerPageHud')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleJumpPopover();
  });

  document.getElementById('pdfViewerMeta')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleJumpPopover();
  });

  document.getElementById('pdfViewerJumpForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('pdfViewerJumpInput') as HTMLInputElement | null;
    if (!inp || totalRenderedPages <= 0) return;
    const target = parseInt(inp.value.trim(), 10);
    if (Number.isFinite(target) && target >= 1 && target <= totalRenderedPages) {
      closeJumpPopover();
      scrollToPdfPage(target, true);
    } else {
      const isEn = getBridge()?.getState().lang === 'en';
      getBridge()?.showToast(
        isEn
          ? `Enter a page between 1 and ${totalRenderedPages}`
          : `1 ile ${totalRenderedPages} arasında bir sayfa girin`
      );
    }
  });

  document.getElementById('pdfViewerJumpQuickChips')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-jump-chip]');
    if (!btn) return;
    const p = parseInt(btn.dataset.jumpChip || '', 10);
    if (Number.isFinite(p) && p >= 1) {
      closeJumpPopover();
      scrollToPdfPage(p, true);
    }
  });

  // Delegated click inside PDF pages for per-page number badge
  document.getElementById('pdfViewerPagesInner')?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const pageJumpBtn = target.closest<HTMLElement>('[data-open-page-jump]');
    if (pageJumpBtn) {
      e.stopPropagation();
      const p = parseInt(pageJumpBtn.dataset.openPageJump || '', 10);
      if (Number.isFinite(p) && p >= 1) {
        currentVisiblePage = p;
      }
      toggleJumpPopover(true);
      return;
    }
    if (jumpPopoverOpen) {
      closeJumpPopover();
    }
  });

  window.addEventListener('resize', () => {
    if (!modalOpen || !currentDoc) return;
    const pagesEl = document.getElementById('pdfViewerPages');
    if (!pagesEl) return;
    const nextW = pagesEl.clientWidth;
    if (Math.abs(nextW - lastMeasuredWidth) < 28) return;
    if (resizeTimer) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!modalOpen || !currentDoc) return;
      renderGeneration += 1;
      void renderAllPages(currentDoc, renderGeneration);
    }, 180);
  });

  window.addEventListener('inonu-ui-sync', updateLabels);

  window.__INONU_PDF_VIEWER__ = {
    open: openPdfPreview,
    close: closePdfViewer,
  };
}
