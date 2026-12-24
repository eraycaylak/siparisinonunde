'use client';

// Başka bir işletmenin personel daveti (00 §4): kişi kabul etmeden o işletme onun bilgilerini göremez, yetki de doğmaz.
// Panelde, kurye ekranında ve bağlı işletmesi olmayan hesapta aynı kutu görünür.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { InvitationDto } from '@siparis/core/contracts/auth';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useForgotPassword } from '@/lib/account';
import { apiFetch, errorMessage, isApiError } from '@/lib/api';
import { ME_QUERY_KEY, type Me } from '@/lib/auth';
import { TENANT_ROLE_LABELS } from '@/lib/labels';
import { SUPPORT_EMAIL } from '@/lib/site';

const emailNotProven = (err: unknown) => isApiError(err) && err.code === 'own_email_required';
const contactNotVerified = (err: unknown) => isApiError(err) && err.code === 'contact_not_verified';
const needsOwnPassword = (err: unknown) => isApiError(err) && err.code === 'own_password_required';

export function StaffInvitations({ me, className }: { me: Pick<Me, 'invitations'> & { user?: Pick<Me['user'], 'email'> }; className?: string }) {
  const qc = useQueryClient();
  const link = useForgotPassword();
  const answer = useMutation({
    mutationFn: (v: { invitation: InvitationDto; accept: boolean }) =>
      apiFetch<Me>(`/auth/invitations/${v.invitation.tenantId}/${v.accept ? 'accept' : 'reject'}`, { method: 'POST', body: {} }),
    onSuccess: (_me, v) => {
      toast.success(v.accept ? `${v.invitation.tenantName} hesabınıza eklendi. Hesap menüsünden geçebilirsiniz.` : 'Davet reddedildi.');
    },
    onError: (err) => (needsOwnPassword(err) || emailNotProven(err) || contactNotVerified(err) ? undefined : toast.error(errorMessage(err))),
    onSettled: () => qc.invalidateQueries({ queryKey: ME_QUERY_KEY }),
  });
  if (!me.invitations?.length) return null;
  const email = me.user?.email ?? null;
  const busy = (i: InvitationDto, accept: boolean) =>
    answer.isPending && answer.variables.invitation.tenantId === i.tenantId && answer.variables.accept === accept;
  return (
    <div className={className}>
      {needsOwnPassword(answer.error) ? (
        <Alert
          variant="warning"
          title="Önce kendi parolanızı belirleyin"
          action={
            email && !link.isSuccess ? (
              <Button loading={link.isPending} onClick={() => link.mutate({ email }, { onError: (err) => toast.error(errorMessage(err)) })}>
                Bana parola bağlantısı gönder
              </Button>
            ) : undefined
          }
        >
          {!email ? (
            <>
              Parolanızı çalıştığınız işletme ya da destek ekibimiz belirledi ve hesabınızda e-posta yok. {SUPPORT_EMAIL} adresine yazın; e-postanızı ekleyip
              size bağlantı gönderelim.
            </>
          ) : link.data?.emailChannel === 'not_ready' ? (
            <>Şu an e-posta gönderemiyoruz. Biraz sonra yeniden deneyin ya da {SUPPORT_EMAIL} adresine yazın.</>
          ) : link.isSuccess ? (
            <>
              Bağlantı birkaç dakika içinde <strong className="break-all">{email}</strong> adresine gelir. Parolanızı belirleyip yeniden giriş yapın, sonra
              daveti kabul edin.
            </>
          ) : (
            <>Parolanızı çalıştığınız işletme ya da destek ekibimiz belirledi. Başkası sizin adınıza daveti kabul edemesin diye bunu istiyoruz.</>
          )}
        </Alert>
      ) : null}
      {emailNotProven(answer.error) ? (
        <Alert variant="warning" title="E-postanızın size ait olduğunu doğrulayamadık">
          Hesabınızdaki <strong className="break-all">{email ?? 'e-posta'}</strong> adresini başka bir işletme yazmış. Adres sizinse{' '}
          {answer.variables?.invitation.tenantName ?? 'davet eden'} işletmesinden sizi bu e-postayla yeniden davet etmesini isteyin. Sizin değilse {SUPPORT_EMAIL} adresine
          yazın.
        </Alert>
      ) : null}
      {contactNotVerified(answer.error) ? (
        <Alert
          variant="warning"
          title="Davetin size geldiğini doğrulayamadık"
          action={
            email && !link.isSuccess ? (
              <Button loading={link.isPending} onClick={() => link.mutate({ email }, { onError: (err) => toast.error(errorMessage(err)) })}>
                E-postama bağlantı gönder
              </Button>
            ) : undefined
          }
        >
          {!email ? (
            <>Hesabınızda e-posta yok. {SUPPORT_EMAIL} adresine yazın; kimliğinizi doğrulayıp e-postanızı ekleyelim.</>
          ) : link.data?.emailChannel === 'not_ready' ? (
            <>Şu an e-posta gönderemiyoruz. Biraz sonra yeniden deneyin ya da {SUPPORT_EMAIL} adresine yazın.</>
          ) : link.isSuccess ? (
            <>
              Bağlantı birkaç dakika içinde <strong className="break-all">{email}</strong> adresine gelir. Parolanızı belirleyip yeniden giriş yapın, sonra
              daveti kabul edin.
            </>
          ) : (
            <>
              Önce <strong className="break-all">{email}</strong> adresinin size ait olduğunu bağlantıyla doğrulayın. Doğruladıysanız{' '}
              {answer.variables?.invitation.tenantName ?? 'davet eden'} işletmesinden sizi telefonla değil bu e-postayla davet etmesini isteyin. Olmazsa {SUPPORT_EMAIL} adresine
              yazın.
            </>
          )}
        </Alert>
      ) : null}
      {me.invitations.map((i) => (
        <Alert
          key={i.tenantId}
          variant="info"
          title={`${i.tenantName} sizi personel olarak eklemek istiyor`}
          action={
            <>
              <Button loading={busy(i, true)} disabled={answer.isPending} onClick={() => answer.mutate({ invitation: i, accept: true })}>
                Kabul et
              </Button>
              <Button variant="secondary" loading={busy(i, false)} disabled={answer.isPending} onClick={() => answer.mutate({ invitation: i, accept: false })}>
                Reddet
              </Button>
            </>
          }
        >
          Göreviniz: {TENANT_ROLE_LABELS[i.role]}. Kabul ederseniz bu işletme adınızı, telefonunuzu ve e-postanızı görür. Bu işletmeyi
          tanımıyorsanız reddedin.
        </Alert>
      ))}
    </div>
  );
}
