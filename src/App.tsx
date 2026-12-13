import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from 'react';
import { loadSchedulesDataset } from './data/schedules.ts';

declare global {
  interface Window {
    __INONU_BOOT_READY__?: boolean;
    __INONU_HARD_RESET_AND_RELOAD__?: (forceBust?: boolean) => void;
  }
}

function isChunkLoadFailure(err: unknown): boolean {
  const msg = String(err instanceof Error ? `${err.name} ${err.message}` : err || '');
  return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Load failed/i.test(
    msg,
  );
}

function unlockBlackScreenTrap(): void {
  try {
    document.documentElement.classList.remove('site-locked-locked');
  } catch {
    // ignore
  }
}

interface BoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error || 'Unknown error'),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.warn('App ErrorBoundary caught error:', error, info);
    unlockBlackScreenTrap();
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="fixed inset-0 z-[9999] flex items-center justify-center p-5 bg-black/75 backdrop-blur-md">
        <div className="ios-glass rounded-3xl max-w-sm w-full p-5 text-center space-y-3.5 shadow-2xl border border-slate-200/20">
          <p className="text-base font-bold text-slate-900 dark:text-white">Beklenmeyen Bir Hata Oluştu</p>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Uygulama önbelleğini temizleyip sayfayı yenileyerek devam edebilirsiniz.
          </p>
          <button
            type="button"
            onClick={() => {
              if (typeof window.__INONU_HARD_RESET_AND_RELOAD__ === 'function') {
                window.__INONU_HARD_RESET_AND_RELOAD__(true);
              } else {
                window.location.reload();
              }
            }}
            className="ios-press vibrant-cta-btn w-full min-h-[44px] px-4 py-2.5 rounded-2xl text-sm font-semibold"
          >
            Önbelleği Temizle ve Yenile
          </button>
        </div>
      </div>
    );
  }
}

function BootShell() {
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [bootFailed, setBootFailed] = useState(false);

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
    ])
      .then(([, legacyMod, modulesMod]) => {
        if (cancelled) return;
        try {
          legacyMod.initInonuApp();
        } catch (err) {
          console.error('initInonuApp error:', err);
          unlockBlackScreenTrap();
          setBootFailed(true);
          return;
        }
        try {
          modulesMod.initModularMenus();
        } catch (err) {
          console.warn('initModularMenus error:', err);
        }
        window.__INONU_BOOT_READY__ = true;
        document.getElementById('inonuBootRecoveryCard')?.remove();
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('App bootstrap module import failed:', err);
        unlockBlackScreenTrap();
        if (isChunkLoadFailure(err)) {
          try {
            const key = 'inonu_chunk_auto_recover_at_v1';
            const prev = Number(sessionStorage.getItem(key) || 0);
            if (!prev || Date.now() - prev > 20_000) {
              sessionStorage.setItem(key, String(Date.now()));
              if (typeof window.__INONU_HARD_RESET_AND_RELOAD__ === 'function') {
                window.__INONU_HARD_RESET_AND_RELOAD__(true);
                return;
              }
            }
          } catch {
            // ignore storage errors
          }
        }
        setBootFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      {mapsQuotaExceeded && (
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
      )}
      {bootFailed && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-5 bg-black/75 backdrop-blur-md">
          <div className="ios-glass rounded-3xl max-w-sm w-full p-5 text-center space-y-3.5 shadow-2xl border border-slate-200/20">
            <p className="text-base font-bold text-slate-900 dark:text-white">Uygulama Yüklenemedi</p>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Yeni bir sürüm yayınlanmış veya tarayıcı önbelleği eski kalmış olabilir. Yenileyerek düzeltebilirsiniz.
            </p>
            <button
              type="button"
              onClick={() => {
                if (typeof window.__INONU_HARD_RESET_AND_RELOAD__ === 'function') {
                  window.__INONU_HARD_RESET_AND_RELOAD__(true);
                } else {
                  window.location.reload();
                }
              }}
              className="ios-press vibrant-cta-btn w-full min-h-[44px] px-4 py-2.5 rounded-2xl text-sm font-semibold"
            >
              Önbelleği Temizle ve Yenile
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <BootShell />
    </AppErrorBoundary>
  );
}
