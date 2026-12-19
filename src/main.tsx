import './polyfills.ts';
import {createRoot} from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';

declare const __APP_BUILD_ID__: string;
import {initErrorMonitor} from './modules/errorMonitor.ts';
import {initAvesisProfiles} from './modules/avesisProfiles.ts';
import App from './App.tsx';
import './index.css';
import './styles/app.css';
import './styles/menus.css';
import {
  addOrUpdateCustomStudent,
  adminSaveStudentSettings,
  cacheLessonPdfBlob,
  checkStudentLoginStatus,
  checkStudentSessionActive,
  clearAdminWriteSecret,
  clearLessonPdfCache,
  clearStudentPrefsSessionSync,
  deleteAnnouncement,
  deleteCustomStudent,
  deleteLessonMaterial,
  deleteServerPdfByUrl,
  isR2ManagedPdfUrl,
  flushPendingStudentPrefsSync,
  getAppVersion,
  bumpAppVersion,
  downloadLessonMaterialChunks,
  generateLessonMaterialId,
  getCachedLessonPdfBlob,
  getLessonPdfCacheStats,
  hasAdminWriteSecret,
  isStaticDeployment,
  isStudentAlreadyRegistered,
  listAllAnnouncements,
  listCachedAnnouncements,
  loadActiveAnnouncements,
  loadAllAdminStudents,
  loadAllLessonMaterials,
  loadCloudStudentPrefs,
  loadSiteAccessSettings,
  lookupStudentForAdmin,
  lookupStudentWithCloud,
  publishDataJsonToGitHub,
  resolveStudentCloudKey,
  saveAnnouncement,
  saveCloudStudentPrefs,
  saveLessonMaterial,
  saveSiteAccessSettings,
  setAdminWriteSecret,
  buildCancelledLessonId,
  loadCancelledLessons,
  subscribeCancelledLessons,
  saveCancelledLesson,
  deleteCancelledLesson,
  loadExamCountdowns,
  subscribeExamCountdowns,
  saveExamCountdown,
  deleteExamCountdown,
  subscribeAnnouncements,
  subscribeCloudStudentPrefs,
  subscribeLessonMaterials,
  subscribeSiteAccessSettings,
  subscribeStudentAccountStatus,
  syncStaticCacheWithRemoteDataJson,
  updateAdminPassword,
  uploadLessonPdfFile,
  verifyAdminPassword,
  verifyAndUnlockAdmin,
  buildExportDataJson,
  exportSiteDataJsonObject,
  isFirebaseQuotaExceeded,
  onFirebaseQuotaChange,
  fetchFirebaseStudentDirectory,
  saveFirebaseStudentDirectory,
  subscribeFirebaseStudentDirectory,
  initFirebaseDirectorySync,
} from './cloudApi.ts';
import { loadSchedulesDataset } from './data/schedules.ts';
import {
  deriveAdminWriteSecret,
  deriveCloudDocId,
  hashStudentId,
  isAdminStudentHash,
  isAdminStudentId,
  isValidAuthHash,
  isValidCloudDocId,
  normalizeStudentId,
  verifyStudentHash,
  verifyStudentId,
} from './studentAllowlist.ts';

initErrorMonitor();
initAvesisProfiles();

// Tier 1 Google Maps Platform quota & auth failure listener
if (typeof window !== 'undefined') {
  (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  };
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    origConsoleError.apply(console, args);
    const msg = args.map((a) => String(a)).join(' ');
    if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  };
}

