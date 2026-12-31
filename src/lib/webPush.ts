import { apiRequest } from './api';
import { setDeviceAlertsEnabled } from './notifications';

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true
  );
}

export function detectDefaultDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'هاتف / جهاز';
  const ua = navigator.userAgent;
  if (/iphone/i.test(ua)) return 'iPhone';
  if (/ipad/i.test(ua)) return 'iPad';
  if (/android/i.test(ua)) {
    const match = ua.match(/Android\s+[\d.]+;\s*([^;)]+)/i);
    if (match?.[1]) {
      return `Android (${match[1].trim().slice(0, 28)})`;
    }
    return 'هاتف Android';
  }
  if (/windows/i.test(ua)) return 'كمبيوتر Windows';
  if (/macintosh/i.test(ua)) return 'جهاز Mac';
  if (/linux/i.test(ua)) return 'جهاز Linux';
  return 'جهاز غير محدد';
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing && (existing.active || existing.installing || existing.waiting)) {
    return navigator.serviceWorker.ready;
  }

  // Try production sw.js first, fall back to vite-plugin-pwa dev SW endpoint
  const candidates: Array<{ url: string; options: RegistrationOptions }> = import.meta.env.PROD
    ? [{ url: '/sw.js', options: { scope: '/' } }]
    : [
        { url: '/dev-sw.js?dev-sw', options: { scope: '/', type: 'module' } },
        { url: '/sw.js', options: { scope: '/' } },
      ];

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      await navigator.serviceWorker.register(candidate.url, candidate.options);
      return await navigator.serviceWorker.ready;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error('تعذر تسجيل Service Worker على هذا الجهاز.');
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeDeviceToWebPush(deviceLabel?: string): Promise<{
  ok: boolean;
  endpoint?: string;
  subscriptionId?: string;
  error?: string;
  welcomeSent?: boolean;
}> {
  if (!isWebPushSupported()) {
    return {
      ok: false,
      error: isIosDevice()
        ? 'على iPhone: افتح التطبيق من Safari ← اضغط مشاركة ← إضافة إلى الشاشة الرئيسية، ثم افتحه من الأيقونة لتفعيل الإشعارات المباشرة.'
        : 'هذا المتصفح لا يدعم إشعارات الدفع المباشرة (Web Push). استخدم Chrome أو Edge.',
    };
  }

  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return {
      ok: false,
      error: 'يجب فتح الرابط عبر HTTPS لتفعيل الإشعارات المباشرة على الهاتف.',
    };
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        ok: false,
        error:
          permission === 'denied'
            ? 'تم رفض إذن الإشعارات. فعّله من إعدادات المتصفح أو إعدادات إشعارات الهاتف ثم أعد المحاولة.'
            : 'لم يتم منح إذن الإشعارات بعد.',
      };
    }

    setDeviceAlertsEnabled(true);

    const keyRes = await apiRequest<{ ok: boolean; publicKey?: string; error?: string }>(
      '/api/notifications/push/vapid-public-key'
    );
    if (!keyRes.ok || !keyRes.data?.publicKey) {
      return {
        ok: false,
        error: keyRes.error ?? keyRes.data?.error ?? 'تعذر جلب مفتاح الإشعارات من السيرفر.',
      };
    }

    const reg = await ensureServiceWorkerRegistration();
    let sub = await reg.pushManager.getSubscription();

    // If already subscribed with a different VAPID key, resubscribe cleanly
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyRes.data.publicKey),
      });
    }

    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return {
        ok: false,
        error: 'لم يُرجع المتصفح مفاتيح اشتراك صالحة. أعد المحاولة.',
      };
    }

    const label = (deviceLabel?.trim() || detectDefaultDeviceLabel()).slice(0, 60);
    const saveRes = await apiRequest<{
      ok: boolean;
      id?: string;
      welcomeSent?: boolean;
      error?: string;
    }>('/api/notifications/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        subscription: {
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
        },
        deviceLabel: label,
      }),
    });

    if (!saveRes.ok) {
      return {
        ok: false,
        error: saveRes.error ?? saveRes.data?.error ?? 'تعذر حفظ اشتراك الجهاز على السيرفر.',
      };
    }

    return {
      ok: true,
      endpoint: json.endpoint,
      subscriptionId: saveRes.data?.id,
      welcomeSent: saveRes.data?.welcomeSent,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'حدث خطأ أثناء تفعيل الإشعارات المباشرة على هذا الهاتف.',
    };
  }
}

export async function unsubscribeDeviceFromWebPush(endpointOverride?: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  try {
    let endpoint = endpointOverride;
    if (!endpoint && isWebPushSupported()) {
      const sub = await getCurrentPushSubscription();
      if (sub) {
        endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => undefined);
      }
    }
    if (endpoint) {
      await apiRequest('/api/notifications/push/subscribe', {
        method: 'DELETE',
        body: JSON.stringify({ endpoint }),
      });
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'تعذر إلغاء الاشتراك.',
    };
  }
}
