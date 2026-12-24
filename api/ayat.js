// api/ayat.js (Vercel Serverless Function - Free Use Bible API)
const BOOK_MAP = {
  kejadian: 'GEN', kej: 'GEN',
  keluaran: 'EXO', kel: 'EXO',
  imamat: 'LEV', ima: 'LEV',
  bilangan: 'NUM', bil: 'NUM',
  ulangan: 'DEU', ula: 'DEU',
  yosua: 'JOS', yos: 'JOS',
  'hakim-hakim': 'JDG', hakim: 'JDG', hak: 'JDG',
  rut: 'RUT',
  '1 samuel': '1SA', '2 samuel': '2SA',
  '1 raja-raja': '1KI', '2 raja-raja': '2KI',
  '1 tawarikh': '1CH', '2 tawarikh': '2CH',
  ezra: 'EZR', nehemia: 'NEH', ester: 'EST', ayub: 'JOB',
  mazmur: 'PSA', mzm: 'PSA', amsal: 'PRO', pengkhotbah: 'ECC',
  'kidung agung': 'SNG', yesaya: 'ISA', yeremia: 'JER', ratapan: 'LAM',
  yehezkiel: 'EZK', daniel: 'DAN', hosea: 'HOS', yoel: 'JOL',
  amos: 'AMO', obaja: 'OBA', yunus: 'JON', mikha: 'MIC',
  nahum: 'NAM', habakuk: 'HAB', zefanya: 'ZEP', hagai: 'HAG',
  zakharia: 'ZEC', maleakhi: 'MAL',
  matius: 'MAT', mat: 'MAT', markus: 'MRK', mrk: 'MRK',
  lukas: 'LUK', luk: 'LUK', yohanes: 'JHN', yoh: 'JHN',
  'kisah para rasul': 'ACT', kisah: 'ACT', kis: 'ACT',
  roma: 'ROM', rom: 'ROM',
  '1 korintus': '1CO', '2 korintus': '2CO',
  galatia: 'GAL', efesus: 'EPH', filipi: 'PHP', fli: 'PHP',
  kolose: 'COL', '1 tesalonika': '1TH', '2 tesalonika': '2TH',
  '1 timotius': '1TI', '2 timotius': '2TI', titus: 'TIT', filemon: 'PHM',
  ibrani: 'HEB', yakobus: 'JAS',
  '1 petrus': '1PE', '2 petrus': '2PE',
  '1 yohanes': '1JN', '2 yohanes': '2JN', '3 yohanes': '3JN',
  yudas: 'JUD', wahyu: 'REV'
};

const CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let catalogCache = {
  expiresAt: 0,
  indoId: null,
  fallbackId: null
};

function parseRef(raw) {
  const clean = raw.trim().replace(/\s+/g, ' ');
  const m = clean.match(/^(.+?)\s+(\d+)(?:\s*:\s*(\d+)(?:\s*-\s*(\d+))?)?$/i);
  if (!m) return null;

  const bookRaw = m[1].trim();
  const bookKey = bookRaw.toLowerCase().replace(/\./g, '');
  const code = BOOK_MAP[bookKey] || bookRaw.toUpperCase();

  const chapter = Number(m[2]);
  const startVerse = m[3] ? Number(m[3]) : null;
  const endVerse = m[4] ? Number(m[4]) : startVerse;

  return {
    bookRaw,
    code,
    chapter,
    startVerse,
    endVerse
  };
}

function extractPieces(items) {
  if (!Array.isArray(items)) return '';
  return items
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item.text === 'string') return item.text;
      if (Array.isArray(item?.content)) return extractPieces(item.content);
      return '';
    })
    .join('');
}

function extractVerses(json, parsed) {
  const content = json?.chapter?.content;
  if (!Array.isArray(content)) return [];

  const results = [];
  for (const item of content) {
    if (item?.type !== 'verse') continue;
    const num = Number(item.number ?? item.verse);
    if (!Number.isFinite(num)) continue;

    if (parsed.startVerse !== null) {
      const min = Math.min(parsed.startVerse, parsed.endVerse);
      const max = Math.max(parsed.startVerse, parsed.endVerse);
      if (num < min || num > max) continue;
    }

    const rawText = typeof item.text === 'string' ? item.text : extractPieces(item.content);
    const text = rawText.replace(/\s+/g, ' ').trim();
    if (text) {
      results.push({
        verse: num,
        ref: `${parsed.bookRaw} ${parsed.chapter}:${num}`,
        text
      });
    }
  }
  return results;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isIndonesianTranslation(t) {
  const fields = [
    t?.language,
    t?.languageName,
    t?.name,
    t?.englishName,
    t?.shortName,
    t?.id
  ]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase());

  const joined = fields.join(' ');
  return (
    fields.some((f) => f === 'ind' || f === 'id' || f.startsWith('ind-') || f.startsWith('id-')) ||
    joined.includes('indonesian') ||
    joined.includes('indonesia') ||
    joined.includes('bahasa indonesia')
  );
}

