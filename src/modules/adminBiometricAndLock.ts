import { getBridge } from './bridge.ts';

export type AdminLockTimeoutMinutes = 0 | 5 | 15 | 30;
export type AdminLockReason = 'timeout' | 'manual' | 'none';

export interface BiometricPasskeyMeta {
  credentialIdB64: string;
  studentHash: string;
  role: 'admin' | 'program-admin';
  maskedLast4: string;
  name: string;
  group: string;
  prog: 'tr' | 'en';
  cloudKey: string;
  rpId: string;
  deviceLabel: string;
  createdAtMs: number;
  publicKeySpkiB64?: string;
  alg?: number;
}

interface BiometricVaultPayload {
  writeSecret: string;
  programAdminPwdSig?: string;
  studentHash: string;
  role: 'admin' | 'program-admin';
  createdAtMs: number;
}

interface StoredVaultRecord {
  id: string;
  aesKey: CryptoKey;
  ivB64: string;
  cipherB64: string;
  updatedAtMs: number;
}

export interface BiometricAuthResult {
  ok: boolean;
  error?: string;
  payload?: BiometricVaultPayload;
  meta?: BiometricPasskeyMeta;
}

const DB_NAME = 'inonu_tip_biometric_db_v1';
const STORE_NAME = 'vault';
const VAULT_RECORD_KEY = 'admin_passkey';

const LS_BIO_META = 'inonu_tip_biometric_meta_v1';
const LS_LOCK_MINUTES = 'inonu_tip_admin_lock_minutes_v1';
const LS_LAST_ACTIVITY = 'inonu_tip_admin_last_activity_v1';
const LS_LOCKED_FLAG = 'inonu_tip_admin_locked_v1';
const LS_LOCK_REASON = 'inonu_tip_admin_lock_reason_v1';
const AUTH_SESSION_LS_KEY = 'inonu_tip_d1_ios_v3_authSession';

let initialized = false;
let countdownTimerId: number | null = null;
let lastActivityWriteMs = 0;
let lastActivityMemMs = 0;
let uiSyncIntervalBound = false;

// ==================== BASE64URL & BYTES HELPERS ====================
function toB64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromB64Url(b64url: string): Uint8Array {
  const clean = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/** Convert DER-encoded ECDSA P-256 signature to raw 64-byte IEEE P1363 (r || s) for WebCrypto verify */
function derEcdsaToP1363(der: Uint8Array, coordSize = 32): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if (der[1] & 0x80) {
    const lenBytes = der[1] & 0x7f;
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > der.length) return null;
    offset = 2 + lenBytes;
  }
  if (der[offset] !== 0x02) return null;
  const rLen = der[offset + 1];
  const rStart = offset + 2;
  const rEnd = rStart + rLen;
  if (rEnd >= der.length || der[rEnd] !== 0x02) return null;
  const sLen = der[rEnd + 1];
  const sStart = rEnd + 2;
  const sEnd = sStart + sLen;
  if (sEnd > der.length) return null;

  const out = new Uint8Array(coordSize * 2);
  const copyTrimmed = (src: Uint8Array, destOffset: number) => {
    let i = 0;
    while (i < src.length - 1 && src[i] === 0x00) i += 1;
    const trimmed = src.subarray(i);
    if (trimmed.length > coordSize) return false;
    out.set(trimmed, destOffset + (coordSize - trimmed.length));
    return true;
  };
  if (!copyTrimmed(der.subarray(rStart, rEnd), 0)) return null;
  if (!copyTrimmed(der.subarray(sStart, sEnd), coordSize)) return null;
  return out;
}

function getLang(): 'tr' | 'en' {
  return getBridge()?.getState().lang === 'en' ? 'en' : 'tr';
}

function detectCompactDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/iPhone/i.test(ua)) return 'iPhone (FaceID / TouchID)';
  if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)) {
    return 'iPad (FaceID / TouchID)';
  }
  if (/Android/i.test(ua)) return 'Android (Parmak İzi / Yüz)';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac (Touch ID)';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  return 'Bu Cihaz';
}

