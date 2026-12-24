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

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let catalogCache = { expiresAt: 0, candidates: [] };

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

  return { bookRaw, code, chapter, startVerse, endVerse };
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

function isIndoEntry(t) {
  const fields = [t?.language, t?.languageName, t?.name, t?.englishName, t?.shortName, t?.id]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase());
  const joined = fields.join(' ');
  return (
    fields.some((f) => f === 'ind' || f === 'id' || f.startsWith('ind-') || f.startsWith('id-')) ||
    joined.includes('indonesian') ||
    joined.includes('indonesia')
  );
}

async function getCandidateTranslations(baseUrl, preferred) {
  const now = Date.now();
  let catalogIds = [];

  if (catalogCache.expiresAt > now && catalogCache.candidates.length) {
    catalogIds = catalogCache.candidates;
  } else {
    try {
      const res = await fetchWithTimeout(`${baseUrl}/available_translations.json`, {
        headers: { Accept: 'application/json' }
      }, 6000);
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const list = Array.isArray(data?.translations) ? data.translations : [];
        const indoIds = list.filter(isIndoEntry).map((t) => t?.id).filter(Boolean);
        const firstId = list[0]?.id;
        catalogIds = [...new Set([...indoIds, ...(firstId ? [firstId] : [])])];
        catalogCache = { expiresAt: now + CACHE_TTL_MS, candidates: catalogIds };
      }
    } catch {
      catalogIds = [];
    }
  }

  return [...new Set([...(preferred ? [preferred] : []), ...catalogIds, 'BSB'])];
}

async function fetchChapterJson(baseUrl, translation, code, chapter) {
  const simpleUrl = `${baseUrl}/${encodeURIComponent(translation)}/${encodeURIComponent(code)}/${chapter}.simple.json`;
  const standardUrl = `${baseUrl}/${encodeURIComponent(translation)}/${encodeURIComponent(code)}/${chapter}.json`;

  for (const url of [simpleUrl, standardUrl]) {
    const upstream = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
    const rawText = await upstream.text();
    try {
      const json = JSON.parse(rawText);
      return { ok: upstream.ok, status: upstream.status, url, json, rawText };
    } catch {
      if (url === standardUrl) {
        return { ok: false, status: upstream.status, url, json: null, rawText };
      }
    }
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
  const preferred = String(process.env.BIBLE_TRANSLATION || req.query.translation || '').trim();

  try {
    const candidates = await getCandidateTranslations(baseUrl, preferred);
    let lastFailure = null;

    for (const translation of candidates) {
      const attempt = await fetchChapterJson(baseUrl, translation, parsed.code, parsed.chapter);
      if (!attempt.json) {
        lastFailure = {
          status: 502,
          body: {
            error: 'Respons server API bukan JSON yang valid.',
            translation,
            upstreamStatus: attempt.status,
            upstreamUrl: attempt.url,
            preview: attempt.rawText.slice(0, 160)
          }
        };
        continue;
      }

      if (!attempt.ok) {
        lastFailure = {
          status: attempt.status,
          body: {
            error: attempt.json?.error || attempt.json?.message || `API mengembalikan status ${attempt.status}.`,
            translation
          }
        };
        continue;
      }

      const verses = extractVerses(attempt.json, parsed);
      if (!verses.length) {
        lastFailure = {
          status: 404,
          body: {
            error: `Ayat tidak ditemukan di pasal ${parsed.bookRaw} ${parsed.chapter}.`,
            translation
          }
        };
        continue;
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
        isIndo: isIndoEntry({ id: translation }),
        text: combinedText,
        verses
      });
    }

    return res.status(lastFailure?.status || 502).json(
      lastFailure?.body || { error: 'Gagal mengambil ayat dari API.' }
    );
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout
        ? 'Koneksi ke Free Use Bible API timeout. Coba lagi.'
        : 'Koneksi ke Free Use Bible API gagal.'
    });
  }
}
