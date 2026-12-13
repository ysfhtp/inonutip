import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import esbuild from 'esbuild';
import {transform as lightningTransform} from 'lightningcss';
import fs from 'node:fs';
import path from 'path';
import postcss from 'postcss';
import {defineConfig, type Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function protectUploadedAssets() {
  return {
    name: 'protect-uploaded-assets',
    configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { statusCode: number; end: (s: string) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        if (req.url && req.url.includes('/assets/aistudio')) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        next();
      });
    },
    configurePreviewServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { statusCode: number; end: (s: string) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        if (req.url && req.url.includes('/assets/aistudio')) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        next();
      });
    },
    closeBundle() {
      const target = path.resolve(__dirname, 'dist', 'assets', 'aistudio');
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    },
  };
}

function emitBuildVersionPlugin(buildId: string): Plugin {
  return {
    name: 'emit-build-version',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl === '/version.json') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.end(JSON.stringify({ buildId: 'dev', builtAt: Date.now() }));
          return;
        }
        next();
      });
    },
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      if (fs.existsSync(distDir)) {
        fs.writeFileSync(
          path.join(distDir, 'version.json'),
          JSON.stringify({ buildId, builtAt: Date.now() }),
          'utf8',
        );
      }
    },
  };
}

function devManifestMiddleware(manifestObj: Record<string, unknown>) {
  return {
    name: 'dev-manifest-middleware',
    apply: 'serve' as const,
    configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (s: string) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl === '/manifest.webmanifest') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(JSON.stringify(manifestObj));
          return;
        }
        next();
      });
    },
    transformIndexHtml(html: string) {
      if (html.includes('rel="manifest"')) return html;
      return html.replace('</head>', '  <link rel="manifest" href="./manifest.webmanifest">\n</head>');
    },
  };
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depthParen++;
    } else if (ch === ')') {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === '[') {
      depthBracket++;
    } else if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function expandWhereSelector(selector: string): string {
  if (!selector.includes(':where(')) return selector;
  const expandOne = (sel: string): string[] => {
    const idx = sel.indexOf(':where(');
    if (idx === -1) return [sel];
    let depth = 0;
    let end = -1;
    for (let i = idx + 6; i < sel.length; i++) {
      if (sel[i] === '(') depth++;
      else if (sel[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) return [sel];
    const prefix = sel.slice(0, idx);
    const inner = sel.slice(idx + 7, end).trim();
    const suffix = sel.slice(end + 1);
    const branches = splitTopLevelCommas(inner);
    if (branches.length === 0) return [prefix + suffix];
    const out: string[] = [];
    for (const branch of branches) {
      for (const next of expandOne(prefix + branch + suffix)) {
        out.push(next);
      }
    }
    return out;
  };

  const expanded: string[] = [];
  for (const part of splitTopLevelCommas(selector)) {
    for (const item of expandOne(part)) {
      if (item && !expanded.includes(item)) expanded.push(item);
    }
  }
  return expanded.join(', ');
}

function colorMixFallbackValue(val: string): string | null {
  if (!val.includes('color-mix(')) return null;
  let changed = false;
  const replaced = val.replace(
    /color-mix\(\s*in\s+(?:oklab|srgb)\s*,\s*var\(\s*--[^,)]+\s*,\s*#([0-9a-fA-F]{6})\s*\)\s+(\d+(?:\.\d+)?)%\s*,\s*transparent\s*\)/gi,
    (_m, hex: string, pctStr: string) => {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const alpha = Math.max(0, Math.min(1, parseFloat(pctStr) / 100));
      changed = true;
      return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
    },
  );
  if (!changed || replaced.includes('color-mix(')) return null;
  return replaced;
}

function isInsideSupports(node: postcss.Node): boolean {
  let parent: postcss.Node | postcss.Document | undefined = node.parent;
  while (parent) {
    if (parent.type === 'atrule' && (parent as postcss.AtRule).name.toLowerCase() === 'supports') {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

function makeUniversalCss(css: string, filename: string): string {
  // Pass 1: unwrap Tailwind @layer blocks (preserving @layer properties at top) & eliminate :where()
  const root1 = postcss.parse(css);
  const propertiesLayerNodes: postcss.ChildNode[] = [];
  let unwrapped = true;
  while (unwrapped) {
    unwrapped = false;
    root1.walkAtRules('layer', (atRule) => {
      unwrapped = true;
      const params = (atRule.params || '').trim();
      if (!atRule.nodes || atRule.nodes.length === 0) {
        atRule.remove();
        return;
      }
      if (params === 'properties') {
        for (const child of atRule.nodes) {
          propertiesLayerNodes.push(child.clone());
        }
        atRule.remove();
        return;
      }
      atRule.replaceWith(...atRule.nodes.map((n) => n.clone()));
    });
  }
  if (propertiesLayerNodes.length > 0) {
    const firstNonCharset = root1.nodes.find(
      (n) => !(n.type === 'atrule' && (n as postcss.AtRule).name.toLowerCase() === 'charset'),
    );
    if (firstNonCharset) {
      for (const n of propertiesLayerNodes) {
        root1.insertBefore(firstNonCharset, n);
      }
    } else {
      root1.append(...propertiesLayerNodes);
    }
  }
  root1.walkRules((rule) => {
    if (rule.selector.includes(':where(')) {
      rule.selector = expandWhereSelector(rule.selector);
    }
  });

  // Lower modern colors (oklch/oklab), CSS nesting, inset, and syntax to Chrome 58+ / Safari 11+
  const transformed = lightningTransform({
    filename,
    code: Buffer.from(root1.toString(), 'utf8'),
    minify: true,
    targets: {
      chrome: 58 << 16,
      safari: 11 << 16,
    },
  });

  // Pass 2: insert safe CSS fallbacks AFTER lightningcss so lightningcss won't dedupe them
  const root2 = postcss.parse(Buffer.from(transformed.code).toString('utf8'));
  root2.walkRules((rule) => {
    const insideSupports = isInsideSupports(rule);
    const decls = rule.nodes ? rule.nodes.filter((n): n is postcss.Declaration => n.type === 'decl') : [];
    for (const decl of decls) {
      const val = decl.value;
      if (decl.prop === 'overflow-x' && val.trim() === 'clip') {
        const hasHidden = decls.some((d) => d.prop === 'overflow-x' && d.value.trim() === 'hidden');
        if (!hasHidden) {
          decl.cloneBefore({prop: 'overflow-x', value: 'hidden'});
        }
      }
      if (/\b\d*\.?\d+(?:dvh|lvh|svh)\b/i.test(val)) {
        const vhVal = val.replace(/\b(\d*\.?\d+)(?:dvh|lvh|svh)\b/gi, '$1vh');
        if (vhVal !== val) {
          const hasVh = decls.some((d) => d.prop === decl.prop && d.value === vhVal);
          if (!hasVh) {
            decl.cloneBefore({value: vhVal});
          }
        }
      }
      if (!insideSupports && val.includes('color-mix(')) {
        const fallback = colorMixFallbackValue(val);
        if (fallback) {
          const hasFallback = decls.some((d) => d.prop === decl.prop && d.value === fallback);
          if (!hasFallback) {
            decl.cloneBefore({value: fallback});
          }
        }
      }
    }
  });

  return root2.toString();
}

function universalBrowserCompatPlugin(): Plugin {
  return {
    name: 'universal-browser-compat',
    apply: 'build',
    enforce: 'post',
    async renderChunk(code, chunk) {
      if (!/\.(m?js)$/.test(chunk.fileName)) return null;
      // Transpile chunks to Chrome 64+ / Safari 12+ before final asset hashing
      // (preserving import.meta.url while lowering ?. / ?? / ES2020+ syntax for Smart TVs)
      const result = await esbuild.transform(code, {
        target: ['chrome64', 'safari12'],
        format: 'esm',
        minify: true,
        legalComments: 'none',
      });
      return {code: result.code, map: null};
    },
    async generateBundle(_options, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          const sourceText =
            typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
          item.source = makeUniversalCss(sourceText, fileName);
        } else if (item.type === 'asset' && /^assets\/.*\.(m?js)$/.test(fileName)) {
          const sourceText =
            typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
          const workerPolyfill =
            'if(typeof Promise.withResolvers!=="function"){Promise.withResolvers=function(){var a,b,c=new Promise(function(r,j){a=r;b=j;});return{promise:c,resolve:a,reject:b};};}' +
            'if(typeof Object.hasOwn!=="function"){Object.hasOwn=function(o,p){return Object.prototype.hasOwnProperty.call(o,p);};}\n';
          const result = await esbuild.transform(workerPolyfill + sourceText, {
            target: ['chrome64', 'safari12'],
            format: 'esm',
            minify: true,
            legalComments: 'none',
          });
          item.source = result.code;
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const appBuildId = mode === 'development'
    ? 'dev'
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const pwaManifest = {
    id: './',
    name: 'İnönü Tıp Dönem I Ders Programı',
    short_name: 'İnönü Tıp D1',
    description: 'İnönü Üniversitesi Tıp Fakültesi Dönem I (2026-2027) Türkçe ve İngilizce Ders Programı',
    lang: 'tr',
    theme_color: '#070d19',
    background_color: '#070d19',
    display: 'standalone' as const,
    start_url: './',
    scope: './',
    icons: [
      {
        src: './pwa-192x192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: './pwa-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: './pwa-maskable-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: './push-badge-96.png',
        sizes: '96x96',
        type: 'image/png',
        purpose: 'monochrome',
      },
    ],
    shortcuts: [
      {
        name: 'Bugünkü Dersler',
        short_name: 'Bugün',
        description: 'Günün ders programını aç',
        url: './?shortcut=daily',
        icons: [{ src: './pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Yemekhane Menüsü',
        short_name: 'Yemekhane',
        description: 'Günlük yemekhane menüsünü aç',
        url: './?shortcut=food',
        icons: [{ src: './pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'PDF Arşivi',
        short_name: 'PDF Arşivi',
        description: 'Yüklenmiş ders slayt ve PDF arşivini aç',
        url: './?shortcut=pdfs',
        icons: [{ src: './pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Sınav Sayacı',
        short_name: 'Sınavlar',
        description: 'Yaklaşan sınavları ve kurul sayacını aç',
        url: './?shortcut=info',
        icons: [{ src: './pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  };

  return {
    base: './',
    define: {
      __APP_BUILD_ID__: JSON.stringify(appBuildId),
    },
    plugins: [
      protectUploadedAssets(),
      emitBuildVersionPlugin(appBuildId),
      devManifestMiddleware(pwaManifest),
      react(),
      tailwindcss(),
      universalBrowserCompatPlugin(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: [],
        manifest: pwaManifest,
        workbox: {
          importScripts: ['push-sw.js'],
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: [
            '**/aistudio/**',
            '**/404.html',
            '**/pdfjs-vendor-*.js',
            '**/pdf.worker*.mjs',
            '**/pdfViewer-*.js',
            '**/adminExtras-*.js',
            '**/studyRooms-*.js',
            '**/pdfArchive-*.js',
            '**/studentFeedback-*.js',
            '**/foodRatings-*.js',
            '**/committeeScores-*.js',
            '**/site_mockup.jpg',
            '**/today_mockup.jpg',
          ],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          // Navigation HTML is handled Network-First in push-sw.js with precached index.html offline fallback
          navigateFallback: null as unknown as string,
          runtimeCaching: [
            {
              urlPattern: /\/data\.json(\?.*)?$/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'inonu-data-json-cache',
                networkTimeoutSeconds: 4,
                expiration: {
                  maxEntries: 2,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/gist\.githubusercontent\.com\/.*/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'inonu-gist-cache',
                networkTimeoutSeconds: 5,
                expiration: {
                  maxEntries: 4,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /\/version\.json(\?.*)?$/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^\/api\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 6,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 6,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/panel\.inonu\.edu\.tr\/servlet\/food.*/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'inonu-food-api-cache',
                networkTimeoutSeconds: 6,
                expiration: {
                  maxEntries: 14,
                  maxAgeSeconds: 60 * 60 * 24 * 3,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/panel\.inonu\.edu\.tr\/servlet\/image\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'inonu-food-images-v2',
                expiration: {
                  maxEntries: 36,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /\/schedules\/(tr|en)\.json(\?.*)?$/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'inonu-schedules-json-cache',
                expiration: {
                  maxEntries: 2,
                  maxAgeSeconds: 60 * 60 * 24 * 14,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /\/assets\/.*\.(js|mjs|css)$/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'inonu-lazy-chunks-cache-v4',
                expiration: {
                  maxEntries: 40,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: false,
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    build: {
      target: ['chrome64', 'safari12'],
      cssTarget: ['chrome64', 'safari12'],
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/pdfjs-dist')) return 'pdfjs-vendor';
            if (id.includes('node_modules/@firebase') || id.includes('node_modules/firebase')) {
              return 'firebase-vendor';
            }
            if (id.includes('/src/cloudApi.ts') || id.includes('\\src\\cloudApi.ts')) {
              return 'cloud-api';
            }
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
              return 'react-vendor';
            }
            return undefined;
          },
        },
      },
    },
    optimizeDeps: {
      include: ['firebase/app', 'firebase/firestore'],
    },
  };
});
