import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  Smartphone,
  Trash2,
  Trophy,
  UserPlus,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  detectDefaultDeviceLabel,
  getCurrentPushSubscription,
  isIosDevice,
  isStandalonePwa,
  isWebPushSupported,
  subscribeDeviceToWebPush,
  unsubscribeDeviceFromWebPush,
} from '../lib/webPush';
import type {
  IraqBetWatcherStatus,
  NotificationPreferences,
  SentAlertLogEntry,
  WebPushStatus,
} from '../types';

interface NotificationStatusPayload {
  telegramConfigured: boolean;
  botTokenSet: boolean;
  chatIdSet: boolean;
  webPush?: WebPushStatus;
  watcher?: IraqBetWatcherStatus;
  prefs?: NotificationPreferences;
  history?: SentAlertLogEntry[];
}

const DEFAULT_PREFS: NotificationPreferences = {
  enabled: true,
  deposits: true,
  withdrawals: true,
  otp: true,
  matchBets: true,
  newAccounts: true,
  systemEvents: true,
};

const ALERT_TOGGLE_ITEMS: Array<{
  key: keyof Omit<NotificationPreferences, 'enabled'>;
  label: string;
  desc: string;
  icon: typeof ArrowDownLeft;
  accent: string;
}> = [
  {
    key: 'withdrawals',
    label: 'طلبات السحب',
    desc: 'الاسم، الهاتف، المبلغ الصافي، ووجهة التحويل.',
    icon: ArrowUpRight,
    accent: 'text-[#F28B82]',
  },
  {
    key: 'deposits',
    label: 'طلبات الإيداع',
    desc: 'الاسم، الهاتف، المبلغ، الشبكة، ورقم الكارت/العملية.',
    icon: ArrowDownLeft,
    accent: 'text-[#81C995]',
  },
  {
    key: 'otp',
    label: 'رموز واتساب (OTP)',
    desc: 'الرمز الكامل، رقم الواتساب، والغرض (تسجيل أو استعادة).',
    icon: KeyRound,
    accent: 'text-[#A8C7FA]',
  },
  {
    key: 'matchBets',
    label: 'تذاكر المباريات الجديدة',
    desc: 'قيمة الرهان، الربح المحتمل، وملخص الاختيارات.',
    icon: Trophy,
    accent: 'text-[#FDD663]',
  },
  {
    key: 'newAccounts',
    label: 'تسجيل لاعب جديد',
    desc: 'تنبيه فوري عند إنشاء حساب لاعب جديد بالمنصة.',
    icon: UserPlus,
    accent: 'text-[#A8C7FA]',
  },
  {
    key: 'systemEvents',
    label: 'عمليات الرصيد والأمان',
    desc: 'الإيداع/الخصم اليدوي، الجولات، ومحاولات الدخول الفاشلة.',
    icon: ShieldAlert,
    accent: 'text-[#C4C7C5]',
  },
];

const KIND_LABELS: Record<SentAlertLogEntry['kind'], string> = {
  deposit: 'إيداع',
  withdraw: 'سحب',
  otp: 'OTP',
  bet: 'مباراة',
  account: 'لاعب جديد',
  system: 'نظام',
  test: 'اختبار',
};

const CHANNEL_LABELS: Record<SentAlertLogEntry['channel'], string> = {
  webpush: 'هاتف مباشر',
  telegram: 'Telegram',
  both: 'هاتف + Telegram',
};

