import { getBridge } from './bridge.ts';

export type ErrorCategory = 'quota' | 'pdf' | 'announcement' | 'cloud' | 'network' | 'system';
export type ErrorSeverity = 'critical' | 'error' | 'warn';

export interface AppErrorEntry {
  id: string;
  ts: number;
  category: ErrorCategory;
  severity: ErrorSeverity;
  source: string;
  action: string;
  message: string;
  code?: string;
  status?: number;
  url?: string;
  detail?: string;
  hintTr?: string;
  hintEn?: string;
  count: number;
}

export interface ReportErrorInput {
  category?: ErrorCategory;
  severity?: ErrorSeverity;
  source?: string;
  action?: string;
  message: string;
  code?: string;
  status?: number;
  url?: string;
  detail?: string;
}

export interface ErrorMonitorApi {
  report: (input: ReportErrorInput) => AppErrorEntry | null;
  getAll: () => AppErrorEntry[];
  clear: () => void;
  getSummary: () => {
    total: number;
    quotaCount: number;
    criticalCount: number;
    byCategory: Record<ErrorCategory, number>;
    lastErrorAt: number;
  };
  formatReportText: () => string;
  renderAdminPane: () => void;
  syncHubBadge: () => void;
}

declare global {
  interface Window {
    __INONU_ERRORS__?: ErrorMonitorApi;
  }
}

const STORAGE_KEY = 'inonu_app_error_log_v1';
const MAX_MEM_ENTRIES = 160;
const MAX_STORED_ENTRIES = 100;
const DEDUP_WINDOW_MS = 3500;

let initialized = false;
let adminUiInitialized = false;
let isLoggingInternally = false;
let entries: AppErrorEntry[] = [];
let activeCategoryFilter: 'all' | ErrorCategory = 'all';
let activeSearchQuery = '';
let expandedIds = new Set<string>();

