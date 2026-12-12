// CSV içe aktarım taslağının karar mantığı (00 §9 "Kırmızı çizgi korumaları" madde 1). Ekran csv-import-dialog.tsx.
//
// İçe aktarım menüye doğrudan yazmaz: önce TASLAK gösterilir, işletme yetkilisi satırları kontrol edip açıkça
// onaylar (onay kutusu + "Onayla ve yayınla"). Sunucu onayı taslağın özetine (`draftDigest`) bağlar.

import type { MenuImportResponse } from '@siparis/core/menu/contracts';
import { isApiError } from '@/lib/api';

/** Taslakta yayınlanacak (yeni + güncellenecek) satır sayısı. */
export function publishableCount(draft: MenuImportResponse | null): number {
  return draft ? draft.summary.create + draft.summary.update : 0;
}

/** Yayın düğmesi açık mı: taslak var, yayınlanacak satır var ve onay kutusu işaretli. */
export function canPublishDraft(draft: MenuImportResponse | null, approved: boolean): boolean {
  return approved && publishableCount(draft) > 0;
}

export type PublishFailure = 'draft_changed' | 'approval_required' | 'not_allowed' | 'other';

/** Yayın hatasının türü: taslak eskidiyse ekran taslağı yeniden ister. */
export function publishFailureKind(error: unknown): PublishFailure {
  if (!isApiError(error)) return 'other';
  if (error.code === 'import_draft_changed') return 'draft_changed';
  if (error.code === 'import_approval_required') return 'approval_required';
  if (error.code === 'impersonation_not_allowed' || error.code === 'read_only_session') return 'not_allowed';
  return 'other';
}

/** Onay kutusunun metni (onay denetim kaydına yazılır). */
export const DRAFT_APPROVAL_LABEL = 'Ürünleri ve fiyatları kontrol ettim; menümde yayınlanmasını onaylıyorum.';
