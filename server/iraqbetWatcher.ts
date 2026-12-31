import fs from 'fs';
import path from 'path';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  collection,
  getFirestore,
  limit,
  onSnapshot,
  query,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import type { IraqBetWatcherStatus } from '../src/types';
import { firePhoneAlertAsync } from './notify';
import { hasSeenAlertId, markAlertIdsSeen } from './store';

interface LegacyConfigFile {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  firestoreDatabaseId?: string;
}

const WATCHER_APP_NAME = 'nawat-iraqbet-server-watcher';
const CONFIG_PATH = path.resolve(process.cwd(), 'legacy-game-firebase-config.json');

let watcherApp: FirebaseApp | null = null;
let watcherDb: Firestore | null = null;
let unsubs: Unsubscribe[] = [];
let status: IraqBetWatcherStatus = {
  running: false,
  connected: false,
  projectId: '',
  databaseId: '',
  alertsSentCount: 0,
  counts: {
    paymentsWatched: 0,
    otpsWatched: 0,
    betsWatched: 0,
    accountsWatched: 0,
  },
};

function loadConfig(): LegacyConfigFile | null {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as Partial<LegacyConfigFile>;
    if (!raw.apiKey || !raw.projectId) return null;
    return {
      apiKey: raw.apiKey,
      authDomain: raw.authDomain,
      projectId: raw.projectId,
      storageBucket: raw.storageBucket,
      messagingSenderId: raw.messagingSenderId,
      appId: raw.appId,
      firestoreDatabaseId: raw.firestoreDatabaseId,
    };
  } catch {
    return null;
  }
}

function fmtAmount(value: unknown): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0';
  return Math.round(num).toLocaleString('en-US');
}

function markEvent(title: string, incrementedAlert = false): void {
  status.lastEventAt = new Date().toISOString();
  status.lastEventTitle = title;
  if (incrementedAlert) {
    status.alertsSentCount += 1;
  }
}

export function getIraqBetWatcherStatus(): IraqBetWatcherStatus {
  return {
    ...status,
    counts: { ...status.counts },
  };
}

export function stopIraqBetWatcher(): void {
  for (const unsub of unsubs) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  unsubs = [];
  status.running = false;
  status.connected = false;
}