function formatTime(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ar-IQ', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function PhoneNotificationsCard() {
  const [status, setStatus] = useState<NotificationStatusPayload | null>(null);
  const [prefs, setPrefs] = useState<NotificationPreferences>(DEFAULT_PREFS);
  const [history, setHistory] = useState<SentAlertLogEntry[]>([]);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [restartingWatcher, setRestartingWatcher] = useState(false);
  const [savingPref, setSavingPref] = useState<string | null>(null);

  // Direct Web Push state
  const [pushSupported] = useState<boolean>(() => isWebPushSupported());
  const [iosNonStandalone] = useState<boolean>(() => isIosDevice() && !isStandalonePwa());
  const [deviceLabel, setDeviceLabel] = useState<string>(() => detectDefaultDeviceLabel());
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [pushMsg, setPushMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingKind, setTestingKind] = useState<string | null>(null);

  // Optional Telegram fallback state (collapsed by default)
  const [showTelegram, setShowTelegram] = useState(false);
  const [botTokenDraft, setBotTokenDraft] = useState('');
  const [chatIdDraft, setChatIdDraft] = useState('');
  const [settingUpTg, setSettingUpTg] = useState(false);
  const [detectedInfo, setDetectedInfo] = useState<string | null>(null);
  const [tgMsg, setTgMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    const [res, localSub] = await Promise.all([
      apiRequest<NotificationStatusPayload>('/api/notifications/status'),
      getCurrentPushSubscription(),
    ]);
    setLoadingStatus(false);
    setCurrentEndpoint(localSub?.endpoint ?? null);
    if (res.ok && res.data) {
      setStatus(res.data);
      if (res.data.prefs) setPrefs(res.data.prefs);
      if (Array.isArray(res.data.history)) setHistory(res.data.history);
    }
  }, []);

  useEffect(() => {
    loadStatus();
    const timer = setInterval(loadStatus, 15000);
    return () => clearInterval(timer);
  }, [loadStatus]);

  async function handleEnableWebPush() {
    setPushBusy(true);
    setPushMsg(null);
    const result = await subscribeDeviceToWebPush(deviceLabel);
    setPushBusy(false);
    if (!result.ok) {
      setPushMsg({ ok: false, text: result.error ?? 'تعذر تفعيل الإشعارات المباشرة.' });
      return;
    }
    setCurrentEndpoint(result.endpoint ?? null);
    setPushMsg({
      ok: true,
      text: result.welcomeSent
        ? 'تم تفعيل الإشعارات المباشرة على هذا الهاتف بنجاح وإرسال إشعار تأكيد فوري! ستصلك تنبيهات السحب والإيداع ورموز OTP حتى عند إغلاق المتصفح.'
        : 'تم حفظ اشتراك الهاتف على السيرفر، لكن تعذر إرسال إشعار التأكيد الآن. جرّب زر الاختبار بالأسفل.',
    });
    loadStatus();
  }

  async function handleDisableCurrentDevice() {
    setPushBusy(true);
    setPushMsg(null);
    const result = await unsubscribeDeviceFromWebPush(currentEndpoint ?? undefined);
    setPushBusy(false);
    if (!result.ok) {
      setPushMsg({ ok: false, text: result.error ?? 'تعذر إلغاء اشتراك هذا الجهاز.' });
      return;
    }
    setCurrentEndpoint(null);
    setPushMsg({ ok: true, text: 'تم إيقاف الإشعارات المباشرة على هذا الجهاز.' });
    loadStatus();
  }

  async function handleRemoveDevice(id: string, endpoint: string) {
    setRemovingId(id);
    setPushMsg(null);
    if (currentEndpoint && endpoint === currentEndpoint) {
      await unsubscribeDeviceFromWebPush(endpoint);
      setCurrentEndpoint(null);
    } else {
      await apiRequest('/api/notifications/push/subscribe', {
        method: 'DELETE',
        body: JSON.stringify({ id }),
      });
    }
    setRemovingId(null);
    loadStatus();
  }

  async function handleTestKind(kind: 'deposit' | 'withdraw' | 'otp' | 'bet' | 'account') {
    setTestingKind(kind);
    setPushMsg(null);
    const res = await apiRequest<{
      ok: boolean;
      error?: string;
      channel?: SentAlertLogEntry['channel'];
      history?: SentAlertLogEntry[];
    }>('/api/notifications/test-kind', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    });
    setTestingKind(null);
    if (Array.isArray(res.data?.history)) setHistory(res.data.history);
    if (!res.ok) {
      setPushMsg({ ok: false, text: res.error ?? res.data?.error ?? 'فشل إرسال الإشعار التجريبي.' });
      return;
    }
    const via =
      res.data?.channel === 'both'
        ? 'الهاتف المباشر + Telegram'
        : res.data?.channel === 'telegram'
          ? 'Telegram'
          : 'هاتفك مباشرة';
    setPushMsg({ ok: true, text: `تم إرسال إشعار ${KIND_LABELS[kind]} تجريبي إلى ${via}.` });
  }

  async function handleTogglePref(key: keyof NotificationPreferences) {
    const nextValue = !prefs[key];
    const nextPrefs = { ...prefs, [key]: nextValue };
    setPrefs(nextPrefs);
    setSavingPref(key);
    const res = await apiRequest<{ ok: boolean; prefs?: NotificationPreferences }>(
      '/api/notifications/config',
      {
        method: 'PUT',
        body: JSON.stringify({ [key]: nextValue }),
      }
    );
    setSavingPref(null);
    if (res.ok && res.data.prefs) {
      setPrefs(res.data.prefs);
    } else {
      setPrefs(prefs);
    }
  }

  async function handleRestartWatcher() {
    setRestartingWatcher(true);
    const res = await apiRequest<{ ok: boolean; watcher?: IraqBetWatcherStatus }>(
      '/api/notifications/watcher/restart',
      { method: 'POST' }
    );
    setRestartingWatcher(false);
    if (res.ok && res.data.watcher) {
      setStatus((prev) => (prev ? { ...prev, watcher: res.data.watcher } : prev));
    }
  }

  async function handleClearHistory() {
    const res = await apiRequest<{ ok: boolean }>('/api/notifications/history', {
      method: 'DELETE',
    });
    if (res.ok) setHistory([]);
  }

  async function copyText(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      setTgMsg({ ok: false, text: `انسخ الاسم يدوياً: ${key}` });
    }
  }

  async function handleTelegramSetup(e: FormEvent) {
    e.preventDefault();
    setSettingUpTg(true);
    setTgMsg(null);
    setDetectedInfo(null);
    const res = await apiRequest<{
      ok: boolean;
      error?: string;
      botUsername?: string;
      chatName?: string;
      chatIdDetected?: string;
      history?: SentAlertLogEntry[];
    }>('/api/notifications/telegram/setup', {
      method: 'POST',
      body: JSON.stringify({
        botToken: botTokenDraft.trim(),
        chatId: chatIdDraft.trim(),
      }),
    });
    setSettingUpTg(false);
    if (!res.ok) {
      setTgMsg({ ok: false, text: res.error ?? res.data?.error ?? 'تعذر إتمام الربط مع Telegram.' });
      loadStatus();
      return;
    }
    setBotTokenDraft('');
    setChatIdDraft('');
    if (res.data.chatIdDetected) {
      setDetectedInfo(
        `تم اكتشاف معرّفك تلقائياً: ${res.data.chatIdDetected}${res.data.chatName ? ` (${res.data.chatName})` : ''}`
      );
    }
    if (Array.isArray(res.data.history)) setHistory(res.data.history);
    setTgMsg({
      ok: true,
      text: `تم ربط Telegram الاختياري${res.data.botUsername ? ` عبر @${res.data.botUsername}` : ''} بنجاح.`,
    });
    loadStatus();
  }

  const watcher = status?.watcher;
  const webPush = status?.webPush;
  const subs = webPush?.subscriptions ?? [];
  const pushCount = webPush?.subscriptionCount ?? 0;
  const tgConnected = Boolean(status?.telegramConfigured);
  const canTestSend = pushCount > 0 || tgConnected;
  const isCurrentDeviceRegistered = Boolean(
    currentEndpoint && subs.some((s) => s.endpoint === currentEndpoint)
  );

  return (
    <div className="space-y-5">
      {/* Header + Live IraqBet Watcher Bar */}
      <section className="bg-[#18191B] border border-[#2E3033] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2E3033] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Bell className="w-5 h-5 text-[#A8C7FA] shrink-0" />
              <h3 className="text-base font-semibold text-white">
                إشعارات الهاتف المباشرة — عراق بيت
              </h3>
            </div>
            <p className="text-xs text-[#9AA0A6]">
              تصلك تنبيهات السحب والإيداع ورموز واتساب (OTP) مباشرة على شاشة هاتفك بدون Telegram حتى لو كان المتصفح مغلقاً تماماً.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRestartWatcher}
              disabled={restartingWatcher}
              className="h-8 px-3 rounded-full bg-[#282A2C] hover:bg-[#333639] text-xs text-[#E3E3E3] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Radio className={`w-3.5 h-3.5 text-[#81C995] ${restartingWatcher ? 'animate-pulse' : ''}`} />
              <span>{restartingWatcher ? 'إعادة الاتصال...' : 'إعادة ربط المراقب'}</span>
            </button>
            <button
              type="button"
              onClick={loadStatus}
              disabled={loadingStatus}
              className="h-8 px-3 rounded-full bg-[#282A2C] hover:bg-[#333639] text-xs text-[#C4C7C5] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {/* Watcher Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="bg-[#131314] border border-[#2E3033] rounded-xl p-3 space-y-1">
            <div className="text-[#8E918F]">مراقب عراق بيت (السيرفر)</div>
            <div className={`font-medium ${watcher?.connected ? 'text-[#81C995]' : 'text-[#FDD663]'}`}>
              {watcher?.connected ? 'متصل ويعمل بالخلفية' : watcher?.running ? 'جاري الاتصال...' : 'متوقف'}
            </div>
          </div>
          <div className="bg-[#131314] border border-[#2E3033] rounded-xl p-3 space-y-1">
            <div className="text-[#8E918F]">الهواتف المربوطة مباشرة</div>
            <div className={`font-medium ${pushCount > 0 ? 'text-[#81C995]' : 'text-[#FDD663]'}`}>
              {pushCount > 0 ? `${pushCount} جهاز مفعّل` : 'بانتظار تفعيل هاتفك'}
            </div>
          </div>
          <div className="bg-[#131314] border border-[#2E3033] rounded-xl p-3 space-y-1">
            <div className="text-[#8E918F]">السجلات المراقَبة الآن</div>
            <div className="font-mono text-[#E3E3E3] tabular-nums">
              دفع {watcher?.counts.paymentsWatched ?? 0} · OTP {watcher?.counts.otpsWatched ?? 0} · رهانات {watcher?.counts.betsWatched ?? 0}
            </div>
          </div>
          <div className="bg-[#131314] border border-[#2E3033] rounded-xl p-3 space-y-1">
            <div className="text-[#8E918F]">آخر حدث مُكتشف</div>
            <div className="text-[#E3E3E3] truncate" title={watcher?.lastEventTitle}>
              {watcher?.lastEventTitle ? watcher.lastEventTitle : 'لا يوجد حدث جديد بعد'}
            </div>
          </div>
        </div>

        {watcher?.lastError && (
          <div className="text-xs text-[#F28B82] bg-[#F28B82]/10 border border-[#F28B82]/25 rounded-xl p-3">
            {watcher.lastError}
          </div>
        )}
      </section>

      {/* Primary Section: Direct Native Phone Web Push (No Telegram) */}
      <section className="bg-[#18191B] border border-[#8AB4F8]/30 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-[#81C995]" />
            <div>
              <h4 className="text-sm font-semibold text-white">
                تفعيل الإشعارات المباشرة على هذا الهاتف (بدون Telegram)
              </h4>
              <p className="text-[11px] text-[#9AA0A6]">
                تستخدم خدمة Web Push الرسمية (VAPID) لتصلك الإشعارات فوراً على شاشة القفل حتى بعد إغلاق المتصفح.
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-medium px-2.5 py-1 rounded-full ${
              isCurrentDeviceRegistered
                ? 'bg-[#81C995]/15 text-[#81C995]'
                : 'bg-[#FDD663]/15 text-[#FDD663]'
            }`}
          >
            {isCurrentDeviceRegistered ? 'هذا الهاتف مفعّل الآن' : 'غير مفعّل على هذا الجهاز'}
          </span>
        </div>

        {iosNonStandalone && (
          <div className="text-xs text-[#FDD663] bg-[#FDD663]/10 border border-[#FDD663]/25 rounded-xl p-3 leading-relaxed">
            على <strong>iPhone / iPad (iOS 16.4+)</strong>: افتح الرابط في Safari ← اضغط زر{' '}
            <strong>مشاركة (Share)</strong> ← اختر <strong>إضافة إلى الشاشة الرئيسية</strong>، ثم افتح التطبيق من الأيقونة واضغط زر التفعيل بالأسفل لتصلك الإشعارات والمتصفح مغلق.
          </div>
        )}

        {!pushSupported && !iosNonStandalone && (
          <div className="text-xs text-[#F28B82] bg-[#F28B82]/10 border border-[#F28B82]/25 rounded-xl p-3">
            هذا المتصفح لا يدعم إشعارات الدفع المباشرة (Web Push). افتح الصفحة عبر Chrome أو Edge أو Safari (iOS 16.4+).
          </div>
        )}

        {/* Single-Click Activation Row */}
        <div className="grid sm:grid-cols-[1fr_auto] gap-3 items-end">
          <div>
            <label htmlFor="push-device-label" className="block text-xs text-[#C4C7C5] mb-1.5">
              اسم هذا الجهاز (لتعرفه في قائمة الهواتف)
            </label>
            <input
              id="push-device-label"
              type="text"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              placeholder="مثال: هاتفي الشخصي"
              maxLength={60}
              className="w-full h-10 px-3.5 rounded-xl bg-[#131314] border border-[#3C4043] text-xs text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleEnableWebPush}
              disabled={pushBusy || !pushSupported}
              className="h-10 px-5 rounded-xl bg-[#81C995] hover:bg-[#6BB880] disabled:opacity-50 text-[#0B2E19] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              <span>
                {pushBusy
                  ? 'جاري التفعيل...'
                  : isCurrentDeviceRegistered
                    ? 'تحديث تفعيل هذا الهاتف'
                    : 'تفعيل الإشعارات المباشرة على هذا الهاتف'}
              </span>
            </button>

            {isCurrentDeviceRegistered && (
              <button
                type="button"
                onClick={handleDisableCurrentDevice}
                disabled={pushBusy}
                className="h-10 px-4 rounded-xl bg-[#282A2C] hover:bg-[#333639] text-xs text-[#F28B82] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <BellOff className="w-3.5 h-3.5" />
                <span>إلغاء هذا الجهاز</span>
              </button>
            )}
          </div>
        </div>

        {/* Android vs iPhone Quick Note */}
        <div className="grid md:grid-cols-2 gap-3 text-[11px] text-[#9AA0A6]">
          <div className="bg-[#131314] border border-[#2E3033] rounded-xl p-3">
            <div className="text-[#A8C7FA] font-semibold mb-1">Android (Chrome / Edge / التطبيق المثبّت)</div>
            <p className="leading-relaxed">
              اضغط زر التفعيل ← اسمح بالإشعارات. ستصلك جميع تنبيهات السحب والإيداع ورموز OTP فوراً حتى عند إغلاق المتصفح أو قفل الشاشة.
            </p>
          </div>
          <div className="bg-[#131314] border border-[#2E3033] rounded-xl p-3">
            <div className="text-[#A8C7FA] font-semibold mb-1">iPhone / iPad (iOS 16.4 أو أحدث)</div>
            <p className="leading-relaxed">
              من Safari: مشاركة ← <strong>إضافة إلى الشاشة الرئيسية</strong> ← افتح التطبيق من الأيقونة الجديدة ← اضغط زر التفعيل بالأعلى.
            </p>
          </div>
        </div>

        {pushMsg && (
          <div
            className={`text-xs rounded-xl p-3 border ${
              pushMsg.ok
                ? 'text-[#81C995] bg-[#81C995]/10 border-[#81C995]/25'
                : 'text-[#F28B82] bg-[#F28B82]/10 border-[#F28B82]/25'
            }`}
          >
            {pushMsg.text}
          </div>
        )}

        {/* Connected Devices List */}
        {subs.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-[#2E3033]">
            <div className="text-xs font-medium text-[#C4C7C5]">
              الهواتف والأجهزة المربوطة ({subs.length})
            </div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              {subs.map((sub) => {
                const isThisDevice = currentEndpoint === sub.endpoint;
                return (
                  <div
                    key={sub.id}
                    className="bg-[#131314] border border-[#2E3033] rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="text-white font-medium truncate">{sub.deviceLabel}</span>
                        {isThisDevice && (
                          <span className="text-[10px] text-[#81C995] bg-[#81C995]/15 px-1.5 py-0.5 rounded shrink-0">
                            هذا الجهاز
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#8E918F]">
                        {sub.lastSuccessAt
                          ? `آخر وصول: ${formatTime(sub.lastSuccessAt)}`
                          : `مربوط منذ: ${formatTime(sub.createdAt)}`}
                      </div>
                      {sub.lastError && (
                        <div className="text-[10px] text-[#F28B82] truncate" title={sub.lastError}>
                          {sub.lastError}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={removingId === sub.id}
                      onClick={() => handleRemoveDevice(sub.id, sub.endpoint)}
                      title="إزالة هذا الجهاز"
                      className="h-8 w-8 rounded-lg bg-[#282A2C] hover:bg-[#F28B82]/20 text-[#9AA0A6] hover:text-[#F28B82] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Quick Direct Push Sample Tests */}
        <div className="pt-2 border-t border-[#2E3033] space-y-2.5">
          <div className="text-xs text-[#9AA0A6]">
            تجربة وصول الإشعارات المباشرة إلى هاتفك الآن (يمكنك إغلاق المتصفح بعد الضغط للتحقق):
          </div>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['withdraw', 'تجربة طلب سحب'],
                ['deposit', 'تجربة طلب إيداع'],
                ['otp', 'تجربة رمز واتساب OTP'],
                ['bet', 'تجربة تذكرة مباراة'],
                ['account', 'تجربة لاعب جديد'],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                disabled={testingKind !== null || !canTestSend}
                onClick={() => handleTestKind(kind)}
                className="h-8 px-3 rounded-full bg-[#282A2C] hover:bg-[#333639] disabled:opacity-45 border border-[#3C4043] text-xs text-[#E3E3E3] cursor-pointer transition-colors"
              >
                {testingKind === kind ? 'جاري الإرسال...' : label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Per-Event Toggles */}
      <section className="bg-[#18191B] border border-[#2E3033] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2E3033] pb-3">
          <div>
            <h4 className="text-sm font-semibold text-white">أنواع الإشعارات التي تريد استلامها</h4>
            <p className="text-xs text-[#9AA0A6] mt-0.5">
              فعّل أو أوقف أي نوع من التنبيهات فوراً حسب حاجتك.
            </p>
          </div>
          <button
            type="button"
            disabled={savingPref === 'enabled'}
            onClick={() => handleTogglePref('enabled')}
            className={`h-8 px-3.5 rounded-full text-xs font-medium cursor-pointer border transition-colors ${
              prefs.enabled
                ? 'bg-[#81C995]/15 border-[#81C995]/30 text-[#81C995]'
                : 'bg-[#282A2C] border-[#3C4043] text-[#9AA0A6]'
            }`}
          >
            {prefs.enabled ? 'الإشعارات العامة: مفعّلة' : 'الإشعارات العامة: متوقفة'}
          </button>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {ALERT_TOGGLE_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = prefs[item.key] && prefs.enabled;
            return (
              <button
                key={item.key}
                type="button"
                disabled={!prefs.enabled || savingPref === item.key}
                onClick={() => handleTogglePref(item.key)}
                className={`text-right rounded-xl p-3.5 border transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-[#131314] border-[#3C4043] hover:border-[#8AB4F8]/50'
                    : 'bg-[#131314]/50 border-[#2E3033]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Icon className={`w-4 h-4 ${item.accent}`} />
                    <span>{item.label}</span>
                  </span>
                  <span
                    className={`text-[11px] font-medium ${
                      active ? 'text-[#81C995]' : 'text-[#8E918F]'
                    }`}
                  >
                    {active ? 'مفعّل' : 'موقوف'}
                  </span>
                </div>
                <p className="text-[11px] text-[#9AA0A6] leading-relaxed">{item.desc}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Sent Alerts History */}
      <section className="bg-[#18191B] border border-[#2E3033] rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-[#2E3033] pb-3">
          <h4 className="text-sm font-semibold text-white">سجل الإشعارات المُرسلة ({history.length})</h4>
          {history.length > 0 && (
            <button
              type="button"
              onClick={handleClearHistory}
              className="text-[11px] text-[#9AA0A6] hover:text-[#F28B82] flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>مسح السجل</span>
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div className="text-xs text-[#8E918F] py-6 text-center">
            لم يُرسل أي إشعار بعد. بعد تفعيل هاتفك بالأعلى، ستظهر جميع تنبيهات السحب والإيداع ورموز OTP هنا.
          </div>
        ) : (
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {history.slice(0, 25).map((entry) => (
              <div
                key={entry.id}
                className="bg-[#131314] border border-[#2E3033] rounded-xl p-3 space-y-1 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 ${
                        entry.ok
                          ? 'bg-[#81C995]/15 text-[#81C995]'
                          : 'bg-[#F28B82]/15 text-[#F28B82]'
                      }`}
                    >
                      {KIND_LABELS[entry.kind]}
                    </span>
                    <span className="text-[10px] text-[#A8C7FA] bg-[#1B2A41] px-1.5 py-0.5 rounded shrink-0">
                      {CHANNEL_LABELS[entry.channel] ?? entry.channel}
                    </span>
                    <span className="text-white font-medium truncate">{entry.title}</span>
                  </div>
                  <span className="text-[10px] text-[#8E918F] font-mono shrink-0">
                    {formatTime(entry.timestamp)}
                  </span>
                </div>
                <div className="text-[11px] text-[#9AA0A6] whitespace-pre-line line-clamp-3">
                  {entry.body}
                </div>
                {entry.error && <div className="text-[11px] text-[#F28B82]">{entry.error}</div>}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Optional Collapsed Telegram Fallback */}
      <section className="bg-[#18191B] border border-[#2E3033] rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTelegram((prev) => !prev)}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-2 text-right cursor-pointer hover:bg-[#1E2023] transition-colors"
        >
          <div className="flex items-center gap-2 text-xs">
            <Send className="w-3.5 h-3.5 text-[#8E918F]" />
            <span className="text-[#C4C7C5] font-medium">بديل إضافي اختياري: Telegram</span>
            <span className={`text-[11px] ${tgConnected ? 'text-[#81C995]' : 'text-[#8E918F]'}`}>
              ({tgConnected ? 'مربوط' : 'غير مطلوب'})
            </span>
          </div>
          {showTelegram ? (
            <ChevronUp className="w-4 h-4 text-[#8E918F]" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#8E918F]" />
          )}
        </button>

        {showTelegram && (
          <div className="px-5 pb-5 pt-2 border-t border-[#2E3033] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9AA0A6]">
              <span>إذا أردت مستقبلاً نسخة احتياطية إضافية عبر Telegram بجانب إشعارات الهاتف المباشرة.</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText('TELEGRAM_BOT_TOKEN')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#282A2C] hover:bg-[#333639] font-mono text-[#C4C7C5] cursor-pointer"
                >
                  <span>TELEGRAM_BOT_TOKEN</span>
                  {copiedKey === 'TELEGRAM_BOT_TOKEN' ? (
                    <Check className="w-3 h-3 text-[#81C995]" />
                  ) : (
                    <Copy className="w-3 h-3 text-[#8E918F]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => copyText('TELEGRAM_CHAT_ID')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#282A2C] hover:bg-[#333639] font-mono text-[#C4C7C5] cursor-pointer"
                >
                  <span>TELEGRAM_CHAT_ID</span>
                  {copiedKey === 'TELEGRAM_CHAT_ID' ? (
                    <Check className="w-3 h-3 text-[#81C995]" />
                  ) : (
                    <Copy className="w-3 h-3 text-[#8E918F]" />
                  )}
                </button>
              </div>
            </div>

            <form onSubmit={handleTelegramSetup} className="grid md:grid-cols-[1fr_200px_auto] gap-3 items-end">
              <div>
                <label htmlFor="tg-token" className="block text-xs text-[#C4C7C5] mb-1.5">
                  توكن البوت (TELEGRAM_BOT_TOKEN)
                </label>
                <input
                  id="tg-token"
                  type="password"
                  autoComplete="new-password"
                  dir="ltr"
                  value={botTokenDraft}
                  onChange={(e) => setBotTokenDraft(e.target.value)}
                  placeholder={status?.botTokenSet ? '•••••••• (مُفعّل حالياً)' : '1234567890:AAH...'}
                  className="w-full h-10 px-3.5 rounded-xl bg-[#131314] border border-[#3C4043] text-xs font-mono text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
                />
              </div>
              <div>
                <label htmlFor="tg-chat" className="block text-xs text-[#C4C7C5] mb-1.5">
                  Chat ID (اختياري)
                </label>
                <input
                  id="tg-chat"
                  type="text"
                  dir="ltr"
                  value={chatIdDraft}
                  onChange={(e) => setChatIdDraft(e.target.value)}
                  placeholder={status?.chatIdSet ? 'مُضبوط حالياً' : 'تلقائي'}
                  className="w-full h-10 px-3.5 rounded-xl bg-[#131314] border border-[#3C4043] text-xs font-mono text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
                />
              </div>
              <button
                type="submit"
                disabled={settingUpTg || (!botTokenDraft.trim() && !status?.botTokenSet)}
                className="h-10 px-4 rounded-xl bg-[#282A2C] hover:bg-[#333639] disabled:opacity-50 text-xs text-white font-medium cursor-pointer"
              >
                {settingUpTg ? 'جاري الربط...' : 'ربط Telegram'}
              </button>
            </form>

            {detectedInfo && (
              <div className="text-xs text-[#A8C7FA] bg-[#1B2A41]/60 border border-[#8AB4F8]/25 rounded-xl px-3.5 py-2.5 font-mono" dir="ltr">
                {detectedInfo}
              </div>
            )}
            {tgMsg && (
              <div
                className={`text-xs rounded-xl p-3 border ${
                  tgMsg.ok
                    ? 'text-[#81C995] bg-[#81C995]/10 border-[#81C995]/25'
                    : 'text-[#F28B82] bg-[#F28B82]/10 border-[#F28B82]/25'
                }`}
              >
                {tgMsg.text}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
