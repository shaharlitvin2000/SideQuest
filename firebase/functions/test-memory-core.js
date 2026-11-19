// Unit test for the memory game rules (memoryApply / memoryWinner / memoryNewGame / memoryShuffle). Pure logic: no emulator,
// no network. The env vars just let index.js load without reaching for real credentials.
// MEM_INDEX lets a mutation run point at a modified copy of index.js (see the mutation procedure in the task report).
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
process.env.GCLOUD_PROJECT = 'flasharena-f35b1';
process.env.FIREBASE_CONFIG = JSON.stringify({
  databaseURL: 'https://flasharena-f35b1-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'flasharena-f35b1'
});

const { memoryApply, memoryWinner, memoryNewGame, memoryShuffle } = require(process.env.MEM_INDEX || './index.js');

let failures = 0, total = 0;
function assert(cond, label) {
  total++;
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + label);
  if (!cond) { failures++; process.exitCode = 1; }
}

const T0 = 1000000;
const SA = 5555;
// n = 3 pairs: cards 0..5, faces: 0 1 2 0 1 2  (pairs: 0-3, 1-4, 2-5)
const DECK = { sa: SA, deck: [0, 1, 2, 0, 1, 2] };
const ALL = { A: true, B: true, C: true };

function mk(over) {
  const base = {
    type: 'memory', status: 'active', startedAt: SA, topic: 't',
    joined: { A: { name: 'Ann', at: 1 }, B: { name: 'Bob', at: 2 }, C: { name: 'Cy', at: 3 } },
    scores: { A: 1 }, removed: {},
    memory: { v: 1, sa: SA, n: 3, order: ['A', 'B', 'C'], names: { A: 'Ann', B: 'Bob', C: 'Cy' }, turn: 0, turnAt: T0, act: T0,
      up: null, scores: { A: 0, B: 0, C: 0 }, last: null }
  };
  const s = Object.assign(base, over && over.top);
  if (over && over.mem) Object.assign(s.memory, over.mem);
  return s;
}
const flip = (st, uid, idx, now, present, deck) => memoryApply(st, deck || DECK, { op: 'flip', idx }, uid, now, present || ALL);
const skip = (st, uid, turnAt, now, present, deck) => memoryApply(st, deck || DECK, { op: 'skip', turnAt }, uid, now, present || ALL);
const err = (r, code) => r && r.ok === false && r.error && (code ? r.error.code === code : true);
// play a flip that must succeed; each action is 1000 ms after the previous (past the 800 ms gate)
let clock = T0 + 1000;
function step(st, uid, idx, present) {
  const r = flip(st, uid, idx, clock, present);
  clock += 1000;
  if (!r.ok) throw new Error('unexpected failure: ' + JSON.stringify(r.error) + ' flip ' + uid + ' ' + idx);
  return r;
}

// ── basics: first flip, miss passes the turn, hit keeps it ──
let st = mk();
let r = flip(st, 'A', 0, T0 + 1000);
assert(r.ok && r.face === 0 && r.finished === false, 'first flip returns the card face');
assert(r.state.memory.up && r.state.memory.up[0] === 0 && Object.keys(r.state.memory.up).length === 1, 'first flip puts the face into memory.up');
assert(r.state.memory.turn === 0 && r.state.memory.turnAt === T0 + 1000 && r.state.memory.act === T0 + 1000, 'a flip updates turnAt and act, turn unchanged');
assert(st.memory.up === null && st.memory.turnAt === T0, 'memoryApply does not mutate its input');
const afterFirst = r.state;

r = flip(afterFirst, 'A', 1, T0 + 2000);
assert(r.ok && r.face === 1 && r.state.memory.up === null, 'second flip clears up');
assert(r.state.memory.last && r.state.memory.last.a === 0 && r.state.memory.last.b === 1 && r.state.memory.last.fa === 0 && r.state.memory.last.fb === 1
  && r.state.memory.last.hit === false && r.state.memory.last.by === 'A' && r.state.memory.last.at === T0 + 2000, 'miss: last = {a,b,fa,fb,hit:false,by,at}');
