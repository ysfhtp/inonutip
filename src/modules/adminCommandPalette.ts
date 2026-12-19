import { getBridge, type AdminStudentRecord } from './bridge.ts';
import { getLiveStore } from './liveStore.ts';
import {
  refreshAdminAnalytics,
  type AppVisitorDoc,
  type VisitorAnalyticsSummary,
} from './presenceAnalytics.ts';
import { renderRevealableStudentIdHtml } from './adminBiometricAndLock.ts';

interface RecentJumpItem {
  id: string;
  label: string;
  sub: string;
  kind: 'tab' | 'student' | 'action';
  target: string;
  ts: number;
}

interface CommandMenuEntry {
  id: string;
  tabKey?: string;
  action?: 'urgent-ann' | 'cancel-today' | 'suspicious' | 'add-student';
  titleTr: string;
  titleEn: string;
  subTr: string;
  subEn: string;
  keywords: string;
  tone: 'accent' | 'amber' | 'rose' | 'emerald' | 'violet' | 'neutral';
  superAdminOnly?: boolean;
}

const LS_RECENT_JUMPS = 'inonu_admin_cmd_recent_v1';

const ADMIN_MENUS: CommandMenuEntry[] = [
  {
    id: 'cmd_announcements',
    tabKey: 'announcements',
    titleTr: 'Duyurular',
    titleEn: 'Announcements',
    subTr: 'Duyuru yayınla, düzenle, toplu yönet',
    subEn: 'Publish, edit, and bulk manage announcements',
    keywords: 'duyuru announcement bildirim notice ilan yayinla',
    tone: 'accent',
  },
  {
    id: 'cmd_cancellations',
    tabKey: 'cancellations',
    titleTr: 'Ders İptali',
    titleEn: 'Cancellations',
    subTr: 'Ders iptal et veya iptalleri geri al',
    subEn: 'Cancel or restore lessons',
    keywords: 'ders iptal cancel cancellation geri al',
    tone: 'rose',
  },
  {
    id: 'cmd_materials',
    tabKey: 'materials',
    titleTr: "Ders PDF'leri",
    titleEn: 'Lesson PDFs',
    subTr: 'Slayt ve PDF materyallerini yönet',
    subEn: 'Manage slides and PDF materials',
    keywords: 'pdf slayt materyal dosya yukle material ders notu',
    tone: 'rose',
  },
  {
    id: 'cmd_exams',
    tabKey: 'exams',
    titleTr: 'Sınav Geri Sayımı',
    titleEn: 'Exam Countdowns',
    subTr: 'Kurul ve sınav tarihlerini düzenle',
    subEn: 'Manage committee and exam countdowns',
    keywords: 'sinav exam kurul komite geri sayim tarih countdown',
    tone: 'amber',
  },
  {
    id: 'cmd_students',
    tabKey: 'students',
    titleTr: 'Öğrenci Ayarları & Ekleme',
    titleEn: 'Student Settings & Add',
    subTr: 'Öğrenci listesi, grup, TR/EN ve yeni kayıt',
    subEn: 'Student roster, groups, TR/EN and new enrollment',
    keywords: 'ogrenci student numara isim kayit ekle grup mbu lab liste roster',
    tone: 'accent',
    superAdminOnly: true,
  },
  {
    id: 'cmd_analytics',
    tabKey: 'extras-analytics',
    titleTr: 'Aktif & Geçmiş Oturumlar',
    titleEn: 'Active & Past Sessions',
    subTr: 'Çevrimiçi cihazlar, IP, konum ve şüpheli girişler',
    subEn: 'Online devices, IP, location and suspicious attempts',
    keywords: 'aktif oturum session ziyaretci ip cihaz konum harita online analytics',
    tone: 'emerald',
    superAdminOnly: true,
  },
  {
    id: 'cmd_suspicious',
    action: 'suspicious',
    titleTr: 'Şüpheli Giriş Denemeleri',
    titleEn: 'Suspicious Login Attempts',
    subTr: 'Oturumlarda sadece şüpheli/hatalı denemeleri aç',
    subEn: 'Open suspicious failed attempts in Sessions',
    keywords: 'supheli hatali giris guvenlik security brute force saldiri uyari',
    tone: 'rose',
    superAdminOnly: true,
  },
  {
    id: 'cmd_feedback',
    tabKey: 'extras-feedback',
    titleTr: 'Temsilciye İlet (Geri Bildirim)',
    titleEn: 'Anonymous Feedback',
    subTr: 'Öğrencilerden gelen anonim mesajları yanıtla',
    subEn: 'Review and reply to anonymous student messages',
    keywords: 'temsilci ilet geri bildirim feedback mesaj sikayet istek anonim',
    tone: 'violet',
  },
  {
    id: 'cmd_polls',
    tabKey: 'extras-polls',
    titleTr: 'Canlı Anketler',
    titleEn: 'Live Polls',
    subTr: 'Anket oluştur ve sonuçları izle',
    subEn: 'Create polls and monitor results',
    keywords: 'anket poll oylama secenek canli',
    tone: 'accent',
  },
  {
    id: 'cmd_overrides',
    tabKey: 'extras-overrides',
    titleTr: 'Saat / Amfi Değişikliği',
    titleEn: 'Lesson Overrides',
    subTr: 'Ders saati, amfi, gün veya hoca değişikliği',
    subEn: 'Change lesson time, hall, day or instructor',
    keywords: 'saat amfi derslik hoca degisiklik override tasi',
    tone: 'amber',
  },
  {
    id: 'cmd_extra_lessons',
    tabKey: 'extras-extra-lessons',
    titleTr: 'Ek / Telafi Ders',
    titleEn: 'Extra / Makeup Lessons',
    subTr: 'Programa ek veya telafi dersi ekle',
    subEn: 'Add extra or makeup lessons',
    keywords: 'ek ders telafi extra makeup ders ekle',
    tone: 'emerald',
  },
  {
    id: 'cmd_banner',
    tabKey: 'extras-banner',
    titleTr: 'Acil / Bakım Bannerı',
    titleEn: 'Emergency Banner',
    subTr: 'Ana ekran üst duyuru şeridi',
    subEn: 'Top announcement banner on main screen',
    keywords: 'banner acil serit ust bildirim emergency',
    tone: 'amber',
    superAdminOnly: true,
  },
  {
    id: 'cmd_program_admins',
    tabKey: 'extras-program-admins',
    titleTr: 'Admin Ayarları (TR & EN)',
    titleEn: 'TR & EN Admin Settings',
    subTr: 'Program admini ata ve yetkileri düzenle',
    subEn: 'Assign program admins and permissions',
    keywords: 'admin yetki program tr en temsilci sifre',
    tone: 'violet',
    superAdminOnly: true,
  },
  {
    id: 'cmd_audit',
    tabKey: 'extras-audit',
    titleTr: 'İşlem Geçmişi & Excel',
    titleEn: 'Audit Log & Export',
    subTr: 'Yönetici işlem kayıtları ve dışa aktarım',
    subEn: 'Admin audit logs and exports',
    keywords: 'islem gecmisi audit log excel csv disa aktar',
    tone: 'neutral',
    superAdminOnly: true,
  },
  {
    id: 'cmd_site_settings',
    tabKey: 'site-settings',
    titleTr: 'Site Ayarları',
    titleEn: 'Site Settings',
    subTr: 'Bakım modu, site kilidi, şifre ve GitHub yayını',
    subEn: 'Maintenance mode, site lock, password & publish',
    keywords: 'site ayar bakim maintenance kilit lock sifre password github gist yayin',
    tone: 'accent',
    superAdminOnly: true,
  },
  {
    id: 'cmd_error_logs',
    tabKey: 'error-logs',
    titleTr: 'Kota & Hata Kayıtları',
    titleEn: 'Quota & Error Logs',
    subTr: 'Canlı Firestore kotası ve sistem hataları',
    subEn: 'Live Firestore quota and error logs',
    keywords: 'kota quota hata error log firestore limit',
    tone: 'rose',
    superAdminOnly: true,
  },
  {
    id: 'cmd_quick_urgent',
    action: 'urgent-ann',
    titleTr: 'Hızlı: Acil Duyuru Oluştur',
    titleEn: 'Quick: New Urgent Announcement',
    subTr: 'Acil duyuru formunu hemen aç',
    subEn: 'Jump directly to urgent announcement form',
    keywords: 'acil duyuru hizli yeni olustur urgent',
    tone: 'rose',
  },
  {
    id: 'cmd_quick_cancel',
    action: 'cancel-today',
    titleTr: 'Hızlı: Bugünkü Dersi İptal Et',
    titleEn: 'Quick: Cancel Today Lesson',
    subTr: 'Bugünün ders iptal listesini hemen aç',
    subEn: 'Jump directly to today cancellation list',
    keywords: 'bugun iptal hizli ders cancel today',
    tone: 'rose',
  },
];

