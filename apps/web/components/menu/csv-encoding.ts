// CSV dosyasının kodlaması (04 §6.6). Türkçe Windows'ta Excel "CSV (noktalı virgülle ayrılmış)" dosyasını Windows-1254 ile,
// "CSV UTF-8" dosyasını BOM'lu UTF-8 ile yazar; Google E-Tablolar BOM'suz UTF-8 verir.

/** `doubtful`: önizleme uyarıyla açılır. `broken`: harfler kesin bozuk, önizlemeye geçilmez. */
export type CsvTextQuality = 'ok' | 'doubtful' | 'broken';

export const CSV_ENCODING_ERROR = 'Dosyadaki Türkçe harfler okunamadı. Dosyayı Excel\'de "CSV UTF-8" olarak kaydedip yeniden yükleyin.';
export const CSV_ENCODING_WARNING = 'Aşağıdaki adlara bakın. Bozuk harf varsa yayınlamayın; dosyayı Excel\'de "CSV UTF-8" olarak kaydedip yeniden yükleyin.';

/** Çözülemeyen harf (U+FFFD) ya da metinde yeri olmayan denetim karakteri: başka bir kodlama yanlış okunmuş. */
// eslint-disable-next-line no-control-regex
const BROKEN = /[\uFFFD\u0000-\u0008\u000E-\u001F\u007F-\u009F]/;
/** UTF-8 baytları tek baytlık kodlama sanılmış: "ç" yerine "Ã§", "ı" yerine "Ä±". */
// eslint-disable-next-line no-control-regex
const DOUBLE_ENCODED = /[ÃÄÅ][^\u0000-\u007FÀ-ÿ]/;
/** Türkçe bir menüde beklenen harf ve işaretler; Windows-1254 metninde bunların dışı kuşkuludur. */
const EXPECTED_1254 = /^[\t\r\n\u0020-\u007E\u00A0çğıöşüÇĞİÖŞÜâîûêôÂÎÛÊÔéèàáóíúñäÉÈÀÑ‘’“”–—…•·°½¼¾²³×±«»´®©™€£%‰]*$/;
/** MS-DOS Türkçe dosyasında ö → ”, Ö → ™, Ç → €: işaret harfe bitişik durur. */
const SYMBOL_IN_WORD = /[”€™]\p{L}/u;

export function decodeCsv(buffer: ArrayBuffer): { text: string; quality: CsvTextQuality } {
  const bytes = new Uint8Array(buffer);
  // Excel "Unicode metin": UTF-16 (BOM zorunlu)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return graded(new TextDecoder('utf-16le').decode(bytes), false);
  try {
    return graded(new TextDecoder('utf-8', { fatal: true }).decode(bytes), false);
  } catch {
    return graded(new TextDecoder('windows-1254').decode(bytes), true);
  }
}

function graded(text: string, guessed: boolean): { text: string; quality: CsvTextQuality } {
  if (BROKEN.test(text)) return { text, quality: 'broken' };
  const doubtful = DOUBLE_ENCODED.test(text) || (guessed && (!EXPECTED_1254.test(text) || SYMBOL_IN_WORD.test(text)));
  return { text, quality: doubtful ? 'doubtful' : 'ok' };
}
