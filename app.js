'use strict';

/* ---------- Hulpjes ---------- */
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}
function makeImage(src, alt = '') {
  const image = make('img', { alt, loading: 'lazy', decoding: 'async' });
  image.crossOrigin = 'anonymous';
  image.src = src;
  return image;
}
let toastTimer;
function toast(text) {
  // Een open kaartvenster ligt boven alles, dus dan hoort de melding daarin.
  (el('sheet').open ? el('sheet') : document.body).append(el('toast'));
  el('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el('toast').textContent = ''; }, 3500);
}
const loading = text => make('span', { className: 'busy' }, text);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* alleen gemak, geen collectiegegevens */ } };
const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };

/* ---------- Schermen ---------- */
// Bewust geen adreswijzigingen: iOS kan dan in een beginscherm-app opnieuw cameratoestemming vragen.
const TABS = { album: 'album', sets: 'sets', set: 'album', scan: 'scan', search: 'search', value: 'value' };
let view = 'album', drawId = 0, enterTimer;
const scrollAt = {};

// Alleen bij het openen van een scherm bewegen de onderdelen, niet bij elke bijwerking.
function playEnter() {
  const section = el('view-' + view);
  section.classList.remove('enter');
  void section.offsetWidth; // laat de beweging opnieuw beginnen
  section.classList.add('enter');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => section.classList.remove('enter'), 1200);
}

