import type { GitHubRepoSummary, GitHubTreeEntry } from '../src/types';
import { getSecretValue, normalizeRepoFilePath } from './store';

const GITHUB_API_BASE = 'https://api.github.com';

function buildHeaders(includeJson = false, skipAuth = false): Record<string, string> {
  const token = skipAuth ? undefined : getSecretValue('GITHUB_PAT');
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nawat-studio-workspace',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

function parseRepoFullName(fullName: string): { owner: string; repo: string } | null {
  const parts = fullName.trim().split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null;
  }
  return { owner, repo };
}

async function githubFetch(urlPath: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(`${GITHUB_API_BASE}${urlPath}`, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

function mapRepo(raw: Record<string, unknown>): GitHubRepoSummary {
  const ownerObj = (raw.owner ?? {}) as Record<string, unknown>;
  return {
    id: Number(raw.id ?? 0),
    fullName: String(raw.full_name ?? ''),
    name: String(raw.name ?? ''),
    owner: String(ownerObj.login ?? ''),
    private: Boolean(raw.private),
    defaultBranch: String(raw.default_branch ?? 'main'),
    description: typeof raw.description === 'string' ? raw.description : null,
    updatedAt: String(raw.updated_at ?? ''),
    htmlUrl: String(raw.html_url ?? ''),
  };
}

export async function listGitHubRepos(defaultRepoFullName: string): Promise<{
  ok: boolean;
  repos: GitHubRepoSummary[];
  authenticated: boolean;
  error?: string;
}> {
  const hasPat = Boolean(getSecretValue('GITHUB_PAT'));
  const defaultParsed = parseRepoFullName(defaultRepoFullName);

  try {
    const endpoint = hasPat
      ? '/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member'
      : `/users/${encodeURIComponent(defaultParsed?.owner ?? '68f7v47p5t-arch')}/repos?sort=updated&per_page=50`;

    const res = await githubFetch(endpoint, { headers: buildHeaders() });
    if (!res.ok) {
      const body = await res.text();
      return {
        ok: false,
        repos: [],
        authenticated: hasPat,
        error: `تعذر جلب المستودعات من GitHub (${res.status}): ${body.slice(0, 180)}`,
      };
    }

    const data = (await res.json()) as Array<Record<string, unknown>>;
    const repos = data.map(mapRepo);

    // Ensure default repo appears at the top if accessible
    const defaultIndex = repos.findIndex((r) => r.fullName.toLowerCase() === defaultRepoFullName.toLowerCase());
    if (defaultIndex > 0) {
      const [item] = repos.splice(defaultIndex, 1);
      repos.unshift(item);
    }

    return { ok: true, repos, authenticated: hasPat };
  } catch (err) {
    return {
      ok: false,
      repos: [],
      authenticated: hasPat,
      error: `خطأ في الاتصال بـ GitHub API: ${err instanceof Error ? err.message : 'غير معروف'}`,
    };
  }
}

export async function createGitHubRepo(input: {
  name: string;
  description?: string;
  isPrivate?: boolean;
}): Promise<{ ok: boolean; repo?: GitHubRepoSummary; error?: string }> {
  if (!getSecretValue('GITHUB_PAT')) {
    return {
      ok: false,
      error: 'يجب إضافة GITHUB_PAT في الخزنة (أو Settings → Secrets) قبل إنشاء مستودع جديد.',
    };
  }
  const cleanName = input.name.trim();
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(cleanName)) {
    return { ok: false, error: 'اسم المستودع يجب أن يحتوي على أحرف إنجليزية وأرقام أو شرطات فقط.' };
  }

  try {
    const res = await githubFetch('/user/repos', {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        name: cleanName,
        description: input.description?.trim() ?? '',
        private: Boolean(input.isPrivate),
        auto_init: true,
      }),
    });
    const payload = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        error: `فشل إنشاء المستودع (${res.status}): ${String(payload.message ?? 'خطأ من GitHub')}`,
      };
    }
    return { ok: true, repo: mapRepo(payload) };
  } catch (err) {
    return {
      ok: false,
      error: `تعذر إنشاء المستودع: ${err instanceof Error ? err.message : 'غير معروف'}`,
    };
  }
}