// ==================== INDEXEDDB NON-EXPORTABLE VAULT ====================
function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function readVaultRecord(): Promise<StoredVaultRecord | null> {
  try {
    const db = await openVaultDb();
    return await new Promise<StoredVaultRecord | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(VAULT_RECORD_KEY);
      req.onsuccess = () => {
        db.close();
        const val = req.result as StoredVaultRecord | undefined;
        resolve(val && val.aesKey && val.ivB64 && val.cipherB64 ? val : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

async function writeVaultRecord(payload: BiometricVaultPayload): Promise<boolean> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return false;
  try {
    const existing = await readVaultRecord().catch(() => null);
    const aesKey =
      existing?.aesKey ||
      (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toExactArrayBuffer(iv) },
      aesKey,
      toExactArrayBuffer(encoded)
    );

    const record: StoredVaultRecord = {
      id: VAULT_RECORD_KEY,
      aesKey,
      ivB64: toB64Url(iv),
      cipherB64: toB64Url(cipherBuf),
      updatedAtMs: Date.now(),
    };
    const db = await openVaultDb();
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    return false;
  }
}

async function decryptVaultRecord(): Promise<BiometricVaultPayload | null> {
  try {
    const rec = await readVaultRecord();
    if (!rec) return null;
    const iv = fromB64Url(rec.ivB64);
    const cipher = fromB64Url(rec.cipherB64);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toExactArrayBuffer(iv) },
      rec.aesKey,
      toExactArrayBuffer(cipher)
    );
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(plainBuf)) as BiometricVaultPayload;
    if (!parsed || typeof parsed.writeSecret !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.writeSecret)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function clearVaultRecord(): Promise<void> {
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(VAULT_RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore cleanup errors
  }
}

// ==================== METADATA STORE ====================
export function getBiometricMeta(): BiometricPasskeyMeta | null {
  try {
    const raw = localStorage.getItem(LS_BIO_META);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BiometricPasskeyMeta;
    if (!parsed || typeof parsed.credentialIdB64 !== 'string' || typeof parsed.studentHash !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveBiometricMeta(meta: BiometricPasskeyMeta | null): void {
  try {
    if (!meta) {
      localStorage.removeItem(LS_BIO_META);
    } else {
      localStorage.setItem(LS_BIO_META, JSON.stringify(meta));
    }
  } catch {
    // ignore storage quota
  }
}

export function isWebAuthnSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    window.isSecureContext &&
      typeof window.PublicKeyCredential !== 'undefined' &&
      navigator.credentials &&
      typeof navigator.credentials.create === 'function' &&
      typeof navigator.credentials.get === 'function'
  );
}

export async function isPlatformBiometricAvailable(): Promise<boolean> {
  if (!isWebAuthnSupported()) return false;
  try {
    const fn = window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable;
    if (typeof fn === 'function') {
      return await fn.call(window.PublicKeyCredential);
    }
    return true;
  } catch {
    return false;
  }
}

function isSameRpOrigin(meta: BiometricPasskeyMeta | null): boolean {
  if (!meta) return false;
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  return Boolean(host && meta.rpId === host);
}

export function hasRegisteredBiometricForHash(studentHash?: string): boolean {
  const meta = getBiometricMeta();
  if (!meta || !isSameRpOrigin(meta) || !isWebAuthnSupported()) return false;
  if (studentHash) {
    return meta.studentHash.toLowerCase() === studentHash.trim().toLowerCase();
  }
  return true;
}

// ==================== WEBAUTHN REGISTER & AUTHENTICATE ====================
export async function registerAdminBiometric(input: {
  studentHash: string;
  role: 'admin' | 'program-admin';
  maskedLast4: string;
  name: string;
  group: string;
  prog: 'tr' | 'en';
  cloudKey: string;
  writeSecret: string;
  programAdminPwdSig?: string;
}): Promise<{ ok: boolean; error?: string; meta?: BiometricPasskeyMeta }> {
  if (!isWebAuthnSupported()) {
    return { ok: false, error: 'unsupported' };
  }
  const cleanSecret = String(input.writeSecret || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanSecret)) {
    return { ok: false, error: 'missing_secret' };
  }

  const rpId = window.location.hostname;
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userIdBytes = new TextEncoder().encode(input.studentHash.slice(0, 32) || 'inonu-admin').slice(0, 32);
  const displayTitle =
    input.role === 'admin'
      ? `Yönetici (••••${input.maskedLast4 || '2038'})`
      : `Admin (••••${input.maskedLast4 || '••••'})`;

  try {
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: toExactArrayBuffer(challenge),
        rp: {
          name: 'İnönü Tıp Dönem I',
          id: rpId,
        },
        user: {
          id: toExactArrayBuffer(userIdBytes),
          name: `inonu-tip-${input.role}-${input.maskedLast4 || 'admin'}`,
          displayName: displayTitle,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 }, // ES256 (FaceID / TouchID / Android Keystore)
          { type: 'public-key', alg: -257 }, // RS256 fallback
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'preferred',
          userVerification: 'required',
        },
        timeout: 60000,
        attestation: 'none',
      },
    })) as PublicKeyCredential | null;

    if (!credential || !credential.rawId) {
      return { ok: false, error: 'cancelled' };
    }

    const resp = credential.response as AuthenticatorAttestationResponse & {
      getPublicKey?: () => ArrayBuffer | null;
      getPublicKeyAlgorithm?: () => number;
    };

    let publicKeySpkiB64: string | undefined;
    let alg: number | undefined;
    try {
      const spki = typeof resp.getPublicKey === 'function' ? resp.getPublicKey() : null;
      if (spki) {
        publicKeySpkiB64 = toB64Url(spki);
        alg = typeof resp.getPublicKeyAlgorithm === 'function' ? resp.getPublicKeyAlgorithm() : -7;
      }
    } catch {
      // Optional on older Safari/WebViews
    }

    const vaultSaved = await writeVaultRecord({
      writeSecret: cleanSecret,
      programAdminPwdSig: input.programAdminPwdSig || '',
      studentHash: input.studentHash,
      role: input.role,
      createdAtMs: Date.now(),
    });
    if (!vaultSaved) {
      return { ok: false, error: 'vault_write_failed' };
    }

    const meta: BiometricPasskeyMeta = {
      credentialIdB64: toB64Url(credential.rawId),
      studentHash: input.studentHash,
      role: input.role,
      maskedLast4: input.maskedLast4,
      name: input.name,
      group: input.group,
      prog: input.prog,
      cloudKey: input.cloudKey,
      rpId,
      deviceLabel: detectCompactDeviceLabel(),
      createdAtMs: Date.now(),
      ...(publicKeySpkiB64 ? { publicKeySpkiB64, alg } : {}),
    };
    saveBiometricMeta(meta);
    syncBiometricSettingsUI();
    syncAuthBiometricButtonsUI();
    return { ok: true, meta };
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'AbortError') {
      return { ok: false, error: 'cancelled' };
    }
    if (name === 'SecurityError') {
      return { ok: false, error: 'security_context' };
    }
    return { ok: false, error: err instanceof Error ? err.message : 'failed' };
  }
}