function sanitizeUrl(raw?: string): string {
  if (!raw) return '';
  try {
    const u = new URL(raw, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
    const secretParams = ['token', 'secret', 'key', 'auth', 'password', 'pwd', 'apikey', 'api_key'];
    secretParams.forEach((p) => {
      if (u.searchParams.has(p)) u.searchParams.set(p, '***');
    });
    return `${u.origin === (typeof window !== 'undefined' ? window.location.origin : '') ? '' : u.origin}${u.pathname}${u.search}`.slice(0, 220);
  } catch {
    return String(raw).replace(/(token|secret|password|key)=[^&\s]+/gi, '$1=***').slice(0, 220);
  }
}

function sanitizeText(raw: unknown, maxLen = 400): string {
  if (raw === null || raw === undefined) return '';
  let str = '';
  if (raw instanceof Error) {
    str = raw.message || raw.name || String(raw);
  } else if (typeof raw === 'string') {
    str = raw;
  } else {
    try {
      str = JSON.stringify(raw);
    } catch {
      str = String(raw);
    }
  }
  return str
    .replace(/([a-f0-9]{64})/gi, '[secret]')
    .replace(/(ghp_[a-zA-Z0-9_]+|Bearer\s+[a-zA-Z0-9._-]+)/g, '[redacted]')
    .trim()
    .slice(0, maxLen);
}

function isBenignFallbackRequest(method: string, rawUrl: string, status?: number): boolean {
  // Never suppress quota / rate-limit errors (HTTP 429)
  if (status === 429) return false;

  const m = String(method || 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return false;
  const low = String(rawUrl || '').toLowerCase();
  if (!low) return false;

  // Health/manifest/favicon probes
  if (
    low.includes('manifest.webmanifest') ||
    low.includes('favicon.') ||
    low.includes('/api/health') ||
    low.includes('/api/status')
  ) {
    return true;
  }

  // Optional Worker quota telemetry endpoint (falls back gracefully to local + snapshot telemetry)
  if (low.includes('/api/store/quota')) {
    return true;
  }

  // Optional static backup / GitHub fallback GET probes (syncStaticStoreFromDataJson & GitHub rate limit)
  if (
    low.includes('data.json') ||
    low.includes('raw.githubusercontent.com') ||
    low.includes('cdn.jsdelivr.net') ||
    low.includes('gist.githubusercontent.com') ||
    low.includes('api.github.com/gists/') ||
    low.includes('api.github.com/repos/') ||
    low.includes('api.github.com/rate_limit')
  ) {
    return true;
  }

  // Food menu multi-tier & proxy fallback hops + missing cafeteria meal photos
  if (
    low.includes('/api/food') ||
    low.includes('allorigins.win') ||
    low.includes('codetabs.com') ||
    low.includes('corsproxy.io') ||
    low.includes('cors.lol') ||
    low.includes('thingproxy') ||
    low.includes('panel.inonu.edu.tr/servlet/food') ||
    low.includes('panel.inonu.edu.tr/servlet/image')
  ) {
    return true;
  }

  // Optional same-origin local Express SQLite mirror GET probes
  // Primary live database is Cloudflare Worker/R2; on GitHub Pages, custom domains, or when
  // admin auth uses Cloudflare/allowlist, these local mirror GETs return 401/403/404 or fail.
  const isPrimaryCloud = low.includes('workers.dev') || low.includes('r2.dev');
  if (!isPrimaryCloud) {
    let pathname = '';
    try {
      const parsed = new URL(rawUrl, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
      const isSameOrigin = typeof window === 'undefined' || parsed.origin === window.location.origin;
      if (isSameOrigin) {
        pathname = parsed.pathname.toLowerCase();
      }
    } catch {
      if (low.startsWith('/')) pathname = low.split('?')[0];
    }

    if (
      pathname &&
      (pathname.startsWith('/api/admin/students') ||
        pathname.startsWith('/api/student/') ||
        pathname.startsWith('/api/access') ||
        pathname.startsWith('/api/data-json') ||
        pathname.startsWith('/api/announcements') ||
        pathname.startsWith('/api/cancelled-lessons') ||
        pathname.startsWith('/api/materials') ||
        pathname.startsWith('/api/me') ||
        pathname.startsWith('/api/user/notes'))
    ) {
      return true;
    }
  }

  return false;
}

function shouldIgnoreNoise(text: string, url?: string): boolean {
  const low = `${text} ${url || ''}`.toLowerCase();
  if (!low.trim()) return true;
  if (low.includes('websocket') && (low.includes('hmr') || low.includes('vite') || low.includes('ws://') || low.includes('wss://'))) {
    return true;
  }
  if (
    low.includes('resizeobserver loop') ||
    low.includes('upload_cancelled') ||
    low.includes('aborterror') ||
    low.includes('the operation was aborted') ||
    low.includes('signal is aborted without reason')
  ) {
    return true;
  }
  return false;
}

function inferCategory(input: ReportErrorInput): ErrorCategory {
  if (input.category) return input.category;
  const hay = `${input.source || ''} ${input.action || ''} ${input.code || ''} ${input.message || ''} ${input.url || ''} ${input.detail || ''}`.toLowerCase();
  const status = input.status || 0;

  if (
    status === 429 ||
    hay.includes('resource-exhausted') ||
    hay.includes('quota') ||
    hay.includes('kota') ||
    hay.includes('rate limit') ||
    hay.includes('too many requests') ||
    hay.includes('daily limit') ||
    hay.includes('storage full') ||
    hay.includes('limit exceeded')
  ) {
    return 'quota';
  }
  if (
    hay.includes('pdf') ||
    hay.includes('/materials') ||
    hay.includes('r2.dev') ||
    hay.includes('cloudflare_upload') ||
    hay.includes('cloudflare_pdf') ||
    hay.includes('material_')
  ) {
    return 'pdf';
  }
  if (hay.includes('announcement') || hay.includes('duyuru')) {
    return 'announcement';
  }
  if (
    status === 401 ||
    status === 403 ||
    status >= 500 ||
    hay.includes('firestore') ||
    hay.includes('firebase') ||
    hay.includes('cloudflare') ||
    hay.includes('api/store') ||
    hay.includes('permission-denied') ||
    hay.includes('unauthorized') ||
    hay.includes('github') ||
    hay.includes('gist') ||
    hay.includes('data.json')
  ) {
    return 'cloud';
  }
  if (
    status === 0 &&
    (hay.includes('failed to fetch') ||
      hay.includes('networkerror') ||
      hay.includes('load failed') ||
      hay.includes('timeout') ||
      hay.includes('timed out') ||
      hay.includes('offline') ||
      hay.includes('net::err') ||
      hay.includes('inonu.edu.tr'))
  ) {
    return 'network';
  }
  if (
    hay.includes('failed to fetch') ||
    hay.includes('networkerror') ||
    hay.includes('timeout') ||
    hay.includes('offline')
  ) {
    return 'network';
  }
  return 'system';
}

function buildHints(category: ErrorCategory, input: ReportErrorInput): { hintTr: string; hintEn: string } {
  const hay = `${input.code || ''} ${input.message || ''} ${input.detail || ''}`.toLowerCase();
  const status = input.status || 0;

  if (hay.includes('quotaexceedederror') || (hay.includes('localstorage') && hay.includes('quota'))) {
    return {
      hintTr: 'Tarayıcı yerel depolama alanı (localStorage) doldu. Önbelleği temizlemek sorunu çözebilir.',
      hintEn: 'Browser localStorage quota is full. Clearing cached data may resolve this.',
    };
  }
  if (category === 'quota' || status === 429 || hay.includes('resource-exhausted') || hay.includes('quota')) {
    return {
      hintTr: 'Sunucu veya veritabanı günlük/anlık kotası doldu. Bu nedenle okuma/yazma isteği reddedildi.',
      hintEn: 'Server or database quota/rate limit exceeded. Read/write request was rejected.',
    };
  }
  if (status === 413 || hay.includes('too large') || hay.includes('file_too_large')) {
    return {
      hintTr: 'Yüklenen PDF dosyası izin verilen maksimum boyut limitini aşıyor.',
      hintEn: 'Uploaded PDF exceeds the maximum allowed file size.',
    };
  }
  if (status === 401 || status === 403 || hay.includes('unauthorized') || hay.includes('permission-denied')) {
    return {
      hintTr: 'Yönetici yetki/şifre doğrulaması başarısız. Admin şifresini tekrar doğrulayın.',
      hintEn: 'Admin authorization failed. Re-verify your admin password.',
    };
  }
  if (status === 404 && category === 'pdf') {
    return {
      hintTr: 'İstenen PDF dosyası veya bulut uç noktası sunucuda bulunamadı (silinmiş olabilir).',
      hintEn: 'Requested PDF file or endpoint was not found on the server.',
    };
  }
  if (status >= 500) {
    return {
      hintTr: `Bulut sunucusu geçici bir hata (HTTP ${status}) döndürdü. Birkaç saniye sonra tekrar deneyin.`,
      hintEn: `Cloud server returned a temporary error (HTTP ${status}). Try again shortly.`,
    };
  }
  if (category === 'network' || hay.includes('failed to fetch') || hay.includes('networkerror') || hay.includes('offline')) {
    return {
      hintTr: 'İnternet bağlantısı kesildi veya sunucuya erişilemedi (ağ / zaman aşımı).',
      hintEn: 'Network connection failed or server unreachable (offline / timeout).',
    };
  }
  if (category === 'pdf') {
    return {
      hintTr: 'PDF yükleme, silme veya açma sırasında hata oluştu.',
      hintEn: 'An error occurred during a PDF upload, delete, or load operation.',
    };
  }
  if (category === 'announcement') {
    return {
      hintTr: 'Duyuru kaydetme, silme veya yükleme işlemi tamamlanamadı.',
      hintEn: 'Announcement save, delete, or load operation could not be completed.',
    };
  }
  return {
    hintTr: 'Uygulama çalışırken beklenmeyen bir teknik hata yakalandı.',
    hintEn: 'An unexpected technical error was captured while running the app.',
  };
}

function inferSeverity(category: ErrorCategory, input: ReportErrorInput): ErrorSeverity {
  if (input.severity) return input.severity;
  if (category === 'quota' || (input.status && input.status >= 500)) return 'critical';
  return 'error';
}

function loadFromStorage(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const beforeCount = parsed.length;
      entries = parsed
        .filter((e): e is AppErrorEntry => {
          if (!e || typeof e !== 'object' || typeof e.message !== 'string') return false;
          const act = String(e.action || '');
          const isGetAction =
            /^(GET|HEAD)\s+(İsteği Başarısız|Bağlantı Hatası|Zaman Aşımı|XHR Hatası)|Yemek Menüsü Yükleme Hatası|Bulut Senkronizasyon Hatası|Duyuru Yükleme Hatası|PDF Yükleme Hatası|<img> Yüklenemedi/i.test(
              act,
            );
          if (e.url && isGetAction && isBenignFallbackRequest('GET', e.url, e.status)) {
            return false;
          }
          if (
            /^(GET|HEAD)\s+(İsteği Başarısız|Bağlantı Hatası|Zaman Aşımı|XHR Hatası)/i.test(act) &&
            e.status !== 429 &&
            typeof e.detail === 'string'
          ) {
            const match = e.detail.match(/^(?:GET|HEAD)\s+(\S+)/i);
            if (match && isBenignFallbackRequest('GET', match[1], e.status)) {
              return false;
            }
          }
          if (
            e.source === 'Arayüz Bildirimi' &&
            /(temizlendi|kopyalandı|yenilendi|sıfırlandı|cleared|copied|refreshed)/i.test(e.message)
          ) {
            return false;
          }
          return true;
        })
        .slice(0, MAX_MEM_ENTRIES);
      if (entries.length !== beforeCount) {
        persistToStorage();
      }
    }
  } catch {
    // ignore corrupted storage
  }
}

function persistToStorage(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const slice = entries.slice(0, MAX_STORED_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slice));
  } catch (err) {
    // Even if localStorage quota is full, trim and retry once without losing in-memory entries
    try {
      const compact = entries.slice(0, 30).map((e) => ({ ...e, detail: e.detail ? e.detail.slice(0, 120) : undefined }));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Keep everything in memory even if localStorage is completely full
      void err;
    }
  }
}

