'use client';

// "Menü linkini nasıl paylaşırım" (00 §9 "Kırmızı çizgi korumaları" madde 2). Panelde toplu gönderim yolu yoktur;
// bu bölüm menü bağlantısının MÜŞTERİNİN BAŞLATTIĞI yollarla paylaşılmasını öğretir. Metinler lib/share-guide.ts'te.

import { Copy, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { SHARE_IYS_WARNING, shareTexts } from '@/lib/share-guide';
import { Section } from './settings-shell';

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Kopyalandı.');
  } catch {
    toast.error('Kopyalanamadı.');
  }
}

function CopyBlock({ title, steps, text, label }: { title: string; steps: string; text: string; label?: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border p-3">
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      <p className="text-sm text-fg-muted">{steps}</p>
      {label ? <span className="text-xs font-semibold text-fg-muted">{label}</span> : null}
      <p className="whitespace-pre-wrap break-words rounded-md bg-surface p-2 font-mono text-sm text-fg">{text}</p>
      <div>
        <Button variant="secondary" size="sm" onClick={() => void copy(text)}>
          <Copy aria-hidden />
          Metni kopyala
        </Button>
      </div>
    </div>
  );
}

export function ShareGuide({ businessName, menuUrl }: { businessName: string; menuUrl: string | null }) {
  if (!menuUrl) return null;
  const t = shareTexts(businessName, menuUrl);
  return (
    <Section
      title="Menü linkini nasıl paylaşırım?"
      description="Müşteriniz size yazdığında ya da QR'ı okuttuğunda menünüz açılır. Aşağıdaki hazır metinleri kendi WhatsApp Business ve Instagram hesabınıza bir kez ekleyin."
    >
      <p className="flex items-start gap-2 rounded-md bg-warning-bg p-3 text-sm text-fg" role="note">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <span>{SHARE_IYS_WARNING}</span>
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <CopyBlock
          title="1. QR kod"
          steps="Yukarıdaki menü QR'ını kapıya, kasaya, masalara ve paket kartına koyun. Müşteri okutunca menünüz açılır."
          text={menuUrl}
          label="Menü bağlantısı"
        />
        <CopyBlock
          title="2. WhatsApp Business karşılama mesajı"
          steps="WhatsApp Business › Ayarlar › İşletme araçları › Karşılama mesajı. Size ilk kez yazan müşteriye bu metin kendiliğinden gider."
          text={t.welcome}
        />
        <CopyBlock
          title="3. Hızlı yanıt"
          steps={`WhatsApp Business › İşletme araçları › Hızlı yanıtlar › yeni ekle. Kısayol: /${t.quickReplyShortcut}. Müşteri menü sorunca sohbette /${t.quickReplyShortcut} yazıp gönderin.`}
          text={t.quickReply}
        />
        <CopyBlock
          title="4. Instagram biyografisi"
          steps="Instagram › Profili düzenle › Bağlantılar ya da Biyografi. Profilinize gelen müşteri menüye tek dokunuşla ulaşır."
          text={t.instagramBio}
        />
      </div>
    </Section>
  );
}
