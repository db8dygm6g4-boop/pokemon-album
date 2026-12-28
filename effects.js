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
  el('cardStage').style.setProperty('--glow', TYPE_COLORS[details?.types?.[0]] ?? 'transparent');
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
// Laat de gescande kaart naar het album vliegen.
function flyToAlbum(node, image) {
  if (calm() || !image) return;
  const from = node.getBoundingClientRect(), to = document.querySelector('nav [data-go=album]').getBoundingClientRect();
  const copy = makeImage(image);
  copy.className = 'flying';
  copy.loading = 'eager';
  copy.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px`;
  document.body.append(copy);
  const dx = to.left + to.width / 2 - from.left - from.width / 2, dy = to.top + 20 - from.top - from.width * 0.7;
  copy.animate([
    { transform: 'none', opacity: 1 },
    { transform: `translate(${dx * 0.3}px, ${Math.min(-60, dy * 0.2 - 60)}px) scale(1.15) rotate(-6deg)`, opacity: 1, offset: 0.4 },
    { transform: `translate(${dx}px, ${dy}px) scale(.12) rotate(14deg)`, opacity: 0.6 }
  ], { duration: 850, easing: 'cubic-bezier(.4,0,.3,1)' }).finished.catch(() => {}).then(() => {
    copy.remove();
    document.querySelector('nav [data-go=album] svg').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 350 });
  });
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
