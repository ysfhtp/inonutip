import { doesLabTargetMatch, normalizeLabGroupValue, type LabGroupValue } from '../studentLabDefaults.ts';
import {
  cfStoreRequest,
  getCloudWriteSecret,
  getLastCloudWriteStatus,
  hasRealCloudWriteSecret,
  mutateCachedCloudSnapshot,
  saveCloudAccessConfigPatch,
  setProgramAdminToken,
  subscribeCloudSnapshot,
  type CloudStoreSnapshot,
  type Unsubscribe,
} from '../firebaseSync.ts';

export type BannerTone = 'urgent' | 'warn' | 'info';
export type ScheduledRuntimeStatus = 'off' | 'scheduled' | 'active' | 'expired';

export interface EmergencyBanner {
  active: boolean;
  text: string;
  tone: BannerTone;
  startAtMs: number;
  endAtMs: number;
  updatedAtMs: number;
}

export function getBannerRuntimeStatus(
  b: EmergencyBanner,
  nowMs: number = Date.now(),
): ScheduledRuntimeStatus {
  if (!b.active || !b.text.trim()) return 'off';
  const start = Number(b.startAtMs) || 0;
  const end = Number(b.endAtMs) || 0;
  if (end > 0 && nowMs >= end) return 'expired';
  if (start > 0 && nowMs < start) return 'scheduled';
  return 'active';
}

export function isBannerCurrentlyActive(
  b: EmergencyBanner,
  nowMs: number = Date.now(),
): boolean {
  return getBannerRuntimeStatus(b, nowMs) === 'active';
}

export interface PollVoterRecord {
  key: string;
  name: string;
  last4: string;
  group: string;
  prog: '' | 'tr' | 'en';
  optionIndex: number;
  votedAtMs: number;
  isGuest?: boolean;
}

export interface LivePoll {
  id: string;
  question: string;
  options: string[];
  counts: number[];
  targetProg: '' | 'tr' | 'en';
  active: boolean;
  loginOnly?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LessonOverride {
  id: string;
  date: string; // DD.MM.YYYY
  slotNo: number;
  targetProg: 'tr' | 'en';
  newDate: string; // Optional DD.MM.YYYY when moved to another day
  newTime: string;
  newLocation: string;
  newInstructor: string;
  note: string;
  startAtMs: number;
  endAtMs: number;
  updatedAtMs: number;
}

export function getOverrideRuntimeStatus(
  o: LessonOverride,
  nowMs: number = Date.now(),
): ScheduledRuntimeStatus {
  const start = Number(o.startAtMs) || 0;
  const end = Number(o.endAtMs) || 0;
  if (end > 0 && nowMs >= end) return 'expired';
  if (start > 0 && nowMs < start) return 'scheduled';
  return 'active';
}

export function isLessonOverrideCurrentlyActive(
  o: LessonOverride,
  nowMs: number = Date.now(),
): boolean {
  return getOverrideRuntimeStatus(o, nowMs) === 'active';
}

export interface ExtraLesson {
  id: string;
  date: string; // DD.MM.YYYY
  targetProg: 'tr' | 'en';
  title: string;
  time: string;
  location: string;
  instructor: string;
  note: string;
  updatedAtMs: number;
}

export interface QuickLink {
  id: string;
  title: string;
  url: string;
  category: string;
  targetProg: '' | 'tr' | 'en';
  order: number;
  updatedAtMs: number;
}

export interface StudentFeedback {
  id: string;
  category: string;
  message: string;
  status: 'pending' | 'resolved';
  adminNote: string;
  senderKey: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MaintenanceConfig {
  active: boolean;
  title: string;
  message: string;
  allowedHashes: string[];
  allowedLabels: string[];
  startAtMs: number;
  endAtMs: number;
  updatedAtMs: number;
}

export type MaintenanceRuntimeStatus = 'off' | 'scheduled' | 'active' | 'expired';

export function getMaintenanceStatus(m: MaintenanceConfig, nowMs: number = Date.now()): MaintenanceRuntimeStatus {
  if (!m.active) return 'off';
  const start = Number(m.startAtMs) || 0;
  const end = Number(m.endAtMs) || 0;
  if (end > 0 && nowMs >= end) return 'expired';
  if (start > 0 && nowMs < start) return 'scheduled';
  return 'active';
}

export function isMaintenanceCurrentlyActive(m: MaintenanceConfig, nowMs: number = Date.now()): boolean {
  return getMaintenanceStatus(m, nowMs) === 'active';
}

export interface ReadStatDoc {
  id: string;
  kind: 'announcement' | 'banner';
  count: number;
  revision: number;
  updatedAtMs: number;
}

export interface FoodRatingDoc {
  id: string; // YYYY-MM-DD
  ratingCount: number;
  ratingSum: number;
  tagCounts: number[]; // length 6
  updatedAtMs: number;
}

export const FOOD_RATING_TAGS: ReadonlyArray<{ tr: string; en: string }> = [
  { tr: 'Doyurucu', en: 'Filling' },
  { tr: 'Lezzetli', en: 'Tasty' },
  { tr: 'Sıcak', en: 'Warm' },
  { tr: 'Ortalama', en: 'Average' },
  { tr: 'Porsiyon Az', en: 'Small Portion' },
  { tr: 'Tuzlu / Yağlı', en: 'Salty / Oily' },
];

export interface TargetedAlert {
  id: string;
  title: string;
  message: string;
  tone: BannerTone;
  targetProg: '' | 'tr' | 'en';
  targetMbu: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  targetLab: LabGroupValue;
  targetStudentHash: string;
  targetStudentLabel: string;
  startAtMs: number;
  endAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
  createdBy: string;
}

export function getTargetedAlertRuntimeStatus(
  a: TargetedAlert,
  nowMs: number = Date.now(),
): ScheduledRuntimeStatus {
  const start = Number(a.startAtMs) || 0;
  const end = Number(a.endAtMs) || 0;
  if (end > 0 && nowMs >= end) return 'expired';
  if (start > 0 && nowMs < start) return 'scheduled';
  return 'active';
}

export function isTargetedAlertActiveForContext(
  a: TargetedAlert,
  ctx: { prog?: string; mbu?: string; lab?: string; studentHash?: string },
  nowMs: number = Date.now(),
): boolean {
  if (getTargetedAlertRuntimeStatus(a, nowMs) !== 'active') return false;
  if (a.targetStudentHash) {
    return Boolean(ctx.studentHash && ctx.studentHash.toLowerCase() === a.targetStudentHash.toLowerCase());
  }
  if (a.targetProg && String(ctx.prog || '').toLowerCase() !== a.targetProg) return false;
  if (a.targetMbu && String(ctx.mbu || '').toUpperCase() !== a.targetMbu) return false;
  if (a.targetLab && !doesLabTargetMatch(a.targetLab, ctx.lab)) return false;
  return true;
}

export interface AssistantPermissions {
  announcements: boolean;
  materials: boolean;
  cancellations: boolean;
  overrides: boolean;
  targetedAlerts: boolean;
}

export const DEFAULT_ASSISTANT_PERMISSIONS: AssistantPermissions = {
  announcements: true,
  materials: true,
  cancellations: false,
  overrides: false,
  targetedAlerts: false,
};

export interface StudentAdminMeta {
  role: 'student' | 'assistant';
  permissions: AssistantPermissions;
  restricted: boolean;
  restrictedReason: string;
  restrictedUntilMs: number;
  adminNote: string;
  lastSeenMs: number;
  lastDevice: string;
  updatedAtMs: number;
}

export const DEFAULT_STUDENT_META: StudentAdminMeta = {
  role: 'student',
  permissions: { ...DEFAULT_ASSISTANT_PERMISSIONS },
  restricted: false,
  restrictedReason: '',
  restrictedUntilMs: 0,
  adminNote: '',
  lastSeenMs: 0,
  lastDevice: '',
  updatedAtMs: 0,
};

export function isStudentCurrentlyRestricted(
  meta: StudentAdminMeta | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!meta || !meta.restricted) return false;
  if (meta.restrictedUntilMs > 0 && nowMs >= meta.restrictedUntilMs) return false;
  return true;
}

export interface ModuleToggles {
  studyRooms: boolean;
  foodRatings: boolean;
  polls: boolean;
  pdfArchive: boolean;
  feedback: boolean;
  cafeteria: boolean;
  scoreCalc: boolean;
}

export const DEFAULT_MODULE_TOGGLES: ModuleToggles = {
  studyRooms: true,
  foodRatings: true,
  polls: true,
  pdfArchive: true,
  feedback: true,
  cafeteria: true,
  scoreCalc: true,
};

export interface LoginOnlyConfig {
  polls: boolean;
  foodRatings: boolean;
  feedback: boolean;
  studyRooms: boolean;
  pdfArchive: boolean;
}

export const DEFAULT_LOGIN_ONLY_CONFIG: LoginOnlyConfig = {
  polls: false,
  foodRatings: false,
  feedback: false,
  studyRooms: false,
  pdfArchive: false,
};

export interface ScoreFormulaConfig {
  mbuWeight: number;
  araWeight: number;
  teorikWeight: number;
  teorikQuestions: number;
  pratikWeight: number;
  passThreshold: number;
  kurulRatio: number;
  finalRatio: number;
  finalMinPass: number;
  updatedAtMs: number;
}

export const DEFAULT_SCORE_FORMULA: ScoreFormulaConfig = {
  mbuWeight: 4,
  araWeight: 13.8,
  teorikWeight: 78.2,
  teorikQuestions: 109,
  pratikWeight: 4,
  passThreshold: 60,
  kurulRatio: 0.6,
  finalRatio: 0.4,
  finalMinPass: 50,
  updatedAtMs: 0,
};

export interface InstructorOverride {
  key: string;
  displayName: string;
  titleTr: string;
  titleEn: string;
  department: string;
  office: string;
  email: string;
  avesisUrl: string;
  note: string;
  updatedAtMs: number;
}

export function normalizeInstructorOverrideKey(name: string): string {
  return String(name || '')
    .trim()
    .replace(/^(prof\.?\s*dr\.?|do[çc]\.?\s*dr\.?|dr\.?\s*[öo][ğg]r\.?\s*[üu]yesi|ar[şs]\.?\s*g[öo]r\.?\s*dr\.?|[öo][ğg]r\.?\s*g[öo]r\.?\s*dr\.?|dr\.?)\s+/i, '')
    .toLocaleLowerCase('tr-TR')
    .replace(/[ıİ]/g, 'i')
    .replace(/[ğĞ]/g, 'g')
    .replace(/[üÜ]/g, 'u')
    .replace(/[şŞ]/g, 's')
    .replace(/[öÖ]/g, 'o')
    .replace(/[çÇ]/g, 'c')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface ProgramAdminEntry {
  authHash: string;
  name: string;
  maskedId: string;
  last4: string;
  addedAtMs: number;
}

export interface ProgramAdminPermissions {
  announcements: boolean;
  cancellations: boolean;
  materials: boolean;
  exams: boolean;
  overrides: boolean;
  extraLessons: boolean;
  polls: boolean;
  feedback: boolean;
}

export const DEFAULT_PROGRAM_ADMIN_PERMISSIONS: ProgramAdminPermissions = {
  announcements: true,
  cancellations: true,
  materials: true,
  exams: true,
  overrides: true,
  extraLessons: true,
  polls: false,
  feedback: false,
};

export interface ProgramAdminsConfig {
  trAdmins: ProgramAdminEntry[];
  enAdmins: ProgramAdminEntry[];
  trPermissions: ProgramAdminPermissions;
  enPermissions: ProgramAdminPermissions;
  trPasswordHash: string;
  enPasswordHash: string;
  trWrappedWriteSecret: string;
  enWrappedWriteSecret: string;
  updatedAtMs: number;
}

export const DEFAULT_PROGRAM_ADMINS_CONFIG: ProgramAdminsConfig = {
  trAdmins: [],
  enAdmins: [],
  trPermissions: { ...DEFAULT_PROGRAM_ADMIN_PERMISSIONS },
  enPermissions: { ...DEFAULT_PROGRAM_ADMIN_PERMISSIONS },
  trPasswordHash: '',
  enPasswordHash: '',
  trWrappedWriteSecret: '',
  enWrappedWriteSecret: '',
  updatedAtMs: 0,
};

export interface AuditLogEntry {
  id: string;
  ts: number;
  actorName: string;
  actorRole: 'admin' | 'assistant';
  actorProg?: '' | 'tr' | 'en' | 'tr_en';
  category: 'schedule' | 'notice' | 'student' | 'settings' | 'material';
  actionLabel: string;
  detail: string;
  undoType: string;
  undoData: Record<string, unknown> | null;
  undone?: boolean;
}

export interface BlockedDeviceFallback {
  deviceId: string;
  deviceLabel: string;
  lastStudentName: string;
  lastMaskedId: string;
  lastIp: string;
  reason: string;
  untilMs: number;
  blockedAtMs: number;
  blockedBy: string;
}

export interface LiveStoreSnapshot {
  banner: EmergencyBanner;
  maintenance: MaintenanceConfig;
  polls: LivePoll[];
  overrides: LessonOverride[];
  extraLessons: ExtraLesson[];
  quickLinks: QuickLink[];
  quickLinksFromCloud: boolean;
  feedbacks: StudentFeedback[];
  foodRatings: Record<string, FoodRatingDoc>;
  readStats: Record<string, ReadStatDoc>;
  targetedAlerts: TargetedAlert[];
  studentMeta: Record<string, StudentAdminMeta>;
  modules: ModuleToggles;
  loginOnly: LoginOnlyConfig;
  scoreFormula: ScoreFormulaConfig;
  instructorOverrides: Record<string, InstructorOverride>;
  programAdmins: ProgramAdminsConfig;
  auditLog: AuditLogEntry[];
  blockedDevicesFallback: Record<string, BlockedDeviceFallback>;
}

const LS_KEY = 'inonu_live_extras_v1';
const VOTES_LS_KEY = 'inonu_poll_votes_v1';
const POLL_VOTER_GUEST_KEY_LS = 'inonu_poll_voter_key_v1';
const POLL_VOTERS_SYNCED_LS = 'inonu_poll_voters_synced_v1';
const FOOD_VOTES_LS_KEY = 'inonu_food_ratings_v1';
const READ_TRACKED_LS_KEY = 'inonu_read_tracked_v1';
export const LAST_SYNC_LS_KEY = 'inonu_last_cloud_sync_ms_v1';

export const DEFAULT_QUICK_LINKS: QuickLink[] = [
  {
    id: 'default_obis',
    title: 'OBİS Öğrenci Bilgi',
    url: 'https://obis.inonu.edu.tr',
    category: 'Resmi',
    targetProg: '',
    order: 1,
    updatedAtMs: 0,
  },
  {
    id: 'default_tip',
    title: 'İnönü Tıp Fakültesi',
    url: 'https://www.inonu.edu.tr/tip',
    category: 'Fakülte',
    targetProg: '',
    order: 2,
    updatedAtMs: 0,
  },
  {
    id: 'default_uzem',
    title: 'İNÜZEM / LMS',
    url: 'https://lms.inonu.edu.tr',
    category: 'Ders',
    targetProg: '',
    order: 3,
    updatedAtMs: 0,
  },
  {
    id: 'default_kutuphane',
    title: 'Kütüphane & Veritabanı',
    url: 'https://www.inonu.edu.tr/kutuphane',
    category: 'Kaynak',
    targetProg: '',
    order: 4,
    updatedAtMs: 0,
  },
];

const DEFAULT_MAINTENANCE: MaintenanceConfig = {
  active: false,
  title: 'Sistem Bakımda',
  message: 'Kısa süreli bakım ve güncelleme çalışması yapılıyor. Lütfen daha sonra tekrar deneyin.',
  allowedHashes: [],
  allowedLabels: [],
  startAtMs: 0,
  endAtMs: 0,
  updatedAtMs: 0,
};

function createEmptyState(): LiveStoreSnapshot {
  return {
    banner: { active: false, text: '', tone: 'urgent', startAtMs: 0, endAtMs: 0, updatedAtMs: 0 },
    maintenance: { ...DEFAULT_MAINTENANCE, allowedHashes: [], allowedLabels: [] },
    polls: [],
    overrides: [],
    extraLessons: [],
    quickLinks: [],
    quickLinksFromCloud: false,
    feedbacks: [],
    foodRatings: {},
    readStats: {},
    targetedAlerts: [],
    studentMeta: {},
    modules: { ...DEFAULT_MODULE_TOGGLES },
    loginOnly: { ...DEFAULT_LOGIN_ONLY_CONFIG },
    scoreFormula: { ...DEFAULT_SCORE_FORMULA },
    instructorOverrides: {},
    programAdmins: {
      trAdmins: [],
      enAdmins: [],
      trPermissions: { ...DEFAULT_PROGRAM_ADMIN_PERMISSIONS },
      enPermissions: { ...DEFAULT_PROGRAM_ADMIN_PERMISSIONS },
      trPasswordHash: '',
      enPasswordHash: '',
      trWrappedWriteSecret: '',
      enWrappedWriteSecret: '',
      updatedAtMs: 0,
    },
    auditLog: [],
    blockedDevicesFallback: {},
  };
}

function normalizeProgramAdminPermissions(raw: unknown): ProgramAdminPermissions {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    announcements: typeof o.announcements === 'boolean' ? o.announcements : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.announcements,
    cancellations: typeof o.cancellations === 'boolean' ? o.cancellations : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.cancellations,
    materials: typeof o.materials === 'boolean' ? o.materials : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.materials,
    exams: typeof o.exams === 'boolean' ? o.exams : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.exams,
    overrides: typeof o.overrides === 'boolean' ? o.overrides : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.overrides,
    extraLessons: typeof o.extraLessons === 'boolean' ? o.extraLessons : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.extraLessons,
    polls: typeof o.polls === 'boolean' ? o.polls : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.polls,
    feedback: typeof o.feedback === 'boolean' ? o.feedback : DEFAULT_PROGRAM_ADMIN_PERMISSIONS.feedback,
  };
}

function normalizeProgramAdminEntries(raw: unknown): ProgramAdminEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ProgramAdminEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const authHash = String(d.authHash || '').trim().toLowerCase();
    if (!/^[a-f0-9]{16,64}$/.test(authHash) || seen.has(authHash)) continue;
    seen.add(authHash);
    const last4 = String(d.last4 || '').trim().slice(-4) || '••••';
    out.push({
      authHash,
      name: String(d.name || '').trim().toLocaleUpperCase('tr-TR').slice(0, 120),
      maskedId: String(d.maskedId || `•••••••${last4}`).trim().slice(0, 24),
      last4,
      addedAtMs: Math.max(0, Math.floor(Number(d.addedAtMs) || 0)),
    });
  }
  return out.slice(0, 40);
}

