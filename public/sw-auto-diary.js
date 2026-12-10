// Companion Service Worker handler for background auto-diary wakeups & notifications

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'hills-auto-diary-check') {
    event.waitUntil(notifyClientsToCheckAutoDiary());
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'hills-auto-diary-check') {
    event.waitUntil(notifyClientsToCheckAutoDiary());
  }
});

self.addEventListener('message', (event) => {
  const data = event && event.data ? event.data : {};
  if (data.type === 'AUTO_DIARY_NOTIFY' && self.registration && typeof self.registration.showNotification === 'function') {
    const title = String(data.title || "Hill's Blog 자동 일기 저장 완료");
    const body = String(data.body || '지정된 시간에 현재 위치 일기가 자동 저장되었습니다.');
    event.waitUntil(
      self.registration.showNotification(title, {
        body,
        icon: '/icon.png',
        badge: '/icon.png',
        tag: 'hills-auto-diary-saved',
        renotify: true,
        silent: false,
      }).catch(() => {})
    );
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
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});

async function notifyClientsToCheckAutoDiary() {
  try {
    const clientList = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of clientList) {
      client.postMessage({ type: 'AUTO_DIARY_SW_CHECK' });
    }
  } catch {}
}
