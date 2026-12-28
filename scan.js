'use strict';
// Herkent een kaart aan het nummer onderaan en controleert dat met het plaatje.

// Setcodes die als leesbare tekst op de kaart staan (series vanaf 2023).
const CODES = {
  SVI: 'sv01', PAL: 'sv02', OBF: 'sv03', MEW: 'sv03.5', PAR: 'sv04', PAF: 'sv04.5', TEF: 'sv05', TWM: 'sv06',
  SFA: 'sv06.5', SCR: 'sv07', SSP: 'sv08', PRE: 'sv08.5', JTG: 'sv09', DRI: 'sv10', BLK: 'sv10.5b', WHT: 'sv10.5w',
  SVP: 'svp', SVE: 'sve', MEE: 'mee', MEP: 'mep', MEG: 'me01', PFL: 'me02', ASC: 'me02.5', POR: 'me03',
  CRI: 'me04', PBL: 'me05', DLR: 'me06'
};
// Nummers met letters ervoor horen bij een vaste groep sets.
const PREFIXES = {
  TG: ['swsh9tg', 'swsh10tg', 'swsh11tg', 'swsh12tg'], GG: ['swsh12.5gg'], SV: ['swsh4.5sv', 'sma'],
  SWSH: ['swshp'], SM: ['smp'], XY: ['xyp'], BW: ['bwp']
};

/* ---------- Tekst op de kaart uitleggen ---------- */
const digits = s => s.replace(/[OQD]/g, '0').replace(/[IL|]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
const normalId = s => s.toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, '$1');

function parse(raw, totals) {
  const text = raw.toUpperCase();
  const found = new Map();
  const add = (sets, localId, total) => found.set(sets + '|' + localId + '|' + total, { sets, localId: normalId(localId), total });

  const codes = Object.keys(CODES).filter(code => new RegExp('(^|[^A-Z])' + code + '(EN|DE|FR|IT|ES|PT)?([^A-Z]|$)').test(text));

  for (const m of text.matchAll(/(TG|GG|SV)\s?(\d{1,3})\s?\/\s?(?:TG|GG|SV)\s?\d{2,3}/g)) add(PREFIXES[m[1]], m[1] + m[2]);
  for (const m of text.matchAll(/(SWSH|SM|XY|BW)\s?(\d{2,3})(?!\d|\s?\/)/g)) add(PREFIXES[m[1]], m[1] + m[2]);

  const numbers = [];
  for (const m of text.matchAll(/([\dOQDIL|SB]{1,3})\s?\/\s?([\dOQDIL|SB]{2,3})/g)) numbers.push([digits(m[1]), digits(m[2])]);
  // De schuine streep wordt soms als 1, 7 of I gelezen, of valt weg.
  for (const m of text.matchAll(/(?<!\d)(\d{3})[17I]?(\d{3})(?!\d)/g)) numbers.push([m[1], m[2]]);
  for (const [n, total] of numbers) {
    if (!/^\d+$/.test(n + total) || +n === 0) continue;
    if (totals.has(+total)) add(null, n, +total);
    for (const code of codes) add([CODES[code]], n);
  }
  for (const code of codes) {
    const m = text.match(new RegExp(code + '\\s?(?:EN|DE|FR|IT|ES|PT)?\\s?(\\d{3})(?!\\d)'));
    if (m) add([CODES[code]], m[1]);
  }
  // Op oudere promokaarten wordt de S vaak als 5 gelezen en de H als cijfer.
  for (const m of text.matchAll(/[S5]W[S5][H4]?[O0]?(\d{3})/g)) add(PREFIXES.SWSH, 'SWSH' + m[1]);

  // Soepele lezing: cijfers gevolgd door een bestaand totaal. Het plaatje moet dit later bevestigen.
  if (!found.size) {
    for (const m of text.matchAll(/(?=(?<!\d)(\d{1,3})[ 17I4]{0,2}(\d{2,3})(?!\d{2}))/g)) {
      if (+m[1] > 0 && +m[1] <= +m[2] * 1.6 && totals.has(+m[2])) add(null, m[1], +m[2]);
    }
  }
  return [...found.values()].slice(0, 8);
}
async function findCards(readings) {
  const sets = await getSets();
  const cards = new Map();
  await Promise.all(readings.map(async reading => {
    const ids = reading.sets ?? sets.filter(s => s.cardCount.official === reading.total).map(s => s.id);
    const details = await Promise.all(ids.map(getSet));
    for (const set of details) {
      for (const card of set.cards) {
        if (normalId(card.localId) !== reading.localId) continue;
        const known = cards.get(card.id);
        cards.set(card.id, {
          id: card.id, setId: set.id, name: card.name, localId: card.localId, set: set.name, total: set.cardCount.official,
          image: card.image ? cardImage(card.image) : null,
          byCode: known?.byCode || (reading.sets?.length === 1)
        });
      }
    }
  }));
  return [...cards.values()];
}