async function resolveTranslation(baseUrl, preferred, requireIndo = false) {
  if (preferred) {
    return {
      id: preferred,
      isIndo: isIndonesianTranslation({ id: preferred }),
      source: 'preferred'
    };
  }

  const now = Date.now();
  if (catalogCache.expiresAt > now) {
    if (catalogCache.indoId) {
      return { id: catalogCache.indoId, isIndo: true, source: 'catalog-cache' };
    }
    if (!requireIndo && catalogCache.fallbackId) {
      return { id: catalogCache.fallbackId, isIndo: false, source: 'catalog-fallback-cache' };
    }
  }

  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/available_translations.json`,
      { headers: { Accept: 'application/json' } },
      6000
    );

    if (!res.ok) {
      return requireIndo
        ? { id: null, isIndo: false, source: 'catalog-error' }
        : { id: 'IND', isIndo: false, source: 'default-fallback' };
    }

    const data = await res.json().catch(() => ({}));
    const list = Array.isArray(data?.translations) ? data.translations : [];

    const indo = list.find(isIndonesianTranslation);
    const fallback = list[0]?.id || null;

    catalogCache = {
      expiresAt: now + CATALOG_CACHE_TTL_MS,
      indoId: indo?.id || null,
      fallbackId: fallback
    };

    if (indo?.id) {
      return { id: indo.id, isIndo: true, source: 'catalog' };
    }

    if (requireIndo) {
      return { id: null, isIndo: false, source: 'no-indo-in-catalog' };
    }

    return { id: fallback || 'IND', isIndo: false, source: 'catalog-fallback' };
  } catch {
    return requireIndo
      ? { id: null, isIndo: false, source: 'catalog-timeout' }
      : { id: 'IND', isIndo: false, source: 'catch-fallback' };
  }
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');

  const ref = String(req.query.ref || '').trim();
  if (!ref) {
    return res.status(400).json({ error: 'Parameter ref wajib diisi. Contoh: Mazmur 10:5-10' });
  }

  const parsed = parseRef(ref);
  if (!parsed) {
    return res.status(400).json({
      error: 'Format tidak dikenali. Gunakan format seperti: Yohanes 3:16 atau Mazmur 10 : 5 - 10'
    });
  }

  const baseUrl = (process.env.BIBLE_API_URL || 'https://bible.helloao.org/api').replace(/\/+$/, '');
  const envTranslation = String(process.env.BIBLE_TRANSLATION || req.query.translation || '').trim();
  const requireIndo = String(process.env.BIBLE_REQUIRE_INDO || '').toLowerCase() === 'true';

  try {
    const resolved = await resolveTranslation(baseUrl, envTranslation, requireIndo);
    if (!resolved.id) {
      return res.status(404).json({
        error: 'Terjemahan Bahasa Indonesia tidak tersedia di API ini.',
        source: resolved.source
      });
    }

    const translation = resolved.id;
    const simpleUrl = `${baseUrl}/${encodeURIComponent(translation)}/${encodeURIComponent(parsed.code)}/${parsed.chapter}.simple.json`;
    const standardUrl = `${baseUrl}/${encodeURIComponent(translation)}/${encodeURIComponent(parsed.code)}/${parsed.chapter}.json`;

    let upstream = await fetchWithTimeout(simpleUrl, { headers: { Accept: 'application/json' } });
    if (!upstream.ok && upstream.status === 404) {
      upstream = await fetchWithTimeout(standardUrl, { headers: { Accept: 'application/json' } });
    }

    const rawText = await upstream.text();
    let json = {};
    try {
      json = JSON.parse(rawText);
    } catch {
      return res.status(502).json({
        error: 'Respons server API bukan JSON yang valid.'
      });
    }

    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: json?.error || json?.message || `API mengembalikan status ${upstream.status}.`
      });
    }

    const verses = extractVerses(json, parsed);
    if (!verses.length) {
      return res.status(404).json({
        error: `Ayat tidak ditemukan di pasal ${parsed.bookRaw} ${parsed.chapter}.`
      });
    }

    const combinedText = verses.map((v) => `${v.verse} ${v.text}`).join(' ');
    const displayRef = parsed.startVerse !== null
      ? (parsed.startVerse === parsed.endVerse
          ? `${parsed.bookRaw} ${parsed.chapter}:${parsed.startVerse}`
          : `${parsed.bookRaw} ${parsed.chapter}:${Math.min(parsed.startVerse, parsed.endVerse)}-${Math.max(parsed.startVerse, parsed.endVerse)}`)
      : `${parsed.bookRaw} ${parsed.chapter}`;

    return res.status(200).json({
      ref: displayRef,
      translation,
      isIndo: resolved.isIndo,
      source: resolved.source,
      text: combinedText,
      verses
    });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout
        ? 'Koneksi ke Free Use Bible API timeout. Coba lagi.'
        : 'Koneksi ke Free Use Bible API gagal.'
    });
  }
}