let initialized = false;
let isOpen = false;
let query = '';
let selectedIndex = 0;
let cachedAnalytics: VisitorAnalyticsSummary | null = null;
let analyticsLoading = false;
let closeAnimTimer: number | null = null;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeTr(s: string): string {
  return String(s || '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesAllTokens(hayNorm: string, tokens: string[]): boolean {
  if (!tokens.length) return false;
  return tokens.every((tok) => hayNorm.includes(tok));
}

function isMaskedFallbackName(name: string): boolean {
  const s = String(name || '').trim();
  if (!s) return true;
  return /[•*]/.test(s) || /^DÖNEM I ÖĞRENCİSİ|^KAYITLI ÖĞRENCİ|^ÖĞRENCİ\b/i.test(s);
}

function formatRelativeTime(ms: number, isEn: boolean): string {
  if (!ms || ms <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return isEn ? 'Just now' : 'Az önce';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return isEn ? `${min}m ago` : `${min} dk önce`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return isEn ? `${hr}h ago` : `${hr} sa önce`;
  const d = Math.floor(hr / 24);
  return isEn ? `${d}d ago` : `${d} gün önce`;
}

function readRecentJumps(): RecentJumpItem[] {
  try {
    const raw = localStorage.getItem(LS_RECENT_JUMPS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
  } catch {
    return [];
  }
}

function pushRecentJump(item: Omit<RecentJumpItem, 'ts'>): void {
  const list = readRecentJumps().filter((x) => x.id !== item.id);
  list.unshift({ ...item, ts: Date.now() });
  try {
    localStorage.setItem(LS_RECENT_JUMPS, JSON.stringify(list.slice(0, 5)));
  } catch {
    // ignore
  }
}

function removeRecentJump(id: string): void {
  const next = readRecentJumps().filter((x) => x.id !== id);
  try {
    localStorage.setItem(LS_RECENT_JUMPS, JSON.stringify(next));
  } catch {
    // ignore
  }
}

function clearRecentJumps(): void {
  try {
    localStorage.removeItem(LS_RECENT_JUMPS);
  } catch {
    // ignore
  }
}

function hasAnyAdminRole(): boolean {
  const b = getBridge();
  return Boolean(b?.isAdmin() || b?.isProgramAdmin?.() || b?.isAssistant?.());
}

function canAccessMenu(entry: CommandMenuEntry): boolean {
  const b = getBridge();
  if (!b) return false;
  if (entry.superAdminOnly && !b.isAdmin()) return false;
  if (entry.tabKey) {
    return Boolean(b.canAccessAdminTab ? b.canAccessAdminTab(entry.tabKey) : b.isAdmin());
  }
  if (entry.action === 'urgent-ann') {
    return Boolean(b.canAccessAdminTab ? b.canAccessAdminTab('announcements') : b.isAdmin());
  }
  if (entry.action === 'cancel-today') {
    return Boolean(b.canAccessAdminTab ? b.canAccessAdminTab('cancellations') : b.isAdmin());
  }
  if (entry.action === 'suspicious' || entry.action === 'add-student') {
    return b.isAdmin();
  }
  return true;
}

function buildVisitorNameLookup(visitors: AppVisitorDoc[]): {
  byHash: Map<string, string>;
  byLast4: Map<string, string>;
} {
  const byHash = new Map<string, string>();
  const byLast4 = new Map<string, string>();
  const register = (hash: string, last4: string, name: string) => {
    const cleanName = String(name || '').trim().toLocaleUpperCase('tr-TR');
    if (!cleanName || isMaskedFallbackName(cleanName)) return;
    if (hash && !byHash.has(hash)) byHash.set(hash, cleanName);
    if (last4 && /^\d{4}$/.test(last4) && !byLast4.has(last4)) byLast4.set(last4, cleanName);
  };
  visitors.forEach((v) => {
    register(String(v.studentHash || ''), String(v.last4 || ''), v.studentName || '');
    (v.recentLogins || []).forEach((l) => {
      const l4 = String(l.maskedId || '').replace(/\D+/g, '').slice(-4);
      register(String(l.studentHash || ''), l4, l.studentName || '');
    });
  });
  return { byHash, byLast4 };
}

function resolveStudentDisplayName(
  st: AdminStudentRecord,
  visitor: AppVisitorDoc | null,
  lookup: { byHash: Map<string, string>; byLast4: Map<string, string> }
): string {
  const raw = String(st.name || '').trim().toLocaleUpperCase('tr-TR');
  if (raw && !isMaskedFallbackName(raw)) return raw;
  const fromVisitor = String(visitor?.studentName || '').trim().toLocaleUpperCase('tr-TR');
  if (fromVisitor && !isMaskedFallbackName(fromVisitor)) return fromVisitor;
  if (st.authHash && lookup.byHash.has(st.authHash)) {
    return lookup.byHash.get(st.authHash)!;
  }
  const l4 = String(st.last4 || (st.studentId || '').slice(-4)).replace(/\D+/g, '').slice(-4);
  if (l4 && lookup.byLast4.has(l4)) {
    return lookup.byLast4.get(l4)!;
  }
  return raw || (l4 ? `Öğrenci (${l4})` : 'Öğrenci');
}

function findVisitorForStudent(
  st: AdminStudentRecord,
  visitors: AppVisitorDoc[]
): AppVisitorDoc | null {
  if (!visitors.length) return null;
  const stHash = String(st.authHash || '').trim();
  const stLast4 = String(st.last4 || (st.studentId || '').slice(-4)).trim();
  const stNameNorm = isMaskedFallbackName(st.name || '') ? '' : normalizeTr(st.name || '');

  const matches = visitors.filter((v) => {
    if (stHash && v.studentHash && v.studentHash === stHash) return true;
    if (stHash && (v.recentLogins || []).some((l) => l.studentHash === stHash)) return true;
    if (stLast4 && v.last4 && v.last4 === stLast4) {
      if (!stNameNorm || !v.studentName) return true;
      return normalizeTr(v.studentName) === stNameNorm;
    }
    return false;
  });
  if (!matches.length) return null;
  matches.sort((a, b) => {
    if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
    return (b.lastSeenAtMs || 0) - (a.lastSeenAtMs || 0);
  });
  return matches[0];
}

function toneIconClasses(tone: CommandMenuEntry['tone']): string {
  switch (tone) {
    case 'rose':
      return 'bg-rose-500/14 text-rose-600 dark:text-rose-400';
    case 'amber':
      return 'bg-amber-500/14 text-amber-600 dark:text-amber-300';
    case 'emerald':
      return 'bg-emerald-500/14 text-emerald-600 dark:text-emerald-400';
    case 'violet':
      return 'bg-violet-500/14 text-violet-600 dark:text-violet-400';
    case 'neutral':
      return 'bg-slate-500/12 text-slate-600 dark:text-slate-300';
    default:
      return 'admin-cmd-accent-soft';
  }
}

function ensureAdminOpenAndSwitch(tabKey: string): void {
  const b = getBridge();
  if (!b) return;
  const modalEl = document.getElementById('adminModal');
  if (!modalEl || modalEl.classList.contains('hidden')) {
    b.openAdminModal(tabKey);
  } else {
    b.switchAdminTab(tabKey, true);
  }
}

function injectAdminTriggers(): void {
  // 1) Compact search icon button in Admin Modal Header (next to Refresh & Close)
  const refreshBtn = document.getElementById('btnAdminRefreshAll');
  if (refreshBtn && refreshBtn.parentElement && !document.getElementById('btnAdminOpenCommandBar')) {
    const btn = document.createElement('button');
    btn.id = 'btnAdminOpenCommandBar';
    btn.type = 'button';
    btn.className =
      'admin-cmd-header-btn ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 flex items-center justify-center transition';
    btn.setAttribute('aria-label', 'Hızlı Ara / Komut Çubuğu');
    btn.title = 'Hızlı Ara (⌘K / Ctrl+K)';
    btn.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-5.2-5.2m1.7-4.3a6 6 0 11-12 0 6 6 0 0112 0z"/></svg>`;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.blur();
      if (isOpen) closeAdminCommandPalette();
      else openAdminCommandPalette();
    });
    refreshBtn.parentElement.insertBefore(btn, refreshBtn);
  }

  // 2) Sleek iOS Settings-style Search Pill at top of Admin Hub
  const hubPane = document.getElementById('adminPaneHub');
  if (hubPane && !document.getElementById('btnAdminHubCommandTrigger')) {
    const trigger = document.createElement('button');
    trigger.id = 'btnAdminHubCommandTrigger';
    trigger.type = 'button';
    trigger.className =
      'admin-cmd-hub-trigger ios-press w-full admin-glass-section rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left transition';
    trigger.innerHTML = `
      <span class="flex items-center gap-2.5 min-w-0">
        <svg class="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-5.2-5.2m1.7-4.3a6 6 0 11-12 0 6 6 0 0112 0z"/></svg>
        <span id="lblAdminHubCmdPlaceholder" class="text-xs sm:text-[13px] font-medium text-slate-500 dark:text-slate-400 truncate">Hızlı ara: öğrenci adı, no, duyuru, PDF veya ayar...</span>
      </span>
      <kbd class="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md bg-slate-500/12 text-[10px] font-bold text-slate-500 dark:text-slate-400 shrink-0 font-mono">⌘K</kbd>
    `;
    trigger.addEventListener('click', () => {
      openAdminCommandPalette();
    });
    const suspBanner = document.getElementById('adminHubSuspiciousBanner');
    if (suspBanner && suspBanner.parentElement === hubPane) {
      suspBanner.insertAdjacentElement('afterend', trigger);
    } else {
      hubPane.prepend(trigger);
    }
  }
}

function buildInlinePanelDom(): HTMLElement | null {
  const existing = document.getElementById('adminCommandOverlay');
  const stage = document.getElementById('adminModalBodyStage');
  if (!stage) return existing;

  if (existing) {
    if (existing.parentElement !== stage) {
      stage.appendChild(existing);
    }
    return existing;
  }

  const panel = document.createElement('div');
  panel.id = 'adminCommandOverlay';
  panel.className = 'admin-cmd-inline-panel hidden';
  panel.setAttribute('aria-hidden', 'true');
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Yönetici Hızlı Arama');
  panel.innerHTML = `
    <div class="admin-cmd-top-bar">
      <div class="admin-cmd-search-field">
        <svg class="admin-cmd-search-icon w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-5.2-5.2m1.7-4.3a6 6 0 11-12 0 6 6 0 0112 0z"/></svg>
        <input
          id="adminCommandInput"
          type="text"
          autocomplete="off"
          spellcheck="false"
          data-lpignore="true"
          data-1p-ignore="true"
          data-bwignore="true"
          placeholder="Öğrenci adı, no, duyuru, PDF veya menü..."
          class="flex-1 min-w-0 bg-transparent text-xs sm:text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
        />
        <button id="btnAdminCommandClear" type="button" class="hidden ios-press w-5 h-5 rounded-full bg-slate-500/20 hover:bg-slate-500/30 text-[10px] font-bold text-slate-600 dark:text-slate-200 flex items-center justify-center shrink-0 transition" aria-label="Temizle">✕</button>
      </div>
      <button id="btnAdminCommandClose" type="button" class="admin-cmd-cancel-btn ios-press px-3 py-1.5 rounded-full text-xs font-bold shrink-0 transition">Vazgeç</button>
    </div>
    <div id="adminCommandResults" class="admin-cmd-results flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3.5"></div>
  `;
  stage.appendChild(panel);

  const inp = panel.querySelector<HTMLInputElement>('#adminCommandInput')!;
  const clearBtn = panel.querySelector<HTMLButtonElement>('#btnAdminCommandClear')!;
  const closeBtn = panel.querySelector<HTMLButtonElement>('#btnAdminCommandClose')!;
  const resultsEl = panel.querySelector<HTMLElement>('#adminCommandResults')!;

  closeBtn.addEventListener('click', () => closeAdminCommandPalette());
  clearBtn.addEventListener('click', () => {
    query = '';
    selectedIndex = 0;
    inp.value = '';
    clearBtn.classList.add('hidden');
    renderCommandResults();
  });

  inp.addEventListener('input', () => {
    query = inp.value;
    selectedIndex = 0;
    clearBtn.classList.toggle('hidden', !query.trim());
    renderCommandResults();
  });

  inp.addEventListener('keydown', (e) => {
    const items = Array.from(resultsEl.querySelectorAll<HTMLElement>('[data-cmd-row]'));
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAdminCommandPalette();
      return;
    }
    if (e.key === 'ArrowDown' && items.length > 0) {
      e.preventDefault();
      selectedIndex = (selectedIndex + 1) % items.length;
      syncSelectedRowHighlight(items);
      return;
    }
    if (e.key === 'ArrowUp' && items.length > 0) {
      e.preventDefault();
      selectedIndex = (selectedIndex - 1 + items.length) % items.length;
      syncSelectedRowHighlight(items);
      return;
    }
    if (e.key === 'Enter' && items.length > 0) {
      e.preventDefault();
      const active = items[Math.min(selectedIndex, items.length - 1)];
      if (active) active.click();
    }
  });

  // Inline roster unlock form submit (only shown if legacy session lacks adminSecret)
  resultsEl.addEventListener('submit', async (e) => {
    const form = (e.target as HTMLElement | null)?.closest<HTMLFormElement>('#adminCmdInlineUnlockForm');
    if (!form) return;
    e.preventDefault();
    const pwdInp = form.querySelector<HTMLInputElement>('#adminCmdInlineUnlockPwd');
    const submitBtn = form.querySelector<HTMLButtonElement>('#btnAdminCmdInlineUnlock');
    const pwd = pwdInp?.value || '';
    const authApi = (window as unknown as {
      __INONU_AUTH__?: {
        verifyAndUnlockAdmin?: (p: string) => Promise<{ ok: boolean; writeSecret: string }>;
      };
    }).__INONU_AUTH__;
    if (!pwd || !authApi?.verifyAndUnlockAdmin) return;
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await authApi.verifyAndUnlockAdmin(pwd);
      if (!res?.ok || !res.writeSecret) {
        getBridge()?.showToast('Yönetici şifresi hatalı.');
        if (pwdInp) {
          pwdInp.value = '';
          pwdInp.focus();
        }
        return;
      }
      try {
        const key = 'inonu_tip_d1_ios_v3_authSession';
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            localStorage.setItem(key, JSON.stringify({ ...parsed, adminSecret: res.writeSecret }));
          }
        }
      } catch {
        // ignore
      }
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast('Öğrenci isimleri açıldı.');
      document.getElementById('btnAdminRefreshAll')?.click();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Delegated click handler inside results
  resultsEl.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    if (target.closest('#adminCmdInlineUnlockForm')) return;
    if (target.closest('[data-reveal-student-id="1"]')) return;

    const clearRecentBtn = target.closest<HTMLElement>('[data-cmd-clear-recent]');
    if (clearRecentBtn) {
      e.preventDefault();
      e.stopPropagation();
      clearRecentJumps();
      getBridge()?.triggerHaptic('selection');
      renderCommandResults();
      return;
    }

    const delRecentBtn = target.closest<HTMLElement>('[data-cmd-del-recent]');
    if (delRecentBtn) {
      e.preventDefault();
      e.stopPropagation();
      const delId = delRecentBtn.getAttribute('data-cmd-del-recent') || '';
      if (delId) {
        removeRecentJump(delId);
        getBridge()?.triggerHaptic('selection');
        renderCommandResults();
      }
      return;
    }

    const copyBtn = target.closest<HTMLElement>('[data-cmd-copy-id]');
    if (copyBtn) {
      e.preventDefault();
      e.stopPropagation();
      const val = copyBtn.getAttribute('data-cmd-copy-id') || '';
      if (val) {
        try {
          await navigator.clipboard.writeText(val);
          getBridge()?.triggerHaptic('light');
          getBridge()?.showToast(`Kopyalandı: ${val}`);
        } catch {
          getBridge()?.showToast(val);
        }
      }
      return;
    }

    const sessionBtn = target.closest<HTMLElement>('[data-cmd-open-session]');
    if (sessionBtn) {
      e.preventDefault();
      e.stopPropagation();
      const filterQ = sessionBtn.getAttribute('data-cmd-open-session') || '';
      const label = sessionBtn.getAttribute('data-cmd-label') || filterQ;
      pushRecentJump({ id: `sess_${filterQ}`, label, sub: 'Oturum kaydı', kind: 'student', target: `session:${filterQ}` });
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch('extras-analytics');
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('inonu-open-analytics-search', { detail: { query: filterQ } }));
      }, 80);
      return;
    }

    const studentBtn = target.closest<HTMLElement>('[data-cmd-open-student]');
    if (studentBtn) {
      e.preventDefault();
      e.stopPropagation();
      const authHash = studentBtn.getAttribute('data-student-hash') || '';
      const studentId = studentBtn.getAttribute('data-student-id') || '';
      const label = studentBtn.getAttribute('data-cmd-label') || studentId || 'Öğrenci';
      pushRecentJump({ id: `stu_${authHash || studentId}`, label, sub: 'Öğrenci profili', kind: 'student', target: `student:${authHash}|${studentId}` });
      closeAdminCommandPalette();
      const b = getBridge();
      const modalEl = document.getElementById('adminModal');
      if (!modalEl || modalEl.classList.contains('hidden')) {
        b?.openAdminModal('students');
      }
      b?.openAdminStudentByHashOrId?.({ authHash, studentId, query: studentId || label });
      return;
    }

    const previewMatBtn = target.closest<HTMLElement>('[data-cmd-preview-mat]');
    if (previewMatBtn) {
      e.preventDefault();
      e.stopPropagation();
      const matId = previewMatBtn.getAttribute('data-cmd-preview-mat') || '';
      const b = getBridge();
      const mat = b?.getAllMaterials().find((m) => m.id === matId);
      if (mat) {
        closeAdminCommandPalette();
        b?.previewMaterial?.(mat);
      }
      return;
    }

    const row = target.closest<HTMLElement>('[data-cmd-row]');
    if (!row) return;
    e.preventDefault();
    const kind = row.getAttribute('data-cmd-kind') || '';
    const val = row.getAttribute('data-cmd-val') || '';
    const label = row.getAttribute('data-cmd-label') || '';
    const b = getBridge();
    if (!b) return;
    b.triggerHaptic('selection');

    if (kind === 'menu-tab') {
      pushRecentJump({ id: `tab_${val}`, label, sub: 'Yönetici Menüsü', kind: 'tab', target: val });
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch(val);
    } else if (kind === 'menu-action') {
      closeAdminCommandPalette();
      if (val === 'suspicious') {
        ensureAdminOpenAndSwitch('extras-analytics');
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('inonu-open-analytics-suspicious'));
        }, 80);
      } else if (val === 'urgent-ann' || val === 'cancel-today') {
        b.triggerAdminQuickAction(val);
      } else if (val === 'add-student') {
        ensureAdminOpenAndSwitch('students');
        window.setTimeout(() => {
          document.querySelector<HTMLButtonElement>('[data-students-sub="add"]')?.click();
        }, 90);
      }
    } else if (kind === 'student') {
      const [authHash = '', studentId = ''] = val.split('|');
      pushRecentJump({ id: `stu_${authHash || studentId}`, label, sub: 'Öğrenci profili', kind: 'student', target: `student:${val}` });
      closeAdminCommandPalette();
      const modalEl = document.getElementById('adminModal');
      if (!modalEl || modalEl.classList.contains('hidden')) {
        b.openAdminModal('students');
      }
      b.openAdminStudentByHashOrId?.({ authHash, studentId, query: studentId || label });
    } else if (kind === 'session') {
      pushRecentJump({ id: `sess_${val}`, label, sub: 'Oturum kaydı', kind: 'student', target: `session:${val}` });
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch('extras-analytics');
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('inonu-open-analytics-search', { detail: { query: val } }));
      }, 80);
    } else if (kind === 'ann') {
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch('announcements');
      window.setTimeout(() => b.openAdminAnnouncementById?.(val), 90);
    } else if (kind === 'mat') {
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch('materials');
      window.setTimeout(() => b.openAdminMaterialById?.(val), 90);
    } else if (kind === 'exam') {
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch('exams');
      window.setTimeout(() => b.openAdminExamById?.(val), 90);
    } else if (kind === 'cancel') {
      closeAdminCommandPalette();
      ensureAdminOpenAndSwitch('cancellations');
    } else if (kind === 'recent') {
      if (val.startsWith('student:')) {
        const rest = val.slice('student:'.length);
        const [authHash = '', studentId = ''] = rest.split('|');
        closeAdminCommandPalette();
        const modalEl = document.getElementById('adminModal');
        if (!modalEl || modalEl.classList.contains('hidden')) b.openAdminModal('students');
        b.openAdminStudentByHashOrId?.({ authHash, studentId, query: studentId || label });
      } else if (val.startsWith('session:')) {
        const q = val.slice('session:'.length);
        closeAdminCommandPalette();
        ensureAdminOpenAndSwitch('extras-analytics');
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('inonu-open-analytics-search', { detail: { query: q } }));
        }, 80);
      } else {
        closeAdminCommandPalette();
        ensureAdminOpenAndSwitch(val);
      }
    }
  });

  return panel;
}

