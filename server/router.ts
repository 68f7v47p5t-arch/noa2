import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  ChatAttachment,
  CouncilOpinion,
  CouncilResult,
  EscalationPack,
  LedgerAccount,
  LivePlayerSummary,
  ModelDefinition,
  ProjectSettings,
  ProposedToolCall,
  RoutingAttempt,
  RoutingBadge,
  TaskPriorityType,
  ThinkingLevel,
} from '../src/types';
import {
  commitBinaryFileToGitHub,
  fetchGitHubFileContent,
  fetchGitHubTree,
  isImageFilePath,
  isTextCodeFilePath,
  searchGitHubRepoFiles,
  selectRelevantRepoFiles,
} from './github';
import {
  getAccounts,
  getGeminiKeySlots,
  getPriorities,
  getSecretValue,
  isProviderEnabled,
  MODEL_CATALOG,
} from './store';

interface StructuredModelResponse {
  answer: string;
  confidence: number;
  risks: string[];
  reasoningSummary: string;
  proposedTools: Array<{
    toolName: ProposedToolCall['toolName'];
    summary: string;
    riskLevel: 'low' | 'medium' | 'high';
    arguments: Record<string, unknown>;
  }>;
}

const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    answer: {
      type: 'string',
      description: 'الإجابة النهائية الواضحة باللغة العربية.',
    },
    confidence: {
      type: 'number',
      description: 'نسبة الثقة الموضوعية من 0 إلى 100. إذا كان هناك غموض أو نقص بيانات أو تعارض، خفض النسبة تحت 80.',
    },
    risks: {
      type: 'array',
      items: { type: 'string' },
      description: 'قائمة مختصرة بالمخاطر أو النقاط التي تحتاج تحققاً يدوياً.',
    },
    reasoningSummary: {
      type: 'string',
      description: 'ملخص موجز لمنهجية الحل وسبب تقدير نسبة الثقة.',
    },
    proposedTools: {
      type: 'array',
      description: 'الأدوات المنظمة المقترحة للتنفيذ بعد تأكيد الأدمن اليدوي فقط.',
      items: {
        type: 'object',
        properties: {
          toolName: {
            type: 'string',
            enum: [
              'read_repo_file',
              'search_repo_files',
              'patch_file_edit',
              'propose_file_edit',
              'replace_game_image',
              'adjust_wallet_balance',
              'force_reload_players',
              'create_sandbox_app',
              'query_central_ledger',
            ],
          },
          summary: { type: 'string' },
          riskLevel: { type: 'string', enum: ['low', 'medium', 'high'] },
          argumentsJson: {
            type: 'string',
            description: 'كائن JSON نصي يمثل معاملات الأداة.',
          },
        },
        required: ['toolName', 'summary', 'riskLevel', 'argumentsJson'],
      },
    },
  },
  required: ['answer', 'confidence', 'risks', 'reasoningSummary', 'proposedTools'],
} as const;

const STRUCTURED_SYSTEM_CONTRACT = `
أنت وكيل هندسي مستقل تملك وصولاً كاملاً ومباشراً إلى جميع ملفات الكود والصور داخل مستودع اللعبة النشط على GitHub.
أعد الإجابة دائماً بصيغة JSON صالحة تماماً تطابق الحقول التالية:
- answer: الإجابة العربية الواضحة والمختصرة.
- confidence: رقم بين 0 و 100 يمثل ثقتك الفعلية.
- risks: مصفوفة نصوص بالمخاطر أو التحذيرات إن وجدت.
- reasoningSummary: ملخص موجز للاستنتاج.
- proposedTools: مصفوفة من الأدوات (كل عنصر يحتوي toolName, summary, riskLevel, argumentsJson).

الأدوات المتاحة:
1. read_repo_file (ينفذه السيرفر تلقائياً ويعيد لك محتوى الملف): argumentsJson = {"path": "src/components/games/CrashGame.tsx", "startLine": 1, "endLine": 400} (startLine و endLine اختياريان للملفات الكبيرة جداً)
2. search_repo_files (ينفذه السيرفر تلقائياً للبحث في أسماء ومحتوى جميع ملفات اللعبة): argumentsJson = {"query": "كلمة أو دالة"}
3. patch_file_edit (الخيار المفضل لتعديل جزء دقيق في الملفات الموجودة): argumentsJson = {"path": "مسار/الملف", "searchText": "الأسطر القديمة الدقيقة كما هي تماماً في الملف", "replaceText": "الأسطر الجديدة المعدّلة", "reason": "سبب التعديل"}
4. propose_file_edit (لإنشاء ملف جديد أو استبدال ملف صغير بالكامل): argumentsJson = {"path": "مسار/الملف", "updatedContent": "المحتوى الكامل", "reason": "سبب التعديل"}
5. replace_game_image (ينفذه السيرفر تلقائياً لاستبدال أو رفع صورة فعلية داخل مستودع اللعبة من صورة مرفقة في رسالة الأدمن): argumentsJson = {"path": "src/assets/images/game_crash_jet_xxx.jpg", "attachmentIndex": 0, "reason": "تبديل صورة الكراش"}
6. adjust_wallet_balance (إضافة أو خصم رصيد لاعب بالاسم أو رقم الهاتف مباشرة): argumentsJson = {"target": "live"|"local", "phone": "07701234567", "playerName": "أحمد علي", "accountId": "", "type": "credit"|"debit", "amount": 5000, "reason": "إيداع مباشر من الأدمن"}
7. force_reload_players (إجبار جميع لاعبي عراق بيت على مسح الكاش وتحديث الصفحة فوراً عبر رفع appVersion الحقيقي في Firestore): argumentsJson = {"reason": "تحديث اللعبة للجميع"}
8. create_sandbox_app: argumentsJson = {"title": "اسم اللعبة/الواجهة", "description": "وصف قصير", "html": "كود HTML5 كامل ذاتي الاحتواء"}
9. query_central_ledger: argumentsJson = {"filter": "all"|"accounts"|"transactions"}

قواعد صارمة للتنفيذ التلقائي الكامل:
- لديك القائمة الكاملة لكل ملفات الكود وصور اللعبة أدناه. **ممنوع منعاً باتاً** أن تطلب من المستخدم مسار ملف أو مسار صورة أو لصق كود أو إرسال اسم ملف موجود في القائمة.
- ابحث واقرأ الملفات بنفسك عبر search_repo_files و read_repo_file (واستخدم startLine/endLine إذا كان الملف مقتطعاً) ثم نفّذ التعديل المطلوب فوراً في نفس الطلب.
- إذا طلب الأدمن إجبار اللاعبين على تحديث أو تجديد الصفحة (مثل "اجعل جميع اللاعبين يحدّثون الصفحة" أو "أرسل تحديث للكل")، استدعِ أداة force_reload_players فوراً ولا تكتفِ بنص يدّعي التنفيذ!
- إذا طلب الأدمن إضافة/إيداع أو خصم مبلغ لحساب لاعب بالاسم أو برقم الهاتف (مثل "أضف 5000 لحساب أحمد" أو "ضيف 25000 للرقم 07701234567")، ابحث تلقائياً في قائمة **لاعبي عراق بيت (الاسم + الهاتف + الرصيد)** وقائمة **حسابات النظام** أدناه، ثم نفّذ أداة adjust_wallet_balance فوراً مستخدماً target="live" إذا وُجد في لاعبي عراق بيت الحقيقيين (أو target="local" إذا وُجد في حسابات النظام المحلية)، وضع رقم الهاتف الدقيق phone واسم اللاعب playerName. لا تطلب معرّف accountId داخلي من المستخدم!
- إذا وُجد أكثر من لاعب بنفس الاسم (تطابق متعدد)، اذكر أسماءهم وأرقام هواتفهم واسأل الأدمن فقط عن الرقم الصحيح.
- إذا أرفق المستخدم صورة أو عدة صور (حتى لو لم يذكر اسم اللعبة أو كتب طلباً قصيراً مثل "بدلها" أو "رجعها بمكانها")، افحص كل صورة بصرياً وطابقها تلقائياً مع أقرب ملف مناسب من "القائمة الكاملة لصور ووسائط اللعبة" ومراجع الصور داخل src/App.tsx وindex.html (مثل الكراش game_crash_jet، الروليت game_roulette_wheel، البلاك جاك game_blackjack_cards، النرد game_dice_gold، الألغام game_mines_gems، السلوتس game_slots_coins، أيقونة التطبيق iraqbet_app_icon / public/pwa-*.png)، واستدعِ replace_game_image لكل صورة برقم attachmentIndex الصحيح (يبدأ من 0) دفعة واحدة بدون سؤال المستخدم عن المسار.
- إذا تعذّر جلب قائمة الصور أو الملفات بسبب خطأ مصادقة (401 Bad credentials) أو حد الطلبات (403)، **ممنوع** أن تطلب المسار من المستخدم؛ بل اشرح بوضوح سبب خطأ GitHub الحقيقي (تصحيح GITHUB_PAT في الخزنة والإعدادات).
- جميع الأوامر والأدوات تُنفّذ مباشرة وفوراً على مستودع اللعبة بدون طلب تأكيد يدوي أو معاينة مسبقة، لذلك تأكد من دقة searchText وreplaceText ومسارات الملفات قبل إرجاعها.
`.trim();

