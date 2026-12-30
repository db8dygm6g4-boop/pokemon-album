'use strict';
// Waarde van kaarten op basis van Cardmarket-prijzen (via TCGdex, dagelijks bijgewerkt).

const euroFormat = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const euro = amount => euroFormat.format(amount);
const shortDate = date => new Date(date + 'T12:00').toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' });

// Prijs per stuk: { value, change } of null als er geen passende prijs is.
function priceOf(card, variant) {
  const market = card?.pricing?.cardmarket;
  if (!market || market.unit !== 'EUR' || variant === 'firstEdition' || variant === 'wPromo') return null;
  // Cardmarket heeft per kaart een gewone en een glimmende prijs. Bestaat een kaart alleen als holo,
  // dan staat die prijs in de gewone velden.
  const foil = variant === 'reverse' || (variant === 'holo' && card.variants?.normal);
  const read = name => { const v = market[name + (foil ? '-holo' : '')]; return Number.isFinite(v) && v > 0 ? v : null; };
  const month = read('avg30'), week = read('avg7');
  const value = month ?? week ?? read('avg') ?? read('trend');
  return value === null ? null : { value, change: month !== null && week !== null ? week - month : null };
}

// Pijl met percentage. Kleine verschillen zeggen niets en blijven weg.
function changeMark(price) {
  if (!price || price.change === null) return null;
  const percent = Math.round(price.change / price.value * 100);
  if (Math.abs(percent) < 5 || Math.abs(price.change) < 0.05) return null;
  const up = percent > 0, mark = make('span', { className: up ? 'up' : 'down' }, make('i', {}, up ? '▲' : '▼'), ` ${Math.abs(percent)}%`);
  mark.setAttribute('aria-label', `${Math.abs(percent)} procent ${up ? 'gestegen' : 'gedaald'}`);
  return mark;
}
async function addPrice(node, card) {
  const label = node.appendChild(make('span', { className: 'label' }, '…'));
  try {
    const variant = (await getVariants(card.id))[0], price = priceOf(await getCard(card.id), variant);
    label.replaceChildren(price ? euro(price.value) : 'Prijs onbekend');
  } catch { label.textContent = 'Prijs onbekend'; }
}

/* ---------- Alle prijzen ophalen ---------- */
async function loadValues(onProgress) {
  const entries = collection.active(), ids = [...new Set(entries.map(e => e.cardId))], cards = new Map();
  let done = 0, complete = true;
  const queue = [...ids];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const id = queue.shift();
      try {
        cards.set(id, await getCard(id));
        if (Date.now() - pending.get(`${API}/cards/${encodeURIComponent(id)}`).time > DAY) complete = false;
      } catch { complete = false; }
      onProgress(++done, ids.length);
    }
  }));
  const rows = entries.map(entry => {
    const card = cards.get(entry.cardId), price = priceOf(card, entry.variant);
    return { entry, card, price, total: price ? price.value * entry.count : 0 };
  });
  return { rows, complete };
}
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ---------- Scherm ---------- */
async function drawValue(stale) {
  const status = el('valueStatus'), body = el('valueBody');
  if (!collection.active().length) {
    status.textContent = '';
    body.replaceChildren(make('p', { className: 'empty' }, 'Het album is nog leeg. Voeg kaarten toe om hun waarde te zien.'));
    return;
  }
  if (!body.children.length) status.replaceChildren(loading('Prijzen ophalen…'));
  const { rows, complete } = await loadValues((done, all) => { if (!stale() && all > 20 && done % 10 === 0) status.replaceChildren(loading(`Prijzen ophalen… ${done} van ${all}`)); });
  if (stale()) return;

  const priced = rows.filter(r => r.price), total = priced.reduce((sum, r) => sum + r.total, 0);
  const count = list => list.reduce((sum, r) => sum + r.entry.count, 0);
  // Alleen een volledige meting bewaren, anders lijkt de waarde gezakt terwijl er prijzen ontbreken.
  if (complete) {
    await collection.saveDay({ date: today(), total: Math.round(total * 100) / 100, cards: count(rows),
      prices: Object.fromEntries(priced.map(r => [r.entry.key, r.price.value])) }).catch(() => {});
    if (stale()) return;
  }
  const missing = count(rows) - count(priced);
  status.textContent = (complete ? '' : 'Niet alle prijzen konden worden bijgewerkt. ') +
    `Schatting van ${plural(count(priced), 'kaart', 'kaarten')}${missing ? `, ${missing} zonder prijs` : ''}.`;

  const moving = priced.filter(r => r.price.change !== null);
  const shift = moving.reduce((sum, r) => sum + r.price.change * r.entry.count, 0);
  const parts = [make('div', { className: 'total' }, euro(total))];
  if (Math.abs(shift) >= 0.01) {
    parts.push(make('p', { className: shift > 0 ? 'up' : 'down' }, make('i', {}, shift > 0 ? '▲' : '▼'), ` ${euro(Math.abs(shift))} ${shift > 0 ? 'boven' : 'onder'} het maandgemiddelde`));
  }
  parts.push(...historyParts());

  // Alleen noemenswaardige verschillen: minstens 10% en 25 cent per kaart.
  const notable = moving.filter(r => Math.abs(r.price.change) >= 0.25 && Math.abs(r.price.change / r.price.value) >= 0.1);
  const byChange = notable.sort((a, b) => b.price.change - a.price.change);
  const list = (title, items, none) => [make('h2', {}, title), ...(items.length ? items.map(valueRow) : [make('p', { className: 'soft' }, none)])];
  parts.push(...list('Gestegen', byChange.filter(r => r.price.change > 0).slice(0, 5), 'Geen opvallende stijgers.'));
  parts.push(...list('Gedaald', byChange.filter(r => r.price.change < 0).reverse().slice(0, 5), 'Geen opvallende dalers.'));
  parts.push(...list('Meest waardevol', [...priced].sort((a, b) => b.price.value - a.price.value).slice(0, 10), 'Nog geen prijzen gevonden.'));

  const sets = new Map();
  for (const r of priced) sets.set(r.card.set.name, (sets.get(r.card.set.name) ?? 0) + r.total);
  const ranked = [...sets].sort((a, b) => b[1] - a[1]);
  if (ranked.length > 1) {
    parts.push(make('h2', {}, 'Waarde per serie'), ...ranked.map(([name, sum]) => make('div', { className: 'setvalue' },
      make('span', { className: 'line' }, make('span', {}, name), make('span', {}, euro(sum))), bar(sum / ranked[0][1]))));
  }
  body.replaceChildren(...parts);
  if (el('view-value').classList.contains('enter')) countUp(parts[0], total, euro);
}