function dispatchUpdate(): void {
  try {
    window.dispatchEvent(new CustomEvent('inonu-error-logged'));
  } catch {
    // ignore
  }
  syncAdminErrorHubBadge();
  const pane = document.getElementById('adminPaneErrorLogs');
  if (pane && !pane.classList.contains('hidden')) {
    renderAdminErrorLogsPane();
  }
}

export function reportAppError(input: ReportErrorInput): AppErrorEntry | null {
  if (isLoggingInternally) return null;
  const cleanMsg = sanitizeText(input.message, 360);
  const cleanUrl = sanitizeUrl(input.url);
  if (!cleanMsg || shouldIgnoreNoise(cleanMsg, cleanUrl)) return null;

  isLoggingInternally = true;
  try {
    const category = inferCategory(input);
    const severity = inferSeverity(category, input);
    const source = sanitizeText(input.source || 'Uygulama', 60) || 'Uygulama';
    const action = sanitizeText(input.action || source, 90) || source;
    const code = input.code ? sanitizeText(input.code, 64) : undefined;
    const detail = input.detail ? sanitizeText(input.detail, 600) : undefined;
    const now = Date.now();

    // Deduplicate rapid repeats within DEDUP_WINDOW_MS
    const existing = entries.find(
      (e) =>
        now - e.ts <= DEDUP_WINDOW_MS &&
        e.category === category &&
        e.message === cleanMsg &&
        (e.status || 0) === (input.status || 0),
    );
    if (existing) {
      existing.count = (existing.count || 1) + 1;
      existing.ts = now;
      if (detail && !existing.detail) existing.detail = detail;
      persistToStorage();
      dispatchUpdate();
      return existing;
    }

    const { hintTr, hintEn } = buildHints(category, input);
    const entry: AppErrorEntry = {
      id: `err_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      ts: now,
      category,
      severity,
      source,
      action,
      message: cleanMsg,
      code,
      status: typeof input.status === 'number' && input.status > 0 ? input.status : undefined,
      url: cleanUrl || undefined,
      detail,
      hintTr,
      hintEn,
      count: 1,
    };

    entries.unshift(entry);
    if (entries.length > MAX_MEM_ENTRIES) {
      entries.length = MAX_MEM_ENTRIES;
    }
    persistToStorage();
    dispatchUpdate();
    return entry;
  } finally {
    isLoggingInternally = false;
  }
}

export function getErrorLogs(): AppErrorEntry[] {
  return [...entries];
}

export function clearErrorLogs(): void {
  entries = [];
  expandedIds.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  dispatchUpdate();
}

export function getErrorSummary() {
  const byCategory: Record<ErrorCategory, number> = {
    quota: 0,
    pdf: 0,
    announcement: 0,
    cloud: 0,
    network: 0,
    system: 0,
  };
  let criticalCount = 0;
  for (const e of entries) {
    byCategory[e.category] = (byCategory[e.category] || 0) + 1;
    if (e.severity === 'critical' || e.category === 'quota') criticalCount += 1;
  }
  return {
    total: entries.length,
    quotaCount: byCategory.quota,
    criticalCount,
    byCategory,
    lastErrorAt: entries[0]?.ts || 0,
  };
}

function formatTs(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} • ${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
}

export function formatErrorLogsReport(): string {
  const summary = getErrorSummary();
  const online = typeof navigator !== 'undefined' ? (navigator.onLine ? 'Online' : 'Offline') : 'Unknown';
  const lines: string[] = [
    `İnönü Tıp D1 — Hata & Tanılama Raporu`,
    `Tarih: ${new Date().toLocaleString('tr-TR')} | Bağlantı: ${online} | Toplam: ${summary.total} (Kota: ${summary.quotaCount})`,
    `--------------------------------------------------`,
  ];
  if (entries.length === 0) {
    lines.push('Kayıtlı hata bulunmuyor.');
  } else {
    entries.slice(0, 60).forEach((e, idx) => {
      const meta = [
        e.category.toUpperCase(),
        e.status ? `HTTP ${e.status}` : '',
        e.code || '',
        e.count > 1 ? `x${e.count}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      lines.push(`${idx + 1}. [${formatTs(e.ts)}] (${meta}) ${e.action}`);
      lines.push(`   Mesaj: ${e.message}`);
      if (e.url) lines.push(`   URL: ${e.url}`);
      if (e.detail) lines.push(`   Detay: ${e.detail}`);
    });
  }
  return lines.join('\n');
}

