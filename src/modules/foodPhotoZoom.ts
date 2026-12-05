export interface FoodPhotoZoomController {
  reset: (animate?: boolean) => void;
  setOpenState: (open: boolean) => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4.5;
const DOUBLE_TAP_SCALE = 2.4;

export function createFoodPhotoZoomController(
  modal: HTMLElement,
  stage: HTMLElement,
  img: HTMLImageElement,
  resetBtn: HTMLButtonElement | null,
  onRequestClose: (viaSwipe?: boolean) => void
): FoodPhotoZoomController {
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let isOpen = false;

  // Touch state
  let mode: 'none' | 'pan' | 'pinch' | 'dismiss' = 'none';
  let startX = 0;
  let startY = 0;
  let startTx = 0;
  let startTy = 0;
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartMidX = 0;
  let pinchStartMidY = 0;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let singleTapTimer = 0;
  let didMove = false;

  // Mouse pan state
  let mouseDown = false;
  let mouseStartX = 0;
  let mouseStartY = 0;
  let mouseStartTx = 0;
  let mouseStartTy = 0;
  let mouseMoved = false;

  const getStageCenter = () => {
    const r = stage.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, width: r.width, height: r.height };
  };

  const clampPan = (targetScale: number, targetTx: number, targetTy: number) => {
    const baseW = img.offsetWidth || img.clientWidth || 0;
    const baseH = img.offsetHeight || img.clientHeight || 0;
    const stageW = stage.clientWidth || window.innerWidth;
    const stageH = stage.clientHeight || window.innerHeight;
    const maxX = Math.max(0, (baseW * targetScale - stageW) / 2);
    const maxY = Math.max(0, (baseH * targetScale - stageH) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, targetTx)),
      y: Math.max(-maxY, Math.min(maxY, targetTy)),
    };
  };

  const syncUi = () => {
    const zoomed = scale > 1.04;
    modal.classList.toggle('is-zoomed', zoomed);
    if (zoomed) {
      modal.classList.remove('is-chrome-hidden');
    }
    if (resetBtn) {
      resetBtn.classList.toggle('hidden', !zoomed);
      if (zoomed) {
        resetBtn.textContent = `${scale.toFixed(1)}×`;
      }
    }
  };

  const applyTransform = (animate = false) => {
    img.style.transition = animate ? 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
    img.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
    syncUi();
  };

  const zoomAtPoint = (clientX: number, clientY: number, nextScale: number, animate = false) => {
    const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
    const { cx, cy } = getStageCenter();
    const relX = clientX - cx;
    const relY = clientY - cy;
    const ratio = clampedScale / Math.max(0.01, scale);
    const rawTx = relX - (relX - tx) * ratio;
    const rawTy = relY - (relY - ty) * ratio;
    const clamped = clampPan(clampedScale, rawTx, rawTy);
    scale = clampedScale;
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(animate);
  };

  const reset = (animate = false) => {
    scale = 1;
    tx = 0;
    ty = 0;
    mode = 'none';
    mouseDown = false;
    stage.classList.remove('is-dragging');
    modal.style.removeProperty('opacity');
    modal.classList.remove('is-chrome-hidden');
    applyTransform(animate);
  };

  const toggleDoubleTapZoom = (clientX: number, clientY: number) => {
    if (scale > 1.08) {
      reset(true);
    } else {
      zoomAtPoint(clientX, clientY, DOUBLE_TAP_SCALE, true);
    }
  };

  const getTouchDist = (t1: Touch, t2: Touch) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  // Block iOS Safari native page pinch-zoom everywhere inside the fullscreen modal
  const blockSafariGesture = (e: Event) => {
    if (!isOpen) return;
    e.preventDefault();
  };
  modal.addEventListener('gesturestart', blockSafariGesture, { passive: false });
  modal.addEventListener('gesturechange', blockSafariGesture, { passive: false });
  modal.addEventListener('gestureend', blockSafariGesture, { passive: false });
  modal.addEventListener(
    'touchmove',
    (e) => {
      if (!isOpen) return;
      if (e.touches.length >= 2) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  stage.addEventListener(
    'touchstart',
    (e) => {
      if (!isOpen) return;
      if (singleTapTimer) {
        window.clearTimeout(singleTapTimer);
        singleTapTimer = 0;
      }

      if (e.touches.length === 2) {
        e.preventDefault();
        mode = 'pinch';
        didMove = true;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const { cx, cy } = getStageCenter();
        pinchStartDist = Math.max(12, getTouchDist(t1, t2));
        pinchStartScale = scale;
        pinchStartMidX = (t1.clientX + t2.clientX) / 2 - cx;
        pinchStartMidY = (t1.clientY + t2.clientY) / 2 - cy;
        startTx = tx;
        startTy = ty;
        modal.style.removeProperty('opacity');
        img.style.transition = 'none';
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        startX = t.clientX;
        startY = t.clientY;
        startTx = tx;
        startTy = ty;
        didMove = false;
        mode = scale > 1.02 ? 'pan' : 'dismiss';
        img.style.transition = 'none';
      }
    },
    { passive: false }
  );

  stage.addEventListener(
    'touchmove',
    (e) => {
      if (!isOpen) return;

      if (mode === 'pinch' && e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.max(12, getTouchDist(t1, t2));
        const rawScale = pinchStartScale * (dist / pinchStartDist);
        let nextScale = rawScale;
        if (rawScale < MIN_SCALE) {
          nextScale = Math.max(0.84, MIN_SCALE - (MIN_SCALE - rawScale) * 0.28);
        } else if (rawScale > MAX_SCALE) {
          nextScale = Math.min(5.4, MAX_SCALE + (rawScale - MAX_SCALE) * 0.22);
        }

        const { cx, cy } = getStageCenter();
        const curMidX = (t1.clientX + t2.clientX) / 2 - cx;
        const curMidY = (t1.clientY + t2.clientY) / 2 - cy;
        const ratio = nextScale / Math.max(0.01, pinchStartScale);

        scale = nextScale;
        tx = curMidX - (pinchStartMidX - startTx) * ratio;
        ty = curMidY - (pinchStartMidY - startTy) * ratio;
        applyTransform(false);
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const dx = t.clientX - startX;
        const dy = t.clientY - startY;
        if (!didMove && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
          didMove = true;
        }

        if (mode === 'pan') {
          e.preventDefault();
          const clamped = clampPan(scale, startTx + dx, startTy + dy);
          // Slight soft rubber-band at edges
          const overX = startTx + dx - clamped.x;
          const overY = startTy + dy - clamped.y;
          tx = clamped.x + overX * 0.25;
          ty = clamped.y + overY * 0.25;
          applyTransform(false);
        } else if (mode === 'dismiss' && dy > 0 && Math.abs(dy) > Math.abs(dx) * 0.85) {
          e.preventDefault();
          tx = dx * 0.22;
          ty = dy;
          const progress = Math.min(1, dy / 300);
          modal.style.opacity = `${Math.max(0.35, 1 - progress * 0.65).toFixed(3)}`;
          img.style.transition = 'none';
          img.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${(1 - progress * 0.1).toFixed(4)})`;
        }
      }
    },
    { passive: false }
  );

  stage.addEventListener(
    'touchend',
    (e) => {
      if (!isOpen) return;

      // Transition smoothly from 2-finger pinch to 1-finger pan if 1 finger remains
      if (mode === 'pinch' && e.touches.length === 1) {
        const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
        const clamped = clampPan(clampedScale, tx, ty);
        scale = clampedScale;
        tx = clamped.x;
        ty = clamped.y;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        startTx = tx;
        startTy = ty;
        mode = scale > 1.02 ? 'pan' : 'none';
        applyTransform(false);
        return;
      }

      if (e.touches.length > 0) return;

      if (mode === 'pinch') {
        const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
        const clamped = clampPan(clampedScale, tx, ty);
        scale = clampedScale;
        tx = clamped.x;
        ty = clamped.y;
        mode = 'none';
        applyTransform(true);
        return;
      }

      if (mode === 'pan') {
        const clamped = clampPan(scale, tx, ty);
        tx = clamped.x;
        ty = clamped.y;
        mode = 'none';
        applyTransform(true);
        return;
      }

      if (mode === 'dismiss') {
        const dragY = ty;
        mode = 'none';
        if (didMove && dragY > 95) {
          onRequestClose(true);
          return;
        }
        if (didMove) {
          modal.style.removeProperty('opacity');
          tx = 0;
          ty = 0;
          applyTransform(true);
          return;
        }
      }

      // Tap / Double-tap handling
      if (!didMove && e.changedTouches.length === 1) {
        const touch = e.changedTouches[0];
        const now = Date.now();
        const distFromLast = Math.hypot(touch.clientX - lastTapX, touch.clientY - lastTapY);
        if (now - lastTapTime < 280 && distFromLast < 36) {
          lastTapTime = 0;
          if (singleTapTimer) {
            window.clearTimeout(singleTapTimer);
            singleTapTimer = 0;
          }
          toggleDoubleTapZoom(touch.clientX, touch.clientY);
        } else {
          lastTapTime = now;
          lastTapX = touch.clientX;
          lastTapY = touch.clientY;
          const tappedImg = e.target === img;
          singleTapTimer = window.setTimeout(() => {
            singleTapTimer = 0;
            if (!isOpen) return;
            if (tappedImg) {
              modal.classList.toggle('is-chrome-hidden');
            } else if (scale <= 1.02) {
              onRequestClose();
            }
          }, 260);
        }
      }

      mode = 'none';
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchcancel',
    () => {
      if (!isOpen) return;
      mode = 'none';
      modal.style.removeProperty('opacity');
      const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
      const clamped = clampPan(clampedScale, tx, ty);
      scale = clampedScale;
      tx = clamped.x;
      ty = clamped.y;
      applyTransform(true);
    },
    { passive: true }
  );

  // Desktop wheel / trackpad pinch zoom (blocks browser zoom)
  modal.addEventListener(
    'wheel',
    (e) => {
      if (!isOpen) return;
      e.preventDefault();
      const intensity = e.ctrlKey ? 0.012 : 0.0024;
      const factor = Math.exp(-e.deltaY * intensity);
      zoomAtPoint(e.clientX, e.clientY, scale * factor, false);
    },
    { passive: false }
  );

  // Desktop double-click zoom & drag pan
  stage.addEventListener('dblclick', (e) => {
    if (!isOpen) return;
    e.preventDefault();
    toggleDoubleTapZoom(e.clientX, e.clientY);
  });

  stage.addEventListener('mousedown', (e) => {
    if (!isOpen || e.button !== 0 || scale <= 1.02) return;
    e.preventDefault();
    mouseDown = true;
    mouseMoved = false;
    mouseStartX = e.clientX;
    mouseStartY = e.clientY;
    mouseStartTx = tx;
    mouseStartTy = ty;
    stage.classList.add('is-dragging');
    img.style.transition = 'none';
  });

  window.addEventListener('mousemove', (e) => {
    if (!mouseDown || !isOpen) return;
    const dx = e.clientX - mouseStartX;
    const dy = e.clientY - mouseStartY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) mouseMoved = true;
    const clamped = clampPan(scale, mouseStartTx + dx, mouseStartTy + dy);
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(false);
  });

  window.addEventListener('mouseup', () => {
    if (!mouseDown) return;
    mouseDown = false;
    stage.classList.remove('is-dragging');
  });

  stage.addEventListener('click', (e) => {
    if (!isOpen || mouseMoved) {
      mouseMoved = false;
      return;
    }
    // Desktop click on empty backdrop closes when not zoomed
    if (e.target === stage && scale <= 1.02) {
      onRequestClose();
    }
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      reset(true);
    });
  }

  window.addEventListener('resize', () => {
    if (!isOpen) return;
    const clamped = clampPan(scale, tx, ty);
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(false);
  });

  return {
    reset,
    setOpenState: (open: boolean) => {
      isOpen = open;
      if (!open) {
        if (singleTapTimer) {
          window.clearTimeout(singleTapTimer);
          singleTapTimer = 0;
        }
        reset(false);
      } else {
        reset(false);
      }
    },
  };
}
