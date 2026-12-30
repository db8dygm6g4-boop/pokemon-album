'use strict';
// Visuele effecten. Alles staat uit als iOS op "Verminder beweging" staat.

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const TYPE_COLORS = {
  Grass: '#5fb54a', Fire: '#f0693a', Water: '#3f9be0', Lightning: '#f5c62c', Psychic: '#a567c6', Fighting: '#c4703c',
  Darkness: '#4b5a73', Metal: '#8f9ca6', Fairy: '#e77fb3', Dragon: '#b79a32', Colorless: '#b4aea2'
};
const PARTY = ['#f5c62c', '#5dcaa5', '#3f9be0', '#f0693a', '#e77fb3', '#a567c6'];

/* ---------- Kantelende kaart ---------- */
function setupTilt() {
  const card = el('card3d');
  const tilt = event => {
    if (calm()) return;
    const box = el('cardStage').getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), y = Math.max(0, Math.min(1, (event.clientY - box.top) / box.height));
    card.classList.add('held');
    card.style.setProperty('--ry', `${(x - 0.5) * 34}deg`);
    card.style.setProperty('--rx', `${(0.5 - y) * 26}deg`);
    card.style.setProperty('--mx', `${x * 100}%`);
    card.style.setProperty('--my', `${y * 100}%`);
  };
  const release = () => {
    card.classList.remove('held');
    for (const name of ['--rx', '--ry', '--mx', '--my']) card.style.removeProperty(name);
  };
  card.onpointerdown = event => { card.setPointerCapture(event.pointerId); tilt(event); };
  card.onpointermove = event => { if (event.pointerType === 'mouse' || card.hasPointerCapture(event.pointerId)) tilt(event); };
  card.onpointerup = card.onpointercancel = card.onpointerleave = release;
}
// Geeft de kaart een gloed in de kleur van het type, en een regenboogglans als hij glimt.
function dressCard(details, foil) {
  el('sheet').style.setProperty('--glow', TYPE_COLORS[details?.types?.[0]] ?? 'transparent');
  el('card3d').classList.toggle('foil', foil);
}

