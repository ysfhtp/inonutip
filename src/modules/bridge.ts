export interface LiveSlotSummary {
  title: string;
  start: string;
  end: string;
  location: string;
  instructor: string;
  date?: string;
  code?: string;
  kurulNo?: number;
}

export interface NextExamSummary {
  title: string;
  date: string;
  time: string;
  daysLeft: number | null;
}

export interface BridgeMaterialItem {
  id: string;
  date: string;
  slotNo: number;
  targetProg: 'tr' | 'en';
  title: string;
  pdfName?: string;
  fileSize?: number;
  url?: string;
  cached?: boolean;
  lessonTitle?: string;
  lessonCode?: string;
  instructor?: string;
}

export interface BridgeScheduleSlot {
  date: string;
  slotNo: number;
  time: string;
  title: string;
  instructor?: string;
  location?: string;
  code?: string;
  group?: string;
  _overridden?: boolean;
  _overrideId?: string;
  _overrideOrigDate?: string;
  _overrideOrigSlotNo?: number;
  _overrideMovedAway?: boolean;
  _overrideMovedHere?: boolean;
}

export interface BridgeScheduleDay {
  date: string;
  kurulNo: number;
  haftaNo: number;
  slots: BridgeScheduleSlot[];
}

export interface AdminStudentRecord {
  authHash: string;
  name: string;
  maskedId: string;
  studentId?: string;
  last4: string;
  mbu: string;
  lab: string;
  lang: 'tr' | 'en';
  active: boolean;
  source?: string;
  updatedAtMs?: number;
}