function go(next) {
  scrollAt[view] = scrollY;
  if (view === 'scan' && next !== 'scan') stopCamera();
  view = next;
  for (const name in TABS) el('view-' + name).hidden = name !== next;
  for (const button of document.querySelectorAll('nav button')) {
    if (button.dataset.go === (next === 'set' ? setFrom : TABS[next])) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  el('view-' + next).classList.add('enter');
  return draw().finally(() => {
    if (view !== next) return;
    scrollTo(0, next === 'set' ? 0 : scrollAt[next] ?? 0);
    playEnter();
  });
}
async function draw() {
  const id = ++drawId, stale = () => id !== drawId;
  try {
    if (view === 'album') await drawAlbum(stale);
    if (view === 'sets') await drawSets(stale);
    if (view === 'set') await drawSet(stale);
    if (view === 'search') drawSearch();
    if (view === 'value') await drawValue(stale);
  } catch (error) {
    if (!stale()) toast(error.message || 'Er ging iets mis.');
  }
}

/* ---------- Album ---------- */
function setButton(set, right, share) {
  const button = make('button', { type: 'button', className: 'set' },
    set.logo ? makeImage(set.logo + '.webp') : make('span', { className: 'nologo' }),
    make('span', {},
      make('span', { className: 'line' }, make('span', { className: 'name' }, set.name), make('span', { className: 'soft' }, right)),
      share === null ? null : bar(share)));
  button.onclick = () => openSet(set.id);
  return button;
}
// Elke serie houdt altijd dezelfde kleur klapper.
const COVERS = ['#c2353d', '#2867b8', '#23804f', '#7446a8', '#b2530e', '#0e7480', '#b0366f', '#3b4d85'];
function binder(set, right, share) {
  const star = () => make('span', { className: 'star' });
  const plate = make('span', { className: 'plate' }, set.logo ? makeImage(set.logo + '.webp') : star());
  if (set.logo) plate.firstChild.onerror = () => plate.replaceChildren(star());
  const button = make('button', { type: 'button', className: 'binder' + (share === 1 ? ' full' : '') },
    make('span', { className: 'cover' }, plate, make('span', { className: 'name' }, set.name), make('span', { className: 'tally' }, right), share === null ? null : bar(share)));
  const sum = [...set.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  button.style.setProperty('--cover', COVERS[sum % COVERS.length]);
  button.onclick = () => openBinder(button, set.id);
  return button;
}
function bar(share) {
  const fill = make('div');
  fill.style.width = Math.round(share * 100) + '%';
  return make('div', { className: 'bar' + (share === 1 ? ' full' : '') }, fill);
}
async function drawAlbum(stale) {
  const totals = collection.totals();
  const setIds = [...new Set(collection.active().map(e => e.setId))];
  const sum = [...totals.values()].reduce((a, b) => a + b, 0);
  el('totals').replaceChildren(...[[totals.size, 'verschillend'], [sum, 'in totaal'], [setIds.length, setIds.length === 1 ? 'serie' : 'series']]
    .map(([n, label]) => make('div', {}, make('b', {}, String(n)), make('span', {}, label))));
  drawBackupInfo();
  if (!setIds.length) {
    el('mySets').replaceChildren(make('p', { className: 'empty' }, 'Het album is nog leeg. Scan een kaart, zoek hem op, of kies een serie.'));
    return;
  }
  const results = await Promise.allSettled(setIds.map(getSet));
  if (stale()) return;
  const rows = results.map((result, i) => {
    if (result.status === 'rejected') {
      const owned = new Set(collection.active().filter(e => e.setId === setIds[i]).map(e => e.cardId)).size;
      return { share: -1, node: binder({ id: setIds[i], name: setIds[i] }, plural(owned, 'kaart', 'kaarten'), null) };
    }
    const { regular } = splitSet(result.value);
    const have = regular.filter(c => totals.has(c.id)).length, share = regular.length ? have / regular.length : 0;
    return { share, node: binder(result.value, `${have} / ${regular.length}`, share) };
  });
  el('mySets').replaceChildren(...rows.sort((a, b) => b.share - a.share).map(r => r.node));
}

async function drawSets(stale) {
  const sets = await getSets();
  if (stale()) return;
  const words = el('setFilter').value.trim().toLowerCase();
  const found = [...sets].reverse().filter(s => s.name.toLowerCase().includes(words));
  el('setList').replaceChildren(...(found.length
    ? found.map(s => setButton(s, plural(s.cardCount.total, 'kaart', 'kaarten'), null))
    : [make('p', { className: 'empty' }, 'Geen serie gevonden.')]));
}

let openSetId = null, setFrom = 'album', filter = 'all';
function openSet(id) {
  openSetId = id;
  setFrom = view;
  el('setName').textContent = '';
  el('setProgress').replaceChildren(loading('Laden…'));
  el('setCards').replaceChildren();
  go('set');
}
async function drawSet(stale) {
  let set;
  try { set = await getSet(openSetId); }
  catch (error) { if (!stale()) el('setProgress').textContent = error.message; return; }
  if (stale()) return;
  const totals = collection.totals(), { regular, secret } = splitSet(set);
  const have = list => list.filter(c => totals.has(c.id)).length;
  el('setName').textContent = set.name;
  el('setProgress').replaceChildren(
    make('p', { className: 'soft' }, `${have(regular)} van ${regular.length} kaarten`, secret.length ? `, plus ${have(secret)} van ${secret.length} geheime` : ''),
    bar(regular.length ? have(regular) / regular.length : 0));
  for (const chip of document.querySelectorAll('[data-filter]')) chip.setAttribute('aria-pressed', chip.dataset.filter === filter);
  const show = c => filter === 'all' || (filter === 'have') === totals.has(c.id);
  const grid = list => make('div', { className: 'grid' }, ...list.map(c => tile(
    { id: c.id, setId: set.id, name: c.name, localId: c.localId, set: set.name, image: c.image ? cardImage(c.image) : null }, totals.get(c.id) ?? 0, false)));
  const parts = [], a = regular.filter(show), b = secret.filter(show);
  if (a.length) parts.push(grid(a));
  if (b.length) parts.push(make('h2', {}, 'Geheime kaarten'), grid(b));
  if (!parts.length) parts.push(make('p', { className: 'empty' }, filter === 'miss' ? 'Compleet! Er ontbreekt niets.' : 'Nog geen kaarten uit deze serie.'));
  el('setCards').replaceChildren(...parts);
}

// inColor: toon de kaart in kleur, ook als hij nog niet in het album zit (zoeken en scannen).
function tile(card, count, inColor, onTap = openSheet) {
  const face = make('span', { className: 'face' + (count || inColor ? '' : ' missing') }, card.image ? makeImage(card.image) : card.name);
  // Lukt het plaatje niet, dan staat de naam er.
  if (card.image) face.firstChild.onerror = () => face.replaceChildren(card.name);
  const button = make('button', { type: 'button', className: 'tile' }, face,
    count > 1 || (count && inColor) ? make('span', { className: 'count' }, count + 'x') : null,
    make('span', { className: 'label' }, `${card.localId} ${card.name}`),
    inColor ? make('span', { className: 'label soft' }, card.set) : null);
  button.setAttribute('aria-label', `${card.name}, nummer ${card.localId}, ${card.set}, ${count ? count + ' in album' : 'ontbreekt'}`);
  button.onclick = () => onTap(card);
  return button;
}

/* ---------- Kaartvenster ---------- */
let sheetCard = null;
async function openSheet(card) {
  sheetCard = card;
  el('sheetName').textContent = card.name;
  el('sheetSet').textContent = `${card.set}, nummer ${card.localId}`;
  el('cardStage').hidden = !card.image;
  dressCard(null, false);
  if (card.image) el('sheetImage').src = card.image.replace('/low.', '/high.'); else el('sheetImage').removeAttribute('src');
  el('sheetVariants').replaceChildren(make('p', { className: 'soft' }, loading('Laden…')));
  el('sheet').showModal();
  const [variants, details] = await Promise.all([getVariants(card.id), getCard(card.id).catch(() => null)]);
  if (sheetCard !== card) return;
  const shiny = ['holo', 'reverse'].some(v => collection.count(card.id, v) > 0) || variants[0] === 'holo';
  dressCard(details, shiny);
  // Een variant die al in het album zit, blijft altijd zichtbaar.
  const rows = Object.keys(VARIANTS).filter(v => variants.includes(v) || collection.count(card.id, v) > 0);
  el('sheetVariants').replaceChildren(...rows.map(v => stepper(card, v, priceOf(details, v))));
}
function stepper(card, variant, price) {
  const output = make('output', {}, String(collection.count(card.id, variant)));
  const change = by => async () => {
    try {
      const isNew = by > 0 && !collection.totals().has(card.id);
      output.textContent = await collection.setCount(card, variant, collection.count(card.id, variant) + by);
      if (by > 0) sparkle(output, isNew ? 20 : 8, isNew ? 110 : 60);
      if (isNew) checkComplete(card);
    } catch { toast('Opslaan is niet gelukt.'); }
  };
  const minus = make('button', { type: 'button', onclick: change(-1) }, '−'), plus = make('button', { type: 'button', onclick: change(1) }, '+');
  minus.setAttribute('aria-label', `${VARIANTS[variant]}: een minder`);
  plus.setAttribute('aria-label', `${VARIANTS[variant]}: een meer`);
  return make('div', { className: 'stepper' }, make('span', {}, VARIANTS[variant], make('span', { className: 'price soft' }, price ? euro(price.value) + ' ' : 'Prijs onbekend', changeMark(price))), make('div', {}, minus, output, plus));
}
el('sheetClose').onclick = () => el('sheet').close();
// Tik buiten het venster om te sluiten; het venster staat onderaan, dus alleen erboven of ernaast.
el('sheet').onclick = event => {
  const box = el('sheet').getBoundingClientRect();
  if (event.target === el('sheet') && (event.clientY < box.top || event.clientX < box.left || event.clientX > box.right)) el('sheet').close();
};
el('sheet').onclose = () => {
  sheetCard = null;
  document.body.append(el('toast'));
  el('added').hidden = true;
  draw();
};

/* ---------- Zoeken ---------- */
let found = [], foundName = null, variantIds = {};
const byNumber = (a, b) => String(a.localId).localeCompare(String(b.localId), 'en', { numeric: true });
function drawSearch() {
  if (!found.length) { el('searchCards').replaceChildren(); return; }
  const totals = collection.totals(), set = el('bySet').value, variant = el('byVariant').value, sort = el('bySort').value;
  const shown = found.filter(c => (!set || c.setId === set) && (!variant || variantIds[variant]?.has(c.id)));
  // Binnen een serie staat alles op nummer, ook als de nieuwste serie eerst komt.
  if (sort === 'up') shown.sort(byNumber);
  if (sort === 'down') shown.sort((a, b) => byNumber(b, a));
  for (const id of ['bySet', 'byVariant']) el(id).classList.toggle('active', el(id).value !== '');
  el('searchStatus').textContent = (shown.length === found.length ? plural(found.length, 'kaart', 'kaarten') : `${shown.length} van ${plural(found.length, 'kaart', 'kaarten')}`) +
    (shown.length ? '. Tik op een kaart om hem toe te voegen.' : '. Pas de filters aan om meer te zien.');
  el('searchCards').replaceChildren(...shown.map(c => tile(c, totals.get(c.id) ?? 0, true)));
}
// Vult de keuzelijst met alleen de series die in de uitslag voorkomen.
function fillSets() {
  const counts = new Map();
  for (const c of found) counts.set(c.setId, { name: c.set, count: (counts.get(c.setId)?.count ?? 0) + 1 });
  const chosen = el('bySet').value;
  el('bySet').replaceChildren(make('option', { value: '' }, 'Serie'), ...[...counts].map(([id, s]) => make('option', { value: id }, `${s.name} (${s.count})`)));
  el('bySet').value = counts.has(chosen) ? chosen : '';
  el('searchFilters').hidden = !found.length;
}
async function loadVariant() {
  const variant = el('byVariant').value, id = searchId;
  if (!variant || variantIds[variant] || !found.length) return;
  el('searchStatus').replaceChildren(loading('Uitvoeringen ophalen…'));
  const ids = await idsWithVariant(variant, foundName, found);
  if (id === searchId) variantIds[variant] = ids;
}
const toTop = () => { if (scrollY > el('searchForm').parentNode.offsetTop) scrollTo(0, 0); };
el('bySet').onchange = el('bySort').onchange = () => { drawSearch(); toTop(); };
el('byVariant').onchange = async () => {
  try { await loadVariant(); }
  catch { el('byVariant').value = ''; toast('Filteren op uitvoering kan alleen met internet.'); }
  drawSearch();
  toTop();
};
el('searchText').onfocus = () => el('searchText').select();
let searchId = 0;
el('searchForm').onsubmit = async event => {
  event.preventDefault();
  const text = el('searchText').value.trim(), id = ++searchId;
  if (!text) { el('searchStatus').textContent = 'Vul eerst een naam of nummer in.'; return; }
  el('searchText').blur();
  el('searchStatus').replaceChildren(loading('Zoeken…'));
  try {
    let cards, name = null;
    if (/\d/.test(text) && (text.includes('/') || /^[a-z]{2,4}\s?\d+$/i.test(text))) {
      const totals = new Set((await getSets()).map(s => s.cardCount.official));
      // "mew 25" telt als "mew 025", zoals het op de kaart staat.
      const full = text.replace(/^([a-z]{3})\s?(\d{1,2})$/i, (_, code, n) => `${code} ${n.padStart(3, '0')}`);
      cards = await findCards(parse(full, totals));
    } else {
      cards = await searchByName(name = text);
    }
    if (id !== searchId) return;
    [found, foundName, variantIds] = [cards, name, {}];
    fillSets();
    await loadVariant();
    if (id !== searchId) return;
    drawSearch();
    toTop();
    if (!found.length) el('searchStatus').textContent = 'Niets gevonden. Controleer de Engelse naam of het nummer.';
  } catch (error) {
    if (id === searchId) el('searchStatus').textContent = navigator.onLine === false ? 'Zoeken kan alleen met internet.' : 'Zoeken mislukt: ' + error.message;
  }
};

/* ---------- Scannen ---------- */
let stream = null, current = null, lastAdded = null, lastPhoto = null;
let log = [];
try { log = JSON.parse(recall('scanlog') || '[]'); } catch { /* begin met een lege uitslag */ }

const say = text => { if (el('scanStatus').textContent !== text) el('scanStatus').textContent = text; };
const cameraLive = () => stream?.getVideoTracks()[0]?.readyState === 'live' && el('video').videoWidth > 0;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('De camera is niet beschikbaar op dit adres.');
  const fresh = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false
  });
  if (view !== 'scan') { fresh.getTracks().forEach(t => t.stop()); return; }
  stream = fresh;
  el('video').srcObject = stream;
  await el('video').play();
}
function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  el('video').srcObject = null;
  el('scan').textContent = 'Start de camera';
  el('stage').classList.remove('scanning');
}
// Knipt het kader met een rand eromheen uit het camerabeeld. Klein is genoeg: het gaat om het hele plaatje, niet om de lettertjes.
const PHOTO = { width: 258, height: 360, frame: { x: 129, y: 180, w: 206, h: 288 } };
function grabCard() {
  const video = el('video'), stage = el('stage').getBoundingClientRect(), guide = el('guide').getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(stage.width / vw, stage.height / vh) * +el('zoom').value;
  const h = guide.height / scale * PHOTO.height / PHOTO.frame.h, w = h * PHOTO.width / PHOTO.height;
  const canvas = make('canvas', { width: PHOTO.width, height: PHOTO.height }), ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
  lastPhoto = canvas;
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { data, width, height };
}