declare global {
  interface Window {
    __INONU_AUTH__?: {
      normalizeStudentId: typeof normalizeStudentId;
      verifyStudentId: typeof verifyStudentId;
      verifyStudentHash: typeof verifyStudentHash;
      deriveCloudDocId: typeof deriveCloudDocId;
      deriveAdminWriteSecret: typeof deriveAdminWriteSecret;
      hashStudentId: typeof hashStudentId;
      isValidCloudDocId: typeof isValidCloudDocId;
      isValidAuthHash: typeof isValidAuthHash;
      isAdminStudentId: typeof isAdminStudentId;
      isAdminStudentHash: typeof isAdminStudentHash;
      checkStudentLoginStatus: typeof checkStudentLoginStatus;
      checkStudentSessionActive: typeof checkStudentSessionActive;
      subscribeStudentAccountStatus: typeof subscribeStudentAccountStatus;
      isStudentAlreadyRegistered: typeof isStudentAlreadyRegistered;
      lookupStudentWithCloud: typeof lookupStudentWithCloud;
      verifyAdminPassword: typeof verifyAdminPassword;
      verifyAndUnlockAdmin: typeof verifyAndUnlockAdmin;
      setAdminWriteSecret: typeof setAdminWriteSecret;
      clearAdminWriteSecret: typeof clearAdminWriteSecret;
      hasAdminWriteSecret: typeof hasAdminWriteSecret;
      updateAdminPassword: typeof updateAdminPassword;
      loadSiteAccessSettings: typeof loadSiteAccessSettings;
      subscribeSiteAccessSettings: typeof subscribeSiteAccessSettings;
      saveSiteAccessSettings: typeof saveSiteAccessSettings;
      loadCloudStudentPrefs: typeof loadCloudStudentPrefs;
      saveCloudStudentPrefs: typeof saveCloudStudentPrefs;
      subscribeCloudStudentPrefs: typeof subscribeCloudStudentPrefs;
      clearStudentPrefsSessionSync: typeof clearStudentPrefsSessionSync;
      flushPendingStudentPrefsSync: typeof flushPendingStudentPrefsSync;
      resolveStudentCloudKey: typeof resolveStudentCloudKey;
      loadActiveAnnouncements: typeof loadActiveAnnouncements;
      subscribeAnnouncements: typeof subscribeAnnouncements;
      listAllAnnouncements: typeof listAllAnnouncements;
      listCachedAnnouncements: typeof listCachedAnnouncements;
      saveAnnouncement: typeof saveAnnouncement;
      deleteAnnouncement: typeof deleteAnnouncement;
      buildCancelledLessonId: typeof buildCancelledLessonId;
      loadCancelledLessons: typeof loadCancelledLessons;
      subscribeCancelledLessons: typeof subscribeCancelledLessons;
      saveCancelledLesson: typeof saveCancelledLesson;
      deleteCancelledLesson: typeof deleteCancelledLesson;
      loadExamCountdowns: typeof loadExamCountdowns;
      subscribeExamCountdowns: typeof subscribeExamCountdowns;
      saveExamCountdown: typeof saveExamCountdown;
      deleteExamCountdown: typeof deleteExamCountdown;
      loadAllLessonMaterials: typeof loadAllLessonMaterials;
      subscribeLessonMaterials: typeof subscribeLessonMaterials;
      saveLessonMaterial: typeof saveLessonMaterial;
      deleteLessonMaterial: typeof deleteLessonMaterial;
      uploadLessonPdfFile: typeof uploadLessonPdfFile;
      downloadLessonMaterialChunks: typeof downloadLessonMaterialChunks;
      getCachedLessonPdfBlob: typeof getCachedLessonPdfBlob;
      cacheLessonPdfBlob: typeof cacheLessonPdfBlob;
      getLessonPdfCacheStats: typeof getLessonPdfCacheStats;
      clearLessonPdfCache: typeof clearLessonPdfCache;
      generateLessonMaterialId: typeof generateLessonMaterialId;
      deleteServerPdfByUrl: typeof deleteServerPdfByUrl;
      isR2ManagedPdfUrl: typeof isR2ManagedPdfUrl;
      addOrUpdateCustomStudent: typeof addOrUpdateCustomStudent;
      deleteCustomStudent: typeof deleteCustomStudent;
      loadAllAdminStudents: typeof loadAllAdminStudents;
      lookupStudentForAdmin: typeof lookupStudentForAdmin;
      adminSaveStudentSettings: typeof adminSaveStudentSettings;
      getAppVersion: typeof getAppVersion;
      bumpAppVersion: typeof bumpAppVersion;
      isStaticDeployment: typeof isStaticDeployment;
      exportSiteDataJsonObject: typeof exportSiteDataJsonObject;
      buildExportDataJson: typeof buildExportDataJson;
      syncStaticCacheWithRemoteDataJson: typeof syncStaticCacheWithRemoteDataJson;
      publishDataJsonToGitHub: typeof publishDataJsonToGitHub;
      isFirebaseQuotaExceeded: typeof isFirebaseQuotaExceeded;
      onFirebaseQuotaChange: typeof onFirebaseQuotaChange;
      fetchFirebaseStudentDirectory: typeof fetchFirebaseStudentDirectory;
      saveFirebaseStudentDirectory: typeof saveFirebaseStudentDirectory;
      subscribeFirebaseStudentDirectory: typeof subscribeFirebaseStudentDirectory;
      initFirebaseDirectorySync: typeof initFirebaseDirectorySync;
    };
  }
}

