// Companion Service Worker handler for background auto-diary wakeups, direct IndexedDB saves & notifications

const DB_NAME = 'hills_travel_storage_v5';
const DB_VERSION = 2;
const STORE_DIARIES = 'diaries';
const STORE_META = 'meta';

const LOCAL_EDIT_UNLOCKED_KEY = 'hills_blog_local_edit_unlocked_v3';
const AUTO_DIARY_SETTINGS_KEY = 'hills_blog_auto_diary_settings_v3';
const LAST_KNOWN_GPS_KEY = 'hills_last_known_gps_v1';
const SW_EXEC_GUARD_KEY = 'hills_sw_exec_guard_at';
const SW_LAST_SAVED_KEY = 'hills_sw_auto_saved_at';

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'hills-auto-diary-check') {
    event.waitUntil(handleBackgroundAutoDiaryWakeup());
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'hills-auto-diary-check') {
    event.waitUntil(handleBackgroundAutoDiaryWakeup());
  }
});

self.addEventListener('message', (event) => {
  const data = event && event.data ? event.data : {};
  if (data.type === 'AUTO_DIARY_NOTIFY' && self.registration && typeof self.registration.showNotification === 'function') {
    const title = String(data.title || "Hill's Blog 자동 일기 저장 완료");
    const body = String(data.body || '지정된 시간에 현재 위치 일기가 자동 저장되었습니다.');
    const iconUrl = new URL('icon.png', self.registration.scope).href;
    event.waitUntil(
      self.registration.showNotification(title, {
        body,
        icon: iconUrl,
        badge: iconUrl,
        tag: 'hills-auto-diary-saved',
        renotify: true,
        silent: false,
      }).catch(() => {})
    );
  } else if (data.type === 'AUTO_DIARY_SCHEDULE_SYNC') {
    const settings = data.settings;
    if (
      settings &&
      settings.enabled &&
      typeof settings.nextAutoDiaryAt === 'number' &&
      Date.now() >= settings.nextAutoDiaryAt
    ) {
      event.waitUntil(handleBackgroundAutoDiaryWakeup());
    }
  } else if (data.type === 'AUTO_DIARY_RUN_BACKGROUND_CHECK') {
    event.waitUntil(handleBackgroundAutoDiaryWakeup());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.postMessage({ type: 'AUTO_DIARY_SW_CHECK' });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(self.registration?.scope || '/');
      }
      return undefined;
    })
  );
});

function openSwDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_DIARIES)) {
        db.createObjectStore(STORE_DIARIES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbGetMeta(db, key) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbSetMeta(db, key, value) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB meta abort'));
      tx.objectStore(STORE_META).put({ key, value });
    } catch (err) {
      reject(err);
    }
  });
}

function idbGetAllDiaries(db) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_DIARIES, 'readonly');
      const req = tx.objectStore(STORE_DIARIES).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function idbPutDiary(db, entry) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_DIARIES, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB diary abort'));
      tx.objectStore(STORE_DIARIES).put(entry);
    } catch (err) {
      reject(err);
    }
  });
}

function clampInterval(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 60;
  return Math.max(1, Math.min(1440, Math.round(num)));
}