function normalizeProgramAdminsConfig(raw: unknown): ProgramAdminsConfig {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const cleanSha = (v: unknown) => {
    const s = String(v || '').trim().toLowerCase();
    return /^[a-f0-9]{64}$/.test(s) ? s : '';
  };
  const cleanWrap = (v: unknown) => {
    const s = String(v || '').trim().toLowerCase();
    return /^[a-f0-9]{24}:[a-f0-9]{64,512}$/.test(s) ? s : '';
  };
  return {
    trAdmins: normalizeProgramAdminEntries(o.trAdmins),
    enAdmins: normalizeProgramAdminEntries(o.enAdmins),
    trPermissions: normalizeProgramAdminPermissions(o.trPermissions),
    enPermissions: normalizeProgramAdminPermissions(o.enPermissions),
    trPasswordHash: cleanSha(o.trPasswordHash),
    enPasswordHash: cleanSha(o.enPasswordHash),
    trWrappedWriteSecret: cleanWrap(o.trWrappedWriteSecret),
    enWrappedWriteSecret: cleanWrap(o.enWrappedWriteSecret),
    updatedAtMs: Math.max(0, Math.floor(Number(o.updatedAtMs) || 0)),
  };
}

function normalizeMaintenance(raw: unknown): MaintenanceConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_MAINTENANCE, allowedHashes: [], allowedLabels: [] };
  }
  const d = raw as Record<string, unknown>;
  const rawHashes = Array.isArray(d.allowedHashes) ? d.allowedHashes : [];
  const rawLabels = Array.isArray(d.allowedLabels) ? d.allowedLabels : [];
  const allowedHashes: string[] = [];
  const allowedLabels: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawHashes.length && allowedHashes.length < 50; i += 1) {
    const h = String(rawHashes[i] || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(h) || seen.has(h)) continue;
    seen.add(h);
    allowedHashes.push(h);
    allowedLabels.push(String(rawLabels[i] || '••••').trim().slice(0, 80) || '••••');
  }
  const startAtMs = Math.max(0, Math.floor(Number(d.startAtMs) || 0));
  const endAtMs = Math.max(0, Math.floor(Number(d.endAtMs) || 0));
  return {
    active: Boolean(d.active),
    title: String(d.title || DEFAULT_MAINTENANCE.title).trim().slice(0, 120) || DEFAULT_MAINTENANCE.title,
    message: String(d.message || DEFAULT_MAINTENANCE.message).trim().slice(0, 400) || DEFAULT_MAINTENANCE.message,
    allowedHashes,
    allowedLabels,
    startAtMs,
    endAtMs,
    updatedAtMs: Number(d.updatedAtMs) || 0,
  };
}

function normalizeTargetedAlerts(raw: unknown): TargetedAlert[] {
  if (!Array.isArray(raw)) return [];
  const out: TargetedAlert[] = [];
  const validMbu = new Set(['I', 'II', 'III', 'IV', 'V']);
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const id = String(d.id || '').trim().slice(0, 120);
    const message = String(d.message || '').trim().slice(0, 400);
    if (!id || !message) continue;
    const mbuRaw = String(d.targetMbu || '').trim().toUpperCase();
    const labRaw = normalizeLabGroupValue(d.targetLab);
    const hashRaw = String(d.targetStudentHash || '').trim().toLowerCase();
    out.push({
      id,
      title: String(d.title || '').trim().slice(0, 120),
      message,
      tone: normalizeTone(d.tone),
      targetProg: normalizeProg(d.targetProg),
      targetMbu: validMbu.has(mbuRaw) ? (mbuRaw as TargetedAlert['targetMbu']) : '',
      targetLab: labRaw,
      targetStudentHash: /^[a-f0-9]{16,64}$/.test(hashRaw) ? hashRaw : '',
      targetStudentLabel: String(d.targetStudentLabel || '').trim().slice(0, 100),
      startAtMs: Math.max(0, Math.floor(Number(d.startAtMs) || 0)),
      endAtMs: Math.max(0, Math.floor(Number(d.endAtMs) || 0)),
      createdAtMs: Number(d.createdAtMs) || 0,
      updatedAtMs: Number(d.updatedAtMs) || 0,
      createdBy: String(d.createdBy || '').trim().slice(0, 80),
    });
    if (out.length >= 40) break;
  }
  out.sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));
  return out;
}

function normalizeStudentMetaMap(raw: unknown): Record<string, StudentAdminMeta> {
  const out: Record<string, StudentAdminMeta> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const hash = String(k || '').trim().toLowerCase();
    if (!/^[a-f0-9]{16,64}$/.test(hash) || !v || typeof v !== 'object') continue;
    const d = v as Record<string, unknown>;
    const p = (d.permissions && typeof d.permissions === 'object' ? d.permissions : {}) as Record<string, unknown>;
    out[hash] = {
      role: d.role === 'assistant' ? 'assistant' : 'student',
      permissions: {
        announcements: Boolean(p.announcements),
        materials: Boolean(p.materials),
        cancellations: Boolean(p.cancellations),
        overrides: Boolean(p.overrides),
        targetedAlerts: Boolean(p.targetedAlerts),
      },
      restricted: Boolean(d.restricted),
      restrictedReason: String(d.restrictedReason || '').trim().slice(0, 240),
      restrictedUntilMs: Math.max(0, Math.floor(Number(d.restrictedUntilMs) || 0)),
      adminNote: String(d.adminNote || '').trim().slice(0, 300),
      lastSeenMs: Math.max(0, Math.floor(Number(d.lastSeenMs) || 0)),
      lastDevice: String(d.lastDevice || '').trim().slice(0, 80),
      updatedAtMs: Math.max(0, Math.floor(Number(d.updatedAtMs) || 0)),
    };
  }
  return out;
}

function normalizeModuleToggles(raw: unknown): ModuleToggles {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MODULE_TOGGLES };
  const d = raw as Record<string, unknown>;
  const pick = (key: keyof ModuleToggles) => (typeof d[key] === 'boolean' ? Boolean(d[key]) : DEFAULT_MODULE_TOGGLES[key]);
  return {
    studyRooms: pick('studyRooms'),
    foodRatings: pick('foodRatings'),
    polls: pick('polls'),
    pdfArchive: pick('pdfArchive'),
    feedback: pick('feedback'),
    cafeteria: pick('cafeteria'),
    scoreCalc: pick('scoreCalc'),
  };
}

function normalizeLoginOnlyConfig(raw: unknown): LoginOnlyConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_LOGIN_ONLY_CONFIG };
  const d = raw as Record<string, unknown>;
  return {
    polls: Boolean(d.polls),
    foodRatings: Boolean(d.foodRatings),
    feedback: Boolean(d.feedback),
    studyRooms: Boolean(d.studyRooms),
    pdfArchive: Boolean(d.pdfArchive),
  };
}

function normalizeScoreFormula(raw: unknown): ScoreFormulaConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SCORE_FORMULA };
  const d = raw as Record<string, unknown>;
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  return {
    mbuWeight: num(d.mbuWeight, DEFAULT_SCORE_FORMULA.mbuWeight, 0, 100),
    araWeight: num(d.araWeight, DEFAULT_SCORE_FORMULA.araWeight, 0, 100),
    teorikWeight: num(d.teorikWeight, DEFAULT_SCORE_FORMULA.teorikWeight, 0, 100),
    teorikQuestions: Math.round(num(d.teorikQuestions, DEFAULT_SCORE_FORMULA.teorikQuestions, 1, 500)),
    pratikWeight: num(d.pratikWeight, DEFAULT_SCORE_FORMULA.pratikWeight, 0, 100),
    passThreshold: num(d.passThreshold, DEFAULT_SCORE_FORMULA.passThreshold, 1, 100),
    kurulRatio: num(d.kurulRatio, DEFAULT_SCORE_FORMULA.kurulRatio, 0.1, 0.9),
    finalRatio: num(d.finalRatio, DEFAULT_SCORE_FORMULA.finalRatio, 0.1, 0.9),
    finalMinPass: num(d.finalMinPass, DEFAULT_SCORE_FORMULA.finalMinPass, 1, 100),
    updatedAtMs: Math.max(0, Math.floor(Number(d.updatedAtMs) || 0)),
  };
}

function normalizeInstructorOverrides(raw: unknown): Record<string, InstructorOverride> {
  const out: Record<string, InstructorOverride> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const d = v as Record<string, unknown>;
    const key = normalizeInstructorOverrideKey(String(d.key || k || d.displayName || ''));
    if (!key) continue;
    const rawUrl = String(d.avesisUrl || '').trim().slice(0, 400);
    const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
    out[key] = {
      key,
      displayName: String(d.displayName || k).trim().slice(0, 140),
      titleTr: String(d.titleTr || '').trim().slice(0, 80),
      titleEn: String(d.titleEn || '').trim().slice(0, 80),
      department: String(d.department || '').trim().slice(0, 140),
      office: String(d.office || '').trim().slice(0, 120),
      email: String(d.email || '').trim().slice(0, 120),
      avesisUrl: safeUrl,
      note: String(d.note || '').trim().slice(0, 260),
      updatedAtMs: Math.max(0, Math.floor(Number(d.updatedAtMs) || 0)),
    };
  }
  return out;
}

function normalizeAuditLog(raw: unknown): AuditLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const validCat = new Set(['schedule', 'notice', 'student', 'settings', 'material']);
  const out: AuditLogEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const id = String(d.id || '').trim().slice(0, 100);
    const actionLabel = String(d.actionLabel || '').trim().slice(0, 120);
    if (!id || !actionLabel) continue;
    const cat = String(d.category || 'settings');
    const rawActorProg = String(d.actorProg || '').trim();
    const actorProg: AuditLogEntry['actorProg'] =
      rawActorProg === 'tr' || rawActorProg === 'en' || rawActorProg === 'tr_en' ? rawActorProg : '';
    out.push({
      id,
      ts: Math.max(0, Math.floor(Number(d.ts) || 0)),
      actorName: String(d.actorName || 'Yönetici').trim().slice(0, 80),
      actorRole: d.actorRole === 'assistant' ? 'assistant' : 'admin',
      actorProg,
      category: validCat.has(cat) ? (cat as AuditLogEntry['category']) : 'settings',
      actionLabel,
      detail: String(d.detail || '').trim().slice(0, 220),
      undoType: String(d.undoType || '').trim().slice(0, 60),
      undoData: d.undoData && typeof d.undoData === 'object' ? (d.undoData as Record<string, unknown>) : null,
      undone: Boolean(d.undone),
    });
    if (out.length >= 100) break;
  }
  out.sort((a, b) => b.ts - a.ts);
  return out;
}

function normalizeBlockedDevicesFallback(raw: unknown): Record<string, BlockedDeviceFallback> {
  const out: Record<string, BlockedDeviceFallback> = {};
  if (!raw || typeof raw !== 'object') return out;
  const now = Date.now();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const deviceId = String(k || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(deviceId) || !v || typeof v !== 'object') continue;
    const d = v as Record<string, unknown>;
    const untilMs = Math.max(0, Math.floor(Number(d.untilMs) || 0));
    if (untilMs > 0 && now >= untilMs) continue;
    out[deviceId] = {
      deviceId,
      deviceLabel: String(d.deviceLabel || '').trim().slice(0, 120),
      lastStudentName: String(d.lastStudentName || '').trim().slice(0, 100),
      lastMaskedId: String(d.lastMaskedId || '').trim().slice(0, 32),
      lastIp: String(d.lastIp || '').trim().slice(0, 64),
      reason: String(d.reason || '').trim().slice(0, 240),
      untilMs,
      blockedAtMs: Math.max(0, Math.floor(Number(d.blockedAtMs) || 0)),
      blockedBy: String(d.blockedBy || '').trim().slice(0, 80),
    };
  }
  return out;
}