function syncSelectedRowHighlight(items: HTMLElement[]): void {
  items.forEach((el, idx) => {
    const active = idx === selectedIndex;
    el.classList.toggle('is-cmd-selected', active);
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
}

function renderCommandResults(): void {
  const resultsEl = document.getElementById('adminCommandResults');
  if (!resultsEl) return;
  const b = getBridge();
  if (!b) return;
  const isEn = b.getState().lang === 'en';
  const isSuperAdmin = b.isAdmin();
  const rawQ = query.trim();
  const qNorm = normalizeTr(rawQ);
  const tokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];
  const digitsOnly = rawQ.replace(/\D+/g, '');

  const students: AdminStudentRecord[] = isSuperAdmin ? (b.getAdminStudents?.() || []) : [];
  const rosterLooksLocked =
    isSuperAdmin &&
    students.length > 0 &&
    students.filter((s) => isMaskedFallbackName(s.name)).length > Math.min(10, Math.floor(students.length * 0.5));

  const sections: string[] = [];

  if (rosterLooksLocked) {
    sections.push(`
      <form id="adminCmdInlineUnlockForm" class="admin-glass-section rounded-2xl p-3 flex items-center gap-2 flex-wrap sm:flex-nowrap admin-cmd-anim-item" novalidate>
        <div class="min-w-0 flex-1">
          <p class="text-[11.5px] font-bold text-slate-900 dark:text-white leading-tight">${isEn ? 'Unlock full student names' : 'Öğrenci isimlerini aç'}</p>
          <p class="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">${isEn ? 'Enter admin password once to reveal all names & search by name.' : 'Tüm isimleri yıldızsız görmek ve isimle aramak için şifreyi 1 kez doğrulayın.'}</p>
        </div>
        <div class="flex items-center gap-1.5 w-full sm:w-auto">
          <input id="adminCmdInlineUnlockPwd" type="password" autocomplete="current-password" placeholder="${isEn ? 'Admin password' : 'Yönetici şifresi'}" class="flex-1 sm:w-36 min-w-0 ios-pill-control sr-focus-input rounded-full px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white placeholder:text-slate-400" />
          <button id="btnAdminCmdInlineUnlock" type="submit" class="ios-press admin-cmd-accent-solid px-3 py-1.5 rounded-full text-[11px] font-bold shrink-0 transition">${isEn ? 'Unlock' : 'Aç'}</button>
        </div>
      </form>
    `);
  }

  if (!qNorm) {
    // 1) Recent Jumps
    const recent = readRecentJumps().filter((item) => {
      if (item.kind === 'student' && !isSuperAdmin) return false;
      if (item.kind === 'tab' && b.canAccessAdminTab && !b.canAccessAdminTab(item.target)) return false;
      return true;
    });
    if (recent.length > 0) {
      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 flex items-center justify-between gap-2">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Recent' : 'Son Bakılanlar'}</span>
            <button type="button" data-cmd-clear-recent="1" class="ios-press text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition">${isEn ? 'Clear' : 'Temizle'}</button>
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${recent
              .map(
                (r) => `
              <div class="admin-cmd-chip rounded-full inline-flex items-center overflow-hidden transition">
                <button type="button" data-cmd-row data-cmd-kind="recent" data-cmd-val="${escapeHtml(r.target)}" data-cmd-label="${escapeHtml(r.label)}" class="ios-press pl-3 pr-1.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition">
                  <span class="admin-cmd-accent-dot w-1.5 h-1.5 rounded-full shrink-0"></span>
                  <span class="truncate max-w-[165px]">${escapeHtml(r.label)}</span>
                </button>
                <button type="button" data-cmd-del-recent="${escapeHtml(r.id)}" aria-label="${isEn ? 'Remove' : 'Sil'}" title="${isEn ? 'Remove' : 'Sil'}" class="ios-press pr-2.5 pl-1 py-1.5 text-[10px] font-bold text-slate-400 hover:text-rose-600 dark:text-slate-500 dark:hover:text-rose-400 transition">✕</button>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `);
    }

    // 2) Quick Actions Chips
    const quickChips: Array<{ kind: string; val: string; label: string; cls: string }> = [];
    if (isSuperAdmin) {
      quickChips.push({
        kind: 'menu-action',
        val: 'suspicious',
        label: isEn ? 'Suspicious Logins' : 'Şüpheli Girişler',
        cls: 'bg-rose-500/12 text-rose-600 dark:text-rose-300 border-rose-500/22',
      });
      quickChips.push({
        kind: 'menu-tab',
        val: 'extras-analytics',
        label: isEn ? 'Active Sessions' : 'Aktif Oturumlar',
        cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/22',
      });
    }
    if (!b.canAccessAdminTab || b.canAccessAdminTab('announcements')) {
      quickChips.push({
        kind: 'menu-action',
        val: 'urgent-ann',
        label: isEn ? 'Urgent Announcement' : 'Acil Duyuru',
        cls: 'admin-cmd-accent-chip',
      });
    }
    if (!b.canAccessAdminTab || b.canAccessAdminTab('cancellations')) {
      quickChips.push({
        kind: 'menu-action',
        val: 'cancel-today',
        label: isEn ? 'Cancel Today' : 'Bugün İptal',
        cls: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/22',
      });
    }
    if (isSuperAdmin) {
      quickChips.push({
        kind: 'menu-action',
        val: 'add-student',
        label: isEn ? 'Add Student' : 'Öğrenci Ekle',
        cls: 'bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/22',
      });
    }

    if (quickChips.length > 0) {
      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Quick Actions' : 'Hızlı Komutlar'}</div>
          <div class="flex flex-wrap gap-1.5">
            ${quickChips
              .map(
                (c) => `
              <button type="button" data-cmd-row data-cmd-kind="${c.kind}" data-cmd-val="${c.val}" data-cmd-label="${escapeHtml(c.label)}" class="ios-press px-3 py-1.5 rounded-full border text-xs font-bold transition ${c.cls}">
                ${escapeHtml(c.label)}
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `);
    }

    // 3) Accessible Admin Menus
    const visibleMenus = ADMIN_MENUS.filter((m) => m.tabKey && canAccessMenu(m)).slice(0, 8);
    sections.push(`
      <div class="space-y-1.5 admin-cmd-anim-item">
        <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Admin Menus' : 'Yönetici Menüleri'}</div>
        <div class="admin-glass-section rounded-2xl overflow-hidden divide-y divide-slate-200/50 dark:divide-white/8">
          ${visibleMenus
            .map(
              (m) => `
            <button type="button" data-cmd-row data-cmd-kind="menu-tab" data-cmd-val="${escapeHtml(m.tabKey || '')}" data-cmd-label="${escapeHtml(isEn ? m.titleEn : m.titleTr)}" class="admin-cmd-row w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left transition">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-7 h-7 rounded-xl ${toneIconClasses(m.tone)} flex items-center justify-center text-[11px] font-extrabold shrink-0">→</span>
                <div class="min-w-0">
                  <div class="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white truncate">${escapeHtml(isEn ? m.titleEn : m.titleTr)}</div>
                  <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(isEn ? m.subEn : m.subTr)}</div>
                </div>
              </div>
              <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
            </button>
          `
            )
            .join('')}
        </div>
      </div>
    `);

    resultsEl.innerHTML = sections.join('');
    const rows = Array.from(resultsEl.querySelectorAll<HTMLElement>('[data-cmd-row]'));
    if (rows.length > 0) syncSelectedRowHighlight(rows);
    return;
  }

  // ---- SEARCH MODE ----
  const cmdData = b.getAdminCommandData?.() || {
    announcements: [],
    materials: [],
    cancelledLessons: [],
    exams: [],
    students: [],
  };
  const visitors: AppVisitorDoc[] = cachedAnalytics?.allVisitors || [];
  const visitorNameLookup = buildVisitorNameLookup(visitors);

  // 1) Students + Live Session Match (Super Admin)
  if (isSuperAdmin) {
    const matchedStudents = students
      .map((st) => {
        const visitor = findVisitorForStudent(st, visitors);
        const displayName = resolveStudentDisplayName(st, visitor, visitorNameLookup);
        return { st, visitor, displayName };
      })
      .filter(({ st, visitor, displayName }) => {
        const hay = normalizeTr(
          `${displayName} ${st.name} ${st.studentId || ''} ${st.last4} ${st.mbu} ${st.lab} ${st.lang} ${visitor?.studentName || ''} ${visitor?.lastIp || ''}`
        );
        if (matchesAllTokens(hay, tokens)) return true;
        if (digitsOnly.length >= 3 && (st.studentId?.includes(digitsOnly) || st.last4.includes(digitsOnly))) {
          return true;
        }
        return false;
      })
      .slice(0, 8);

    const matchedStudentHashes = new Set(matchedStudents.map((x) => x.st.authHash).filter(Boolean));
    const matchedStudentNames = new Set(
      matchedStudents
        .map((x) => normalizeTr(x.displayName))
        .filter((n) => n && !isMaskedFallbackName(n))
    );

    const directVisitors = visitors
      .filter((v) => {
        if (v.studentHash && matchedStudentHashes.has(v.studentHash)) return false;
        const vNameNorm = normalizeTr(v.studentName || '');
        if (vNameNorm && matchedStudentNames.has(vNameNorm)) return false;
        const loginNames = (v.recentLogins || []).map((l) => `${l.studentName} ${l.maskedId}`).join(' ');
        const hay = normalizeTr(
          `${v.studentName} ${loginNames} ${v.maskedId} ${v.last4} ${v.lastIp} ${v.deviceBrandModel} ${v.browser} ${v.geoLabel}`
        );
        return (
          matchesAllTokens(hay, tokens) ||
          (digitsOnly.length >= 3 && (v.last4.includes(digitsOnly) || v.lastIp.includes(digitsOnly)))
        );
      })
      .slice(0, 4);

    if (matchedStudents.length > 0 || directVisitors.length > 0) {
      const studentCards = matchedStudents
        .map(({ st, visitor, displayName }) => {
          const fullOrMasked = st.studentId
            ? `<span class="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200 tabular-nums">${escapeHtml(st.studentId)}</span>`
            : renderRevealableStudentIdHtml({
                maskedText: st.maskedId || `•••••••${st.last4}`,
                authHash: st.authHash,
                last4: st.last4,
                studentName: displayName,
                className: 'font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200 tabular-nums',
              });

          const sessionBadge = visitor
            ? visitor.isOnline
              ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/16 text-emerald-700 dark:text-emerald-300"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>${isEn ? 'Online' : 'Aktif'} · ${escapeHtml(visitor.deviceBrandModel || visitor.platform)}</span>`
              : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/12 text-slate-600 dark:text-slate-300">${isEn ? 'Last seen' : 'Son'}: ${escapeHtml(formatRelativeTime(visitor.lastSeenAtMs, isEn))} · ${escapeHtml(visitor.browser || visitor.platform)}</span>`
            : analyticsLoading
              ? `<span class="text-[10px] text-slate-400">${isEn ? 'Checking session...' : 'Oturum kontrol ediliyor...'}</span>`
              : `<span class="text-[10px] text-slate-400">${isEn ? 'No recent session' : 'Yakın oturum yok'}</span>`;

          const sessionFilterVal = visitor?.id || st.last4 || displayName;
          const copyVal = st.studentId || '';
          const valEncoded = `${st.authHash || ''}|${st.studentId || ''}`;

          return `
            <div data-cmd-row data-cmd-kind="student" data-cmd-val="${escapeHtml(valEncoded)}" data-cmd-label="${escapeHtml(displayName)}" class="admin-cmd-row admin-cmd-card-row cursor-pointer rounded-2xl p-3 space-y-2 transition">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white truncate">${escapeHtml(displayName)}</span>
                    <span class="admin-cmd-accent-soft px-1.5 py-0.5 rounded-full text-[9.5px] font-bold uppercase">${escapeHtml(st.lang || 'tr')}</span>
                    ${st.mbu ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-slate-500/12 text-slate-600 dark:text-slate-300">MBU ${escapeHtml(st.mbu)}</span>` : ''}
                    ${st.active === false ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400">${isEn ? 'Inactive' : 'Pasif'}</span>` : ''}
                  </div>
                  <div class="flex items-center gap-2 flex-wrap">
                    ${fullOrMasked}
                    ${sessionBadge}
                  </div>
                  ${visitor?.lastIp ? `<div class="text-[10px] font-mono text-slate-400 truncate">IP: ${escapeHtml(visitor.lastIp)}${visitor.geoLabel ? ` · ${escapeHtml(visitor.geoLabel)}` : ''}</div>` : ''}
                </div>
              </div>
              <div class="flex items-center gap-1.5 flex-wrap pt-1.5 border-t border-slate-200/45 dark:border-white/8">
                <button type="button" data-cmd-open-student data-student-hash="${escapeHtml(st.authHash)}" data-student-id="${escapeHtml(st.studentId || '')}" data-cmd-label="${escapeHtml(displayName)}" class="ios-press admin-cmd-accent-soft px-2.5 py-1 rounded-full text-[11px] font-bold transition">${isEn ? 'Profile / Edit' : 'Profil / Düzenle'}</button>
                ${
                  visitor
                    ? `<button type="button" data-cmd-open-session="${escapeHtml(sessionFilterVal)}" data-cmd-label="${escapeHtml(displayName)}" class="ios-press px-2.5 py-1 rounded-full bg-emerald-500/14 hover:bg-emerald-500/22 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold transition">${isEn ? 'View Session' : 'Oturuma Git'}</button>`
                    : ''
                }
                ${
                  copyVal
                    ? `<button type="button" data-cmd-copy-id="${escapeHtml(copyVal)}" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-600 dark:text-slate-300 transition">${isEn ? 'Copy ID' : 'No Kopyala'}</button>`
                    : ''
                }
              </div>
            </div>
          `;
        })
        .join('');

      const visitorCards = directVisitors
        .map((v) => {
          const fallbackLoginName = v.recentLogins?.[0]?.studentName || '';
          const title =
            v.studentName ||
            fallbackLoginName ||
            (v.role === 'admin' ? 'Ana Yönetici' : isEn ? 'Guest Device' : 'Misafir Cihaz');
          return `
            <button type="button" data-cmd-row data-cmd-kind="session" data-cmd-val="${escapeHtml(v.id)}" data-cmd-label="${escapeHtml(title)}" class="admin-cmd-row admin-cmd-card-row w-full rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2.5 text-left transition">
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="w-2 h-2 rounded-full ${v.isOnline ? 'bg-emerald-500' : 'bg-slate-400'} shrink-0"></span>
                  <span class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(title)}</span>
                  ${v.suspiciousAttempts > 0 ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-extrabold bg-rose-600 text-white">Şüpheli (${v.suspiciousAttempts}×)</span>` : ''}
                </div>
                <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono">${escapeHtml(v.deviceBrandModel || v.platform)} · ${escapeHtml(v.browser)}${v.lastIp ? ` · ${escapeHtml(v.lastIp)}` : ''}</div>
              </div>
              <span class="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">${isEn ? 'Session' : 'Oturum'} →</span>
            </button>
          `;
        })
        .join('');

      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Students & Live Sessions' : 'Öğrenciler & Canlı Oturumlar'}</div>
          <div class="space-y-2">${studentCards}${visitorCards}</div>
        </div>
      `);
    }
  }

  // 2) Matching Menus & Commands
  const matchedMenus = ADMIN_MENUS.filter((m) => {
    if (!canAccessMenu(m)) return false;
    const hay = normalizeTr(`${m.titleTr} ${m.titleEn} ${m.subTr} ${m.subEn} ${m.keywords}`);
    return matchesAllTokens(hay, tokens);
  }).slice(0, 6);

  if (matchedMenus.length > 0) {
    sections.push(`
      <div class="space-y-1.5 admin-cmd-anim-item">
        <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Menus & Commands' : 'Menüler & Komutlar'}</div>
        <div class="admin-glass-section rounded-2xl overflow-hidden divide-y divide-slate-200/50 dark:divide-white/8">
          ${matchedMenus
            .map((m) => {
              const kind = m.tabKey ? 'menu-tab' : 'menu-action';
              const val = m.tabKey || m.action || '';
              return `
                <button type="button" data-cmd-row data-cmd-kind="${kind}" data-cmd-val="${escapeHtml(val)}" data-cmd-label="${escapeHtml(isEn ? m.titleEn : m.titleTr)}" class="admin-cmd-row w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left transition">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-7 h-7 rounded-xl ${toneIconClasses(m.tone)} flex items-center justify-center text-[11px] font-extrabold shrink-0">⌘</span>
                    <div class="min-w-0">
                      <div class="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white truncate">${escapeHtml(isEn ? m.titleEn : m.titleTr)}</div>
                      <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(isEn ? m.subEn : m.subTr)}</div>
                    </div>
                  </div>
                  <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `);
  }

  // 3) Matching Announcements
  if (!b.canAccessAdminTab || b.canAccessAdminTab('announcements')) {
    const anns = (cmdData.announcements || [])
      .filter((a: any) => matchesAllTokens(normalizeTr(`${a.title || ''} ${a.message || ''} ${a.targetProg || ''}`), tokens))
      .slice(0, 4);
    if (anns.length > 0) {
      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Announcements' : 'Duyurular'}</div>
          <div class="space-y-1.5">
            ${anns
              .map(
                (a: any) => `
              <button type="button" data-cmd-row data-cmd-kind="ann" data-cmd-val="${escapeHtml(a.id)}" data-cmd-label="${escapeHtml(a.title || '')}" class="admin-cmd-row admin-cmd-card-row w-full rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2 text-left transition">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="admin-cmd-accent-soft px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0">${escapeHtml((a.targetProg || 'TR+EN').toUpperCase())}</span>
                    <span class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(a.title || '')}</span>
                  </div>
                  <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">${escapeHtml(a.message || '')}</div>
                </div>
                <span class="admin-cmd-accent-text text-[10.5px] font-bold shrink-0">${isEn ? 'Edit' : 'Düzenle'}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `);
    }
  }

  // 4) Matching PDFs / Materials
  if (!b.canAccessAdminTab || b.canAccessAdminTab('materials')) {
    const mats = (cmdData.materials || [])
      .filter((m: any) => matchesAllTokens(normalizeTr(`${m.title || ''} ${m.pdfName || ''} ${m.date || ''} ${m.targetProg || ''}`), tokens))
      .slice(0, 4);
    if (mats.length > 0) {
      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Lesson PDFs' : "Ders PDF'leri"}</div>
          <div class="space-y-1.5">
            ${mats
              .map(
                (m: any) => `
              <div data-cmd-row data-cmd-kind="mat" data-cmd-val="${escapeHtml(m.id)}" data-cmd-label="${escapeHtml(m.title || '')}" class="admin-cmd-row admin-cmd-card-row cursor-pointer rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2 transition">
                <div class="min-w-0 flex-1">
                  <div class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(m.title || '')}</div>
                  <div class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate tabular-nums">${escapeHtml((m.targetProg || 'TR').toUpperCase())} · ${escapeHtml(m.date || '')} · ${m.slotNo || ''}. Ders</div>
                </div>
                <button type="button" data-cmd-preview-mat="${escapeHtml(m.id)}" class="ios-press px-2.5 py-1 rounded-full bg-rose-500/14 hover:bg-rose-500/22 text-rose-600 dark:text-rose-300 text-[10.5px] font-bold shrink-0 transition">${isEn ? 'Preview' : 'Önizle'}</button>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `);
    }
  }

  // 5) Matching Exams & Feedback
  if (!b.canAccessAdminTab || b.canAccessAdminTab('exams')) {
    const exams = (cmdData.exams || [])
      .filter((ex: any) => matchesAllTokens(normalizeTr(`${ex.title || ''} ${ex.date || ''} ${ex.note || ''}`), tokens))
      .slice(0, 3);
    if (exams.length > 0) {
      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Exams' : 'Sınavlar'}</div>
          <div class="space-y-1.5">
            ${exams
              .map(
                (ex: any) => `
              <button type="button" data-cmd-row data-cmd-kind="exam" data-cmd-val="${escapeHtml(ex.id)}" data-cmd-label="${escapeHtml(ex.title || '')}" class="admin-cmd-row admin-cmd-card-row w-full rounded-2xl px-3 py-2 flex items-center justify-between gap-2 text-left transition">
                <div class="min-w-0">
                  <div class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(ex.title || '')}</div>
                  <div class="text-[10.5px] text-rose-600 dark:text-rose-400 tabular-nums">${escapeHtml(ex.date || '')}</div>
                </div>
                <span class="text-[10.5px] font-bold text-amber-600 dark:text-amber-300 shrink-0">${isEn ? 'Open' : 'Aç'}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `);
    }
  }

  const live = getLiveStore();
  if (!b.canAccessAdminTab || b.canAccessAdminTab('extras-feedback')) {
    const fbs = live.feedbacks
      .filter((f) => matchesAllTokens(normalizeTr(`${f.message || ''} ${f.category || ''} ${f.adminNote || ''}`), tokens))
      .slice(0, 3);
    if (fbs.length > 0) {
      sections.push(`
        <div class="space-y-1.5 admin-cmd-anim-item">
          <div class="px-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">${isEn ? 'Feedback' : 'Geri Bildirimler'}</div>
          <div class="space-y-1.5">
            ${fbs
              .map(
                (f) => `
              <button type="button" data-cmd-row data-cmd-kind="menu-tab" data-cmd-val="extras-feedback" data-cmd-label="Temsilciye İlet" class="admin-cmd-row admin-cmd-card-row w-full rounded-2xl px-3 py-2 flex items-center justify-between gap-2 text-left transition">
                <div class="min-w-0">
                  <div class="text-xs font-semibold text-slate-900 dark:text-white truncate">${escapeHtml(f.message)}</div>
                  <div class="text-[10.5px] text-slate-500 dark:text-slate-400">${escapeHtml(f.category)} · ${f.status === 'resolved' ? 'Çözüldü' : 'Bekliyor'}</div>
                </div>
                <span class="text-[10.5px] font-bold text-violet-600 dark:text-violet-400 shrink-0">Aç</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `);
    }
  }

  if (sections.length === 0) {
    resultsEl.innerHTML = `
      <div class="py-10 text-center space-y-1 admin-cmd-anim-item">
        <p class="text-xs font-bold text-slate-700 dark:text-slate-200">${isEn ? 'No matching results' : 'Eşleşen kayıt veya komut bulunamadı'}</p>
        <p class="text-[11px] text-slate-500 dark:text-slate-400">${isEn ? 'Try a student name, ID, announcement, PDF or setting.' : 'Öğrenci adı, numarası, duyuru, PDF veya ayar adı yazmayı deneyin.'}</p>
      </div>
    `;
    return;
  }

  resultsEl.innerHTML = sections.join('');
  const rows = Array.from(resultsEl.querySelectorAll<HTMLElement>('[data-cmd-row]'));
  if (rows.length > 0) {
    selectedIndex = Math.min(selectedIndex, rows.length - 1);
    syncSelectedRowHighlight(rows);
  }
}