export async function listGitHubBranches(repoFullName: string): Promise<{
  ok: boolean;
  branches: string[];
  error?: string;
}> {
  const parsed = parseRepoFullName(repoFullName);
  if (!parsed) return { ok: false, branches: [], error: 'اسم المستودع غير صالح.' };

  try {
    const res = await githubFetch(
      `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/branches?per_page=100`,
      { headers: buildHeaders() }
    );
    if (!res.ok) {
      const text = await res.text();
      return {
        ok: false,
        branches: [],
        error: `تعذر جلب الفروع (${res.status}): ${text.slice(0, 160)}`,
      };
    }
    const data = (await res.json()) as Array<{ name: string }>;
    return { ok: true, branches: data.map((b) => b.name) };
  } catch (err) {
    return { ok: false, branches: [], error: err instanceof Error ? err.message : 'فشل الاتصال بـ GitHub' };
  }
}

const TREE_CACHE_TTL_MS = 60_000;
const FILE_CACHE_TTL_MS = 45_000;
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg', '.woff', '.woff2',
  '.ttf', '.eot', '.mp3', '.mp4', '.wav', '.ogg', '.zip', '.pdf', '.lock',
]);

const treeCache = new Map<string, { at: number; entries: GitHubTreeEntry[]; truncated: boolean }>();
const fileCache = new Map<string, { at: number; content: string; sha: string | null; path: string }>();

function makeCacheKey(repoFullName: string, branch: string, filePath?: string): string {
  const base = `${repoFullName.trim().toLowerCase()}::${branch.trim()}`;
  return filePath ? `${base}::${filePath}` : base;
}

export function invalidateGitHubCache(repoFullName: string, branch?: string, filePath?: string): void {
  const prefix = branch
    ? `${repoFullName.trim().toLowerCase()}::${branch.trim()}`
    : `${repoFullName.trim().toLowerCase()}::`;
  if (branch && filePath) {
    fileCache.delete(makeCacheKey(repoFullName, branch, filePath));
    return;
  }
  for (const key of treeCache.keys()) {
    if (key.startsWith(prefix)) treeCache.delete(key);
  }
  for (const key of fileCache.keys()) {
    if (key.startsWith(prefix)) fileCache.delete(key);
  }
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg']);

export function isImageFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.includes('node_modules/')) return false;
  const baseName = lower.split('/').pop() ?? lower;
  const dotIdx = baseName.lastIndexOf('.');
  return dotIdx > 0 && IMAGE_EXTENSIONS.has(baseName.slice(dotIdx));
}

export function isTextCodeFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const baseName = lower.split('/').pop() ?? lower;
  if (baseName === 'bun.lock' || baseName === 'package-lock.json' || baseName === 'yarn.lock' || baseName === 'pnpm-lock.yaml') {
    return false;
  }
  if (lower.includes('/assets/aistudio/') || lower.includes('node_modules/')) {
    return false;
  }
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx > 0 && BINARY_EXTENSIONS.has(baseName.slice(dotIdx))) {
    return false;
  }
  return true;
}

