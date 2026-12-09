import { getBridge } from './bridge.ts';

export interface SharedElementOptions {
  originEl?: HTMLElement | null;
  backdropEl?: HTMLElement | null;
  durationMs?: number;
  isFullscreen?: boolean;
  uniformScale?: boolean;
}

interface StoredOrigin {
  originEl: HTMLElement | null;
  fallbackRect: DOMRect;
  isFullscreen: boolean;
  uniformScale: boolean;
}

export interface InonuFxApi {
  rollText: (el: HTMLElement | null, nextText: string) => void;
  openSharedElement: (
    modal: HTMLElement | null,
    card: HTMLElement | null,
    opts?: SharedElementOptions,
    onOpened?: () => void
  ) => boolean;
  closeSharedElement: (
    modal: HTMLElement | null,
    card: HTMLElement | null,
    onClosed?: () => void
  ) => boolean;
  clearSharedOrigin: (modal: HTMLElement | null) => void;
  registerScrollCards: (root?: ParentNode) => void;
  triggerSpecularSweep: (el: HTMLElement | null) => void;
  triggerTabIconMorph: (btn: HTMLElement | null) => void;
}

declare global {
  interface Window {
    __INONU_FX__?: InonuFxApi;
  }
}

const TAB_ORDER = ['daily', 'weekly', 'search', 'info', 'food'] as const;
const sharedOriginMap = new WeakMap<HTMLElement, StoredOrigin>();
const sharedCloseTimers = new WeakMap<HTMLElement, number>();
let initialized = false;

function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/* ==================== 1. SLOT-MACHINE DIGIT ROLLER ==================== */
function parseNumericDirection(prev: string, next: string): 'up' | 'down' {
  const prevNums = prev.match(/-?\d+(?:[.,]\d+)?/g);
  const nextNums = next.match(/-?\d+(?:[.,]\d+)?/g);
  if (prevNums && nextNums && prevNums.length > 0 && nextNums.length > 0) {
    const a = parseFloat(prevNums[0].replace(',', '.'));
    const b = parseFloat(nextNums[0].replace(',', '.'));
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) {
      return b > a ? 'up' : 'down';
    }
  }
  return 'up';
}

export function rollText(el: HTMLElement | null, nextText: string): void {
  if (!el) return;
  const cleanNext = String(nextText ?? '');
  const prevText = el.dataset.fxRaw ?? el.textContent ?? '';

  if (prevText === cleanNext) {
    el.dataset.fxRaw = cleanNext;
    return;
  }

  // First population or reduced motion: set immediately with no distracting jump
  if (!el.dataset.fxInit || prefersReducedMotion()) {
    el.textContent = cleanNext;
    el.dataset.fxRaw = cleanNext;
    el.dataset.fxInit = '1';
    return;
  }

  const dir = parseNumericDirection(prevText, cleanNext);
  const prevChars = Array.from(prevText);
  const nextChars = Array.from(cleanNext);
  const offsetDelta = nextChars.length - prevChars.length;

  let animatedCount = 0;
  const frag = document.createDocumentFragment();
  el.classList.add('fx-roll-host');

  for (let i = 0; i < nextChars.length; i += 1) {
    const ch = nextChars[i];
    const prevIdx = i - offsetDelta;
    const prevCh = prevIdx >= 0 && prevIdx < prevChars.length ? prevChars[prevIdx] : '';

    if (/[0-9]/.test(ch) && prevCh !== ch) {
      const span = document.createElement('span');
      span.className = 'fx-digit-cell';
      span.textContent = ch;
      span.setAttribute('data-prev', /[0-9]/.test(prevCh) ? prevCh : ch);
      span.classList.add(dir === 'up' ? 'is-roll-up' : 'is-roll-down');
      span.style.setProperty('--fx-roll-delay', `${Math.min(animatedCount, 6) * 18}ms`);
      animatedCount += 1;
      frag.appendChild(span);
    } else {
      frag.appendChild(document.createTextNode(ch));
    }
  }

  if (animatedCount === 0) {
    el.textContent = cleanNext;
    el.dataset.fxRaw = cleanNext;
    el.dataset.fxInit = '1';
    return;
  }

  el.innerHTML = '';
  el.appendChild(frag);
  el.dataset.fxRaw = cleanNext;
  el.dataset.fxInit = '1';

  const prevTimer = Number(el.dataset.fxCleanTimer || '0');
  if (prevTimer) window.clearTimeout(prevTimer);
  const cleanTimer = window.setTimeout(() => {
    if (el.dataset.fxRaw === cleanNext) {
      el.textContent = cleanNext;
    }
    delete el.dataset.fxCleanTimer;
  }, 460);
  el.dataset.fxCleanTimer = String(cleanTimer);
}

