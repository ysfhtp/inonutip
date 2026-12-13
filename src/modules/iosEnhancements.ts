import { getBridge, type BridgeFoodDish, type BridgeScheduleSlot } from './bridge.ts';

let initialized = false;
let ctxOpen = false;
let activeCtxSlot: BridgeScheduleSlot | null = null;
let activeCtxFood: BridgeFoodDish | null = null;
let activeOriginEl: HTMLElement | null = null;
let activeOriginRect: DOMRect | null = null;
let ctxCloseTimer = 0;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/* ==================== #1: iOS SHEET STACK (BACKGROUND DEPTH RECESSION) ==================== */
const SHEET_STACK_IDS = [
  'settingsMenuModal',
  'instructorModal',
  'noteModal',
  'lessonPdfsModal',
  'paletteModal',
  'installModal',
  'adminModal',
  'groupModal',
  'dailyDateModal',
  'foodDateModal',
  'studentFeedbackModal',
  'pdfArchiveModal',
  'pdfViewerModal',
  'studyRoomsModal',
  'notificationInboxModal',
  'personalReminderPickerModal',
];

let sheetStackDepth = 0;
let sheetClosingTimer = 0;

function isSheetOverlayVisible(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  if (el.classList.contains('hidden')) return false;
  if (el.classList.contains('modal-backdrop-out')) return false;
  // Modular sheets use .is-open for visibility; standard modals remove .hidden
  if (
    id === 'studentFeedbackModal' ||
    id === 'pdfArchiveModal' ||
    id === 'pdfViewerModal' ||
    id === 'studyRoomsModal'
  ) {
    return el.classList.contains('is-open');
  }
  return true;
}

function setSheetDragInterpolation(_progress: number | null): void {
  // Background viewport remains rock-solid during sheet drags; depth is handled cleanly by modal backdrop scrim.
}

export function syncSheetStackDepth(): void {
  let openCount = 0;
  for (const id of SHEET_STACK_IDS) {
    if (isSheetOverlayVisible(id)) openCount += 1;
  }
  sheetStackDepth = openCount;
  if (sheetClosingTimer) {
    window.clearTimeout(sheetClosingTimer);
    sheetClosingTimer = 0;
  }
  const root = document.documentElement;
  root.classList.remove('ios-sheet-stack-active', 'ios-sheet-stack-closing', 'ios-sheet-stack-dragging');
  const mainEl = document.getElementById('appMain');
  if (mainEl) mainEl.style.removeProperty('--sheet-origin-y');
}

function initSheetStackObserver(): void {
  if (prefersReducedMotion()) return;
  let raf = 0;
  const scheduleSync = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      syncSheetStackDepth();
    });
  };

  const watchModal = (el: Element | null) => {
    if (!el || (el as HTMLElement).dataset.sheetObs === '1') return;
    (el as HTMLElement).dataset.sheetObs = '1';
    const mo = new MutationObserver(scheduleSync);
    mo.observe(el, { attributes: true, attributeFilter: ['class'] });
  };

  SHEET_STACK_IDS.forEach((id) => watchModal(document.getElementById(id)));

  // Watch for dynamically mounted module modals (Study Rooms, PDF Archive, Feedback)
  const bodyMo = new MutationObserver((mutations) => {
    let found = false;
    for (const m of mutations) {
      m.addedNodes.forEach((node) => {
        if (node instanceof HTMLElement && SHEET_STACK_IDS.includes(node.id)) {
          watchModal(node);
          found = true;
        }
      });
    }
    if (found) {
      bindUniversalSheetSpecs?.();
      scheduleSync();
    }
  });
  bodyMo.observe(document.body, { childList: true });
}

/* ==================== #2: UNIVERSAL iOS BOTTOM SHEET + SWIPE-TO-DISMISS ==================== */
interface SheetSpec {
  modalId: string;
  cardId: string;
  close: () => void;
}

