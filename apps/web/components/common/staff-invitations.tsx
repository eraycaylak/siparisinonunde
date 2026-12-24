'use client';

// Başka bir işletmenin personel daveti (00 §4): kişi kabul etmeden o işletme onun bilgilerini göremez, yetki de doğmaz.
// Panelde, kurye ekranında ve bağlı işletmesi olmayan hesapta aynı kutu görünür.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { InvitationDto } from '@siparis/core/contracts/auth';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { apiFetch, errorMessage } from '@/lib/api';
import { ME_QUERY_KEY, type Me } from '@/lib/auth';
import { TENANT_ROLE_LABELS } from '@/lib/labels';

export function StaffInvitations({ me, className }: { me: Pick<Me, 'invitations'>; className?: string }) {
  const qc = useQueryClient();
  const answer = useMutation({
    mutationFn: (v: { invitation: InvitationDto; accept: boolean }) =>
      apiFetch<Me>(`/auth/invitations/${v.invitation.tenantId}/${v.accept ? 'accept' : 'reject'}`, { method: 'POST', body: {} }),
    onSuccess: (_me, v) => {
      toast.success(v.accept ? `${v.invitation.tenantName} hesabınıza eklendi. Hesap menüsünden geçebilirsiniz.` : 'Davet reddedildi.');
    },
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => qc.invalidateQueries({ queryKey: ME_QUERY_KEY }),
  });
  if (!me.invitations?.length) return null;
  const busy = (i: InvitationDto, accept: boolean) =>
    answer.isPending && answer.variables.invitation.tenantId === i.tenantId && answer.variables.accept === accept;
  return (
    <div className={className}>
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
