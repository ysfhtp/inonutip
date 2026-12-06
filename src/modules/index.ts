import { onBridgeReady } from './bridge.ts';
import { initLiveStore } from './liveStore.ts';
import { initMaintenanceGate } from './maintenanceGate.ts';
import { initBackNavigation } from './backNavigation.ts';
import { initLazyModules, scheduleDeferredEnhancements } from './lazyLoaders.ts';
import { initAdminErrorLogsUI } from './errorMonitor.ts';

export function initModularMenus(): void {
  initLiveStore();
  onBridgeReady(() => {
    initMaintenanceGate();
    initBackNavigation();
    initAdminErrorLogsUI();
    initLazyModules();
    scheduleDeferredEnhancements();
  });
}