function normalizeTimeStr(val) {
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

function computeNextScheduledAt(settings, fromMs, anchorMs) {
  if (settings.scheduleMode === 'time') {
    const normalized = normalizeTimeStr(settings.scheduledTime);
    const parts = normalized.split(':');
    const target = new Date(fromMs);
    target.setHours(Number(parts[0]), Number(parts[1]), 0, 0);
    if (target.getTime() <= fromMs) {
      target.setDate(target.getDate() + 1);
    }
    return target.getTime();
  }
  const intervalMs = clampInterval(settings.intervalMinutes) * 60_000;
  if (anchorMs && Number.isFinite(anchorMs) && anchorMs > 0) {
    let next = anchorMs + intervalMs;
    if (next <= fromMs) {
      const missed = Math.floor((fromMs - next) / intervalMs) + 1;
      next += missed * intervalMs;
    }
    return next;
  }
  return fromMs + intervalMs;
}

function formatLocalDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function reverseGeocodeInSw(lat, lng) {
  const fallback = {
    address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
    region: `Location (${lat.toFixed(2)}, ${lng.toFixed(2)})`,
    landmark: undefined,
  };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return fallback;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) return fallback;
    const data = await res.json();
    const addr = data.address || {};
    const country = addr.country || '';
    const state = addr.state || addr.province || '';
    const city = addr.city || addr.town || addr.borough || addr.county || '';
    const suburb = addr.suburb || addr.quarter || addr.neighbourhood || addr.village || addr.city_district || '';
    const road = addr.road || addr.street || '';
    const houseNumber = addr.house_number || '';
    const landmark = data.name || addr.amenity || addr.tourism || addr.historic || addr.shop || undefined;
    const parts = [road, houseNumber, suburb, city, state, country].filter(Boolean);
    const fullAddress = data.display_name || parts.join(', ') || fallback.address;
    let shortRegion = '';
    if (city && suburb) shortRegion = `${city}, ${suburb}`;
    else if (state && city) shortRegion = `${state}, ${city}`;
    else if (city) shortRegion = city;
    else if (state) shortRegion = state;
    else if (suburb) shortRegion = suburb;
    else shortRegion = fullAddress.split(',')[0]?.trim() || '여행지';
    return {
      address: fullAddress,
      region: shortRegion,
      landmark: landmark || undefined,
    };
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function notifyClients(message) {
  try {
    const clientList = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of clientList) {
      client.postMessage(message);
    }
    return clientList.length;
  } catch {
    return 0;
  }
}