function loadCachedState(): LiveStoreSnapshot {
  const base = createEmptyState();
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<LiveStoreSnapshot>;
    if (parsed.banner && typeof parsed.banner === 'object') {
      base.banner = {
        active: Boolean(parsed.banner.active),
        text: String(parsed.banner.text || ''),
        tone: normalizeTone(parsed.banner.tone),
        startAtMs: Math.max(0, Math.floor(Number(parsed.banner.startAtMs) || 0)),
        endAtMs: Math.max(0, Math.floor(Number(parsed.banner.endAtMs) || 0)),
        updatedAtMs: Number(parsed.banner.updatedAtMs) || 0,
      };
    }
    if (parsed.maintenance && typeof parsed.maintenance === 'object') {
      base.maintenance = normalizeMaintenance(parsed.maintenance);
    }
    if (Array.isArray(parsed.polls)) base.polls = parsed.polls;
    if (Array.isArray(parsed.overrides)) {
      base.overrides = parsed.overrides.map((o) => ({
        ...o,
        startAtMs: Math.max(0, Math.floor(Number((o as LessonOverride).startAtMs) || 0)),
        endAtMs: Math.max(0, Math.floor(Number((o as LessonOverride).endAtMs) || 0)),
      }));
    }
    if (Array.isArray(parsed.extraLessons)) base.extraLessons = parsed.extraLessons;
    if (Array.isArray(parsed.quickLinks)) base.quickLinks = parsed.quickLinks;
    base.quickLinksFromCloud = Boolean(parsed.quickLinksFromCloud);
    if (Array.isArray(parsed.feedbacks)) base.feedbacks = parsed.feedbacks;
    if (parsed.foodRatings && typeof parsed.foodRatings === 'object') {
      base.foodRatings = parsed.foodRatings;
    }
    if (parsed.readStats && typeof parsed.readStats === 'object') {
      base.readStats = parsed.readStats;
    }
    base.targetedAlerts = normalizeTargetedAlerts(parsed.targetedAlerts);
    base.studentMeta = normalizeStudentMetaMap(parsed.studentMeta);
    base.modules = normalizeModuleToggles(parsed.modules);
    base.loginOnly = normalizeLoginOnlyConfig(parsed.loginOnly);
    base.scoreFormula = normalizeScoreFormula(parsed.scoreFormula);
    base.instructorOverrides = normalizeInstructorOverrides(parsed.instructorOverrides);
    base.programAdmins = normalizeProgramAdminsConfig(parsed.programAdmins);
    base.auditLog = normalizeAuditLog(parsed.auditLog);
    base.blockedDevicesFallback = normalizeBlockedDevicesFallback(parsed.blockedDevicesFallback);
  } catch {
    // ignore storage errors
  }
  return base;
}

function saveCachedState(snap: LiveStoreSnapshot): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(snap));
  } catch {
    // ignore quota errors
  }
}

function normalizeTone(v: unknown): BannerTone {
  return v === 'info' ? 'info' : v === 'warn' ? 'warn' : 'urgent';
}

function normalizeProg(v: unknown): '' | 'tr' | 'en' {
  return v === 'tr' ? 'tr' : v === 'en' ? 'en' : '';
}

function normalizeStrictProg(v: unknown): 'tr' | 'en' {
  return v === 'en' ? 'en' : 'tr';
}

export function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function makeOverrideId(date: string, slotNo: number, prog: 'tr' | 'en'): string {
  const cleanDate = String(date || '').replace(/[^0-9]/g, '');
  return `ov_${prog}_${cleanDate}_${slotNo}`;
}

let state: LiveStoreSnapshot = loadCachedState();
let started = false;
const listeners = new Set<(snap: LiveStoreSnapshot) => void>();
const unsubs: Unsubscribe[] = [];

function notify(scheduleChanged = false): void {
  saveCachedState(state);
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {
      // isolate subscriber errors
    }
  });
  if (scheduleChanged && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-schedule-extras-changed'));
  }
}

export function getLiveStore(): LiveStoreSnapshot {
  return state;
}

export function subscribeLiveStore(cb: (snap: LiveStoreSnapshot) => void): () => void {
  listeners.add(cb);
  cb(state);
  return () => listeners.delete(cb);
}

export function getEffectiveQuickLinks(lang: 'tr' | 'en'): QuickLink[] {
  const source = state.quickLinks.length > 0 ? state.quickLinks : DEFAULT_QUICK_LINKS;
  return source
    .filter((l) => !l.targetProg || l.targetProg === lang)
    .slice()
    .sort((a, b) => (a.order - b.order) || (b.updatedAtMs - a.updatedAtMs));
}

export function getLessonOverrideForSlot(
  date: string,
  slotNo: number,
  prog: 'tr' | 'en',
  includeScheduled = false,
): LessonOverride | null {
  const cleanDate = String(date || '').trim();
  const sNo = Number(slotNo) || 0;
  const now = Date.now();
  return (
    state.overrides.find(
      (o) =>
        o.date === cleanDate &&
        o.slotNo === sNo &&
        o.targetProg === prog &&
        (includeScheduled || isLessonOverrideCurrentlyActive(o, now)),
    ) || null
  );
}

export function getMovedOverridesForTargetDate(
  targetDate: string,
  prog: 'tr' | 'en',
): LessonOverride[] {
  const cleanDate = String(targetDate || '').trim();
  if (!cleanDate) return [];
  const now = Date.now();
  return state.overrides.filter(
    (o) =>
      o.targetProg === prog &&
      o.newDate === cleanDate &&
      o.newDate !== o.date &&
      isLessonOverrideCurrentlyActive(o, now),
  );
}

export function getExtraLessonsForDate(date: string, prog: 'tr' | 'en'): ExtraLesson[] {
  const cleanDate = String(date || '').trim();
  return state.extraLessons
    .filter((e) => e.date === cleanDate && e.targetProg === prog)
    .slice()
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
}

export function getScheduleExtrasSignature(date: string, prog: 'tr' | 'en'): string {
  const now = Date.now();
  const ovs = state.overrides
    .filter((o) => (o.date === date || o.newDate === date) && o.targetProg === prog && isLessonOverrideCurrentlyActive(o, now))
    .map((o) => `${o.date}:${o.slotNo}:${o.newDate || ''}:${o.updatedAtMs}`)
    .join(',');
  const exs = state.extraLessons
    .filter((e) => e.date === date && e.targetProg === prog)
    .map((e) => `${e.id}:${e.updatedAtMs}`)
    .join(',');
  return `${ovs}|${exs}`;
}

export function getStudentAdminMeta(authHash: string): StudentAdminMeta {
  const h = String(authHash || '').trim().toLowerCase();
  const found = h ? state.studentMeta[h] : undefined;
  return found || { ...DEFAULT_STUDENT_META, permissions: { ...DEFAULT_ASSISTANT_PERMISSIONS } };
}

export function getModuleToggles(): ModuleToggles {
  return state.modules;
}

export function getLoginOnlyConfig(): LoginOnlyConfig {
  return state.loginOnly;
}

export function getScoreFormula(): ScoreFormulaConfig {
  return state.scoreFormula;
}

export function getInstructorOverride(name: string): InstructorOverride | null {
  const key = normalizeInstructorOverrideKey(name);
  if (!key) return null;
  return state.instructorOverrides[key] || null;
}