export async function fetchGitHubTree(
  repoFullName: string,
  branch: string,
  options?: { forceRefresh?: boolean }
): Promise<{
  ok: boolean;
  entries: GitHubTreeEntry[];
  truncated?: boolean;
  authWarning?: string;
  error?: string;
}> {
  const parsed = parseRepoFullName(repoFullName);
  if (!parsed) return { ok: false, entries: [], error: 'اسم المستودع غير صالح.' };

  const cacheKey = makeCacheKey(repoFullName, branch);
  if (!options?.forceRefresh) {
    const cached = treeCache.get(cacheKey);
    if (cached && Date.now() - cached.at < TREE_CACHE_TTL_MS) {
      return { ok: true, entries: cached.entries, truncated: cached.truncated };
    }
  }

  const treeUrl = `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  try {
    let res = await githubFetch(treeUrl, { headers: buildHeaders() });
    let authWarning: string | undefined;
    if (res.status === 401 && getSecretValue('GITHUB_PAT')) {
      authWarning = 'مفتاح GITHUB_PAT مرفوض من GitHub (401 Bad credentials). تم جلب القائمة للقراءة فقط؛ يلزم تحديث التوكن لرفع أو تعديل الملفات والصور.';
      res = await githubFetch(treeUrl, { headers: buildHeaders(false, true) });
    }
    if (!res.ok) {
      const text = await res.text();
      return {
        ok: false,
        entries: [],
        authWarning,
        error: `تعذر جلب شجرة الملفات (${res.status}): ${text.slice(0, 160)}`,
      };
    }
    const data = (await res.json()) as {
      tree?: Array<{ path: string; mode: string; type: 'blob' | 'tree'; sha: string; size?: number }>;
      truncated?: boolean;
    };
    const entries = (data.tree ?? [])
      .filter((item) => item.type === 'blob')
      .slice(0, 400);
    const truncated = Boolean(data.truncated);
    if (!authWarning) {
      treeCache.set(cacheKey, { at: Date.now(), entries, truncated });
    }
    return { ok: true, entries, truncated, authWarning };
  } catch (err) {
    return { ok: false, entries: [], error: err instanceof Error ? err.message : 'فشل الاتصال بـ GitHub' };
  }
}

async function fetchPublicRawFallback(
  owner: string,
  repo: string,
  branch: string,
  safePath: string
): Promise<{ ok: boolean; content?: string }> {
  const encodedPath = safePath.split('/').map(encodeURIComponent).join('/');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(
      `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`,
      { signal: controller.signal }
    );
    if (!res.ok) return { ok: false };
    const content = await res.text();
    return { ok: true, content };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchGitHubFileContent(
  repoFullName: string,
  branch: string,
  filePath: string,
  options?: { forceRefresh?: boolean }
): Promise<{
  ok: boolean;
  content?: string;
  sha?: string;
  path?: string;
  error?: string;
}> {
  const parsed = parseRepoFullName(repoFullName);
  const safePath = normalizeRepoFilePath(filePath);
  if (!parsed || !safePath) {
    return { ok: false, error: 'مسار المستودع أو الملف غير صالح.' };
  }

  const cacheKey = makeCacheKey(repoFullName, branch, safePath);
  if (!options?.forceRefresh) {
    const cached = fileCache.get(cacheKey);
    if (cached && Date.now() - cached.at < FILE_CACHE_TTL_MS) {
      return {
        ok: true,
        content: cached.content,
        sha: cached.sha ?? undefined,
        path: cached.path,
      };
    }
  }

  const encodedPath = safePath.split('/').map(encodeURIComponent).join('/');
  try {
    const res = await githubFetch(
      `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`,
      { headers: buildHeaders() }
    );
    if (!res.ok) {
      // Fallback to raw.githubusercontent.com for public repos if REST API returns 401 (bad PAT) or 403 (rate limit)
      if (res.status === 401 || res.status === 403) {
        const raw = await fetchPublicRawFallback(parsed.owner, parsed.repo, branch, safePath);
        if (raw.ok && typeof raw.content === 'string') {
          if (res.status !== 401) {
            fileCache.set(cacheKey, { at: Date.now(), content: raw.content, sha: null, path: safePath });
          }
          return { ok: true, content: raw.content, path: safePath };
        }
      }
      const text = await res.text();
      return { ok: false, error: `تعذر قراءة الملف (${res.status}): ${text.slice(0, 160)}` };
    }
    const data = (await res.json()) as {
      content?: string;
      encoding?: string;
      sha?: string;
      path?: string;
      type?: string;
    };
    if (data.type !== 'file') {
      return { ok: false, error: 'العنصر المحدد ليس ملفاً نصياً.' };
    }
    const decoded =
      data.encoding === 'base64' && typeof data.content === 'string'
        ? Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8')
        : '';
    const resolvedPath = data.path ?? safePath;
    fileCache.set(cacheKey, { at: Date.now(), content: decoded, sha: data.sha ?? null, path: resolvedPath });
    return { ok: true, content: decoded, sha: data.sha, path: resolvedPath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'فشل قراءة الملف' };
  }
}

const ARABIC_FILE_HINTS: Array<{ keywords: string[]; pathTokens: string[] }> = [
  { keywords: ['كراش', 'الطيارة', 'صاروخ', 'مضاعف', 'انفجار', 'crash'], pathTokens: ['crashgame'] },
  { keywords: ['روليت', 'عجلة', 'roulette'], pathTokens: ['roulettegame'] },
  { keywords: ['ألغام', 'الغام', 'قنبلة', 'قنابل', 'ماينز', 'mines'], pathTokens: ['minesgame'] },
  { keywords: ['نرد', 'زهر', 'dice'], pathTokens: ['dicegame', 'dice3dstage'] },
  { keywords: ['بلاك جاك', 'بلاكجاك', 'بطاقات', 'اوراق', 'أوراق', 'blackjack'], pathTokens: ['blackjackgame', 'blackjack3dstage', 'playingcard'] },
  { keywords: ['باكاراه', 'باكارا', 'baccarat'], pathTokens: ['baccaratgame'] },
  { keywords: ['هايلو', 'هاي لو', 'hilo'], pathTokens: ['hilogame'] },
  { keywords: ['سلوت', 'سلوتس', 'ماكينة', 'slots'], pathTokens: ['slotsgame'] },
  { keywords: ['مباراة', 'مباريات', 'رهان', 'توقعات', 'matches'], pathTokens: ['matchesview', 'adminmatchesmanager', 'lib/matches'] },
  { keywords: ['تداول', 'اسهم', 'أسهم', 'عملات', 'شارت', 'trading'], pathTokens: ['tradingview'] },
  { keywords: ['اقساط', 'أقساط', 'قسط', 'installment'], pathTokens: ['installmentsview'] },
  { keywords: ['أدمن', 'ادمن', 'لوحة التحكم', 'الادارة', 'الإدارة', 'admin'], pathTokens: ['adminpanel', 'adminpaymentrequests'] },
  { keywords: ['دفع', 'سحب', 'ايداع', 'إيداع', 'شحن', 'زين كاش', 'طلب', 'payment'], pathTokens: ['adminpaymentrequests', 'modals'] },
  { keywords: ['رصيد', 'محفظة', 'نقاط', 'حساب', 'سجل', 'wallet', 'balance', 'ledger', 'db'], pathTokens: ['lib/db', 'lib/cloudsync'] },
  { keywords: ['تسجيل', 'دخول', 'حسابات', 'كلمة سر', 'login', 'auth'], pathTokens: ['authgate'] },
  { keywords: ['تيليجرام', 'تليجرام', 'اشعار', 'إشعار', 'بوت', 'telegram'], pathTokens: ['lib/telegram'] },
  { keywords: ['سيرفر', 'خادم', 'api', 'backend', 'server'], pathTokens: ['server.ts'] },
  { keywords: ['قواعد', 'صلاحيات', 'حماية', 'امان', 'أمان', 'firestore', 'rules'], pathTokens: ['firestore.rules'] },
  { keywords: ['لون', 'ألوان', 'الوان', 'خط', 'تصميم', 'خلفية', 'ثيم', 'ستايل', 'css', 'theme', 'style'], pathTokens: ['index.css', 'index.html'] },
  { keywords: ['رئيسية', 'واجهة', 'الصفحة الرئيسية', 'قائمة', 'هيدر', 'شريط', 'nav', 'home', 'app'], pathTokens: ['src/app.tsx'] },
  { keywords: ['تثبيت', 'تطبيق', 'pwa', 'ايقونة', 'أيقونة', 'manifest'], pathTokens: ['installappbutton', 'vite.config', 'index.html'] },
  { keywords: ['نوافذ', 'مودال', 'نافذة', 'modal', 'popup'], pathTokens: ['modals.tsx'] },
  { keywords: ['انواع', 'أنواع', 'تايب', 'types'], pathTokens: ['src/types.ts'] },
  { keywords: ['فايربيس', 'firebase', 'cloud', 'سحابة', 'مزامنة'], pathTokens: ['lib/firebase', 'lib/cloudsync'] },
  { keywords: ['صورة', 'صور', 'غلاف', 'بانر', 'خلفية', 'شعار', 'لوجو', 'ايقونة', 'أيقونة', 'image', 'photo', 'icon', 'logo'], pathTokens: ['src/app.tsx', 'index.html'] },
];

export function selectRelevantRepoFiles(prompt: string, entries: GitHubTreeEntry[], limit = 3): string[] {
  const lowerPrompt = prompt.toLowerCase();
  const textEntries = entries.filter((e) => isTextCodeFilePath(e.path));
  const scores = new Map<string, number>();

  // Direct path/filename mention in prompt
  for (const entry of textEntries) {
    const lowerPath = entry.path.toLowerCase();
    const baseName = lowerPath.split('/').pop() ?? lowerPath;
    const stem = baseName.replace(/\.[^.]+$/, '');
    let score = 0;

    if (lowerPrompt.includes(lowerPath)) {
      score += 100;
    } else if (baseName.length >= 4 && lowerPrompt.includes(baseName)) {
      score += 75;
    } else if (stem.length >= 4 && new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lowerPrompt)) {
      score += 55;
    }

    for (const hint of ARABIC_FILE_HINTS) {
      if (hint.keywords.some((kw) => lowerPrompt.includes(kw.toLowerCase()))) {
        if (hint.pathTokens.some((tok) => lowerPath.includes(tok))) {
          score += 40;
        }
      }
    }

    if (score > 0) {
      // Slightly prefer smaller focused files when scores tie
      if ((entry.size ?? 0) > 0 && (entry.size ?? 0) <= 35000) score += 5;
      scores.set(entry.path, score);
    }
  }

  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([filePath]) => filePath);
}

export async function searchGitHubRepoFiles(
  repoFullName: string,
  branch: string,
  query: string,
  maxMatches = 12
): Promise<{
  ok: boolean;
  matches: Array<{ path: string; line: number; snippet: string }>;
  filenameMatches: string[];
  error?: string;
}> {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) {
    return { ok: false, matches: [], filenameMatches: [], error: 'عبارة البحث فارغة.' };
  }

  const treeRes = await fetchGitHubTree(repoFullName, branch);
  if (!treeRes.ok) {
    return { ok: false, matches: [], filenameMatches: [], error: treeRes.error };
  }

  const textEntries = treeRes.entries.filter((e) => isTextCodeFilePath(e.path));
  const filenameMatches = textEntries
    .filter((e) => e.path.toLowerCase().includes(cleanQuery))
    .map((e) => e.path)
    .slice(0, 20);

  // Pick candidate files to scan content (prioritize filename matches and reasonably sized source files)
  const candidates = [
    ...filenameMatches,
    ...textEntries
      .map((e) => e.path)
      .filter((p) => !filenameMatches.includes(p))
      .filter((p) => /\.(tsx?|jsx?|css|html|json|rules|md)$/i.test(p)),
  ].slice(0, 18);

  const matches: Array<{ path: string; line: number; snippet: string }> = [];
  for (const filePath of candidates) {
    if (matches.length >= maxMatches) break;
    const entry = textEntries.find((e) => e.path === filePath);
    if (entry?.size && entry.size > 90_000) continue;

    const fileRes = await fetchGitHubFileContent(repoFullName, branch, filePath);
    if (!fileRes.ok || !fileRes.content) continue;

    const lines = fileRes.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(cleanQuery)) {
        matches.push({
          path: filePath,
          line: i + 1,
          snippet: lines[i].trim().slice(0, 180),
        });
        if (matches.length >= maxMatches) break;
      }
    }
  }

  return { ok: true, matches, filenameMatches };
}

export function applyTextPatch(
  originalContent: string,
  searchText: string,
  replaceText: string
): { ok: boolean; updatedContent?: string; error?: string } {
  if (!searchText) {
    return { ok: false, error: 'نص البحث (searchText) فارغ.' };
  }

  const countOccurrences = (haystack: string, needle: string): number => {
    let count = 0;
    let pos = 0;
    while (true) {
      const idx = haystack.indexOf(needle, pos);
      if (idx === -1) break;
      count++;
      pos = idx + needle.length;
    }
    return count;
  };

  // Try exact match first
  const exactCount = countOccurrences(originalContent, searchText);
  if (exactCount === 1) {
    return { ok: true, updatedContent: originalContent.replace(searchText, () => replaceText) };
  }
  if (exactCount > 1) {
    return {
      ok: false,
      error: `النص المطلوب استبداله تكرر ${exactCount} مرات في الملف؛ يرجى تضمين سطور إضافية حوله لتحديد الموضع بدقة.`,
    };
  }

  // Fallback: normalize CRLF -> LF
  const normOrig = originalContent.replace(/\r\n/g, '\n');
  const normSearch = searchText.replace(/\r\n/g, '\n');
  const normReplace = replaceText.replace(/\r\n/g, '\n');
  const normCount = countOccurrences(normOrig, normSearch);
  if (normCount === 1) {
    const usesCrlf = originalContent.includes('\r\n');
    const updated = normOrig.replace(normSearch, () => normReplace);
    return { ok: true, updatedContent: usesCrlf ? updated.replace(/\n/g, '\r\n') : updated };
  }
  if (normCount > 1) {
    return {
      ok: false,
      error: `النص المطلوب استبداله تكرر ${normCount} مرات بعد توحيد الأسطر؛ يرجى تحديد سياق أطول.`,
    };
  }

  return {
    ok: false,
    error: 'لم يتم العثور على النص المطابق (searchText) داخل الملف الحالي. اقرأ الملف أولاً عبر read_repo_file ثم أعد المحاولة.',
  };
}

export async function commitStagedFilesToGitHub(params: {
  repoFullName: string;
  branch: string;
  message: string;
  files: Array<{ path: string; content: string; sha: string | null }>;
}): Promise<{
  ok: boolean;
  committed: Array<{ path: string; sha: string; commitUrl?: string }>;
  error?: string;
}> {
  if (!getSecretValue('GITHUB_PAT')) {
    return {
      ok: false,
      committed: [],
      error: 'يتطلب رفع التعديلات وجود GITHUB_PAT في الخزنة (أو Settings → Secrets).',
    };
  }
  const parsed = parseRepoFullName(params.repoFullName);
  if (!parsed) {
    return { ok: false, committed: [], error: 'اسم المستودع غير صالح.' };
  }
  const commitMsg = params.message.trim() || 'تحديث من بيئة نواة ستوديو';
  const committed: Array<{ path: string; sha: string; commitUrl?: string }> = [];

  for (const file of params.files) {
    const safePath = normalizeRepoFilePath(file.path);
    if (!safePath) {
      return { ok: false, committed, error: `مسار غير صالح: ${file.path}` };
    }
    const encodedPath = safePath.split('/').map(encodeURIComponent).join('/');
    try {
      // Look up latest SHA on branch if not supplied
      let sha = file.sha;
      if (!sha) {
        const current = await fetchGitHubFileContent(params.repoFullName, params.branch, safePath, {
          forceRefresh: true,
        });
        if (current.ok && current.sha) sha = current.sha;
      }

      const body: Record<string, unknown> = {
        message: commitMsg,
        content: Buffer.from(file.content, 'utf8').toString('base64'),
        branch: params.branch,
      };
      if (sha) body.sha = sha;

      const res = await githubFetch(
        `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/contents/${encodedPath}`,
        {
          method: 'PUT',
          headers: buildHeaders(true),
          body: JSON.stringify(body),
        }
      );
      const data = (await res.json()) as {
        message?: string;
        content?: { sha?: string };
        commit?: { html_url?: string };
      };
      if (!res.ok) {
        return {
          ok: false,
          committed,
          error: `فشل رفع ${safePath} (${res.status}): ${data.message ?? 'خطأ من GitHub'}`,
        };
      }
      committed.push({
        path: safePath,
        sha: data.content?.sha ?? '',
        commitUrl: data.commit?.html_url,
      });
    } catch (err) {
      return {
        ok: false,
        committed,
        error: `تعذر رفع ${safePath}: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`,
      };
    }
  }

  if (committed.length > 0) {
    invalidateGitHubCache(params.repoFullName, params.branch);
  }

  return { ok: true, committed };
}

export async function commitBinaryFileToGitHub(params: {
  repoFullName: string;
  branch: string;
  path: string;
  base64Content: string;
  message: string;
}): Promise<{
  ok: boolean;
  path?: string;
  sha?: string;
  commitUrl?: string;
  error?: string;
}> {
  if (!getSecretValue('GITHUB_PAT')) {
    return {
      ok: false,
      error: 'يتطلب رفع أو تبديل ملفات الصور وجود GITHUB_PAT في الخزنة (أو Settings → Secrets).',
    };
  }
  const parsed = parseRepoFullName(params.repoFullName);
  const safePath = normalizeRepoFilePath(params.path);
  if (!parsed || !safePath) {
    return { ok: false, error: `مسار المستودع أو الصورة غير صالح: ${params.path}` };
  }

  const cleanBase64 = params.base64Content.replace(/\s+/g, '');
  if (!cleanBase64) {
    return { ok: false, error: 'بيانات الصورة فارغة.' };
  }

  const encodedPath = safePath.split('/').map(encodeURIComponent).join('/');
  try {
    // Always fetch latest SHA for existing image/binary file via contents endpoint metadata
    let sha: string | undefined;
    const metaRes = await githubFetch(
      `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(params.branch)}`,
      { headers: buildHeaders() }
    );
    if (metaRes.ok) {
      const meta = (await metaRes.json()) as { sha?: string };
      if (typeof meta.sha === 'string' && meta.sha) sha = meta.sha;
    }

    const body: Record<string, unknown> = {
      message: params.message.trim() || `تبديل الصورة ${safePath} عبر نواة ستوديو`,
      content: cleanBase64,
      branch: params.branch,
    };
    if (sha) body.sha = sha;

    const res = await githubFetch(
      `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/contents/${encodedPath}`,
      {
        method: 'PUT',
        headers: buildHeaders(true),
        body: JSON.stringify(body),
      }
    );
    const data = (await res.json()) as {
      message?: string;
      content?: { sha?: string };
      commit?: { html_url?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        error: `فشل رفع الصورة ${safePath} (${res.status}): ${data.message ?? 'خطأ من GitHub'}`,
      };
    }

    invalidateGitHubCache(params.repoFullName, params.branch);
    return {
      ok: true,
      path: safePath,
      sha: data.content?.sha,
      commitUrl: data.commit?.html_url,
    };
  } catch (err) {
    return {
      ok: false,
      error: `تعذر رفع الصورة ${safePath}: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`,
    };
  }
}