/* ---------- Plaatjes vergelijken ---------- */
const TW = 16, TH = 22;
function fingerprint(source) {
  // In stappen verkleinen geeft een rustiger gemiddelde dan in een keer.
  const mid = document.createElement('canvas'); mid.width = TW * 8; mid.height = TH * 8;
  mid.getContext('2d').drawImage(source, 0, 0, mid.width, mid.height);
  const data = mid.getContext('2d').getImageData(0, 0, mid.width, mid.height).data;
  const out = new Float32Array(TW * TH * 3);
  for (let y = 0; y < mid.height; y++) for (let x = 0; x < mid.width; x++) {
    const from = (y * mid.width + x) * 4, to = ((y >> 3) * TW + (x >> 3)) * 3;
    for (let c = 0; c < 3; c++) out[to + c] += data[from + c];
  }
  for (let c = 0; c < 3; c++) {
    let mean = 0;
    for (let i = c; i < out.length; i += 3) mean += out[i];
    mean /= TW * TH;
    for (let i = c; i < out.length; i += 3) out[i] -= mean;
  }
  return out;
}
function similarity(a, b) {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return ab / Math.sqrt(aa * bb || 1);
}
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Plaatje niet geladen'));
    image.src = url;
  });
}
async function rank(cards, print) {
  await Promise.all(cards.map(async card => {
    if (card.look !== undefined) return;
    card.look = 0;
    if (!print || !card.image) return;
    try { card.look = similarity(print, fingerprint(await loadImage(card.image))); } catch { /* zonder plaatje telt alleen de tekst */ }
  }));
  const points = card => card.look + (card.byCode ? 0.1 : 0);
  return cards.sort((a, b) => points(b) - points(a));
}
/* ---------- Tekst lezen ---------- */
let workerPromise;
function getWorker() {
  workerPromise ??= (async () => {
    const worker = await Tesseract.createWorker('eng');
    await worker.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/ ' });
    return worker;
  })().catch(error => { workerPromise = null; throw error; });
  return workerPromise;
}
// Plekken waar het nummer staat: links (vanaf 2017) of rechts (ouder). Als deel van de kaart: x, y, breedte, hoogte.
const BOXES = {
  left: [0.02, 0.925, 0.36, 0.06], leftTight: [0.12, 0.93, 0.24, 0.05],
  right: [0.66, 0.93, 0.32, 0.055], rightTight: [0.72, 0.935, 0.24, 0.045]
};
// Volgorde van leespogingen: uitsnede, bewerking, leesstand van Tesseract (6 = tekstblok, 11 = losse tekst).
const PASSES = [
  ['leftTight', 'gray', '11'], ['leftTight', 'local', '6'], ['right', 'local', '6'], ['left', 'gray', '11'],
  ['rightTight', 'gray', '6'], ['left', 'local', '6'], ['right', 'gray', '11'], ['rightTight', 'local', '11'],
  ['leftTight', 'gray', '6'], ['leftTight', 'local', '11'], ['leftTight', 'invert', '11'], ['left', 'invert', '6'],
  ['right', 'gray', '7'], ['right', 'local', '11'], ['rightTight', 'gray', '7'], ['right', 'invert', '6']
];
const STRIP_HEIGHT = 110;

function strip(card, box, mode) {
  const [bx, by, bw, bh] = BOXES[box], H = STRIP_HEIGHT;
  const W = Math.round(H * (bw * card.width) / (bh * card.height));
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, bx * card.width, by * card.height, bw * card.width, bh * card.height, 0, 0, W, H);
  const image = ctx.getImageData(0, 0, W, H), d = image.data;
  let gray = new Float32Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
  if (mode !== 'gray') gray = localContrast(gray, W, H, mode === 'invert' ? -1 : 1);
  for (let i = 0; i < gray.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = gray[i];
  ctx.putImageData(image, 0, 0);
  return canvas;
}
// Trekt de achtergrond rond elk punt af, zodat glans en gekleurde vlakken minder storen.
function localContrast(gray, W, H, sign) {
  const S = W + 1, sums = new Float64Array(S * (H + 1)), out = new Float32Array(W * H), r = Math.round(H * 0.22);
  for (let y = 0; y < H; y++) {
    let line = 0;
    for (let x = 0; x < W; x++) { line += gray[y * W + x]; sums[(y + 1) * S + x + 1] = sums[y * S + x + 1] + line; }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    const mean = (sums[y1 * S + x1] - sums[y0 * S + x1] - sums[y1 * S + x0] + sums[y0 * S + x0]) / ((x1 - x0) * (y1 - y0));
    out[y * W + x] = Math.max(0, Math.min(255, 200 + sign * (gray[y * W + x] - mean) * 3.2));
  }
  return out;
}

// Vanaf deze gelijkenis bevestigt het plaatje het gelezen nummer en stopt de app met zoeken.
const SURE = 0.65;
async function recognise(card) {
  const started = performance.now();
  const [worker, sets] = await Promise.all([getWorker(), getSets()]);
  const totals = new Set(sets.map(s => s.cardCount.official));
  const print = fingerprint(card);
  const texts = [], cards = new Map();
  let best = [];
  for (const [box, mode, psm] of PASSES) {
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await worker.recognize(strip(card, box, mode));
    const text = data.text.replace(/\s+/g, ' ').trim();
    texts.push(text);
    for (const found of await findCards(parse(text, totals))) {
      const known = cards.get(found.id);
      if (known) known.byCode ||= found.byCode; else cards.set(found.id, found);
    }
    best = await rank([...cards.values()], print);
    if (best.some(c => c.look >= SURE)) break;
  }
  // Kandidaten die er duidelijk anders uitzien, zijn verkeerd gelezen nummers.
  best = best.filter(c => c.look >= 0.4 || (!c.image && c.byCode));
  return { cards: best.slice(0, 9), text: texts.at(-1), passes: texts.length, ms: Math.round(performance.now() - started) };
}
