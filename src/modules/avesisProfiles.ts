// Minimal public academic directory loader for İnönü University AVESİS links
// Stores only official academic title, department/faculty name, and direct AVESİS profile URL.

export interface AvesisInstructorProfile {
  slug: string;
  url: string;
  titleTr: string;
  titleEn: string;
  fullName: string;
  faculty: string;
  department: string;
  program: string;
}

interface AvesisDataset {
  source: string;
  updatedAt: string;
  count: number;
  nameToSlug: Record<string, string>;
  profiles: Record<string, AvesisInstructorProfile>;
}

const AVESIS_CACHE_NAME = 'inonu-avesis-profiles-v2';
let dataset: AvesisDataset | null = null;
let inflight: Promise<AvesisDataset | null> | null = null;

const TITLE_PREFIX_RE =
  /^(prof\.?\s*dr\.?|do[çc]\.?\s*dr\.?|dr\.?\s*[öo][ğg]r\.?\s*[üu]yesi\.?|[öo][ğg]r\.?\s*g[öo]r\.?\s*(?:dr\.?)?|ar[şs]\.?\s*g[öo]r\.?\s*(?:dr\.?)?|dr\.?)\s+/i;

const LOCAL_ALIASES: Record<string, string> = {
  'e seren tanriverdi': 'elif seren tanriverdi',
  'm ediz sarihan': 'mehmet ediz sarihan',
  'm safa pepele': 'mehmet safa pepele',
  'harika g gozukara bag': 'harika gozde gozukara bag',
  'zeynep kucukakcakali': 'zeynep kucukakcali',
};

function normName(raw: string): string {
  const withoutTitle = String(raw || '').trim().replace(TITLE_PREFIX_RE, '');
  return withoutTitle
    .replace(/İ/g, 'i')
    .replace(/I/g, 'ı')
    .toLocaleLowerCase('tr-TR')
    .replace(/[çc]/g, 'c')
    .replace(/[ğg]/g, 'g')
    .replace(/[ıiî]/g, 'i')
    .replace(/[öo]/g, 'o')
    .replace(/[şs]/g, 's')
    .replace(/[üu]/g, 'u')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveDatasetUrl(): string {
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || './';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  return `${cleanBase}data/instructors-avesis.json`;
}

export async function loadAvesisProfilesDataset(): Promise<AvesisDataset | null> {
  if (dataset) return dataset;
  if (inflight) return inflight;

  inflight = (async () => {
    const url = resolveDatasetUrl();
    try {
      const resp = await fetch(url, { cache: 'default' });
      if (resp.ok) {
        const json = (await resp.json()) as AvesisDataset;
        if (json && json.profiles && typeof json.profiles === 'object') {
          dataset = json;
          if (typeof window !== 'undefined' && 'caches' in window) {
            try {
              void caches.delete('inonu-avesis-profiles-v1');
              const cache = await caches.open(AVESIS_CACHE_NAME);
              void cache.put(
                url,
                new Response(JSON.stringify(json), { headers: { 'Content-Type': 'application/json' } })
              );
            } catch {
              // ignore CacheStorage quota errors
            }
          }
          return dataset;
        }
      }
    } catch {
      // Fallback to CacheStorage when offline
    }

    if (typeof window !== 'undefined' && 'caches' in window) {
      try {
        const cache = await caches.open(AVESIS_CACHE_NAME);
        const cached = await cache.match(url);
        if (cached) {
          const json = (await cached.json()) as AvesisDataset;
          if (json && json.profiles) {
            dataset = json;
            return dataset;
          }
        }
      } catch {
        // ignore
      }
    }
    return null;
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}

export function getAvesisProfileSync(instructorName: string): AvesisInstructorProfile | null {
  if (!dataset) return null;
  const rawNorm = normName(instructorName);
  if (!rawNorm) return null;
  const key = LOCAL_ALIASES[rawNorm] || rawNorm;

  const directSlug = dataset.nameToSlug[key] || dataset.nameToSlug[rawNorm];
  if (directSlug && dataset.profiles[directSlug]) {
    return dataset.profiles[directSlug];
  }

  const targetTokens = key.split(' ').filter(Boolean);
  if (targetTokens.length < 2) return null;
  const lastToken = targetTokens[targetTokens.length - 1];
  for (const prof of Object.values(dataset.profiles)) {
    const pNorm = normName(prof.fullName);
    if (!pNorm) continue;
    const pTokens = pNorm.split(' ').filter(Boolean);
    if (pTokens[pTokens.length - 1] !== lastToken) continue;
    const allMatch = targetTokens.every((t) =>
      pTokens.some((pt) => pt === t || (t.length === 1 && pt.startsWith(t)))
    );
    if (allMatch) return prof;
  }
  return null;
}

export async function findAvesisProfile(instructorName: string): Promise<AvesisInstructorProfile | null> {
  const syncHit = getAvesisProfileSync(instructorName);
  if (syncHit) return syncHit;
  await loadAvesisProfilesDataset();
  return getAvesisProfileSync(instructorName);
}

export function formatAvesisDisplayName(profile: AvesisInstructorProfile): string {
  const raw = String(profile.fullName || '').trim();
  if (!raw) return '';
  const isAllCaps = raw === raw.toLocaleUpperCase('tr-TR') && /[A-ZÇĞİÖŞÜ]/.test(raw);
  if (!isAllCaps) return raw;
  return raw
    .split(/\s+/)
    .map((word) => {
      if (!word) return '';
      const first = word.slice(0, 1).toLocaleUpperCase('tr-TR');
      const rest = word.slice(1).toLocaleLowerCase('tr-TR');
      return first + rest;
    })
    .join(' ');
}

export function buildAvesisDepartmentLine(profile: AvesisInstructorProfile): string {
  const parts = [profile.program, profile.department, profile.faculty].filter(Boolean);
  const deduped: string[] = [];
  for (const p of parts) {
    if (!deduped.some((x) => x.toLocaleLowerCase('tr-TR') === p.toLocaleLowerCase('tr-TR'))) {
      deduped.push(p);
    }
  }
  return deduped.slice(0, 2).join(' • ');
}

export interface AvesisProfilesApi {
  preload: () => Promise<AvesisDataset | null>;
  getSync: (name: string) => AvesisInstructorProfile | null;
  find: (name: string) => Promise<AvesisInstructorProfile | null>;
  formatName: (p: AvesisInstructorProfile) => string;
  buildDepartmentLine: (p: AvesisInstructorProfile) => string;
}

declare global {
  interface Window {
    __INONU_AVESIS__?: AvesisProfilesApi;
  }
}

export function initAvesisProfiles(): void {
  if (typeof window === 'undefined') return;
  window.__INONU_AVESIS__ = {
    preload: loadAvesisProfilesDataset,
    getSync: getAvesisProfileSync,
    find: findAvesisProfile,
    formatName: formatAvesisDisplayName,
    buildDepartmentLine: buildAvesisDepartmentLine,
  };
  const kick = () => {
    void loadAvesisProfilesDataset();
  };
  const winWithIdle = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof winWithIdle.requestIdleCallback === 'function') {
    winWithIdle.requestIdleCallback(kick, { timeout: 2500 });
  } else {
    globalThis.setTimeout(kick, 1200);
  }
}
