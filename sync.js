'use strict';
// Houdt de collectie op dit toestel gelijk met de eigen server. Zonder server (GitHub Pages) of
// zonder internet werkt het album gewoon door; wijzigingen gaan mee zodra het weer kan.

// 'none': geen server op dit adres, 'ok', 'offline', 'login': opnieuw inloggen nodig, 'error'
const syncState = { status: null, time: null };
let syncTimer, syncBusy = false, syncAgain = false;

function scheduleSync(delay = 1200) {
  if (syncState.status === 'none') return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, delay);
}
async function sync() {
  if (syncBusy) { syncAgain = true; return; }
  syncBusy = true;
  let more = false;
  try { more = await syncOnce(); }
  catch { syncState.status = 'error'; }
  finally { syncBusy = false; }
  if (view === 'album') drawBackupInfo();
  if (more || syncAgain) { syncAgain = false; scheduleSync(100); }
}
// Geeft true terug als er nog meer te versturen is.
async function syncOnce() {
  const known = (await dbRun('cache', 'readonly', s => s.get('sync-state')))?.data ?? { store: null, seq: 0 };
  const waiting = [...collection.entries.values()].filter(e => !e.synced), waitingDays = collection.history.filter(d => !d.synced);
  const cards = waiting.slice(0, 5000), days = waitingDays.slice(0, 30);
  let response;
  try {
    response = await fetch('api/sync', {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store: known.store, since: known.seq,
        cards: cards.map(({ cardId, setId, variant, count, updatedAt }) => ({ cardId, setId, variant, count, updatedAt })),
        history: days.map(({ date, total, cards, prices }) => ({ date, total, cards, prices })) })
    });
  } catch { syncState.status = 'offline'; return false; }
  // Is de inlog verlopen, dan stuurt Cloudflare door naar het inlogscherm.
  if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) { syncState.status = 'login'; return false; }
  if (response.status === 404 || response.status === 405) { syncState.status = 'none'; return false; }
  if (!response.ok) { syncState.status = 'error'; return false; }

  const data = await response.json();
  const changed = await collection.applyServer(data, cards, days);
  // Een andere database dan voorheen, bijvoorbeeld na een herstel: dan sturen we alles nog eens.
  const replaced = known.store !== null && known.store !== data.store;
  if (replaced) await collection.markUnsynced();
  await dbRun('cache', 'readwrite', s => s.put({ url: 'sync-state', data: { store: data.store, seq: data.seq }, time: Date.now() }));
  syncState.status = 'ok';
  syncState.time = Date.now();
  if (changed && view !== 'scan' && !el('sheet').open) draw();
  return replaced || waiting.length > cards.length || waitingDays.length > days.length;
}
addEventListener('online', () => scheduleSync(500));
document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(300); });
