import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getBridge } from './bridge.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerOpenOptions {
  blob?: Blob;
  url?: string;
  title?: string;
  fileName?: string;
  onDownload?: () => void;
  onShare?: () => void;
}

const BASE_SCALE = 1.15;

let initialized = false;
let modalOpen = false;
let currentDoc: pdfjsLib.PDFDocumentProxy | null = null;
let currentLoadedBlob: Blob | null = null;
let currentScale = BASE_SCALE;
let currentOpts: PdfViewerOpenOptions | null = null;
let renderGeneration = 0;
let resizeTimer = 0;
let lastMeasuredWidth = 0;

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
          <p id="pdfViewerMeta" class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate tabular-nums">Yükleniyor...</p>
        </div>
        <div class="pdf-viewer-controls">
          <button id="btnPdfZoomOut" type="button" class="ios-press min-w-[32px] min-h-[32px] sm:min-w-[34px] sm:min-h-[34px] rounded-full ios-pill-control text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center" aria-label="Küçült">−</button>
          <span id="pdfViewerZoomVal" class="text-[11px] font-bold text-slate-600 dark:text-slate-300 tabular-nums min-w-[38px] text-center">100%</span>
          <button id="btnPdfZoomIn" type="button" class="ios-press min-w-[32px] min-h-[32px] sm:min-w-[34px] sm:min-h-[34px] rounded-full ios-pill-control text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center" aria-label="Büyüt">+</button>
          <button id="btnPdfViewerShare" type="button" class="ios-press min-w-[32px] min-h-[32px] sm:min-w-[34px] sm:min-h-[34px] rounded-full ios-pill-control text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0" aria-label="Paylaş" title="Paylaş">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 12v7a2 2 0 002 2h12a2 2 0 002-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>
          </button>
          <button id="btnPdfViewerDownload" type="button" class="ios-press min-h-[32px] sm:min-h-[34px] px-2.5 sm:px-3 rounded-full vibrant-cta-btn text-[11px] font-bold flex items-center gap-1.5">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            <span id="lblPdfViewerDownload">İndir</span>
          </button>
          <button id="btnClosePdfViewer" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0" aria-label="Kapat">✕</button>
        </div>
      </div>
      <div id="pdfViewerPages" class="pdf-viewer-pages"></div>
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

function closePdfViewer(): void {
  if (!modalOpen) return;
  modalOpen = false;
  renderGeneration += 1;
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
        if (pagesEl) {
          pagesEl.innerHTML = '';
          pagesEl.classList.remove('is-zoomed');
        }
        if (currentDoc) {
          void disposePdfDoc(currentDoc);
          currentDoc = null;
        }
        currentLoadedBlob = null;
        getBridge()?.syncModalScrollLock();
      }
    }, 260);
  }
  window.__INONU_BACK_NAV__?.sync('close');
  getBridge()?.syncModalScrollLock();
}

async function renderAllPages(doc: pdfjsLib.PDFDocumentProxy, gen: number): Promise<void> {
  const pagesEl = document.getElementById('pdfViewerPages');
  const metaEl = document.getElementById('pdfViewerMeta');
  const zoomEl = document.getElementById('pdfViewerZoomVal');
  if (!pagesEl) return;

  if (pagesEl.clientWidth < 60) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (!modalOpen || gen !== renderGeneration) return;
  }

  const isEn = getBridge()?.getState().lang === 'en';
  const total = doc.numPages;
  const zoomFactor = currentScale / BASE_SCALE;
  const isZoomed = zoomFactor > 1.02;

  if (metaEl) {
    metaEl.textContent = isEn ? `${total} page${total > 1 ? 's' : ''}` : `${total} sayfa`;
  }
  if (zoomEl) {
    zoomEl.textContent = `${Math.round(zoomFactor * 100)}%`;
  }

  pagesEl.classList.toggle('is-zoomed', isZoomed);
  pagesEl.innerHTML = '';

  const styles = window.getComputedStyle(pagesEl);
  const padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
  const availableWidth = Math.max(200, Math.floor((pagesEl.clientWidth || window.innerWidth) - padX));
  lastMeasuredWidth = availableWidth;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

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
    wrap.style.width = `${cssWidth}px`;
    wrap.style.height = `${cssHeight}px`;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(renderViewport.width));
    canvas.height = Math.max(1, Math.floor(renderViewport.height));
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.className = 'pdf-viewer-canvas';

    const pageTag = document.createElement('span');
    pageTag.className = 'pdf-viewer-page-num tabular-nums';
    pageTag.textContent = `${p} / ${total}`;

    wrap.appendChild(canvas);
    wrap.appendChild(pageTag);
    pagesEl.appendChild(wrap);

    const ctx = canvas.getContext('2d');
    if (ctx) {
      await page.render({ canvasContext: ctx, viewport: renderViewport, canvas }).promise;
    }
  }
}

