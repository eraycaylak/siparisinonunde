'use client';

// "SMS (Netgsm) kurulumu" (yalnız platform sahibi; docs/18 §2): adım adım kurulum rehberi, durum, hesap denetimi
// (başlık + bakiye) ve yöneticinin KENDİ numarasına deneme. API anahtarı ekranda hiçbir biçimde görünmez.

import { useState, type FormEvent } from 'react';
import { RefreshCw, Search, Send, ShieldCheck } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AdminSmsCheck, AdminSmsSetupStatus, AdminSmsTestInfo, AdminSmsTestOtp, AdminSmsTestVerify } from '@siparis/core/admin/sms-setup';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Spinner } from '@/components/ui/spinner';
import { apiFetch, useApiQuery } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { InfoRow, QueryError } from './common';
import { ActionError, StepCard, ToneBadge, useAction } from './whatsapp-setup';

const STATUS_KEY = ['admin', 'sms', 'setup'] as const;

/** Netgsm portalı ve Cloudflare'de elle yapılacaklar (sırayla; docs/18 §2 ile aynı). */
const PORTAL_STEPS: readonly { title: string; text: string }[] = [
  {
    title: 'Hesabın sahibini kontrol edin',
    text: 'Netgsm hesabı Lazım Teknoloji Ltd. Şti. adına olmalı: gerçek müşterilere SMS başlamadan önce sözleşme, KVKK veri işleyen sözleşmesi ve fatura şirket adına düzenlenir. Hesap şahıs adınaysa Netgsm’e devir ya da yeni hesap sorun. Kendi numaranıza deneme için beklemeniz gerekmez.',
  },
  {
    title: 'Yemek Gelsin’e ayrı bir API alt kullanıcısı açın (şart)',
    text: 'Netgsm portalı → Abonelik İşlemleri → API İşlemleri. Başka bir projenin (ör. LAZIM) alt kullanıcısını ya da anahtarını KULLANMAYIN: Netgsm her oturum yenilemesinde öncekini iptal eder, iki proje birbirinin SMS’ini keser. IP kısıtı tanımlamayın (sunucumuzun IP adresi sabit değil).',
  },
  {
    title: 'Gönderici başlığını seçin',
    text: 'Müşterinin telefonunda görünen ad. Hesapta onaylı bir başlık varsa (ör. LAZIMLOJSTK) onunla başlayabilirsiniz; işletmenin adı her mesajın içinde yazar. Müşteriye tanıdık gelmesi için YEMEKGELSIN başlığına da başvurun (en çok 11 karakter; Netgsm onaylar).',
  },
  {
    title: 'Bakiyeyi kontrol edin',
    text: 'Normal SMS paketi ya da kredi yeterlidir. Doğrulama kodu da normal SMS olarak gider: ayrı OTP hizmeti gerekmez.',
  },
  {
    title: 'API anahtarını kopyalayın',
    text: 'API İşlemleri ekranında alt kullanıcının satırındaki “API Anahtarı” (</>) düğmesi → ana hesabın telefonuna gelen onay kodu → Kopyala. Anahtarı kimseye göndermeyin, sohbete yapıştırmayın.',
  },
  {
    title: 'Cloudflare’e iki secret girin',
    text: 'Cloudflare paneli → Workers & Pages → siparisinonunde-dev → Settings → Variables and Secrets → Add. Türü (Type) “Secret” seçin; “Text” seçerseniz bir sonraki yayında silinir. NETGSM_API_KEY = kopyaladığınız anahtar; NETGSM_HEADER = başlığın Netgsm’deki birebir yazımı. Sonra Deploy.',
  },
  {
    title: 'Sunucunun kendini yenilemesini bekleyin',
    text: 'Başka bir şey yapmanız gerekmez: sunucu yeni değerleri 5–15 dakika içinde kendiliğinden alır ve bu sırada site 1–2 dakika yanıt vermeyebilir (yoğun saatte ve yeni sürüm yayınlanırken yapmayın). Sonra bu sayfada Yenile’ye basın.',
  },
];

