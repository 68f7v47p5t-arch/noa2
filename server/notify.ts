import * as webpushNamespace from 'web-push';
import type { SentAlertLogEntry, WebPushStatus } from '../src/types';
import {
  getNotificationPrefs,
  getPushSubscriptions,
  getSafePushSubscriptions,
  getSecretValue,
  getStoredVapidKeys,
  recordAlertHistory,
  removePushSubscription,
  setStoredVapidKeys,
  updatePushSubscriptionStatus,
  type StoredPushSubscription,
  type StoredVapidKeys,
} from './store';

// Support both tsx/Node ESM namespace exports and CJS default-interop bundles
const webpush: typeof webpushNamespace =
  (webpushNamespace as unknown as { default?: typeof webpushNamespace }).default ??
  webpushNamespace;

export interface PhoneAlertPayload {
  title: string;
  body: string;
  severity?: 'info' | 'warning' | 'error';
  kind?: SentAlertLogEntry['kind'];
  skipPrefsCheck?: boolean;
  url?: string;
}

export interface PhoneAlertStatus {
  telegramConfigured: boolean;
  botTokenSet: boolean;
  chatIdSet: boolean;
  webPush: WebPushStatus;
}

type AlertSentListener = (entry: SentAlertLogEntry) => void;
let alertSentListener: AlertSentListener | null = null;
let cachedVapid: StoredVapidKeys | null = null;

function ensureVapidKeys(): StoredVapidKeys {
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  const envSubj = process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@nawat-studio.local';

  if (envPub && envPriv) {
    if (
      !cachedVapid ||
      cachedVapid.publicKey !== envPub ||
      cachedVapid.privateKey !== envPriv ||
      cachedVapid.subject !== envSubj
    ) {
      cachedVapid = { publicKey: envPub, privateKey: envPriv, subject: envSubj };
      webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
    }
    return cachedVapid;
  }

  if (!cachedVapid) {
    const stored = getStoredVapidKeys();
    if (stored?.publicKey && stored?.privateKey) {
      cachedVapid = stored;
    } else {
      const generated = webpush.generateVAPIDKeys();
      cachedVapid = setStoredVapidKeys({
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        subject: envSubj,
      });
    }
    webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
  }
  return cachedVapid;
}

export function getPublicVapidKey(): string {
  return ensureVapidKeys().publicKey;
}

export function getWebPushStatus(): WebPushStatus {
  const keys = ensureVapidKeys();
  const safeSubs = getSafePushSubscriptions();
  return {
    configured: Boolean(keys.publicKey && keys.privateKey),
    publicKey: keys.publicKey,
    subscriptionCount: safeSubs.length,
    subscriptions: safeSubs,
  };
}

export function isValidPushEndpoint(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function setAlertSentListener(listener: AlertSentListener | null): void {
  alertSentListener = listener;
}

export function getPhoneAlertStatus(): PhoneAlertStatus {
  const token = getSecretValue('TELEGRAM_BOT_TOKEN');
  const chatId = getSecretValue('TELEGRAM_CHAT_ID');
  return {
    telegramConfigured: Boolean(token && chatId),
    botTokenSet: Boolean(token),
    chatIdSet: Boolean(chatId),
    webPush: getWebPushStatus(),
  };
}

export function isValidTelegramToken(token: string): boolean {
  return /^\d{5,16}:[A-Za-z0-9_-]{20,}$/.test(token.trim());
}

export function isValidChatId(chatId: string): boolean {
  return /^-?[0-9]{4,20}$/.test(chatId.trim()) || /^@[a-zA-Z0-9_]{5,40}$/.test(chatId.trim());
}

function formatKindHeader(kind: SentAlertLogEntry['kind'], severity?: 'info' | 'warning' | 'error'): string {
  switch (kind) {
    case 'withdraw':
      return '🔴 طلب سحب جديد — عراق بيت';
    case 'deposit':
      return '🟢 طلب إيداع جديد — عراق بيت';
    case 'otp':
      return '🔐 رمز واتساب (OTP) — عراق بيت';
    case 'bet':
      return '⚽ تذكرة مباراة جديدة — عراق بيت';
    case 'account':
      return '👤 تسجيل لاعب جديد — عراق بيت';
    case 'test':
      return '🔔 إشعار تجريبي — نواة ستوديو';
    default:
      return severity === 'error'
        ? '⚠️ تنبيه عاجل — نواة ستوديو'
        : severity === 'warning'
          ? '🟡 تحذير — نواة ستوديو'
          : 'ℹ️ إشعار النظام — نواة ستوديو';
  }
}

async function deliverToSingleWebPushSub(
  sub: StoredPushSubscription,
  payloadJson: string
): Promise<{ ok: boolean; pruned?: boolean; error?: string }> {
  ensureVapidKeys();
  try {
    await webpush.sendNotification(
      {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
        },
      },
      payloadJson,
      { TTL: 60 * 60 * 12, urgency: 'high' }
    );
    updatePushSubscriptionStatus(sub.id, {
      lastSuccessAt: new Date().toISOString(),
      lastError: undefined,
    });
    return { ok: true };
  } catch (err) {
    const statusCode =
      typeof err === 'object' && err !== null && 'statusCode' in err
        ? Number((err as { statusCode?: unknown }).statusCode)
        : 0;
    const message =
      err instanceof Error ? err.message : 'فشل إرسال إشعار الدفع إلى هذا الجهاز.';
    if (statusCode === 404 || statusCode === 410) {
      removePushSubscription(sub.id);
      return { ok: false, pruned: true, error: 'تمت إزالة اشتراك جهاز منتهي الصلاحية.' };
    }
    updatePushSubscriptionStatus(sub.id, {
      lastError: statusCode ? `HTTP ${statusCode}: ${message.slice(0, 140)}` : message.slice(0, 140),
    });
    return { ok: false, error: message };
  }
}