export function openAdminCommandPalette(initialQuery = ''): void {
  if (!hasAnyAdminRole()) return;
  const b = getBridge();
  const modalEl = document.getElementById('adminModal');
  if (!modalEl || modalEl.classList.contains('hidden')) {
    b?.openAdminModal();
  }

  const panel = buildInlinePanelDom();
  if (!panel) return;
  const inp = panel.querySelector<HTMLInputElement>('#adminCommandInput');
  const clearBtn = panel.querySelector<HTMLButtonElement>('#btnAdminCommandClear');
  const closeBtn = panel.querySelector<HTMLButtonElement>('#btnAdminCommandClose');
  const headerBtn = document.getElementById('btnAdminOpenCommandBar');

  if (closeAnimTimer !== null) {
    window.clearTimeout(closeAnimTimer);
    closeAnimTimer = null;
  }

  isOpen = true;
  query = initialQuery;
  selectedIndex = 0;

  const isEn = b?.getState().lang === 'en';
  if (closeBtn) closeBtn.textContent = isEn ? 'Cancel' : 'Vazgeç';
  if (headerBtn) headerBtn.classList.add('is-active');

  document.getElementById('adminModalBodyStage')?.classList.add('is-cmd-search-open');
  panel.classList.remove('hidden', 'is-open');
  panel.setAttribute('aria-hidden', 'false');
  void panel.offsetWidth;
  requestAnimationFrame(() => {
    if (isOpen) panel.classList.add('is-open');
  });

  b?.triggerHaptic('selection');
  b?.ensureAdminCommandDataLoaded?.();
  window.__INONU_BACK_NAV__?.sync('open');

  if (inp) {
    inp.value = initialQuery;
    inp.placeholder = isEn
      ? 'Student name, ID, announcement, PDF or menu...'
      : 'Öğrenci adı, no, duyuru, PDF veya menü...';
    // Focus immediately inside the user click gesture so mobile/desktop keyboards open in 1 tap
    try {
      inp.focus({ preventScroll: true });
      inp.setSelectionRange(inp.value.length, inp.value.length);
    } catch {
      inp.focus();
    }
    requestAnimationFrame(() => {
      if (isOpen && document.activeElement !== inp) {
        try {
          inp.focus({ preventScroll: true });
        } catch {
          inp.focus();
        }
      }
    });
  }
  if (clearBtn) clearBtn.classList.toggle('hidden', !initialQuery.trim());

  renderCommandResults();

  if (b?.isAdmin() && !analyticsLoading) {
    analyticsLoading = true;
    void refreshAdminAnalytics(false)
      .then((summary) => {
        cachedAnalytics = summary;
        if (isOpen) renderCommandResults();
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        analyticsLoading = false;
      });
  }
}

