// Hizmet e-postalarının ORTAK markalı düzeni (14 §12.8; renkler 12 §3.2 ve apps/web/app/globals.css).
//
// Şablon HTML YAZMAZ: içeriği bloklarla (`EmailBlock`) tarif eder, HTML ve düz metin AYNI bloklardan kurulur. Böylece
//   - kullanıcı girdisi tek yerde kaçırılır (`escapeHtml`), şablon yazarı unutamaz,
//   - düz metin hiçbir zaman HTML'den geri kalmaz,
//   - her e-postada tek birincil düğme ve altında açık adresi bulunur.
//
// E-posta istemcisi kısıtları: tablo + satır içi stil (Outlook, Gmail), `<style>` yalnız iyileştirme (mobil, koyu tema;
// desteklemeyen istemci açık temayı görür). İzleme pikseli ve bağlantı izleme YOKTUR. Tek görsel kendi alan adımızdaki
// sabit işarettir (alıcıya özel parametre taşımaz); görsel engelliyse kırmızı kare ve kelime markası kalır.

import type { PlatformIdentity } from './identity';
import { cleanSubject, escapeHtml } from '../text';

export type Inline = string | { b: string } | { a: string; href: string };
export type Rich = Inline | readonly Inline[];

export interface EmailStep {
  title: string;
  body: readonly (Rich | { list: readonly Rich[] })[];
  /** Kopyalanacak hazır metin */
  copy?: string;
}

export type EmailBlock =
  | { kind: 'p'; text: Rich; muted?: boolean }
  | { kind: 'h'; text: string }
  /** `shown`: düğmenin altında açık yazılan adres (varsayılan: bağlantının kendisi) */
  | { kind: 'button'; label: string; href: string; shown?: string }
  | { kind: 'facts'; rows: readonly { label: string; value: Rich }[] }
  | { kind: 'steps'; items: readonly EmailStep[] }
  | { kind: 'list'; items: readonly Rich[] }
  | { kind: 'note'; tone: 'info' | 'warn'; text: Rich };