export async function sendWelcomeWebPush(sub: StoredPushSubscription): Promise<{
  ok: boolean;
  error?: string;
}> {
  const payloadJson = JSON.stringify({
    title: 'تم تفعيل الإشعارات المباشرة — عراق بيت',
    body: 'ستصلك تنبيهات السحب والإيداع ورموز واتساب (OTP) وتذاكر المباريات مباشرة على هذا الهاتف حتى لو كان المتصفح مغلقاً.',
    kind: 'test',
    tag: 'nawat-welcome-push',
    url: '/',
    severity: 'info',
    requireInteraction: false,
  });
  return deliverToSingleWebPushSub(sub, payloadJson);
}

async function sendWebPushToAll(payload: {
  title: string;
  body: string;
  kind: SentAlertLogEntry['kind'];
  severity?: 'info' | 'warning' | 'error';
  url?: string;
}): Promise<{
  attempted: number;
  succeeded: number;
  pruned: number;
  lastError?: string;
}> {
  const subs = getPushSubscriptions();
  if (subs.length === 0) {
    return { attempted: 0, succeeded: 0, pruned: 0 };
  }
  const header = formatKindHeader(payload.kind, payload.severity);
  const fullTitle = payload.title ? `${header}` : header;
  const fullBody = payload.title ? `${payload.title}\n${payload.body}`.trim() : payload.body;
  const json = JSON.stringify({
    title: fullTitle,
    body: fullBody.slice(0, 600),
    kind: payload.kind,
    tag: `nawat-${payload.kind}-${Date.now()}`,
    url: payload.url || '/',
    severity: payload.severity ?? 'info',
    requireInteraction: payload.kind === 'withdraw' || payload.kind === 'otp',
  });

  const results = await Promise.all(subs.map((sub) => deliverToSingleWebPushSub(sub, json)));
  let succeeded = 0;
  let pruned = 0;
  let lastError: string | undefined;
  for (const r of results) {
    if (r.ok) succeeded += 1;
    else {
      if (r.pruned) pruned += 1;
      if (r.error) lastError = r.error;
    }
  }
  return { attempted: subs.length, succeeded, pruned, lastError };
}

