// Panel Web Push istemcisi (00 §10 alarm t=0, 04 §4.1 "Web Push izni (ilk sefer)", §4.5).
// Service worker: public/panel-sw.js, kapsam /panel/ (çevrimdışı sayfa için ayrıca /panel). Sunucu: /api/v1/panel/push/* (14 §6.3).
// Kurye ekranı aynı worker'ı kendi kapsamıyla (/kurye) ve kendi uçlarıyla (/courier/push/*) kullanır: PushApp.
// Kurallar: izin yalnız kullanıcı jestinde istenir (vardiya başlatma, "Sesi aç", ayar anahtarı); kullanıcı bu cihazda
// bildirimi kapattıysa (yerel tercih) vardiya başlatma yeniden açmaz. Destek görünümünde (impersonation) hiç çalışmaz.

import type { PushPublicKeyResponse, PushSubscribeResponse, PushTestResponse, PushUnsubscribeResponse } from '@siparis/core/notifications/contracts';
import { apiFetch } from '@/lib/api';

export const PANEL_SW_URL = '/panel-sw.js';
export const PANEL_SW_SCOPE = '/panel/';
/** Çevrimdışı sayfa kaydı: canlı sipariş ekranı `/panel` ancak bu kapsamda yakalanır. Bildirim aboneliği taşımaz. */
export const PANEL_SHELL_SCOPE = '/panel';
/** Bildirim aboneliğinin ait olduğu ekran: worker kapsamı, sunucu uçları ve "bu cihazda kapalı" tercihi ayrıdır. */
export interface PushApp {
  scope: string;
  api: string;
  /** Kullanıcı bu cihazda bildirimi kapattı (vardiya başlatma yeniden açmasın) */
  optOutKey: string;
}
export const PANEL_PUSH: PushApp = { scope: PANEL_SW_SCOPE, api: '/panel/push', optOutKey: 'siparisinonunde:push-off' };
export const COURIER_PUSH: PushApp = { scope: '/kurye', api: '/courier/push', optOutKey: 'siparisinonunde:kurye-push-off' };
/** Tarayıcının itme servisine kaydı bu sürede bitmezse vazgeçilir (ağ engelli, servis yanıtsız). */
const SUBSCRIBE_TIMEOUT_MS = 20_000;

// ---------------------------------------------------------------------------
// Saf yardımcılar (birim testli)

/** VAPID genel anahtarı (base64url) → applicationServerKey baytları. */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Mevcut aboneliğin anahtarı sunucudaki VAPID anahtarıyla aynı mı (anahtar değiştiyse yeniden abone olunur). */
export function sameApplicationServerKey(current: ArrayBuffer | null | undefined, publicKey: string): boolean {
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = urlBase64ToUint8Array(publicKey);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface PushPlatform {
  /** iPhone/iPad (iPadOS masaüstü kimliğiyle gelse de dokunmatik Mac olarak) */
  ios: boolean;
  /** iOS sürümü (ana sürüm.alt sürüm), bilinmiyorsa null */
  iosVersion: number | null;
  /** Ana ekrandan (standalone) açılmış mı */
  standalone: boolean;
  /** iOS'ta push için önce ana ekrana eklenmeli (16.4+, standalone) */
  needsHomeScreen: boolean;
  /** iOS 16.4'ten eski: web push hiç yok */
  iosTooOld: boolean;
}

/** Kullanıcı ajanından platform: iOS'ta web push yalnız ana ekrana eklenmiş web uygulamasında, iOS 16.4+ (06 §7.8). */
export function detectPushPlatform(userAgent: string, opts: { standalone: boolean; maxTouchPoints?: number }): PushPlatform {
  const iphone = /iPhone|iPad|iPod/.test(userAgent);
  const ipadDesktop = /Macintosh/.test(userAgent) && (opts.maxTouchPoints ?? 0) > 1;
  const ios = iphone || ipadDesktop;
  let iosVersion: number | null = null;
  const m = /OS (\d+)[_.](\d+)/.exec(userAgent) ?? (ipadDesktop ? /Version\/(\d+)\.(\d+)/.exec(userAgent) : null);
  if (ios && m) iosVersion = Number(m[1]) + Number(m[2]) / 100;
  const iosTooOld = ios && iosVersion != null && iosVersion < 16.04;
  return { ios, iosVersion, standalone: opts.standalone, needsHomeScreen: ios && !opts.standalone && !iosTooOld, iosTooOld };
}

// ---------------------------------------------------------------------------
// Tarayıcı

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function currentPlatform(): PushPlatform {
  if (typeof window === 'undefined') return detectPushPlatform('', { standalone: false });
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return detectPushPlatform(navigator.userAgent, { standalone, maxTouchPoints: navigator.maxTouchPoints });
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export function isPushOptedOut(app: PushApp = PANEL_PUSH): boolean {
  try {
    return window.localStorage.getItem(app.optOutKey) === '1';
  } catch {
    return false;
  }
}

function setOptOut(app: PushApp, off: boolean): void {
  try {
    if (off) window.localStorage.setItem(app.optOutKey, '1');
    else window.localStorage.removeItem(app.optOutKey);
  } catch {
    /* gizli sekme vb. */
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Kayıt etkin olana kadar bekler (subscribe etkin worker ister). */
async function waitActive(reg: ServiceWorkerRegistration, timeoutMs = 10_000): Promise<ServiceWorkerRegistration> {
  if (reg.active) return reg;
  const sw = reg.installing ?? reg.waiting;
  if (!sw) return reg;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      sw.removeEventListener('statechange', check);
      resolve();
    };
    const check = () => {
      if (sw.state === 'activated' || sw.state === 'redundant') done();
    };
    const timer = setTimeout(done, timeoutMs);
    sw.addEventListener('statechange', check);
    check();
  });
  return reg;
}

/**
 * Panel service worker'ını kaydeder (varsayılan kapsam /panel/). `/panel` sayfası kapsam dışında kalır (worker sayfayı yönetmez,
 * yalnız bildirim alır); bu yüzden `navigator.serviceWorker.ready` yerine kaydın kendisi beklenir.
 */
export async function registerPanelServiceWorker(scope: string = PANEL_SW_SCOPE): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(scope);
  // Yalnız /panel kaydı varken getRegistration('/panel/') onu döndürür; abonelik ona bağlanmasın (kapsam karşılaştırılır)
  const reg =
    existing && new URL(existing.scope).pathname === scope && existing.active?.scriptURL.endsWith(PANEL_SW_URL)
      ? existing
      : await navigator.serviceWorker.register(PANEL_SW_URL, { scope, updateViaCache: 'none' });
  return waitActive(reg);
}