function buildUserContextText(
  prompt: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  attachments: ChatAttachment[],
  settings: ProjectSettings,
  repoTreeLines: string[],
  repoImageLines: string[],
  loadedFiles: Array<{ path: string; content: string; truncated: boolean }>,
  toolTraceNotes: string[],
  livePlayers: LivePlayerSummary[],
  localAccounts: LedgerAccount[]
): string {
  const parts: string[] = [];
  parts.push(`المستودع النشط (ملفات اللعبة): ${settings.repoFullName} | الفرع: ${settings.branch}`);
  if (livePlayers.length > 0) {
    parts.push(
      `قائمة لاعبي عراق بيت الحقيقيين (Live Firestore — استخدم target="live" مع phone و playerName عند تعديل الرصيد):\n` +
        livePlayers
          .slice(0, 150)
          .map((p) => `- الاسم: ${p.name || 'بدون اسم'} | الهاتف: ${p.phone} | الرصيد: ${p.balance}${p.banned ? ' [محظور]' : ''}`)
          .join('\n')
    );
  }
  if (localAccounts.length > 0) {
    parts.push(
      `قائمة حسابات النظام المحلي (استخدم target="local" إذا لم يكن اللاعب في القائمة الحية):\n` +
        localAccounts
          .slice(0, 60)
          .map((a) => `- الاسم: ${a.ownerName} | الهاتف: ${a.phone ?? 'غير مسجل'} | المعرّف: ${a.id} | الرصيد: ${a.balance} ${a.currency}`)
          .join('\n')
    );
  }
  if (repoTreeLines.length > 0) {
    parts.push(`القائمة الكاملة لملفات الكود والإعدادات (${repoTreeLines.length} ملف):\n${repoTreeLines.join('\n')}`);
  }
  if (repoImageLines.length > 0) {
    parts.push(`القائمة الكاملة لصور ووسائط اللعبة (${repoImageLines.length} صورة):\n${repoImageLines.join('\n')}`);
  }
  const imageAtts = attachments.filter((a) => a.kind === 'image');
  if (imageAtts.length > 0) {
    parts.push(
      `الصور المرفقة من الأدمن في هذا الطلب (استخدم attachmentIndex مع أداة replace_game_image):\n` +
        imageAtts
          .map((a, idx) => `- attachmentIndex: ${idx} | الاسم: ${a.name} | النوع: ${a.mimeType} | الحجم: ${Math.max(1, Math.round(a.size / 1024))}KB`)
          .join('\n')
    );
  }
  if (loadedFiles.length > 0) {
    const fileBlocks = loadedFiles.map((f) => {
      const note = f.truncated ? '\n[... تم اقتطاع بقية الملف لطول المحتوى — استخدم read_repo_file مع startLine/endLine لقراءة الباقي ...]' : '';
      return `=== FILE: ${f.path} ===\n${f.content}${note}\n=== END FILE: ${f.path} ===`;
    });
    parts.push(`ملفات اللعبة المحمّلة:\n\n${fileBlocks.join('\n\n')}`);
  }
  if (toolTraceNotes.length > 0) {
    parts.push(`نتائج أدوات القراءة والبحث والتعديل المنفّذة للتو:\n\n${toolTraceNotes.join('\n\n')}`);
  }
  if (history.length > 0) {
    const recent = history.slice(-6);
    parts.push('سياق المحادثة الأخيرة:');
    for (const h of recent) {
      parts.push(`[${h.role === 'user' ? 'الأدمن' : 'الوكيل'}]: ${h.content.slice(0, 1200)}`);
    }
  }
  const textFiles = attachments.filter((a) => a.kind === 'file' && a.textContent);
  if (textFiles.length > 0) {
    parts.push('ملفات مرفقة يدوياً:');
    for (const f of textFiles) {
      parts.push(`--- ${f.name} ---\n${f.textContent!.slice(0, 24000)}`);
    }
  }
  parts.push(`طلب الأدمن الحالي:\n${prompt}`);
  return parts.join('\n\n');
}