export interface InonuBridge {
  getState: () => {
    lang: 'tr' | 'en';
    activeTab: string;
    darkMode: boolean;
    selectedDate: string;
    myMbuGroup: string;
    myLabGroup: string;
    foodDateISO?: string;
    foodViewMode?: string;
  };
  getSession: () => {
    hash: string;
    last4: string;
    name: string;
    group: string;
    prog: string;
    isAdmin: boolean;
    isProgramAdmin?: boolean;
    programAdminProgs?: ('tr' | 'en')[];
    programAdminLockedProg?: '' | 'tr' | 'en';
    programAdminPermissions?: {
      announcements?: boolean;
      cancellations?: boolean;
      materials?: boolean;
      exams?: boolean;
      overrides?: boolean;
      extraLessons?: boolean;
      polls?: boolean;
      feedback?: boolean;
    };
    isAssistant?: boolean;
    assistantPermissions?: {
      announcements?: boolean;
      materials?: boolean;
      cancellations?: boolean;
      overrides?: boolean;
    };
  } | null;
  openAuthModal: () => void;
  logoutSession?: (customToastMsg?: string) => void;
  loginWithStudentId: (studentId: string, adminPassword?: string) => Promise<{ ok: boolean; needAdminPassword?: boolean; error?: string }>;
  isAdmin: () => boolean;
  isProgramAdmin?: () => boolean;
  getProgramAdminLockedProg?: () => '' | 'tr' | 'en';
  isAssistant?: () => boolean;
  canAccessAdminTab?: (tabKey: string) => boolean;
  isSiteLocked: () => boolean;
  switchTab: (tabName: string) => void;
  jumpToToday: () => void;
  openDailyDateModal: () => void;
  openGroupModal: () => void;
  openSettingsMenu: () => void;
  openAdminModal: (tabKey?: string) => boolean;
  switchAdminTab: (tabKey: string, animate?: boolean) => void;
  getAdminActiveTab: () => string;
  closeModalById: (id: string) => boolean;
  triggerAdminQuickAction: (action: 'urgent-ann' | 'cancel-today') => boolean;
  toggleDarkMode: () => void;
  triggerHaptic: (kind?: string) => void;
  showToast: (msg: string) => void;
  syncModalScrollLock: () => void;
  refreshDailyView: () => void;
  refreshInfoView?: () => void;
  refreshAdminStudents?: () => void;
  getAdminStudents?: () => AdminStudentRecord[];
  resolveFullStudentId?: (opts: { authHash?: string; last4?: string; studentName?: string }) => Promise<string>;
  getEditingStudent?: () => AdminStudentRecord | null;
  getAdminCommandData?: () => {
    announcements: any[];
    materials: any[];
    cancelledLessons: any[];
    exams: any[];
    students: any[];
  };
  ensureAdminCommandDataLoaded?: () => void;
  openAdminAnnouncementById?: (annId: string) => void;
  openAdminStudentByHashOrId?: (opts: { authHash?: string; studentId?: string; query?: string }) => void;
  openAdminExamById?: (examId: string) => void;
  openAdminMaterialById?: (matId: string) => void;
  getScheduleDays: (prog?: 'tr' | 'en') => BridgeScheduleDay[];
  getAllMaterials: () => BridgeMaterialItem[];
  openMaterial: (mat: BridgeMaterialItem) => void;
  previewMaterial?: (mat: BridgeMaterialItem) => void;
  openNoteModalForSlot: (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => void;
  openInstructorModalByName: (name: string, originEl?: HTMLElement | null) => void;
  openLessonPdfsForSlot: (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => boolean;
  getMaterialsCountForSlot: (slot: BridgeScheduleSlot) => number;
  getMaterialsForSlot?: (slot: BridgeScheduleSlot) => BridgeMaterialItem[];
  deleteLessonMaterialById?: (matId: string, pdfUrl?: string) => Promise<boolean>;
  hasNoteForSlot: (slot: BridgeScheduleSlot) => boolean;
  getNoteForSlot?: (slot: BridgeScheduleSlot) => string;
  openFoodPhotoForDish?: (dish: BridgeFoodDish, originEl?: HTMLElement | null, sourcePhotoRect?: DOMRect | null) => void;
  openAdminSlotQuickForSlot?: (slot: BridgeScheduleSlot) => void;
  getSlotAdminCancelInfo?: (slot: BridgeScheduleSlot) => { isCancelled: boolean; reason: string };
  getSlotAdminOverrideInfo?: (slot: BridgeScheduleSlot) => {
    hasOverride: boolean;
    id: string;
    summary: string;
    origDate: string;
    origSlotNo: number;
  };
  runAdminSlotQuickAction?: (
    slot: BridgeScheduleSlot,
    action: 'toggle-cancel' | 'override' | 'revert-override' | 'add-pdf' | 'announce',
    reason?: string
  ) => Promise<boolean>;
  openDateTimePicker: (opts: {
    mode: 'date' | 'datetime';
    title: string;
    initialValue?: string;
    onApply: (val: string) => void;
  }) => void;
  getLiveSummary: () => {
    todayStr: string;
    liveSlot: LiveSlotSummary | null;
    nextSlot: LiveSlotSummary | null;
    nextExam: NextExamSummary | null;
    todayRemainingCount?: number;
    todayTotalCount?: number;
  };
  getActiveTab?: () => string;
  isDailyOnToday?: () => boolean;
  jumpDailyToToday?: () => void;
  isWeeklyOnToday?: () => boolean;
  jumpWeeklyToToday?: () => void;
  isFoodOnToday?: () => boolean;
  jumpFoodToToday?: () => void;
  getAllNotes?: () => Array<{
    key: string;
    date: string;
    slotNo: number;
    text: string;
    title: string;
    time: string;
    location: string;
    instructor: string;
    kurulNo: number;
    dayName: string;
    sortMs: number;
  }>;
  openLessonByDateSlot?: (date: string, slotNo: number) => void;
  openNoteEditorByKey?: (date: string, slotNo: number) => void;
  deleteNoteByKey?: (key: string) => boolean;
  isAdminEditingExisting?: () => { ann: boolean; exam: boolean; mat: boolean };
}

export interface BridgeFoodDish {
  title: string;
  calories: string;
  isoDate: string;
  dateLabel?: string;
  imageUrl?: string;
  hasPhoto?: boolean;
  foodTypeLabel?: string;
}

declare global {
  interface Window {
    __INONU_BRIDGE__?: InonuBridge;
    __INONU_BACK_NAV__?: {
      sync: (reason?: 'open' | 'close' | 'tab') => void;
      closeTopmost: (includeTabs?: boolean) => boolean;
    };
    __INONU_IOS__?: {
      openStudentSlotMenu: (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => void;
      openFoodDishMenu: (dish: BridgeFoodDish, originEl?: HTMLElement | null) => void;
      closeStudentSlotMenu: () => void;
      syncSheetStackDepth: () => void;
      refreshSheetBindings?: () => void;
    };
    __INONU_BOTTOM_SHEET__?: {
      open: () => void;
      close: () => void;
      toggle: () => void;
    };
    __INONU_PDF_ARCHIVE__?: {
      open: (originEl?: HTMLElement | null) => void;
      close: () => void;
    };
    __INONU_FEEDBACK__?: {
      open: () => void;
      close: () => void;
    };
    __INONU_ADMIN_EXTRAS__?: {
      openPane: (paneKey: string) => void;
      openOverrideForSlot: (slot: {
        date: string;
        slotNo: number;
        time?: string;
        location?: string;
        instructor?: string;
        title?: string;
      }) => void;
      closePushSubDetail?: () => void;
    };
    __INONU_STUDY_ROOMS__?: {
      open: (initialTopic?: string) => void;
      openForTopic?: (topic: string) => void;
      close: () => void;
    };
    __INONU_ANALYTICS_MAP__?: {
      close: () => void;
    };
    __INONU_ADMIN_CMD__?: {
      open: (initialQuery?: string) => void;
      close: () => boolean;
    };
    __INONU_WIDGETS__?: {
      open: () => void;
      close: () => void;
    };
    __INONU_PDF_VIEWER__?: {
      open: (opts: {
        blob?: Blob;
        url?: string;
        title?: string;
        fileName?: string;
        materialId?: string;
        lessonTitle?: string;
        onDownload?: () => void;
        onShare?: () => void;
      }) => Promise<void>;
      close: () => void;
    };
    __INONU_INBOX__?: {
      open: (tab?: 'inbox' | 'reminders') => void;
      close: () => void;
      refresh: () => void;
    };
    __INONU_REMINDERS__?: {
      hasReminderForKey: (targetKey: string) => boolean;
      openLessonReminderPicker: (slot: BridgeScheduleSlot, originEl?: HTMLElement | null) => void;
      openExamReminderPicker: (
        exam: { key: string; title: string; date: string; time?: string; targetMs?: number | null },
        originEl?: HTMLElement | null,
      ) => void;
      closePicker: () => void;
      syncIcons: () => void;
    };
  }
}

export function getBridge(): InonuBridge | null {
  return typeof window !== 'undefined' && window.__INONU_BRIDGE__ ? window.__INONU_BRIDGE__ : null;
}

export function onBridgeReady(cb: (bridge: InonuBridge) => void): void {
  const existing = getBridge();
  if (existing) {
    cb(existing);
    return;
  }
  window.addEventListener(
    'inonu-bridge-ready',
    () => {
      const b = getBridge();
      if (b) cb(b);
    },
    { once: true }
  );
}
