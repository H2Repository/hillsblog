import { AutoDiarySettings } from '../context/AuthContext';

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

export async function registerAutoDiaryBackgroundSync(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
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
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg?.active) {
        reg.active.postMessage({
          type: 'AUTO_DIARY_NOTIFY',
          title,
          body,
        });
        return;
      }
    }
    new Notification(title, { body, icon: '/icon.png', tag: 'hills-auto-diary-saved' });
  } catch {}
}

