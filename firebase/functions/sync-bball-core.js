// sync-bball-core: keeps firebase/functions/bball-core.js a VERBATIM copy of games/bball-core.js (same convention as sync-dig-core.js).
//
// Why: finishBballGame must replay a Hoops match with exactly the simulation the clients run (BballCore.resolveMatch), but the deployed
// functions folder cannot require files outside itself (../../games is not uploaded). So the file is copied in, byte for byte.
//
//   node firebase/functions/sync-bball-core.js           copy games/bball-core.js -> firebase/functions/bball-core.js
//   node firebase/functions/sync-bball-core.js --check   exit 1 if the copy differs (test-bball-core.js and test-bball-finish.js check it too)
//
// RUN THE SYNC BEFORE EVERY `firebase deploy --only functions` (and commit the copy), or the server will judge by a stale simulation.
// Never edit firebase/functions/bball-core.js by hand.
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', '..', 'games', 'bball-core.js');
const DST = path.join(__dirname, 'bball-core.js');

function same() {
  if (!fs.existsSync(DST)) return false;
  return Buffer.compare(fs.readFileSync(SRC), fs.readFileSync(DST)) === 0;
}
module.exports = { SRC, DST, same };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const ok = same();
    console.log(ok ? 'bball-core copy OK (identical to games/bball-core.js)' : 'bball-core copy DIFFERS from games/bball-core.js: run node firebase/functions/sync-bball-core.js');
    process.exit(ok ? 0 : 1);
  }
  fs.copyFileSync(SRC, DST);
  console.log('copied ' + SRC + ' -> ' + DST);
}