assert(r.state.memory.turn === 1 && !r.state.memory.got || Object.keys(r.state.memory.got || {}).length === 0, 'miss passes the turn to the next player, nothing matched');
assert(r.state.memory.scores.A === 0, 'miss does not score');

r = flip(afterFirst, 'A', 3, T0 + 2000);
assert(r.ok && r.state.memory.last.hit === true && r.state.memory.turn === 0, 'hit keeps the turn');
assert(r.state.memory.got[0] === 0 && r.state.memory.got[3] === 0 && Object.keys(r.state.memory.got).length === 2, 'hit moves both cards into got with their faces');
assert(r.state.memory.scores.A === 1 && r.state.memory.up === null && r.state.memory.last.hit === true, 'hit scores one point for the flipper');
const afterHit = r.state;

// ── 800 ms gate ──
assert(err(flip(afterHit, 'A', 1, T0 + 2000 + 799), 'failed-precondition'), 'first flip of a new attempt before 800 ms is rejected');
assert(flip(afterHit, 'A', 1, T0 + 2000 + 800).ok, 'first flip at exactly 800 ms is accepted');
assert(flip(afterFirst, 'A', 1, T0 + 1000 + 1).ok, 'second card of an attempt has no 800 ms gate');
assert(err(flip(mk(), 'A', 0, T0 + 799), 'failed-precondition') && flip(mk(), 'A', 0, T0 + 800).ok, 'the gate also applies right after the game started (turnAt)');

// ── guards ──
assert(err(flip(st, 'B', 0, T0 + 5000), 'failed-precondition'), 'out of turn is rejected');
assert(err(flip(st, 'A', -1, T0 + 5000), 'invalid-argument') && err(flip(st, 'A', 6, T0 + 5000), 'invalid-argument'), 'idx out of range (-1, 2n) rejected');
assert(err(flip(st, 'A', 1.5, T0 + 5000), 'invalid-argument') && err(flip(st, 'A', '1', T0 + 5000), 'invalid-argument') && err(flip(st, 'A', undefined, T0 + 5000), 'invalid-argument'), 'idx must be an integer number');
assert(flip(st, 'A', 5, T0 + 5000).ok, 'the last valid index (2n-1) is accepted');
assert(err(flip(afterHit, 'A', 0, T0 + 9000), 'failed-precondition') && err(flip(afterHit, 'A', 3, T0 + 9000), 'failed-precondition'), 'a matched card cannot be flipped');
assert(err(flip(afterFirst, 'A', 0, T0 + 1500), 'failed-precondition'), 'the same card twice in one attempt is rejected');
assert(err(flip(mk({ top: { status: 'finished' } }), 'A', 0, T0 + 5000), 'failed-precondition')
  && err(flip(mk({ top: { status: 'inviting' } }), 'A', 0, T0 + 5000), 'failed-precondition'), 'flip when status is not active is rejected');