export async function startIraqBetWatcher(): Promise<IraqBetWatcherStatus> {
  stopIraqBetWatcher();

  const cfg = loadConfig();
  if (!cfg) {
    status.lastError = 'ملف legacy-game-firebase-config.json غير موجود أو غير صالح.';
    return getIraqBetWatcherStatus();
  }

  status = {
    running: true,
    connected: false,
    projectId: cfg.projectId,
    databaseId: cfg.firestoreDatabaseId ?? '(default)',
    alertsSentCount: status.alertsSentCount,
    startedAt: new Date().toISOString(),
    lastError: undefined,
    counts: {
      paymentsWatched: 0,
      otpsWatched: 0,
      betsWatched: 0,
      accountsWatched: 0,
    },
  };

  try {
    const existing = getApps().find((a) => a.name === WATCHER_APP_NAME);
    if (existing) {
      await deleteApp(existing).catch(() => undefined);
    }
    watcherApp = initializeApp(
      {
        apiKey: cfg.apiKey,
        authDomain: cfg.authDomain,
        projectId: cfg.projectId,
        storageBucket: cfg.storageBucket,
        messagingSenderId: cfg.messagingSenderId,
        appId: cfg.appId,
      },
      WATCHER_APP_NAME
    );
    watcherDb = cfg.firestoreDatabaseId
      ? getFirestore(watcherApp, cfg.firestoreDatabaseId)
      : getFirestore(watcherApp);
  } catch (err) {
    status.running = false;
    status.connected = false;
    status.lastError = err instanceof Error ? err.message : 'تعذر تهيئة مراقب Firestore.';
    return getIraqBetWatcherStatus();
  }

  const db = watcherDb;
  const bootMs = Date.now();
  // Only alert on docs created very recently (within last 10 mins) if not seen yet on boot
  const initialGraceCutoff = bootMs - 10 * 60 * 1000;

  let paymentsInit = false;
  let otpsInit = false;
  let betsInit = false;
  let accountsInit = false;

  // 1) Payment Requests (Deposits & Withdrawals)
  unsubs.push(
    onSnapshot(
      query(collection(db, 'payment_requests'), limit(50)),
      (snap) => {
        status.connected = true;
        status.lastError = undefined;
        status.counts.paymentsWatched = snap.size;

        if (!paymentsInit) {
          paymentsInit = true;
          const ids = snap.docs.map((d) => `pay:${d.id}`);
          markAlertIdsSeen(ids, true);
          return;
        }

        const newIds: string[] = [];
        for (const change of snap.docChanges()) {
          if (change.type !== 'added') continue;
          const key = `pay:${change.doc.id}`;
          if (hasSeenAlertId(key)) continue;
          newIds.push(key);

          const d = change.doc.data() as Record<string, unknown>;
          const reqStatus = String(d.status ?? 'pending');
          const createdAtMs = Number(d.createdAtMs ?? 0);
          if (reqStatus !== 'pending') continue;
          if (createdAtMs > 0 && createdAtMs < initialGraceCutoff) continue;

          const kind = d.kind === 'withdraw' ? 'withdraw' : 'deposit';
          const userName = String(d.userName ?? 'لاعب');
          const phone = String(d.phone ?? 'غير محدد');
          const amount = fmtAmount(d.amount);
          const netAmount = fmtAmount(d.netAmount ?? d.amount);
          const carrier = String(d.carrier ?? '');
          const voucher = String(d.voucher ?? d.rawVoucher ?? '');
          const destination = String(d.destination ?? '');

          const lines = [
            `اللاعب: ${userName}`,
            `الهاتف: ${phone}`,
            `المبلغ: ${amount} د.ع${d.fee ? ` (الصافي: ${netAmount})` : ''}`,
          ];
          if (carrier) lines.push(`الشبكة/الوسيلة: ${carrier}`);
          if (kind === 'deposit' && voucher) lines.push(`رقم الكارت/العملية: ${voucher}`);
          if (kind === 'withdraw' && destination) lines.push(`وجهة السحب: ${destination}`);
          lines.push(`رقم الطلب: ${change.doc.id}`);

          const title = kind === 'withdraw' ? `سحب بقيمة ${amount}` : `إيداع بقيمة ${amount}`;
          markEvent(title, true);
          firePhoneAlertAsync({
            kind,
            title,
            body: lines.join('\n'),
            severity: kind === 'withdraw' ? 'warning' : 'info',
          });
        }
        if (newIds.length > 0) markAlertIdsSeen(newIds, true);
      },
      (err) => {
        status.lastError = `تعذرت مراقبة طلبات الدفع: ${err.message}`;
      }
    )
  );

  // 2) WhatsApp OTP Requests
  unsubs.push(
    onSnapshot(
      query(collection(db, 'otp_requests'), limit(40)),
      (snap) => {
        status.connected = true;
        status.counts.otpsWatched = snap.size;

        if (!otpsInit) {
          otpsInit = true;
          markAlertIdsSeen(
            snap.docs.map((d) => `otp:${d.id}`),
            true
          );
          return;
        }

        const newIds: string[] = [];
        for (const change of snap.docChanges()) {
          if (change.type !== 'added') continue;
          const key = `otp:${change.doc.id}`;
          if (hasSeenAlertId(key)) continue;
          newIds.push(key);

          const d = change.doc.data() as Record<string, unknown>;
          const otpStatus = String(d.status ?? 'pending');
          const createdAtMs = Number(d.createdAtMs ?? 0);
          if (otpStatus !== 'pending') continue;
          if (createdAtMs > 0 && createdAtMs < initialGraceCutoff) continue;

          const userName = String(d.userName ?? 'مستخدم');
          const phone = String(d.phone ?? 'غير محدد');
          const code = String(d.code ?? '—');
          const purpose = d.purpose === 'recovery' ? 'استعادة كلمة المرور' : 'تسجيل حساب جديد';

          const title = `رمز تحقق لـ ${phone}`;
          markEvent(title, true);
          firePhoneAlertAsync({
            kind: 'otp',
            title,
            body: [
              `الاسم: ${userName}`,
              `رقم الواتساب: ${phone}`,
              `السبب: ${purpose}`,
              `الرمز: ${code}`,
            ].join('\n'),
            severity: 'info',
          });
        }
        if (newIds.length > 0) markAlertIdsSeen(newIds, true);
      },
      (err) => {
        status.lastError = `تعذرت مراقبة رموز OTP: ${err.message}`;
      }
    )
  );

  // 3) Match Bets
  unsubs.push(
    onSnapshot(
      query(collection(db, 'match_bets'), limit(40)),
      (snap) => {
        status.connected = true;
        status.counts.betsWatched = snap.size;

        if (!betsInit) {
          betsInit = true;
          markAlertIdsSeen(
            snap.docs.map((d) => `bet:${d.id}`),
            true
          );
          return;
        }

        const newIds: string[] = [];
        for (const change of snap.docChanges()) {
          if (change.type !== 'added') continue;
          const key = `bet:${change.doc.id}`;
          if (hasSeenAlertId(key)) continue;
          newIds.push(key);

          const d = change.doc.data() as Record<string, unknown>;
          const betStatus = String(d.status ?? 'pending');
          const createdAtMs = Number(d.createdAtMs ?? 0);
          if (betStatus !== 'pending') continue;
          if (createdAtMs > 0 && createdAtMs < initialGraceCutoff) continue;

          const userName = String(d.userName ?? 'لاعب');
          const phone = String(d.phone ?? 'غير محدد');
          const stake = fmtAmount(d.stake);
          const potential = fmtAmount(d.potentialPayout);
          const summary = String(d.picksSummary ?? '').slice(0, 260);

          const title = `تذكرة رهان بقيمة ${stake}`;
          markEvent(title, true);
          firePhoneAlertAsync({
            kind: 'bet',
            title,
            body: [
              `اللاعب: ${userName} (${phone})`,
              `قيمة الرهان: ${stake} | الربح المحتمل: ${potential}`,
              summary ? `الاختيارات: ${summary}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            severity: 'info',
          });
        }
        if (newIds.length > 0) markAlertIdsSeen(newIds, true);
      },
      () => undefined
    )
  );

  // 4) New Player Accounts
  unsubs.push(
    onSnapshot(
      query(collection(db, 'accounts'), limit(60)),
      (snap) => {
        status.connected = true;
        status.counts.accountsWatched = snap.size;

        if (!accountsInit) {
          accountsInit = true;
          markAlertIdsSeen(
            snap.docs.map((d) => `acc:${d.id}`),
            true
          );
          return;
        }

        const newIds: string[] = [];
        for (const change of snap.docChanges()) {
          if (change.type !== 'added') continue;
          const key = `acc:${change.doc.id}`;
          if (hasSeenAlertId(key)) continue;
          newIds.push(key);

          const d = change.doc.data() as Record<string, unknown>;
          const createdAtMs = Number(d.createdAtMs ?? 0);
          if (createdAtMs > 0 && createdAtMs < initialGraceCutoff) continue;

          // Intentionally omit passwordHash — never read or forward credential hashes
          const name = String(d.name ?? 'لاعب جديد');
          const phone = String(d.phone ?? change.doc.id);
          const refCode = String(d.refCode ?? '');

          const title = `حساب جديد: ${name}`;
          markEvent(title, true);
          firePhoneAlertAsync({
            kind: 'account',
            title,
            body: [
              `الاسم: ${name}`,
              `الهاتف: ${phone}`,
              refCode ? `كود الإحالة: ${refCode}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            severity: 'info',
          });
        }
        if (newIds.length > 0) markAlertIdsSeen(newIds, true);
      },
      () => undefined
    )
  );

  return getIraqBetWatcherStatus();
}
