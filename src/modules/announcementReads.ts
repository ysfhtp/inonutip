import { trackContentRead } from './liveStore.ts';

let initialized = false;

export function initAnnouncementReads(): void {
  if (initialized) return;
  const container = document.getElementById('dailyAnnouncementsContainer');
  if (!container) return;
  initialized = true;

  const trackVisibleCards = () => {
    const cards = container.querySelectorAll<HTMLElement>('[data-ann-id]');
    cards.forEach((card) => {
      const annId = card.dataset.annId || '';
      if (!annId) return;
      void trackContentRead(`ann_${annId}`, 'announcement', 1);
    });
  };

  let trackRaf = 0;
  const obs = new MutationObserver(() => {
    if (trackRaf) return;
    trackRaf = requestAnimationFrame(() => {
      trackRaf = 0;
      trackVisibleCards();
    });
  });
  obs.observe(container, { childList: true });

  trackVisibleCards();
}
