'use strict';
// Herkent een kaart aan het hele plaatje: een korte "vingerafdruk" wordt vergeleken met die van alle bekende kaarten.

const GW = 32, GH = 44, INSET = 0.035; // de rand telt niet mee: daar zitten vingers, hoesjes en ronde hoeken
const BANDS = [[10, 13], [6, 8], [6, 8]]; // aantal golven per kleurkanaal (licht, rood-groen, blauw-geel)
const DIMS = BANDS.reduce((n, [u, v]) => n + u * v - 1, 0);
const cosines = (count, size) => Array.from({ length: count }, (_, k) =>
  Float32Array.from({ length: size }, (_, i) => Math.cos(Math.PI * k * (i + 0.5) / size)));
const COS_X = cosines(10, GW), COS_Y = cosines(13, GH);
const planes = [0, 1, 2].map(() => new Float32Array(GW * GH)), rowsum = new Float32Array(GH);

// Leest de kaart uit een foto. quad: vier hoeken [x, y] vanaf linksboven, met de klok mee. bytes: 3 of 4 per beeldpunt.
function describe(data, width, height, bytes, quad) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
  // Van een rechte kaart naar de scheve vierhoek in de foto.
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  const span = 1 - 2 * INSET, maxX = width - 1.001, maxY = height - 1.001, line = width * bytes;
  for (let gy = 0, cell = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++, cell++) {
    let red = 0, green = 0, blue = 0;
    for (let s = 0; s < 4; s++) {
      const u = INSET + span * (gx + (s & 1 ? 0.75 : 0.25)) / GW, v = INSET + span * (gy + (s & 2 ? 0.75 : 0.25)) / GH;
      const w = g * u + h * v + 1;
      const x = Math.max(0, Math.min(maxX, (a * u + b * v + x0) / w - 0.5)), y = Math.max(0, Math.min(maxY, (d * u + e * v + y0) / w - 0.5));
      const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, at = (iy * width + ix) * bytes;
      const p = (1 - fx) * (1 - fy), q = fx * (1 - fy), r = (1 - fx) * fy, t = fx * fy;
      red += p * data[at] + q * data[at + bytes] + r * data[at + line] + t * data[at + line + bytes];
      green += p * data[at + 1] + q * data[at + bytes + 1] + r * data[at + line + 1] + t * data[at + line + bytes + 1];
      blue += p * data[at + 2] + q * data[at + bytes + 2] + r * data[at + line + 2] + t * data[at + line + bytes + 2];
    }
    planes[0][cell] = 0.3 * red + 0.59 * green + 0.11 * blue;
    planes[1][cell] = red - green;
    planes[2][cell] = blue - (red + green) / 2;
  }
  const out = new Float32Array(DIMS);
  let n = 0, light = 0;
  BANDS.forEach(([us, vs], c) => {
    const plane = planes[c];
    for (let u = 0; u < us; u++) {
      for (let y = 0; y < GH; y++) { let sum = 0; for (let x = 0; x < GW; x++) sum += plane[y * GW + x] * COS_X[u][x]; rowsum[y] = sum; }
      for (let v = 0; v < vs; v++) {
        if (!u && !v) continue; // gemiddelde helderheid en kleurzweem tellen niet mee
        let sum = 0;
        for (let y = 0; y < GH; y++) sum += rowsum[y] * COS_Y[v][y];
        out[n++] = sum;
        if (!c) light += sum * sum;
      }
    }
  });
  light = 1 / Math.sqrt(light || 1);
  for (let i = 0; i < DIMS; i++) out[i] *= light;
  return out;
}
// Weegt de golven zodat kenmerkende verschillen zwaarder tellen, en maakt de lengte 1.
function normalise(raw, { mean, weight }) {
  let sum = 0;
  for (let i = 0; i < DIMS; i++) { raw[i] = (raw[i] - mean[i]) * weight[i]; sum += raw[i] * raw[i]; }
  sum = 1 / Math.sqrt(sum || 1);
  for (let i = 0; i < DIMS; i++) raw[i] *= sum;
  return raw;
}
function likeness(look, vectors, row) {
  let sum = 0;
  for (let i = 0, at = row * DIMS; i < DIMS; i++) sum += look[i] * vectors[at + i];
  return sum;
}

/* ---------- Stand van de kaart ---------- */
// pose: [x, y, grootte, draaiing, breedte, schuin, perspectief x, perspectief y], alles rond het midden van het kader.
const START = [0, 0, 1, 0, 0, 0, 0, 0], STEP = [0.03, 0.03, 0.03, 0.035, 0.02, 0.025, 0.03, 0.03];
function toQuad(pose, frame) {
  const [x, y, size, turn, wide, skew, px, py] = pose, cos = Math.cos(turn), sin = Math.sin(turn);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([cx, cy]) => {
    const w = 1 + px * cx + py * cy;
    const ax = (cx * (1 + wide) + skew * cy) * frame.w / 2 * size / w, ay = cy * (1 - wide) * frame.h / 2 * size / w;
    return [frame.x + x * frame.w + ax * cos - ay * sin, frame.y + y * frame.h + ax * sin + ay * cos];
  });
}
const COARSE = [];
for (const size of [0.8, 0.9, 1, 1.1]) for (const turn of [-0.07, 0, 0.07]) for (const y of [-0.06, 0, 0.06]) for (const x of [-0.07, 0, 0.07]) {
  COARSE.push([x, y, size, turn, 0, 0, 0, 0]);
}