export async function authenticateWithAdminBiometric(expectedStudentHash?: string): Promise<BiometricAuthResult> {
  if (!isWebAuthnSupported()) {
    return { ok: false, error: 'unsupported' };
  }
  const meta = getBiometricMeta();
  if (!meta) {
    return { ok: false, error: 'not_registered' };
  }
  if (!isSameRpOrigin(meta)) {
    return { ok: false, error: 'rp_mismatch' };
  }
  if (expectedStudentHash && meta.studentHash.toLowerCase() !== expectedStudentHash.trim().toLowerCase()) {
    return { ok: false, error: 'hash_mismatch' };
  }

  const vaultCheck = await readVaultRecord();
  if (!vaultCheck) {
    return { ok: false, error: 'vault_missing' };
  }

  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const expectedChallengeB64 = toB64Url(challenge);
  const credRawId = fromB64Url(meta.credentialIdB64);

  try {
    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: toExactArrayBuffer(challenge),
        rpId: meta.rpId,
        allowCredentials: [
          {
            id: toExactArrayBuffer(credRawId),
            type: 'public-key',
            transports: ['internal', 'hybrid'],
          },
        ],
        userVerification: 'required',
        timeout: 60000,
      },
    })) as PublicKeyCredential | null;

    if (!assertion || !assertion.response) {
      return { ok: false, error: 'cancelled' };
    }

    // 1) Verify credential ID matches stored record
    const returnedIdBytes = new Uint8Array(assertion.rawId);
    if (!constantTimeEqual(returnedIdBytes, credRawId)) {
      return { ok: false, error: 'cred_mismatch' };
    }

    const resp = assertion.response as AuthenticatorAssertionResponse;

    // 2) Verify clientDataJSON type, origin, and fresh random challenge
    const clientDataText = new TextDecoder('utf-8').decode(resp.clientDataJSON);
    const clientData = JSON.parse(clientDataText) as {
      type?: string;
      challenge?: string;
      origin?: string;
    };
    if (
      clientData.type !== 'webauthn.get' ||
      clientData.origin !== window.location.origin ||
      clientData.challenge !== expectedChallengeB64
    ) {
      return { ok: false, error: 'client_data_invalid' };
    }

    // 3) Verify authenticatorData rpIdHash + UP (0x01) + UV (0x04) flags
    const authData = new Uint8Array(resp.authenticatorData);
    if (authData.length < 37) {
      return { ok: false, error: 'auth_data_invalid' };
    }
    const rpIdDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toExactArrayBuffer(new TextEncoder().encode(meta.rpId)))
    );
    if (!constantTimeEqual(authData.subarray(0, 32), rpIdDigest)) {
      return { ok: false, error: 'rpid_mismatch' };
    }
    const flags = authData[32];
    const userPresent = (flags & 0x01) !== 0;
    const userVerified = (flags & 0x04) !== 0;
    if (!userPresent || !userVerified) {
      return { ok: false, error: 'uv_required' };
    }

    // 4) Cryptographically verify assertion signature when SPKI public key is available
    if (meta.publicKeySpkiB64 && typeof crypto !== 'undefined' && crypto.subtle) {
      const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', resp.clientDataJSON));
      const signedPayload = new Uint8Array(authData.length + clientDataHash.length);
      signedPayload.set(authData, 0);
      signedPayload.set(clientDataHash, authData.length);

      const spkiBytes = fromB64Url(meta.publicKeySpkiB64);
      const rawSig = new Uint8Array(resp.signature);
      if (meta.alg === -257) {
        const key = await crypto.subtle.importKey(
          'spki',
          toExactArrayBuffer(spkiBytes),
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['verify']
        );
        const sigOk = await crypto.subtle.verify(
          'RSASSA-PKCS1-v1_5',
          key,
          toExactArrayBuffer(rawSig),
          toExactArrayBuffer(signedPayload)
        );
        if (!sigOk) return { ok: false, error: 'signature_invalid' };
      } else {
        const key = await crypto.subtle.importKey(
          'spki',
          toExactArrayBuffer(spkiBytes),
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
        const p1363Sig = derEcdsaToP1363(rawSig, 32) || rawSig;
        const sigOk = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          key,
          toExactArrayBuffer(p1363Sig),
          toExactArrayBuffer(signedPayload)
        );
        if (!sigOk) return { ok: false, error: 'signature_invalid' };
      }
    }

    // 5) Unwrap the non-exportable AES-GCM vault
    const payload = await decryptVaultRecord();
    if (!payload) {
      return { ok: false, error: 'vault_corrupt' };
    }
    return { ok: true, payload, meta };
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'AbortError') {
      return { ok: false, error: 'cancelled' };
    }
    return { ok: false, error: err instanceof Error ? err.message : 'failed' };
  }
}

export async function removeAdminBiometric(): Promise<void> {
  saveBiometricMeta(null);
  await clearVaultRecord();
  syncBiometricSettingsUI();
  syncAuthBiometricButtonsUI();
  syncLockOverlayBiometricUI();
}

export async function syncBiometricSecretOnPasswordUpdate(
  studentHash: string,
  newWriteSecret: string,
  programAdminPwdSig?: string
): Promise<void> {
  const meta = getBiometricMeta();
  if (!meta || meta.studentHash.toLowerCase() !== studentHash.toLowerCase()) return;
  const cleanSecret = String(newWriteSecret || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanSecret)) return;
  await writeVaultRecord({
    writeSecret: cleanSecret,
    programAdminPwdSig: programAdminPwdSig || '',
    studentHash: meta.studentHash,
    role: meta.role,
    createdAtMs: Date.now(),
  });
}

// ==================== 15-MINUTE AUTO-LOCK & COUNTDOWN ====================
export function getAdminLockTimeoutMinutes(): AdminLockTimeoutMinutes {
  try {
    const raw = localStorage.getItem(LS_LOCK_MINUTES);
    if (raw === null) return 15;
    const n = Number(raw);
    if (n === 0 || n === 5 || n === 15 || n === 30) return n;
  } catch {
    // ignore
  }
  return 15;
}

export function setAdminLockTimeoutMinutes(minutes: AdminLockTimeoutMinutes): void {
  const val: AdminLockTimeoutMinutes = minutes === 0 || minutes === 5 || minutes === 30 ? minutes : 15;
  try {
    localStorage.setItem(LS_LOCK_MINUTES, String(val));
  } catch {
    // ignore
  }
  if (val === 0) {
    // If disabled while unlocked, keep active; if locked, user still unlocks manually
  } else {
    recordAdminActivity(true);
  }
  syncBiometricSettingsUI();
  syncCountdownUI();
}

export function isAdminSessionLockedFlag(): boolean {
  try {
    return localStorage.getItem(LS_LOCKED_FLAG) === '1';
  } catch {
    return false;
  }
}

export function getAdminLockReason(): AdminLockReason {
  try {
    const r = localStorage.getItem(LS_LOCK_REASON);
    if (r === 'timeout' || r === 'manual') return r;
  } catch {
    // ignore
  }
  return 'none';
}

function readStoredLastActivityMs(): number {
  if (lastActivityMemMs > 0) return lastActivityMemMs;
  try {
    const n = Number(localStorage.getItem(LS_LAST_ACTIVITY) || 0);
    if (Number.isFinite(n) && n > 0) {
      lastActivityMemMs = n;
      return n;
    }
  } catch {
    // ignore
  }
  return 0;
}

