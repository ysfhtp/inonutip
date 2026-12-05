// @ts-nocheck
// Cloudflare Worker for R2 PDF uploads, streaming (GET), & deletes (https://inonu-pdf-uploader.icinvpn81.workers.dev/)
// Bindings required in Cloudflare Dashboard -> Workers & Pages -> Settings -> Variables and Secrets:
// 1. R2 Bucket binding: MY_BUCKET
// 2. Secret environment variable: ADMIN_SECRET (uygulamadaki admin şifreniz veya 64 karakterlik hex write secret)
// 3. Optional env variable: R2_PUBLIC_BASE_URL (e.g. "https://pub-xxxx.r2.dev" - if omitted, streams via Worker GET)

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB max per PDF
const MATERIALS_META_KEY = '_meta/materials.json';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Disposition, ETag',
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(),
    },
  });
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveWriteSecretHex(password) {
  const bytes = new TextEncoder().encode(`inonu-tip-admin-write-v1|${password}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function verifySecret(request, env) {
  const expected = String(env.ADMIN_SECRET || '').trim();
  const provided = String(request.headers.get('X-Admin-Secret') || '').trim();
  if (!expected || !provided) return false;
  if (timingSafeEqualStr(provided.toLowerCase(), expected.toLowerCase())) {
    return true;
  }
  const derivedExpected = await deriveWriteSecretHex(expected);
  return timingSafeEqualStr(provided.toLowerCase(), derivedExpected);
}

function sanitizeFileName(raw) {
  const clean = String(raw || 'ders-notu.pdf')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
  if (!clean) return 'ders-notu.pdf';
  return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
}

function extractR2Key(urlParam, nameParam) {
  if (urlParam) {
    try {
      const u = new URL(urlParam);
      const key = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      if (key && !key.includes('..')) return key;
    } catch {
      // ignore invalid URL
    }
  }
  if (nameParam) {
    const key = decodeURIComponent(String(nameParam)).replace(/^\/+/, '');
    if (key && !key.includes('..')) return key;
  }
  return '';
}

async function readMaterialsIndex(bucket) {
  try {
    const obj = await bucket.get(MATERIALS_META_KEY);
    if (!obj) {
      return { items: [], deletedIds: [], updatedAtMs: 0 };
    }
    const parsed = await obj.json();
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    const deletedIds = Array.isArray(parsed?.deletedIds)
      ? parsed.deletedIds.filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))
      : [];
    return {
      items,
      deletedIds,
      updatedAtMs: Number(parsed?.updatedAtMs) || 0,
    };
  } catch {
    return { items: [], deletedIds: [], updatedAtMs: 0 };
  }
}

async function writeMaterialsIndex(bucket, data) {
  const payload = {
    items: Array.isArray(data.items) ? data.items.slice(-500) : [],
    deletedIds: Array.isArray(data.deletedIds) ? Array.from(new Set(data.deletedIds)).slice(-500) : [],
    updatedAtMs: Date.now(),
  };
  await bucket.put(MATERIALS_META_KEY, JSON.stringify(payload), {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
    },
  });
  return payload;
}

function normalizeMaterialRecord(raw) {
  const id = String(raw?.id || '').trim();
  const date = String(raw?.date || '').trim().slice(0, 20);
  const title = String(raw?.title || '').trim().slice(0, 140);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || date.length < 8 || !title) {
    return null;
  }
  const progRaw = String(raw?.targetProg || '').trim().toLowerCase();
  const targetProg = progRaw === 'en' ? 'en' : progRaw === 'tr' ? 'tr' : '';
  const now = Date.now();
  return {
    id,
    date,
    slotNo: Math.max(1, Math.min(20, Math.round(Number(raw?.slotNo) || 1))),
    targetProg,
    title,
    sourceType: String(raw?.sourceType || 'url').trim().slice(0, 16) || 'url',
    pdfUrl: String(raw?.pdfUrl || '').trim().slice(0, 2048),
    pdfName: String(raw?.pdfName || '').trim().slice(0, 200),
    chunkCount: Math.max(0, Math.min(80, Math.round(Number(raw?.chunkCount) || 0))),
    fileSize: Math.max(0, Math.min(300_000_000, Math.round(Number(raw?.fileSize) || 0))),
    createdAtMs: Math.max(1, Math.floor(Number(raw?.createdAtMs) || now)),
    updatedAtMs: Math.max(1, Math.floor(Number(raw?.updatedAtMs) || now)),
  };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (!env.MY_BUCKET) {
      return jsonResponse({ ok: false, error: 'BUCKET_NOT_BOUND' }, 500);
    }

    const reqUrl = new URL(request.url);
    const cleanPath = reqUrl.pathname.replace(/^\/+|\/+$/g, '');

    // Public GET /materials metadata index (zero Firebase quota)
    if ((request.method === 'GET' || request.method === 'HEAD') && cleanPath === 'materials') {
      const idx = await readMaterialsIndex(env.MY_BUCKET);
      return new Response(
        request.method === 'HEAD'
          ? null
          : JSON.stringify({
              ok: true,
              items: idx.items,
              deletedIds: idx.deletedIds,
              updatedAtMs: idx.updatedAtMs,
            }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...corsHeaders(),
          },
        },
      );
    }

    // Public read stream for stored lesson PDFs
    if (request.method === 'GET' || request.method === 'HEAD') {
      const rawPathKey = decodeURIComponent(reqUrl.pathname.replace(/^\/+/, ''));
      if (!rawPathKey) {
        return jsonResponse({ ok: true, service: 'inonu-pdf-uploader', materialsIndex: true }, 200);
      }
      if (rawPathKey.includes('..') || rawPathKey.startsWith('_meta/')) {
        return jsonResponse({ ok: false, error: 'INVALID_KEY' }, 400);
      }
      const object = await env.MY_BUCKET.get(rawPathKey);
      if (!object) {
        return jsonResponse({ ok: false, error: 'NOT_FOUND' }, 404);
      }
      const headers = new Headers(corsHeaders());
      object.writeHttpMetadata(headers);
      headers.set('Content-Type', 'application/pdf');
      headers.set('Content-Length', String(object.size));
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      headers.set('etag', object.httpEtag);
      return new Response(request.method === 'HEAD' ? null : object.body, {
        status: 200,
        headers,
      });
    }

    if (!(await verifySecret(request, env))) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
    }

    // Admin POST /materials -> upsert material metadata in R2 (zero Firebase quota)
    if (request.method === 'POST' && cleanPath === 'materials') {
      let body = null;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: 'INVALID_JSON' }, 400);
      }
      const rec = normalizeMaterialRecord(body);
      if (!rec) {
        return jsonResponse({ ok: false, error: 'INVALID_MATERIAL' }, 400);
      }
      const idx = await readMaterialsIndex(env.MY_BUCKET);
      const nextItems = idx.items.filter((m) => m && m.id !== rec.id);
      nextItems.push(rec);
      const nextDeleted = idx.deletedIds.filter((id) => id !== rec.id);
      const savedIdx = await writeMaterialsIndex(env.MY_BUCKET, {
        items: nextItems,
        deletedIds: nextDeleted,
      });
      return jsonResponse({
        ok: true,
        material: rec,
        items: savedIdx.items,
        deletedIds: savedIdx.deletedIds,
      });
    }

    // Admin DELETE /materials/<id> -> remove from R2 index, record tombstone, & delete PDF object
    if (request.method === 'DELETE' && cleanPath.startsWith('materials/')) {
      const matId = decodeURIComponent(cleanPath.slice('materials/'.length)).trim();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(matId)) {
        return jsonResponse({ ok: false, error: 'INVALID_MATERIAL_ID' }, 400);
      }
      const idx = await readMaterialsIndex(env.MY_BUCKET);
      const existing = idx.items.find((m) => m && m.id === matId);
      const pdfUrlParam = reqUrl.searchParams.get('url') || existing?.pdfUrl || '';
      const r2Key = extractR2Key(pdfUrlParam, reqUrl.searchParams.get('name'));
      if (r2Key && !r2Key.startsWith('_meta/') && r2Key !== 'materials' && !r2Key.startsWith('materials/')) {
        try {
          await env.MY_BUCKET.delete(r2Key);
        } catch {
          // Best-effort file cleanup
        }
      }
      const nextItems = idx.items.filter((m) => m && m.id !== matId);
      const nextDeleted = idx.deletedIds.includes(matId) ? idx.deletedIds : [...idx.deletedIds, matId];
      const savedIdx = await writeMaterialsIndex(env.MY_BUCKET, {
        items: nextItems,
        deletedIds: nextDeleted,
      });
      return jsonResponse({
        ok: true,
        deleted: matId,
        items: savedIdx.items,
        deletedIds: savedIdx.deletedIds,
      });
    }

    if (request.method === 'POST') {
      const contentType = String(request.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.includes('pdf') && !contentType.includes('octet-stream')) {
        return jsonResponse({ ok: false, error: 'INVALID_CONTENT_TYPE' }, 415);
      }

      const contentLength = Number(request.headers.get('content-length') || 0);
      if (contentLength > MAX_UPLOAD_BYTES) {
        return jsonResponse({ ok: false, error: 'FILE_TOO_LARGE' }, 413);
      }

      const buf = await request.arrayBuffer();
      if (!buf || buf.byteLength === 0) {
        return jsonResponse({ ok: false, error: 'EMPTY_BODY' }, 400);
      }
      if (buf.byteLength > MAX_UPLOAD_BYTES) {
        return jsonResponse({ ok: false, error: 'FILE_TOO_LARGE' }, 413);
      }

      // Validate %PDF- signature bytes
      const head = new Uint8Array(buf.slice(0, 5));
      const isPdf =
        head.length >= 4 &&
        head[0] === 0x25 &&
        head[1] === 0x50 &&
        head[2] === 0x44 &&
        head[3] === 0x46;
      if (!isPdf) {
        return jsonResponse({ ok: false, error: 'INVALID_PDF_SIGNATURE' }, 415);
      }

      const rawName = reqUrl.searchParams.get('name') || 'ders-notu.pdf';
      const safeName = sanitizeFileName(rawName);
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safeName}`;

      await env.MY_BUCKET.put(key, buf, {
        httpMetadata: {
          contentType: 'application/pdf',
          contentDisposition: `inline; filename="${safeName}"`,
        },
      });

      const configuredBase = String(env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
      const hasCustomBase = Boolean(configuredBase) && !configuredBase.includes('pub-your-bucket.r2.dev');
      const publicUrl = hasCustomBase
        ? `${configuredBase}/${encodeURIComponent(key)}`
        : `${reqUrl.origin}/${encodeURIComponent(key)}`;

      return jsonResponse({ ok: true, key, url: publicUrl });
    }

    if (request.method === 'DELETE') {
      const key = extractR2Key(reqUrl.searchParams.get('url'), reqUrl.searchParams.get('name'));
      if (!key || key.startsWith('_meta/')) {
        return jsonResponse({ ok: false, error: 'MISSING_KEY' }, 400);
      }
      await env.MY_BUCKET.delete(key);
      return jsonResponse({ ok: true, deleted: key });
    }

    return jsonResponse({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
  },
};
