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
  'aiAssistantModal',
  'studyRoomsModal',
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
    id === 'aiAssistantModal' ||
    id === 'studyRoomsModal'
  ) {
    return el.classList.contains('is-open');
  }
  return true;
}

function setSheetDragInterpolation(progress: number | null): void {
  const root = document.documentElement;
  if (progress === null) {
    root.classList.remove('ios-sheet-stack-dragging');
    root.style.removeProperty('--sheet-scale');
    root.style.removeProperty('--sheet-ty');
    root.style.removeProperty('--sheet-radius');
    root.style.removeProperty('--sheet-dim');
    root.style.removeProperty('--sheet-nav-opacity');
    return;
  }
  const p = Math.max(0, Math.min(1, progress));
  const baseScale = sheetStackDepth >= 2 ? 0.925 : 0.94;
  const baseTy = sheetStackDepth >= 2 ? 14 : 10;
  const baseDim = sheetStackDepth >= 2 ? 0.78 : 0.84;

  const scale = baseScale + (1 - baseScale) * p;
  const ty = baseTy * (1 - p);
  const radius = 22 * (1 - p);
  const dim = baseDim + (1 - baseDim) * p;
  const navOp = 0.62 + 0.38 * p;

  root.classList.add('ios-sheet-stack-dragging');
  root.style.setProperty('--sheet-scale', scale.toFixed(4));
  root.style.setProperty('--sheet-ty', `${ty.toFixed(1)}px`);
  root.style.setProperty('--sheet-radius', `${radius.toFixed(1)}px`);
  root.style.setProperty('--sheet-dim', dim.toFixed(3));
  root.style.setProperty('--sheet-nav-opacity', navOp.toFixed(3));
}