assert(err(flip(mk({ top: { type: 'draw' } }), 'A', 0, T0 + 5000), 'failed-precondition'), 'flip on a game of the wrong type is rejected');
assert(err(flip(st, 'A', 0, T0 + 5000, ALL, { sa: SA + 1, deck: DECK.deck }), 'failed-precondition'), 'deck sa mismatch (stale deck from an older game) is rejected');
assert(err(flip(mk({ mem: { sa: SA + 1 } }), 'A', 0, T0 + 5000, ALL, { sa: SA + 1, deck: DECK.deck }), 'failed-precondition'), 'memory.sa not equal to games/current/startedAt is rejected even with a matching deck');
assert(err(memoryApply(st, null, { op: 'flip', idx: 0 }, 'A', T0 + 5000, ALL), 'failed-precondition') && err(flip(st, 'A', 0, T0 + 5000, ALL, { sa: SA, deck: [0, 1] }), 'failed-precondition'), 'missing / wrong-size deck is rejected');
assert(err(flip(st, 'A', 0, T0 + 5000, { B: true, C: true }), 'permission-denied'), 'a caller who is not a member (not in present) is rejected');
assert(err(flip(mk({ top: { removed: { A: true } } }), 'A', 0, T0 + 5000), 'permission-denied'), 'a caller removed from the game is rejected');
assert(err(flip(mk(), 'Z', 0, T0 + 5000, { A: true, B: true, C: true, Z: true }), 'permission-denied'), 'a member who is not a player of this game is rejected');
assert(err(flip(null, 'A', 0, T0 + 5000), 'failed-precondition') && err(memoryApply(st, DECK, null, 'A', T0 + 5000, ALL), 'invalid-argument') && err(memoryApply(st, DECK, { op: 'nope' }, 'A', T0 + 5000, ALL), 'invalid-argument'), 'no game / bad op are rejected');
assert(err(flip(mk({ mem: { up: { 0: 0, 1: 1 } } }), 'A', 2, T0 + 5000), 'failed-precondition'), 'corrupt state with two cards up is rejected');

// RTDB returns integer-keyed maps as arrays: up / got must still work
{
  const arrGot = mk({ mem: { got: [0, , , 0] } });   // sparse array = got {0:0, 3:0}
  assert(err(flip(arrGot, 'A', 3, T0 + 5000), 'failed-precondition') && flip(arrGot, 'A', 1, T0 + 5000).ok, 'got read back as an array is understood');
  const arrUp = mk({ mem: { up: [0] } });
  assert(err(flip(arrUp, 'A', 0, T0 + 5000), 'failed-precondition') && flip(arrUp, 'A', 3, T0 + 5000).state.memory.last.hit === true, 'up read back as an array is understood');
}

// ── deck secrecy / faces ──
{
  clock = T0 + 1000;
  let s = mk();
  const all = [];
  const seen = [];
  [[0, 3], [1, 4], [2, 5]].forEach(p => { const a = step(s, 'A', p[0]); seen.push(a.face); s = a.state; const b = step(s, 'A', p[1]); seen.push(b.face); s = b.state; all.push(JSON.stringify(s)); });
  assert(JSON.stringify(seen) === JSON.stringify([0, 0, 1, 1, 2, 2]), 'every flip returns the true face of that card');
  const dump = all.join('');
  assert(!/"deck"/.test(dump) && !('deck' in s) && !('deck' in s.memory), 'the deck never appears in the public state');
  const early = flip(mk(), 'A', 0, T0 + 1000).state;
  assert(Object.keys(early.memory.up).length === 1 && !('got' in early.memory && Object.keys(early.memory.got).length), 'only the flipped card is revealed, no other faces leak into state');
}

// ── game end, winner, scoring, cleanup of consumed fields ──
{
  clock = T0 + 1000;
  let s = mk();
  s = step(s, 'A', 0).state; s = step(s, 'A', 3).state;        // A hit
  s = step(s, 'A', 1).state; s = step(s, 'A', 2).state;        // A miss -> B
  assert(s.memory.turn === 1, 'turn moved to B after A missed');
  s = step(s, 'B', 1).state; s = step(s, 'B', 4).state;        // B hit
  s = step(s, 'B', 2).state; r = step(s, 'B', 5);              // B hit, finishes
  assert(r.finished === true && r.state.status === 'finished', 'matching the last pair finishes the game in the same call');
  const f = r.state;
  assert(f.pointsAwarded === true && typeof f.finishedAt === 'number' && f.finishedAt === r.state.memory.act, 'finish sets pointsAwarded and finishedAt');
  assert(f.winnerUid === 'B' && f.winnerName === 'Bob' && f.winnerScore === 2, 'winner is the top scorer with name and pair count');
  assert(!('joined' in f) && !('scores' in f) && !('removed' in f), 'finish drops joined / scores / removed like finishRoomGame');
  assert(f.memory && f.memory.scores.A === 1 && f.memory.scores.B === 2 && Object.keys(f.memory.got).length === 6 && f.memory.up === null, 'finish keeps the memory node for the final scoreboard');
  assert(err(flip(f, 'A', 0, clock + 5000), 'failed-precondition'), 'no flips after the game finished');
  assert(JSON.stringify(f).indexOf('"pay') === -1 && !('pts' in f), 'no payout field exists in memory results');
}

