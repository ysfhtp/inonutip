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
  manageHoneypotAdmin,
  refreshAdminAnalytics,
  sendRemoteDeviceCommand,
  startAdminAnalyticsMonitor,
  stopAdminAnalyticsMonitor,
  type AppVisitorDoc,
  type VisitorAnalyticsSummary,
} from './presenceAnalytics.ts';
import { inspectPdfFileForCanary, type CanaryInspectionResult } from './pdfCanary.ts';
import { disposeGoogleLocationMap, renderGoogleLocationMap } from './googleMapsViewer.ts';
import { renderRevealableStudentIdHtml } from './adminBiometricAndLock.ts';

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
    <div id="adminPaneExtrasAnalytics" class="hidden space-y-3.5">
      <!-- KOMPAKT CANLI ÖZET KARTI (ÜST ÜSTE BİNMESİN DİYE TEK KARTTA) -->
      <div class="admin-glass-section p-3.5 space-y-3">
        <div class="flex items-center justify-between gap-2.5">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="relative flex h-2.5 w-2.5 shrink-0">
                <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span class="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
              </span>
              <h4 class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">Aktif &amp; Geçmiş Oturumlar</h4>
            </div>
            <p id="lblAnalyticsLastSync" class="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">Canlı takip hazırlanıyor...</p>
          </div>
          <button id="btnAnalyticsRefresh" type="button" class="ios-press ios-pill-control min-h-[32px] px-3 py-1 rounded-full text-[11px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 shrink-0">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
            <span>Yenile</span>
          </button>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div class="ios-pill-control rounded-2xl px-3 py-2 space-y-0.5">
            <span class="block text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Anlık Aktif</span>
            <div class="flex items-baseline gap-1">
              <span id="statAnalyticsActivePeople" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
              <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">kişi</span>
            </div>
            <p id="statAnalyticsActiveDevices" class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums truncate">— cihaz</p>
          </div>

          <div class="ios-pill-control rounded-2xl px-3 py-2 space-y-0.5">
            <span class="block text-[10px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">Bugün</span>
            <div class="flex items-baseline gap-1">
              <span id="statAnalyticsTodayPeople" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
              <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">kişi</span>
            </div>
            <p id="statAnalyticsTodayDevices" class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums truncate">— cihaz</p>
          </div>

          <div class="ios-pill-control rounded-2xl px-3 py-2 space-y-0.5">
            <span class="block text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">Son 7 Gün</span>
            <div class="flex items-baseline gap-1">
              <span id="statAnalytics7dPeople" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
              <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">kişi</span>
            </div>
            <p id="statAnalytics24hPeople" class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums truncate">24 sa: —</p>
          </div>

          <div class="ios-pill-control rounded-2xl px-3 py-2 space-y-0.5">
            <span class="block text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">Toplam</span>
            <div class="flex items-baseline gap-1">
              <span id="statAnalyticsTotalDevices" class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums">—</span>
              <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">cihaz</span>
            </div>
            <p id="statAnalytics30dPeople" class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums truncate">30 gün: —</p>
          </div>
        </div>

        <!-- Katlanabilir Dağılım & Cihaz Özeti -->
        <div class="pt-1.5 border-t border-slate-200/60 dark:border-slate-800/75">
          <button id="btnAnalyticsToggleBreakdown" type="button" aria-expanded="false" class="w-full py-1 flex items-center justify-between gap-2 text-left">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200 shrink-0">Dağılım Özeti</span>
              <span id="lblAnalyticsBreakdownPreview" class="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate tabular-nums">TR · EN · iOS · Android · PWA</span>
            </div>
            <svg class="analytics-chevron w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
          </button>
          <div id="adminAnalyticsBreakdownWrap" class="admin-collapse-panel is-collapsed" aria-hidden="true">
            <div class="admin-collapse-inner">
              <div id="adminAnalyticsBreakdown" class="pt-2.5 space-y-3"></div>
            </div>
          </div>
        </div>
      </div>

      <div id="adminAnalyticsWorkerHint" class="hidden rounded-2xl bg-amber-500/12 border border-amber-500/30 px-3.5 py-2.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 leading-relaxed">
        Canlı IP adresi, konum/ISP bilgisi ve sunucu seviyesinde tam cihaz/IP engelleme için güncellenmiş Cloudflare Worker kodunu (<span class="font-mono font-bold">cloudflare-worker-pdf-uploader.js</span>) Cloudflare Dashboard üzerinden yayınlayın. Mevcut cihaz engellemeleri yine yedek kanaldan çalışmaya devam eder.
      </div>

      <div id="adminAnalyticsError" class="hidden rounded-2xl bg-rose-500/12 border border-rose-500/30 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300"></div>

      <!-- ANA ODAK: OTURUMLAR & CİHAZ LİSTESİ (HEMEN GÖRÜNÜR) -->
      <div class="space-y-2.5">
        <div id="adminAnalyticsSubBar" class="segmented-pill-bar ios-pill-control p-1 rounded-2xl grid grid-cols-3 gap-1 items-center text-[11px] sm:text-xs" role="tablist" aria-label="Oturum Görünümü">
          <div id="adminAnalyticsSubIndicator" class="segmented-pill-indicator !rounded-xl"></div>
          <button type="button" data-analytics-subtab="active" class="py-2 px-2 rounded-xl font-semibold text-slate-900 dark:text-white transition-colors truncate">Aktif (0)</button>
          <button type="button" data-analytics-subtab="history" class="py-2 px-2 rounded-xl font-medium text-slate-600 dark:text-slate-300 transition-colors truncate">Geçmiş (0)</button>
          <button type="button" data-analytics-subtab="blocked" class="py-2 px-2 rounded-xl font-medium text-slate-600 dark:text-slate-300 transition-colors truncate">Engelli (0)</button>
        </div>

        <div id="adminAnalyticsFilterRow" class="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
          <input id="inpAnalyticsSessionSearch" type="search" autocomplete="off" placeholder="İsim, okul no, cihaz, IP veya konum ara..." class="flex-1 min-w-[160px] ios-pill-control rounded-2xl px-3.5 py-2 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
          <div class="flex items-center gap-1.5 shrink-0">
            <button id="btnAnalyticsOnlyStudents" type="button" class="ios-press px-3 py-2 rounded-2xl ios-pill-control text-[11px] font-bold text-slate-600 dark:text-slate-300 shrink-0 transition">Giriş Yapanlar</button>
            <button id="btnAnalyticsOnlySuspicious" type="button" class="hidden ios-press px-3 py-2 rounded-2xl bg-rose-500/15 border border-rose-500/35 text-[11px] font-extrabold text-rose-700 dark:text-rose-300 shrink-0 transition">Şüpheli (0)</button>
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

        <div id="adminAnalyticsActiveList" class="space-y-2.5"></div>

        <div id="adminAnalyticsLoadMoreWrap" class="hidden pt-1 text-center">
          <button id="btnAnalyticsLoadMore" type="button" class="ios-press ios-pill-control px-4 py-2 rounded-full text-xs font-bold text-slate-700 dark:text-slate-200">Daha Fazla Göster (+30)</button>
        </div>
      </div>
    </div>
  `;
  while (panesHost.firstElementChild) {
    scrollBody.appendChild(panesHost.firstElementChild);
  }

  // Mount Canary PDF Sızıntı Çözücü inside "Ders PDF'leri" (#adminPaneMaterials) — Ana Yönetici ONLY
  const matFormEl = document.getElementById('adminMaterialForm');
  if (matFormEl && !document.getElementById('adminAnalyticsCanaryCard')) {
    const canaryHost = document.createElement('div');
    canaryHost.innerHTML = `
      <div id="adminAnalyticsCanaryCard" class="hidden admin-glass-section overflow-hidden">
        <button id="btnAnalyticsToggleCanary" type="button" aria-expanded="false" class="w-full p-3.5 flex items-center justify-between gap-2.5 text-left">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-8 h-8 rounded-xl analytics-accent-chip flex items-center justify-center shrink-0 border-0">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
            </span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs font-bold text-slate-900 dark:text-white truncate">Canary PDF Sızıntı Çözücü</span>
                <span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold analytics-accent-chip">Yönetici</span>
              </div>
              <span class="block text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">Paylaşılan PDF dosyasının hangi cihazdan indirildiğini çöz</span>
            </div>
          </div>
          <svg class="analytics-chevron w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
        </button>

        <div id="adminAnalyticsCanaryWrap" class="admin-collapse-panel is-collapsed" aria-hidden="true">
          <div class="admin-collapse-inner">
            <div class="px-3.5 pb-3.5 pt-0.5 space-y-2.5">
              <label id="canaryDropZone" class="canary-dropzone ios-pill-control rounded-2xl p-4 flex flex-col items-center justify-center text-center gap-1.5 cursor-pointer select-none">
                <input id="inpCanaryPdfFile" type="file" accept="application/pdf,.pdf" class="hidden" />
                <svg class="w-6 h-6 analytics-accent-text" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                <span class="text-xs font-bold text-slate-800 dark:text-slate-100">PDF Dosyasını Buraya Bırakın veya Dokunun</span>
                <span class="text-[10.5px] text-slate-500 dark:text-slate-400">WhatsApp / Telegram'dan indirilen orijinal PDF metadata izini çözer</span>
              </label>
              <div id="adminAnalyticsCanaryResult" class="hidden"></div>
            </div>
          </div>
        </div>
      </div>
    `;
    const canaryEl = canaryHost.firstElementChild;
    if (canaryEl) {
      matFormEl.insertAdjacentElement('afterend', canaryEl);
    }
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
                <p class="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums flex items-center gap-1 flex-wrap">${renderRevealableStudentIdHtml({ maskedText: a.maskedId, authHash: a.authHash, last4: a.last4, studentName: a.name, className: 'font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums' })} <span>· ${escapeHtml(progUpper)} ADMİN</span></p>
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
    const savedScrollTop = scrollBody.scrollTop;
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
    if (savedScrollTop > 0 && Math.abs(scrollBody.scrollTop - savedScrollTop) > 2) {
      scrollBody.scrollTop = savedScrollTop;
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
  let analyticsOnlySuspicious = false;
  let analyticsVisibleLimit = 30;
  let latestAnalyticsSummary: VisitorAnalyticsSummary | null = null;
  const expandedSessionDetails = new Set<string>();
  let inlineBlockTargetId: string | null = null;
  let inlineBlockDraft: {
    duration: '24h' | '7d' | 'forever';
    reason: string;
    incognitoGuard: boolean;
    alsoBlockIp: boolean;
  } = { duration: 'forever', reason: '', incognitoGuard: true, alsoBlockIp: false };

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

  const renderInlineBlockDrawerHtml = (v: AppVisitorDoc, workerSupported: boolean): string => {
    const hasIp = Boolean(v.lastIp && workerSupported);
    return `
      <div class="analytics-inline-drawer mt-2.5 pt-3 border-t border-rose-500/25 space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-[10.5px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">Bu Cihazı Engelle</span>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">Yalnızca seçilen cihaz engellenir; öğrenci numarası başka cihazdan giriş yapabilir.</p>
          </div>
          <button type="button" data-inline-block-close class="ios-press text-[11px] font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0">Kapat</button>
        </div>
        <input data-inline-block-reason type="text" maxlength="240" autocomplete="off" value="${escapeHtml(inlineBlockDraft.reason)}" placeholder="Engelleme sebebi veya mesaj (isteğe bağlı — cihaz ekranında gösterilir)" class="w-full ios-pill-control rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400" />
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 mr-1">Süre:</span>
          <button type="button" data-inline-block-dur="24h" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold ${inlineBlockDraft.duration === '24h' ? 'bg-rose-600 text-white dark:text-white' : 'text-slate-700 dark:text-slate-200'}">24 Saat</button>
          <button type="button" data-inline-block-dur="7d" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold ${inlineBlockDraft.duration === '7d' ? 'bg-rose-600 text-white dark:text-white' : 'text-slate-700 dark:text-slate-200'}">7 Gün</button>
          <button type="button" data-inline-block-dur="forever" class="ios-press px-2.5 py-1 rounded-full ios-pill-control text-[11px] font-semibold ${inlineBlockDraft.duration === 'forever' ? 'bg-rose-600 text-white dark:text-white' : 'text-rose-600 dark:text-rose-400'}">Süresiz</button>
        </div>
        <label class="flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
          <input data-inline-block-incog type="checkbox" ${inlineBlockDraft.incognitoGuard ? 'checked' : ''} class="rounded border-slate-300 text-rose-600 focus:ring-rose-500" />
          <span>Çapraz tarayıcı &amp; gizli sekme koruması</span>
        </label>
        ${
          hasIp
            ? `<label class="flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input data-inline-block-ip type="checkbox" ${inlineBlockDraft.alsoBlockIp ? 'checked' : ''} class="rounded border-slate-300 text-rose-600 focus:ring-rose-500" />
                <span>Aynı IP adresini de engelle (${escapeHtml(v.lastIp)})</span>
              </label>`
            : ''
        }
        <div class="flex items-center justify-end gap-2 pt-0.5">
          <button type="button" data-inline-block-submit="${escapeHtml(v.id)}" class="ios-press px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm">Cihazı Engelle</button>
        </div>
      </div>
    `;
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
  let mapMountTimer: number | null = null;

  const ensureAnalyticsMapModal = (): HTMLElement => {
    let modal = document.getElementById('adminAnalyticsMapModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'adminAnalyticsMapModal';
    modal.className = 'fixed inset-0 z-[160] hidden items-center justify-center p-4 sm:p-6 overflow-y-auto overscroll-contain';
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = `
      <div id="adminAnalyticsMapModalCard" class="w-full max-w-lg rounded-3xl p-4 sm:p-5 space-y-3 shadow-2xl max-h-[85dvh] overflow-y-auto my-auto" role="dialog" aria-modal="true" aria-labelledby="analyticsMapModalTitle">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="block text-[10px] font-bold uppercase tracking-wider analytics-accent-text">Cihaz Konumu &amp; Google Haritalar</span>
            <h4 id="analyticsMapModalTitle" class="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate mt-0.5">Konum</h4>
            <p id="analyticsMapModalSub" class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5"></p>
          </div>
          <button id="btnCloseAnalyticsMapModal" type="button" class="ios-press ios-pill-control w-8 h-8 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0" aria-label="Kapat">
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

        <div id="analyticsMapFrameWrap" class="rounded-2xl overflow-hidden h-[280px]"></div>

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
    if (mapMountTimer !== null) {
      window.clearTimeout(mapMountTimer);
      mapMountTimer = null;
    }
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
    if (mapMountTimer !== null) {
      window.clearTimeout(mapMountTimer);
      mapMountTimer = null;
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
        const mountMap = () => {
          if (!wrap.isConnected || modal.classList.contains('hidden')) return;
          void renderGoogleLocationMap(wrap, {
            lat,
            lon,
            zoom: zoomNum,
            title: activeMapTarget?.geoLabel || activeMapTarget?.title || '',
            dark: true,
          });
        };
        if (wasClosedOrClosing) {
          wrap.innerHTML = `<div class="w-full h-full flex items-center justify-center text-xs font-medium text-slate-400">Harita yükleniyor…</div>`;
          mapMountTimer = window.setTimeout(() => {
            mapMountTimer = null;
            mountMap();
          }, 120);
        } else {
          mountMap();
        }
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
        wrap.innerHTML = `<div class="h-full flex flex-col items-center justify-center p-6 text-center space-y-2">
          <p class="text-xs font-semibold text-slate-200">${escapeHtml(activeMapTarget.geoLabel || 'Koordinat verisi henüz alınmadı')}</p>
          <p class="text-[11px] text-slate-400">Bu oturumun koordinatları (enlem/boylam) bir sonraki bağlantıda otomatik kaydedilecektir.</p>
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
    const savedScrollTop = scrollBody.scrollTop;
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
    setText('statAnalyticsActiveDevices', `${summary.activeDevicesNow} cihaz`);
    setText('statAnalyticsTodayPeople', String(summary.todayUniquePeople));
    setText('statAnalyticsTodayDevices', `${summary.todayUniqueDevices} cihaz`);
    setText('statAnalytics7dPeople', String(summary.last7dUniquePeople));
    setText('statAnalytics24hPeople', `24 sa: ${summary.last24hUniquePeople} kişi`);
    setText('statAnalyticsTotalDevices', String(summary.totalRegisteredDevices));
    setText('statAnalytics30dPeople', `30 gün: ${summary.last30dUniquePeople} kişi`);
    setText('lblAnalyticsLastSync', summary.loading ? 'Yükleniyor...' : `Canlı · ${formatSyncTime(summary.fetchedAtMs)}`);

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

    const suspCount = summary.suspiciousVisitors.length;
    if (suspCount === 0 && analyticsOnlySuspicious) {
      analyticsOnlySuspicious = false;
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

    const onlySuspBtn = document.getElementById('btnAnalyticsOnlySuspicious');
    if (onlySuspBtn) {
      onlySuspBtn.classList.toggle('hidden', suspCount === 0);
      onlySuspBtn.textContent = `Şüpheli (${suspCount})`;
      onlySuspBtn.classList.toggle('bg-rose-600', analyticsOnlySuspicious);
      onlySuspBtn.classList.toggle('text-white', analyticsOnlySuspicious);
      onlySuspBtn.classList.toggle('dark:text-white', analyticsOnlySuspicious);
      onlySuspBtn.classList.toggle('bg-rose-500/15', !analyticsOnlySuspicious);
      onlySuspBtn.classList.toggle('text-rose-700', !analyticsOnlySuspicious);
      onlySuspBtn.classList.toggle('dark:text-rose-300', !analyticsOnlySuspicious);
    }

    const breakdownPreviewEl = document.getElementById('lblAnalyticsBreakdownPreview');
    if (breakdownPreviewEl) {
      breakdownPreviewEl.textContent = `TR ${summary.total30dByProg.tr} · EN ${summary.total30dByProg.en} · iOS ${summary.total30dByPlatform.ios} · Android ${summary.total30dByPlatform.android}`;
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
          ${(() => {
            const allV = summary.allVisitors || [];
            if (allV.length === 0) return '';
            const PALETTE_INFO: Record<string, { label: string; dot: string }> = {
              'medical-blue': { label: 'Gök Mavisi', dot: '#2563eb' },
              'surgical-navy': { label: 'Gece Laciverti', dot: '#1e3a8a' },
              'biochem-mint': { label: 'Zümrüt Yeşili', dot: '#0d9488' },
              'anatomy-crimson': { label: 'Yakut Bordosu', dot: '#9f1239' },
              'royal-violet': { label: 'Lavanta Moru', dot: '#7c3aed' },
              'sakura-pink': { label: 'Kiraz Pembesi', dot: '#db2777' },
            };
            const TAB_INFO: Record<string, string> = {
              daily: 'Bugün',
              weekly: 'Hafta',
              search: 'Arama',
              info: 'Sınav',
              food: 'Yemekhane',
              other: 'Diğer',
            };
            const palCounts = new Map<string, number>();
            const tabCounts = new Map<string, number>();
            const hourCounts = new Array<number>(24).fill(0);
            let darkCount = 0;
            let themeTotal = 0;
            let palTotal = 0;
            let tabTotal = 0;
            for (const v of allV) {
              if (v.palette) {
                palCounts.set(v.palette, (palCounts.get(v.palette) || 0) + 1);
                palTotal++;
              }
              if (v.themeMode === 'dark' || v.themeMode === 'light') {
                themeTotal++;
                if (v.themeMode === 'dark') darkCount++;
              }
              if (v.tab) {
                tabCounts.set(v.tab, (tabCounts.get(v.tab) || 0) + 1);
                tabTotal++;
              }
              if (v.lastSeenAtMs > 0) {
                const hr = new Date(v.lastSeenAtMs).getHours();
                if (hr >= 0 && hr < 24) hourCounts[hr]++;
              }
            }
            const topPals = Array.from(palCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);
            const topTabs = Array.from(tabCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);
            let peakHr = -1;
            let peakVal = 0;
            for (let h = 0; h < 24; h++) {
              if (hourCounts[h] > peakVal) {
                peakVal = hourCounts[h];
                peakHr = h;
              }
            }
            const peakLabel = peakHr >= 0 ? `${String(peakHr).padStart(2, '0')}:00–${String((peakHr + 1) % 24).padStart(2, '0')}:00` : '';
            const darkPct = themeTotal > 0 ? Math.round((darkCount / themeTotal) * 100) : null;
            return `
              <div class="pt-2 border-t border-slate-200/60 dark:border-slate-800/70 space-y-2">
                ${topPals.length > 0 ? `<div class="space-y-1">
                  <div class="flex items-center justify-between text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                    <span>Renk Teması Dağılımı</span>
                    ${darkPct !== null ? `<span class="tabular-nums text-slate-600 dark:text-slate-300">Koyu Mod %${darkPct}</span>` : ''}
                  </div>
                  <div class="flex items-center flex-wrap gap-1.5 text-[10.5px] font-semibold">
                    ${topPals.map(([k, cnt]) => {
                      const meta = PALETTE_INFO[k] || { label: k, dot: '#64748b' };
                      const pct = Math.round((cnt / Math.max(1, palTotal)) * 100);
                      return `<span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 tabular-nums"><span class="w-2 h-2 rounded-full shrink-0" style="background:${meta.dot}"></span>${escapeHtml(meta.label)} %${pct}</span>`;
                    }).join('')}
                  </div>
                </div>` : ''}
                ${topTabs.length > 0 ? `<div class="space-y-1">
                  <div class="flex items-center justify-between text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                    <span>Menü &amp; Zirve Saat</span>
                    ${peakLabel ? `<span class="tabular-nums text-blue-600 dark:text-blue-400">Zirve: ${peakLabel}</span>` : ''}
                  </div>
                  <div class="flex items-center flex-wrap gap-1.5 text-[10.5px] font-semibold">
                    ${topTabs.map(([k, cnt]) => {
                      const pct = Math.round((cnt / Math.max(1, tabTotal)) * 100);
                      return `<span class="px-2 py-0.5 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 tabular-nums">${escapeHtml(TAB_INFO[k] || k)} %${pct}</span>`;
                    }).join('')}
                  </div>
                </div>` : ''}
              </div>
            `;
          })()}
        </div>
      `;
    }

    const listEl = document.getElementById('adminAnalyticsActiveList');
    const loadMoreWrap = document.getElementById('adminAnalyticsLoadMoreWrap');
    if (!listEl) return;

    // Never wipe active inline drawer DOM while the admin has a drawer open & is interacting/typing
    const activeEl = document.activeElement;
    const isTypingInInlineDrawer = Boolean(
      activeEl &&
      listEl.contains(activeEl) &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA'),
    );
    if (isTypingInInlineDrawer) return;

    const blockedDevSet = new Set(summary.blockedDevices.map((d) => d.deviceId));
    const blockedIpSet = new Set(summary.blockedIps.map((i) => i.ip));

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
                      ? `<p class="text-[11px] font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1 flex-wrap"><span>Son kullanan: ${escapeHtml(toUpperTr(b.lastStudentName || 'Öğrenci'))}</span> ${b.lastMaskedId ? renderRevealableStudentIdHtml({ maskedText: b.lastMaskedId, studentName: b.lastStudentName, className: 'font-mono text-[10.5px] text-slate-700 dark:text-slate-200 tabular-nums' }) : ''}</p>`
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
      if (analyticsOnlySuspicious && v.suspiciousAttempts <= 0) return false;
      return matchesSessionSearch(v, q);
    });

    if (filtered.length === 0) {
      if (loadMoreWrap) loadMoreWrap.classList.add('hidden');
      listEl.innerHTML = `<div class="ios-pill-control rounded-2xl p-5 text-center text-xs text-slate-500 dark:text-slate-400">${
        q || analyticsOnlyLoggedIn || analyticsOnlySuspicious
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
        const isSuspicious = v.suspiciousAttempts >= 3;
        const hasFailedAdminTries = v.suspiciousAttempts > 0;
        const isBlockDrawerOpen = inlineBlockTargetId === v.id;

        const lastKnownLogin = !v.studentName && v.recentLogins.length > 0 ? v.recentLogins[0] : null;
        const displayTitle = v.studentName
          ? toUpperTr(v.studentName)
          : lastKnownLogin
            ? `Misafir · Son: ${toUpperTr(lastKnownLogin.studentName)}`
            : 'Anonim Ziyaretçi';

        const roleText =
          v.role === 'admin'
            ? 'Yönetici'
            : v.role === 'program_admin'
              ? 'Program Admin'
              : v.role === 'student'
                ? 'Öğrenci'
                : 'Misafir';

        const subMetaHtmlParts: string[] = [escapeHtml(roleText)];
        if (v.maskedId) {
          subMetaHtmlParts.push(
            renderRevealableStudentIdHtml({
              maskedText: v.maskedId,
              authHash: v.studentHash,
              last4: v.last4,
              studentName: v.studentName,
              className: 'font-mono text-[10.5px] text-slate-600 dark:text-slate-300 tabular-nums',
            }),
          );
        } else if (lastKnownLogin?.maskedId) {
          subMetaHtmlParts.push(
            renderRevealableStudentIdHtml({
              maskedText: lastKnownLogin.maskedId,
              authHash: lastKnownLogin.studentHash,
              studentName: lastKnownLogin.studentName,
              className: 'font-mono text-[10.5px] text-slate-600 dark:text-slate-300 tabular-nums',
            }),
          );
        }
        if (v.prog) subMetaHtmlParts.push(escapeHtml(v.prog.toUpperCase()));
        if (v.mbu) subMetaHtmlParts.push(escapeHtml(`MBU ${v.mbu}`));
        if (v.lab) subMetaHtmlParts.push(escapeHtml(`LAB ${v.lab}`));

        const statusDot = isLive
          ? `<span class="inline-block w-2 h-2 rounded-full ${v.inBackground ? 'bg-amber-500' : 'bg-emerald-500'} shrink-0" title="${v.inBackground ? 'Aktif (Arka Planda)' : 'Aktif'}"></span>`
          : `<span class="inline-block w-2 h-2 rounded-full bg-slate-400/70 shrink-0" title="Geçmiş"></span>`;

        const hasMapCoords = v.lat !== null && v.lon !== null;
        const hasLocationInfo = Boolean(v.geoLabel || hasMapCoords);
        const locationSummaryText = v.geoLabel
          ? v.geoLabel
          : hasMapCoords
            ? `${v.lat?.toFixed(3)}, ${v.lon?.toFixed(3)}`
            : v.lastIp
              ? 'Konum alınamadı'
              : 'Worker bekleniyor';

        const statusPills: string[] = [];
        if (isSelf) statusPills.push(`<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300">Bu Cihaz</span>`);
        if (isLive && v.inBackground) statusPills.push(`<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">Arka Planda</span>`);
        if (hasFailedAdminTries) {
          statusPills.push(
            `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${isSuspicious ? 'bg-rose-600 text-white' : 'bg-rose-500/18 text-rose-700 dark:text-rose-300'}">${isSuspicious ? 'ŞÜPHELİ GİRİŞİM' : 'Hatalı Admin'} (${v.suspiciousAttempts}×)</span>`,
          );
        }
        if (isBlocked) statusPills.push(`<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400">Engelli</span>`);

        const buildDetailInnerHtml = () => `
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
                v.suspiciousHistory.length > 0 || v.suspiciousAttempts > 0
                  ? `<div class="rounded-xl bg-rose-500/10 border border-rose-500/25 px-3 py-2 space-y-1.5">
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">Hatalı Yönetici Şifre Denemeleri (${v.suspiciousAttempts}×)</span>
                        <button type="button" data-hp-clear="${escapeHtml(v.id)}" class="ios-press px-2 py-0.5 rounded-full ios-pill-control text-[10px] font-semibold text-slate-600 dark:text-slate-300">Uyarıyı Temizle</button>
                      </div>
                      ${v.suspiciousHistory
                        .map(
                          (h) => `<div class="flex items-center justify-between gap-2 text-[10.5px]">
                            <span class="font-semibold flex items-center gap-1 flex-wrap min-w-0"><span>${h.role === 'program_admin' ? 'Program Admin' : 'Ana Yönetici'}</span>${h.idLast4 ? `<span>·</span>${renderRevealableStudentIdHtml({ maskedText: `•••••••${h.idLast4}`, last4: h.idLast4, className: 'font-mono text-[10.5px] text-slate-700 dark:text-slate-200 tabular-nums' })}` : ''}${h.ip ? `<span>· ${escapeHtml(h.ip)}</span>` : ''}</span>
                            <span class="text-slate-400 tabular-nums shrink-0">${escapeHtml(formatDtShort(h.atMs))}</span>
                          </div>`,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
              ${(() => {
                const PALETTE_META: Record<string, { label: string; dot: string }> = {
                  'medical-blue': { label: 'Gök Mavisi', dot: '#2563eb' },
                  'surgical-navy': { label: 'Gece Laciverti', dot: '#1e3a8a' },
                  'biochem-mint': { label: 'Zümrüt Yeşili', dot: '#0d9488' },
                  'anatomy-crimson': { label: 'Yakut Bordosu', dot: '#9f1239' },
                  'royal-violet': { label: 'Lavanta Moru', dot: '#7c3aed' },
                  'sakura-pink': { label: 'Kiraz Pembesi', dot: '#db2777' },
                };
                const TAB_LABELS: Record<string, string> = {
                  daily: 'Bugün',
                  weekly: 'Hafta',
                  search: 'Arama',
                  info: 'Sınav',
                  food: 'Yemekhane',
                  other: 'Diğer',
                };
                const palInfo = v.palette ? (PALETTE_META[v.palette] || { label: v.palette, dot: '#64748b' }) : null;
                const modeLabel = v.themeMode === 'dark' ? 'Koyu' : v.themeMode === 'light' ? 'Açık' : '';
                const recentTabs = (v.tabHistory || []).slice(0, 6);
                return `
                  <div class="flex items-center justify-between gap-2 text-[10.5px] py-1 px-2 rounded-xl bg-slate-500/8">
                    <span class="text-slate-500 dark:text-slate-400 font-semibold">Renk Teması</span>
                    <span class="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                      ${palInfo ? `<span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${palInfo.dot}"></span>${escapeHtml(palInfo.label)}` : '<span class="text-slate-400 font-medium">Henüz senkronize olmadı</span>'}
                      ${modeLabel ? `<span class="px-1.5 py-0.5 rounded-full bg-slate-500/15 text-[9.5px] font-semibold">${modeLabel}</span>` : ''}
                    </span>
                  </div>
                  ${recentTabs.length > 0 ? `<div class="space-y-1">
                    <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Menü Geçmişi (${recentTabs.length})</span>
                    <div class="space-y-0.5">
                      ${recentTabs.map((t) => `<div class="flex items-center justify-between gap-2 text-[10.5px]">
                        <span class="font-semibold text-slate-700 dark:text-slate-200">${escapeHtml(TAB_LABELS[t.tab] || t.tab)}</span>
                        <span class="text-[10px] text-slate-400 tabular-nums shrink-0">${escapeHtml(formatDtShort(t.atMs))}</span>
                      </div>`).join('')}
                    </div>
                  </div>` : ''}
                `;
              })()}
              ${
                v.recentLogins.length > 0
                  ? `<div class="space-y-1">
                      <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Bu Telefonda Giriş Yapanlar</span>
                      ${v.recentLogins
                        .map(
                          (l) => `<div class="flex items-center justify-between gap-2">
                            <span class="font-semibold flex items-center gap-1.5 flex-wrap min-w-0"><span class="truncate">${escapeHtml(toUpperTr(l.studentName))}</span> ${renderRevealableStudentIdHtml({ maskedText: l.maskedId, authHash: l.studentHash, studentName: l.studentName, className: 'font-mono text-[10.5px] text-slate-500 dark:text-slate-300 tabular-nums' })}</span>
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
          `;

        const detailHtml = `
          <div class="analytics-session-detail-wrap ${isExpanded ? 'is-expanded' : ''}" data-session-detail-wrap="${escapeHtml(v.id)}" aria-hidden="${isExpanded ? 'false' : 'true'}">
            <div class="analytics-session-detail-inner">${buildDetailInnerHtml()}</div>
          </div>
        `;

        const statusRightText = isLive
          ? v.inBackground
            ? `Arka Plan · ${formatRelativeSec(v.lastSeenAtMs)}`
            : formatRelativeSec(v.lastSeenAtMs)
          : v.offlineAtMs > 0
            ? `Çıktı · ${formatRelativeSec(v.offlineAtMs)}`
            : formatRelativeSec(v.lastSeenAtMs);

        return `
          <div id="analyticsCard_${escapeHtml(v.id)}" class="ios-pill-control rounded-2xl p-3.5 space-y-2 ${isBlocked || isSuspicious ? 'border border-rose-500/40' : ''}">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex items-center gap-1.5 min-w-0">
                  ${statusDot}
                  <span class="text-xs font-extrabold text-slate-900 dark:text-white truncate">${escapeHtml(displayTitle)}</span>
                </div>
                <div class="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 pl-3.5 flex items-center gap-1 flex-wrap">${subMetaHtmlParts.join('<span class="opacity-60">·</span>')}</div>
              </div>
              <span class="text-[10.5px] font-semibold ${isLive ? (v.inBackground ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400') : 'text-slate-400'} tabular-nums shrink-0">${escapeHtml(statusRightText)}</span>
            </div>

            ${statusPills.length > 0 ? `<div class="flex items-center gap-1.5 flex-wrap">${statusPills.join('')}</div>` : ''}

            <div class="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
              <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-slate-700 dark:text-slate-200 truncate">${escapeHtml(platformLabelTr(v))}</span>
                <span class="text-[10.5px] text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">${escapeHtml(tabLabelTr(v.tab))} · ${v.visitCount}×</span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(locationSummaryText)}${v.lastIp ? ` · <span class="font-mono">${escapeHtml(v.lastIp)}</span>` : ''}${v.isp ? ` · ${escapeHtml(v.isp)}` : ''}${v.ipHistory.length > 1 ? ` (+${v.ipHistory.length - 1})` : ''}</span>
                ${
                  hasLocationInfo
                    ? `<button type="button" data-session-open-map="${escapeHtml(v.id)}" class="ios-press px-2 py-0.5 rounded-full analytics-accent-chip text-[10px] font-bold shrink-0">Harita</button>`
                    : ''
                }
              </div>
            </div>

            <div class="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/45 dark:border-slate-800/60">
              <button type="button" data-session-toggle-detail="${escapeHtml(v.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}" class="ios-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full ios-pill-control text-[10.5px] font-bold text-slate-700 dark:text-slate-200">
                <span data-session-toggle-label>${isExpanded ? 'Gizle' : 'Detaylar'}</span>
                <svg class="w-3 h-3 analytics-chevron shrink-0" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
              </button>
              <div class="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                ${
                  isLive && !isSelf
                    ? `<button type="button" data-session-remote-reload="${escapeHtml(v.id)}" class="ios-press px-2 py-1 rounded-full bg-blue-500/12 hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 text-[10px] font-bold" title="Cihazı uzaktan güncel sürüme yenile">Yenile</button>
                       <button type="button" data-session-remote-msg="${escapeHtml(v.id)}" class="ios-press px-2 py-1 rounded-full bg-violet-500/12 hover:bg-violet-500/20 text-violet-600 dark:text-violet-400 text-[10px] font-bold" title="Bu cihaza anlık mesaj gönder">Mesaj</button>`
                    : ''
                }
                ${
                  (v.studentName || lastKnownLogin)
                    ? `<button type="button" data-session-student-360="${escapeHtml(v.id)}" class="ios-press px-2 py-1 rounded-full ios-pill-control text-slate-700 dark:text-slate-200 text-[10px] font-bold" title="Öğrenci 360° Özeti">360°</button>`
                    : ''
                }
                ${
                  !isSelf
                    ? isDevBlocked
                      ? `<button type="button" data-unblock-device="${escapeHtml(v.id)}" data-unblock-ip="${escapeHtml(v.lastIp)}" class="ios-press px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold">Engeli Kaldır</button>`
                      : `<button type="button" data-session-open-block="${escapeHtml(v.id)}" class="ios-press px-2.5 py-1 rounded-full ${isBlockDrawerOpen ? 'bg-rose-600 text-white' : 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400'} text-[10.5px] font-bold">Engelle</button>`
                    : ''
                }
              </div>
            </div>
            ${isBlockDrawerOpen ? renderInlineBlockDrawerHtml(v, summary.workerPresenceSupported) : ''}
            ${detailHtml}
          </div>
        `;
      })
      .join('');
    if (savedScrollTop > 0 && Math.abs(scrollBody.scrollTop - savedScrollTop) > 2) {
      scrollBody.scrollTop = savedScrollTop;
    }
  };

  document.getElementById('btnAnalyticsRefresh')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    void refreshAdminAnalytics(true).then(renderAnalyticsPane);
  });

  const toggleAnalyticsCollapse = (btnId: string, wrapId: string, forceOpen?: boolean) => {
    const btn = document.getElementById(btnId);
    const wrap = document.getElementById(wrapId);
    if (!btn || !wrap) return;
    const isCurrentlyOpen = btn.getAttribute('aria-expanded') === 'true';
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : !isCurrentlyOpen;
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    wrap.classList.toggle('is-collapsed', !nextOpen);
    wrap.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
  };

  document.getElementById('btnAnalyticsToggleBreakdown')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    toggleAnalyticsCollapse('btnAnalyticsToggleBreakdown', 'adminAnalyticsBreakdownWrap');
  });

  document.getElementById('btnAnalyticsToggleCanary')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    toggleAnalyticsCollapse('btnAnalyticsToggleCanary', 'adminAnalyticsCanaryWrap');
  });

  // Canary PDF Forensic Inspector bindings (drag & drop + file picker)
  const renderCanaryInspectionResult = (fileName: string, res: CanaryInspectionResult) => {
    const box = document.getElementById('adminAnalyticsCanaryResult');
    if (!box) return;
    box.classList.remove('hidden');
    if (!res.found) {
      box.innerHTML = `
        <div class="rounded-2xl bg-slate-500/10 border border-slate-300/40 dark:border-slate-700/60 p-3 space-y-1 text-xs">
          <div class="font-bold text-slate-800 dark:text-slate-100">İz Bulunamadı · ${escapeHtml(fileName)}</div>
          <p class="text-[11px] text-slate-600 dark:text-slate-300">Bu PDF dosyasında Canary öğrenci izi yer almıyor (yönetici yüklemesi veya izsiz eski kopya olabilir).</p>
          ${res.pdfAuthor || res.pdfTitle ? `<p class="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">Başlık: ${escapeHtml(res.pdfTitle || '—')} · Yazar: ${escapeHtml(res.pdfAuthor || '—')}</p>` : ''}
        </div>
      `;
      return;
    }
    const matchedDev = latestAnalyticsSummary?.allVisitors.find((v) => v.id === res.deviceId) || null;
    box.innerHTML = `
      <div class="analytics-inline-drawer rounded-2xl ${res.sigValid ? 'bg-emerald-500/12 border border-emerald-500/35' : 'bg-amber-500/12 border border-amber-500/35'} p-3.5 space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${res.sigValid ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-white'}">${res.sigValid ? 'SIZINTI ÇÖZÜLDÜ · İMZA DOĞRULANDI' : 'İMZA UYUŞMADI / DEĞİŞTİRİLMİŞ'}</span>
            <p class="text-xs font-extrabold text-slate-900 dark:text-white mt-1.5">Bu dosya şu öğrencinin cihazından indirilmiş:</p>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-700 dark:text-slate-200">
          <div class="flex items-center gap-1 flex-wrap">Öğrenci: <strong class="text-slate-900 dark:text-white">${escapeHtml(toUpperTr(res.studentName || 'Bilinmiyor'))}</strong>${res.last4 ? renderRevealableStudentIdHtml({ maskedText: `•••••••${res.last4}`, last4: res.last4, studentName: res.studentName || '', className: 'font-mono text-[10.5px] text-slate-600 dark:text-slate-300 tabular-nums' }) : ''}</div>
          <div>Tarih: <strong class="tabular-nums">${escapeHtml(res.downloadedAtMs ? formatDtShort(res.downloadedAtMs) : '—')}</strong></div>
          <div>Materyal: <strong>${escapeHtml(res.materialTitle || fileName)}</strong></div>
          <div class="font-mono text-[10.5px] truncate">Cihaz ID: <strong>${escapeHtml(res.deviceId || '—')}</strong></div>
        </div>
        ${
          res.deviceId
            ? `<div class="flex items-center justify-between gap-2 pt-1 flex-wrap">
                <span class="text-[10.5px] text-slate-500 dark:text-slate-400">Katman: ${res.sourceLayer === 'metadata' ? 'PDF Author/Keywords Metadata' : 'PDF EOF Katmanı'}</span>
                <button type="button" data-canary-find-device="${escapeHtml(res.deviceId)}" class="ios-press px-3 py-1 rounded-full analytics-accent-chip text-[11px] font-bold">${matchedDev ? 'Bu Cihazı Oturumlarda Aç' : 'Cihaz ID ile Ara'}</button>
              </div>`
            : ''
        }
      </div>
    `;
  };

  const handleCanaryFileSelect = async (file: File | null | undefined) => {
    if (!file) return;
    toggleAnalyticsCollapse('btnAnalyticsToggleCanary', 'adminAnalyticsCanaryWrap', true);
    const resultBox = document.getElementById('adminAnalyticsCanaryResult');
    if (resultBox) {
      resultBox.classList.remove('hidden');
      resultBox.innerHTML = `<div class="ios-pill-control rounded-xl p-3 text-xs font-semibold text-slate-600 dark:text-slate-300">PDF analiz ediliyor...</div>`;
    }
    try {
      const res = await inspectPdfFileForCanary(file);
      getBridge()?.triggerHaptic(res.found ? 'success' : 'light');
      renderCanaryInspectionResult(file.name, res);
    } catch {
      if (resultBox) {
        resultBox.innerHTML = `<div class="rounded-xl bg-rose-500/12 border border-rose-500/30 p-3 text-xs font-semibold text-rose-700 dark:text-rose-300">PDF dosyası okunamadı.</div>`;
      }
    }
  };

  const canaryCardEl = document.getElementById('adminAnalyticsCanaryCard');
  const canaryDropZone = document.getElementById('canaryDropZone');
  const canaryFileInp = document.getElementById('inpCanaryPdfFile') as HTMLInputElement | null;
  canaryFileInp?.addEventListener('change', () => {
    const f = canaryFileInp.files?.[0];
    void handleCanaryFileSelect(f);
    canaryFileInp.value = '';
  });
  canaryCardEl?.addEventListener('dragover', (e) => {
    e.preventDefault();
    toggleAnalyticsCollapse('btnAnalyticsToggleCanary', 'adminAnalyticsCanaryWrap', true);
    canaryDropZone?.classList.add('is-dragover');
  });
  canaryCardEl?.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget || !canaryCardEl.contains(e.relatedTarget as Node)) {
      canaryDropZone?.classList.remove('is-dragover');
    }
  });
  canaryCardEl?.addEventListener('drop', (e) => {
    e.preventDefault();
    canaryDropZone?.classList.remove('is-dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) void handleCanaryFileSelect(f);
  });

  document.getElementById('adminAnalyticsCanaryResult')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-canary-find-device]');
    if (!btn || !getBridge()?.isAdmin()) return;
    const devId = btn.dataset.canaryFindDevice || '';
    if (!devId) return;
    const inActive = Boolean(latestAnalyticsSummary?.recentActiveVisitors.some((v) => v.id === devId));
    analyticsSubTab = inActive ? 'active' : 'history';
    analyticsNextSubAnimate = true;
    analyticsSearchQuery = devId;
    const searchInp = document.getElementById('inpAnalyticsSessionSearch') as HTMLInputElement | null;
    if (searchInp) searchInp.value = devId;
    getBridge()?.triggerHaptic('selection');
    getBridge()?.switchAdminTab('extras-analytics', true);
    if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
    window.setTimeout(() => {
      document.getElementById(`analyticsCard_${devId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 180);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-analytics-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = (btn.dataset.analyticsSubtab || 'active') as 'active' | 'history' | 'blocked';
      if (nextTab === analyticsSubTab) return;
      analyticsSubTab = nextTab;
      analyticsNextSubAnimate = true;
      analyticsVisibleLimit = 30;
      inlineBlockTargetId = null;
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

  document.getElementById('btnAnalyticsOnlySuspicious')?.addEventListener('click', () => {
    analyticsOnlySuspicious = !analyticsOnlySuspicious;
    analyticsVisibleLimit = 30;
    getBridge()?.triggerHaptic('selection');
    if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
  });

  window.addEventListener('inonu-open-analytics-suspicious', () => {
    analyticsOnlySuspicious = true;
    analyticsOnlyLoggedIn = false;
    analyticsVisibleLimit = 30;
    if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
  });

  window.addEventListener('inonu-open-analytics-search', (ev: Event) => {
    const detail = (ev as CustomEvent<{ query?: string; deviceId?: string }>).detail || {};
    const q = String(detail.query || detail.deviceId || '').trim();
    const devId = String(detail.deviceId || '').trim().toLowerCase();
    analyticsOnlySuspicious = false;
    analyticsOnlyLoggedIn = false;
    analyticsSearchQuery = q;
    analyticsVisibleLimit = 30;
    if (devId) {
      const inActive = Boolean(latestAnalyticsSummary?.recentActiveVisitors.some((v) => v.id === devId));
      analyticsSubTab = inActive ? 'active' : 'history';
      analyticsNextSubAnimate = true;
      expandedSessionDetails.add(devId);
    }
    const inp = document.getElementById('inpAnalyticsSessionSearch') as HTMLInputElement | null;
    if (inp) inp.value = q;
    if (latestAnalyticsSummary) {
      renderAnalyticsPane(latestAnalyticsSummary);
      if (devId) {
        window.setTimeout(() => {
          document.getElementById(`analyticsCard_${devId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 180);
      }
    }
  });

  document.getElementById('btnAnalyticsLoadMore')?.addEventListener('click', () => {
    analyticsVisibleLimit += 30;
    getBridge()?.triggerHaptic('selection');
    if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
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

  // Sync typed values inside inline card drawers without full re-render
  document.getElementById('adminAnalyticsActiveList')?.addEventListener('input', (e) => {
    const el = e.target as HTMLElement;
    if (el.matches('[data-inline-block-reason]')) {
      inlineBlockDraft.reason = (el as HTMLInputElement).value;
    }
  });

  document.getElementById('adminAnalyticsActiveList')?.addEventListener('change', (e) => {
    const el = e.target as HTMLElement;
    if (el.matches('[data-inline-block-incog]')) {
      inlineBlockDraft.incognitoGuard = Boolean((el as HTMLInputElement).checked);
    } else if (el.matches('[data-inline-block-ip]')) {
      inlineBlockDraft.alsoBlockIp = Boolean((el as HTMLInputElement).checked);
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
        const nextOpen = !expandedSessionDetails.has(id);
        if (nextOpen) expandedSessionDetails.add(id);
        else expandedSessionDetails.delete(id);
        getBridge()?.triggerHaptic('selection');
        const cardEl = document.getElementById(`analyticsCard_${id}`);
        const detailWrap = cardEl?.querySelector<HTMLElement>('.analytics-session-detail-wrap');
        if (detailWrap) {
          detailWrap.classList.toggle('is-expanded', nextOpen);
          detailWrap.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
          toggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
          const lbl = toggleBtn.querySelector<HTMLElement>('[data-session-toggle-label]');
          if (lbl) lbl.textContent = nextOpen ? 'Gizle' : 'Detaylar';
        } else if (latestAnalyticsSummary) {
          renderAnalyticsPane(latestAnalyticsSummary);
        }
      }
      return;
    }

    // Inline Block Drawer Toggle & Actions (Directly under clicked card, NO top jump!)
    const openBlockBtn = t.closest<HTMLButtonElement>('[data-session-open-block]');
    if (openBlockBtn) {
      const id = openBlockBtn.dataset.sessionOpenBlock || '';
      inlineBlockTargetId = inlineBlockTargetId === id ? null : id;
      inlineBlockDraft = { duration: 'forever', reason: '', incognitoGuard: true, alsoBlockIp: false };
      getBridge()?.triggerHaptic('selection');
      if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
      return;
    }

    if (t.closest('[data-inline-block-close]')) {
      inlineBlockTargetId = null;
      getBridge()?.triggerHaptic('selection');
      if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
      return;
    }

    const durBtn = t.closest<HTMLButtonElement>('[data-inline-block-dur]');
    if (durBtn) {
      const d = durBtn.dataset.inlineBlockDur;
      if (d === '24h' || d === '7d' || d === 'forever') {
        inlineBlockDraft.duration = d;
        getBridge()?.triggerHaptic('selection');
        if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
      }
      return;
    }

    const submitBlockBtn = t.closest<HTMLButtonElement>('[data-inline-block-submit]');
    if (submitBlockBtn) {
      const devId = submitBlockBtn.dataset.inlineBlockSubmit || '';
      const target = latestAnalyticsSummary?.allVisitors.find((item) => item.id === devId) || null;
      if (!target) return;
      const reason = inlineBlockDraft.reason.trim();
      const untilMs =
        inlineBlockDraft.duration === '24h'
          ? Date.now() + 24 * 60 * 60 * 1000
          : inlineBlockDraft.duration === '7d'
            ? Date.now() + 7 * 24 * 60 * 60 * 1000
            : 0;
      submitBlockBtn.disabled = true;
      try {
        const res = await manageDeviceOrIpBlock({
          action: 'block_device',
          deviceId: target.id,
          deviceFp: target.deviceFp,
          hwKey: target.hwKey,
          gpuChip: target.gpuChip,
          ip: target.lastIp,
          incognitoGuard: inlineBlockDraft.incognitoGuard,
          alsoBlockIp: Boolean(inlineBlockDraft.alsoBlockIp && target.lastIp),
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
          detail: `${target.deviceBrandModel || target.platform} (${target.id.slice(0, 8)}…)${target.studentName ? ` · Son: ${target.studentName}` : ''}${inlineBlockDraft.alsoBlockIp && target.lastIp ? ` + IP ${target.lastIp}` : ''}`,
        });
        inlineBlockTargetId = null;
        inlineBlockDraft = { duration: 'forever', reason: '', incognitoGuard: true, alsoBlockIp: false };
        if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
        getBridge()?.triggerHaptic('success');
        getBridge()?.showToast('Seçilen cihaz engellendi (hesap kısıtlanmadı).');
      } finally {
        submitBlockBtn.disabled = false;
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

    const hpClearBtn = t.closest<HTMLButtonElement>('[data-hp-clear]');
    if (hpClearBtn) {
      const id = hpClearBtn.dataset.hpClear || '';
      if (!id) return;
      hpClearBtn.disabled = true;
      const res = await manageHoneypotAdmin({ action: 'clear_device_alert', deviceId: id });
      hpClearBtn.disabled = false;
      if (res.ok) {
        if (latestAnalyticsSummary) renderAnalyticsPane(latestAnalyticsSummary);
        void (window as unknown as { __INONU_ADMIN_SECURITY__?: { refreshCloudSecurityLogs?: (f?: boolean) => Promise<void> } }).__INONU_ADMIN_SECURITY__?.refreshCloudSecurityLogs?.(true);
        getBridge()?.triggerHaptic('selection');
        getBridge()?.showToast('Şüpheli girişim uyarısı temizlendi.');
      } else {
        getBridge()?.showToast(res.error || 'Uyarı temizlenemedi.');
      }
      return;
    }

    const remoteReloadBtn = t.closest<HTMLButtonElement>('[data-session-remote-reload]');
    if (remoteReloadBtn) {
      const id = remoteReloadBtn.dataset.sessionRemoteReload || '';
      if (!id) return;
      remoteReloadBtn.disabled = true;
      const res = await sendRemoteDeviceCommand(id, 'reload');
      remoteReloadBtn.disabled = false;
      if (res.ok) {
        getBridge()?.triggerHaptic('selection');
        getBridge()?.showToast('Yenileme komutu iletildi (sonraki sinyalde anında yenilenecek).');
      } else {
        getBridge()?.showToast(res.error || 'Komut gönderilemedi.');
      }
      return;
    }

    const remoteMsgBtn = t.closest<HTMLButtonElement>('[data-session-remote-msg]');
    if (remoteMsgBtn) {
      const id = remoteMsgBtn.dataset.sessionRemoteMsg || '';
      if (!id) return;
      const msg = window.prompt('Bu cihaza gönderilecek anlık mesajı yazın:');
      if (!msg || !msg.trim()) return;
      remoteMsgBtn.disabled = true;
      const res = await sendRemoteDeviceCommand(id, 'alert', msg.trim());
      remoteMsgBtn.disabled = false;
      if (res.ok) {
        getBridge()?.triggerHaptic('selection');
        getBridge()?.showToast('Mesaj sıraya alındı (ekstra kota harcamadan cihaza düşecek).');
      } else {
        getBridge()?.showToast(res.error || 'Mesaj gönderilemedi.');
      }
      return;
    }

    const stu360Btn = t.closest<HTMLButtonElement>('[data-session-student-360]');
    if (stu360Btn) {
      const id = stu360Btn.dataset.sessionStudent360 || '';
      const v = latestAnalyticsSummary?.allVisitors.find((x) => x.id === id);
      if (!v) return;
      document.getElementById('inonuStudent360Modal')?.remove();
      const who = v.studentName || v.recentLogins[0]?.studentName || 'Öğrenci';
      const PAL_MAP: Record<string, string> = {
        'medical-blue': 'Gök Mavisi',
        'surgical-navy': 'Gece Laciverti',
        'biochem-mint': 'Zümrüt Yeşili',
        'anatomy-crimson': 'Yakut Bordosu',
        'royal-violet': 'Lavanta Moru',
        'sakura-pink': 'Kiraz Pembesi',
      };
      const TAB_MAP: Record<string, string> = {
        daily: 'Bugün',
        weekly: 'Hafta',
        search: 'Arama',
        info: 'Sınav',
        food: 'Yemekhane',
        other: 'Diğer',
      };
      const overlay = document.createElement('div');
      overlay.id = 'inonuStudent360Modal';
      overlay.className = 'fixed inset-0 z-[170] bg-black/40 backdrop-blur-md ios-safe-modal flex items-center justify-center p-4';
      overlay.innerHTML = `
        <div role="dialog" aria-modal="true" class="ios-glass rounded-3xl max-w-sm w-full max-h-[88dvh] overflow-y-auto overscroll-contain p-5 space-y-3 shadow-2xl">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0">
              <span class="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">Öğrenci 360° Özet</span>
              <h3 class="text-sm font-extrabold text-slate-900 dark:text-white truncate">${escapeHtml(toUpperTr(who))}</h3>
            </div>
            <button id="btnCloseStudent360" type="button" class="ios-press touch-target-44 w-8 h-8 rounded-full ios-pill-control text-slate-500 flex items-center justify-center">✕</button>
          </div>
          <div class="grid grid-cols-2 gap-2 text-[11px]">
            <div class="ios-pill-control rounded-2xl p-2.5"><span class="block text-[10px] text-slate-400 font-bold">Cihaz</span><span class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(v.deviceBrandModel || v.platform)}</span></div>
            <div class="ios-pill-control rounded-2xl p-2.5"><span class="block text-[10px] text-slate-400 font-bold">Renk Teması</span><span class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(PAL_MAP[v.palette] || v.palette || 'Varsayılan')}${v.themeMode ? ` (${v.themeMode === 'dark' ? 'Koyu' : 'Açık'})` : ''}</span></div>
            <div class="ios-pill-control rounded-2xl p-2.5"><span class="block text-[10px] text-slate-400 font-bold">Grup / Program</span><span class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml((v.prog || 'tr').toUpperCase())}${v.mbu ? ` · MBU ${escapeHtml(v.mbu)}` : ''}${v.lab ? ` · LAB ${escapeHtml(v.lab)}` : ''}</span></div>
            <div class="ios-pill-control rounded-2xl p-2.5"><span class="block text-[10px] text-slate-400 font-bold">Kurulum &amp; Ziyaret</span><span class="font-bold text-slate-800 dark:text-slate-100">${v.pwa ? 'PWA Yüklü' : 'Tarayıcı'} · ${v.visitCount}×</span></div>
          </div>
          ${v.tabHistory.length > 0 ? `<div class="space-y-1 pt-1 border-t border-slate-200/50 dark:border-slate-800/70">
            <span class="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Son Girdiği Menüler</span>
            ${v.tabHistory.slice(0, 6).map((th) => `<div class="flex items-center justify-between text-[11px]"><span class="font-semibold text-slate-700 dark:text-slate-200">${escapeHtml(TAB_MAP[th.tab] || th.tab)}</span><span class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(formatDtShort(th.atMs))}</span></div>`).join('')}
          </div>` : ''}
          <div class="text-[10.5px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/50 dark:border-slate-800/70">
            Son görülme: <strong class="tabular-nums">${escapeHtml(formatDtShort(v.lastSeenAtMs))}</strong>${v.geoLabel ? ` · ${escapeHtml(v.geoLabel)}` : ''}
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.querySelector('#btnCloseStudent360')?.addEventListener('click', close);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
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
        if (inlineBlockTargetId === id) inlineBlockTargetId = null;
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

  const syncCanaryCardVisibility = () => {
    const card = document.getElementById('adminAnalyticsCanaryCard');
    if (card) {
      card.classList.toggle('hidden', !getBridge()?.isAdmin());
    }
  };

  // ==================== HUB RBAC FILTERING FOR TR / EN PROGRAM ADMINS ====================
  const filterHubByPermissions = () => {
    const bridge = getBridge();
    if (!bridge || !hubPane) return;
    const isSuperAdmin = bridge.isAdmin();
    syncCanaryCardVisibility();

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
    syncCanaryCardVisibility();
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
        syncCanaryCardVisibility();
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
