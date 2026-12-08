/// <reference types="google.maps" />
import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

export interface GoogleMapRenderOptions {
  lat: number;
  lon: number;
  zoom: number;
  title: string;
  dark: boolean;
}

const DEMO_MAP_ID = 'DEMO_MAP_ID';
const ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';

let optionsConfigured = false;
let quotaOrAuthFailed = false;
let activeRenderToken = 0;
let activeMap: google.maps.Map | null = null;
let activeMarker: google.maps.marker.AdvancedMarkerElement | null = null;
let activeHost: HTMLElement | null = null;
let activeDarkMode: boolean | null = null;
let lastFallbackState: { container: HTMLElement; opts: GoogleMapRenderOptions } | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('gmp-quota-exceeded', () => {
    quotaOrAuthFailed = true;
    if (lastFallbackState && lastFallbackState.container.isConnected) {
      renderEmbedFallback(lastFallbackState.container, lastFallbackState.opts);
    }
  });
}

function getApiKey(): string {
  try {
    return String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  } catch {
    return '';
  }
}

function getPaletteAccentHex(): string {
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return '#2563eb';
    const val = getComputedStyle(document.documentElement).getPropertyValue('--palette-accent').trim();
    if (/^#[0-9a-f]{3,8}$/i.test(val) || /^rgb/i.test(val)) return val;
  } catch {
    // ignore CSS lookup errors
  }
  return '#2563eb';
}

function renderEmbedFallback(container: HTMLElement, opts: GoogleMapRenderOptions): void {
  disposeGoogleLocationMap(false);
  const lat = opts.lat.toFixed(5);
  const lon = opts.lon.toFixed(5);
  const z = Math.max(3, Math.min(18, Math.round(opts.zoom || 12)));
  const embedUrl = `https://maps.google.com/maps?q=${encodeURIComponent(`${lat},${lon}`)}&z=${z}&output=embed&hl=tr`;

  container.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.title = opts.title || 'Google Haritalar Konumu';
  iframe.src = embedUrl;
  iframe.className = 'w-full h-64 sm:h-72 border-0 block';
  iframe.style.height = '280px';
  iframe.loading = 'lazy';
  iframe.referrerPolicy = 'no-referrer-when-downgrade';
  container.appendChild(iframe);
}

export function disposeGoogleLocationMap(invalidateToken = true): void {
  if (invalidateToken) {
    activeRenderToken += 1;
    lastFallbackState = null;
  }
  if (activeMarker) {
    try {
      activeMarker.map = null;
    } catch {
      // ignore cleanup errors
    }
    activeMarker = null;
  }
  activeMap = null;
  if (activeHost && activeHost.parentElement) {
    activeHost.parentElement.innerHTML = '';
  }
  activeHost = null;
  activeDarkMode = null;
}

export async function renderGoogleLocationMap(
  container: HTMLElement,
  opts: GoogleMapRenderOptions,
): Promise<void> {
  const token = ++activeRenderToken;
  lastFallbackState = { container, opts };
  const apiKey = getApiKey();

  if (!apiKey || quotaOrAuthFailed) {
    renderEmbedFallback(container, opts);
    return;
  }

  const pos: google.maps.LatLngLiteral = { lat: opts.lat, lng: opts.lon };

  if (
    activeMap &&
    activeMarker &&
    activeHost &&
    activeHost.isConnected &&
    activeHost.parentElement === container &&
    activeDarkMode === opts.dark
  ) {
    activeMap.panTo(pos);
    activeMap.setZoom(opts.zoom);
    activeMarker.position = pos;
    activeMarker.title = opts.title;
    return;
  }

  if (!optionsConfigured) {
    setOptions({
      key: apiKey,
      v: 'weekly',
      language: 'tr',
      region: 'TR',
      mapIds: [DEMO_MAP_ID],
    });
    optionsConfigured = true;
  }

  disposeGoogleLocationMap(false);
  const host = document.createElement('div');
  host.className = 'w-full h-64 sm:h-72 block';
  host.style.width = '100%';
  host.style.height = '280px';
  container.innerHTML = '';
  container.appendChild(host);

  try {
    const [{ Map }, { AdvancedMarkerElement, PinElement }] = await Promise.all([
      importLibrary('maps'),
      importLibrary('marker'),
    ]);

    if (token !== activeRenderToken || !host.isConnected || quotaOrAuthFailed) {
      if (quotaOrAuthFailed && container.isConnected && token === activeRenderToken) {
        renderEmbedFallback(container, opts);
      }
      return;
    }

    const accent = getPaletteAccentHex();
    const map = new Map(host, {
      center: pos,
      zoom: opts.zoom,
      mapId: DEMO_MAP_ID,
      colorScheme: opts.dark ? 'DARK' : 'LIGHT',
      gestureHandling: 'greedy',
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: true,
      internalUsageAttributionIds: [ATTRIBUTION_ID],
    });

    const pin = new PinElement({
      background: accent,
      borderColor: '#ffffff',
      glyphColor: '#ffffff',
      scale: 1.08,
    });

    const marker = new AdvancedMarkerElement({
      map,
      position: pos,
      content: pin,
      title: opts.title,
    });

    activeMap = map;
    activeMarker = marker;
    activeHost = host;
    activeDarkMode = opts.dark;
  } catch {
    if (token === activeRenderToken && container.isConnected) {
      renderEmbedFallback(container, opts);
    }
  }
}