export interface EmailContent {
  subject: string;
  /** Gelen kutusunda konunun yanında görünen özet */
  preheader: string;
  heading: string;
  blocks: readonly EmailBlock[];
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const BRAND = 'Yemek Gelsin';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "Consolas,Menlo,'Courier New',monospace";
const C = { bg: '#f5f6f8', card: '#ffffff', fg: '#111827', muted: '#4b5563', border: '#d9dde3', red: '#e3101b', wordmark: '#93010d', warnBg: '#fff7ed', warnEdge: '#c2410c' };

const inlines = (r: Rich): readonly Inline[] => (Array.isArray(r) ? (r as readonly Inline[]) : [r as Inline]);

const richText = (r: Rich): string =>
  inlines(r)
    .map((i) => {
      if (typeof i === 'string') return i;
      if ('b' in i) return i.b;
      return i.a === i.href || i.href === `mailto:${i.a}` ? i.a : `${i.a} (${i.href})`;
    })
    .join('');

const richHtml = (r: Rich): string =>
  inlines(r)
    .map((i) => {
      if (typeof i === 'string') return escapeHtml(i);
      if ('b' in i) return `<strong>${escapeHtml(i.b)}</strong>`;
      return `<a href="${escapeHtml(i.href)}" class="link" style="color:${C.red};text-decoration:underline;word-break:break-word;">${escapeHtml(i.a)}</a>`;
    })
    .join('');

// ---------------------------------------------------------------------------
// HTML

const row = (inner: string, padding = '0 32px 16px') => `<tr><td class="px" style="padding:${padding};">${inner}</td></tr>`;
const table = (inner: string, style = '', cls = '') =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${cls ? ` class="${cls}"` : ''} style="border-collapse:separate;${style}">${inner}</table>`;
const para = (html: string, muted = false) =>
  `<p class="${muted ? 'muted' : 'fg'}" style="margin:0;font-family:${FONT};font-size:${muted ? 14 : 16}px;line-height:${muted ? 21 : 25}px;color:${muted ? C.muted : C.fg};">${html}</p>`;
const isList = (r: Rich | { list: readonly Rich[] }): r is { list: readonly Rich[] } => typeof r === 'object' && 'list' in r;
const bullets = (items: readonly Rich[], size: number, cls: string, color: string) =>
  table(
    items
      .map(
        (r) =>
          `<tr><td width="18" valign="top" style="width:18px;padding:0 0 6px;font-family:${FONT};font-size:${size}px;line-height:${size + 8}px;color:${C.red};">&bull;</td><td valign="top" class="${cls}" style="padding:0 0 6px;font-family:${FONT};font-size:${size}px;line-height:${size + 8}px;color:${color};">${richHtml(r)}</td></tr>`,
      )
      .join(''),
    'margin:4px 0 0;',
  );
const copyBox = (text: string) =>
  `<p class="box fg" style="margin:8px 0 0;padding:12px 14px;border-radius:8px;background-color:${C.bg};font-family:${MONO};font-size:14px;line-height:21px;color:${C.fg};word-break:break-word;">${escapeHtml(text)}</p>`;

function blockHtml(b: EmailBlock): string {
  switch (b.kind) {
    case 'p':
      return row(para(richHtml(b.text), b.muted));
    case 'h':
      return row(`<h2 class="fg" style="margin:0;font-family:${FONT};font-size:19px;line-height:26px;font-weight:700;color:${C.fg};">${escapeHtml(b.text)}</h2>`, '16px 32px 12px');
    case 'button': {
      const href = escapeHtml(b.href);
      return (
        row(
          `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn"><tr><td align="center" bgcolor="${C.red}" style="border-radius:8px;background-color:${C.red};mso-padding-alt:15px 28px;"><a href="${href}" style="display:inline-block;padding:15px 28px;font-family:${FONT};font-size:17px;line-height:22px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(b.label)}</a></td></tr></table>`,
          '8px 32px 12px',
        ) +
        row(
          `<p class="muted" style="margin:0;font-family:${FONT};font-size:13px;line-height:19px;color:${C.muted};">Düğme açılmazsa şu adresi kullanın:<br><a href="${href}" class="link" style="color:${C.red};text-decoration:underline;word-break:break-all;">${escapeHtml(b.shown ?? b.href)}</a></p>`,
        )
      );
    }
    case 'facts':
      return row(
        table(
          b.rows
            .map(
              (f, i) =>
                `<tr><td class="edge" style="padding:12px 16px;${i ? `border-top:1px solid ${C.border};` : ''}"><p class="muted" style="margin:0 0 2px;font-family:${FONT};font-size:13px;line-height:18px;color:${C.muted};">${escapeHtml(f.label)}</p>${para(richHtml(f.value))}</td></tr>`,
            )
            .join(''),
          `border:1px solid ${C.border};border-radius:10px;`,
          'edge',
        ),
        '4px 32px 20px',
      );
    case 'steps':
      return row(
        table(
          b.items
            .map((s, i) => {
              const body = s.body.map((r) => isList(r) ? bullets(r.list, 15, 'muted', C.muted) : `<p class="muted" style="margin:4px 0 0;font-family:${FONT};font-size:15px;line-height:23px;color:${C.muted};">${richHtml(r)}</p>`).join('');
              return `<tr><td width="44" valign="top" style="width:44px;padding:0 0 20px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="30" height="30" align="center" valign="middle" bgcolor="${C.red}" style="width:30px;height:30px;border-radius:15px;background-color:${C.red};font-family:${FONT};font-size:15px;line-height:30px;font-weight:700;color:#ffffff;">${i + 1}</td></tr></table></td><td valign="top" style="padding:0 0 20px;"><p class="fg" style="margin:0;padding-top:3px;font-family:${FONT};font-size:16px;line-height:24px;font-weight:700;color:${C.fg};">${escapeHtml(s.title)}</p>${body}${s.copy ? copyBox(s.copy) : ''}</td></tr>`;
            })
            .join(''),
        ),
        '4px 32px 0',
      );
    case 'list':
      return row(bullets(b.items, 16, 'fg', C.fg), '0 32px 10px');
    case 'note': {
      const warn = b.tone === 'warn';
      return row(
        table(
          `<tr><td class="${warn ? 'warn' : 'box'}" style="padding:14px 16px;border-left:4px solid ${warn ? C.warnEdge : C.border};border-radius:6px;background-color:${warn ? C.warnBg : C.bg};"><p class="fg" style="margin:0;font-family:${FONT};font-size:14px;line-height:21px;color:${C.fg};">${richHtml(b.text)}</p></td></tr>`,
        ),
        '4px 32px 20px',
      );
    }
  }
}