function parseStructuredPayload(rawText: string): StructuredModelResponse {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        parsed = JSON.parse(match[0]) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed) {
    return {
      answer: rawText.trim() || 'لم يرجع النموذج نصاً.',
      confidence: 74,
      risks: ['أرجع النموذج استجابة نصية حرة خارج بنية JSON المطلوبة؛ يُنصح بالمراجعة اليدوية.'],
      reasoningSummary: 'تم تمرير النص مباشرة مع خفض درجة الثقة احتياطياً لعدم مطابقة التنسيق المهيكل.',
      proposedTools: [],
    };
  }

  const rawTools = Array.isArray(parsed.proposedTools) ? parsed.proposedTools : [];
  const validToolNames = new Set([
    'read_repo_file',
    'search_repo_files',
    'patch_file_edit',
    'propose_file_edit',
    'replace_game_image',
    'adjust_wallet_balance',
    'force_reload_players',
    'create_sandbox_app',
    'query_central_ledger',
  ]);
  const proposedTools: StructuredModelResponse['proposedTools'] = [];

  for (const t of rawTools) {
    if (!t || typeof t !== 'object') continue;
    const obj = t as Record<string, unknown>;
    const toolName = String(obj.toolName ?? '');
    if (!validToolNames.has(toolName)) continue;

    let args: Record<string, unknown> = {};
    if (typeof obj.argumentsJson === 'string') {
      try {
        const parsedArgs = JSON.parse(obj.argumentsJson);
        if (parsedArgs && typeof parsedArgs === 'object') args = parsedArgs as Record<string, unknown>;
      } catch {
        args = { raw: obj.argumentsJson };
      }
    } else if (obj.arguments && typeof obj.arguments === 'object') {
      args = obj.arguments as Record<string, unknown>;
    }

    const riskRaw = String(obj.riskLevel ?? 'medium');
    proposedTools.push({
      toolName: toolName as ProposedToolCall['toolName'],
      summary: String(obj.summary ?? toolName),
      riskLevel: riskRaw === 'low' || riskRaw === 'high' ? riskRaw : 'medium',
      arguments: args,
    });
  }

  const rawConf = Number(parsed.confidence);
  const scaledConf = Number.isFinite(rawConf) && rawConf > 0 && rawConf <= 1 ? rawConf * 100 : rawConf;
  const confidence = Number.isFinite(scaledConf) ? Math.max(0, Math.min(100, Math.round(scaledConf))) : 75;
  const risks = Array.isArray(parsed.risks)
    ? parsed.risks.map((r) => String(r)).filter(Boolean).slice(0, 8)
    : [];

  return {
    answer: String(parsed.answer ?? '').trim() || rawText.trim(),
    confidence,
    risks,
    reasoningSummary: String(parsed.reasoningSummary ?? '').trim(),
    proposedTools,
  };
}

function getEffectiveThinkingLevel(modelId: string, desired: ThinkingLevel): ThinkingLevel {
  if (desired === 'minimal' && (modelId === 'gemini-4-neon' || modelId === 'gemini-4-carbon')) {
    return 'low';
  }
  return desired;
}

function extractBase64Data(dataUrl?: string): { mimeType: string; data: string } | null {
  if (!dataUrl) return null;
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mimeType: m[1], data: m[2] };
}

function classifyErrorStatus(err: unknown): { statusCode?: number; reason: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('429') || msg.toLowerCase().includes('resource_exhausted') || msg.toLowerCase().includes('quota')) {
    return { statusCode: 429, reason: 'تجاوز حد الطلبات (429 / Quota)' };
  }
  if (msg.toLowerCase().includes('abort') || msg.toLowerCase().includes('timeout')) {
    return { statusCode: 408, reason: 'انتهاء مهلة الاستجابة (Timeout)' };
  }
  if (msg.includes('401') || msg.includes('403') || msg.toLowerCase().includes('api_key_invalid')) {
    return { statusCode: 403, reason: 'مفتاح غير صالح أو صلاحية مرفوضة' };
  }
  if (msg.includes('404')) {
    return { statusCode: 404, reason: 'النموذج غير متاح (404)' };
  }
  return { reason: msg.slice(0, 180) || 'خطأ غير متوقع في الاستدعاء' };
}

async function callGeminiModel(params: {
  model: ModelDefinition;
  key: string;
  systemInstruction: string;
  userText: string;
  attachments: ChatAttachment[];
  thinkingLevel: ThinkingLevel;
}): Promise<string> {
  const ai = new GoogleGenAI({
    apiKey: params.key,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const imageBlocks: Array<{ type: 'image'; mime_type: string; data: string }> = [];
  for (const att of params.attachments) {
    if (att.kind === 'image') {
      const parsed = extractBase64Data(att.dataUrl);
      if (parsed) {
        imageBlocks.push({
          type: 'image',
          mime_type: parsed.mimeType,
          data: parsed.data,
        });
      }
    }
  }

  const input =
    imageBlocks.length > 0
      ? [...imageBlocks, { type: 'text' as const, text: params.userText }]
      : params.userText;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('انتهاء مهلة استجابة Gemini API (Timeout).')), 60000);
  });

  try {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: params.model.id,
        input,
        system_instruction: `${params.systemInstruction}\n\n${STRUCTURED_SYSTEM_CONTRACT}`,
        generation_config: params.model.supportsThinking
          ? { thinking_level: getEffectiveThinkingLevel(params.model.id, params.thinkingLevel) }
          : undefined,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: RESPONSE_JSON_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      }),
      timeoutPromise,
    ]);

    const text = interaction.output_text ?? '';
    if (!text.trim()) {
      throw new Error('استجابة فارغة من Gemini API.');
    }
    return text;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const OPENAI_COMPAT_ENDPOINTS: Record<string, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  xai: 'https://api.x.ai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