export function getLocalVotedPollIndex(pollId: string): number | null {
  try {
    const map = JSON.parse(localStorage.getItem(VOTES_LS_KEY) || '{}') as Record<string, number>;
    const v = map[pollId];
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

function setLocalVotedPollIndex(pollId: string, idx: number): void {
  try {
    const map = JSON.parse(localStorage.getItem(VOTES_LS_KEY) || '{}') as Record<string, number>;
    map[pollId] = idx;
    localStorage.setItem(VOTES_LS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function clearLocalVotedPollIndex(pollId: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(VOTES_LS_KEY) || '{}') as Record<string, number>;
    if (pollId in map) {
      delete map[pollId];
      localStorage.setItem(VOTES_LS_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

function getOrCreateGuestPollVoterKey(): string {
  try {
    const existing = String(localStorage.getItem(POLL_VOTER_GUEST_KEY_LS) || '').trim();
    if (/^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const created = `guest_${rand}`.slice(0, 40);
    localStorage.setItem(POLL_VOTER_GUEST_KEY_LS, created);
    return created;
  } catch {
    return `guest_${Date.now().toString(36)}`;
  }
}

function getCurrentPollVoterIdentity(): Omit<PollVoterRecord, 'optionIndex' | 'votedAtMs'> {
  const session = typeof window !== 'undefined' ? window.__INONU_BRIDGE__?.getSession?.() : null;
  if (session && session.hash) {
    return {
      key: String(session.hash).trim().toLowerCase().slice(0, 64),
      name: String(session.name || '').trim().slice(0, 120) || 'Öğrenci',
      last4: String(session.last4 || '').trim().slice(-4),
      group: String(session.group || '').trim().slice(0, 24),
      prog: session.prog === 'en' ? 'en' : session.prog === 'tr' ? 'tr' : '',
      isGuest: false,
    };
  }
  return {
    key: getOrCreateGuestPollVoterKey(),
    name: 'Misafir',
    last4: '',
    group: '',
    prog: '',
    isGuest: true,
  };
}

function isMainSuperAdmin(): boolean {
  return Boolean(typeof window !== 'undefined' && window.__INONU_BRIDGE__?.isAdmin?.());
}

function normalizePollVotersMap(raw: unknown): Record<string, PollVoterRecord> {
  const out: Record<string, PollVoterRecord> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const d = v as Record<string, unknown>;
    const key = String(d.key || k || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
    if (!key) continue;
    const optIdx = Number(d.optionIndex);
    if (!Number.isInteger(optIdx) || optIdx < 0 || optIdx > 20) continue;
    out[key] = {
      key,
      name: String(d.name || 'Misafir').trim().slice(0, 120) || 'Misafir',
      last4: String(d.last4 || '').trim().slice(-4),
      group: String(d.group || '').trim().slice(0, 24),
      prog: d.prog === 'en' ? 'en' : d.prog === 'tr' ? 'tr' : '',
      optionIndex: optIdx,
      votedAtMs: Math.max(0, Math.floor(Number(d.votedAtMs) || 0)),
      isGuest: Boolean(d.isGuest),
    };
  }
  return out;
}

function getExistingGuestPollVoterKey(): string {
  try {
    const existing = String(localStorage.getItem(POLL_VOTER_GUEST_KEY_LS) || '').trim();
    return /^[a-zA-Z0-9_-]{8,64}$/.test(existing) ? existing : '';
  } catch {
    return '';
  }
}

function getAllLocalPollVotes(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(VOTES_LS_KEY) || '{}') as Record<string, unknown>;
    const out: Record<string, number> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw)) {
      const n = Number(v);
      if (k && Number.isInteger(n) && n >= 0) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function loadSyncedPollVoterSigs(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(POLL_VOTERS_SYNCED_LS) || '{}') as Record<string, unknown>;
    const out: Record<string, string> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveSyncedPollVoterSig(pollId: string, sig: string | null): void {
  try {
    const map = loadSyncedPollVoterSigs();
    if (sig === null) {
      delete map[pollId];
    } else {
      map[pollId] = sig;
    }
    localStorage.setItem(POLL_VOTERS_SYNCED_LS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function buildPollVoterSig(voter: Omit<PollVoterRecord, 'optionIndex' | 'votedAtMs'>, optionIndex: number): string {
  return `${voter.key}|${optionIndex}|${voter.name}|${voter.isGuest ? 1 : 0}`;
}

// In-memory only (never persisted to localStorage) and strictly accessible to the main super admin.
let adminPollVotersByPoll: Record<string, Record<string, PollVoterRecord>> = {};
let adminPollVotersLoaded = false;
let adminPollVotersEndpointMissing = false;
let pollBackfillInFlight = false;

export function getAdminPollVoters(pollId: string): Record<string, PollVoterRecord> {
  if (!isMainSuperAdmin()) return {};
  return adminPollVotersByPoll[pollId] || {};
}

export function isAdminPollVotersLoaded(): boolean {
  return isMainSuperAdmin() && adminPollVotersLoaded;
}

export function isAdminPollVotersEndpointMissing(): boolean {
  return isMainSuperAdmin() && adminPollVotersEndpointMissing;
}

export function clearAdminPollVoters(): void {
  adminPollVotersByPoll = {};
  adminPollVotersLoaded = false;
  adminPollVotersEndpointMissing = false;
}

export async function fetchAdminPollVoters(): Promise<Record<string, Record<string, PollVoterRecord>>> {
  if (!isMainSuperAdmin() || !hasRealCloudWriteSecret()) {
    clearAdminPollVoters();
    return {};
  }
  const res = await cfStoreRequest<{
    ok?: boolean;
    votersByPoll?: Record<string, Record<string, unknown>>;
  }>('poll-voters', {
    method: 'GET',
    admin: true,
    silentNotFound: true,
  });
  if (res.status === 404) {
    adminPollVotersEndpointMissing = true;
    notify(false);
    return adminPollVotersByPoll;
  }
  if (res.ok && res.data?.votersByPoll && typeof res.data.votersByPoll === 'object') {
    adminPollVotersEndpointMissing = false;
    const next: Record<string, Record<string, PollVoterRecord>> = {};
    for (const [pollId, rawMap] of Object.entries(res.data.votersByPoll)) {
      next[pollId] = normalizePollVotersMap(rawMap);
    }
    adminPollVotersByPoll = next;
    adminPollVotersLoaded = true;
    notify(false);
  }
  return adminPollVotersByPoll;
}

export async function syncLocalPollVoterIdentities(): Promise<void> {
  if (pollBackfillInFlight || typeof window === 'undefined') return;
  const localVotes = getAllLocalPollVotes();
  const entries = Object.entries(localVotes);
  if (entries.length === 0 || state.polls.length === 0) return;

  const syncedSigs = loadSyncedPollVoterSigs();
  const voterIdentity = getCurrentPollVoterIdentity();
  const replaceGuestKey = voterIdentity.isGuest ? '' : getExistingGuestPollVoterKey();

  const pending: Array<{ pollId: string; optionIndex: number; sig: string }> = [];
  let localAdminUpdated = false;

  for (const [pollId, optionIndex] of entries) {
    const poll = state.polls.find((p) => p.id === pollId);
    if (!poll || optionIndex < 0 || optionIndex >= poll.options.length) continue;
    const sig = buildPollVoterSig(voterIdentity, optionIndex);
    if (isMainSuperAdmin()) {
      const existing = adminPollVotersByPoll[pollId]?.[voterIdentity.key];
      if (!existing || existing.optionIndex !== optionIndex || existing.name !== voterIdentity.name) {
        adminPollVotersByPoll[pollId] = {
          ...(adminPollVotersByPoll[pollId] || {}),
          [voterIdentity.key]: {
            ...voterIdentity,
            optionIndex,
            votedAtMs: existing?.votedAtMs || Date.now(),
          },
        };
        localAdminUpdated = true;
      }
    }
    if (syncedSigs[pollId] === sig) continue;
    pending.push({ pollId, optionIndex, sig });
  }

  if (localAdminUpdated) {
    notify(false);
  }
  if (pending.length === 0) return;

  pollBackfillInFlight = true;
  try {
    for (const item of pending) {
      const voterRecord: PollVoterRecord = {
        ...voterIdentity,
        optionIndex: item.optionIndex,
        votedAtMs: Date.now(),
      };
      const res = await cfStoreRequest<{ ok?: boolean; synced?: boolean }>(
        `poll-vote/${encodeURIComponent(item.pollId)}`,
        {
          method: 'POST',
          body: {
            action: 'sync-identity',
            optionIndex: item.optionIndex,
            voter: voterRecord,
            replaceGuestKey,
          },
          silentNotFound: true,
        },
      );
      if (res.ok && res.data?.synced) {
        saveSyncedPollVoterSig(item.pollId, item.sig);
      }
    }
  } finally {
    pollBackfillInFlight = false;
  }
}

function applyCloudSnapshotToLiveStore(snap: CloudStoreSnapshot): void {
  const b = snap.bundle;
  const prevOverridesSig = JSON.stringify(state.overrides);
  const prevExtraSig = JSON.stringify(state.extraLessons);
  const prevModulesSig = JSON.stringify(state.modules);
  const prevLoginOnlySig = JSON.stringify(state.loginOnly);
  const prevFormulaSig = JSON.stringify(state.scoreFormula);
  const prevInstrSig = JSON.stringify(state.instructorOverrides);
  const prevProgramAdminsSig = JSON.stringify(state.programAdmins);

  const rawBanner = b.config.emergencyBanner;
  const banner: EmergencyBanner = rawBanner
    ? {
        active: Boolean(rawBanner.active),
        text: String(rawBanner.text || '').slice(0, 280),
        tone: normalizeTone(rawBanner.tone),
        startAtMs: Math.max(0, Math.floor(Number(rawBanner.startAtMs) || 0)),
        endAtMs: Math.max(0, Math.floor(Number(rawBanner.endAtMs) || 0)),
        updatedAtMs: Number(rawBanner.updatedAtMs) || 0,
      }
    : { active: false, text: '', tone: 'urgent', startAtMs: 0, endAtMs: 0, updatedAtMs: 0 };

  const maintenance = b.config.maintenance
    ? normalizeMaintenance(b.config.maintenance)
    : { ...DEFAULT_MAINTENANCE, allowedHashes: [], allowedLabels: [] };

  const accessCfg = (b.config.access && typeof b.config.access === 'object' ? b.config.access : {}) as Record<string, unknown>;
  const targetedAlerts = normalizeTargetedAlerts(accessCfg.targetedAlerts);
  const studentMeta = normalizeStudentMetaMap(accessCfg.studentMeta);
  const modules = normalizeModuleToggles(accessCfg.modules);
  const loginOnly = normalizeLoginOnlyConfig(accessCfg.loginOnly);
  const scoreFormula = normalizeScoreFormula(accessCfg.scoreFormula);
  const instructorOverrides = normalizeInstructorOverrides(accessCfg.instructorOverrides);
  const programAdmins = normalizeProgramAdminsConfig(accessCfg.programAdmins);
  const auditLog = normalizeAuditLog(accessCfg.auditLog);
  const blockedDevicesFallback = normalizeBlockedDevicesFallback(accessCfg.blockedDevices);

  const polls: LivePoll[] = [];
  for (const [id, raw] of Object.entries(b.livePolls || {})) {
    if (!raw || typeof raw !== 'object') continue;
    const options = Array.isArray(raw.options)
      ? raw.options.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
      : [];
    if (options.length < 1) continue;
    const rawCounts = Array.isArray(raw.counts) ? raw.counts : [];
    const counts = options.map((_, i) => Math.max(0, Math.floor(Number(rawCounts[i]) || 0)));
    polls.push({
      id,
      question: String(raw.question || '').trim().slice(0, 200),
      options,
      counts,
      targetProg: normalizeProg(raw.targetProg),
      active: Boolean(raw.active),
      loginOnly: Boolean(raw.loginOnly),
      createdAtMs: Number(raw.createdAtMs) || 0,
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    });
  }
  polls.sort((a, bItem) => (bItem.createdAtMs || bItem.updatedAtMs) - (a.createdAtMs || a.updatedAtMs));

  const overrides: LessonOverride[] = [];
  for (const [id, raw] of Object.entries(b.lessonOverrides || {})) {
    if (!raw || typeof raw !== 'object') continue;
    const slotNo = Math.floor(Number(raw.slotNo) || 0);
    const date = String(raw.date || '').trim();
    if (!date || slotNo < 1 || slotNo > 20) continue;
    overrides.push({
      id,
      date,
      slotNo,
      targetProg: normalizeStrictProg(raw.targetProg),
      newDate: String(raw.newDate || '').trim().slice(0, 20),
      newTime: String(raw.newTime || '').trim().slice(0, 32),
      newLocation: String(raw.newLocation || '').trim().slice(0, 120),
      newInstructor: String(raw.newInstructor || '').trim().slice(0, 140),
      note: String(raw.note || '').trim().slice(0, 200),
      startAtMs: Math.max(0, Math.floor(Number(raw.startAtMs) || 0)),
      endAtMs: Math.max(0, Math.floor(Number(raw.endAtMs) || 0)),
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    });
  }
  overrides.sort((a, bItem) => bItem.updatedAtMs - a.updatedAtMs);

  const extraLessons: ExtraLesson[] = [];
  for (const [id, raw] of Object.entries(b.extraLessons || {})) {
    if (!raw || typeof raw !== 'object') continue;
    const date = String(raw.date || '').trim();
    const title = String(raw.title || '').trim();
    const time = String(raw.time || '').trim();
    if (!date || !title || !time) continue;
    extraLessons.push({
      id,
      date,
      targetProg: normalizeStrictProg(raw.targetProg),
      title: title.slice(0, 160),
      time: time.slice(0, 32),
      location: String(raw.location || '').trim().slice(0, 120),
      instructor: String(raw.instructor || '').trim().slice(0, 140),
      note: String(raw.note || '').trim().slice(0, 200),
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    });
  }
  extraLessons.sort((a, bItem) => bItem.updatedAtMs - a.updatedAtMs);

  const quickLinks: QuickLink[] = [];
  for (const [id, raw] of Object.entries(b.quickLinks || {})) {
    if (!raw || typeof raw !== 'object') continue;
    const title = String(raw.title || '').trim();
    const url = String(raw.url || '').trim();
    if (!title || !/^https?:\/\//i.test(url)) continue;
    quickLinks.push({
      id,
      title: title.slice(0, 80),
      url: url.slice(0, 500),
      category: String(raw.category || '').trim().slice(0, 32),
      targetProg: normalizeProg(raw.targetProg),
      order: Math.max(0, Math.min(9999, Math.floor(Number(raw.order) || 0))),
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    });
  }
  quickLinks.sort((a, bItem) => (a.order - bItem.order) || (bItem.updatedAtMs - a.updatedAtMs));

  const feedbacks: StudentFeedback[] = [];
  for (const [id, raw] of Object.entries(b.studentFeedback || {})) {
    if (!raw || typeof raw !== 'object') continue;
    const msg = String(raw.message || '').trim();
    if (!msg) continue;
    feedbacks.push({
      id,
      category: String(raw.category || 'Genel').trim().slice(0, 40),
      message: msg.slice(0, 600),
      status: raw.status === 'resolved' ? 'resolved' : 'pending',
      adminNote: String(raw.adminNote || '').trim().slice(0, 240),
      senderKey: String(raw.senderKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80),
      createdAtMs: Number(raw.createdAtMs) || 0,
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    });
  }
  feedbacks.sort((a, bItem) => (bItem.createdAtMs || bItem.updatedAtMs) - (a.createdAtMs || a.updatedAtMs));

  const foodRatings: Record<string, FoodRatingDoc> = {};
  for (const [id, raw] of Object.entries(b.foodRatings || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(id) || !raw || typeof raw !== 'object') continue;
    const rawTags = Array.isArray(raw.tagCounts) ? raw.tagCounts : [];
    const tagCounts = Array.from({ length: 6 }, (_, i) => Math.max(0, Math.floor(Number(rawTags[i]) || 0)));
    foodRatings[id] = {
      id,
      ratingCount: Math.max(0, Math.floor(Number(raw.ratingCount) || 0)),
      ratingSum: Math.max(0, Number(raw.ratingSum) || 0),
      tagCounts,
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    };
  }

  const readStats: Record<string, ReadStatDoc> = {};
  for (const [id, raw] of Object.entries(b.readStats || {})) {
    if (!raw || typeof raw !== 'object') continue;
    readStats[id] = {
      id,
      kind: raw.kind === 'banner' ? 'banner' : 'announcement',
      count: Math.max(0, Math.floor(Number(raw.count) || 0)),
      revision: Math.max(0, Math.floor(Number(raw.revision) || 0)),
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    };
  }

  const scheduleChanged =
    JSON.stringify(overrides) !== prevOverridesSig ||
    JSON.stringify(extraLessons) !== prevExtraSig;
  const modulesChanged = JSON.stringify(modules) !== prevModulesSig;
  const loginOnlyChanged = JSON.stringify(loginOnly) !== prevLoginOnlySig;
  const formulaChanged = JSON.stringify(scoreFormula) !== prevFormulaSig;
  const instrChanged = JSON.stringify(instructorOverrides) !== prevInstrSig;
  const programAdminsChanged = JSON.stringify(programAdmins) !== prevProgramAdminsSig;

  const prevBlockedSig = JSON.stringify(state.blockedDevicesFallback);
  state = {
    banner,
    maintenance,
    polls,
    overrides,
    extraLessons,
    quickLinks,
    quickLinksFromCloud: true,
    feedbacks,
    foodRatings,
    readStats,
    targetedAlerts,
    studentMeta,
    modules,
    loginOnly,
    scoreFormula,
    instructorOverrides,
    programAdmins,
    auditLog,
    blockedDevicesFallback,
  };

  try {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      localStorage.setItem(LAST_SYNC_LS_KEY, String(Date.now()));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('inonu-cloud-synced'));
      }
    }
  } catch {
    // ignore
  }

  notify(scheduleChanged);
  void syncLocalPollVoterIdentities();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-read-stats-changed'));
    if (modulesChanged) window.dispatchEvent(new CustomEvent('inonu-modules-changed'));
    if (loginOnlyChanged) window.dispatchEvent(new CustomEvent('inonu-login-only-changed'));
    if (formulaChanged) window.dispatchEvent(new CustomEvent('inonu-score-formula-changed'));
    if (instrChanged) window.dispatchEvent(new CustomEvent('inonu-instructor-overrides-changed'));
    if (programAdminsChanged) window.dispatchEvent(new CustomEvent('inonu-program-admins-changed'));
    if (JSON.stringify(blockedDevicesFallback) !== prevBlockedSig) {
      window.dispatchEvent(new CustomEvent('inonu-device-block-changed'));
    }
  }
}

export function getProgramAdminsConfig(): ProgramAdminsConfig {
  return state.programAdmins;
}

export function getProgramAdminRoleForHash(authHash: string): {
  isProgramAdmin: boolean;
  progs: ('tr' | 'en')[];
  lockedProg: '' | 'tr' | 'en';
  permissions: ProgramAdminPermissions;
} {
  const clean = String(authHash || '').trim().toLowerCase();
  const cfg = state.programAdmins;
  const isTr = Boolean(clean && cfg.trAdmins.some((a) => a.authHash === clean));
  const isEn = Boolean(clean && cfg.enAdmins.some((a) => a.authHash === clean));
  const progs: ('tr' | 'en')[] = [];
  if (isTr) progs.push('tr');
  if (isEn) progs.push('en');
  if (progs.length === 0) {
    return {
      isProgramAdmin: false,
      progs: [],
      lockedProg: '',
      permissions: {
        announcements: false,
        cancellations: false,
        materials: false,
        exams: false,
        overrides: false,
        extraLessons: false,
        polls: false,
        feedback: false,
      },
    };
  }
  const mergeBool = (k: keyof ProgramAdminPermissions) =>
    Boolean((isTr && cfg.trPermissions[k]) || (isEn && cfg.enPermissions[k]));
  return {
    isProgramAdmin: true,
    progs,
    lockedProg: progs.length === 1 ? progs[0] : '',
    permissions: {
      announcements: mergeBool('announcements'),
      cancellations: mergeBool('cancellations'),
      materials: mergeBool('materials'),
      exams: mergeBool('exams'),
      overrides: mergeBool('overrides'),
      extraLessons: mergeBool('extraLessons'),
      polls: mergeBool('polls'),
      feedback: mergeBool('feedback'),
    },
  };
}

export function initLiveStore(): void {
  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__INONU_LIVE_EXTRAS__ = {
      getLessonOverrideForSlot,
      getMovedOverridesForTargetDate,
      deleteLessonOverride,
      getExtraLessonsForDate,
      getScheduleExtrasSignature,
      getStudentAdminMeta,
      getModuleToggles,
      getScoreFormula,
      getInstructorOverride,
      getProgramAdminsConfig,
      getProgramAdminRoleForHash,
      getProgramAdminPasswordSigForHash,
      verifyProgramAdminPassword,
      hasProgramAdminPassword,
      hasProgramAdminWriteKey,
      isBannerCurrentlyActive,
      isLessonOverrideCurrentlyActive,
      recordAuditEntry,
      openOverrideEditor: (slot: { date: string; slotNo: number; time?: string; location?: string; instructor?: string; title?: string; _overrideOrigDate?: string; _overrideOrigSlotNo?: number }) => {
        window.dispatchEvent(new CustomEvent('inonu-open-override-editor', { detail: slot }));
      },
    };
    window.dispatchEvent(new CustomEvent('inonu-program-admins-changed'));
  }
  if (started) return;
  started = true;

  unsubs.push(subscribeCloudSnapshot(applyCloudSnapshotToLiveStore));
  if (typeof window !== 'undefined') {
    window.addEventListener('inonu-ui-sync', () => {
      void syncLocalPollVoterIdentities();
    });
    window.setTimeout(() => {
      void syncLocalPollVoterIdentities();
    }, 800);
  }
}

// ==================== MUTATIONS ====================

function throwCloudWriteFailure(status: number): never {
  throw new Error(status === 401 ? 'CLOUDFLARE_AUTH_FAILED' : 'CLOUD_SAVE_FAILED');
}

export async function saveEmergencyBanner(
  input: {
    active: boolean;
    text: string;
    tone: BannerTone;
    startAtMs?: number;
    endAtMs?: number;
  },
  opts?: { skipAudit?: boolean },
): Promise<EmergencyBanner> {
  const prevBanner = { ...state.banner };
  const payload: EmergencyBanner = {
    active: Boolean(input.active),
    text: String(input.text || '').trim().slice(0, 280),
    tone: normalizeTone(input.tone),
    startAtMs: Math.max(0, Math.floor(Number(input.startAtMs ?? 0) || 0)),
    endAtMs: Math.max(0, Math.floor(Number(input.endAtMs ?? 0) || 0)),
    updatedAtMs: Date.now(),
  };
  state = { ...state, banner: payload };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.config.emergencyBanner = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest('config/emergencyBanner', {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, banner: prevBanner };
    notify(false);
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.config.emergencyBanner = prevBanner as unknown as Record<string, unknown>;
    });
    throwCloudWriteFailure(res.status);
  }
  if (!opts?.skipAudit) {
    void recordAuditEntry({
      category: 'notice',
      actionLabel: payload.active ? 'Üst Uyarı Şeridi Güncellendi' : 'Üst Uyarı Şeridi Kapatıldı',
      detail: payload.text || 'Şerit kapatıldı',
      undoType: 'restore_banner',
      undoData: prevBanner as unknown as Record<string, unknown>,
    });
  }
  return payload;
}

export async function saveMaintenanceConfig(input: {
  active: boolean;
  title: string;
  message: string;
  allowedHashes: string[];
  allowedLabels: string[];
  startAtMs?: number;
  endAtMs?: number;
}): Promise<MaintenanceConfig> {
  const prevMaint = {
    ...state.maintenance,
    allowedHashes: [...state.maintenance.allowedHashes],
    allowedLabels: [...state.maintenance.allowedLabels],
  };
  const payload = normalizeMaintenance({
    ...input,
    startAtMs: input.startAtMs !== undefined ? input.startAtMs : state.maintenance.startAtMs,
    endAtMs: input.endAtMs !== undefined ? input.endAtMs : state.maintenance.endAtMs,
    updatedAtMs: Date.now(),
  });
  state = { ...state, maintenance: payload };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.config.maintenance = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest('config/maintenance', {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, maintenance: prevMaint };
    notify(false);
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.config.maintenance = prevMaint as unknown as Record<string, unknown>;
    });
    throwCloudWriteFailure(res.status);
  }
  void recordAuditEntry({
    category: 'settings',
    actionLabel: payload.active ? 'Bakım Modu Açıldı / Güncellendi' : 'Bakım Modu Kapatıldı',
    detail: `${payload.title}${payload.allowedHashes.length ? ` · ${payload.allowedHashes.length} izinli öğrenci` : ''}`,
  });
  return payload;
}

export async function saveLivePoll(input: {
  id?: string;
  question: string;
  options: string[];
  counts?: number[];
  targetProg: '' | 'tr' | 'en';
  active: boolean;
  loginOnly?: boolean;
  createdAtMs?: number;
}): Promise<LivePoll> {
  const cleanOptions = input.options
    .map((o) => String(o || '').trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 6);
  if (cleanOptions.length < 1) throw new Error('At least 1 option required');
  const id = input.id && /^[a-zA-Z0-9_-]{1,128}$/.test(input.id) ? input.id : makeSafeId('poll');
  const prevPolls = state.polls;
  const prevPoll = prevPolls.find((p) => p.id === id) || null;
  const now = Date.now();
  const counts = cleanOptions.map((_, i) =>
    Math.max(0, Math.floor(Number(input.counts?.[i]) || 0))
  );
  const payload: LivePoll = {
    id,
    question: String(input.question || '').trim().slice(0, 200),
    options: cleanOptions,
    counts,
    targetProg: normalizeProg(input.targetProg),
    active: Boolean(input.active),
    loginOnly: Boolean(input.loginOnly),
    createdAtMs: Number(input.createdAtMs) || now,
    updatedAtMs: now,
  };
  const next = state.polls.filter((p) => p.id !== id);
  next.unshift(payload);
  state = { ...state, polls: next };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.livePolls[id] = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/livePolls/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, polls: prevPolls };
    notify(false);
    mutateCachedCloudSnapshot((draft) => {
      if (prevPoll) draft.bundle.livePolls[id] = prevPoll as unknown as Record<string, unknown>;
      else delete draft.bundle.livePolls[id];
    });
    throwCloudWriteFailure(res.status);
  }
  void recordAuditEntry({
    category: 'notice',
    actionLabel: prevPoll
      ? payload.active
        ? 'Canlı Anket Açıldı / Güncellendi'
        : 'Canlı Anket Kapatıldı'
      : 'Canlı Anket Oluşturuldu',
    detail: `${payload.targetProg ? payload.targetProg.toUpperCase() : 'TR+EN'} · ${payload.question}`,
  });
  return payload;
}