/* ==================== 2. SHARED ELEMENT (FLIP) TRANSITIONS ==================== */
function getLiveOriginRect(stored: StoredOrigin): DOMRect {
  const el = stored.originEl;
  if (el && el.isConnected) {
    const r = el.getBoundingClientRect();
    if (r.width > 8 && r.height > 8 && r.bottom > -40 && r.top < window.innerHeight + 40) {
      return r;
    }
  }
  return stored.fallbackRect;
}

export function openSharedElement(
  modal: HTMLElement | null,
  card: HTMLElement | null,
  opts?: SharedElementOptions,
  onOpened?: () => void
): boolean {
  if (!modal || !card) return false;
  const originEl = opts?.originEl || null;
  if (!originEl || prefersReducedMotion()) return false;

  const firstRect = originEl.getBoundingClientRect();
  if (firstRect.width < 12 || firstRect.height < 12) return false;

  const pendingClose = sharedCloseTimers.get(modal);
  if (pendingClose) {
    window.clearTimeout(pendingClose);
    sharedCloseTimers.delete(modal);
  }

  const isFullscreen = Boolean(opts?.isFullscreen);
  const uniformScale = Boolean(opts?.uniformScale);
  sharedOriginMap.set(modal, {
    originEl,
    fallbackRect: firstRect,
    isFullscreen,
    uniformScale,
  });

  const duration = opts?.durationMs || 340;
  const spring = 'cubic-bezier(0.32, 0.72, 0, 1)';

  // Reveal container cleanly without default center-zoom animation
  modal.style.removeProperty('opacity');
  modal.style.removeProperty('transition');
  modal.style.removeProperty('background-color');
  modal.classList.remove('hidden', 'modal-backdrop-out', 'modal-backdrop-in');
  modal.setAttribute('aria-hidden', 'false');

  card.classList.remove('modal-card-in', 'modal-card-out', 'is-sheet-dragging', 'is-sheet-snapping', 'is-sheet-dismissing');
  card.style.animation = 'none';
  card.style.transition = 'none';
  card.style.transform = 'none';
  card.style.opacity = '1';

  const lastRect = card.getBoundingClientRect();
  if (lastRect.width < 16 || lastRect.height < 16) return false;

  const dx = firstRect.left + firstRect.width / 2 - (lastRect.left + lastRect.width / 2);
  const dy = firstRect.top + firstRect.height / 2 - (lastRect.top + lastRect.height / 2);
  const rawSx = Math.max(0.18, Math.min(1.05, firstRect.width / lastRect.width));
  const rawSy = Math.max(0.18, Math.min(1.05, firstRect.height / lastRect.height));
  const sx = uniformScale ? Math.max(0.28, Math.min(rawSx, rawSy)) : rawSx;
  const sy = uniformScale ? sx : rawSy;

  // Initial FLIP inverted state
  modal.style.transition = 'none';
  modal.style.opacity = '0';
  card.style.transformOrigin = 'center center';
  card.style.willChange = 'transform, opacity, border-radius';
  card.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
  card.style.opacity = '0.78';
  if (isFullscreen) {
    card.style.borderRadius = '24px';
  }

  // Force layout before playing forward
  void card.offsetWidth;

  requestAnimationFrame(() => {
    modal.classList.add('is-open');
    modal.style.transition = `opacity ${Math.round(duration * 0.78)}ms ease`;
    modal.style.opacity = '1';

    card.style.transition = `transform ${duration}ms ${spring}, opacity ${Math.round(duration * 0.65)}ms ease, border-radius ${duration}ms ${spring}`;
    card.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
    card.style.opacity = '1';
    if (isFullscreen) {
      card.style.borderRadius = '0px';
    }

    window.setTimeout(() => {
      card.style.removeProperty('animation');
      card.style.removeProperty('transition');
      card.style.removeProperty('transform');
      card.style.removeProperty('transform-origin');
      card.style.removeProperty('will-change');
      card.style.removeProperty('opacity');
      if (isFullscreen) card.style.removeProperty('border-radius');
      modal.style.removeProperty('transition');
      modal.style.removeProperty('opacity');
      onOpened?.();
    }, duration + 30);
  });

  return true;
}