export function recordAdminActivity(force = false): void {
  const bridge = getBridge();
  const ses = bridge?.getSession();
  if (!ses || (!ses.isAdmin && !ses.isProgramAdmin)) return;
  if (isAdminSessionLockedFlag()) return;

  const now = Date.now();
  lastActivityMemMs = now;
  if (force || now - lastActivityWriteMs >= 2000) {
    lastActivityWriteMs = now;
    try {
      localStorage.setItem(LS_LAST_ACTIVITY, String(now));
    } catch {
      // ignore
    }
  }
  if (force) syncCountdownUI();
}

export function getAdminLockRemainingMs(): number {
  const timeoutMin = getAdminLockTimeoutMinutes();
  if (timeoutMin <= 0) return Number.POSITIVE_INFINITY;
  const timeoutMs = timeoutMin * 60 * 1000;
  const lastMs = readStoredLastActivityMs();
  if (!lastMs) return timeoutMs;
  return Math.max(0, timeoutMs - (Date.now() - lastMs));
}

function readRawAuthSession(): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeRawAuthSession(nextObj: Record<string, any>): void {
  try {
    localStorage.setItem(AUTH_SESSION_LS_KEY, JSON.stringify(nextObj));
  } catch {
    // ignore
  }
}

export function lockAdminSession(reason: 'timeout' | 'manual' = 'manual'): void {
  const saved = readRawAuthSession();
  const bridge = getBridge();
  const curSes = bridge?.getSession();
  const isAlreadyLocked = isAdminSessionLockedFlag();
  if (!saved && !curSes) return;

  const lockedRole: 'admin' | 'program-admin' =
    saved?.isAdmin || curSes?.isAdmin || saved?.lockedAdminRole === 'admin' ? 'admin' : 'program-admin';
  const hasPrivilegedSession = Boolean(
    saved?.isAdmin || saved?.programAdminVerified || saved?.lockedAdminRole || curSes?.isAdmin || curSes?.isProgramAdmin
  );
  if (!hasPrivilegedSession) return;

  try {
    localStorage.setItem(LS_LOCKED_FLAG, '1');
    localStorage.setItem(LS_LOCK_REASON, reason);
  } catch {
    // ignore
  }

  // Wipe secret from active memory and persisted authSession while locked
  try {
    window.__INONU_AUTH__?.clearAdminWriteSecret?.();
  } catch {
    // ignore
  }

  if (saved) {
    writeRawAuthSession({
      ...saved,
      adminSecret: '',
      programAdminVerified: false,
      adminLocked: true,
      lockedAdminRole: lockedRole,
    });
  }

  if (!isAlreadyLocked) {
    const isEn = getLang() === 'en';
    bridge?.triggerHaptic('warning');
    bridge?.showToast(
      reason === 'timeout'
        ? isEn
          ? 'Admin access auto-locked after inactivity.'
          : 'İşlem yapılmadığı için yönetici yetkisi otomatik kilitlendi.'
        : isEn
          ? 'Admin session locked.'
          : 'Yönetici oturumu kilitlendi.'
    );
  }

  try {
    window.dispatchEvent(new CustomEvent('inonu-admin-lock-changed', { detail: { locked: true, reason } }));
  } catch {
    // ignore
  }
  syncCountdownUI();
  syncLockOverlayUI();
}

export function unlockAdminSessionWithVerifiedData(opts: {
  role: 'admin' | 'program-admin';
  writeSecret: string;
  programAdminPwdSig?: string;
}): boolean {
  const cleanSecret = String(opts.writeSecret || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanSecret)) return false;

  const saved = readRawAuthSession();
  if (!saved) return false;

  const nextSession: Record<string, any> = {
    ...saved,
    adminLocked: false,
    adminSecret: cleanSecret,
    isAdmin: opts.role === 'admin',
    at: saved.at || Date.now(),
  };
  if (opts.role === 'program-admin') {
    nextSession.programAdminVerified = true;
    if (opts.programAdminPwdSig) {
      nextSession.programAdminPwdSig = opts.programAdminPwdSig;
    }
  }
  delete nextSession.lockedAdminRole;
  writeRawAuthSession(nextSession);

  try {
    localStorage.setItem(LS_LOCKED_FLAG, '0');
    localStorage.setItem(LS_LOCK_REASON, 'none');
    const now = Date.now();
    lastActivityMemMs = now;
    lastActivityWriteMs = now;
    localStorage.setItem(LS_LAST_ACTIVITY, String(now));
  } catch {
    // ignore
  }

  try {
    window.__INONU_AUTH__?.setAdminWriteSecret?.(cleanSecret);
  } catch {
    // ignore
  }

  try {
    window.dispatchEvent(new CustomEvent('inonu-admin-lock-changed', { detail: { locked: false, reason: 'unlocked' } }));
  } catch {
    // ignore
  }

  syncCountdownUI();
  syncLockOverlayUI();
  syncBiometricSettingsUI();
  return true;
}

export function clearAdminLockOnLogout(): void {
  lastActivityMemMs = 0;
  lastActivityWriteMs = 0;
  try {
    localStorage.removeItem(LS_LOCKED_FLAG);
    localStorage.removeItem(LS_LOCK_REASON);
    localStorage.removeItem(LS_LAST_ACTIVITY);
  } catch {
    // ignore
  }
  syncCountdownUI();
  syncLockOverlayUI();
  syncAuthBiometricButtonsUI();
}

export function startFreshUnlockedAdminTimer(): void {
  const now = Date.now();
  lastActivityMemMs = now;
  lastActivityWriteMs = now;
  try {
    localStorage.setItem(LS_LOCKED_FLAG, '0');
    localStorage.setItem(LS_LOCK_REASON, 'none');
    localStorage.setItem(LS_LAST_ACTIVITY, String(now));
  } catch {
    // ignore
  }
  syncCountdownUI();
  syncLockOverlayUI();
  syncBiometricSettingsUI();
  syncAuthBiometricButtonsUI();
}

