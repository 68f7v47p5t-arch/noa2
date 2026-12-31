/// <reference lib="webworker" />
import { precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(self.clients.claim());
});

// Precache app shell assets injected by vite-plugin-pwa during production builds.
// Keep self.__WB_MANIFEST referenced exactly once as required by workbox injectManifest.
const manifestEntries = self.__WB_MANIFEST;
if (Array.isArray(manifestEntries) && manifestEntries.length > 0) {
  precacheAndRoute(manifestEntries);
}

interface IncomingPushPayload {
  title?: string;
  body?: string;
  tag?: string;
  kind?: string;
  url?: string;
  severity?: 'info' | 'warning' | 'error';
  requireInteraction?: boolean;
}

self.addEventListener('push', (event: PushEvent) => {
  let payload: IncomingPushPayload = {};
  try {
    payload = (event.data?.json() as IncomingPushPayload) ?? {};
  } catch {
    const text = event.data?.text() ?? '';
    payload = { title: 'إشعار جديد — عراق بيت', body: text };
  }

  const title = payload.title?.trim() || 'إشعار جديد — عراق بيت';
  const body = payload.body?.trim() || 'لديك تنبيه جديد من المنصة.';
  const kind = payload.kind ?? 'system';
  const tag = payload.tag || `nawat-${kind}-${Date.now()}`;
  const targetUrl =
    typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/';

  const options: NotificationOptions & { vibrate?: number[] } = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    dir: 'rtl',
    lang: 'ar',
    vibrate: kind === 'withdraw' || kind === 'otp' ? [250, 100, 250, 100, 250] : [180, 90, 180],
    requireInteraction:
      payload.requireInteraction ?? (kind === 'withdraw' || kind === 'otp'),
    data: {
      url: targetUrl,
      kind,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const data = (event.notification.data ?? {}) as { url?: string };
  const targetUrl =
    typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        return self.clients.openWindow(targetUrl);
      })
  );
});