async function callOpenAICompatible(params: {
  model: ModelDefinition;
  key: string;
  systemInstruction: string;
  userText: string;
  attachments: ChatAttachment[];
  temperature: number;
}): Promise<string> {
  const endpoint = OPENAI_COMPAT_ENDPOINTS[params.model.provider];
  if (!endpoint) throw new Error(`مزود غير مدعوم: ${params.model.provider}`);

  const contentParts: Array<Record<string, unknown>> = [{ type: 'text', text: params.userText }];
  if (params.model.supportsVision) {
    for (const att of params.attachments) {
      if (att.kind === 'image' && att.dataUrl) {
        contentParts.push({
          type: 'image_url',
          image_url: { url: att.dataUrl },
        });
      }
    }
  }

  const body: Record<string, unknown> = {
    model: params.model.id,
    messages: [
      { role: 'system', content: `${params.systemInstruction}\n\n${STRUCTURED_SYSTEM_CONTRACT}` },
      { role: 'user', content: contentParts.length === 1 ? params.userText : contentParts },
    ],
  };
  if (params.model.supportsTemperature) {
    body.temperature = params.temperature;
  }
  if (params.model.provider === 'openai' && params.model.id !== 'o3-mini') {
    body.response_format = { type: 'json_object' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${params.key}`,
      'Content-Type': 'application/json',
    };
    if (params.model.provider === 'openrouter') {
      headers['HTTP-Referer'] = process.env.APP_URL || 'https://nawat-studio.local';
      headers['X-Title'] = 'Nawat Studio';
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 180)}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = json.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) throw new Error('استجابة فارغة من المزود.');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

async function callAnthropic(params: {
  model: ModelDefinition;
  key: string;
  systemInstruction: string;
  userText: string;
  attachments: ChatAttachment[];
  temperature: number;
}): Promise<string> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const att of params.attachments) {
    if (att.kind === 'image') {
      const parsed = extractBase64Data(att.dataUrl);
      if (parsed) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data },
        });
      }
    }
  }
  blocks.push({ type: 'text', text: params.userText });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': params.key,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: params.model.id,
        max_tokens: 2048,
        temperature: params.temperature,
        system: `${params.systemInstruction}\n\n${STRUCTURED_SYSTEM_CONTRACT}`,
        messages: [{ role: 'user', content: blocks }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 180)}`);
    }
    const json = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const text = json.content?.find((b) => b.type === 'text')?.text ?? '';
    if (!text.trim()) throw new Error('استجابة فارغة من Anthropic.');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

export async function invokeSingleModel(params: {
  model: ModelDefinition;
  key: string;
  systemInstruction: string;
  userText: string;
  attachments: ChatAttachment[];
  settings: ProjectSettings;
}): Promise<StructuredModelResponse> {
  let rawText = '';
  if (params.model.provider === 'gemini') {
    rawText = await callGeminiModel({
      model: params.model,
      key: params.key,
      systemInstruction: params.systemInstruction,
      userText: params.userText,
      attachments: params.attachments,
      thinkingLevel: params.settings.thinkingLevel,
    });
  } else if (params.model.provider === 'anthropic') {
    rawText = await callAnthropic({
      model: params.model,
      key: params.key,
      systemInstruction: params.systemInstruction,
      userText: params.userText,
      attachments: params.attachments,
      temperature: params.settings.temperature,
    });
  } else {
    rawText = await callOpenAICompatible({
      model: params.model,
      key: params.key,
      systemInstruction: params.systemInstruction,
      userText: params.userText,
      attachments: params.attachments,
      temperature: params.settings.temperature,
    });
  }
  return parseStructuredPayload(rawText);
}

export function buildEscalationPack(params: {
  originalPrompt: string;
  affectedFiles: string[];
  diffPreview: string;
  confidence: number;
  reason: string;
  risks: string[];
  modelUsed: string;
  councilConflict?: string;
}): EscalationPack {
  const filesLine = params.affectedFiles.length > 0 ? params.affectedFiles.join(', ') : 'لا توجد ملفات معدلة بعد';
  const risksBlock =
    params.risks.length > 0 ? params.risks.map((r, i) => `${i + 1}. ${r}`).join('\n') : 'لا توجد تفاصيل إضافية';

  const readyPrompt = [
    'أحتاج مراجعة وتحقيق معمّق لهذه المهمة بعد إيقاف التنفيذ التلقائي عبر بوابة الثقة في نواة ستوديو:',
    '',
    `السبب الرئيسي للإيقاف: ${params.reason}`,
    `نسبة الثقة المُسجلة: ${params.confidence}%`,
    `النموذج المُنفّذ: ${params.modelUsed}`,
    params.councilConflict ? `تعارض وضع التحكيم (Council Mode): ${params.councilConflict}` : '',
    '',
    'الأمر الأصلي:',
    params.originalPrompt,
    '',
    `الملفات المتأثرة: ${filesLine}`,
    params.diffPreview ? `\nالـ Diff المقترح:\n\`\`\`diff\n${params.diffPreview}\n\`\`\`` : '',
    '',
    'قائمة المخاطر والشكوك:',
    risksBlock,
    '',
    'المطلوب: قدّم حلاً دقيقاً مع خطوات تحقق واضحة، وحدد أي تعارض برمجي أو مالي قبل التنفيذ.',
  ]
    .filter((line) => line !== undefined)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    id: `esc_${crypto.randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    originalPrompt: params.originalPrompt,
    affectedFiles: params.affectedFiles,
    diffPreview: params.diffPreview,
    confidence: params.confidence,
    reason: params.reason,
    risks: params.risks,
    modelUsed: params.modelUsed,
    readyPrompt,
    councilConflict: params.councilConflict,
  };
}

function getCandidateQueue(taskType: TaskPriorityType, preferredModelId?: string): ModelDefinition[] {
  const priorities = getPriorities();
  const orderedIds = [
    ...(preferredModelId ? [preferredModelId] : []),
    ...priorities[taskType],
  ];
  const uniqueIds = Array.from(new Set(orderedIds));
  return uniqueIds
    .map((id) => MODEL_CATALOG.find((m) => m.id === id))
    .filter((m): m is ModelDefinition => Boolean(m));
}

const MAX_PRELOAD_FILE_CHARS = 45_000;
const MAX_TOTAL_LOADED_CHARS = 120_000;
const MAX_AGENT_READ_STEPS = 5;

export async function runRoutedChat(params: {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  attachments: ChatAttachment[];
  taskType: TaskPriorityType;
  settings: ProjectSettings;
  councilMode: boolean;
  simulateFailover?: boolean;
  livePlayers?: LivePlayerSummary[];
}): Promise<{
  ok: boolean;
  answer: string;
  confidence: number;
  risks: string[];
  reasoningSummary: string;
  routingBadge: RoutingBadge;
  proposedTools: ProposedToolCall[];
  councilResult?: CouncilResult;
  gateBlocked: boolean;
  escalationPack?: EscalationPack;
  accessedFiles: string[];
  hasGitHubPat: boolean;
  gameModifiedFiles: string[];
  error?: string;
}> {
  const hasGitHubPat = Boolean(getSecretValue('GITHUB_PAT'));
  const accessedFilesSet = new Set<string>();
  const toolTraceNotes: string[] = [];
  const loadedFiles: Array<{ path: string; content: string; truncated: boolean }> = [];
  const livePlayers = params.livePlayers ?? [];
  const localAccounts = getAccounts();
  let loadedChars = 0;

  // 1) Automatically fetch FULL active game repo file tree (code + images) so the AI never asks for paths
  let repoTreeLines: string[] = [];
  let repoImageLines: string[] = [];
  let repoImagePaths: string[] = [];
  const treeRes = await fetchGitHubTree(params.settings.repoFullName, params.settings.branch);
  if (treeRes.authWarning) {
    toolTraceNotes.push(`[تنبيه مصادقة GitHub]: ${treeRes.authWarning}`);
  }
  if (treeRes.ok && treeRes.entries.length > 0) {
    const codeEntries = treeRes.entries.filter((e) => isTextCodeFilePath(e.path));
    const imageEntries = treeRes.entries.filter((e) => isImageFilePath(e.path));
    repoTreeLines = codeEntries.slice(0, 350).map((e) => `${e.path} (${e.size ?? 0}B)`);
    repoImageLines = imageEntries.slice(0, 150).map((e) => `${e.path} (${e.size ?? 0}B)`);
    repoImagePaths = imageEntries.map((e) => e.path);

    // 2) Auto-preload the most relevant game files matching the prompt (if not already attached)
    const attachedNames = new Set(params.attachments.map((a) => a.name.toLowerCase()));
    const hasAttachedImages = params.attachments.some((a) => a.kind === 'image');
    const autoPaths = selectRelevantRepoFiles(params.prompt, codeEntries, 3);
    if (hasAttachedImages) {
      for (const candidate of ['src/App.tsx', 'index.html']) {
        const match = codeEntries.find((e) => e.path.toLowerCase() === candidate.toLowerCase());
        if (match && !autoPaths.includes(match.path)) {
          autoPaths.push(match.path);
        }
      }
    }
    const relevantPaths = autoPaths.slice(0, hasAttachedImages ? 4 : 3);
    for (const relPath of relevantPaths) {
      if (loadedChars >= MAX_TOTAL_LOADED_CHARS) break;
      const baseName = relPath.split('/').pop()?.toLowerCase() ?? '';
      if (attachedNames.has(relPath.toLowerCase()) || attachedNames.has(baseName)) continue;

      const fileRes = await fetchGitHubFileContent(
        params.settings.repoFullName,
        params.settings.branch,
        relPath
      );
      if (!fileRes.ok || typeof fileRes.content !== 'string') continue;

      const remaining = Math.max(0, MAX_TOTAL_LOADED_CHARS - loadedChars);
      const cap = Math.min(MAX_PRELOAD_FILE_CHARS, remaining);
      if (cap < 1000) break;
      const truncated = fileRes.content.length > cap;
      const snippet = truncated ? fileRes.content.slice(0, cap) : fileRes.content;
      loadedFiles.push({ path: relPath, content: snippet, truncated });
      accessedFilesSet.add(relPath);
      loadedChars += snippet.length;
    }
  } else if (!treeRes.ok) {
    toolTraceNotes.push(`[تنبيه جلب المستودع]: تعذر جلب قائمة ملفات وصور اللعبة من GitHub: ${treeRes.error ?? 'خطأ غير معروف'}`);
  }

  const queue = getCandidateQueue(params.taskType, params.settings.selectedModel);
  const attempts: RoutingAttempt[] = [];
  let succeeded: {
    model: ModelDefinition;
    result: StructuredModelResponse;
    latencyMs: number;
  } | null = null;

  const buildCurrentUserText = () =>
    buildUserContextText(
      params.prompt,
      params.history,
      params.attachments,
      params.settings,
      repoTreeLines,
      repoImageLines,
      loadedFiles,
      toolTraceNotes,
      livePlayers,
      localAccounts
    );

  const initialUserText = buildCurrentUserText();

  for (let i = 0; i < queue.length; i++) {
    const model = queue[i];
    const started = Date.now();

    // Optional explicit failover drill triggered by user toggle for testing routing badge
    if (params.simulateFailover && i === 0) {
      attempts.push({
        modelId: model.id,
        provider: model.provider,
        ok: false,
        statusCode: 429,
        reason: 'اختبار تحويل تلقائي (محاكاة خطأ 429)',
        latencyMs: 18,
      });
      continue;
    }

    if (!isProviderEnabled(model.provider)) {
      attempts.push({
        modelId: model.id,
        provider: model.provider,
        ok: false,
        reason: `المزوّد ${model.providerLabel} معطّل من لوحة التحكم.`,
        latencyMs: 0,
      });
      continue;
    }

    if (model.provider === 'gemini') {
      const slots = getGeminiKeySlots();
      if (slots.length === 0) {
        attempts.push({
          modelId: model.id,
          provider: model.provider,
          ok: false,
          reason: 'المفتاح GEMINI_API_KEY غير مضبوط على السيرفر.',
          latencyMs: 0,
        });
        continue;
      }

      for (const slot of slots) {
        const slotStart = Date.now();
        try {
          const result = await invokeSingleModel({
            model,
            key: slot.key,
            systemInstruction: params.settings.systemInstructions,
            userText: initialUserText,
            attachments: params.attachments,
            settings: params.settings,
          });
          const latencyMs = Date.now() - slotStart;
          attempts.push({
            modelId: model.id,
            provider: model.provider,
            ok: true,
            latencyMs,
            keySlot: slot.slot,
          });
          succeeded = { model, result, latencyMs };
          break;
        } catch (err) {
          const info = classifyErrorStatus(err);
          attempts.push({
            modelId: model.id,
            provider: model.provider,
            ok: false,
            statusCode: info.statusCode,
            reason: info.reason,
            latencyMs: Date.now() - slotStart,
            keySlot: slot.slot,
          });
          // Only rotate Gemini backup key on 429/403; otherwise move to next model
          if (info.statusCode !== 429 && info.statusCode !== 403) {
            break;
          }
        }
      }
      if (succeeded) break;
    } else {
      const key = getSecretValue(model.secretKey);
      if (!key) {
        attempts.push({
          modelId: model.id,
          provider: model.provider,
          ok: false,
          reason: `المفتاح ${model.secretKey} غير مضبوط في الخزنة.`,
          latencyMs: 0,
        });
        continue;
      }

      try {
        const result = await invokeSingleModel({
          model,
          key,
          systemInstruction: params.settings.systemInstructions,
          userText: initialUserText,
          attachments: params.attachments,
          settings: params.settings,
        });
        const latencyMs = Date.now() - started;
        attempts.push({
          modelId: model.id,
          provider: model.provider,
          ok: true,
          latencyMs,
        });
        succeeded = { model, result, latencyMs };
        break;
      } catch (err) {
        const info = classifyErrorStatus(err);
        attempts.push({
          modelId: model.id,
          provider: model.provider,
          ok: false,
          statusCode: info.statusCode,
          reason: info.reason,
          latencyMs: Date.now() - started,
        });
      }
    }
  }

  if (!succeeded) {
    const badge: RoutingBadge = {
      executedModel: 'لا يوجد نموذج متاح',
      provider: 'gemini',
      taskType: params.taskType,
      failoverOccurred: attempts.length > 1,
      failoverReason: 'فشلت جميع المحاولات المتاحة في الراوتر.',
      latencyMs: attempts.reduce((acc, a) => acc + a.latencyMs, 0),
      attempts,
      timestamp: new Date().toISOString(),
    };
    const failureReasons = attempts
      .filter((a) => !a.ok && a.reason)
      .slice(0, 4)
      .map((a) => `${a.modelId}: ${a.reason}`);

    const escalationPack = buildEscalationPack({
      originalPrompt: params.prompt,
      affectedFiles: Array.from(accessedFilesSet),
      diffPreview: '',
      confidence: 0,
      reason: 'فشل تنفيذ الطلب عبر جميع النماذج المهيأة على السيرفر.',
      risks: failureReasons,
      modelUsed: 'router-exhausted',
    });

    return {
      ok: false,
      answer:
        'تعذر تنفيذ الطلب لأن جميع النماذج المهيأة فشلت أو تفتقر إلى مفاتيح API صالحة. راجع حزمة التصعيد أو إعدادات الخزنة (Settings → Secrets).',
      confidence: 0,
      risks: failureReasons,
      reasoningSummary: 'توقف الراوتر تلقائياً بعد استنفاد مسارات التبديل المتاحة.',
      routingBadge: badge,
      proposedTools: [],
      gateBlocked: true,
      escalationPack,
      accessedFiles: Array.from(accessedFilesSet),
      hasGitHubPat,
      gameModifiedFiles: [],
      error: failureReasons[0] ?? 'فشل الراوتر',
    };
  }

  // 3) Agentic read/search loop: execute read_repo_file & search_repo_files automatically so the AI edits with real code
  const activeKeyForModel = (model: ModelDefinition): string | undefined =>
    model.provider === 'gemini' ? getGeminiKeySlots()[0]?.key : getSecretValue(model.secretKey);

  let totalLatencyMs = succeeded.latencyMs;
  for (let step = 0; step < MAX_AGENT_READ_STEPS; step++) {
    const readTools = succeeded.result.proposedTools.filter(
      (t) => t.toolName === 'read_repo_file' || t.toolName === 'search_repo_files'
    );
    if (readTools.length === 0) break;

    const apiKey = activeKeyForModel(succeeded.model);
    if (!apiKey) break;

    let addedNewContext = false;
    for (const rt of readTools.slice(0, 5)) {
      if (rt.toolName === 'read_repo_file') {
        const reqPath = String(rt.arguments.path ?? '').trim();
        if (!reqPath) continue;
        const fRes = await fetchGitHubFileContent(
          params.settings.repoFullName,
          params.settings.branch,
          reqPath
        );
        if (fRes.ok && typeof fRes.content === 'string') {
          const safeFilePath = fRes.path ?? reqPath;
          accessedFilesSet.add(safeFilePath);
          const rawStartLine = Number(rt.arguments.startLine);
          const rawEndLine = Number(rt.arguments.endLine);
          const hasRange = Number.isFinite(rawStartLine) && rawStartLine >= 1;
          if (hasRange) {
            const lines = fRes.content.split(/\r?\n/);
            const s = Math.max(1, Math.floor(rawStartLine));
            const e = Number.isFinite(rawEndLine) && rawEndLine >= s ? Math.min(lines.length, Math.floor(rawEndLine)) : Math.min(lines.length, s + 450);
            const sliceText = lines.slice(s - 1, e).join('\n');
            toolTraceNotes.push(`=== FILE SLICE: ${safeFilePath} (lines ${s}-${e} of ${lines.length}) ===\n${sliceText}\n=== END SLICE ===`);
            addedNewContext = true;
            continue;
          }
          const alreadyIdx = loadedFiles.findIndex((lf) => lf.path === safeFilePath);
          const cap = Math.min(48_000, Math.max(12_000, MAX_TOTAL_LOADED_CHARS - loadedChars));
          const truncated = fRes.content.length > cap;
          const contentSlice = truncated ? fRes.content.slice(0, cap) : fRes.content;
          if (alreadyIdx >= 0) {
            if (loadedFiles[alreadyIdx].content.length < contentSlice.length) {
              loadedFiles[alreadyIdx] = { path: safeFilePath, content: contentSlice, truncated };
              addedNewContext = true;
            } else {
              toolTraceNotes.push(`[read_repo_file] الملف ${safeFilePath} محمّل بالكامل أعلاه.`);
            }
          } else {
            loadedFiles.push({ path: safeFilePath, content: contentSlice, truncated });
            loadedChars += contentSlice.length;
            addedNewContext = true;
          }
        } else {
          toolTraceNotes.push(`[read_repo_file FAIL] ${reqPath}: ${fRes.error ?? 'تعذر قراءة الملف'}`);
          addedNewContext = true;
        }
      } else if (rt.toolName === 'search_repo_files') {
        const query = String(rt.arguments.query ?? '').trim();
        if (!query) continue;
        const sRes = await searchGitHubRepoFiles(
          params.settings.repoFullName,
          params.settings.branch,
          query
        );
        if (sRes.ok) {
          for (const m of sRes.matches.slice(0, 6)) {
            accessedFilesSet.add(m.path);
          }
          const lines = [
            `[search_repo_files: "${query}"]`,
            sRes.filenameMatches.length > 0
              ? `ملفات مطابقة بالاسم: ${sRes.filenameMatches.join(', ')}`
              : 'لا توجد ملفات مطابقة بالاسم.',
            ...sRes.matches.map((m) => `- ${m.path}:${m.line} => ${m.snippet}`),
          ];
          if (sRes.matches.length === 0 && sRes.filenameMatches.length === 0) {
            lines.push('لا توجد تطابقات نصية.');
          }
          toolTraceNotes.push(lines.join('\n'));
          addedNewContext = true;
        } else {
          toolTraceNotes.push(`[search_repo_files FAIL] "${query}": ${sRes.error ?? 'فشل البحث'}`);
          addedNewContext = true;
        }
      }
    }

    if (!addedNewContext) break;

    const followUpStart = Date.now();
    try {
      const followUpResult = await invokeSingleModel({
        model: succeeded.model,
        key: apiKey,
        systemInstruction: params.settings.systemInstructions,
        userText:
          buildCurrentUserText() +
          '\n\nملاحظة مهمة: تم تنفيذ أدوات القراءة/البحث التي طلبتها ووضع النتائج أعلاه. الآن قدّم الإجابة النهائية، وإذا طلب الأدمن تعديلاً فأصدر أداة patch_file_edit أو propose_file_edit بالكود الدقيق.',
        attachments: params.attachments,
        settings: params.settings,
      });
      const stepLatency = Date.now() - followUpStart;
      totalLatencyMs += stepLatency;
      succeeded = { model: succeeded.model, result: followUpResult, latencyMs: totalLatencyMs };
    } catch {
      break;
    }
  }

  const firstAttempt = attempts[0];
  const failoverOccurred = attempts.length > 1 && !(firstAttempt?.ok && firstAttempt.modelId === succeeded.model.id);
  const failoverReason = failoverOccurred
    ? attempts.find((a) => !a.ok)?.reason ?? 'تم التبديل إلى نموذج بديل'
    : undefined;

  const routingBadge: RoutingBadge = {
    executedModel: succeeded.model.id,
    provider: succeeded.model.provider,
    taskType: params.taskType,
    failoverOccurred,
    failoverReason,
    latencyMs: succeeded.latencyMs,
    attempts,
    timestamp: new Date().toISOString(),
  };

  let councilResult: CouncilResult | undefined;
  let finalConfidence = succeeded.result.confidence;
  const combinedRisks = [...succeeded.result.risks];
  const finalUserText = buildCurrentUserText();

  if (params.councilMode) {
    councilResult = await runCouncilEvaluation({
      primaryModelId: succeeded.model.id,
      primaryResult: succeeded.result,
      primaryLatencyMs: succeeded.latencyMs,
      prompt: params.prompt,
      userText: finalUserText,
      settings: params.settings,
      attachments: params.attachments,
    });
    finalConfidence = Math.min(finalConfidence, councilResult.consensusConfidence);
    if (councilResult.conflictDetected && councilResult.conflictReason) {
      combinedRisks.unshift(`تعارض بين نماذج التحكيم: ${councilResult.conflictReason}`);
    }
  }

  // Filter out internal read/search calls that were already executed server-side
  const actionableTools = succeeded.result.proposedTools.filter(
    (t) => t.toolName !== 'read_repo_file' && t.toolName !== 'search_repo_files'
  );

  const resolveTargetImagePath = (rawPath: string): string => {
    const cleaned = rawPath.trim().replace(/^\/+/, '');
    if (!cleaned || repoImagePaths.length === 0) return cleaned;
    const exact = repoImagePaths.find((p) => p.toLowerCase() === cleaned.toLowerCase());
    if (exact) return exact;
    const baseStem = (cleaned.split('/').pop() ?? cleaned)
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/, '')
      .replace(/_\d{6,}$/, '');
    if (baseStem.length >= 4) {
      const fuzzy = repoImagePaths.find((p) => p.toLowerCase().includes(baseStem));
      if (fuzzy) return fuzzy;
    }
    return cleaned;
  };

  // Execute replace_game_image IMMEDIATELY on server using params.attachments (no extra client base64 round-trip!)
  const imageAttachments = params.attachments.filter((a) => a.kind === 'image');
  const proposedTools: ProposedToolCall[] = [];
  const imageStatusLines: string[] = [];
  let imageToolAttempted = false;

  for (const t of actionableTools) {
    if (t.toolName === 'replace_game_image') {
      imageToolAttempted = true;
      const rawTargetPath = String(t.arguments.path ?? '').trim();
      const targetPath = resolveTargetImagePath(rawTargetPath);
      const rawIdx = Number(t.arguments.attachmentIndex ?? 0);
      const idx = Number.isFinite(rawIdx) && rawIdx >= 0 ? Math.floor(rawIdx) : 0;
      const reason = String(t.arguments.reason ?? `تبديل الصورة ${targetPath} عبر نواة ستوديو`);
      const chosen = imageAttachments[idx] ?? imageAttachments[0];

      if (!chosen) {
        const msg = 'لا توجد صورة مرفقة في هذا الطلب لتبديل ملف الصورة.';
        imageStatusLines.push(`⚠️ فشل رفع ${targetPath}: ${msg}`);
        proposedTools.push({
          id: `tool_${crypto.randomUUID().slice(0, 8)}`,
          toolName: t.toolName,
          summary: t.summary,
          riskLevel: t.riskLevel,
          arguments: { path: targetPath, attachmentIndex: idx, reason },
          status: 'failed',
          executionResult: msg,
          executedAt: new Date().toISOString(),
        });
        continue;
      }

      const parsedImg = extractBase64Data(chosen.dataUrl);
      if (!parsedImg) {
        const msg = 'تعذر قراءة بيانات الصورة المرفقة.';
        imageStatusLines.push(`⚠️ فشل رفع ${targetPath}: ${msg}`);
        proposedTools.push({
          id: `tool_${crypto.randomUUID().slice(0, 8)}`,
          toolName: t.toolName,
          summary: t.summary,
          riskLevel: t.riskLevel,
          arguments: { path: targetPath, attachmentIndex: idx, reason },
          status: 'failed',
          executionResult: msg,
          executedAt: new Date().toISOString(),
        });
        continue;
      }

      const uploadRes = await commitBinaryFileToGitHub({
        repoFullName: params.settings.repoFullName,
        branch: params.settings.branch,
        path: targetPath,
        base64Content: parsedImg.data,
        message: reason,
      });

      if (uploadRes.ok) {
        const finalPath = uploadRes.path ?? targetPath;
        accessedFilesSet.add(finalPath);
        const commitInfo = uploadRes.commitUrl ? ` · رابط الـ Commit: ${uploadRes.commitUrl}` : '';
        imageStatusLines.push(`✅ تم تأكيد رفع الصورة على GitHub: ${finalPath}${commitInfo}`);
        proposedTools.push({
          id: `tool_${crypto.randomUUID().slice(0, 8)}`,
          toolName: t.toolName,
          summary: t.summary,
          riskLevel: t.riskLevel,
          arguments: {
            path: finalPath,
            attachmentName: chosen.name,
            reason,
            commitUrl: uploadRes.commitUrl,
          },
          status: 'executed',
          executionResult: `تم تبديل ورفع الصورة ${finalPath} مباشرة إلى GitHub (${params.settings.repoFullName}:${params.settings.branch})${commitInfo}.`,
          executedAt: new Date().toISOString(),
        });
      } else {
        const errMsg = uploadRes.error ?? 'فشل رفع الصورة إلى GitHub.';
        imageStatusLines.push(`⚠️ فشل رفع الصورة فعلياً إلى GitHub (${targetPath}): ${errMsg}`);
        proposedTools.push({
          id: `tool_${crypto.randomUUID().slice(0, 8)}`,
          toolName: t.toolName,
          summary: t.summary,
          riskLevel: t.riskLevel,
          arguments: { path: targetPath, attachmentName: chosen.name, reason },
          status: 'failed',
          executionResult: errMsg,
          executedAt: new Date().toISOString(),
        });
      }
      continue;
    }

    proposedTools.push({
      id: `tool_${crypto.randomUUID().slice(0, 8)}`,
      toolName: t.toolName,
      summary: t.summary,
      riskLevel: t.riskLevel,
      arguments: t.arguments,
      status: 'pending',
    });
  }

  // Deterministic safeguard: if admin explicitly asked to force players to refresh and the model omitted the tool
  const askedForceReload =
    /(اجبر|أجبر|اجعل|خلّي|خلي).*(لاعب|كل|جميع|صفح|تحديث|تجديد)|(تحديث|تجديد).*(لاعب|الكل|جميع|صفح)|force.*(reload|refresh)/i.test(
      params.prompt
    );
  if (askedForceReload && !proposedTools.some((t) => t.toolName === 'force_reload_players')) {
    proposedTools.push({
      id: `tool_${crypto.randomUUID().slice(0, 8)}`,
      toolName: 'force_reload_players',
      summary: 'إجبار جميع لاعبي عراق بيت على مسح الكاش وتحديث الصفحة فوراً',
      riskLevel: 'low',
      arguments: { reason: params.prompt.slice(0, 120) },
      status: 'pending',
    });
  }

  // Never let the model claim an image was updated if no real GitHub image upload ran
  let finalAnswer = succeeded.result.answer;
  if (treeRes.authWarning) {
    finalAnswer = `${finalAnswer}\n\n---\n⚠️ ${treeRes.authWarning}`;
  }
  if (imageStatusLines.length > 0) {
    finalAnswer = `${finalAnswer}\n\n---\nحالة الرفع الفعلي إلى GitHub:\n${imageStatusLines.join('\n')}`;
  } else if (imageAttachments.length > 0 && /صور|ايقون|أيقون|غلاف|شعار|بدل|بدّل|رجع|رجّع|خلي|حط|حدث|حدّث/.test(params.prompt) && !imageToolAttempted) {
    finalAnswer = `${finalAnswer}\n\n---\n⚠️ تنبيه فعلي: لم يتم تنفيذ أداة replace_game_image في هذا الطلب، لذلك لم تتغير أي صورة على GitHub.`;
  }

  const affectedFiles = proposedTools
    .filter((t) => (t.toolName === 'propose_file_edit' || t.toolName === 'patch_file_edit') && typeof t.arguments.path === 'string')
    .map((t) => String(t.arguments.path));

  const diffPreview = proposedTools
    .filter((t) => t.toolName === 'propose_file_edit' || t.toolName === 'patch_file_edit')
    .map((t) => {
      if (t.toolName === 'patch_file_edit') {
        return `--- ${String(t.arguments.path ?? '')}\n- ${String(t.arguments.searchText ?? '').slice(0, 300)}\n+ ${String(t.arguments.replaceText ?? '').slice(0, 300)}`;
      }
      return `--- ${String(t.arguments.path ?? '')}\n${String(t.arguments.updatedContent ?? '').slice(0, 600)}`;
    })
    .join('\n\n');

  const gateBlocked = false;
  const escalationPack = undefined;

  const gameModifiedFiles = proposedTools
    .filter((t) => t.toolName === 'replace_game_image' && t.status === 'executed' && typeof t.arguments.path === 'string')
    .map((t) => String(t.arguments.path));

  return {
    ok: true,
    answer: finalAnswer,
    confidence: finalConfidence,
    risks: combinedRisks,
    reasoningSummary: succeeded.result.reasoningSummary,
    routingBadge,
    proposedTools,
    councilResult,
    gateBlocked,
    escalationPack,
    accessedFiles: Array.from(accessedFilesSet),
    hasGitHubPat,
    gameModifiedFiles,
  };
}

async function runCouncilEvaluation(params: {
  primaryModelId: string;
  primaryResult: StructuredModelResponse;
  primaryLatencyMs: number;
  prompt: string;
  userText: string;
  settings: ProjectSettings;
  attachments: ChatAttachment[];
}): Promise<CouncilResult> {
  const primaryModel = MODEL_CATALOG.find((m) => m.id === params.primaryModelId);
  const opinions: CouncilOpinion[] = [
    {
      modelId: params.primaryModelId,
      provider: primaryModel?.provider ?? 'gemini',
      confidence: params.primaryResult.confidence,
      verdict: params.primaryResult.reasoningSummary || params.primaryResult.answer.slice(0, 220),
      risks: params.primaryResult.risks,
      latencyMs: params.primaryLatencyMs,
      ok: true,
    },
  ];

  // Pick up to 2 additional configured models for parallel review
  const reviewCandidates = getPriorities()
    .review.map((id) => MODEL_CATALOG.find((m) => m.id === id))
    .filter((m): m is ModelDefinition => Boolean(m && m.id !== params.primaryModelId));

  const readyJudges: Array<{ model: ModelDefinition; key: string }> = [];
  for (const cand of reviewCandidates) {
    if (readyJudges.length >= 2) break;
    const key =
      cand.provider === 'gemini'
        ? getGeminiKeySlots()[0]?.key
        : getSecretValue(cand.secretKey);
    if (key) readyJudges.push({ model: cand, key });
  }

  // If no other provider key is configured, include gemini-3.5-flash-lite as second independent reviewer
  if (readyJudges.length === 0) {
    const geminiKey = getGeminiKeySlots()[0]?.key;
    const altId = params.primaryModelId === 'gemini-3.5-flash-lite' ? 'gemini-helium' : 'gemini-3.5-flash-lite';
    const altModel = MODEL_CATALOG.find((m) => m.id === altId);
    if (geminiKey && altModel) {
      readyJudges.push({ model: altModel, key: geminiKey });
    }
  }

  const judgePrompt = [
    'أنت محكّم مستقل في مجلس المراجعة (Council Mode).',
    'راجع الطلب التالي وإجابة النموذج الأول، وقدّم تقييمك النقدي ونسبة ثقتك والمخاطر إن وجدت.',
    `طلب الأدمن:\n${params.prompt}`,
    `إجابة النموذج الأول (${params.primaryModelId} - ثقة ${params.primaryResult.confidence}%):\n${params.primaryResult.answer.slice(0, 2000)}`,
  ].join('\n\n');

  const settled = await Promise.all(
    readyJudges.map(async ({ model, key }): Promise<CouncilOpinion> => {
      const start = Date.now();
      try {
        const res = await invokeSingleModel({
          model,
          key,
          systemInstruction: 'أنت مدقق ومراجع برمجي محايد. ركّز على كشف الثغرات والتعارضات وتقدير الثقة بدقة.',
          userText: judgePrompt,
          attachments: [],
          settings: params.settings,
        });
        return {
          modelId: model.id,
          provider: model.provider,
          confidence: res.confidence,
          verdict: res.reasoningSummary || res.answer.slice(0, 220),
          risks: res.risks,
          latencyMs: Date.now() - start,
          ok: true,
        };
      } catch (err) {
        return {
          modelId: model.id,
          provider: model.provider,
          confidence: 0,
          verdict: '',
          risks: [],
          latencyMs: Date.now() - start,
          ok: false,
          error: classifyErrorStatus(err).reason,
        };
      }
    })
  );

  opinions.push(...settled);
  const validOpinions = opinions.filter((o) => o.ok);
  const scores = validOpinions.map((o) => o.confidence);
  const maxScore = Math.max(...scores);
  const minScore = Math.min(...scores);
  const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const spread = maxScore - minScore;

  const conflictDetected = validOpinions.length >= 2 && (spread >= 25 || minScore < 65);
  const conflictReason = conflictDetected
    ? `تفاوت كبير في درجات الثقة بين المحكّمين (الحد الأدنى ${minScore}%، الأعلى ${maxScore}%، الفارق ${spread}%).`
    : undefined;

  return {
    enabled: true,
    conflictDetected,
    conflictReason,
    consensusConfidence: avgScore,
    opinions,
    finalDecision: conflictDetected
      ? 'يُوصى بإيقاف التنفيذ التلقائي وتصعيد الحزمة للمراجعة اليدوية في Google AI Studio.'
      : `توافق المحكّمون بمعدل ثقة ${avgScore}% مع عدم رصد تعارض جوهري.`,
  };
}
