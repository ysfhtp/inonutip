export interface CanaryEmbedMeta {
  studentHash?: string;
  studentName?: string;
  last4?: string;
  deviceId?: string;
  materialId?: string;
  materialTitle?: string;
}

export interface CanaryPayloadV1 {
  v: 1;
  h: string;
  n: string;
  l4: string;
  d: string;
  m: string;
  mt: string;
  ts: number;
}

export interface CanaryInspectionResult {
  found: boolean;
  sigValid: boolean;
  sourceLayer: 'metadata' | 'comment' | 'none';
  token: string;
  studentName: string;
  last4: string;
  studentHash: string;
  deviceId: string;
  materialId: string;
  materialTitle: string;
  downloadedAtMs: number;
  pdfTitle: string;
  pdfAuthor: string;
  pdfKeywords: string;
  fileSize: number;
  error?: string;
}

const CANARY_SIGN_SALT = 'INONU_TIP_CANARY_V1_SALT_2026_SEAL';
const CANARY_TOKEN_REGEX = /ICV1:([A-Za-z0-9_-]{8,1200}):([a-f0-9]{12})/;
const CANARY_TOKEN_STRIP_REGEX = /\s*ICV1:[A-Za-z0-9_-]{8,1200}:[a-f0-9]{12}/g;