function installGlobalInterceptors(): void {
  if (typeof window === 'undefined') return;

  // 1) Uncaught runtime & resource load errors
  window.addEventListener(
    'error',
    (ev: Event) => {
      const errEv = ev as ErrorEvent;
      if (errEv && (errEv.message || errEv.error)) {
        const msg = errEv.message || (errEv.error instanceof Error ? errEv.error.message : String(errEv.error));
        const loc = errEv.filename ? `${sanitizeUrl(errEv.filename)}:${errEv.lineno || 0}` : undefined;
        const stack = errEv.error instanceof Error && errEv.error.stack ? errEv.error.stack : undefined;
        reportAppError({
          source: 'Sistem',
          action: 'Çalışma Zamanı Hatası',
          message: msg,
          url: loc,
          detail: stack,
        });
        return;
      }
      // Resource load error (script/link/img)
      const target = ev.target as HTMLElement | null;
      if (target && target !== (window as unknown as HTMLElement)) {
        const tag = (target.tagName || '').toLowerCase();
        if (tag === 'script' || tag === 'link' || tag === 'img') {
          const src = (target as HTMLScriptElement).src || (target as HTMLLinkElement).href || '';
          if (src && !src.includes('favicon') && !isBenignFallbackRequest('GET', src)) {
            reportAppError({
              category: 'network',
              severity: 'warn',
              source: 'Kaynak Yükleme',
              action: `<${tag}> Yüklenemedi`,
              message: `Kaynak yüklenemedi: ${sanitizeUrl(src)}`,
              url: src,
            });
          }
        }
      }
    },
    true,
  );

  // 2) Unhandled Promise rejections
  window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
    const reason = ev.reason;
    const msg = reason instanceof Error ? reason.message : sanitizeText(reason, 320) || 'Yakalanmayan asenkron hata';
    const code =
      reason && typeof reason === 'object' && 'code' in reason ? String((reason as { code?: unknown }).code || '') : undefined;
    const stack = reason instanceof Error && reason.stack ? reason.stack : undefined;
    reportAppError({
      source: 'Asenkron İşlem',
      action: 'İşlenmeyen Promise Hatası',
      message: msg,
      code,
      detail: stack,
    });
  });

  // 3) Wrap window.fetch safely (handles getter-only window.fetch in sandboxed iframes)
  try {
    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch.bind(window);
      const wrappedFetch: typeof window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
        const method = (init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input?.method : '') || 'GET').toUpperCase();
        try {
          const resp = await origFetch(input, init);
          if (!resp.ok && resp.status >= 400) {
            const cleanPath = sanitizeUrl(reqUrl);
            const isBenignProbe = isBenignFallbackRequest(method, reqUrl, resp.status);
            if (!isBenignProbe) {
              let serverErr = '';
              try {
                const snippet = (await resp.clone().text()).trim().slice(0, 260);
                if (snippet) {
                  try {
                    const j = JSON.parse(snippet) as { error?: string; message?: string; code?: string };
                    serverErr = j.error || j.message || j.code || snippet;
                  } catch {
                    serverErr = snippet;
                  }
                }
              } catch {
                // ignore clone read errors on opaque responses
              }
              const lowUrl = cleanPath.toLowerCase();
              let action = `${method} İsteği Başarısız`;
              if (lowUrl.includes('announcements')) action = method === 'DELETE' ? 'Duyuru Silme Hatası' : method === 'GET' ? 'Duyuru Yükleme Hatası' : 'Duyuru Kaydetme Hatası';
              else if (lowUrl.includes('materials') || lowUrl.includes('pdf') || lowUrl.includes('r2.dev')) action = method === 'DELETE' ? 'PDF Silme Hatası' : method === 'POST' || method === 'PUT' ? 'PDF Kaydetme/Yükleme Hatası' : 'PDF Yükleme Hatası';
              else if (lowUrl.includes('cancelledlessons') || lowUrl.includes('cancelled-lessons')) action = 'Ders İptali İşlem Hatası';
              else if (lowUrl.includes('examcountdowns')) action = 'Sınav İşlem Hatası';
              else if (lowUrl.includes('food')) action = 'Yemek Menüsü Yükleme Hatası';
              else if (lowUrl.includes('api/store')) action = 'Bulut Senkronizasyon Hatası';

              reportAppError({
                source: 'HTTP / API',
                action,
                status: resp.status,
                url: reqUrl,
                message: serverErr || `HTTP ${resp.status} ${resp.statusText || 'Hata'}`,
                detail: `${method} ${cleanPath}${serverErr ? `\nYanıt: ${serverErr}` : ''}`,
              });
            }
          }
          return resp;
        } catch (err) {
          const errName = err instanceof Error ? err.name : '';
          const errMsg = err instanceof Error ? err.message : String(err);
          const isBenignNet = isBenignFallbackRequest(method, reqUrl);
          if (!isBenignNet && (errName !== 'AbortError' || reqUrl.includes('workers.dev') || reqUrl.includes('inonu.edu.tr'))) {
            reportAppError({
              category: 'network',
              source: 'Ağ / Fetch',
              action: errName === 'AbortError' ? `${method} Zaman Aşımı` : `${method} Bağlantı Hatası`,
              url: reqUrl,
              message: errMsg || 'Ağ isteği başarısız oldu',
              detail: `${method} ${sanitizeUrl(reqUrl)}`,
            });
          }
          throw err;
        }
      };

      const desc = Object.getOwnPropertyDescriptor(window, 'fetch');
      if (!desc || (desc.writable && !desc.get)) {
        window.fetch = wrappedFetch;
      } else if (desc.configurable) {
        Object.defineProperty(window, 'fetch', {
          value: wrappedFetch,
          writable: true,
          configurable: true,
        });
      }
    }
  } catch {
    // Ignore read-only window.fetch environments; explicit API error hooks still log everything
  }

  // 4) Intercept XMLHttpRequest failures (used by PDF uploads to Cloudflare Worker)
  try {
    if (typeof XMLHttpRequest !== 'undefined') {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (
        this: XMLHttpRequest & { __errMonMeta?: { method: string; url: string } },
        method: string,
        url: string | URL,
        ...rest: unknown[]
      ) {
        this.__errMonMeta = { method: String(method || 'GET').toUpperCase(), url: String(url || '') };
        return origOpen.apply(this, [method, url, ...rest] as Parameters<typeof origOpen>);
      };
      XMLHttpRequest.prototype.send = function (
        this: XMLHttpRequest & { __errMonMeta?: { method: string; url: string } },
        ...args: Parameters<typeof origSend>
      ) {
        const meta = this.__errMonMeta;
        const logXhrErr = (kind: string, status?: number) => {
          if (!meta) return;
          if (isBenignFallbackRequest(meta.method, meta.url, status)) return;
          const rawResp = (() => {
            try {
              return typeof this.responseText === 'string' ? this.responseText.trim().slice(0, 260) : '';
            } catch {
              return '';
            }
          })();
          let msg = rawResp || kind;
          try {
            if (rawResp.startsWith('{')) {
              const j = JSON.parse(rawResp) as { error?: string; message?: string };
              if (j.error || j.message) msg = j.error || j.message || msg;
            }
          } catch {
            // keep raw
          }
          reportAppError({
            source: 'XHR / Yükleme',
            action: meta.url.includes('workers.dev') || meta.url.includes('pdf') ? 'PDF Yükleme Hatası' : `${meta.method} XHR Hatası`,
            status,
            url: meta.url,
            message: msg,
            detail: `${meta.method} ${sanitizeUrl(meta.url)}${status ? ` (HTTP ${status})` : ''}`,
          });
        };
        this.addEventListener('error', () => logXhrErr('Ağ bağlantısı kesildi (XHR error)'));
        this.addEventListener('timeout', () => logXhrErr('İstek zaman aşımına uğradı (XHR timeout)'));
        this.addEventListener('load', () => {
          if (this.status >= 400) {
            logXhrErr(`HTTP ${this.status}`, this.status);
          }
        });
        return origSend.apply(this, args);
      };
    }
  } catch {
    // ignore XHR prototype restrictions
  }

  // 5) Intercept console.error and operational console.warn
  try {
    const origError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      origError(...args);
      const text = args.map((a) => sanitizeText(a, 240)).filter(Boolean).join(' ');
      if (text) {
        reportAppError({
          source: 'Konsol (Error)',
          action: 'Sistem Konsol Hatası',
          message: text,
        });
      }
    };

    const origWarn = console.warn.bind(console);
    console.warn = (...args: unknown[]) => {
      origWarn(...args);
      const text = args.map((a) => sanitizeText(a, 240)).filter(Boolean).join(' ');
      const low = text.toLowerCase();
      if (
        text &&
        (low.includes('quota') ||
          low.includes('resource-exhausted') ||
          low.includes('cloudflare store') ||
          low.includes('firestore') ||
          low.includes('firebase') ||
          low.includes('permission') ||
          low.includes('429') ||
          low.includes('pdf') ||
          low.includes('failed'))
      ) {
        reportAppError({
          severity: 'warn',
          source: 'Konsol (Uyarı)',
          action: 'Sistem Uyarısı',
          message: text,
        });
      }
    };
  } catch {
    // ignore console wrapper restrictions
  }
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CATEGORY_META: Record<
  ErrorCategory,
  { tr: string; en: string; pillClass: string }
