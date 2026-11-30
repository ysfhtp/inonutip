import type { Express, Request, RequestHandler, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { SCHEDULE_DAYS_EN, SCHEDULE_DAYS_TR } from '../data/schedules.ts';

interface ScheduleSlotRaw {
  slotNo: number;
  date: string;
  time: string;
  code: string;
  title: string;
  instructor: string;
  group?: string;
}

interface ScheduleDayRaw {
  date: string;
  dayName: string;
  kurulNo: number;
  kurulAd: string;
  haftaNo: number;
  page?: number;
  slots: ScheduleSlotRaw[];
}

interface HistoryTurn {
  role: 'user' | 'model';
  text: string;
}

interface ClientAiContext {
  lang?: 'tr' | 'en';
  todayStr?: string;
  selectedDate?: string;
  myMbuGroup?: string;
  myLabGroup?: string;
  studentName?: string;
  liveSlot?: { title?: string; start?: string; end?: string; instructor?: string } | null;
  nextSlot?: { title?: string; start?: string; end?: string; instructor?: string } | null;
  nextExam?: { title?: string; date?: string; time?: string; daysLeft?: number | null } | null;
}

interface GroundingSource {
  title: string;
  uri: string;
}

interface CachedReply {
  reply: string;
  sources: GroundingSource[];
  searchQueries: string[];
  webGrounded: boolean;
  expiresAt: number;
}

type SupportedModel = 'gemini-3.1-flash-lite' | 'gemini-4-hydrogen';

interface ModelAttempt {
  key: string;
  model: SupportedModel;
  useSearch: boolean;
  thinkingLevel?: ThinkingLevel;
  timeoutMs: number;
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = 45;
const ipHits = new Map<string, number[]>();

// Adaptive cooldown map per (model + search) combo so failing/rate-limited combos
// are skipped cleanly instead of being hammered on every message.
const comboCooldownUntil = new Map<string, number>();

// Short-TTL response cache for repeated single-turn questions (saves quota & latency)
const CACHE_TTL_MS = 120_000;
const CACHE_MAX_ENTRIES = 100;
const replyCache = new Map<string, CachedReply>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const prev = ipHits.get(ip) || [];
  const recent = prev.filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_REQ) {
    ipHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  if (ipHits.size > 2000) {
    for (const [key, times] of ipHits.entries()) {
      const alive = times.filter((t) => now - t < RATE_WINDOW_MS);
      if (alive.length === 0) ipHits.delete(key);
      else ipHits.set(key, alive);
    }
  }
  return false;
}

function getCachedReply(cacheKey: string): CachedReply | null {
  const hit = replyCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    replyCache.delete(cacheKey);
    return null;
  }
  return hit;
}

function setCachedReply(cacheKey: string, val: Omit<CachedReply, 'expiresAt'>): void {
  if (replyCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = replyCache.keys().next().value;
    if (oldestKey) replyCache.delete(oldestKey);
  }
  replyCache.set(cacheKey, { ...val, expiresAt: Date.now() + CACHE_TTL_MS });
}