export async function deleteLivePoll(id: string): Promise<void> {
  const prevPolls = state.polls;
  const prevPoll = prevPolls.find((p) => p.id === id) || null;
  state = { ...state, polls: state.polls.filter((p) => p.id !== id) };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.livePolls[id];
  });
  const res = await cfStoreRequest(`collection/livePolls/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, polls: prevPolls };
    notify(false);
    if (prevPoll) {
      mutateCachedCloudSnapshot((draft) => {
        draft.bundle.livePolls[id] = prevPoll as unknown as Record<string, unknown>;
      });
    }
    throwCloudWriteFailure(res.status);
  }
  if (prevPoll) {
    void recordAuditEntry({
      category: 'notice',
      actionLabel: 'Canlı Anket Silindi',
      detail: `${prevPoll.targetProg ? prevPoll.targetProg.toUpperCase() : 'TR+EN'} · ${prevPoll.question}`,
    });
  }
}

export async function voteLivePoll(pollId: string, optionIndex: number): Promise<boolean> {
  const poll = state.polls.find((p) => p.id === pollId);
  if (!poll || !poll.active) return false;
  if (optionIndex < 0 || optionIndex >= poll.options.length) return false;

  const prevChoice = getLocalVotedPollIndex(pollId);
  if (prevChoice === optionIndex) return true;

  setLocalVotedPollIndex(pollId, optionIndex);

  const voterIdentity = getCurrentPollVoterIdentity();
  const replaceGuestKey = voterIdentity.isGuest ? '' : getExistingGuestPollVoterKey();
  const voterRecord: PollVoterRecord = {
    ...voterIdentity,
    optionIndex,
    votedAtMs: Date.now(),
  };

  const updatedCounts = poll.counts.slice();
  if (prevChoice !== null && prevChoice >= 0 && prevChoice < updatedCounts.length) {
    updatedCounts[prevChoice] = Math.max(0, (updatedCounts[prevChoice] || 0) - 1);
  }
  updatedCounts[optionIndex] = (updatedCounts[optionIndex] || 0) + 1;
  const optimisticPoll: LivePoll = { ...poll, counts: updatedCounts, updatedAtMs: Date.now() };
  if (isMainSuperAdmin()) {
    adminPollVotersByPoll[pollId] = {
      ...(adminPollVotersByPoll[pollId] || {}),
      [voterRecord.key]: voterRecord,
    };
  }
  state = {
    ...state,
    polls: state.polls.map((p) => (p.id === pollId ? optimisticPoll : p)),
  };
  notify(false);

  const res = await cfStoreRequest<{ ok?: boolean; data?: LivePoll }>(
    `poll-vote/${encodeURIComponent(pollId)}`,
    {
      method: 'POST',
      body: { optionIndex, prevChoice, voter: voterRecord, replaceGuestKey },
    },
  );
  if (res.ok && res.data?.data) {
    saveSyncedPollVoterSig(pollId, buildPollVoterSig(voterIdentity, optionIndex));
    const serverPoll = res.data.data;
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.livePolls[pollId] = serverPoll as unknown as Record<string, unknown>;
    });
  }
  return true;
}

export async function retractLivePollVote(pollId: string): Promise<boolean> {
  const poll = state.polls.find((p) => p.id === pollId);
  if (!poll || !poll.active) return false;

  const prevChoice = getLocalVotedPollIndex(pollId);
  if (prevChoice === null) return false;

  clearLocalVotedPollIndex(pollId);
  saveSyncedPollVoterSig(pollId, null);

  const voterIdentity = getCurrentPollVoterIdentity();
  const replaceGuestKey = voterIdentity.isGuest ? '' : getExistingGuestPollVoterKey();

  const updatedCounts = poll.counts.slice();
  if (prevChoice >= 0 && prevChoice < updatedCounts.length) {
    updatedCounts[prevChoice] = Math.max(0, (updatedCounts[prevChoice] || 0) - 1);
  }
  const optimisticPoll: LivePoll = { ...poll, counts: updatedCounts, updatedAtMs: Date.now() };
  if (isMainSuperAdmin() && adminPollVotersByPoll[pollId]) {
    const nextMap = { ...adminPollVotersByPoll[pollId] };
    delete nextMap[voterIdentity.key];
    if (replaceGuestKey) delete nextMap[replaceGuestKey];
    adminPollVotersByPoll[pollId] = nextMap;
  }
  state = {
    ...state,
    polls: state.polls.map((p) => (p.id === pollId ? optimisticPoll : p)),
  };
  notify(false);

  const res = await cfStoreRequest<{ ok?: boolean; data?: LivePoll }>(
    `poll-vote/${encodeURIComponent(pollId)}`,
    {
      method: 'POST',
      body: { action: 'retract', optionIndex: -1, prevChoice, voterKey: voterIdentity.key, replaceGuestKey },
    },
  );
  if (res.ok && res.data?.data) {
    const serverPoll = res.data.data;
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.livePolls[pollId] = serverPoll as unknown as Record<string, unknown>;
    });
  }
  return true;
}

export async function saveLessonOverride(
  input: {
    date: string;
    slotNo: number;
    targetProg: 'tr' | 'en';
    newDate?: string;
    newTime: string;
    newLocation: string;
    newInstructor: string;
    note: string;
    startAtMs?: number;
    endAtMs?: number;
  },
  opts?: { skipAudit?: boolean },
): Promise<LessonOverride> {
  const prog = normalizeStrictProg(input.targetProg);
  const slotNo = Math.max(1, Math.min(20, Math.floor(Number(input.slotNo) || 1)));
  const date = String(input.date || '').trim().slice(0, 20);
  const rawNewDate = String(input.newDate || '').trim().slice(0, 20);
  const newDate = rawNewDate && rawNewDate !== date ? rawNewDate : '';
  const id = makeOverrideId(date, slotNo, prog);
  const prevOverrides = state.overrides;
  const prevOv = prevOverrides.find((o) => o.id === id) || null;
  const payload: LessonOverride = {
    id,
    date,
    slotNo,
    targetProg: prog,
    newDate,
    newTime: String(input.newTime || '').trim().slice(0, 32),
    newLocation: String(input.newLocation || '').trim().slice(0, 120),
    newInstructor: String(input.newInstructor || '').trim().slice(0, 140),
    note: String(input.note || '').trim().slice(0, 200),
    startAtMs: Math.max(0, Math.floor(Number(input.startAtMs ?? 0) || 0)),
    endAtMs: Math.max(0, Math.floor(Number(input.endAtMs ?? 0) || 0)),
    updatedAtMs: Date.now(),
  };
  const next = state.overrides.filter((o) => o.id !== id);
  next.unshift(payload);
  state = { ...state, overrides: next };
  notify(true);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.lessonOverrides[id] = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/lessonOverrides/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, overrides: prevOverrides };
    notify(true);
    mutateCachedCloudSnapshot((draft) => {
      if (prevOv) draft.bundle.lessonOverrides[id] = prevOv as unknown as Record<string, unknown>;
      else delete draft.bundle.lessonOverrides[id];
    });
    throwCloudWriteFailure(res.status);
  }
  if (!opts?.skipAudit) {
    void recordAuditEntry({
      category: 'schedule',
      actionLabel: 'Ders Saat/Amfi Değişikliği',
      detail: `${date} · Ders #${slotNo} (${prog.toUpperCase()}) ${[payload.newDate ? `→ ${payload.newDate}` : '', payload.newTime, payload.newLocation].filter(Boolean).join(' · ')}`,
      undoType: prevOv ? 'restore_override' : 'delete_override',
      undoData: prevOv ? (prevOv as unknown as Record<string, unknown>) : { id },
    });
  }
  return payload;
}

export async function deleteLessonOverride(id: string, opts?: { skipAudit?: boolean }): Promise<void> {
  const prevOverrides = state.overrides;
  const prevOv = prevOverrides.find((o) => o.id === id) || null;
  state = { ...state, overrides: state.overrides.filter((o) => o.id !== id) };
  notify(true);
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.lessonOverrides[id];
  });
  const res = await cfStoreRequest(`collection/lessonOverrides/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, overrides: prevOverrides };
    notify(true);
    if (prevOv) {
      mutateCachedCloudSnapshot((draft) => {
        draft.bundle.lessonOverrides[id] = prevOv as unknown as Record<string, unknown>;
      });
    }
    throwCloudWriteFailure(res.status);
  }
  if (!opts?.skipAudit && prevOv) {
    void recordAuditEntry({
      category: 'schedule',
      actionLabel: 'Ders Değişikliği Kaldırıldı',
      detail: `${prevOv.date} · Ders #${prevOv.slotNo} (${prevOv.targetProg.toUpperCase()})`,
      undoType: 'restore_override',
      undoData: prevOv as unknown as Record<string, unknown>,
    });
  }
}

export async function saveExtraLesson(
  input: {
    id?: string;
    date: string;
    targetProg: 'tr' | 'en';
    title: string;
    time: string;
    location: string;
    instructor: string;
    note: string;
  },
  opts?: { skipAudit?: boolean },
): Promise<ExtraLesson> {
  const id = input.id && /^[a-zA-Z0-9_-]{1,128}$/.test(input.id) ? input.id : makeSafeId('extra');
  const prevExtras = state.extraLessons;
  const prevEx = prevExtras.find((e) => e.id === id) || null;
  const payload: ExtraLesson = {
    id,
    date: String(input.date || '').trim().slice(0, 20),
    targetProg: normalizeStrictProg(input.targetProg),
    title: String(input.title || '').trim().slice(0, 160),
    time: String(input.time || '').trim().slice(0, 32),
    location: String(input.location || '').trim().slice(0, 120),
    instructor: String(input.instructor || '').trim().slice(0, 140),
    note: String(input.note || '').trim().slice(0, 200),
    updatedAtMs: Date.now(),
  };
  const next = state.extraLessons.filter((e) => e.id !== id);
  next.unshift(payload);
  state = { ...state, extraLessons: next };
  notify(true);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.extraLessons[id] = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/extraLessons/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, extraLessons: prevExtras };
    notify(true);
    mutateCachedCloudSnapshot((draft) => {
      if (prevEx) draft.bundle.extraLessons[id] = prevEx as unknown as Record<string, unknown>;
      else delete draft.bundle.extraLessons[id];
    });
    throwCloudWriteFailure(res.status);
  }
  if (!opts?.skipAudit) {
    void recordAuditEntry({
      category: 'schedule',
      actionLabel: prevEx ? 'Ek Ders Güncellendi' : 'Ek / Telafi Ders Eklendi',
      detail: `${payload.date} · ${payload.time} (${payload.targetProg.toUpperCase()}) — ${payload.title}`,
      undoType: prevEx ? 'restore_extra_lesson' : 'delete_extra_lesson',
      undoData: prevEx ? (prevEx as unknown as Record<string, unknown>) : { id },
    });
  }
  return payload;
}

export async function deleteExtraLesson(id: string, opts?: { skipAudit?: boolean }): Promise<void> {
  const prevExtras = state.extraLessons;
  const prevEx = prevExtras.find((e) => e.id === id) || null;
  state = { ...state, extraLessons: state.extraLessons.filter((e) => e.id !== id) };
  notify(true);
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.extraLessons[id];
  });
  const res = await cfStoreRequest(`collection/extraLessons/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, extraLessons: prevExtras };
    notify(true);
    if (prevEx) {
      mutateCachedCloudSnapshot((draft) => {
        draft.bundle.extraLessons[id] = prevEx as unknown as Record<string, unknown>;
      });
    }
    throwCloudWriteFailure(res.status);
  }
  if (!opts?.skipAudit && prevEx) {
    void recordAuditEntry({
      category: 'schedule',
      actionLabel: 'Ek / Telafi Ders Silindi',
      detail: `${prevEx.date} · ${prevEx.time} (${prevEx.targetProg.toUpperCase()}) — ${prevEx.title}`,
      undoType: 'restore_extra_lesson',
      undoData: prevEx as unknown as Record<string, unknown>,
    });
  }
}

export async function saveQuickLink(input: {
  id?: string;
  title: string;
  url: string;
  category: string;
  targetProg: '' | 'tr' | 'en';
  order?: number;
}): Promise<QuickLink> {
  let cleanUrl = String(input.url || '').trim().slice(0, 500);
  if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
    cleanUrl = `https://${cleanUrl}`;
  }
  const id = input.id && /^[a-zA-Z0-9_-]{1,128}$/.test(input.id) ? input.id : makeSafeId('link');
  const prevLinks = state.quickLinks;
  const prevLink = prevLinks.find((l) => l.id === id) || null;
  const payload: QuickLink = {
    id,
    title: String(input.title || '').trim().slice(0, 80),
    url: cleanUrl,
    category: String(input.category || 'Genel').trim().slice(0, 32),
    targetProg: normalizeProg(input.targetProg),
    order: Math.max(0, Math.min(9999, Math.floor(Number(input.order) || state.quickLinks.length + 1))),
    updatedAtMs: Date.now(),
  };
  const next = state.quickLinks.filter((l) => l.id !== id);
  next.push(payload);
  next.sort((a, b) => (a.order - b.order) || (b.updatedAtMs - a.updatedAtMs));
  state = { ...state, quickLinks: next, quickLinksFromCloud: true };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.quickLinks[id] = payload as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/quickLinks/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, quickLinks: prevLinks };
    notify(false);
    mutateCachedCloudSnapshot((draft) => {
      if (prevLink) draft.bundle.quickLinks[id] = prevLink as unknown as Record<string, unknown>;
      else delete draft.bundle.quickLinks[id];
    });
    throwCloudWriteFailure(res.status);
  }
  void recordAuditEntry({
    category: 'settings',
    actionLabel: prevLink ? 'Hızlı Bağlantı Güncellendi' : 'Hızlı Bağlantı Eklendi',
    detail: `${payload.targetProg ? payload.targetProg.toUpperCase() : 'TR+EN'} · ${payload.title}`,
  });
  return payload;
}

