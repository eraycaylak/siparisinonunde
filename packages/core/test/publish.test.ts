import { describe, expect, it } from 'vitest';
import { LIFECYCLE_STAGES } from '../src/enums';
import { EMAIL_VERIFICATION_GRACE_MS, PUBLISH_MISSING_LABELS, emailVerificationRequired, publishReadiness, type PublishInput } from '../src/onboarding/publish';

const now = new Date('2026-12-24T10:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const base: PublishInput = { missingForWeb: [], approvedAt: ago(1000), emailVerifiedAt: null, firstLinkSentAt: null, lifecycleStage: 'trial', now };

describe('e-posta ölçütü', () => {
  it('hiç gönderilememişse aranmaz (kanal kapalıyken kimse kilitlenmez)', () => {
    expect(emailVerificationRequired({ emailVerifiedAt: null, firstLinkSentAt: null, now })).toBe(false);
  });
  it('gönderildiyse 48 saat boyunca aranır, tam 48. saatte düşer; doğrulanınca hiç aranmaz', () => {
    const q = (sentMsAgo: number, verified = false) =>
      emailVerificationRequired({ emailVerifiedAt: verified ? now : null, firstLinkSentAt: ago(sentMsAgo), now });
    expect(q(0)).toBe(true);
    expect(q(EMAIL_VERIFICATION_GRACE_MS - 1)).toBe(true);
    expect(q(EMAIL_VERIFICATION_GRACE_MS)).toBe(false);
    expect(q(0, true)).toBe(false);
  });
});

describe('yayın ölçütleri', () => {
  it('ölçütler tam ve onay varsa hazır', () => {
    expect(publishReadiness(base)).toEqual({ ready: true, missing: [], verificationRequired: false });
  });
  it('onay olmadan ölçütler tam olsa da hazır değil', () => {
    expect(publishReadiness({ ...base, approvedAt: null })).toMatchObject({ ready: false, missing: [PUBLISH_MISSING_LABELS.approval] });
  });
  it('Kapı 1 eksiği, bekleyen doğrulama ve engelli aşama ayrı ayrı bekletir', () => {
    expect(publishReadiness({ ...base, missingForWeb: ['Menü: En az 1 aktif ürün'] })).toMatchObject({ ready: false, missing: ['Menü: En az 1 aktif ürün'] });
    expect(publishReadiness({ ...base, firstLinkSentAt: ago(1000) })).toEqual({
      ready: false,
      missing: [PUBLISH_MISSING_LABELS.email],
      verificationRequired: true,
    });
    const blocked = LIFECYCLE_STAGES.filter((s) => !publishReadiness({ ...base, lifecycleStage: s }).ready);
    expect([...blocked].sort()).toEqual(['churned', 'read_only', 'suspended']);
  });
});
