export interface BulkBarAction {
  id: string;
  label: string;
  tone?: 'neutral' | 'blue' | 'amber' | 'emerald' | 'rose' | 'violet';
  confirmLabel?: string;
  disabled?: boolean;
  onRun: () => void | Promise<void>;
}

export interface BulkBarSubOption {
  label: string;
  value: string;
}

export interface BulkBarConfig {
  scope: string;
  selectedCount: number;
  totalCount: number;
  busy?: boolean;
  isEn?: boolean;
  onToggleSelectAll: () => void;
  onExit: () => void;
  actions: BulkBarAction[];
  popover?: {
    id: string;
    title: string;
    options: BulkBarSubOption[];
    onSelect: (value: string) => void | Promise<void>;
  } | null;
}

let activeScope = '';
let armedConfirmId = '';
let activeConfig: BulkBarConfig | null = null;
let hideTimer: number | null = null;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getToneCls(tone: BulkBarAction['tone'], isArmed: boolean): string {
  if (isArmed) {
    return 'bg-rose-600 hover:bg-rose-700 text-white font-extrabold shadow-sm';
  }
  switch (tone) {
    case 'rose':
      return 'bg-rose-500/14 hover:bg-rose-500/22 text-rose-600 dark:text-rose-300 font-bold';
    case 'blue':
      return 'admin-cmd-accent-soft font-bold';
    case 'amber':
      return 'bg-amber-500/14 hover:bg-amber-500/22 text-amber-700 dark:text-amber-300 font-bold';
    case 'emerald':
      return 'bg-emerald-500/14 hover:bg-emerald-500/22 text-emerald-700 dark:text-emerald-300 font-bold';
    case 'violet':
      return 'bg-violet-500/14 hover:bg-violet-500/22 text-violet-700 dark:text-violet-300 font-bold';
    default:
      return 'ios-pill-control text-slate-700 dark:text-slate-200 font-semibold';
  }
}

function ensureBarHost(): HTMLElement | null {
  let bar = document.getElementById('adminBulkActionBar');
  if (bar) return bar;
  const stage = document.getElementById('adminModalBodyStage');
  if (!stage) return null;
  bar = document.createElement('div');
  bar.id = 'adminBulkActionBar';
  bar.className =
    'admin-bulk-bar hidden shrink-0 px-3.5 sm:px-5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2';
  stage.appendChild(bar);
  return bar;
}

