import { useState } from 'react';
import { AlertCircle, Check, Copy, KeyRound, Lock, ShieldCheck, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ProjectSettings, SecretStatus } from '../types';

interface VaultPanelProps {
  secrets: SecretStatus[];
  settings: ProjectSettings;
  onSecretsUpdated: (next: SecretStatus[]) => void;
  onUpdateSettings: (patch: Partial<ProjectSettings>) => Promise<void>;
}

const SOURCE_LABELS: Record<SecretStatus['source'], string> = {
  env: 'دائم (Settings → Secrets)',
  runtime: 'مؤقت بالجلسة الحالية فقط',
  none: 'غير مضبوط',
};

export function VaultPanel({ secrets, settings, onSecretsUpdated, onUpdateSettings }: VaultPanelProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [testingOpenRouter, setTestingOpenRouter] = useState(false);
  const [testingGitHub, setTestingGitHub] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  function cleanPastedValue(key: string, val: string): string {
    if (key === 'GITHUB_PAT') {
      return val.replace(/^['"]+|['"]+$/g, '').replace(/^(?:Bearer|token)\s+/i, '').replace(/\s+/g, '');
    }
    return val;
  }

  async function copyKeyName(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      setNotice({ kind: 'error', text: `انسخ اسم المتغير يدوياً: ${key}` });
    }
  }

  async function saveSecret(key: string, overrideValue?: string) {
    setSavingKey(key);
    setNotice(null);
    const rawValue = overrideValue !== undefined ? overrideValue : (drafts[key] ?? '');
    const value = cleanPastedValue(key, rawValue);
    const res = await apiRequest<{
      ok: boolean;
      secrets?: SecretStatus[];
      verifiedLogin?: string;
      verifiedScopes?: string;
      error?: string;
    }>('/api/vault/secrets', {
      method: 'POST',
      body: JSON.stringify({ key, value }),
    });
    setSavingKey(null);
    if (!res.ok) {
      setNotice({ kind: 'error', text: res.error ?? 'تعذر حفظ المفتاح.' });
      return;
    }
    if (res.data.secrets) onSecretsUpdated(res.data.secrets);
    setDrafts((prev) => ({ ...prev, [key]: '' }));
    if (!value) {
      setNotice({ kind: 'ok', text: `تم مسح القيمة المؤقتة للمفتاح ${key}. إذا كان محفوظاً في Settings → Secrets فسيُستخدم تلقائياً.` });
      return;
    }
    if (key === 'GITHUB_PAT' && res.data.verifiedLogin !== undefined) {
      const scopeText = res.data.verifiedScopes ? ` · الصلاحيات: ${res.data.verifiedScopes}` : '';
      setNotice({
        kind: 'ok',
        text: `تم التحقق من التوكن وتفعيله بحساب GitHub: ${res.data.verifiedLogin || 'مؤكد'}${scopeText}. للحفظ الدائم بعد إعادة التشغيل أضفه أيضاً في Settings → Secrets باسم GITHUB_PAT.`,
      });
      return;
    }
    setNotice({ kind: 'ok', text: `تم تحديث ${key} على السيرفر للجلسة الحالية فقط دون إرساله إلى المتصفح.` });
  }

  async function testOpenRouter() {
    setTestingOpenRouter(true);
    setNotice(null);
    const res = await apiRequest<{
      ok: boolean;
      isFreeTier?: boolean;
      limitRemaining?: number | null;
      error?: string;
    }>('/api/vault/test-openrouter', { method: 'POST' });
    setTestingOpenRouter(false);
    if (!res.ok) {
      setNotice({ kind: 'error', text: res.error ?? res.data.error ?? 'فشل اختبار اتصال OpenRouter.' });
      return;
    }
    const tierText = res.data.isFreeTier ? 'طبقة مجانية رسمية' : 'حساب قياسي';
    setNotice({ kind: 'ok', text: `تم التحقق من اتصال OpenRouter بنجاح (${tierText}). نموذج openrouter/free جاهز للاستخدام.` });
  }

  async function testGitHub() {
    setTestingGitHub(true);
    setNotice(null);
    const res = await apiRequest<{
      ok: boolean;
      login?: string;
      scopes?: string;
      privateRepos?: number | null;
      error?: string;
    }>('/api/vault/test-github', { method: 'POST' });
    setTestingGitHub(false);
    if (!res.ok) {
      setNotice({ kind: 'error', text: res.error ?? res.data.error ?? 'فشل اختبار اتصال GitHub.' });
      return;
    }
    const repoCountText =
      typeof res.data.privateRepos === 'number' ? ` · المستودعات الخاصة: ${res.data.privateRepos}` : '';
    const scopeText = res.data.scopes ? ` · الصلاحيات: ${res.data.scopes}` : '';
    setNotice({ kind: 'ok', text: `متصل بحساب GitHub: ${res.data.login}${repoCountText}${scopeText}. اضغط تحديث بجانب قائمة المستودعات.` });
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="border-b border-[#2E3033] pb-5 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-white">الخزنة وإعدادات السيرفر والمشروع</h2>
            <p className="text-sm text-[#9AA0A6] mt-1 leading-relaxed">
              تُحفظ المفاتيح على السيرفر فقط ولا تُخزَّن داخل المتصفح أو ملفات المشروع مطلقاً.
              لحفظ <strong className="text-[#E3E3E3]">دائم</strong> لا يضيع بعد إعادة التشغيل أو النشر، أضف المتغير في{' '}
              <span className="text-[#A8C7FA] font-medium">Settings → Secrets</span> بنفس الاسم الظاهر (مثل <span className="font-mono text-[#E3E3E3]">GITHUB_PAT</span>).
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-[#81C995] shrink-0">
            <ShieldCheck className="w-4 h-4" />
            <span>حماية Server-Only</span>
          </div>
        </div>

        <div className="bg-[#1A1B1E] border border-[#8AB4F8]/25 rounded-xl p-4 text-xs text-[#C4C7C5] leading-relaxed space-y-1">
          <div className="font-semibold text-[#A8C7FA]">طريقة الحفظ الدائم (مرة واحدة فقط):</div>
          <p>
            الحقل بالأسفل يحفظ التوكن للجلسة الحالية فقط بعد فحصه تلقائياً، ولن تُحفظ التوكنات الخاصة داخل ملفات المشروع لحمايتك.
            لتثبيت <span className="font-mono text-white">GITHUB_PAT</span> بشكل دائم: انسخ اسمه بالزر بجانبه، افتح <strong className="text-white">Settings → Secrets</strong> في المنصة، وألصق توكن GitHub جديد (بصلاحية <span className="font-mono">repo</span>) ثم احفظ.
          </p>
        </div>

        {notice && (
          <div
            className={`text-xs rounded-lg px-4 py-2.5 flex items-center gap-2 border ${
              notice.kind === 'error'
                ? 'text-[#F28B82] bg-[#F28B82]/10 border-[#F28B82]/30'
                : 'text-[#81C995] bg-[#81C995]/10 border-[#81C995]/25'
            }`}
          >
            {notice.kind === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <Check className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Secrets List */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-white">مفاتيح الربط والنماذج</h3>
          <div className="divide-y divide-[#2E3033] border border-[#2E3033] rounded-xl bg-[#1A1B1E]">
            {secrets.map((secret) => (
              <div key={secret.key} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {secret.readOnly ? (
                      <Lock className="w-3.5 h-3.5 text-[#A8C7FA]" />
                    ) : (
                      <KeyRound className="w-3.5 h-3.5 text-[#9AA0A6]" />
                    )}
                    <span className="text-sm font-medium text-white">{secret.label}</span>
                    <button
                      type="button"
                      onClick={() => copyKeyName(secret.key)}
                      title={`نسخ اسم المتغير ${secret.key}`}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#282A2C] hover:bg-[#333639] text-[11px] font-mono text-[#C4C7C5] cursor-pointer"
                    >
                      <span>{secret.key}</span>
                      {copiedKey === secret.key ? (
                        <Check className="w-3 h-3 text-[#81C995]" />
                      ) : (
                        <Copy className="w-3 h-3 text-[#8E918F]" />
                      )}
                    </button>
                  </div>
                  <div className="text-xs text-[#9AA0A6]">
                    {secret.note}
                  </div>
                  <div className="text-[11px]">
                    <span className={secret.configured ? 'text-[#81C995]' : 'text-[#8E918F]'}>
                      {secret.configured ? 'مُفعّل' : 'غير مضبوط'}
                    </span>
                    <span aria-hidden="true" className="mx-1.5 text-[#8E918F]">·</span>
                    <span className={secret.source === 'env' ? 'text-[#A8C7FA]' : 'text-[#9AA0A6]'}>
                      {SOURCE_LABELS[secret.source]}
                    </span>
                  </div>
                </div>

                {secret.readOnly ? (
                  <div className="text-xs text-[#A8C7FA] bg-[#282A2C]/60 border border-[#8AB4F8]/20 rounded-lg px-3 py-2 shrink-0 whitespace-nowrap">
                    مُدار تلقائياً عبر Settings → Secrets
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {secret.key === 'OPENROUTER_API_KEY' && secret.configured && (
                      <button
                        type="button"
                        disabled={testingOpenRouter}
                        onClick={testOpenRouter}
                        className="h-9 px-3 rounded-lg border border-[#3C4043] hover:bg-[#282A2C] text-[#A8C7FA] text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        {testingOpenRouter ? 'جاري الفحص...' : 'اختبار الاتصال'}
                      </button>
                    )}
                    {secret.key === 'GITHUB_PAT' && secret.configured && (
                      <button
                        type="button"
                        disabled={testingGitHub}
                        onClick={testGitHub}
                        className="h-9 px-3 rounded-lg border border-[#3C4043] hover:bg-[#282A2C] text-[#A8C7FA] text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        {testingGitHub ? 'جاري الفحص...' : 'اختبار GitHub'}
                      </button>
                    )}
                    {secret.source === 'runtime' && (
                      <button
                        type="button"
                        disabled={savingKey === secret.key}
                        onClick={() => saveSecret(secret.key, '')}
                        title="مسح القيمة المؤقتة للعودة إلى Settings → Secrets"
                        className="h-9 px-2.5 rounded-lg border border-[#F28B82]/30 hover:bg-[#F28B82]/10 text-[#F28B82] text-xs font-medium cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>مسح المؤقت</span>
                      </button>
                    )}
                    <input
                      type="password"
                      autoComplete="new-password"
                      dir="ltr"
                      value={drafts[secret.key] ?? ''}
                      onChange={(e) => setDrafts((p) => ({ ...p, [secret.key]: cleanPastedValue(secret.key, e.target.value) }))}
                      placeholder={secret.configured ? '•••••••• (أدخل لتحديثه)' : 'أدخل القيمة للسيرفر'}
                      className="w-56 h-9 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs font-mono text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
                    />
                    <button
                      type="button"
                      disabled={savingKey === secret.key || !(drafts[secret.key] ?? '').trim()}
                      onClick={() => saveSecret(secret.key)}
                      className="h-9 px-3.5 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-50 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                    >
                      {savingKey === secret.key ? 'فحص وحفظ...' : secret.key === 'GITHUB_PAT' ? 'تحقق وحفظ' : 'حفظ مؤقت'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Project Default Instructions */}
        <div className="bg-[#1A1B1E] border border-[#2E3033] rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-white">تعليمات النظام الافتراضية للمشروع</h3>
          <textarea
            rows={5}
            value={settings.systemInstructions}
            onChange={(e) => onUpdateSettings({ systemInstructions: e.target.value })}
            className="w-full rounded-lg bg-[#131314] border border-[#3C4043] p-3.5 text-sm text-[#E3E3E3] leading-relaxed focus:outline-none focus:border-[#8AB4F8]"
          />
        </div>
      </div>
    </div>
  );
}
