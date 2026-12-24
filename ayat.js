// api/ayat.js (Vercel Serverless Function)
const BOOK_MAP = {
  kejadian: 'Kej', kej: 'Kej',
  keluaran: 'Kel', kel: 'Kel',
  imamat: 'Ima', ima: 'Ima',
  bilangan: 'Bil', bil: 'Bil',
  ulangan: 'Ula', ula: 'Ula',
  yosua: 'Yos', yos: 'Yos',
  'hakim-hakim': 'Hak', hak: 'Hak',
  rut: 'Rut',
  '1 samuel': '1Sa', '2 samuel': '2Sa',
  '1 raja-raja': '1Ra', '2 raja-raja': '2Ra',
  '1 tawarikh': '1Ta', '2 tawarikh': '2Ta',
  ezra: 'Ezr', nehemia: 'Neh', ester: 'Est', ayub: 'Ayb',
  mazmur: 'Mzm', mzm: 'Mzm', amsal: 'Ams', pengkhotbah: 'Pkh',
  'kidung agung': 'Kid', yesaya: 'Yes', yeremia: 'Yer', ratapan: 'Rat',
  yehezkiel: 'Yeh', daniel: 'Dan', hosea: 'Hos', yoel: 'Yoe',
  amos: 'Amo', obaja: 'Oba', yunus: 'Yun', mikha: 'Mik',
  nahum: 'Nah', habakuk: 'Hab', zefanya: 'Zef', hagai: 'Hag',
  zakharia: 'Zak', maleakhi: 'Mal',
  matius: 'Mat', mat: 'Mat', markus: 'Mrk', mrk: 'Mrk',
  lukas: 'Luk', luk: 'Luk', yohanes: 'Yoh', yoh: 'Yoh',
  'kisah para rasul': 'Kis', kis: 'Kis',
  roma: 'Rom', rom: 'Rom',
  '1 korintus': '1Ko', '2 korintus': '2Ko',
  galatia: 'Gal', efesus: 'Efe', filipi: 'Fli', fli: 'Fli',
  kolose: 'Kol', '1 tesalonika': '1Te', '2 tesalonika': '2Te',
  '1 timotius': '1Ti', '2 timotius': '2Ti', titus: 'Tit', filemon: 'Flm',
  ibrani: 'Ibr', yakobus: 'Yak',
  '1 petrus': '1Pe', '2 petrus': '2Pe',
  '1 yohanes': '1Yo', '2 yohanes': '2Yo', '3 yohanes': '3Yo',
  yudas: 'Yud', wahyu: 'Why'
};

function parseRef(raw) {
  const clean = raw.trim().replace(/\s+/g, ' ');
  const m = clean.match(/^(.+?)\s+(\d+)(?::(\d+(?:-\d+)?))?$/i);
  if (!m) return null;

  const bookKey = m[1].toLowerCase().replace(/\./g, '');
  const abbr = BOOK_MAP[bookKey] || m[1];
  return { abbr, chapter: m[2], verseSpec: m[3] || null };
}

function normalizeText(payload, verseSpec) {
  const list = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.verses)
      ? payload.verses
      : [];

  if (list.length) {
    let filtered = list;
    if (verseSpec && verseSpec.includes('-')) {
      const [start, end] = verseSpec.split('-').map(Number);
      filtered = list.filter((v) => {
        const n = Number(v.verse ?? v.ayat ?? v.number);
        return Number.isFinite(n) && n >= start && n <= end;
      });
    }
    return filtered
      .map((v) => {
        const n = v.verse ?? v.ayat ?? v.number ?? '';
        const t = v.text ?? v.content ?? '';
        return n ? `${n} ${t}` : t;
      })
      .join(' ')
      .trim();
  }

  return (
    payload?.data?.text ||
    payload?.text ||
    payload?.content ||
    ''
  ).trim();
}

export default async function handler(req, res) {
  const ref = (req.query.ref || '').trim();
  if (!ref) {
    return res.status(400).json({ error: 'Parameter ref wajib diisi. Contoh: Yohanes 3:16' });
  }

  const apiKey = process.env.BIBLE_API_KEY;
  const baseUrl = (process.env.BIBLE_API_URL || 'https://use.apiindonesia.id/api/v1/alkitab').replace(/\/+$/, '');

  if (!apiKey) {
    return res.status(501).json({ error: 'BIBLE_API_KEY belum diset di Environment Variables Vercel.' });
  }

  const parsed = parseRef(ref);
  if (!parsed) {
    return res.status(400).json({ error: 'Format referensi tidak dikenali. Pakai format seperti: Yohanes 3:16' });
  }

  const isSingleVerse = parsed.verseSpec && !parsed.verseSpec.includes('-');
  const endpoint = isSingleVerse
    ? `${baseUrl}/verse/${encodeURIComponent(parsed.abbr)}/${parsed.chapter}/${parsed.verseSpec}`
    : `${baseUrl}/passage/${encodeURIComponent(parsed.abbr)}/${parsed.chapter}`;

  try {
    const upstream = await fetch(endpoint, {
      headers: { 'x-api-key': apiKey, Accept: 'application/json' }
    });

    const json = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: json.message || json.error || 'Gagal ambil ayat dari API.' });
    }

    const text = normalizeText(json, parsed.verseSpec);
    if (!text) {
      return res.status(404).json({ error: 'Teks ayat kosong atau struktur JSON API berbeda.' });
    }

    return res.status(200).json({ ref, text });
  } catch {
    return res.status(502).json({ error: 'Koneksi ke server API Alkitab gagal.' });
  }
}