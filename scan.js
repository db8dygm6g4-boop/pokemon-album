'use strict';
// Zoekt een kaart op nummer, en stuurt de herkenning op plaatje (match.js) aan.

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

/* ---------- Herkennen op plaatje ---------- */
let scanner = null;
function openScanner() {
  scanner ??= (async () => {
    const worker = new Worker('match.js'), waiting = new Map();
    let last = 0;
    const settle = (id, action, value) => { waiting.get(id)?.[action](value); waiting.delete(id); };
    worker.onmessage = ({ data }) => data.error ? settle(data.id, 'reject', new Error(data.error)) : settle(data.id, 'resolve', data.result);
    worker.onerror = () => { for (const id of [...waiting.keys()]) settle(id, 'reject', new Error('De herkenning kon niet starten.')); };
    const ask = (job, ...args) => new Promise((resolve, reject) => { waiting.set(++last, { resolve, reject }); worker.postMessage({ id: last, job, args }); });
    await ask('open', 'cards.bin');
    const saved = await dbRun('cache', 'readonly', s => s.get('scan-extra')).catch(() => null);
    if (saved) await ask('extend', saved.data.cards, saved.data.bytes);
    learnNew(ask, saved?.data).catch(() => {}); // nieuwe series komen er op de achtergrond bij
    return ask;
  })();
  scanner.catch(() => { scanner = null; });
  return scanner;
}
// Kijkt of de nieuwste series kaarten hebben die nog niet in de lijst staan en bewaart hun vingerafdruk.
async function learnNew(ask, saved) {
  const sets = await Promise.all((await getSets()).slice(-6).map(s => getSet(s.id)));
  const cards = sets.flatMap(set => set.cards.filter(c => c.image).map(c =>
    ({ id: c.id, setId: set.id, localId: String(c.localId), name: c.name, set: set.name, image: cardImage(c.image) })));
  const fresh = await ask('learn', cards);
  if (!fresh.cards.length) return;
  const old = saved ?? { cards: [], bytes: new Int8Array(0) }, bytes = new Int8Array(old.bytes.length + fresh.bytes.length);
  bytes.set(old.bytes);
  bytes.set(fresh.bytes, old.bytes.length);
  await dbRun('cache', 'readwrite', s => s.put({ url: 'scan-extra', data: { cards: [...old.cards, ...fresh.cards], bytes }, time: Date.now() }));
}