export function clearSharedOrigin(modal: HTMLElement | null): void {
  if (!modal) return;
  sharedOriginMap.delete(modal);
  const prevTimer = sharedCloseTimers.get(modal);
  if (prevTimer) {
    window.clearTimeout(prevTimer);
    sharedCloseTimers.delete(modal);
  }
}

export function closeSharedElement(
  modal: HTMLElement | null,
  card: HTMLElement | null,
  onClosed?: () => void
): boolean {
  if (!modal || !card || modal.classList.contains('hidden')) {
    clearSharedOrigin(modal);
    return false;
  }
  const stored = sharedOriginMap.get(modal);
  if (!stored || prefersReducedMotion()) return false;
  if (card.classList.contains('is-sheet-dismissing')) {
    clearSharedOrigin(modal);
    return false;
  }

  const targetRect = getLiveOriginRect(stored);
  const currentRect = card.getBoundingClientRect();
  if (currentRect.width < 16 || currentRect.height < 16) {
    sharedOriginMap.delete(modal);
    return false;
  }

  const prevTimer = sharedCloseTimers.get(modal);
  if (prevTimer) window.clearTimeout(prevTimer);

  const dx = targetRect.left + targetRect.width / 2 - (currentRect.left + currentRect.width / 2);
  const dy = targetRect.top + targetRect.height / 2 - (currentRect.top + currentRect.height / 2);
  const rawSx = Math.max(0.16, Math.min(1, targetRect.width / currentRect.width));
  const rawSy = Math.max(0.16, Math.min(1, targetRect.height / currentRect.height));
  const sx = stored.uniformScale ? Math.max(0.28, Math.min(rawSx, rawSy)) : rawSx;
  const sy = stored.uniformScale ? sx : rawSy;
  const duration = stored.uniformScale ? 280 : 250;
  const spring = 'cubic-bezier(0.22, 1, 0.36, 1)';

  card.classList.remove('modal-card-in', 'modal-card-out');
  card.style.animation = 'none';
  card.style.transformOrigin = 'center center';
  card.style.willChange = 'transform, opacity, border-radius';
  card.style.transition = `transform ${duration}ms ${spring}, opacity ${Math.round(duration * 0.8)}ms ease, border-radius ${duration}ms ${spring}`;

  modal.style.transition = `opacity ${duration}ms ease`;

  requestAnimationFrame(() => {
    modal.classList.remove('is-open', 'modal-backdrop-in');
    modal.style.opacity = '0';
    card.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    card.style.opacity = '0';
    if (stored.isFullscreen) {
      card.style.borderRadius = '24px';
    }
  });

  const timer = window.setTimeout(() => {
    sharedCloseTimers.delete(modal);
    sharedOriginMap.delete(modal);
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
    modal.style.removeProperty('transition');
    modal.style.removeProperty('opacity');
    card.style.removeProperty('animation');
    card.style.removeProperty('transition');
    card.style.removeProperty('transform');
    card.style.removeProperty('transform-origin');
    card.style.removeProperty('will-change');
    card.style.removeProperty('opacity');
    card.style.removeProperty('border-radius');
    onClosed?.();
  }, duration + 25);

  sharedCloseTimers.set(modal, timer);
  return true;
}

