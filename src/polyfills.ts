// Universal browser & Smart TV compatibility polyfills (Samsung Tizen, LG webOS, Android TV, older iOS/Android WebViews).
// Imported first in src/main.tsx before any application or vendor code runs.

(() => {
  const g: Record<string, any> =
    typeof globalThis !== 'undefined'
      ? globalThis
      : typeof window !== 'undefined'
        ? window
        : typeof self !== 'undefined'
          ? self
          : {};

  if (typeof (g as any).globalThis === 'undefined') {
    try {
      (g as any).globalThis = g;
    } catch {
      // ignore read-only global
    }
  }

  // AbortSignal.timeout (Chrome < 103, Safari < 16, Tizen / webOS TV browsers)
  if (typeof g.AbortSignal !== 'undefined' && typeof g.AbortSignal.timeout !== 'function') {
    try {
      g.AbortSignal.timeout = (ms: number): AbortSignal => {
        if (typeof g.AbortController === 'function') {
          const ctrl = new g.AbortController();
          const timer = setTimeout(() => {
            try {
              ctrl.abort(new DOMException('The operation timed out.', 'TimeoutError'));
            } catch {
              try {
                ctrl.abort();
              } catch {
                // ignore
              }
            }
          }, Math.max(0, Number(ms) || 0));
          if (ctrl.signal && typeof ctrl.signal.addEventListener === 'function') {
            ctrl.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
              },
              { once: true },
            );
          }
          return ctrl.signal;
        }
        return {} as AbortSignal;
      };
    } catch {
      // ignore if non-configurable
    }
  }

  // Object.hasOwn (Chrome < 93, Safari < 15.4)
  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = (obj: object, prop: PropertyKey): boolean =>
      Object.prototype.hasOwnProperty.call(obj, prop);
  }

  // Object.fromEntries (Chrome < 73, Safari < 12.1)
  if (typeof Object.fromEntries !== 'function') {
    Object.fromEntries = (entries: Iterable<readonly [PropertyKey, any]>): Record<string, any> => {
      const out: Record<string, any> = {};
      if (entries) {
        for (const pair of entries) {
          if (pair && pair.length >= 2) {
            out[String(pair[0])] = pair[1];
          }
        }
      }
      return out;
    };
  }

  // Array.prototype.at (Chrome < 92, Safari < 15.4)
  if (typeof Array.prototype.at !== 'function') {
    Object.defineProperty(Array.prototype, 'at', {
      value: function (this: any[], idx: number) {
        const len = this.length >>> 0;
        const n = Math.trunc(Number(idx)) || 0;
        const k = n >= 0 ? n : len + n;
        if (k < 0 || k >= len) return undefined;
        return this[k];
      },
      writable: true,
      configurable: true,
    });
  }

  // String.prototype.at (Chrome < 92, Safari < 15.4)
  if (typeof String.prototype.at !== 'function') {
    Object.defineProperty(String.prototype, 'at', {
      value: function (this: string, idx: number) {
        const str = String(this);
        const len = str.length;
        const n = Math.trunc(Number(idx)) || 0;
        const k = n >= 0 ? n : len + n;
        if (k < 0 || k >= len) return undefined;
        return str.charAt(k);
      },
      writable: true,
      configurable: true,
    });
  }

  // String.prototype.replaceAll (Chrome < 85, Safari < 13.1)
  if (typeof String.prototype.replaceAll !== 'function') {
    Object.defineProperty(String.prototype, 'replaceAll', {
      value: function (this: string, search: string | RegExp, replaceValue: any) {
        const str = String(this);
        if (search instanceof RegExp) {
          if (!search.global) {
            throw new TypeError('replaceAll must be called with a global RegExp');
          }
          return str.replace(search, replaceValue);
        }
        const needle = String(search);
        if (!needle) {
          if (typeof replaceValue === 'function') {
            return str.replace(/(?:)/g, replaceValue);
          }
          const r = String(replaceValue);
          return r + str.split('').join(r) + r;
        }
        if (typeof replaceValue === 'function') {
          const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return str.replace(new RegExp(escaped, 'g'), replaceValue);
        }
        return str.split(needle).join(String(replaceValue));
      },
      writable: true,
      configurable: true,
    });
  }

  // Array.prototype.flat & flatMap (Chrome < 69, Safari < 12)
  if (typeof Array.prototype.flat !== 'function') {
    Object.defineProperty(Array.prototype, 'flat', {
      value: function (this: any[], depth = 1): any[] {
        const d = Math.max(0, Math.floor(Number(depth) || 0));
        const flatten = (arr: any[], curDepth: number): any[] => {
          const res: any[] = [];
          for (let i = 0; i < arr.length; i++) {
            if (!(i in arr)) continue;
            const item = arr[i];
            if (Array.isArray(item) && curDepth > 0) {
              res.push(...flatten(item, curDepth - 1));
            } else {
              res.push(item);
            }
          }
          return res;
        };
        return flatten(this, d);
      },
      writable: true,
      configurable: true,
    });
  }

  if (typeof Array.prototype.flatMap !== 'function') {
    Object.defineProperty(Array.prototype, 'flatMap', {
      value: function (this: any[], cb: (v: any, i: number, a: any[]) => any, thisArg?: any): any[] {
        return this.map(cb, thisArg).flat(1);
      },
      writable: true,
      configurable: true,
    });
  }

  // Promise.allSettled (Chrome < 76, Safari < 13)
  if (typeof Promise.allSettled !== 'function') {
    Promise.allSettled = ((promises: Iterable<any>) =>
      Promise.all(
        Array.from(promises).map((p) =>
          Promise.resolve(p).then(
            (value) => ({ status: 'fulfilled' as const, value }),
            (reason) => ({ status: 'rejected' as const, reason }),
          ),
        ),
      )) as typeof Promise.allSettled;
  }

  // Promise.withResolvers (Chrome < 119, Safari < 17.4 — used by modern pdfjs-dist / deps)
  if (typeof (Promise as any).withResolvers !== 'function') {
    (Promise as any).withResolvers = function <T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
  }

  // crypto.randomUUID (Chrome < 92, non-HTTPS, older Smart TV WebViews)
  if (typeof g.crypto !== 'undefined' && typeof g.crypto.randomUUID !== 'function') {
    try {
      g.crypto.randomUUID = (): string => {
        const bytes = new Uint8Array(16);
        if (typeof g.crypto.getRandomValues === 'function') {
          g.crypto.getRandomValues(bytes);
        } else {
          for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      };
    } catch {
      // ignore
    }
  }

  // structuredClone fallback (Chrome < 98, Safari < 15.4)
  if (typeof g.structuredClone !== 'function') {
    g.structuredClone = <T>(val: T): T => {
      if (val === null || typeof val !== 'object') return val;
      try {
        return JSON.parse(JSON.stringify(val)) as T;
      } catch {
        return val;
      }
    };
  }

  // queueMicrotask fallback (Chrome < 71)
  if (typeof g.queueMicrotask !== 'function') {
    g.queueMicrotask = (cb: VoidFunction) => {
      Promise.resolve()
        .then(cb)
        .catch((err) => {
          setTimeout(() => {
            throw err;
          }, 0);
        });
    };
  }
})();

export {};
