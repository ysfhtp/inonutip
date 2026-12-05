// Runtime JSON loader for 2026-2027 Term I schedule dataset (public/schedules/tr.json & en.json).
// Mutates exported arrays in-place after loadSchedulesDataset() resolves so all synchronous readers remain intact
// while keeping ~430 KB of JSON out of the initial JS bundle.

export interface ScheduleSlotData {
  slotNo: number;
  date: string;
  time: string;
  code: string;
  title: string;
  instructor: string;
  group?: string;
}

export interface ScheduleDayData {
  date: string;
  dayName: string;
  kurulNo: number;
  kurulAd: string;
  haftaNo: number;
  page?: number;
  slots: ScheduleSlotData[];
}

export const SCHEDULE_DAYS_TR: ScheduleDayData[] = [];
export const SCHEDULE_DAYS_EN: ScheduleDayData[] = [];

const SCHEDULES_CACHE_PREFIX = 'inonu_schedules_json_v1_';
let inflightLoad: Promise<void> | null = null;
let loaded = false;

function resolveScheduleJsonUrl(lang: 'tr' | 'en'): string {
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || './';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  return `${cleanBase}schedules/${lang}.json`;
}

async function fetchJsonWithCache(lang: 'tr' | 'en'): Promise<ScheduleDayData[]> {
  const url = resolveScheduleJsonUrl(lang);
  try {
    const resp = await fetch(url, { cache: 'default' });
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data) && data.length > 0) {
        if ('caches' in window) {
          try {
            const cache = await caches.open('inonu-schedules-v1');
            void cache.put(url, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }));
          } catch {
            // ignore CacheStorage quota errors
          }
        }
        return data as ScheduleDayData[];
      }
    }
  } catch {
    // Fallback to CacheStorage or localStorage
  }

  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await caches.open('inonu-schedules-v1');
      const hit = await cache.match(url);
      if (hit) {
        const parsed = await hit.json();
        if (Array.isArray(parsed)) return parsed as ScheduleDayData[];
      }
    } catch {
      // ignore CacheStorage errors
    }
  }

  try {
    const raw = localStorage.getItem(`${SCHEDULES_CACHE_PREFIX}${lang}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as ScheduleDayData[];
    }
  } catch {
    // ignore storage errors
  }

  return [];
}

export function isSchedulesLoaded(): boolean {
  return loaded && SCHEDULE_DAYS_TR.length > 0;
}

export async function loadSchedulesDataset(): Promise<void> {
  if (loaded && SCHEDULE_DAYS_TR.length > 0 && SCHEDULE_DAYS_EN.length > 0) return;
  if (inflightLoad) return inflightLoad;

  inflightLoad = (async () => {
    const [trData, enData] = await Promise.all([
      fetchJsonWithCache('tr'),
      fetchJsonWithCache('en'),
    ]);

    if (trData.length > 0) {
      SCHEDULE_DAYS_TR.splice(0, SCHEDULE_DAYS_TR.length, ...trData);
    }
    if (enData.length > 0) {
      SCHEDULE_DAYS_EN.splice(0, SCHEDULE_DAYS_EN.length, ...enData);
    }
    loaded = true;
  })().finally(() => {
    inflightLoad = null;
  });

  return inflightLoad;
}