/* ==================== 3. EDGE-SWIPE HORIZONTAL TAB PAGER ==================== */
function initEdgeSwipePager(): void {
  const mainEl = document.getElementById('appMain');
  if (!mainEl) return;

  let hintLeft = document.getElementById('edgeSwipeHintLeft');
  let hintRight = document.getElementById('edgeSwipeHintRight');
  if (!hintLeft) {
    hintLeft = document.createElement('div');
    hintLeft.id = 'edgeSwipeHintLeft';
    hintLeft.className = 'edge-swipe-hint is-left';
    hintLeft.setAttribute('aria-hidden', 'true');
    hintLeft.innerHTML = '<span></span>';
    document.body.appendChild(hintLeft);
  }
  if (!hintRight) {
    hintRight = document.createElement('div');
    hintRight.id = 'edgeSwipeHintRight';
    hintRight.className = 'edge-swipe-hint is-right';
    hintRight.setAttribute('aria-hidden', 'true');
    hintRight.innerHTML = '<span></span>';
    document.body.appendChild(hintRight);
  }

  const TAB_LABELS_TR: Record<string, string> = {
    daily: 'Bugün',
    weekly: 'Hafta',
    search: 'Arama',
    info: 'Sınav',
    food: 'Yemekhane',
  };
  const TAB_LABELS_EN: Record<string, string> = {
    daily: 'Today',
    weekly: 'Week',
    search: 'Search',
    info: 'Exams',
    food: 'Dining',
  };

  let tracking = false;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let lastDx = 0;
  let activeTabIdx = 0;
  let activeViewEl: HTMLElement | null = null;
  let dragRaf = 0;

  const getActiveViewSection = (tab: string): HTMLElement | null =>
    document.getElementById('view' + tab.charAt(0).toUpperCase() + tab.slice(1));

  const hasHorizontalScrollAncestor = (target: HTMLElement | null): boolean => {
    let node: HTMLElement | null = target;
    while (node && node !== mainEl && node !== document.body) {
      if (node.hasAttribute('data-no-tab-swipe')) return true;
      const cls = node.className || '';
      if (typeof cls === 'string' && (cls.includes('overflow-x-auto') || cls.includes('snap-x'))) {
        if (node.scrollWidth > node.clientWidth + 6) return true;
      }
      node = node.parentElement;
    }
    return false;
  };

  const resetVisuals = (snapBack: boolean) => {
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    if (hintLeft) {
      hintLeft.classList.remove('is-visible', 'is-ready');
      hintLeft.style.removeProperty('--hint-p');
    }
    if (hintRight) {
      hintRight.classList.remove('is-visible', 'is-ready');
      hintRight.style.removeProperty('--hint-p');
    }

    const viewEl = activeViewEl;
    if (viewEl) {
      if (snapBack) {
        viewEl.style.transition = 'transform 0.28s cubic-bezier(0.32, 0.72, 0, 1)';
        viewEl.style.transform = 'translate3d(0, 0, 0)';
        window.setTimeout(() => {
          viewEl.style.removeProperty('transition');
          viewEl.style.removeProperty('transform');
          viewEl.style.removeProperty('will-change');
        }, 300);
      } else {
        viewEl.style.removeProperty('transition');
        viewEl.style.removeProperty('transform');
        viewEl.style.removeProperty('will-change');
      }
    }

    // Restore dock pill to active tab smoothly if snapped back
    if (snapBack) {
      const pill = document.getElementById('tabIndicatorPill');
      if (pill) {
        pill.style.transition = 'transform 0.34s cubic-bezier(0.32, 0.72, 0, 1)';
        pill.style.transform = `translate3d(${activeTabIdx * 100}%, 0, 0)`;
      }
    }
  };

  const flushDrag = () => {
    dragRaf = 0;
    if (!dragging || !activeViewEl) return;

    const vw = Math.max(320, window.innerWidth);
    const goingPrev = lastDx > 0;
    const goingNext = lastDx < 0;
    const hasPrev = activeTabIdx > 0;
    const hasNext = activeTabIdx < TAB_ORDER.length - 1;
    const isBlockedEdge = (goingPrev && !hasPrev) || (goingNext && !hasNext);

    const visualDx = isBlockedEdge
      ? Math.sign(lastDx) * Math.min(34, Math.abs(lastDx) * 0.22)
      : Math.sign(lastDx) * Math.min(vw * 0.34, Math.abs(lastDx) * 0.56);

    activeViewEl.style.transform = `translate3d(${visualDx.toFixed(1)}px, 0, 0)`;

    // Glide bottom dock indicator pill in sync with finger
    const pill = document.getElementById('tabIndicatorPill');
    if (pill && !isBlockedEdge) {
      const norm = Math.max(-0.85, Math.min(0.85, -lastDx / (vw * 0.55)));
      const targetPct = Math.max(0, Math.min(400, (activeTabIdx + norm) * 100));
      pill.style.transition = 'none';
      pill.style.transform = `translate3d(${targetPct.toFixed(2)}%, 0, 0)`;
    }

    const threshold = Math.min(88, vw * 0.21);
    const progress = Math.min(1, Math.abs(lastDx) / threshold);
    const isEn = getBridge()?.getState().lang === 'en';
    const labels = isEn ? TAB_LABELS_EN : TAB_LABELS_TR;

    if (hintLeft) {
      const showL = goingPrev && hasPrev && Math.abs(lastDx) > 14;
      hintLeft.classList.toggle('is-visible', showL);
      hintLeft.classList.toggle('is-ready', showL && progress >= 1);
      if (showL) {
        const prevKey = TAB_ORDER[activeTabIdx - 1];
        const sp = hintLeft.querySelector('span');
        if (sp) sp.textContent = `‹ ${labels[prevKey]}`;
        hintLeft.style.setProperty('--hint-p', progress.toFixed(3));
      }
    }
    if (hintRight) {
      const showR = goingNext && hasNext && Math.abs(lastDx) > 14;
      hintRight.classList.toggle('is-visible', showR);
      hintRight.classList.toggle('is-ready', showR && progress >= 1);
      if (showR) {
        const nextKey = TAB_ORDER[activeTabIdx + 1];
        const sp = hintRight.querySelector('span');
        if (sp) sp.textContent = `${labels[nextKey]} ›`;
        hintRight.style.setProperty('--hint-p', progress.toFixed(3));
      }
    }
  };

  mainEl.addEventListener(
    'touchstart',
    (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      if (
        document.documentElement.classList.contains('modal-open') ||
        document.documentElement.classList.contains('site-locked-locked')
      ) {
        return;
      }
      const bridge = getBridge();
      if (!bridge || bridge.isSiteLocked()) return;

      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], .no-tab-swipe, [data-no-tab-swipe]')) {
        return;
      }

      const touch = e.touches[0];
      const x = touch.clientX;
      const vw = window.innerWidth;
      const isEdgeTouch = x <= 44 || x >= vw - 44;

      // Inside daily/food day-swipe carousels, only edge touches trigger tab switching
      // so center-screen horizontal swipes continue switching days smoothly!
      const inDayCarousel = Boolean(target?.closest('#dailyCarousel, #foodCarousel, #weekCarousel, #foodWeekCarousel'));
      if (inDayCarousel && !isEdgeTouch) return;
      if (!isEdgeTouch && hasHorizontalScrollAncestor(target)) return;

      const curTab = bridge.getState().activeTab;
      const idx = TAB_ORDER.indexOf(curTab as (typeof TAB_ORDER)[number]);
      if (idx < 0) return;

      tracking = true;
      dragging = false;
      startX = x;
      startY = touch.clientY;
      startTime = Date.now();
      lastDx = 0;
      activeTabIdx = idx;
      activeViewEl = getActiveViewSection(curTab);
    },
    { passive: true }
  );

  mainEl.addEventListener(
    'touchmove',
    (e) => {
      if (!tracking || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!dragging) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dy) * 1.15 > Math.abs(dx)) {
          tracking = false;
          return;
        }
        dragging = true;
        if (activeViewEl) {
          activeViewEl.style.willChange = 'transform';
          activeViewEl.style.transition = 'none';
        }
      }

      lastDx = dx;
      if (e.cancelable) e.preventDefault();
      if (!dragRaf) dragRaf = requestAnimationFrame(flushDrag);
    },
    { passive: false }
  );

  const finishSwipe = () => {
    if (!tracking && !dragging) return;
    const wasDragging = dragging;
    tracking = false;
    dragging = false;
    if (!wasDragging) return;

    const vw = Math.max(320, window.innerWidth);
    const elapsed = Math.max(1, Date.now() - startTime);
    const velocity = Math.abs(lastDx) / elapsed;
    const threshold = Math.min(88, vw * 0.21);
    const shouldSwitch = Math.abs(lastDx) >= threshold || (Math.abs(lastDx) >= 34 && velocity >= 0.42);

    const nextIdx = lastDx < 0 ? activeTabIdx + 1 : activeTabIdx - 1;
    if (shouldSwitch && nextIdx >= 0 && nextIdx < TAB_ORDER.length) {
      resetVisuals(false);
      const nextTab = TAB_ORDER[nextIdx];
      const bridge = getBridge();
      bridge?.triggerHaptic('selection');
      bridge?.switchTab(nextTab);
    } else {
      resetVisuals(true);
    }
  };

  mainEl.addEventListener('touchend', finishSwipe, { passive: true });
  mainEl.addEventListener('touchcancel', finishSwipe, { passive: true });
}

