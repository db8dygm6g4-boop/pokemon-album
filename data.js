'use strict';
// Opslag op het toestel (IndexedDB) en kaartgegevens van TCGdex.

const API = 'https://api.tcgdex.net/v2/en';
const DAY = 24 * 60 * 60 * 1000;
const el = id => document.getElementById(id);
const cardImage = (base, quality = 'low') => `${base}/${quality}.webp`;

/* ---------- Opslag ---------- */
let dbPromise;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('kaartalbum', 2);
    request.onupgradeneeded = () => {
      // Bestaande gegevens blijven staan; alleen wat ontbreekt komt erbij.
      const db = request.result, stores = { cards: 'key', cache: 'url', history: 'date' };
      for (const name in stores) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: stores[name] });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); dbPromise = null; };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function dbRun(store, mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Opslaan mislukt'));
  });
}

/*
  Een regel per kaart en variant: { key, cardId, setId, variant, count, updatedAt }.
  Een verwijderde kaart blijft staan met count 0. Zo kan een latere synchronisatie
  zien dat hij is weggehaald, en wint per regel de laatste wijziging.
*/
const collection = {
  entries: new Map(),
  // Waarde per dag: { date, total, cards, prices: { key: prijs per stuk } }.
  history: [],
  async load() {
    this.entries = new Map((await dbRun('cards', 'readonly', s => s.getAll())).map(e => [e.key, e]));
    this.history = await dbRun('history', 'readonly', s => s.getAll());
  },
  async saveDay(day) {
    await dbRun('history', 'readwrite', s => s.put(day));
    this.history = [...this.history.filter(d => d.date !== day.date), day].sort((a, b) => a.date < b.date ? -1 : 1);
    if (!day.synced) scheduleSync();
  },
  async setCount(card, variant, count) {
    const key = `${card.id}|${variant}`;
    // Altijd later dan de vorige wijziging, ook als de klok van een ander toestel voorliep.
    const updatedAt = Math.max(Date.now(), (this.entries.get(key)?.updatedAt ?? 0) + 1);
    const entry = { key, cardId: card.id, setId: card.setId, variant, count: Math.max(0, Math.min(99, count)), updatedAt };
    await dbRun('cards', 'readwrite', s => s.put(entry));
    this.entries.set(key, entry);
    scheduleSync();
    return entry.count;
  },
  count(cardId, variant) { return this.entries.get(`${cardId}|${variant}`)?.count ?? 0; },
  active() { return [...this.entries.values()].filter(e => e.count > 0); },
  totals() {
    const totals = new Map();
    for (const e of this.active()) totals.set(e.cardId, (totals.get(e.cardId) ?? 0) + e.count);
    return totals;
  },
  export() {
    return { app: 'kaartalbum', version: 1, savedAt: new Date().toISOString(),
             cards: this.active().map(({ cardId, setId, variant, count }) => ({ cardId, setId, variant, count })),
             history: this.history.map(({ date, total, cards, prices }) => ({ date, total, cards, prices })) };
  },
  // Controleert een back-up en geeft de kaarten terug, of een fout als het bestand niet klopt.
  readBackup(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('Dit is geen geldig back-upbestand.'); }
    const short = value => typeof value === 'string' && value.length > 0 && value.length < 60;
    if (data?.app !== 'kaartalbum' || data.version !== 1 || !Array.isArray(data.cards)) throw new Error('Dit is geen back-up van deze app.');
    for (const c of data.cards) {
      if (!short(c?.cardId) || !short(c.setId) || !Object.hasOwn(VARIANTS, c.variant) || !Number.isInteger(c.count) || c.count < 1 || c.count > 99) {
        throw new Error('De back-up is beschadigd. Er is niets veranderd.');
      }
    }
    const history = data.history ?? []; // oudere back-ups hebben nog geen waardeverloop
    const amount = value => Number.isFinite(value) && value >= 0;
    if (!Array.isArray(history) || !history.every(d => /^\d{4}-\d\d-\d\d$/.test(d?.date) && amount(d.total) && amount(d.cards)
        && d.prices && typeof d.prices === 'object' && Object.values(d.prices).every(amount))) {
      throw new Error('De back-up is beschadigd. Er is niets veranderd.');
    }
    return { cards: data.cards, history: history.map(({ date, total, cards, prices }) => ({ date, total, cards, prices })) };
  },
  async replaceAll({ cards, history = [] }) {
    const now = Math.max(Date.now(), ...[...this.entries.values()].map(e => e.updatedAt + 1)), next = new Map();
    for (const e of this.entries.values()) next.set(e.key, { ...e, count: 0, updatedAt: now, synced: false });
    for (const { cardId, setId, variant, count } of cards) {
      const key = `${cardId}|${variant}`;
      next.set(key, { key, cardId, setId, variant, count, updatedAt: now });
    }
    await dbRun('cards', 'readwrite', s => { for (const e of next.values()) s.put(e); });
    this.entries = next;
    for (const day of history) await this.saveDay(day);
    scheduleSync();
  },
  // Neemt over wat de server terugstuurt, behalve wat hier intussen alweer is gewijzigd.
  async applyServer(data, sentCards, sentDays) {
    const sent = new Map(sentCards.map(e => [e.key, e.updatedAt])), days = new Set(sentDays);
    const cards = data.cards.filter(row => {
      const mine = this.entries.get(row.key);
      return !mine || mine.synced || mine.updatedAt === sent.get(row.key);
    }).map(row => ({ ...row, synced: true }));
    const history = data.history.filter(row => {
      const mine = this.history.find(d => d.date === row.date);
      return !mine || mine.synced || days.has(mine);
    }).map(row => ({ ...row, synced: true }));
    const changed = cards.some(row => (this.entries.get(row.key)?.count ?? 0) !== row.count);
    if (cards.length) await dbRun('cards', 'readwrite', s => { for (const row of cards) s.put(row); });
    for (const row of cards) this.entries.set(row.key, row);
    for (const day of history) await this.saveDay(day);
    return changed;
  },
  async markUnsynced() {
    const all = [...this.entries.values()].map(e => ({ ...e, synced: false })), days = this.history.map(d => ({ ...d, synced: false }));
    await dbRun('cards', 'readwrite', s => { for (const e of all) s.put(e); });
    await dbRun('history', 'readwrite', s => { for (const d of days) s.put(d); });
    this.entries = new Map(all.map(e => [e.key, e]));
    this.history = days;
  }
};