> = {
  quota: {
    tr: 'Kota / Limit',
    en: 'Quota / Limit',
    pillClass: 'bg-rose-500/18 text-rose-700 dark:text-rose-300 border border-rose-500/30',
  },
  pdf: {
    tr: 'PDF',
    en: 'PDF',
    pillClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/25',
  },
  announcement: {
    tr: 'Duyuru',
    en: 'Announcement',
    pillClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/25',
  },
  cloud: {
    tr: 'Bulut / API',
    en: 'Cloud / API',
    pillClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25',
  },
  network: {
    tr: 'Ağ / Bağlantı',
    en: 'Network',
    pillClass: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border border-orange-500/25',
  },
  system: {
    tr: 'Sistem',
    en: 'System',
    pillClass: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border border-slate-500/25',
  },
};

export function syncAdminErrorHubBadge(): void {
  const badge = document.getElementById('countHubErrorLogs');
  if (!badge) return;
  const summary = getErrorSummary();
  const isEn = getBridge()?.getState().lang === 'en';
  if (summary.total === 0) {
    badge.textContent = isEn ? 'Clean' : 'Temiz';
    badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shrink-0';
  } else if (summary.quotaCount > 0) {
    badge.textContent = isEn ? `${summary.total} • QUOTA` : `${summary.total} • KOTA`;
    badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-700 dark:text-rose-300 tabular-nums shrink-0 animate-pulse';
  } else {
    badge.textContent = `${summary.total}`;
    badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 tabular-nums shrink-0';
  }
}

