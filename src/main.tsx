import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import 'leaflet/dist/leaflet.css';
import { LanguageProvider } from './context/LanguageContext';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { registerSW } from 'virtual:pwa-register';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMessage: string }
> {
  declare props: { children: React.ReactNode };
  state: { hasError: boolean; errorMessage: string } = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      errorMessage: error?.message || '알 수 없는 화면 오류가 발생했습니다.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('[AppErrorBoundary]', error);
  }

  private handleResetAppCache = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
    } catch {}
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh flex items-center justify-center p-6 bg-stone-100 dark:bg-stone-950 text-stone-900 dark:text-stone-100">
          <div className="max-w-sm w-full rounded-2xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-5 shadow-xl space-y-3 text-center">
            <h1 className="text-base font-bold">화면을 불러오는 중 문제가 발생했습니다</h1>
            <p className="text-xs text-stone-500 dark:text-stone-400 break-words">
              {this.state.errorMessage}
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="w-full py-2.5 px-4 rounded-xl bg-amber-600 text-white text-sm font-bold cursor-pointer"
              >
                다시 불러오기
              </button>
              <button
                type="button"
                onClick={this.handleResetAppCache}
                className="w-full py-2 px-4 rounded-xl bg-stone-200 dark:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-semibold cursor-pointer"
              >
                앱 캐시 초기화 후 재실행 (일기 데이터 유지)
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Register service worker for full offline support and clean up mismatched legacy scope registrations
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  const baseUrl = import.meta.env.BASE_URL || '/';
  if (baseUrl === '/') {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        regs.forEach((reg) => {
          const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
          if (scriptUrl.includes('/hillsblog/')) {
            reg.unregister().catch(() => {});
          }
        });
      })
      .catch(() => {});
  }

  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) return;
    try {
      const lastReload = Number(sessionStorage.getItem('hills_sw_reload_at') || 0);
      if (Date.now() - lastReload < 10_000) return;
      sessionStorage.setItem('hills_sw_reload_at', String(Date.now()));
    } catch {}
    refreshing = true;
    window.location.reload();
  });
}

registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (registration && typeof navigator !== 'undefined' && navigator.onLine) {
      registration.update().catch(() => {});
    }
  },
  onRegisterError(error) {
    console.warn('[PWA] Service worker registration error:', error);
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <LanguageProvider>
            <App />
          </LanguageProvider>
        </AuthProvider>
      </ThemeProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