// ── ties ──
{
  assert(memoryWinner({ order: ['A', 'B', 'C'], names: { A: 'Ann', B: 'Bob', C: 'Cy' }, scores: { A: 2, B: 3, C: 3 } }).uid === 'B', 'memoryWinner: highest score');
  const w = memoryWinner({ order: ['C', 'A', 'B'], names: { A: 'Ann', B: 'Bob', C: 'Cy' }, scores: { A: 3, B: 3, C: 1 } });
  assert(w.uid === 'A' && w.name === 'Ann & Bob' && w.score === 3 && w.uids.join() === 'A,B', 'memoryWinner: tie = shared win, winnerUid first top scorer in order, names joined with " & "');
  const long = 'x'.repeat(30);
  assert(memoryWinner({ order: ['A', 'B'], names: { A: long, B: long }, scores: { A: 1, B: 1 } }).name.length === 40, 'winnerName capped at 40 chars');
  assert(memoryWinner({ order: ['A', 'B'], names: { A: 'a', B: 'b' }, scores: { A: 0, B: 0 } }) === null && memoryWinner(null) === null, 'nobody scored -> no winner');
  // end-to-end tie: n=2 board, A and B one pair each
  const deck2 = { sa: SA, deck: [0, 1, 0, 1] };
  let s = mk({ mem: { n: 2, order: ['B', 'A'] } });
  const f2 = (st2, u, i) => { const x = flip(st2, u, i, clock, ALL, deck2); clock += 1000; if (!x.ok) throw new Error(JSON.stringify(x.error)); return x; };
  clock = T0 + 1000;
  s = f2(s, 'B', 0).state; s = f2(s, 'B', 2).state;           // B hit
  s = f2(s, 'B', 1).state; s = f2(s, 'B', 3).state;   // B hit again -> finishes with B 2 pairs
  assert(s.status === 'finished' && s.winnerUid === 'B' && s.winnerName === 'Bob' && s.winnerScore === 2, 'sole winner of a 2-pair board');
  // tie of 1-1 needs a miss in between: B hit, B miss->A, A ... build by hand
  let t = mk({ mem: { n: 2, order: ['B', 'A'], scores: { A: 1, B: 0 }, got: { 0: 0, 2: 0 } } });
  clock = T0 + 1000;
  t = f2(t, 'B', 1).state;
  const fin = f2(t, 'B', 3);
  assert(fin.finished === true && fin.state.memory.scores.A === 1 && fin.state.memory.scores.B === 1, 'tie at the end: both players have one pair');
  assert(fin.state.winnerUid === 'B' && fin.state.winnerName === 'Bob & Ann' && fin.state.winnerScore === 1, 'tie: winnerUid first top scorer in order (B), names "Bob & Ann", score 1');
}

