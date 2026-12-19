import { onBridgeReady, getBridge } from './bridge.ts';
import { initLiveStore } from './liveStore.ts';
import { initMaintenanceGate } from './maintenanceGate.ts';
import { initBackNavigation } from './backNavigation.ts';
import { initLazyModules, scheduleDeferredEnhancements } from './lazyLoaders.ts';
import { initAdminErrorLogsUI } from './errorMonitor.ts';
import { initQuotaMonitor } from './quotaMonitor.ts';
import { initCommitteeScores } from './committeeScores.ts';
import { initUxEnhancements } from './uxEnhancements.ts';
import { initPushNotifications } from './pushNotifications.ts';
import { initNotificationInboxAndReminders } from './notificationInboxAndReminders.ts';
import { ensureStudentSessionToken } from '../firebaseSync.ts';

let adminSuiteBooted = false;
let adminSuiteBootPromise: Promise<void> | null = null;

function ensureAdminModulesLoaded(): Promise<void> {
  if (adminSuiteBooted) return Promise.resolve();
  if (!adminSuiteBootPromise) {
    adminSuiteBootPromise = Promise.all([
      import('./adminPowerSuite.ts'),
      import('./adminBiometricAndLock.ts'),
      import('./adminCommandPalette.ts'),
    ])
      .then(([powerMod, bioMod, cmdMod]) => {
        powerMod.initAdminPowerSuiteRuntime();
        bioMod.initAdminBiometricAndLock();
        cmdMod.initAdminCommandPalette();
        adminSuiteBooted = true;
      })
      .catch((err) => {
        adminSuiteBootPromise = null;
        console.warn('Admin modules lazy load failed:', err);
      });
  }
  return adminSuiteBootPromise;
}

export function initModularMenus(): void {
  initLiveStore();
  onBridgeReady(() => {
    initMaintenanceGate();
    initBackNavigation();
    initAdminErrorLogsUI();
    initQuotaMonitor();
    initUxEnhancements();
    initPushNotifications();
    initNotificationInboxAndReminders();
    initCommitteeScores();
    initLazyModules();
    scheduleDeferredEnhancements();
    void ensureStudentSessionToken();

    // Load heavy admin modules (~240 KB) only for admin sessions or when admin modal is opened
    const maybeLoadAdmin = () => {
      const s = getBridge()?.getSession?.();
      if (s?.isAdmin || s?.isProgramAdmin) {
        void ensureAdminModulesLoaded();
      }
    };
    maybeLoadAdmin();
    window.addEventListener('inonu-ui-sync', maybeLoadAdmin);
    window.addEventListener('inonu-program-admins-changed', maybeLoadAdmin);
    document.getElementById('btnOpenAdminModal')?.addEventListener('click', () => {
      void ensureAdminModulesLoaded();
    });
  });
}
