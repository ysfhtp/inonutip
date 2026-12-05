import { useEffect } from 'react';
import { loadSchedulesDataset } from './data/schedules.ts';
import { initInonuApp } from './legacyApp.ts';
import { initModularMenus } from './modules/index.ts';

export default function App() {
  useEffect(() => {
    let cancelled = false;
    void loadSchedulesDataset().then(() => {
      if (cancelled) return;
      initInonuApp();
      initModularMenus();
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
