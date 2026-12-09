import { getBridge, type AdminStudentRecord } from './bridge.ts';
import { hashStudentId, normalizeStudentId, verifyStudentId } from '../studentAllowlist.ts';
import {
  addProgramAdmin,
  clearAuditLog,
  getLiveStore,
  getProgramAdminsConfig,
  getStudentAdminMeta,
  hasProgramAdminWriteKey,
  isStudentCurrentlyRestricted,
  recordAuditEntry,
  removeProgramAdmin,
  saveProgramAdminPassword,
  saveProgramAdminPermissions,
  saveStudentAdminMeta,
  subscribeLiveStore,
  undoAuditEntry,
  type AuditLogEntry,
  type ProgramAdminPermissions,
} from './liveStore.ts';
import {
  deleteSessionHistoryItem,
  fetchLiveActiveBadgeCount,
  manageDeviceOrIpBlock,
  refreshAdminAnalytics,
  sendRemoteDeviceCommand,
  startAdminAnalyticsMonitor,
  stopAdminAnalyticsMonitor,
  type AppVisitorDoc,
  type RemoteCommandType,
  type RemoteDeviceCommand,
  type VisitorAnalyticsSummary,
} from './presenceAnalytics.ts';
import { disposeGoogleLocationMap, renderGoogleLocationMap } from './googleMapsViewer.ts';

let runtimeInitialized = false;
let uiInitialized = false;

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toUpperTr(s: string): string {
  return String(s || '').trim().toLocaleUpperCase('tr-TR');
}

