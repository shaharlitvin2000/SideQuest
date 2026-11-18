// sync-dig-core: keeps firebase/functions/dig-core.js a VERBATIM copy of games/dig-core.js.
//
// Why: finishDigGame must judge a Dig match with exactly the resolver the clients run (DigCore.resolveMatch), but the deployed
// functions folder cannot require files outside itself (../../games is not uploaded). So the file is copied in, byte for byte.
//
//   node firebase/functions/sync-dig-core.js           copy games/dig-core.js -> firebase/functions/dig-core.js
//   node firebase/functions/sync-dig-core.js --check   exit 1 if the copy differs (test-dig-resolver.js runs this check too)
//
// RUN THE SYNC BEFORE EVERY `firebase deploy --only functions` (and commit the copy), or the server will pay by a stale rule set.
// Never edit firebase/functions/dig-core.js by hand.
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', '..', 'games', 'dig-core.js');
const DST = path.join(__dirname, 'dig-core.js');

function same() {
  if (!fs.existsSync(DST)) return false;
  return Buffer.compare(fs.readFileSync(SRC), fs.readFileSync(DST)) === 0;
}
module.exports = { SRC, DST, same };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const ok = same();
    console.log(ok ? 'dig-core copy OK (identical to games/dig-core.js)' : 'dig-core copy DIFFERS from games/dig-core.js: run node firebase/functions/sync-dig-core.js');
    process.exit(ok ? 0 : 1);
  }
  fs.copyFileSync(SRC, DST);
  console.log('copied ' + SRC + ' -> ' + DST);
}