/** Çevrimdışı sayfa (ISL-12): bildirim izninden bağımsız kaydedilir. Desteklenmeyen tarayıcıda ve hatada sessizdir. */
export async function registerPanelOfflinePage(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.register(PANEL_SW_URL, { scope: PANEL_SHELL_SCOPE, updateViaCache: 'none' }).catch(() => undefined);
}

export async function fetchPushPublicKey(app: PushApp = PANEL_PUSH): Promise<PushPublicKeyResponse> {
  return apiFetch<PushPublicKeyResponse>(`${app.api}/public-key`);
}

/** Tarayıcıdaki mevcut abonelik (yoksa null). */
export async function currentSubscription(app: PushApp = PANEL_PUSH): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration(app.scope);
  return (await reg?.pushManager.getSubscription()) ?? null;
}

async function postSubscription(app: PushApp, sub: PushSubscription): Promise<PushSubscribeResponse> {
  return apiFetch<PushSubscribeResponse>(`${app.api}/subscribe`, { method: 'POST', body: sub.toJSON() });
}

export type PushEnableResult =
  | { ok: true }
  | { ok: false; reason: 'unsupported' | 'needs_home_screen' | 'denied' | 'dismissed' | 'server_disabled' | 'opted_out' | 'error'; message?: string };

/**
 * Bu cihazda bildirimi açar: izin (kullanıcı jestinde, ilk adım) → VAPID anahtarı → service worker → abonelik →
 * sunucuya kayıt. `respectOptOut`: vardiya başlatmada kullanıcının "kapalı" tercihine uyulur.
 */
export async function enablePush(opts: { respectOptOut?: boolean; app?: PushApp } = {}): Promise<PushEnableResult> {
  const app = opts.app ?? PANEL_PUSH;
  if (opts.respectOptOut && isPushOptedOut(app)) return { ok: false, reason: 'opted_out' };
  if (!isPushSupported()) return { ok: false, reason: currentPlatform().needsHomeScreen ? 'needs_home_screen' : 'unsupported' };
  // İzin isteği jest içinde, hiçbir beklemeden önce (Safari/Firefox jest ister)
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission !== 'granted') return { ok: false, reason: permission === 'denied' ? 'denied' : 'dismissed' };
  try {
    const key = await fetchPushPublicKey(app);
    if (!key.enabled || !key.publicKey) return { ok: false, reason: 'server_disabled' };
    const reg = await registerPanelServiceWorker(app.scope);
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameApplicationServerKey(sub.options.applicationServerKey, key.publicKey)) {
      await sub.unsubscribe().catch(() => false);
      sub = null;
    }
    sub ??= await withTimeout(
      reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key.publicKey) }),
      SUBSCRIBE_TIMEOUT_MS,
      'Bildirim servisine bağlanılamadı',
    );
    await postSubscription(app, sub);
    setOptOut(app, false);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

/** Bu cihazda bildirimi kapatır: sunucudan ve tarayıcıdan siler, yerel "kapalı" tercihini yazar. */
export async function disablePush(app: PushApp = PANEL_PUSH): Promise<void> {
  setOptOut(app, true);
  const sub = await currentSubscription(app);
  if (!sub) return;
  try {
    await apiFetch<PushUnsubscribeResponse>(`${app.api}/unsubscribe`, { method: 'POST', body: { endpoint: sub.endpoint } });
  } finally {
    await sub.unsubscribe().catch(() => false);
  }
}

/**
 * Panel açılışında sessiz eşitleme: izin verilmiş ve tarayıcıda abonelik varsa sunucuya yeniden bildirir (yeni oturum,
 * başka kullanıcı ya da silinmiş kayıt). İzin istemez, yeni abonelik açmaz.
 */
export async function syncPushSubscription(app: PushApp = PANEL_PUSH): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted' || isPushOptedOut(app)) return false;
  try {
    const sub = await currentSubscription(app);
    if (!sub) return false;
    const key = await fetchPushPublicKey(app);
    if (!key.enabled || !key.publicKey || !sameApplicationServerKey(sub.options.applicationServerKey, key.publicKey)) return false;
    await postSubscription(app, sub);
    return true;
  } catch {
    return false;
  }
}

export async function sendTestPush(endpoint: string): Promise<PushTestResponse> {
  return apiFetch<PushTestResponse>('/panel/push/test', { method: 'POST', body: { endpoint } });
}
