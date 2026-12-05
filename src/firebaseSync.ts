import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  doc,
  collection,
  onSnapshot,
  setDoc,
  deleteDoc,
  getDoc,
  getDocs,
  getDocFromServer,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let firebaseReadQuotaExceeded = false;
let firebaseWriteQuotaExceeded = false;
const quotaListeners = new Set<(exceeded: boolean) => void>();

const LS_READ_QUOTA_KEY = 'inonu_firebase_read_quota_exceeded_until';
const LS_WRITE_QUOTA_KEY = 'inonu_firebase_write_quota_exceeded_until';
const LEGACY_QUOTA_KEY = 'inonu_firebase_quota_exceeded';
const LEGACY_QUOTA_AT_KEY = 'inonu_firebase_quota_exceeded_at';

function computeNextPacificMidnightMs(): number {
  const now = Date.now();
  const fallback = now + 6 * 60 * 60 * 1000;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(now));
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    const s = Number(parts.find((p) => p.type === 'second')?.value ?? 0);
    const elapsedSec = h * 3600 + m * 60 + s;
    const remainingSec = Math.max(300, 86400 - elapsedSec + 120);
    return now + remainingSec * 1000;
  } catch {
    return fallback;
  }
}

export function isFirestoreQuotaError(error: unknown): boolean {
  if (!error) return false;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('quota') ||
    msg.includes('resource-exhausted') ||
    msg.includes('free daily read units') ||
    msg.includes('free daily write units')
  );
}

export function isFirestoreWriteQuotaMessage(error: unknown): boolean {
  if (!error) return false;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('write units') || msg.includes('daily write');
}

export function isFirestoreReadQuotaMessage(error: unknown): boolean {
  if (!error) return false;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('read units') || msg.includes('daily read');
}

export function isFirestoreUnavailableError(error: unknown): boolean {
  if (!error) return false;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('the client is offline') ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('code=unavailable')
  );
}

function readQuotaLockActive(lsKey: string, memFlag: boolean): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      const untilMs = Number(localStorage.getItem(lsKey)) || 0;
      if (untilMs > 0) {
        if (Date.now() < untilMs) return true;
        localStorage.removeItem(lsKey);
        return false;
      }
    }
  } catch {}
  return memFlag;
}

function notifyQuotaListeners(): void {
  const anyExceeded = isFirebaseQuotaExceeded();
  quotaListeners.forEach((fn) => {
    try { fn(anyExceeded); } catch {}
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('inonu-firebase-quota-changed', {
        detail: {
          exceeded: anyExceeded,
          readExceeded: isFirebaseReadQuotaExceeded(),
          writeExceeded: isFirebaseWriteQuotaExceeded(),
        },
      }),
    );
  }
}

export function isFirebaseReadQuotaExceeded(): boolean {
  firebaseReadQuotaExceeded = readQuotaLockActive(LS_READ_QUOTA_KEY, firebaseReadQuotaExceeded);
  return firebaseReadQuotaExceeded;
}

export function isFirebaseWriteQuotaExceeded(): boolean {
  firebaseWriteQuotaExceeded = readQuotaLockActive(LS_WRITE_QUOTA_KEY, firebaseWriteQuotaExceeded);
  return firebaseWriteQuotaExceeded;
}

export function isFirebaseQuotaExceeded(): boolean {
  return isFirebaseReadQuotaExceeded() || isFirebaseWriteQuotaExceeded();
}

export function setFirebaseReadQuotaExceeded(exceeded: boolean): void {
  firebaseReadQuotaExceeded = exceeded;
  try {
    if (typeof localStorage !== 'undefined') {
      if (exceeded) {
        localStorage.setItem(LS_READ_QUOTA_KEY, String(computeNextPacificMidnightMs()));
      } else {
        localStorage.removeItem(LS_READ_QUOTA_KEY);
      }
    }
  } catch {}
  notifyQuotaListeners();
}

export function setFirebaseWriteQuotaExceeded(exceeded: boolean): void {
  firebaseWriteQuotaExceeded = exceeded;
  try {
    if (typeof localStorage !== 'undefined') {
      if (exceeded) {
        localStorage.setItem(LS_WRITE_QUOTA_KEY, String(computeNextPacificMidnightMs()));
      } else {
        localStorage.removeItem(LS_WRITE_QUOTA_KEY);
      }
    }
  } catch {}
  notifyQuotaListeners();
}

export function setFirebaseQuotaExceeded(exceeded: boolean): void {
  firebaseReadQuotaExceeded = exceeded;
  firebaseWriteQuotaExceeded = exceeded;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_QUOTA_KEY);
      localStorage.removeItem(LEGACY_QUOTA_AT_KEY);
      if (exceeded) {
        const until = String(computeNextPacificMidnightMs());
        localStorage.setItem(LS_READ_QUOTA_KEY, until);
        localStorage.setItem(LS_WRITE_QUOTA_KEY, until);
      } else {
        localStorage.removeItem(LS_READ_QUOTA_KEY);
        localStorage.removeItem(LS_WRITE_QUOTA_KEY);
      }
    }
  } catch {}
  notifyQuotaListeners();
}