// ==================== UI SYNC HELPERS ====================
function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function syncCountdownUI(): void {
  const strip = document.getElementById('adminCountdownStrip');
  const txtEl = document.getElementById('adminCountdownText');
  const fillEl = document.getElementById('adminCountdownFill');
  const lockBtn = document.getElementById('btnAdminLockNow');
  const extendBtn = document.getElementById('btnAdminExtendTimer');
  const cardBadge = document.getElementById('adminCardLockStatusBadge');

  const bridge = getBridge();
  const ses = bridge?.getSession();
  const isUnlockedAdmin = Boolean(ses && (ses.isAdmin || ses.isProgramAdmin));
  const raw = readRawAuthSession();
  const isLockedAdmin = Boolean(!isUnlockedAdmin && (isAdminSessionLockedFlag() || raw?.adminLocked));
  const timeoutMin = getAdminLockTimeoutMinutes();
  const isEn = getLang() === 'en';

  if (cardBadge) {
    if (isLockedAdmin) {
      cardBadge.classList.remove('hidden');
      cardBadge.textContent = isEn ? 'Locked' : 'Kilitli';
      cardBadge.className =
        'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 tabular-nums shrink-0';
    } else if (isUnlockedAdmin && timeoutMin > 0) {
      const rem = getAdminLockRemainingMs();
      cardBadge.classList.remove('hidden');
      cardBadge.textContent = formatMmSs(rem);
      cardBadge.className =
        rem <= 60_000
          ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 tabular-nums shrink-0'
          : rem <= 180_000
            ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 tabular-nums shrink-0'
            : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 tabular-nums shrink-0';
    } else {
      cardBadge.classList.add('hidden');
    }
  }

  if (!strip) return;

  if (!isUnlockedAdmin) {
    strip.classList.add('hidden');
    return;
  }

  strip.classList.remove('hidden');
  strip.classList.toggle('is-no-timeout', timeoutMin <= 0);

  if (timeoutMin <= 0) {
    if (txtEl) txtEl.textContent = isEn ? 'Auto-lock: Off' : 'Otomatik Kilit: Kapalı';
    if (fillEl) {
      fillEl.style.width = '100%';
      fillEl.classList.remove('is-warning', 'is-critical');
    }
    if (extendBtn) extendBtn.classList.add('hidden');
    if (lockBtn) lockBtn.textContent = isEn ? 'Lock' : 'Kilitle';
    return;
  }

  const totalMs = timeoutMin * 60 * 1000;
  const remMs = getAdminLockRemainingMs();
  const pct = Math.max(0, Math.min(100, (remMs / totalMs) * 100));

  if (txtEl) {
    txtEl.textContent = isEn
      ? `Auto-lock: ${formatMmSs(remMs)}`
      : `Otomatik Kilit: ${formatMmSs(remMs)}`;
  }
  if (fillEl) {
    fillEl.style.width = `${pct.toFixed(2)}%`;
    fillEl.classList.toggle('is-warning', remMs <= 180_000 && remMs > 60_000);
    fillEl.classList.toggle('is-critical', remMs <= 60_000);
  }
  strip.classList.toggle('is-warning', remMs <= 180_000 && remMs > 60_000);
  strip.classList.toggle('is-critical', remMs <= 60_000);
  if (extendBtn) {
    extendBtn.classList.toggle('hidden', remMs > totalMs - 15_000);
    extendBtn.textContent = isEn ? 'Reset' : 'Sıfırla';
  }
  if (lockBtn) lockBtn.textContent = isEn ? 'Lock' : 'Kilitle';
}