function toBase64UrlUtf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64UrlUtf8(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function signCanaryPayload(b64Payload: string): Promise<string> {
  const msg = `${CANARY_SIGN_SALT}|${b64Payload}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(msg);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 12);
  }
  // Lightweight deterministic fallback only if WebCrypto subtle is unavailable
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < msg.length; i += 1) {
    const c = msg.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.slice(0, 12);
}

async function buildSignedCanaryToken(meta: CanaryEmbedMeta): Promise<string> {
  const payload: CanaryPayloadV1 = {
    v: 1,
    h: String(meta.studentHash || 'guest').trim().toLowerCase().slice(0, 32),
    n: String(meta.studentName || 'Misafir').trim().slice(0, 48),
    l4: String(meta.last4 || '').replace(/[^0-9]/g, '').slice(-4),
    d: String(meta.deviceId || '').trim().toLowerCase().slice(0, 32),
    m: String(meta.materialId || '').trim().slice(0, 48),
    mt: String(meta.materialTitle || '').trim().slice(0, 56),
    ts: Date.now(),
  };
  const b64 = toBase64UrlUtf8(JSON.stringify(payload));
  const sig = await signCanaryPayload(b64);
  return `ICV1:${b64}:${sig}`;
}

function appendPdfCommentFallback(rawBytes: Uint8Array, token: string): Uint8Array {
  const commentBytes = new TextEncoder().encode(`\n%${token}\n`);
  const eofMarker = new TextEncoder().encode('%%EOF');
  let eofIdx = -1;
  const searchFrom = Math.max(0, rawBytes.length - 1024);
  for (let i = rawBytes.length - eofMarker.length; i >= searchFrom; i -= 1) {
    let match = true;
    for (let j = 0; j < eofMarker.length; j += 1) {
      if (rawBytes[i + j] !== eofMarker[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      eofIdx = i;
      break;
    }
  }
  if (eofIdx >= 0) {
    const out = new Uint8Array(rawBytes.length + commentBytes.length);
    out.set(rawBytes.subarray(0, eofIdx), 0);
    out.set(commentBytes, eofIdx);
    out.set(rawBytes.subarray(eofIdx), eofIdx + commentBytes.length);
    return out;
  }
  const out = new Uint8Array(rawBytes.length + commentBytes.length);
  out.set(rawBytes, 0);
  out.set(commentBytes, rawBytes.length);
  return out;
}

export async function tagPdfBlobWithCanary(rawBlob: Blob, meta: CanaryEmbedMeta): Promise<Blob> {
  if (!rawBlob || rawBlob.size === 0) return rawBlob;
  try {
    const token = await buildSignedCanaryToken(meta);
    const ab = await rawBlob.arrayBuffer();
    const rawBytes = new Uint8Array(ab);

    try {
      const { PDFDocument } = await import('pdf-lib');
      const pdfDoc = await PDFDocument.load(rawBytes, {
        ignoreEncryption: true,
        updateMetadata: false,
      });

      const prevAuthor = String(pdfDoc.getAuthor() || '').replace(CANARY_TOKEN_STRIP_REGEX, '').trim();
      const prevKeywordsRaw = String(pdfDoc.getKeywords() || '').trim();
      const prevKeywords = prevKeywordsRaw
        ? prevKeywordsRaw
            .split(/[,;\s]+/)
            .map((k) => k.trim())
            .filter((k) => k && !k.startsWith('ICV1:'))
        : [];

      // Embed signed Canary token into PDF Keywords and Author metadata layers cleanly
      pdfDoc.setKeywords([...prevKeywords, token]);
      pdfDoc.setAuthor(prevAuthor ? `${prevAuthor} · ${token}` : token);

      const savedBytes = await pdfDoc.save({ useObjectStreams: false });
      return new Blob([new Uint8Array(savedBytes)], { type: 'application/pdf' });
    } catch {
      // Encrypted / unusual PDF structure fallback: append invisible pre-EOF PDF comment
      const patched = appendPdfCommentFallback(rawBytes, token);
      return new Blob([new Uint8Array(patched)], { type: 'application/pdf' });
    }
  } catch {
    return rawBlob;
  }
}

async function decodeMatchedToken(
  tokenMatch: RegExpMatchArray,
  sourceLayer: 'metadata' | 'comment',
  pdfMeta: { title: string; author: string; keywords: string },
  fileSize: number,
): Promise<CanaryInspectionResult> {
  const fullToken = tokenMatch[0];
  const b64 = tokenMatch[1];
  const sig = tokenMatch[2];
  try {
    const expectedSig = await signCanaryPayload(b64);
    const sigValid = expectedSig === sig;
    const parsed = JSON.parse(fromBase64UrlUtf8(b64)) as Partial<CanaryPayloadV1>;
    return {
      found: true,
      sigValid,
      sourceLayer,
      token: fullToken,
      studentName: String(parsed.n || 'Bilinmiyor'),
      last4: String(parsed.l4 || ''),
      studentHash: String(parsed.h || ''),
      deviceId: String(parsed.d || ''),
      materialId: String(parsed.m || ''),
      materialTitle: String(parsed.mt || ''),
      downloadedAtMs: Math.max(0, Math.floor(Number(parsed.ts) || 0)),
      pdfTitle: pdfMeta.title,
      pdfAuthor: pdfMeta.author,
      pdfKeywords: pdfMeta.keywords,
      fileSize,
    };
  } catch {
    return {
      found: false,
      sigValid: false,
      sourceLayer: 'none',
      token: fullToken,
      studentName: '',
      last4: '',
      studentHash: '',
      deviceId: '',
      materialId: '',
      materialTitle: '',
      downloadedAtMs: 0,
      pdfTitle: pdfMeta.title,
      pdfAuthor: pdfMeta.author,
      pdfKeywords: pdfMeta.keywords,
      fileSize,
      error: 'Canary verisi çözümlenemedi.',
    };
  }
}

export async function inspectPdfFileForCanary(input: File | ArrayBuffer | Uint8Array): Promise<CanaryInspectionResult> {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : new Uint8Array(await input.arrayBuffer());

  let pdfTitle = '';
  let pdfAuthor = '';
  let pdfKeywords = '';
  let pdfSubject = '';

  try {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    pdfTitle = String(doc.getTitle() || '');
    pdfAuthor = String(doc.getAuthor() || '');
    pdfKeywords = String(doc.getKeywords() || '');
    pdfSubject = String(doc.getSubject() || '');
  } catch {
    // fallback to raw byte inspection below
  }

  const metaHaystack = `${pdfKeywords}\n${pdfAuthor}\n${pdfSubject}`;
  const metaMatch = metaHaystack.match(CANARY_TOKEN_REGEX);
  if (metaMatch) {
    return decodeMatchedToken(
      metaMatch,
      'metadata',
      { title: pdfTitle, author: pdfAuthor, keywords: pdfKeywords },
      bytes.byteLength,
    );
  }

  // Fallback raw ASCII/latin1 scan for pre-%%EOF comments or compressed/non-standard PDF streams
  const asciiDecoder = new TextDecoder('latin1');
  const rawText = asciiDecoder.decode(bytes);
  const rawMatch = rawText.match(CANARY_TOKEN_REGEX);
  if (rawMatch) {
    return decodeMatchedToken(
      rawMatch,
      'comment',
      { title: pdfTitle, author: pdfAuthor, keywords: pdfKeywords },
      bytes.byteLength,
    );
  }

  return {
    found: false,
    sigValid: false,
    sourceLayer: 'none',
    token: '',
    studentName: '',
    last4: '',
    studentHash: '',
    deviceId: '',
    materialId: '',
    materialTitle: '',
    downloadedAtMs: 0,
    pdfTitle,
    pdfAuthor,
    pdfKeywords,
    fileSize: bytes.byteLength,
  };
}
