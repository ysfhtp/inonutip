import { useEffect, useState } from 'react';
import { loadSchedulesDataset } from './data/schedules.ts';

export default function App() {
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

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

  if (!mapsQuotaExceeded) return null;

  return (
    <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
      <span>
        Google Maps Platform quota reached. If you are the app owner, visit{' '}
        <a
          href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
          target="_blank"
          rel="noopener noreferrer"
          className="underline font-semibold text-amber-950 hover:text-amber-800"
        >
          maps developer site
        </a>{' '}
        for instructions to update your account.
      </span>
    </div>
  );
}
