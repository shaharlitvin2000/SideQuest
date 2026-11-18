// Unit test for pickRoomGameWinner -- the function that decides who actually gets paid when a
// room drawing game ends. Pure logic, so no emulator writes here; the env vars just let index.js
// load without reaching for real credentials.
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
process.env.GCLOUD_PROJECT = 'flasharena-f35b1';
process.env.FIREBASE_CONFIG = JSON.stringify({
  databaseURL: 'https://flasharena-f35b1-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'flasharena-f35b1'
});

const { pickRoomGameWinner } = require('./index.js');

let failures = 0;
function assert(cond, label) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + label);
  if (!cond) { failures++; process.exitCode = 1; }
}

function game(over) {
  return Object.assign({
    status: 'scoring',
    joined: { a: { name: 'Aviv', at: 100 }, b: { name: 'Bar', at: 200 }, c: { name: 'Gal', at: 300 } },
    drawings: { a: { url: 'u/a', at: 1000 }, b: { url: 'u/b', at: 1100 }, c: { url: 'u/c', at: 1200 } },
    scores: { a: 5, b: 9, c: 7 },
    removed: {}
  }, over);
}

const w1 = pickRoomGameWinner(game());
assert(w1 && w1.uid === 'b' && w1.score === 9, 'highest score wins');
assert(w1 && w1.name === 'Bar' && w1.url === 'u/b', 'winner carries their name and drawing');

// Tie -> earliest submission. c submitted at 1200, a at 1000, both scored 9.
const w2 = pickRoomGameWinner(game({ scores: { a: 9, b: 4, c: 9 } }));
assert(w2 && w2.uid === 'a', 'tie broken by who submitted FIRST');

const w3 = pickRoomGameWinner(game({ removed: { b: true } }));
assert(w3 && w3.uid === 'c', 'a player removed from the game cannot win even with the top score');

const w4 = pickRoomGameWinner(game({ drawings: { a: { url: 'u/a', at: 1000 }, c: { url: 'u/c', at: 1200 } } }));
assert(w4 && w4.uid === 'c', 'a player who never submitted cannot win even if scored');

const w5 = pickRoomGameWinner(game({ scores: { a: 5 } }));
assert(w5 && w5.uid === 'a', 'unscored players are skipped, the only scored one wins');

assert(pickRoomGameWinner(game({ scores: {} })) === null, 'nobody scored -> no winner, nobody paid');
assert(pickRoomGameWinner(game({ joined: {}, drawings: {}, scores: {} })) === null, 'empty game -> no winner');
assert(pickRoomGameWinner({}) === null, 'missing nodes -> no winner (no crash)');

// The replay guard: finishRoomGame nulls joined/drawings/scores after paying out, so a host who
// flips status back to 'scoring' and calls again computes nothing and pays nothing.
assert(pickRoomGameWinner({ status: 'scoring', winnerUid: 'b', winnerScore: 9 }) === null,
  'a consumed game (inputs wiped after payout) yields no second winner');

// Someone scored who was never in joined/ at all can't be paid.
assert(pickRoomGameWinner(game({ scores: { a: 5, zz: 10 } })).uid === 'a',
  'a score for a uid that never joined is ignored');

// Garbage score values must not beat a real one.
assert(pickRoomGameWinner(game({ scores: { a: 5, b: 'NaN', c: null } })).uid === 'a',
  'non-numeric scores are ignored');

console.log(failures ? ('Done — ' + failures + ' FAILURE(S).') : 'Done — all passed.');
process.exit(process.exitCode || 0);
