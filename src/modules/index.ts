import { onBridgeReady } from './bridge.ts';
import { initLiveStore } from './liveStore.ts';
import { initMaintenanceGate } from './maintenanceGate.ts';
import { initBackNavigation } from './backNavigation.ts';
import { initLazyModules, scheduleDeferredEnhancements } from './lazyLoaders.ts';
import { initAdminErrorLogsUI } from './errorMonitor.ts';
import { initQuotaMonitor } from './quotaMonitor.ts';
import { initAdminPowerSuiteRuntime } from './adminPowerSuite.ts';
import { initCommitteeScores } from './committeeScores.ts';
import { initAdminBiometricAndLock } from './adminBiometricAndLock.ts';
import { initAdminCommandPalette } from './adminCommandPalette.ts';
import { initUxEnhancements } from './uxEnhancements.ts';
import { initPushNotifications } from './pushNotifications.ts';
import { initNotificationInboxAndReminders } from './notificationInboxAndReminders.ts';
import { ensureStudentSessionToken } from '../firebaseSync.ts';

export function initModularMenus(): void {
  initLiveStore();
  onBridgeReady(() => {
    initMaintenanceGate();
    initBackNavigation();
    initAdminErrorLogsUI();
    initQuotaMonitor();
    initAdminPowerSuiteRuntime();
    initAdminBiometricAndLock();
    initAdminCommandPalette();
    initUxEnhancements();
    initPushNotifications();
    initNotificationInboxAndReminders();
    initCommitteeScores();
    initLazyModules();
    scheduleDeferredEnhancements();
    void ensureStudentSessionToken();
  });
}