window.__INONU_AUTH__ = {
  normalizeStudentId,
  verifyStudentId,
  verifyStudentHash,
  deriveCloudDocId,
  deriveAdminWriteSecret,
  hashStudentId,
  isValidCloudDocId,
  isValidAuthHash,
  isAdminStudentId,
  isAdminStudentHash,
  checkStudentLoginStatus,
  checkStudentSessionActive,
  subscribeStudentAccountStatus,
  isStudentAlreadyRegistered,
  lookupStudentWithCloud,
  verifyAdminPassword,
  verifyAndUnlockAdmin,
  setAdminWriteSecret,
  clearAdminWriteSecret,
  hasAdminWriteSecret,
  updateAdminPassword,
  loadSiteAccessSettings,
  subscribeSiteAccessSettings,
  saveSiteAccessSettings,
  loadCloudStudentPrefs,
  saveCloudStudentPrefs,
  subscribeCloudStudentPrefs,
  clearStudentPrefsSessionSync,
  flushPendingStudentPrefsSync,
  resolveStudentCloudKey,
  loadActiveAnnouncements,
  subscribeAnnouncements,
  listAllAnnouncements,
  listCachedAnnouncements,
  saveAnnouncement,
  deleteAnnouncement,
  buildCancelledLessonId,
  loadCancelledLessons,
  subscribeCancelledLessons,
  saveCancelledLesson,
  deleteCancelledLesson,
  loadExamCountdowns,
  subscribeExamCountdowns,
  saveExamCountdown,
  deleteExamCountdown,
  loadAllLessonMaterials,
  subscribeLessonMaterials,
  saveLessonMaterial,
  deleteLessonMaterial,
  uploadLessonPdfFile,
  downloadLessonMaterialChunks,
  getCachedLessonPdfBlob,
  cacheLessonPdfBlob,
  getLessonPdfCacheStats,
  clearLessonPdfCache,
  generateLessonMaterialId,
  deleteServerPdfByUrl,
  isR2ManagedPdfUrl,
  addOrUpdateCustomStudent,
  deleteCustomStudent,
  loadAllAdminStudents,
  lookupStudentForAdmin,
  adminSaveStudentSettings,
  getAppVersion,
  bumpAppVersion,
  isStaticDeployment,
  exportSiteDataJsonObject,
  buildExportDataJson,
  syncStaticCacheWithRemoteDataJson,
  publishDataJsonToGitHub,
  isFirebaseQuotaExceeded,
  onFirebaseQuotaChange,
  fetchFirebaseStudentDirectory,
  saveFirebaseStudentDirectory,
  subscribeFirebaseStudentDirectory,
  initFirebaseDirectorySync,
};
window.dispatchEvent(new Event('inonu-auth-ready'));
void loadSchedulesDataset();