export function onFirebaseQuotaChange(callback: (exceeded: boolean) => void): () => void {
  quotaListeners.add(callback);
  callback(isFirebaseQuotaExceeded());
  return () => quotaListeners.delete(callback);
}

let dbInstance: ReturnType<typeof getFirestore> | null = null;
try {
  const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
  const rawDbId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
  try {
    dbInstance = rawDbId
      ? initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, rawDbId)
      : initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  } catch {
    dbInstance = rawDbId ? getFirestore(app, rawDbId) : getFirestore(app);
  }
} catch (err) {
  console.warn('Firebase Firestore initialization failed, falling back to static/server sync:', err);
  setFirebaseQuotaExceeded(true);
}
export const db = dbInstance;

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): FirestoreErrorInfo {
  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: [],
    },
    operationType,
    path,
  };
  if (isFirestoreUnavailableError(error)) {
    console.warn(`Firestore offline/unavailable (${operationType} ${path || ''}); using cache/server fallback.`);
    return errInfo;
  }
  console.warn('Firestore Operation Error: ', JSON.stringify(errInfo));
  if (isFirestoreQuotaError(error)) {
    const isWriteOp =
      operationType === OperationType.WRITE ||
      operationType === OperationType.CREATE ||
      operationType === OperationType.UPDATE ||
      operationType === OperationType.DELETE;
    if (isFirestoreWriteQuotaMessage(error) || (isWriteOp && !isFirestoreReadQuotaMessage(error))) {
      setFirebaseWriteQuotaExceeded(true);
    } else if (isFirestoreReadQuotaMessage(error) || !isWriteOp) {
      setFirebaseReadQuotaExceeded(true);
    } else {
      setFirebaseQuotaExceeded(true);
    }
  }
  return errInfo;
}

export async function testConnection(): Promise<boolean> {
  if (!db) {
    setFirebaseQuotaExceeded(true);
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    // A successful read confirms read availability only — never clear a write-quota lockout!
    if (isFirebaseReadQuotaExceeded()) {
      setFirebaseReadQuotaExceeded(false);
    }
    return true;
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      return false;
    }
    if (isFirestoreQuotaError(error)) {
      if (isFirestoreWriteQuotaMessage(error)) {
        setFirebaseWriteQuotaExceeded(true);
      } else {
        setFirebaseReadQuotaExceeded(true);
      }
      return false;
    }
    if (isFirebaseReadQuotaExceeded()) {
      setFirebaseReadQuotaExceeded(false);
    }
    return true;
  }
}

void testConnection();
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void testConnection();
  });
}

// ==================== FIREBASE REALTIME LISTENERS & MUTATIONS ====================