// Gmail tek bir hatalı kuralda bütün <style>'ı atar: yalnız düz seçiciler ve yaygın özellikler
const STYLE = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0}
@media (max-width:620px){.outer{padding:0!important}.card{border-radius:0!important;border-left:0!important;border-right:0!important}.px{padding-left:20px!important;padding-right:20px!important}.btn{width:100%!important}.btn a{display:block!important}}
@media (prefers-color-scheme:dark){.bg{background-color:#0f1419!important}.card{background-color:#18202a!important;border-color:#e3101b #2c3640 #2c3640!important}.fg,.wordmark{color:#f3f4f6!important}.muted{color:#a7b0ba!important}.edge{border-color:#2c3640!important}.box{background-color:#232b35!important;border-color:#6b7785!important}.warn{background-color:#3a2412!important;border-color:#fdba74!important}.link{color:#ff8a8e!important}}
`;

function toHtml(c: EmailContent, subject: string, identity: PlatformIdentity, baseUrl: string): string {
  const support = escapeHtml(identity.supportEmail);
  const small = (html: string, margin: string) =>
    `<p class="muted" style="margin:${margin};font-family:${FONT};font-size:13px;line-height:19px;color:${C.muted};">${html}</p>`;
  const footer =
    small(`Sorunuz olursa bu e-postayı yanıtlayın ya da <a href="mailto:${support}" class="link" style="color:${C.red};text-decoration:underline;">${support}</a> adresine yazın.`, '0 0 10px') +
    small(`Bu e-postayı ${BRAND} hesabınız olduğu için aldınız.`, '0 0 10px') +
    small(identity.lines.map(escapeHtml).join('<br>'), '0');
  return `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${escapeHtml(subject)}</title>
<style>${STYLE}</style>
</head>
<body class="bg" style="margin:0;padding:0;background-color:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.bg};">${escapeHtml(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" bgcolor="${C.bg}" style="background-color:${C.bg};"><tr><td align="center" class="outer" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="card" bgcolor="${C.card}" style="width:100%;max-width:600px;background-color:${C.card};border:1px solid ${C.border};border-top:4px solid ${C.red};border-radius:12px;border-collapse:separate;">
${row(
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="36" height="36" valign="middle" bgcolor="${C.red}" style="width:36px;height:36px;border-radius:8px;background-color:${C.red};"><img src="${escapeHtml(baseUrl)}/brand/icon-192.png" width="36" height="36" alt="" style="display:block;width:36px;height:36px;border:0;border-radius:8px;"></td><td valign="middle" class="wordmark" style="padding-left:10px;font-family:${FONT};font-size:22px;line-height:28px;font-weight:800;letter-spacing:-0.3px;color:${C.wordmark};">${BRAND}</td></tr></table>`,
  '24px 32px 20px',
)}
${row(`<h1 class="fg" style="margin:0;font-family:${FONT};font-size:25px;line-height:32px;font-weight:800;color:${C.fg};">${escapeHtml(c.heading)}</h1>`, '0 32px 14px')}
${c.blocks.map(blockHtml).join('\n')}
${row(footer, '22px 32px 28px').replace('<td class="px" style="', `<td class="px edge" style="border-top:1px solid ${C.border};`)}
</table>
</td></tr></table>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Düz metin

function blockText(b: EmailBlock): string {
  switch (b.kind) {
    case 'p':
      return richText(b.text);
    case 'h':
      return `${b.text}\n${'-'.repeat(Math.min(b.text.length, 60))}`;
    case 'button':
      return `${b.label}:\n${b.shown ?? b.href}`;
    case 'facts':
      return b.rows.map((f) => `${f.label}: ${richText(f.value)}`).join('\n');
    case 'steps':
      return b.items
        .map((s, i) => [`${i + 1}. ${s.title}`, ...s.body.flatMap((r) => (isList(r) ? r.list.map((i) => `   - ${richText(i)}`) : [`   ${richText(r)}`])), ...(s.copy ? [`   “${s.copy}”`] : [])].join('\n'))
        .join('\n\n');
    case 'list':
      return b.items.map((r) => `- ${richText(r)}`).join('\n');
    case 'note':
      return `${b.tone === 'warn' ? 'Dikkat: ' : ''}${richText(b.text)}`;
  }
}

function toText(c: EmailContent, identity: PlatformIdentity): string {
  return [
    BRAND,
    c.heading,
    ...c.blocks.map(blockText),
    '--',
    `Sorunuz olursa bu e-postayı yanıtlayın ya da ${identity.supportEmail} adresine yazın.`,
    `Bu e-postayı ${BRAND} hesabınız olduğu için aldınız.`,
    identity.lines.join('\n'),
  ].join('\n\n');
}

export interface LayoutContext {
  /** APP_BASE_URL */
  baseUrl: string;
  identity: PlatformIdentity;
}

/** İçeriği e-postaya çevirir. Tam bir birincil düğme şarttır (birden çoğu okuyanı şaşırtır). */
export function renderEmail(content: EmailContent, ctx: LayoutContext): RenderedEmail {
  if (content.blocks.filter((b) => b.kind === 'button').length !== 1) throw new Error('E-postada tam bir düğme olmalı');
  const subject = cleanSubject(content.subject);
  return { subject, text: toText(content, ctx.identity), html: toHtml(content, subject, ctx.identity, ctx.baseUrl.replace(/\/+$/, '')) };
}
