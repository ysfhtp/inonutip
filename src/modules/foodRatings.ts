import { getBridge } from './bridge.ts';
import {
  FOOD_RATING_TAGS,
  getFoodRatingForDate,
  getLiveStore,
  getLocalFoodVote,
  retractFoodRating,
  submitFoodRating,
  subscribeLiveStore,
} from './liveStore.ts';

let initialized = false;
let draftDateIso = '';
let draftStars = 0;
let draftTags = new Set<number>();

function getTodayIsoFallback(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function replayClass(el: HTMLElement | null, cls: string): void {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

export function initFoodRatings(): void {
  if (initialized) return;
  initialized = true;

  const foodMenuContainer = document.getElementById('foodMenuContainer');
  if (!foodMenuContainer || !foodMenuContainer.parentElement) return;

  let host = document.getElementById('foodRatingCardHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'foodRatingCardHost';
    host.className = 'hidden';
    foodMenuContainer.insertAdjacentElement('afterend', host);
  }

  let cardBuilt = false;
  let lastVisible = false;
  let isSubmitting = false;

  const syncDraftForDate = (iso: string) => {
    if (draftDateIso === iso) return;
    draftDateIso = iso;
    const saved = getLocalFoodVote(iso);
    draftStars = saved ? saved.stars : 0;
    draftTags = new Set<number>(saved ? saved.tags : []);
  };

  const buildShell = () => {
    if (!host || cardBuilt) return;
    cardBuilt = true;
    host.innerHTML = `
      <div class="fr-card ios-glass rounded-3xl p-4 space-y-3" data-fr-card="1">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <h3 data-fr-title="1" class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-tight"></h3>
            <p data-fr-sub="1" class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5"></p>
          </div>
          <div data-fr-avg-pill="1" class="fr-avg-pill">
            <span class="fr-avg-star" aria-hidden="true">★</span>
            <span data-fr-avg-val="1" class="tabular-nums">—</span>
          </div>
        </div>

        <div data-fr-stars-row="1" class="fr-stars-row" role="radiogroup">
          ${[1, 2, 3, 4, 5]
            .map(
              (n) => `
              <button type="button" data-fr-star="${n}" class="fr-star-btn ios-press" aria-label="${n} yıldız">
                <span class="fr-star-glyph" aria-hidden="true">★</span>
              </button>
            `,
            )
            .join('')}
        </div>

        <div class="flex items-center gap-1.5 flex-wrap">
          ${FOOD_RATING_TAGS.map(
            (_tag, idx) => `
              <button type="button" data-fr-tag="${idx}" class="fr-tag-chip ios-press">
                <span data-fr-tag-lbl="${idx}"></span>
                <span data-fr-tag-cnt="${idx}" class="fr-tag-count tabular-nums hidden"></span>
              </button>
            `,
          ).join('')}
        </div>

        <div class="flex items-center justify-between gap-2 pt-1">
          <span data-fr-footer-hint="1" class="text-[11px] font-medium text-slate-500 dark:text-slate-400"></span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-fr-retract="1" class="ios-press fr-retract-btn hidden"></button>
            <button type="button" data-fr-submit="1" class="ios-press fr-submit-btn"></button>
          </div>
        </div>
      </div>
    `;
  };

  let animStarsUpTo = 0;
  let animTagIdx: number | null = null;
  let animSubmitBurst = false;

  const hasMealForCurrentDay = (): boolean => {
    const stateAttr = foodMenuContainer.dataset.foodState;
    if (stateAttr === 'ready') return true;
    if (stateAttr === 'empty' || stateAttr === 'loading' || stateAttr === 'error' || stateAttr === 'weekly') {
      return false;
    }
    return Boolean(foodMenuContainer.querySelector('[data-food-dish], .food-dish-card, img'));
  };

  const render = () => {
    if (!host) return;
    const bridge = getBridge();
    const st = bridge?.getState();
    const isEn = st?.lang === 'en';
    const isWeekly = st?.foodViewMode === 'weekly';
    const menuDateIso = foodMenuContainer.dataset.foodIso;
    const dateIso =
      menuDateIso && /^\d{4}-\d{2}-\d{2}$/.test(menuDateIso)
        ? menuDateIso
        : st?.foodDateISO && /^\d{4}-\d{2}-\d{2}$/.test(st.foodDateISO)
          ? st.foodDateISO
          : getTodayIsoFallback();

    const store = getLiveStore();
    const isLoggedIn = Boolean(bridge?.getSession());
    const hiddenByPolicy =
      store.modules?.foodRatings === false || (Boolean(store.loginOnly?.foodRatings) && !isLoggedIn);

    if (hiddenByPolicy || isWeekly || !hasMealForCurrentDay()) {
      host.classList.add('hidden');
      lastVisible = false;
      animStarsUpTo = 0;
      animTagIdx = null;
      animSubmitBurst = false;
      return;
    }

    syncDraftForDate(dateIso);
    buildShell();

    const doc = getFoodRatingForDate(dateIso);
    const savedVote = getLocalFoodVote(dateIso);
    const avg = doc.ratingCount > 0 ? (doc.ratingSum / doc.ratingCount).toFixed(1) : null;

    const popStarsUpTo = animStarsUpTo;
    const popTagIdx = animTagIdx;
    const burstCard = animSubmitBurst;
    animStarsUpTo = 0;
    animTagIdx = null;
    animSubmitBurst = false;

    const wasHidden = !lastVisible;
    host.classList.remove('hidden');
    lastVisible = true;

    const cardEl = host.querySelector<HTMLElement>('[data-fr-card]');
    const titleEl = host.querySelector<HTMLElement>('[data-fr-title]');
    const subEl = host.querySelector<HTMLElement>('[data-fr-sub]');
    const avgPillEl = host.querySelector<HTMLElement>('[data-fr-avg-pill]');
    const avgValEl = host.querySelector<HTMLElement>('[data-fr-avg-val]');
    const starsRowEl = host.querySelector<HTMLElement>('[data-fr-stars-row]');
    const footerHintEl = host.querySelector<HTMLElement>('[data-fr-footer-hint]');
    const retractBtnEl = host.querySelector<HTMLButtonElement>('[data-fr-retract]');
    const submitBtnEl = host.querySelector<HTMLButtonElement>('[data-fr-submit]');

    if (wasHidden && cardEl) {
      replayClass(cardEl, 'is-entering');
    }

    if (titleEl) {
      titleEl.textContent = isEn ? "Rate Today's Meal" : 'Günün Yemeğini Puanla';
    }
    if (subEl) {
      subEl.textContent = avg
        ? `${isEn ? 'Live class average' : 'Canlı sınıf ortalaması'} · ${doc.ratingCount} ${isEn ? 'votes' : 'oy'}`
        : isEn
          ? 'Be the first to rate this menu'
          : 'Bu menüyü ilk puanlayan sen ol';
    }
    if (avgValEl) {
      avgValEl.textContent = avg || '—';
    }

    if (starsRowEl) {
      starsRowEl.setAttribute('aria-label', isEn ? 'Star rating' : 'Yıldız puanı');
      starsRowEl.classList.toggle('is-submit-wave', burstCard);
    }

    host.querySelectorAll<HTMLButtonElement>('[data-fr-star]').forEach((btn) => {
      const n = Number(btn.getAttribute('data-fr-star')) || 0;
      btn.setAttribute('aria-label', `${n} ${isEn ? 'stars' : 'yıldız'}`);
      btn.classList.toggle('is-filled', n <= draftStars);
      if (popStarsUpTo > 0 && n <= popStarsUpTo) {
        btn.style.setProperty('--star-pop-delay', `${(n - 1) * 42}ms`);
        replayClass(btn, 'is-star-pop');
      } else if (popStarsUpTo > 0) {
        btn.classList.remove('is-star-pop');
      }
    });

    FOOD_RATING_TAGS.forEach((tag, idx) => {
      const btn = host?.querySelector<HTMLButtonElement>(`[data-fr-tag="${idx}"]`);
      const lbl = host?.querySelector<HTMLElement>(`[data-fr-tag-lbl="${idx}"]`);
      const cntEl = host?.querySelector<HTMLElement>(`[data-fr-tag-cnt="${idx}"]`);
      if (!btn) return;
      const selected = draftTags.has(idx);
      const cnt = doc.tagCounts[idx] || 0;
      btn.classList.toggle('is-selected', selected);
      if (lbl) lbl.textContent = isEn ? tag.en : tag.tr;
      if (cntEl) {
        if (cnt > 0) {
          cntEl.textContent = String(cnt);
          cntEl.classList.remove('hidden');
        } else {
          cntEl.classList.add('hidden');
        }
      }
      if (popTagIdx === idx) {
        replayClass(btn, 'is-tag-pop');
      }
    });

    if (footerHintEl) {
      footerHintEl.textContent = savedVote
        ? isEn
          ? `Your rating: ${savedVote.stars}★`
          : `Senin puanın: ${savedVote.stars}★`
        : isEn
          ? 'Select stars & optional tags'
          : 'Yıldız ve isteğe bağlı etiket seç';
    }

    if (retractBtnEl) {
      retractBtnEl.classList.toggle('hidden', !savedVote);
      retractBtnEl.disabled = isSubmitting;
      retractBtnEl.textContent = isEn ? 'Remove' : 'Puanı geri al';
    }

    if (submitBtnEl) {
      submitBtnEl.disabled = isSubmitting || draftStars < 1;
      submitBtnEl.textContent = savedVote ? (isEn ? 'Update' : 'Güncelle') : isEn ? 'Submit' : 'Puanla';
    }

    if (burstCard) {
      replayClass(cardEl, 'is-rated-burst');
      replayClass(avgPillEl, 'is-rated-burst');
    }
  };

  host.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const starBtn = t.closest<HTMLButtonElement>('[data-fr-star]');
    if (starBtn) {
      draftStars = Number(starBtn.getAttribute('data-fr-star')) || 0;
      animStarsUpTo = draftStars;
      getBridge()?.triggerHaptic('selection');
      render();
      return;
    }

    const tagBtn = t.closest<HTMLButtonElement>('[data-fr-tag]');
    if (tagBtn) {
      const idx = Number(tagBtn.getAttribute('data-fr-tag'));
      if (!Number.isNaN(idx)) {
        if (draftTags.has(idx)) draftTags.delete(idx);
        else draftTags.add(idx);
        animTagIdx = idx;
        getBridge()?.triggerHaptic('light');
        render();
      }
      return;
    }

    const retractBtn = t.closest<HTMLButtonElement>('[data-fr-retract]');
    if (retractBtn && !isSubmitting && getLocalFoodVote(draftDateIso)) {
      const bridge = getBridge();
      const isEn = bridge?.getState().lang === 'en';
      isSubmitting = true;
      retractBtn.disabled = true;
      try {
        const ok = await retractFoodRating(draftDateIso);
        if (ok) {
          draftStars = 0;
          draftTags.clear();
          bridge?.triggerHaptic('light');
          bridge?.showToast(isEn ? 'Meal rating removed' : 'Yemek puanın geri alındı');
        }
      } finally {
        isSubmitting = false;
        render();
      }
      return;
    }

    const subBtn = t.closest<HTMLButtonElement>('[data-fr-submit]');
    if (subBtn && draftStars >= 1 && !isSubmitting) {
      const bridge = getBridge();
      const isEn = bridge?.getState().lang === 'en';
      isSubmitting = true;
      subBtn.disabled = true;
      try {
        await submitFoodRating(draftDateIso, draftStars, Array.from(draftTags));
        animSubmitBurst = true;
        animStarsUpTo = draftStars;
        bridge?.triggerHaptic('success');
        bridge?.showToast(isEn ? 'Meal rating saved!' : 'Yemek puanın kaydedildi!');
      } finally {
        isSubmitting = false;
        render();
      }
    }
  });

  // React to food date/mode/menu availability changes smoothly
  const foodDateLabel = document.getElementById('foodDateBtnLabel');
  if (foodDateLabel) {
    let foodObsRaf = 0;
    new MutationObserver(() => {
      if (foodObsRaf) return;
      foodObsRaf = requestAnimationFrame(() => {
        foodObsRaf = 0;
        render();
      });
    }).observe(foodDateLabel, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  const foodModeDaily = document.getElementById('btnFoodModeDaily');
  const foodModeWeekly = document.getElementById('btnFoodModeWeekly');
  foodModeDaily?.addEventListener('click', () => setTimeout(render, 30));
  foodModeWeekly?.addEventListener('click', () => setTimeout(render, 30));

  subscribeLiveStore(render);
  window.addEventListener('inonu-ui-sync', render);
  window.addEventListener('inonu-food-menu-sync', render);
  window.addEventListener('inonu-login-only-changed', render);
  window.addEventListener('inonu-modules-changed', render);
  render();
}
