// Panel navigasyonu ve rol görünürlüğü (04 §2.1, §2.3; 14 §5 izin matrisi özeti).
// UI yalnız gizler; yetki API'de uygulanır.

import {
  BellRing,
  Bike,
  Building2,
  ChartColumn,
  CircleHelp,
  Clock,
  CreditCard,
  ListOrdered,
  MapPin,
  MessageCircle,
  MessageSquareText,
  MessagesSquare,
  PhoneCall,
  QrCode,
  Receipt,
  Settings,
  ShieldCheck,
  Siren,
  Smartphone,
  Store,
  UserCog,
  UsersRound,
  UtensilsCrossed,
  WalletCards,
  type LucideIcon,
  Landmark,
} from 'lucide-react';
import type { TenantRole } from '@siparis/core/enums';

export interface PanelNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  roles: readonly TenantRole[];
  /** Yalnız tam eşleşmede etkin (ör. /panel). */
  exact?: boolean;
  description?: string;
}

const OMC: readonly TenantRole[] = ['owner', 'manager', 'cashier'];
const OM: readonly TenantRole[] = ['owner', 'manager'];
/** Kişisel hesabı olan roller (kurye magic link ile girer, TOTP kullanmaz). */
const PERSONAL: readonly TenantRole[] = ['owner', 'manager', 'cashier', 'kitchen'];

export const PANEL_NAV: readonly PanelNavItem[] = [
  { href: '/panel', label: 'Canlı', icon: BellRing, roles: ['owner', 'manager', 'cashier', 'kitchen'], exact: true },
  { href: '/panel/siparisler', label: 'Siparişler', icon: ListOrdered, roles: OMC },
  { href: '/panel/telefon-siparisi', label: 'Telefon siparişi', icon: PhoneCall, roles: OMC },
  // Kasiyer ve mutfak yalnız "Tükendi" aç/kapa görür (04 §2.3 P-12).
  { href: '/panel/menu', label: 'Menü', icon: UtensilsCrossed, roles: ['owner', 'manager', 'cashier', 'kitchen'] },
  { href: '/panel/sohbetler', label: 'Sohbetler', icon: MessagesSquare, roles: OMC },
  { href: '/panel/musteriler', label: 'Müşteriler', icon: UsersRound, roles: OMC },
  { href: '/panel/raporlar', label: 'Raporlar', icon: ChartColumn, roles: OM },
  { href: '/panel/kuryeler', label: 'Kuryeler', icon: Bike, roles: OMC },
  { href: '/panel/ayarlar', label: 'Ayarlar', icon: Settings, roles: OM },
  // P-39: adım adım yardım; her rol kendi yapabildiği konuları görür (lib/help.ts)
  { href: '/panel/yardim', label: 'Yardım', icon: CircleHelp, roles: PERSONAL },
];

export const SETTINGS_NAV: readonly PanelNavItem[] = [
  { href: '/panel/ayarlar/isletme', label: 'İşletme bilgileri', description: 'Ad, künye, marka rengi, logo', icon: Store, roles: OM },
  { href: '/panel/ayarlar/etbis', label: 'ETBİS kaydı', description: 'Web satışı için Bakanlık kaydı rehberi', icon: Landmark, roles: OM },
  { href: '/panel/ayarlar/sube', label: 'Şube ve sipariş durumu', description: 'Adres, hazırlık süresi, yoğun ve durdur', icon: Building2, roles: OM },
  { href: '/panel/ayarlar/saatler', label: 'Çalışma saatleri', description: 'Haftalık saatler ve özel günler', icon: Clock, roles: OM },
  { href: '/panel/ayarlar/bolgeler', label: 'Teslimat bölgeleri', description: 'Mahalleler, harita, ücret ve min. sepet', icon: MapPin, roles: OM },
  { href: '/panel/ayarlar/odeme', label: 'Ödeme yöntemleri', description: 'Kapıda nakit, kart, yemek kartı', icon: CreditCard, roles: OM },
  // exact: alt sayfası "Bu cihazda bildirimler" menüde ayrı öğedir (ikisi birden etkin görünmesin)
  { href: '/panel/ayarlar/bildirimler', label: 'Müşteri bildirimleri', description: 'Hangi durumda mesaj gitsin', icon: MessageSquareText, roles: OM, exact: true },
  { href: '/panel/ayarlar/alarm', label: 'Sipariş alarmı', description: 'Uyarı zinciri ve otomatik iptal süresi', icon: Siren, roles: OM },
  // Yeni sipariş Web Push'u (00 §10 alarm t=0): cihaz başına tercih; kişisel hesabı olan herkes (kurye hariç)
  {
    href: '/panel/ayarlar/bildirimler/cihaz',
    label: 'Bu cihazda bildirimler',
    description: 'Yeni sipariş bildirimi (telefon, tablet)',
    icon: Smartphone,
    roles: PERSONAL,
  },
  // WhatsApp bağlantısı yalnız işletme sahibinde (00 §4; API de owner-only).
  { href: '/panel/ayarlar/whatsapp', label: 'WhatsApp', description: 'Dükkan kodu, QR, müşteri bağlantısı, numara', icon: MessageCircle, roles: ['owner'] },
  { href: '/panel/ayarlar/personel', label: 'Personel', description: 'Kullanıcılar, roller, kurye giriş linki', icon: UserCog, roles: OM },
  { href: '/panel/ayarlar/fis', label: 'Fiş', description: 'Mutfak ve paket fişi ayarları', icon: Receipt, roles: OM },
  { href: '/panel/ayarlar/qr', label: 'QR ve paylaşım', description: 'QR kod, afiş ve menü linkini paylaşma rehberi', icon: QrCode, roles: OM },
  // Paket, ödeme dönemi ve iptal yalnız işletme sahibinin iradesidir (04 §7.13; API de owner-only)
  { href: '/panel/ayarlar/abonelik', label: 'Abonelik', description: 'Paketiniz, ödeme dönemi, iptal', icon: WalletCards, roles: ['owner'] },
  // Kendi hesabının iki adımlı doğrulaması (00 §12a madde 7): kişisel hesabı olan herkes; sahibe önerilir.
  { href: '/panel/ayarlar/guvenlik', label: 'Güvenlik', description: 'İki adımlı doğrulama (hesabınız için)', icon: ShieldCheck, roles: PERSONAL },
];

/** Yol için kural: en uzun eşleşen öğe. Listede yoksa (ör. /panel/kurulum) herkes. */
export function isPathAllowed(pathname: string, role: TenantRole | null): boolean {
  if (!role) return false;
  const all = [...PANEL_NAV, ...SETTINGS_NAV];
  const match = all
    .filter((i) => (i.exact ? pathname === i.href : pathname === i.href || pathname.startsWith(`${i.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (!match) return role !== 'courier';
  return match.roles.includes(role);
}

export function navForRole(role: TenantRole | null): PanelNavItem[] {
  if (!role) return [];
  return PANEL_NAV.filter((i) => i.roles.includes(role));
}

export function settingsForRole(role: TenantRole | null): PanelNavItem[] {
  if (!role) return [];
  return SETTINGS_NAV.filter((i) => i.roles.includes(role));
}

export function isActive(pathname: string, item: Pick<PanelNavItem, 'href' | 'exact'>): boolean {
  return item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
}

/** Telefonda alt sekmeler (04 §1.2): Canlı · Sohbetler · Menü · Diğer. */
export const MOBILE_TAB_HREFS = ['/panel', '/panel/sohbetler', '/panel/menu'] as const;