export function SmsSetupScreen() {
  const q = useApiQuery<AdminSmsSetupStatus>(STATUS_KEY, '/admin/sms/setup');
  const s = q.data;
  return (
    <>
      <PageHeader
        title="SMS (Netgsm) kurulumu"
        description="Doğrulama kodu, sipariş durumu ve işletme alarmı SMS’leri Netgsm’den gider. Buradaki her işlem denetim kaydına yazılır."
        actions={
          <Button variant="secondary" onClick={() => void q.refetch()} loading={q.isFetching}>
            <RefreshCw aria-hidden />
            Yenile
          </Button>
        }
      />
      {q.isError ? <QueryError error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.isPending ? <Spinner label="SMS durumu yükleniyor" /> : null}
      {s ? (
        <div className="flex flex-col gap-4">
          <StatusCard s={s} />
          <GuideCard />
          <CheckStep s={s} />
          <TestOtpStep s={s} />
          <TestInfoStep s={s} />
        </div>
      ) : null}
    </>
  );
}

function StatusCard({ s }: { s: AdminSmsSetupStatus }) {
  const netgsm = s.provider === 'netgsm';
  const clean = netgsm && s.delivers && s.problems.length === 0;
  // Oturum hiç açılmadıysa anahtarın geçerli olduğu bilinmez: "açık" denmez
  const [tone, label] = !netgsm
    ? (['bad', 'SMS kapalı'] as const)
    : clean && s.token.state === 'ok'
      ? (['ok', 'SMS açık'] as const)
      : clean && s.token.state === 'none'
        ? (['warn', 'Henüz denenmedi'] as const)
        : (['warn', 'Dikkat gerekiyor'] as const);
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Durum</CardTitle>
          <ToneBadge tone={tone}>{label}</ToneBadge>
        </div>
        <CardDescription>API anahtarı güvenlik için hiç gösterilmez; yalnız tanımlı olup olmadığı yazılır.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {s.problems.length ? (
          <ul className="flex flex-col gap-2 rounded-md bg-warning-bg p-3 text-sm text-fg">
            {s.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
        <dl className="grid gap-x-6 divide-y divide-border lg:grid-cols-2 lg:divide-y-0">
          <InfoRow label="API anahtarı">
            <ToneBadge tone={s.apiKeySet ? 'ok' : 'bad'}>{s.apiKeySet ? 'Tanımlı' : 'Yok'}</ToneBadge>
          </InfoRow>
          <InfoRow label="Gönderici başlığı">{s.header ?? <ToneBadge tone="bad">Yok</ToneBadge>}</InfoRow>
          <InfoRow label="Doğrulama kodunun kanalı">{s.codeChannel === 'otp' ? 'Netgsm OTP hizmeti' : 'Normal SMS'}</InfoRow>
          <InfoRow label="Netgsm oturumu">
            {s.token.state === 'error' ? (
              <span className="flex flex-col items-start gap-1">
                <ToneBadge tone="bad">Açılamadı</ToneBadge>
                <span>{s.token.message}</span>
              </span>
            ) : s.token.state === 'ok' ? (
              <ToneBadge tone="ok">Açık{s.token.at ? ` · ${formatDateTime(s.token.at)}` : ''}</ToneBadge>
            ) : (
              'Henüz açılmadı (ilk SMS’te ya da denetimde açılır)'
            )}
          </InfoRow>
          <InfoRow label="SMS yedeği bayrağı">
            <ToneBadge tone={s.flagEnabled ? 'ok' : 'warn'}>{s.flagEnabled ? 'Açık' : 'Kapalı'}</ToneBadge>
          </InfoRow>
          <InfoRow label="Son 24 saat">
            <span className="flex flex-wrap gap-2">
              <Badge variant="neutral" size="sm">Gönderildi {s.last24h.sent}</Badge>
              <Badge variant="success" size="sm">İletildi {s.last24h.delivered}</Badge>
              <Badge variant="danger" size="sm">Gitmedi {s.last24h.failed}</Badge>
              <Badge variant="warning" size="sm">Belirsiz {s.last24h.unknown}</Badge>
            </span>
          </InfoRow>
        </dl>
        <p className="text-sm text-fg-muted">
          “Gönderildi”: Netgsm kabul etti. “İletildi”: operatör telefona ulaştığını bildirdi{s.codeChannel === 'otp' ? ' (OTP hizmetiyle giden doğrulama kodlarında Netgsm bu bilgiyi vermez)' : ''}. “Belirsiz”: Netgsm yanıt vermedi; mükerrer SMS olmasın diye yeniden gönderilmedi.
        </p>
        {s.errors.length ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-semibold">Son 24 saatin hataları</p>
            <ul className="flex flex-col gap-1 text-fg-muted">
              {s.errors.map((e) => (
                <li key={e.reason}>
                  {e.count} × {e.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function GuideCard() {
  return (
    <StepCard step={1} title="Netgsm’i hazırlayın" description="Bu adımlar Netgsm portalında ve Cloudflare panelinde elle yapılır; bir kez yeterlidir.">
      <ol className="flex list-decimal flex-col gap-3 ps-6 text-sm">
        {PORTAL_STEPS.map((p) => (
          <li key={p.title}>
            <span className="font-semibold text-fg">{p.title}.</span> <span className="text-fg-muted">{p.text}</span>
          </li>
        ))}
      </ol>
    </StepCard>
  );
}

function CheckStep({ s }: { s: AdminSmsSetupStatus }) {
  const a = useAction<AdminSmsCheck>();
  const client = useQueryClient();
  const ready = s.provider === 'netgsm';
  const r = a.data;
  const run = async () => {
    await a.run(() => apiFetch<AdminSmsCheck>('/admin/sms/setup/check', { method: 'POST' }));
    void client.invalidateQueries({ queryKey: STATUS_KEY });
  };
  return (
    <StepCard step={2} title="Hesabı denetleyin" description="Oturumu açar, gönderici başlıklarını ve bakiyeyi okur. SMS göndermez.">
      <div>
        <Button onClick={() => void run()} loading={a.loading} disabled={!ready}>
          <Search aria-hidden />
          Hesabı denetle
        </Button>
      </div>
      {!ready ? <p className="text-sm text-fg-muted">Önce 1. adımı tamamlayın: Netgsm bilgileri sunucuda henüz yok.</p> : null}
      <ActionError error={a.error} />
      {r ? (
        <>
          <Alert variant={r.headerOk ? 'success' : 'danger'} title={r.headerOk ? 'Başlık hazır' : 'Başlık kullanılamıyor'}>
            {r.headerMessage}
          </Alert>
          {r.senders.length ? (
            <ul className="flex flex-col gap-2 text-sm">
              {r.senders.map((h) => (
                <li key={h.name} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{h.name}</span>
                  <ToneBadge tone={h.usable ? 'ok' : 'warn'}>{h.usable ? 'Kullanılabilir' : 'Kullanılamaz'}</ToneBadge>
                  {h.note ? <span className="text-fg-muted">{h.note}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {r.balance.postpaid ? (
            <Alert variant="info" title="Faturalı hesap">
              Kullanım ay sonunda faturalanır; bakiye izlenmez.
            </Alert>
          ) : (
            <Alert variant={r.balance.low ? 'warning' : 'info'} title={r.balance.low ? 'Bakiye azalmış' : 'Bakiye'}>
              {r.balance.smsCount.toLocaleString('tr-TR')} SMS · {r.balance.otpCount === null ? '' : `${r.balance.otpCount.toLocaleString('tr-TR')} OTP SMS · `}{r.balance.creditTl.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} TL kredi
            </Alert>
          )}
        </>
      ) : null}
    </StepCard>
  );
}

function TestOtpStep({ s }: { s: AdminSmsSetupStatus }) {
  const send = useAction<AdminSmsTestOtp>();
  const verify = useAction<AdminSmsTestVerify>();
  const client = useQueryClient();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const sent = send.data;

  const onSend = async (e: FormEvent) => {
    e.preventDefault();
    verify.reset();
    setCode('');
    const r = await send.run(() => apiFetch<AdminSmsTestOtp>('/admin/sms/setup/test-otp', { method: 'POST', body: s.myPhoneMasked ? {} : { phone } }));
    if (r?.confirmed) toast.success('Netgsm kodu kabul etti.');
    void client.invalidateQueries({ queryKey: STATUS_KEY });
  };
  const onVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (!sent) return;
    const r = await verify.run(() => apiFetch<AdminSmsTestVerify>('/admin/sms/setup/test-otp/verify', { method: 'POST', body: { verificationId: sent.verificationId, code } }));
    if (r) {
      toast.success('Doğrulama kodu çalışıyor.');
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    }
  };

  return (
    <StepCard step={3} title="Bana test kodu gönder" description="Müşterinin doğrulama koduyla aynı yoldan yalnız sizin numaranıza 6 haneli kod gider. Günde en çok 5 kod.">
      <form onSubmit={(e) => void onSend(e)} noValidate className="flex flex-col gap-3">
        {s.myPhoneMasked ? (
          <p className="text-sm">
            Profilinizdeki numara: <strong>{s.myPhoneMasked}</strong>
          </p>
        ) : (
          <Field label="Kendi cep numaranız" hint="0 (5xx) xxx xx xx · yalnız Türkiye cep numarası">
            <Input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
        )}
        <div>
          <Button type="submit" loading={send.loading} disabled={!s.delivers || (!s.myPhoneMasked && phone.replace(/\D/g, '').length < 10)}>
            <ShieldCheck aria-hidden />
            Bana test kodu gönder
          </Button>
        </div>
      </form>
      {!s.delivers ? <p className="text-sm text-fg-muted">SMS kapalı: önce 1. adımı tamamlayın.</p> : null}
      <ActionError error={send.error} />
      {sent && !verify.data ? (
        <form onSubmit={(e) => void onVerify(e)} noValidate className="flex flex-col gap-3">
          <Alert variant={sent.confirmed ? 'info' : 'warning'} title={sent.confirmed ? `${sent.phoneMasked} numarasına gönderildi` : 'Netgsm yanıt vermedi'}>
            {sent.confirmed ? 'Gelen 6 haneli kodu yazın.' : 'SMS gitmiş olabilir. Birkaç dakika içinde gelmezse yeniden isteyin.'}
          </Alert>
          <Field label="Gelen kod">
            <Input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </Field>
          <div>
            <Button type="submit" variant="secondary" loading={verify.loading} disabled={code.length !== 6}>
              Kodu doğrula
            </Button>
          </div>
          <ActionError error={verify.error} />
        </form>
      ) : null}
      {verify.data ? (
        <Alert variant="success" title="Doğrulama kodu çalışıyor">
          Kod {verify.data.phoneMasked} numarasına ulaştı ve doğrulandı.
        </Alert>
      ) : null}
    </StepCard>
  );
}

function TestInfoStep({ s }: { s: AdminSmsSetupStatus }) {
  const a = useAction<AdminSmsTestInfo>();
  const client = useQueryClient();
  const target = s.myPhoneMasked ?? s.verifiedPhoneMasked;
  const run = async () => {
    await a.run(() => apiFetch<AdminSmsTestInfo>('/admin/sms/setup/test-info', { method: 'POST' }));
    void client.invalidateQueries({ queryKey: STATUS_KEY });
  };
  return (
    <StepCard step={4} title="Bana test bilgilendirme SMS’i gönder" description="Sipariş durumu ve işletme alarmı SMS’lerinin gittiği yol. Yalnız kendi numaranıza gider.">
      <div>
        <Button className="h-auto max-w-full whitespace-normal text-start" onClick={() => void run()} loading={a.loading} disabled={!s.delivers || !target}>
          <Send aria-hidden />
          Bana test bilgilendirme SMS’i gönder
        </Button>
      </div>
      {s.delivers && !target ? <p className="text-sm text-fg-muted">Önce 3. adımda numaranızı kodla doğrulayın.</p> : null}
      <ActionError error={a.error} />
      {a.data ? (
        <Alert variant={a.data.confirmed ? 'success' : 'warning'} title={a.data.confirmed ? 'Netgsm kabul etti' : 'Netgsm yanıt vermedi'}>
          {a.data.confirmed
            ? `${a.data.phoneMasked} numarasına gidiyor. Telefona ulaştığı bilgisi birkaç dakika içinde yukarıdaki “İletildi” sayacına düşer.`
            : 'SMS gitmiş olabilir; mükerrer olmasın diye yeniden gönderilmedi.'}
        </Alert>
      ) : null}
    </StepCard>
  );
}