function formatDtShort(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ==================== SAFE EXCEL CSV EXPORT (UTF-8 BOM + FORMULA INJECTION GUARD) ====================

function escapeCsvCell(raw: unknown): string {
  let str = String(raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/^[=+\-@\t]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  const lines = [
    headers.map(escapeCsvCell).join(';'),
    ...rows.map((r) => r.map(escapeCsvCell).join(';')),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function formatActorRoleLabel(e: AuditLogEntry): string {
  if (e.actorRole !== 'assistant') return 'Yönetici';
  if (e.actorProg === 'tr_en') return 'TR & EN Admin';
  if (e.actorProg === 'tr') return 'TR Admin';
  if (e.actorProg === 'en') return 'EN Admin';
  return 'Admin';
}

export function exportCsvByKind(kind: 'students' | 'polls' | 'audit'): void {
  const bridge = getBridge();
  const store = getLiveStore();
  const stamp = new Date().toISOString().slice(0, 10);

  if (kind === 'students') {
    const list = bridge?.getAdminStudents?.() || [];
    if (list.length === 0) {
      bridge?.showToast('Dışa aktarılacak öğrenci listesi henüz yüklenmedi.');
      return;
    }
    const cfg = getProgramAdminsConfig();
    const trSet = new Set(cfg.trAdmins.map((a) => a.authHash));
    const enSet = new Set(cfg.enAdmins.map((a) => a.authHash));
    const headers = [
      'Ad Soyad',
      'Öğrenci No (Maskeli)',
      'Program',
      'MBU Grubu',
      'LAB Grubu',
      'Hesap Durumu',
      'Admin Yetkisi',
      'Kısıtlama',
      'Yönetici Notu',
    ];
    const rows = list.map((s) => {
      const meta = getStudentAdminMeta(s.authHash);
      const restrictedNow = isStudentCurrentlyRestricted(meta);
      const roles: string[] = [];
      if (trSet.has(s.authHash)) roles.push('TR Admin');
      if (enSet.has(s.authHash)) roles.push('EN Admin');
      return [
        toUpperTr(s.name || ''),
        s.maskedId || '',
        (s.lang || 'tr').toUpperCase(),
        s.mbu || 'Tümü',
        s.lab || 'Tümü',
        s.active === false ? 'Pasif' : 'Aktif',
        roles.length > 0 ? roles.join(' + ') : 'Öğrenci',
        restrictedNow
          ? meta.restrictedUntilMs > 0
            ? `Kısıtlı (${formatDtShort(meta.restrictedUntilMs)})`
            : 'Kısıtlı (Süresiz)'
          : 'Normal',
        meta.adminNote || '',
      ];
    });
    downloadCsvFile(`inonu-tip-ogrenciler-${stamp}.csv`, headers, rows);
    bridge?.showToast(`${rows.length} öğrenci Excel (CSV) olarak indirildi.`);
    return;
  }

  if (kind === 'polls') {
    if (store.polls.length === 0) {
      bridge?.showToast('Dışa aktarılacak anket bulunamadı.');
      return;
    }
    const headers = ['Anket ID', 'Durum', 'Program', 'Soru', 'Seçenek', 'Oy Sayısı', 'Yüzde (%)', 'Toplam Oy'];
    const rows: Array<Array<unknown>> = [];
    store.polls.forEach((p) => {
      const total = p.counts.reduce((acc, c) => acc + (Number(c) || 0), 0);
      p.options.forEach((opt, i) => {
        const cnt = Number(p.counts[i]) || 0;
        const pct = total > 0 ? ((cnt / total) * 100).toFixed(1) : '0.0';
        rows.push([
          p.id,
          p.active ? 'Aktif' : 'Kapalı',
          p.targetProg ? p.targetProg.toUpperCase() : 'TR+EN',
          p.question,
          opt,
          cnt,
          pct,
          total,
        ]);
      });
    });
    downloadCsvFile(`inonu-tip-anketler-${stamp}.csv`, headers, rows);
    bridge?.showToast('Anket sonuçları Excel (CSV) olarak indirildi.');
    return;
  }

  if (kind === 'audit') {
    if (store.auditLog.length === 0) {
      bridge?.showToast('İşlem geçmişinde kayıt bulunmuyor.');
      return;
    }
    const headers = ['Tarih / Saat', 'Yapan Kişi', 'Rol', 'Kategori', 'İşlem', 'Detay', 'Geri Alındı'];
    const rows = store.auditLog.map((e) => [
      formatDtShort(e.ts),
      toUpperTr(e.actorName),
      formatActorRoleLabel(e),
      e.category,
      e.actionLabel,
      e.detail,
      e.undone ? 'Evet' : 'Hayır',
    ]);
    downloadCsvFile(`inonu-tip-islem-gecmisi-${stamp}.csv`, headers, rows);
    bridge?.showToast('İşlem geçmişi Excel (CSV) olarak indirildi.');
  }
}

export function initAdminPowerSuiteRuntime(): void {
  if (runtimeInitialized) return;
  runtimeInitialized = true;

  window.addEventListener('inonu-record-audit', (ev: Event) => {
    const detail = (ev as CustomEvent<{
      category: AuditLogEntry['category'];
      actionLabel: string;
      detail: string;
      undoType?: string;
      undoData?: Record<string, unknown> | null;
    }>).detail;
    if (detail && detail.actionLabel) {
      void recordAuditEntry(detail);
    }
  });

  window.addEventListener('inonu-export-csv', (ev: Event) => {
    const detail = (ev as CustomEvent<{ kind?: 'students' | 'polls' | 'audit' }>).detail;
    if (detail?.kind) {
      exportCsvByKind(detail.kind);
    }
  });
}

// ==================== ADMIN POWER SUITE UI ====================

const POWER_PANE_IDS: Record<string, string> = {
  'extras-program-admins': 'adminPaneExtrasProgramAdmins',
  'extras-analytics': 'adminPaneExtrasAnalytics',
  'extras-audit': 'adminPaneExtrasAudit',
};

const PROGRAM_ADMIN_PERM_META: Array<{
  key: keyof ProgramAdminPermissions;
  title: string;
  desc: string;
}> = [
  { key: 'announcements', title: 'Duyurular', desc: 'Kendi programına duyuru yayınla, hedefle ve zamanla' },
  { key: 'cancellations', title: 'Ders İptali', desc: 'Kendi programındaki dersleri iptal et veya geri al' },
  { key: 'materials', title: "Ders PDF'leri", desc: 'Ders materyali / PDF yükle ve düzenle' },
  { key: 'exams', title: 'Sınav Geri Sayımı', desc: 'Sınav tarih, saat ve notlarını yönet' },
  { key: 'overrides', title: 'Saat / Amfi Değişikliği', desc: 'Ders gün, saat veya amfisini değiştir' },
  { key: 'extraLessons', title: 'Ek / Telafi Ders', desc: 'Programa ek veya telafi ders ekle' },
  { key: 'polls', title: 'Canlı Anketler', desc: 'Kendi programına anket aç ve kapat' },
  { key: 'feedback', title: 'Temsilciye İlet', desc: 'Öğrenci taleplerini gör ve yanıtla' },
];

function replayPaneEnter(el: HTMLElement, dir: string): void {
  el.classList.remove('admin-pane-enter', 'admin-pane-enter-right', 'admin-pane-enter-left');
  void el.offsetWidth;
  if (dir === 'right') el.classList.add('admin-pane-enter-right');
  else if (dir === 'left') el.classList.add('admin-pane-enter-left');
  else el.classList.add('admin-pane-enter');
}

export function initAdminPowerSuiteUI(): void {
  if (uiInitialized) return;
  const hubPane = document.getElementById('adminPaneHub');
  const scrollBody = document.getElementById('adminModalScrollBody');
  if (!hubPane || !scrollBody) return;
  uiInitialized = true;

  // 1) Inject "TR & EN Admin Ayarları" row into "Öğrenciler & Sistem" group (Super Admin only)
  if (!document.getElementById('btnHubProgramAdmins')) {
    const studentsHubRow = hubPane.querySelector<HTMLElement>('[data-admin-hub-open="students"]');
    const systemCard = studentsHubRow?.parentElement;
    if (systemCard) {
      const btn = document.createElement('button');
      btn.id = 'btnHubProgramAdmins';
      btn.type = 'button';
      btn.setAttribute('data-admin-hub-open', 'extras-program-admins');
      btn.className = 'admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left border-t border-slate-200/60 dark:border-slate-800/80';
      btn.innerHTML = `
        <span class="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
          <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>
        </span>
        <div class="min-w-0 flex-1">
          <span class="block text-sm font-bold text-slate-900 dark:text-white leading-tight truncate">Admin Ayarları (TR &amp; EN)</span>
          <span class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Türkçe ve İngilizce admin atama ve kısıtlı yetkiler</span>
        </div>
        <span id="countHubProgramAdmins" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 tabular-nums shrink-0">0</span>
        <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
      `;
      btn.addEventListener('click', () => {
        getBridge()?.triggerHaptic('selection');
        getBridge()?.switchAdminTab('extras-program-admins', true);
      });
      if (studentsHubRow && studentsHubRow.nextSibling) {
        systemCard.insertBefore(btn, studentsHubRow.nextSibling);
      } else {
        systemCard.appendChild(btn);
      }
    }
  }

  // 1b) Inject "Anlık Kullanım & Ziyaretçi" row into "Öğrenciler & Sistem" group (Super Admin only)
  if (!document.getElementById('btnHubUsageAnalytics')) {
    const progAdminRow = document.getElementById('btnHubProgramAdmins') || hubPane.querySelector<HTMLElement>('[data-admin-hub-open="students"]');
    const systemCard = progAdminRow?.parentElement;
    if (systemCard) {
      const btn = document.createElement('button');
      btn.id = 'btnHubUsageAnalytics';
      btn.type = 'button';
      btn.setAttribute('data-admin-hub-open', 'extras-analytics');
      btn.className = 'admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left border-t border-slate-200/60 dark:border-slate-800/80';
      btn.innerHTML = `
        <span class="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
          <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
        </span>
        <div class="min-w-0 flex-1">
          <span class="block text-sm font-bold text-slate-900 dark:text-white leading-tight truncate">Aktif &amp; Geçmiş Oturumlar</span>
          <span class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Kim girdi, cihaz/IP detayı, geçmiş ve cihaz engelleme</span>
        </div>
        <span id="countHubLiveUsers" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 tabular-nums shrink-0">—</span>
        <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
      `;
      btn.addEventListener('click', () => {
        getBridge()?.triggerHaptic('selection');
        getBridge()?.switchAdminTab('extras-analytics', true);
      });
      if (progAdminRow && progAdminRow.nextSibling) {
        systemCard.insertBefore(btn, progAdminRow.nextSibling);
      } else {
        systemCard.appendChild(btn);
      }
    }
  }

  // 2) Inject ONLY "İşlem Geçmişi & Excel" at the VERY BOTTOM of the Hub (Super Admin only)
  if (!document.getElementById('adminHubGroupAuditOnly')) {
    const group = document.createElement('div');
    group.id = 'adminHubGroupAuditOnly';
    group.className = 'admin-hub-group space-y-2';
    group.innerHTML = `
      <span id="lblAdminHubGroupAudit" class="block px-1 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Kayıt &amp; Dışa Aktarma</span>
      <div class="admin-glass-section overflow-hidden">
        <button type="button" data-admin-hub-open="extras-audit" class="admin-hub-row w-full px-3.5 py-3 flex items-center gap-3 text-left">
          <span class="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          </span>
          <div class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 dark:text-white leading-tight truncate">İşlem Geçmişi &amp; Excel</span>
            <span class="block text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Kim ne değiştirdi, tek tıkla geri al ve CSV indir</span>
          </div>
          <span id="countHubAudit" class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 tabular-nums shrink-0">0</span>
          <svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
    `;
    hubPane.appendChild(group);

    group.querySelector<HTMLButtonElement>('[data-admin-hub-open="extras-audit"]')?.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      getBridge()?.switchAdminTab('extras-audit', true);
    });
  }

  // 3) Mount 2 Panes inside #adminModalScrollBody: TR & EN Admin Ayarları + İşlem Geçmişi & Excel
  const panesHost = document.createElement('div');
  panesHost.innerHTML = `
    <!-- PANE: TR & EN ADMIN AYARLARI (YÖNETİCİ ONLY) -->
    <div id="adminPaneExtrasProgramAdmins" class="hidden space-y-4">
      <div class="admin-glass-section p-3.5 sm:p-4 space-y-3">
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">TR &amp; EN Admin Ayarları</h4>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Türkçe ve İngilizce programları için ayrı adminler, ayrı giriş şifreleri ve kısıtlı yetkiler belirleyin.</p>
          </div>
        </div>

        <div id="adminPaProgBar" class="segmented-pill-bar ios-pill-control p-1 rounded-2xl grid grid-cols-2 gap-1 items-center text-xs" role="tablist" aria-label="Program Admin Seçimi">
          <div id="adminPaProgIndicator" class="segmented-pill-indicator !rounded-xl"></div>
          <button type="button" data-pa-prog-tab="tr" class="py-2 px-3 rounded-xl font-semibold text-slate-900 dark:text-white transition-colors">Türkçe (TR) Adminler</button>
          <button type="button" data-pa-prog-tab="en" class="py-2 px-3 rounded-xl font-medium text-slate-600 dark:text-slate-300 transition-colors">İngilizce (EN) Adminler</button>
        </div>

        <div id="adminPaBodyWrap" class="space-y-3">
          <div class="rounded-2xl bg-indigo-500/10 border border-indigo-500/20 px-3 py-2 text-[11px] text-indigo-700 dark:text-indigo-300 leading-relaxed">
            Program adminleri kendi numaraları ve aşağıda belirlenen <strong>Admin Şifresi</strong> ile giriş yapar. Site ayarları, öğrenci yönetimi, hata kayıtları, işlem geçmişi ve admin atamaları sadece <strong>Yönetici Ayarları</strong> bölümünde kalır.
          </div>

          <!-- Program Admin Login Password -->
          <div class="space-y-2 ios-pill-control rounded-2xl p-3">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span id="lblPaPwdHeading" class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">TR Admin Giriş Şifresi</span>
              <span id="badgePaPwdStatus" class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">Şifre Belirlenmedi</span>
            </div>
            <div class="flex items-center gap-1.5">
              <input id="adminPaPwdInput" type="password" autocomplete="new-password" minlength="4" maxlength="64" placeholder="En az 4 karakterlik admin şifresi..." class="flex-1 min-w-0 ios-pill-control rounded-xl px-3 py-2 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
              <button id="btnAdminPaSavePwd" type="button" class="ios-press vibrant-cta-btn min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-bold shrink-0">Kaydet</button>
            </div>
            <p id="lblPaPwdHint" class="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug">TR adminleri giriş yaparken öğrenci numaralarının ardından bu şifreyi girer.</p>
            <div id="adminPaMissingKeyAlert" class="hidden rounded-xl bg-amber-500/12 border border-amber-500/30 px-2.5 py-2 text-[11px] font-medium text-amber-800 dark:text-amber-300 leading-snug">
              Önceki şifrede bulut yazma anahtarı eksik. Seçtiğiniz adminlerin işlem yapabilmesi için mevcut şifreyi yukarıya yazıp bir kez <strong>Kaydet</strong> butonuna basın.
            </div>
          </div>

          <!-- Add Admin by Student Number or Roster Search -->
          <div class="space-y-2 ios-pill-control rounded-2xl p-3">
            <span id="lblPaAddHeading" class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Öğrenci Numarasından TR Admin Seç</span>
            <div class="flex items-center gap-1.5">
              <input id="adminPaSearchInput" type="search" autocomplete="off" placeholder="Öğrenci numarası (01...) veya ad soyad yaz..." class="flex-1 min-w-0 ios-pill-control rounded-xl px-3 py-2 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
              <button id="btnAdminPaAddById" type="button" class="ios-press vibrant-cta-btn min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-bold shrink-0">Ekle</button>
            </div>
            <div id="adminPaStudentPickerResults" class="max-h-44 overflow-y-auto space-y-1"></div>
          </div>

          <!-- Assigned Admins List -->
          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2 px-0.5">
              <span id="lblPaAssignedHeading" class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Atanmış TR Adminler</span>
              <span id="lblPaAssignedCount" class="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">0</span>
            </div>
            <div id="adminPaAssignedList" class="space-y-1.5"></div>
          </div>
        </div>
      </div>

      <!-- Independent Restricted Permissions for Active Program (TR or EN) -->
      <div id="adminPaPermsCard" class="admin-glass-section p-3.5 sm:p-4 space-y-3">
        <div>
          <h4 id="lblPaPermsHeading" class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">TR Admin Kısıtlı Yetkileri</h4>
          <p id="lblPaPermsSub" class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">TR adminlerinin görebileceği ve düzenleyebileceği özellikleri seçin.</p>
        </div>
        <div id="adminPaPermsList" class="space-y-2"></div>
      </div>
    </div>

    <!-- PANE: İŞLEM GEÇMİŞİ & EXCEL DIŞA AKTARMA -->
    <div id="adminPaneExtrasAudit" class="hidden space-y-4">
      <div class="admin-glass-section p-3.5 sm:p-4 space-y-2.5">
        <div>
          <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Excel (CSV) Dışa Aktarma</h4>
          <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Türkçe karakter uyumlu (UTF-8 BOM) tablo olarak cihazınıza indirin.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <button id="btnAuditCsvStudents" type="button" class="ios-press ios-pill-control min-h-[40px] px-3 py-2 rounded-2xl text-xs font-bold text-blue-600 dark:text-blue-400">Öğrenci Listesi (.csv)</button>
          <button id="btnAuditCsvPolls" type="button" class="ios-press ios-pill-control min-h-[40px] px-3 py-2 rounded-2xl text-xs font-bold text-emerald-600 dark:text-emerald-400">Anket Sonuçları (.csv)</button>
          <button id="btnAuditCsvLog" type="button" class="ios-press ios-pill-control min-h-[40px] px-3 py-2 rounded-2xl text-xs font-bold text-amber-600 dark:text-amber-400">İşlem Geçmişi (.csv)</button>
        </div>
      </div>

      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 px-1 flex-wrap">
          <h4 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">İşlem Geçmişi (Kim Ne Değiştirdi?)</h4>
          <div class="flex items-center gap-2.5">
            <button id="btnAdminAuditOnlyAdmins" type="button" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-bold text-indigo-600 dark:text-indigo-400 transition">Sadece Adminler</button>
            <button id="btnAdminAuditClear" type="button" class="ios-press text-[11px] font-semibold text-rose-600 dark:text-rose-400">Geçmişi Temizle</button>
          </div>
        </div>
        <div id="adminAuditFilterChips" class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button type="button" data-audit-cat="" class="group-chip min-h-[32px] px-3 shrink-0 text-xs">Tümü</button>
          <button type="button" data-audit-cat="schedule" class="group-chip min-h-[32px] px-3 shrink-0 text-xs">Ders / Program</button>
          <button type="button" data-audit-cat="notice" class="group-chip min-h-[32px] px-3 shrink-0 text-xs">Duyuru</button>
          <button type="button" data-audit-cat="student" class="group-chip min-h-[32px] px-3 shrink-0 text-xs">Öğrenci</button>
          <button type="button" data-audit-cat="material" class="group-chip min-h-[32px] px-3 shrink-0 text-xs">PDF</button>
          <button type="button" data-audit-cat="settings" class="group-chip min-h-[32px] px-3 shrink-0 text-xs">Ayarlar</button>
        </div>
        <div id="adminAuditLogList" class="space-y-2"></div>
      </div>
    </div>

    <!-- PANE: AKTİF & GEÇMİŞ OTURUMLAR + CİHAZ / IP ENGELLEME (YÖNETİCİ ONLY) -->
    <div id="adminPaneExtrasAnalytics" class="hidden space-y-4">
      <div class="admin-glass-section p-3.5 sm:p-4 flex items-center justify-between gap-3 flex-wrap">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="relative flex h-2.5 w-2.5 shrink-0">
              <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span class="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
            </span>
            <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">Aktif &amp; Geçmiş Oturumlar</h4>
          </div>
          <p id="lblAnalyticsSub" class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Anlık kullanıcılar, geçmiş oturumlar, cihaz/IP detayları ve cihaz erişim engeli</p>
        </div>
        <button id="btnAnalyticsRefresh" type="button" class="ios-press ios-pill-control min-h-[34px] px-3 py-1.5 rounded-full text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 shrink-0">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
          <span>Yenile</span>
        </button>
      </div>

      <div id="adminAnalyticsWorkerHint" class="hidden rounded-2xl bg-amber-500/12 border border-amber-500/30 px-3.5 py-2.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 leading-relaxed">
        Canlı IP adresi, konum/ISP bilgisi ve sunucu seviyesinde tam cihaz/IP engelleme için güncellenmiş Cloudflare Worker kodunu (<span class="font-mono font-bold">cloudflare-worker-pdf-uploader.js</span>) Cloudflare Dashboard üzerinden yayınlayın. Mevcut cihaz engellemeleri yine yedek kanaldan çalışmaya devam eder.
      </div>

      <div id="adminAnalyticsError" class="hidden rounded-2xl bg-rose-500/12 border border-rose-500/30 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300"></div>

      <div class="grid grid-cols-2 gap-2.5">
        <div class="admin-glass-section p-3.5 space-y-1">
          <span class="text-[10.5px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Anlık Aktif</span>
          <div class="flex items-baseline gap-1.5">
            <span id="statAnalyticsActivePeople" class="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
            <span class="text-xs font-semibold text-slate-500 dark:text-slate-400">kişi</span>
          </div>
          <p id="statAnalyticsActiveDevices" class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">— cihaz · anlık çevrimiçi</p>
        </div>

        <div class="admin-glass-section p-3.5 space-y-1">
          <span class="text-[10.5px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">Bugün Farklı</span>
          <div class="flex items-baseline gap-1.5">
            <span id="statAnalyticsTodayPeople" class="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
            <span class="text-xs font-semibold text-slate-500 dark:text-slate-400">kişi</span>
          </div>
          <p id="statAnalyticsTodayDevices" class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">— cihaz · 00:00'dan beri</p>
        </div>

        <div class="admin-glass-section p-3.5 space-y-1">
          <span class="text-[10.5px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">Son 7 Gün Farklı</span>
          <div class="flex items-baseline gap-1.5">
            <span id="statAnalytics7dPeople" class="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
            <span class="text-xs font-semibold text-slate-500 dark:text-slate-400">kişi</span>
          </div>
          <p id="statAnalytics24hPeople" class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">Son 24 sa: — kişi</p>
        </div>

        <div class="admin-glass-section p-3.5 space-y-1">
          <span class="text-[10.5px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">Toplam Cihaz</span>
          <div class="flex items-baseline gap-1.5">
            <span id="statAnalyticsTotalDevices" class="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
            <span class="text-xs font-semibold text-slate-500 dark:text-slate-400">cihaz</span>
          </div>
          <p id="statAnalytics30dPeople" class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">Son 30 gün: — farklı kişi</p>
        </div>
      </div>

      <div id="adminAnalyticsBreakdown" class="admin-glass-section p-3.5 sm:p-4 space-y-3"></div>

      <!-- SESSIONS TABS + SEARCH + INLINE BLOCK SHEET -->
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 px-1">
          <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Oturumlar &amp; Cihaz Yönetimi</span>
          <span id="lblAnalyticsLastSync" class="text-[10.5px] text-slate-400 tabular-nums"></span>
        </div>

        <div id="adminAnalyticsSubBar" class="segmented-pill-bar ios-pill-control p-1 rounded-2xl grid grid-cols-3 gap-1 items-center text-[11px] sm:text-xs" role="tablist" aria-label="Oturum Görünümü">
          <div id="adminAnalyticsSubIndicator" class="segmented-pill-indicator !rounded-xl"></div>
          <button type="button" data-analytics-subtab="active" class="py-2 px-2 rounded-xl font-semibold text-slate-900 dark:text-white transition-colors truncate">Aktif (0)</button>
          <button type="button" data-analytics-subtab="history" class="py-2 px-2 rounded-xl font-medium text-slate-600 dark:text-slate-300 transition-colors truncate">Geçmiş (0)</button>
          <button type="button" data-analytics-subtab="blocked" class="py-2 px-2 rounded-xl font-medium text-slate-600 dark:text-slate-300 transition-colors truncate">Engelli (0)</button>
        </div>

        <div id="adminAnalyticsFilterRow" class="flex items-center gap-1.5">
          <input id="inpAnalyticsSessionSearch" type="search" autocomplete="off" placeholder="İsim, okul no, telefon, IP veya konum ara..." class="flex-1 min-w-0 ios-pill-control rounded-2xl px-3.5 py-2 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
          <button id="btnAnalyticsOnlyStudents" type="button" class="ios-press px-3 py-2 rounded-2xl ios-pill-control text-[11px] font-bold text-slate-600 dark:text-slate-300 shrink-0 transition">Giriş Yapanlar</button>
        </div>

        <!-- Inline Live Remote Intervention Composer (<=5s Kill-Switch) -->
        <div id="adminAnalyticsCommandSheet" class="hidden admin-glass-section p-3.5 space-y-3 border border-amber-500/35">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <span class="text-[10.5px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">Canlı Uzaktan Müdahale (≤ 5 sn)</span>
              <p id="lblAnalyticsCommandTarget" class="text-xs font-bold text-slate-900 dark:text-white truncate mt-0.5"></p>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">Seçili çevrimiçi cihaza en geç 5 saniye içinde uygulanacak anlık komut gönderir.</p>
            </div>
            <button id="btnAnalyticsCommandCancel" type="button" class="text-xs font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0">Kapat</button>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button id="btnAnalyticsCmdLogout" type="button" class="ios-press px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 transition">
              <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/></svg>
              <span>Oturumu Düşür</span>
            </button>
            <button id="btnAnalyticsCmdReload" type="button" class="ios-press px-3 py-2 rounded-xl analytics-accent-chip text-xs font-bold flex items-center justify-center gap-1.5 transition">
              <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
              <span>Zorla Yenile</span>
            </button>
          </div>

          <div class="pt-2 border-t border-slate-200/60 dark:border-slate-800/75 space-y-2">
            <span class="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Ekrana Anlık Uyarı Mesajı Fırlat</span>
            <input id="inpAnalyticsCmdTitle" type="text" maxlength="100" autocomplete="off" placeholder="Uyarı başlığı (örn. Yönetici Uyarısı)" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white placeholder:text-slate-400" />
            <textarea id="inpAnalyticsCmdMsg" rows="2" maxlength="400" autocomplete="off" placeholder="Cihaz ekranında tam ortada görünecek mesajı yazın..." class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"></textarea>
            <div class="flex justify-end">
              <button id="btnAnalyticsCmdAlert" type="button" class="ios-press px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-sm transition">Uyarı Mesajı Fırlat</button>
            </div>
          </div>
        </div>

        <!-- Inline Non-Account Device Block Composer -->
        <div id="adminAnalyticsBlockSheet" class="hidden admin-glass-section p-3.5 space-y-2.5 border border-rose-500/35">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <span class="text-[10.5px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">Cihaz Erişimini Engelle</span>
              <p id="lblAnalyticsBlockTarget" class="text-xs font-bold text-slate-900 dark:text-white truncate mt-0.5"></p>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">Yalnızca seçilen telefon/cihaz engellenir; öğrenci numarası başka cihazlardan bağlanmaya devam edebilir.</p>
            </div>
            <button id="btnAnalyticsBlockCancel" type="button" class="text-xs font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0">Kapat</button>
          </div>
          <input id="inpAnalyticsBlockReason" type="text" maxlength="240" autocomplete="off" placeholder="Engelleme sebebi (isteğe bağlı — cihaz ekranında görünür)" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400" />
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 mr-1">Süre:</span>
            <button type="button" data-dev-block-dur="24h" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-700 dark:text-slate-200">24 Saat</button>
            <button type="button" data-dev-block-dur="7d" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-slate-700 dark:text-slate-200">7 Gün</button>
            <button type="button" data-dev-block-dur="forever" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold text-rose-600 dark:text-rose-400">Süresiz</button>
          </div>
          <label id="wrapAnalyticsIncognitoGuard" class="flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input id="chkAnalyticsIncognitoGuard" type="checkbox" checked class="rounded border-slate-300 text-rose-600 focus:ring-rose-500" />
            <span>Çapraz tarayıcı &amp; gizli sekme koruması (Farklı tarayıcı ve gizli sekmeyi engelle)</span>
          </label>
          <label id="wrapAnalyticsAlsoBlockIp" class="hidden flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input id="chkAnalyticsAlsoBlockIp" type="checkbox" class="rounded border-slate-300 text-rose-600 focus:ring-rose-500" />
            <span id="lblAnalyticsAlsoBlockIp">Bu cihazın IP adresini de engelle</span>
          </label>
          <div class="flex items-center justify-end gap-2 pt-1">
            <button id="btnAnalyticsBlockSubmit" type="button" class="ios-press px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm">Cihazı Engelle</button>
          </div>
        </div>

        <!-- Manual IP Block Composer (Shown inside Engelliler tab) -->
        <div id="adminAnalyticsManualIpBox" class="hidden admin-glass-section p-3 space-y-2">
          <span class="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Manuel IP Engelle</span>
          <div class="flex items-center gap-1.5">
            <input id="inpAnalyticsManualIp" type="text" autocomplete="off" placeholder="IP adresi (örn. 192.168.1.1)" class="flex-1 min-w-0 ios-pill-control rounded-xl px-3 py-2 text-xs font-mono text-slate-900 dark:text-white placeholder:text-slate-400" />
            <button id="btnAnalyticsManualIpBlock" type="button" class="ios-press px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0">IP Engelle</button>
          </div>
        </div>

        <div id="adminAnalyticsActiveList" class="space-y-2"></div>

        <div id="adminAnalyticsLoadMoreWrap" class="hidden pt-1 text-center">
          <button id="btnAnalyticsLoadMore" type="button" class="ios-press ios-pill-control px-4 py-2 rounded-full text-xs font-bold text-slate-700 dark:text-slate-200">Daha Fazla Göster (+30)</button>
        </div>
      </div>
    </div>
  `;
  while (panesHost.firstElementChild) {
    scrollBody.appendChild(panesHost.firstElementChild);
  }

  // ==================== 4) ENHANCE #adminStudentEditorCard (ACCESS RESTRICTION & NOTE) ====================
  const studentEditorCard = document.getElementById('adminStudentEditorCard');
  let editingStudentHash = '';
  let editingStudentLabel = '';
  let restrictedDraft = false;
  let restrictedUntilDraft = 0;

  if (studentEditorCard && !document.getElementById('adminStudentPowerPanel')) {
    const saveFooter = document.getElementById('btnAdminSaveStudentEdit')?.closest('.flex');
    const powerPanel = document.createElement('div');
    powerPanel.id = 'adminStudentPowerPanel';
    powerPanel.className = 'pt-3 border-t border-slate-200/60 dark:border-slate-800/80 space-y-3';
    powerPanel.innerHTML = `
      <span class="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Erişim Durumu &amp; Yönetici Notu</span>
      <div id="adminStudentMetaSummary" class="text-[11px] text-slate-500 dark:text-slate-400 ios-pill-control rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap"></div>

      <div class="ios-pill-control rounded-2xl p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div>
            <span class="block text-xs font-bold text-slate-800 dark:text-slate-100">Geçici Erişim Kısıtlaması</span>
            <span id="lblAdminStuRestrictStatus" class="block text-[10.5px] text-slate-500 dark:text-slate-400">Erişim normal</span>
          </div>
          <button id="btnAdminStuRestrictToggle" type="button" role="switch" aria-checked="false" class="ios-toggle-switch shrink-0">
            <span class="ios-toggle-knob"></span>
          </button>
        </div>
        <div id="adminStuRestrictDetails" class="hidden space-y-2 pt-1">
          <input id="adminStuRestrictReason" type="text" maxlength="240" autocomplete="off" placeholder="Kısıtlama açıklaması (öğrenci ekranında görünür)" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400" />
          <div class="flex items-center gap-1.5 flex-wrap">
            <button type="button" data-stu-res-dur="24h" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">+24 saat</button>
            <button type="button" data-stu-res-dur="7d" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">+7 gün</button>
            <button type="button" data-stu-res-dur="forever" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-rose-600 dark:text-rose-400">Süresiz</button>
          </div>
        </div>
      </div>

      <input id="adminStuNoteInput" type="text" maxlength="300" autocomplete="off" placeholder="Yönetici özel notu (sadece yöneticiler görür)" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400" />
    `;
    if (saveFooter && saveFooter.parentElement === studentEditorCard) {
      studentEditorCard.insertBefore(powerPanel, saveFooter);
    } else {
      studentEditorCard.appendChild(powerPanel);
    }
  }

  // Add Students CSV export button next to #adminStudentsCountLabel
  const countLbl = document.getElementById('adminStudentsCountLabel');
  if (countLbl && countLbl.parentElement && !document.getElementById('btnAdminStudentsExportCsv')) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-2 px-1';
    countLbl.parentElement.insertBefore(row, countLbl);
    row.appendChild(countLbl);
    const csvBtn = document.createElement('button');
    csvBtn.id = 'btnAdminStudentsExportCsv';
    csvBtn.type = 'button';
    csvBtn.className = 'ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-semibold text-blue-600 dark:text-blue-400 shrink-0';
    csvBtn.textContent = 'Excel (CSV) İndir';
    csvBtn.addEventListener('click', () => {
      getBridge()?.triggerHaptic('selection');
      exportCsvByKind('students');
    });
    row.appendChild(csvBtn);
  }

  // ==================== STUDENT EDITOR POWER BINDINGS ====================
  const syncStudentPowerUI = () => {
    const toggleBtn = document.getElementById('btnAdminStuRestrictToggle');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-checked', restrictedDraft ? 'true' : 'false');
      toggleBtn.classList.toggle('is-on', restrictedDraft);
    }
    const resDetails = document.getElementById('adminStuRestrictDetails');
    if (resDetails) resDetails.classList.toggle('hidden', !restrictedDraft);
    const resLbl = document.getElementById('lblAdminStuRestrictStatus');
    if (resLbl) {
      if (!restrictedDraft) {
        resLbl.textContent = 'Erişim normal';
      } else if (restrictedUntilDraft > 0) {
        resLbl.textContent = `Kısıtlı · Bitiş: ${formatDtShort(restrictedUntilDraft)}`;
      } else {
        resLbl.textContent = 'Kısıtlı (Süresiz)';
      }
    }
  };

  const loadEditingStudentMeta = (student: AdminStudentRecord | null) => {
    if (!student || !student.authHash) {
      editingStudentHash = '';
      editingStudentLabel = '';
      return;
    }
    editingStudentHash = student.authHash;
    editingStudentLabel = `${toUpperTr(student.name)} (${student.maskedId})`;
    const meta = getStudentAdminMeta(student.authHash);
    restrictedDraft = isStudentCurrentlyRestricted(meta);
    restrictedUntilDraft = meta.restrictedUntilMs || 0;
    const reasonInp = document.getElementById('adminStuRestrictReason') as HTMLInputElement | null;
    const noteInp = document.getElementById('adminStuNoteInput') as HTMLInputElement | null;
    if (reasonInp) reasonInp.value = meta.restrictedReason || '';
    if (noteInp) noteInp.value = meta.adminNote || '';
    const sumEl = document.getElementById('adminStudentMetaSummary');
    if (sumEl) {
      const lastSeen = meta.lastSeenMs > 0 ? formatDtShort(meta.lastSeenMs) : 'Henüz kaydedilmedi';
      const dev = meta.lastDevice || 'Bilinmiyor';
      const cfg = getProgramAdminsConfig();
      const progRoles: string[] = [];
      if (cfg.trAdmins.some((a) => a.authHash === student.authHash)) progRoles.push('TR Admin');
      if (cfg.enAdmins.some((a) => a.authHash === student.authHash)) progRoles.push('EN Admin');
      const roleHtml = progRoles.length
        ? `<span class="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-bold text-[10px]">${escapeHtml(progRoles.join(' · '))}</span>`
        : '';
      sumEl.innerHTML = `<span>Son aktiflik: <strong class="text-slate-700 dark:text-slate-200">${escapeHtml(lastSeen)}</strong></span><span>Cihaz: <strong class="text-slate-700 dark:text-slate-200">${escapeHtml(dev)}</strong></span>${roleHtml}`;
    }
    syncStudentPowerUI();
  };

  window.addEventListener('inonu-admin-student-editing', (ev: Event) => {
    const detail = (ev as CustomEvent<{ student?: AdminStudentRecord | null }>).detail;
    loadEditingStudentMeta(detail?.student || getBridge()?.getEditingStudent?.() || null);
  });

  document.getElementById('btnAdminStuRestrictToggle')?.addEventListener('click', () => {
    restrictedDraft = !restrictedDraft;
    if (!restrictedDraft) restrictedUntilDraft = 0;
    syncStudentPowerUI();
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('adminStudentPowerPanel')?.addEventListener('click', (e) => {
    const durBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-stu-res-dur]');
    if (!durBtn) return;
    const d = durBtn.dataset.stuResDur || '';
    if (d === '24h') restrictedUntilDraft = Date.now() + 24 * 60 * 60 * 1000;
    else if (d === '7d') restrictedUntilDraft = Date.now() + 7 * 24 * 60 * 60 * 1000;
    else restrictedUntilDraft = 0;
    restrictedDraft = true;
    syncStudentPowerUI();
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('btnAdminSaveStudentEdit')?.addEventListener('click', () => {
    if (!editingStudentHash) return;
    const reasonInp = document.getElementById('adminStuRestrictReason') as HTMLInputElement | null;
    const noteInp = document.getElementById('adminStuNoteInput') as HTMLInputElement | null;
    void saveStudentAdminMeta(
      editingStudentHash,
      {
        restricted: restrictedDraft,
        restrictedReason: reasonInp?.value.trim() || '',
        restrictedUntilMs: restrictedDraft ? restrictedUntilDraft : 0,
        adminNote: noteInp?.value.trim() || '',
      },
      editingStudentLabel,
    );
  });

  // ==================== TR & EN PROGRAM ADMINS LOGIC ====================
  let activePaProg: 'tr' | 'en' = 'tr';
  const paSearchInp = document.getElementById('adminPaSearchInput') as HTMLInputElement;
  const paPwdInp = document.getElementById('adminPaPwdInput') as HTMLInputElement;
  const paPickerResults = document.getElementById('adminPaStudentPickerResults') as HTMLDivElement;
  const paAssignedList = document.getElementById('adminPaAssignedList') as HTMLDivElement;
  const paPermsList = document.getElementById('adminPaPermsList') as HTMLDivElement;

  const syncPaProgIndicator = (animate = true) => {
    const bar = document.getElementById('adminPaProgBar');
    const ind = document.getElementById('adminPaProgIndicator') as HTMLElement | null;
    if (!bar || !ind) return;
    let activeBtn: HTMLElement | null = null;
    bar.querySelectorAll<HTMLButtonElement>('[data-pa-prog-tab]').forEach((b) => {
      const isAct = b.dataset.paProgTab === activePaProg;
      if (isAct) activeBtn = b;
      b.classList.toggle('font-semibold', isAct);
      b.classList.toggle('font-medium', !isAct);
      b.classList.toggle('text-slate-900', isAct);
      b.classList.toggle('dark:text-white', isAct);
      b.classList.toggle('text-slate-600', !isAct);
      b.classList.toggle('dark:text-slate-300', !isAct);
    });
    if (!activeBtn) return;
    const btnEl = activeBtn as HTMLElement;
    const w = btnEl.offsetWidth;
    if (w <= 0) return;
    if (!animate) {
      ind.style.transition = 'none';
      ind.style.width = `${w}px`;
      ind.style.transform = `translate3d(${btnEl.offsetLeft}px, 0, 0)`;
      ind.style.opacity = '1';
      void ind.offsetWidth;
      ind.style.transition = '';
    } else {
      ind.style.width = `${w}px`;
      ind.style.transform = `translate3d(${btnEl.offsetLeft}px, 0, 0)`;
      ind.style.opacity = '1';
    }
  };

  const renderProgramAdminsPane = (animateSwitchDir: '' | 'left' | 'right' = '') => {
    const cfg = getProgramAdminsConfig();
    const progUpper = activePaProg.toUpperCase();
    const progLabel = activePaProg === 'en' ? 'İngilizce (EN)' : 'Türkçe (TR)';

    syncPaProgIndicator(Boolean(animateSwitchDir));

    if (animateSwitchDir) {
      const bodyWrap = document.getElementById('adminPaBodyWrap');
      const permsCard = document.getElementById('adminPaPermsCard');
      if (bodyWrap) replayPaneEnter(bodyWrap, animateSwitchDir);
      if (permsCard) replayPaneEnter(permsCard, animateSwitchDir);
    }

    const pwdHeading = document.getElementById('lblPaPwdHeading');
    if (pwdHeading) pwdHeading.textContent = `${progUpper} Admin Giriş Şifresi`;
    const pwdHint = document.getElementById('lblPaPwdHint');
    if (pwdHint) pwdHint.textContent = `${progLabel} adminleri giriş yaparken öğrenci numaralarının ardından bu şifreyi girer.`;
    const hasPwd = Boolean(activePaProg === 'en' ? cfg.enPasswordHash : cfg.trPasswordHash);
    const hasWriteKey = hasProgramAdminWriteKey(activePaProg);
    const pwdBadge = document.getElementById('badgePaPwdStatus');
    if (pwdBadge) {
      if (hasPwd && !hasWriteKey) {
        pwdBadge.textContent = 'Bulut Anahtarı Eksik';
        pwdBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300';
      } else {
        pwdBadge.textContent = hasPwd ? 'Şifre Tanımlı' : 'Şifre Belirlenmedi';
        pwdBadge.className = hasPwd
          ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
          : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300';
      }
    }
    const missingKeyAlert = document.getElementById('adminPaMissingKeyAlert');
    if (missingKeyAlert) {
      missingKeyAlert.classList.toggle('hidden', !(hasPwd && !hasWriteKey));
    }

    const addHeading = document.getElementById('lblPaAddHeading');
    if (addHeading) addHeading.textContent = `Öğrenci Numarasından ${progUpper} Admin Seç`;
    const assignedHeading = document.getElementById('lblPaAssignedHeading');
    if (assignedHeading) assignedHeading.textContent = `Atanmış ${progLabel} Adminleri`;
    const permsHeading = document.getElementById('lblPaPermsHeading');
    if (permsHeading) permsHeading.textContent = `${progUpper} Admin Kısıtlı Yetkileri`;
    const permsSub = document.getElementById('lblPaPermsSub');
    if (permsSub) permsSub.textContent = `${progLabel} adminlerinin kendi programında kullanabileceği özellikleri seçin.`;

    const assigned = activePaProg === 'en' ? cfg.enAdmins : cfg.trAdmins;
    const assignedCountEl = document.getElementById('lblPaAssignedCount');
    if (assignedCountEl) assignedCountEl.textContent = `${assigned.length} kişi`;

    if (paAssignedList) {
      if (assigned.length === 0) {
        paAssignedList.innerHTML = `<div class="ios-pill-control rounded-2xl p-4 text-center text-xs text-slate-500 dark:text-slate-400">Henüz ${escapeHtml(progUpper)} admin atanmadı. Yukarıdan öğrenci numarası ile seçebilirsiniz.</div>`;
      } else {
        paAssignedList.innerHTML = assigned
          .map(
            (a, idx) => `
            <div class="ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 admin-stagger-item" style="--admin-delay:${Math.min(idx, 8) * 24}ms">
              <div class="min-w-0">
                <p class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(toUpperTr(a.name))}</p>
                <p class="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">${escapeHtml(a.maskedId)} · ${escapeHtml(progUpper)} ADMİN</p>
              </div>
              <button type="button" data-pa-remove="${escapeHtml(a.authHash)}" class="ios-press px-3 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-[11px] font-semibold shrink-0">Kaldır</button>
            </div>
          `,
          )
          .join('');
      }
    }

    // Student picker results
    if (paPickerResults) {
      const assignedSet = new Set(assigned.map((a) => a.authHash));
      const allStudents = getBridge()?.getAdminStudents?.() || [];
      const qRaw = (paSearchInp?.value || '').trim();
      const q = qRaw.toLocaleLowerCase('tr-TR');
      const digitsOnly = qRaw.replace(/\D+/g, '');

      const matches = allStudents
        .filter((s) => {
          if (!s.authHash || assignedSet.has(s.authHash)) return false;
          if (!q) return (s.lang || 'tr') === activePaProg;
          const hay = `${s.name} ${s.maskedId} ${s.last4} ${s.mbu} ${s.lang}`.toLocaleLowerCase('tr-TR');
          return hay.includes(q);
        })
        .sort((a, b) => {
          const aMatch = (a.lang || 'tr') === activePaProg ? 0 : 1;
          const bMatch = (b.lang || 'tr') === activePaProg ? 0 : 1;
          if (aMatch !== bMatch) return aMatch - bMatch;
          return toUpperTr(a.name).localeCompare(toUpperTr(b.name), 'tr');
        })
        .slice(0, 12);

      if (matches.length === 0) {
        if (/^01\d{9}$/.test(digitsOnly)) {
          paPickerResults.innerHTML = `<div class="px-2 py-2 text-[11px] text-blue-600 dark:text-blue-400 font-semibold">Öğrenci numarası hazır (${escapeHtml(digitsOnly)}) — "Ekle" butonuna dokunarak ${escapeHtml(progUpper)} admin olarak atayabilirsiniz.</div>`;
        } else if (allStudents.length === 0) {
          paPickerResults.innerHTML = `<div class="px-2 py-2 text-[11px] text-slate-400">Öğrenci listesi yükleniyor veya doğrudan 11 haneli öğrenci numarası (01...) yazıp Ekle'ye basın.</div>`;
        } else {
          paPickerResults.innerHTML = `<div class="px-2 py-2 text-[11px] text-slate-400">Eşleşen öğrenci bulunamadı. 11 haneli öğrenci numarasını (01...) doğrudan yazıp ekleyebilirsiniz.</div>`;
        }
      } else {
        paPickerResults.innerHTML = matches
          .map(
            (s) => `
            <button type="button" data-pa-pick-hash="${escapeHtml(s.authHash)}" class="w-full text-left px-3 py-2 rounded-xl hover:bg-blue-500/10 flex items-center justify-between gap-2 transition">
              <div class="min-w-0">
                <span class="block text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(toUpperTr(s.name))}</span>
                <span class="block text-[10.5px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">${escapeHtml(s.maskedId)} · ${(s.lang || 'tr').toUpperCase()}${s.mbu ? ` · MBU ${escapeHtml(s.mbu)}` : ''}</span>
              </div>
              <span class="px-2.5 py-1 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400 text-[10.5px] font-bold shrink-0">+ ${escapeHtml(progUpper)} Admin</span>
            </button>
          `,
          )
          .join('');
      }
    }

    // Independent Restricted Permissions Toggles for activePaProg
    if (paPermsList) {
      const perms = activePaProg === 'en' ? cfg.enPermissions : cfg.trPermissions;
      paPermsList.innerHTML = PROGRAM_ADMIN_PERM_META.map((item) => {
        const on = Boolean(perms[item.key]);
        return `
          <div class="ios-pill-control rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <span class="block text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-tight">${escapeHtml(item.title)}</span>
              <span class="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(item.desc)}</span>
            </div>
            <button type="button" data-pa-perm-key="${item.key}" role="switch" aria-checked="${on ? 'true' : 'false'}" class="ios-toggle-switch shrink-0 ${on ? 'is-on' : ''}">
              <span class="ios-toggle-knob"></span>
            </button>
          </div>
        `;
      }).join('');
    }
  };

  document.querySelectorAll<HTMLButtonElement>('[data-pa-prog-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextProg = btn.dataset.paProgTab === 'en' ? 'en' : 'tr';
      if (nextProg === activePaProg) return;
      const dir = nextProg === 'en' ? 'right' : 'left';
      activePaProg = nextProg;
      if (paPwdInp) paPwdInp.value = '';
      renderProgramAdminsPane(dir);
      getBridge()?.triggerHaptic('selection');
    });
  });

  document.getElementById('btnAdminPaSavePwd')?.addEventListener('click', async () => {
    const val = (paPwdInp?.value || '').trim();
    if (val.length < 4) {
      getBridge()?.showToast('Admin şifresi en az 4 karakter olmalıdır.');
      paPwdInp?.focus();
      return;
    }
    const saveBtn = document.getElementById('btnAdminPaSavePwd') as HTMLButtonElement | null;
    if (saveBtn) saveBtn.disabled = true;
    try {
      await saveProgramAdminPassword(activePaProg, val);
      if (paPwdInp) paPwdInp.value = '';
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(`${activePaProg.toUpperCase()} Admin giriş şifresi kaydedildi.`);
      renderProgramAdminsPane();
    } catch (err) {
      getBridge()?.showToast(err instanceof Error ? err.message : 'Şifre kaydedilemedi.');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  paSearchInp?.addEventListener('input', () => renderProgramAdminsPane());

  paPickerResults?.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-pa-pick-hash]');
    if (!btn) return;
    const hash = btn.dataset.paPickHash || '';
    const allStudents = getBridge()?.getAdminStudents?.() || [];
    const stu = allStudents.find((s) => s.authHash === hash);
    if (!stu) return;
    btn.disabled = true;
    try {
      await addProgramAdmin(activePaProg, {
        authHash: stu.authHash,
        name: toUpperTr(stu.name),
        maskedId: stu.maskedId,
        last4: stu.last4,
      });
      if (paSearchInp) paSearchInp.value = '';
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(`${toUpperTr(stu.name)} → ${activePaProg.toUpperCase()} Admin olarak atandı.`);
      renderProgramAdminsPane();
    } catch (err) {
      getBridge()?.showToast(err instanceof Error ? err.message : 'Admin eklenemedi.');
    }
  });

  document.getElementById('btnAdminPaAddById')?.addEventListener('click', async () => {
    const raw = (paSearchInp?.value || '').trim();
    const sid = normalizeStudentId(raw);
    if (!/^01\d{9}$/.test(sid)) {
      getBridge()?.showToast('Lütfen 01 ile başlayan 11 haneli geçerli bir öğrenci numarası girin veya listeden seçin.');
      return;
    }
    const authHash = hashStudentId(sid);
    const allStudents = getBridge()?.getAdminStudents?.() || [];
    const rosterStu = allStudents.find((s) => s.authHash === authHash);
    const allowMatch = verifyStudentId(sid);
    const resolvedName = toUpperTr(rosterStu?.name || allowMatch?.name || `ÖĞRENCİ •••${sid.slice(-4)}`);
    try {
      await addProgramAdmin(activePaProg, {
        authHash,
        name: resolvedName,
        maskedId: sid,
        last4: sid.slice(-4),
      });
      if (paSearchInp) paSearchInp.value = '';
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(`${resolvedName} (${sid}) → ${activePaProg.toUpperCase()} Admin olarak eklendi.`);
      renderProgramAdminsPane();
    } catch (err) {
      getBridge()?.showToast(err instanceof Error ? err.message : 'Admin eklenemedi.');
    }
  });

  paAssignedList?.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-pa-remove]');
    if (!btn) return;
    const hash = btn.dataset.paRemove || '';
    if (!hash) return;
    btn.disabled = true;
    try {
      await removeProgramAdmin(activePaProg, hash);
      getBridge()?.triggerHaptic('selection');
      getBridge()?.showToast(`${activePaProg.toUpperCase()} admin yetkisi kaldırıldı.`);
      renderProgramAdminsPane();
    } catch (err) {
      getBridge()?.showToast(err instanceof Error ? err.message : 'Admin kaldırılamadı.');
    } finally {
      btn.disabled = false;
    }
  });

  paPermsList?.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-pa-perm-key]');
    if (!btn) return;
    const key = btn.dataset.paPermKey as keyof ProgramAdminPermissions | undefined;
    if (!key) return;
    const cfg = getProgramAdminsConfig();
    const curPerms = activePaProg === 'en' ? cfg.enPermissions : cfg.trPermissions;
    const prevVal = Boolean(curPerms[key]);
    const nextVal = !prevVal;
    // Animate switch toggle in-place smoothly without rebuilding the entire list
    btn.classList.toggle('is-on', nextVal);
    btn.setAttribute('aria-checked', nextVal ? 'true' : 'false');
    btn.disabled = true;
    try {
      await saveProgramAdminPermissions(activePaProg, { [key]: nextVal });
      getBridge()?.triggerHaptic('selection');
    } catch (err) {
      btn.classList.toggle('is-on', prevVal);
      btn.setAttribute('aria-checked', prevVal ? 'true' : 'false');
      getBridge()?.showToast(err instanceof Error ? err.message : 'Yetki güncellenemedi.');
    } finally {
      btn.disabled = false;
    }
  });

  // ==================== AUDIT LOG & CSV LOGIC ====================
  let auditCatFilter = '';
  let auditOnlyAdmins = false;
  document.getElementById('btnAuditCsvStudents')?.addEventListener('click', () => exportCsvByKind('students'));
  document.getElementById('btnAuditCsvPolls')?.addEventListener('click', () => exportCsvByKind('polls'));
  document.getElementById('btnAuditCsvLog')?.addEventListener('click', () => exportCsvByKind('audit'));

  document.getElementById('btnAdminAuditOnlyAdmins')?.addEventListener('click', () => {
    auditOnlyAdmins = !auditOnlyAdmins;
    renderPowerLists(true);
    getBridge()?.triggerHaptic('selection');
  });

  document.getElementById('btnAdminAuditClear')?.addEventListener('click', async () => {
    await clearAuditLog();
    getBridge()?.triggerHaptic('selection');
    getBridge()?.showToast('İşlem geçmişi temizlendi.');
  });

  document.getElementById('adminAuditFilterChips')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-audit-cat]');
    if (!btn) return;
    auditCatFilter = btn.dataset.auditCat || '';
    renderPowerLists();
    getBridge()?.triggerHaptic('selection');
  });

  // ==================== LIST RENDERERS ====================
  const renderPowerLists = (force = false) => {
    const modalEl = document.getElementById('adminModal');
    if (!force && (!modalEl || modalEl.classList.contains('hidden'))) return;
    const activeTab = getBridge()?.getAdminActiveTab?.() || 'hub';
    const store = getLiveStore();
    const cfg = getProgramAdminsConfig();

    const cPa = document.getElementById('countHubProgramAdmins');
    if (cPa) cPa.textContent = String(cfg.trAdmins.length + cfg.enAdmins.length);

    const cAud = document.getElementById('countHubAudit');
    if (cAud) cAud.textContent = String(store.auditLog.length);

    if (force || activeTab === 'extras-program-admins') {
      renderProgramAdminsPane();
    }

    if (!force && activeTab !== 'extras-audit') return;

    // Audit Log filters & list
    const onlyAdminsBtn = document.getElementById('btnAdminAuditOnlyAdmins');
    if (onlyAdminsBtn) {
      onlyAdminsBtn.classList.toggle('bg-indigo-600', auditOnlyAdmins);
      onlyAdminsBtn.classList.toggle('text-white', auditOnlyAdmins);
      onlyAdminsBtn.classList.toggle('dark:text-white', auditOnlyAdmins);
      onlyAdminsBtn.classList.toggle('text-indigo-600', !auditOnlyAdmins);
      onlyAdminsBtn.classList.toggle('dark:text-indigo-400', !auditOnlyAdmins);
      onlyAdminsBtn.textContent = auditOnlyAdmins ? 'Sadece Adminler ✓' : 'Sadece Adminler';
    }
    document.querySelectorAll<HTMLButtonElement>('[data-audit-cat]').forEach((b) => {
      b.classList.toggle('group-chip-active', (b.dataset.auditCat || '') === auditCatFilter);
    });
    const auditList = document.getElementById('adminAuditLogList');
    if (auditList) {
      const filtered = store.auditLog.filter((e) => {
        if (auditOnlyAdmins && e.actorRole !== 'assistant') return false;
        if (auditCatFilter && e.category !== auditCatFilter) return false;
        return true;
      });
      if (filtered.length === 0) {
        auditList.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400">${auditOnlyAdmins ? 'Adminlere ait bu filtrede işlem kaydı bulunmuyor.' : 'Bu filtrede işlem kaydı bulunmuyor.'}</div>`;
      } else {
        auditList.innerHTML = filtered
          .map((entry) => {
            const roleText = formatActorRoleLabel(entry);
            const roleBadge =
              entry.actorRole === 'assistant'
                ? `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">${escapeHtml(roleText)}</span>`
                : `<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400">Yönetici</span>`;
            const canUndo = Boolean(entry.undoType && !entry.undone);
            return `
              <div class="ios-pill-control rounded-2xl p-3 flex items-start justify-between gap-2.5">
                <div class="min-w-0 space-y-0.5">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    ${roleBadge}
                    <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200">${escapeHtml(toUpperTr(entry.actorName))}</span>
                    <span class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(formatDtShort(entry.ts))}</span>
                  </div>
                  <p class="text-xs font-bold text-slate-900 dark:text-white">${escapeHtml(entry.actionLabel)}</p>
                  ${entry.detail ? `<p class="text-[11px] text-slate-500 dark:text-slate-400 break-words">${escapeHtml(entry.detail)}</p>` : ''}
                </div>
                <div class="shrink-0">
                  ${
                    entry.undone
                      ? `<span class="px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">Geri Alındı</span>`
                      : canUndo
                        ? `<button type="button" data-audit-undo="${escapeHtml(entry.id)}" class="ios-press px-3 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold">Geri Al</button>`
                        : ''
                  }
                </div>
              </div>
            `;
          })
          .join('');
      }
    }
  };

  scrollBody.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const undoBtn = t.closest<HTMLButtonElement>('[data-audit-undo]');
    if (undoBtn) {
      undoBtn.disabled = true;
      const res = await undoAuditEntry(undoBtn.dataset.auditUndo || '');
      getBridge()?.triggerHaptic(res.ok ? 'success' : 'error');
      getBridge()?.showToast(res.message);
    }
  });

  // ==================== USAGE & VISITOR ANALYTICS RENDERER ====================
  let analyticsSubTab: 'active' | 'history' | 'blocked' = 'active';
  let analyticsNextSubAnimate = false;
  let analyticsSearchQuery = '';
  let analyticsOnlyLoggedIn = false;
  let analyticsVisibleLimit = 30;
  let latestAnalyticsSummary: VisitorAnalyticsSummary | null = null;
  const expandedSessionDetails = new Set<string>();
  let blockDraftTarget: AppVisitorDoc | null = null;
  let blockDraftDuration: '24h' | '7d' | 'forever' = 'forever';
  let commandDraftTarget: AppVisitorDoc | null = null;

  const formatRelativeSec = (ms: number): string => {
    if (!ms) return '—';
    const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diff < 15) return 'Az önce';
    if (diff < 60) return `${diff} sn önce`;
    const mins = Math.floor(diff / 60);
    if (mins < 60) return `${mins} dk önce`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} sa önce`;
    return formatDtShort(ms);
  };

  const formatSyncTime = (ms: number): string => {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };

  const tabLabelTr = (tab: AppVisitorDoc['tab']): string => {
    if (tab === 'daily') return 'Günlük Program';
    if (tab === 'weekly') return 'Haftalık Program';
    if (tab === 'food') return 'Yemekhane';
    if (tab === 'info') return 'Bilgi & Araçlar';
    return 'Diğer';
  };

  const platformLabelTr = (v: AppVisitorDoc): string => {
    if (v.deviceBrandModel) {
      const parts = [v.deviceBrandModel];
      if (v.osVersion && !v.deviceBrandModel.toLowerCase().includes(v.osVersion.toLowerCase())) {
        parts.push(v.osVersion);
      }
      if (v.browser) parts.push(v.browser);
      if (v.pwa) parts.push('PWA');
      return parts.join(' · ');
    }
    const base = v.platform === 'ios' ? 'iOS' : v.platform === 'android' ? 'Android' : 'Masaüstü';
    return v.pwa ? `${base} · PWA` : base;
  };

  const roleBadgeHtml = (role: AppVisitorDoc['role']): string => {
    if (role === 'admin') {
      return `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400">Yönetici</span>`;
    }
    if (role === 'program_admin') {
      return `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">Program Admin</span>`;
    }
    if (role === 'student') {
      return `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">Öğrenci</span>`;
    }
    return `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-500/15 text-slate-600 dark:text-slate-300">Misafir</span>`;
  };

  const syncAnalyticsSubIndicator = (animate = true) => {
    const bar = document.getElementById('adminAnalyticsSubBar');
    const ind = document.getElementById('adminAnalyticsSubIndicator') as HTMLElement | null;
    if (!bar || !ind) return;
    let activeBtn: HTMLElement | null = null;
    bar.querySelectorAll<HTMLButtonElement>('[data-analytics-subtab]').forEach((b) => {
      const isAct = b.dataset.analyticsSubtab === analyticsSubTab;
      if (isAct) activeBtn = b;
      b.classList.toggle('font-semibold', isAct);
      b.classList.toggle('font-medium', !isAct);
      b.classList.toggle('text-slate-900', isAct);
      b.classList.toggle('dark:text-white', isAct);
      b.classList.toggle('text-slate-600', !isAct);
      b.classList.toggle('dark:text-slate-300', !isAct);
    });
    if (!activeBtn) return;
    const btnEl = activeBtn as HTMLElement;
    const w = btnEl.offsetWidth;
    const h = btnEl.offsetHeight;
    if (w <= 0) return;
    if (!animate) {
      ind.style.transition = 'none';
      ind.style.width = `${w}px`;
      ind.style.height = `${h}px`;
      ind.style.transform = `translate3d(${btnEl.offsetLeft}px, ${btnEl.offsetTop}px, 0)`;
      ind.style.opacity = '1';
      void ind.offsetWidth;
      ind.style.transition = '';
    } else {
      ind.style.width = `${w}px`;
      ind.style.height = `${h}px`;
      ind.style.transform = `translate3d(${btnEl.offsetLeft}px, ${btnEl.offsetTop}px, 0)`;
      ind.style.opacity = '1';
    }
  };

  const syncBlockSheetUI = () => {
    const sheet = document.getElementById('adminAnalyticsBlockSheet');
    if (!sheet) return;
    if (!blockDraftTarget) {
      sheet.classList.add('hidden');
      return;
    }
    sheet.classList.remove('hidden');
    const lbl = document.getElementById('lblAnalyticsBlockTarget');
    if (lbl) {
      const devStr = blockDraftTarget.deviceBrandModel || platformLabelTr(blockDraftTarget);
      const whoStr = blockDraftTarget.studentName
        ? `Son kullanan: ${toUpperTr(blockDraftTarget.studentName)} (${blockDraftTarget.maskedId})`
        : 'Misafir oturumu';
      lbl.textContent = `${devStr} · ${whoStr}`;
    }
    sheet.querySelectorAll<HTMLButtonElement>('[data-dev-block-dur]').forEach((b) => {
      const isSel = b.dataset.devBlockDur === blockDraftDuration;
      b.classList.toggle('bg-rose-600', isSel);
      b.classList.toggle('text-white', isSel);
      b.classList.toggle('dark:text-white', isSel);
    });
    const incogChk = document.getElementById('chkAnalyticsIncognitoGuard') as HTMLInputElement | null;
    if (incogChk && !blockDraftTarget.deviceFp) {
      incogChk.checked = true;
    }
    const ipWrap = document.getElementById('wrapAnalyticsAlsoBlockIp');
    const ipLbl = document.getElementById('lblAnalyticsAlsoBlockIp');
    const ipChk = document.getElementById('chkAnalyticsAlsoBlockIp') as HTMLInputElement | null;
    const hasIp = Boolean(blockDraftTarget.lastIp && latestAnalyticsSummary?.workerPresenceSupported);
    if (ipWrap) ipWrap.classList.toggle('hidden', !hasIp);
    if (ipLbl && blockDraftTarget.lastIp) {
      ipLbl.textContent = `Aynı IP adresindeki tüm cihazları da engelle (${blockDraftTarget.lastIp})`;
    }
    if (!hasIp && ipChk) ipChk.checked = false;
  };

  const syncCommandSheetUI = () => {
    const sheet = document.getElementById('adminAnalyticsCommandSheet');
    if (!sheet) return;
    if (!commandDraftTarget) {
      sheet.classList.add('hidden');
      return;
    }
    sheet.classList.remove('hidden');
    const lbl = document.getElementById('lblAnalyticsCommandTarget');
    if (lbl) {
      const devStr = commandDraftTarget.deviceBrandModel || platformLabelTr(commandDraftTarget);
      const whoStr = commandDraftTarget.studentName
        ? `${toUpperTr(commandDraftTarget.studentName)} (${commandDraftTarget.maskedId})`
        : 'Misafir oturumu';
      lbl.textContent = `${devStr} · ${whoStr}`;
    }
  };

  let activeMapTarget: {
    title: string;
    subtitle: string;
    ip: string;
    geoLabel: string;
    region: string;
    postalCode: string;
    timezone: string;
    isp: string;
    asn: string;
    lat: number | null;
    lon: number | null;
    zoom: 'near' | 'city' | 'region';
  } | null = null;

  let mapCloseTimer: number | null = null;

  const ensureAnalyticsMapModal = (): HTMLElement => {
    let modal = document.getElementById('adminAnalyticsMapModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'adminAnalyticsMapModal';
    modal.className = 'fixed inset-0 z-[160] hidden items-center justify-center p-4 sm:p-6 overflow-y-auto overscroll-contain';
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = `
      <div id="adminAnalyticsMapModalCard" class="ios-glass w-full max-w-lg rounded-3xl p-4 sm:p-5 space-y-3 shadow-2xl max-h-[85dvh] overflow-y-auto my-auto" role="dialog" aria-modal="true" aria-labelledby="analyticsMapModalTitle">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="block text-[10px] font-bold uppercase tracking-wider analytics-accent-text">Cihaz Konumu &amp; Google Haritalar</span>
            <h4 id="analyticsMapModalTitle" class="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate mt-0.5">Konum</h4>
            <p id="analyticsMapModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5"></p>
          </div>
          <button id="btnCloseAnalyticsMapModal" type="button" class="ios-press ios-pill-control w-8 h-8 rounded-full flex items-center justify-center text-slate-500 dark:text-slate-300 shrink-0" aria-label="Kapat">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>

        <div id="analyticsMapMetaBadges" class="flex items-center flex-wrap gap-1.5 text-[11px]"></div>

        <div id="analyticsMapZoomBar" class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-1.5">
            <button type="button" data-map-zoom="near" class="ios-press analytics-zoom-btn px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-bold text-slate-700 dark:text-slate-200">Yakın</button>
            <button type="button" data-map-zoom="city" class="ios-press analytics-zoom-btn px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-bold text-slate-700 dark:text-slate-200">Şehir</button>
            <button type="button" data-map-zoom="region" class="ios-press analytics-zoom-btn px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-bold text-slate-700 dark:text-slate-200">Bölge</button>
          </div>
          <span id="analyticsMapCoordsText" class="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 tabular-nums"></span>
        </div>

        <div id="analyticsMapFrameWrap" class="rounded-2xl overflow-hidden min-h-[260px]"></div>

        <div class="flex items-center justify-between gap-2 flex-wrap pt-1">
          <span class="text-[10.5px] text-slate-500 dark:text-slate-400">IP tabanlı yaklaşık konumdur (GPS verisi değildir).</span>
          <div id="analyticsMapExternalLinks" class="flex items-center gap-2 shrink-0"></div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        closeAnalyticsMapModal();
      }
    });
    document.getElementById('btnCloseAnalyticsMapModal')?.addEventListener('click', closeAnalyticsMapModal);
    modal.querySelectorAll<HTMLButtonElement>('[data-map-zoom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!activeMapTarget) return;
        const z = btn.dataset.mapZoom;
        if (z === 'near' || z === 'city' || z === 'region') {
          activeMapTarget.zoom = z;
          renderAnalyticsMapModal();
          getBridge()?.triggerHaptic('selection');
        }
      });
    });
    window.__INONU_ANALYTICS_MAP__ = {
      close: closeAnalyticsMapModal,
    };
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          closeAnalyticsMapModal();
        }
      },
      { capture: true }
    );
    return modal;
  };

  const closeAnalyticsMapModal = () => {
    const modal = document.getElementById('adminAnalyticsMapModal');
    if (!modal || modal.classList.contains('hidden')) return;
    if (mapCloseTimer !== null) {
      window.clearTimeout(mapCloseTimer);
      mapCloseTimer = null;
    }
    const card = document.getElementById('adminAnalyticsMapModalCard');
    modal.classList.remove('analytics-map-backdrop-in', 'modal-backdrop-in');
    modal.classList.add('analytics-map-backdrop-out');
    if (card) {
      card.classList.remove('analytics-map-card-in', 'modal-card-in');
      card.classList.add('analytics-map-card-out');
    }
    modal.setAttribute('aria-hidden', 'true');
    window.__INONU_BACK_NAV__?.sync('close');
    mapCloseTimer = window.setTimeout(() => {
      mapCloseTimer = null;
      modal.classList.add('hidden');
      modal.classList.remove('flex', 'analytics-map-backdrop-out', 'analytics-map-backdrop-in');
      if (card) card.classList.remove('analytics-map-card-out', 'analytics-map-card-in');
      disposeGoogleLocationMap();
      const wrap = document.getElementById('analyticsMapFrameWrap');
      if (wrap) wrap.innerHTML = '';
    }, 205);
  };

  const renderAnalyticsMapModal = () => {
    if (!activeMapTarget) return;
    const modal = ensureAnalyticsMapModal();
    const card = document.getElementById('adminAnalyticsMapModalCard');
    const titleEl = document.getElementById('analyticsMapModalTitle');
    const subEl = document.getElementById('analyticsMapModalSub');
    const badgesEl = document.getElementById('analyticsMapMetaBadges');
    const coordsEl = document.getElementById('analyticsMapCoordsText');
    const zoomBar = document.getElementById('analyticsMapZoomBar');
    const wrap = document.getElementById('analyticsMapFrameWrap');
    const linksEl = document.getElementById('analyticsMapExternalLinks');

    if (titleEl) titleEl.textContent = activeMapTarget.title;
    if (subEl) subEl.textContent = activeMapTarget.subtitle;

    const badges: string[] = [];
    if (activeMapTarget.geoLabel) {
      badges.push(`<span class="px-2.5 py-1 rounded-full analytics-accent-chip font-bold">${escapeHtml(activeMapTarget.geoLabel)}</span>`);
    }
    if (activeMapTarget.ip) {
      badges.push(`<span class="px-2.5 py-1 rounded-full ios-pill-control font-mono text-slate-700 dark:text-slate-200">${escapeHtml(activeMapTarget.ip)}</span>`);
    }
    if (activeMapTarget.isp) {
      badges.push(`<span class="px-2.5 py-1 rounded-full ios-pill-control font-semibold text-slate-700 dark:text-slate-200">${escapeHtml(activeMapTarget.isp)}${activeMapTarget.asn ? ` (${escapeHtml(activeMapTarget.asn)})` : ''}</span>`);
    }
    if (activeMapTarget.postalCode) {
      badges.push(`<span class="px-2.5 py-1 rounded-full ios-pill-control text-slate-600 dark:text-slate-300">Posta: ${escapeHtml(activeMapTarget.postalCode)}</span>`);
    }
    if (activeMapTarget.timezone) {
      badges.push(`<span class="px-2.5 py-1 rounded-full ios-pill-control text-slate-600 dark:text-slate-300">${escapeHtml(activeMapTarget.timezone)}</span>`);
    }
    if (badgesEl) badgesEl.innerHTML = badges.join('');

    const hasCoords =
      activeMapTarget.lat !== null &&
      activeMapTarget.lon !== null &&
      Number.isFinite(activeMapTarget.lat) &&
      Number.isFinite(activeMapTarget.lon);

    modal.querySelectorAll<HTMLButtonElement>('[data-map-zoom]').forEach((btn) => {
      const sel = btn.dataset.mapZoom === activeMapTarget?.zoom;
      btn.classList.toggle('is-active', sel);
    });

    if (zoomBar) zoomBar.classList.toggle('hidden', !hasCoords);

    const wasClosedOrClosing = modal.classList.contains('hidden') || mapCloseTimer !== null;
    if (mapCloseTimer !== null) {
      window.clearTimeout(mapCloseTimer);
      mapCloseTimer = null;
    }

    if (wasClosedOrClosing) {
      modal.classList.remove('hidden', 'analytics-map-backdrop-out', 'analytics-map-backdrop-in', 'modal-backdrop-out', 'modal-backdrop-in');
      modal.classList.add('flex');
      if (card) card.classList.remove('analytics-map-card-out', 'analytics-map-card-in', 'modal-card-out', 'modal-card-in');
      void modal.offsetWidth;
      modal.classList.add('analytics-map-backdrop-in');
      if (card) card.classList.add('analytics-map-card-in');
      modal.setAttribute('aria-hidden', 'false');
      window.__INONU_BACK_NAV__?.sync('open');
    }

    if (hasCoords && activeMapTarget.lat !== null && activeMapTarget.lon !== null) {
      const lat = activeMapTarget.lat;
      const lon = activeMapTarget.lon;
      const zoomNum = activeMapTarget.zoom === 'near' ? 14 : activeMapTarget.zoom === 'region' ? 9 : 12;
      const gmapsUrl = `https://www.google.com/maps?q=${lat},${lon}`;

      if (coordsEl) coordsEl.textContent = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
      if (wrap) {
        void renderGoogleLocationMap(wrap, {
          lat,
          lon,
          zoom: zoomNum,
          title: activeMapTarget.geoLabel || activeMapTarget.title,
          dark: document.documentElement.classList.contains('dark'),
        });
      }
      if (linksEl) {
        linksEl.innerHTML = `
          <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="ios-press px-3 py-1 rounded-full analytics-accent-chip text-[11px] font-bold">Google Haritalar'da Aç</a>
        `;
      }
    } else {
      disposeGoogleLocationMap();
      const query = activeMapTarget.geoLabel || activeMapTarget.ip || 'Turkey';
      const gmapsSearch = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
      if (coordsEl) coordsEl.textContent = '';
      if (wrap) {
        wrap.innerHTML = `<div class="p-6 text-center space-y-2">
          <p class="text-xs font-semibold text-slate-700 dark:text-slate-200">${escapeHtml(activeMapTarget.geoLabel || 'Koordinat verisi henüz alınmadı')}</p>
          <p class="text-[11px] text-slate-500 dark:text-slate-400">Bu oturumun koordinatları (enlem/boylam) bir sonraki bağlantıda otomatik kaydedilecektir.</p>
        </div>`;
      }
      if (linksEl) {
        linksEl.innerHTML = `
          <a href="${escapeHtml(gmapsSearch)}" target="_blank" rel="noopener noreferrer" class="ios-press px-3 py-1 rounded-full analytics-accent-chip text-[11px] font-bold">Google Haritalar'da Ara</a>
        `;
      }
    }
  };

  const openSessionLocationMap = (v: AppVisitorDoc, customIpEntry?: AppVisitorDoc['ipHistory'][number]) => {
    const who = v.studentName ? toUpperTr(v.studentName) : (v.recentLogins[0]?.studentName ? `Misafir (${toUpperTr(v.recentLogins[0].studentName)})` : 'Anonim Ziyaretçi');
    const dev = v.deviceBrandModel || platformLabelTr(v);
    activeMapTarget = {
      title: `${who} · ${dev}`,
      subtitle: customIpEntry ? `Geçmiş IP Bağlantısı · ${formatDtShort(customIpEntry.lastSeenAtMs)}` : `Son Görülme · ${formatRelativeSec(v.lastSeenAtMs)}`,
      ip: customIpEntry ? customIpEntry.ip : v.lastIp,
      geoLabel: customIpEntry ? customIpEntry.geoLabel : v.geoLabel,
      region: customIpEntry ? customIpEntry.region : v.region,
      postalCode: customIpEntry ? customIpEntry.postalCode : v.postalCode,
      timezone: customIpEntry ? customIpEntry.timezone : v.timezone,
      isp: customIpEntry ? customIpEntry.isp : v.isp,
      asn: customIpEntry ? customIpEntry.asn : v.asn,
      lat: customIpEntry ? customIpEntry.lat : v.lat,
      lon: customIpEntry ? customIpEntry.lon : v.lon,
      zoom: 'city',
    };
    renderAnalyticsMapModal();
  };

  const matchesSessionSearch = (v: AppVisitorDoc, q: string): boolean => {
    if (!q) return true;
    const loginText = v.recentLogins.map((l) => `${l.studentName} ${l.maskedId}`).join(' ');
    const ipText = v.ipHistory.map((i) => `${i.ip} ${i.geoLabel} ${i.region} ${i.isp}`).join(' ');
    const hay = [
      v.studentName,
      v.maskedId,
      v.last4,
      v.prog,
      v.mbu ? `MBU ${v.mbu}` : '',
      v.lab ? `LAB ${v.lab}` : '',
      v.deviceBrandModel,
      v.osVersion,
      v.browser,
      v.lastIp,
      v.geoLabel,
      v.region,
      v.postalCode,
      v.isp,
      v.id,
      loginText,
      ipText,
    ]
      .join(' ')
      .toLocaleLowerCase('tr-TR');
    return hay.includes(q);
  };

  const renderAnalyticsPane = (summary: VisitorAnalyticsSummary) => {
    latestAnalyticsSummary = summary;
    const errEl = document.getElementById('adminAnalyticsError');
    if (errEl) {
      errEl.classList.toggle('hidden', !summary.error);
      errEl.textContent = summary.error || '';
    }

    const hintEl = document.getElementById('adminAnalyticsWorkerHint');
    if (hintEl) {
      hintEl.classList.toggle('hidden', summary.workerPresenceSupported);
    }

    const setText = (id: string, val: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    setText('statAnalyticsActivePeople', String(summary.activePeopleNow));
    setText('statAnalyticsActiveDevices', `${summary.activeDevicesNow} cihaz · anlık çevrimiçi`);
    setText('statAnalyticsTodayPeople', String(summary.todayUniquePeople));
    setText('statAnalyticsTodayDevices', `${summary.todayUniqueDevices} cihaz · 00:00'dan beri`);
    setText('statAnalytics7dPeople', String(summary.last7dUniquePeople));
    setText('statAnalytics24hPeople', `Son 24 sa: ${summary.last24hUniquePeople} kişi`);
    setText('statAnalyticsTotalDevices', String(summary.totalRegisteredDevices));
    setText('statAnalytics30dPeople', `Son 30 gün: ${summary.last30dUniquePeople} farklı kişi`);
    setText('lblAnalyticsLastSync', summary.loading ? 'Yükleniyor...' : `Güncellendi ${formatSyncTime(summary.fetchedAtMs)}`);

    const hubBadge = document.getElementById('countHubLiveUsers');
    if (hubBadge) {
      hubBadge.textContent = `${summary.activePeopleNow} aktif`;
    }

    const totalBlockedCount = summary.blockedDevices.length + summary.blockedIps.length;
    const activeSubBtn = document.querySelector<HTMLButtonElement>('[data-analytics-subtab="active"]');
    const historySubBtn = document.querySelector<HTMLButtonElement>('[data-analytics-subtab="history"]');
    const blockedSubBtn = document.querySelector<HTMLButtonElement>('[data-analytics-subtab="blocked"]');
    if (activeSubBtn) activeSubBtn.textContent = `Aktif (${summary.recentActiveVisitors.length})`;
    if (historySubBtn) historySubBtn.textContent = `Geçmiş (${summary.allVisitors.length})`;
    if (blockedSubBtn) blockedSubBtn.textContent = `Engelli (${totalBlockedCount})`;
    if (!analyticsNextSubAnimate) {
      syncAnalyticsSubIndicator(false);
    } else {
      analyticsNextSubAnimate = false;
      syncAnalyticsSubIndicator(true);
    }

    const filterRow = document.getElementById('adminAnalyticsFilterRow');
    if (filterRow) filterRow.classList.toggle('hidden', analyticsSubTab === 'blocked');
    const manualIpBox = document.getElementById('adminAnalyticsManualIpBox');
    if (manualIpBox) {
      manualIpBox.classList.toggle('hidden', analyticsSubTab !== 'blocked' || !summary.workerPresenceSupported);
    }

    const onlyStuBtn = document.getElementById('btnAnalyticsOnlyStudents');
    if (onlyStuBtn) {
      onlyStuBtn.classList.toggle('bg-emerald-600', analyticsOnlyLoggedIn);
      onlyStuBtn.classList.toggle('text-white', analyticsOnlyLoggedIn);
      onlyStuBtn.classList.toggle('dark:text-white', analyticsOnlyLoggedIn);
      onlyStuBtn.classList.toggle('text-slate-600', !analyticsOnlyLoggedIn);
      onlyStuBtn.classList.toggle('dark:text-slate-300', !analyticsOnlyLoggedIn);
    }

    const breakdownEl = document.getElementById('adminAnalyticsBreakdown');
    if (breakdownEl) {
      const progTotal = Math.max(1, summary.total30dByProg.tr + summary.total30dByProg.en + summary.total30dByProg.unknown);
      const trPct = Math.round((summary.total30dByProg.tr / progTotal) * 100);
      const enPct = Math.round((summary.total30dByProg.en / progTotal) * 100);
      const unkPct = Math.max(0, 100 - trPct - enPct);

      breakdownEl.innerHTML = `
        <div class="space-y-3">
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300">
              <span>Son 30 Gün Program Dağılımı</span>
              <span class="tabular-nums text-slate-500 dark:text-slate-400">TR ${summary.total30dByProg.tr} · EN ${summary.total30dByProg.en} · Seçimsiz ${summary.total30dByProg.unknown}</span>
            </div>
            <div class="h-2 w-full rounded-full overflow-hidden bg-slate-500/15 flex">
              ${trPct > 0 ? `<div class="h-full bg-blue-500" style="width:${trPct}%"></div>` : ''}
              ${enPct > 0 ? `<div class="h-full bg-indigo-500" style="width:${enPct}%"></div>` : ''}
              ${unkPct > 0 ? `<div class="h-full bg-slate-400/60" style="width:${unkPct}%"></div>` : ''}
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60 dark:border-slate-800/70">
            <div class="ios-pill-control rounded-xl px-3 py-2 space-y-1">
              <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Şu An Aktif Kimlik</span>
              <div class="text-xs font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                Öğrenci ${summary.activeStudentsNow} · Misafir ${summary.activeGuestsNow}${summary.activeAdminsNow > 0 ? ` · Yönetici ${summary.activeAdminsNow}` : ''}
              </div>
            </div>
            <div class="ios-pill-control rounded-xl px-3 py-2 space-y-1">
              <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">30 Gün Hesap Tipi</span>
              <div class="text-xs font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                Girişli ${summary.total30dStudents} · Misafir ${summary.total30dGuests}
              </div>
            </div>
          </div>

          <div class="flex items-center flex-wrap gap-1.5 pt-1 text-[11px] font-semibold">
            <span class="px-2.5 py-1 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 tabular-nums">iOS: ${summary.total30dByPlatform.ios}</span>
            <span class="px-2.5 py-1 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 tabular-nums">Android: ${summary.total30dByPlatform.android}</span>
            <span class="px-2.5 py-1 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 tabular-nums">Masaüstü: ${summary.total30dByPlatform.desktop}</span>
            <span class="px-2.5 py-1 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 tabular-nums">PWA: ${summary.total30dByPlatform.pwa}</span>
          </div>
        </div>
      `;
    }

    syncBlockSheetUI();
    syncCommandSheetUI();

    const listEl = document.getElementById('adminAnalyticsActiveList');
    const loadMoreWrap = document.getElementById('adminAnalyticsLoadMoreWrap');
    if (!listEl) return;

    const blockedDevSet = new Set(summary.blockedDevices.map((d) => d.deviceId));
    const blockedIpSet = new Set(summary.blockedIps.map((i) => i.ip));
    const pendingCmdMap = new Map<string, RemoteDeviceCommand>();
    for (const pc of summary.pendingCommands || []) {
      pendingCmdMap.set(pc.deviceId, pc);
    }

    if (analyticsSubTab === 'blocked') {
      if (loadMoreWrap) loadMoreWrap.classList.add('hidden');
      if (summary.blockedDevices.length === 0 && summary.blockedIps.length === 0) {
        listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400">Şu anda engelli cihaz veya IP adresi bulunmuyor. Aktif veya Geçmiş sekmesinden bir cihazı engelleyebilirsiniz.</div>`;
        return;
      }

      const devCards = summary.blockedDevices
        .map((b) => {
          const untilText = b.untilMs > 0 ? `Bitiş: ${formatDtShort(b.untilMs)}` : 'Süresiz Engel';
          return `
            <div class="ios-pill-control rounded-2xl p-3.5 space-y-2 border border-rose-500/25">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 space-y-0.5">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400">CİHAZ ENGELLİ</span>
                    ${b.parentDeviceId ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">${b.deviceLabel.includes('Farklı Tarayıcı') ? 'Farklı Tarayıcı Yakalandı' : 'Gizli Sekme Yakalandı'}</span>` : b.incognitoGuard !== false ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold analytics-accent-chip">Çapraz Tarayıcı &amp; Gizli Sekme Korumalı</span>` : ''}
                    <span class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(b.deviceLabel || 'Bilinmeyen Cihaz')}</span>
                  </div>
                  ${
                    b.lastStudentName || b.lastMaskedId
                      ? `<p class="text-[11px] font-medium text-slate-600 dark:text-slate-300">Son kullanan: ${escapeHtml(toUpperTr(b.lastStudentName || 'Öğrenci'))} ${b.lastMaskedId ? `<span class="font-mono">(${escapeHtml(b.lastMaskedId)})</span>` : ''}</p>`
                      : `<p class="text-[11px] text-slate-500 dark:text-slate-400">Misafir oturumu olarak görüldü</p>`
                  }
                  <p class="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">ID: ${escapeHtml(b.deviceId.slice(0, 12))}…${b.lastIp ? ` · IP: ${escapeHtml(b.lastIp)}` : ''}</p>
                  ${b.reason ? `<p class="text-[11px] text-rose-700 dark:text-rose-300 break-words">Sebep: ${escapeHtml(b.reason)}</p>` : ''}
                  <p class="text-[10.5px] text-slate-400 tabular-nums">${escapeHtml(untilText)} · Engellendi: ${escapeHtml(formatDtShort(b.blockedAtMs))}</p>
                </div>
                <button type="button" data-unblock-device="${escapeHtml(b.deviceId)}" data-unblock-ip="${escapeHtml(b.linkedIp || '')}" class="ios-press px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold shrink-0">Engeli Kaldır</button>
              </div>
            </div>
          `;
        })
        .join('');

      const ipCards = summary.blockedIps
        .map((ipRule) => {
          const untilText = ipRule.untilMs > 0 ? `Bitiş: ${formatDtShort(ipRule.untilMs)}` : 'Süresiz IP Engeli';
          return `
            <div class="ios-pill-control rounded-2xl p-3.5 flex items-start justify-between gap-2 border border-amber-500/25">
              <div class="min-w-0 space-y-0.5">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">IP ENGELLİ</span>
                  <span class="text-xs font-mono font-bold text-slate-900 dark:text-white">${escapeHtml(ipRule.ip)}</span>
                </div>
                ${ipRule.reason ? `<p class="text-[11px] text-rose-700 dark:text-rose-300 break-words">${escapeHtml(ipRule.reason)}</p>` : ''}
                <p class="text-[10.5px] text-slate-400 tabular-nums">${escapeHtml(untilText)} · ${escapeHtml(formatDtShort(ipRule.blockedAtMs))}</p>
              </div>
              <button type="button" data-unblock-only-ip="${escapeHtml(ipRule.ip)}" class="ios-press px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold shrink-0">IP Kaldır</button>
            </div>
          `;
        })
        .join('');

      listEl.innerHTML = devCards + ipCards;
      return;
    }

    const q = analyticsSearchQuery.trim().toLocaleLowerCase('tr-TR');
    const sourceList = analyticsSubTab === 'active' ? summary.recentActiveVisitors : summary.allVisitors;
    const filtered = sourceList.filter((v) => {
      if (analyticsOnlyLoggedIn && !v.studentHash && v.recentLogins.length === 0) return false;
      return matchesSessionSearch(v, q);
    });

    if (filtered.length === 0) {
      if (loadMoreWrap) loadMoreWrap.classList.add('hidden');
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400">${
        q || analyticsOnlyLoggedIn
          ? 'Arama veya filtre kriterine uyan oturum bulunamadı.'
          : analyticsSubTab === 'active'
            ? 'Şu anda aktif oturum görünmüyor.'
            : 'Henüz kayıtlı geçmiş oturum bulunmuyor.'
      }</div>`;
      return;
    }

    const visibleItems = analyticsSubTab === 'history' ? filtered.slice(0, analyticsVisibleLimit) : filtered;
    if (loadMoreWrap) {
      loadMoreWrap.classList.toggle('hidden', !(analyticsSubTab === 'history' && filtered.length > visibleItems.length));
    }

    const nowMs = Date.now();
    listEl.innerHTML = visibleItems
      .map((v) => {
        const isLive = v.isOnline !== false && nowMs - v.lastSeenAtMs <= summary.activeWindowMs;
        const isSelf = v.id === summary.currentDeviceId;
        const isDevBlocked = blockedDevSet.has(v.id);
        const isIpBlocked = Boolean(v.lastIp && blockedIpSet.has(v.lastIp));
        const isBlocked = isDevBlocked || isIpBlocked;
        const isExpanded = expandedSessionDetails.has(v.id);

        const lastKnownLogin = !v.studentName && v.recentLogins.length > 0 ? v.recentLogins[0] : null;
        const identityHtml = v.studentName
          ? `<span class="text-xs font-extrabold text-slate-900 dark:text-white truncate">${escapeHtml(toUpperTr(v.studentName))}</span>${
              v.maskedId ? `<span class="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">${escapeHtml(v.maskedId)}</span>` : ''
            }`
          : lastKnownLogin
            ? `<span class="text-xs font-bold text-slate-700 dark:text-slate-200 truncate">Misafir</span><span class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">(Son giriş: ${escapeHtml(toUpperTr(lastKnownLogin.studentName))} ${escapeHtml(lastKnownLogin.maskedId)})</span>`
            : `<span class="text-xs font-bold text-slate-700 dark:text-slate-200">Anonim Ziyaretçi</span>`;

        const groupParts: string[] = [];
        if (v.prog) groupParts.push(v.prog.toUpperCase());
        if (v.mbu) groupParts.push(`MBU ${v.mbu}`);
        if (v.lab) groupParts.push(`LAB ${v.lab}`);

        const statusDot = isLive
          ? `<span class="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" title="Aktif"></span>`
          : `<span class="inline-block w-2 h-2 rounded-full bg-slate-400/70 shrink-0" title="Geçmiş"></span>`;

        const hasMapCoords = v.lat !== null && v.lon !== null;
        const hasLocationInfo = Boolean(v.geoLabel || hasMapCoords);
        const locationSummaryText = v.geoLabel
          ? v.geoLabel
          : hasMapCoords
            ? `${v.lat?.toFixed(3)}, ${v.lon?.toFixed(3)}`
            : v.lastIp
              ? 'Konum bilgisi alınamadı'
              : 'Worker güncellemesi bekliyor';

        const detailHtml = isExpanded
          ? `
            <div class="mt-2.5 pt-2.5 border-t border-slate-200/60 dark:border-slate-800/80 space-y-2.5 text-[11px] text-slate-600 dark:text-slate-300">
              <div class="rounded-xl ios-pill-control px-3 py-2 space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[10px] font-bold uppercase tracking-wider analytics-accent-text">Konum &amp; Ağ Detayı</span>
                  ${
                    hasLocationInfo
                      ? `<button type="button" data-session-open-map="${escapeHtml(v.id)}" class="ios-press px-2 py-0.5 rounded-full analytics-accent-chip text-[10px] font-bold">Haritada Aç</button>`
                      : ''
                  }
                </div>
                <div class="text-xs font-bold text-slate-900 dark:text-white">${escapeHtml(locationSummaryText)}</div>
                <div class="text-[10.5px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-2.5 gap-y-0.5">
                  ${v.isp ? `<span>Operatör: <strong class="text-slate-700 dark:text-slate-200">${escapeHtml(v.isp)}${v.asn ? ` (${escapeHtml(v.asn)})` : ''}</strong></span>` : ''}
                  ${v.postalCode ? `<span>Posta: <strong>${escapeHtml(v.postalCode)}</strong></span>` : ''}
                  ${v.timezone ? `<span>Saat: <strong>${escapeHtml(v.timezone)}</strong></span>` : ''}
                  ${hasMapCoords ? `<span class="font-mono">Koord: ${v.lat?.toFixed(4)}, ${v.lon?.toFixed(4)}</span>` : ''}
                </div>
              </div>
              ${
                v.recentLogins.length > 0
                  ? `<div class="space-y-1">
                      <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Bu Telefonda Giriş Yapanlar</span>
                      ${v.recentLogins
                        .map(
                          (l) => `<div class="flex items-center justify-between gap-2">
                            <span class="font-semibold truncate">${escapeHtml(toUpperTr(l.studentName))} <span class="font-mono text-slate-400">${escapeHtml(l.maskedId)}</span></span>
                            <span class="text-[10px] text-slate-400 tabular-nums shrink-0">${escapeHtml(formatDtShort(l.atMs))}</span>
                          </div>`,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
              ${
                v.ipHistory.length > 0
                  ? `<div class="space-y-1">
                      <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">IP &amp; Konum Geçmişi (${v.ipHistory.length})</span>
                      ${v.ipHistory
                        .map(
                          (ipItem, idx) => `<div class="flex items-center justify-between gap-2">
                            <span class="font-mono truncate">${escapeHtml(ipItem.ip)}${ipItem.geoLabel ? ` · <span class="font-sans">${escapeHtml(ipItem.geoLabel)}</span>` : ''}</span>
                            <div class="flex items-center gap-1.5 shrink-0">
                              ${
                                ipItem.lat !== null && ipItem.lon !== null
                                  ? `<button type="button" data-session-open-ip-map="${escapeHtml(v.id)}" data-ip-idx="${idx}" class="ios-press px-1.5 py-0.5 rounded-full analytics-accent-chip text-[9.5px] font-bold">Harita</button>`
                                  : ''
                              }
                              <span class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(formatDtShort(ipItem.lastSeenAtMs))}</span>
                            </div>
                          </div>`,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
              <div class="space-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                <div>İlk görülme: <span class="tabular-nums">${escapeHtml(formatDtShort(v.firstSeenAtMs))}</span>${v.screen ? ` · Ekran: ${escapeHtml(v.screen)}` : ''}</div>
                <div class="font-mono break-all">Cihaz ID: ${escapeHtml(v.id)}${v.deviceFp ? ` · İz: ${escapeHtml(v.deviceFp)}` : ''}</div>
                ${v.userAgent ? `<div class="text-[10px] opacity-80 break-all">UA: ${escapeHtml(v.userAgent)}</div>` : ''}
              </div>
              ${
                !isLive && !isSelf
                  ? `<div class="pt-1 flex justify-end">
                      <button type="button" data-session-delete="${escapeHtml(v.id)}" class="ios-press px-2.5 py-1 rounded-lg bg-slate-500/12 hover:bg-rose-500/15 text-slate-600 dark:text-slate-300 hover:text-rose-600 text-[10.5px] font-semibold">Geçmişten Sil</button>
                    </div>`
                  : ''
              }
            </div>
          `
          : '';

        const statusRightText = isLive
          ? formatRelativeSec(v.lastSeenAtMs)
          : v.offlineAtMs > 0
            ? `Çıktı · ${formatRelativeSec(v.offlineAtMs)}`
            : formatRelativeSec(v.lastSeenAtMs);

        const pendingCmd = pendingCmdMap.get(v.id);
        const pendingCmdLabel = pendingCmd
          ? pendingCmd.type === 'logout'
            ? 'Oturum düşürülüyor…'
            : pendingCmd.type === 'reload'
              ? 'Yenileme bekleniyor…'
              : 'Uyarı iletiliyor…'
          : '';

        return `
          <div class="ios-pill-control rounded-2xl p-3 space-y-1.5 ${isBlocked ? 'border border-rose-500/35' : ''}">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
                ${statusDot}
                ${roleBadgeHtml(v.role)}
                ${identityHtml}
                ${
                  groupParts.length > 0
                    ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/12 text-indigo-700 dark:text-indigo-300">${escapeHtml(groupParts.join(' · '))}</span>`
                    : ''
                }
                ${isSelf ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300">Bu Cihaz</span>` : ''}
                ${isBlocked ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400">Engelli</span>` : ''}
                ${pendingCmdLabel ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/18 text-amber-700 dark:text-amber-300">${escapeHtml(pendingCmdLabel)}</span>` : ''}
              </div>
              <span class="text-[10.5px] font-semibold ${isLive ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'} tabular-nums shrink-0">${escapeHtml(statusRightText)}</span>
            </div>

            <div class="text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <svg class="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>
              <span class="truncate">${escapeHtml(platformLabelTr(v))}</span>
            </div>

            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0 flex items-center gap-1.5 text-[11px]">
                <svg class="w-3.5 h-3.5 analytics-accent-text shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
                <span class="font-bold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(locationSummaryText)}</span>
                ${v.isp ? `<span class="px-1.5 py-0.5 rounded-full bg-slate-500/10 text-[10px] font-semibold text-slate-600 dark:text-slate-300 truncate max-w-[130px]">${escapeHtml(v.isp)}</span>` : ''}
              </div>
              ${
                hasLocationInfo
                  ? `<button type="button" data-session-open-map="${escapeHtml(v.id)}" class="ios-press px-2.5 py-0.5 rounded-full analytics-accent-chip text-[10.5px] font-bold shrink-0">Haritada Gör</button>`
                  : ''
              }
            </div>

            <div class="text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <svg class="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9"/></svg>
              <span class="font-mono text-[10.5px] truncate">${v.lastIp ? escapeHtml(v.lastIp) : 'IP bilgisi Worker güncellemesi bekliyor'}</span>
              ${v.ipHistory.length > 1 ? `<span class="px-1.5 py-0.5 rounded-full bg-slate-500/12 text-[9.5px] font-bold shrink-0">+${v.ipHistory.length - 1} IP</span>` : ''}
            </div>

            <div class="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
              <span class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(tabLabelTr(v.tab))} · ${v.visitCount} ziyaret</span>
              <div class="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                <button type="button" data-session-toggle-detail="${escapeHtml(v.id)}" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-bold text-slate-700 dark:text-slate-200">${isExpanded ? 'Gizle' : 'Detaylar'}</button>
                ${
                  isLive && !isSelf && !isBlocked
                    ? `<button type="button" data-session-open-cmd="${escapeHtml(v.id)}" class="ios-press px-2.5 py-1 rounded-full bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 text-[10.5px] font-bold">Canlı Müdahale</button>`
                    : ''
                }
                ${
                  !isSelf
                    ? isDevBlocked
                      ? `<button type="button" data-unblock-device="${escapeHtml(v.id)}" data-unblock-ip="${escapeHtml(v.lastIp)}" class="ios-press px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold">Engeli Kaldır</button>`
                      : `<button type="button" data-session-open-block="${escapeHtml(v.id)}" class="ios-press px-2.5 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-[10.5px] font-bold">Cihazı Engelle</button>`
                    : ''
                }
              </div>
            </div>
            ${detailHtml}
          </div>
        `;
      })
      .join('');
  };

  document.getElementById('btnAnalyticsRefresh')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    void refreshAdminAnalytics(true).then(renderAnalyticsPane);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-analytics-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = (btn.dataset.analyticsSubtab || 'active') as 'active' | 'history' | 'blocked';
      if (nextTab === analyticsSubTab) return;
      analyticsSubTab = nextTab;
      analyticsNextSubAnimate = true;
      analyticsVisibleLimit = 30;
      getBridge()?.triggerHaptic('selection');
      if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
    });
  });

  let searchDebounceTimer: number | null = null;
  document.getElementById('inpAnalyticsSessionSearch')?.addEventListener('input', (e) => {
    const val = (e.target as HTMLInputElement).value;
    if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = window.setTimeout(() => {
      analyticsSearchQuery = val;
      analyticsVisibleLimit = 30;
      if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
    }, 140);
  });

  document.getElementById('btnAnalyticsOnlyStudents')?.addEventListener('click', () => {
    analyticsOnlyLoggedIn = !analyticsOnlyLoggedIn;
    analyticsVisibleLimit = 30;
    getBridge()?.triggerHaptic('selection');
    if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
  });

  document.getElementById('btnAnalyticsLoadMore')?.addEventListener('click', () => {
    analyticsVisibleLimit += 30;
    getBridge()?.triggerHaptic('selection');
    if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
  });

  document.getElementById('btnAnalyticsBlockCancel')?.addEventListener('click', () => {
    blockDraftTarget = null;
    syncBlockSheetUI();
  });

  const dispatchRemoteCommand = async (type: RemoteCommandType) => {
    if (!commandDraftTarget) return;
    const target = commandDraftTarget;
    const titleInp = document.getElementById('inpAnalyticsCmdTitle') as HTMLInputElement | null;
    const msgInp = document.getElementById('inpAnalyticsCmdMsg') as HTMLTextAreaElement | null;
    const title = titleInp?.value.trim() || '';
    const message = msgInp?.value.trim() || '';
    if (type === 'alert' && !message) {
      getBridge()?.showToast('Ekrana fırlatılacak uyarı mesajını yazın.');
      msgInp?.focus();
      return;
    }
    const btns = [
      document.getElementById('btnAnalyticsCmdLogout') as HTMLButtonElement | null,
      document.getElementById('btnAnalyticsCmdReload') as HTMLButtonElement | null,
      document.getElementById('btnAnalyticsCmdAlert') as HTMLButtonElement | null,
    ];
    btns.forEach((b) => {
      if (b) b.disabled = true;
    });
    try {
      const res = await sendRemoteDeviceCommand({
        deviceId: target.id,
        type,
        title: type === 'alert' ? title : '',
        message: type === 'alert' ? message : '',
      });
      if (!res.ok) {
        getBridge()?.triggerHaptic('error');
        getBridge()?.showToast(res.error || 'Komut gönderilemedi.');
        return;
      }
      const actionLabel =
        type === 'logout'
          ? 'Uzaktan Oturum Düşürme'
          : type === 'reload'
            ? 'Uzaktan Zorla Yenileme'
            : 'Uzaktan Anlık Uyarı';
      void recordAuditEntry({
        category: 'student',
        actionLabel,
        detail: `${target.deviceBrandModel || target.platform} (${target.id.slice(0, 8)}…)${target.studentName ? ` · ${target.studentName}` : ''}${type === 'alert' ? ` · "${message.slice(0, 60)}"` : ''}`,
      });
      if (type === 'alert' && msgInp) msgInp.value = '';
      if (type === 'alert' && titleInp) titleInp.value = '';
      commandDraftTarget = null;
      syncCommandSheetUI();
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(
        type === 'logout'
          ? 'Oturum düşürme komutu iletildi (≤5 sn).'
          : type === 'reload'
            ? 'Zorla yenileme komutu iletildi (≤5 sn).'
            : 'Anlık uyarı mesajı cihaza iletildi (≤5 sn).',
      );
    } finally {
      btns.forEach((b) => {
        if (b) b.disabled = false;
      });
    }
  };

  document.getElementById('btnAnalyticsCommandCancel')?.addEventListener('click', () => {
    commandDraftTarget = null;
    syncCommandSheetUI();
  });

  document.getElementById('btnAnalyticsCmdLogout')?.addEventListener('click', () => {
    void dispatchRemoteCommand('logout');
  });

  document.getElementById('btnAnalyticsCmdReload')?.addEventListener('click', () => {
    void dispatchRemoteCommand('reload');
  });

  document.getElementById('btnAnalyticsCmdAlert')?.addEventListener('click', () => {
    void dispatchRemoteCommand('alert');
  });

  document.getElementById('adminAnalyticsBlockSheet')?.addEventListener('click', (e) => {
    const durBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-dev-block-dur]');
    if (!durBtn) return;
    const d = durBtn.dataset.devBlockDur;
    if (d === '24h' || d === '7d' || d === 'forever') {
      blockDraftDuration = d;
      syncBlockSheetUI();
      getBridge()?.triggerHaptic('selection');
    }
  });

  document.getElementById('btnAnalyticsBlockSubmit')?.addEventListener('click', async () => {
    if (!blockDraftTarget) return;
    const submitBtn = document.getElementById('btnAnalyticsBlockSubmit') as HTMLButtonElement | null;
    const reasonInp = document.getElementById('inpAnalyticsBlockReason') as HTMLInputElement | null;
    const incogChk = document.getElementById('chkAnalyticsIncognitoGuard') as HTMLInputElement | null;
    const ipChk = document.getElementById('chkAnalyticsAlsoBlockIp') as HTMLInputElement | null;
    const reason = reasonInp?.value.trim() || '';
    const untilMs =
      blockDraftDuration === '24h'
        ? Date.now() + 24 * 60 * 60 * 1000
        : blockDraftDuration === '7d'
          ? Date.now() + 7 * 24 * 60 * 60 * 1000
          : 0;
    const target = blockDraftTarget;
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await manageDeviceOrIpBlock({
        action: 'block_device',
        deviceId: target.id,
        deviceFp: target.deviceFp,
        hwKey: target.hwKey,
        gpuChip: target.gpuChip,
        ip: target.lastIp,
        incognitoGuard: incogChk ? Boolean(incogChk.checked) : true,
        alsoBlockIp: Boolean(ipChk?.checked && target.lastIp),
        reason,
        untilMs,
        deviceLabel: target.deviceBrandModel || platformLabelTr(target),
        lastStudentName: target.studentName || target.recentLogins[0]?.studentName || '',
        lastMaskedId: target.maskedId || target.recentLogins[0]?.maskedId || '',
      });
      if (!res.ok) {
        getBridge()?.triggerHaptic('error');
        getBridge()?.showToast(res.error || 'Cihaz engellenemedi.');
        return;
      }
      void recordAuditEntry({
        category: 'student',
        actionLabel: 'Cihaz Erişimi Engellendi',
        detail: `${target.deviceBrandModel || target.platform} (${target.id.slice(0, 8)}…)${target.studentName ? ` · Son: ${target.studentName}` : ''}${ipChk?.checked && target.lastIp ? ` + IP ${target.lastIp}` : ''}`,
      });
      blockDraftTarget = null;
      if (reasonInp) reasonInp.value = '';
      if (ipChk) ipChk.checked = false;
      syncBlockSheetUI();
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast('Seçilen cihaz engellendi (hesap kısıtlanmadı).');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById('btnAnalyticsManualIpBlock')?.addEventListener('click', async () => {
    const ipInp = document.getElementById('inpAnalyticsManualIp') as HTMLInputElement | null;
    const ip = (ipInp?.value || '').trim();
    if (!ip) {
      getBridge()?.showToast('Engellenecek IP adresini girin.');
      ipInp?.focus();
      return;
    }
    const btn = document.getElementById('btnAnalyticsManualIpBlock') as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    try {
      const res = await manageDeviceOrIpBlock({
        action: 'block_ip',
        ip,
        untilMs: 0,
        reason: 'Yönetici tarafından engellendi.',
      });
      if (!res.ok) {
        getBridge()?.triggerHaptic('error');
        getBridge()?.showToast(res.error || 'IP engellenemedi.');
        return;
      }
      void recordAuditEntry({
        category: 'student',
        actionLabel: 'IP Adresi Engellendi',
        detail: ip,
      });
      if (ipInp) ipInp.value = '';
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(`IP adresi engellendi: ${ip}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('adminAnalyticsActiveList')?.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const mapBtn = t.closest<HTMLButtonElement>('[data-session-open-map]');
    if (mapBtn) {
      const id = mapBtn.dataset.sessionOpenMap || '';
      const found = latestAnalyticsSummary?.allVisitors.find((item) => item.id === id) || null;
      if (found) {
        getBridge()?.triggerHaptic('selection');
        openSessionLocationMap(found);
      }
      return;
    }

    const ipMapBtn = t.closest<HTMLButtonElement>('[data-session-open-ip-map]');
    if (ipMapBtn) {
      const id = ipMapBtn.dataset.sessionOpenIpMap || '';
      const idx = Number(ipMapBtn.dataset.ipIdx || 0);
      const found = latestAnalyticsSummary?.allVisitors.find((item) => item.id === id) || null;
      const entry = found?.ipHistory?.[idx];
      if (found && entry) {
        getBridge()?.triggerHaptic('selection');
        openSessionLocationMap(found, entry);
      }
      return;
    }

    const toggleBtn = t.closest<HTMLButtonElement>('[data-session-toggle-detail]');
    if (toggleBtn) {
      const id = toggleBtn.dataset.sessionToggleDetail || '';
      if (id) {
        if (expandedSessionDetails.has(id)) expandedSessionDetails.delete(id);
        else expandedSessionDetails.add(id);
        getBridge()?.triggerHaptic('selection');
        if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
      }
      return;
    }

    const openCmdBtn = t.closest<HTMLButtonElement>('[data-session-open-cmd]');
    if (openCmdBtn) {
      const id = openCmdBtn.dataset.sessionOpenCmd || '';
      const found = latestAnalyticsSummary?.allVisitors.find((item) => item.id === id) || null;
      if (found) {
        blockDraftTarget = null;
        syncBlockSheetUI();
        commandDraftTarget = found;
        syncCommandSheetUI();
        document.getElementById('adminAnalyticsCommandSheet')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        getBridge()?.triggerHaptic('selection');
      }
      return;
    }

    const openBlockBtn = t.closest<HTMLButtonElement>('[data-session-open-block]');
    if (openBlockBtn) {
      const id = openBlockBtn.dataset.sessionOpenBlock || '';
      const found = latestAnalyticsSummary?.allVisitors.find((item) => item.id === id) || null;
      if (found) {
        commandDraftTarget = null;
        syncCommandSheetUI();
        blockDraftTarget = found;
        blockDraftDuration = 'forever';
        const reasonInp = document.getElementById('inpAnalyticsBlockReason') as HTMLInputElement | null;
        if (reasonInp) reasonInp.value = '';
        syncBlockSheetUI();
        document.getElementById('adminAnalyticsBlockSheet')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        getBridge()?.triggerHaptic('selection');
      }
      return;
    }

    const unblockBtn = t.closest<HTMLButtonElement>('[data-unblock-device]');
    if (unblockBtn) {
      const id = unblockBtn.dataset.unblockDevice || '';
      const linkedIp = unblockBtn.dataset.unblockIp || '';
      if (!id) return;
      unblockBtn.disabled = true;
      const res = await manageDeviceOrIpBlock({
        action: 'unblock_device',
        deviceId: id,
        ip: linkedIp,
        alsoUnblockIp: Boolean(linkedIp),
      });
      unblockBtn.disabled = false;
      if (res.ok) {
        void recordAuditEntry({
          category: 'student',
          actionLabel: 'Cihaz Engeli Kaldırıldı',
          detail: `${id.slice(0, 8)}…${linkedIp ? ` (+ IP ${linkedIp})` : ''}`,
        });
        getBridge()?.triggerHaptic('success');
        getBridge()?.showToast('Cihaz engeli kaldırıldı.');
      } else {
        getBridge()?.showToast(res.error || 'Engel kaldırılamadı.');
      }
      return;
    }

    const unblockIpBtn = t.closest<HTMLButtonElement>('[data-unblock-only-ip]');
    if (unblockIpBtn) {
      const ip = unblockIpBtn.dataset.unblockOnlyIp || '';
      if (!ip) return;
      unblockIpBtn.disabled = true;
      const res = await manageDeviceOrIpBlock({ action: 'unblock_ip', ip });
      unblockIpBtn.disabled = false;
      if (res.ok) {
        void recordAuditEntry({
          category: 'student',
          actionLabel: 'IP Engeli Kaldırıldı',
          detail: ip,
        });
        getBridge()?.triggerHaptic('success');
        getBridge()?.showToast(`IP engeli kaldırıldı: ${ip}`);
      } else {
        getBridge()?.showToast(res.error || 'IP engeli kaldırılamadı.');
      }
      return;
    }

    const delBtn = t.closest<HTMLButtonElement>('[data-session-delete]');
    if (delBtn) {
      const id = delBtn.dataset.sessionDelete || '';
      if (!id) return;
      delBtn.disabled = true;
      const res = await deleteSessionHistoryItem(id);
      delBtn.disabled = false;
      if (res.ok) {
        expandedSessionDetails.delete(id);
        getBridge()?.triggerHaptic('selection');
        getBridge()?.showToast('Geçmiş oturum kaydı silindi.');
      } else {
        getBridge()?.showToast(res.error || 'Oturum silinemedi.');
      }
    }
  });

  const syncHubLiveBadge = () => {
    const bridge = getBridge();
    if (!bridge?.isAdmin()) return;
    void fetchLiveActiveBadgeCount().then((cnt) => {
      const hubBadge = document.getElementById('countHubLiveUsers');
      if (hubBadge) hubBadge.textContent = `${cnt} aktif`;
    });
  };

  // ==================== HUB RBAC FILTERING FOR TR / EN PROGRAM ADMINS ====================
  const filterHubByPermissions = () => {
    const bridge = getBridge();
    if (!bridge || !hubPane) return;
    const isSuperAdmin = bridge.isAdmin();

    // Quick Action tiles visibility
    const quickCancel = document.getElementById('btnAdminQuickCancelToday');
    const quickAnn = document.getElementById('btnAdminQuickUrgentAnn');
    const quickLock = document.getElementById('btnAdminQuickSiteLock');
    if (quickCancel) quickCancel.classList.toggle('hidden', !isSuperAdmin && !bridge.canAccessAdminTab?.('cancellations'));
    if (quickAnn) quickAnn.classList.toggle('hidden', !isSuperAdmin && !bridge.canAccessAdminTab?.('announcements'));
    if (quickLock) quickLock.classList.toggle('hidden', !isSuperAdmin);
    const quickGrid = quickCancel?.parentElement;
    if (quickGrid) {
      const visibleTiles = quickGrid.querySelectorAll('button:not(.hidden)').length;
      quickGrid.parentElement?.classList.toggle('hidden', visibleTiles === 0);
    }

    // Hub rows visibility
    hubPane.querySelectorAll<HTMLElement>('[data-admin-hub-open]').forEach((el) => {
      const tabKey = el.getAttribute('data-admin-hub-open') || '';
      const allowed = isSuperAdmin || Boolean(bridge.canAccessAdminTab?.(tabKey));
      el.classList.toggle('hidden', !allowed);
    });

    // Hide empty hub groups
    Array.from(hubPane.children).forEach((child) => {
      const el = child as HTMLElement;
      const buttons = el.querySelectorAll('[data-admin-hub-open]');
      if (buttons.length === 0) return;
      const visibleButtons = el.querySelectorAll('[data-admin-hub-open]:not(.hidden)');
      el.classList.toggle('hidden', visibleButtons.length === 0);
    });
  };

  const syncPowerPaneVisibility = (activeTab: string, dir: string = 'right') => {
    Object.entries(POWER_PANE_IDS).forEach(([tabKey, domId]) => {
      const el = document.getElementById(domId);
      if (!el) return;
      const isMatch = activeTab === tabKey;
      el.classList.toggle('hidden', !isMatch);
      if (isMatch) replayPaneEnter(el, dir);
    });
    if (activeTab !== 'extras-analytics') {
      stopAdminAnalyticsMonitor();
    }
    if (activeTab === 'hub') {
      filterHubByPermissions();
      renderPowerLists(true);
      syncHubLiveBadge();
    } else if (activeTab === 'extras-program-admins') {
      renderProgramAdminsPane();
      requestAnimationFrame(() => syncPaProgIndicator(false));
    } else if (activeTab === 'extras-analytics') {
      if (getBridge()?.isAdmin()) {
        requestAnimationFrame(() => syncAnalyticsSubIndicator(false));
        startAdminAnalyticsMonitor(renderAnalyticsPane);
      }
    } else if (activeTab === 'extras-audit') {
      renderPowerLists(true);
    }
  };

  const adminModalEl = document.getElementById('adminModal');
  if (adminModalEl && typeof MutationObserver !== 'undefined') {
    const obs = new MutationObserver(() => {
      if (adminModalEl.classList.contains('hidden')) {
        stopAdminAnalyticsMonitor();
      } else {
        const curTab = getBridge()?.getAdminActiveTab?.() || 'hub';
        if (curTab === 'hub') syncHubLiveBadge();
      }
    });
    obs.observe(adminModalEl, { attributes: true, attributeFilter: ['class'] });
  }

  window.addEventListener('inonu-admin-tab-changed', (ev: Event) => {
    const detail = (ev as CustomEvent<{ tabKey?: string; dir?: string }>).detail;
    syncPowerPaneVisibility(detail?.tabKey || 'hub', detail?.dir || 'right');
  });
  window.addEventListener('inonu-program-admins-changed', () => {
    filterHubByPermissions();
    renderPowerLists(false);
  });

  filterHubByPermissions();
  syncPowerPaneVisibility(getBridge()?.getAdminActiveTab() || 'hub', 'up');
  subscribeLiveStore(() => renderPowerLists(false));
}
