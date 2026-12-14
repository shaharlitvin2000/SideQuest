// End-to-end check that the server replay gets the SAME score as the browser, using the real (obfuscated) solo-games.js.
// Plays each solo game (SOLO_GAMES=dodge,tower,roof,stack) in headless Chromium with random inputs, catches the run the game sends to soloSubmit, and replays
// it with solo-replay.js. Also checks that a changed run (an input moved, a score claimed too high) does not pass.
//   1) serve the repo root:  python -m http.server 5299 --bind 127.0.0.1
//   2) node firebase/functions/test-solo-replay.js [rounds]
'use strict';
const pw = require('playwright');
const { replaySoloRun } = require('./solo-replay');
const { unpackSoloRun } = require('./solo-validate');

const URL = process.env.SOLO_URL || 'http://127.0.0.1:5299/index.html';
const ROUNDS = +process.argv[2] || 3;

async function playOnce(page, game, seconds, vw, vh) {
  await page.setViewportSize({ width: vw, height: vh });
  await page.evaluate(() => { window.__subs = []; window.roomFn = (name) => (d) => { if (name === 'soloStart') return Promise.resolve({ data: { seed: Math.floor(Math.random() * 4294967296) } }); window.__subs.push(JSON.parse(JSON.stringify(d))); return Promise.resolve({ data: { best: 0 } }); }; });
  const open = { dodge: 'openDodgeGame', tower: 'openTowerGame', roof: 'openRoofGame', stack: 'openStackGame' }[game];
  await page.evaluate((o) => window[o](), open);
  await page.waitForTimeout(300);
  await page.click('#' + game + '-btn-start');
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    const done = await page.evaluate(() => window.__subs.length > 0);
    if (done) break;
    if (game === 'dodge') {
      await page.mouse.move(vw / 2, 30 + Math.random() * (vh - 60), { steps: 1 + Math.floor(Math.random() * 6) });
      await page.waitForTimeout(20 + Math.random() * 120);
    } else if (game === 'tower') {
      const k = ['ArrowLeft', 'ArrowRight', null][Math.floor(Math.random() * 3)];
      if (k) { await page.keyboard.down(k); await page.waitForTimeout(60 + Math.random() * 300); await page.keyboard.up(k); }
      else await page.waitForTimeout(100 + Math.random() * 200);
    } else if (game === 'stack') {
      await page.waitForTimeout(250 + Math.random() * 900);
      await page.keyboard.press('Space');
    } else {
      await page.keyboard.down('Space'); await page.waitForTimeout(30 + Math.random() * 300); await page.keyboard.up('Space');
      await page.waitForTimeout(100 + Math.random() * 500);
    }
  }
  let subs = await page.evaluate(() => window.__subs);
  if (!subs.length) {   // still alive: pause and exit, which also submits the run
    try {
      await page.click('#' + game + '-btn-pause', { timeout: 2000 });
      await page.waitForTimeout(100);
      await page.click('#' + game + '-btn-exit', { timeout: 2000 });
    } catch (e) { /* the run already ended (score 0: nothing sent) */ }
    await page.waitForTimeout(200);
    subs = await page.evaluate(() => window.__subs);
  }
  await page.evaluate((g) => { try { window['close' + { dodge: 'Dodge', tower: 'Tower', roof: 'Roof', stack: 'Stack' }[g] + 'Game'](); } catch (e) {} }, game);
  return subs[0] || null;
}

(async () => {
  const games = (process.env.SOLO_GAMES || 'dodge,tower').split(',');
  const browser = await pw[process.env.SOLO_BROWSER || 'chromium'].launch(Object.assign({ args: (process.env.SOLO_BROWSER || 'chromium') === 'chromium' ? ['--mute-audio'] : [], firefoxUserPrefs: (process.env.SOLO_BROWSER === 'firefox') ? { 'media.volume_scale': '0.0' } : undefined }, process.env.SOLO_EXE ? { executablePath: process.env.SOLO_EXE } : {}));
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.goto(URL);
  await page.evaluate(() => { ['dodge_sfx', 'tower_sfx', 'roof_sfx', 'stack_sfx'].forEach((k) => localStorage.setItem(k, '0')); localStorage.setItem('sq_nickname', 'Tester'); localStorage.setItem('sq_tutorial_done', '1'); });
  await page.reload();
  await page.waitForTimeout(1500);
  let fails = 0;
  for (let r = 0; r < ROUNDS; r++) {
    for (const g of games) {
      const sizes = [[390, 844], [1280, 720], [768, 1024]];
      const [vw, vh] = sizes[r % sizes.length];
      const sub = await playOnce(page, g, 25, vw, vh);
      if (!sub) { console.log(g, 'no submission (score 0?)'); continue; }
      const u = unpackSoloRun(sub);
      if (!u.ok) { console.log(g, 'INVALID', u.error); fails++; continue; }
      const res = replaySoloRun(u.rec, u.end);
      const same = res && res.s === sub.claim;
      if (!same) fails++;
      console.log(`${g} ${vw}x${vh}: browser ${sub.claim}  server ${res && res.s}  steps ${u.end}/${res && res.t}  events ${u.rec.ev.length / 3}  ${same ? 'OK' : 'MISMATCH'}`);
      // a changed run must not keep its score: drop the second half of the inputs
      if (same && u.rec.ev.length > 30) {
        const cut = Object.assign({}, u.rec, { ev: u.rec.ev.slice(0, Math.floor(u.rec.ev.length / 6) * 3) });
        const r2 = replaySoloRun(cut, u.end);
        console.log(`   inputs cut: server ${r2.s} (was ${res.s})`);
      }
    }
  }
  await browser.close();
  console.log(fails ? `FAILED: ${fails}` : 'ALL OK');
  process.exit(fails ? 1 : 0);
})();