export async function openPdfPreview(opts: PdfViewerOpenOptions): Promise<void> {
  initPdfViewer();
  const overlay = ensureViewerModal();
  const titleEl = document.getElementById('pdfViewerTitle');
  const metaEl = document.getElementById('pdfViewerMeta');
  const pagesEl = document.getElementById('pdfViewerPages');
  const isEn = getBridge()?.getState().lang === 'en';

  currentOpts = opts;
  currentLoadedBlob = opts.blob
    ? (opts.blob.type === 'application/pdf' ? opts.blob : new Blob([opts.blob], { type: 'application/pdf' }))
    : null;
  currentScale = BASE_SCALE;
  renderGeneration += 1;
  const gen = renderGeneration;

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
    pagesEl.innerHTML = `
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
        const resp = await fetch(opts.url, { mode: 'cors' });
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          if (!modalOpen || gen !== renderGeneration) return;
          currentLoadedBlob = new Blob([buf], { type: 'application/pdf' });
          source = { data: new Uint8Array(buf) };
        } else {
          source = { url: opts.url };
        }
      } catch {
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
    if (pagesEl) {
      pagesEl.innerHTML = `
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
      pagesEl.querySelector('#btnPdfFallbackDownload')?.addEventListener('click', () => {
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
  let startTime = 0;
  let currentDy = 0;
  let dragRaf = 0;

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

  const flushDrag = () => {
    dragRaf = 0;
    if (!dragging) return;
    card.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
    const progress = Math.max(0, Math.min(1, currentDy / 420));
    overlay.style.opacity = `${Math.max(0.18, 1 - progress * 0.82).toFixed(3)}`;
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
    tracking = true;
    dragging = false;
    startX = clientX;
    startY = clientY;
    startTime = Date.now();
    currentDy = 0;
    return true;
  };

  const moveTrack = (clientX: number, clientY: number, cancelable: boolean, preventDefault: () => void) => {
    if (!tracking || dismissing) return;
    const dx = Math.abs(clientX - startX);
    const dy = clientY - startY;
    if (!dragging) {
      if (Math.abs(dy) < 6 && dx < 6) return;
      if (dx > Math.abs(dy) * 0.9 || dy < -4) {
        tracking = false;
        return;
      }
      dragging = true;
      overlay.style.transition = 'none';
      card.classList.remove('is-sheet-snapping', 'is-sheet-dismissing');
      card.classList.add('is-sheet-dragging');
    }
    if (dy <= 0) {
      currentDy = dy * 0.14;
    } else {
      currentDy = dy;
      if (cancelable) preventDefault();
    }
    if (!dragRaf) {
      dragRaf = requestAnimationFrame(flushDrag);
    }
  };

  const endTrack = () => {
    tracking = false;
    if (!dragging) return;
    dragging = false;
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
      card.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
    }
    card.classList.remove('is-sheet-dragging');
    const elapsed = Math.max(1, Date.now() - startTime);
    const velocity = currentDy / elapsed;
    if (currentDy > 82 || (currentDy > 34 && velocity > 0.4)) {
      dismissing = true;
      getBridge()?.triggerHaptic('light');
      card.classList.add('is-sheet-dismissing');
      overlay.style.transition = 'opacity 0.22s ease';
      requestAnimationFrame(() => {
        card.style.transform = 'translate3d(0, 105%, 0)';
        overlay.style.opacity = '0';
      });
      window.setTimeout(() => {
        dismissing = false;
        closePdfViewer();
      }, 210);
    } else {
      card.classList.add('is-sheet-snapping');
      overlay.style.transition = 'opacity 0.26s ease';
      card.style.transform = 'translate3d(0, 0, 0)';
      overlay.style.opacity = '1';
      window.setTimeout(() => {
        if (!dragging && !dismissing) {
          resetViewerDragStyles();
        }
      }, 280);
    }
  };

  card.addEventListener(
    'touchstart',
    (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      beginTrack(e.touches[0].clientX, e.touches[0].clientY, e.target as HTMLElement | null, true);
    },
    { passive: true }
  );

  card.addEventListener(
    'touchmove',
    (e) => {
      if (!e.touches || e.touches.length !== 1) {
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

export function initPdfViewer(): void {
  if (initialized) return;
  initialized = true;
  const overlay = ensureViewerModal();
  attachPdfViewerSwipeToDismiss(overlay);

  document.getElementById('btnClosePdfViewer')?.addEventListener('click', closePdfViewer);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closePdfViewer();
  });

  document.getElementById('btnPdfZoomIn')?.addEventListener('click', () => {
    if (!currentDoc || currentScale >= 2.3) return;
    currentScale = Math.min(2.3, currentScale + 0.2);
    renderGeneration += 1;
    void renderAllPages(currentDoc, renderGeneration);
  });

  document.getElementById('btnPdfZoomOut')?.addEventListener('click', () => {
    if (!currentDoc || currentScale <= 0.75) return;
    currentScale = Math.max(0.75, currentScale - 0.2);
    renderGeneration += 1;
    void renderAllPages(currentDoc, renderGeneration);
  });

  document.getElementById('btnPdfViewerShare')?.addEventListener('click', () => {
    const isEn = getBridge()?.getState().lang === 'en';
    const cleanName = currentOpts?.fileName || 'ders-notu.pdf';
    const title = currentOpts?.title || cleanName;
    const blob = currentLoadedBlob || currentOpts?.blob || null;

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
    } else if (currentLoadedBlob || currentOpts?.blob) {
      const b = currentLoadedBlob || currentOpts!.blob!;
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