if (import.meta.env.DEV) {
  const hasStaleDom = Boolean(document.getElementById('adminCloudAuthBar'));
  const cleanupDevSw = async () => {
    let changed = false;
    if ('serviceWorker' in navigator) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          if (await reg.unregister()) changed = true;
        }
      } catch {
        // Ignore SW cleanup errors in restricted iframes
      }
    }
    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        for (const key of keys) {
          if (key.includes('workbox') || key.includes('vite-plugin-pwa')) {
            if (await caches.delete(key)) changed = true;
          }
        }
      } catch {
        // Ignore CacheStorage errors
      }
    }
    try {
      if ((changed || hasStaleDom) && !sessionStorage.getItem('inonu_sw_reset_done')) {
        sessionStorage.setItem('inonu_sw_reset_done', '1');
        window.location.reload();
        return;
      }
      sessionStorage.removeItem('inonu_sw_reset_done');
    } catch {
      // Ignore sessionStorage errors in restricted or sandboxed iframes
    }
  };
  void cleanupDevSw();
} else {
  const updateSW = registerSW({
    immediate: true,
    onOfflineReady() {
      try {
        localStorage.setItem('inonu_pwa_offline_ready_v1', '1');
      } catch {
        // ignore
      }
      window.dispatchEvent(new CustomEvent('inonu-pwa-offline-ready'));
    },
    onNeedRefresh() {
      void updateSW(true);
      window.dispatchEvent(
        new CustomEvent('inonu-pwa-update-available', {
          detail: { applyUpdate: () => updateSW(true) },
        })
      );
    },
  });

  try {
    if (typeof window !== 'undefined' && 'caches' in window && window.caches && typeof window.caches.delete === 'function') {
      window.caches.delete('inonu-lazy-chunks-cache').catch(() => {});
    }
  } catch {
    // Ignore restricted CacheStorage errors (e.g., private browsing / in-app WebViews)
  }

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker) {
      let refreshing = false;
      const triggerSafeReload = () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      };

      navigator.serviceWorker.addEventListener('controllerchange', triggerSafeReload);

      const currentBuildId = typeof __APP_BUILD_ID__ === 'string' ? __APP_BUILD_ID__ : '';
      let lastVersionCheckMs = 0;

      const checkRemoteVersionAndReload = async (minGapMs = 12_000) => {
        if (!currentBuildId || currentBuildId === 'dev') return;
        if (refreshing) return;
        if (document.visibilityState === 'hidden') return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        const now = Date.now();
        if (now - lastVersionCheckMs < minGapMs) return;
        lastVersionCheckMs = now;
        try {
          const resp = await fetch(`./version.json?t=${now}`, {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          if (!resp.ok) return;
          const json = (await resp.json()) as { buildId?: string } | null;
          const remoteBuildId = typeof json?.buildId === 'string' ? json.buildId.trim() : '';
          if (!remoteBuildId || remoteBuildId === 'dev' || remoteBuildId === currentBuildId) return;
          try {
            if (sessionStorage.getItem('inonu_auto_reloaded_build_v1') === remoteBuildId) {
              return;
            }
            sessionStorage.setItem('inonu_auto_reloaded_build_v1', remoteBuildId);
          } catch {
            // ignore sessionStorage errors
          }
          // Ask SW to fetch the new bundle first, then reload automatically
          try {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) {
              await reg.update().catch(() => {});
              if (reg.waiting) {
                reg.waiting.postMessage({ type: 'SKIP_WAITING' });
              }
            }
          } catch {
            // ignore SW update errors
          }
          window.setTimeout(triggerSafeReload, 600);
        } catch {
          // offline or transient network error — skip silently
        }
      };

      if (navigator.serviceWorker.ready && typeof navigator.serviceWorker.ready.then === 'function') {
        navigator.serviceWorker.ready.then((reg) => {
          let lastUpdateCheckMs = Date.now();
          const triggerUpdateCheck = (minGapMs = 20_000) => {
            if (document.visibilityState === 'hidden') return;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
            const now = Date.now();
            if (now - lastUpdateCheckMs < minGapMs) return;
            lastUpdateCheckMs = now;
            reg.update().catch(() => {});
          };

          // Immediate update check on ready
          if (typeof navigator === 'undefined' || navigator.onLine !== false) {
            reg.update().catch(() => {});
          }

          window.setInterval(() => {
            triggerUpdateCheck(45_000);
          }, 60_000);

          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') triggerUpdateCheck(15_000);
          });
          window.addEventListener('focus', () => triggerUpdateCheck(15_000));
          window.addEventListener('pageshow', () => triggerUpdateCheck(15_000));
          window.addEventListener('online', () => triggerUpdateCheck(5_000));
        }).catch(() => {});
      }

      // Fast version.json check — catches updates immediately on entry when online
      window.setTimeout(() => {
        void checkRemoteVersionAndReload(0);
      }, 150);
      window.setInterval(() => {
        void checkRemoteVersionAndReload(35_000);
      }, 45_000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void checkRemoteVersionAndReload(10_000);
      });
      window.addEventListener('focus', () => void checkRemoteVersionAndReload(10_000));
      window.addEventListener('pageshow', () => void checkRemoteVersionAndReload(10_000));
      window.addEventListener('online', () => void checkRemoteVersionAndReload(3_000));
    }
  } catch {
    // Ignore restricted ServiceWorker errors in mobile WebViews
  }
}

// Ensure Escape consistently closes any open modal via its own close button
if (typeof window !== 'undefined') {
  const MODAL_CLOSE_MAP: ReadonlyArray<readonly [string, string]> = [
    ['adminDateTimeModal', 'btnCloseAdminDateTimeModal'],
    ['instructorModal', 'btnCloseInstructorModal'],
    ['paletteModal', 'btnClosePaletteModal'],
    ['dailyDateModal', 'btnCloseDailyDateModal'],
    ['foodDateModal', 'btnCloseFoodDateModal'],
    ['lessonPdfsModal', 'btnCloseLessonPdfsModal'],
    ['noteModal', 'btnCloseNoteModal'],
    ['groupModal', 'btnCloseGroupModal'],
    ['installModal', 'btnCloseInstallModal'],
    ['settingsMenuModal', 'btnCloseSettingsMenu'],
  ];
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    for (const [modalId, closeBtnId] of MODAL_CLOSE_MAP) {
      const modal = document.getElementById(modalId);
      if (modal && !modal.classList.contains('hidden')) {
        const closeBtn = document.getElementById(closeBtnId);
        if (closeBtn) {
          closeBtn.click();
          e.preventDefault();
          return;
        }
      }
    }
  });
}

createRoot(document.getElementById('root')!).render(<App />);
