// Giriş kaba kuvvet sınırı: IPv6'da /64 başına, ayrıca hesap başına (yalnız yanlış parola). Kaynak denetimi: hiçbir oran
// sınırı tam IP adresiyle (clientIp) sayılmaz.

import { auditLog, users } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/lib/password';
import { createTestContext, expectError, type TestContext } from './helpers';

let ctx: TestContext;
const PASSWORD = 'dogru-parola-1';
let seq = 0;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

async function account() {
  const email = `esnaf${++seq}@example.com`;
  const [u] = await ctx.db.insert(users).values({ email, name: 'Esnaf', passwordHash: await hashPassword(PASSWORD) }).returning();
  return { id: u!.id, email };
}
const login = (login: string, password: string, ip: string) =>
  ctx.request({ method: 'POST', url: '/api/v1/auth/login', body: { login, password }, headers: { 'x-forwarded-for': ip } });

describe('POST /auth/login sınırları', () => {
  it('aynı /64 bloğundan adres değiştirmek dakikada 10 sınırını aşmaz', async () => {
    const codes: number[] = [];
    for (let i = 1; i <= 12; i++) codes.push((await login(`yok${i}@example.com`, 'yanlis-parola', `2001:db8:77:1::${i.toString(16)}`)).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it('hesap + IP: 15 dk içinde 10 yanlış parola; doğru parola da beklemeden kabul edilmez, tek denetim kaydı yazılır', async () => {
    const a = await account();
    const ip = '198.51.100.10';
    // Doğru parola yanlış sayacını sıfırlar (dakikalık genel sınıra girmesin diye az deneme)
    for (let i = 0; i < 4; i++) expect((await login(a.email, 'yanlis-parola', ip)).statusCode).toBe(401);
    expect((await login(a.email, PASSWORD, ip)).statusCode).toBe(200);
    // Aynı kaynaktan 10 yanlış, 7 sn arayla: IP'nin dakikalık genel sınırına değil hesap + IP kovasına takılsın
    const b = await account();
    const now = Date.now;
    let shift = 0;
    Date.now = () => now() + shift;
    try {
      for (let i = 0; i < 10; i++) {
        expect((await login(b.email, 'yanlis-parola', ip)).statusCode, String(i)).toBe(401);
        shift += 7_000;
      }
      // 70 sn'de dakikalık sınır yenilendi, 15 dk'lık hesap kovası neredeyse boş
      const res = await login(b.email, PASSWORD, ip);
      expectError(res, 429, 'rate_limited');
      expectError(await login(b.email, PASSWORD, ip), 429, 'rate_limited');
      // Başka yerden (başka IP) sahibi girebilir: e-postayı bilen biri işletmeyi kilitleyemez
      expect((await login(b.email, PASSWORD, '198.51.100.77')).statusCode).toBe(200);
    } finally {
      Date.now = now;
    }
    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'auth.login_throttled'), eq(auditLog.entityId, b.id)));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ data: { scope: 'account_ip' }, ip });
    expect(JSON.stringify(logs[0]!.data)).not.toContain('@');
  });

  it('dağıtık deneme: hesap başına saatte 100 yanlış paroladan sonra 429; olmayan hesapta da aynı', async () => {
    const run = async (target: string) => {
      let last = 0;
      for (let i = 0; i < 101; i++) last = (await login(target, 'yanlis', `203.0.${Math.floor(i / 200) + 1}.${(i % 200) + 1}`)).statusCode;
      return last;
    };
    const ghost = 'olmayan-hesap@example.com';
    expect(await run(ghost)).toBe(429);
    expect((await login((await account()).email, PASSWORD, '203.0.9.9')).statusCode).toBe(200);
  }, 60_000);
});

describe('kaynak denetimi', () => {
  it('enforceRateLimit çağrıları tam IP (clientIp) kullanmaz', () => {
    const root = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(50);
    const bad = files.filter((f) => /enforceRateLimit\([^;]*clientIp|rejectSharedToken\(clientIp/.test(readFileSync(join(root, f), 'utf8').split('\n').filter((l) => /RateLimit\(|rejectSharedToken\(/.test(l)).join('\n')));
    expect(bad).toEqual([]);
  });
});