/* ==================== 4. LIQUID SPECULAR SHINE ON CTA BUTTONS ==================== */
const SPECULAR_SELECTOR =
  '.ios-specular-cta, .vibrant-cta-btn, .vibrant-cta-emerald, .vibrant-cta-indigo, .vibrant-cta-amber, .vibrant-cta-sky, .sr-primary-btn, .sr-ctrl-btn.is-primary, #btnOpenPdfArchive, #btnOpenStudyRooms, #btnDailyDatePicker, #btnFoodDatePicker, #btnOpenGroupModal, #btnAuthActionDaily, #csBtnSave, #btnAuthSubmit';

export function triggerSpecularSweep(el: HTMLElement | null): void {
  if (!el || prefersReducedMotion()) return;
  el.classList.add('ios-specular-cta');
  el.classList.remove('is-specular-sweeping');
  void el.offsetWidth;
  el.classList.add('is-specular-sweeping');
  window.setTimeout(() => el.classList.remove('is-specular-sweeping'), 620);
}

function initLiquidSpecularButtons(): void {
  let holdTimer = 0;
  let activeBtn: HTMLElement | null = null;

  const updatePointerVars = (btn: HTMLElement, clientX: number, clientY: number) => {
    const r = btn.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const px = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
    const py = Math.max(0, Math.min(100, ((clientY - r.top) / r.height) * 100));
    btn.style.setProperty('--spec-x', `${px.toFixed(1)}%`);
    btn.style.setProperty('--spec-y', `${py.toFixed(1)}%`);
  };

  document.addEventListener(
    'pointerdown',
    (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>(SPECULAR_SELECTOR);
      if (!btn) return;
      btn.classList.add('ios-specular-cta', 'is-specular-active');
      updatePointerVars(btn, e.clientX, e.clientY);
      activeBtn = btn;
      if (holdTimer) window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        if (activeBtn === btn) triggerSpecularSweep(btn);
      }, 150);
    },
    { passive: true }
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      const card = (e.target as HTMLElement | null)?.closest<HTMLElement>('.ios-glass, .spotlight-card, .slot-tilt-card');
      if (card) {
        updatePointerVars(card, e.clientX, e.clientY);
      }
      if (!activeBtn) return;
      updatePointerVars(activeBtn, e.clientX, e.clientY);
    },
    { passive: true }
  );

  const clearHold = () => {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
    }
    if (activeBtn) {
      const btn = activeBtn;
      activeBtn = null;
      btn.classList.remove('is-specular-active');
      triggerSpecularSweep(btn);
    }
  };

  document.addEventListener('pointerup', clearHold, { passive: true });
  document.addEventListener('pointercancel', () => {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
    }
    if (activeBtn) {
      activeBtn.classList.remove('is-specular-active');
      activeBtn = null;
    }
  }, { passive: true });
}