async function handleBackgroundAutoDiaryWakeup() {
  let db = null;
  try {
    const activeClientsCount = await notifyClients({ type: 'AUTO_DIARY_SW_CHECK' });
    // If a window tab is alive, give it a brief head start to perform live GPS + server push
    if (activeClientsCount > 0) {
      await new Promise((r) => setTimeout(r, 2500));
    }

    db = await openSwDb();
    const [unlocked, settings, guardAt] = await Promise.all([
      idbGetMeta(db, LOCAL_EDIT_UNLOCKED_KEY),
      idbGetMeta(db, AUTO_DIARY_SETTINGS_KEY),
      idbGetMeta(db, SW_EXEC_GUARD_KEY),
    ]);

    if (unlocked !== '1') return;
    if (!settings || !settings.enabled || !Number.isFinite(settings.nextAutoDiaryAt)) return;

    const nowMs = Date.now();
    if (nowMs < settings.nextAutoDiaryAt) return;
    if (settings.lastAutoDiaryAt && nowMs - settings.lastAutoDiaryAt < 20_000) return;
    if (guardAt && nowMs - Number(guardAt) < 25_000) return;

    await idbSetMeta(db, SW_EXEC_GUARD_KEY, nowMs);

    let pos = await idbGetMeta(db, LAST_KNOWN_GPS_KEY);
    if (!pos || !Number.isFinite(Number(pos.lat)) || !Number.isFinite(Number(pos.lng))) {
      const diaries = await idbGetAllDiaries(db);
      diaries.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      const latestWithLoc = diaries.find(
        (d) =>
          d &&
          d.location &&
          Number.isFinite(Number(d.location.lat)) &&
          Number.isFinite(Number(d.location.lng)) &&
          (Number(d.location.lat) !== 0 || Number(d.location.lng) !== 0)
      );
      if (latestWithLoc && latestWithLoc.location) {
        pos = {
          lat: Number(latestWithLoc.location.lat),
          lng: Number(latestWithLoc.location.lng),
          accuracy: Number(latestWithLoc.location.accuracy) || 100,
          timestamp: Number(latestWithLoc.updatedAt || latestWithLoc.createdAt || nowMs),
        };
      }
    }

    if (!pos || !Number.isFinite(Number(pos.lat)) || !Number.isFinite(Number(pos.lng))) {
      return;
    }

    const lat = Number(pos.lat);
    const lng = Number(pos.lng);
    const accuracy = Math.round(Number(pos.accuracy) || 100);
    const geoInfo = await reverseGeocodeInSw(lat, lng);

    const saveTimeMs = Date.now();
    const nowDate = new Date(saveTimeMs);
    const dateStr = formatLocalDate(nowDate);
    const timeStr = `${String(nowDate.getHours()).padStart(2, '0')}:${String(nowDate.getMinutes()).padStart(2, '0')}`;
    const placeLabel = geoInfo.landmark || geoInfo.region || geoInfo.address;
    const scheduleSummary =
      settings.scheduleMode === 'time'
        ? `지정 시각(${normalizeTimeStr(settings.scheduledTime)}) 자동 저장`
        : `설정 주기(${clampInterval(settings.intervalMinutes)}분) 자동 저장`;

    const autoEntry = {
      id: `diary-${saveTimeMs}`,
      date: dateStr,
      time: timeStr,
      title: `[자동 기록] ${placeLabel} (${timeStr})`,
      content: [
        '[자동 위치 확인 일기]',
        `• 기록 시각: ${dateStr} ${timeStr}`,
        `• 위치 지역: ${geoInfo.region}`,
        `• 상세 주소: ${geoInfo.address}`,
        `• GPS 좌표: ${lat.toFixed(5)}, ${lng.toFixed(5)} (정확도 ±${accuracy}m)`,
        '• 위치 방식: 백그라운드 서비스워커 직전 확인 GPS 기반 자동 저장',
        '',
        `${scheduleSummary}에 따라 백그라운드에서 현재 위치가 자동으로 일기에 기록되었습니다.`,
      ].join('\n'),
      location: {
        lat,
        lng,
        accuracy,
        address: geoInfo.address,
        region: geoInfo.region,
        landmark: geoInfo.landmark,
        isRealtimeGps: false,
        includeInDistance: true,
      },
      photos: [],
      weather: 'sunny',
      moodTags: ['#자동위치기록', '#자전거여행'],
      localInsights: {
        recommendedForSolo: '자동 위치 확인으로 기록된 이동 포인트입니다.',
      },
      rating: 5,
      includeInDistance: true,
      createdAt: saveTimeMs,
      updatedAt: saveTimeMs,
      isModified: false,
      localSyncStatus: 'not_on_server',
    };

    const nextScheduledAt = computeNextScheduledAt(
      settings,
      saveTimeMs,
      settings.nextAutoDiaryAt
    );

    const updatedSettings = {
      ...settings,
      lastAutoDiaryAt: saveTimeMs,
      nextAutoDiaryAt: nextScheduledAt,
    };

    await idbPutDiary(db, autoEntry);
    await Promise.all([
      idbSetMeta(db, AUTO_DIARY_SETTINGS_KEY, updatedSettings),
      idbSetMeta(db, SW_LAST_SAVED_KEY, saveTimeMs),
    ]);

    await notifyClients({
      type: 'AUTO_DIARY_SW_SAVED',
      entryId: autoEntry.id,
      savedAt: saveTimeMs,
    });

    if (self.registration && typeof self.registration.showNotification === 'function') {
      const iconUrl = new URL('icon.png', self.registration.scope).href;
      await self.registration.showNotification("Hill's Blog 자동 일기 저장", {
        body: `${placeLabel} (${timeStr}) 기록이 백그라운드에서 저장되었습니다.`,
        icon: iconUrl,
        badge: iconUrl,
        tag: 'hills-auto-diary-saved',
        renotify: true,
        silent: false,
      }).catch(() => {});
    }
  } catch {
  } finally {
    if (db) {
      try {
        db.close();
      } catch {}
    }
  }
}

