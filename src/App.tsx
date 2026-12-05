import { useEffect } from 'react';
import { loadSchedulesDataset } from './data/schedules.ts';

export default function App() {
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadSchedulesDataset(),
      import('./legacyApp.ts'),
      import('./modules/index.ts'),
    ]).then(([, legacyMod, modulesMod]) => {
      if (cancelled) return;
      legacyMod.initInonuApp();
      modulesMod.initModularMenus();
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