// ── skip timings ──
{
  const base = mk();
  assert(err(skip(base, 'B', T0, T0 + 19999), 'failed-precondition'), 'skip before 20 s is rejected');
  const ok20 = skip(base, 'B', T0, T0 + 20000);
  assert(ok20.ok && ok20.state.memory.turn === 1 && ok20.state.memory.turnAt === T0 + 20000 && ok20.state.memory.up === null, 'skip at exactly 20 s passes the turn, sets turnAt, clears up');
  assert(ok20.state.memory.act === T0, 'skip does not touch act');
  assert(skip(base, 'A', T0, T0 + 20000).ok, 'the player whose turn it is may skip himself');
  assert(err(skip(ok20.state, 'C', T0, T0 + 45000), 'failed-precondition'), 'stale turnAt (already skipped by someone else) is rejected: skip is idempotent');
  assert(err(skip(base, 'B', undefined, T0 + 30000), 'failed-precondition') && err(skip(base, 'B', '1000000', T0 + 30000), 'failed-precondition'), 'missing / non-numeric turnAt is rejected');
  const withUp = flip(base, 'A', 0, T0 + 1000).state;
  const sk = skip(withUp, 'B', withUp.memory.turnAt, withUp.memory.turnAt + 20000);
  assert(sk.ok && sk.state.memory.up === null && sk.state.memory.turn === 1, 'skip turns a half-flipped attempt face down');
  // absent current player: 5 s
  const absent = { B: true, C: true };
  assert(err(skip(base, 'B', T0, T0 + 4999, absent), 'failed-precondition'), 'absent current player: skip before 5 s rejected');
  const a5 = skip(base, 'B', T0, T0 + 5000, absent);
  assert(a5.ok && a5.state.memory.turn === 1, 'absent current player: skip at 5 s passes the turn');
  const rem = mk({ top: { removed: { A: true } } });
  assert(err(skip(rem, 'B', T0, T0 + 4999), 'failed-precondition') && skip(rem, 'B', T0, T0 + 5000).ok, 'removed current player is treated as absent (5 s)');
  assert(err(skip(base, 'B', T0, T0 + 5000), 'failed-precondition'), 'present current player still needs the full 20 s');
  // skip rejects non-members / other guards
  assert(err(skip(base, 'Z', T0, T0 + 25000, { A: true, B: true, C: true, Z: true }), 'permission-denied') && err(skip(base, 'B', T0, T0 + 25000, { A: true, C: true }), 'permission-denied'), 'skip by a non-player / non-member is rejected');
  assert(err(skip(mk({ top: { status: 'finished' } }), 'B', T0, T0 + 25000), 'failed-precondition') && err(skip(mk({ top: { type: 'draw' } }), 'B', T0, T0 + 25000), 'failed-precondition'), 'skip on a non-active / wrong-type game is rejected');
  assert(err(skip(base, 'B', T0, T0 + 25000, ALL, { sa: SA + 1, deck: DECK.deck }), 'failed-precondition'), 'skip with a deck sa mismatch is rejected');
  // present players skipped, still scored
  const skipOver = skip(mk({ mem: { turn: 0, scores: { A: 2, B: 0, C: 1 } } }), 'C', T0, T0 + 5000, { B: true, C: true });
  assert(skipOver.ok && skipOver.state.memory.turn === 1, 'skip moves on to the next present player');
  const skipTwo = skip(mk(), 'C', T0, T0 + 5000, { A: false, C: true, B: false });
  assert(skipTwo.ok && skipTwo.finished === true, 'only one player present -> skip finishes the game');
}

// ── skip finishing when fewer than 2 players present ──
{
  const s = mk({ mem: { scores: { A: 2, B: 1, C: 0 } } });
  const only = { C: true };
  assert(err(skip(s, 'C', T0, T0 + 4999, only), 'failed-precondition'), 'finish-by-skip still waits for the (5 s) timer');
  const f = skip(s, 'C', T0, T0 + 5000, only);
  assert(f.ok && f.finished === true && f.state.status === 'finished' && f.state.pointsAwarded === true && f.state.finishedAt === T0 + 5000, 'fewer than 2 present -> finish');
  assert(f.state.winnerUid === 'A' && f.state.winnerName === 'Ann' && f.state.winnerScore === 2, 'players who left still count for scoring and can win');
  assert(!('joined' in f.state) && !('removed' in f.state) && f.state.memory.up === null, 'finish by skip also consumes joined / removed');
  const none = skip(mk(), 'C', T0, T0 + 5000, { C: true });
  assert(none.ok && none.finished && !('winnerUid' in none.state), 'finish with no pairs found -> no winner fields');
  const remGame = mk({ top: { removed: { A: true, B: true } }, mem: { scores: { A: 0, B: 3, C: 1 } } });
  const fr = skip(remGame, 'C', T0, T0 + 5000);
  assert(fr.ok && fr.finished && fr.state.winnerUid === 'B', 'removed players count as absent for the 2-present rule, and their pairs still count');
}