function normalizeText(input: string): string {
  return String(input || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .toLowerCase()
    .replace(/[^a-z0-9.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildCurriculumSummary(days: ScheduleDayRaw[], lang: 'tr' | 'en'): string {
  const committees = new Map<
    number,
    { name: string; firstDate: string; lastDate: string; weeks: Set<number>; exams: string[] }
  >();
  const instructorCounts = new Map<string, number>();

  for (const day of days) {
    const k = Number(day.kurulNo) || 0;
    if (!committees.has(k)) {
      committees.set(k, {
        name: day.kurulAd || `Kurul ${k}`,
        firstDate: day.date,
        lastDate: day.date,
        weeks: new Set<number>(),
        exams: [],
      });
    }
    const entry = committees.get(k)!;
    entry.lastDate = day.date;
    if (day.haftaNo) entry.weeks.add(day.haftaNo);

    for (const s of day.slots || []) {
      const inst = String(s.instructor || '').trim();
      if (inst) {
        instructorCounts.set(inst, (instructorCounts.get(inst) || 0) + 1);
      }
      const codeUp = String(s.code || '').toUpperCase();
      const titleUp = String(s.title || '').toUpperCase();
      if (
        codeUp === 'SINAV' ||
        codeUp === 'EXAM' ||
        /TEOR[İI]K\s*SINAV|PRAT[İI]K\s*SINAV|THEORETICAL\s*EXAM|PRACTICAL\s*EXAM|FINAL\s*EXAM|BÜTÜNLEME|MAKE-UP/.test(
          titleUp
        )
      ) {
        const line = `${day.date} ${s.time} ${s.title}`;
        if (!entry.exams.includes(line)) entry.exams.push(line);
      }
    }
  }

  const commLines: string[] = [];
  for (const k of Array.from(committees.keys()).sort((a, b) => a - b)) {
    const c = committees.get(k)!;
    const examText = c.exams.length > 0 ? ` | Sınavlar: ${c.exams.slice(0, 3).join('; ')}` : '';
    commLines.push(
      `- K${k}: ${c.name} (${c.firstDate} - ${c.lastDate}, ${c.weeks.size} hafta)${examText}`
    );
  }

  const topInstructors = Array.from(instructorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([name, cnt]) => `${name} (${cnt})`)
    .join(', ');

  return [
    lang === 'en'
      ? '2026-2027 İnönü University Faculty of Medicine Term I (EN) Committees:'
      : '2026-2027 İnönü Üniversitesi Tıp Fakültesi Dönem I (TR) Kurulları:',
    ...commLines,
    `Öne Çıkan Hocalar: ${topInstructors}`,
  ].join('\n');
}

const TR_DAYS = SCHEDULE_DAYS_TR as unknown as ScheduleDayRaw[];
const EN_DAYS = SCHEDULE_DAYS_EN as unknown as ScheduleDayRaw[];

const SUMMARY_TR = buildCurriculumSummary(TR_DAYS, 'tr');
const SUMMARY_EN = buildCurriculumSummary(EN_DAYS, 'en');

const STOP_WORDS = new Set([
  've',
  'veya',
  'ile',
  'icin',
  'bu',
  'su',
  'ne',
  'neler',
  'nedir',
  'hangi',
  'kim',
  'kimdir',
  'kac',
  'kacta',
  'saat',
  'var',
  'mi',
  'mu',
  'miydi',
  'hakkinda',
  'bilgi',
  'ver',
  'anlat',
  'bana',
  'bir',
  'da',
  'de',
  'ders',
  'dersi',
  'dersleri',
  'derslerim',
  'hoca',
  'hocanin',
  'the',
  'and',
  'for',
  'what',
  'who',
  'when',
  'where',
  'about',
  'class',
  'classes',
  'lesson',
  'lessons',
  'schedule',
]);

function parseDdMmYyyy(dateStr: string): Date | null {
  const m = String(dateStr || '').trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDdMmYyyy(d: Date): string {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()}`;
}

function formatDayCompact(day: ScheduleDayRaw): string {
  const slotsStr = (day.slots || [])
    .map((s) => {
      const grp = s.group ? ` [${s.group}]` : '';
      const inst = s.instructor ? ` - ${s.instructor}` : '';
      return `  ${s.time} (${s.code}) ${s.title}${inst}${grp}`;
    })
    .join('\n');
  return `[${day.date} ${day.dayName} | K${day.kurulNo} H${day.haftaNo}]\n${slotsStr}`;
}

function retrieveRelevantScheduleContext(
  query: string,
  lang: 'tr' | 'en',
  ctx: ClientAiContext
): string {
  const days = lang === 'en' ? EN_DAYS : TR_DAYS;
  const normQ = normalizeText(query);
  const tokens = normQ
    .split(' ')
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  const sections: string[] = [];

  const targetDates = new Set<string>();
  const todayStr = String(ctx.todayStr || '').trim();
  const selectedDate = String(ctx.selectedDate || '').trim();
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(todayStr)) {
    targetDates.add(todayStr);
    const td = parseDdMmYyyy(todayStr);
    if (td && /yarin|tomorrow/.test(normQ)) {
      const tmr = new Date(td.getTime() + 86_400_000);
      targetDates.add(formatDdMmYyyy(tmr));
    }
  }
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(selectedDate)) {
    targetDates.add(selectedDate);
  }
  const explicitDateMatch = query.match(/\b(\d{2}\.\d{2}\.\d{4})\b/g);
  if (explicitDateMatch) {
    explicitDateMatch.slice(0, 2).forEach((d) => targetDates.add(d));
  }

  const matchedDayBlocks: string[] = [];
  for (const d of days) {
    if (targetDates.has(d.date)) {
      matchedDayBlocks.push(formatDayCompact(d));
    }
  }
  if (matchedDayBlocks.length > 0) {
    sections.push(`İlgili Günler:\n${matchedDayBlocks.slice(0, 2).join('\n')}`);
  }

  if (tokens.length > 0) {
    const scored: Array<{ score: number; line: string }> = [];
    const seenLine = new Set<string>();

    for (const day of days) {
      const dayMetaNorm = normalizeText(
        `${day.date} ${day.dayName} k${day.kurulNo} kurul ${day.kurulNo} ${day.kurulAd}`
      );
      for (const s of day.slots || []) {
        const instNorm = normalizeText(s.instructor);
        const titleNorm = normalizeText(s.title);
        const codeNorm = normalizeText(s.code);
        const grpNorm = normalizeText(s.group || '');
        const fullNorm = `${instNorm} ${titleNorm} ${codeNorm} ${grpNorm} ${dayMetaNorm}`;

        let score = 0;
        for (const tok of tokens) {
          if (instNorm && instNorm.includes(tok)) score += 6;
          if (codeNorm && codeNorm === tok) score += 7;
          else if (codeNorm && codeNorm.includes(tok)) score += 4;
          if (titleNorm && titleNorm.includes(tok)) score += 3;
          if (grpNorm && grpNorm.includes(tok)) score += 2;
          if (dayMetaNorm.includes(tok)) score += 1;
        }
        if (score >= 3 && fullNorm.length > 0) {
          const grp = s.group ? ` [${s.group}]` : '';
          const inst = s.instructor ? ` | ${s.instructor}` : '';
          const line = `- ${day.date} (K${day.kurulNo} H${day.haftaNo}) ${s.time} ${s.code} ${s.title}${inst}${grp}`;
          if (!seenLine.has(line)) {
            seenLine.add(line);
            scored.push({ score, line });
          }
        }
      }
    }

    scored.sort((a, b) => b.score - a.score);
    if (scored.length > 0) {
      sections.push(
        `Eşleşen Dersler (${Math.min(16, scored.length)}/${scored.length}):\n` +
          scored
            .slice(0, 16)
            .map((x) => x.line)
            .join('\n')
      );
    }
  }

  return sections.join('\n\n');
}

function needsWebSearch(query: string): boolean {
  const norm = normalizeText(query);
  // Purely local schedule / committee / app feature questions don't need live web search
  const localOnlyHint =
    /\b(bugun|bugunku|yarin|yarinki|siradaki ders|su anki ders|programda|ders program|kurul|sinav|hafta|mbu|psp|yemekhane|uygulama|ozellik|calisma odasi|today|tomorrow|schedule|committee|timetable)\b/.test(
      norm
    );
  const explicitWebHint =
    /\b(arastir|internet|web|guncel|haber|son|rektor|dekan|bashekim|kimdir|ozgecmis|uzmanlik|akademik|yayin|makale|kilavuz|guideline|turgut ozal|malatya|yok|tus|who is|latest|news|research|search|background|specialty)\b/.test(
      norm
    );
  if (explicitWebHint) return true;
  if (localOnlyHint) return false;
  // Short greetings or simple acknowledgements don't need web search
  if (norm.length < 18) return false;
  return true;
}

function buildSystemInstruction(
  query: string,
  lang: 'tr' | 'en',
  ctx: ClientAiContext
): string {
  const summary = lang === 'en' ? SUMMARY_EN : SUMMARY_TR;
  const relevantSchedule = retrieveRelevantScheduleContext(query, lang, ctx);

  const userLines: string[] = [];
  if (ctx.studentName) userLines.push(`Öğrenci: ${String(ctx.studentName).slice(0, 60)}`);
  if (ctx.todayStr) userLines.push(`Bugün: ${String(ctx.todayStr).slice(0, 16)}`);
  if (ctx.selectedDate) userLines.push(`Seçili Tarih: ${String(ctx.selectedDate).slice(0, 16)}`);
  if (ctx.myMbuGroup) userLines.push(`MBU/PSP: Grup-${String(ctx.myMbuGroup).slice(0, 6)}`);
  if (ctx.myLabGroup) userLines.push(`LAB: Grup-${String(ctx.myLabGroup).slice(0, 4)}`);
  if (ctx.liveSlot?.title) {
    userLines.push(
      `Şu Anki Ders: ${ctx.liveSlot.title} (${ctx.liveSlot.start || ''}-${ctx.liveSlot.end || ''}) ${ctx.liveSlot.instructor || ''}`.trim()
    );
  }
  if (ctx.nextSlot?.title) {
    userLines.push(
      `Sıradaki Ders: ${ctx.nextSlot.title} (${ctx.nextSlot.start || ''}-${ctx.nextSlot.end || ''}) ${ctx.nextSlot.instructor || ''}`.trim()
    );
  }
  if (ctx.nextExam?.title) {
    userLines.push(
      `Sıradaki Sınav: ${ctx.nextExam.title} — ${ctx.nextExam.date || ''} ${ctx.nextExam.time || ''}`.trim()
    );
  }

  return [
    'Sen İnönü Üniversitesi Tıp Fakültesi Dönem I (2026-2027) ders programı uygulamasının yapay zeka asistanısın.',
    'KURALLAR:',
    '1. Ders programı, kurul tarihleri, sınavlar ve ders veren hocalar için öncelikle aşağıdaki resmi 2026-2027 verilerini kullan; veride olmayan ders/saat uydurma.',
    '2. Tıp konuları, hocaların uzmanlık alanları ve güncel sorularda net, doğru ve öz yanıt ver; Google Arama etkinse güncel kaynaklardan doğrula.',
    '3. Kullanıcının dilinde (TR/EN) düzenli, samimi ve gereksiz uzatmadan yanıt ver.',
    '4. Uygulama: Üst barda TR/EN, AI Asistan, Çalışma Odaları, Bugün ve Ayarlar; altta Bugün, Hafta, Arama, Sınav ve Yemekhane sekmeleri bulunur.',
    userLines.length > 0 ? `Bağlam:\n${userLines.join('\n')}` : '',
    summary,
    relevantSchedule,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function sanitizeHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryTurn[] = [];
  for (const item of raw.slice(-6)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const role = rec.role === 'model' ? 'model' : rec.role === 'user' ? 'user' : null;
    const text = String(rec.text || '').trim().slice(0, 900);
    if (!role || !text) continue;
    out.push({ role, text });
  }
  return out;
}

function sanitizeClientContext(raw: unknown): ClientAiContext {
  if (!raw || typeof raw !== 'object') return {};
  const c = raw as Record<string, unknown>;
  const lang = c.lang === 'en' ? 'en' : 'tr';
  const pickSlot = (v: unknown) => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const title = String(o.title || '').trim().slice(0, 120);
    if (!title) return null;
    return {
      title,
      start: String(o.start || '').trim().slice(0, 16),
      end: String(o.end || '').trim().slice(0, 16),
      instructor: String(o.instructor || '').trim().slice(0, 80),
    };
  };
  const pickExam = (v: unknown) => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const title = String(o.title || '').trim().slice(0, 120);
    if (!title) return null;
    return {
      title,
      date: String(o.date || '').trim().slice(0, 20),
      time: String(o.time || '').trim().slice(0, 24),
      daysLeft: typeof o.daysLeft === 'number' ? o.daysLeft : null,
    };
  };
  return {
    lang,
    todayStr: String(c.todayStr || '').trim().slice(0, 20),
    selectedDate: String(c.selectedDate || '').trim().slice(0, 20),
    myMbuGroup: String(c.myMbuGroup || '').trim().slice(0, 6),
    myLabGroup: String(c.myLabGroup || '').trim().slice(0, 4),
    studentName: String(c.studentName || '').trim().slice(0, 60),
    liveSlot: pickSlot(c.liveSlot),
    nextSlot: pickSlot(c.nextSlot),
    nextExam: pickExam(c.nextExam),
  };
}

function extractGroundingSources(response: unknown): {
  sources: GroundingSource[];
  searchQueries: string[];
} {
  const sources: GroundingSource[] = [];
  const seenUri = new Set<string>();
  const searchQueries: string[] = [];

  try {
    const resp = response as {
      candidates?: Array<{
        groundingMetadata?: {
          groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
          webSearchQueries?: string[];
        };
      }>;
    };
    const meta = resp?.candidates?.[0]?.groundingMetadata;
    if (Array.isArray(meta?.webSearchQueries)) {
      for (const q of meta.webSearchQueries.slice(0, 5)) {
        const clean = String(q || '').trim().slice(0, 120);
        if (clean) searchQueries.push(clean);
      }
    }
    if (Array.isArray(meta?.groundingChunks)) {
      for (const chunk of meta.groundingChunks) {
        const uri = String(chunk?.web?.uri || '').trim();
        if (!/^https?:\/\//i.test(uri) || seenUri.has(uri)) continue;
        seenUri.add(uri);
        let fallbackTitle = uri;
        try {
          fallbackTitle = new URL(uri).hostname.replace(/^www\./, '');
        } catch {
          // keep uri
        }
        const title = String(chunk?.web?.title || fallbackTitle).trim().slice(0, 100) || fallbackTitle;
        sources.push({ title, uri });
        if (sources.length >= 6) break;
      }
    }
  } catch {
    // ignore malformed metadata
  }

  return { sources, searchQueries };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`TIMEOUT:${label}`) as Error & { status?: number };
      err.status = 504;
      reject(err);
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function buildAttemptPlan(wantSearch: boolean): ModelAttempt[] {
  const now = Date.now();
  const candidates: ModelAttempt[] = wantSearch
    ? [
        { key: 'lite:search', model: 'gemini-3.1-flash-lite', useSearch: true, timeoutMs: 11_000 },
        {
          key: 'hydrogen:search',
          model: 'gemini-4-hydrogen',
          useSearch: true,
          thinkingLevel: ThinkingLevel.LOW,
          timeoutMs: 12_000,
        },
        { key: 'lite:direct', model: 'gemini-3.1-flash-lite', useSearch: false, timeoutMs: 14_000 },
        {
          key: 'hydrogen:direct',
          model: 'gemini-4-hydrogen',
          useSearch: false,
          thinkingLevel: ThinkingLevel.LOW,
          timeoutMs: 16_000,
        },
      ]
    : [
        { key: 'lite:direct', model: 'gemini-3.1-flash-lite', useSearch: false, timeoutMs: 14_000 },
        {
          key: 'hydrogen:direct',
          model: 'gemini-4-hydrogen',
          useSearch: false,
          thinkingLevel: ThinkingLevel.LOW,
          timeoutMs: 16_000,
        },
      ];

  const active = candidates.filter((c) => (comboCooldownUntil.get(c.key) || 0) <= now);
  if (active.length > 0) return active;

  // If every combo is in cooldown, probe the lightest non-search model once
  return [
    { key: 'lite:direct', model: 'gemini-3.1-flash-lite', useSearch: false, timeoutMs: 14_000 },
  ];
}

export function registerAiAssistantRoutes(app: Express, jsonParser: RequestHandler): void {
  app.post('/api/ai/chat', jsonParser, async (req: Request, res: Response) => {
    const ip =
      String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim() ||
      req.socket?.remoteAddress ||
      'unknown';

    if (isRateLimited(ip)) {
      res.status(429).json({
        ok: false,
        error: 'RATE_LIMITED',
        message: 'Kısa sürede çok fazla mesaj gönderildi. Birkaç saniye bekleyip tekrar deneyin.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const message = String(body.message || '').trim();
    if (!message || message.length > 1500) {
      res.status(400).json({
        ok: false,
        error: 'INVALID_MESSAGE',
        message: 'Mesaj 1 ile 1500 karakter arasında olmalıdır.',
      });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || !apiKey.trim()) {
      res.status(503).json({
        ok: false,
        error: 'AI_NOT_CONFIGURED',
        message: 'Yapay zeka servisi şu anda yapılandırılmamış.',
      });
      return;
    }

    const ctx = sanitizeClientContext(body.context);
    const lang = ctx.lang === 'en' ? 'en' : 'tr';
    const history = sanitizeHistory(body.history);

    // Check short-TTL cache for history-less repeated queries
    const cacheKey =
      history.length === 0
        ? `${lang}|${ctx.selectedDate || ''}|${ctx.myMbuGroup || ''}|${normalizeText(message)}`
        : '';
    if (cacheKey) {
      const cached = getCachedReply(cacheKey);
      if (cached) {
        res.json({
          ok: true,
          reply: cached.reply,
          sources: cached.sources,
          searchQueries: cached.searchQueries,
          webGrounded: cached.webGrounded,
        });
        return;
      }
    }

    const contents = [
      ...history.map((turn) => ({
        role: turn.role,
        parts: [{ text: turn.text }],
      })),
      {
        role: 'user' as const,
        parts: [{ text: message }],
      },
    ];

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const systemInstruction = buildSystemInstruction(message, lang, ctx);
    const wantSearch = needsWebSearch(message);
    const attempts = buildAttemptPlan(wantSearch);

    let lastErr: unknown = null;
    let lastStatus = 500;

    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 260));
      }
      try {
        const config: Record<string, unknown> = {
          systemInstruction,
        };
        if (attempt.useSearch) {
          config.tools = [{ googleSearch: {} }];
        }
        if (attempt.thinkingLevel) {
          config.thinkingConfig = { thinkingLevel: attempt.thinkingLevel };
        }

        const response = await withTimeout(
          ai.models.generateContent({
            model: attempt.model,
            contents,
            config,
          }),
          attempt.timeoutMs,
          attempt.key
        );

        const reply = String(response.text || '').trim();
        const { sources, searchQueries } = extractGroundingSources(response);

        if (!reply) {
          lastErr = new Error('EMPTY_RESPONSE');
          lastStatus = 502;
          continue;
        }

        // Clear any stale cooldown on success
        comboCooldownUntil.delete(attempt.key);

        const payload = {
          reply,
          sources,
          searchQueries,
          webGrounded: attempt.useSearch && (sources.length > 0 || searchQueries.length > 0),
        };
        if (cacheKey) {
          setCachedReply(cacheKey, payload);
        }

        res.json({ ok: true, ...payload });
        return;
      } catch (err: unknown) {
        lastErr = err;
        const st =
          typeof (err as { status?: number })?.status === 'number'
            ? (err as { status: number }).status
            : 500;
        lastStatus = st >= 400 && st < 600 ? st : 500;
        const rawMsg = String((err as Error)?.message || err).slice(0, 260);
        console.error(
          `[AI Assistant] Attempt ${i + 1} (${attempt.key}) failed:`,
          lastStatus,
          rawMsg
        );

        if (lastStatus === 401 || lastStatus === 403 || /API_KEY_INVALID/i.test(rawMsg)) {
          break;
        }

        // Put failing/rate-limited/timed-out combo into cooldown so next request skips it immediately
        if (lastStatus === 429 || /RESOURCE_EXHAUSTED|QUOTA|RATE/i.test(rawMsg)) {
          comboCooldownUntil.set(attempt.key, Date.now() + 10 * 60_000);
        } else if (lastStatus === 504 || /TIMEOUT/i.test(rawMsg)) {
          comboCooldownUntil.set(attempt.key, Date.now() + 5 * 60_000);
        } else if (lastStatus === 400 || lastStatus === 404) {
          comboCooldownUntil.set(attempt.key, Date.now() + 10 * 60_000);
        }
      }
    }

    const rawLastMsg = String((lastErr as Error)?.message || '');
    let userMessage =
      lang === 'en'
        ? 'Could not get a response right now. Please try again in a few seconds.'
        : 'Şu anda yanıt alınamadı. Lütfen birkaç saniye sonra tekrar deneyin.';

    if (lastStatus === 401 || lastStatus === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawLastMsg)) {
      userMessage =
        lang === 'en'
          ? 'AI service authorization failed. Please verify the API key configuration.'
          : 'Yapay zeka yetkilendirmesi başarısız oldu. Lütfen API anahtarını kontrol edin.';
    } else if (lastStatus === 429 || /RESOURCE_EXHAUSTED/i.test(rawLastMsg)) {
      userMessage =
        lang === 'en'
          ? 'The assistant is briefly busy right now. Please wait a few seconds and try again.'
          : 'Asistan şu an yoğun. Birkaç saniye bekleyip tekrar deneyin.';
    }

    res.status(lastStatus).json({
      ok: false,
      error: 'AI_UPSTREAM_ERROR',
      message: userMessage,
    });
  });
}