export async function deleteQuickLink(id: string): Promise<void> {
  const prevLinks = state.quickLinks;
  const prevLink = prevLinks.find((l) => l.id === id) || null;
  state = { ...state, quickLinks: state.quickLinks.filter((l) => l.id !== id) };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.quickLinks[id];
  });
  const res = await cfStoreRequest(`collection/quickLinks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, quickLinks: prevLinks };
    notify(false);
    if (prevLink) {
      mutateCachedCloudSnapshot((draft) => {
        draft.bundle.quickLinks[id] = prevLink as unknown as Record<string, unknown>;
      });
    }
    throwCloudWriteFailure(res.status);
  }
  if (prevLink) {
    void recordAuditEntry({
      category: 'settings',
      actionLabel: 'Hızlı Bağlantı Silindi',
      detail: `${prevLink.targetProg ? prevLink.targetProg.toUpperCase() : 'TR+EN'} · ${prevLink.title}`,
    });
  }
}

// ==================== ANONYMOUS STUDENT FEEDBACK (#1) ====================

export async function submitStudentFeedback(input: {
  category: string;
  message: string;
  senderKey?: string;
}): Promise<StudentFeedback> {
  const id = makeSafeId('fb');
  const now = Date.now();
  const cleanKey = String(input.senderKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const payload: StudentFeedback = {
    id,
    category: String(input.category || 'Genel').trim().slice(0, 40) || 'Genel',
    message: String(input.message || '').trim().slice(0, 600),
    status: 'pending',
    adminNote: '',
    senderKey: cleanKey,
    createdAtMs: now,
    updatedAtMs: now,
  };
  if (!payload.message) throw new Error('Message required');
  state = { ...state, feedbacks: [payload, ...state.feedbacks] };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.studentFeedback[id] = payload as unknown as Record<string, unknown>;
  });
  await cfStoreRequest('studentFeedback', {
    method: 'POST',
    body: payload,
  });
  return payload;
}

export async function updateStudentFeedback(
  id: string,
  patch: { status?: 'pending' | 'resolved'; adminNote?: string }
): Promise<void> {
  const prevFeedbacks = state.feedbacks;
  const existing = prevFeedbacks.find((f) => f.id === id);
  if (!existing) return;
  const updated: StudentFeedback = {
    ...existing,
    status: patch.status === 'resolved' ? 'resolved' : patch.status === 'pending' ? 'pending' : existing.status,
    adminNote: typeof patch.adminNote === 'string' ? patch.adminNote.trim().slice(0, 240) : existing.adminNote,
    updatedAtMs: Date.now(),
  };
  state = {
    ...state,
    feedbacks: state.feedbacks.map((f) => (f.id === id ? updated : f)),
  };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    draft.bundle.studentFeedback[id] = updated as unknown as Record<string, unknown>;
  });
  const res = await cfStoreRequest(`collection/studentFeedback/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: updated,
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, feedbacks: prevFeedbacks };
    notify(false);
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.studentFeedback[id] = existing as unknown as Record<string, unknown>;
    });
    throwCloudWriteFailure(res.status);
  }
  const actionLabel =
    patch.status && patch.status !== existing.status
      ? updated.status === 'resolved'
        ? 'Öğrenci Talebi Çözüldü İşaretlendi'
        : 'Öğrenci Talebi Beklemeye Alındı'
      : 'Öğrenci Talebine Not Kaydedildi';
  void recordAuditEntry({
    category: 'notice',
    actionLabel,
    detail: `[${existing.category}] ${existing.message.slice(0, 90)}${updated.adminNote ? ` · Yanıt: ${updated.adminNote.slice(0, 75)}` : ''}`,
  });
}