// ── removed / absent players are skipped on a miss, but keep their score ──
{
  clock = T0 + 1000;
  let s = mk({ top: { removed: { B: true } }, mem: { scores: { A: 0, B: 4, C: 0 } } });
  s = step(s, 'A', 0).state; r = step(s, 'A', 1);
  assert(r.state.memory.turn === 2, 'a miss skips a removed player (A -> C)');
  assert(r.state.memory.scores.B === 4, 'the removed player keeps the score');
  clock = T0 + 1000;
  s = mk({ mem: { turn: 2 } });
  const gone = { A: true, C: true };    // B left
  s = step(s, 'C', 0, gone).state; r = step(s, 'C', 1, gone);
  assert(r.state.memory.turn === 0, 'a miss wraps around the order and skips a player who left (C -> A, B gone)');
  clock = T0 + 1000;
  s = mk({ mem: { turn: 1 } });
  s = step(s, 'B', 0, { A: true, B: true }).state; r = step(s, 'B', 1, { A: true, B: true });
  assert(r.state.memory.turn === 0, 'with C gone, B misses and A is next');
  // the last present player misses: keeps the turn (nobody else to pass to)
  clock = T0 + 1000;
  s = mk({ mem: { turn: 1 } });
  s = step(s, 'B', 0, { B: true }).state; r = step(s, 'B', 1, { B: true });
  assert(r.state.memory.turn === 1, 'sole remaining player misses: turn stays with him');
}

// ── memoryNewGame / memoryShuffle ──
{
  const rng0 = (n) => 0;
  assert(JSON.stringify(memoryShuffle([1, 2, 3, 4], rng0)) === JSON.stringify([2, 3, 4, 1]), 'memoryShuffle uses the injected rng (Fisher-Yates)');
  const input = [1, 2, 3, 4, 5];
  const out = memoryShuffle(input);
  assert(JSON.stringify(input) === '[1,2,3,4,5]' && out.slice().sort().join() === '1,2,3,4,5', 'default crypto shuffle is a permutation and does not mutate the input');
  const g = memoryNewGame([{ uid: 'A', name: 'Ann' }, { uid: 'B', name: 'B'.repeat(60) }, { uid: 'C', name: 'Cy' }], 8, SA, T0, rng0);
  assert(g.deck.sa === SA && g.deck.deck.length === 16 && g.deck.deck.slice().sort((a, b) => a - b).join() === [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7].join(), 'deck holds each face 0..n-1 exactly twice');
  const m = g.memory;
  assert(m.v === 1 && m.sa === SA && m.n === 8 && m.turn === 0 && m.turnAt === T0 && m.act === T0 && m.up === null && m.last === null, 'new memory node fields');
  assert(m.order.slice().sort().join() === 'A,B,C' && m.scores.A === 0 && m.scores.B === 0 && m.scores.C === 0 && m.names.B.length === 40, 'order is a permutation of the players, scores start at 0, names capped at 40');
  assert(!('deck' in m) && JSON.stringify(m).indexOf(JSON.stringify(g.deck.deck)) === -1, 'the public node has no deck');
  // statistical sanity of the crypto shuffle: first position is not constant
  const firsts = new Set();
  for (let i = 0; i < 60; i++) firsts.add(memoryNewGame([{ uid: 'A' }, { uid: 'B' }, { uid: 'C' }, { uid: 'D' }], 6, SA, T0).memory.order[0]);
  assert(firsts.size >= 3, 'turn order is shuffled (crypto rng)');
}

console.log('\n' + (total - failures) + '/' + total + ' passed' + (failures ? ', ' + failures + ' FAILED' : ''));