// Kijkt steeds opnieuw naar het camerabeeld, tot er een kaart zeker herkend is.
let watching = false, guess = false, handled = new Set();
async function watch() {
  if (watching) return;
  watching = true;
  let before = null, misses = 0, since = Date.now();
  try {
    say('Kaartenlijst laden…');
    const ask = await openScanner();
    while (stream) {
      if (current || el('sheet').open || !cameraLive()) { el('stage').classList.remove('scanning'); before = null; since = Date.now(); await wait(150); continue; }
      el('stage').classList.add('scanning');
      const started = performance.now(), wanted = guess;
      const { sure, cards } = await ask('recognise', grabCard(), PHOTO.frame);
      if (!stream) break;
      const result = { cards, sure, ms: Math.round(performance.now() - started) }, name = sure ? cards[0].name : null;
      // De kaart die net is afgehandeld telt pas weer mee als hij even uit beeld is geweest.
      misses = handled.has(cards[0].id) && sure ? 0 : misses + 1;
      if (misses > 2) handled.clear();
      if (wanted) showResult(result);
      else if (sure && name === before && !handled.has(cards[0].id)) {
        // Alleen kaarten die er bijna hetzelfde uitzien blijven als keuze over.
        showResult({ ...result, cards: cards.filter(c => c.look > cards[0].look - 0.06) });
      } else {
        say(sure && handled.has(cards[0].id) ? 'Leg de volgende kaart klaar.' : Date.now() - since < 7000 ? 'Houd een kaart in het groene kader.'
          : 'Lukt het niet? Vul het kader met de kaart, voorkom glans, of tik op Toon beste gok.');
      }
      before = name;
      await wait(60);
    }
  } catch (error) { say('Mislukt: ' + (error.message || error)); }
  finally { watching = false; guess = false; el('stage').classList.remove('scanning'); }
}
el('scan').onclick = async () => {
  const button = el('scan');
  if (cameraLive()) { // meteen de beste gok tonen, ook als de app twijfelt
    current = null;
    el('scanResult').hidden = true;
    el('added').hidden = true;
    guess = true;
    watch();
    return;
  }
  button.disabled = true;
  try {
    say('Camera starten…');
    await startCamera();
    if (!stream) return;
    button.textContent = 'Toon beste gok';
    current = null;
    el('scanResult').hidden = true;
    handled.clear();
    watch();
  } catch (error) {
    say(error.name === 'NotAllowedError' ? 'Geen toestemming voor de camera.' : 'Mislukt: ' + (error.message || error));
  } finally { button.disabled = false; }
};
function showResult(result) {
  current = result;
  guess = false;
  el('added').hidden = true;
  const totals = collection.totals();
  el('scanCards').replaceChildren(...result.cards.map((card, i) => {
    const node = tile(card, totals.get(card.id) ?? 0, true, () => finishScan(card, i + 1));
    if (i === 0) node.classList.add('best');
    addPrice(node, card);
    return node;
  }));
  el('scanResult').hidden = false;
  say(!result.sure ? 'Ik twijfel. Dit zijn de beste gokken.' : result.cards.length > 1 ? 'Gevonden! Deze lijken veel op elkaar: kijk naar het nummer onderaan de kaart.' : 'Gevonden! Tik op de kaart om hem toe te voegen.');
  el('scanResult').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
async function finishScan(card, place) {
  if (!current) return;
  const result = current;
  current = null;
  handled = new Set(result.cards.map(c => c.id));
  const picked = el('scanCards').children[place - 1];
  if (card && picked) catchCard(picked.querySelector('.face'), card.image);
  el('scanResult').hidden = true;
  log.push({ card: card ? `${card.name} ${card.localId} (${card.set})` : null, place, sure: result.sure, ms: result.ms,
             seen: result.cards.slice(0, 3).map(c => `${c.name} ${c.id} ${c.look.toFixed(2)}`).join(', ') });
  log = log.slice(-200);
  remember('scanlog', JSON.stringify(log));
  drawLog();
  if (!card) { say('Genoteerd als niet herkend. Leg de volgende kaart klaar.'); return; }
  try {
    const variant = (await getVariants(card.id))[0];
    const isNew = !collection.totals().has(card.id);
    const count = await collection.setCount(card, variant, collection.count(card.id, variant) + 1);
    const price = priceOf(await getCard(card.id).catch(() => null), variant);
    lastAdded = card;
    if (isNew) checkComplete(card);
    el('addedText').textContent = `${isNew ? 'Nieuw! ' : ''}${card.name} toegevoegd als ${VARIANTS[variant].toLowerCase()}${count > 1 ? ` (${count}x)` : ''}. ${price ? 'Waarde: ' + euro(price.value) : 'Prijs onbekend'}`;
    el('added').hidden = false;
    say('Leg de volgende kaart klaar.');
    el('stage').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch { say('Opslaan is niet gelukt. De kaart staat niet in het album.'); }
}
el('scanNone').onclick = () => finishScan(null, 0);
el('addedEdit').onclick = () => { if (lastAdded) openSheet(lastAdded); };
el('zoom').value = recall('zoom') || '1.5';
const applyZoom = () => { el('video').style.transform = `scale(${el('zoom').value})`; };
el('zoom').oninput = () => { applyZoom(); remember('zoom', el('zoom').value); };
applyZoom();

const lineFor = e => `${e.card ? (e.place === 1 ? 'Goed' : 'Keuze ' + e.place) : 'Niet herkend'}: ${e.card ?? '-'} | ${e.sure ? 'zeker' : 'gok'} | gezien: ${e.seen} | ${(e.ms / 1000).toFixed(1)} s`;
function drawLog() {
  const good = log.filter(e => e.place === 1).length, listed = log.filter(e => e.place > 1).length;
  el('score').textContent = log.length ? `${good} van ${log.length} direct goed${listed ? `, ${listed} via keuze` : ''}` : 'nog geen scans';
  el('log').replaceChildren(...log.map(e => make('li', {}, lineFor(e))).reverse());
}
el('logCopy').onclick = async () => {
  try {
    await navigator.clipboard.writeText([el('score').textContent, ...log.map(lineFor)].join('\n'));
    toast('Uitslag gekopieerd.');
  } catch { toast('Kopiëren lukte niet. Maak een schermafbeelding.'); }
};
el('photoShare').onclick = () => {
  if (!lastPhoto) { toast('Er is nog geen foto. Start eerst de camera.'); return; }
  lastPhoto.toBlob(async blob => {
    const file = new File([blob], 'scan.png', { type: 'image/png' });
    try { await navigator.share({ files: [file] }); }
    catch (error) { if (error.name !== 'AbortError') toast('Delen is niet gelukt.'); }
  });
};
el('logClear').onclick = () => {
  if (!confirm('De scanuitslag wissen? Je album blijft staan.')) return;
  log = [];
  remember('scanlog', '[]');
  drawLog();
};

/* ---------- Back-up ---------- */
function drawBackupInfo() {
  const saved = +recall('lastBackup');
  const { status, time } = syncState, waiting = [...collection.entries.values()].filter(e => !e.synced).length;
  const where = {
    ok: 'De collectie staat ook op je eigen server' + (time ? `, bijgewerkt om ${new Date(time).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}. ` : '. '),
    offline: `Je server is nu niet bereikbaar. ${waiting ? plural(waiting, 'wijziging wacht', 'wijzigingen wachten') + ' op verbinding. ' : ''}`,
    login: 'Je moet opnieuw inloggen om je album bij te werken op de server. ',
    error: 'Bijwerken op de server is niet gelukt. De app probeert het later opnieuw. '
  }[status] ?? (status === 'none' ? 'De collectie staat alleen op dit toestel. ' : '');
  el('syncLogin').hidden = status !== 'login';
  el('backupInfo').textContent = where +
    (saved ? 'Laatste back-up: ' + new Date(saved).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }) + '.' : 'Er is nog geen back-up.');
}
el('backupSave').onclick = async () => {
  if (!collection.active().length) { toast('Het album is nog leeg.'); return; }
  const name = `kaartalbum-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([JSON.stringify(collection.export())], name, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
    } else {
      const url = URL.createObjectURL(file);
      make('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    remember('lastBackup', Date.now());
    drawBackupInfo();
  } catch (error) {
    if (error.name !== 'AbortError') toast('Back-up maken is niet gelukt.');
  }
};
// Een gewone paginawissel, zodat Cloudflare het inlogscherm kan tonen.
el('syncLogin').onclick = () => { location.href = 'api/login'; };
el('backupLoad').onclick = () => el('backupFile').click();
el('backupFile').onchange = async () => {
  const file = el('backupFile').files[0];
  el('backupFile').value = '';
  if (!file) return;
  try {
    const backup = collection.readBackup(await file.text()), { cards } = backup;
    const now = collection.active().length;
    if (now && !confirm(`Je huidige album (${plural(now, 'regel', 'regels')}) wordt vervangen door de back-up (${plural(cards.length, 'regel', 'regels')}). Doorgaan?`)) return;
    await collection.replaceAll(backup);
    toast('Back-up teruggezet.');
    draw();
  } catch (error) { toast(error.message || 'Terugzetten is niet gelukt.'); }
};

/* ---------- Start ---------- */
for (const button of document.querySelectorAll('[data-go]')) button.onclick = () => go(button.dataset.go);
for (const chip of document.querySelectorAll('[data-filter]')) chip.onclick = () => { filter = chip.dataset.filter; draw(); };
el('setBack').onclick = () => go(setFrom);
el('setFilter').oninput = () => draw();
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });

(async () => {
  drawLog();
  setupTilt();
  try {
    await collection.load();
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    toast('Opslag is niet beschikbaar. Gebruik geen privévenster.');
  }
  // Bij traag internet niet blijven wachten: het album vult zich dan vanzelf.
  Promise.all([Promise.race([go('album'), wait(4000)]), wait(1000)]).then(hideSplash);
  scheduleSync(300);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js?v=7').catch(() => {});
})();
