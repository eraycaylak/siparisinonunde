// Test saplaması: `cloudflare:workers` modülü Node'da yoktur. @cloudflare/containers yalnız bu iki sınıfı içe aktarır
// (scripts/kutuphane-davranisi.test.mjs gerçek container.js'i bununla yükler).
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
export class WorkerEntrypoint {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
