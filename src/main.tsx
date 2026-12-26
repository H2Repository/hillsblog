import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import 'leaflet/dist/leaflet.css';
import './index.css';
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
    (window as any).__HILLS_BOOTED__ = true;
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
        await Promise.all(
          keys
            .filter((k) => !k.startsWith('osm-tile-cache'))
            .map((k) => caches.delete(k).catch(() => false))
        );
      }
    } catch {}
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-dvh flex items-center justify-center p-6 bg-stone-100 dark:bg-stone-950 text-stone-900 dark:text-stone-100"
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            boxSizing: 'border-box',
            fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
          }}
        >
          <div
            className="max-w-sm w-full rounded-2xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-5 shadow-xl space-y-3 text-center"
            style={{
              width: '100%',
              maxWidth: '360px',
              borderRadius: '16px',
              padding: '20px',
              textAlign: 'center',
              border: '1px solid rgba(168, 162, 158, 0.3)',
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.22)',
            }}
          >
            <h1 className="text-base font-bold" style={{ fontSize: '16px', fontWeight: 700, marginBottom: '8px' }}>
              화면을 불러오는 중 문제가 발생했습니다
            </h1>
            <p
              className="text-xs text-stone-500 dark:text-stone-400 break-words"
              style={{ fontSize: '12px', opacity: 0.8, wordBreak: 'break-word', marginBottom: '16px' }}
            >
              {this.state.errorMessage}
            </p>
            <div className="flex flex-col gap-2 pt-1" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="w-full py-2.5 px-4 rounded-xl bg-amber-600 text-white text-sm font-bold cursor-pointer"
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  border: 'none',
                  borderRadius: '12px',
                  backgroundColor: '#d97706',
                  color: '#ffffff',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                다시 불러오기
              </button>
              <button
                type="button"
                onClick={this.handleResetAppCache}
                className="w-full py-2 px-4 rounded-xl bg-stone-200 dark:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-semibold cursor-pointer"
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  border: 'none',
                  borderRadius: '12px',
                  backgroundColor: '#57534e',
                  color: '#f5f5f4',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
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
try {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const baseUrl = import.meta.env.BASE_URL || '/';
    if (baseUrl === '/') {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          regs.forEach((reg) => {
            const scriptUrl =
              reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
            if (scriptUrl.includes('/hillsblog/')) {
              reg.unregister().catch(() => {});
            }
          });
        })
        .catch(() => {});
    }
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
} catch (swErr) {
  console.warn('[PWA] Service worker init skipped:', swErr);
}

const rootElement = document.getElementById('root');
if (rootElement) {
  (window as any).__HILLS_BOOTED__ = true;
  try {
    sessionStorage.removeItem('hills_boot_auto_recover');
  } catch {}
  createRoot(rootElement).render(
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
}