export async function deleteStudentFeedback(id: string): Promise<void> {
  const prevFeedbacks = state.feedbacks;
  const existing = prevFeedbacks.find((f) => f.id === id) || null;
  state = { ...state, feedbacks: state.feedbacks.filter((f) => f.id !== id) };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.studentFeedback[id];
  });
  const res = await cfStoreRequest(`collection/studentFeedback/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    admin: true,
  });
  if (!res.ok) {
    state = { ...state, feedbacks: prevFeedbacks };
    notify(false);
    if (existing) {
      mutateCachedCloudSnapshot((draft) => {
        draft.bundle.studentFeedback[id] = existing as unknown as Record<string, unknown>;
      });
    }
    throwCloudWriteFailure(res.status);
  }
  if (existing) {
    void recordAuditEntry({
      category: 'notice',
      actionLabel: 'Öğrenci Talebi Silindi',
      detail: `[${existing.category}] ${existing.message.slice(0, 110)}`,
    });
  }
}

// ==================== CAFETERIA LIVE RATING (#3) ====================

export interface LocalFoodVote {
  stars: number;
  tags: number[];
}

export function getLocalFoodVote(dateIso: string): LocalFoodVote | null {
  try {
    const map = JSON.parse(localStorage.getItem(FOOD_VOTES_LS_KEY) || '{}') as Record<string, LocalFoodVote>;
    const v = map[dateIso];
    if (!v || typeof v.stars !== 'number' || v.stars < 1 || v.stars > 5) return null;
    return {
      stars: Math.round(v.stars),
      tags: Array.isArray(v.tags) ? v.tags.filter((t) => Number.isInteger(t) && t >= 0 && t < 6) : [],
    };
  } catch {
    return null;
  }
}

function saveLocalFoodVote(dateIso: string, vote: LocalFoodVote): void {
  try {
    const map = JSON.parse(localStorage.getItem(FOOD_VOTES_LS_KEY) || '{}') as Record<string, LocalFoodVote>;
    map[dateIso] = vote;
    localStorage.setItem(FOOD_VOTES_LS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function clearLocalFoodVote(dateIso: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(FOOD_VOTES_LS_KEY) || '{}') as Record<string, LocalFoodVote>;
    if (dateIso in map) {
      delete map[dateIso];
      localStorage.setItem(FOOD_VOTES_LS_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

export function getFoodRatingForDate(dateIso: string): FoodRatingDoc {
  return (
    state.foodRatings[dateIso] || {
      id: dateIso,
      ratingCount: 0,
      ratingSum: 0,
      tagCounts: [0, 0, 0, 0, 0, 0],
      updatedAtMs: 0,
    }
  );
}

export async function submitFoodRating(
  dateIso: string,
  stars: number,
  tags: number[]
): Promise<boolean> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false;
  const cleanStars = Math.max(1, Math.min(5, Math.round(stars)));
  const cleanTags = Array.from(new Set(tags.filter((t) => Number.isInteger(t) && t >= 0 && t < 6)));
  const prev = getLocalFoodVote(dateIso);

  saveLocalFoodVote(dateIso, { stars: cleanStars, tags: cleanTags });

  const applyDelta = (cur: FoodRatingDoc): FoodRatingDoc => {
    const tagCounts = Array.from({ length: 6 }, (_, i) => Math.max(0, Math.floor(Number(cur.tagCounts?.[i]) || 0)));
    let ratingCount = Math.max(0, Math.floor(Number(cur.ratingCount) || 0));
    let ratingSum = Math.max(0, Number(cur.ratingSum) || 0);
    if (prev) {
      ratingSum = Math.max(0, ratingSum - prev.stars);
      prev.tags.forEach((ti) => {
        tagCounts[ti] = Math.max(0, tagCounts[ti] - 1);
      });
    } else {
      ratingCount += 1;
    }
    ratingSum += cleanStars;
    cleanTags.forEach((ti) => {
      tagCounts[ti] += 1;
    });
    return {
      id: dateIso,
      ratingCount,
      ratingSum,
      tagCounts,
      updatedAtMs: Date.now(),
    };
  };

  // Optimistic local state update
  const optimistic = applyDelta(getFoodRatingForDate(dateIso));
  state = {
    ...state,
    foodRatings: { ...state.foodRatings, [dateIso]: optimistic },
  };
  notify(false);

  const res = await cfStoreRequest<{ ok?: boolean; data?: FoodRatingDoc }>(
    `food-rate/${encodeURIComponent(dateIso)}`,
    {
      method: 'POST',
      body: {
        stars: cleanStars,
        tags: cleanTags,
        prevStars: prev?.stars ?? null,
        prevTags: prev?.tags ?? [],
      },
    },
  );
  if (res.ok && res.data?.data) {
    const serverDoc = res.data.data;
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.foodRatings[dateIso] = serverDoc as unknown as Record<string, unknown>;
    });
  }
  return true;
}

export async function retractFoodRating(dateIso: string): Promise<boolean> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false;
  const prev = getLocalFoodVote(dateIso);
  if (!prev) return false;

  clearLocalFoodVote(dateIso);

  const cur = getFoodRatingForDate(dateIso);
  const tagCounts = Array.from({ length: 6 }, (_, i) => Math.max(0, Math.floor(Number(cur.tagCounts?.[i]) || 0)));
  const ratingCount = Math.max(0, Math.floor(Number(cur.ratingCount) || 0) - 1);
  const ratingSum = ratingCount === 0 ? 0 : Math.max(0, Number(cur.ratingSum) - prev.stars);
  prev.tags.forEach((ti) => {
    tagCounts[ti] = Math.max(0, tagCounts[ti] - 1);
  });

  const optimistic: FoodRatingDoc = {
    id: dateIso,
    ratingCount,
    ratingSum,
    tagCounts,
    updatedAtMs: Date.now(),
  };
  state = {
    ...state,
    foodRatings: { ...state.foodRatings, [dateIso]: optimistic },
  };
  notify(false);

  const res = await cfStoreRequest<{ ok?: boolean; data?: FoodRatingDoc }>(
    `food-rate/${encodeURIComponent(dateIso)}`,
    {
      method: 'POST',
      body: {
        action: 'retract',
        prevStars: prev.stars,
        prevTags: prev.tags,
      },
    },
  );
  if (res.ok && res.data?.data) {
    const serverDoc = res.data.data;
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.foodRatings[dateIso] = serverDoc as unknown as Record<string, unknown>;
    });
  }
  return true;
}

// ==================== READ STATISTICS (#7) ====================

const trackedReadKeysInMemory = new Set<string>();

function loadTrackedReadMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(READ_TRACKED_LS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function markTrackedReadLocally(key: string): void {
  trackedReadKeysInMemory.add(key);
  try {
    const map = loadTrackedReadMap();
    map[key] = Date.now();
    // Cap stored keys to latest 250 entries
    const entries = Object.entries(map);
    if (entries.length > 250) {
      entries.sort((a, b) => b[1] - a[1]);
      const trimmed: Record<string, number> = {};
      entries.slice(0, 220).forEach(([k, v]) => {
        trimmed[k] = v;
      });
      localStorage.setItem(READ_TRACKED_LS_KEY, JSON.stringify(trimmed));
    } else {
      localStorage.setItem(READ_TRACKED_LS_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage quota errors
  }
}

function hasTrackedReadLocally(key: string): boolean {
  if (trackedReadKeysInMemory.has(key)) return true;
  const map = loadTrackedReadMap();
  if (map[key]) {
    trackedReadKeysInMemory.add(key);
    return true;
  }
  return false;
}

export function sanitizeStatId(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
}

export function getAnnouncementReadCount(annId: string): number {
  const statId = sanitizeStatId(`ann_${annId}`);
  return state.readStats[statId]?.count || 0;
}

export function getBannerReadCount(bannerUpdatedAtMs?: number): number {
  const docItem = state.readStats['banner_current'];
  if (!docItem) return 0;
  const expectedRev = Math.max(1, Math.floor(Number(bannerUpdatedAtMs ?? state.banner.updatedAtMs) || 1));
  if (docItem.revision && docItem.revision < expectedRev) return 0;
  return docItem.count || 0;
}

export async function trackContentRead(
  rawStatId: string,
  kind: 'announcement' | 'banner',
  revision: number = 1
): Promise<void> {
  if (typeof window === 'undefined') return;
  if (window.__INONU_BRIDGE__?.isAdmin() || window.__INONU_BRIDGE__?.isProgramAdmin?.()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const statId = sanitizeStatId(rawStatId);
  if (!statId) return;
  const rev = Math.max(1, Math.floor(Number(revision) || 1));
  const localKey = `${statId}:${rev}`;
  if (hasTrackedReadLocally(localKey)) return;

  markTrackedReadLocally(localKey);

  // Optimistic local state bump
  const prev = state.readStats[statId];
  const nextCount = prev && prev.revision === rev ? prev.count + 1 : 1;
  state = {
    ...state,
    readStats: {
      ...state.readStats,
      [statId]: {
        id: statId,
        kind,
        count: nextCount,
        revision: rev,
        updatedAtMs: Date.now(),
      },
    },
  };

  const res = await cfStoreRequest<{ ok?: boolean; data?: ReadStatDoc }>(
    `read-stat/${encodeURIComponent(statId)}`,
    {
      method: 'POST',
      body: { kind, revision: rev },
    },
  );
  if (res.ok && res.data?.data) {
    const serverStat = res.data.data;
    mutateCachedCloudSnapshot((draft) => {
      draft.bundle.readStats[statId] = serverStat as unknown as Record<string, unknown>;
    });
  }
}

export async function deleteAnnouncementReadStat(annId: string): Promise<void> {
  const statId = sanitizeStatId(`ann_${annId}`);
  if (!statId) return;
  const next = { ...state.readStats };
  delete next[statId];
  state = { ...state, readStats: next };
  notify(false);
  mutateCachedCloudSnapshot((draft) => {
    delete draft.bundle.readStats[statId];
  });
  await cfStoreRequest(`collection/readStats/${encodeURIComponent(statId)}`, {
    method: 'DELETE',
    admin: true,
  });
}

// ==================== ADMIN POWER SUITE MUTATIONS ====================

function getCurrentActor(): {
  actorName: string;
  actorRole: 'admin' | 'assistant';
  actorProg: '' | 'tr' | 'en' | 'tr_en';
} {
  const session = typeof window !== 'undefined' ? window.__INONU_BRIDGE__?.getSession?.() : null;
  if (session?.isAdmin) {
    return { actorName: session.name || 'Yönetici', actorRole: 'admin', actorProg: '' };
  }
  if (session?.isProgramAdmin || session?.isAssistant) {
    const roleFallback = session.hash ? getProgramAdminRoleForHash(session.hash).progs : [];
    const progs =
      Array.isArray(session.programAdminProgs) && session.programAdminProgs.length > 0
        ? session.programAdminProgs
        : roleFallback;
    const hasTr = progs.includes('tr') || session.programAdminLockedProg === 'tr';
    const hasEn = progs.includes('en') || session.programAdminLockedProg === 'en';
    const actorProg: '' | 'tr' | 'en' | 'tr_en' =
      hasTr && hasEn ? 'tr_en' : hasTr ? 'tr' : hasEn ? 'en' : '';
    return { actorName: session.name || 'Admin', actorRole: 'assistant', actorProg };
  }
  return { actorName: 'Yönetici', actorRole: 'admin', actorProg: '' };
}

let auditWriteChain: Promise<void> = Promise.resolve();

export async function recordAuditEntry(input: {
  category: AuditLogEntry['category'];
  actionLabel: string;
  detail: string;
  undoType?: string;
  undoData?: Record<string, unknown> | null;
}): Promise<AuditLogEntry> {
  const actor = getCurrentActor();
  const entry: AuditLogEntry = {
    id: makeSafeId('aud'),
    ts: Date.now(),
    actorName: actor.actorName.slice(0, 80),
    actorRole: actor.actorRole,
    actorProg: actor.actorProg,
    category: input.category,
    actionLabel: String(input.actionLabel || '').trim().slice(0, 120),
    detail: String(input.detail || '').trim().slice(0, 220),
    undoType: String(input.undoType || '').trim().slice(0, 60),
    undoData: input.undoData || null,
    undone: false,
  };
  const task = auditWriteChain.then(async () => {
    const nextLog = [entry, ...state.auditLog].slice(0, 100);
    state = { ...state, auditLog: nextLog };
    notify(false);
    await saveCloudAccessConfigPatch({ auditLog: nextLog });
  });
  auditWriteChain = task.catch(() => {});
  await task;
  return entry;
}

export async function clearAuditLog(): Promise<void> {
  state = { ...state, auditLog: [] };
  notify(false);
  await saveCloudAccessConfigPatch({ auditLog: [] });
}

export async function saveTargetedAlert(
  input: {
    id?: string;
    title: string;
    message: string;
    tone: BannerTone;
    targetProg?: '' | 'tr' | 'en';
    targetMbu?: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
    targetLab?: LabGroupValue;
    targetStudentHash?: string;
    targetStudentLabel?: string;
    startAtMs?: number;
    endAtMs?: number;
  },
  opts?: { skipAudit?: boolean },
): Promise<TargetedAlert> {
  const now = Date.now();
  const id = input.id && /^[a-zA-Z0-9_-]{1,120}$/.test(input.id) ? input.id : makeSafeId('talert');
  const prev = state.targetedAlerts.find((a) => a.id === id) || null;
  const actor = getCurrentActor();
  const payload: TargetedAlert = {
    id,
    title: String(input.title || '').trim().slice(0, 120),
    message: String(input.message || '').trim().slice(0, 400),
    tone: normalizeTone(input.tone),
    targetProg: normalizeProg(input.targetProg),
    targetMbu: (input.targetMbu || '') as TargetedAlert['targetMbu'],
    targetLab: normalizeLabGroupValue(input.targetLab),
    targetStudentHash: String(input.targetStudentHash || '').trim().toLowerCase(),
    targetStudentLabel: String(input.targetStudentLabel || '').trim().slice(0, 100),
    startAtMs: Math.max(0, Math.floor(Number(input.startAtMs || 0) || 0)),
    endAtMs: Math.max(0, Math.floor(Number(input.endAtMs || 0) || 0)),
    createdAtMs: prev?.createdAtMs || now,
    updatedAtMs: now,
    createdBy: actor.actorName,
  };
  if (!payload.message) throw new Error('Message required');
  const next = [payload, ...state.targetedAlerts.filter((a) => a.id !== id)].slice(0, 40);
  state = { ...state, targetedAlerts: next };
  notify(false);
  await saveCloudAccessConfigPatch({ targetedAlerts: next });
  if (!opts?.skipAudit) {
    const scopeText = payload.targetStudentLabel
      ? `Kişi: ${payload.targetStudentLabel}`
      : [
          payload.targetProg ? payload.targetProg.toUpperCase() : '',
          payload.targetMbu ? `MBU ${payload.targetMbu}` : '',
          payload.targetLab ? `LAB ${payload.targetLab}` : '',
        ]
          .filter(Boolean)
          .join(' · ') || 'Tüm Sınıf';
    void recordAuditEntry({
      category: 'notice',
      actionLabel: prev ? 'Hedefli Uyarı Güncellendi' : 'Hedefli Uyarı Gönderildi',
      detail: `${scopeText} — ${payload.title || payload.message.slice(0, 80)}`,
      undoType: prev ? 'restore_targeted_alert' : 'delete_targeted_alert',
      undoData: prev ? (prev as unknown as Record<string, unknown>) : { id },
    });
  }
  return payload;
}

export async function deleteTargetedAlert(id: string, opts?: { skipAudit?: boolean }): Promise<void> {
  const prev = state.targetedAlerts.find((a) => a.id === id) || null;
  const next = state.targetedAlerts.filter((a) => a.id !== id);
  state = { ...state, targetedAlerts: next };
  notify(false);
  await saveCloudAccessConfigPatch({ targetedAlerts: next });
  if (!opts?.skipAudit && prev) {
    void recordAuditEntry({
      category: 'notice',
      actionLabel: 'Hedefli Uyarı Silindi',
      detail: prev.title || prev.message.slice(0, 90),
      undoType: 'restore_targeted_alert',
      undoData: prev as unknown as Record<string, unknown>,
    });
  }
}

export async function saveStudentAdminMeta(
  authHash: string,
  patch: Partial<StudentAdminMeta>,
  studentLabel?: string,
  opts?: { skipAudit?: boolean },
): Promise<StudentAdminMeta> {
  const hash = String(authHash || '').trim().toLowerCase();
  if (!/^[a-f0-9]{16,64}$/.test(hash)) throw new Error('Invalid student hash');
  const prev = state.studentMeta[hash]
    ? { ...state.studentMeta[hash], permissions: { ...state.studentMeta[hash].permissions } }
    : { ...DEFAULT_STUDENT_META, permissions: { ...DEFAULT_ASSISTANT_PERMISSIONS } };
  const updated: StudentAdminMeta = {
    role: patch.role === 'assistant' ? 'assistant' : patch.role === 'student' ? 'student' : prev.role,
    permissions: {
      announcements: patch.permissions?.announcements ?? prev.permissions.announcements,
      materials: patch.permissions?.materials ?? prev.permissions.materials,
      cancellations: patch.permissions?.cancellations ?? prev.permissions.cancellations,
      overrides: patch.permissions?.overrides ?? prev.permissions.overrides,
      targetedAlerts: patch.permissions?.targetedAlerts ?? prev.permissions.targetedAlerts,
    },
    restricted: typeof patch.restricted === 'boolean' ? patch.restricted : prev.restricted,
    restrictedReason:
      typeof patch.restrictedReason === 'string'
        ? patch.restrictedReason.trim().slice(0, 240)
        : prev.restrictedReason,
    restrictedUntilMs:
      typeof patch.restrictedUntilMs === 'number'
        ? Math.max(0, Math.floor(patch.restrictedUntilMs))
        : prev.restrictedUntilMs,
    adminNote:
      typeof patch.adminNote === 'string' ? patch.adminNote.trim().slice(0, 300) : prev.adminNote,
    lastSeenMs: typeof patch.lastSeenMs === 'number' ? patch.lastSeenMs : prev.lastSeenMs,
    lastDevice: typeof patch.lastDevice === 'string' ? patch.lastDevice.slice(0, 80) : prev.lastDevice,
    updatedAtMs: Date.now(),
  };
  const nextMap = { ...state.studentMeta, [hash]: updated };
  state = { ...state, studentMeta: nextMap };
  notify(false);
  await saveCloudAccessConfigPatch({ studentMeta: nextMap });
  if (!opts?.skipAudit) {
    const bits: string[] = [];
    if (updated.role === 'assistant') bits.push('Yardımcı Temsilci');
    if (updated.restricted) bits.push('Kısıtlı');
    if (!bits.length) bits.push('Standart Öğrenci');
    void recordAuditEntry({
      category: 'student',
      actionLabel: 'Öğrenci Yetki / Durum Güncellendi',
      detail: `${studentLabel || hash.slice(0, 8)} · ${bits.join(' / ')}`,
      undoType: 'restore_student_meta',
      undoData: { hash, prev },
    });
  }
  return updated;
}

export async function saveModuleToggles(
  nextToggles: Partial<ModuleToggles>,
  opts?: { skipAudit?: boolean },
): Promise<ModuleToggles> {
  const prev = { ...state.modules };
  const merged: ModuleToggles = {
    studyRooms: nextToggles.studyRooms ?? prev.studyRooms,
    foodRatings: nextToggles.foodRatings ?? prev.foodRatings,
    polls: nextToggles.polls ?? prev.polls,
    pdfArchive: nextToggles.pdfArchive ?? prev.pdfArchive,
    feedback: nextToggles.feedback ?? prev.feedback,
    cafeteria: nextToggles.cafeteria ?? prev.cafeteria,
    scoreCalc: nextToggles.scoreCalc ?? prev.scoreCalc,
  };
  state = { ...state, modules: merged };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-modules-changed'));
  }
  await saveCloudAccessConfigPatch({ modules: merged });
  if (!opts?.skipAudit) {
    const activeCount = Object.values(merged).filter(Boolean).length;
    void recordAuditEntry({
      category: 'settings',
      actionLabel: 'Modül Görünürlüğü Değiştirildi',
      detail: `${activeCount}/7 modül açık`,
      undoType: 'restore_modules',
      undoData: prev as unknown as Record<string, unknown>,
    });
  }
  return merged;
}

export async function saveLoginOnlyConfig(
  nextCfg: Partial<LoginOnlyConfig>,
  opts?: { skipAudit?: boolean },
): Promise<LoginOnlyConfig> {
  const prev = { ...state.loginOnly };
  const merged: LoginOnlyConfig = {
    polls: nextCfg.polls ?? prev.polls,
    foodRatings: nextCfg.foodRatings ?? prev.foodRatings,
    feedback: nextCfg.feedback ?? prev.feedback,
    studyRooms: nextCfg.studyRooms ?? prev.studyRooms,
    pdfArchive: nextCfg.pdfArchive ?? prev.pdfArchive,
  };
  state = { ...state, loginOnly: merged };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-login-only-changed'));
  }
  await saveCloudAccessConfigPatch({ loginOnly: merged });
  if (!opts?.skipAudit) {
    const lockedCount = Object.values(merged).filter(Boolean).length;
    void recordAuditEntry({
      category: 'settings',
      actionLabel: 'Özellik Giriş Kilidi Güncellendi',
      detail: lockedCount > 0 ? `${lockedCount}/5 özellik sadece giriş yapan öğrencilere açık` : 'Tüm özellikler herkese açık',
    });
  }
  return merged;
}

export async function saveScoreFormula(
  input: Partial<ScoreFormulaConfig>,
  opts?: { skipAudit?: boolean },
): Promise<ScoreFormulaConfig> {
  const prev = { ...state.scoreFormula };
  const merged = normalizeScoreFormula({ ...prev, ...input, updatedAtMs: Date.now() });
  state = { ...state, scoreFormula: merged };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-score-formula-changed'));
  }
  await saveCloudAccessConfigPatch({ scoreFormula: merged });
  if (!opts?.skipAudit) {
    void recordAuditEntry({
      category: 'settings',
      actionLabel: 'Kurul Puan Formülü Güncellendi',
      detail: `Baraj ${merged.passThreshold} · Teorik %${merged.teorikWeight} (${merged.teorikQuestions} soru)`,
      undoType: 'restore_score_formula',
      undoData: prev as unknown as Record<string, unknown>,
    });
  }
  return merged;
}

export async function resetScoreFormula(): Promise<ScoreFormulaConfig> {
  return saveScoreFormula({ ...DEFAULT_SCORE_FORMULA, updatedAtMs: Date.now() });
}

export async function saveInstructorOverride(
  input: Omit<InstructorOverride, 'key' | 'updatedAtMs'> & { key?: string },
  opts?: { skipAudit?: boolean },
): Promise<InstructorOverride> {
  const key = normalizeInstructorOverrideKey(input.key || input.displayName);
  if (!key) throw new Error('Instructor name required');
  const prev = state.instructorOverrides[key] || null;
  const rawUrl = String(input.avesisUrl || '').trim().slice(0, 400);
  const safeUrl = rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : rawUrl ? `https://${rawUrl}` : '';
  const payload: InstructorOverride = {
    key,
    displayName: String(input.displayName || '').trim().slice(0, 140),
    titleTr: String(input.titleTr || '').trim().slice(0, 80),
    titleEn: String(input.titleEn || '').trim().slice(0, 80),
    department: String(input.department || '').trim().slice(0, 140),
    office: String(input.office || '').trim().slice(0, 120),
    email: String(input.email || '').trim().slice(0, 120),
    avesisUrl: /^https?:\/\//i.test(safeUrl) ? safeUrl : '',
    note: String(input.note || '').trim().slice(0, 260),
    updatedAtMs: Date.now(),
  };
  const nextMap = { ...state.instructorOverrides, [key]: payload };
  state = { ...state, instructorOverrides: nextMap };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-instructor-overrides-changed'));
  }
  await saveCloudAccessConfigPatch({ instructorOverrides: nextMap });
  if (!opts?.skipAudit) {
    void recordAuditEntry({
      category: 'settings',
      actionLabel: 'Hoca Bilgisi Güncellendi',
      detail: `${payload.displayName}${payload.office ? ` · ${payload.office}` : ''}`,
      undoType: prev ? 'restore_instructor_override' : 'delete_instructor_override',
      undoData: prev ? (prev as unknown as Record<string, unknown>) : { key },
    });
  }
  return payload;
}

export async function deleteInstructorOverride(
  key: string,
  opts?: { skipAudit?: boolean },
): Promise<void> {
  const norm = normalizeInstructorOverrideKey(key);
  const prev = state.instructorOverrides[norm] || state.instructorOverrides[key] || null;
  const nextMap = { ...state.instructorOverrides };
  delete nextMap[norm];
  delete nextMap[key];
  state = { ...state, instructorOverrides: nextMap };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-instructor-overrides-changed'));
  }
  await saveCloudAccessConfigPatch({ instructorOverrides: nextMap });
  if (!opts?.skipAudit && prev) {
    void recordAuditEntry({
      category: 'settings',
      actionLabel: 'Hoca Özel Bilgisi Silindi',
      detail: prev.displayName,
      undoType: 'restore_instructor_override',
      undoData: prev as unknown as Record<string, unknown>,
    });
  }
}

