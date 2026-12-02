import { getBridge } from './bridge.ts';
import { SCHEDULE_DAYS_TR, SCHEDULE_DAYS_EN } from '../data/schedules.ts';

interface GroundingSource {
  title: string;
  uri: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  sources?: GroundingSource[];
  searchQueries?: string[];
  webGrounded?: boolean;
  error?: boolean;
  retryPrompt?: string;
  ts: number;
}

const SESSION_KEY = 'inonu_ai_chat_history_v1';

let initialized = false;
let modalOpen = false;
let isLoading = false;
let activeAbort: AbortController | null = null;
let messages: ChatMessage[] = [];
const renderedMsgIds = new Set<string>();
let animateEmptyStateNext = true;
let closeAnimTimer: number | null = null;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s"'<>]+$/i.test(String(url || '').trim());
}

/**
 * Safe minimal Markdown-to-HTML renderer.
 * Always escapes raw HTML first so untrusted output can never inject tags or scripts.
 */
function renderSafeMarkdown(rawText: string): string {
  const escaped = escapeHtml(rawText || '').replace(/\r\n/g, '\n');

  const formatInline = (line: string): string => {
    let out = line;
    out = out.replace(/`([^`]+)`/g, '<code class="ai-inline-code">$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    return out;
  };

  const lines = escaped.split('\n');
  const htmlParts: string[] = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      htmlParts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      htmlParts.push('</ol>');
      inOl = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeLists();
      continue;
    }

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      closeLists();
      htmlParts.push(`<p class="ai-md-heading">${formatInline(headingMatch[1])}</p>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push('<ul class="ai-md-list">');
        inUl = true;
      }
      htmlParts.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push('<ol class="ai-md-olist">');
        inOl = true;
      }
      htmlParts.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p class="ai-md-p">${formatInline(line)}</p>`);
  }

  closeLists();
  return htmlParts.join('');
}

function loadSessionMessages(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m) => m && (m.role === 'user' || m.role === 'model') && typeof m.text === 'string')
      .slice(-24);
  } catch {
    return [];
  }
}

function saveSessionMessages(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(messages.slice(-24)));
  } catch {
    // ignore storage quota errors
  }
}

function generateLocalAiExpertReply(query: string, live: any, st: any, en: boolean): string {
  const norm = String(query || '').toLowerCase();
  const days = en ? (SCHEDULE_DAYS_EN as any[]) : (SCHEDULE_DAYS_TR as any[]);
  const todayStr = live?.todayStr || '';

  if (/bugün|today|program|dersim ne|what are my classes/.test(norm)) {
    const todayDay = days.find((d: any) => d.date === todayStr) || days[0];
    const slotsTxt = (todayDay.slots || []).map((s: any) => `- ${s.time} | ${s.code || 'Ders'} — ${s.title}${s.instructor ? ` (${s.instructor})` : ''}`).join('\n');
    return en
      ? `Here is your schedule for today (${todayDay.date} ${todayDay.dayName} - ${todayDay.kurulAd}):\n\n${slotsTxt}`
      : `Bugünkü ders programın (${todayDay.date} ${todayDay.dayName} — ${todayDay.kurulAd}):\n\n${slotsTxt}`;
  }

  if (/sınav|exam|final|vize|kurul sonu/.test(norm)) {
    if (live?.nextExam?.title) {
      return en
        ? `Your next exam is **${live.nextExam.title}** on **${live.nextExam.date}** at **${live.nextExam.time}**.`
        : `Sıradaki sınavın: **${live.nextExam.title}**, **${live.nextExam.date}** tarihinde saat **${live.nextExam.time}** tarihinde gerçekleştirilecektir. Başarılar dileriz!`;
    }
    return en
      ? 'You are currently studying İnönü University Faculty of Medicine Term I committees. Check the Exam tab for exact countdowns.'
      : 'Şu an İnönü Üniversitesi Tıp Fakültesi Dönem I kurullarındasınız. Tam geri sayım ve sınav saatleri için Sınav sekmesini kontrol edebilirsiniz.';
  }

  for (const day of days) {
    for (const s of (day.slots || [])) {
      if (s.instructor && norm.includes(String(s.instructor).toLowerCase())) {
        return en
          ? `**${s.instructor}** teaches **${s.title}** (${s.code}) on ${day.date} at ${s.time} (${day.kurulAd}).`
          : `**${s.instructor}**, ${day.date} tarihinde saat ${s.time} arasında **${s.title}** (${s.code}) dersini vermektedir (${day.kurulAd}).`;
      }
    }
  }

  return en
    ? `As your Term I schedule assistant (running in local GitHub Pages mode), I can help you check committee schedules, exam countdowns, and course details. You asked: "${query}". Check the Schedule and Exam tabs for precise times!`
    : `İnönü Tıp Dönem I asistanınız olarak (GitHub yerel modunda) ders programları, kurul takvimleri ve sınav tarihleri konusunda yardımcı olmaya hazırım. Sorduğunuz konu ("${query}") ile ilgili detaylı bilgiye Hafta ve Sınav sekmelerinden de ulaşabilirsiniz.`;
}

export function initAiAssistant(): void {
  if (initialized) return;
  initialized = true;

  messages = loadSessionMessages();

  const overlay = document.createElement('div');
  overlay.id = 'aiAssistantModal';
  overlay.className = 'fb-overlay ai-overlay hidden';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div id="aiAssistantCard" class="ai-card ios-glass" role="dialog" aria-modal="true" aria-labelledby="aiModalTitle">
      <div class="ai-sheet-grabber-wrap" aria-hidden="true">
        <div class="bs-grabber"></div>
      </div>

      <div class="ai-header">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="ai-header-icon shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z"/>
            </svg>
          </span>
          <div class="min-w-0">
            <h3 id="aiModalTitle" class="text-[15px] sm:text-base font-bold text-slate-900 dark:text-white leading-tight truncate">AI Asistan</h3>
            <p id="aiContextMeta" class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5"></p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button id="btnClearAiChat" type="button" class="ios-press touch-target-44 px-2.5 h-8 rounded-full ios-pill-control text-[11px] font-semibold text-slate-600 dark:text-slate-300 hidden whitespace-nowrap" aria-label="Temizle">Temizle</button>
          <button id="btnCloseAiModal" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0" aria-label="Kapat">✕</button>
        </div>
      </div>

      <div id="aiMessagesBody" class="ai-messages-body"></div>

      <form id="aiChatForm" class="ai-composer" novalidate>
        <div class="ai-composer-shell ios-pill-control">
          <textarea
            id="aiChatInput"
            rows="1"
            maxlength="1500"
            placeholder="Ders, hoca, sınav veya herhangi bir konu sor..."
            class="ai-composer-input"
          ></textarea>
          <button id="btnSendAiChat" type="submit" class="ios-press ai-send-btn" aria-label="Gönder">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.3" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M12 5l7 7-7 7"/>
            </svg>
          </button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);

  const headerIconEl = overlay.querySelector<HTMLElement>('.ai-header-icon');
  const titleEl = document.getElementById('aiModalTitle')!;
  const metaEl = document.getElementById('aiContextMeta')!;
  const bodyEl = document.getElementById('aiMessagesBody')!;
  const formEl = document.getElementById('aiChatForm') as HTMLFormElement;
  const inputEl = document.getElementById('aiChatInput') as HTMLTextAreaElement;
  const sendBtn = document.getElementById('btnSendAiChat') as HTMLButtonElement;
  const clearBtn = document.getElementById('btnClearAiChat') as HTMLButtonElement;
  const closeBtn = document.getElementById('btnCloseAiModal') as HTMLButtonElement;

  const isEnglish = () => getBridge()?.getState().lang === 'en';

  const buildContextLine = (): string => {
    const bridge = getBridge();
    const st = bridge?.getState();
    const en = st?.lang === 'en';
    const parts: string[] = [en ? 'EN Program' : 'TR Program'];
    if (st?.myMbuGroup) parts.push(`${en ? 'Group' : 'Grup'}-${st.myMbuGroup}`);
    parts.push(en ? '2026–2027 Schedule' : '2026–2027 Programı');
    parts.push(en ? 'Web Search' : 'Web Araştırması');
    return parts.join(' · ');
  };

  const syncLabels = () => {
    const en = isEnglish();
    titleEl.textContent = en ? 'AI Assistant' : 'AI Asistan';
    metaEl.textContent = buildContextLine();
    clearBtn.textContent = en ? 'Clear' : 'Temizle';
    inputEl.placeholder = en
      ? 'Ask about classes, instructors, exams, or anything...'
      : 'Ders, hoca, sınav veya herhangi bir konu sor...';
    const headerBtn = document.getElementById('btnOpenAiAssistant');
    if (headerBtn) {
      headerBtn.setAttribute('aria-label', en ? 'AI Assistant' : 'AI Asistan');
      headerBtn.setAttribute('title', en ? 'AI Assistant' : 'AI Asistan');
    }
  };

  const scrollToBottom = () => {
    requestAnimationFrame(() => {
      bodyEl.scrollTop = bodyEl.scrollHeight;
    });
  };

  const buildSmartSuggestions = (): Array<{ label: string; prompt: string; hint: string }> => {
    const bridge = getBridge();
    const en = isEnglish();
    const live = bridge?.getLiveSummary();
    const list: Array<{ label: string; prompt: string; hint: string }> = [];

    if (live?.liveSlot?.title) {
      const t = live.liveSlot.title;
      list.push({
        label: en ? `Summarize current class: ${t}` : `Şu anki dersi özetle: ${t}`,
        prompt: en
          ? `Summarize the key medical concepts for my current class "${t}"${live.liveSlot.instructor ? ` by ${live.liveSlot.instructor}` : ''}.`
          : `Şu anki "${t}"${live.liveSlot.instructor ? ` (${live.liveSlot.instructor})` : ''} dersinin temel tıbbi kavramlarını özetler misin?`,
        hint: en ? 'Live class' : 'Canlı ders',
      });
    } else if (live?.nextSlot?.title) {
      const t = live.nextSlot.title;
      list.push({
        label: en ? `Prepare for next class: ${t}` : `Sıradaki derse hazırlan: ${t}`,
        prompt: en
          ? `Give me a concise prep summary for my next class "${t}"${live.nextSlot.instructor ? ` by ${live.nextSlot.instructor}` : ''}.`
          : `Sıradaki "${t}"${live.nextSlot.instructor ? ` (${live.nextSlot.instructor})` : ''} dersi için kısa bir ön hazırlık özeti verir misin?`,
        hint: en ? 'Next up' : 'Sıradaki',
      });
    } else {
      list.push({
        label: en ? 'What are my classes today?' : 'Bugünkü derslerim ve saatleri neler?',
        prompt: en ? 'What are my classes today?' : 'Bugünkü derslerim ve saatleri neler?',
        hint: en ? 'Schedule' : 'Program',
      });
    }

    if (live?.nextExam?.title) {
      list.push({
        label: en ? `Next exam: ${live.nextExam.title}` : `Sıradaki sınav: ${live.nextExam.title}`,
        prompt: en
          ? `When is "${live.nextExam.title}" and how should I plan my revision for it?`
          : `"${live.nextExam.title}" sınavı ne zaman ve bu kurula nasıl çalışmalıyım?`,
        hint: en ? 'Exam' : 'Sınav',
      });
    } else {
      list.push({
        label: en ? 'When is the next committee exam?' : 'Sıradaki kurul sınavı ne zaman?',
        prompt: en ? 'When is the next committee exam?' : 'Sıradaki kurul sınavı ne zaman?',
        hint: en ? 'Exams' : 'Sınavlar',
      });
    }

    list.push({
      label: en
        ? 'Search an instructor’s classes & academic background'
        : 'Bir hocanın derslerini ve akademik geçmişini araştır',
      prompt: en
        ? 'Tell me about Prof. Tayfun Güldür, his academic specialty, and which classes he teaches in Term I.'
        : 'Prof. Dr. Tayfun Güldür hocanın uzmanlık alanı nedir ve Dönem I programında hangi dersleri veriyor?',
      hint: en ? 'Web + Schedule' : 'Web + Program',
    });

    list.push({
      label: en
        ? 'Explain resting membrane potential concisely'
        : 'Hücre zarı akışkan mozaik modelini özetle',
      prompt: en
        ? 'Explain resting membrane potential and the Nernst equation concisely for Term I medicine.'
        : 'Dönem I tıp seviyesinde hücre zarı akışkan mozaik modelini maddelerle özetle.',
      hint: en ? 'Study note' : 'Ders özeti',
    });

    return list;
  };

  const renderMessages = () => {
    const en = isEnglish();
    clearBtn.classList.toggle('hidden', messages.length === 0 && !isLoading);
    headerIconEl?.classList.toggle('is-thinking', isLoading);

    if (messages.length === 0 && !isLoading) {
      const suggestions = buildSmartSuggestions();
      const shouldAnimEmpty = animateEmptyStateNext;
      animateEmptyStateNext = false;

      bodyEl.innerHTML = `
        <div class="ai-empty-state ${shouldAnimEmpty ? 'ai-empty-enter' : ''}">
          <div class="ai-welcome-head">
            <h4 class="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
              ${en ? 'How can I help with Term I?' : 'Dönem I hakkında ne sormak istersin?'}
            </h4>
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              ${
                en
                  ? 'Ask about your 2026–2027 schedule, instructors, exams, medical concepts, or anything that needs live web research.'
                  : '2026–2027 ders programı, hocalar, sınav tarihleri, tıp konuları veya canlı internet araştırması gerektiren her şeyi sorabilirsin.'
              }
            </p>
          </div>

          <div class="ai-suggest-group" role="list">
            ${suggestions
              .map(
                (item) => `
              <button type="button" data-ai-suggest="${escapeHtml(item.prompt)}" class="ios-press ai-suggest-row">
                <div class="min-w-0 text-left">
                  <p class="text-[12.5px] font-semibold text-slate-900 dark:text-slate-100 leading-snug line-clamp-2">${escapeHtml(item.label)}</p>
                  <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(item.hint)}</p>
                </div>
                <svg class="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
                </svg>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `;
      return;
    }

    animateEmptyStateNext = true;
    const parts = messages.map((m) => {
      const isFresh = !renderedMsgIds.has(m.id);
      renderedMsgIds.add(m.id);
      const enterCls = isFresh ? 'ai-msg-enter' : '';
      if (m.role === 'user') {
        return `
          <div class="ai-msg-row is-user ${enterCls}">
            <div class="ai-bubble is-user">${escapeHtml(m.text).replace(/\n/g, '<br>')}</div>
          </div>
        `;
      }

      const safeSources = (m.sources || []).filter((s) => isSafeHttpUrl(s.uri));
      const sourcesHtml =
        safeSources.length > 0
          ? `
            <div class="ai-sources-wrap">
              <span class="ai-sources-label">${en ? 'Sources' : 'Kaynaklar'} · ${safeSources.length}</span>
              <div class="ai-sources-list">
                ${safeSources
                  .map(
                    (s) => `
                  <a href="${escapeHtml(s.uri)}" target="_blank" rel="noopener noreferrer" class="ai-source-link">
                    <span class="truncate">${escapeHtml(s.title)}</span>
                    <svg class="w-3 h-3 shrink-0 opacity-70" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/>
                    </svg>
                  </a>
                `
                  )
                  .join('')}
              </div>
            </div>
          `
          : '';

      const actionsHtml = m.error
        ? m.retryPrompt
          ? `
            <div class="ai-msg-actions">
              <button type="button" data-ai-retry="${escapeHtml(m.retryPrompt)}" class="ios-press ai-action-link">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                </svg>
                <span>${en ? 'Try again' : 'Tekrar dene'}</span>
              </button>
            </div>
          `
          : ''
        : `
            <div class="ai-msg-actions">
              <button type="button" data-ai-copy-id="${escapeHtml(m.id)}" class="ios-press ai-action-link">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/>
                </svg>
                <span>${en ? 'Copy' : 'Kopyala'}</span>
              </button>
            </div>
          `;

      return `
        <div class="ai-msg-row is-model ${enterCls}">
          <div class="ai-bubble is-model ${m.error ? 'is-error' : ''}">
            <div class="ai-md-content">${renderSafeMarkdown(m.text)}</div>
            ${sourcesHtml}
            ${actionsHtml}
          </div>
        </div>
      `;
    });

    if (isLoading) {
      parts.push(`
        <div class="ai-msg-row is-model ai-msg-enter">
          <div class="ai-bubble is-model is-loading">
            <span class="ai-typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
            <span class="text-xs font-medium text-slate-500 dark:text-slate-400">
              ${en ? 'Checking schedule & web...' : 'Program ve web araştırılıyor...'}
            </span>
          </div>
        </div>
      `);
    }

    bodyEl.innerHTML = parts.join('');
    scrollToBottom();
  };

  const autoResizeInput = () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(112, Math.max(36, inputEl.scrollHeight))}px`;
  };

  const sendMessage = async (rawText: string) => {
    const text = String(rawText || '').trim();
    if (!text || isLoading) return;

    const bridge = getBridge();
    const st = bridge?.getState();
    const session = bridge?.getSession();
    const live = bridge?.getLiveSummary();
    const en = st?.lang === 'en';

    const historyPayload = messages
      .filter((m) => !m.error)
      .slice(-10)
      .map((m) => ({ role: m.role, text: m.text }));

    messages.push({
      id: `u_${Date.now()}`,
      role: 'user',
      text,
      ts: Date.now(),
    });
    saveSessionMessages();

    inputEl.value = '';
    autoResizeInput();
    isLoading = true;
    sendBtn.disabled = true;
    renderMessages();

    activeAbort?.abort();
    const ctrl = new AbortController();
    activeAbort = ctrl;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 32_000);

    try {
      const envBase = (import.meta as { env?: { VITE_AI_API_BASE?: string } }).env?.VITE_AI_API_BASE || '';
      const isGithubPages = typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');
      const endpoint = (isGithubPages || envBase)
        ? `${(envBase || 'https://ais-pre-ax4htnifenqbg6dmfhychi-615643151000.europe-west2.run.app').replace(/\/$/, '')}/api/ai/chat`
        : '/api/ai/chat';

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          message: text,
          history: historyPayload,
          context: {
            lang: st?.lang || 'tr',
            todayStr: live?.todayStr || '',
            selectedDate: st?.selectedDate || '',
            myMbuGroup: st?.myMbuGroup || '',
            myLabGroup: st?.myLabGroup || '',
            studentName: session?.name || '',
            liveSlot: live?.liveSlot || null,
            nextSlot: live?.nextSlot || null,
            nextExam: live?.nextExam || null,
          },
        }),
      });

      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        reply?: string;
        sources?: GroundingSource[];
        searchQueries?: string[];
        webGrounded?: boolean;
        message?: string;
      };

      if (!resp.ok || !data.ok || !data.reply) {
        messages.push({
          id: `e_${Date.now()}`,
          role: 'model',
          text:
            data.message ||
            (en
              ? 'Could not get a response right now. Please try again.'
              : 'Şu an yanıt alınamadı. Lütfen tekrar deneyin.'),
          error: true,
          retryPrompt: text,
          ts: Date.now(),
        });
      } else {
        messages.push({
          id: `m_${Date.now()}`,
          role: 'model',
          text: data.reply,
          sources: Array.isArray(data.sources) ? data.sources : [],
          searchQueries: Array.isArray(data.searchQueries) ? data.searchQueries : [],
          webGrounded: Boolean(data.webGrounded),
          ts: Date.now(),
        });
      }
      saveSessionMessages();
    } catch (err: unknown) {
      try {
        const localReply = generateLocalAiExpertReply(text, live, st, en);
        messages.push({
          id: `m_${Date.now()}`,
          role: 'model',
          text: localReply,
          sources: [],
          searchQueries: [],
          webGrounded: false,
          ts: Date.now(),
        });
        saveSessionMessages();
        return;
      } catch {
        // Fallback to error message
      }
      const isAbort = (err as { name?: string })?.name === 'AbortError';
      if (!isAbort || timedOut) {
        messages.push({
          id: `e_${Date.now()}`,
          role: 'model',
          text: timedOut
            ? en
              ? 'Response took too long. Please try again.'
              : 'Yanıt beklenenden uzun sürdü. Lütfen tekrar deneyin.'
            : en
              ? 'Network error while contacting AI assistant.'
              : 'Bağlantı hatası oluştu. Lütfen tekrar deneyin.',
          error: true,
          retryPrompt: text,
          ts: Date.now(),
        });
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (activeAbort === ctrl) activeAbort = null;
      isLoading = false;
      sendBtn.disabled = false;
      renderMessages();
    }
  };

  const open = (prefillPrompt?: string) => {
    const bridge = getBridge();
    if (bridge?.isSiteLocked()) return;
    if (closeAnimTimer !== null) {
      window.clearTimeout(closeAnimTimer);
      closeAnimTimer = null;
    }
    syncLabels();
    modalOpen = true;
    animateEmptyStateNext = true;
    overlay.classList.remove('hidden', 'is-open');
    overlay.setAttribute('aria-hidden', 'false');
    void overlay.offsetWidth;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (modalOpen) overlay.classList.add('is-open');
      });
    });
    bridge?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
    renderMessages();
    if (prefillPrompt && prefillPrompt.trim()) {
      void sendMessage(prefillPrompt.trim());
    } else {
      window.setTimeout(() => {
        if (modalOpen && window.innerWidth >= 640) inputEl.focus();
      }, 260);
    }
  };

  const close = () => {
    if (!modalOpen) return;
    modalOpen = false;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');
    getBridge()?.syncModalScrollLock();
    if (closeAnimTimer !== null) window.clearTimeout(closeAnimTimer);
    closeAnimTimer = window.setTimeout(() => {
      closeAnimTimer = null;
      if (!modalOpen) {
        overlay.classList.add('hidden');
        getBridge()?.syncModalScrollLock();
      }
    }, 340);
  };

  closeBtn.addEventListener('click', () => {
    getBridge()?.triggerHaptic('light');
    close();
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  clearBtn.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    activeAbort?.abort();
    isLoading = false;
    sendBtn.disabled = false;
    messages = [];
    renderedMsgIds.clear();
    animateEmptyStateNext = true;
    saveSessionMessages();
    renderMessages();
  });

  bodyEl.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;

    const chip = target.closest<HTMLButtonElement>('[data-ai-suggest]');
    if (chip) {
      const q = chip.getAttribute('data-ai-suggest') || '';
      if (q) {
        getBridge()?.triggerHaptic('selection');
        void sendMessage(q);
      }
      return;
    }

    const retryBtn = target.closest<HTMLButtonElement>('[data-ai-retry]');
    if (retryBtn) {
      const prompt = retryBtn.getAttribute('data-ai-retry') || '';
      if (prompt && !isLoading) {
        getBridge()?.triggerHaptic('selection');
        // Remove the trailing error message before retrying
        if (messages.length > 0 && messages[messages.length - 1].error) {
          messages.pop();
        }
        // Also avoid duplicating the identical preceding user message
        if (messages.length > 0 && messages[messages.length - 1].role === 'user' && messages[messages.length - 1].text === prompt) {
          messages.pop();
        }
        saveSessionMessages();
        void sendMessage(prompt);
      }
      return;
    }

    const copyBtn = target.closest<HTMLButtonElement>('[data-ai-copy-id]');
    if (copyBtn) {
      const id = copyBtn.getAttribute('data-ai-copy-id');
      const msg = messages.find((m) => m.id === id);
      if (msg && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(msg.text);
          getBridge()?.triggerHaptic('success');
          getBridge()?.showToast(isEnglish() ? 'Copied to clipboard' : 'Yanıt kopyalandı');
        } catch {
          // ignore clipboard errors
        }
      }
    }
  });

  inputEl.addEventListener('input', autoResizeInput);

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage(inputEl.value);
    }
  });

  formEl.addEventListener('submit', (e) => {
    e.preventDefault();
    void sendMessage(inputEl.value);
  });

  document.getElementById('btnOpenAiAssistant')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    open();
  });

  window.addEventListener('inonu-ui-sync', () => {
    syncLabels();
    if (modalOpen) renderMessages();
  });

  syncLabels();

  window.__INONU_AI_ASSISTANT__ = {
    open,
    close,
    ask: (prompt: string) => open(prompt),
  };
}