export function syncSheetStackDepth(): void {
  if (prefersReducedMotion()) return;
  const root = document.documentElement;
  const mainEl = document.getElementById('appMain');

  let openCount = 0;
  for (const id of SHEET_STACK_IDS) {
    if (isSheetOverlayVisible(id)) openCount += 1;
  }

  const prevDepth = sheetStackDepth;
  sheetStackDepth = openCount;

  if (openCount > 0) {
    if (sheetClosingTimer) {
      window.clearTimeout(sheetClosingTimer);
      sheetClosingTimer = 0;
    }
    root.classList.remove('ios-sheet-stack-closing');

    // Anchor #appMain transform-origin to current viewport scroll top on initial recession
    if (prevDepth === 0 && mainEl) {
      const scrollY = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
      mainEl.style.setProperty('--sheet-origin-y', `${scrollY}px`);
    }

    if (!root.classList.contains('ios-sheet-stack-dragging')) {
      root.style.setProperty('--sheet-scale', openCount >= 2 ? '0.925' : '0.94');
      root.style.setProperty('--sheet-ty', openCount >= 2 ? '14px' : '10px');
      root.style.setProperty('--sheet-radius', '22px');
      root.style.setProperty('--sheet-dim', openCount >= 2 ? '0.78' : '0.84');
      root.style.setProperty('--sheet-nav-opacity', openCount >= 2 ? '0.52' : '0.62');
    }
    root.classList.add('ios-sheet-stack-active');
  } else if (prevDepth > 0 || root.classList.contains('ios-sheet-stack-active')) {
    setSheetDragInterpolation(null);
    root.classList.remove('ios-sheet-stack-active');
    root.classList.add('ios-sheet-stack-closing');
    if (sheetClosingTimer) window.clearTimeout(sheetClosingTimer);
    sheetClosingTimer = window.setTimeout(() => {
      sheetClosingTimer = 0;
      if (sheetStackDepth === 0) {
        root.classList.remove('ios-sheet-stack-closing');
        if (mainEl) mainEl.style.removeProperty('--sheet-origin-y');
      }
    }, 440);
  }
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

  // Watch for dynamically mounted module modals (AI Assistant, Study Rooms, PDF Archive, Feedback)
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
    if (found) scheduleSync();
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
  let handle = card.querySelector<HTMLDivElement>(':scope > .ios-sheet-grab, :scope > .ai-sheet-grabber-wrap');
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
  let startTime = 0;
  let currentDy = 0;
  let dragRaf = 0;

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
    modal.style.removeProperty('opacity');
    modal.style.removeProperty('transition');
  };

  const resetCardStyle = () => {
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    card.style.animation = '';
    card.style.transition = '';
    card.style.transform = '';
    clearBackdropOverride();
    card.classList.remove('is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
  };

  const flushDragTransform = () => {
    dragRaf = 0;
    if (!dragging) return;
    card.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
    if (sheetStackDepth <= 1) {
      const denom = Math.max(240, window.innerHeight * 0.44);
      setSheetDragInterpolation(Math.max(0, currentDy) / denom);
    }
  };

  card.addEventListener(
    'touchstart',
    (e) => {
      if (dismissing || window.innerWidth >= 640) return;
      if (!e.touches || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      const onHandle = Boolean(target?.closest('.ios-sheet-grab, .ai-sheet-grabber-wrap'));
      if (!onHandle) {
        if (target?.closest('button, a, input, textarea, select, [contenteditable], .snap-x')) return;
        if (!isScrollableAtTop(target)) return;
      }
      tracking = true;
      dragging = false;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = Date.now();
      currentDy = 0;
    },
    { passive: true }
  );

  card.addEventListener(
    'touchmove',
    (e) => {
      if (!tracking || dismissing || !e.touches || e.touches.length !== 1) return;
      const dx = Math.abs(e.touches[0].clientX - startX);
      const dy = e.touches[0].clientY - startY;
      if (!dragging) {
        if (Math.abs(dy) < 5 && dx < 5) return;
        if (dx > Math.abs(dy) * 0.85 || dy < -5) {
          tracking = false;
          return;
        }
        dragging = true;
        card.classList.remove('is-sheet-snapping', 'is-sheet-dismissing');
        card.classList.add('is-sheet-dragging');
      }
      if (dy <= 0) {
        currentDy = dy * 0.14;
      } else {
        currentDy = dy;
        if (e.cancelable) e.preventDefault();
      }
      if (!dragRaf) {
        dragRaf = requestAnimationFrame(flushDragTransform);
      }
    },
    { passive: false }
  );

  const finishDrag = () => {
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
    if (currentDy > 82 || (currentDy > 36 && velocity > 0.4)) {
      dismissing = true;
      getBridge()?.triggerHaptic('light');
      card.classList.add('is-sheet-dismissing');
      modal.style.transition = 'opacity 0.22s ease';
      setSheetDragInterpolation(null);
      if (sheetStackDepth <= 1) {
        document.documentElement.classList.remove('ios-sheet-stack-active');
        document.documentElement.classList.add('ios-sheet-stack-closing');
      }
      requestAnimationFrame(() => {
        card.style.transform = 'translate3d(0, 105%, 0)';
        modal.style.opacity = '0';
      });
      window.setTimeout(() => {
        modal.classList.remove('is-open', 'modal-backdrop-in', 'modal-backdrop-out');
        modal.classList.add('hidden');
        card.classList.remove('modal-card-in', 'modal-card-out');
        resetCardStyle();
        dismissing = false;
        spec.close();
        getBridge()?.syncModalScrollLock();
        syncSheetStackDepth();
        window.__INONU_BACK_NAV__?.sync('close');
      }, 220);
    } else {
      setSheetDragInterpolation(null);
      syncSheetStackDepth();
      card.classList.add('is-sheet-snapping');
      card.style.transform = 'translate3d(0, 0, 0)';
      window.setTimeout(resetCardStyle, 290);
    }
  };

  card.addEventListener('touchend', finishDrag, { passive: true });
  card.addEventListener('touchcancel', finishDrag, { passive: true });
}

function initUniversalIosSheets(): void {
  const bridge = getBridge();
  if (!bridge) return;

  // Date pickers (dailyDateModal, foodDateModal) & MBU/LAB groupModal stay centered modals
  const specs: SheetSpec[] = [
    { modalId: 'settingsMenuModal', cardId: 'settingsMenuCard', close: () => bridge.closeModalById('settingsMenuModal') },
    { modalId: 'noteModal', cardId: 'noteModalCard', close: () => bridge.closeModalById('noteModal') },
    { modalId: 'lessonPdfsModal', cardId: 'lessonPdfsModalCard', close: () => bridge.closeModalById('lessonPdfsModal') },
    { modalId: 'paletteModal', cardId: 'paletteModalCard', close: () => bridge.closeModalById('paletteModal') },
    { modalId: 'installModal', cardId: 'installModalCard', close: () => bridge.closeModalById('installModal') },
    { modalId: 'instructorModal', cardId: 'instructorModalCard', close: () => bridge.closeModalById('instructorModal') },
    { modalId: 'studentFeedbackModal', cardId: 'studentFeedbackCard', close: () => window.__INONU_FEEDBACK__?.close() },
    { modalId: 'pdfArchiveModal', cardId: 'pdfArchiveCard', close: () => window.__INONU_PDF_ARCHIVE__?.close() },
    { modalId: 'aiAssistantModal', cardId: 'aiAssistantCard', close: () => window.__INONU_AI_ASSISTANT__?.close() },
    { modalId: 'studyRoomsModal', cardId: 'studyRoomsCard', close: () => window.__INONU_STUDY_ROOMS__?.close() },
  ];

  // Bind immediately for static DOM modals, and retry once on next frame for dynamically mounted module modals
  specs.forEach(attachSwipeToDismissSheet);
  window.setTimeout(() => specs.forEach(attachSwipeToDismissSheet), 250);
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
  let activePane: 'main' | 'admin' = 'main';
  let adminBusy = false;
  let peekAnim: Animation | null = null;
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
      activeOriginEl.classList.remove('ios-ctx-source-lifted');
      activeOriginEl = null;
    }
    activeOriginRect = null;
  };

  const computeFlipDelta = (targetRect: DOMRect, baseRect: DOMRect) => {
    const dx = targetRect.left + targetRect.width / 2 - (baseRect.left + baseRect.width / 2);
    const dy = targetRect.top + targetRect.height / 2 - (baseRect.top + baseRect.height / 2);
    const sx = Math.max(0.55, Math.min(1.25, targetRect.width / Math.max(1, baseRect.width)));
    const sy = Math.max(0.55, Math.min(1.25, targetRect.height / Math.max(1, baseRect.height)));
    return { dx, dy, sx, sy };
  };

  const finalizeClose = () => {
    if (ctxCloseTimer) {
      window.clearTimeout(ctxCloseTimer);
      ctxCloseTimer = 0;
    }
    if (ctxOpen) return;
    releaseOriginCard();
    overlay.classList.add('hidden');
    cancelCtxAnimations();
    stackEl.style.removeProperty('width');
    backdropEl.style.removeProperty('opacity');
    datePillEl.style.removeProperty('transform');
    datePillEl.style.removeProperty('opacity');
    peekCardEl.style.removeProperty('transition');
    peekCardEl.style.removeProperty('transform');
    peekCardEl.style.removeProperty('opacity');
    menuEl.style.removeProperty('transform');
    menuEl.style.removeProperty('opacity');
    peekCardEl.classList.remove('slot-card-cancelled', 'slot-card-dimmed', 'slot-card-secondary', 'ring-2', 'ring-blue-500/50');
    getBridge()?.syncModalScrollLock();
  };

  const close = (instant = false) => {
    if (!ctxOpen) return;
    ctxOpen = false;
    activePane = 'main';
    adminBusy = false;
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

    cancelCtxAnimations();

    // Resting layout rect of peekCardEl (with transform reset)
    const restingRect = peekCardEl.getBoundingClientRect();
    const startFlip = computeFlipDelta(currentPeekRect, restingRect);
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

    const closeDuration = 400;

    backdropAnim = backdropEl.animate(
      [{ opacity: currentBackdropOpacity }, { opacity: 0 }],
      {
        duration: 380,
        easing: 'cubic-bezier(0.33, 1, 0.68, 1)',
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
          duration: 220,
          easing: 'cubic-bezier(0.28, 0.84, 0.42, 1)',
          fill: 'forwards',
        }
      );
    }

    menuAnim = menuEl.animate(
      [
        { opacity: currentMenuOpacity, transform: startMenuTransform },
        { opacity: 0, transform: 'translate3d(0, -14px, 0) scale(0.92)' },
      ],
      {
        duration: 240,
        easing: 'cubic-bezier(0.28, 0.84, 0.42, 1)',
        fill: 'forwards',
      }
    );

    if (hasValidDest && destRect) {
      const endFlip = computeFlipDelta(destRect, restingRect);
      const endTransform = `translate3d(${endFlip.dx.toFixed(2)}px, ${endFlip.dy.toFixed(2)}px, 0) scale(${endFlip.sx.toFixed(4)}, ${endFlip.sy.toFixed(4)})`;

      // Smoothly match dimmed/secondary origin card look during the return glide so the final handoff is invisible
      if (activeOriginEl && activeOriginEl.isConnected) {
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

      // Smoothly glide and shrink peekCardEl directly back into the exact slot rect in one continuous motion
      peekAnim = peekCardEl.animate(
        [
          { transform: startTransform, opacity: 1 },
          { transform: endTransform, opacity: 1 },
        ],
        {
          duration: closeDuration,
          easing: 'cubic-bezier(0.28, 0.84, 0.42, 1)',
          fill: 'forwards',
        }
      );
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

    rows.push({
      action: 'share',
      label: isEn ? 'Share Lesson' : 'Paylaş',
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 12v7a2 2 0 002 2h12a2 2 0 002-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>',
      iconTone: 'text-emerald-600 dark:text-emerald-400',
    });

    rows.push({
      action: 'ask-ai',
      label: isEn ? 'Ask AI About Lesson' : 'Yapay Zekaya Sor',
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"/></svg>',
      iconTone: 'text-indigo-600 dark:text-indigo-400',
    });

    if (isAdmin && bridge.runAdminSlotQuickAction) {
      rows.push({
        action: 'admin-subpane',
        label: isEn ? 'Admin Quick Actions' : 'Yönetici İşlemleri',
        labelTone: 'text-amber-600 dark:text-amber-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>',
        iconTone: 'text-amber-600 dark:text-amber-400',
        dividerBefore: true,
      });
    }

    const animClass = animDir === 'left' ? ' ios-ctx-pane-in-left' : animDir === 'right' ? ' ios-ctx-pane-in-right' : '';
    menuEl.innerHTML = `<div class="ios-ctx-pane${animClass}">${renderRowsHtml(rows, isEn)}</div>`;
  };

  const renderSlotAdminPane = (slot: BridgeScheduleSlot) => {
    const bridge = getBridge();
    if (!bridge) return;
    activePane = 'admin';
    const isEn = bridge.getState().lang === 'en';
    const cancelInfo = bridge.getSlotAdminCancelInfo ? bridge.getSlotAdminCancelInfo(slot) : { isCancelled: false, reason: '' };
    const isCancelled = cancelInfo.isCancelled;

    const headerBarHtml = `
      <div class="ios-ctx-subhead">
        <button type="button" data-ios-ctx-action="admin-back" class="ios-ctx-back-btn">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>
          <span>${isEn ? 'Back' : 'Geri'}</span>
        </button>
        <span class="ios-ctx-subhead-title">${isEn ? 'Admin Actions' : 'Yönetici İşlemleri'}</span>
      </div>
    `;

    const reasonInputHtml = !isCancelled
      ? `
        <div class="px-3 pt-2.5 pb-2 border-b border-slate-200/50 dark:border-slate-800/70">
          <input id="iosCtxAdminReasonInput" type="text" maxlength="200" value="${escapeHtml(cancelInfo.reason || '')}" placeholder="${isEn ? 'Cancellation note (optional)...' : 'İptal notu (opsiyonel)...'}" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40" />
        </div>
      `
      : '';

    const adminRows: CtxActionRow[] = [
      {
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
      },
      {
        action: 'admin-override',
        label: isEn ? 'Change Time / Hall' : 'Saat / Amfi Değiştir',
        labelTone: 'text-amber-600 dark:text-amber-400',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>',
        iconTone: 'text-amber-600 dark:text-amber-400',
      },
      {
        action: 'admin-add-pdf',
        label: isEn ? 'Add PDF to This Lesson' : 'Bu Derse PDF Ekle',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>',
        iconTone: 'text-slate-600 dark:text-slate-300',
      },
      {
        action: 'admin-announce',
        label: isEn ? 'Post Announcement for Lesson' : 'Bu Ders İçin Duyuru Geç',
        icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"/></svg>',
        iconTone: 'text-slate-600 dark:text-slate-300',
      },
    ];

    menuEl.innerHTML = `<div class="ios-ctx-pane ios-ctx-pane-in-right">${headerBarHtml}${reasonInputHtml}${renderRowsHtml(adminRows, isEn)}</div>`;
  };

  const revealOverlay = (originEl?: HTMLElement | null, matchOriginWidth = false) => {
    if (ctxCloseTimer) {
      window.clearTimeout(ctxCloseTimer);
      ctxCloseTimer = 0;
    }
    cancelCtxAnimations();
    releaseOriginCard();

    stackEl.style.removeProperty('width');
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

    if (originEl && measuredOrigin && matchOriginWidth) {
      const exactWidth = originEl.offsetWidth > 0 ? originEl.offsetWidth : measuredOrigin.width;
      stackEl.style.width = `${exactWidth.toFixed(1)}px`;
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
        duration: 420,
        easing: 'cubic-bezier(0.25, 0.88, 0.25, 1)',
        fill: 'both',
      }
    );

    if (measuredOrigin) {
      const flip = computeFlipDelta(measuredOrigin, targetRect);
      const fromTransform = `translate3d(${flip.dx.toFixed(2)}px, ${flip.dy.toFixed(2)}px, 0) scale(${flip.sx.toFixed(4)}, ${flip.sy.toFixed(4)})`;
      peekAnim = peekCardEl.animate(
        [
          { transform: fromTransform, opacity: 1 },
          { transform: 'translate3d(0, 0, 0) scale(1.025, 1.025)', opacity: 1 },
        ],
        {
          duration: 500,
          easing: 'cubic-bezier(0.25, 0.88, 0.25, 1)',
          fill: 'both',
        }
      );
    } else {
      peekAnim = peekCardEl.animate(
        [
          { transform: 'translate3d(0, 14px, 0) scale(0.92, 0.92)', opacity: 0 },
          { transform: 'translate3d(0, 0, 0) scale(1.02, 1.02)', opacity: 1 },
        ],
        {
          duration: 480,
          easing: 'cubic-bezier(0.25, 0.88, 0.25, 1)',
          fill: 'both',
        }
      );
    }

    if (!datePillEl.classList.contains('hidden')) {
      datePillAnim = datePillEl.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 10px, 0) scale(0.92)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        {
          duration: 420,
          delay: 80,
          easing: 'cubic-bezier(0.25, 0.88, 0.25, 1)',
          fill: 'both',
        }
      );
    }

    menuAnim = menuEl.animate(
      [
        { opacity: 0, transform: 'translate3d(0, -14px, 0) scale(0.90)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      {
        duration: 460,
        delay: 70,
        easing: 'cubic-bezier(0.25, 0.88, 0.25, 1)',
        fill: 'both',
      }
    );
  };

  const openSlot = (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => {
    const bridge = getBridge();
    if (!bridge || bridge.isSiteLocked() || !slot) return;

    activeCtxSlot = slot;
    activeCtxFood = null;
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
        originEl.classList.contains('ring-2') ? 'ring-2 ring-blue-500/50' : '',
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
                  ? 'bg-indigo-500'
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
                  ? 'text-indigo-600 dark:text-indigo-400'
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
    revealOverlay(originEl, true);
  };

  const openFood = (dish: BridgeFoodDish, originEl?: HTMLElement | null) => {
    const bridge = getBridge();
    if (!bridge || bridge.isSiteLocked() || !dish) return;

    activeCtxFood = dish;
    activeCtxSlot = null;
    activePane = 'main';
    ctxOpen = true;

    datePillEl.innerHTML = '';
    datePillEl.classList.add('hidden');

    const isEn = bridge.getState().lang === 'en';
    const hasPhoto = Boolean(dish.hasPhoto && dish.imageUrl);
    const metaLabel = [dish.dateLabel || dish.isoDate, dish.foodTypeLabel || (isEn ? 'Cafeteria Menu' : 'Yemekhane Menüsü')]
      .filter(Boolean)
      .join(' • ');

    peekCardEl.className = 'ios-ctx-peek ios-ctx-peek-food-card ios-glass p-3.5 rounded-2xl';
    peekCardEl.innerHTML = `
      <div class="ios-ctx-peek-food">
        ${
          hasPhoto
            ? `<div class="ios-ctx-food-photo-wrap"><img src="${escapeHtml(dish.imageUrl || '')}" alt="${escapeHtml(dish.title)}" class="ios-ctx-food-photo" /></div>`
            : ''
        }
        <div class="${hasPhoto ? 'pt-3' : ''}">
          <span class="block text-[10.5px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">${escapeHtml(metaLabel)}</span>
          <div class="flex items-start justify-between gap-2 mt-0.5">
            <h3 id="iosCtxTitle" class="text-sm sm:text-[15px] font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(dish.title)}</h3>
            ${
              dish.calories
                ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10.5px] font-bold tabular-nums shrink-0">${escapeHtml(dish.calories)}</span>`
                : ''
            }
          </div>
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

    rows.push({
      action: 'food-ai',
      label: isEn ? 'Ask AI Nutrition Info' : "Besin Değerini AI'a Sor",
      icon: '<svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"/></svg>',
      iconTone: 'text-indigo-600 dark:text-indigo-400',
    });

    menuEl.innerHTML = `<div class="ios-ctx-pane">${renderRowsHtml(rows, isEn)}</div>`;
    revealOverlay(originEl);
  };

  overlay.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t === overlay || t === backdropEl || t?.classList.contains('ios-ctx-stack')) close();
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

    // Seamless in-place sub-pane switching for Admin Quick Actions
    if (action === 'admin-subpane' && slot) {
      bridge.triggerHaptic('selection');
      renderSlotAdminPane(slot);
      return;
    }
    if (action === 'admin-back' && slot) {
      bridge.triggerHaptic('selection');
      renderSlotMainPane(slot, 'left');
      return;
    }

    if (slot) {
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
      if (action === 'admin-override' || action === 'admin-add-pdf' || action === 'admin-announce') {
        const mapped = action === 'admin-override' ? 'override' : action === 'admin-add-pdf' ? 'add-pdf' : 'announce';
        close(true);
        bridge.triggerHaptic('selection');
        await bridge.runAdminSlotQuickAction?.(slot, mapped);
        return;
      }

      const usesSharedLaunch = action === 'note' || action === 'pdfs' || action === 'instructor';
      close(usesSharedLaunch);
      bridge.triggerHaptic('selection');

      if (action === 'note') {
        bridge.openNoteModalForSlot(slot, originEl);
      } else if (action === 'pdfs') {
        const opened = bridge.openLessonPdfsForSlot(slot, originEl);
        if (!opened) {
          window.__INONU_PDF_ARCHIVE__?.open(originEl);
        }
      } else if (action === 'instructor' && slot.instructor) {
        bridge.openInstructorModalByName(slot.instructor, originEl);
      } else if (action === 'ask-ai') {
        const prompt = isEn
          ? `Summarize key medical concepts for the lesson "${slot.title}"${slot.instructor ? ` by ${slot.instructor}` : ''}.`
          : `"${slot.title}"${slot.instructor ? ` (${slot.instructor})` : ''} dersinin temel kavramlarını özetler misin?`;
        window.__INONU_AI_ASSISTANT__?.ask(prompt);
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
      const shareText = [
        dish.dateLabel || dish.isoDate,
        `${dish.title}${dish.calories ? ` (${dish.calories})` : ''}`,
        isEn ? 'İnönü University Cafeteria Menu' : 'İnönü Üniversitesi Yemekhane Menüsü',
      ]
        .filter(Boolean)
        .join('\n');

      close(action === 'food-photo');
      bridge.triggerHaptic('selection');

      if (action === 'food-photo') {
        bridge.openFoodPhotoForDish?.(dish, originEl);
      } else if (action === 'food-share') {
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
      } else if (action === 'food-ai') {
        const prompt = isEn
          ? `Give a brief nutrition breakdown (protein, carbs, fat, study energy) for "${dish.title}"${dish.calories ? ` (${dish.calories})` : ''}.`
          : `"${dish.title}"${dish.calories ? ` (${dish.calories})` : ''} yemeğinin yaklaşık protein/karbonhidrat/yağ dengesini ve ders çalışma enerjisi açısından kısa değerlendirmesini yazar mısın?`;
        window.__INONU_AI_ASSISTANT__?.ask(prompt);
      }
    }
  });

  const smartClose = () => {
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
  };
}