/* ---------- Sterren en confetti ---------- */
function particles(x, y, count, reach, party) {
  if (calm()) return;
  // Een open venster ligt boven alles, dus dan moeten de sterren daarin.
  const layer = el('sheet').open ? el('sheet') : document.body;
  for (let i = 0; i < count; i++) {
    const bit = make('span', { className: party && i % 2 ? 'bit paper' : 'bit star' });
    bit.setAttribute('aria-hidden', 'true');
    bit.style.cssText = `left:${x}px;top:${y}px;background:${party ? PARTY[i % PARTY.length] : i % 3 ? '#f5c62c' : '#fff3b8'}`;
    layer.append(bit);
    const angle = Math.random() * Math.PI * 2, far = reach * (0.4 + Math.random() * 0.6);
    const dx = Math.cos(angle) * far, dy = Math.sin(angle) * far, size = 0.6 + Math.random() * 0.9, turn = Math.random() * 720 - 360;
    bit.animate([
      { transform: 'translate(-50%, -50%) scale(0)', opacity: 1 },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(${size}) rotate(${turn / 2}deg)`, opacity: 1, offset: 0.45 },
      { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${dy + (party ? 260 : 70)}px)) scale(${size * 0.4}) rotate(${turn}deg)`, opacity: 0 }
    ], { duration: (party ? 1700 : 850) + Math.random() * 400, easing: 'cubic-bezier(.15,.7,.4,1)' }).finished.catch(() => {}).then(() => bit.remove());
  }
}
function sparkle(node, count = 18, reach = 110) {
  const box = node.getBoundingClientRect();
  particles(box.left + box.width / 2, box.top + box.height / 2, count, reach, false);
}
// De gescande kaart verdwijnt in de bal, die daarna wiebelt en openspat in sterren.
async function catchCard(node, image) {
  if (calm() || !image) return;
  const from = node.getBoundingClientRect(), x = innerWidth / 2, y = innerHeight * 0.45;
  const copy = makeImage(image), ball = make('div', { className: 'catcher' });
  copy.className = 'flying';
  copy.loading = 'eager';
  copy.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px`;
  ball.style.cssText = `left:${x}px;top:${y}px`;
  document.body.append(copy, ball);
  const dx = x - from.left - from.width / 2, dy = y - from.top - from.height / 2;
  try {
    ball.animate([{ transform: 'translateY(60vh) rotate(-540deg)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.7,.3,1)' });
    await copy.animate([
      { transform: 'none', opacity: 1 },
      { transform: 'translateY(-30px) scale(1.12) rotate(-5deg)', opacity: 1, offset: 0.45 },
      { transform: `translate(${dx}px, ${dy}px) scale(.05) rotate(20deg)`, opacity: 0.4 }
    ], { duration: 720, easing: 'ease-in-out', fill: 'forwards' }).finished;
    copy.remove();
    await ball.animate([
      { transform: 'scale(1.25)' }, { transform: 'none', offset: 0.15 },
      { transform: 'translateX(-8px) rotate(-20deg)', offset: 0.3 }, { transform: 'none', offset: 0.42 },
      { transform: 'translateX(8px) rotate(20deg)', offset: 0.57 }, { transform: 'none', offset: 0.7 }, { transform: 'none' }
    ], { duration: 900 }).finished;
    sparkle(ball, 22, 130);
    await ball.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 260, fill: 'forwards' }).finished;
  } catch { /* afgebroken: alleen opruimen */ } finally { copy.remove(); ball.remove(); }
}

/* ---------- Laadscherm ---------- */
async function hideSplash() {
  const splash = el('splash');
  if (!splash) return;
  playEnter();
  const timing = { duration: 420, easing: 'cubic-bezier(.5,0,.8,.4)', fill: 'forwards' };
  if (!calm()) {
    const [top, bottom] = splash.querySelectorAll('i');
    top.animate([{ transform: 'none' }, { transform: 'translateY(-60vh)' }], timing);
    bottom.animate([{ transform: 'none' }, { transform: 'translateY(60vh)' }], timing);
  }
  splash.style.pointerEvents = 'none';
  splash.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, delay: calm() ? 0 : 120 });
  await wait(600);
  splash.remove();
}

/* ---------- Klapper openen ---------- */
// De klapper komt naar voren, de kaft draait open en je kijkt naar de eerste bladzijde.
async function openBinder(button, setId) {
  if (document.querySelector('.opening')) return;
  if (calm()) { openSet(setId); return; }
  const cover = button.querySelector('.cover'), from = cover.getBoundingClientRect();
  const leaf = make('div', { className: 'leaf' }, ...Array.from({ length: 9 }, () => make('span')));
  const lid = make('div', { className: 'lid' }, cover.cloneNode(true), make('div', { className: 'inside' }, cover.querySelector('.plate').cloneNode(true)));
  const book = make('div', { className: 'book' }, leaf, lid), layer = make('div', { className: 'opening' }, book);
  layer.setAttribute('aria-hidden', 'true');
  book.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
  book.style.setProperty('--cover', button.style.getPropertyValue('--cover'));
  document.body.append(layer);
  // De plaatjes vullen de vakjes zodra ze er zijn; de beweging wacht daar niet op.
  getSet(setId).then(set => {
    const totals = collection.totals();
    splitSet(set).regular.slice(0, 9).forEach((c, i) => {
      if (!c.image) return;
      const image = makeImage(cardImage(c.image));
      image.loading = 'eager';
      leaf.children[i].classList.toggle('missing', !totals.has(c.id));
      leaf.children[i].append(image);
    });
  }).catch(() => {});
  // Opengeslagen is hij twee keer zo breed, met de rug in het midden.
  const scale = Math.min(innerWidth, 640) * 0.46 / from.width;
  const place = (x, y, s) => `translate(${x - from.left - from.width / 2}px, ${y - from.top - from.height / 2}px) scale(${s})`;
  const width = from.width * scale, middle = innerHeight * 0.45;
  const closed = place(innerWidth / 2, middle, scale), open = place(innerWidth / 2 + width / 2, middle, scale), near = place(innerWidth / 2, middle, scale * 2.6);
  const ease = 'cubic-bezier(.4,0,.2,1)';
  layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
  book.animate([{ transform: 'none' }, { transform: closed }], { duration: 360, easing: ease, fill: 'forwards' });
  await wait(320);
  lid.animate([{ transform: 'none' }, { transform: 'rotateY(-176deg)' }], { duration: 720, easing: ease, fill: 'forwards' });
  book.animate([{ transform: closed }, { transform: open }], { duration: 720, easing: ease, fill: 'forwards' });
  await wait(760);
  openSet(setId);
  book.animate([{ transform: open }, { transform: near }], { duration: 420, easing: 'ease-in', fill: 'forwards' });
  layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, delay: 120, fill: 'forwards' });
  await wait(430);
  layer.remove();
}
// Viert het als met deze kaart alle gewone kaarten van de serie binnen zijn.
async function checkComplete(card) {
  try {
    const set = await getSet(card.setId), { regular } = splitSet(set), totals = collection.totals();
    if (!regular.some(c => c.id === card.id) || !regular.every(c => totals.has(c.id))) return;
    toast(`Serie compleet: ${set.name}!`);
    for (let i = 0; i < 3; i++) setTimeout(() => particles(innerWidth * (0.25 + i * 0.25), innerHeight * 0.35, 30, 190, true), i * 260);
  } catch { /* zonder seriegegevens geen feestje */ }
}

/* ---------- Oplopend bedrag ---------- */
function countUp(node, target, format) {
  if (calm() || !(target > 0)) return;
  const start = performance.now(), length = 900;
  const step = now => {
    const t = Math.min(1, (now - start) / length);
    node.textContent = format(t === 1 ? target : target * (1 - (1 - t) ** 3));
    if (t < 1 && node.isConnected) requestAnimationFrame(step);
  };
  node.textContent = format(0);
  requestAnimationFrame(step);
}