export async function undoAuditEntry(entryId: string): Promise<{ ok: boolean; message: string }> {
  const entry = state.auditLog.find((e) => e.id === entryId);
  if (!entry) return { ok: false, message: 'Kayıt bulunamadı.' };
  if (entry.undone) return { ok: false, message: 'Bu işlem zaten geri alındı.' };
  const data = entry.undoData || {};

  try {
    switch (entry.undoType) {
      case 'restore_banner':
        await saveEmergencyBanner(
          {
            active: Boolean(data.active),
            text: String(data.text || ''),
            tone: normalizeTone(data.tone),
            startAtMs: Number(data.startAtMs) || 0,
            endAtMs: Number(data.endAtMs) || 0,
          },
          { skipAudit: true },
        );
        break;
      case 'restore_override':
        await saveLessonOverride(
          {
            date: String(data.date || ''),
            slotNo: Number(data.slotNo) || 1,
            targetProg: normalizeStrictProg(data.targetProg),
            newDate: String(data.newDate || ''),
            newTime: String(data.newTime || ''),
            newLocation: String(data.newLocation || ''),
            newInstructor: String(data.newInstructor || ''),
            note: String(data.note || ''),
            startAtMs: Number(data.startAtMs) || 0,
            endAtMs: Number(data.endAtMs) || 0,
          },
          { skipAudit: true },
        );
        break;
      case 'delete_override':
        await deleteLessonOverride(String(data.id || ''), { skipAudit: true });
        break;
      case 'restore_extra_lesson':
        await saveExtraLesson(
          {
            id: String(data.id || ''),
            date: String(data.date || ''),
            targetProg: normalizeStrictProg(data.targetProg),
            title: String(data.title || ''),
            time: String(data.time || ''),
            location: String(data.location || ''),
            instructor: String(data.instructor || ''),
            note: String(data.note || ''),
          },
          { skipAudit: true },
        );
        break;
      case 'delete_extra_lesson':
        await deleteExtraLesson(String(data.id || ''), { skipAudit: true });
        break;
      case 'restore_targeted_alert':
        await saveTargetedAlert(
          {
            id: String(data.id || ''),
            title: String(data.title || ''),
            message: String(data.message || ''),
            tone: normalizeTone(data.tone),
            targetProg: normalizeProg(data.targetProg),
            targetMbu: (data.targetMbu || '') as TargetedAlert['targetMbu'],
            targetLab: (data.targetLab || '') as TargetedAlert['targetLab'],
            targetStudentHash: String(data.targetStudentHash || ''),
            targetStudentLabel: String(data.targetStudentLabel || ''),
            startAtMs: Number(data.startAtMs) || 0,
            endAtMs: Number(data.endAtMs) || 0,
          },
          { skipAudit: true },
        );
        break;
      case 'delete_targeted_alert':
        await deleteTargetedAlert(String(data.id || ''), { skipAudit: true });
        break;
      case 'restore_student_meta': {
        const hash = String(data.hash || '');
        const prevMeta = (data.prev || DEFAULT_STUDENT_META) as Partial<StudentAdminMeta>;
        await saveStudentAdminMeta(hash, prevMeta, undefined, { skipAudit: true });
        break;
      }
      case 'restore_modules':
        await saveModuleToggles(data as Partial<ModuleToggles>, { skipAudit: true });
        break;
      case 'restore_score_formula':
        await saveScoreFormula(data as Partial<ScoreFormulaConfig>, { skipAudit: true });
        break;
      case 'restore_instructor_override':
        await saveInstructorOverride(
          {
            key: String(data.key || ''),
            displayName: String(data.displayName || ''),
            titleTr: String(data.titleTr || ''),
            titleEn: String(data.titleEn || ''),
            department: String(data.department || ''),
            office: String(data.office || ''),
            email: String(data.email || ''),
            avesisUrl: String(data.avesisUrl || ''),
            note: String(data.note || ''),
          },
          { skipAudit: true },
        );
        break;
      case 'delete_instructor_override':
        await deleteInstructorOverride(String(data.key || ''), { skipAudit: true });
        break;
      case 'restore_program_admins':
        await saveProgramAdminsConfig(data as Partial<ProgramAdminsConfig>, { skipAudit: true });
        break;
      default:
        if (entry.undoType.startsWith('legacy_') && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('inonu-undo-legacy-action', {
              detail: { undoType: entry.undoType.replace(/^legacy_/, ''), undoData: data },
            }),
          );
          break;
        }
        return { ok: false, message: 'Bu kayıt için geri alma desteklenmiyor.' };
    }

    const nextLog = state.auditLog.map((e) => (e.id === entryId ? { ...e, undone: true } : e));
    state = { ...state, auditLog: nextLog };
    notify(false);
    await saveCloudAccessConfigPatch({ auditLog: nextLog });
    return { ok: true, message: 'İşlem başarıyla geri alındı.' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Geri alma başarısız.' };
  }
}

export async function saveProgramAdminsConfig(
  patch: Partial<ProgramAdminsConfig>,
  opts?: { skipAudit?: boolean; auditLabel?: string; auditDetail?: string },
): Promise<ProgramAdminsConfig> {
  const prev = normalizeProgramAdminsConfig(state.programAdmins);
  const next = normalizeProgramAdminsConfig({
    ...prev,
    ...patch,
    updatedAtMs: Date.now(),
  });
  state = { ...state, programAdmins: next };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-program-admins-changed'));
  }
  const ok = await saveCloudAccessConfigPatch({ programAdmins: next });
  if (!ok) {
    state = { ...state, programAdmins: prev };
    notify(false);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('inonu-program-admins-changed'));
    }
    throwCloudWriteFailure(getLastCloudWriteStatus());
  }
  if (!opts?.skipAudit) {
    void recordAuditEntry({
      category: 'settings',
      actionLabel: opts?.auditLabel || 'TR / EN Admin Ayarları Güncellendi',
      detail: opts?.auditDetail || `TR: ${next.trAdmins.length} admin · EN: ${next.enAdmins.length} admin`,
      undoType: 'restore_program_admins',
      undoData: prev as unknown as Record<string, unknown>,
    });
  }
  return next;
}

export async function addProgramAdmin(
  prog: 'tr' | 'en',
  entry: Omit<ProgramAdminEntry, 'addedAtMs'>,
): Promise<ProgramAdminsConfig> {
  const cur = state.programAdmins;
  const cleanHash = String(entry.authHash || '').trim().toLowerCase();
  if (!/^[a-f0-9]{16,64}$/.test(cleanHash)) throw new Error('Geçersiz öğrenci numarası.');
  const cleanEntry: ProgramAdminEntry = {
    authHash: cleanHash,
    name: String(entry.name || '').trim().toLocaleUpperCase('tr-TR').slice(0, 120) || `ÖĞRENCİ •••${entry.last4 || '••••'}`,
    maskedId: String(entry.maskedId || `•••••••${entry.last4 || '••••'}`).trim().slice(0, 24),
    last4: String(entry.last4 || '••••').slice(-4),
    addedAtMs: Date.now(),
  };
  const key = prog === 'en' ? 'enAdmins' : 'trAdmins';
  const existing = cur[key].filter((a) => a.authHash !== cleanHash);
  const nextList = [cleanEntry, ...existing];
  return saveProgramAdminsConfig(
    { [key]: nextList },
    {
      auditLabel: `${prog.toUpperCase()} Admin Eklendi`,
      auditDetail: `${cleanEntry.name} (${cleanEntry.maskedId})`,
    },
  );
}

export async function removeProgramAdmin(
  prog: 'tr' | 'en',
  authHash: string,
): Promise<ProgramAdminsConfig> {
  const cur = state.programAdmins;
  const key = prog === 'en' ? 'enAdmins' : 'trAdmins';
  const removed = cur[key].find((a) => a.authHash === authHash);
  const nextList = cur[key].filter((a) => a.authHash !== authHash);
  return saveProgramAdminsConfig(
    { [key]: nextList },
    {
      auditLabel: `${prog.toUpperCase()} Admin Kaldırıldı`,
      auditDetail: removed ? `${removed.name} (${removed.maskedId})` : authHash.slice(0, 8),
    },
  );
}

export async function saveProgramAdminPermissions(
  prog: 'tr' | 'en',
  perms: Partial<ProgramAdminPermissions>,
): Promise<ProgramAdminsConfig> {
  const cur = state.programAdmins;
  const key = prog === 'en' ? 'enPermissions' : 'trPermissions';
  const merged: ProgramAdminPermissions = {
    ...cur[key],
    ...perms,
  };
  return saveProgramAdminsConfig(
    { [key]: merged },
    {
      auditLabel: `${prog.toUpperCase()} Admin Yetkileri Güncellendi`,
      auditDetail: Object.entries(merged)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(', ') || 'Yetki yok',
    },
  );
}

export async function hashProgramAdminPassword(prog: 'tr' | 'en', plainPassword: string): Promise<string> {
  const clean = String(plainPassword || '').trim();
  if (!clean) return '';
  const data = new TextEncoder().encode(`inonu-tip-pa-pwd-v1|${prog}|${clean}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function paBytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function paHexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function derivePaWrapAesKey(prog: 'tr' | 'en', plainPassword: string): Promise<CryptoKey> {
  const clean = String(plainPassword || '').trim();
  const keyMat = new TextEncoder().encode(`inonu-tip-pa-wrap-v1|${prog}|${clean}`);
  const rawHash = await crypto.subtle.digest('SHA-256', keyMat);
  return crypto.subtle.importKey('raw', rawHash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function wrapWriteSecretWithPassword(
  prog: 'tr' | 'en',
  plainPassword: string,
  writeSecret: string,
): Promise<string> {
  const cleanSecret = String(writeSecret || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanSecret)) return '';
  const aesKey = await derivePaWrapAesKey(prog, plainPassword);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(cleanSecret);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes);
  return `${paBytesToHex(iv)}:${paBytesToHex(new Uint8Array(cipherBuf))}`;
}

async function unwrapWriteSecretWithPassword(
  prog: 'tr' | 'en',
  plainPassword: string,
  wrapped: string,
): Promise<string> {
  const parts = String(wrapped || '').trim().toLowerCase().split(':');
  if (parts.length !== 2 || !/^[a-f0-9]{24}$/.test(parts[0]) || !/^[a-f0-9]{64,512}$/.test(parts[1])) {
    return '';
  }
  try {
    const aesKey = await derivePaWrapAesKey(prog, plainPassword);
    const iv = paHexToBytes(parts[0]);
    const cipherBytes = paHexToBytes(parts[1]);
    const ivBuf = new ArrayBuffer(iv.byteLength);
    new Uint8Array(ivBuf).set(iv);
    const cipherBuf = new ArrayBuffer(cipherBytes.byteLength);
    new Uint8Array(cipherBuf).set(cipherBytes);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBuf }, aesKey, cipherBuf);
    const decoded = new TextDecoder().decode(plainBuf).trim().toLowerCase();
    return /^[a-f0-9]{64}$/.test(decoded) ? decoded : '';
  } catch {
    return '';
  }
}

export function hasProgramAdminWriteKey(prog: 'tr' | 'en'): boolean {
  const cfg = state.programAdmins;
  return Boolean(prog === 'en' ? cfg.enWrappedWriteSecret : cfg.trWrappedWriteSecret);
}

export async function saveProgramAdminPassword(
  prog: 'tr' | 'en',
  plainPassword: string,
): Promise<ProgramAdminsConfig> {
  const clean = String(plainPassword || '').trim();
  if (clean.length < 4) {
    throw new Error('Admin şifresi en az 4 karakter olmalıdır.');
  }
  if (!hasRealCloudWriteSecret()) {
    throw new Error('Bulut yazma anahtarı aktif değil. Önce yönetici şifrenizle yeniden giriş yapın.');
  }
  const hashed = await hashProgramAdminPassword(prog, clean);
  const wrapped = await wrapWriteSecretWithPassword(prog, clean, getCloudWriteSecret());
  if (!wrapped) {
    throw new Error('Bulut yazma anahtarı şifrelenemedi.');
  }
  const hashKey = prog === 'en' ? 'enPasswordHash' : 'trPasswordHash';
  const wrapKey = prog === 'en' ? 'enWrappedWriteSecret' : 'trWrappedWriteSecret';
  return saveProgramAdminsConfig(
    { [hashKey]: hashed, [wrapKey]: wrapped },
    {
      auditLabel: `${prog.toUpperCase()} Admin Giriş Şifresi Güncellendi`,
      auditDetail: `${prog.toUpperCase()} programı için admin giriş şifresi ve bulut yazma anahtarı güncellendi`,
    },
  );
}

export function getProgramAdminPasswordSigForHash(authHash: string): string {
  const role = getProgramAdminRoleForHash(authHash);
  if (!role.isProgramAdmin) return '';
  const cfg = state.programAdmins;
  const parts: string[] = [];
  if (role.progs.includes('tr') && cfg.trPasswordHash) parts.push(`tr:${cfg.trPasswordHash.slice(0, 12)}`);
  if (role.progs.includes('en') && cfg.enPasswordHash) parts.push(`en:${cfg.enPasswordHash.slice(0, 12)}`);
  return parts.join('|');
}

export function hasProgramAdminPassword(authHash: string): boolean {
  const role = getProgramAdminRoleForHash(authHash);
  if (!role.isProgramAdmin) return false;
  const cfg = state.programAdmins;
  if (role.progs.includes('tr') && cfg.trPasswordHash) return true;
  if (role.progs.includes('en') && cfg.enPasswordHash) return true;
  return false;
}

export async function verifyProgramAdminPassword(
  authHash: string,
  plainPassword: string,
): Promise<{
  ok: boolean;
  pwdSig: string;
  writeSecret?: string;
  programAdminToken?: string;
  missingWriteKey?: boolean;
  noPasswordSet?: boolean;
}> {
  const role = getProgramAdminRoleForHash(authHash);
  if (!role.isProgramAdmin) return { ok: false, pwdSig: '' };
  const cfg = state.programAdmins;
  const checks: Array<{ prog: 'tr' | 'en'; expected: string; wrapped: string }> = [];
  if (role.progs.includes('tr') && cfg.trPasswordHash) {
    checks.push({ prog: 'tr', expected: cfg.trPasswordHash, wrapped: cfg.trWrappedWriteSecret || '' });
  }
  if (role.progs.includes('en') && cfg.enPasswordHash) {
    checks.push({ prog: 'en', expected: cfg.enPasswordHash, wrapped: cfg.enWrappedWriteSecret || '' });
  }
  if (checks.length === 0) {
    return { ok: false, pwdSig: '', noPasswordSet: true };
  }
  const hashedByProg: { tr?: string; en?: string } = {};
  let localMatchedItem: { prog: 'tr' | 'en'; expected: string; wrapped: string } | null = null;
  for (const item of checks) {
    const hashed = await hashProgramAdminPassword(item.prog, plainPassword);
    hashedByProg[item.prog] = hashed;
    if (hashed && hashed === item.expected) {
      localMatchedItem = item;
    }
  }
  if (!localMatchedItem) {
    return { ok: false, pwdSig: '' };
  }

  // Prefer server-issued scoped HMAC role token (true server-side RBAC, never holds Main Admin secret)
  try {
    const srvRes = await cfStoreRequest<{
      ok?: boolean;
      token?: string;
      pwdSig?: string;
      expiresAtMs?: number;
    }>('program-admin-session', {
      method: 'POST',
      body: {
        authHash: String(authHash || '').trim().toLowerCase(),
        trPasswordHash: hashedByProg.tr || '',
        enPasswordHash: hashedByProg.en || '',
      },
      silentNotFound: true,
    });
    if (srvRes.ok && srvRes.data?.token && srvRes.data.token.startsWith('pa1.')) {
      setProgramAdminToken(srvRes.data.token, srvRes.data.expiresAtMs, authHash);
      return {
        ok: true,
        pwdSig: srvRes.data.pwdSig || getProgramAdminPasswordSigForHash(authHash),
        programAdminToken: srvRes.data.token,
        writeSecret: '',
        missingWriteKey: false,
      };
    }
    if (srvRes.status === 401 || srvRes.status === 403) {
      return { ok: false, pwdSig: '' };
    }
  } catch {
    // Fallback below only if Worker hasn't been redeployed yet
  }

  const unwrapped = localMatchedItem.wrapped
    ? await unwrapWriteSecretWithPassword(localMatchedItem.prog, plainPassword, localMatchedItem.wrapped)
    : '';
  return {
    ok: true,
    pwdSig: getProgramAdminPasswordSigForHash(authHash),
    writeSecret: unwrapped,
    missingWriteKey: !unwrapped,
  };
}

export function getBlockedDeviceFallback(deviceId: string): BlockedDeviceFallback | null {
  const clean = String(deviceId || '').trim().toLowerCase();
  if (!clean) return null;
  const item = state.blockedDevicesFallback[clean];
  if (!item) return null;
  if (item.untilMs > 0 && Date.now() >= item.untilMs) return null;
  return item;
}

export async function saveBlockedDevicesFallback(
  nextMap: Record<string, BlockedDeviceFallback>,
): Promise<boolean> {
  const normalized = normalizeBlockedDevicesFallback(nextMap);
  const prev = state.blockedDevicesFallback;
  state = { ...state, blockedDevicesFallback: normalized };
  notify(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('inonu-device-block-changed'));
  }
  const ok = await saveCloudAccessConfigPatch({ blockedDevices: normalized });
  if (!ok) {
    state = { ...state, blockedDevicesFallback: prev };
    notify(false);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('inonu-device-block-changed'));
    }
  }
  return ok;
}




