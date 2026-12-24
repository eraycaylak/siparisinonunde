// Kimliksiz tek büyük istek API'yi (ve container'ı) düşürmesin: gövde sınırı + hata listesinin kesilmesi.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

const quote = (items: unknown[]) => ctx.request({ method: 'POST', url: '/api/v1/store/yok-boyle/quote', body: { items } });

describe('gövde sınırı', () => {
  it('1 MB sepet → 413', async () => {
    const res = await quote(Array.from({ length: 500_000 }, () => 1));
    expect(res.statusCode).toBe(413);
  });

  it('sınırın altındaki en çok öğeli hatalı sepet → 400, en çok 20 alan hatası, küçük yanıt', async () => {
    const res = await quote(Array.from({ length: 120_000 }, () => 1));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues.length).toBeLessThanOrEqual(20);
    expect(res.body.length).toBeLessThan(20_000);
  });
});
