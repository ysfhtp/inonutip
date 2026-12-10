import { getBridge } from './bridge.ts';
import { initKvkkModal } from './kvkkModal.ts';
import { getLiveStore, subscribeLiveStore } from './liveStore.ts';

let initialized = false;

let studyRoomsPromise: Promise<void> | null = null;
let studyRoomsLoaded = false;

let pdfArchivePromise: Promise<void> | null = null;
let pdfArchiveLoaded = false;

let feedbackPromise: Promise<void> | null = null;
let feedbackLoaded = false;

let adminExtrasPromise: Promise<void> | null = null;
let adminExtrasLoaded = false;

let pdfViewerPromise: Promise<void> | null = null;
let pdfViewerLoaded = false;

let foodRatingsPromise: Promise<void> | null = null;
let foodRatingsLoaded = false;

let deferredEnhancementsScheduled = false;

async function importWithRetry<T>(importer: () => Promise<T>, retries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await importer();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((resolve) => window.setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

function getLang(): 'tr' | 'en' {
  return getBridge()?.getState().lang === 'en' ? 'en' : 'tr';
}

function notifyModuleLoadError(): void {
  const isEn = getLang() === 'en';
  getBridge()?.showToast(
    isEn ? 'Could not load module, please try again.' : 'Bölüm yüklenemedi, lütfen tekrar deneyin.'
  );
}

export async function ensureStudyRooms(): Promise<void> {
  if (studyRoomsLoaded) return;
  if (!studyRoomsPromise) {
    studyRoomsPromise = importWithRetry(() => import('./studyRooms.ts'))
      .then((m) => {
        m.initStudyRooms();
        studyRoomsLoaded = true;
        window.__INONU_IOS__?.refreshSheetBindings?.();
      })
      .catch((err) => {
        studyRoomsPromise = null;
        throw err;
      });
  }
  return studyRoomsPromise;
}

export async function ensurePdfArchive(): Promise<void> {
  if (pdfArchiveLoaded) return;
  if (!pdfArchivePromise) {
    pdfArchivePromise = importWithRetry(() => import('./pdfArchive.ts'))
      .then((m) => {
        m.initPdfArchive();
        pdfArchiveLoaded = true;
        window.__INONU_IOS__?.refreshSheetBindings?.();
      })
      .catch((err) => {
        pdfArchivePromise = null;
        throw err;
      });
  }
  return pdfArchivePromise;
}

export async function ensureStudentFeedback(): Promise<void> {
  if (feedbackLoaded) return;
  if (!feedbackPromise) {
    feedbackPromise = importWithRetry(() => import('./studentFeedback.ts'))
      .then((m) => {
        m.initStudentFeedback();
        feedbackLoaded = true;
        window.__INONU_IOS__?.refreshSheetBindings?.();
      })
      .catch((err) => {
        feedbackPromise = null;
        throw err;
      });
  }
  return feedbackPromise;
}

export async function ensureAdminExtras(): Promise<void> {
  if (adminExtrasLoaded) return;
  if (!adminExtrasPromise) {
    adminExtrasPromise = Promise.all([
      importWithRetry(() => import('./adminExtras.ts')),
      importWithRetry(() => import('./adminPowerSuite.ts')),
    ])
      .then(([extrasMod, powerMod]) => {
        extrasMod.initAdminExtras();
        powerMod.initAdminPowerSuiteUI();
        adminExtrasLoaded = true;
      })
      .catch((err) => {
        adminExtrasPromise = null;
        throw err;
      });
  }
  return adminExtrasPromise;
}

export async function ensurePdfViewer(): Promise<void> {
  if (pdfViewerLoaded) return;
  if (!pdfViewerPromise) {
    pdfViewerPromise = importWithRetry(() => import('./pdfViewer.ts'))
      .then((m) => {
        m.initPdfViewer();
        pdfViewerLoaded = true;
      })
      .catch((err) => {
        pdfViewerPromise = null;
        throw err;
      });
  }
  return pdfViewerPromise;
}

export async function ensureFoodRatings(): Promise<void> {
  if (foodRatingsLoaded) return;
  if (!foodRatingsPromise) {
    foodRatingsPromise = importWithRetry(() => import('./foodRatings.ts'))
      .then((m) => {
        m.initFoodRatings();
        foodRatingsLoaded = true;
      })
      .catch((err) => {
        foodRatingsPromise = null;
        throw err;
      });
  }
  return foodRatingsPromise;
}

export function scheduleDeferredEnhancements(): void {
  if (deferredEnhancementsScheduled) return;
  deferredEnhancementsScheduled = true;

  const loadPostPaint = () => {
    void Promise.allSettled([
      import('./visualEffects.ts').then((m) => m.initVisualEffects()),
      import('./bottomSheet.ts').then((m) => m.initBottomSheet()),
      import('./offlineSupport.ts').then((m) => m.initOfflineSupport()),
      import('./announcementReads.ts').then((m) => m.initAnnouncementReads()),
      import('./bannerAndLinks.ts').then((m) => m.initBannerAndLinks()),
      import('./livePolls.ts').then((m) => m.initLivePolls()),
      import('./iosEnhancements.ts').then((m) => m.initIosEnhancements()),
      import('./presenceAnalytics.ts').then((m) => m.initPresenceAnalytics()),
    ]);
  };

  requestAnimationFrame(() => {
    const ric = (
      window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(loadPostPaint, { timeout: 350 });
    } else {
      window.setTimeout(loadPostPaint, 80);
    }
  });
}

function injectLightweightLaunchers(): void {
  const viewInfo = document.getElementById('viewInfo');

  if (viewInfo && !document.getElementById('infoFeedbackCard')) {
    const fbCard = document.createElement('div');
    fbCard.id = 'infoFeedbackCard';
    fbCard.className = 'ios-glass ios-tab-card rounded-3xl p-4 flex items-center justify-between gap-3';
    fbCard.setAttribute('data-tab-stagger', 'last');
    fbCard.innerHTML = `
      <div class="flex items-center gap-3 min-w-0">
        <span class="w-10 h-10 rounded-2xl vibrant-icon-badge vibrant-tone-palette shrink-0">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"/></svg>
        </span>
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <h3 id="infoFbCardTitle" class="text-sm font-bold text-slate-900 dark:text-white leading-tight">Temsilciye Anonim İlet</h3>
            <span id="infoFbReplyBadge" class="hidden px-2 py-0.5 rounded-full text-[10px] font-bold vibrant-pill-badge shadow-sm">1 Yanıt</span>
          </div>
          <p id="infoFbCardSub" class="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">Ders, amfi veya sınav taleplerini anonim ilet</p>
        </div>
      </div>
      <button id="btnOpenFeedbackFromInfo" type="button" class="ios-press px-4 py-2 rounded-full vibrant-cta-btn text-xs font-bold shrink-0">Aç</button>
    `;
    const kvkkAnchor = document.getElementById('infoKvkkCard');
    if (kvkkAnchor && kvkkAnchor.parentElement === viewInfo) {
      viewInfo.insertBefore(fbCard, kvkkAnchor);
    } else {
      viewInfo.appendChild(fbCard);
    }
  }

  const syncLightCopy = () => {
    const isEn = getLang() === 'en';
    const fbTitle = document.getElementById('infoFbCardTitle');
    const fbSub = document.getElementById('infoFbCardSub');
    const fbBtn = document.getElementById('btnOpenFeedbackFromInfo');
    if (fbTitle) fbTitle.textContent = isEn ? 'Anonymous Feedback' : 'Temsilciye Anonim İlet';
    if (fbSub && !feedbackLoaded) {
      fbSub.textContent = isEn ? 'Send lesson, hall, or exam requests anonymously' : 'Ders, amfi veya sınav taleplerini anonim ilet';
    }
    if (fbBtn && !feedbackLoaded) fbBtn.textContent = isEn ? 'Open' : 'Aç';
  };

  syncLightCopy();
  window.addEventListener('inonu-ui-sync', syncLightCopy);

  // Sync unread feedback reply badge before full feedback module is loaded
  const syncUnreadFeedbackBadgeLight = () => {
    if (feedbackLoaded) return;
    const isEn = getLang() === 'en';
    const session = getBridge()?.getSession();
    let deviceKey = '';
    try {
      deviceKey = localStorage.getItem('inonu_anon_sender_key_v1') || '';
    } catch {
      deviceKey = '';
    }
    const keys = new Set<string>();
    if (deviceKey) keys.add(deviceKey);
    if (session?.hash) keys.add(`acc_${session.hash}`);
    if (keys.size === 0) return;

    let seenMap: Record<string, string> = {};
    try {
      seenMap = JSON.parse(localStorage.getItem('inonu_anon_seen_replies_v1') || '{}') || {};
    } catch {
      seenMap = {};
    }

    const mine = getLiveStore().feedbacks.filter((f) => f.senderKey && keys.has(f.senderKey));
    const unread = mine.filter((fb) => {
      if (!fb.adminNote && fb.status !== 'resolved') return false;
      return seenMap[fb.id] !== `${fb.status}|${fb.adminNote || ''}`;
    }).length;

    const badge = document.getElementById('infoFbReplyBadge');
    const btn = document.getElementById('btnOpenFeedbackFromInfo');
    const sub = document.getElementById('infoFbCardSub');
    if (badge) {
      badge.classList.toggle('hidden', unread <= 0);
      if (unread > 0) badge.textContent = isEn ? `${unread} Reply` : `${unread} Yanıt`;
    }
    if (btn && unread > 0) btn.textContent = isEn ? 'View' : 'Gör';
    if (sub && unread > 0) {
      sub.textContent = isEn
        ? `${unread} new reply from representative`
        : `Temsilciden ${unread} yeni geri dönüt var`;
    }
  };
  const syncFeatureLoginVisibility = () => {
    const store = getLiveStore();
    const isLoggedIn = Boolean(getBridge()?.getSession());
    const locks = store.loginOnly;
    const mods = store.modules;

    const fbCardEl = document.getElementById('infoFeedbackCard');
    if (fbCardEl) {
      const hideFb = mods?.feedback === false || (Boolean(locks?.feedback) && !isLoggedIn);
      fbCardEl.classList.toggle('hidden', hideFb);
    }

    const srBtnEl = document.getElementById('btnOpenStudyRooms');
    if (srBtnEl) {
      const hideSr = mods?.studyRooms === false || (Boolean(locks?.studyRooms) && !isLoggedIn);
      srBtnEl.classList.toggle('hidden', hideSr);
    }

    const pdfBtnEl = document.getElementById('btnOpenPdfArchive');
    const settingsAllPdfsRow = document.getElementById('settingsAllPdfsRow');
    const hidePdf = mods?.pdfArchive === false || (Boolean(locks?.pdfArchive) && !isLoggedIn);
    if (pdfBtnEl) {
      pdfBtnEl.classList.toggle('hidden', hidePdf);
    }
    if (settingsAllPdfsRow) {
      settingsAllPdfsRow.classList.toggle('hidden', hidePdf);
    }
  };

  subscribeLiveStore(() => {
    syncUnreadFeedbackBadgeLight();
    syncFeatureLoginVisibility();
  });
  window.addEventListener('inonu-ui-sync', syncFeatureLoginVisibility);
  window.addEventListener('inonu-login-only-changed', syncFeatureLoginVisibility);
  window.addEventListener('inonu-modules-changed', syncFeatureLoginVisibility);
  window.addEventListener('inonu-bridge-ready', syncFeatureLoginVisibility);
  syncFeatureLoginVisibility();
}

export function initLazyModules(): void {
  if (initialized) return;
  initialized = true;

  initKvkkModal();
  injectLightweightLaunchers();

  let pendingAdminTabDetail: { tabKey?: string; dir?: string } | null = null;
  let adminExtrasSyncPending = false;

  const ensureAndSyncAdminExtras = (detail?: { tabKey?: string; dir?: string }, notifyOnFailure = false) => {
    if (adminExtrasLoaded) return;
    if (detail) pendingAdminTabDetail = detail;
    if (adminExtrasSyncPending) return;
    adminExtrasSyncPending = true;
    void ensureAdminExtras()
      .then(() => {
        const nextDetail = pendingAdminTabDetail || {
          tabKey: getBridge()?.getAdminActiveTab() || 'hub',
          dir: 'up',
        };
        pendingAdminTabDetail = null;
        window.dispatchEvent(new CustomEvent('inonu-admin-tab-changed', { detail: nextDetail }));
      })
      .catch((err) => {
        console.warn('Admin extras module load failed:', err);
        if (notifyOnFailure) notifyModuleLoadError();
      })
      .finally(() => {
        adminExtrasSyncPending = false;
      });
  };

  // Register lightweight global proxies so callers work before a chunk downloads
  window.__INONU_STUDY_ROOMS__ = {
    open: (initialTopic?: string) => {
      void ensureStudyRooms()
        .then(() => window.__INONU_STUDY_ROOMS__?.open(initialTopic))
        .catch((err) => {
          console.warn('Study rooms module load failed:', err);
          notifyModuleLoadError();
        });
    },
    openForTopic: (topic: string) => {
      void ensureStudyRooms()
        .then(() => {
          if (window.__INONU_STUDY_ROOMS__?.openForTopic) {
            window.__INONU_STUDY_ROOMS__.openForTopic(topic);
          } else {
            window.__INONU_STUDY_ROOMS__?.open(topic);
          }
        })
        .catch((err) => {
          console.warn('Study rooms module load failed:', err);
          notifyModuleLoadError();
        });
    },
    close: () => {
      // no-op until loaded
    },
  };

  window.__INONU_PDF_ARCHIVE__ = {
    open: (originEl?: HTMLElement | null) => {
      void ensurePdfArchive()
        .then(() => window.__INONU_PDF_ARCHIVE__?.open(originEl))
        .catch((err) => {
          console.warn('PDF archive module load failed:', err);
          notifyModuleLoadError();
        });
    },
    close: () => {
      // no-op until loaded
    },
  };

  window.__INONU_FEEDBACK__ = {
    open: () => {
      void ensureStudentFeedback()
        .then(() => window.__INONU_FEEDBACK__?.open())
        .catch((err) => {
          console.warn('Feedback module load failed:', err);
          notifyModuleLoadError();
        });
    },
    close: () => {
      // no-op until loaded
    },
  };

  window.__INONU_ADMIN_EXTRAS__ = {
    openPane: (paneKey: string) => {
      void ensureAdminExtras()
        .then(() => window.__INONU_ADMIN_EXTRAS__?.openPane(paneKey))
        .catch((err) => {
          console.warn('Admin extras module load failed:', err);
          notifyModuleLoadError();
        });
    },
    openOverrideForSlot: (slot) => {
      void ensureAdminExtras()
        .then(() => window.__INONU_ADMIN_EXTRAS__?.openOverrideForSlot(slot))
        .catch((err) => {
          console.warn('Admin extras module load failed:', err);
          notifyModuleLoadError();
        });
    },
  };

  window.__INONU_PDF_VIEWER__ = {
    open: async (opts) => {
      try {
        await ensurePdfViewer();
        await window.__INONU_PDF_VIEWER__?.open(opts);
      } catch (err) {
        console.warn('PDF viewer module load failed:', err);
        notifyModuleLoadError();
      }
    },
    close: () => {
      // no-op until loaded
    },
  };

  // Unified delegated capture click handlers guarantee reliable opening on 1st AND subsequent clicks
  document.addEventListener(
    'click',
    (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btnOpenStudyRooms')) {
        e.preventDefault();
        e.stopPropagation();
        const b = getBridge();
        if (getLiveStore().loginOnly?.studyRooms && !b?.getSession()) {
          const isEn = getLang() === 'en';
          b?.showToast(
            isEn
              ? 'Please sign in with your student ID to access Study Rooms.'
              : 'Çalışma Odaları için öğrenci numaranla giriş yapmalısın.'
          );
          b?.openAuthModal();
          return;
        }
        b?.triggerHaptic('selection');
        if (studyRoomsLoaded) {
          window.__INONU_STUDY_ROOMS__?.open();
        } else {
          void ensureStudyRooms()
            .then(() => window.__INONU_STUDY_ROOMS__?.open())
            .catch((err) => {
              console.warn('Study rooms module load failed:', err);
              notifyModuleLoadError();
            });
        }
        return;
      }

      if (target.closest('#btnOpenPdfArchive')) {
        e.preventDefault();
        e.stopPropagation();
        const b = getBridge();
        if (getLiveStore().loginOnly?.pdfArchive && !b?.getSession()) {
          const isEn = getLang() === 'en';
          b?.showToast(
            isEn
              ? 'Please sign in with your student ID to open the PDF Archive.'
              : 'PDF Arşivini açmak için öğrenci numaranla giriş yapmalısın.'
          );
          b?.openAuthModal();
          return;
        }
        const origin = target.closest('#btnOpenPdfArchive') as HTMLElement | null;
        b?.triggerHaptic('selection');
        if (pdfArchiveLoaded) {
          window.__INONU_PDF_ARCHIVE__?.open(origin);
        } else {
          void ensurePdfArchive()
            .then(() => window.__INONU_PDF_ARCHIVE__?.open(origin))
            .catch((err) => {
              console.warn('PDF archive module load failed:', err);
              notifyModuleLoadError();
            });
        }
        return;
      }

      if (target.closest('#btnOpenFeedbackFromInfo')) {
        e.preventDefault();
        e.stopPropagation();
        const b = getBridge();
        if (getLiveStore().loginOnly?.feedback && !b?.getSession()) {
          const isEn = getLang() === 'en';
          b?.showToast(
            isEn
              ? 'Please sign in with your student ID to send feedback.'
              : 'Temsilciye iletmek için öğrenci numaranla giriş yapmalısın.'
          );
          b?.openAuthModal();
          return;
        }
        b?.triggerHaptic('selection');
        if (feedbackLoaded) {
          window.__INONU_FEEDBACK__?.open();
        } else {
          void ensureStudentFeedback()
            .then(() => window.__INONU_FEEDBACK__?.open())
            .catch((err) => {
              console.warn('Feedback module load failed:', err);
              notifyModuleLoadError();
            });
        }
        return;
      }

      const b = getBridge();
      const hasAdminAccess = Boolean(b?.isAdmin() || b?.isProgramAdmin?.() || b?.isAssistant?.());
      if (!adminExtrasLoaded && target.closest('#btnOpenAdminModal') && hasAdminAccess) {
        ensureAndSyncAdminExtras(
          { tabKey: b?.getAdminActiveTab() || 'hub', dir: 'up' },
          true
        );
      }
    },
    true
  );

  // Admin panel lazy triggers (tab switch / slot quick override)
  window.addEventListener('inonu-admin-tab-changed', (ev: Event) => {
    const b = getBridge();
    if (adminExtrasLoaded || !(b?.isAdmin() || b?.isProgramAdmin?.() || b?.isAssistant?.())) return;
    const detail = (ev as CustomEvent<{ tabKey?: string; dir?: string }>).detail;
    ensureAndSyncAdminExtras(detail, false);
  });

  window.addEventListener('inonu-admin-lock-changed', (ev: Event) => {
    const detail = ((ev as CustomEvent<{ locked?: boolean }>).detail || {});
    if (detail.locked || adminExtrasLoaded) return;
    const b = getBridge();
    const hasAdminAccess = Boolean(b?.isAdmin() || b?.isProgramAdmin?.() || b?.isAssistant?.());
    const modalEl = document.getElementById('adminModal');
    if (hasAdminAccess && modalEl && !modalEl.classList.contains('hidden')) {
      ensureAndSyncAdminExtras({ tabKey: b?.getAdminActiveTab() || 'hub', dir: 'up' }, true);
    }
  });

  window.addEventListener('inonu-open-override-editor', (ev: Event) => {
    const b = getBridge();
    if (adminExtrasLoaded || !(b?.isAdmin() || b?.canAccessAdminTab?.('extras-overrides'))) return;
    const detail = (ev as CustomEvent).detail;
    void ensureAdminExtras()
      .then(() => {
        window.dispatchEvent(new CustomEvent('inonu-open-override-editor', { detail }));
      })
      .catch((err) => {
        console.warn('Admin extras module load failed:', err);
        notifyModuleLoadError();
      });
  });

  const preloadAdminModulesIfPermitted = () => {
    const b = getBridge();
    if (adminExtrasLoaded || !(b?.isAdmin() || b?.isProgramAdmin?.() || b?.isAssistant?.())) return;
    void ensureAdminExtras().catch(() => {
      // retry on next modal open
    });
  };
  preloadAdminModulesIfPermitted();
  window.addEventListener('inonu-bridge-ready', preloadAdminModulesIfPermitted);
  window.addEventListener('inonu-program-admins-changed', preloadAdminModulesIfPermitted);

  // Tab-scoped lazy modules: load only when user opens that tab
  const checkTabLazyModules = (tabName?: string) => {
    const activeTab = tabName || getBridge()?.getState().activeTab || '';
    if (activeTab === 'food') {
      void ensureFoodRatings().catch(() => {
        // retry on next tab/menu event
      });
    }
  };

  window.addEventListener('inonu-tab-changed', (ev: Event) => {
    const detail = (ev as CustomEvent<{ tab?: string }>).detail;
    checkTabLazyModules(detail?.tab);
  });

  window.addEventListener('inonu-food-menu-sync', () => {
    if (getBridge()?.getState().activeTab === 'food') {
      void ensureFoodRatings().catch(() => {
        // retry on next sync
      });
    }
  });

  checkTabLazyModules();

  // Restore ongoing study room indicator silently in background only if student left a room open
  try {
    if (localStorage.getItem('inonu_active_study_room_v1')) {
      window.setTimeout(() => {
        void ensureStudyRooms().catch(() => {
          // ignore background restore failures
        });
      }, 1200);
    }
  } catch {
    // ignore storage access errors
  }
}
