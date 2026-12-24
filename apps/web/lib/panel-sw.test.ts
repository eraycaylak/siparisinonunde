// public/panel-sw.js davranışı: çevrimdışı sayfa yalnız panel açılışında, önbellekte yalnız statik dosya (ISL-12).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

const SOURCE = readFileSync(fileURLToPath(new URL('../public/panel-sw.js', import.meta.url)), 'utf8');
const PAGE = readFileSync(fileURLToPath(new URL('../public/panel-cevrimdisi.html', import.meta.url)), 'utf8');

let handlers: Record<string, (e: unknown) => void>;
let stores: Map<string, Set<string>>;
let online: boolean;
let network: string[];
// Bildirim (kurye ve panel): açık pencereler, açılan adresler, gösterilen bildirimler, worker kapsamı
let windows: { url: string; focus: () => Promise<void> }[];
let opened: string[];
let focused: string[];
let shown: { title: string; data: { url: string } }[];
let scope: string;

beforeEach(() => {
  handlers = {};
  stores = new Map([['panel-cevrimdisi-v0', new Set()], ['baska-onbellek', new Set()]]);
  online = true;
  network = [];
  opened = [];
  focused = [];
  shown = [];
  scope = 'https://panel.test/panel/';
  const win = (url: string) => ({ url, focus: async () => void focused.push(url) });
  windows = [win('https://panel.test/panel'), win('https://panel.test/kurye')];
  const go = async (r: { url: string }) => {
    network.push(r.url);
    if (!online) throw new TypeError('ağ yok');
    return `ağ:${r.url}`;
  };
  const caches = {
    open: async (name: string) => {
      const set = stores.get(name) ?? stores.set(name, new Set()).get(name)!;
      return {
        match: async (u: string) => (set.has(u) ? `önbellek:${u}` : undefined),
        add: async (r: { url: string }) => {
          await go(r);
          set.add(r.url);
        },
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
    match: async (u: string, o: { cacheName: string }) => (stores.get(o.cacheName)?.has(u) ? `önbellek:${u}` : undefined),
  };
  const self = {
    addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined, matchAll: async () => windows, openWindow: async (u: string) => void opened.push(u) },
    registration: {
      get scope() {
        return scope;
      },
      showNotification: async (title: string, o: { data: { url: string } }) => void shown.push({ title, data: o.data }),
    },
    location: { origin: 'https://panel.test' },
    caches,
  };
  class Req {
    constructor(readonly url: string) {}
  }
  vm.runInNewContext(SOURCE, { self, fetch: go, Request: Req, URL });
});

async function fire(type: string, over: Record<string, unknown> = {}): Promise<unknown> {
  const waits: Promise<unknown>[] = [];
  let response: Promise<unknown> | undefined;
  handlers[type]!({ waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<unknown>) => (response = p), ...over });
  const out = response ? await response : undefined;
  await Promise.all(waits);
  return out;
}
const open = (path: string, mode = 'navigate') => fire('fetch', { request: { url: `https://panel.test${path}`, mode } });
const cached = () => [...(stores.get('panel-cevrimdisi-v1') ?? [])];

describe('panel service worker: çevrimdışı sayfa', () => {
  it('kurulumda yalnız statik sayfayı saklar, eski sürümünü siler, başka önbelleğe dokunmaz', async () => {
    await fire('install');
    await fire('activate');
    expect(cached()).toEqual(['/panel-cevrimdisi.html']);
    expect([...stores.keys()].sort()).toEqual(['baska-onbellek', 'panel-cevrimdisi-v1']);
  });

  it('internet yokken /panel ve alt sayfaları çevrimdışı sayfayı verir; internet varken her zaman ağ', async () => {
    await fire('install');
    expect(await open('/panel')).toBe('ağ:https://panel.test/panel');
    online = false;
    expect(await open('/panel')).toBe('önbellek:/panel-cevrimdisi.html');
    expect(await open('/panel/siparisler?x=1')).toBe('önbellek:/panel-cevrimdisi.html');
    expect(cached()).toEqual(['/panel-cevrimdisi.html']);
  });

  it('API, görsel ve panel dışı sayfalara dokunmaz', async () => {
    network = [];
    for (const [p, m] of [['/api/v1/panel/orders/active', 'cors'], ['/panel/x', 'no-cors'], ['/panelim', 'navigate'], ['/admin', 'navigate']] as const) {
      expect(await open(p, m)).toBeUndefined();
    }
    expect(network).toEqual([]);
  });

  it('kurulumda sayfa indirilemezse kurulum yine tamamlanır, ilk başarılı açılışta indirilir', async () => {
    online = false;
    await fire('install');
    await expect(open('/panel')).rejects.toThrow('ağ yok');
    online = true;
    await open('/panel');
    expect(cached()).toEqual(['/panel-cevrimdisi.html']);
  });

  it('sayfa dış kaynak yüklemez ve bağlantı dönünce kendini yeniler', () => {
    expect(PAGE).not.toMatch(/https?:|src=|<link/);
    expect(PAGE).toContain("addEventListener('online'");
    expect(PAGE).toContain('location.reload()');
  });
});

describe('panel service worker: kurye bildirimi (KY-04)', () => {
  const click = (url: string) => fire('notificationclick', { notification: { close: () => undefined, data: { url } } });

  it('bildirim kurye ekranını açar; açık kurye ekranı varsa ona, panel bildirimi panele odaklanır', async () => {
    await fire('push', { data: { json: () => ({ title: 'Yeni teslimat', url: '/kurye', orderId: 'o1' }) } });
    expect(shown).toEqual([{ title: 'Yeni teslimat', data: { url: '/kurye', orderId: 'o1' } }]);
    await click('/kurye');
    await click('/panel?siparis=o1');
    expect(focused).toEqual(['https://panel.test/kurye', 'https://panel.test/panel']);
    expect(opened).toEqual([]);
    windows = windows.filter((w) => w.url.endsWith('/panel'));
    await click('/kurye');
    expect(opened).toEqual(['https://panel.test/kurye']);
  });

  it('yenilenen abonelik worker kapsamının ucuna yazılır', async () => {
    const newSubscription = { toJSON: () => ({ endpoint: 'x' }) };
    const urls: string[] = [];
    handlers = {};
    vm.runInNewContext(SOURCE, {
      self: { addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h), location: { origin: 'https://panel.test' }, registration: { get scope() { return scope; } } },
      fetch: async (u: string) => void urls.push(u),
      URL,
    });
    await fire('pushsubscriptionchange', { newSubscription });
    scope = 'https://panel.test/kurye';
    await fire('pushsubscriptionchange', { newSubscription });
    expect(urls).toEqual(['/api/v1/panel/push/subscribe', '/api/v1/courier/push/subscribe']);
  });
});