/* ==================== 5. SCROLL-DRIVEN CARD PERSPECTIVE CLARITY ==================== */
let cardRevealObserver: IntersectionObserver | null = null;

export function registerScrollCards(root: ParentNode = document): void {
  if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') return;
  const revealEl = (el: HTMLElement) => {
    el.classList.remove('is-scroll-pending');
    el.classList.add('is-scroll-visible');
    cardRevealObserver?.unobserve(el);
    window.setTimeout(() => {
      if (!el.classList.contains('is-scroll-pending')) {
        el.classList.remove('ios-scroll-card', 'is-scroll-visible');
      }
    }, 440);
  };

  if (!cardRevealObserver) {
    cardRevealObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            revealEl(entry.target as HTMLElement);
          }
        }
      },
      { rootMargin: '80px 0px 40px 0px', threshold: 0.01 }
    );
  }

  const vh = window.innerHeight || 800;
  const candidates = root.querySelectorAll<HTMLElement>(
    '#dailySlotsContainer > .ios-glass, #weeklyDaysContainer > .ios-glass, #searchResultsContainer > .ios-glass, #searchResultsContainer .spotlight-card, #examsListContainer > .ios-glass, #foodMenuContainer .food-dish-interactive'
  );

  candidates.forEach((el) => {
    const isPending = el.classList.contains('is-scroll-pending');
    if (!isPending && el.dataset.fxScrollBound === '1') return;
    if (el.closest('section.hidden')) {
      if (isPending || el.classList.contains('ios-scroll-card')) {
        el.classList.remove('ios-scroll-card', 'is-scroll-pending', 'is-scroll-visible');
      }
      return;
    }
    const rect = el.getBoundingClientRect();
    if (isPending) {
      if (rect.height > 0 && rect.top <= vh + 40) {
        revealEl(el);
      }
      return;
    }
    el.dataset.fxScrollBound = '1';
    // Never hide cards that are already above, inside, or when user returned to a scrolled page position
    if ((window.scrollY || 0) > 20 || rect.top <= vh * 1.05 || rect.height === 0) return;
    el.classList.add('ios-scroll-card', 'is-scroll-pending');
    cardRevealObserver?.observe(el);
  });
}

