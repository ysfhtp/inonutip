import { getBridge } from './bridge.ts';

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
  error?: boolean;
  ts: number;
}

const SESSION_KEY = 'inonu_ai_chat_history_v1';

let initialized = false;
let modalOpen = false;
let isLoading = false;
let activeAbort: AbortController | null = null;
let messages: ChatMessage[] = [];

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
    // Inline code `...`
    out = out.replace(/`([^`]+)`/g, '<code class="ai-inline-code">$1</code>');
    // Bold **...**
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // Italic *...*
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
      .slice(-20);
  } catch {
    return [];
  }
}

function saveSessionMessages(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(messages.slice(-20)));
  } catch {
    // ignore quota errors
  }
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
      <div class="ai-header">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z"/>
            </svg>
          </span>
          <div class="min-w-0">
            <h3 id="aiModalTitle" class="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight truncate">AI Asistan</h3>
            <p id="aiModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Ders programı, hocalar ve canlı web araştırması</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button id="btnClearAiChat" type="button" class="ios-press px-2.5 h-8 rounded-full ios-pill-control text-[11px] font-semibold text-slate-600 dark:text-slate-300 hidden" aria-label="Temizle">Temizle</button>
          <button id="btnCloseAiModal" type="button" class="ios-press w-8 h-8 rounded-full ios-pill-control text-slate-500 dark:text-slate-300 flex items-center justify-center" aria-label="Kapat">✕</button>
        </div>
      </div>

      <div id="aiMessagesBody" class="ai-messages-body"></div>

      <form id="aiChatForm" class="ai-composer" novalidate>
        <div class="ai-composer-row">
          <textarea
            id="aiChatInput"
            rows="1"
            maxlength="1500"
            placeholder="Ders, hoca, sınav veya herhangi bir konu sor..."
            class="ai-composer-input"
          ></textarea>
          <button id="btnSendAiChat" type="submit" class="ios-press ai-send-btn" aria-label="Gönder">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M12 5l7 7-7 7"/>
            </svg>
          </button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);

  const titleEl = document.getElementById('aiModalTitle')!;
  const subEl = document.getElementById('aiModalSub')!;
  const bodyEl = document.getElementById('aiMessagesBody')!;
  const formEl = document.getElementById('aiChatForm') as HTMLFormElement;
  const inputEl = document.getElementById('aiChatInput') as HTMLTextAreaElement;
  const sendBtn = document.getElementById('btnSendAiChat') as HTMLButtonElement;
  const clearBtn = document.getElementById('btnClearAiChat') as HTMLButtonElement;
  const closeBtn = document.getElementById('btnCloseAiModal') as HTMLButtonElement;

  const isEnglish = () => getBridge()?.getState().lang === 'en';

  const syncLabels = () => {
    const en = isEnglish();
    titleEl.textContent = en ? 'AI Assistant' : 'AI Asistan';
    subEl.textContent = en
      ? 'Schedule, instructors & live web research'
      : 'Ders programı, hocalar ve canlı web araştırması';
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

  const renderMessages = () => {
    const en = isEnglish();
    clearBtn.classList.toggle('hidden', messages.length === 0 && !isLoading);

    if (messages.length === 0 && !isLoading) {
      const suggestions = en
        ? [
            'What are my classes today?',
            'When is the next committee exam?',
            'Tell me about Prof. Tayfun Güldür and his classes',
            'Explain resting membrane potential concisely',
          ]
        : [
            'Bugünkü derslerim neler?',
            'Sıradaki kurul sınavı ne zaman?',
            'Mehmet Karataş hocanın dersleri neler ve uzmanlığı ne?',
            'Hücre zarı akışkan mozaik modelini özetle',
          ];

      bodyEl.innerHTML = `
        <div class="ai-empty-state">
          <div class="w-12 h-12 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto mb-3">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"/>
            </svg>
          </div>
          <p class="text-sm font-bold text-slate-900 dark:text-white text-center">
            ${en ? 'Ask anything about Term I or search the web' : 'Dönem I hakkında sor veya internette araştır'}
          </p>
          <p class="text-xs text-slate-500 dark:text-slate-400 text-center mt-1 max-w-xs mx-auto leading-relaxed">
            ${
              en
                ? 'Knows your 2026-2027 schedule, exams, and instructors — and searches Google live for medical or campus info.'
                : '2026-2027 ders programını, sınavları ve hocaları bilir; tıp konuları veya güncel bilgiler için internette araştırma yapar.'
            }
          </p>
          <div class="ai-suggestions">
            ${suggestions
              .map(
                (q) => `
              <button type="button" data-ai-suggest="${escapeHtml(q)}" class="ios-press ai-suggest-chip">
                <span>${escapeHtml(q)}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `;
      return;
    }

    const parts = messages.map((m) => {
      if (m.role === 'user') {
        return `
          <div class="ai-msg-row is-user">
            <div class="ai-bubble is-user">${escapeHtml(m.text).replace(/\n/g, '<br>')}</div>
          </div>
        `;
      }
      const safeSources = (m.sources || []).filter((s) => isSafeHttpUrl(s.uri));
      const sourcesHtml =
        safeSources.length > 0
          ? `
            <div class="ai-sources-wrap">
              <span class="ai-sources-label">${en ? 'Web Sources' : 'Web Kaynakları'}</span>
              <div class="ai-sources-list">
                ${safeSources
                  .map(
                    (s) => `
                  <a href="${escapeHtml(s.uri)}" target="_blank" rel="noopener noreferrer" class="ai-source-link">
                    <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/>
                    </svg>
                    <span class="truncate">${escapeHtml(s.title)}</span>
                  </a>
                `
                  )
                  .join('')}
              </div>
            </div>
          `
          : '';

      return `
        <div class="ai-msg-row is-model">
          <div class="ai-bubble is-model ${m.error ? 'is-error' : ''}">
            <div class="ai-md-content">${renderSafeMarkdown(m.text)}</div>
            ${sourcesHtml}
          </div>
        </div>
      `;
    });

    if (isLoading) {
      parts.push(`
        <div class="ai-msg-row is-model">
          <div class="ai-bubble is-model is-loading">
            <span class="ai-typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
            <span class="text-xs font-medium text-slate-500 dark:text-slate-400">
              ${en ? 'Searching & thinking...' : 'Araştırılıyor ve yanıtlanıyor...'}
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
    inputEl.style.height = `${Math.min(112, Math.max(38, inputEl.scrollHeight))}px`;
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

    try {
      const resp = await fetch('/api/ai/chat', {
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
        message?: string;
      };

      if (!resp.ok || !data.ok || !data.reply) {
        messages.push({
          id: `e_${Date.now()}`,
          role: 'model',
          text:
            data.message ||
            (en
              ? 'Could not reach the AI assistant. Please try again.'
              : 'AI asistanına ulaşılamadı. Lütfen tekrar deneyin.'),
          error: true,
          ts: Date.now(),
        });
      } else {
        messages.push({
          id: `m_${Date.now()}`,
          role: 'model',
          text: data.reply,
          sources: Array.isArray(data.sources) ? data.sources : [],
          searchQueries: Array.isArray(data.searchQueries) ? data.searchQueries : [],
          ts: Date.now(),
        });
      }
      saveSessionMessages();
    } catch (err: unknown) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        messages.push({
          id: `e_${Date.now()}`,
          role: 'model',
          text: en
            ? 'Network error while contacting AI assistant.'
            : 'Bağlantı hatası oluştu. İnternet bağlantınızı kontrol edip tekrar deneyin.',
          error: true,
          ts: Date.now(),
        });
      }
    } finally {
      if (activeAbort === ctrl) activeAbort = null;
      isLoading = false;
      sendBtn.disabled = false;
      renderMessages();
    }
  };

  const open = (prefillPrompt?: string) => {
    const bridge = getBridge();
    if (bridge?.isSiteLocked()) return;
    syncLabels();
    modalOpen = true;
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    bridge?.syncModalScrollLock();
    window.__INONU_BACK_NAV__?.sync('open');
    renderMessages();
    if (prefillPrompt && prefillPrompt.trim()) {
      void sendMessage(prefillPrompt.trim());
    } else {
      window.setTimeout(() => {
        if (modalOpen && window.innerWidth >= 640) inputEl.focus();
      }, 220);
    }
  };

  const close = () => {
    if (!modalOpen) return;
    modalOpen = false;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');
    window.setTimeout(() => {
      if (!modalOpen) {
        overlay.classList.add('hidden');
        getBridge()?.syncModalScrollLock();
      }
    }, 240);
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
    saveSessionMessages();
    renderMessages();
  });

  bodyEl.addEventListener('click', (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ai-suggest]');
    if (!chip) return;
    const q = chip.getAttribute('data-ai-suggest') || '';
    if (!q) return;
    getBridge()?.triggerHaptic('selection');
    void sendMessage(q);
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