export function closeAdminCommandPalette(instant = false): boolean {
  const panel = document.getElementById('adminCommandOverlay');
  document.getElementById('adminModalBodyStage')?.classList.remove('is-cmd-search-open');
  const headerBtn = document.getElementById('btnAdminOpenCommandBar');
  if (headerBtn) {
    headerBtn.classList.remove('is-active');
    if (document.activeElement === headerBtn) headerBtn.blur();
  }
  const wasOpen = isOpen;
  isOpen = false;
  if (!panel || panel.classList.contains('hidden')) return wasOpen;
  const inp = panel.querySelector<HTMLInputElement>('#adminCommandInput');
  if (inp && document.activeElement === inp) {
    inp.blur();
  }
  panel.classList.remove('is-open');
  panel.setAttribute('aria-hidden', 'true');
  window.__INONU_BACK_NAV__?.sync('close');

  if (closeAnimTimer !== null) {
    window.clearTimeout(closeAnimTimer);
    closeAnimTimer = null;
  }
  if (instant) {
    panel.classList.add('hidden');
  } else {
    closeAnimTimer = window.setTimeout(() => {
      closeAnimTimer = null;
      if (!isOpen) panel.classList.add('hidden');
    }, 220);
  }
  return true;
}

export function initAdminCommandPalette(): void {
  if (initialized) return;
  initialized = true;

  injectAdminTriggers();

  const syncTriggerVisibility = () => {
    const allowed = hasAnyAdminRole();
    const headerBtn = document.getElementById('btnAdminOpenCommandBar');
    const hubBtn = document.getElementById('btnAdminHubCommandTrigger');
    const hubPh = document.getElementById('lblAdminHubCmdPlaceholder');
    if (headerBtn) {
      headerBtn.classList.toggle('hidden', !allowed);
      if (!isOpen) headerBtn.classList.remove('is-active');
    }
    if (hubBtn) hubBtn.classList.toggle('hidden', !allowed);
    if (hubPh) {
      const isEn = getBridge()?.getState().lang === 'en';
      hubPh.textContent = isEn
        ? 'Quick search: student name, ID, announcement, PDF or setting...'
        : 'Hızlı ara: öğrenci adı, no, duyuru, PDF veya ayar...';
    }
  };

  syncTriggerVisibility();
  window.addEventListener('inonu-ui-sync', syncTriggerVisibility);
  window.addEventListener('inonu-program-admins-changed', syncTriggerVisibility);
  window.addEventListener('inonu-admin-data-loaded', () => {
    if (isOpen) renderCommandResults();
  });
  window.addEventListener('inonu-admin-tab-changed', () => {
    injectAdminTriggers();
    syncTriggerVisibility();
  });

  // Desktop Cmd+K / Ctrl+K shortcut for admins (never hijacks student users)
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      if (!hasAnyAdminRole()) return;
      if (getBridge()?.isSiteLocked()) return;
      e.preventDefault();
      if (isOpen) {
        closeAdminCommandPalette();
      } else {
        openAdminCommandPalette();
      }
    }
  });

  (window as unknown as {
    __INONU_ADMIN_CMD__?: {
      open: typeof openAdminCommandPalette;
      close: typeof closeAdminCommandPalette;
    };
  }).__INONU_ADMIN_CMD__ = {
    open: openAdminCommandPalette,
    close: closeAdminCommandPalette,
  };
}