export function syncLockOverlayUI(): void {
  const overlay = document.getElementById('adminSessionLockOverlay');
  const scrollBody = document.getElementById('adminModalScrollBody') as (HTMLElement & { inert?: boolean }) | null;
  if (!overlay) return;

  const bridge = getBridge();
  const ses = bridge?.getSession();
  const raw = readRawAuthSession();
  const isUnlockedAdmin = Boolean(ses && (ses.isAdmin || ses.isProgramAdmin));
  const shouldLock = Boolean(!isUnlockedAdmin && (isAdminSessionLockedFlag() || raw?.adminLocked));
  const isEn = getLang() === 'en';

  overlay.classList.toggle('hidden', !shouldLock);
  if (scrollBody) {
    if (shouldLock) {
      scrollBody.setAttribute('aria-hidden', 'true');
      scrollBody.inert = true;
    } else {
      scrollBody.removeAttribute('aria-hidden');
      scrollBody.inert = false;
    }
  }

  if (shouldLock) {
    const titleEl = document.getElementById('adminLockOverlayTitle');
    const descEl = document.getElementById('adminLockOverlayDesc');
    const pwdInp = document.getElementById('adminLockOverlayPwdInput') as HTMLInputElement | null;
    const submitBtn = document.getElementById('btnAdminLockOverlayUnlock');
    const reason = getAdminLockReason();
    const mins = getAdminLockTimeoutMinutes();
    if (titleEl) titleEl.textContent = isEn ? 'Admin Session Locked' : 'Yönetici Oturumu Kilitlendi';
    if (descEl) {
      if (reason === 'timeout') {
        descEl.textContent = isEn
          ? `Security lock activated after ${mins} minutes of inactivity.`
          : `${mins} dakika işlem yapılmadığı için güvenlik kilidi devreye girdi.`;
      } else {
        descEl.textContent = isEn
          ? 'Unlock with FaceID / fingerprint or enter your admin password.'
          : 'FaceID / parmak izi ile veya yönetici şifrenizle kilidi açın.';
      }
    }
    if (pwdInp) {
      pwdInp.disabled = false;
      pwdInp.placeholder = isEn ? 'Admin password...' : 'Yönetici şifresi...';
    }
    if (submitBtn) submitBtn.textContent = isEn ? 'Unlock' : 'Kilidi Aç';
    syncLockOverlayBiometricUI();
  } else {
    const pwdInp = document.getElementById('adminLockOverlayPwdInput') as HTMLInputElement | null;
    if (pwdInp) {
      pwdInp.value = '';
      pwdInp.disabled = true;
    }
    const errEl = document.getElementById('adminLockOverlayError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
  }
}

export function syncLockOverlayBiometricUI(): void {
  const bioBtn = document.getElementById('btnAdminLockOverlayBiometric');
  const bioLabel = document.getElementById('lblAdminLockOverlayBiometric');
  if (!bioBtn) return;
  const raw = readRawAuthSession();
  const sesHash = String(raw?.hash || '');
  const hasBio = hasRegisteredBiometricForHash(sesHash);
  const isEn = getLang() === 'en';
  bioBtn.classList.toggle('hidden', !hasBio);
  if (bioLabel) {
    bioLabel.textContent = isEn ? 'Unlock with FaceID / Fingerprint' : 'FaceID / Parmak İzi ile Kilidi Aç';
  }
}

export function syncAuthBiometricButtonsUI(): void {
  const meta = getBiometricMeta();
  const validMeta = meta && isSameRpOrigin(meta) && isWebAuthnSupported() ? meta : null;
  const isEn = getLang() === 'en';

  const quickBtn = document.getElementById('btnAuthBiometricQuick');
  const quickText = document.getElementById('lblAuthBiometricQuick');
  const quickBadge = document.getElementById('badgeAuthBiometricQuickLast4');
  if (quickBtn) {
    quickBtn.classList.toggle('hidden', !validMeta);
    if (validMeta) {
      if (quickText) {
        quickText.textContent = isEn ? 'Quick Sign In with FaceID / Fingerprint' : 'FaceID / Parmak İzi ile Yönetici Girişi';
      }
      if (quickBadge) {
        quickBadge.textContent = `••••${validMeta.maskedLast4 || '2038'}`;
      }
    }
  }

  const step2Btn = document.getElementById('btnAuthStep2Biometric');
  const step2Label = document.getElementById('lblAuthStep2Biometric');
  if (step2Btn) {
    const chipEl = document.getElementById('authStep2IdChip');
    const chipLast4 = (chipEl?.textContent || '').replace(/\D+/g, '').slice(-4);
    const matchesStep2 = Boolean(validMeta && (!chipLast4 || validMeta.maskedLast4 === chipLast4));
    step2Btn.classList.toggle('hidden', !matchesStep2);
    if (step2Label) {
      step2Label.textContent = isEn ? 'Verify with FaceID / Fingerprint' : 'FaceID / Parmak İzi ile Doğrula';
    }
  }
}

export function syncBiometricSettingsUI(): void {
  const card = document.getElementById('adminBiometricSecurityCard');
  if (!card) return;

  const isEn = getLang() === 'en';
  const bridge = getBridge();
  const ses = bridge?.getSession();
  const meta = getBiometricMeta();
  const hasThisUserBio = Boolean(meta && isSameRpOrigin(meta) && ses?.hash && meta.studentHash === ses.hash);
  const supported = isWebAuthnSupported();

  const statusBadge = document.getElementById('badgeAdminBioStatus');
  const bioDesc = document.getElementById('lblAdminBioDesc');
  const regBtn = document.getElementById('btnAdminBioRegister');
  const removeBtn = document.getElementById('btnAdminBioRemove');

  if (statusBadge) {
    if (!supported) {
      statusBadge.textContent = isEn ? 'Unsupported' : 'Desteklenmiyor';
      statusBadge.className =
        'px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-500/15 text-slate-500 dark:text-slate-400 shrink-0';
    } else if (hasThisUserBio) {
      statusBadge.textContent = isEn ? 'Active on Device' : 'Bu Cihazda Aktif';
      statusBadge.className =
        'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0';
    } else {
      statusBadge.textContent = isEn ? 'Not Set' : 'Kurulmadı';
      statusBadge.className =
        'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0';
    }
  }

  if (bioDesc) {
    if (!supported) {
      bioDesc.textContent = isEn
        ? 'Biometric passkey requires HTTPS & a supported mobile/desktop browser.'
        : 'Biyometrik giriş yalnızca HTTPS ve destekleyen modern cihazlarda çalışır.';
    } else if (hasThisUserBio && meta) {
      bioDesc.textContent = isEn
        ? `Registered on ${meta.deviceLabel}. Unlocks admin panel with one tap.`
        : `${meta.deviceLabel} üzerinde kayıtlı. Şifre yazmadan tek dokunuşla kilit açar.`;
    } else {
      bioDesc.textContent = isEn
        ? 'Sign in and unlock admin tools using your phone FaceID or fingerprint.'
        : 'Şifre girmeden telefonun FaceID veya parmak iziyle tek dokunuşta yönetici girişi yapın.';
    }
  }

  if (regBtn) {
    regBtn.classList.toggle('hidden', !supported);
    regBtn.textContent = hasThisUserBio
      ? isEn
        ? 'Re-register'
        : 'Yenile'
      : isEn
        ? 'Enable FaceID / TouchID'
        : 'Bu Cihazı Kaydet';
  }
  if (removeBtn) {
    removeBtn.classList.toggle('hidden', !hasThisUserBio);
    removeBtn.textContent = isEn ? 'Remove' : 'Kaldır';
  }

  const curMin = getAdminLockTimeoutMinutes();
  document.querySelectorAll<HTMLButtonElement>('[data-admin-lock-min]').forEach((btn) => {
    const v = Number(btn.getAttribute('data-admin-lock-min'));
    const active = v === curMin;
    btn.classList.toggle('group-chip-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

// ==================== INITIALIZATION & EVENT BINDINGS ====================
function startCountdownLoop(): void {
  if (countdownTimerId !== null) return;
  countdownTimerId = window.setInterval(() => {
    const bridge = getBridge();
    const ses = bridge?.getSession();
    if (!ses || (!ses.isAdmin && !ses.isProgramAdmin)) {
      syncCountdownUI();
      return;
    }
    const timeoutMin = getAdminLockTimeoutMinutes();
    if (timeoutMin > 0 && getAdminLockRemainingMs() <= 0) {
      lockAdminSession('timeout');
      return;
    }
    syncCountdownUI();
  }, 1000);
}

function handleBiometricErrorToast(errCode?: string): void {
  const isEn = getLang() === 'en';
  const bridge = getBridge();
  if (errCode === 'cancelled') {
    bridge?.showToast(isEn ? 'Biometric verification cancelled.' : 'Biyometrik doğrulama iptal edildi.');
  } else if (errCode === 'security_context' || errCode === 'unsupported') {
    bridge?.showToast(
      isEn
        ? 'Biometric passkey requires opening the app directly in HTTPS browser.'
        : 'FaceID / parmak izi için uygulamayı doğrudan tarayıcı sekmesinde (HTTPS) açın.'
    );
  } else if (errCode === 'rp_mismatch') {
    bridge?.showToast(
      isEn
        ? 'Domain changed — please re-register FaceID / fingerprint in Site Settings.'
        : 'Alan adı değiştiği için Site Ayarları üzerinden FaceID / parmak izini yeniden kaydedin.'
    );
  } else {
    bridge?.showToast(
      isEn ? 'Biometric unlock failed. Please use your password.' : 'Biyometrik kilit açılamadı, şifrenizle giriş yapın.'
    );
  }
}

export function initAdminBiometricAndLock(): void {
  if (initialized) return;
  initialized = true;

  // Check if previous session expired while tab was closed
  const raw = readRawAuthSession();
  if (raw && (raw.isAdmin || raw.programAdminVerified) && !raw.adminLocked) {
    const timeoutMin = getAdminLockTimeoutMinutes();
    if (timeoutMin > 0) {
      const lastMs = readStoredLastActivityMs();
      if (lastMs > 0 && Date.now() - lastMs >= timeoutMin * 60 * 1000) {
        lockAdminSession('timeout');
      } else if (!lastMs) {
        recordAdminActivity(true);
      }
    }
  }

  startCountdownLoop();

  if (!uiSyncIntervalBound) {
    uiSyncIntervalBound = true;
    const onUserActivity = () => {
      recordAdminActivity(false);
    };
    window.addEventListener('pointerdown', onUserActivity, { passive: true });
    window.addEventListener('keydown', onUserActivity, { passive: true });
    window.addEventListener('input', onUserActivity, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        const timeoutMin = getAdminLockTimeoutMinutes();
        const ses = getBridge()?.getSession();
        if (ses && (ses.isAdmin || ses.isProgramAdmin) && timeoutMin > 0 && getAdminLockRemainingMs() <= 0) {
          lockAdminSession('timeout');
        } else {
          syncCountdownUI();
          syncLockOverlayUI();
        }
      }
    });
  }

  // Admin modal strip buttons: "Kilitle" & "Sıfırla"
  document.getElementById('btnAdminLockNow')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    lockAdminSession('manual');
  });

  document.getElementById('btnAdminExtendTimer')?.addEventListener('click', () => {
    getBridge()?.triggerHaptic('selection');
    recordAdminActivity(true);
    const isEn = getLang() === 'en';
    const mins = getAdminLockTimeoutMinutes();
    getBridge()?.showToast(
      isEn ? `Timer reset to ${mins} min.` : `Oturum sayacı ${mins} dakikaya sıfırlandı.`
    );
  });

  // Lock Overlay: Password unlock form
  document.getElementById('adminLockOverlayForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pwdInp = document.getElementById('adminLockOverlayPwdInput') as HTMLInputElement | null;
    const submitBtn = document.getElementById('btnAdminLockOverlayUnlock') as HTMLButtonElement | null;
    const errEl = document.getElementById('adminLockOverlayError');
    const cardEl = document.getElementById('adminLockOverlayCard');
    const isEn = getLang() === 'en';
    const pwdVal = pwdInp?.value || '';

    const showErr = (msg: string) => {
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
      if (cardEl) {
        cardEl.classList.remove('ios-shake');
        void cardEl.offsetWidth;
        cardEl.classList.add('ios-shake');
      }
      getBridge()?.triggerHaptic('error');
    };

    if (!pwdVal) {
      showErr(isEn ? 'Please enter your admin password.' : 'Lütfen yönetici şifresini girin.');
      pwdInp?.focus();
      return;
    }

    const rawSes = readRawAuthSession();
    const targetRole: 'admin' | 'program-admin' =
      rawSes?.lockedAdminRole === 'program-admin' ? 'program-admin' : 'admin';
    const api = window.__INONU_AUTH__;
    if (!api) return;

    if (submitBtn) submitBtn.disabled = true;
    try {
      if (targetRole === 'admin') {
        const res = await api.verifyAndUnlockAdmin(pwdVal);
        if (!res?.ok || !res.writeSecret) {
          showErr(isEn ? 'Incorrect admin password.' : 'Yönetici şifresi hatalı.');
          if (pwdInp) {
            pwdInp.value = '';
            pwdInp.focus();
          }
          return;
        }
        unlockAdminSessionWithVerifiedData({ role: 'admin', writeSecret: res.writeSecret });
        if (pwdInp) pwdInp.value = '';
        getBridge()?.showToast(isEn ? 'Admin session unlocked.' : 'Yönetici yetkisi yeniden açıldı.');
      } else {
        const liveExtras = (window as unknown as {
          __INONU_LIVE_EXTRAS__?: {
            verifyProgramAdminPassword?: (
              h: string,
              p: string
            ) => Promise<{ ok: boolean; pwdSig?: string; writeSecret?: string }>;
          };
        }).__INONU_LIVE_EXTRAS__;
        const hash = String(rawSes?.hash || '');
        const paRes = await liveExtras?.verifyProgramAdminPassword?.(hash, pwdVal);
        if (!paRes?.ok || !paRes.writeSecret) {
          showErr(isEn ? 'Incorrect admin password.' : 'Admin şifresi hatalı.');
          if (pwdInp) {
            pwdInp.value = '';
            pwdInp.focus();
          }
          return;
        }
        unlockAdminSessionWithVerifiedData({
          role: 'program-admin',
          writeSecret: paRes.writeSecret,
          programAdminPwdSig: paRes.pwdSig,
        });
        if (pwdInp) pwdInp.value = '';
        getBridge()?.showToast(isEn ? 'Admin session unlocked.' : 'Admin yetkisi yeniden açıldı.');
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Lock Overlay: Biometric unlock button
  document.getElementById('btnAdminLockOverlayBiometric')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnAdminLockOverlayBiometric') as HTMLButtonElement | null;
    const rawSes = readRawAuthSession();
    const isEn = getLang() === 'en';
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-scanning');
    }
    try {
      const res = await authenticateWithAdminBiometric(String(rawSes?.hash || ''));
      if (!res.ok || !res.payload) {
        handleBiometricErrorToast(res.error);
        return;
      }
      unlockAdminSessionWithVerifiedData({
        role: res.payload.role,
        writeSecret: res.payload.writeSecret,
        programAdminPwdSig: res.payload.programAdminPwdSig,
      });
      getBridge()?.triggerHaptic('success');
      getBridge()?.showToast(isEn ? 'Unlocked with biometrics.' : 'FaceID / parmak iziyle kilit açıldı.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('is-scanning');
      }
    }
  });

  // Login Modal: Quick Biometric Sign-In (Step 1 or Step 2)
  const handleLoginModalBiometric = async (triggerBtn: HTMLButtonElement | null) => {
    const meta = getBiometricMeta();
    const isEn = getLang() === 'en';
    if (!meta) return;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.classList.add('is-scanning');
    }
    try {
      const res = await authenticateWithAdminBiometric();
      if (!res.ok || !res.payload || !res.meta) {
        handleBiometricErrorToast(res.error);
        return;
      }
      const ok = await getBridge()?.loginWithVerifiedBiometric?.({
        studentHash: res.meta.studentHash,
        role: res.payload.role,
        writeSecret: res.payload.writeSecret,
        programAdminPwdSig: res.payload.programAdminPwdSig,
        fallbackMeta: {
          last4: res.meta.maskedLast4,
          name: res.meta.name,
          group: res.meta.group,
          prog: res.meta.prog,
          cloudKey: res.meta.cloudKey,
        },
      });
      if (ok) {
        startFreshUnlockedAdminTimer();
        getBridge()?.triggerHaptic('success');
        getBridge()?.showToast(
          isEn
            ? `Signed in with FaceID / Fingerprint (${res.meta.name})`
            : `FaceID / parmak iziyle giriş yapıldı (${res.meta.name})`
        );
      } else {
        getBridge()?.showToast(
          isEn ? 'Account could not be verified.' : 'Hesap doğrulanamadı, şifrenizle giriş yapın.'
        );
      }
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.classList.remove('is-scanning');
      }
    }
  };

  document.getElementById('btnAuthBiometricQuick')?.addEventListener('click', (e) => {
    void handleLoginModalBiometric(e.currentTarget as HTMLButtonElement);
  });
  document.getElementById('btnAuthStep2Biometric')?.addEventListener('click', (e) => {
    void handleLoginModalBiometric(e.currentTarget as HTMLButtonElement);
  });

  // Site Settings -> Güvenlik: Register / Remove Biometric & Timeout selector
  document.getElementById('btnAdminBioRegister')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const bridge = getBridge();
    const ses = bridge?.getSession();
    const raw = readRawAuthSession();
    const isEn = getLang() === 'en';
    const secret = String(raw?.adminSecret || '');

    if (!ses || (!ses.isAdmin && !ses.isProgramAdmin) || !/^[a-f0-9]{64}$/.test(secret)) {
      bridge?.showToast(
        isEn
          ? 'Please unlock admin session first.'
          : 'Biyometrik kayıt için önce yönetici şifresiyle giriş yapmalısınız.'
      );
      return;
    }

    btn.disabled = true;
    try {
      const res = await registerAdminBiometric({
        studentHash: ses.hash,
        role: ses.isAdmin ? 'admin' : 'program-admin',
        maskedLast4: ses.last4,
        name: ses.name,
        group: ses.group,
        prog: ses.prog === 'en' ? 'en' : 'tr',
        cloudKey: String(raw?.cloudKey || ''),
        writeSecret: secret,
        programAdminPwdSig: String(raw?.programAdminPwdSig || ''),
      });
      if (res.ok) {
        bridge?.triggerHaptic('success');
        bridge?.showToast(
          isEn
            ? 'FaceID / Fingerprint quick sign-in enabled on this device.'
            : 'FaceID / parmak iziyle hızlı giriş bu cihaza tanımlandı.'
        );
      } else {
        handleBiometricErrorToast(res.error);
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnAdminBioRemove')?.addEventListener('click', async () => {
    await removeAdminBiometric();
    const isEn = getLang() === 'en';
    getBridge()?.triggerHaptic('selection');
    getBridge()?.showToast(
      isEn ? 'Biometric passkey removed from this device.' : 'Biyometrik giriş bu cihazdan kaldırıldı.'
    );
  });

  document.getElementById('adminLockTimeoutChips')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-admin-lock-min]');
    if (!btn) return;
    const mins = Number(btn.getAttribute('data-admin-lock-min')) as AdminLockTimeoutMinutes;
    setAdminLockTimeoutMinutes(mins);
    getBridge()?.triggerHaptic('selection');
    const isEn = getLang() === 'en';
    getBridge()?.showToast(
      mins === 0
        ? isEn
          ? 'Auto-lock disabled.'
          : 'Otomatik oturum kilidi kapatıldı.'
        : isEn
          ? `Auto-lock set to ${mins} min.`
          : `Otomatik oturum kilidi ${mins} dakika olarak ayarlandı.`
    );
  });

  // Expose helper API on window for legacyApp coordination
  (window as unknown as {
    __INONU_ADMIN_SECURITY__?: {
      recordActivity: typeof recordAdminActivity;
      lockNow: typeof lockAdminSession;
      isLocked: typeof isAdminSessionLockedFlag;
      startFreshTimer: typeof startFreshUnlockedAdminTimer;
      clearOnLogout: typeof clearAdminLockOnLogout;
      syncAllUI: () => void;
      syncPasswordChange: typeof syncBiometricSecretOnPasswordUpdate;
      getTimeoutMinutes: typeof getAdminLockTimeoutMinutes;
    };
  }).__INONU_ADMIN_SECURITY__ = {
    recordActivity: recordAdminActivity,
    lockNow: lockAdminSession,
    isLocked: isAdminSessionLockedFlag,
    startFreshTimer: startFreshUnlockedAdminTimer,
    clearOnLogout: clearAdminLockOnLogout,
    syncAllUI: () => {
      syncCountdownUI();
      syncLockOverlayUI();
      syncBiometricSettingsUI();
      syncAuthBiometricButtonsUI();
    },
    syncPasswordChange: syncBiometricSecretOnPasswordUpdate,
    getTimeoutMinutes: getAdminLockTimeoutMinutes,
  };

  window.addEventListener('storage', (ev) => {
    if (ev.key === LS_LAST_ACTIVITY) {
      const n = Number(ev.newValue || 0);
      lastActivityMemMs = Number.isFinite(n) && n > 0 ? n : 0;
      syncCountdownUI();
    } else if (ev.key === LS_LOCKED_FLAG || ev.key === LS_LOCK_MINUTES || ev.key === LS_BIO_META) {
      syncCountdownUI();
      syncLockOverlayUI();
      syncBiometricSettingsUI();
      syncAuthBiometricButtonsUI();
    }
  });

  syncCountdownUI();
  syncLockOverlayUI();
  syncBiometricSettingsUI();
  syncAuthBiometricButtonsUI();
}
