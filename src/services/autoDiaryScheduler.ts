import type { AutoDiarySettings } from '../context/AuthContext';

const AUTO_DIARY_EXEC_LOCK_KEY = 'hills_auto_diary_exec_lock_v1';
const TAB_INSTANCE_ID = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function clampAutoDiaryInterval(val: number): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 60;
  return Math.max(1, Math.min(1440, Math.round(num)));
}

export function normalizeScheduledTime(val?: string | null): string {
  if (typeof val === 'string') {
    const match = val.trim().match(/^(\d{1,2}):(\d{1,2})$/);
    if (match) {
      const hh = Math.max(0, Math.min(23, Number(match[1])));
      const mm = Math.max(0, Math.min(59, Number(match[2])));
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
  }
  return '18:00';
}

export function computeNextAutoDiaryAt(
  settings: Pick<AutoDiarySettings, 'scheduleMode' | 'intervalMinutes' | 'scheduledTime'>,
  fromMs: number = Date.now(),
  anchorMs?: number | null
): number {
  if (settings.scheduleMode === 'time') {
    const normalized = normalizeScheduledTime(settings.scheduledTime);
    const [hhStr, mmStr] = normalized.split(':');
    const hh = Number(hhStr);
    const mm = Number(mmStr);
    const target = new Date(fromMs);
    target.setHours(hh, mm, 0, 0);
    if (target.getTime() <= fromMs) {
      target.setDate(target.getDate() + 1);
    }
    return target.getTime();
  }

  const intervalMs = clampAutoDiaryInterval(settings.intervalMinutes) * 60_000;
  if (anchorMs && Number.isFinite(anchorMs) && anchorMs > 0) {
    let next = anchorMs + intervalMs;
    if (next <= fromMs) {
      const missedSteps = Math.floor((fromMs - next) / intervalMs) + 1;
      next += missedSteps * intervalMs;
    }
    return next;
  }

  return fromMs + intervalMs;
}

export function formatScheduledClock(
  ts: number | null,
  options?: { includeSeconds?: boolean; showTomorrowPrefix?: boolean }
): string {
  if (!ts) return '-';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const timeText = options?.includeSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;

  if (options?.showTomorrowPrefix) {
    const now = new Date();
    const isSameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (!isSameDay) {
      const mon = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${mon}/${day} ${timeText}`;
    }
  }
  return timeText;
}

export function acquireAutoDiaryCrossTabLock(scheduledFor: number | null): boolean {
  try {
    const now = Date.now();
    const raw = localStorage.getItem(AUTO_DIARY_EXEC_LOCK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        tabId?: string;
        acquiredAt?: number;
        scheduledFor?: number | null;
      };
      const age = now - Number(parsed.acquiredAt || 0);
      if (parsed.tabId && parsed.tabId !== TAB_INSTANCE_ID && age < 35_000) {
        return false;
      }
      if (
        scheduledFor &&
        parsed.scheduledFor === scheduledFor &&
        parsed.tabId !== TAB_INSTANCE_ID &&
        age < 120_000
      ) {
        return false;
      }
    }
    localStorage.setItem(
      AUTO_DIARY_EXEC_LOCK_KEY,
      JSON.stringify({
        tabId: TAB_INSTANCE_ID,
        acquiredAt: now,
        scheduledFor,
      })
    );
    return true;
  } catch {
    return true;
  }
}

export function releaseAutoDiaryCrossTabLock(): void {
  try {
    const raw = localStorage.getItem(AUTO_DIARY_EXEC_LOCK_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { tabId?: string };
    if (parsed.tabId === TAB_INSTANCE_ID) {
      localStorage.removeItem(AUTO_DIARY_EXEC_LOCK_KEY);
    }
  } catch {}
}

export interface AutoDiaryWorkerController {
  schedule: (targetAt: number | null) => void;
  stop: () => void;
  dispose: () => void;
}

const WORKER_SCRIPT = `
let exactTimeout = null;
let heartbeat = null;
let targetAt = null;

function clearTimers() {
  if (exactTimeout !== null) {
    clearTimeout(exactTimeout);
    exactTimeout = null;
  }
  if (heartbeat !== null) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
}

function checkDue() {
  if (typeof targetAt === 'number' && Date.now() >= targetAt) {
    self.postMessage({ type: 'DUE', targetAt: targetAt });
  }
}

self.onmessage = function(event) {
  var msg = event && event.data ? event.data : {};
  if (msg.type === 'SCHEDULE') {
    clearTimers();
    targetAt = typeof msg.targetAt === 'number' && isFinite(msg.targetAt) ? msg.targetAt : null;
    if (targetAt !== null) {
      var rawDelay = Math.max(0, targetAt - Date.now());
      var delay = Math.min(rawDelay === 0 ? 0 : rawDelay + 30, 2147483647);
      exactTimeout = setTimeout(checkDue, delay);
      heartbeat = setInterval(checkDue, 2000);
      if (delay === 0) {
        checkDue();
      }
    }
  } else if (msg.type === 'STOP') {
    clearTimers();
    targetAt = null;
  }
};
`;

export function createAutoDiaryWorker(onDue: () => void): AutoDiaryWorkerController {
  let worker: Worker | null = null;
  let blobUrl: string | null = null;
  let fallbackTimeout: number | null = null;
  let fallbackInterval: number | null = null;
  let currentTargetAt: number | null = null;

  const clearFallback = () => {
    if (fallbackTimeout !== null) {
      window.clearTimeout(fallbackTimeout);
      fallbackTimeout = null;
    }
    if (fallbackInterval !== null) {
      window.clearInterval(fallbackInterval);
      fallbackInterval = null;
    }
  };

  try {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
      const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);
      worker.onmessage = (e) => {
        if (e?.data?.type === 'DUE') {
          onDue();
        }
      };
      worker.onerror = () => {
        // Fallback timers remain active on main thread as well
      };
    }
  } catch {
    worker = null;
  }

  const schedule = (targetAt: number | null) => {
    currentTargetAt = targetAt;
    clearFallback();

    if (worker) {
      try {
        worker.postMessage({ type: 'SCHEDULE', targetAt });
      } catch {}
    }

    if (targetAt !== null) {
      const rawDelay = Math.max(0, targetAt - Date.now());
      const delay = Math.min(rawDelay === 0 ? 0 : rawDelay + 30, 2_147_483_647);
      fallbackTimeout = window.setTimeout(() => {
        if (currentTargetAt !== null && Date.now() >= currentTargetAt) {
          onDue();
        }
      }, delay);
      fallbackInterval = window.setInterval(() => {
        if (currentTargetAt !== null && Date.now() >= currentTargetAt) {
          onDue();
        }
      }, 10_000);
    }
  };

  const stop = () => {
    currentTargetAt = null;
    clearFallback();
    if (worker) {
      try {
        worker.postMessage({ type: 'STOP' });
      } catch {}
    }
  };

  const dispose = () => {
    stop();
    if (worker) {
      try {
        worker.terminate();
      } catch {}
      worker = null;
    }
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
      blobUrl = null;
    }
  };

  return { schedule, stop, dispose };
}

async function getActiveSwRegistration(
  timeoutMs: number = 1500
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;
    if (!existing && !navigator.serviceWorker.controller) {
      return null;
    }
    const readyOrTimeout = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready.catch(() => null),
      new Promise<null>((resolve) => {
        window.setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return readyOrTimeout;
  } catch {
    return null;
  }
}

export async function syncAutoDiaryScheduleToSw(settings: AutoDiarySettings): Promise<void> {
  try {
    const reg = await getActiveSwRegistration();
    if (reg?.active) {
      reg.active.postMessage({
        type: 'AUTO_DIARY_SCHEDULE_SYNC',
        settings,
      });
    }
  } catch {}
}

export async function registerAutoDiaryBackgroundSync(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await getActiveSwRegistration();
    if (!reg) return;
    const periodicSync = (reg as any)?.periodicSync;
    if (periodicSync && typeof periodicSync.register === 'function') {
      await periodicSync.register('hills-auto-diary-check', { minInterval: 60_000 }).catch(() => {});
    }
    const syncMgr = (reg as any)?.sync;
    if (syncMgr && typeof syncMgr.register === 'function') {
      await syncMgr.register('hills-auto-diary-check').catch(() => {});
    }
  } catch {}
}

export async function notifyAutoDiarySavedInBackground(title: string, body: string): Promise<void> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  try {
    const reg = await getActiveSwRegistration();
    if (reg?.active) {
      reg.active.postMessage({
        type: 'AUTO_DIARY_NOTIFY',
        title,
        body,
      });
      return;
    }
    const iconUrl = `${import.meta.env.BASE_URL || '/'}icon.png`;
    new Notification(title, { body, icon: iconUrl, tag: 'hills-auto-diary-saved' });
  } catch {}
}

export interface BackgroundKeepAliveStatus {
  active: boolean;
  blockedByAutoplay: boolean;
}

export interface BackgroundKeepAliveController {
  start: () => Promise<void>;
  stop: () => void;
  unlockFromGesture: () => void;
  setSuspended: (suspended: boolean) => void;
}

function setAmbientAudioSession(): void {
  if (typeof navigator === 'undefined') return;
  try {
    const audioSession = (navigator as any).audioSession;
    if (audioSession && 'type' in audioSession && audioSession.type !== 'ambient') {
      audioSession.type = 'ambient';
    }
  } catch {}
}

function createSilentWavBlobUrl(): string | null {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined') return null;
  try {
    const sampleRate = 8000;
    const numSamples = sampleRate; // 1 second mono 8-bit PCM
    const buffer = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buffer);

    const writeAscii = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + numSamples, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // AudioFormat = PCM
    view.setUint16(22, 1, true); // NumChannels = 1
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true); // ByteRate = SampleRate * 1 * 1
    view.setUint16(32, 1, true); // BlockAlign
    view.setUint16(34, 8, true); // BitsPerSample
    writeAscii(36, 'data');
    view.setUint32(40, numSamples, true);

    // 8-bit unsigned PCM silence = 0x80
    const pcmBytes = new Uint8Array(buffer, 44);
    pcmBytes.fill(0x80);

    const blob = new Blob([buffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/**
 * Keeps the browser tab / PWA alive in the background across app switches and screen-off states
 * using an active silent audio loop paired with a held Web Lock, while respecting external music apps.
 */
export function createBackgroundKeepAlive(
  onStatusChange?: (status: BackgroundKeepAliveStatus) => void
): BackgroundKeepAliveController {
  let disposed = false;
  let started = false;
  let suspended = false;
  let audioEl: HTMLAudioElement | null = null;
  let blobUrl: string | null = null;
  let lockReleaseResolve: (() => void) | null = null;
  let gestureListenersAttached = false;

  const notify = (active: boolean, blockedByAutoplay: boolean) => {
    if (disposed && active) return;
    onStatusChange?.({ active, blockedByAutoplay });
  };

  const detachGestureListeners = () => {
    if (!gestureListenersAttached || typeof window === 'undefined') return;
    gestureListenersAttached = false;
    window.removeEventListener('pointerdown', handleGestureUnlock, true);
    window.removeEventListener('keydown', handleGestureUnlock, true);
    window.removeEventListener('touchstart', handleGestureUnlock, true);
  };

  const tryPlay = async (): Promise<void> => {
    if (disposed || !started || suspended || !audioEl) return;
    try {
      // Request ambient mixing on supported browsers (iOS Safari 16.4+) so external music does not pause.
      setAmbientAudioSession();
      await audioEl.play();
      if (disposed || !started || suspended) {
        if (suspended && audioEl && !audioEl.paused) {
          try {
            audioEl.pause();
          } catch {}
        }
        return;
      }
      detachGestureListeners();
      notify(true, false);
    } catch (err: any) {
      if (disposed || !started || suspended) return;
      const name = String(err?.name || '');
      const isAutoplayBlocked =
        name === 'NotAllowedError' || String(err?.message || '').toLowerCase().includes('user didn');
      if (isAutoplayBlocked) {
        attachGestureListeners();
      }
      notify(false, isAutoplayBlocked);
    }
  };

  function handleGestureUnlock(event?: Event) {
    if (disposed || !started) {
      detachGestureListeners();
      return;
    }
    if (suspended) return;

    const target = event?.target as HTMLElement | null;
    if (target?.closest?.('[data-skip-keepalive-unlock="true"], #diary-editor-modal')) {
      return;
    }

    tryPlay().catch(() => {});
  }

  const attachGestureListeners = () => {
    if (gestureListenersAttached || typeof window === 'undefined') return;
    gestureListenersAttached = true;
    window.addEventListener('pointerdown', handleGestureUnlock, { capture: true, passive: true });
    window.addEventListener('keydown', handleGestureUnlock, { capture: true, passive: true });
    window.addEventListener('touchstart', handleGestureUnlock, { capture: true, passive: true });
  };

  const handlePause = () => {
    if (disposed || !started || !audioEl) return;
    if (audioEl.paused) {
      // Do not aggressively retry play() on pause — if an external music app or OS paused
      // our silent audio to preserve music playback, yield audio focus instead of fighting it.
      notify(false, false);
    }
  };

  const acquireWebLock = () => {
    if (lockReleaseResolve || typeof navigator === 'undefined') return;
    const locksApi = (navigator as any)?.locks;
    if (!locksApi || typeof locksApi.request !== 'function') return;
    try {
      locksApi
        .request('hills_auto_diary_bg_keepalive', { mode: 'exclusive', ifAvailable: true }, (lock: any) => {
          if (!lock || disposed || !started) {
            return Promise.resolve();
          }
          return new Promise<void>((resolve) => {
            if (disposed || !started) {
              resolve();
              return;
            }
            lockReleaseResolve = resolve;
          });
        })
        .catch(() => {});
    } catch {}
  };

  const start = async (): Promise<void> => {
    if (disposed || started || typeof window === 'undefined') return;
    started = true;
    acquireWebLock();
    setAmbientAudioSession();

    if (typeof Audio !== 'undefined') {
      blobUrl = createSilentWavBlobUrl();
      if (blobUrl) {
        const audio = new Audio(blobUrl);
        audio.loop = true;
        audio.preload = 'auto';
        audio.volume = 0.01; // Non-zero & unmuted so OS scheduler exempts tab from background throttling
        audio.setAttribute('playsinline', 'true');
        audio.addEventListener('pause', handlePause);
        audioEl = audio;
        if (!suspended) {
          await tryPlay();
        }
        return;
      }
    }

    // Fallback when Audio is unavailable: Web Lock alone still runs
    notify(Boolean(lockReleaseResolve), false);
  };

  const setSuspended = (nextSuspended: boolean) => {
    if (disposed || suspended === nextSuspended) return;
    suspended = nextSuspended;
    if (suspended) {
      if (audioEl && !audioEl.paused) {
        try {
          audioEl.pause();
        } catch {}
      }
      notify(false, false);
    } else if (started && audioEl?.paused) {
      attachGestureListeners();
    }
  };

  const unlockFromGesture = () => {
    if (!disposed && started && !suspended && audioEl?.paused) {
      tryPlay().catch(() => {});
    }
  };

  const stop = () => {
    disposed = true;
    started = false;
    suspended = false;
    detachGestureListeners();
    if (audioEl) {
      try {
        audioEl.removeEventListener('pause', handlePause);
        audioEl.pause();
        audioEl.removeAttribute('src');
        audioEl.load();
      } catch {}
      audioEl = null;
    }
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
      blobUrl = null;
    }
    if (lockReleaseResolve) {
      try {
        lockReleaseResolve();
      } catch {}
      lockReleaseResolve = null;
    }
    onStatusChange?.({ active: false, blockedByAutoplay: false });
  };

  return { start, stop, unlockFromGesture, setSuspended };
}

