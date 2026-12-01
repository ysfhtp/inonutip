import { getBridge, type BridgeScheduleSlot } from './bridge.ts';

let initialized = false;
let ctxOpen = false;
let activeCtxSlot: BridgeScheduleSlot | null = null;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
      modal.style.transition = 'opacity 0.19s ease';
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
        window.__INONU_BACK_NAV__?.sync('close');
      }, 215);
    } else {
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

/* ==================== #4: STUDENT iOS PEEK & POP CONTEXT MENU ==================== */
function initStudentSlotContextMenu(): {
  open: (slot: BridgeScheduleSlot) => void;
  close: () => void;
} {
  const overlay = document.createElement('div');
  overlay.id = 'studentSlotContextModal';
  overlay.className = 'ios-ctx-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div class="ios-ctx-stack" role="dialog" aria-modal="true" aria-labelledby="iosCtxTitle">
      <div class="ios-ctx-peek ios-glass">
        <div class="flex items-center justify-between gap-2 mb-1.5">
          <span id="iosCtxMeta" class="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 tabular-nums"></span>
          <span id="iosCtxCode" class="hidden px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/12 text-blue-700 dark:text-blue-300"></span>
        </div>
        <h3 id="iosCtxTitle" class="text-sm sm:text-[15px] font-bold text-slate-900 dark:text-white leading-snug"></h3>
        <p id="iosCtxSub" class="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-snug"></p>
      </div>
      <div id="iosCtxMenu" class="ios-ctx-menu ios-glass"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const metaEl = document.getElementById('iosCtxMeta')!;
  const codeEl = document.getElementById('iosCtxCode')!;
  const titleEl = document.getElementById('iosCtxTitle')!;
  const subEl = document.getElementById('iosCtxSub')!;
  const menuEl = document.getElementById('iosCtxMenu')!;

  const close = () => {
    if (!ctxOpen) return;
    ctxOpen = false;
    activeCtxSlot = null;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');
    window.setTimeout(() => {
      if (!ctxOpen) {
        overlay.classList.add('hidden');
        getBridge()?.syncModalScrollLock();
      }
    }, 220);
  };

  const open = (slot: BridgeScheduleSlot) => {
    const bridge = getBridge();
    if (!bridge || bridge.isSiteLocked() || !slot) return;
    activeCtxSlot = slot;
    ctxOpen = true;

    const isEn = bridge.getState().lang === 'en';
    const hasNote = bridge.hasNoteForSlot(slot);
    const pdfCount = bridge.getMaterialsCountForSlot(slot);
    const hasInstructor = Boolean(slot.instructor && slot.instructor.trim());

    metaEl.textContent = `${slot.date || ''} • ${slot.time || ''}`.replace(/^\s*•\s*|\s*•\s*$/g, '');
    if (slot.code && slot.code.trim()) {
      codeEl.textContent = slot.code.trim();
      codeEl.classList.remove('hidden');
    } else {
      codeEl.classList.add('hidden');
    }
    titleEl.textContent = slot.title || (isEn ? 'Lesson' : 'Ders');
    const subParts = [slot.instructor, slot.location, slot.group].filter((x) => Boolean(x && String(x).trim()));
    subEl.textContent = subParts.join(' · ') || (isEn ? 'Lesson details' : 'Ders detayları');

    const rows: Array<{ action: string; label: string; badge?: string; icon: string; tone?: string }> = [
      {
        action: 'note',
        label: hasNote ? (isEn ? 'Edit Lesson Note' : 'Ders Notunu Düzenle') : (isEn ? 'Add Lesson Note' : 'Ders Notu Ekle'),
        badge: hasNote ? (isEn ? 'Saved' : 'Not Var') : undefined,
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>',
        tone: 'text-amber-600 dark:text-amber-400',
      },
      {
        action: 'pdfs',
        label: pdfCount > 0 ? (isEn ? 'View Lesson PDFs' : 'Ders PDF\'lerini Gör') : (isEn ? 'Open PDF Archive' : 'Kurul PDF Arşivini Aç'),
        badge: pdfCount > 0 ? `${pdfCount} PDF` : undefined,
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>',
        tone: 'text-rose-600 dark:text-rose-400',
      },
    ];

    if (hasInstructor) {
      rows.push({
        action: 'instructor',
        label: isEn ? 'Instructor\'s Other Lessons' : 'Hocanın Diğer Dersleri',
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>',
        tone: 'text-blue-600 dark:text-blue-400',
      });
    }

    rows.push({
      action: 'ask-ai',
      label: isEn ? 'Ask AI About This Lesson' : 'Bu Dersi Yapay Zekaya Sor',
      icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"/></svg>',
      tone: 'text-indigo-600 dark:text-indigo-400',
    });

    rows.push({
      action: 'copy',
      label: isEn ? 'Copy Lesson Info' : 'Ders Bilgisini Kopyala',
      icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>',
      tone: 'text-slate-600 dark:text-slate-300',
    });

    menuEl.innerHTML = rows
      .map(
        (r) => `
          <button type="button" data-ios-ctx-action="${r.action}" class="ios-ctx-row ios-press">
            <span class="ios-ctx-row-main">
              <span class="ios-ctx-row-label">${escapeHtml(r.label)}</span>
              ${r.badge ? `<span class="ios-ctx-row-badge">${escapeHtml(r.badge)}</span>` : ''}
            </span>
            <span class="ios-ctx-row-icon ${r.tone || ''}">${r.icon}</span>
          </button>
        `
      )
      .join('');

    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    bridge.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  menuEl.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ios-ctx-action]');
    if (!btn || !activeCtxSlot) return;
    const action = btn.getAttribute('data-ios-ctx-action');
    const slot = activeCtxSlot;
    const bridge = getBridge();
    if (!bridge) return;
    const isEn = bridge.getState().lang === 'en';

    close();
    bridge.triggerHaptic('selection');

    if (action === 'note') {
      bridge.openNoteModalForSlot(slot);
    } else if (action === 'pdfs') {
      const opened = bridge.openLessonPdfsForSlot(slot);
      if (!opened) {
        window.__INONU_PDF_ARCHIVE__?.open();
      }
    } else if (action === 'instructor' && slot.instructor) {
      bridge.openInstructorModalByName(slot.instructor);
    } else if (action === 'ask-ai') {
      const prompt = isEn
        ? `Summarize key medical concepts for the lesson "${slot.title}"${slot.instructor ? ` by ${slot.instructor}` : ''}.`
        : `"${slot.title}"${slot.instructor ? ` (${slot.instructor})` : ''} dersinin temel kavramlarını özetler misin?`;
      window.__INONU_AI_ASSISTANT__?.ask(prompt);
    } else if (action === 'copy') {
      const text = [
        [slot.date, slot.time].filter(Boolean).join(' • '),
        slot.title,
        [slot.instructor, slot.location].filter(Boolean).join(' — '),
      ]
        .filter(Boolean)
        .join('\n');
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
        bridge.triggerHaptic('success');
        bridge.showToast(isEn ? 'Lesson info copied' : 'Ders bilgisi kopyalandı');
      } catch {
        bridge.showToast(isEn ? 'Could not copy' : 'Kopyalanamadı');
      }
    }
  });

  return { open, close };
}

export function initIosEnhancements(): void {
  if (initialized) return;
  initialized = true;

  initUniversalIosSheets();
  const ctxMenu = initStudentSlotContextMenu();

  window.__INONU_IOS__ = {
    openStudentSlotMenu: ctxMenu.open,
    closeStudentSlotMenu: ctxMenu.close,
  };
}