function initScrollCardReveal(): void {
  if (prefersReducedMotion()) return;
  const mainEl = document.getElementById('appMain');
  if (!mainEl) return;

  let fullScanScheduled = false;
  let fullScanTimer = 0;
  const scheduleFullScan = () => {
    if (document.documentElement.classList.contains('modal-open')) return;
    if (fullScanScheduled) return;
    fullScanScheduled = true;
    if (fullScanTimer) window.clearTimeout(fullScanTimer);
    fullScanTimer = window.setTimeout(() => {
      fullScanTimer = 0;
      requestAnimationFrame(() => {
        fullScanScheduled = false;
        if (!document.documentElement.classList.contains('modal-open')) {
          registerScrollCards(mainEl);
        }
      });
    }, 60);
  };

  const revealAboveFoldImmediately = () => {
    const vh = window.innerHeight || 800;
    mainEl.querySelectorAll<HTMLElement>('.is-scroll-pending').forEach((el) => {
      if (el.closest('section.hidden')) return;
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 && rect.top <= vh + 60) {
        el.classList.remove('ios-scroll-card', 'is-scroll-pending', 'is-scroll-visible');
        cardRevealObserver?.unobserve(el);
      }
    });
  };

  let scrollScanScheduled = false;
  const schedulePendingRevealOnScroll = () => {
    if (scrollScanScheduled) return;
    const pending = mainEl.querySelectorAll<HTMLElement>('.is-scroll-pending');
    if (pending.length === 0) return;
    scrollScanScheduled = true;
    requestAnimationFrame(() => {
      scrollScanScheduled = false;
      const vh = window.innerHeight || 800;
      pending.forEach((el) => {
        if (!el.isConnected || !el.classList.contains('is-scroll-pending')) return;
        const rect = el.getBoundingClientRect();
        if (rect.height > 0 && rect.top <= vh + 40 && rect.bottom >= -40) {
          el.classList.remove('is-scroll-pending');
          el.classList.add('is-scroll-visible');
          cardRevealObserver?.unobserve(el);
          window.setTimeout(() => {
            if (!el.classList.contains('is-scroll-pending')) {
              el.classList.remove('ios-scroll-card', 'is-scroll-visible');
            }
          }, 440);
        }
      });
    });
  };

  const mo = new MutationObserver(scheduleFullScan);
  mo.observe(mainEl, { childList: true, subtree: true });
  window.addEventListener('inonu-ui-sync', scheduleFullScan);
  window.addEventListener('inonu-tab-changed', revealAboveFoldImmediately);
  window.addEventListener('scroll', schedulePendingRevealOnScroll, { passive: true });
  scheduleFullScan();
}

