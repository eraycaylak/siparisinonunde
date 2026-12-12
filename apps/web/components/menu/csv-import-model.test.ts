import type { MenuImportResponse } from '@siparis/core/menu/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { DRAFT_APPROVAL_LABEL, canPublishDraft, publishFailureKind, publishableCount } from './csv-import-model';

function draft(create: number, update: number): MenuImportResponse {
  return {
    preview: true,
    draftDigest: 'a'.repeat(64),
    rows: [],
    summary: { create, update, unchanged: 0, error: 0, newCategories: [] },
  };
}

describe('CSV içe aktarım taslağı (00 §9 "Kırmızı çizgi korumaları" madde 1)', () => {
  it('yayın yalnız taslak + yayınlanacak satır + açık onayla mümkün', () => {
    expect(canPublishDraft(null, true)).toBe(false);
    expect(canPublishDraft(draft(2, 1), false)).toBe(false);
    expect(canPublishDraft(draft(0, 0), true)).toBe(false);
    expect(canPublishDraft(draft(2, 1), true)).toBe(true);
    expect(publishableCount(draft(2, 1))).toBe(3);
    expect(publishableCount(null)).toBe(0);
  });

  it('yayın hatası türleri: eskiyen taslak yeniden istenir, destek görünümü yayınlayamaz', () => {
    expect(publishFailureKind(new ApiError(409, 'import_draft_changed', 'x'))).toBe('draft_changed');
    expect(publishFailureKind(new ApiError(400, 'import_approval_required', 'x'))).toBe('approval_required');
    expect(publishFailureKind(new ApiError(403, 'impersonation_not_allowed', 'x'))).toBe('not_allowed');
    expect(publishFailureKind(new ApiError(403, 'read_only_session', 'x'))).toBe('not_allowed');
    expect(publishFailureKind(new Error('ağ'))).toBe('other');
  });

  it('onay metni yayını ve fiyat kontrolünü açıkça söyler', () => {
    expect(DRAFT_APPROVAL_LABEL).toMatch(/fiyat/);
    expect(DRAFT_APPROVAL_LABEL).toMatch(/onaylıyorum/);
  });
});