/* ---------- Kaartgegevens ---------- */
const VARIANTS = { normal: 'Normaal', reverse: 'Reverse holo', holo: 'Holo', firstEdition: '1e editie', wPromo: 'W-promo' };

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Kaartendatabase gaf fout ' + response.status);
  return response.json();
}
// Gebruikt een bewaarde kopie als die vers genoeg is, of als er geen internet is.
const pending = new Map();
function getStored(url, maxAge) {
  const known = pending.get(url);
  if (known && Date.now() - known.time < maxAge) return known.promise;
  const entry = { time: Date.now() };
  entry.promise = (async () => {
    const saved = await dbRun('cache', 'readonly', s => s.get(url)).catch(() => null);
    if (saved && Date.now() - saved.time < maxAge) { entry.time = saved.time; return saved.data; }
    try {
      const data = await getJson(url);
      dbRun('cache', 'readwrite', s => s.put({ url, data, time: Date.now() })).catch(() => {});
      return data;
    } catch (error) {
      if (saved) { entry.time = saved.time; return saved.data; }
      throw navigator.onLine === false ? new Error('Geen internet. Deze gegevens zijn nog niet eerder geladen.') : error;
    }
  })();
  pending.set(url, entry);
  entry.promise.catch(() => { if (pending.get(url) === entry) pending.delete(url); });
  return entry.promise;
}
// Sets uit het mobiele spel TCG Pocket bestaan niet als echte kaart.
const isPocket = setId => /^([AB]\d|P-A)/.test(setId);
let setsPromise;
function getSets() {
  setsPromise ??= getStored(API + '/sets', DAY).then(sets => sets.filter(s => !isPocket(s.id)));
  setsPromise.catch(() => { setsPromise = null; });
  return setsPromise;
}
const getSet = id => getStored(`${API}/sets/${encodeURIComponent(id)}`, 7 * DAY);
const getCard = id => getStored(`${API}/cards/${encodeURIComponent(id)}`, DAY);

async function getVariants(cardId) {
  try {
    const variants = (await getCard(cardId)).variants ?? {};
    const known = Object.keys(VARIANTS).filter(v => variants[v]);
    return known.length ? known : ['normal'];
  } catch {
    return ['normal', 'reverse', 'holo'];
  }
}
// Verdeelt een set in de gewone kaarten (tot en met het gedrukte totaal) en de geheime kaarten.
function splitSet(set) {
  const official = set.cardCount.official;
  if (!official) return { regular: set.cards, secret: [] };
  const isRegular = (card, index) => /^\d+$/.test(card.localId) ? +card.localId <= official : index < official;
  return { regular: set.cards.filter(isRegular), secret: set.cards.filter((c, i) => !isRegular(c, i)) };
}
const nameQuery = (name, more) => `${API}/cards?${new URLSearchParams({ name, ...more, 'pagination:page': 1, 'pagination:itemsPerPage': 1000 })}`;
// Geeft de kaart-id's die in deze uitvoering bestaan. Zonder naam (gezocht op nummer) kijkt hij per kaart.
async function idsWithVariant(variant, name, cards) {
  if (name) return new Set((await getJson(nameQuery(name, { [`variants.${variant}`]: true }))).map(c => c.id));
  const details = await Promise.all(cards.map(c => getCard(c.id)));
  return new Set(details.filter(d => d.variants?.[variant]).map(d => d.id));
}
async function searchByName(name) {
  const [cards, sets] = await Promise.all([getJson(nameQuery(name)), getSets()]);
  const names = new Map(sets.map(s => [s.id, s.name])), order = new Map(sets.map((s, i) => [s.id, i]));
  return cards.map(c => {
    const setId = c.id.slice(0, c.id.length - String(c.localId).length - 1);
    return { id: c.id, setId, name: c.name, localId: c.localId, set: names.get(setId), image: c.image ? cardImage(c.image) : null };
  }).filter(c => c.set).sort((a, b) => order.get(b.setId) - order.get(a.setId) || byNumber(a, b)); // nieuwste serie eerst
}