async function sendTelegramIfConfigured(
  kind: SentAlertLogEntry['kind'],
  title: string,
  body: string,
  severity?: 'info' | 'warning' | 'error'
): Promise<{ attempted: boolean; ok: boolean; error?: string }> {
  const token = getSecretValue('TELEGRAM_BOT_TOKEN');
  const chatId = getSecretValue('TELEGRAM_CHAT_ID');
  if (!token || !chatId) {
    return { attempted: false, ok: false };
  }
  if (!isValidChatId(chatId)) {
    return {
      attempted: true,
      ok: false,
      error: 'صيغة TELEGRAM_CHAT_ID غير صالحة (يجب أن تكون رقمية مثل 123456789).',
    };
  }

  const header = formatKindHeader(kind, severity);
  const text = `${header}\n${title ? `${title}\n` : ''}${body}`.trim();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        attempted: true,
        ok: false,
        error: `رفض Telegram الإرسال (${res.status}). تحقق من صحة التوكن ومعرّف المحادثة.`,
      };
    }
    return { attempted: true, ok: true };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      error: `تعذر الاتصال بـ Telegram: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function verifyTelegramBotToken(rawToken: string): Promise<{
  ok: boolean;
  username?: string;
  firstName?: string;
  error?: string;
}> {
  const token = rawToken.trim();
  if (!isValidTelegramToken(token)) {
    return { ok: false, error: 'صيغة توكن البوت غير صالحة. انسخه كاملاً من @BotFather.' };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`, {
      signal: controller.signal,
    });
    const data = (await res.json()) as {
      ok?: boolean;
      description?: string;
      result?: { username?: string; first_name?: string };
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: `رفض Telegram التوكن (${res.status}): ${data.description ?? 'تحقق من التوكن'}`,
      };
    }
    return {
      ok: true,
      username: data.result?.username,
      firstName: data.result?.first_name,
    };
  } catch (err) {
    return {
      ok: false,
      error: `تعذر التحقق من البوت: ${err instanceof Error ? err.message : 'خطأ في الاتصال'}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function detectTelegramChatId(tokenOverride?: string): Promise<{
  ok: boolean;
  chatId?: string;
  chatName?: string;
  username?: string;
  error?: string;
}> {
  const token = (tokenOverride ?? getSecretValue('TELEGRAM_BOT_TOKEN') ?? '').trim();
  if (!token) {
    return { ok: false, error: 'أدخل توكن البوت TELEGRAM_BOT_TOKEN أولاً.' };
  }
  if (!isValidTelegramToken(token)) {
    return { ok: false, error: 'صيغة توكن البوت غير صالحة.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates?limit=20`,
      { signal: controller.signal }
    );
    const data = (await res.json()) as {
      ok?: boolean;
      description?: string;
      result?: Array<{
        update_id?: number;
        message?: {
          chat?: { id?: number; first_name?: string; title?: string; username?: string; type?: string };
        };
        my_chat_member?: {
          chat?: { id?: number; first_name?: string; title?: string; username?: string };
        };
      }>;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: `تعذر جلب الرسائل من Telegram (${res.status}): ${data.description ?? 'خطأ غير معروف'}`,
      };
    }

    const updates = Array.isArray(data.result) ? data.result : [];
    for (let i = updates.length - 1; i >= 0; i--) {
      const chat = updates[i]?.message?.chat ?? updates[i]?.my_chat_member?.chat;
      if (chat && typeof chat.id === 'number') {
        return {
          ok: true,
          chatId: String(chat.id),
          chatName: chat.first_name || chat.title || chat.username || 'مستخدم Telegram',
          username: chat.username,
        };
      }
    }

    return {
      ok: false,
      error: 'لم تصل أي رسالة إلى البوت بعد. افتح البوت في Telegram واضغط Start أو أرسل له "مرحباً" ثم أعد الضغط.',
    };
  } catch (err) {
    return {
      ok: false,
      error: `تعذر الاتصال بـ Telegram: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendPhoneAlert(payload: PhoneAlertPayload): Promise<{
  ok: boolean;
  sent: boolean;
  skipped?: boolean;
  channel?: SentAlertLogEntry['channel'];
  webPushSent?: number;
  error?: string;
  historyEntry?: SentAlertLogEntry;
}> {
  const kind: SentAlertLogEntry['kind'] = payload.kind ?? 'system';

  if (!payload.skipPrefsCheck) {
    const prefs = getNotificationPrefs();
    if (!prefs.enabled) {
      return { ok: true, sent: false, skipped: true };
    }
    if (
      (kind === 'deposit' && !prefs.deposits) ||
      (kind === 'withdraw' && !prefs.withdrawals) ||
      (kind === 'otp' && !prefs.otp) ||
      (kind === 'bet' && !prefs.matchBets) ||
      (kind === 'account' && !prefs.newAccounts) ||
      (kind === 'system' && !prefs.systemEvents)
    ) {
      return { ok: true, sent: false, skipped: true };
    }
  }

  const title = payload.title.trim().slice(0, 120);
  const body = payload.body.trim().slice(0, 900);

  const [pushRes, tgRes] = await Promise.all([
    sendWebPushToAll({
      title,
      body,
      kind,
      severity: payload.severity,
      url: payload.url,
    }),
    sendTelegramIfConfigured(kind, title, body, payload.severity),
  ]);

  if (pushRes.attempted === 0 && !tgRes.attempted) {
    return {
      ok: false,
      sent: false,
      error: 'لا يوجد جهاز مفعّل للإشعارات المباشرة بعد. اضغط «تفعيل الإشعارات المباشرة على هذا الهاتف» بالأعلى.',
    };
  }

  const pushOk = pushRes.succeeded > 0;
  const tgOk = tgRes.ok;
  const anyOk = pushOk || tgOk;
  const channel: SentAlertLogEntry['channel'] =
    pushOk && tgOk
      ? 'both'
      : pushOk
        ? 'webpush'
        : tgOk
          ? 'telegram'
          : pushRes.attempted > 0
            ? 'webpush'
            : 'telegram';

  const error = anyOk
    ? undefined
    : [pushRes.lastError, tgRes.error].filter(Boolean).join(' | ') || 'فشل إرسال الإشعار.';

  const historyEntry = recordAlertHistory({
    kind,
    title,
    body,
    ok: anyOk,
    channel,
    error,
  });
  alertSentListener?.(historyEntry);

  return {
    ok: anyOk,
    sent: anyOk,
    channel,
    webPushSent: pushRes.succeeded,
    error,
    historyEntry,
  };
}

export function firePhoneAlertAsync(payload: PhoneAlertPayload): void {
  const status = getPhoneAlertStatus();
  if (status.webPush.subscriptionCount === 0 && !status.telegramConfigured) return;
  sendPhoneAlert(payload).catch(() => undefined);
}
