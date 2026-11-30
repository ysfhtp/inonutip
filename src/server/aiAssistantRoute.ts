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

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = 20;
const ipHits = new Map<string, number[]>();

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
    const examText = c.exams.length > 0 ? ` | Sınavlar: ${c.exams.slice(0, 4).join('; ')}` : '';
    commLines.push(
      `- K${k}: ${c.name} (${c.firstDate} - ${c.lastDate}, ${c.weeks.size} hafta)${examText}`
    );
  }

  const topInstructors = Array.from(instructorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 45)
    .map(([name, cnt]) => `${name} (${cnt})`)
    .join(', ');

  return [
    lang === 'en'
      ? '2026-2027 İnönü University Faculty of Medicine Term I (English Program) Committees:'
      : '2026-2027 İnönü Üniversitesi Tıp Fakültesi Dönem I (Türkçe Program) Ders Kurulları:',
    ...commLines,
    `Öne Çıkan Öğretim Üyeleri (ders saati sayısı): ${topInstructors}`,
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

  // 1. Always include today / tomorrow / selectedDate if present in dataset
  const targetDates = new Set<string>();
  const todayStr = String(ctx.todayStr || '').trim();
  const selectedDate = String(ctx.selectedDate || '').trim();
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(todayStr)) {
    targetDates.add(todayStr);
    const td = parseDdMmYyyy(todayStr);
    if (td) {
      const tmr = new Date(td.getTime() + 86_400_000);
      targetDates.add(formatDdMmYyyy(tmr));
    }
  }
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(selectedDate)) {
    targetDates.add(selectedDate);
  }
  const explicitDateMatch = query.match(/\b(\d{2}\.\d{2}\.\d{4})\b/g);
  if (explicitDateMatch) {
    explicitDateMatch.slice(0, 3).forEach((d) => targetDates.add(d));
  }

  const matchedDayBlocks: string[] = [];
  for (const d of days) {
    if (targetDates.has(d.date)) {
      matchedDayBlocks.push(formatDayCompact(d));
    }
  }
  if (matchedDayBlocks.length > 0) {
    sections.push(`İlgili Günlerin Programı:\n${matchedDayBlocks.slice(0, 3).join('\n')}`);
  }

  // 2. Score all slots against normalized tokens (instructors, titles, codes, committee names)
  if (tokens.length > 0) {
    const scored: Array<{ score: number; line: string }> = [];
    const seenLine = new Set<string>();

    for (const day of days) {
      const dayMetaNorm = normalizeText(`${day.date} ${day.dayName} k${day.kurulNo} kurul ${day.kurulNo} ${day.kurulAd}`);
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
          const inst = s.instructor ? ` | Hoca: ${s.instructor}` : '';
          const line = `- ${day.date} (${day.dayName}, K${day.kurulNo} H${day.haftaNo}) ${s.time} | ${s.code} | ${s.title}${inst}${grp}`;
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
        `Soruyla Eşleşen Ders / Hoca Kayıtları (ilk ${Math.min(36, scored.length)} / toplam ${scored.length}):\n` +
          scored
            .slice(0, 36)
            .map((x) => x.line)
            .join('\n')
      );
    }
  }

  return sections.join('\n\n');
}

function buildSystemInstruction(
  query: string,
  lang: 'tr' | 'en',
  ctx: ClientAiContext
): string {
  const summary = lang === 'en' ? SUMMARY_EN : SUMMARY_TR;
  const relevantSchedule = retrieveRelevantScheduleContext(query, lang, ctx);

  const userLines: string[] = [];
  if (ctx.studentName) userLines.push(`Öğrenci: ${String(ctx.studentName).slice(0, 80)}`);
  if (ctx.todayStr) userLines.push(`Bugünün Tarihi: ${String(ctx.todayStr).slice(0, 20)}`);
  if (ctx.selectedDate) userLines.push(`Uygulamada Seçili Tarih: ${String(ctx.selectedDate).slice(0, 20)}`);
  if (ctx.myMbuGroup) userLines.push(`MBU/PSP Grubu: Grup-${String(ctx.myMbuGroup).slice(0, 6)}`);
  if (ctx.myLabGroup) userLines.push(`LAB Grubu: Grup-${String(ctx.myLabGroup).slice(0, 4)}`);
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
    'Sen İnönü Üniversitesi Tıp Fakültesi Dönem I (2026-2027) ders programı uygulamasının yerleşik yapay zeka asistanısın.',
    'Kullanıcı uygulama özellikleri, ders programı, hocalar, sınav tarihleri, tıp ders konuları (anatomi, histoloji, biyokimya, fizyoloji, biyofizik, halk sağlığı vb.), İnönü Üniversitesi / Turgut Özal Tıp Merkezi veya güncel herhangi bir konu hakkında soru sorabilir.',
    'KURALLAR:',
    '1. Ders programı, kurul tarihleri, sınavlar ve hangi hocanın hangi dersi verdiği sorularında ÖNCELİKLE aşağıda verilen resmi 2026-2027 ders programı verilerini kullan. Veride olmayan ders/saat uydurma.',
    '2. Hocaların akademik geçmişi/uzmanlığı, tıbbi kavramlar, fakülte duyuruları veya genel bilgi sorularında Google Arama (googleSearch) aracını kullanarak güncel ve doğrulanmış bilgi ver.',
    '3. Kullanıcının yazdığı dilde (Türkçe sorulduysa Türkçe, İngilizce sorulduysa İngilizce) net, düzenli, samimi ve gereksiz uzatmadan yanıt ver.',
    '4. Uygulama Özellikleri Rehberi: Üst barda TR/EN program geçişi, AI Asistan, Arkadaşlarla Çalışma Odaları (canlı kronometre/Pomodoro + liderlik tablosu), Bugün kısayolu ve Ayarlar (Açık/Koyu tema, 4 renk paleti, dokunsal titreşim) bulunur. Alt menüde Bugün (günlük dersler, MBU/LAB grup filtresi, takvim, öğrenci girişi, ders notu/PDF), Hafta (K1-K5 haftalık görünüm), Arama (ders/hoca arama), Sınav (kurul geri sayım ve kurul puan hesaplama) ve Yemekhane (günlük yemek menüsü ve oylama) sekmeleri yer alır. Bir ders kartına uzun basılarak not ekleme, PDF açma, hocanın diğer derslerini görme veya AI asistana sorma yapılabilir.',
    '',
    userLines.length > 0 ? `Aktif Kullanıcı Bağlamı:\n${userLines.join('\n')}` : '',
    '',
    summary,
    '',
    relevantSchedule,
  ]
    .filter(Boolean)
    .join('\n');
}

function sanitizeHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryTurn[] = [];
  for (const item of raw.slice(-12)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const role = rec.role === 'model' ? 'model' : rec.role === 'user' ? 'user' : null;
    const text = String(rec.text || '').trim().slice(0, 2000);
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
    const title = String(o.title || '').trim().slice(0, 140);
    if (!title) return null;
    return {
      title,
      start: String(o.start || '').trim().slice(0, 16),
      end: String(o.end || '').trim().slice(0, 16),
      instructor: String(o.instructor || '').trim().slice(0, 100),
    };
  };
  const pickExam = (v: unknown) => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const title = String(o.title || '').trim().slice(0, 140);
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
    studentName: String(c.studentName || '').trim().slice(0, 80),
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
        if (sources.length >= 8) break;
      }
    }
  } catch {
    // ignore malformed metadata
  }

  return { sources, searchQueries };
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
        message: 'Çok fazla istek gönderildi. Lütfen kısa bir süre sonra tekrar deneyin.',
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

    const attempts: Array<{
      model: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';
      useSearch: boolean;
      thinkingLevel?: ThinkingLevel;
    }> = [
      { model: 'gemini-4-hydrogen', useSearch: true, thinkingLevel: ThinkingLevel.LOW },
      { model: 'gemini-3.1-flash-lite', useSearch: true },
      { model: 'gemini-4-hydrogen', useSearch: false, thinkingLevel: ThinkingLevel.LOW },
      { model: 'gemini-3.1-flash-lite', useSearch: false },
    ];

    let lastErr: unknown = null;
    let lastStatus = 500;

    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 420));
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

        const response = await ai.models.generateContent({
          model: attempt.model,
          contents,
          config,
        });

        const reply = String(response.text || '').trim();
        const { sources, searchQueries } = extractGroundingSources(response);

        if (!reply) {
          lastErr = new Error('EMPTY_RESPONSE');
          lastStatus = 502;
          continue;
        }

        res.json({
          ok: true,
          reply,
          sources,
          searchQueries,
          webGrounded: attempt.useSearch && (sources.length > 0 || searchQueries.length > 0),
        });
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
          `[AI Assistant] Attempt ${i + 1} (${attempt.model}, search=${attempt.useSearch}) failed:`,
          lastStatus,
          rawMsg
        );
        // If auth/key is explicitly invalid, no point retrying other models
        if (lastStatus === 401 || lastStatus === 403 || /API_KEY_INVALID/i.test(rawMsg)) {
          break;
        }
      }
    }

    const rawLastMsg = String((lastErr as Error)?.message || '');
    let userMessage =
      lang === 'en'
        ? 'AI service is temporarily unavailable. Please try again in a moment.'
        : 'Yapay zeka yanıtı alınamadı. Lütfen birkaç saniye sonra tekrar deneyin.';

    if (lastStatus === 429 || /RESOURCE_EXHAUSTED/i.test(rawLastMsg)) {
      userMessage =
        lang === 'en'
          ? 'AI quota limit reached. Please wait briefly and retry, or check your API key tier in Settings > Secrets.'
          : 'Yapay zeka kullanım kotasına ulaşıldı. Kısa bir süre bekleyip tekrar deneyin veya Settings > Secrets panelinden API anahtarınızı kontrol edin.';
    } else if (lastStatus === 401 || lastStatus === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawLastMsg)) {
      userMessage =
        lang === 'en'
          ? 'AI API key is missing or unauthorized. Please verify it in Settings > Secrets.'
          : 'Yapay zeka API anahtarı geçersiz veya yetkisiz. Lütfen Settings > Secrets panelini kontrol edin.';
    } else if (lastStatus === 400) {
      userMessage =
        lang === 'en'
          ? 'Request could not be processed. Please rephrase your question.'
          : 'Soru işlenemedi. Lütfen sorunuzu biraz farklı ifade ederek tekrar yazın.';
    }

    res.status(lastStatus).json({
      ok: false,
      error: 'AI_UPSTREAM_ERROR',
      message: userMessage,
    });
  });
}