// photo: { data, width, height } (RGBA) met frame: { x, y, w, h } = verwachte plek van de kaart, x en y zijn het midden.
function matchCard(photo, frame, index, { keep = 24, rounds = 4 } = {}) {
  const look = pose => normalise(describe(photo.data, photo.width, photo.height, 4, toQuad(pose, frame)), index);
  const best = new Float32Array(index.count).fill(-1), from = new Uint16Array(index.count);
  COARSE.forEach((pose, p) => {
    const seen = look(pose);
    for (let row = 0; row < index.count; row++) {
      const score = likeness(seen, index.vectors, row);
      if (score > best[row]) { best[row] = score; from[row] = p; }
    }
  });
  const top = Array.from(best.keys()).sort((a, b) => best[b] - best[a]).slice(0, keep);
  // Schuif, draai en kantel per kandidaat tot de foto zo goed mogelijk past.
  const fitted = top.map(row => {
    let pose = COARSE[from[row]], score = best[row], step = 1;
    for (let round = 0; round < rounds; round++) {
      let moved = false;
      for (let i = 0; i < pose.length; i++) for (const sign of [1, -1]) {
        const next = pose.slice();
        next[i] += sign * step * STEP[i];
        const value = likeness(look(next), index.vectors, row);
        if (value > score) { score = value; pose = next; moved = true; break; }
      }
      if (!moved || round % 2) step /= 2;
    }
    return { row, score, pose };
  });
  return fitted.sort((a, b) => b.score - a.score);
}

/* ---------- Werkt in de achtergrond, zodat het scherm vloeiend blijft ---------- */
let index = null;
// cards.bin: lengte van de kop (4 bytes), kop met kaartnamen (JSON), daarna per kaart DIMS getallen van 1 byte.
async function openIndex(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Kaartenlijst (cards.bin) niet gevonden.');
  const buffer = await response.arrayBuffer(), size = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
  const bytes = new Int8Array(buffer, 4 + size);
  if (head.dims !== DIMS || bytes.length !== head.cards.length * DIMS) throw new Error('Kaartenlijst (cards.bin) past niet bij deze versie.');
  index = {
    mean: head.mean, weight: head.weight, count: head.cards.length, vectors: Float32Array.from(bytes, v => v / 254),
    cards: head.cards.map(([setId, localId, name]) => ({ id: `${setId}-${localId}`, setId, localId, name, set: head.sets[setId][0], image: `${head.sets[setId][1]}/${localId}/low.webp` }))
  };
}
function extend(cards, bytes) {
  const known = new Set(index.cards.map(c => c.id)), rows = cards.map((c, i) => i).filter(i => !known.has(cards[i].id));
  if (!rows.length) return;
  const vectors = new Float32Array((index.count + rows.length) * DIMS);
  vectors.set(index.vectors);
  rows.forEach((i, r) => { for (let d = 0; d < DIMS; d++) vectors[(index.count + r) * DIMS + d] = bytes[i * DIMS + d] / 254; });
  index = { ...index, count: index.count + rows.length, vectors, cards: [...index.cards, ...rows.map(i => cards[i])] };
}
// Maakt zelf vingerafdrukken van kaarten die na het maken van cards.bin zijn uitgekomen.
async function learn(cards) {
  const known = new Set(index.cards.map(c => c.id)), fresh = cards.filter(c => !known.has(c.id)), done = [], looks = [];
  const big = new OffscreenCanvas(128, 176), small = new OffscreenCanvas(64, 88);
  const a = big.getContext('2d'), b = small.getContext('2d', { willReadFrequently: true });
  a.imageSmoothingQuality = b.imageSmoothingQuality = 'high';
  for (const card of fresh) {
    try {
      const image = await createImageBitmap(await (await fetch(card.image)).blob());
      a.clearRect(0, 0, 128, 176); b.clearRect(0, 0, 64, 88);
      a.drawImage(image, 0, 0, 128, 176); b.drawImage(big, 0, 0, 64, 88);
      looks.push(normalise(describe(b.getImageData(0, 0, 64, 88).data, 64, 88, 4, [[0, 0], [64, 0], [64, 88], [0, 88]]), index));
      done.push(card);
    } catch { /* volgende keer opnieuw */ }
  }
  const bytes = new Int8Array(done.length * DIMS);
  looks.forEach((look, r) => { for (let d = 0; d < DIMS; d++) bytes[r * DIMS + d] = Math.max(-127, Math.min(127, Math.round(look[d] * 254))); });
  extend(done, bytes);
  return { cards: done, bytes };
}
function recognise(photo, frame) {
  const matches = matchCard(photo, frame, index).map(m => ({ ...index.cards[m.row], look: m.score }));
  const [best] = matches, other = matches.find(c => c.name !== best.name)?.look ?? 0;
  // Zeker: lijkt sterk, en duidelijk meer dan elke kaart met een andere naam. Beelden zonder kaart komen niet boven 0,68.
  return { sure: best.look >= 0.72 && best.look - other >= 0.08, cards: matches.slice(0, 9) };
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const jobs = { open: openIndex, extend, learn, recognise };
  self.onmessage = async ({ data: { id, job, args } }) => {
    try { self.postMessage({ id, result: await jobs[job](...args) }); }
    catch (error) { self.postMessage({ id, error: error.message }); }
  };
}