export function renderAdminBulkBar(cfg: BulkBarConfig): void {
  const bar = ensureBarHost();
  if (!bar) return;

  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }

  const wasHidden = bar.classList.contains('hidden');
  if (activeScope !== cfg.scope) {
    armedConfirmId = '';
  }
  activeScope = cfg.scope;
  activeConfig = cfg;

  if (cfg.selectedCount === 0) {
    armedConfirmId = '';
  }

  const isEn = Boolean(cfg.isEn);
  const allSelected = cfg.totalCount > 0 && cfg.selectedCount >= cfg.totalCount;
  const selectAllLabel = allSelected
    ? isEn
      ? 'Clear'
      : 'Seçimi Temizle'
    : isEn
      ? `Select All (${cfg.totalCount})`
      : `Tümünü Seç (${cfg.totalCount})`;
  const countLabel =
    cfg.selectedCount > 0
      ? isEn
        ? `${cfg.selectedCount} selected`
        : `${cfg.selectedCount} seçildi`
      : isEn
        ? 'Tap items to select'
        : 'Seçmek için dokunun';

  bar.innerHTML = `
    ${
      cfg.popover
        ? `
      <div class="admin-bulk-popover ios-pill-control rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2 flex-wrap">
        <span class="text-[11px] font-bold text-slate-600 dark:text-slate-300 px-1">${escapeHtml(cfg.popover.title)}</span>
        <div class="flex items-center gap-1.5 flex-wrap">
          ${cfg.popover.options
            .map(
              (opt) => `
            <button type="button" data-bulk-pop-val="${escapeHtml(opt.value)}" ${cfg.busy ? 'disabled' : ''} class="ios-press admin-cmd-accent-soft px-2.5 py-1 rounded-full text-[11px] font-bold transition disabled:opacity-40">${escapeHtml(opt.label)}</button>
          `
            )
            .join('')}
        </div>
      </div>
    `
        : ''
    }
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
        <span class="px-2.5 py-1 rounded-full text-[11px] font-extrabold tabular-nums transition ${
          cfg.selectedCount > 0
            ? 'admin-bulk-count-active'
            : 'bg-slate-500/12 text-slate-600 dark:text-slate-300'
        }">${escapeHtml(countLabel)}</span>
        <button type="button" data-bulk-select-all ${cfg.totalCount === 0 || cfg.busy ? 'disabled' : ''} class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 transition">${escapeHtml(selectAllLabel)}</button>
      </div>
      <button type="button" data-bulk-exit ${cfg.busy ? 'disabled' : ''} class="ios-press px-3 py-1 rounded-full ios-pill-control text-[11px] font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 transition">${isEn ? 'Cancel' : 'Vazgeç'}</button>
    </div>
    <div class="flex items-center gap-1.5 flex-wrap">
      ${cfg.actions
        .map((act) => {
          const isArmed = Boolean(act.confirmLabel && armedConfirmId === act.id);
          const disabled = Boolean(act.disabled || cfg.busy || cfg.selectedCount === 0);
          const label = isArmed
            ? `${act.confirmLabel} (${cfg.selectedCount})`
            : act.label;
          return `
            <button type="button" data-bulk-act="${escapeHtml(act.id)}" ${disabled ? 'disabled' : ''} class="ios-press min-h-[34px] px-3 py-1 rounded-full text-[11.5px] whitespace-nowrap transition disabled:opacity-40 ${getToneCls(act.tone, isArmed)}">${escapeHtml(label)}</button>
          `;
        })
        .join('')}
    </div>
  `;

  if (wasHidden) {
    bar.classList.remove('hidden', 'is-open');
    void bar.offsetWidth;
    requestAnimationFrame(() => {
      if (activeScope === cfg.scope) bar.classList.add('is-open');
    });
  } else {
    bar.classList.add('is-open');
  }

  bar.querySelector('[data-bulk-select-all]')?.addEventListener('click', () => {
    armedConfirmId = '';
    cfg.onToggleSelectAll();
  });

  bar.querySelector('[data-bulk-exit]')?.addEventListener('click', () => {
    armedConfirmId = '';
    cfg.onExit();
  });

  bar.querySelectorAll<HTMLButtonElement>('[data-bulk-pop-val]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-bulk-pop-val') || '';
      if (cfg.popover) {
        void cfg.popover.onSelect(val);
      }
    });
  });

  bar.querySelectorAll<HTMLButtonElement>('[data-bulk-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-bulk-act') || '';
      const act = cfg.actions.find((a) => a.id === id);
      if (!act || act.disabled || cfg.busy || cfg.selectedCount === 0) return;
      if (act.confirmLabel && armedConfirmId !== act.id) {
        armedConfirmId = act.id;
        if (activeConfig) renderAdminBulkBar(activeConfig);
        return;
      }
      armedConfirmId = '';
      void act.onRun();
    });
  });
}

export function hideAdminBulkBar(scope?: string, instant = false): void {
  if (scope && activeScope && activeScope !== scope) return;
  activeScope = '';
  armedConfirmId = '';
  activeConfig = null;
  const bar = document.getElementById('adminBulkActionBar');
  if (!bar || bar.classList.contains('hidden')) return;
  bar.classList.remove('is-open');
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (instant) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
  } else {
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (!activeScope) {
        bar.classList.add('hidden');
        bar.innerHTML = '';
      }
    }, 220);
  }
}

export function createBulkCheckboxHtml(selected: boolean): string {
  return `<span class="admin-bulk-check ${selected ? 'is-checked' : ''}" aria-hidden="true">${
    selected
      ? '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'
      : ''
  }</span>`;
}