function valueRow({ entry, card, price }) {
  const image = card.image ? cardImage(card.image) : null;
  const button = make('button', { type: 'button', className: 'prow' },
    image ? makeImage(image) : make('span', { className: 'noimg' }),
    make('span', {}, make('span', { className: 'name' }, card.name),
      make('span', { className: 'soft' }, `${card.set.name} ${card.localId}, ${VARIANTS[entry.variant].toLowerCase()}${entry.count > 1 ? `, ${entry.count}x` : ''}`)),
    make('span', { className: 'amount' }, euro(price.value), make('span', { className: 'soft' }, changeMark(price))));
  button.onclick = () => openSheet({ id: card.id, setId: entry.setId, name: card.name, localId: card.localId, set: card.set.name, image });
  return button;
}

/* ---------- Verloop ---------- */
function historyParts() {
  const days = collection.history;
  const title = make('h2', {}, 'Verloop van de totale waarde');
  if (days.length < 2) return [title, make('p', { className: 'soft' }, 'De eerste meting is bewaard. Open dit scherm op een andere dag en het verloop verschijnt hier.')];
  const read = make('p', { className: 'soft' });
  const table = make('table', {}, make('tr', {}, make('th', {}, 'Dag'), make('th', {}, 'Kaarten'), make('th', {}, 'Waarde')),
    ...[...days].reverse().slice(0, 60).map(d => make('tr', {}, make('td', {}, shortDate(d.date)), make('td', {}, String(d.cards)), make('td', {}, euro(d.total)))));
  return [title, read, historyChart(days, day => { read.textContent = `${shortDate(day.date)}: ${euro(day.total)}, ${plural(day.cards, 'kaart', 'kaarten')}`; }),
    make('p', { className: 'soft' }, 'De waarde stijgt ook als je kaarten toevoegt.'),
    make('details', {}, make('summary', {}, 'Bekijk als tabel'), table)];
}
function historyChart(days, onSelect) {
  const W = 360, H = 170, left = 66, right = 10, top = 12, bottom = 24;
  const svg = (tag, attrs, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const name in attrs) node.setAttribute(name, attrs[name]);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const time = d => Date.parse(d.date + 'T12:00'), t0 = time(days[0]), t1 = time(days.at(-1));
  const values = days.map(d => d.total), low = Math.min(...values), high = Math.max(...values), room = (high - low) * 0.1 || Math.max(high * 0.1, 1);
  const min = Math.max(0, low - room), max = high + room;
  const x = d => left + (time(d) - t0) / (t1 - t0) * (W - left - right), y = v => top + (max - v) / (max - min) * (H - top - bottom);
  const last = days.at(-1);
  const chart = svg('svg', { id: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': `Lijngrafiek van de totale waarde: ${euro(days[0].total)} op ${shortDate(days[0].date)}, ${euro(last.total)} op ${shortDate(last.date)}` });
  for (const v of low === high ? [high] : [high, low]) {
    chart.append(svg('line', { class: 'grid-line', x1: left, x2: W - right, y1: y(v), y2: y(v) }), svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, euro(v)));
  }
  chart.append(svg('text', { x: left, y: H - 6 }, shortDate(days[0].date)), svg('text', { x: W - right, y: H - 6, 'text-anchor': 'end' }, shortDate(last.date)));
  const cross = svg('line', { class: 'cross', y1: top, y2: H - bottom }), dot = svg('circle', { class: 'dot', r: 5 });
  chart.append(cross, svg('polyline', { class: 'series', pathLength: 1, points: days.map(d => `${x(d)},${y(d.total)}`).join(' ') }), dot);
  const select = day => {
    cross.setAttribute('x1', x(day)); cross.setAttribute('x2', x(day));
    dot.setAttribute('cx', x(day)); dot.setAttribute('cy', y(day.total));
    onSelect(day);
  };
  const point = event => {
    const box = chart.getBoundingClientRect(), at = (event.clientX - box.left) / box.width * W;
    select(days.reduce((best, d) => Math.abs(x(d) - at) < Math.abs(x(best) - at) ? d : best));
  };
  chart.onpointermove = point;
  chart.onpointerdown = point;
  select(last);
  return chart;
}