function attachSwipeToDismissSheet(spec: SheetSpec): void {
  const modal = document.getElementById(spec.modalId);
  const card = document.getElementById(spec.cardId);
  if (!modal || !card || card.dataset.iosSheetBound === '1') return;
  card.dataset.iosSheetBound = '1';

  modal.classList.add('ios-sheet-modal');
  card.classList.add('ios-sheet-card');

  // Inject translucent iOS grab handle pill at top of card (mobile only via CSS) unless card already renders its own grabber
  let handle = card.querySelector<HTMLDivElement>(':scope > .ios-sheet-grab, :scope > .sheet-grabber-wrap');
  if (!handle) {
    handle = document.createElement('div');
    handle.className = 'ios-sheet-grab';
    handle.setAttribute('aria-hidden', 'true');
    handle.innerHTML = '<span></span>';
    card.insertBefore(handle, card.firstChild);
  }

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
  let currentBackdropOpacity = 1;
  let cachedCardHeight = 420;
  let activeCardAnim: Animation | null = null;
  let activeModalAnim: Animation | null = null;
  let settleTimer = 0;

  const cancelSheetAnims = () => {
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
    if (activeModalAnim) {
      try {
        activeModalAnim.onfinish = null;
        activeModalAnim.cancel();
      } catch {
        // ignore
      }
      activeModalAnim = null;
    }
  };

  const isScrollableAtTop = (targetEl: HTMLElement | null): boolean => {
    if (card.scrollTop > 2) return false;
    let node: HTMLElement | null = targetEl;
    while (node && node !== card) {
      if (node.scrollTop > 2) return false;
      node = node.parentElement;
    }
    return true;
  };

  const clearBackdropOverride = () => {
    modal.classList.remove('is-sheet-modal-active');
    modal.style.removeProperty('opacity');
    modal.style.removeProperty('transition');
    modal.style.removeProperty('pointer-events');
  };

  const resetCardStyle = () => {
    cancelSheetAnims();
    card.style.removeProperty('animation');
    card.style.removeProperty('transition');
    card.style.removeProperty('transform');
    card.style.removeProperty('opacity');
    clearBackdropOverride();
    card.classList.remove('is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
    currentDy = 0;
    currentBackdropOpacity = 1;
  };

  card.addEventListener(
    'touchstart',
    (e) => {
      if (dismissing || window.innerWidth >= 640) return;
      if (!e.touches || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      const onGrabber = Boolean(target?.closest('.ios-sheet-grab, .sheet-grabber-wrap'));
      const onAdminHeader = Boolean(target?.closest('#adminModalHeader') && !target?.closest('button, a, input'));
      const onHandle = onGrabber || onAdminHeader;
      if (!onHandle) {
        if (target?.closest('button, a, input, textarea, select, [contenteditable], .snap-x')) return;
        if (!isScrollableAtTop(target)) return;
      }

      // If catching the sheet mid-snap-back, freeze seamlessly at current visual position
      if (activeCardAnim) {
        try {
          const mat = new DOMMatrixReadOnly(getComputedStyle(card).transform);
          currentDy = Number.isFinite(mat.m42) ? Math.max(0, mat.m42) : 0;
        } catch {
          currentDy = 0;
        }
        cancelSheetAnims();
        card.classList.remove('is-sheet-snapping');
        card.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
      } else {
        currentDy = 0;
      }

      tracking = true;
      dragging = false;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dragOriginY = startY - currentDy;
      lastY = startY;
      lastTime = performance.now();
      velocityY = 0;
      cachedCardHeight = Math.max(280, card.offsetHeight || 420);
    },
    { passive: true }
  );

  card.addEventListener(
    'touchmove',
    (e) => {
      if (!tracking || dismissing || !e.touches || e.touches.length !== 1) return;
      const touchX = e.touches[0].clientX;
      const touchY = e.touches[0].clientY;
      const dx = Math.abs(touchX - startX);
      const dyFromStart = touchY - startY;

      if (!dragging) {
        if (Math.abs(dyFromStart) < 5 && dx < 5) return;
        if (dx > Math.abs(dyFromStart) * 0.85 || dyFromStart < -5) {
          tracking = false;
          return;
        }
        dragging = true;
        // Zero-jump latch: anchor drag origin right where drag activates
        dragOriginY = touchY - currentDy;
        lastY = touchY;
        lastTime = performance.now();
        velocityY = 0;
        card.classList.remove('is-sheet-snapping', 'is-sheet-dismissing', 'modal-card-in', 'modal-card-out');
        card.classList.add('is-sheet-dragging');
        modal.classList.add('is-sheet-modal-active');
        modal.style.transition = 'none';
      }

      const now = performance.now();
      const dt = now - lastTime;
      if (dt > 0) {
        const instV = (touchY - lastY) / dt;
        velocityY = velocityY * 0.45 + instV * 0.55;
        lastY = touchY;
        lastTime = now;
      }

      const rawDy = touchY - dragOriginY;
      if (rawDy <= 0) {
        // Gentle rubber-band upward resistance
        currentDy = -Math.pow(Math.abs(rawDy), 0.72) * 0.5;
        currentBackdropOpacity = 1;
      } else {
        currentDy = rawDy;
        const progress = Math.min(1, currentDy / Math.max(260, cachedCardHeight * 0.9));
        currentBackdropOpacity = Math.max(0.38, 1 - progress * 0.58);
        if (e.cancelable) e.preventDefault();
      }

      // Direct 1:1 compositor transform write inside vsync-aligned touchmove (zero extra rAF frame lag)
      card.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
      modal.style.opacity = currentBackdropOpacity.toFixed(3);
    },
    { passive: false }
  );

  const finishDrag = () => {
    tracking = false;
    if (!dragging) return;
    dragging = false;
    card.classList.remove('is-sheet-dragging');

    // Decay exit velocity if user paused finger before lifting
    const idleMs = performance.now() - lastTime;
    const exitVelocity = idleMs > 90 ? 0 : Math.max(0, velocityY);
    const dismissDistThreshold = Math.min(110, cachedCardHeight * 0.24);
    const shouldDismiss = currentDy > dismissDistThreshold || (currentDy > 26 && exitVelocity > 0.34);

    if (shouldDismiss) {
      dismissing = true;
      (window.__INONU_FX__ as any)?.clearSharedOrigin?.(modal);
      getBridge()?.triggerHaptic('light');
      card.classList.remove('is-sheet-snapping', 'modal-card-in', 'modal-card-out');
      card.classList.add('is-sheet-dismissing');
      setSheetDragInterpolation(null);

      const targetY = Math.ceil(Math.max(cachedCardHeight, card.offsetHeight || 360) + 48);
      const remainingPx = Math.max(60, targetY - currentDy);
      const effectiveSpeed = Math.max(1.45, Math.min(3.5, exitVelocity * 1.15));
      const duration = Math.round(Math.max(175, Math.min(310, remainingPx / effectiveSpeed)));
      const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

      let finalized = false;
      const finalizeDismiss = () => {
        if (finalized) return;
        finalized = true;
        modal.classList.remove('is-open', 'modal-backdrop-in', 'modal-backdrop-out');
        modal.classList.add('hidden');
        card.classList.remove('modal-card-in', 'modal-card-out');
        resetCardStyle();
        dismissing = false;
        spec.close();
        getBridge()?.syncModalScrollLock();
        syncSheetStackDepth();
        window.__INONU_BACK_NAV__?.sync('close');
      };

      if (typeof card.animate === 'function' && !prefersReducedMotion()) {
        cancelSheetAnims();
        activeCardAnim = card.animate(
          [
            { transform: `translate3d(0, ${currentDy.toFixed(1)}px, 0)` },
            { transform: `translate3d(0, ${targetY}px, 0)` },
          ],
          { duration, easing, fill: 'forwards' }
        );
        activeModalAnim = modal.animate(
          [{ opacity: currentBackdropOpacity }, { opacity: 0 }],
          { duration: Math.round(duration * 0.94), easing, fill: 'forwards' }
        );
        activeCardAnim.onfinish = finalizeDismiss;
        settleTimer = window.setTimeout(finalizeDismiss, duration + 120);
      } else {
        finalizeDismiss();
      }
    } else {
      setSheetDragInterpolation(null);
      syncSheetStackDepth();
      card.classList.remove('is-sheet-dismissing');
      card.classList.add('is-sheet-snapping');

      const duration = Math.round(Math.max(220, Math.min(340, 220 + Math.abs(currentDy) * 0.45)));
      const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

      let snapped = false;
      const finalizeSnap = () => {
        if (snapped || dragging || dismissing) return;
        snapped = true;
        resetCardStyle();
      };

      if (typeof card.animate === 'function' && !prefersReducedMotion()) {
        cancelSheetAnims();
        activeCardAnim = card.animate(
          [
            { transform: `translate3d(0, ${currentDy.toFixed(1)}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration, easing, fill: 'forwards' }
        );
        activeModalAnim = modal.animate(
          [{ opacity: currentBackdropOpacity }, { opacity: 1 }],
          { duration: Math.round(duration * 0.82), easing: 'ease-out', fill: 'forwards' }
        );
        activeCardAnim.onfinish = finalizeSnap;
        settleTimer = window.setTimeout(finalizeSnap, duration + 90);
      } else {
        finalizeSnap();
      }
    }
  };

  card.addEventListener('touchend', finishDrag, { passive: true });
  card.addEventListener('touchcancel', finishDrag, { passive: true });
}

let bindUniversalSheetSpecs: (() => void) | null = null;

function initUniversalIosSheets(): void {
  const bridge = getBridge();
  if (!bridge) return;

  const specs: SheetSpec[] = [
    { modalId: 'settingsMenuModal', cardId: 'settingsMenuCard', close: () => bridge.closeModalById('settingsMenuModal') },
    { modalId: 'noteModal', cardId: 'noteModalCard', close: () => bridge.closeModalById('noteModal') },
    { modalId: 'lessonPdfsModal', cardId: 'lessonPdfsModalCard', close: () => bridge.closeModalById('lessonPdfsModal') },
    { modalId: 'paletteModal', cardId: 'paletteModalCard', close: () => bridge.closeModalById('paletteModal') },
    { modalId: 'installModal', cardId: 'installModalCard', close: () => bridge.closeModalById('installModal') },
    { modalId: 'instructorModal', cardId: 'instructorModalCard', close: () => bridge.closeModalById('instructorModal') },
    { modalId: 'studentFeedbackModal', cardId: 'studentFeedbackCard', close: () => window.__INONU_FEEDBACK__?.close() },
    { modalId: 'pdfArchiveModal', cardId: 'pdfArchiveCard', close: () => window.__INONU_PDF_ARCHIVE__?.close() },
    { modalId: 'studyRoomsModal', cardId: 'studyRoomsCard', close: () => window.__INONU_STUDY_ROOMS__?.close() },
    { modalId: 'adminModal', cardId: 'adminModalCard', close: () => bridge.closeModalById('adminModal') },
  ];

  bindUniversalSheetSpecs = () => specs.forEach(attachSwipeToDismissSheet);
  bindUniversalSheetSpecs();
}

/* ==================== #3: UNIFIED iOS CONTEXT MENU (PEEK & POP + INTEGRATED ADMIN ACTIONS) ==================== */
interface CtxActionRow {
  action: string;
  label: string;
  badge?: string;
  icon: string;
  labelTone?: string;
  iconTone?: string;
  dividerBefore?: boolean;
}

async function shareOrCopyText(title: string, text: string, copiedMsg: string, failedMsg: string): Promise<void> {
  const bridge = getBridge();
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      bridge?.triggerHaptic('success');
      return;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    bridge?.triggerHaptic('success');
    bridge?.showToast(copiedMsg);
  } catch {
    bridge?.showToast(failedMsg);
  }
}

function formatSlotDatePill(dateStr: string, isEn: boolean): string {
  const trimmed = String(dateStr || '').trim();
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(trimmed);
  if (!m) return trimmed;
  const day = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10) - 1;
  const year = Number.parseInt(m[3], 10);
  const dt = new Date(year, month, day);
  if (Number.isNaN(dt.getTime())) return trimmed;
  try {
    const locale = isEn ? 'en-US' : 'tr-TR';
    const datePart = dt.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
    const dayPart = dt.toLocaleDateString(locale, { weekday: 'long' });
    return `${datePart} • ${dayPart}`;
  } catch {
    return trimmed;
  }
}

function initStudentSlotContextMenu(): {
  openSlot: (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => void;
  openFood: (dish: BridgeFoodDish, originEl?: HTMLElement | null) => void;
  close: () => void;
} {
  let activePane: 'main' | 'admin' | 'admin-pdfs' = 'main';
  let activeCtxType: 'slot' | 'food' | null = null;
  let adminBusy = false;
  let confirmDeleteMatId: string | null = null;
  let pdfPaneReturnTarget: 'main' | 'admin' = 'admin';
  let peekAnim: Animation | null = null;
  let peekFadeAnim: Animation | null = null;
  let foodBodyFadeAnim: Animation | null = null;
  let originFadeAnim: Animation | null = null;
  let peekBgAnim: Animation | null = null;
  let innerFadeAnim: Animation | null = null;
  let menuAnim: Animation | null = null;
  let datePillAnim: Animation | null = null;
  let backdropAnim: Animation | null = null;

  const overlay = document.createElement('div');
  overlay.id = 'studentSlotContextModal';
  overlay.className = 'ios-ctx-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="iosCtxBackdrop" class="ios-ctx-backdrop" aria-hidden="true"></div>
    <div id="iosCtxStack" class="ios-ctx-stack" role="dialog" aria-modal="true" aria-labelledby="iosCtxTitle">
      <div id="iosCtxDatePill" class="ios-ctx-date-pill hidden"></div>
      <div id="iosCtxPeekCard" class="ios-ctx-peek ios-glass"></div>
      <div id="iosCtxMenu" class="ios-ctx-menu ios-glass"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const backdropEl = document.getElementById('iosCtxBackdrop')!;
  const stackEl = document.getElementById('iosCtxStack')!;
  const datePillEl = document.getElementById('iosCtxDatePill')!;
  const peekCardEl = document.getElementById('iosCtxPeekCard')!;
  const menuEl = document.getElementById('iosCtxMenu')!;

  const cancelCtxAnimations = () => {
    if (peekAnim) {
      try {
        peekAnim.onfinish = null;
        peekAnim.cancel();
      } catch {}
      peekAnim = null;
    }
    if (peekFadeAnim) {
      try {
        peekFadeAnim.onfinish = null;
        peekFadeAnim.cancel();
      } catch {}
      peekFadeAnim = null;
    }
    if (foodBodyFadeAnim) {
      try {
        foodBodyFadeAnim.onfinish = null;
        foodBodyFadeAnim.cancel();
      } catch {}
      foodBodyFadeAnim = null;
    }
    if (originFadeAnim) {
      try {
        originFadeAnim.onfinish = null;
        originFadeAnim.cancel();
      } catch {}
      originFadeAnim = null;
    }
    if (peekBgAnim) {
      try {
        peekBgAnim.onfinish = null;
        peekBgAnim.cancel();
      } catch {}
      peekBgAnim = null;
    }
    if (innerFadeAnim) {
      try {
        innerFadeAnim.onfinish = null;
        innerFadeAnim.cancel();
      } catch {}
      innerFadeAnim = null;
    }
    if (menuAnim) {
      try {
        menuAnim.onfinish = null;
        menuAnim.cancel();
      } catch {}
      menuAnim = null;
    }
    if (datePillAnim) {
      try {
        datePillAnim.onfinish = null;
        datePillAnim.cancel();
      } catch {}
      datePillAnim = null;
    }
    if (backdropAnim) {
      try {
        backdropAnim.onfinish = null;
        backdropAnim.cancel();
      } catch {}
      backdropAnim = null;
    }
  };

  const releaseOriginCard = () => {
    if (activeOriginEl) {
      activeOriginEl.classList.remove('ios-ctx-source-lifted', 'ios-ctx-source-returning');
      activeOriginEl = null;
    }
    activeOriginRect = null;
  };

  const computeFlipDelta = (targetRect: DOMRect, baseRect: DOMRect) => {
    const dx = targetRect.left + targetRect.width / 2 - (baseRect.left + baseRect.width / 2);
    const dy = targetRect.top + targetRect.height / 2 - (baseRect.top + baseRect.height / 2);
    const sx = Math.max(0.16, Math.min(1.25, targetRect.width / Math.max(1, baseRect.width)));
    const sy = Math.max(0.16, Math.min(1.25, targetRect.height / Math.max(1, baseRect.height)));
    return { dx, dy, sx, sy };
  };

  const computeUniformTopFlipDelta = (targetRect: DOMRect, baseRect: DOMRect) => {
    const s = Math.max(0.18, Math.min(1.25, targetRect.width / Math.max(1, baseRect.width)));
    const dx = targetRect.left + targetRect.width / 2 - (baseRect.left + baseRect.width / 2);
    const dy = targetRect.top - baseRect.top - (baseRect.height * (1 - s)) / 2;
    return { dx, dy, sx: s, sy: s };
  };

  const finalizeClose = () => {
    if (ctxCloseTimer) {
      window.clearTimeout(ctxCloseTimer);
      ctxCloseTimer = 0;
    }
    if (ctxOpen) return;
    activeCtxType = null;
    releaseOriginCard();
    overlay.classList.remove('is-ctx-closing');
    overlay.classList.add('hidden');
    stackEl.classList.remove('is-food-ctx');
    cancelCtxAnimations();
    stackEl.style.removeProperty('width');
    peekCardEl.style.removeProperty('width');
    peekCardEl.style.removeProperty('max-width');
    backdropEl.style.removeProperty('opacity');
    datePillEl.style.removeProperty('transform');
    datePillEl.style.removeProperty('opacity');
    peekCardEl.style.removeProperty('animation');
    peekCardEl.style.removeProperty('transition');
    peekCardEl.style.removeProperty('transform');
    peekCardEl.style.removeProperty('opacity');
    menuEl.style.removeProperty('transform');
    menuEl.style.removeProperty('opacity');
    peekCardEl.classList.remove('slot-card-cancelled', 'slot-card-dimmed', 'slot-card-secondary', 'ring-2', 'ring-blue-500/50', 'ring-emerald-500/45');
    getBridge()?.syncModalScrollLock();
  };

  const close = (instant = false) => {
    if (!ctxOpen) return;
    ctxOpen = false;
    activePane = 'main';
    adminBusy = false;
    confirmDeleteMatId = null;
    activeCtxSlot = null;
    activeCtxFood = null;

    if (ctxCloseTimer) {
      window.clearTimeout(ctxCloseTimer);
      ctxCloseTimer = 0;
    }

    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');

    if (instant || prefersReducedMotion() || typeof peekCardEl.animate !== 'function') {
      finalizeClose();
      return;
    }

    // Capture mid-flight visual state before canceling running open animations
    const currentPeekRect = peekCardEl.getBoundingClientRect();
    const currentBackdropOpacity = Number.parseFloat(getComputedStyle(backdropEl).opacity || '1') || 1;
    const currentMenuOpacity = Number.parseFloat(getComputedStyle(menuEl).opacity || '1') || 1;
    const currentMenuTransform = getComputedStyle(menuEl).transform;
    const startMenuTransform =
      currentMenuTransform && currentMenuTransform !== 'none' ? currentMenuTransform : 'translate3d(0, 0, 0) scale(1)';

    const hasDatePill = !datePillEl.classList.contains('hidden');
    const currentDateOpacity = hasDatePill ? Number.parseFloat(getComputedStyle(datePillEl).opacity || '1') || 1 : 0;
    const currentDateTransform = hasDatePill ? getComputedStyle(datePillEl).transform : 'none';
    const startDateTransform =
      currentDateTransform && currentDateTransform !== 'none' ? currentDateTransform : 'translate3d(0, 0, 0) scale(1)';

    const closingFood = activeCtxType === 'food' || stackEl.classList.contains('is-food-ctx');
    cancelCtxAnimations();
    overlay.classList.add('is-ctx-closing');

    // Resting layout rect of peekCardEl (with transform reset)
    const restingRect = peekCardEl.getBoundingClientRect();
    const startFlip = closingFood
      ? computeUniformTopFlipDelta(currentPeekRect, restingRect)
      : computeFlipDelta(currentPeekRect, restingRect);
    const startTransform = `translate3d(${startFlip.dx.toFixed(2)}px, ${startFlip.dy.toFixed(2)}px, 0) scale(${startFlip.sx.toFixed(4)}, ${startFlip.sy.toFixed(4)})`;

    // Live destination rect of the origin card (still hidden underneath via .ios-ctx-source-lifted)
    let destRect: DOMRect | null = null;
    if (activeOriginEl && activeOriginEl.isConnected) {
      const liveRect = activeOriginEl.getBoundingClientRect();
      if (liveRect.width > 0 && liveRect.height > 0) {
        destRect = liveRect;
      }
    }
    if (!destRect) destRect = activeOriginRect;

    const hasValidDest = Boolean(
      destRect &&
        destRect.width > 0 &&
        destRect.height > 0 &&
        destRect.bottom > -240 &&
        destRect.top < window.innerHeight + 240
    );

    const closeDuration = closingFood ? 380 : 400;

    backdropAnim = backdropEl.animate(
      [{ opacity: currentBackdropOpacity }, { opacity: 0 }],
      {
        duration: closingFood ? 350 : closeDuration - 25,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
        fill: 'forwards',
      }
    );

    if (hasDatePill) {
      datePillAnim = datePillEl.animate(
        [
          { opacity: currentDateOpacity, transform: startDateTransform },
          { opacity: 0, transform: 'translate3d(0, 10px, 0) scale(0.92)' },
        ],
        {
          duration: closingFood ? 190 : 220,
          easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
          fill: 'forwards',
        }
      );
    }

    menuAnim = menuEl.animate(
      [
        { opacity: currentMenuOpacity, transform: startMenuTransform },
        { opacity: 0, transform: 'translate3d(0, -16px, 0) scale(0.92)' },
      ],
      {
        duration: closingFood ? 210 : 240,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
        fill: 'forwards',
      }
    );

    if (hasValidDest && destRect) {
      const endFlip = closingFood
        ? computeUniformTopFlipDelta(destRect, restingRect)
        : computeFlipDelta(destRect, restingRect);
      const endTransform = `translate3d(${endFlip.dx.toFixed(2)}px, ${endFlip.dy.toFixed(2)}px, 0) scale(${endFlip.sx.toFixed(4)}, ${endFlip.sy.toFixed(4)})`;

      // Smoothly match dimmed/secondary origin card look during the return glide so the final handoff is invisible
      if (!closingFood && activeOriginEl && activeOriginEl.isConnected) {
        const isDimmedOrigin = activeOriginEl.classList.contains('slot-card-dimmed');
        const isSecondaryOrigin = !isDimmedOrigin && activeOriginEl.classList.contains('slot-card-secondary');
        if (isDimmedOrigin || isSecondaryOrigin) {
          const targetBg = getComputedStyle(activeOriginEl).backgroundColor;
          const startBg = getComputedStyle(peekCardEl).backgroundColor;
          if (startBg && targetBg && startBg !== targetBg) {
            peekBgAnim = peekCardEl.animate(
              [{ backgroundColor: startBg }, { backgroundColor: targetBg }],
              {
                duration: closeDuration,
                easing: 'cubic-bezier(0.28, 0.84, 0.42, 1)',
                fill: 'forwards',
              }
            );
          }
          const innerRow = peekCardEl.querySelector<HTMLElement>('.slot-card-row');
          if (innerRow) {
            const targetInnerOpacity = isDimmedOrigin ? 0.56 : 0.72;
            innerFadeAnim = innerRow.animate(
              [{ opacity: 1 }, { opacity: targetInnerOpacity }],
              {
                duration: closeDuration,
                easing: 'cubic-bezier(0.28, 0.84, 0.42, 1)',
                fill: 'forwards',
              }
            );
          }
        }
      }

      // Smoothly glide and shrink peekCardEl directly back into the exact slot/card rect with zero photo distortion
      peekAnim = peekCardEl.animate(
        [
          { transform: startTransform },
          { transform: endTransform },
        ],
        {
          duration: closeDuration,
          easing: closingFood ? 'cubic-bezier(0.22, 1, 0.36, 1)' : 'cubic-bezier(0.28, 0.84, 0.42, 1)',
          fill: 'forwards',
        }
      );

      // For enlarged food cards, fade footer text cleanly early while the undistorted 16:10 photo lands 1:1 on the grid tile
      if (closingFood && activeOriginEl && activeOriginEl.isConnected) {
        const foodBodyEl = peekCardEl.querySelector<HTMLElement>('.ios-ctx-food-body');
        if (foodBodyEl) {
          foodBodyFadeAnim = foodBodyEl.animate(
            [
              { opacity: 1, offset: 0 },
              { opacity: 0, offset: 0.48 },
              { opacity: 0, offset: 1 },
            ],
            {
              duration: closeDuration,
              easing: 'ease-out',
              fill: 'forwards',
            }
          );
        }
        activeOriginEl.classList.remove('ios-ctx-source-lifted');
        activeOriginEl.classList.add('ios-ctx-source-returning');
        originFadeAnim = activeOriginEl.animate(
          [
            { opacity: 0, offset: 0 },
            { opacity: 0, offset: 0.46 },
            { opacity: 1, offset: 0.84 },
            { opacity: 1, offset: 1 },
          ],
          {
            duration: closeDuration,
            easing: 'ease-out',
            fill: 'both',
          }
        );
        peekFadeAnim = peekCardEl.animate(
          [
            { opacity: 1, offset: 0 },
            { opacity: 1, offset: 0.62 },
            { opacity: 0, offset: 0.98 },
            { opacity: 0, offset: 1 },
          ],
          {
            duration: closeDuration,
            easing: 'ease-out',
            fill: 'forwards',
          }
        );
      }
    } else {
      peekAnim = peekCardEl.animate(
        [
          { transform: startTransform, opacity: 1 },
          { transform: 'translate3d(0, 14px, 0) scale(0.92, 0.92)', opacity: 0 },
        ],
        {
          duration: 340,
          easing: 'cubic-bezier(0.28, 0.84, 0.42, 1)',
          fill: 'forwards',
        }
      );
    }

    peekAnim.onfinish = () => finalizeClose();
    ctxCloseTimer = window.setTimeout(finalizeClose, closeDuration + 40);
  };

  const renderRowsHtml = (rows: CtxActionRow[], isEn: boolean): string => {
    const bodyHtml = rows
      .map(
        (r, idx) => `
          <button type="button" data-ios-ctx-action="${r.action}" style="--ctx-row-idx:${idx};" class="ios-ctx-row wa-ctx-row${r.dividerBefore ? ' ios-ctx-row-section-gap' : ''}">
            <span class="ios-ctx-row-main">
              <span class="ios-ctx-row-label ${r.labelTone || 'text-slate-900 dark:text-white'}">${escapeHtml(r.label)}</span>
              ${r.badge ? `<span class="ios-ctx-row-badge">${escapeHtml(r.badge)}</span>` : ''}
            </span>
            <span class="ios-ctx-row-icon ${r.iconTone || 'text-slate-600 dark:text-slate-300'}">${r.icon}</span>
          </button>
        `
      )
      .join('');

    const footerHtml = `
      <div class="ios-ctx-footer">
        <button type="button" data-ios-ctx-action="close" style="--ctx-row-idx:${rows.length};" class="ios-ctx-row wa-ctx-row ios-ctx-row-cancel">
          <span class="text-[13.5px] font-medium text-slate-500 dark:text-slate-400">${isEn ? 'Cancel' : 'Vazgeç'}</span>
          <span class="text-slate-400 shrink-0 text-xs font-bold">✕</span>
        </button>
      </div>
    `;

    return bodyHtml + footerHtml;
  };

  const renderSlotMainPane = (slot: BridgeScheduleSlot, animDir?: 'left' | 'right') => {
    const bridge = getBridge();
    if (!bridge) return;
    activePane = 'main';
    const isEn = bridge.getState().lang === 'en';
    const hasNote = bridge.hasNoteForSlot(slot);
    const pdfCount = bridge.getMaterialsCountForSlot(slot);
    const hasInstructor = Boolean(slot.instructor && slot.instructor.trim());
    const isAdmin = bridge.isAdmin();
    const lockedProg = bridge.getProgramAdminLockedProg?.() || '';
    const curProg = isEn ? 'en' : 'tr';
    const progAllowed = isAdmin || !lockedProg || lockedProg === curProg;
    const canCancel = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('cancellations')));
    const canOverride = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('extras-overrides')));
    const canPdf = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('materials')));
    const canAnn = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('announcements')));
    const hasAnySlotAdmin = isAdmin || canCancel || canOverride || canPdf || canAnn;
    const cancelInfo = hasAnySlotAdmin && bridge.getSlotAdminCancelInfo
      ? bridge.getSlotAdminCancelInfo(slot)
      : { isCancelled: false, reason: '' };
    const overrideInfo = hasAnySlotAdmin && bridge.getSlotAdminOverrideInfo
      ? bridge.getSlotAdminOverrideInfo(slot)
      : { hasOverride: false, id: '', summary: '', origDate: '', origSlotNo: 0 };

    const rows: CtxActionRow[] = [];

    if (hasInstructor) {
      rows.push({
        action: 'instructor',
        label: isEn ? 'Instructor Profile' : 'Hoca Profili',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>',
        iconTone: 'text-blue-600 dark:text-blue-400',
      });
    }

    rows.push({
      action: 'pdfs',
      label: pdfCount > 0 ? (isEn ? 'Lesson PDFs' : "Ders PDF'leri") : (isEn ? 'Open PDF Archive' : 'PDF Arşivini Aç'),
      badge: pdfCount > 0 ? `${pdfCount} PDF` : undefined,
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>',
      iconTone: 'text-rose-600 dark:text-rose-400',
    });

    rows.push({
      action: 'note',
      label: hasNote ? (isEn ? 'Edit Lesson Note' : 'Notu Düzenle') : (isEn ? 'Add Lesson Note' : 'Not Ekle'),
      badge: hasNote ? (isEn ? 'Saved' : 'Not Var') : undefined,
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>',
      iconTone: 'text-amber-600 dark:text-amber-400',
    });

    const remKey = `lesson:${slot.date}_${slot.slotNo}`;
    const hasRem = Boolean((window as any).__INONU_REMINDERS__?.hasReminderForKey?.(remKey));
    rows.push({
      action: 'reminder',
      label: hasRem ? (isEn ? 'Edit Reminder' : 'Hatırlatıcıyı Düzenle') : (isEn ? 'Set Reminder' : 'Hatırlatıcı Kur'),
      badge: hasRem ? (isEn ? 'Active' : 'Kurulu') : undefined,
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/></svg>',
      iconTone: 'text-blue-600 dark:text-blue-400',
    });

    rows.push({
      action: 'share',
      label: isEn ? 'Share Lesson' : 'Paylaş',
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 12v7a2 2 0 002 2h12a2 2 0 002-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>',
      iconTone: 'text-emerald-600 dark:text-emerald-400',
    });

    let addedAdminDivider = false;

    // Direct 1-tap Undo for Cancelled Lesson right on the long-press menu
    if (canCancel && cancelInfo.isCancelled && bridge.runAdminSlotQuickAction) {
      rows.push({
        action: 'admin-toggle-cancel',
        label: isEn ? 'Undo Cancellation' : 'İptali Geri Al',
        labelTone: 'text-emerald-600 dark:text-emerald-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"/></svg>',
        iconTone: 'text-emerald-600 dark:text-emerald-400',
        dividerBefore: true,
      });
      addedAdminDivider = true;
    }

    // Direct 1-tap Undo for Time/Room/Date Override right on the long-press menu
    if (canOverride && overrideInfo.hasOverride && bridge.runAdminSlotQuickAction) {
      rows.push({
        action: 'admin-revert-override',
        label: isEn ? 'Undo Lesson Change' : 'Değişikliği Geri Al',
        labelTone: 'text-emerald-600 dark:text-emerald-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"/></svg>',
        iconTone: 'text-emerald-600 dark:text-emerald-400',
        dividerBefore: !addedAdminDivider,
      });
      addedAdminDivider = true;
    }

    if (canPdf && pdfCount > 0 && bridge.deleteLessonMaterialById) {
      rows.push({
        action: 'admin-delete-pdfs-direct',
        label: isEn ? 'Delete Lesson PDF' : 'PDF Sil',
        badge: `${pdfCount} PDF`,
        labelTone: 'text-rose-600 dark:text-rose-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>',
        iconTone: 'text-rose-600 dark:text-rose-400',
        dividerBefore: !addedAdminDivider,
      });
      addedAdminDivider = true;
    }

    if (hasAnySlotAdmin && bridge.runAdminSlotQuickAction) {
      rows.push({
        action: 'admin-subpane',
        label: isEn ? 'Admin Quick Actions' : 'Yönetici İşlemleri',
        labelTone: 'text-amber-600 dark:text-amber-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>',
        iconTone: 'text-amber-600 dark:text-amber-400',
        dividerBefore: !addedAdminDivider,
      });
    }

    const animClass = animDir === 'left' ? ' ios-ctx-pane-in-left' : animDir === 'right' ? ' ios-ctx-pane-in-right' : '';
    menuEl.innerHTML = `<div class="ios-ctx-pane${animClass}">${renderRowsHtml(rows, isEn)}</div>`;
  };

  const renderSlotAdminPane = (slot: BridgeScheduleSlot, animDir: 'right' | 'left' = 'right') => {
    const bridge = getBridge();
    if (!bridge) return;
    activePane = 'admin';
    confirmDeleteMatId = null;
    const isEn = bridge.getState().lang === 'en';
    const isAdmin = bridge.isAdmin();
    const lockedProg = bridge.getProgramAdminLockedProg?.() || '';
    const curProg = isEn ? 'en' : 'tr';
    const progAllowed = isAdmin || !lockedProg || lockedProg === curProg;
    const canCancel = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('cancellations')));
    const canOverride = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('extras-overrides')));
    const canPdf = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('materials')));
    const canAnn = isAdmin || (progAllowed && Boolean(bridge.canAccessAdminTab?.('announcements')));
    const cancelInfo = bridge.getSlotAdminCancelInfo ? bridge.getSlotAdminCancelInfo(slot) : { isCancelled: false, reason: '' };
    const overrideInfo = bridge.getSlotAdminOverrideInfo
      ? bridge.getSlotAdminOverrideInfo(slot)
      : { hasOverride: false, id: '', summary: '', origDate: '', origSlotNo: 0 };
    const isCancelled = cancelInfo.isCancelled;
    const pdfCount = bridge.getMaterialsCountForSlot(slot);

    const headerBarHtml = `
      <div class="ios-ctx-subhead">
        <button type="button" data-ios-ctx-action="admin-back" class="ios-ctx-back-btn">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>
          <span>${isEn ? 'Back' : 'Geri'}</span>
        </button>
        <span class="ios-ctx-subhead-title">${isEn ? 'Admin Actions' : 'Yönetici İşlemleri'}</span>
      </div>
    `;

    const reasonInputHtml = canCancel && !isCancelled
      ? `
        <div class="px-3 pt-2.5 pb-2 border-b border-slate-200/50 dark:border-slate-800/70">
          <input id="iosCtxAdminReasonInput" type="text" maxlength="200" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" value="${escapeHtml(cancelInfo.reason || '')}" placeholder="${isEn ? 'Cancellation note (optional)...' : 'İptal notu (opsiyonel)...'}" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40" />
        </div>
      `
      : '';

    const adminRows: CtxActionRow[] = [];

    if (canCancel) {
      adminRows.push({
        action: 'admin-toggle-cancel',
        label: isCancelled
          ? isEn
            ? 'Restore This Lesson'
            : 'Bu Dersin İptalini Geri Al'
          : isEn
            ? 'Cancel This Lesson'
            : 'Bu Dersi İptal Et',
        labelTone: isCancelled ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
        icon: isCancelled
          ? '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>'
          : '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/></svg>',
        iconTone: isCancelled ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
      });
    }

    if (canOverride && overrideInfo.hasOverride) {
      adminRows.push({
        action: 'admin-revert-override',
        label: isEn ? 'Revert Time / Room Change' : 'Saat / Yer Değişikliğini Geri Al',
        labelTone: 'text-emerald-600 dark:text-emerald-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"/></svg>',
        iconTone: 'text-emerald-600 dark:text-emerald-400',
      });
    }

    if (canOverride) {
      adminRows.push({
        action: 'admin-override',
        label: overrideInfo.hasOverride
          ? (isEn ? 'Edit Time / Room Change' : 'Değişikliği Düzenle')
          : (isEn ? 'Change Time / Hall / Day' : 'Saat / Amfi / Gün Değiştir'),
        labelTone: 'text-amber-600 dark:text-amber-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>',
        iconTone: 'text-amber-600 dark:text-amber-400',
      });
    }

    if (canPdf) {
      adminRows.push({
        action: 'admin-add-pdf',
        label: isEn ? 'Add PDF to This Lesson' : 'Bu Derse PDF Ekle',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>',
        iconTone: 'text-slate-600 dark:text-slate-300',
      });
    }

    if (canPdf && pdfCount > 0 && bridge.deleteLessonMaterialById) {
      adminRows.push({
        action: 'admin-delete-pdfs',
        label: isEn ? 'Delete Lesson PDF' : 'Bu Dersten PDF Sil',
        badge: `${pdfCount} PDF`,
        labelTone: 'text-rose-600 dark:text-rose-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>',
        iconTone: 'text-rose-600 dark:text-rose-400',
      });
    }

    if (canAnn) {
      adminRows.push({
        action: 'admin-announce',
        label: isEn ? 'Post Announcement for Lesson' : 'Bu Ders İçin Duyuru Geç',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"/></svg>',
        iconTone: 'text-slate-600 dark:text-slate-300',
      });
    }

    const animClass = animDir === 'left' ? ' ios-ctx-pane-in-left' : ' ios-ctx-pane-in-right';
    menuEl.innerHTML = `<div class="ios-ctx-pane${animClass}">${headerBarHtml}${reasonInputHtml}${renderRowsHtml(adminRows, isEn)}</div>`;
  };

  const formatCtxBytes = (bytes?: number): string => {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  };

  const renderSlotAdminPdfsPane = (slot: BridgeScheduleSlot, animate = true) => {
    const bridge = getBridge();
    if (!bridge) return;
    activePane = 'admin-pdfs';
    const isEn = bridge.getState().lang === 'en';
    const mats = bridge.getMaterialsForSlot ? bridge.getMaterialsForSlot(slot) : [];

    const headerBarHtml = `
      <div class="ios-ctx-subhead">
        <button type="button" data-ios-ctx-action="admin-pdfs-back" class="ios-ctx-back-btn">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>
          <span>${isEn ? 'Back' : 'Geri'}</span>
        </button>
        <span class="ios-ctx-subhead-title text-rose-600 dark:text-rose-400">${isEn ? 'Delete PDF' : 'PDF Sil'}</span>
      </div>
    `;

    const bodyHtml =
      mats.length === 0
        ? `<div class="px-4 py-5 text-center text-xs font-medium text-slate-500 dark:text-slate-400">${isEn ? 'No PDFs attached to this lesson.' : 'Bu derste kayıtlı PDF yok.'}</div>`
        : `<div class="ios-ctx-pdf-del-list">${mats
            .map((m) => {
              const isConfirming = confirmDeleteMatId === m.id;
              const sizeStr = formatCtxBytes(m.fileSize);
              const sub = [m.pdfName && m.pdfName !== m.title ? m.pdfName : '', sizeStr].filter(Boolean).join(' · ');
              return `
                <div class="ios-ctx-pdf-del-item">
                  <div class="min-w-0 flex-1">
                    <div class="text-[13px] font-semibold text-slate-900 dark:text-white truncate">${escapeHtml(m.title || m.pdfName || 'PDF')}</div>
                    ${sub ? `<div class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate tabular-nums">${escapeHtml(sub)}</div>` : ''}
                  </div>
                  <button
                    type="button"
                    data-ios-ctx-action="admin-delete-pdf-item"
                    data-mat-id="${escapeHtml(m.id)}"
                    data-mat-url="${escapeHtml(m.url || '')}"
                    class="ios-press ios-ctx-pdf-del-btn${isConfirming ? ' is-armed' : ''}"
                  >${isConfirming ? (isEn ? 'Confirm?' : 'Emin misin?') : isEn ? 'Delete' : 'Sil'}</button>
                </div>
              `;
            })
            .join('')}</div>`;

    const footerHtml = `
      <div class="ios-ctx-footer">
        <button type="button" data-ios-ctx-action="close" class="ios-ctx-row wa-ctx-row ios-ctx-row-cancel">
          <span class="text-[13.5px] font-medium text-slate-500 dark:text-slate-400">${isEn ? 'Done' : 'Kapat'}</span>
          <span class="text-slate-400 shrink-0 text-xs font-bold">✕</span>
        </button>
      </div>
    `;

    const animClass = animate ? ' ios-ctx-pane-in-right' : '';
    menuEl.innerHTML = `<div class="ios-ctx-pane${animClass}">${headerBarHtml}${bodyHtml}${footerHtml}</div>`;
  };

  const revealOverlay = (originEl?: HTMLElement | null, widthMode: 'stack' | 'food' | 'default' = 'default') => {
    if (ctxCloseTimer) {
      window.clearTimeout(ctxCloseTimer);
      ctxCloseTimer = 0;
    }
    cancelCtxAnimations();
    releaseOriginCard();
    overlay.classList.remove('is-ctx-closing');
    stackEl.classList.toggle('is-food-ctx', widthMode === 'food');

    stackEl.style.removeProperty('width');
    peekCardEl.style.removeProperty('width');
    peekCardEl.style.removeProperty('max-width');
    backdropEl.style.removeProperty('opacity');
    datePillEl.style.removeProperty('transform');
    datePillEl.style.removeProperty('opacity');
    peekCardEl.style.removeProperty('transition');
    peekCardEl.style.removeProperty('transform');
    peekCardEl.style.removeProperty('opacity');
    menuEl.style.removeProperty('transform');
    menuEl.style.removeProperty('opacity');

    let measuredOrigin: DOMRect | null = null;
    if (originEl) {
      originEl.classList.remove('ios-scroll-card', 'is-scroll-pending', 'is-scroll-visible', 'slot-card-arming');
      const r = originEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        measuredOrigin = r;
        activeOriginEl = originEl;
        activeOriginRect = r;
      }
    }

    if (originEl && measuredOrigin && widthMode === 'stack') {
      const exactWidth = originEl.offsetWidth > 0 ? originEl.offsetWidth : measuredOrigin.width;
      stackEl.style.width = `${exactWidth.toFixed(1)}px`;
    } else if (widthMode === 'food') {
      stackEl.style.width = 'min(22rem, 100%)';
    } else {
      stackEl.style.width = 'min(28rem, 100%)';
    }

    overlay.classList.remove('hidden');
    overlay.scrollTop = 0;
    overlay.setAttribute('aria-hidden', 'false');
    overlay.classList.add('is-open');

    getBridge()?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');

    if (prefersReducedMotion() || typeof peekCardEl.animate !== 'function') {
      backdropEl.style.opacity = '1';
      if (activeOriginEl) activeOriginEl.classList.add('ios-ctx-source-lifted');
      return;
    }

    // Measure final resting rect of peekCardEl inside the stack
    const targetRect = peekCardEl.getBoundingClientRect();

    // Hide underlying card on the exact frame peekCardEl takes its place
    if (activeOriginEl) {
      activeOriginEl.classList.add('ios-ctx-source-lifted');
    }

    backdropAnim = backdropEl.animate(
      [{ opacity: 0 }, { opacity: 1 }],
      {
        duration: 300,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'both',
      }
    );

    const openScale = widthMode === 'food' ? 1.012 : 1.022;
    const toTransform = `translate3d(0, 0, 0) scale(${openScale.toFixed(4)}, ${openScale.toFixed(4)})`;

    if (measuredOrigin) {
      const flip =
        widthMode === 'food'
          ? computeUniformTopFlipDelta(measuredOrigin, targetRect)
          : computeFlipDelta(measuredOrigin, targetRect);
      const fromTransform = `translate3d(${flip.dx.toFixed(2)}px, ${flip.dy.toFixed(2)}px, 0) scale(${flip.sx.toFixed(4)}, ${flip.sy.toFixed(4)})`;
      peekAnim = peekCardEl.animate(
        [
          { transform: fromTransform, opacity: 1 },
          { transform: toTransform, opacity: 1 },
        ],
        {
          duration: widthMode === 'food' ? 350 : 370,
          easing: widthMode === 'food' ? 'cubic-bezier(0.22, 1, 0.36, 1)' : 'cubic-bezier(0.22, 1.08, 0.36, 1)',
          fill: 'both',
        }
      );
    } else {
      peekAnim = peekCardEl.animate(
        [
          { transform: 'translate3d(0, 12px, 0) scale(0.93, 0.93)', opacity: 0 },
          { transform: toTransform, opacity: 1 },
        ],
        {
          duration: 340,
          easing: 'cubic-bezier(0.22, 1.08, 0.36, 1)',
          fill: 'both',
        }
      );
    }

    if (!datePillEl.classList.contains('hidden')) {
      datePillAnim = datePillEl.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 8px, 0) scale(0.94)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        {
          duration: 300,
          delay: 40,
          easing: 'cubic-bezier(0.22, 1.10, 0.36, 1)',
          fill: 'both',
        }
      );
    }

    menuAnim = menuEl.animate(
      [
        { opacity: 0, transform: 'translate3d(0, -10px, 0) scale(0.92)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      {
        duration: 320,
        delay: 35,
        easing: 'cubic-bezier(0.22, 1.12, 0.36, 1)',
        fill: 'both',
      }
    );
  };

  const openSlot = (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => {
    const bridge = getBridge();
    if (!bridge || bridge.isSiteLocked() || !slot) return;

    activeCtxSlot = slot;
    activeCtxFood = null;
    activeCtxType = 'slot';
    activePane = 'main';
    ctxOpen = true;

    const isEn = bridge.getState().lang === 'en';
    const formattedDate = formatSlotDatePill(slot.date || '', isEn);
    if (formattedDate) {
      datePillEl.innerHTML = `<svg class="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg><span>${escapeHtml(formattedDate)}</span>`;
      datePillEl.classList.remove('hidden');
    } else {
      datePillEl.innerHTML = '';
      datePillEl.classList.add('hidden');
    }

    if (originEl && originEl.isConnected) {
      const stateClasses = [
        originEl.classList.contains('slot-card-cancelled') ? 'slot-card-cancelled' : '',
        originEl.classList.contains('ring-2') ? 'ring-2 ring-emerald-500/45' : '',
      ]
        .filter(Boolean)
        .join(' ');
      peekCardEl.className = `ios-ctx-peek ios-ctx-peek-slot ios-glass slot-tilt-card rounded-[18px] px-3 py-2 ${stateClasses}`;
      peekCardEl.innerHTML = originEl.innerHTML;
      peekCardEl.querySelector('h3')?.setAttribute('id', 'iosCtxTitle');
      peekCardEl.querySelectorAll<HTMLElement>('button, a, [tabindex]').forEach((el) => {
        el.setAttribute('tabindex', '-1');
        el.setAttribute('aria-hidden', 'true');
      });
    } else {
      const noteText = bridge.getNoteForSlot ? bridge.getNoteForSlot(slot) : '';
      const pdfCount = bridge.getMaterialsCountForSlot(slot);
      const cancelInfo = bridge.getSlotAdminCancelInfo ? bridge.getSlotAdminCancelInfo(slot) : { isCancelled: false, reason: '' };
      const isCancelled = cancelInfo.isCancelled;

      const metaParts = [slot.code, slot.instructor, slot.location, slot.group ? `${isEn ? 'Group' : 'Grup'} ${slot.group}` : ''].filter(
        (x) => Boolean(x && String(x).trim())
      );

      const [startTime = '', endTime = ''] = (slot.time || '').split('-');
      const codeUpper = (slot.code || '').toUpperCase().trim();
      const titleUpper = (slot.title || '').toLocaleUpperCase('tr-TR').trim();
      let category = 'lecture';
      if (
        codeUpper === 'SINAV' ||
        codeUpper === 'EXAM' ||
        codeUpper === 'DEĞERLENDİRME' ||
        titleUpper.includes('SINAV') ||
        titleUpper.includes('DEĞERLENDİRME') ||
        /\bEXAMS?\b/i.test(slot.title || '') ||
        /\bQUIZ\b/i.test(slot.title || '') ||
        titleUpper.includes('EVALUATION')
      ) {
        category = 'exam';
      } else if (codeUpper.startsWith('MBU') || codeUpper.startsWith('PSP')) {
        category = 'mbu';
      } else if (codeUpper.startsWith('LAB') || /(?:^|[\s(/])LAB(?=$|[\s():/])/i.test(titleUpper)) {
        category = 'lab';
      } else if (codeUpper === 'BÇ' || titleUpper.includes('BAĞIMSIZ ÇALIŞMA') || titleUpper.includes('SELF STUDY')) {
        category = 'self';
      } else if (codeUpper === 'UYUM' || titleUpper.includes('ORIENTATION')) {
        category = 'orientation';
      }

      const accentColorClass = isCancelled
        ? 'bg-rose-500/80 dark:bg-rose-400/80'
        : category === 'exam'
          ? 'bg-rose-500'
          : category === 'mbu'
            ? 'slot-mbu-bar'
            : category === 'lab'
              ? 'bg-emerald-500'
              : category === 'self'
                ? 'bg-slate-400 dark:bg-slate-600'
                : category === 'orientation'
                  ? 'bg-blue-500'
                  : 'bg-blue-500';

      const textAccentClass = isCancelled
        ? 'text-rose-600 dark:text-rose-400'
        : category === 'exam'
          ? 'text-rose-500 dark:text-rose-400'
          : category === 'mbu'
            ? 'slot-mbu-text'
            : category === 'lab'
              ? 'text-emerald-600 dark:text-emerald-400'
              : category === 'self'
                ? 'text-slate-500 dark:text-slate-400'
                : category === 'orientation'
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-blue-600 dark:text-blue-400';

      peekCardEl.className = `ios-ctx-peek ios-ctx-peek-slot ios-glass slot-tilt-card rounded-[18px] px-3 py-2 ${isCancelled ? 'slot-card-cancelled' : ''}`;
      peekCardEl.innerHTML = `
        <div class="slot-card-row flex items-stretch gap-2.5">
          <div class="w-[48px] shrink-0 text-right flex flex-col justify-center">
            <div class="text-[13px] font-bold tabular-nums text-slate-900 dark:text-white leading-tight">${escapeHtml(startTime)}</div>
            <div class="text-[11px] font-medium tabular-nums text-slate-500 dark:text-slate-400 leading-tight">${escapeHtml(endTime)}</div>
            <div class="text-[10px] font-bold leading-tight mt-0.5 ${textAccentClass}">${escapeHtml(slot.slotNo ? `${slot.slotNo}. ${isEn ? 'Hour' : 'Ders'}` : '')}</div>
          </div>
          <div class="w-1 rounded-full shrink-0 ${accentColorClass} my-0.5"></div>
          <div class="flex-1 min-w-0 flex flex-col justify-center">
            <h3 id="iosCtxTitle" class="slot-title-wrap text-[13.5px] sm:text-sm font-bold ${isCancelled ? 'text-slate-600 dark:text-slate-300 line-through opacity-75' : 'text-slate-900 dark:text-white'} leading-snug">${escapeHtml(slot.title || (isEn ? 'Lesson' : 'Ders'))}</h3>
            ${isCancelled ? `<div class="mt-1 flex items-center flex-wrap gap-1.5"><span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30">${isEn ? 'CANCELLED' : 'İPTAL EDİLDİ'}</span>${cancelInfo.reason ? `<span class="text-[11px] font-semibold text-rose-700 dark:text-rose-300 leading-snug">${escapeHtml(cancelInfo.reason)}</span>` : ''}</div>` : ''}
            ${pdfCount > 0 ? `<div class="mt-1 inline-flex self-start items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/12 text-rose-600 dark:text-rose-300 text-[10.5px] font-bold"><svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg><span>${pdfCount} PDF</span></div>` : ''}
            ${metaParts.length > 0 ? `<p class="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate mt-0.5 leading-snug">${escapeHtml(metaParts.join(' • '))}</p>` : ''}
            ${noteText ? `<p class="mt-1 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-lg px-2 py-0.5 leading-snug line-clamp-2">${escapeHtml(noteText)}</p>` : ''}
          </div>
          <div class="self-center shrink-0 w-8 h-8 rounded-xl flex items-center justify-center ${noteText ? 'text-amber-500 dark:text-amber-400 bg-amber-500/12' : 'text-slate-400'}" aria-hidden="true">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
          </div>
        </div>
      `;
    }

    renderSlotMainPane(slot);
    revealOverlay(originEl, 'stack');
  };

  const openFood = (dish: BridgeFoodDish, originEl?: HTMLElement | null) => {
    const bridge = getBridge();
    if (!bridge || bridge.isSiteLocked() || !dish) return;

    activeCtxFood = dish;
    activeCtxSlot = null;
    activeCtxType = 'food';
    activePane = 'main';
    ctxOpen = true;

    const isEn = bridge.getState().lang === 'en';
    const hasPhoto = Boolean(dish.hasPhoto && dish.imageUrl);
    const originImg = originEl?.querySelector<HTMLImageElement>('img');
    const resolvedImageUrl = hasPhoto ? (originImg?.currentSrc || originImg?.src || dish.imageUrl || '') : '';
    const metaLabel = [dish.dateLabel || dish.isoDate, dish.foodTypeLabel || (isEn ? 'Cafeteria Menu' : 'Yemekhane Menüsü')]
      .filter(Boolean)
      .join(' • ');

    if (metaLabel) {
      datePillEl.innerHTML = `<svg class="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg><span>${escapeHtml(metaLabel)}</span>`;
      datePillEl.classList.remove('hidden');
    } else {
      datePillEl.innerHTML = '';
      datePillEl.classList.add('hidden');
    }

    peekCardEl.className = 'ios-ctx-peek ios-ctx-peek-food-card ios-glass rounded-[20px] overflow-hidden flex flex-col';
    peekCardEl.innerHTML = `
      <div class="ios-ctx-peek-food">
        ${
          resolvedImageUrl
            ? `<div class="ios-ctx-food-photo-wrap" data-ios-ctx-photo="1" role="button" tabindex="0" aria-label="${isEn ? 'Open full screen photo' : 'Fotoğrafı tam ekran aç'}"><img src="${escapeHtml(resolvedImageUrl)}" alt="${escapeHtml(dish.title)}" class="ios-ctx-food-photo" decoding="sync" /><span class="ios-ctx-food-photo-badge" aria-hidden="true"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4"/></svg></span></div>`
            : `<div class="ios-ctx-food-photo-wrap flex items-center justify-center text-slate-400 dark:text-slate-500"><svg class="w-10 h-10 opacity-55" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 14h18M5 14a7 7 0 0114 0M12 4v3m-6 7v2a3 3 0 003 3h6a3 3 0 003-3v-2"></path></svg></div>`
        }
        <div class="ios-ctx-food-body p-3.5 flex items-start justify-between gap-2.5">
          <h3 id="iosCtxTitle" class="text-[15px] sm:text-base font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(dish.title)}</h3>
          ${
            dish.calories
              ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold tabular-nums shrink-0 mt-0.5">${escapeHtml(dish.calories)}</span>`
              : ''
          }
        </div>
      </div>
    `;

    const rows: CtxActionRow[] = [];

    if (hasPhoto) {
      rows.push({
        action: 'food-photo',
        label: isEn ? 'View Full Photo' : 'Fotoğrafı Büyüt',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>',
        iconTone: 'text-amber-600 dark:text-amber-400',
      });
    }

    rows.push({
      action: 'food-share',
      label: isEn ? 'Share Dish' : 'Paylaş',
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 12v7a2 2 0 002 2h12a2 2 0 002-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>',
      iconTone: 'text-emerald-600 dark:text-emerald-400',
    });

    rows.push({
      action: 'food-copy',
      label: isEn ? 'Copy Meal Info' : 'Yemek Bilgisini Kopyala',
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>',
      iconTone: 'text-slate-600 dark:text-slate-300',
    });

    menuEl.innerHTML = `<div class="ios-ctx-pane">${renderRowsHtml(rows, isEn)}</div>`;
    revealOverlay(originEl, 'food');
  };

  const handoffToFullscreenPhoto = (dish: BridgeFoodDish, originEl: HTMLElement | null) => {
    const bridge = getBridge();
    if (!bridge?.openFoodPhotoForDish) return;

    const photoWrap = peekCardEl.querySelector<HTMLElement>('.ios-ctx-food-photo-wrap');
    const sourcePhotoRect = photoWrap ? photoWrap.getBoundingClientRect() : null;

    // Detach menu photo on Frame 0 so the fullscreen lightbox photo expands directly out of its exact position
    ctxOpen = false;
    activePane = 'main';
    adminBusy = false;
    activeCtxSlot = null;
    activeCtxFood = null;
    overlay.classList.remove('is-open');
    overlay.classList.add('is-ctx-closing');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');

    if (photoWrap) {
      photoWrap.style.visibility = 'hidden';
    }

    const foodBodyEl = peekCardEl.querySelector<HTMLElement>('.ios-ctx-food-body');
    if (typeof peekCardEl.animate === 'function' && !prefersReducedMotion()) {
      if (foodBodyEl) {
        foodBodyFadeAnim = foodBodyEl.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 160,
          easing: 'ease-out',
          fill: 'forwards',
        });
      }
      menuAnim = menuEl.animate(
        [
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
          { opacity: 0, transform: 'translate3d(0, 12px, 0) scale(0.95)' },
        ],
        { duration: 170, easing: 'ease-out', fill: 'forwards' }
      );
      if (!datePillEl.classList.contains('hidden')) {
        datePillAnim = datePillEl.animate(
          [
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            { opacity: 0, transform: 'translate3d(0, -10px, 0)' },
          ],
          { duration: 160, easing: 'ease-out', fill: 'forwards' }
        );
      }
      ctxCloseTimer = window.setTimeout(() => finalizeClose(), 210);
    } else {
      finalizeClose();
    }

    bridge.triggerHaptic('selection');
    bridge.openFoodPhotoForDish(dish, originEl, sourcePhotoRect);
  };

  overlay.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t === overlay || t === backdropEl || t?.classList.contains('ios-ctx-stack')) close();
  });

  peekCardEl.addEventListener('click', (e) => {
    const photoTrigger = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-ios-ctx-photo="1"]');
    if (!photoTrigger || !activeCtxFood || !activeCtxFood.hasPhoto) return;
    e.stopPropagation();
    handoffToFullscreenPhoto(activeCtxFood, activeOriginEl);
  });

  menuEl.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ios-ctx-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-ios-ctx-action');
    const slot = activeCtxSlot;
    const dish = activeCtxFood;
    const originEl = activeOriginEl;
    const bridge = getBridge();
    if (!bridge) return;
    const isEn = bridge.getState().lang === 'en';

    if (action === 'close') {
      close();
      return;
    }

    // Seamless in-place sub-pane switching for Admin Quick Actions & PDF Delete
    if (action === 'admin-subpane' && slot) {
      bridge.triggerHaptic('selection');
      renderSlotAdminPane(slot, 'right');
      return;
    }
    if (action === 'admin-back' && slot) {
      bridge.triggerHaptic('selection');
      renderSlotMainPane(slot, 'left');
      return;
    }
    if ((action === 'admin-delete-pdfs' || action === 'admin-delete-pdfs-direct') && slot) {
      bridge.triggerHaptic('selection');
      pdfPaneReturnTarget = action === 'admin-delete-pdfs-direct' ? 'main' : 'admin';
      confirmDeleteMatId = null;
      renderSlotAdminPdfsPane(slot, true);
      return;
    }
    if (action === 'admin-pdfs-back' && slot) {
      bridge.triggerHaptic('selection');
      confirmDeleteMatId = null;
      if (pdfPaneReturnTarget === 'main') {
        renderSlotMainPane(slot, 'left');
      } else {
        renderSlotAdminPane(slot, 'left');
      }
      return;
    }

    if (slot) {
      // Inline Admin PDF Delete item
      if (action === 'admin-delete-pdf-item') {
        if (adminBusy || !bridge.deleteLessonMaterialById) return;
        const matId = btn.getAttribute('data-mat-id') || '';
        const matUrl = btn.getAttribute('data-mat-url') || '';
        if (!matId) return;
        if (confirmDeleteMatId !== matId) {
          confirmDeleteMatId = matId;
          bridge.triggerHaptic('light');
          renderSlotAdminPdfsPane(slot, false);
          return;
        }
        adminBusy = true;
        btn.disabled = true;
        confirmDeleteMatId = null;
        bridge.triggerHaptic('selection');
        const ok = await bridge.deleteLessonMaterialById(matId, matUrl);
        adminBusy = false;
        if (!ctxOpen || !activeCtxSlot) return;
        const remaining = bridge.getMaterialsCountForSlot(slot);
        if (ok && remaining === 0) {
          if (pdfPaneReturnTarget === 'main') {
            renderSlotMainPane(slot, 'left');
          } else {
            renderSlotAdminPane(slot, 'left');
          }
        } else {
          renderSlotAdminPdfsPane(slot, false);
        }
        return;
      }

      // Integrated Admin Actions
      if (action === 'admin-toggle-cancel') {
        if (adminBusy || !bridge.runAdminSlotQuickAction) return;
        adminBusy = true;
        btn.disabled = true;
        const reasonInput = document.getElementById('iosCtxAdminReasonInput') as HTMLInputElement | null;
        const reasonVal = (reasonInput?.value || '').trim();
        bridge.triggerHaptic('selection');
        const ok = await bridge.runAdminSlotQuickAction(slot, 'toggle-cancel', reasonVal);
        adminBusy = false;
        btn.disabled = false;
        if (ok) close();
        return;
      }
      if (action === 'admin-revert-override') {
        if (adminBusy || !bridge.runAdminSlotQuickAction) return;
        adminBusy = true;
        btn.disabled = true;
        bridge.triggerHaptic('selection');
        const ok = await bridge.runAdminSlotQuickAction(slot, 'revert-override');
        adminBusy = false;
        btn.disabled = false;
        if (ok) close();
        return;
      }
      if (action === 'admin-override' || action === 'admin-add-pdf' || action === 'admin-announce') {
        const mapped = action === 'admin-override' ? 'override' : action === 'admin-add-pdf' ? 'add-pdf' : 'announce';
        close(true);
        bridge.triggerHaptic('selection');
        await bridge.runAdminSlotQuickAction?.(slot, mapped);
        return;
      }

      const usesSharedLaunch = action === 'note' || action === 'pdfs' || action === 'instructor' || action === 'reminder';
      close(usesSharedLaunch);
      bridge.triggerHaptic('selection');

      if (action === 'note') {
        bridge.openNoteModalForSlot(slot, originEl);
      } else if (action === 'reminder') {
        (window as any).__INONU_REMINDERS__?.openLessonReminderPicker?.(slot, originEl);
      } else if (action === 'pdfs') {
        const opened = bridge.openLessonPdfsForSlot(slot, originEl);
        if (!opened) {
          window.__INONU_PDF_ARCHIVE__?.open(originEl);
        }
      } else if (action === 'instructor' && slot.instructor) {
        bridge.openInstructorModalByName(slot.instructor, originEl);
      } else if (action === 'share') {
        const text = [
          [slot.date, slot.time].filter(Boolean).join(' • '),
          slot.title,
          [slot.instructor, slot.location].filter(Boolean).join(' — '),
        ]
          .filter(Boolean)
          .join('\n');
        await shareOrCopyText(
          slot.title || 'İnönü Tıp',
          text,
          isEn ? 'Lesson info copied' : 'Ders bilgisi kopyalandı',
          isEn ? 'Could not share' : 'Paylaşılamadı'
        );
      }
      return;
    }

    if (dish) {
      if (action === 'food-photo') {
        handoffToFullscreenPhoto(dish, originEl);
        return;
      }

      const shareText = [
        dish.dateLabel || dish.isoDate,
        `${dish.title}${dish.calories ? ` (${dish.calories})` : ''}`,
        isEn ? 'İnönü University Cafeteria Menu' : 'İnönü Üniversitesi Yemekhane Menüsü',
      ]
        .filter(Boolean)
        .join('\n');

      close(false);
      bridge.triggerHaptic('selection');

      if (action === 'food-share') {
        await shareOrCopyText(
          dish.title,
          shareText,
          isEn ? 'Meal info copied' : 'Yemek bilgisi kopyalandı',
          isEn ? 'Could not share' : 'Paylaşılamadı'
        );
      } else if (action === 'food-copy') {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(shareText);
          } else {
            const ta = document.createElement('textarea');
            ta.value = shareText;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          bridge.triggerHaptic('success');
          bridge.showToast(isEn ? 'Meal info copied' : 'Yemek bilgisi kopyalandı');
        } catch {
          bridge.showToast(isEn ? 'Could not copy' : 'Kopyalanamadı');
        }
      }
    }
  });

  const smartClose = () => {
    if (ctxOpen && activePane === 'admin-pdfs' && activeCtxSlot) {
      getBridge()?.triggerHaptic('selection');
      confirmDeleteMatId = null;
      if (pdfPaneReturnTarget === 'main') {
        renderSlotMainPane(activeCtxSlot, 'left');
      } else {
        renderSlotAdminPane(activeCtxSlot, 'left');
      }
      return;
    }
    if (ctxOpen && activePane === 'admin' && activeCtxSlot) {
      getBridge()?.triggerHaptic('selection');
      renderSlotMainPane(activeCtxSlot, 'left');
      return;
    }
    close();
  };

  return { openSlot, openFood, close: smartClose };
}

export function initIosEnhancements(): void {
  if (initialized) return;
  initialized = true;

  initSheetStackObserver();
  initUniversalIosSheets();
  const ctxMenu = initStudentSlotContextMenu();

  window.__INONU_IOS__ = {
    openStudentSlotMenu: ctxMenu.openSlot,
    openFoodDishMenu: ctxMenu.openFood,
    closeStudentSlotMenu: () => ctxMenu.close(),
    syncSheetStackDepth,
    refreshSheetBindings: () => bindUniversalSheetSpecs?.(),
  };
}