/* ==================== 6. 3D TILT / GYROSCOPE SPECULAR GLASS PARALLAX ==================== */
function initTiltSpecularParallax(): void {
  if (prefersReducedMotion()) return;

  const TARGET_SELECTOR = '.ios-tilt-glass';
  let curAngle = 132;
  let targetAngle = 132;
  let curGx = 50;
  let targetGx = 50;
  let curGy = 22;
  let targetGy = 22;
  let curStrength = 0.25;
  let targetStrength = 0.25;
  let rafId = 0;
  let gyroAttached = false;
  let iosPermissionAttempted = false;

  const applyTiltVars = () => {
    rafId = 0;
    if (document.hidden || document.documentElement.classList.contains('modal-open')) return;
    const nodes = document.querySelectorAll<HTMLElement>(TARGET_SELECTOR);
    if (nodes.length === 0) return;

    curAngle += (targetAngle - curAngle) * 0.14;
    curGx += (targetGx - curGx) * 0.14;
    curGy += (targetGy - curGy) * 0.14;
    curStrength += (targetStrength - curStrength) * 0.14;

    nodes.forEach((el) => {
      if (el.classList.contains('hidden')) return;
      el.style.setProperty('--tilt-angle', `${curAngle.toFixed(1)}deg`);
      el.style.setProperty('--tilt-gx', `${curGx.toFixed(1)}%`);
      el.style.setProperty('--tilt-gy', `${curGy.toFixed(1)}%`);
      el.style.setProperty('--tilt-strength', curStrength.toFixed(3));
    });

    const stillMoving =
      Math.abs(targetAngle - curAngle) > 0.25 ||
      Math.abs(targetGx - curGx) > 0.2 ||
      Math.abs(targetGy - curGy) > 0.2 ||
      Math.abs(targetStrength - curStrength) > 0.008;

    if (stillMoving) {
      rafId = requestAnimationFrame(applyTiltVars);
    }
  };

  const scheduleApply = () => {
    if (!rafId) rafId = requestAnimationFrame(applyTiltVars);
  };

  const handleOrientation = (ev: DeviceOrientationEvent) => {
    if (document.hidden) return;
    const gamma = typeof ev.gamma === 'number' ? ev.gamma : null;
    const beta = typeof ev.beta === 'number' ? ev.beta : null;
    if (gamma === null || beta === null) return;

    // Normalize comfortable hand-held tilt (gamma: -35..35, beta around 42deg)
    const nx = Math.max(-1, Math.min(1, gamma / 32));
    const ny = Math.max(-1, Math.min(1, (beta - 42) / 36));
    const mag = Math.min(1, Math.hypot(nx, ny));

    targetAngle = (Math.atan2(ny, nx) * 180) / Math.PI + 135;
    targetGx = 50 + nx * 36;
    targetGy = 28 + ny * 34;
    targetStrength = 0.22 + mag * 0.78;
    scheduleApply();
  };

  const attachGyro = () => {
    if (gyroAttached || typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return;
    gyroAttached = true;
    window.addEventListener('deviceorientation', handleOrientation, { passive: true });
  };

  // Android / browsers without explicit permission dialog: activate immediately
  const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    const requestOnceOnCardTap = (e: Event) => {
      if (iosPermissionAttempted) return;
      const target = e.target as HTMLElement | null;
      if (!target?.closest(TARGET_SELECTOR)) return;
      iosPermissionAttempted = true;
      try {
        if (sessionStorage.getItem('inonu_gyro_asked_v1') === '1') return;
        sessionStorage.setItem('inonu_gyro_asked_v1', '1');
      } catch {
        // ignore storage errors
      }
      DOE.requestPermission?.()
        .then((res) => {
          if (res === 'granted') attachGyro();
        })
        .catch(() => {
          // user declined or unsupported
        });
    };
    document.addEventListener('click', requestOnceOnCardTap, { passive: true });
  } else if (DOE) {
    attachGyro();
  }

  // Subtle pointer parallax on desktop / mouse devices
  if (window.matchMedia?.('(hover: hover)').matches) {
    document.addEventListener(
      'pointermove',
      (e) => {
        const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(TARGET_SELECTOR);
        if (!card) return;
        const r = card.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        const nx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
        targetAngle = (Math.atan2(ny, nx) * 180) / Math.PI + 135;
        targetGx = 50 + nx * 38;
        targetGy = 50 + ny * 38;
        targetStrength = 0.85;
        scheduleApply();
      },
      { passive: true }
    );
  }
}

/* ==================== 7. MICRO-KINETIC TAB ICON MORPH TRIGGER ==================== */
export function triggerTabIconMorph(btn: HTMLElement | null): void {
  if (!btn || prefersReducedMotion()) return;
  btn.classList.remove('is-icon-morph');
  void btn.offsetWidth;
  btn.classList.add('is-icon-morph');
  const prevTimer = Number(btn.dataset.fxIconTimer || '0');
  if (prevTimer) window.clearTimeout(prevTimer);
  const timer = window.setTimeout(() => {
    btn.classList.remove('is-icon-morph');
    delete btn.dataset.fxIconTimer;
  }, 1050);
  btn.dataset.fxIconTimer = String(timer);
}

export function initVisualEffects(): void {
  if (initialized) return;
  initialized = true;

  window.__INONU_FX__ = {
    rollText,
    openSharedElement,
    closeSharedElement,
    clearSharedOrigin,
    registerScrollCards,
    triggerSpecularSweep,
    triggerTabIconMorph,
  };

  initEdgeSwipePager();
  initLiquidSpecularButtons();
  initScrollCardReveal();
  initTiltSpecularParallax();
}