export function renderAdminErrorLogsPane(): void {
  const summaryEl = document.getElementById('adminErrorSummaryStrip');
  const filtersEl = document.getElementById('adminErrorFilterChips');
  const listEl = document.getElementById('adminErrorLogsList');
  if (!summaryEl || !filtersEl || !listEl) return;

  const isEn = getBridge()?.getState().lang === 'en';
  const summary = getErrorSummary();
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  // 1) Status Summary Strip
  summaryEl.innerHTML = `
    <div class="grid grid-cols-3 gap-2">
      <div class="rounded-2xl px-2.5 py-2 bg-slate-500/8 dark:bg-white/[0.04] border border-slate-200/50 dark:border-white/10">
        <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Total' : 'Toplam Hata'}</span>
        <span class="block text-base font-extrabold tabular-nums mt-0.5 ${summary.total > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}">${summary.total}</span>
      </div>
      <div class="rounded-2xl px-2.5 py-2 bg-slate-500/8 dark:bg-white/[0.04] border border-slate-200/50 dark:border-white/10">
        <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Quota' : 'Kota Durumu'}</span>
        <span class="block text-xs font-extrabold mt-1 truncate ${summary.quotaCount > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}">${summary.quotaCount > 0 ? (isEn ? `Limit (${summary.quotaCount})` : `Doldu (${summary.quotaCount})`) : (isEn ? 'Normal' : 'Normal')}</span>
      </div>
      <div class="rounded-2xl px-2.5 py-2 bg-slate-500/8 dark:bg-white/[0.04] border border-slate-200/50 dark:border-white/10">
        <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">${isEn ? 'Network' : 'Bağlantı'}</span>
        <span class="block text-xs font-extrabold mt-1 truncate ${isOnline ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}">${isOnline ? (isEn ? 'Online' : 'Çevrimiçi') : (isEn ? 'Offline' : 'Çevrimdışı')}</span>
      </div>
    </div>
  `;

  // 2) Filter Chips
  const chipOrder: Array<{ key: 'all' | ErrorCategory; label: string; count: number }> = [
    { key: 'all', label: isEn ? 'All' : 'Tümü', count: summary.total },
    { key: 'quota', label: isEn ? 'Quota' : 'Kota / Limit', count: summary.byCategory.quota },
    { key: 'pdf', label: 'PDF', count: summary.byCategory.pdf },
    { key: 'announcement', label: isEn ? 'Announcements' : 'Duyuru', count: summary.byCategory.announcement },
    { key: 'cloud', label: isEn ? 'Cloud / API' : 'Bulut / API', count: summary.byCategory.cloud },
    { key: 'network', label: isEn ? 'Network' : 'Ağ', count: summary.byCategory.network },
    { key: 'system', label: isEn ? 'System' : 'Sistem', count: summary.byCategory.system },
  ];

  filtersEl.innerHTML = chipOrder
    .map((c) => {
      const active = activeCategoryFilter === c.key;
      return `<button type="button" data-err-cat="${c.key}" class="ios-press text-[11px] px-2.5 py-1 rounded-full shrink-0 transition tabular-nums ${
        active
          ? 'bg-blue-600 text-white font-bold shadow-xs'
          : 'bg-slate-500/10 hover:bg-slate-500/15 text-slate-700 dark:text-slate-300 font-semibold'
      }">${escapeHtml(c.label)} (${c.count})</button>`;
    })
    .join('');

  filtersEl.querySelectorAll<HTMLButtonElement>('[data-err-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-err-cat') as 'all' | ErrorCategory;
      if (cat && cat !== activeCategoryFilter) {
        getBridge()?.triggerHaptic('selection');
        activeCategoryFilter = cat;
        renderAdminErrorLogsPane();
      }
    });
  });

  // 3) Filtered List
  const q = activeSearchQuery.trim().toLocaleLowerCase('tr-TR');
  const filtered = entries.filter((e) => {
    if (activeCategoryFilter !== 'all' && e.category !== activeCategoryFilter) return false;
    if (q) {
      const hay = `${e.action} ${e.source} ${e.message} ${e.code || ''} ${e.status || ''} ${e.url || ''} ${e.detail || ''} ${e.hintTr || ''}`.toLocaleLowerCase('tr-TR');
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="admin-glass-section p-5 text-center space-y-1.5">
        <div class="w-10 h-10 mx-auto rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2.3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
        </div>
        <p class="text-xs font-bold text-slate-800 dark:text-slate-100">${
          entries.length === 0
            ? isEn ? 'No errors recorded' : 'Kayıtlı hata yok'
            : isEn ? 'No matching errors in this filter' : 'Bu filtrede hata kaydı bulunamadı'
        }</p>
        <p class="text-[11px] text-slate-500 dark:text-slate-400">${
          entries.length === 0
            ? isEn ? 'Quota, PDF, announcement & network errors appear here automatically (stored locally).' : 'Kota, PDF, duyuru ve ağ hataları oluştuğunda cihazda yerel olarak burada görünür.'
            : ''
        }</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((e) => {
      const meta = CATEGORY_META[e.category] || CATEGORY_META.system;
      const isExpanded = expandedIds.has(e.id);
      const hint = isEn ? e.hintEn : e.hintTr;
      const hasExtra = Boolean(e.url || e.detail || e.code);
      return `
        <div class="admin-glass-section p-3 space-y-1.5 ${e.category === 'quota' ? 'border-rose-500/40' : ''}">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-1.5 flex-wrap min-w-0">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${meta.pillClass}">${escapeHtml(isEn ? meta.en : meta.tr)}</span>
              ${e.status ? `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-500/12 text-slate-700 dark:text-slate-200 tabular-nums">HTTP ${e.status}</span>` : ''}
              ${e.count > 1 ? `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 tabular-nums">×${e.count}</span>` : ''}
            </div>
            <span class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums shrink-0">${escapeHtml(formatTs(e.ts))}</span>
          </div>
          <div class="text-xs font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(e.action)}</div>
          ${hint ? `<p class="text-[11px] font-medium text-slate-600 dark:text-slate-300 leading-snug">${escapeHtml(hint)}</p>` : ''}
          <div class="rounded-xl px-2.5 py-1.5 bg-slate-900/[0.04] dark:bg-black/25 border border-slate-200/50 dark:border-white/10 font-mono text-[10.5px] text-rose-700 dark:text-rose-300 break-words select-text">${escapeHtml(e.message)}</div>
          ${
            hasExtra
              ? `<div class="pt-0.5">
                  <button type="button" data-err-toggle="${e.id}" class="text-[10.5px] font-bold text-blue-600 dark:text-blue-400 hover:underline">
                    ${isExpanded ? (isEn ? 'Hide details' : 'Detayı gizle') : (isEn ? 'Show technical details' : 'Teknik detayı göster')}
                  </button>
                  ${
                    isExpanded
                      ? `<div class="mt-1.5 rounded-xl p-2 bg-slate-900/[0.04] dark:bg-black/30 font-mono text-[10px] text-slate-600 dark:text-slate-300 space-y-1 break-all select-text">
                          <div><strong>Kaynak:</strong> ${escapeHtml(e.source)}</div>
                          ${e.code ? `<div><strong>Kod:</strong> ${escapeHtml(e.code)}</div>` : ''}
                          ${e.url ? `<div><strong>URL:</strong> ${escapeHtml(e.url)}</div>` : ''}
                          ${e.detail ? `<pre class="whitespace-pre-wrap font-mono text-[10px] opacity-90">${escapeHtml(e.detail)}</pre>` : ''}
                        </div>`
                      : ''
                  }
                </div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll<HTMLButtonElement>('[data-err-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-err-toggle') || '';
      if (!id) return;
      if (expandedIds.has(id)) expandedIds.delete(id);
      else expandedIds.add(id);
      renderAdminErrorLogsPane();
    });
  });
}

export function initAdminErrorLogsUI(): void {
  if (adminUiInitialized) return;
  const searchInput = document.getElementById('adminErrorSearchInput') as HTMLInputElement | null;
  const copyBtn = document.getElementById('btnAdminCopyErrorLogs');
  const clearBtn = document.getElementById('btnAdminClearErrorLogs');
  if (!searchInput && !copyBtn && !clearBtn) return;
  adminUiInitialized = true;

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      activeSearchQuery = searchInput.value;
      renderAdminErrorLogsPane();
    });
  }

  copyBtn?.addEventListener('click', async () => {
    const text = formatErrorLogsReport();
    const isEn = getBridge()?.getState().lang === 'en';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(isEn ? 'Error report copied.' : 'Hata raporu kopyalandı.');
    } catch {
      getBridge()?.showToast(isEn ? 'Could not copy report.' : 'Rapor kopyalanamadı.');
    }
  });

  clearBtn?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    clearErrorLogs();
    const isEn = getBridge()?.getState().lang === 'en';
    getBridge()?.showToast(isEn ? 'Error logs cleared.' : 'Hata kayıtları temizlendi.');
  });

  window.addEventListener('inonu-admin-tab-changed', (ev: Event) => {
    const tabKey = (ev as CustomEvent<{ tabKey?: string }>).detail?.tabKey;
    if (tabKey === 'error-logs') {
      renderAdminErrorLogsPane();
    } else if (tabKey === 'hub') {
      syncAdminErrorHubBadge();
    }
  });

  window.addEventListener('online', () => {
    const pane = document.getElementById('adminPaneErrorLogs');
    if (pane && !pane.classList.contains('hidden')) renderAdminErrorLogsPane();
  });
  window.addEventListener('offline', () => {
    const pane = document.getElementById('adminPaneErrorLogs');
    if (pane && !pane.classList.contains('hidden')) renderAdminErrorLogsPane();
  });

  syncAdminErrorHubBadge();
}

export function initErrorMonitor(): void {
  if (initialized) return;
  initialized = true;
  loadFromStorage();
  installGlobalInterceptors();

  window.__INONU_ERRORS__ = {
    report: reportAppError,
    getAll: getErrorLogs,
    clear: clearErrorLogs,
    getSummary: getErrorSummary,
    formatReportText: formatErrorLogsReport,
    renderAdminPane: renderAdminErrorLogsPane,
    syncHubBadge: syncAdminErrorHubBadge,
  };
}
