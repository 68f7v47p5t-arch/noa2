import { useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, Phone, Radio, Trash2, UserPlus } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuditLogEntry, LedgerAccount, LedgerTransaction } from '../types';

interface ToolsAndLedgerPanelProps {
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  auditLogs: AuditLogEntry[];
  connectedClients: number;
  onLedgerUpdated: (accounts: LedgerAccount[], tx?: LedgerTransaction) => void;
}

const CATEGORY_LABELS: Record<AuditLogEntry['category'], string> = {
  auth: 'دخول',
  tool: 'أداة',
  github: 'GitHub',
  ledger: 'رصيد ذري',
  vault: 'خزنة',
  routing: 'راوتر',
  escalation: 'تصعيد',
  round: 'جولة',
  cloud: 'تخزين سحابي',
};

export function ToolsAndLedgerPanel({
  accounts,
  transactions,
  auditLogs,
  connectedClients,
  onLedgerUpdated,
}: ToolsAndLedgerPanelProps) {
  const [accountId, setAccountId] = useState(accounts[1]?.id ?? accounts[0]?.id ?? '');
  const [playerQuery, setPlayerQuery] = useState('');
  const [opType, setOpType] = useState<'credit' | 'debit'>('credit');
  const [amount, setAmount] = useState('1000');
  const [reason, setReason] = useState('تسوية إدارية مؤكدة');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [logFilter, setLogFilter] = useState<'all' | AuditLogEntry['category']>('all');

  // Add/update player by name & phone number
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newBalance, setNewBalance] = useState('0');
  const [savingPlayer, setSavingPlayer] = useState(false);
  const [playerMsg, setPlayerMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function handleSavePlayer(e: FormEvent) {
    e.preventDefault();
    setSavingPlayer(true);
    setPlayerMsg(null);
    const res = await apiRequest<{
      ok: boolean;
      error?: string;
      account?: LedgerAccount;
      accounts?: LedgerAccount[];
    }>('/api/ledger/accounts', {
      method: 'POST',
      body: JSON.stringify({
        ownerName: newName,
        phone: newPhone,
        initialBalance: Number(newBalance || 0),
        role: 'player',
      }),
    });
    setSavingPlayer(false);
    if (!res.ok) {
      setPlayerMsg({ ok: false, text: res.error ?? res.data.error ?? 'تعذر حفظ بيانات اللاعب.' });
      return;
    }
    if (res.data.accounts) onLedgerUpdated(res.data.accounts);
    if (res.data.account) setAccountId(res.data.account.id);
    setNewName('');
    setNewPhone('');
    setNewBalance('0');
    setPlayerMsg({ ok: true, text: `تم حفظ حساب اللاعب ${res.data.account?.ownerName ?? ''} (${res.data.account?.phone ?? ''}).` });
  }

  async function handleDeletePlayer(acc: LedgerAccount) {
    const res = await apiRequest<{ ok: boolean; accounts?: LedgerAccount[]; error?: string }>(
      `/api/ledger/accounts/${encodeURIComponent(acc.id)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      setPlayerMsg({ ok: false, text: res.error ?? res.data.error ?? 'تعذر حذف الحساب.' });
      return;
    }
    if (res.data.accounts) onLedgerUpdated(res.data.accounts);
  }

  async function handleMutate(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    const idempotencyKey = `ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const q = playerQuery.trim();
    const isPhoneQuery = /^[0-9+\s٠-٩۰-۹-]{4,}$/.test(q);

    const res = await apiRequest<{
      ok: boolean;
      error?: string;
      accounts?: LedgerAccount[];
      transaction?: LedgerTransaction;
    }>('/api/ledger/mutate', {
      method: 'POST',
      body: JSON.stringify({
        accountId: q ? undefined : accountId,
        phone: q && isPhoneQuery ? q : undefined,
        ownerName: q && !isPhoneQuery ? q : undefined,
        type: opType,
        amount: Number(amount),
        reason,
        idempotencyKey,
      }),
    });
    setSubmitting(false);

    if (!res.ok) {
      setFeedback({ ok: false, text: res.error ?? res.data.error ?? 'فشل تنفيذ العملية الذرية.' });
      return;
    }

    if (res.data.accounts) {
      onLedgerUpdated(res.data.accounts, res.data.transaction);
    }
    setPlayerQuery('');
    setFeedback({
      ok: true,
      text: `تمت العملية على حساب ${res.data.transaction?.ownerName ?? ''}${res.data.transaction?.phone ? ` (${res.data.transaction.phone})` : ''}. الرصيد الجديد: ${res.data.transaction?.balanceAfter} نقطة.`,
    });
  }

  const filteredLogs = logFilter === 'all' ? auditLogs : auditLogs.filter((l) => l.category === logFilter);

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#2E3033] pb-5">
          <div>
            <h2 className="text-xl font-semibold text-white">الأدوات واللاعبون والرصيد الذري</h2>
            <p className="text-sm text-[#9AA0A6] mt-1">
              يعتمد النظام على أسماء وأرقام هواتف اللاعبين — يمكنك الإضافة أو الخصم بكتابة الاسم أو الرقم مباشرة هنا أو عبر المحادثة.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-[#81C995]">
            <Radio className="w-4 h-4" />
            <span className="tabular-nums">{connectedClients} نسخة متصلة لحظياً</span>
          </div>
        </div>

        {/* Live Accounts Row */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {accounts.map((acc) => (
            <div key={acc.id} className="bg-[#1A1B1E] border border-[#2E3033] rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-[#9AA0A6]">
                <span className="font-medium text-white truncate">{acc.ownerName}</span>
                {acc.role !== 'treasury' ? (
                  <button
                    type="button"
                    onClick={() => handleDeletePlayer(acc)}
                    title="حذف الحساب"
                    className="text-[#8E918F] hover:text-[#F28B82] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <span className="font-mono text-[11px]">v{acc.version}</span>
                )}
              </div>
              <div className="text-2xl font-semibold text-white tabular-nums">
                {acc.balance.toLocaleString('en-US')}{' '}
                <span className="text-xs font-normal text-[#9AA0A6]">{acc.currency}</span>
              </div>
              <div className="text-[11px] font-mono text-[#A8C7FA] flex items-center gap-1" dir="ltr">
                <Phone className="w-3 h-3 shrink-0" />
                <span>{acc.phone || acc.id}</span>
              </div>
            </div>
          ))}
        </div>

        {/* Add/Update Player by Name & Phone */}
        <form
          onSubmit={handleSavePlayer}
          className="bg-[#1A1B1E] border border-[#2E3033] rounded-xl p-5 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <UserPlus className="w-4 h-4 text-[#A8C7FA]" />
            <span>إضافة / تحديث حساب لاعب بالاسم ورقم الهاتف</span>
          </div>
          <div className="grid sm:grid-cols-4 gap-3">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="اسم اللاعب (مثال: أحمد علي)"
              className="h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
            />
            <input
              type="tel"
              required
              dir="ltr"
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder="07701234567"
              className="h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs font-mono text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
            />
            <input
              type="number"
              min={0}
              max={100000000}
              value={newBalance}
              onChange={(e) => setNewBalance(e.target.value)}
              placeholder="الرصيد الابتدائي"
              className="h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs font-mono text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
            />
            <button
              type="submit"
              disabled={savingPlayer}
              className="h-10 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
            >
              {savingPlayer ? 'جاري الحفظ...' : 'حفظ اللاعب'}
            </button>
          </div>
          {playerMsg && (
            <div className={`text-xs ${playerMsg.ok ? 'text-[#81C995]' : 'text-[#F28B82]'}`}>
              {playerMsg.text}
            </div>
          )}
        </form>

        {/* Atomic Mutation Form + Recent Transactions */}
        <div className="grid lg:grid-cols-5 gap-6">
          <form onSubmit={handleMutate} className="lg:col-span-2 bg-[#1A1B1E] border border-[#2E3033] rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white">تنفيذ معاملة ذرية بالاسم أو الهاتف</h3>

            <div>
              <label htmlFor="ledger-query" className="block text-xs text-[#C4C7C5] mb-1">
                ابحث بالاسم أو رقم الهاتف (أو اختر من القائمة بالأسفل)
              </label>
              <input
                id="ledger-query"
                type="text"
                value={playerQuery}
                onChange={(e) => setPlayerQuery(e.target.value)}
                placeholder="مثال: أحمد أو 07701234567"
                className="w-full h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs text-white placeholder-[#8E918F] focus:outline-none focus:border-[#8AB4F8]"
              />
            </div>

            <div>
              <label htmlFor="ledger-acc" className="block text-xs text-[#C4C7C5] mb-1">أو اختر الحساب مباشرة</label>
              <select
                id="ledger-acc"
                value={accountId}
                disabled={Boolean(playerQuery.trim())}
                onChange={(e) => setAccountId(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs text-white disabled:opacity-50 focus:outline-none focus:border-[#8AB4F8]"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.ownerName}{a.phone ? ` — ${a.phone}` : ''} ({a.balance} {a.currency})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2 p-1 bg-[#131314] rounded-lg">
              <button
                type="button"
                onClick={() => setOpType('credit')}
                className={`py-2 text-xs font-medium rounded-md flex items-center justify-center gap-1.5 cursor-pointer ${
                  opType === 'credit' ? 'bg-[#1E8E3E] text-white' : 'text-[#9AA0A6] hover:text-white'
                }`}
              >
                <ArrowDownLeft className="w-3.5 h-3.5" />
                <span>إيداع</span>
              </button>
              <button
                type="button"
                onClick={() => setOpType('debit')}
                className={`py-2 text-xs font-medium rounded-md flex items-center justify-center gap-1.5 cursor-pointer ${
                  opType === 'debit' ? 'bg-[#D93025] text-white' : 'text-[#9AA0A6] hover:text-white'
                }`}
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                <span>خصم</span>
              </button>
            </div>

            <div>
              <label htmlFor="ledger-amount" className="block text-xs text-[#C4C7C5] mb-1">المبلغ (نقطة)</label>
              <input
                id="ledger-amount"
                type="number"
                min={1}
                max={100000000}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs font-mono text-white tabular-nums focus:outline-none focus:border-[#8AB4F8]"
              />
            </div>

            <div>
              <label htmlFor="ledger-reason" className="block text-xs text-[#C4C7C5] mb-1">السبب (يُسجَّل في Audit Log)</label>
              <input
                id="ledger-reason"
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#131314] border border-[#3C4043] text-xs text-white focus:outline-none focus:border-[#8AB4F8]"
              />
            </div>

            {feedback && (
              <div
                className={`text-xs p-3 rounded-lg border ${
                  feedback.ok
                    ? 'text-[#81C995] bg-[#81C995]/10 border-[#81C995]/25'
                    : 'text-[#F28B82] bg-[#F28B82]/10 border-[#F28B82]/25'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 rounded-lg bg-[#1A73E8] hover:bg-[#1557B0] disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
            >
              {submitting ? 'جاري التنفيذ الذري...' : 'تأكيد وتنفيذ العملية الذرية'}
            </button>
          </form>

          <div className="lg:col-span-3 bg-[#1A1B1E] border border-[#2E3033] rounded-xl p-5 flex flex-col min-h-0">
            <h3 className="text-sm font-semibold text-white mb-3">آخر الحركات الذرية ({transactions.length})</h3>
            <div className="overflow-x-auto flex-1">
              {transactions.length === 0 ? (
                <p className="text-xs text-[#8E918F] py-8 text-center">
                  لا توجد حركات منفذة بعد. أضف لاعباً أو اطلب الإيداع بالاسم أو الهاتف من المحادثة.
                </p>
              ) : (
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[#2E3033] text-[#9AA0A6]">
                    <tr>
                      <th className="py-2 px-2 font-medium">اللاعب</th>
                      <th className="py-2 px-2 font-medium">الهاتف</th>
                      <th className="py-2 px-2 font-medium">النوع</th>
                      <th className="py-2 px-2 font-medium">المبلغ</th>
                      <th className="py-2 px-2 font-medium">الرصيد بعد</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2E3033]">
                    {transactions.slice(0, 20).map((t) => (
                      <tr key={t.id}>
                        <td className="py-2 px-2 text-[#E3E3E3]">{t.ownerName}</td>
                        <td className="py-2 px-2 font-mono text-[#A8C7FA]" dir="ltr">{t.phone || '—'}</td>
                        <td className={`py-2 px-2 ${t.type === 'credit' ? 'text-[#81C995]' : 'text-[#F28B82]'}`}>
                          {t.type === 'credit' ? 'إيداع' : 'خصم'}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-white">
                          {t.type === 'credit' ? '+' : '-'}{t.amount}
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums text-[#C4C7C5]">{t.balanceAfter}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {/* Audit Log */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-white">سجل المراقبة (Audit Log)</h3>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#1A1B1E] rounded-lg border border-[#2E3033]">
              {(['all', 'auth', 'routing', 'escalation', 'tool', 'ledger', 'round', 'cloud', 'github', 'vault'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setLogFilter(cat)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md cursor-pointer ${
                    logFilter === cat ? 'bg-[#1A73E8] text-white' : 'text-[#9AA0A6] hover:text-white'
                  }`}
                >
                  {cat === 'all' ? 'الكل' : CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto border border-[#2E3033] rounded-xl bg-[#1A1B1E]">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#2E3033] text-[#9AA0A6] bg-[#18191B]">
                <tr>
                  <th className="py-2.5 px-4 font-medium">التوقيت</th>
                  <th className="py-2.5 px-4 font-medium">الفئة</th>
                  <th className="py-2.5 px-4 font-medium">العملية</th>
                  <th className="py-2.5 px-4 font-medium">التفاصيل</th>
                  <th className="py-2.5 px-4 font-medium">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2E3033]">
                {filteredLogs.slice(0, 60).map((log) => (
                  <tr key={log.id} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#9AA0A6] whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleTimeString('ar-EG')}
                    </td>
                    <td className="py-2.5 px-4 text-[#C4C7C5] whitespace-nowrap">{CATEGORY_LABELS[log.category]}</td>
                    <td className="py-2.5 px-4 text-white whitespace-nowrap">{log.action}</td>
                    <td className="py-2.5 px-4 text-[#9AA0A6]">{log.details}</td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <span
                        className={
                          log.status === 'ok'
                            ? 'text-[#81C995]'
                            : log.status === 'warning'
                              ? 'text-[#FDD663]'
                              : 'text-[#F28B82]'
                        }
                      >
                        {log.status === 'ok' ? 'نجاح' : log.status === 'warning' ? 'تنبيه' : 'خطأ'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