export function subscribeFirebaseSiteAccess(
  onChange: (settings: { requireStudentLogin: boolean; updatedAtMs: number }) => void,
): Unsubscribe {
  if (!db || isFirebaseReadQuotaExceeded()) return () => {};
  const path = 'config/access';
  try {
    return onSnapshot(
      doc(db, 'config', 'access'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as { requireStudentLogin?: boolean; updatedAtMs?: number };
        onChange({
          requireStudentLogin: Boolean(data.requireStudentLogin),
          updatedAtMs: Number(data.updatedAtMs) || 0,
        });
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
    return () => {};
  }
}

export async function saveFirebaseSiteAccess(
  requireStudentLogin: boolean,
  updatedAtMs: number,
): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded()) return false;
  const path = 'config/access';
  try {
    await setDoc(doc(db, 'config', 'access'), {
      requireStudentLogin: Boolean(requireStudentLogin),
      updatedAtMs: Number(updatedAtMs) || Date.now(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export function subscribeFirebaseAnnouncements(
  onChange: (announcements: Array<Record<string, unknown>>) => void,
): Unsubscribe {
  if (!db || isFirebaseReadQuotaExceeded()) return () => {};
  const path = 'announcements';
  try {
    return onSnapshot(
      collection(db, 'announcements'),
      (snap) => {
        const list: Array<Record<string, unknown>> = [];
        snap.forEach((d) => {
          const item = d.data() as Record<string, unknown>;
          if (item && !item.deleted && item.deleted !== 1) {
            list.push({ ...item, id: d.id });
          }
        });
        onChange(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return () => {};
  }
}

export async function saveFirebaseAnnouncement(
  ann: Record<string, unknown>,
): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded() || !ann.id) return false;
  const id = String(ann.id);
  const path = `announcements/${id}`;
  try {
    await setDoc(doc(db, 'announcements', id), {
      ...ann,
      updatedAtMs: Date.now(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export async function fetchFirebaseAnnouncements(): Promise<Array<Record<string, unknown>> | null> {
  if (!db || isFirebaseReadQuotaExceeded()) return null;
  const path = 'announcements';
  try {
    const snap = await getDocs(collection(db, 'announcements'));
    const list: Array<Record<string, unknown>> = [];
    snap.forEach((d) => {
      const item = d.data() as Record<string, unknown>;
      if (item && !item.deleted && item.deleted !== 1) {
        list.push({ ...item, id: d.id });
      }
    });
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return null;
  }
}

export async function deleteFirebaseAnnouncement(
  id: string,
): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded() || !id) return false;
  const cleanId = String(id).trim();
  const path = `announcements/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'announcements', cleanId));
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
    return false;
  }
}

export interface FirebaseCancelledLessonDoc {
  id: string;
  date: string;
  slotNo: number;
  targetProg: 'tr' | 'en';
  reason: string;
  updatedAtMs: number;
}

export function subscribeFirebaseCancelledLessons(
  onChange: (items: FirebaseCancelledLessonDoc[]) => void,
): Unsubscribe {
  if (!db || isFirebaseReadQuotaExceeded()) return () => {};
  const path = 'cancelledLessons';
  try {
    return onSnapshot(
      collection(db, 'cancelledLessons'),
      (snap) => {
        const list: FirebaseCancelledLessonDoc[] = [];
        snap.forEach((d) => {
          const item = d.data() as Record<string, unknown>;
          if (!item) return;
          const prog = item.targetProg === 'en' ? 'en' : item.targetProg === 'tr' ? 'tr' : null;
          const date = typeof item.date === 'string' ? item.date.trim() : '';
          const slotNo = Math.floor(Number(item.slotNo) || 0);
          if (!prog || !date || slotNo < 1 || slotNo > 20) return;
          list.push({
            id: d.id,
            date,
            slotNo,
            targetProg: prog,
            reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '',
            updatedAtMs: Number(item.updatedAtMs) || 0,
          });
        });
        onChange(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return () => {};
  }
}

export async function fetchFirebaseCancelledLessons(): Promise<FirebaseCancelledLessonDoc[] | null> {
  if (!db || isFirebaseReadQuotaExceeded()) return null;
  const path = 'cancelledLessons';
  try {
    const snap = await getDocs(collection(db, 'cancelledLessons'));
    const list: FirebaseCancelledLessonDoc[] = [];
    snap.forEach((d) => {
      const item = d.data() as Record<string, unknown>;
      if (!item) return;
      const prog = item.targetProg === 'en' ? 'en' : item.targetProg === 'tr' ? 'tr' : null;
      const date = typeof item.date === 'string' ? item.date.trim() : '';
      const slotNo = Math.floor(Number(item.slotNo) || 0);
      if (!prog || !date || slotNo < 1 || slotNo > 20) return;
      list.push({
        id: d.id,
        date,
        slotNo,
        targetProg: prog,
        reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '',
        updatedAtMs: Number(item.updatedAtMs) || 0,
      });
    });
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return null;
  }
}

export async function saveFirebaseCancelledLesson(
  item: FirebaseCancelledLessonDoc,
): Promise<boolean> {
  const cleanId = String(item.id || '').trim();
  if (!db || isFirebaseWriteQuotaExceeded() || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const path = `cancelledLessons/${cleanId}`;
  const payload: FirebaseCancelledLessonDoc = {
    id: cleanId,
    date: String(item.date || '').trim().slice(0, 20),
    slotNo: Math.max(1, Math.min(20, Math.floor(Number(item.slotNo) || 1))),
    targetProg: item.targetProg === 'en' ? 'en' : 'tr',
    reason: String(item.reason || '').trim().slice(0, 200),
    updatedAtMs: Math.max(1, Math.floor(Number(item.updatedAtMs) || Date.now())),
  };
  try {
    await setDoc(doc(db, 'cancelledLessons', cleanId), payload);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export async function deleteFirebaseCancelledLesson(id: string): Promise<boolean> {
  const cleanId = String(id || '').trim();
  if (!db || isFirebaseWriteQuotaExceeded() || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const path = `cancelledLessons/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'cancelledLessons', cleanId));
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
    return false;
  }
}

export function subscribeFirebaseStudentDirectory(
  onChange: (data: { customStudents?: Record<string, unknown>; studentDirectory?: Record<string, unknown> }) => void,
): Unsubscribe {
  if (!db || isFirebaseReadQuotaExceeded()) return () => {};
  const path = 'directory/students';
  try {
    return onSnapshot(
      doc(db, 'directory', 'students'),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data() as {
          payload?: string;
          customStudents?: Record<string, unknown>;
          studentDirectory?: Record<string, unknown>;
        };
        let customStudents = d.customStudents;
        let studentDirectory = d.studentDirectory;
        if (typeof d.payload === 'string') {
          try {
            const parsed = JSON.parse(d.payload) as {
              customStudents?: Record<string, unknown>;
              studentDirectory?: Record<string, unknown>;
            };
            if (parsed.customStudents) customStudents = parsed.customStudents;
            if (parsed.studentDirectory) studentDirectory = parsed.studentDirectory;
          } catch {}
        }
        if (customStudents || studentDirectory) {
          onChange({ customStudents, studentDirectory });
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
    return () => {};
  }
}

export async function fetchFirebaseStudentDirectory(): Promise<{
  customStudents?: Record<string, unknown>;
  studentDirectory?: Record<string, unknown>;
  updatedAtMs?: number;
} | null> {
  if (!db || isFirebaseReadQuotaExceeded()) return null;
  const path = 'directory/students';
  try {
    const snap = await getDoc(doc(db, 'directory', 'students'));
    if (!snap.exists()) return null;
    const d = snap.data() as {
      payload?: string;
      customStudents?: Record<string, unknown>;
      studentDirectory?: Record<string, unknown>;
      updatedAtMs?: number;
    };
    let customStudents = d.customStudents;
    let studentDirectory = d.studentDirectory;
    if (typeof d.payload === 'string') {
      try {
        const parsed = JSON.parse(d.payload) as {
          customStudents?: Record<string, unknown>;
          studentDirectory?: Record<string, unknown>;
        };
        if (parsed.customStudents) customStudents = parsed.customStudents;
        if (parsed.studentDirectory) studentDirectory = parsed.studentDirectory;
      } catch {}
    }
    return {
      customStudents,
      studentDirectory,
      updatedAtMs: d.updatedAtMs || 0,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
    return null;
  }
}

export async function saveFirebaseStudentDirectory(
  customStudents: Record<string, unknown>,
  studentDirectory: Record<string, unknown>,
): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded()) return false;
  const path = 'directory/students';
  try {
    const payload = JSON.stringify({ customStudents, studentDirectory });
    await setDoc(doc(db, 'directory', 'students'), {
      updatedAtMs: Date.now(),
      payload,
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export interface FirebaseStudentPrefsRecord {
  cloudKey: string;
  authHash?: string;
  last4?: string;
  myMbuGroup: string;
  myLabGroup: string;
  otherGroupMode: string;
  lang: string;
  updatedAtMs: number;
}

interface CompactStudentPrefsDoc {
  g: '' | 'I' | 'II' | 'III' | 'IV' | 'V';
  l: '' | '1' | '2';
  m: 'd' | 'h';
  p: '' | 'tr' | 'en';
  t: number;
}

const VALID_CLOUD_KEY_RE = /^[a-f0-9]{64}$/;
const VALID_MBU_GROUPS = ['', 'I', 'II', 'III', 'IV', 'V'] as const;
const VALID_LAB_GROUPS = ['', '1', '2'] as const;

type FetchStudentPrefsResult =
  | { ok: true; record: FirebaseStudentPrefsRecord | null; isLegacy: boolean }
  | { ok: false };

const inFlightStudentPrefsReads = new Map<string, Promise<FetchStudentPrefsResult>>();

function decodeFirebaseStudentPrefsDoc(
  cleanKey: string,
  d: Record<string, unknown>,
): { record: FirebaseStudentPrefsRecord; isLegacy: boolean } {
  const isCompact =
    typeof d.g === 'string' ||
    typeof d.l === 'string' ||
    typeof d.m === 'string' ||
    typeof d.p === 'string' ||
    typeof d.t === 'number';
  const hasLegacyKeys =
    'myMbuGroup' in d || 'myLabGroup' in d || 'otherGroupMode' in d || 'updatedAtMs' in d || 'cloudKey' in d;

  if (isCompact && !hasLegacyKeys) {
    const rawG = typeof d.g === 'string' ? d.g : '';
    const rawL = typeof d.l === 'string' ? d.l : '';
    const rawP = typeof d.p === 'string' ? d.p : '';
    return {
      isLegacy: false,
      record: {
        cloudKey: cleanKey,
        myMbuGroup: (VALID_MBU_GROUPS as readonly string[]).includes(rawG) ? rawG : '',
        myLabGroup: (VALID_LAB_GROUPS as readonly string[]).includes(rawL) ? rawL : '',
        otherGroupMode: d.m === 'h' ? 'hide' : 'dim',
        lang: rawP === 'en' ? 'en' : rawP === 'tr' ? 'tr' : '',
        updatedAtMs: Number(d.t) || 0,
      },
    };
  }

  const rawMbu = typeof d.myMbuGroup === 'string' ? d.myMbuGroup : typeof d.g === 'string' ? d.g : '';
  const rawLab = typeof d.myLabGroup === 'string' ? d.myLabGroup : typeof d.l === 'string' ? d.l : '';
  const rawLang = typeof d.lang === 'string' ? d.lang : typeof d.p === 'string' ? d.p : '';
  const rawMode =
    d.otherGroupMode === 'hide' || d.m === 'h' ? 'hide' : 'dim';
  return {
    isLegacy: true,
    record: {
      cloudKey: cleanKey,
      authHash: typeof d.authHash === 'string' ? d.authHash : '',
      last4: typeof d.last4 === 'string' ? d.last4 : '',
      myMbuGroup: (VALID_MBU_GROUPS as readonly string[]).includes(rawMbu) ? rawMbu : '',
      myLabGroup: (VALID_LAB_GROUPS as readonly string[]).includes(rawLab) ? rawLab : '',
      otherGroupMode: rawMode,
      lang: rawLang === 'en' ? 'en' : rawLang === 'tr' ? 'tr' : '',
      updatedAtMs: Number(d.updatedAtMs ?? d.t) || 0,
    },
  };
}

export async function fetchFirebaseStudentPrefs(
  cloudKey: string,
  options?: { bypassQuotaCache?: boolean },
): Promise<FetchStudentPrefsResult> {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!db || !VALID_CLOUD_KEY_RE.test(cleanKey)) {
    return { ok: false };
  }
  if (!options?.bypassQuotaCache && isFirebaseReadQuotaExceeded()) {
    return { ok: false };
  }
  const existing = inFlightStudentPrefsReads.get(cleanKey);
  if (existing) {
    return existing;
  }
  const path = `studentPrefs/${cleanKey}`;
  const req = (async (): Promise<FetchStudentPrefsResult> => {
    try {
      let snap;
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (isOffline) {
        snap = await getDoc(doc(db, 'studentPrefs', cleanKey));
      } else {
        try {
          snap = await getDocFromServer(doc(db, 'studentPrefs', cleanKey));
        } catch (serverErr) {
          if (isFirestoreQuotaError(serverErr)) {
            throw serverErr;
          }
          snap = await getDoc(doc(db, 'studentPrefs', cleanKey));
        }
      }
      // Successful read only clears read-quota state; never clear write-quota lockout
      if (isFirebaseReadQuotaExceeded()) {
        setFirebaseReadQuotaExceeded(false);
      }
      if (!snap.exists()) {
        return { ok: true, record: null, isLegacy: false };
      }
      const d = snap.data() as Record<string, unknown>;
      const decoded = decodeFirebaseStudentPrefsDoc(cleanKey, d);
      return {
        ok: true,
        record: decoded.record,
        isLegacy: decoded.isLegacy,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
      return { ok: false };
    } finally {
      inFlightStudentPrefsReads.delete(cleanKey);
    }
  })();
  inFlightStudentPrefsReads.set(cleanKey, req);
  return req;
}

export async function saveFirebaseStudentPrefs(
  cloudKey: string,
  prefs: FirebaseStudentPrefsRecord,
): Promise<boolean> {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!db || isFirebaseWriteQuotaExceeded() || !VALID_CLOUD_KEY_RE.test(cleanKey)) {
    return false;
  }
  const path = `studentPrefs/${cleanKey}`;
  const gVal = (VALID_MBU_GROUPS as readonly string[]).includes(prefs.myMbuGroup)
    ? (prefs.myMbuGroup as CompactStudentPrefsDoc['g'])
    : '';
  const pVal: CompactStudentPrefsDoc['p'] =
    prefs.lang === 'en' ? 'en' : prefs.lang === 'tr' ? 'tr' : '';
  // Preserve LAB group even while temporarily viewing EN schedule so returning to TR restores it
  const lVal: CompactStudentPrefsDoc['l'] = (VALID_LAB_GROUPS as readonly string[]).includes(prefs.myLabGroup)
    ? (prefs.myLabGroup as CompactStudentPrefsDoc['l'])
    : '';
  const mVal: CompactStudentPrefsDoc['m'] = prefs.otherGroupMode === 'hide' ? 'h' : 'd';
  const tVal = Math.max(1, Math.floor(Number(prefs.updatedAtMs) || Date.now()));

  // Ultra-compact Firestore document (~45 bytes): omits cloudKey (already doc ID), authHash, and last4
  const payload: CompactStudentPrefsDoc = {
    g: gVal,
    l: lVal,
    m: mVal,
    p: pVal,
    t: tVal,
  };
  try {
    await setDoc(doc(db, 'studentPrefs', cleanKey), payload);
    if (isFirebaseWriteQuotaExceeded()) {
      setFirebaseWriteQuotaExceeded(false);
    }
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export function subscribeFirebaseStudentPrefs(
  cloudKey: string,
  onChange: (record: FirebaseStudentPrefsRecord) => void,
): Unsubscribe {
  const cleanKey = String(cloudKey || '').trim().toLowerCase();
  if (!db || isFirebaseReadQuotaExceeded() || !VALID_CLOUD_KEY_RE.test(cleanKey)) {
    return () => {};
  }
  const path = `studentPrefs/${cleanKey}`;
  try {
    return onSnapshot(
      doc(db, 'studentPrefs', cleanKey),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data() as Record<string, unknown>;
        const { record } = decodeFirebaseStudentPrefsDoc(cleanKey, d);
        onChange(record);
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
    return () => {};
  }
}

// ==================== EXAM COUNTDOWNS (CROSS-DEVICE) ====================

export interface FirebaseExamCountdownRecord {
  id: string;
  title: string;
  date: string;
  time: string;
  note: string;
  targetProg: '' | 'tr' | 'en';
  updatedAtMs: number;
}

function normalizeFirebaseExamCountdown(
  docId: string,
  raw: Record<string, unknown>,
): FirebaseExamCountdownRecord | null {
  const id = String(raw.id || docId || '').trim();
  const title = String(raw.title || '').trim().slice(0, 120);
  const date = String(raw.date || '').trim().slice(0, 20);
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !title || date.length < 8) {
    return null;
  }
  const progRaw = String(raw.targetProg || '').trim().toLowerCase();
  const targetProg: '' | 'tr' | 'en' = progRaw === 'en' ? 'en' : progRaw === 'tr' ? 'tr' : '';
  return {
    id,
    title,
    date,
    time: String(raw.time || '').trim().slice(0, 32),
    note: String(raw.note || '').trim().slice(0, 240),
    targetProg,
    updatedAtMs: Math.max(0, Number(raw.updatedAtMs) || 0),
  };
}

export async function fetchFirebaseExamCountdowns(): Promise<FirebaseExamCountdownRecord[] | null> {
  if (!db || isFirebaseReadQuotaExceeded()) return null;
  const path = 'examCountdowns';
  try {
    const snap = await getDocs(collection(db, 'examCountdowns'));
    const list: FirebaseExamCountdownRecord[] = [];
    snap.forEach((d) => {
      const rec = normalizeFirebaseExamCountdown(d.id, (d.data() || {}) as Record<string, unknown>);
      if (rec) list.push(rec);
    });
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return null;
  }
}

export function subscribeFirebaseExamCountdowns(
  onChange: (items: FirebaseExamCountdownRecord[]) => void,
): Unsubscribe {
  if (!db || isFirebaseReadQuotaExceeded()) return () => {};
  const path = 'examCountdowns';
  try {
    return onSnapshot(
      collection(db, 'examCountdowns'),
      (snap) => {
        const list: FirebaseExamCountdownRecord[] = [];
        snap.forEach((d) => {
          const rec = normalizeFirebaseExamCountdown(d.id, (d.data() || {}) as Record<string, unknown>);
          if (rec) list.push(rec);
        });
        onChange(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return () => {};
  }
}

export async function saveFirebaseExamCountdown(
  item: FirebaseExamCountdownRecord,
): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded()) return false;
  const rec = normalizeFirebaseExamCountdown(item.id, item as unknown as Record<string, unknown>);
  if (!rec) return false;
  const path = `examCountdowns/${rec.id}`;
  try {
    await setDoc(doc(db, 'examCountdowns', rec.id), {
      id: rec.id,
      title: rec.title,
      date: rec.date,
      time: rec.time,
      note: rec.note,
      targetProg: rec.targetProg,
      updatedAtMs: Math.max(1, Math.floor(rec.updatedAtMs || Date.now())),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export async function deleteFirebaseExamCountdown(id: string): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded() || !id) return false;
  const cleanId = String(id).trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const path = `examCountdowns/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'examCountdowns', cleanId));
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
    return false;
  }
}

// =========================================================================
// LESSON MATERIALS & CHUNKED PDF STORAGE (GitHub Pages + Multi-Device Sync)
// =========================================================================
export const FIREBASE_PDF_CHUNK_BYTES = 450_000; // ~600 KB base64 per doc (< 1 MiB Firestore limit)
export const MAX_FIREBASE_PDF_BYTES = 25 * 1024 * 1024; // 25 MB (<= 59 chunks)

export interface FirebaseLessonMaterialRecord {
  id: string;
  date: string;
  slotNo: number;
  targetProg: '' | 'tr' | 'en';
  title: string;
  sourceType: 'chunks' | 'url' | 'file' | 'server';
  pdfUrl: string;
  pdfName: string;
  pdfData?: string;
  chunkCount: number;
  fileSize: number;
  createdAtMs: number;
  updatedAtMs: number;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let str = '';
    for (let j = 0; j < slice.length; j += 1) {
      str += String.fromCharCode(slice[j]);
    }
    parts.push(str);
  }
  return btoa(parts.join(''));
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function normalizeFirebaseLessonMaterial(
  id: string,
  data: Record<string, unknown>,
): FirebaseLessonMaterialRecord | null {
  const cleanId = String(data.id || id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return null;
  const cleanDate = String(data.date || '').trim().slice(0, 20);
  const cleanTitle = String(data.title || '').trim().slice(0, 140);
  if (cleanDate.length < 8 || !cleanTitle) return null;

  const slotNo = Math.max(1, Math.min(20, Math.round(Number(data.slotNo) || 1)));
  const rawProg = String(data.targetProg || '').trim().toLowerCase();
  const targetProg: '' | 'tr' | 'en' = rawProg === 'en' ? 'en' : rawProg === 'tr' ? 'tr' : '';
  const rawType = String(data.sourceType || '').trim();
  const chunkCount = Math.max(0, Math.min(80, Math.round(Number(data.chunkCount) || 0)));
  const pdfUrl = String(data.pdfUrl || '').trim().slice(0, 2048);
  const pdfName = String(data.pdfName || '').trim().slice(0, 200);
  const pdfData = typeof data.pdfData === 'string' && data.pdfData.length > 0 && data.pdfData.length <= 800_000
    ? data.pdfData
    : undefined;
  const sourceType: 'chunks' | 'url' | 'file' | 'server' =
    rawType === 'chunks' || chunkCount > 0
      ? 'chunks'
      : rawType === 'server'
        ? 'server'
        : rawType === 'file' || (pdfData && !pdfUrl)
          ? 'file'
          : 'url';
  const fileSize = Math.max(0, Math.min(300_000_000, Math.round(Number(data.fileSize) || 0)));
  const updatedAtMs = Math.max(0, Math.floor(Number(data.updatedAtMs) || 0));
  const createdAtMs = Math.max(0, Math.floor(Number(data.createdAtMs) || updatedAtMs));

  return {
    id: cleanId,
    date: cleanDate,
    slotNo,
    targetProg,
    title: cleanTitle,
    sourceType,
    pdfUrl,
    pdfName,
    ...(pdfData ? { pdfData } : {}),
    chunkCount,
    fileSize,
    createdAtMs,
    updatedAtMs,
  };
}

export async function fetchFirebaseLessonMaterials(): Promise<FirebaseLessonMaterialRecord[] | null> {
  if (!db || isFirebaseReadQuotaExceeded()) return null;
  const path = 'lessonMaterials';
  try {
    const snap = await getDocs(collection(db, 'lessonMaterials'));
    const list: FirebaseLessonMaterialRecord[] = [];
    snap.forEach((d) => {
      const rec = normalizeFirebaseLessonMaterial(d.id, (d.data() || {}) as Record<string, unknown>);
      if (rec) list.push(rec);
    });
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return null;
  }
}

export function subscribeFirebaseLessonMaterials(
  onChange: (items: FirebaseLessonMaterialRecord[]) => void,
): Unsubscribe {
  if (!db || isFirebaseReadQuotaExceeded()) return () => {};
  const path = 'lessonMaterials';
  try {
    return onSnapshot(
      collection(db, 'lessonMaterials'),
      (snap) => {
        const list: FirebaseLessonMaterialRecord[] = [];
        snap.forEach((d) => {
          const rec = normalizeFirebaseLessonMaterial(d.id, (d.data() || {}) as Record<string, unknown>);
          if (rec) list.push(rec);
        });
        onChange(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, path);
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return () => {};
  }
}

export async function saveFirebaseLessonMaterial(
  item: FirebaseLessonMaterialRecord,
): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded()) return false;
  const rec = normalizeFirebaseLessonMaterial(item.id, item as unknown as Record<string, unknown>);
  if (!rec) return false;
  const path = `lessonMaterials/${rec.id}`;
  try {
    const payload: Record<string, unknown> = {
      id: rec.id,
      date: rec.date,
      slotNo: rec.slotNo,
      targetProg: rec.targetProg,
      title: rec.title,
      sourceType: rec.sourceType,
      pdfUrl: rec.pdfUrl,
      pdfName: rec.pdfName,
      chunkCount: rec.chunkCount,
      fileSize: rec.fileSize,
      createdAtMs: Math.max(1, Math.floor(rec.createdAtMs || Date.now())),
      updatedAtMs: Math.max(1, Math.floor(rec.updatedAtMs || Date.now())),
    };
    if (rec.pdfData && rec.pdfData.length <= 800_000) {
      payload.pdfData = rec.pdfData;
    }
    await setDoc(doc(db, 'lessonMaterials', rec.id), payload);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return false;
  }
}

export async function deleteFirebasePdfChunks(materialId: string): Promise<void> {
  if (!db || isFirebaseWriteQuotaExceeded()) return;
  const cleanId = String(materialId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return;
  try {
    const snap = await getDocs(collection(db, 'lessonMaterials', cleanId, 'chunks'));
    const docs = snap.docs;
    const BATCH = 8;
    for (let i = 0; i < docs.length; i += BATCH) {
      await Promise.all(
        docs.slice(i, i + BATCH).map((d) => deleteDoc(d.ref).catch(() => {})),
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `lessonMaterials/${cleanId}/chunks`);
  }
}

export async function deleteFirebaseLessonMaterial(id: string): Promise<boolean> {
  if (!db || isFirebaseWriteQuotaExceeded() || !id) return false;
  const cleanId = String(id).trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;
  const path = `lessonMaterials/${cleanId}`;
  try {
    await deleteFirebasePdfChunks(cleanId);
    await deleteDoc(doc(db, 'lessonMaterials', cleanId));
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
    return false;
  }
}

export async function uploadFirebasePdfChunks(
  materialId: string,
  file: File,
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void,
): Promise<{ chunkCount: number }> {
  if (!db) {
    throw new Error('FIREBASE_NOT_INITIALIZED');
  }
  if (isFirebaseWriteQuotaExceeded()) {
    throw new Error('FIREBASE_QUOTA_EXCEEDED');
  }
  const cleanId = String(materialId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
    throw new Error('INVALID_MATERIAL_ID');
  }
  if (file.size > MAX_FIREBASE_PDF_BYTES) {
    throw new Error('FILE_TOO_LARGE_STATIC');
  }

  const totalChunks = Math.max(1, Math.ceil(file.size / FIREBASE_PDF_CHUNK_BYTES));
  if (totalChunks > 80) {
    throw new Error('FILE_TOO_LARGE_STATIC');
  }

  const rawBuf = await file.arrayBuffer();
  const fullBytes = new Uint8Array(rawBuf);
  const now = Date.now();
  let uploadedBytes = 0;
  const CONCURRENCY = 4;

  const writeOneChunk = async (idx: number) => {
    const start = idx * FIREBASE_PDF_CHUNK_BYTES;
    const end = Math.min(fullBytes.length, start + FIREBASE_PDF_CHUNK_BYTES);
    const slice = fullBytes.subarray(start, end);
    const b64 = uint8ToBase64(slice);
    const chunkId = String(idx).padStart(4, '0');
    const path = `lessonMaterials/${cleanId}/chunks/${chunkId}`;
    try {
      await setDoc(doc(db!, 'lessonMaterials', cleanId, 'chunks', chunkId), {
        index: idx,
        data: b64,
        updatedAtMs: now,
      });
      uploadedBytes += slice.length;
      const pct = Math.min(96, Math.max(8, Math.round((uploadedBytes / Math.max(1, file.size)) * 92) + 4));
      onProgress?.(pct, uploadedBytes, file.size);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
      throw err;
    }
  };

  for (let i = 0; i < totalChunks; i += CONCURRENCY) {
    const batch: Promise<void>[] = [];
    for (let j = i; j < Math.min(totalChunks, i + CONCURRENCY); j += 1) {
      batch.push(writeOneChunk(j));
    }
    await Promise.all(batch);
  }

  onProgress?.(100, file.size, file.size);
  return { chunkCount: totalChunks };
}

export async function downloadFirebasePdfChunks(
  materialId: string,
  expectedChunkCount?: number,
  onProgress?: (percent: number, loadedChunks: number, totalChunks: number) => void,
): Promise<Blob | null> {
  if (!db || isFirebaseReadQuotaExceeded()) return null;
  const cleanId = String(materialId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return null;

  try {
    const count = Math.max(0, Math.min(80, Math.round(Number(expectedChunkCount) || 0)));
    if (count > 0) {
      const parts: (Uint8Array | null)[] = new Array(count).fill(null);
      let loaded = 0;
      const CONCURRENCY = 4;

      const fetchOne = async (idx: number) => {
        const chunkId = String(idx).padStart(4, '0');
        const snap = await getDoc(doc(db!, 'lessonMaterials', cleanId, 'chunks', chunkId));
        if (!snap.exists()) {
          throw new Error(`MISSING_CHUNK_${chunkId}`);
        }
        const data = (snap.data() || {}) as Record<string, unknown>;
        const b64 = typeof data.data === 'string' ? data.data : '';
        if (!b64) {
          throw new Error(`EMPTY_CHUNK_${chunkId}`);
        }
        parts[idx] = base64ToUint8(b64);
        loaded += 1;
        const pct = Math.min(99, Math.max(5, Math.round((loaded / count) * 100)));
        onProgress?.(pct, loaded, count);
      };

      for (let i = 0; i < count; i += CONCURRENCY) {
        const batch: Promise<void>[] = [];
        for (let j = i; j < Math.min(count, i + CONCURRENCY); j += 1) {
          batch.push(fetchOne(j));
        }
        await Promise.all(batch);
      }

      const validParts = parts.filter((p): p is Uint8Array => p !== null);
      if (validParts.length !== count) return null;
      onProgress?.(100, count, count);
      return new Blob(validParts as BlobPart[], { type: 'application/pdf' });
    }

    const snap = await getDocs(collection(db, 'lessonMaterials', cleanId, 'chunks'));
    if (snap.empty) return null;
    const items: Array<{ index: number; data: string }> = [];
    snap.forEach((d) => {
      const raw = (d.data() || {}) as Record<string, unknown>;
      const b64 = typeof raw.data === 'string' ? raw.data : '';
      if (b64) {
        items.push({ index: Number(raw.index) || 0, data: b64 });
      }
    });
    if (items.length === 0) return null;
    items.sort((a, b) => a.index - b.index);
    const parts = items.map((it) => base64ToUint8(it.data));
    onProgress?.(100, parts.length, parts.length);
    return new Blob(parts as BlobPart[], { type: 'application/pdf' });
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `lessonMaterials/${cleanId}/chunks`);
    return null;
  }
}

