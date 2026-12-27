// SOURCE of solo-games.js (Sky Hop + Dodge Run + Roof Run + Box Stack + best-score storage). Not served: tools/** is in the hosting ignore.
// After any change run:  node tools/solo/build.js   (writes /solo-games.js and /www/solo-games.js, obfuscated)
// Loaded by index.html after its main script, so it can use the main script's globals (_t, gpvQueue, ...).
(function(){
// Solo best scores live only on this device. They are stored with a check value, so a number typed into
// localStorage by hand is ignored (reads as 0). This stops casual edits; it cannot stop someone who reads the code.
function _soloSig(k,n){var s=k+':'+n+':side-mission-best',h=5381;for(var i=0;i<s.length;i++){h=((h*33)^s.charCodeAt(i))>>>0;}return h.toString(36);}
function soloBestGet(k){try{var v=localStorage.getItem(k+'_best3')||'',m=v.match(/^(\d{1,7})\.([0-9a-z]+)$/);return (m&&_soloSig(k,+m[1])===m[2])?+m[1]:0;}catch(e){return 0;}}
function soloBestSet(k,n){if(!_soloWOk()||_soloWStale||_soloSus)return;try{localStorage.setItem(k+'_best3',n+'.'+_soloSig(k,n));}catch(e){}}
// 2026-12-14: every solo best was reset with the shared board (key _best2 -> _best3); the old values are removed
try{['dodge','tower','roof'].forEach(function(k){localStorage.removeItem(k+'_best2');});}catch(e){}
function soloBestRender(){
  [['dodge','dodgeBest'],['tower','towerBest'],['roof','roofBest'],['stack','stackBest']].forEach(function(g){
    var el=document.getElementById('lp-best-'+g[0]); if(!el) return;
    var n=soloBestGet(g[0]);
    el.textContent=n>0?_t(g[1]).replace('{n}',n):'';
  });
}
window.__soloBR=soloBestRender;

// Suspicious page or run: the player can ALWAYS keep playing, only the score is not saved (v289). Until v288 a suspicion threw
// the player out and locked every solo game until a reload, and a slow computer or a privacy extension could set it off by
// mistake. The leaderboard does not depend on this: the server replays every run and checks how long it took.
var _soloSus=false, _soloTick=0;
// A second, independent clock: a Web Worker reports its own elapsed time. A script that speeds up the page's clock before
// the site loads (a userscript) does not reach the worker, so a run that is ahead of it was sped up. Without the worker
// (it could not start) a run can still be played, but it never saves a best score.
var _soloW=null, _soloWT=0, _soloWAt=0, _soloWStale=false, _soloRNow=performance.now.bind(performance);
try{ _soloW=new Worker(URL.createObjectURL(new Blob(['var t0=performance.now();setInterval(function(){postMessage(performance.now()-t0)},200);'],{type:'text/javascript'}))); _soloW.onmessage=function(e){ if(typeof e.data==='number'&&e.data>=_soloWT){ _soloWT=e.data; _soloWAt=_soloRNow(); } }; }catch(e){ _soloW=null; }
document.addEventListener('visibilitychange',function(){ if(!document.hidden) _soloWAt=_soloRNow(); });   // back from the background: give the worker time to report again
function _soloWOk(){ return !!_soloW&&_soloWT>0; }
// A phone can pause or stop the worker while the site is in the background. If it has not reported for 2 s (well under the 3 s of slack below), its clock is
// not trusted: the run is not ended (that took players out of the game when they came back), it just can't save a best.
function _soloAhead(gameT,w0){ if(!_soloWOk()) return false; if(_soloRNow()-_soloWAt>2000){ _soloWStale=true; return false; } return gameT>(_soloWT-w0)/1000+3; }
var _soloFnStr=Function.prototype.toString;
function _soloNative(f){ try{ return typeof f==='function' && _soloFnStr.call(f).indexOf('[native code]')>=0; }catch(e){ return false; } }
function _soloClean(){ return /* requestAnimationFrame is wrapped by Sentry, so it is not checked here; a faster loop is caught by the real-clock check in each game */ _soloNative(performance.now) && _soloNative(Date.now) && _soloNative(Math.min) && _soloNative(Math.max) && _soloNative(Math.floor); }
var _SOLO_MSG={en:'Scores are not saved: something in the browser changes the page. You can still play.',he:'השיאים לא נשמרים: משהו בדפדפן משנה את הדף. אפשר להמשיך לשחק.',es:'Las puntuaciones no se guardan: algo en el navegador modifica la página. Puedes seguir jugando.',ru:'Рекорды не сохраняются: что-то в браузере меняет страницу. Играть можно.'};
function _soloCheckPage(){   // at the start of a run and once a second while playing
  if(_soloSus||_soloClean()) return;
  _soloSus=true;
  try{ toast(_SOLO_MSG[(typeof curLang!=='undefined'&&curLang)||'en']||_SOLO_MSG.en); }catch(e){}
}

// ══════════ VERIFIED RUNS + LEADERBOARD ══════════
// Every run is played in fixed steps of SOLO_STEP seconds, its course comes from a seeded random generator, and the
// player's inputs are recorded by step number. A run that beats the player's board score is sent to the soloSubmit
// function, which loads this same file (verbatim copy: firebase/functions/solo-sim.js, written by tools/solo/build.js)
// and plays the run again from the seed and the inputs. Only the score the SERVER gets goes on the board, so a changed
// copy of the game in the browser (god mode, x10 score...) just gets the score its inputs really earn.
// Gameplay code may use only + - * / Math.sqrt/floor/round/min/max/abs and _soloSin (no Math.sin/cos/hypot), because
// those give the same bits in every browser and in Node; anything that changes the course draws from the game's seeded
// generator, never Math.random (cosmetic things - particles, shake, stars - keep Math.random).
var SOLO_STEP=1/240, SOLO_VER=1;
var _soloSim=typeof __SOLO_SIM__!=='undefined'&&__SOLO_SIM__===true;   // true only inside the server's replay sandbox
// How sharp the canvas is drawn: at most 2x (a 3x phone drew 9 pixels for every one, for no visible gain) and never more than
// about 2.6 million pixels. When frames stay slow (under ~42 a second) it is drawn less sharp, step by step, and if a step
// does not make it faster it is taken back. Looks only: the game's world and the recorded run do not depend on it.
var _soloQ=2,_soloQn=0,_soloQs=0,_soloQp=null,_soloQlock=false;
function _soloDpr(vw,vh){ return Math.min(window.devicePixelRatio||1,_soloQ,Math.sqrt(2600000/Math.max(1,vw*vh))); }
function _soloPace(dt,cur){   // dt: the real frame time; cur: the sharpness now. True = the canvas has to be set up again
  if(_soloQlock||!(dt>0)||dt>.25) return false;
  _soloQs+=dt;if(++_soloQn<60&&_soloQs<1.5) return false;
  var a=_soloQs/_soloQn;_soloQs=0;_soloQn=0;
  if(_soloQp&&a>_soloQp.a*.9){_soloQ=_soloQp.q;_soloQp=null;_soloQlock=true;return true;}
  _soloQp=null;if(a<.024) return false;
  var next=cur>1.5?1.5:cur>1?1:cur>.75&&(window.devicePixelRatio||1)<1.5?.75:0;if(!next) return false;
  _soloQp={a:a,q:_soloQ};_soloQ=next;return true;
}
var _soloFontV='',_soloFontL=null;
function _soloFont(){ var l=(typeof curLang!=='undefined'&&curLang)||'en';if(l!==_soloFontL||!_soloFontV){_soloFontL=l;_soloFontV=getComputedStyle(document.documentElement).getPropertyValue('--font');} return _soloFontV; }
// game-over line under the score: how far from your best (v283)
function _soloGapText(score,best){var g=best-score;return g>0?_t('soloShort').replace('{n}',g):_t('soloTie');}
function _soloRng(seed){var a=seed>>>0;return function(){a=(a+0x6D2B79F5)>>>0;var t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
function _soloSeed(){ try{var u=new Uint32Array(1);crypto.getRandomValues(u);return u[0];}catch(e){return Math.floor(Math.random()*4294967296)>>>0;} }
var _SOLO_2PI=6.283185307179586,_SOLO_PI=3.141592653589793;
function _soloSin(x){   // sine from + - * / only (Taylor to x^17 on [-pi/2, pi/2]): identical in every engine
  var r=x-Math.round(x/_SOLO_2PI)*_SOLO_2PI;
  if(r>_SOLO_PI/2) r=_SOLO_PI-r; else if(r<-_SOLO_PI/2) r=-_SOLO_PI-r;
  var r2=r*r,t=r,s=r;
  for(var k=1;k<=8;k++){t=-t*r2/((2*k)*(2*k+1));s+=t;}
  return s;
}
function _soloHyp(dx,dy){return Math.sqrt(dx*dx+dy*dy);}
// a run's record: game, seed, the screen size it started at, and events as flat triplets [step, code, value]
// codes: 1 press / 2 release (Roof Run; Box Stack uses 1 = drop), 3 resize (value vw*65536+vh), 4 direction (Sky Hop), 5 bird height (Dodge Run)
function _soloScreenOk(w,h){ return w>=240&&h>=240&&w<=4000&&h<=4000&&w/h>=.4&&w/h<=3.6; }   // same limits as the server (solo-validate.js)
function _soloRec(g,seed,tk){ var w=window.innerWidth|0,h=window.innerHeight|0; return {g:g,v:SOLO_VER,seed:seed,tk:!!tk&&_soloScreenOk(w,h),vw:w,vh:h,ev:[]}; }
function _soloEv(rec,tick,code,val){ if(!rec||_soloSim) return; if(code===3&&!_soloScreenOk(Math.floor(val/65536),val%65536)) rec.tk=false; var e=rec.ev,n=e.length; if(code===5&&n&&e[n-3]===tick&&e[n-2]===5){e[n-1]=val;return;} if(n<900000) e.push(tick,code,val); }
// replay: apply each event before the step it was recorded at; stop at death or at the step the run ended
function _soloReplayRun(rec,end,api){
  var ev=rec.ev,k=0,t=0;
  api.init(rec.seed>>>0,rec.vw,rec.vh);
  while(t<end&&api.alive()){
    while(k<ev.length&&ev[k]===t){ api.apply(ev[k+1],ev[k+2]); k+=3; }
    api.step(); t++;
  }
  return {s:api.score(),t:t,dead:!api.alive()};
}
var _soloReplayers={};
if(_soloSim) window.__soloReplay=function(rec,end){ var r=_soloReplayers[rec.g]; return r?r(rec,end):null; };

// board: the server's best per game for this player, and the top 10 shown on each game's start screen
var _soloMine={};
function _soloNick(){ try{ return (localStorage.getItem('sq_nickname')||'').slice(0,20); }catch(e){ return ''; } }
function _soloUid(){ try{ return firebase.auth().currentUser.uid; }catch(e){ return null; } }
function _soloPack(rec){ // ticks as differences from the previous event: a much shorter payload
  var e=rec.ev,o=new Array(e.length),last=0;
  for(var i=0;i<e.length;i+=3){o[i]=e[i]-last;last=e[i];o[i+1]=e[i+1];o[i+2]=e[i+2];}
  return {g:rec.g,v:rec.v,seed:rec.seed,vw:rec.vw,vh:rec.vh,ev:o};
}
// seeds come from the server (soloStart), one per run, fetched ahead so Play never waits. A run started without one
// (offline, or Play pressed before it arrived) is played normally but never sent: the server would refuse it.
var _soloTk={},_soloTkBusy={};
function _soloTickets(g){
  if(_soloSim) return;
  var p=_soloTk[g]||(_soloTk[g]=[]),want=2-p.length-(_soloTkBusy[g]||0);
  for(var i=0;i<want;i++){
    _soloTkBusy[g]=(_soloTkBusy[g]||0)+1;
    try{ roomFn('soloStart')({g:g}).then(function(r){ var sd=r&&r.data&&r.data.seed; if(typeof sd==='number') p.push(sd>>>0); }).catch(function(){}).then(function(){ _soloTkBusy[g]--; }); }
    catch(e){ _soloTkBusy[g]--; }
  }
}
function _soloTake(g){ var p=_soloTk[g],sd=p&&p.length?p.shift():null; _soloTickets(g); return sd; }
function _soloFinish(rec,endTick,score,onBoard){
  if(_soloSim||_soloSus||!rec||!rec.tk||!(score>0)) return;   // every run counts for coins; the server keeps the board best
  var d=_soloPack(rec);d.end=endTick;d.claim=score;d.n=_soloNick();d.at=Date.now();
  if(score>(_soloMine[rec.g]||0)) _soloBoardShowMine(rec.g,score);   // show the new score on the board right away; the server's answer then replaces it
  var pend=_soloPendGet().filter(function(x){return x.seed!==d.seed;});pend.push(d);_soloPendSet(pend);
  _soloSend(d,onBoard);
}
// A run waits in localStorage until the server has answered it, so a run is not lost when the network drops or the
// page is closed right after the run ends: it is sent again the next time that game opens (its seed is good for 12 h).
var _soloSending={};
function _soloPendGet(){ try{ var v=JSON.parse(localStorage.getItem('sq_soloPend')||'[]'); return Array.isArray(v)?v:[]; }catch(e){ return []; } }
function _soloPendSet(a){ try{ a=a.filter(function(x){return x&&Date.now()-(x.at||0)<11*3600*1000;}).slice(-4); if(a.length) localStorage.setItem('sq_soloPend',JSON.stringify(a)); else localStorage.removeItem('sq_soloPend'); }catch(e){} }
function _soloPendDrop(seed){ _soloPendSet(_soloPendGet().filter(function(x){return x.seed!==seed;})); }
function _soloSend(d,onBoard){
  if(_soloSending[d.seed]) return; _soloSending[d.seed]=1;
  var p={};for(var k in d) if(k!=='at') p[k]=d[k];
  try{ roomFn('soloSubmit')(p).then(function(r){
    _soloSending[d.seed]=0;_soloPendDrop(d.seed);
    var x=r&&r.data;if(!x) return;
    if(typeof x.best==='number') _soloMine[d.g]=x.best;
    try{ if(typeof x.bal==='number'&&window._walletEarned) window._walletEarned(x.coins|0,x.bal); }catch(_){}
    _soloBoardLoad(d.g);
    if(onBoard) onBoard(x);
  }).catch(function(e){
    _soloSending[d.seed]=0;
    var c=String(e&&e.code||'');   // the server said no: forget the run. Network trouble: keep it for the next try
    if(/invalid-argument|failed-precondition|permission-denied|unauthenticated|not-found/.test(c)) _soloPendDrop(d.seed);
    try{console.warn('[solo] submit failed',c,e&&e.message);}catch(_){}
    _soloBoardLoad(d.g);
  }); }catch(e){ _soloSending[d.seed]=0; }
}
function _soloResend(g){ if(_soloSim||!_soloUid()) return; _soloPendGet().forEach(function(x){ if(x.g===g) _soloSend(x); }); }
// Play waits (at most a few seconds) for the server's seed, so a run started right after the game opens still counts.
// Returns true when the run can start now; otherwise it calls again() once the seed is here (or the wait is over).
var _soloWaitT={};
function _soloBtn(g,on){ var b=document.getElementById(g+'-btn-start'); if(b) b.classList.toggle('is-loading',!!on); }
function _soloReady(g,again){
  if(_soloSim) return true;
  var p=_soloTk[g];
  if((p&&p.length)||!_soloUid()){ _soloWaitT[g]=0; _soloBtn(g,false); return true; }
  if(_soloWaitT[g]){ if(Date.now()-_soloWaitT[g]>2500){ _soloWaitT[g]=0; _soloBtn(g,false); return true; } return false; }
  _soloWaitT[g]=Date.now();_soloTickets(g);_soloBtn(g,true);
  (function poll(){ setTimeout(function(){
    if(!_soloWaitT[g]) return;
    if(!((_soloTk[g]||[]).length)&&Date.now()-_soloWaitT[g]<=2500){ poll(); return; }
    var o=document.getElementById(g+'-overlay');
    _soloBtn(g,false);
    if(!o||!o.classList.contains('open')){ _soloWaitT[g]=0; return; }
    again();
  },100); })();
  return false;
}
// one row per name (its best score): the board is kept per player id, so one person on two phones, or every guest
// without a nickname ("Player"), would show many times. rows are sorted best first; the top 10 names are kept.
// A row merged into a better one with the same name still marks that row as the player's own (me).
function _soloDedupe(rows,uid){
  var seen={},out=[];
  for(var i=0;i<rows.length&&out.length<10;i++){
    var n=String(rows[i].n||'').replace(/\s+/g,' ').trim(),key=(n&&n!=='?'?n:'Player').toLowerCase();
    if(key in seen){ if(uid&&rows[i].k===uid) out[seen[key]].me=true; continue; }
    seen[key]=out.length;out.push({k:rows[i].k,n:n&&n!=='?'?rows[i].n:'Player',s:rows[i].s,me:!!uid&&rows[i].k===uid});
  }
  return out;
}
var _soloRows={};   // the last rows read from the server (up to 40, before names are merged), per game
function _soloBoardShowMine(g,score){
  var uid=_soloUid();if(!uid) return;
  var rows=(_soloRows[g]||[]).filter(function(r){return r.k!==uid;});
  rows.push({k:uid,n:_soloNick()||'Player',s:score});
  rows.sort(function(a,b){return b.s-a.s;});rows=_soloDedupe(rows,uid);
  _soloBoardRender(document.getElementById(g+'-board'),g,rows,uid);
  _soloBoardRender(document.getElementById(g+'-dboard'),g,rows,uid);
}
function _soloBoardLoad(g){
  if(_soloSim) return;
  try{
    var uid=_soloUid();
    firebase.database().ref('soloBoard/'+g).orderByChild('s').limitToLast(40).once('value').then(function(snap){
      var rows=[];snap.forEach(function(c){var v=c.val()||{};rows.push({k:c.key,n:String(v.n||''),s:+v.s||0});});
      rows.sort(function(a,b){return b.s-a.s;});_soloRows[g]=rows;
      if(uid){ var me=null;for(var i=0;i<rows.length;i++)if(rows[i].k===uid)me=rows[i]; if(me&&me.s>(_soloMine[g]||0))_soloMine[g]=me.s; }
      rows=_soloDedupe(rows,uid);
      _soloBoardRender(document.getElementById(g+'-board'),g,rows,uid);
      _soloBoardRender(document.getElementById(g+'-dboard'),g,rows,uid);
    }).catch(function(){});
    if(uid&&!(g in _soloMine)) firebase.database().ref('soloBoard/'+g+'/'+uid+'/s').once('value').then(function(s){ var v=+s.val()||0; if(v>(_soloMine[g]||0)) _soloMine[g]=v; }).catch(function(){});
  }catch(e){}
}
var _SOLO_BOARD_T={en:'Top players',he:'השחקנים הכי טובים',es:'Mejores jugadores',ru:'Лучшие игроки'};
var _SOLO_BOARD_E={en:'No scores yet. Be the first!',he:'עוד אין שיאים. תהיה הראשון!',es:'Aún no hay puntuaciones. ¡Sé el primero!',ru:'Пока нет рекордов. Будь первым!'};
function _soloBoardRender(el,g,rows,uid){
  if(!el) return;
  el.textContent='';
  el.style.display='';
  var l=(typeof curLang!=='undefined'&&curLang)||'en',h=document.createElement('div');h.className='solo-board-h';h.textContent='🏆 '+(_SOLO_BOARD_T[l]||_SOLO_BOARD_T.en);el.appendChild(h);
  if(!rows.length){ var e=document.createElement('div');e.className='solo-board-e';e.textContent=_SOLO_BOARD_E[l]||_SOLO_BOARD_E.en;el.appendChild(e); }
  for(var i=0;i<rows.length;i++){
    var r=document.createElement('div');r.className='solo-board-r'+(rows[i].k===uid||rows[i].me?' me':'');
    var a=document.createElement('span');a.className='solo-board-i';a.textContent=(i+1)+'.';
    var b=document.createElement('span');b.className='solo-board-n';b.textContent=rows[i].n||'?';b.dir='auto';
    var c=document.createElement('span');c.className='solo-board-s';c.textContent=rows[i].s+(g==='tower'?'m':'');
    r.appendChild(a);r.appendChild(b);r.appendChild(c);el.appendChild(r);
  }
}

// ══════════ DODGE RUN (singleplayer) ══════════
(function(){
var _dg={active:false};
var _dNow=performance.now.bind(performance),_dRealT0=0;   // anti-cheat: the real clock, kept before any console script can replace it
var _dc,_dctx,_dW,_dH,_ddpr,_dShown=0;
var _dState,_dPlayer,_dObs,_dOrbs,_dParts,_dPopups,_dStars;
var _dScoreF,_dScore,_dBest=0,_dSpeed,_dSpawnT,_dOrbT,_dSweepT,_dDiff,_dEdgeT=0;
var _dFrameId,_dLastT=0;
var _dShakeX=0,_dShakeY=0,_dShakeD=0;
var _dCombo=0,_dComboT=0,_dGameTime=0,_dCheat=false,_dW0=0;
var _dBASE=190,_dPX=0.15;
var _dS=1,_dT=0,_dScroll=0;
var _dTouchLastY=null;
var _dRnd=Math.random,_dRec=null,_dTick=0,_dAcc=0;   // seeded course generator, the run's record, steps played, time not yet stepped
var _dAudioCtx=null,_dSfxOn=true,_dSettingsFrom='start';
var _dCompressor=null;
var _dArpNotes=[523,587,659,784,880,1047,1175,1319,1568,1760,2093];

function _dPick(arr){return arr[Math.floor(Math.random()*arr.length)];}
function _dLerp(a,b,t){return a+(b-a)*t;}
function _dPickR(arr){return arr[Math.floor(_dRnd()*arr.length)];}

var _dLastSfxT=0,_dLastNearT=0;
function _dEnsureAudio(){
  if(!_dAudioCtx){try{_dAudioCtx=new(window.AudioContext||window.webkitAudioContext)();}catch(e){return;}}
  if(_dAudioCtx.state==='suspended') _dAudioCtx.resume();
  if(_dAudioCtx&&!_dCompressor){_dCompressor=_dAudioCtx.createGain();_dCompressor.gain.value=0.7;_dCompressor.connect(_dAudioCtx.destination);}
}
function _dOut(){return _dCompressor||(_dAudioCtx&&_dAudioCtx.destination);}
function _dCleanup(nodes){for(var i=0;i<nodes.length;i++){try{nodes[i].disconnect();}catch(e){}}}
function _dSfx(type,comboN){
  if(!_dSfxOn) return;_dEnsureAudio();if(!_dAudioCtx) return;
  var ctx=_dAudioCtx,now=ctx.currentTime,out=_dOut();
  if(type==='collect'){
    if(now-_dLastSfxT<.05) return;_dLastSfxT=now;
    var note=_dArpNotes[Math.min((comboN||1)-1,_dArpNotes.length-1)];
    var o1=ctx.createOscillator(),g1=ctx.createGain();
    o1.type='sine';o1.frequency.setValueAtTime(note,now);o1.frequency.exponentialRampToValueAtTime(note*1.5,now+.08);
    g1.gain.setValueAtTime(.35,now);g1.gain.exponentialRampToValueAtTime(.001,now+.14);
    o1.connect(g1);g1.connect(out);o1.start(now);o1.stop(now+.15);
    o1.onended=function(){_dCleanup([o1,g1]);};
    var o2=ctx.createOscillator(),g2=ctx.createGain();
    o2.type='triangle';o2.frequency.setValueAtTime(note*1.5,now+.015);o2.frequency.exponentialRampToValueAtTime(note*2,now+.08);
    g2.gain.setValueAtTime(0,now);g2.gain.linearRampToValueAtTime(.18,now+.015);g2.gain.exponentialRampToValueAtTime(.001,now+.12);
    o2.connect(g2);g2.connect(out);o2.start(now);o2.stop(now+.13);
    o2.onended=function(){_dCleanup([o2,g2]);};
  }
  else if(type==='comboBreak'){
    var o=ctx.createOscillator(),g=ctx.createGain();
    o.type='triangle';o.frequency.setValueAtTime(600,now);o.frequency.exponentialRampToValueAtTime(200,now+.2);
    g.gain.setValueAtTime(.2,now);g.gain.exponentialRampToValueAtTime(.001,now+.25);
    o.connect(g);g.connect(out);o.start(now);o.stop(now+.26);
    o.onended=function(){_dCleanup([o,g]);};
  }
  else if(type==='death'){
    var o=ctx.createOscillator(),g=ctx.createGain();
    o.type='sawtooth';o.frequency.setValueAtTime(400,now);o.frequency.linearRampToValueAtTime(80,now+.4);
    g.gain.setValueAtTime(.3,now);g.gain.linearRampToValueAtTime(.001,now+.4);
    o.connect(g);g.connect(out);o.start(now);o.stop(now+.41);
    o.onended=function(){_dCleanup([o,g]);};
  }
  else if(type==='near'){
    if(now-_dLastNearT<.3) return;_dLastNearT=now;
    var o=ctx.createOscillator(),g=ctx.createGain();
    // soft low 'whoosh', once per obstacle (it used to retrigger every frame while close)
    o.type='sine';o.frequency.setValueAtTime(320,now);o.frequency.exponentialRampToValueAtTime(220,now+.14);
    g.gain.setValueAtTime(0,now);g.gain.linearRampToValueAtTime(.035,now+.03);g.gain.exponentialRampToValueAtTime(.001,now+.16);
    o.connect(g);g.connect(out);o.start(now);o.stop(now+.17);
    o.onended=function(){_dCleanup([o,g]);};
  }
}
function _dDrawStartBird(){
  var bc=document.getElementById('dodge-start-bird');if(!bc) return;
  var bctx=bc.getContext('2d');bc.width=180;bc.height=180;bctx.clearRect(0,0,180,180);
  _flatSub(bctx,{x:96,y:96,s:2.6,t:0});
}


function _dDims(vw,vh){
  // world scale: on a phone the world is the screen (scale 1); on a big screen the same ~440-unit-tall world is drawn larger,
  // so the fish and obstacles stay a readable size instead of shrinking into a huge empty canvas
  _dS=Math.max(1,Math.min(vw,vh)/440);
  _dW=vw/_dS;_dH=vh/_dS;
}
function _dSharp(){
  var vw=window.innerWidth,vh=window.innerHeight;_ddpr=_soloDpr(vw,vh);
  _dc.width=vw*_ddpr;_dc.height=vh*_ddpr;
  _dctx.setTransform(_ddpr*_dS,0,0,_ddpr*_dS,0,0);
}
function _dResize(){
  var vw=window.innerWidth,vh=window.innerHeight;
  _dDims(vw,vh);
  if(_dState==='playing'||_dState==='paused') _soloEv(_dRec,_dTick,3,(vw|0)*65536+(vh|0));
  _dSharp();
  _dInitStars();
}

function _dInitStars(){
  _dStars=[];
  for(var i=0;i<34;i++) _dStars.push({x:Math.random()*_dW,y:Math.random()*_dH,size:.8+Math.random()*2.4,speed:.08+Math.random()*.3,alpha:.12+Math.random()*.25,wob:Math.random()*6});
}

function _dInit(seed){
  var tk=seed!=null; if(!tk) seed=_soloSeed();
  _dRnd=_soloRng(seed);_dRec=_soloRec('dodge',seed,tk);_dTick=0;_dAcc=0;
  _dPlayer={x:_dW*_dPX,y:_dH/2,trail:[],wingPhase:0,tilt:0,glow:0};
  _dObs=[];_dOrbs=[];_dParts=[];_dPopups=[];
  _dScoreF=0;_dScore=0;_dSpeed=_dBASE;_dCheat=false;_dRealT0=_dNow();_dW0=_soloWT;_soloWStale=false;
  _dSpawnT=1.2;_dOrbT=2;_dSweepT=12;_dEdgeT=0;
  _dDiff=0;_dGameTime=0;
  _dCombo=0;_dComboT=0;
  _dShakeX=0;_dShakeY=0;_dShakeD=0;
  _dTouchLastY=null;
  document.getElementById('dodge-score').textContent='0';_dShown=0;
  document.getElementById('dodge-combo').style.opacity='0';
  var hb=document.getElementById('dodge-hud-best');if(hb) hb.textContent=_dBest>0?_t('dodgeBest').replace('{n}',_dBest):'';
}

function _dShake(a){_dShakeD=Math.max(_dShakeD,a);}

function _dSpawnParts(x,y,n,col,spr,life){
  for(var i=0;i<n;i++){var ang=Math.random()*Math.PI*2;var sp=spr*(.3+Math.random()*.7);_dParts.push({x:x,y:y,vx:Math.cos(ang)*sp,vy:Math.sin(ang)*sp,life:life*(.5+Math.random()*.5),maxLife:life,size:2+Math.random()*4,color:col,shape:Math.random()>.5?'c':'s'});}
}

function _dAddPopup(x,y,text,col){_dPopups.push({x:x,y:y,text:text,color:col,life:.8,maxLife:.8});}

function _dObBounds(ob){
  if(ob.type==='saw'||ob.type==='mine'){var r=ob.r||12;return{x1:ob.x-r,y1:ob.y-r,x2:ob.x+r,y2:ob.y+r};}
  if(ob.type==='barrier') return{x1:ob.x,y1:ob.y,x2:ob.x+ob.w,y2:ob.y+ob.h};
  if(ob.type==='missile'){var s=ob.size||14;return{x1:ob.x-s,y1:ob.y-s,x2:ob.x+s,y2:ob.y+s};}
  if(ob.type==='sweep') return{x1:ob.x,y1:0,x2:ob.x+ob.w,y2:_dH};
  return{x1:ob.x-20,y1:ob.y-20,x2:ob.x+20,y2:ob.y+20};
}

function _dBoundsOvlp(a,b,pad){return a.x1-pad<b.x2&&a.x2+pad>b.x1&&a.y1-pad<b.y2&&a.y2+pad>b.y1;}

function _dVertClear(newOb){
  var nb=_dObBounds(newOb);
  var band=_dObs.filter(function(o){var ob2=_dObBounds(o);return ob2.x2>nb.x1-120&&ob2.x1<nb.x2+120;});
  var blocked=band.map(function(o){return _dObBounds(o);}).concat([nb]);
  blocked.sort(function(a,b){return a.y1-b.y1;});
  var maxGap=blocked[0].y1;
  for(var i=0;i<blocked.length-1;i++) maxGap=Math.max(maxGap,blocked[i+1].y1-blocked[i].y2);
  maxGap=Math.max(maxGap,_dH-blocked[blocked.length-1].y2);
  return maxGap>=50;
}

function _dSpawnOb(){
  var types=_dDiff<4?['saw']:_dDiff<10?['saw','barrier']:_dDiff<20?['saw','barrier','missile']:['saw','barrier','missile','mine'];
  var type=_dPickR(types);
  var m=18;var bs=Math.min(.25,_dDiff*.01);   // obstacles reach the very top and bottom too, so hugging an edge is not a safe spot
  var rawY=m+_dRnd()*(_dH-m*2);
  var biasedY=_dPlayer?_dLerp(rawY,_dPlayer.y,bs):rawY;
  var y=Math.max(m,Math.min(_dH-m,biasedY));
  var ob;
  if(type==='saw'){var r=16+_dRnd()*10;ob={type:'saw',x:_dW+r+10,y:y,r:r,speed:1,rot:0};}
  else if(type==='barrier'){var maxH=Math.min(140,70+_dDiff*3);var h=60+_dRnd()*(maxH-60);var by=Math.max(0,Math.min(_dH-h,y-h/2));ob={type:'barrier',x:_dW+20,y:by,w:18,h:h,speed:.9,stripeOff:0};}
  else if(type==='missile') ob={type:'missile',x:_dW+30,y:y,speed:1.6+_dRnd()*.4,size:14};
  else ob={type:'mine',x:_dW+20,y:y,r:12,speed:.7,pulsePhase:Math.random()*Math.PI*2};
  ob.hit=false;
  var nb=_dObBounds(ob);
  for(var i=0;i<_dObs.length;i++){if(_dBoundsOvlp(nb,_dObBounds(_dObs[i]),40)) return false;}
  if(!_dVertClear(ob)) return false;
  _dObs.push(ob);return true;
}

function _dSpawnEdge(){
  var r=18,y=Math.max(r+2,Math.min(_dH-r-2,_dPlayer.y));
  var ob={type:'saw',x:_dW+r+10,y:y,r:r,speed:1.15,rot:0,hit:false},nb=_dObBounds(ob);
  for(var i=0;i<_dObs.length;i++){if(_dBoundsOvlp(nb,_dObBounds(_dObs[i]),40)) return false;}
  if(!_dVertClear(ob)) return false;
  _dObs.push(ob);return true;
}

function _dSpawnSweep(){
  var gapH=Math.max(90,140-_dDiff*1.5);var gapY=50+_dRnd()*(_dH-gapH-100);
  var sx=_dW+30;
  for(var i=0;i<_dObs.length;i++){var ob2=_dObBounds(_dObs[i]);if(ob2.x1<sx+200&&ob2.x2>sx-200) return;}
  _dObs.push({type:'sweep',x:sx,w:24,gapY:gapY,gapH:gapH,speed:1,hit:false,warned:false});
  _dSpawnT=Math.max(_dSpawnT,.8);
}

function _dSpawnOrb(){
  var m=50;var y=m+_dRnd()*(_dH-m*2);
  for(var i=0;i<_dObs.length;i++){var ob2=_dObBounds(_dObs[i]);if(ob2.x2>_dW-40&&ob2.x1<_dW+60&&y>ob2.y1-30&&y<ob2.y2+30) return;}
  _dOrbs.push({x:_dW+20,y:y,r:10,pulse:Math.random()*Math.PI*2,rot:Math.random()*Math.PI*2,sparkles:[{a:0,d:18,s:1.2},{a:2.1,d:22,s:.9},{a:4.2,d:16,s:1.5}],collected:false});
}

function _dCircleRect(cx,cy,cr,rx,ry,rw,rh){var nx=Math.max(rx,Math.min(cx,rx+rw));var ny=Math.max(ry,Math.min(cy,ry+rh));return _soloHyp(cx-nx,cy-ny)<cr;}

function _dHitbox(){var s=4;return{x:_dPlayer.x-9+s,y:_dPlayer.y-11+s,w:18-s*2,h:22-s*2};}

function _dCheckCol(ob){
  var hb=_dHitbox();
  if(ob.type==='saw'||ob.type==='mine') return _dCircleRect(ob.x,ob.y,ob.r-2,hb.x,hb.y,hb.w,hb.h);
  if(ob.type==='barrier') return hb.x+hb.w>ob.x&&hb.x<ob.x+ob.w&&hb.y+hb.h>ob.y&&hb.y<ob.y+ob.h;
  if(ob.type==='missile') return _dCircleRect(_dPlayer.x,_dPlayer.y,8,ob.x-ob.size,ob.y-ob.size/2,ob.size*2,ob.size);
  if(ob.type==='sweep'&&hb.x+hb.w>ob.x&&hb.x<ob.x+ob.w) return hb.y<ob.gapY||hb.y+hb.h>ob.gapY+ob.gapH;
  return false;
}

function _dNearMiss(ob){
  var th=22;
  if(ob.type==='saw'||ob.type==='mine'){var d=Math.hypot(_dPlayer.x-ob.x,_dPlayer.y-ob.y);return d<ob.r+th&&d>ob.r;}
  if(ob.type==='missile'){var d2=Math.hypot(_dPlayer.x-ob.x,_dPlayer.y-ob.y);return d2<ob.size+th&&d2>ob.size;}
  return false;
}

function _dDeathMsg(){
  var isNew=_dScore>_dBest;
  var pool;
  if(isNew) pool=['dodgeDeathBest1','dodgeDeathBest2','dodgeDeathBest3'];
  else if(_dScore>=500) pool=['dodgeDeathHigh1','dodgeDeathHigh2','dodgeDeathHigh3','dodgeDeathHigh4','dodgeDeathHigh5'];
  else if(_dScore>=150) pool=['dodgeDeathMid1','dodgeDeathMid2','dodgeDeathMid3','dodgeDeathMid4','dodgeDeathMid5'];
  else pool=['dodgeDeathLow1','dodgeDeathLow2','dodgeDeathLow3','dodgeDeathLow4','dodgeDeathLow5'];
  return _t(_dPick(pool));
}

function _dRetryText(){
  var keys=['dodgeRetry1','dodgeRetry2','dodgeRetry3','dodgeRetry4','dodgeRetry5'];
  return _t(_dPick(keys));
}

// one line for each thing you can hit (the obstacle types are drawn as: saw = pufferfish, missile = swordfish,
// mine = fish bones, barrier = rock column, sweep = reef wall with a gap)
var _dCauseKeys={saw:['dDiePuffer1','dDiePuffer2'],missile:['dDieSword1','dDieSword2'],mine:['dDieBones1','dDieBones2'],barrier:['dDieRock1','dDieRock2'],sweep:['dDieWall1','dDieWall2']};
function _dDie(ob){
  var cause=ob&&_dCauseKeys[ob.type];
  _dState='dead';
  _dSfx('death');
  _dShake(12);
  _dSpawnParts(_dPlayer.x,_dPlayer.y,30,'#FF6B4A',350,.6);
  _dSpawnParts(_dPlayer.x,_dPlayer.y,15,'#fff',200,.4);
  _dSpawnParts(_dPlayer.x,_dPlayer.y,10,'#FFD23F',250,.5);
  var isNew=_dScore>_dBest;
  if(_dImpossible()) isNew=false;
  if(isNew){_dBest=_dScore;soloBestSet('dodge',_dBest);}
  if(!_dCheat) _soloFinish(_dRec,_dTick,_dScore);
  setTimeout(function(){
    document.getElementById('dodge-death-msg').textContent=cause?_t(_dPick(cause)):_dDeathMsg();
    document.getElementById('dodge-death-lbl').textContent=_t('soloPts');
    var bestEl=document.getElementById('dodge-best');
    bestEl.textContent=isNew?'':_soloGapText(_dScore,_dBest);
    bestEl.style.display=isNew?'none':'';
    document.getElementById('dodge-death').classList.toggle('is-record',!!isNew);
    document.getElementById('dodge-btn-retry').textContent=_dRetryText();
    var dd=document.getElementById('dodge-death');dd.style.display='flex';dd.offsetHeight;dd.classList.add('visible');
    var fc=document.getElementById('dodge-final'),fs=_dScore,fi=0;fc.textContent='0';
    var fiv=setInterval(function(){fi+=Math.max(1,Math.ceil(fs/20));if(fi>=fs){fi=fs;clearInterval(fiv);}fc.textContent=fi;},30);
  },700);
}

function _dUpdate(dt){
  if(_dState!=='playing'&&_dState!=='dead') return;
  var mv=_dState==='playing'?1:0;   // after death the world stops: no scrolling, obstacles, orbs or stars moving
  if(mv){_dGameTime+=dt;_dDiff=_dGameTime*.35;
  _dSpeed=_dBASE+_dDiff*7;if(_dSpeed>420) _dSpeed=420;}
  if(_dShakeD>0){_dShakeX=(Math.random()-.5)*_dShakeD*2;_dShakeY=(Math.random()-.5)*_dShakeD*2;_dShakeD*=.86;if(_dShakeD<.3){_dShakeD=0;_dShakeX=0;_dShakeY=0;}}
  if(_dComboT>0){_dComboT-=dt;if(_dComboT<=0){if(_dCombo>1)_dSfx('comboBreak');_dCombo=0;document.getElementById('dodge-combo').style.opacity='0';}}
  if(_dState==='playing'){
    _dPlayer.tilt*=.9;
    _dPlayer.wingPhase+=dt*12;
    _dPlayer.glow=Math.max(0,_dPlayer.glow-dt*3);
    _dPlayer.trail.unshift({x:_dPlayer.x,y:_dPlayer.y,t:_dPlayer.tilt});
    while(_dPlayer.trail.length>16) _dPlayer.trail.pop();
    if(Math.random()<.25) _dParts.push({x:_dPlayer.x-20,y:_dPlayer.y+(Math.random()-.5)*6,vx:-60-Math.random()*40,vy:(Math.random()-.5)*20,life:.15+Math.random()*.15,maxLife:.3,size:2+Math.random()*2,color:'rgba(207,243,238,.7)',shape:'c'});
  }
  var hadNear=false,nearNew=false;
  for(var i=_dObs.length-1;i>=0;i--){
    var ob=_dObs[i];ob.x-=_dSpeed*ob.speed*dt*mv;
    if(ob.type==='saw') ob.rot+=dt*6;
    if(ob.type==='mine') ob.pulsePhase+=dt*4;
    if(ob.type==='barrier') ob.stripeOff=(ob.stripeOff+dt*60)%20;
    if(ob.type==='sweep'&&!ob.warned&&ob.x<_dW+200) ob.warned=true;
    var off=ob.type==='sweep'?ob.x+ob.w<-10:(ob.type==='saw'||ob.type==='mine')?ob.x+(ob.r||12)<-10:ob.x+40<-10;
    if(off){_dObs.splice(i,1);continue;}
    if(_dState==='playing'&&!ob.hit&&_dCheckCol(ob)){ob.hit=true;_dDie(ob);}
    if(_dState==='playing'&&!ob.hit&&_dNearMiss(ob)){hadNear=true;if(!ob.nearSnd){ob.nearSnd=1;nearNew=true;}}
  }
  if(hadNear&&_dState==='playing'){_dShake(2);_dPlayer.glow=1;if(nearNew)_dSfx('near');}
  for(var i=_dOrbs.length-1;i>=0;i--){
    var orb=_dOrbs[i];orb.x-=_dSpeed*.85*dt*mv;orb.pulse+=dt*5;orb.rot+=dt*3;for(var s=0;s<orb.sparkles.length;s++) orb.sparkles[s].a+=dt*orb.sparkles[s].s;
    if(orb.x<-30){_dOrbs.splice(i,1);continue;}
    if(!orb.collected&&_dState==='playing'){
      var dx=_dPlayer.x-orb.x,dy=_dPlayer.y-orb.y,d=_soloHyp(dx,dy);
      if(d<60&&d>0){var pull=(1-d/60)*200*dt;orb.x+=(dx/d)*pull;orb.y+=(dy/d)*pull;}
      if(d<20){orb.collected=true;_dCombo++;_dComboT=3.5;_dSfx('collect',_dCombo);var bonus=15*_dCombo;_dScoreF+=bonus;_dPlayer.glow=1;_dShake(1.5);_dSpawnParts(orb.x,orb.y,10,'#F5E9D8',140,.35);_dAddPopup(orb.x,orb.y,'+'+bonus,'#F5E9D8');if(_dCombo>1){document.getElementById('dodge-combo').textContent='x'+_dCombo;document.getElementById('dodge-combo').style.opacity='1';}_dOrbs.splice(i,1);}
    }
  }
  if(_dState==='playing'){
    _dSpawnT-=dt;if(_dSpawnT<=0){_dSpawnOb();var iv=.6-_dDiff*.01;_dSpawnT=Math.max(.32,iv)*(.8+_dRnd()*.4);}
    _dOrbT-=dt;if(_dOrbT<=0){_dSpawnOrb();_dOrbT=2.5+_dRnd()*1.5-_dDiff*.03;if(_dOrbT<1.2) _dOrbT=1.2;}
    // hiding at the top or bottom edge: after a moment there a saw comes straight along that edge
    if(_dPlayer.y<60||_dPlayer.y>_dH-60) _dEdgeT+=dt; else _dEdgeT=Math.max(0,_dEdgeT-dt*2);
    if(_dEdgeT>1.2&&_dSpawnEdge()) _dEdgeT=0;
    _dSweepT-=dt;if(_dSweepT<=0&&_dDiff>6){_dSpawnSweep();_dSweepT=Math.max(5,12-_dDiff*.25)+_dRnd()*3;}
    _dScoreF+=_dSpeed*dt*.12;_dScore=Math.floor(_dScoreF);
    if(!_soloSim&&(_dSpeed>420||dt>.0501||_dGameTime>(_dNow()-_dRealT0)/1000+1||_soloAhead(_dGameTime,_dW0)||_dImpossible()))_dCheat=true;
    if(_dScore!==_dShown){_dShown=_dScore;document.getElementById('dodge-score').textContent=_dScore;}
  }
  for(var i=_dPopups.length-1;i>=0;i--){var p=_dPopups[i];p.y-=40*dt;p.life-=dt;if(p.life<=0) _dPopups.splice(i,1);}
  for(var i=_dParts.length-1;i>=0;i--){var p=_dParts[i];p.x+=p.vx*dt;p.y+=p.vy*dt;p.life-=dt;if(p.life<=0) _dParts.splice(i,1);}
  for(var i=0;i<_dStars.length;i++){var s=_dStars[i];s.x-=_dSpeed*s.speed*dt*mv;s.y-=(8+s.size*6)*dt*mv;if(s.x<-4||s.y<-4){s.x=Math.random()*_dW*1.1;s.y=_dH+Math.random()*20;}}
}

function _dDrawPlayer(){
  if(!_dPlayer||_dState==='dead') return;
  var tilt=Math.max(-15,Math.min(15,_dPlayer.tilt));
  _flatSub(_dctx,{x:_dPlayer.x,y:_dPlayer.y,s:1.2,tilt:tilt,t:_dGameTime});
}

function _dDrawOb(ob){
  var c=_dctx,L=_FL;
  if(ob.hit) c.globalAlpha=.4;
  c.lineJoin='round';c.lineCap='round';c.strokeStyle=L;c.lineWidth=2.4;
  if(ob.type==='saw'){ // sea urchin
    c.save();c.translate(ob.x,ob.y);c.rotate(ob.rot*.25);
    c.lineWidth=3;for(var i=0;i<14;i++){var a=i/14*Math.PI*2,l=ob.r+4+(i%2)*4;c.beginPath();c.moveTo(Math.cos(a)*ob.r*.6,Math.sin(a)*ob.r*.6);c.lineTo(Math.cos(a)*l,Math.sin(a)*l);c.stroke();}
    c.lineWidth=2.4;c.fillStyle='#8E44AD';c.beginPath();c.arc(0,0,ob.r*.8,0,Math.PI*2);c.fill();c.stroke();
    c.fillStyle='#B57AD0';c.fillRect(-ob.r*.42,-ob.r*.42,ob.r*.3,ob.r*.3);
    c.restore();
  }
  else if(ob.type==='barrier'){ // coral column
    var bx=ob.x,by=ob.y,bw=ob.w+4,bh=ob.h;
    c.fillStyle='#F0708F';
    c.beginPath();c.arc(bx-4,by+12,6,0,Math.PI*2);c.fill();c.stroke();c.beginPath();c.arc(bx+bw,by+bh-16,6,0,Math.PI*2);c.fill();c.stroke();
    c.beginPath();c.roundRect(bx-2,by,bw,bh,5);c.fill();c.stroke();
    c.fillStyle='#C9466A';for(var py=by+8;py<by+bh-6;py+=12){c.fillRect(bx+1+((py/12|0)%2)*6,py,3,3);}
  }
  else if(ob.type==='missile'){ // barracuda, swims left fast
    c.save();c.translate(ob.x,ob.y);var s=ob.size;
    c.fillStyle='#A7C4D2';c.beginPath();c.moveTo(-s*1.3,0);c.quadraticCurveTo(-s*.2,-s*.55,s,-s*.18);c.lineTo(s*1.5,-s*.55);c.lineTo(s*1.35,0);c.lineTo(s*1.5,s*.55);c.lineTo(s,s*.18);c.quadraticCurveTo(-s*.2,s*.55,-s*1.3,0);c.closePath();c.fill();c.stroke();
    c.fillStyle='#7895A4';c.fillRect(-s*.4,-1,s*1.2,2.4);
    c.fillStyle=L;c.fillRect(-s*.85,-s*.2,3,3);
    c.restore();
  }
  else if(ob.type==='mine'){ // jellyfish
    var pulse=.9+Math.sin(ob.pulsePhase)*.1;
    c.save();c.translate(ob.x,ob.y);
    c.lineWidth=2;for(var i=0;i<4;i++){var tx=-ob.r*.6+i*ob.r*.4;c.beginPath();c.moveTo(tx,2);for(var k=1;k<=4;k++) c.lineTo(tx+Math.sin(ob.pulsePhase+k+i)*2.5,2+k*5*pulse);c.stroke();}
    c.lineWidth=2.4;c.fillStyle='#F59BC8';c.beginPath();c.ellipse(0,0,ob.r*1.1*pulse,ob.r*1.05/pulse,0,Math.PI,0);c.closePath();c.fill();c.stroke();
    c.fillStyle='#FFD0E6';c.fillRect(-ob.r*.5,-ob.r*.6,ob.r*.35,ob.r*.25);
    c.restore();
  }
  else if(ob.type==='sweep'){ // rock wall with one gap
    if(ob.x>_dW*.5){c.save();var warnA=.45*Math.min(1,(_dW+30-ob.x)/(_dW*.5));
      c.strokeStyle='#F5E9D8';c.lineWidth=2;c.setLineDash([4,8]);c.globalAlpha=warnA;
      c.beginPath();c.moveTo(ob.x,ob.gapY);c.lineTo(_dW,ob.gapY);c.moveTo(ob.x,ob.gapY+ob.gapH);c.lineTo(_dW,ob.gapY+ob.gapH);c.stroke();c.setLineDash([]);c.restore();}
    c.globalAlpha=ob.hit?.4:1;c.strokeStyle=L;c.lineWidth=2.4;
    var w=ob.w+10,x=ob.x-5;
    c.fillStyle='#5A6B7A';c.beginPath();c.roundRect(x,-10,w,ob.gapY+10,[0,0,6,6]);c.fill();c.stroke();
    c.beginPath();c.roundRect(x,ob.gapY+ob.gapH,w,_dH-ob.gapY-ob.gapH+10,[6,6,0,0]);c.fill();c.stroke();
    c.fillStyle='#738696';for(var ry=8;ry<_dH;ry+=16){if(ry>ob.gapY-8&&ry<ob.gapY+ob.gapH+4) continue;c.fillRect(x+3+((ry/16|0)%2)*4,ry,w-12,3);}
  }
  c.globalAlpha=1;
}

// ── artist art (v277): Kenney "Fish Pack" (CC0) sprites in /art/dodge.png (see CREDITS.md). Looks only: the seeded course
// generator is never touched. Until the picture loads, the older hand-coded drawing is used.
var _dAF={"bgweed_a":[0,0,96,96],"bgweed_b":[98,0,96,96],"bgweed_c":[196,0,96,96],"bgweed_d":[294,0,96,96],"bgweed_e":[392,0,96,96],"bgweed_f":[490,0,96,96],"bgweed_g":[588,0,96,96],"bgweed_h":[686,0,96,96],"bgrock_a":[784,0,96,96],"bgrock_b":[882,0,96,96],"puffer":[0,98,96,96],"eel":[98,98,96,96],"weed_green_a":[196,98,80,80],"weed_green_b":[278,98,80,80],"weed_green_c":[360,98,80,80],"weed_green_d":[442,98,80,80],"weed_pink_a":[524,98,80,80],"weed_pink_b":[606,98,80,80],"weed_pink_c":[688,98,80,80],"weed_orange_a":[770,98,80,80],"weed_orange_b":[852,98,80,80],"weed_grass_a":[934,98,80,80],"weed_grass_b":[0,196,80,80],"rock_a":[82,196,80,80],"rock_b":[164,196,80,80],"bones_red":[246,196,80,80],"bones_green":[328,196,80,80],"bones_pink":[410,196,80,80],"sandtop_a":[492,196,64,64],"sandtop_b":[558,196,64,64],"sandtop_c":[624,196,64,64],"sandtop_d":[690,196,64,64],"sandtop_e":[756,196,64,64],"sandtop_f":[822,196,64,64],"sandtop_g":[888,196,64,64],"sandtop_h":[954,196,64,64],"sand_a":[0,278,64,64],"sand_b":[66,278,64,64],"sand_c":[132,278,64,64],"sand_d":[198,278,64,64],"dirt_a":[264,278,64,64],"dirt_b":[330,278,64,64],"dirt_c":[396,278,64,64],"dirt_d":[462,278,64,64],"dirttop_a":[528,278,64,64],"dirttop_b":[594,278,64,64],"dirttop_c":[660,278,64,64],"dirttop_d":[726,278,64,64],"bubble":[792,278,48,48],"fishbg_blue":[842,278,48,48],"fishbg_orange":[892,278,48,48],"fishbg_green":[942,278,48,48],"bubble_s":[992,278,24,24]};
var _dImg=null;
function _dArtLoad(){
  if(_dImg||typeof Image==='undefined'||typeof __SOLO_SIM__!=='undefined') return;
  try{_dImg=new Image();_dImg.src='/art/dodge.png?v=279';}catch(e){_dImg=null;}
}
function _dArt(){return !!(_dImg&&_dImg.complete&&_dImg.naturalWidth>0);}
function _dSpr(n,x,y,w,h){var f=_dAF[n];if(f)_dctx.drawImage(_dImg,f[0],f[1],f[2],f[3],x,y,w,h);}
function _dHash(i){var s=Math.sin(i*127.1+311.7)*43758.5453;return s-Math.floor(s);}
var _dBGW='abcdefgh',_dFGW=['green_a','green_b','green_c','green_d','pink_a','pink_b','pink_c','orange_a','orange_b','grass_a','grass_b'];
function _dDrawBgArt(){
  var c=_dctx,g=c.createLinearGradient(0,0,0,_dH);
  g.addColorStop(0,'#2E93A3');g.addColorStop(.5,'#1B6878');g.addColorStop(1,'#0F4452');
  c.fillStyle=g;c.fillRect(-20,-20,_dW+40,_dH+40);
  // light rays from the surface
  c.fillStyle='rgba(200,245,240,.06)';
  for(var i=0;i<4;i++){var rx=((i*_dW/3.2-_dScroll*.05)%(_dW+200)+_dW+200)%(_dW+200)-100;c.beginPath();c.moveTo(rx,0);c.lineTo(rx+60,0);c.lineTo(rx+160,_dH);c.lineTo(rx+70,_dH);c.closePath();c.fill();}
  for(var i=0;i<_dStars.length;i+=2){var s=_dStars[i],z=Math.max(5,s.size*3.2);c.globalAlpha=.55;_dSpr('bubble_s',s.x-z/2,s.y-z/2,z,z);}
  c.globalAlpha=1;
  // far: pale seaweed and rocks
  var sp=64,par=.18,o=_dScroll*par,i0=Math.floor(o/sp)-1;
  for(var i=i0;i*sp-o<_dW+sp;i++){var h=_dHash(i);if(h<.25)continue;var x=i*sp-o,sz=70+_dHash(i+.5)*70;
    _dSpr(h<.4?'bgrock_'+(h<.32?'a':'b'):'bgweed_'+_dBGW[Math.floor(_dHash(i+.25)*8)],x,_dH-40-sz,sz,sz);}
  c.fillStyle='rgba(155,215,225,.3)';c.fillRect(-20,_dH-42,_dW+40,50);
  // sea floor: the pack's sand tiles, with seaweed in front
  var T=34,o2=_dScroll*.4,j0=Math.floor(o2/T)-1,top=_dH-26;
  for(var j=j0;j*T-o2<_dW+T;j++){var x=j*T-o2;_dSpr('sandtop_'+'abcdefgh'[Math.floor(_dHash(j*3.1)*8)],x-.3,top,T+.6,T+.6);
    _dSpr('sand_'+(_dHash(j*7.7)<.12?(_dHash(j)<.5?'c':'d'):'a'),x-.3,top+T,T+.6,T+.6);}
  var sp3=96,o3=_dScroll*.4,k0=Math.floor(o3/sp3)-1;
  for(var k=k0;k*sp3-o3<_dW+sp3;k++){var h=_dHash(k*5.3);if(h<.2)continue;var sz=48+_dHash(k*2.2)*34,x=k*sp3-o3+_dHash(k*9.1)*40,sw=Math.sin(_dT*1.3+k)*.05;
    c.save();c.translate(x+sz/2,top+10);c.rotate(sw);if(h<.3) c.drawImage(_dFloorRock(k&3),-sz*.6,-sz*.8,sz*1.2,sz);else _dSpr('weed_'+_dFGW[Math.floor(_dHash(k*4.4)*_dFGW.length)],-sz/2,-sz,sz,sz);c.restore();}
}
// rocks (v286): drawn by hand in the same flat, outlined style as the pack. Each one is painted once on its own small canvas and
// then only moved, so they cost nothing per frame. Looks only: Math.random, never the course generator; hit boxes are untouched.
var _dROCK=[['#93A7AE','#B9CACD','#6E828B'],['#8A9CA8','#AFC0C8','#667985'],['#9AA5A3','#BFC9C4','#75827F']],_dROCKL='#46575F';
function _dRockShape(c,cx,cy,rx,ry){   // one chunky stone, uneven corners, light from above
  var n=8+Math.floor(Math.random()*3),a0=Math.random()*.6,P=[],t=_dPick(_dROCK),i;
  for(i=0;i<n;i++){var a=a0+(i+(Math.random()-.5)*.45)/n*Math.PI*2,u=Math.cos(a),v=Math.sin(a),k=(.9+Math.random()*.14)/Math.pow(u*u*u*u+v*v*v*v,.25);P.push(cx+u*k*rx*.97,cy+v*k*ry*.97);}
  function path(dx,dy,s){c.beginPath();for(var i=0;i<P.length;i+=2){var x=cx+(P[i]-cx)*s+dx,y=cy+(P[i+1]-cy)*s+dy;if(i)c.lineTo(x,y);else c.moveTo(x,y);}c.closePath();}
  c.lineJoin='round';c.lineCap='round';
  path(0,0,1);c.fillStyle=t[2];c.fill();
  c.save();c.clip();
  path(-rx*.06,-ry*.34,1);c.fillStyle=t[0];c.fill();
  path(-rx*.16,-ry*1.12,.98);c.fillStyle=t[1];c.fill();
  c.strokeStyle='rgba(50,66,76,.55)';c.lineWidth=1.3;   // a crack
  var x=cx+(Math.random()-.4)*rx*.9,y=cy-ry*.35;c.beginPath();c.moveTo(x,y);for(i=0;i<3;i++){x+=(Math.random()-.5)*rx*.5;y+=ry*(.18+Math.random()*.2);c.lineTo(x,y);if(i===1&&Math.random()<.6){c.lineTo(x+rx*.22,y+ry*.1);c.moveTo(x,y);}}c.stroke();
  c.fillStyle=t[2];for(i=0;i<3;i++) c.fillRect(cx+(Math.random()-.5)*rx*1.3,cy+(Math.random()-.3)*ry*.9,2.2,1.6);
  c.restore();
  path(0,0,1);c.strokeStyle=_dROCKL;c.lineWidth=2.2;c.stroke();
}
function _dRockWeed(c,x,y,dir){   // a tuft of algae; dir -1 grows up, 1 hangs down
  for(var i=0;i<3;i++){var bx=x+(i-1)*5+Math.random()*2,h=(6+Math.random()*6)*dir,b=(Math.random()-.5)*8;
    for(var k=0;k<2;k++){c.strokeStyle=k?'#2FB765':'#1C7A45';c.lineWidth=k?2.6:5;c.lineCap='round';c.beginPath();c.moveTo(bx,y);c.quadraticCurveTo(bx-b,y+h*.5,bx+b,y+h);c.stroke();}}
}
function _dRockShells(c,x,y){   // a few barnacles
  for(var i=0;i<3;i++){var bx=x+i*5-5+Math.random()*2,by=y+Math.random()*4,r=2+Math.random()*1.3;c.fillStyle='#EFE3C8';c.strokeStyle='#8C7B5E';c.lineWidth=1.2;
    c.beginPath();c.moveTo(bx-r*1.2,by+r);c.lineTo(bx-r*.5,by-r);c.lineTo(bx+r*.6,by-r*.9);c.lineTo(bx+r*1.2,by+r);c.closePath();c.fill();c.stroke();}
}
// a pile of stones w wide and h high; edge: the end that faces the player's gap ('top', 'bottom' or both)
function _dRockPile(w,h,edge){
  var k=_ddpr*_dS,pad=18,cv=document.createElement('canvas');cv.width=Math.ceil((w+pad*2)*k);cv.height=Math.ceil((h+pad*2)*k);
  var c=cv.getContext('2d');c.setTransform(k,0,0,k,0,0);c.translate(pad,pad);
  var n=Math.max(2,Math.round(h/(w*.74))),st=h/n,i;
  for(i=n-1;i>=0;i--){var ry=st*.5+(i===0||i===n-1?1:3.5),rx=w*(.45+Math.random()*.07),cx=w/2+(Math.random()-.5)*w*.1,cy=st*(i+.5);
    if(i===0) cy=Math.max(cy,ry);if(i===n-1) cy=Math.min(cy,h-ry);_dRockShape(c,cx,cy,rx,ry);}
  if(edge!=='bottom') _dRockWeed(c,w*(.35+Math.random()*.3),3,-1);
  if(edge!=='top') _dRockWeed(c,w*(.35+Math.random()*.3),h-3,1);
  for(i=0;i<n;i++) if(Math.random()<.35) _dRockShells(c,w*(.3+Math.random()*.4),st*(i+.45));
  return {cv:cv,w:w+pad*2,h:h+pad*2,p:pad,k:k};
}
function _dPutRock(r,x,y){_dctx.drawImage(r.cv,x-r.p,y-r.p,r.w,r.h);}
var _dRockPics=[];
function _dFloorRock(i){   // the loose rocks on the sea floor: four pictures, painted once
  var k=_ddpr*_dS;if(!_dRockPics.length||_dRockPics[0].k!==k){_dRockPics=[];for(var q=0;q<4;q++){var cv=document.createElement('canvas');cv.width=Math.ceil(84*k);cv.height=Math.ceil(70*k);var c=cv.getContext('2d');c.setTransform(k,0,0,k,0,0);
    if(q%2)_dRockShape(c,60,50,17,13);_dRockShape(c,36,42,28,22);if(q>1)_dRockWeed(c,34,22,-1);else _dRockShells(c,40,30);_dRockPics.push({cv:cv,k:k});}}
  return _dRockPics[i%4].cv;
}
function _dDrawObArt(ob){
  var c=_dctx;
  if(ob.hit) c.globalAlpha=.4;
  if(ob.type==='saw'){var s=ob.r*2.9;c.save();c.translate(ob.x,ob.y+Math.sin(_dT*3+ob.x*.02)*1.5);c.rotate(Math.sin(ob.rot*.3)*.12);_dSpr('puffer',-s/2,-s/2,s,s);c.restore();}
  else if(ob.type==='barrier'){if(!ob.rk||ob.rk.k!==_ddpr*_dS) ob.rk=_dRockPile(ob.w+14,ob.h+4,'both');_dPutRock(ob.rk,ob.x-7,ob.y-2);}
  else if(ob.type==='missile'){var s=ob.size*3.4;c.save();c.translate(ob.x,ob.y);c.rotate(Math.sin(_dT*14+ob.y)*.05);_dSpr('eel',-s/2,-s/2,s,s);c.restore();}
  else if(ob.type==='mine'){var p=.92+Math.sin(ob.pulsePhase)*.08,s=ob.r*3;c.save();c.translate(ob.x,ob.y+Math.sin(ob.pulsePhase)*2);c.scale(1,p);_dSpr('bones_'+['red','green','pink'][Math.floor(_dHash(ob.r+ob.y)*3)],-s/2,-s/2,s,s);c.restore();}
  else if(ob.type==='sweep'){
    if(ob.x>_dW*.5){c.save();var warnA=.45*Math.min(1,(_dW+30-ob.x)/(_dW*.5));
      c.strokeStyle='#F5E9D8';c.lineWidth=2;c.setLineDash([4,8]);c.globalAlpha=warnA;
      c.beginPath();c.moveTo(ob.x,ob.gapY);c.lineTo(_dW,ob.gapY);c.moveTo(ob.x,ob.gapY+ob.gapH);c.lineTo(_dW,ob.gapY+ob.gapH);c.stroke();c.setLineDash([]);c.restore();}
    c.globalAlpha=ob.hit?.4:1;
    if(!ob.r1||ob.r1.k!==_ddpr*_dS||ob.rH!==_dH){ob.rH=_dH;ob.r1=_dRockPile(ob.w+14,ob.gapY+14,'bottom');ob.r2=_dRockPile(ob.w+14,_dH-ob.gapY-ob.gapH+14,'top');}
    _dPutRock(ob.r1,ob.x-7,-14);_dPutRock(ob.r2,ob.x-7,ob.gapY+ob.gapH);
  }
  c.globalAlpha=1;
}
function _dDrawOrbArt(orb){var s=orb.r*3.3*(1+Math.sin(orb.pulse)*.06);_dSpr('bubble',orb.x-s/2,orb.y-s/2,s,s);}

function _dRidge(base,amp,per,off,col){
  var c=_dctx;c.fillStyle=col;c.beginPath();c.moveTo(-10,_dH+10);
  for(var x=-10;x<=_dW+10;x+=10){var u=x+off;c.lineTo(x,_dH-base+amp*(Math.sin(u/per)*.6+Math.sin(u/(per*.37)+1.3)*.4));}
  c.lineTo(_dW+10,_dH+10);c.closePath();c.fill();
}
function _dDraw(){
  var c=_dctx,L=_FL,art=_dArt();
  c.save();c.translate(_dShakeX,_dShakeY);
  if(art){
    _dDrawBgArt();
    for(var i=0;i<_dOrbs.length;i++) _dDrawOrbArt(_dOrbs[i]);
    for(var i=0;i<_dObs.length;i++) _dDrawObArt(_dObs[i]);
  } else {
  // water: five flat bands, lighter near the surface
  var bands=['#2A8C9C','#22798A','#1B6878','#155766','#104856'];
  for(var i=0;i<5;i++){c.fillStyle=bands[i];c.fillRect(-20,-20+i*(_dH+40)/5,_dW+40,(_dH+40)/5+1);}
  c.fillStyle='#7FD3D6';var wo=(_dScroll*.5)%24;
  for(var x=-wo-24;x<_dW+24;x+=24){c.fillRect(x,0,14,3);c.fillRect(x+12,3,10,2);}
  c.strokeStyle='#CFF3EE';c.lineWidth=1.4;c.globalAlpha=.5;
  for(var i=0;i<_dStars.length;i+=2){var s=_dStars[i];c.beginPath();c.arc(s.x,s.y,Math.max(1.2,s.size*.8),0,Math.PI*2);c.stroke();}
  c.globalAlpha=1;
  _dRidge(64,22,95,_dScroll*.18,'#0C3E4C');
  c.strokeStyle='#2F9E6A';c.lineWidth=6;c.lineCap='round';c.lineJoin='round';
  var sp=150,ko=(_dScroll*.32)%sp;
  for(var kx=-ko;kx<_dW+sp;kx+=sp){for(var j=0;j<2;j++){var bx=kx+j*22,h=60+((Math.round((kx+_dScroll*.32)/sp)+j)%3)*24;
    c.beginPath();c.moveTo(bx,_dH+4);for(var k=1;k<=5;k++) c.lineTo(bx+((k%2)?5:-5)+Math.sin(_dT*1.2+j)*2,_dH-h*k/5);c.stroke();}}
  _dRidge(22,6,60,_dScroll*.4,'#D9B26A');
  c.lineWidth=2;c.strokeStyle=L;
  for(var i=0;i<_dOrbs.length;i++){var orb=_dOrbs[i];var R=orb.r*.8;
    c.fillStyle='#FFFFFF';c.beginPath();c.arc(orb.x,orb.y,R,0,Math.PI*2);c.fill();
    c.fillStyle='#E4D6F0';c.beginPath();c.arc(orb.x,orb.y,R,0,Math.PI);c.fill();
    c.beginPath();c.arc(orb.x,orb.y,R,0,Math.PI*2);c.stroke();}
  for(var i=0;i<_dObs.length;i++) _dDrawOb(_dObs[i]);
  }
  _dDrawPlayer();
  for(var i=0;i<_dParts.length;i++){var p=_dParts[i];c.globalAlpha=Math.max(0,p.life/p.maxLife);c.fillStyle=p.color;c.fillRect(p.x-p.size/2,p.y-p.size/2,p.size,p.size);}
  c.globalAlpha=1;
  c.font='800 17px '+_soloFont();c.textAlign='center';c.lineJoin='round';
  for(var i=0;i<_dPopups.length;i++){var p=_dPopups[i];c.globalAlpha=p.life/p.maxLife;c.lineWidth=4;c.strokeStyle=L;c.strokeText(p.text,p.x,p.y);c.fillStyle=p.color;c.fillText(p.text,p.x,p.y);}
  c.globalAlpha=1;c.restore();
}

function _dLoop(now){
  _dFrameId=requestAnimationFrame(_dLoop);
  var dt=(now-_dLastT)/1000;if(_dState==='playing'&&_soloPace(dt,_ddpr)) _dSharp();
  if(dt>.05)dt=.05;if(!(dt>0))dt=0;_dLastT=now;
  if(_dState==='playing'&&((++_soloTick)%60===0)) _soloCheckPage();
  _dT+=dt;_dScroll+=(_dState==='playing'?_dSpeed:_dState==='menu'?40:0)*dt;
  if(_dState==='playing'||_dState==='dead'){ _dAcc+=dt; while(_dAcc>=SOLO_STEP){ _dAcc-=SOLO_STEP; _dStep(); } }
  _dDraw();
}

function _dStep(){ var pl=_dState==='playing'; _dUpdate(SOLO_STEP); if(pl) _dTick++; }
function _dPause(){
  if(_dState!=='playing') return;
  _dState='paused';
  document.getElementById('dodge-pause').style.display='flex';
  document.getElementById('dodge-hud').style.opacity='0';
}
function _dResume(){
  if(_dState!=='paused') return;
  _dState='playing';
  document.getElementById('dodge-pause').style.display='none';
  document.getElementById('dodge-hud').style.opacity='';
  _dLastT=performance.now();
}
window._dPause=_dPause;
document.addEventListener('visibilitychange',function(){ if(document.hidden) _dPause(); });   // left the site mid-run: come back to the pause menu, not a crash

function _dStartGame(){
  _soloCheckPage();
  if(!_soloReady('dodge',_dStartGame)) return;
  _dEnsureAudio();
  _dInit(_soloTake('dodge'));_dState='playing';
  document.getElementById('dodge-overlay').classList.add('in-run');
  document.getElementById('dodge-start').style.display='none';
  var dd=document.getElementById('dodge-death');dd.style.display='none';dd.classList.remove('visible');
  document.getElementById('dodge-pause').style.display='none';
  document.getElementById('dodge-settings').style.display='none';
  document.getElementById('dodge-hud').style.opacity='';
  _dLastT=performance.now();
  if(!_dFrameId) _dLoop(_dLastT);
}

function _dRawY(e){return e.touches?e.touches[0].clientY:e.clientY;}
function _dMoveBy(delta){
  if(_dState!=='playing') return;
  _dSetY(Math.round((_dPlayer.y+delta)*4)/4);   // quarter units: a shorter record, same feel
  _soloEv(_dRec,_dTick,5,_dPlayer.y);
}
function _dSetY(y){
  var prevY=_dPlayer.y;
  _dPlayer.y=Math.max(14,Math.min(_dH-14,y));
  _dPlayer.tilt=(_dPlayer.y-prevY)*3;
}

var _dListenersBound=false;
function _dBindListeners(){
  if(_dListenersBound) return;
  _dListenersBound=true;
  _dc.addEventListener('touchstart',function(e){e.preventDefault();_dTouchLastY=_dRawY(e);if(_dState==='menu') _dStartGame();},{passive:false});
  _dc.addEventListener('touchmove',function(e){e.preventDefault();if(_dTouchLastY===null) return;var cy=_dRawY(e);var r=_dc.getBoundingClientRect();var delta=((cy-_dTouchLastY)/r.height)*_dH;_dMoveBy(delta);_dTouchLastY=cy;},{passive:false});
  _dc.addEventListener('touchend',function(e){e.preventDefault();_dTouchLastY=null;},{passive:false});
  _dc.addEventListener('mousedown',function(e){if(_dState==='menu') _dStartGame();});
  // mouse: the bird follows the pointer's height directly, no button held (touch stays a relative drag, above)
  _dc.addEventListener('mousemove',function(e){if(_dState!=='playing') return;var r=_dc.getBoundingClientRect();_dMoveBy((e.clientY-r.top)/r.height*_dH-_dPlayer.y);});
}
window.openDodgeGame=function(){
  try{gpvQueue();}catch(e){}
  var ov=document.getElementById('dodge-overlay');
  ov.classList.add('open');
  _dArtLoad();
  _dc=document.getElementById('dodge-canvas');
  _dctx=_dc.getContext('2d');
  _dResize();
  _dg._resizeHandler=function(){if(_dg.active) _dResize();};
  window.addEventListener('resize',_dg._resizeHandler);
  _dBindListeners();
  try{localStorage.removeItem('dodge_best');}catch(e){}_dBest=soloBestGet('dodge');
  try{var ss=localStorage.getItem('dodge_sfx');if(ss!==null) _dSfxOn=ss!=='0';}catch(e){}
  var sfxToggle=document.getElementById('dodge-sfx-toggle');
  if(sfxToggle){sfxToggle.className='dodge-toggle'+(_dSfxOn?' on':'');sfxToggle.onclick=function(){_dSfxOn=!_dSfxOn;this.className='dodge-toggle'+(_dSfxOn?' on':'');try{localStorage.setItem('dodge_sfx',_dSfxOn?'1':'0');}catch(e){}};}
  document.getElementById('dodge-btn-start').onclick=function(){_dStartGame();};
  document.getElementById('dodge-btn-retry').onclick=function(){_dStartGame();};
  document.getElementById('dodge-btn-pause').onclick=function(){_dPause();};
  document.getElementById('dodge-btn-resume').onclick=function(){_dResume();};
  document.getElementById('dodge-btn-settings').onclick=function(){_dSettingsFrom='pause';document.getElementById('dodge-pause').style.display='none';document.getElementById('dodge-settings').style.display='flex';};
  document.getElementById('dodge-btn-exit').onclick=function(){_dSaveBest();_dState='menu';closeDodgeGame();};
  document.getElementById('dodge-btn-leave').onclick=function(){_dState='menu';closeDodgeGame();};
  document.getElementById('dodge-start-gear').onclick=function(e){e.stopPropagation();_dSettingsFrom='start';document.getElementById('dodge-start').style.display='none';document.getElementById('dodge-settings').style.display='flex';};
  document.getElementById('dodge-settings-back').onclick=function(){document.getElementById('dodge-settings').style.display='none';if(_dSettingsFrom==='start') document.getElementById('dodge-start').style.display='flex';else document.getElementById('dodge-pause').style.display='flex';};
  var bestEl=document.getElementById('dodge-start-best');
  if(bestEl) bestEl.textContent=_dBest>0?_t('dodgeBest').replace('{n}',_dBest):'';
  _dDrawStartBird();_soloBoardLoad('dodge');_soloTickets('dodge');_soloResend('dodge');
  _dState='menu';_dg.active=true;
  _dInit();_dLastT=performance.now();
  document.getElementById('dodge-hud').style.opacity='0';
  document.getElementById('dodge-start').style.display='flex';
  document.getElementById('dodge-death').style.display='none';
  document.getElementById('dodge-death').classList.remove('visible');
  document.getElementById('dodge-pause').style.display='none';
  document.getElementById('dodge-settings').style.display='none';
  _dLoop(_dLastT);
  try{applyTranslations();}catch(e){}
};

function _dSaveBest(){if(_dImpossible()) return; if(_dScore>_dBest){_dBest=_dScore;soloBestSet('dodge',_dBest);} if(_dState==='paused') _soloFinish(_dRec,_dTick,_dScore);}
// Anti-cheat: the most a run can score in _dGameTime seconds (top speed the whole time plus an unbroken orb combo).
// A run above it was changed from outside the game (debugger or script), so it ends at once and never becomes a best score.
function _dImpossible(){var t=_dGameTime||0,n=Math.floor(t/1.2)+2;return _dCheat||_dScore>420*.12*t+15*n*(n+1)/2+20;}
_soloReplayers.dodge=function(rec,end){
  return _soloReplayRun(rec,end,{
    init:function(seed,vw,vh){ _dDims(vw,vh);_dStars=[];_dInit(seed);_dState='playing'; },
    alive:function(){ return _dState==='playing'; },
    step:function(){ _dUpdate(SOLO_STEP); },
    apply:function(c,v){ if(c===5) _dSetY(+v); else if(c===3) _dDims(Math.floor(v/65536),v%65536); },
    score:function(){ return _dScore; }
  });
};
window.closeDodgeGame=function(){
  if(_dState==='playing'){_dPause();return;}
  document.getElementById('dodge-overlay').classList.remove('in-run');
  setTimeout(function(){try{gpvQueue();}catch(e){}},50);
  try{soloBestRender();}catch(e){}
  var ov=document.getElementById('dodge-overlay');
  ov.classList.remove('open');
  _dg.active=false;
  if(_dFrameId){cancelAnimationFrame(_dFrameId);_dFrameId=null;}
  if(_dg._resizeHandler) window.removeEventListener('resize',_dg._resizeHandler);
};
})();

// ══════════ SKY HOP (tower platformer) ══════════
(function(){
var _twg={active:false};
var _twc,_twctx,_twW,_twH,_twdpr,_twShown=0;
var _twS=1,_twVW=0,_twOX=0;
var _twState,_twPlayer,_twPlats,_twParts,_twPopups,_twStars,_twClouds,_twGot=[];
var _twNow=performance.now.bind(performance),_twRealT0=0,_twW0=0;   // anti-cheat: the real clock, kept before any console script can replace it
var _twScore,_twBest=0,_twCamY,_twMaxY,_twGameTime,_twBounceY=0,_twCheat=false;
var _twFrameId,_twLastT=0;
var _twShakeX=0,_twShakeY=0,_twShakeD=0;
var _twAudioCtx=null,_twSfxOn=true,_twSettingsFrom='start';
var _twCompressor=null;
var _twCoins=[],_twCombo=0,_twComboT=0;
var _twArpNotes=[523,587,659,784,880,1047,1175,1319,1568,1760,2093];
var _twMoveDir=0;
var _twKeysDown={};
var _twTouchId=null;
var _twGRAV=1400,_twJUMP=-680,_twMOVE=220;
var _twPLAT_GAP_MIN=70,_twPLAT_GAP_MAX=115;
// Every platform is placed within jump range of the one before it. A jump rises _twJUMP^2/(2*_twGRAV) = 165px, but at
// the 20fps frame-time cap the integration loses ~17px of that, so the vertical gap stays well under it and sideways
// reach is worked out for that worst case, then scaled down so a jump never needs a perfect input.
var _twGAP_CAP=135,_twREACH_SAFE=.8,_twLastPlat=null;
var _twGenY=0;
var _twPX_PER_M=50,_twY0=0,_twLandY=0;   // _twY0: the first platform = 0 m; _twLandY: the highest platform landed on
// After a fall the camera goes down with the player, so the platforms below can be seen and landed on. The run ends _twFall px
// below the highest point reached (on a normal phone: about three platforms under the last one).
var _twBACK=1.5,_twFALL_MIN=560,_twFall=560,_twTopY=0;
var _twRnd=Math.random,_twRec=null,_twTick=0,_twAcc=0,_twRecDir=0,_twSimDir=0;   // seeded course generator, the run's record, steps played

function _twPick(arr){return arr[Math.floor(Math.random()*arr.length)];}

function _twSkyColor(alt){
  // a climb from a clear afternoon, through sunset and dusk, into night and then space
  var S=[[0,92,160,214],[60,120,178,222],[160,236,150,104],[300,178,84,120],[500,72,44,104],[800,24,22,58],[1400,9,9,24]];
  for(var i=0;i<S.length-1;i++){if(alt<=S[i+1][0]){var t=(alt-S[i][0])/(S[i+1][0]-S[i][0]);return[S[i][1]+(S[i+1][1]-S[i][1])*t,S[i][2]+(S[i+1][2]-S[i][2])*t,S[i][3]+(S[i+1][3]-S[i][3])*t];}}
  return[S[S.length-1][1],S[S.length-1][2],S[S.length-1][3]];
}

var _twLastSfxT=0;
function _twEnsureAudio(){
  if(!_twAudioCtx){try{_twAudioCtx=new(window.AudioContext||window.webkitAudioContext)();}catch(e){return;}}
  if(_twAudioCtx.state==='suspended') _twAudioCtx.resume();
  if(_twAudioCtx&&!_twCompressor){_twCompressor=_twAudioCtx.createGain();_twCompressor.gain.value=0.7;_twCompressor.connect(_twAudioCtx.destination);}
}
function _twOut(){return _twCompressor||(_twAudioCtx&&_twAudioCtx.destination);}
function _twCleanup(nodes){for(var i=0;i<nodes.length;i++){try{nodes[i].disconnect();}catch(e){}}}
function _twSfx(type,comboN){
  if(!_twSfxOn) return;_twEnsureAudio();if(!_twAudioCtx) return;
  var ctx=_twAudioCtx,now=ctx.currentTime,out=_twOut();
  if(type==='jump'){
    var o1=ctx.createOscillator(),g1=ctx.createGain();
    o1.type='sine';o1.frequency.setValueAtTime(523,now);o1.frequency.exponentialRampToValueAtTime(1047,now+.07);
    g1.gain.setValueAtTime(.25,now);g1.gain.exponentialRampToValueAtTime(.001,now+.12);
    o1.connect(g1);g1.connect(out);o1.start(now);o1.stop(now+.13);
    o1.onended=function(){_twCleanup([o1,g1]);};
    var o2=ctx.createOscillator(),g2=ctx.createGain();
    o2.type='triangle';o2.frequency.setValueAtTime(784,now+.01);o2.frequency.exponentialRampToValueAtTime(1568,now+.08);
    g2.gain.setValueAtTime(0,now);g2.gain.linearRampToValueAtTime(.12,now+.01);g2.gain.exponentialRampToValueAtTime(.001,now+.1);
    o2.connect(g2);g2.connect(out);o2.start(now);o2.stop(now+.11);
    o2.onended=function(){_twCleanup([o2,g2]);};
  }
  else if(type==='collect'){
    if(now-_twLastSfxT<.05) return;_twLastSfxT=now;
    var note=_twArpNotes[Math.min((comboN||1)-1,_twArpNotes.length-1)]*2*(.99+Math.random()*.02);
    [[1,.16,.09],[2.76,.07,.05],[5.4,.03,.03]].forEach(function(pt,ix){
      var o=ctx.createOscillator(),g=ctx.createGain(),st=now+ix*.004;
      o.type=ix?'sine':'triangle';o.frequency.setValueAtTime(note*pt[0],st);
      g.gain.setValueAtTime(0,st);g.gain.linearRampToValueAtTime(pt[1],st+.003);g.gain.exponentialRampToValueAtTime(.001,st+pt[2]+.04);
      o.connect(g);g.connect(out);o.start(st);o.stop(st+pt[2]+.05);
      o.onended=function(){_twCleanup([o,g]);};
    });
    var o3=ctx.createOscillator(),g3=ctx.createGain(),st3=now+.06;
    o3.type='triangle';o3.frequency.setValueAtTime(note*1.5,st3);
    g3.gain.setValueAtTime(0,st3);g3.gain.linearRampToValueAtTime(.07,st3+.004);g3.gain.exponentialRampToValueAtTime(.001,st3+.09);
    o3.connect(g3);g3.connect(out);o3.start(st3);o3.stop(st3+.1);
    o3.onended=function(){_twCleanup([o3,g3]);};
  }
  else if(type==='comboBreak'){
    var o=ctx.createOscillator(),g=ctx.createGain();
    o.type='triangle';o.frequency.setValueAtTime(600,now);o.frequency.exponentialRampToValueAtTime(200,now+.2);
    g.gain.setValueAtTime(.2,now);g.gain.exponentialRampToValueAtTime(.001,now+.25);
    o.connect(g);g.connect(out);o.start(now);o.stop(now+.26);
    o.onended=function(){_twCleanup([o,g]);};
  }
  else if(type==='crumble'){
    [[170,95,0],[130,75,.05]].forEach(function(q){   // two soft, low knocks, like a bit of earth giving way
      var o=ctx.createOscillator(),g=ctx.createGain(),st=now+q[2];
      o.type='sine';o.frequency.setValueAtTime(q[0],st);o.frequency.exponentialRampToValueAtTime(q[1],st+.08);
      g.gain.setValueAtTime(0,st);g.gain.linearRampToValueAtTime(.09,st+.008);g.gain.exponentialRampToValueAtTime(.001,st+.11);
      o.connect(g);g.connect(out);o.start(st);o.stop(st+.12);
      o.onended=function(){_twCleanup([o,g]);};
    });
  }
  else if(type==='death'){
    var o=ctx.createOscillator(),g=ctx.createGain();
    o.type='sawtooth';o.frequency.setValueAtTime(400,now);o.frequency.linearRampToValueAtTime(80,now+.5);
    g.gain.setValueAtTime(.3,now);g.gain.linearRampToValueAtTime(.001,now+.5);
    o.connect(g);g.connect(out);o.start(now);o.stop(now+.51);
    o.onended=function(){_twCleanup([o,g]);};
  }
}

function _twDrawStartChar(){
  var bc=document.getElementById('tower-start-char');if(!bc) return;
  var bctx=bc.getContext('2d');bc.width=180;bc.height=180;bctx.clearRect(0,0,180,180);
  bctx.save();bctx.translate(90,95);bctx.scale(4,4);
  _twDrawCharStatic(bctx,0,0,1,0,0,0);
  bctx.restore();
}

function _twDrawCharStatic(ctx,x,y,scaleX,scaleY2,tilt,eyeDir,vyNorm){
  var vn=vyNorm||0;
  _flatCat(ctx,{x:x,y:y,sx:scaleX||1,sy:1+(scaleY2||0),tilt:tilt,eye:eyeDir,mood:vn<-.3?'up':vn>.3?'down':'idle'});
}

function _twDims(vw,vh){
  // phones: the world is the screen. Wide screens: a portrait play column in the middle, drawn larger, with the sky around it
  _twS=vw>=700?Math.max(1,vh/720):1;
  _twVW=vw/_twS;_twH=vh/_twS;
  _twW=Math.min(_twVW,460);_twOX=(_twVW-_twW)/2;
}
function _twSharp(){
  var vw=window.innerWidth,vh=window.innerHeight;_twdpr=_soloDpr(vw,vh);
  _twc.width=vw*_twdpr;_twc.height=vh*_twdpr;
  _twctx.setTransform(_twdpr*_twS,0,0,_twdpr*_twS,0,0);
}
function _twResize(){
  var vw=window.innerWidth,vh=window.innerHeight;
  _twDims(vw,vh);
  if(_twState==='playing'||_twState==='paused') _soloEv(_twRec,_twTick,3,(vw|0)*65536+(vh|0));
  _twSharp();
  _twInitStars();
}

function _twInitStars(){
  _twStars=[];
  for(var i=0;i<70;i++) _twStars.push({x:Math.random()*_twVW,y:Math.random()*_twH,size:.5+Math.random()*1.4,speed:.02+Math.random()*.08,alpha:.25+Math.random()*.5});
  _twClouds=[];
  for(var i=0;i<14;i++){var d=.15+Math.random()*.5;_twClouds.push({x:Math.random()*_twVW,y:Math.random()*(_twH+240),w:(60+Math.random()*90)*(.6+d),d:d});}
}

function _twShake(a){_twShakeD=Math.max(_twShakeD,a);}
// Coin pickup (v281): the coin hops up and flips away, a few hand-inked strokes flick out, and the points appear on a
// small crooked paper tag (Paper Arcade look). Purely cosmetic: Math.random only, nothing here touches the replay.
function _twGotCoin(coin,pts,combo){
  for(var i=0;i<_twGot.length;i++) if(_twGot[i].t<.72) _twGot[i].t=.72;   // older tag steps aside (fades) for the new one
  var rays=[],n=4+(Math.random()*2|0),a0=Math.random()*6.28;
  for(var i=0;i<n;i++) rays.push({a:a0+i*6.28/n+(Math.random()-.5)*.7,l:7+Math.random()*8,b:(Math.random()-.5)*4});
  var q=[];for(var i=0;i<8;i++) q.push((Math.random()-.5)*3.2);
  _twGot.push({x:coin.x,y:coin.y,r:coin.r,t:0,pts:pts,combo:combo,rot:(Math.random()<.5?-1:1)*(.06+Math.random()*.12),
    rays:rays,q:q,dx:(coin.x<_twW/2?1:-1)*(16+Math.random()*10)});
}
function _twEase(t){t=Math.max(0,Math.min(1,t));return 1-(1-t)*(1-t)*(1-t);}
function _twDrawGot(c,font){
  var INK='#1D1A16';
  for(var i=0;i<_twGot.length;i++){var g=_twGot[i],t=g.t,gx=g.x,gy=g.y-_twCamY;
    // 1) the coin itself: quick hop up, fast flip, shrinks away
    if(t<.3){var k=t/.3,hy=gy-_twEase(k)*26,sc=(k<.35?1+k*.7:1.25*(1-(k-.35)/.65))||0,fl=Math.abs(Math.cos(t*38));
      if(sc>.05){
        if(_twArt()&&_twAF.coin1){var nm=fl>.8?'coin1':fl>.55?'coin2':fl>.3?'coin3':'coin4',f=_twAF[nm],h=g.r*2.6*sc,w=h*f[2]/f[3];_twSpr(nm,gx-w/2,hy-h/2,w,h);}
        else{c.save();c.translate(gx,hy);c.scale(Math.max(.2,fl)*sc,sc);c.fillStyle='#FFC531';c.strokeStyle=INK;c.lineWidth=2;
          c.beginPath();for(var j=0;j<8;j++){var aa=j*.785,rr=g.r+1+g.q[j]*.4;c.lineTo(Math.cos(aa)*rr,Math.sin(aa)*rr);}c.closePath();c.fill();c.stroke();c.restore();}
      }}
    // 2) hand-inked flicks around where the coin was
    if(t>.03&&t<.34){var k=(t-.03)/.31,out=_twEase(k),len=1-k;
      c.strokeStyle=INK;c.lineCap='round';c.lineWidth=2.6;c.globalAlpha=k>.6?1-(k-.6)/.4:1;
      for(var j=0;j<g.rays.length;j++){var r=g.rays[j],ca=Math.cos(r.a),sa=Math.sin(r.a),r0=g.r+3+out*9,r1=r0+r.l*len;
        c.beginPath();c.moveTo(gx+ca*r0,gy-10+sa*r0);c.quadraticCurveTo(gx+ca*(r0+r1)/2-sa*r.b,gy-10+sa*(r0+r1)/2+ca*r.b,gx+ca*r1,gy-10+sa*r1);c.stroke();}}
    // 3) crooked paper tag with the points
    if(t>.07){var k=(t-.07)/.83,pop=k<.12?.6+k/.12*.55:k<.22?1.15-(k-.12)/.1*.15:1,al=k>.75?1-(k-.75)/.25:1,
        ty=gy-34-_twEase(k)*24,tx=gx+g.dx*(.4+.6*_twEase(k)),txt='+'+g.pts;
      c.save();c.globalAlpha=Math.max(0,al);c.translate(tx,ty);c.rotate(g.rot);c.scale(pop,pop);
      c.font=font;var w=c.measureText(txt).width+14,h=22,q=g.q,
        bg=g.combo>=3?'#FF5A36':g.combo==2?'#FFC531':'#FFF6DF';
      var path=function(ox,oy){c.beginPath();c.moveTo(-w/2+q[0]+ox,-h/2+q[1]+oy);c.lineTo(w/2+q[2]+ox,-h/2+q[3]*.6+oy);c.lineTo(w/2+q[4]*.6+ox,h/2+q[5]+oy);c.lineTo(-w/2+q[6]*.6+ox,h/2+q[7]*.6+oy);c.closePath();};
      c.fillStyle=INK;path(3,3);c.fill();
      c.fillStyle=bg;path(0,0);c.fill();c.lineWidth=2.4;c.lineJoin='round';c.strokeStyle=INK;c.stroke();
      c.fillStyle=INK;c.textAlign='center';c.textBaseline='middle';c.fillText(txt,0,1);
      c.restore();}
  }
  c.globalAlpha=1;c.textBaseline='alphabetic';
}
function _twAddPopup(x,y,text,col){_twPopups.push({x:x,y:y,text:text,color:col,life:.8,maxLife:.8});}

function _twSpawnParts(x,y,n,col,spr,life){
  for(var i=0;i<n;i++){var ang=Math.random()*Math.PI*2;var sp=spr*(.3+Math.random()*.7);_twParts.push({x:x,y:y,vx:Math.cos(ang)*sp,vy:Math.sin(ang)*sp,life:life*(.5+Math.random()*.5),maxLife:life,size:2+Math.random()*4,color:col,shape:Math.random()>.5?'c':'s'});}
}

function _twInit(seed){
  var tk=seed!=null; if(!tk) seed=_soloSeed();
  _twRnd=_soloRng(seed);_twRec=_soloRec('tower',seed,tk);_twTick=0;_twAcc=0;_twRecDir=0;_twSimDir=0;
  _twPlayer={x:_twW/2,y:0,vx:0,vy:0,squash:0,squashT:0,onGround:false};
  _twPlats=[];_twParts=[];_twPopups=[];_twGot=[];_twCoins=[];_twCombo=0;_twComboT=0;
  var startY=Math.round(_twH*0.45);
  _twScore=0;_twMaxY=startY-14;_twTopY=_twMaxY;_twY0=startY;_twLandY=startY;
  _twCamY=_twMaxY-_twH*0.65;_twGameTime=0;
  _twMoveDir=0;_twKeysDown={};_twTouchId=null;
  _twShakeX=0;_twShakeY=0;_twShakeD=0;
  _twGenY=startY;
  _twPlats.push({x:_twW/2-60,y:startY,w:120,type:'normal',phase:0,ox:0,crumbleT:0,dead:false});
  _twLastPlat={cx:_twW/2,w:120};
  _twPlayer.y=startY-14;
  _twPlayer.vy=_twJUMP;_twBounceY=_twPlayer.y;_twCheat=false;_twRealT0=_twNow();_twW0=_soloWT;_soloWStale=false;
  _twGenPlatforms(startY-_twH*2);
  document.getElementById('tower-score').textContent='0m';_twShown=0;
  var tce=document.getElementById('tower-combo');if(tce)tce.style.opacity='0';
}

// sideways distance the player covers between take-off and dropping back onto a platform `gap` px higher, at 20fps
function _twReach(gap){
  var v=-_twJUMP,h=gap+v*.025,d=v*v-2*_twGRAV*h;
  return d<0?0:_twMOVE*(v+Math.sqrt(d))/_twGRAV;
}
function _twGenPlatforms(upTo){
  if(_twGenY===0) _twGenY=30-(_twPLAT_GAP_MIN+_twRnd()*(_twPLAT_GAP_MAX-_twPLAT_GAP_MIN));
  var heightM=Math.max(0,-_twMaxY/_twPX_PER_M);
  var diff=Math.min(100,heightM*.4);
  while(_twGenY>upTo){
    var gap=_twPLAT_GAP_MIN+_twRnd()*(_twPLAT_GAP_MAX-_twPLAT_GAP_MIN);
    gap+=diff*.5;
    if(gap>_twGAP_CAP) gap=_twGAP_CAP;
    _twGenY-=gap;
    var types=['normal'];
    if(diff>3) types.push('normal','crumble');
    if(diff>8) types.push('moving','crumble');
    if(diff>16) types.push('moving','crumble','crumble');
    if(diff>30) types.push('moving','moving','crumble','crumble');
    if(diff>50) types.push('crumble','crumble','crumble');
    var type=types[Math.floor(_twRnd()*types.length)];
    var pw=type==='crumble'?55+_twRnd()*25:type==='moving'?65+_twRnd()*20:60+_twRnd()*30;
    pw=Math.max(40,pw-diff*.25);
    // worst case: take off from the far edge of the last platform (a 14px player overhang included) and land 10px inside
    // the near edge of this one; a moving platform may also have swung its full 60px away when the player arrives
    var lp=_twLastPlat,base=_twReach(gap)*_twREACH_SAFE-(lp.w/2+14)+(pw/2-10);
    var reach=base-(type==='moving'?60:0),margin=type==='moving'?60:0;
    var lo=Math.max(pw/2+margin,lp.cx-reach),hi=Math.min(_twW-pw/2-margin,lp.cx+reach);
    if(lo>hi){type='normal';reach=base;lo=Math.max(pw/2,lp.cx-reach);hi=Math.min(_twW-pw/2,lp.cx+reach);}
    var px=lo+_twRnd()*(hi-lo);
    _twLastPlat={cx:px,w:pw};
    _twPlats.push({x:px-pw/2,y:_twGenY,w:pw,type:type,phase:_twRnd()*_SOLO_2PI,ox:px-pw/2,crumbleT:0,dead:false,spd:2+diff*.04});
    if(Math.random()<.4&&type!=='crumble'){
      _twCoins.push({x:px,y:_twGenY-35,r:8,pulse:Math.random()*Math.PI*2,collected:false});
    }
  }
}

function _twUpdate(dt){
  if(_twState!=='playing'&&_twState!=='dead') return;
  _twGameTime+=dt;
  if(_twShakeD>0){_twShakeX=(Math.random()-.5)*_twShakeD*2;_twShakeY=(Math.random()-.5)*_twShakeD*2;_twShakeD*=.86;if(_twShakeD<.3){_twShakeD=0;_twShakeX=0;_twShakeY=0;}}

  if(_twState==='playing'){
    var dir;
    if(_soloSim) dir=_twSimDir;
    else{
      dir=_twMoveDir;
      if(_twKeysDown[37]||_twKeysDown[65]) dir=-1;
      if(_twKeysDown[39]||_twKeysDown[68]) dir=1;
      if(dir!==_twRecDir){ _twRecDir=dir; _soloEv(_twRec,_twTick,4,dir); }
    }
    _twPlayer.vx=dir*_twMOVE;
    _twPlayer.vy+=_twGRAV*dt;
    _twPlayer.x+=_twPlayer.vx*dt;
    _twPlayer.y+=_twPlayer.vy*dt;
    if(_twPlayer.x<14) _twPlayer.x=14;
    if(_twPlayer.x>_twW-14) _twPlayer.x=_twW-14;

    if(_twPlayer.squashT>0){_twPlayer.squashT-=dt;if(_twPlayer.squashT<=0) _twPlayer.squash=0;}


    if(_twPlayer.vy>0){
      var pr=14,pb=12;
      var px1=_twPlayer.x-pr,px2=_twPlayer.x+pr,py=_twPlayer.y+pb;
      for(var i=0;i<_twPlats.length;i++){
        var p=_twPlats[i];if(p.dead) continue;
        var platX=p.type==='moving'?p.x+_soloSin(_twGameTime*(p.spd||2)+p.phase)*60:p.x;
        if(px2>platX&&px1<platX+p.w&&py>=p.y&&py-_twPlayer.vy*dt<=p.y+8){
          _twPlayer.y=p.y-pb;
          _twPlayer.vy=_twJUMP;
          if(_twPlayer.y>_twBounceY+1) _twTopY=_twPlayer.y-165;   // landed lower: the camera settles around this platform
          _twBounceY=_twPlayer.y;if(p.y<_twLandY) _twLandY=p.y;
          _twPlayer.squash=1;_twPlayer.squashT=.15;
          _twSfx('jump');
          _twSpawnParts(_twPlayer.x,p.y,5,'#FFFFFF',70,.22);
          if(p.type==='crumble'){
            p.crumbleT=.3;
          }
          break;
        }
      }
    }

    for(var i=_twPlats.length-1;i>=0;i--){
      var p=_twPlats[i];
      if(p.dead&&p.backT>0){p.backT-=dt;if(p.backT<=0){p.dead=false;p.deadT=undefined;p.bornT=_twGameTime;}}   // a broken platform grows back: without it the gap is higher than a jump and a player who fell could not climb again
      if(p.type==='crumble'&&p.crumbleT>0){
        p.crumbleT-=dt;
        if(p.crumbleT<=0){
          p.dead=true;p.backT=_twBACK;p.deadT=_twGameTime;   // deadT: drawing only (the falling pieces)
          _twSfx('crumble');
          var cx=p.x+p.w/2;
          _twSpawnParts(cx,p.y,12,'#6a5a4e',120,.4);
          _twSpawnParts(cx,p.y,6,'#8a7a6e',80,.3);
        }
      }
    }

    // Anti-cheat ("flying"): a jump can never rise faster than the jump speed or higher than its arc above the last
    // platform (680^2 / (2*1400) = 165px). Anything past that was changed from outside the game, so the run ends at once and never sets a best.
    if(!_soloSim&&(_twPlayer.vy<-681||_twPlayer.y<_twBounceY-190||_twGRAV!==1400||_twJUMP!==-680||_twFALL_MIN!==560||_twBACK!==1.5||dt>.0501||_twGameTime>(_twNow()-_twRealT0)/1000+1||_soloAhead(_twGameTime,_twW0)))_twCheat=true;
    if(_twPlayer.y<_twMaxY) _twMaxY=_twPlayer.y;
    if(_twPlayer.y<_twTopY) _twTopY=_twPlayer.y;
    _twFall=Math.max(_twFALL_MIN,_twH*.35+30);
    var lowCam=_twMaxY+_twFall-30-_twH,falling=_twPlayer.y>_twBounceY+6;   // lowCam: the last platform you can land on is at the bottom of the screen
    var targetCam=Math.min(lowCam,falling?Math.max(_twTopY-_twH*.65,_twPlayer.y-_twH*.4):_twTopY-_twH*.65);
    _twCamY+=(targetCam-_twCamY)*(falling?9:5)*dt;
    _twScore=Math.max(0,Math.floor((_twY0-_twLandY)/_twPX_PER_M));   // metres from the first platform to the highest one landed on
    if(_twScore!==_twShown){_twShown=_twScore;document.getElementById('tower-score').textContent=_twScore+'m';}

    _twGenPlatforms(_twCamY-_twH);
    for(var i=_twPlats.length-1;i>=0;i--){
      if(_twPlats[i].y>_twMaxY+_twFall+20) _twPlats.splice(i,1);
    }


    if(_twComboT>0){_twComboT-=dt;if(_twComboT<=0){if(_twCombo>1)_twSfx('comboBreak');_twCombo=0;var ce=document.getElementById('tower-combo');if(ce)ce.style.opacity='0';}}

    for(var ci=_twCoins.length-1;ci>=0;ci--){
      var coin=_twCoins[ci];coin.pulse+=dt*5;
      if(coin.y>_twCamY+_twH+100){_twCoins.splice(ci,1);continue;}
      if(!coin.collected){
        var cdx=_twPlayer.x-coin.x,cdy=_twPlayer.y-coin.y,cd=_soloHyp(cdx,cdy);
        if(cd<50&&cd>0){var pull=(1-cd/50)*180*dt;coin.x+=(cdx/cd)*pull;coin.y+=(cdy/cd)*pull;}
        if(cd<18){
          coin.collected=true;_twCombo++;_twComboT=3;
          _twSfx('collect',_twCombo);
          _twGotCoin(coin,_twCombo*5,_twCombo);
          var ce=document.getElementById('tower-combo');
          if(ce&&_twCombo>1){ce.textContent='x'+_twCombo;ce.style.opacity='1';ce.classList.remove('pop');void ce.offsetWidth;ce.classList.add('pop');}
          _twCoins.splice(ci,1);
        }
      }
    }

    if(_twPlayer.y>_twMaxY+_twFall){
      _twDie();
    }
  }

  for(var i=_twGot.length-1;i>=0;i--){_twGot[i].t+=dt;if(_twGot[i].t>.9) _twGot.splice(i,1);}
  for(var i=_twPopups.length-1;i>=0;i--){var p=_twPopups[i];p.y-=40*dt;p.life-=dt;if(p.life<=0) _twPopups.splice(i,1);}
  for(var i=_twParts.length-1;i>=0;i--){var p=_twParts[i];p.x+=p.vx*dt;p.y+=p.vy*dt;p.vy+=400*dt;p.life-=dt;if(p.life<=0) _twParts.splice(i,1);}
}

function _twDie(){
  _twState='dead';
  _twSfx('death');
  _twSetDir(0);_twShowControls(false);
  _twShake(14);
  _twSpawnParts(_twPlayer.x,_twPlayer.y,30,'#FF6B4A',300,.6);
  _twSpawnParts(_twPlayer.x,_twPlayer.y,15,'#fff',200,.4);
  var isNew=_twScore>_twBest;
  if(_twCheat) isNew=false;
  if(isNew){_twBest=_twScore;soloBestSet('tower',_twBest);}
  if(!_twCheat) _soloFinish(_twRec,_twTick,_twScore);
  setTimeout(function(){
    document.getElementById('tower-death-msg').textContent=_twDeathMsg();
    document.getElementById('tower-death-lbl').textContent=isNew?_t('towerNewBest'):_t('towerHeight');
    var bestEl=document.getElementById('tower-best');
    bestEl.textContent=isNew?'':_t('towerBest').replace('{n}',_twBest);
    bestEl.style.display=isNew?'none':'';
    document.getElementById('tower-btn-retry').textContent=_twRetryText();
    var dd=document.getElementById('tower-death');dd.style.display='flex';dd.offsetHeight;dd.classList.add('visible');
    var fc=document.getElementById('tower-final'),fs=_twScore,fi=0;fc.textContent='0m';
    var fiv=setInterval(function(){fi+=Math.max(1,Math.ceil(fs/20));if(fi>=fs){fi=fs;clearInterval(fiv);}fc.textContent=fi+'m';},30);
  },600);
}

function _twDeathMsg(){
  var isNew=_twScore>_twBest||(arguments[0]==='new');
  var pool;
  if(isNew) pool=['towerDeathBest1','towerDeathBest2','towerDeathBest3'];
  else if(_twScore>=200) pool=['towerDeathHigh1','towerDeathHigh2','towerDeathHigh3','towerDeathHigh4','towerDeathHigh5'];
  else if(_twScore>=50) pool=['towerDeathMid1','towerDeathMid2','towerDeathMid3','towerDeathMid4','towerDeathMid5'];
  else pool=['towerDeathLow1','towerDeathLow2','towerDeathLow3','towerDeathLow4','towerDeathLow5'];
  return _t(_twPick(pool));
}

function _twRetryText(){
  return _t(_twPick(['towerRetry1','towerRetry2','towerRetry3','towerRetry4','towerRetry5']));
}

// ── artist art (v277): Kenney "Jumper Pack" + "Background Elements Remastered" (CC0) in /art/tower.png (see CREDITS.md).
// Looks only. Until the picture loads, the older hand-coded drawing is used.
var _twAF={"hills2":[0,0,512,334],"hills4":[0,336,512,288],"hills3":[0,626,512,246],"cloud2":[514,626,150,119],"sun":[666,626,96,100],"cloud3":[764,626,150,97],"cloud7":[0,874,150,97],"moon":[152,874,90,92],"cloud1":[244,874,150,89],"cloud5":[396,874,150,89],"deco_mushroom_red":[548,874,48,59],"deco_mushroom_brown":[598,874,48,50],"coin1":[648,874,48,48],"coin2":[698,874,38,48],"coin3":[738,874,29,48],"coin4":[769,874,9,48],"plat_grass":[780,874,190,47],"plat_sand_broken":[0,973,190,47],"plat_wood":[192,973,190,47],"plat_stone":[384,973,190,47],"plat_snow":[576,973,190,47],"deco_grass1":[768,973,48,47],"deco_grass2":[818,973,48,41]};
var _twImg=null;
function _twArtLoad(){
  if(_twImg||typeof Image==='undefined'||typeof __SOLO_SIM__!=='undefined') return;
  try{_twImg=new Image();_twImg.src='/art/tower.png?v=277';}catch(e){_twImg=null;}
}
function _twArt(){return !!(_twImg&&_twImg.complete&&_twImg.naturalWidth>0);}
function _twSpr(n,x,y,w,h){var f=_twAF[n];if(f)_twctx.drawImage(_twImg,f[0],f[1],f[2],f[3],x,y,w,h);}
function _twSprW(n,x,y,w){var f=_twAF[n];if(f)_twctx.drawImage(_twImg,f[0],f[1],f[2],f[3],x,y,w,w*f[3]/f[2]);}
function _twRgb(a){return 'rgb('+(a[0]|0)+','+(a[1]|0)+','+(a[2]|0)+')';}
function _twDrawBgArt(altM){
  var c=_twctx,g=c.createLinearGradient(0,0,0,_twH);
  g.addColorStop(0,_twRgb(_twSkyColor(Math.max(0,altM+_twH/_twPX_PER_M))));g.addColorStop(1,_twRgb(_twSkyColor(Math.max(0,altM))));
  c.fillStyle=g;c.fillRect(-20,-20,_twVW+40,_twH+40);
  var starA=altM<350?0:altM>650?1:(altM-350)/300;
  if(starA>0){c.globalAlpha=starA;c.fillStyle='#FFF6D8';for(var i=0;i<_twStars.length;i++){var s=_twStars[i];var sy=(s.y-_twCamY*s.speed)%_twH;if(sy<0) sy+=_twH;
    var z=s.size>1.2?2.5:1.5;c.fillRect(s.x,sy,z,z);}c.globalAlpha=1;}
  var cx=_twOX+_twW-70;
  if(altM<420){var sy=70+altM*.55;_twSpr('sun',cx-36,sy-37,72,75);}
  if(altM>380){c.globalAlpha=Math.min(1,(altM-380)/120);_twSpr('moon',cx-30,66,60,61);c.globalAlpha=1;}
  // the town and hills you start from, sinking away as you climb
  var G=Math.round(_twH*.45)+90,gy=G-_twCamY;
  if(gy-500<_twH){var L=[['hills2',.7,.85],['hills3',.85,.8],['hills4',1,.75]];
    for(var l=0;l<3;l++){var f=_twAF[L[l][0]],w=f[2]*L[l][2],h=f[3]*L[l][2],y=G-_twCamY*L[l][1]-h+2;
      for(var x=-((l*137)%w);x<_twVW;x+=w-1) _twSpr(L[l][0],x,y,w,h);}
    c.fillStyle='#BCE6F4';c.fillRect(-20,gy,_twVW+40,_twH+40);}
  var cloudA=altM<450?1:altM>800?0:1-(altM-450)/350;
  if(cloudA>0&&_twClouds){var span=_twH+240;c.globalAlpha=cloudA*.9;
    for(var ci=0;ci<_twClouds.length;ci++){var cl=_twClouds[ci];var cy=(cl.y-_twCamY*cl.d)%span;if(cy<0) cy+=span;cy-=120;var w=cl.w*1.1;
      _twSprW('cloud'+[1,2,3,5,7][ci%5],cl.x-w/2,cy-w*.35,w);}
    c.globalAlpha=1;}
}
// a crumbled platform does not vanish: it breaks into 4 pieces that tip, fall and fade for .75 s (drawing only)
function _twDrawFall(p,art){
  if(p.deadT===undefined) return;
  var t=_twGameTime-p.deadT;if(t<0||t>.75) return;
  var c=_twctx,px=p.x,py=p.y-_twCamY,pw=p.w,f=_twAF.plat_sand_broken,w=pw+8,h=Math.max(14,w*47/190),N=4,k;
  for(k=0;k<N;k++){
    var u=(k+.5)/N-.5,dx=u*pw*.5*t*2.2,dy=260*t*t+30*t*(1+Math.abs(u)),rot=u*2.6*t;
    c.save();c.globalAlpha=Math.max(0,1-t/.75);c.translate(px-4+w*(k+.5)/N+dx,py-3+h/2+dy);c.rotate(rot);
    if(art&&f) c.drawImage(_twImg,f[0]+f[2]*k/N,f[1],f[2]/N,f[3],-w/N/2,-h/2,w/N+.5,h);
    else{c.fillStyle='#D9A15E';c.strokeStyle=_FL;c.lineWidth=2;c.beginPath();c.roundRect(-w/N/2+1,-7,w/N-2,14,3);c.fill();c.stroke();c.fillStyle='#F4CC8A';c.fillRect(-w/N/2+2,-6,w/N-4,4);}
    c.restore();
  }
}
function _twDrawPlatformArt(p){
  var c=_twctx;
  var px=p.type==='moving'?p.x+_soloSin(_twGameTime*(p.spd||2)+p.phase)*60:p.x;
  var py=p.y-_twCamY,pw=p.w;
  if(p.dead){_twDrawFall(p,true);return;}
  if(p.type==='crumble'&&p.crumbleT>0){var sh=(1-p.crumbleT/.3)*3;c.save();c.translate((Math.random()-.5)*sh,(Math.random()-.5)*sh);}
  var n=p.type==='moving'?'plat_snow':p.type==='crumble'?'plat_sand_broken':'plat_grass',w=pw+8,h=w*47/190;
  _twSpr(n,px-4,py-3,w,Math.max(14,h));
  if(p.type==='moving'){c.fillStyle=_FL;c.beginPath();c.moveTo(px-12,py+6);c.lineTo(px-6,py+1);c.lineTo(px-6,py+11);c.closePath();c.moveTo(px+pw+12,py+6);c.lineTo(px+pw+6,py+1);c.lineTo(px+pw+6,py+11);c.closePath();c.fill();}
  if(p.type==='crumble'&&p.crumbleT>0) c.restore();
}
function _twDrawCoinArt(coin){
  var csy=coin.y-_twCamY,sq=Math.abs(Math.cos(coin.pulse*.6)),n=sq>.8?'coin1':sq>.55?'coin2':sq>.3?'coin3':'coin4',f=_twAF[n],h=coin.r*2.6,w=h*f[2]/f[3];
  _twSpr(n,coin.x-w/2,csy-h/2,w,h);
}

function _twDrawPlatform(p){
  var c=_twctx,L=_FL;
  var px=p.type==='moving'?p.x+_soloSin(_twGameTime*(p.spd||2)+p.phase)*60:p.x;
  var py=p.y-_twCamY,pw=p.w;
  if(p.dead){_twDrawFall(p,false);return;}
  if(p.type==='crumble'&&p.crumbleT>0){var sh=(1-p.crumbleT/.3)*3;c.save();c.translate((Math.random()-.5)*sh,(Math.random()-.5)*sh);}
  var side,top;
  if(p.type==='moving'){side='#4AA8D8';top='#CFF4FF';}
  else if(p.type==='crumble'){side='#D9A15E';top='#F4CC8A';}
  else{side='#9B6A43';top='#7ED957';}
  c.lineJoin='round';c.lineWidth=2.4;c.strokeStyle=L;
  c.fillStyle=side;c.beginPath();c.roundRect(px,py,pw,14,3);c.fill();
  c.fillStyle=top;c.fillRect(px+1,py+1,pw-2,5);
  c.beginPath();c.moveTo(px,py+6);c.lineTo(px+pw,py+6);c.stroke();
  c.beginPath();c.roundRect(px,py,pw,14,3);c.stroke();
  if(p.type==='crumble'){c.lineWidth=1.6;c.beginPath();c.moveTo(px+pw*.32,py+6);c.lineTo(px+pw*.38,py+10);c.lineTo(px+pw*.33,py+14);c.moveTo(px+pw*.7,py+6);c.lineTo(px+pw*.64,py+11);c.stroke();}
  else if(p.type==='moving'){c.fillStyle='#fff';c.fillRect(px+5,py+2,8,2);c.fillStyle=L;c.beginPath();c.moveTo(px-8,py+7);c.lineTo(px-3,py+3);c.lineTo(px-3,py+11);c.closePath();c.moveTo(px+pw+8,py+7);c.lineTo(px+pw+3,py+3);c.lineTo(px+pw+3,py+11);c.closePath();c.fill();}
  else{c.fillStyle='#7E5232';c.fillRect(px+pw*.25,py+9,3,2);c.fillRect(px+pw*.62,py+10,3,2);}
  if(p.type==='crumble'&&p.crumbleT>0) c.restore();
}

function _twDrawPlayer(){
  if(!_twPlayer||_twState==='dead') return;
  var c=_twctx,px=_twPlayer.x,py=_twPlayer.y-_twCamY;
  var tilt=_twPlayer.vx/_twMOVE*10;
  var eyeDir=_twPlayer.vx>10?1:_twPlayer.vx<-10?-1:0;
  var sqS=_twPlayer.squash,sX=1+sqS*.3,sY2=-sqS*.2;
  var rising=_twPlayer.vy<-100;
  if(rising&&sqS===0) sY2=.12;
  if(!rising&&sqS===0&&_twPlayer.vy>200) sY2=-.06;
  _twDrawCharStatic(c,px,py,sX*1.2,(1+sY2)*1.2-1,tilt,eyeDir,_twPlayer.vy/800);
}

function _twDraw(){
  var c=_twctx,L=_FL,art=_twArt();
  c.save();c.translate(_twShakeX,_twShakeY);
  var altM=-_twCamY/_twPX_PER_M;
  if(art) _twDrawBgArt(altM); else {
  // sky: flat bands, 4 m each, each one solid colour for its height
  var B=4*_twPX_PER_M,k0=Math.floor(-(_twCamY+_twH)/B),k1=Math.ceil(-_twCamY/B);
  for(var k=k0;k<=k1;k++){var col=_twSkyColor(Math.max(0,k*4+2));c.fillStyle='rgb('+(col[0]|0)+','+(col[1]|0)+','+(col[2]|0)+')';
    var y0=-(k+1)*B-_twCamY;c.fillRect(-20,Math.floor(y0),_twVW+40,Math.ceil(B)+1);}
  var starA=altM<350?0:altM>650?1:(altM-350)/300;
  if(starA>0){c.globalAlpha=starA;c.fillStyle='#FFF6D8';for(var i=0;i<_twStars.length;i++){var s=_twStars[i];var sy=(s.y-_twCamY*s.speed)%_twH;if(sy<0) sy+=_twH;
    var z=s.size>1.2?2.5:1.5;c.fillRect(s.x,sy,z,z);}c.globalAlpha=1;}
  // sun sets as you climb, the moon takes over at night
  var cx=_twOX+_twW-70;
  if(altM<420){var sy=70+altM*.55;c.fillStyle=altM<160?'#FFE36E':'#FFB25B';c.beginPath();c.arc(cx,sy,30,0,Math.PI*2);c.fill();}
  if(altM>380){c.globalAlpha=Math.min(1,(altM-380)/120);c.fillStyle='#F2EEDC';c.beginPath();c.arc(cx,96,24,0,Math.PI*2);c.fill();
    c.fillStyle='#D6D0B8';c.beginPath();c.arc(cx-8,90,5,0,Math.PI*2);c.arc(cx+7,104,3.5,0,Math.PI*2);c.fill();c.globalAlpha=1;}
  var cloudA=altM<450?1:altM>800?0:1-(altM-450)/350;
  if(cloudA>0&&_twClouds){var span=_twH+240;c.globalAlpha=cloudA;c.fillStyle='#FFFFFF';
    for(var ci=0;ci<_twClouds.length;ci++){var cl=_twClouds[ci];var cy=(cl.y-_twCamY*cl.d)%span;if(cy<0) cy+=span;cy-=120;var s=cl.w/80;
      c.beginPath();c.arc(cl.x-26*s,cy,13*s,Math.PI,0);c.arc(cl.x-4*s,cy-7*s,17*s,Math.PI,0);c.arc(cl.x+21*s,cy,11*s,Math.PI,0);c.closePath();c.fill();}
    c.globalAlpha=1;}
  }
  if(_twOX>0){c.fillStyle='rgba(34,22,58,.16)';c.fillRect(-20,-20,_twOX+20,_twH+40);c.fillRect(_twOX+_twW,-20,_twOX+20,_twH+40);
    c.fillStyle=L;c.fillRect(_twOX-2,0,2,_twH);c.fillRect(_twOX+_twW,0,2,_twH);}
  c.translate(_twOX,0);
  var mStep=100*_twPX_PER_M;
  var startM=_twY0+Math.floor((_twCamY-_twH-_twY0)/mStep)*mStep;   // the lines count from the first platform, like the score
  c.font='800 12px '+_soloFont();c.textAlign='right';
  for(var my=startM;my<_twCamY+_twH;my+=mStep){var sy2=my-_twCamY;if(sy2<0||sy2>_twH) continue;var meters=Math.round((_twY0-my)/_twPX_PER_M);if(meters<=0) continue;
    c.globalAlpha=.35;c.strokeStyle='#fff';c.lineWidth=2;c.setLineDash([6,8]);c.beginPath();c.moveTo(0,sy2);c.lineTo(_twW,sy2);c.stroke();c.setLineDash([]);
    c.globalAlpha=.8;c.fillStyle='#fff';c.fillText(meters+'m',_twW-8,sy2-6);}
  c.globalAlpha=1;
  for(var i=0;i<_twPlats.length;i++){var py=_twPlats[i].y-_twCamY;if(py>-30&&py<_twH+30){var bt=_twPlats[i].bornT;c.globalAlpha=bt===undefined?1:Math.min(1,.2+(_twGameTime-bt)*3);if(art)_twDrawPlatformArt(_twPlats[i]);else _twDrawPlatform(_twPlats[i]);c.globalAlpha=1;}}
  c.lineWidth=2;c.strokeStyle=L;
  for(var ci=0;ci<_twCoins.length;ci++){var coin=_twCoins[ci];if(coin.collected) continue;
    var csx=coin.x,csy=coin.y-_twCamY;if(csy<-20||csy>_twH+20) continue;
    if(art){_twDrawCoinArt(coin);continue;}
    var sq=Math.max(.25,Math.abs(Math.cos(coin.pulse*.6))),cr=coin.r+1;
    c.fillStyle='#FFD23F';c.beginPath();c.ellipse(csx,csy,cr*sq,cr,0,0,Math.PI*2);c.fill();c.stroke();
    if(sq>.5){c.fillStyle='#FFF2B0';c.fillRect(csx-1.5*sq,csy-cr*.5,2.4*sq,cr);}}
  if(_twGot.length){c.save();c.font='800 16px '+_soloFont();_twDrawGot(c,c.font);c.restore();}
  _twDrawPlayer();
  for(var i=0;i<_twParts.length;i++){var p=_twParts[i];c.globalAlpha=Math.max(0,p.life/p.maxLife);c.fillStyle=p.color;c.fillRect(p.x-p.size/2,p.y-_twCamY-p.size/2,p.size,p.size);}
  c.globalAlpha=1;
  c.font='800 17px '+_soloFont();c.textAlign='center';c.lineJoin='round';
  for(var i=0;i<_twPopups.length;i++){var p=_twPopups[i];c.globalAlpha=p.life/p.maxLife;c.lineWidth=4;c.strokeStyle=L;c.strokeText(p.text,p.x,p.y-_twCamY);c.fillStyle=p.color;c.fillText(p.text,p.x,p.y-_twCamY);}
  c.globalAlpha=1;
  c.restore();
}

function _twLoop(now){
  _twFrameId=requestAnimationFrame(_twLoop);
  var dt=(now-_twLastT)/1000;if(_twState==='playing'&&_soloPace(dt,_twdpr)) _twSharp();
  if(dt>.05)dt=.05;if(!(dt>0))dt=0;_twLastT=now;
  if(_twState==='playing'&&((++_soloTick)%60===0)) _soloCheckPage();
  if(_twState==='playing'||_twState==='dead'){ _twAcc+=dt; while(_twAcc>=SOLO_STEP){ _twAcc-=SOLO_STEP; _twStep(); } }
  _twDraw();
}
function _twStep(){ var pl=_twState==='playing'; _twUpdate(SOLO_STEP); if(pl) _twTick++; }

function _twPause(){
  if(_twState!=='playing') return;
  _twState='paused';
  document.getElementById('tower-pause').style.display='flex';
  document.getElementById('tower-hud').style.opacity='0';
  _twShowControls(false);
}
function _twResume(){
  if(_twState!=='paused') return;
  _twState='playing';
  document.getElementById('tower-pause').style.display='none';
  document.getElementById('tower-hud').style.opacity='';
  _twShowControls(true);
  _twLastT=performance.now();
}
window._twPause=_twPause;
document.addEventListener('visibilitychange',function(){ if(document.hidden) _twPause(); });

function _twStartGame(){
  _soloCheckPage();
  if(!_soloReady('tower',_twStartGame)) return;
  _twEnsureAudio();
  _twInit(_soloTake('tower'));_twState='playing';
  document.getElementById('tower-overlay').classList.add('in-run');
  _twSetDir(0);
  document.getElementById('tower-start').style.display='none';
  var dd=document.getElementById('tower-death');dd.style.display='none';dd.classList.remove('visible');
  document.getElementById('tower-pause').style.display='none';
  document.getElementById('tower-settings').style.display='none';
  document.getElementById('tower-hud').style.opacity='';
  _twShowControls(true);
  _twLastT=performance.now();
  if(!_twFrameId) _twLoop(_twLastT);
}

function _twSetDir(d){
  _twMoveDir=d;
  var lBtn=document.getElementById('tower-arrow-left');
  var rBtn=document.getElementById('tower-arrow-right');
  if(lBtn){lBtn.classList.toggle('active',d===-1);}
  if(rBtn){rBtn.classList.toggle('active',d===1);}
}
function _twShowControls(show){
  var el=document.getElementById('tower-controls');
  if(el) el.classList.toggle('visible',!!show);
}

var _twListenersBound=false;
function _twBindListeners(){
  if(_twListenersBound) return;
  _twListenersBound=true;
  _twc.addEventListener('touchstart',function(e){
    e.preventDefault();
    if(_twState==='menu') _twStartGame();
  },{passive:false});
  _twc.addEventListener('touchmove',function(e){e.preventDefault();},{passive:false});
  _twc.addEventListener('mousedown',function(e){if(_twState==='menu') _twStartGame();});
  var lBtn=document.getElementById('tower-arrow-left');
  var rBtn=document.getElementById('tower-arrow-right');
  // hold to move: a button steers only while a finger is on it; the newest held button wins
  var held={};held[-1]=false;held[1]=false;
  function bindHold(btn,dir){
    if(!btn) return;
    btn.addEventListener('pointerdown',function(e){
      e.preventDefault();e.stopPropagation();
      try{btn.setPointerCapture(e.pointerId);}catch(_){}
      held[dir]=true;
      if(_twState==='playing') _twSetDir(dir);
    });
    function up(e){
      if(!held[dir]) return;
      held[dir]=false;
      _twSetDir(held[-dir]&&_twState==='playing'?-dir:0);
    }
    btn.addEventListener('pointerup',up);
    btn.addEventListener('pointercancel',up);
    btn.addEventListener('lostpointercapture',up);
    btn.addEventListener('touchstart',function(e){e.preventDefault();},{passive:false});
    btn.addEventListener('contextmenu',function(e){e.preventDefault();});
  }
  bindHold(lBtn,-1);bindHold(rBtn,1);
  window.addEventListener('keydown',function(e){if(_twg.active) _twKeysDown[e.keyCode]=true;});
  window.addEventListener('keyup',function(e){delete _twKeysDown[e.keyCode];if(!_twKeysDown[37]&&!_twKeysDown[65]&&!_twKeysDown[39]&&!_twKeysDown[68]) _twMoveDir=0;});
}

window.openTowerGame=function(){
  try{gpvQueue();}catch(e){}
  var ov=document.getElementById('tower-overlay');
  ov.classList.add('open');
  _twc=document.getElementById('tower-canvas');
  _twctx=_twc.getContext('2d');
  _twArtLoad();
  _twResize();
  _twg._resizeHandler=function(){if(_twg.active) _twResize();};
  window.addEventListener('resize',_twg._resizeHandler);
  _twBindListeners();
  try{localStorage.removeItem('tower_best');}catch(e){}_twBest=soloBestGet('tower');
  try{var ss=localStorage.getItem('tower_sfx');if(ss!==null) _twSfxOn=ss!=='0';}catch(e){}
  var sfxToggle=document.getElementById('tower-sfx-toggle');
  if(sfxToggle){sfxToggle.className='tower-toggle'+(_twSfxOn?' on':'');sfxToggle.onclick=function(){_twSfxOn=!_twSfxOn;this.className='tower-toggle'+(_twSfxOn?' on':'');try{localStorage.setItem('tower_sfx',_twSfxOn?'1':'0');}catch(e){}};}
  document.getElementById('tower-btn-start').onclick=function(){_twStartGame();};
  document.getElementById('tower-btn-retry').onclick=function(){_twStartGame();};
  document.getElementById('tower-btn-pause').onclick=function(){_twPause();};
  document.getElementById('tower-btn-resume').onclick=function(){_twResume();};
  document.getElementById('tower-btn-settings').onclick=function(){_twSettingsFrom='pause';document.getElementById('tower-pause').style.display='none';document.getElementById('tower-settings').style.display='flex';};
  document.getElementById('tower-btn-exit').onclick=function(){_twSaveBest();_twState='menu';closeTowerGame();};
  document.getElementById('tower-btn-leave').onclick=function(){_twState='menu';closeTowerGame();};
  document.getElementById('tower-start-gear').onclick=function(e){e.stopPropagation();_twSettingsFrom='start';document.getElementById('tower-start').style.display='none';document.getElementById('tower-settings').style.display='flex';};
  document.getElementById('tower-settings-back').onclick=function(){document.getElementById('tower-settings').style.display='none';if(_twSettingsFrom==='start') document.getElementById('tower-start').style.display='flex';else document.getElementById('tower-pause').style.display='flex';};
  var bestEl=document.getElementById('tower-start-best');
  if(bestEl) bestEl.textContent=_twBest>0?_t('towerBest').replace('{n}',_twBest):'';
  _twDrawStartChar();_soloBoardLoad('tower');_soloTickets('tower');_soloResend('tower');
  _twState='menu';_twg.active=true;
  _twInit();_twLastT=performance.now();
  document.getElementById('tower-hud').style.opacity='0';
  document.getElementById('tower-start').style.display='flex';
  document.getElementById('tower-death').style.display='none';
  document.getElementById('tower-death').classList.remove('visible');
  document.getElementById('tower-pause').style.display='none';
  document.getElementById('tower-settings').style.display='none';
  _twLoop(_twLastT);
  try{applyTranslations();}catch(e){}
};

function _twSaveBest(){if(_twCheat) return; if(_twScore>_twBest){_twBest=_twScore;soloBestSet('tower',_twBest);} if(_twState==='paused') _soloFinish(_twRec,_twTick,_twScore);}
_soloReplayers.tower=function(rec,end){
  return _soloReplayRun(rec,end,{
    init:function(seed,vw,vh){ _twDims(vw,vh);_twInit(seed);_twState='playing'; },
    alive:function(){ return _twState==='playing'; },
    step:function(){ _twUpdate(SOLO_STEP); },
    apply:function(c,v){ if(c===4) _twSimDir=v<0?-1:v>0?1:0; else if(c===3) _twDims(Math.floor(v/65536),v%65536); },
    score:function(){ return _twScore; }
  });
};
window.closeTowerGame=function(){
  if(_twState==='playing'){_twPause();return;}
  document.getElementById('tower-overlay').classList.remove('in-run');
  setTimeout(function(){try{gpvQueue();}catch(e){}},50);
  try{soloBestRender();}catch(e){}
  _twShowControls(false);
  var ov=document.getElementById('tower-overlay');
  ov.classList.remove('open');
  _twg.active=false;
  if(_twFrameId){cancelAnimationFrame(_twFrameId);_twFrameId=null;}
  if(_twg._resizeHandler) window.removeEventListener('resize',_twg._resizeHandler);
  _twKeysDown={};_twSetDir(0);
};
})();

// ══════════ ROOF RUN (endless runner: the cat jumps across rooftops) ══════════
(function(){
var _rg={active:false};
var _rc,_rctx,_rW,_rH,_rdpr,_rS=1,_rShown=0;
var _rNow=performance.now.bind(performance),_rRealT0=0,_rW0=0;   // anti-cheat: the real clock, kept before any console script can replace it
var _rState,_rP,_rRoofs,_rFish,_rParts,_rPopups,_rSky1,_rSky2,_rSmoke;
var _rScore=0,_rBest=0,_rDist=0,_rFishN=0,_rSpeed=0,_rGameTime=0,_rCheat=false,_rT=0,_rBase=0,_rGenX=0,_rLastTop=0,_rRoofN=0;
var _rFrameId,_rLastT=0,_rShakeX=0,_rShakeY=0,_rShakeD=0,_rCombo=0,_rComboT=0;
var _rAudioCtx=null,_rOutG=null,_rSfxOn=true,_rSettingsFrom='start';
var _rHeld=false,_rBuf=0;
var _rRec=null,_rTick=0,_rAcc=0;   // the run's record and steps played (see VERIFIED RUNS)
var _rGRAV=2300,_rJUMP=-500,_rCUT=-470,_rHOLD=.28,_rHOLDG=.18,_rPX=0;
// one jump only. While the button is held (up to _rHOLD s) gravity is light, so a hold carries the cat much higher
// (~155 units) than a quick tap (~70, v278: was ~40): let go and the rise is cut short.
var _rV1=-_rJUMP-_rGRAV*_rHOLDG*_rHOLD,_rAPEX=-_rJUMP*_rHOLD-.5*_rGRAV*_rHOLDG*_rHOLD*_rHOLD+_rV1*_rV1/(2*_rGRAV),_rRISE=_rHOLD+_rV1/_rGRAV;
var _rSPD0=270,_rSPDMAX=800,_rU_PER_M=30;
var _rWALL=['#E8735A','#F2B45A','#7FB7BE','#C98BB9','#E9D3A6','#9CC77E'];
var _rCAP=['#9E3F2C','#B57A23','#3F7A82','#7E4C74','#A88A55','#5E8A45'];

function _rPick(a){return a[Math.floor(Math.random()*a.length)];}
function _rRnd(a,b){return a+Math.random()*(b-a);}
function _rJit(n){var a=[];for(var i=0;i<n;i++)a.push(Math.random()*2-1);return a;}

function _rEnsureAudio(){
  if(!_rAudioCtx){try{_rAudioCtx=new(window.AudioContext||window.webkitAudioContext)();}catch(e){return;}}
  if(_rAudioCtx.state==='suspended') _rAudioCtx.resume();
  if(!_rOutG){_rOutG=_rAudioCtx.createGain();_rOutG.gain.value=.7;_rOutG.connect(_rAudioCtx.destination);}
}
function _rTone(type,f0,f1,dur,vol,delay){
  var ctx=_rAudioCtx,now=ctx.currentTime+(delay||0),o=ctx.createOscillator(),g=ctx.createGain();
  o.type=type;o.frequency.setValueAtTime(f0,now);o.frequency.exponentialRampToValueAtTime(f1,now+dur*.8);
  g.gain.setValueAtTime(vol,now);g.gain.exponentialRampToValueAtTime(.001,now+dur);
  o.connect(g);g.connect(_rOutG);o.start(now);o.stop(now+dur+.01);
  o.onended=function(){try{o.disconnect();g.disconnect();}catch(e){}};
}
function _rSfx(t,n){
  if(!_rSfxOn) return;_rEnsureAudio();if(!_rAudioCtx) return;
  if(t==='jump'){_rTone('square',330,560,.11,.09);_rTone('sine',520,900,.1,.12);}
  else if(t==='jump2'){_rTone('sine',620,1240,.12,.14);_rTone('triangle',930,1500,.1,.08,.02);}
  else if(t==='land'){_rTone('triangle',160,90,.08,.12);}
  else if(t==='fish'){var f=[659,784,880,1047,1175,1319,1568][Math.min((n||1)-1,6)];_rTone('sine',f,f*1.5,.13,.28);_rTone('triangle',f*1.5,f*2,.1,.12,.015);}
  else if(t==='death'){_rTone('sawtooth',420,70,.5,.22);}
}

function _rDims(vw,vh){
  // a phone held upright still sees ~560 units ahead; a big screen draws the same world larger
  _rS=Math.min(vh/430,vw/460);
  _rW=vw/_rS;_rH=vh/_rS;
  _rBase=Math.min(_rH-130,_rH*.5+120);
  _rPX=Math.min(170,_rW*.26);
}
function _rSharp(){
  var vw=window.innerWidth,vh=window.innerHeight;_rdpr=_soloDpr(vw,vh);
  _rc.width=vw*_rdpr;_rc.height=vh*_rdpr;
  _rctx.setTransform(_rdpr*_rS,0,0,_rdpr*_rS,0,0);
}
function _rResize(){
  var vw=window.innerWidth,vh=window.innerHeight;
  _rDims(vw,vh);
  try{var rs=document.getElementById('roof-start');if(rs)rs.style.setProperty('--roof-gap',Math.round(vh-_rBase*_rS+76*_rS)+'px');}catch(e){}
  if(_rState==='playing'||_rState==='paused') _soloEv(_rRec,_rTick,3,(vw|0)*65536+(vh|0));
  _rSharp();
  _rInitSky();
}

// far skyline: two layers of flat blocks, built once per size and scrolled
function _rSkyLayer(minH,maxH,gap,nWin){
  // far skyline: blocks of uneven height with a mix of tops (steps, a dome, a spire, a water tank, an antenna) and a few
  // windows put by hand-ish random spots, not a grid
  var a=[],x=-40;
  while(x<_rW*2+200){var w=_rRnd(38,120),h=Math.min(_rRnd(minH,maxH),_rBase*(maxH>200?.62:.42)*_rRnd(.75,1.1)),tp=_rPick(['','','step','dome','spire','tank','ant','slant']),win=[];
    for(var k=0;k<nWin;k++) if(Math.random()<.6) win.push([_rRnd(6,w-12),_rRnd(14,Math.min(h-10,170)),Math.random()<.25?2:1]);
    a.push({x:x,w:w,h:h,top:tp,win:win,sl:_rRnd(-6,6)});x+=w+_rRnd(2,gap);}
  return {b:a,span:x};
}
function _rInitSky(){
  _rSky1=_rSkyLayer(110,250,16,5);_rSky2=_rSkyLayer(60,170,26,7);
  _rClouds=[];for(var i=0;i<6;i++)_rClouds.push({x:_rRnd(0,_rW*1.6),y:_rRnd(.12,.55),w:_rRnd(90,220),j:_rJit(8),d:_rRnd(.03,.08)});
  _rStars=[];for(var i=0;i<26;i++)_rStars.push({x:Math.random(),y:Math.random()*.5,s:_rRnd(1.5,3.5),t:Math.random()*6});
  _rSkyArt();
}
var _rClouds=[],_rStars=[];
// the facade of a roof's building: one of four styles, windows placed with small irregularities, some missing,
// some lit with curtains or a cat looking out; plus a few things on the roof that are only decoration
function _rFacade(r){
  var st=Math.floor(Math.random()*4);r.st=st;r.wins=[];r.marks=[];r.props=[];
  var ww=st===2?32:st===0?16:18,wh=st===2?20:st===0?24:22,gapW=st===2?58:st===1?46:38;
  var cols=Math.max(2,Math.floor((r.w-28)/gapW)),cw=(r.w-28)/cols,sh=_rPick(['#3F7A82','#2F5D8A','#8A5530','#5E8A45','#A2475A']);
  for(var row=0;row<22;row++) for(var k=0;k<cols;k++){
    if(Math.random()<.09) continue;
    var lit=Math.random()<.42;
    r.wins.push({x:14+k*cw+cw/2-ww/2+_rRnd(-1.6,1.6),y:30+row*50+_rRnd(-1.2,1.2),w:ww,h:wh,lit:lit,cur:lit&&Math.random()<.4,cc:_rPick(['#F4EEE0','#E86A5A','#7FB7BE']),
      box:st===1&&row%2===0&&Math.random()<.5,cat:lit&&Math.random()<.05,sh:sh,tilt:_rRnd(-.04,.04)});
  }
  if(st===0) for(var k=0;k<Math.floor(r.w/14);k++) r.marks.push([_rRnd(6,r.w-20),_rRnd(18,560)]);       // a few bricks showing
  if(st===3){ r.pipe=_rRnd(.1,.9)*r.w; var cx=_rRnd(20,r.w-20),cy=_rRnd(40,160),pts=[cx,cy];for(var k=0;k<5;k++){cx+=_rRnd(-9,9);cy+=_rRnd(8,16);pts.push(cx,cy);}r.crack=pts; }
  if(st===2) r.sign={x:_rRnd(.15,.55)*r.w,w:_rRnd(50,90),c:_rPick(['#FFC531','#3FC4A8','#FF5A36'])};
  // decoration on the roof, kept clear of the chimneys so it never looks like something to jump over
  var tries=Math.random()<.65?2:1;
  for(var t=0;t<tries;t++){var kind=_rPick(['ac','plant','sky','line','plant']),px=_rRnd(24,r.w-60),ok=true;
    for(var k=0;k<r.ch.length;k++) if(Math.abs(r.ch[k].x-px)<70) ok=false;
    for(var k=0;k<r.props.length;k++) if(Math.abs(r.props[k].x-px)<70) ok=false;
    if(r.ant&&Math.abs(r.ant.x-px)<60) ok=false;
    if(ok) r.props.push({k:kind,x:px,w:kind==='line'?_rRnd(60,110):0,c:[_rPick(['#FF5A36','#FFC531','#F4EEE0']),_rPick(['#6B5BFF','#3FC4A8','#F4EEE0']),_rPick(['#FFC531','#E86A5A'])]});
  }
  _rFacadeArt(r);
}

// Gameplay randomness (roofs, gaps, chimneys, fish) comes ONLY from this seeded generator, so a run can be rebuilt
// from its seed. Looks (facades, sky, particles, smoke) use Math.random and never touch it.
var _rSeed=1,_rSeedS=1;
function _rR(){_rSeedS=(_rSeedS+0x6D2B79F5)|0;var t=Math.imul(_rSeedS^(_rSeedS>>>15),1|_rSeedS);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;}
function _rRS(a,b){return a+_rR()*(b-a);}
// difficulty 0..1 by distance run: reaches 1 after ~2 minutes of good running, and keeps the hardest mix after that
// v280: after about a minute (25000 units) a second ramp starts, so by ~1:40 the run is really hard (d up to 1.5)
function _rDiff(){return Math.min(1.5,_rDist/40000+Math.max(0,_rDist-25000)/30000);}
// e^-x from + - * / only, so the speed is the same in every browser and on the server (x >= 0)
function _rExpNeg(x){var r=-x/1024,t=1,s=1;for(var k=1;k<=10;k++){t=t*r/k;s+=t;}for(var k=0;k<10;k++)s*=s;return s;}
function _rSpeedAt(dist){return Math.min(_rSPDMAX,_rSPD0+300*(1-_rExpNeg(dist/22000))+Math.max(0,dist-25000)/80);}
function _rAddRoof(){
  // A gap the cat can always clear with one full (held) jump at the speed it will have then, a height change it can
  // reach, and chimneys kept away from both ends of the roof. Everything gets tighter as the difficulty goes up.
  var first=_rRoofs.length===0,spd=Math.min(_rSPDMAX,_rSpeed+30),d=_rDiff();
  var top,gap,w,want=0;
  if(first){top=_rBase;gap=0;w=_rW+260;}
  else{
    var step=30+Math.min(1,d)*45;                                   // height change between roofs: ±30 at the start, ±75 at the end
    top=_rLastTop+_rRS(-step,step);top=Math.max(_rBase-80,Math.min(_rBase+60,top));
    var dy=top-_rLastTop;
    var air=_rRISE+Math.sqrt(2*Math.max(0,_rAPEX+dy-10)/_rGRAV);   // a full (held) jump
    var maxGap=spd*air*.62-20;
    var gMin=Math.min(maxGap*.9,46+d*maxGap*.45),gHi=Math.max(gMin,maxGap*(.5+d*.5));
    gap=_rRS(gMin,gHi);
    // late in the run some gaps are right at the limit: only a full, well-timed jump makes it
    if(d>.35&&_rR()<d*.3) gap=maxGap*_rRS(.88,1);
    gap=Math.min(gap,maxGap);
    want=_rR()<.4+d*.55?(_rR()<d*.85?(_rR()<d*.5?3:2):1):0;
    w=Math.max(spd*.65,_rRS(spd*(.95-d*.3),spd*(1.9-d*.7)));
    var dd=Math.min(1,d),minSep=Math.max(200,spd*(.85-dd*.15));
    if(want) w=Math.max(w,Math.max(150,spd*.6)+Math.max(150,spd*.85)+(want-1)*(minSep+32)+40);
  }
  var x=_rGenX+gap,ci=Math.floor(Math.random()*_rWALL.length);
  var r={x:x,w:w,top:top,col:ci,ch:[],ant:null,win:_rJit(40),j:_rJit(6),cols:Math.max(2,Math.floor((w-24)/34)),n:_rRoofN++};
  if(!first){
    var a0=x+Math.max(150,spd*.6),a1=x+w-Math.max(150,spd*.85),cx=a0;
    while(want>0&&cx<=a1){var cw=_rRS(24,32),ch=_rRS(30+dd*12,46+dd*26),px=_rRS(cx,Math.min(a1,cx+160));if(px>a1)break;r.ch.push({x:px-x,w:cw,h:ch,j:_rJit(4)});cx=px+cw+minSep;want--;}
    if(Math.random()<.35){var ax=x+_rRnd(20,w-30),ok=true;for(var k=0;k<r.ch.length;k++)if(Math.abs(r.ch[k].x+x-ax)<50)ok=false;if(ok)r.ant={x:ax-x,h:_rRnd(26,44)};}
    // fish: an arc over the gap, a row on the roof, or a fish over a chimney
    var pick=_rR();
    if(pick<.45&&gap>70){var n=3+Math.floor(gap/90);for(var i=0;i<n;i++){var t=(i+.5)/n;_rFish.push({x:_rGenX+gap*t-10,y:Math.min(_rLastTop,top)-30-_soloSin(t*_SOLO_PI)*70,ph:Math.random()*6,got:false});}}
    else if(pick<.8){var fx=x+_rRS(60,Math.max(70,w*.4)),cnt=3+Math.floor(_rR()*3);for(var i=0;i<cnt;i++){var px2=fx+i*34,bad=false;for(var k=0;k<r.ch.length;k++)if(px2>x+r.ch[k].x-30&&px2<x+r.ch[k].x+r.ch[k].w+30)bad=true;if(px2<x+w-20&&!bad)_rFish.push({x:px2,y:top-24,ph:i*.7,got:false});}}
    for(var k=0;k<r.ch.length;k++) if(_rR()<.5) _rFish.push({x:x+r.ch[k].x+r.ch[k].w/2,y:top-r.ch[k].h-70,ph:Math.random()*6,got:false});
  }
  _rFacade(r);
  _rRoofs.push(r);_rGenX=x+w;_rLastTop=top;
}

function _rInit(seed){
  var tk=seed!=null; if(!tk) seed=_soloSeed();
  _rRec=_soloRec('roof',seed,tk);_rTick=0;_rAcc=0;
  _rRoofs=[];_rFish=[];_rParts=[];_rPopups=[];_rSmoke=[];
  _rSpeed=_rSPD0;_rDist=0;_rScore=0;_rFishPts=0;_rFishN=0;_rGameTime=0;_rCombo=0;_rComboT=0;
  _rGenX=-60;_rLastTop=_rBase;_rRoofN=0;
  _rSeed=seed>>>0;_rSeedS=_rSeed;
  while(_rGenX<_rW*2) _rAddRoof();
  _rP={y:_rBase,vy:0,hold:0,ground:true,jumps:1,coyote:0,lastGround:_rBase,run:0,tilt:0,land:0};
  _rHeld=false;_rBuf=0;_rCheat=false;_rRealT0=_rNow();_rW0=_soloWT;_soloWStale=false;
  _rShakeX=0;_rShakeY=0;_rShakeD=0;
  document.getElementById('roof-score').textContent='0';_rShown=0;
  var ce=document.getElementById('roof-combo');if(ce)ce.style.opacity='0';
}

function _rShake(a){_rShakeD=Math.max(_rShakeD,a);}
function _rSpawnParts(x,y,n,col,spr,life,up){
  for(var i=0;i<n;i++){var ang=up?-Math.PI*_rRnd(.1,.9):Math.random()*Math.PI*2,sp=spr*(.3+Math.random()*.7);_rParts.push({x:x,y:y,vx:Math.cos(ang)*sp,vy:Math.sin(ang)*sp,life:life*(.5+Math.random()*.5),maxLife:life,size:2+Math.random()*4,color:col});}
}
function _rPopup(x,y,t,c){_rPopups.push({x:x,y:y,text:t,color:c,life:.8,maxLife:.8});}

function _rPress(){
  if(_rState==='menu'){_rStartGame();return;}
  if(_rState!=='playing') return;
  _soloEv(_rRec,_rTick,1,0);_rPressApply();
}
function _rPressApply(){
  _rHeld=true;
  if(!_rTryJump()) _rBuf=.13;   // pressed a moment too early: jump as soon as the cat lands (still held = high jump)
}
function _rRelease(){
  if(_rState==='playing') _soloEv(_rRec,_rTick,2,0);
  _rHeld=false;
  if(_rState==='playing'&&_rP){ _rP.hold=0; if(_rP.vy<_rCUT) _rP.vy=_rCUT; }   // short tap = short hop
}
function _rTryJump(){
  var p=_rP;
  if(p.ground||p.coyote>0){p.vy=_rHeld?_rJUMP:_rCUT;p.hold=_rHeld?_rHOLD:0;p.ground=false;p.coyote=0;_rSfx('jump');_rSpawnParts(_rPX,p.y,5,'#FFF3D6',70,.25,true);return true;}
  return false;
}

function _rUpdate(dt){
  _rT+=dt;
  if(_rShakeD>0){_rShakeX=(Math.random()-.5)*_rShakeD*2;_rShakeY=(Math.random()-.5)*_rShakeD*2;_rShakeD*=.86;if(_rShakeD<.3){_rShakeD=0;_rShakeX=0;_rShakeY=0;}}
  var mv=_rState==='playing'?_rSpeed*dt:_rState==='menu'?60*dt:0;
  if(_rState==='playing'){
    _rGameTime+=dt;
    _rSpeed=_rSpeedAt(_rDist);
    _rDist+=mv;
    for(var i=0;i<_rRoofs.length;i++) _rRoofs[i].x-=mv;
    for(var i=0;i<_rFish.length;i++) _rFish[i].x-=mv;
    _rGenX-=mv;
    while(_rGenX<_rW*2) _rAddRoof();
    while(_rRoofs.length&&_rRoofs[0].x+_rRoofs[0].w<-80) _rRoofs.shift();
    var p=_rP,prev=p.y;
    if(_rBuf>0){_rBuf-=dt;if(_rTryJump())_rBuf=0;}
    var hg=(p.hold>0&&_rHeld&&p.vy<0)?_rHOLDG:1;if(p.hold>0)p.hold-=dt;
    p.vy+=_rGRAV*hg*dt;if(p.vy>1500)p.vy=1500;
    p.y+=p.vy*dt;
    if(p.coyote>0)p.coyote-=dt;
    var wasGround=p.ground;p.ground=false;
    var L=_rPX-9,R=_rPX+9;
    for(var i=0;i<_rRoofs.length;i++){
      var r=_rRoofs[i];
      var parts=[{x:r.x,w:r.w,top:r.top}];
      for(var k=0;k<r.ch.length;k++) parts.push({x:r.x+r.ch[k].x,w:r.ch[k].w,top:r.top-r.ch[k].h,ch:1});
      for(var k=0;k<parts.length;k++){
        // v280: chimney tops are easy to land on: 5 wider each side, and feet up to 16 below the top (falling, or at the
        // very top of a jump) still land. Only a chimney's real width can kill.
        var b=parts[k],ex=b.ch?5:0;if(R+ex<=b.x||L-ex>=b.x+b.w) continue;
        var inX=!(R<=b.x||L>=b.x+b.w),tol=b.ch?16:2;
        if(p.vy>=(b.ch?-60:0)&&prev<=b.top+tol&&p.y>=b.top){
          p.y=b.top;if(!wasGround&&p.vy>200){p.land=.12;_rSfx('land');_rSpawnParts(_rPX,b.top,6,'#F6E7C8',80,.3,true);}
          p.vy=0;p.ground=true;p.jumps=1;p.lastGround=b.top;
        }else if(inX&&p.y>b.top+7&&p.y-28<(b.ch?r.top:_rH+200)){ _rDie(b.ch?'chimney':'wall');return; }
      }
    }
    if(wasGround&&!p.ground&&p.vy>=0) p.coyote=.09;
    if(p.ground&&_rBuf>0&&_rTryJump()) _rBuf=0;
    if(p.land>0)p.land-=dt;
    p.run+=dt*_rSpeed/34;
    p.tilt+=((p.ground?0:Math.max(-14,Math.min(16,p.vy/50)))-p.tilt)*Math.min(1,dt*12);
    // Anti-cheat: a cat can never rise faster than a jump, or higher than one jump above where it last stood,
    // and the run can never be ahead of the real clock. Past that the game was changed from outside, so the run ends.
    var apexMax=_rAPEX;
    if(!_soloSim&&(p.vy<_rJUMP-1||p.y<p.lastGround-apexMax-24||_rGRAV!==2300||_rJUMP!==-500||_rHOLDG!==.18||_rHOLD!==.28||dt>.0501||_rGameTime>(_rNow()-_rRealT0)/1000+1||_soloAhead(_rGameTime,_rW0)||_rImpossible()))_rCheat=true;
    if(p.y>_rH+60){_rDie('fall');return;}
    for(var i=_rFish.length-1;i>=0;i--){
      var f=_rFish[i];if(f.x<-40){_rFish.splice(i,1);continue;}
      var dx=_rPX-f.x,dy=(p.y-16)-f.y,d=_soloHyp(dx,dy);
      if(d<60&&d>0){var pull=(1-d/60)*260*dt;f.x+=dx/d*pull;f.y+=dy/d*pull;}
      if(d<24){
        _rFish.splice(i,1);_rFishN++;_rCombo++;_rComboT=1.6;
        var pts=5*Math.min(_rCombo,3);_rFishPts+=pts;
        _rSfx('fish',_rCombo);_rSpawnParts(f.x,f.y,8,'#8FE3F2',120,.3);
        _rPopup(f.x,f.y-10,'+'+pts,'#FFE7A6');
        var ce=document.getElementById('roof-combo');if(ce&&_rCombo>1){ce.textContent='x'+_rCombo;ce.style.opacity='1';}
      }
    }
    if(_rComboT>0){_rComboT-=dt;if(_rComboT<=0){_rCombo=0;var ce=document.getElementById('roof-combo');if(ce)ce.style.opacity='0';}}
    _rScore=Math.floor(_rDist/_rU_PER_M)+_rFishPts;
    if(_rScore!==_rShown){_rShown=_rScore;document.getElementById('roof-score').textContent=_rScore;}
  }
  _rScroll+=mv;
  for(var i=_rPopups.length-1;i>=0;i--){var q=_rPopups[i];q.y-=40*dt;q.life-=dt;if(q.life<=0)_rPopups.splice(i,1);}
  for(var i=_rParts.length-1;i>=0;i--){var q=_rParts[i];q.x+=q.vx*dt-mv*.6;q.y+=q.vy*dt;q.vy+=420*dt;q.life-=dt;if(q.life<=0)_rParts.splice(i,1);}
  if(_rState==='dead'&&_rP.dead){_rP.vy+=_rGRAV*dt;_rP.y+=_rP.vy*dt;_rP.spin+=dt*9;}
  // chimney smoke
  if(Math.random()<dt*6){for(var i=0;i<_rRoofs.length;i++){var r=_rRoofs[i];for(var k=0;k<r.ch.length;k++){var c=r.ch[k],cxx=r.x+c.x;if(cxx>-20&&cxx<_rW+20&&Math.random()<.35)_rSmoke.push({x:cxx+c.w/2,y:r.top-c.h-6,r:_rRnd(5,8),life:1.6,j:Math.random()*6});}}}
  for(var i=_rSmoke.length-1;i>=0;i--){var s=_rSmoke[i];s.x-=mv+14*dt;s.y-=22*dt;s.r+=6*dt;s.life-=dt;if(s.life<=0)_rSmoke.splice(i,1);}
}
var _rFishPts=0,_rScroll=0;
// Anti-cheat: the most a run can score in its time (top speed all the way, every fish in a full combo)
function _rImpossible(){var t=_rGameTime||0;return _rCheat||_rScore>_rSPDMAX*t/_rU_PER_M+15*(t*7+8)+10;}

function _rDie(why){
  if(_rState!=='playing') return;
  _rState='dead';_rSfx('death');_rShake(why==='fall'?6:12);
  _rP.dead=true;_rP.spin=0;if(why!=='fall'){_rP.vy=-420;_rSpawnParts(_rPX+8,_rP.y-14,22,'#FF6B4A',260,.6);_rSpawnParts(_rPX+8,_rP.y-14,12,'#fff',180,.4);}
  var isNew=_rScore>_rBest&&!_rCheat&&!_rImpossible();
  if(isNew){_rBest=_rScore;soloBestSet('roof',_rBest);}
  if(!_rCheat) _soloFinish(_rRec,_rTick,_rScore);
  setTimeout(function(){
    if(_rState!=='dead') return;
    var pool=why==='fall'?['roofDeathFall1','roofDeathFall2','roofDeathFall3']:why==='chimney'?['roofDeathChim1','roofDeathChim2','roofDeathChim3']:['roofDeathWall1','roofDeathWall2'];
    document.getElementById('roof-death-msg').textContent=_t(_rPick(pool));
    document.getElementById('roof-death-lbl').textContent=_t('soloPts');
    var bestEl=document.getElementById('roof-best');
    bestEl.textContent=isNew?'':_soloGapText(_rScore,_rBest);bestEl.style.display=isNew?'none':'';
    document.getElementById('roof-death').classList.toggle('is-record',!!isNew);
    document.getElementById('roof-fishes').textContent=_t('roofFishN').replace('{n}',_rFishN);
    var dd=document.getElementById('roof-death');dd.style.display='flex';dd.offsetHeight;dd.classList.add('visible');
    var fc=document.getElementById('roof-final'),fs=_rScore,fi=0;fc.textContent='0';
    var fiv=setInterval(function(){fi+=Math.max(1,Math.ceil(fs/20));if(fi>=fs){fi=fs;clearInterval(fiv);}fc.textContent=fi;},30);
  },700);
}

// ── artist art (v275): Kenney CC0 sprites in /art/roof.png (see CREDITS.md). Looks only: nothing here touches the
// seeded gameplay RNG. If the picture has not loaded yet, the older hand-coded drawing below is used.
var _rAF={"far_treePine":[0,0,70,169],"near_treePine":[72,0,70,169],"far_tower":[144,0,48,163],"near_tower":[194,0,48,163],"far_towerAlt":[244,0,48,163],"near_towerAlt":[294,0,48,163],"cloud2":[344,0,196,156],"far_house1":[542,0,138,149],"near_house1":[682,0,138,149],"far_houseAlt1":[822,0,111,149],"near_houseAlt1":[0,171,111,149],"cloud3":[113,171,216,139],"cloud1":[331,171,203,121],"cloud5":[536,171,203,121],"moon":[741,171,110,113],"fish_blue":[853,171,80,80],"fish_orange":[935,171,80,80],"fish_pink":[0,322,80,80],"fish_green":[82,322,80,80],"w_beige_TopLeft":[164,322,70,70],"w_beige_TopMid":[236,322,70,70],"w_beige_TopRight":[308,322,70,70],"w_beige_MidLeft":[380,322,70,70],"w_beige_MidRight":[452,322,70,70],"w_beige_base":[524,322,70,70],"w_beige_Alt":[596,322,70,70],"w_beige_Alt2":[668,322,70,70],"w_dark_TopLeft":[740,322,70,70],"w_dark_TopMid":[812,322,70,70],"w_dark_TopRight":[884,322,70,70],"w_dark_MidLeft":[0,404,70,70],"w_dark_MidRight":[72,404,70,70],"w_dark_base":[144,404,70,70],"w_dark_Alt":[216,404,70,70],"w_dark_Alt2":[288,404,70,70],"w_gray_TopLeft":[360,404,70,70],"w_gray_TopMid":[432,404,70,70],"w_gray_TopRight":[504,404,70,70],"w_gray_MidLeft":[576,404,70,70],"w_gray_MidRight":[648,404,70,70],"w_gray_base":[720,404,70,70],"w_gray_Alt":[792,404,70,70],"w_gray_Alt2":[864,404,70,70],"w_rose_TopLeft":[936,404,70,70],"w_rose_TopMid":[0,476,70,70],"w_rose_TopRight":[72,476,70,70],"w_rose_MidLeft":[144,476,70,70],"w_rose_MidRight":[216,476,70,70],"w_rose_base":[288,476,70,70],"w_rose_Alt":[360,476,70,70],"w_rose_Alt2":[432,476,70,70],"w_sage_TopLeft":[504,476,70,70],"w_sage_TopMid":[576,476,70,70],"w_sage_TopRight":[648,476,70,70],"w_sage_MidLeft":[720,476,70,70],"w_sage_MidRight":[792,476,70,70],"w_sage_base":[864,476,70,70],"w_sage_Alt":[936,476,70,70],"w_sage_Alt2":[0,548,70,70],"win_window_on":[72,548,70,70],"win_window_off":[144,548,70,70],"win_windowCheckered_on":[216,548,70,70],"win_windowCheckered_off":[288,548,70,70],"win_windowLow_on":[360,548,70,70],"win_windowLow_off":[432,548,70,70],"win_windowLowCheckered_on":[504,548,70,70],"win_windowLowCheckered_off":[576,548,70,70],"p_chimney":[648,548,70,70],"p_chimneyLow":[720,548,70,70],"p_chimneyThin":[792,548,70,70],"p_anemometer":[864,548,70,70],"p_fenceLow":[936,548,70,70],"p_awningRed":[0,620,70,70],"p_awningGreen":[72,620,70,70],"p_awningGreenRed":[144,620,70,70],"p_signHangingCup":[216,620,70,70],"p_signHangingBed":[288,620,70,70],"p_signHangingCoin":[360,620,70,70],"far_castleSmall":[432,620,72,56],"near_castleSmall":[506,620,72,56],"far_houseSmallAlt2":[580,620,50,46],"near_houseSmallAlt2":[632,620,50,46],"far_houseSmall2":[684,620,50,46],"near_houseSmall2":[736,620,50,46],"far_houseSmall1":[788,620,50,33],"near_houseSmall1":[840,620,50,33],"cap_red":[892,620,70,26],"cap_grey":[0,692,70,26],"cap_yellow":[72,692,70,26]};
var _rImg=null,_rFar=[],_rNear=[];
var _rFAMS=['beige','dark','gray','rose','sage'],_rCAPS=['red','grey','yellow'],_rWINK=['window','windowCheckered','window'];
var _rSIL=['house1','houseAlt1','houseSmall1','houseSmallAlt2','tower','towerAlt','castleSmall','houseSmall2','treePine'];
function _rArtLoad(){
  if(_rImg||typeof Image==='undefined'||typeof __SOLO_SIM__!=='undefined') return;
  try{_rImg=new Image();_rImg.src='/art/roof.png?v=275';}catch(e){_rImg=null;}
}
function _rArt(){return !!(_rImg&&_rImg.complete&&_rImg.naturalWidth>0);}
function _rSpr(c,n,x,y,w,h){var f=_rAF[n];if(f)c.drawImage(_rImg,f[0],f[1],f[2],f[3],x,y,w,h);}
function _rSprPart(c,n,sx,sy,sw,sh,x,y,w,h){var f=_rAF[n];if(f)c.drawImage(_rImg,f[0]+sx,f[1]+sy,sw,sh,x,y,w,h);}
// a building's tiles: wall colour, roof edge, one window style, windows in a pattern with a few left out
function _rFacadeArt(r){
  var T=34,cols=Math.max(2,Math.round(r.w/T)),pat=Math.floor(Math.random()*3);
  r.a={fam:_rPick(_rFAMS),cap:_rPick(_rCAPS),cols:cols,tw:r.w/cols,th:T,wk:_rPick(_rWINK),cells:[],aw:[],sign:null,props:[]};
  for(var row=0;row<26;row++){var line=[];
    for(var k=0;k<cols;k++){
      var edge=k===0||k===cols-1,win=!edge&&(pat===0||(pat===1&&k%2===1)||(pat===2&&row%2===0))&&row>0&&Math.random()>.08;
      var v=Math.random(),wall=v<.12?'Alt':v<.2?'Alt2':'base';
      line.push({w:wall,win:win,lit:Math.random()<.45});
    }
    r.a.cells.push(line);}
  // an awning over a window in the second row, or a hanging shop sign by the edge
  if(Math.random()<.35){var k=1+Math.floor(Math.random()*Math.max(1,cols-2));if(r.a.cells[2][k].win)r.a.aw.push({k:k,n:_rPick(['awningRed','awningGreen','awningGreenRed'])});}
  if(Math.random()<.3) r.a.sign={n:_rPick(['signHangingCup','signHangingBed','signHangingCoin']),right:Math.random()<.5};
  // roof decoration kept clear of chimneys (it is never something to jump over)
  var tries=Math.random()<.6?2:1;
  for(var t=0;t<tries;t++){var kind=_rPick(['fenceLow','anemometer','fenceLow']),px=_rRnd(20,r.w-60),ok=true;
    for(var k=0;k<r.ch.length;k++) if(Math.abs(r.ch[k].x-px)<75) ok=false;
    for(var k=0;k<r.a.props.length;k++) if(Math.abs(r.a.props[k].x-px)<70) ok=false;
    if(ok) r.a.props.push({n:kind,x:px});}
}
function _rSkyArt(){
  function layer(pre,sc0,sc1,gap){var a=[],x=-60;while(x<_rW*2+300){var n=_rPick(_rSIL),f=_rAF[pre+n],s=_rRnd(sc0,sc1);a.push({n:pre+n,x:x,s:s,w:f[2]*s,h:f[3]*s});x+=f[2]*s*_rRnd(.55,.95)+_rRnd(0,gap);}return {b:a,span:x};}
  _rFar=layer('far_',.55,.85,10);_rNear=layer('near_',.6,.9,30);
}
function _rDrawSilLayer(L,par,base,col){
  var c=_rctx,off=(_rScroll*par)%L.span;
  var k=Math.min(_rdpr*_rS,4096/L.span);
  if(L.cvK!==k){   // the skyline strip is painted once; what hangs over one end is painted at the other end too
    L.hh=0;for(var i=0;i<L.b.length;i++) L.hh=Math.max(L.hh,L.b[i].h);
    var cv=L.cv||document.createElement('canvas');cv.width=Math.ceil(L.span*k);cv.height=Math.ceil(L.hh*k);
    var cc=cv.getContext('2d');cc.setTransform(k,0,0,k,0,0);
    for(var pass=-1;pass<2;pass++) for(var i=0;i<L.b.length;i++){var b=L.b[i],x=b.x+pass*L.span;if(x>L.span||x+b.w<0)continue;_rSpr(cc,b.n,x,L.hh-b.h,b.w,b.h);}
    L.cv=cv;L.cvK=k;
  }
  for(var x=-off;x<_rW+30;x+=L.span) if(x+L.span>-30) c.drawImage(L.cv,x,base-L.hh+2,L.cv.width/k,L.cv.height/k);
  // v278: a haze over the far town so it reads as background, never as something on the roofs
  var hz=c.createLinearGradient(0,base-180,0,base);hz.addColorStop(0,'rgba(190,101,133,0)');hz.addColorStop(1,col);
  c.globalAlpha=.55;c.fillStyle=hz;c.fillRect(-20,base-180,_rW+40,180);c.globalAlpha=1;
  c.fillStyle=col;c.fillRect(-20,base,_rW+40,_rH-base+30);
}
function _rDrawRoofArt(r){   // a building never changes, so it is painted once on its own canvas and then only moved
  if(r.x>_rW+40||r.x+r.w<-40) return;
  var k=_rdpr*_rS,key=k+'|'+_rH;
  if(r.cvK!==key){
    var up=20;for(var i=0;i<r.ch.length;i++) up=Math.max(up,r.ch[i].h+20);
    var cv=r.cv||document.createElement('canvas');cv.width=Math.ceil((r.w+80)*k);cv.height=Math.max(1,Math.ceil((up+_rH+20-r.top)*k));
    var cc=cv.getContext('2d');cc.setTransform(k,0,0,k,0,0);_rPaintRoof(cc,r,40,up,up+_rH+20-r.top);
    r.cv=cv;r.cvK=key;r.cvUp=up;
  }
  _rctx.drawImage(r.cv,Math.round((r.x-40)*k)/k,Math.round((r.top-r.cvUp)*k)/k,r.cv.width/k,r.cv.height/k);
}
function _rPaintRoof(c,r,x,y,bot){
  var A=r.a,w=r.w,tw=A.tw,th=A.th,fam='w_'+A.fam+'_';
  for(var row=0;row<A.cells.length;row++){var yy=y+8+row*th;if(yy>bot)break;var line=A.cells[row];
    for(var k=0;k<A.cols;k++){var cl=line[k],xx=x+k*tw,n;
      if(row===0) n=k===0?'TopLeft':k===A.cols-1?'TopRight':'TopMid';
      else n=k===0?'MidLeft':k===A.cols-1?'MidRight':cl.w;
      _rSpr(c,fam+n,xx-.4,yy-.4,tw+.8,th+.8);
      if(cl.win&&row>0) _rSpr(c,'win_'+A.wk+'_'+(cl.lit?'on':'off'),xx+tw*.12,yy+th*.08,tw*.76,th*.84);
    }}
  for(var i=0;i<A.aw.length;i++){var a=A.aw[i];_rSpr(c,'p_'+a.n,x+a.k*tw+tw*.04,y+8+2*th-th*.12,tw*.92,th*.5);}
  if(A.sign){var sx=A.sign.right?x+w-2:x-th*.9+2;_rSpr(c,'p_'+A.sign.n,sx,y+8+th*1.15,th*.9,th*.9);}
  // roof edge: the top of the pack's roof tile, a little wider than the wall
  var cw=26*(th/70)*1.4,n=Math.ceil((w+12)/th);
  for(var k=0;k<n;k++){var segW=Math.min(th,w+12-k*th);_rSprPart(c,'cap_'+A.cap,0,0,70*segW/th,26,x-6+k*th,y-2,segW,cw);}
  c.fillStyle='rgba(20,10,40,.25)';c.fillRect(x-6,y-2+cw,w+12,2);
  // v278: no fences/anemometers on the roof any more: players took them for things to jump over. Only chimneys stand on a roof.
  // chimneys (solid, the cat can land on them): the pack's chimney, cap kept, body stretched to the chimney's height
  for(var k=0;k<r.ch.length;k++){var h=r.ch[k],cx=x+h.x,ct=y-h.h;
    _rSprPart(c,'p_chimney',6,26,58,44,cx,ct+5,h.w,h.h-3);
    _rSprPart(c,'p_chimney',0,0,70,26,cx-4,ct-6,h.w+8,13);
    // v278: brick-red with a dark outline so a chimney (the only thing to jump over) stands out from the grey-blue town behind
    c.save();c.globalCompositeOperation='multiply';c.fillStyle='#E8775A';c.fillRect(cx,ct+5,h.w,h.h-3);c.fillStyle='#D2604A';c.fillRect(cx-4,ct-6,h.w+8,13);c.restore();
    c.strokeStyle='#2A1838';c.lineWidth=2.5;c.lineJoin='round';c.strokeRect(cx,ct+6,h.w,h.h-5);c.strokeRect(cx-4,ct-6,h.w+8,12);
  }
}
var _rFISHC=['blue','orange','pink','green'];
function _rDrawFishArt(f){
  var c=_rctx,b=Math.sin(_rT*4+f.ph)*3,s=30;
  if(f.fc==null) f.fc=_rFISHC[Math.floor(Math.random()*4)];
  c.save();c.translate(f.x,f.y+b);c.rotate(Math.sin(_rT*5+f.ph)*.08);_rSpr(c,'fish_'+f.fc,-s/2,-s/2,s,s);c.restore();
}
function _rDrawSkyArt(){
  var c=_rctx,g=c.createLinearGradient(0,0,0,_rBase+40);
  g.addColorStop(0,'#3B2F6B');g.addColorStop(.35,'#6C4384');g.addColorStop(.62,'#BE6585');g.addColorStop(.85,'#F3A273');g.addColorStop(1,'#F9C27C');
  c.fillStyle=g;c.fillRect(-20,-40,_rW+40,_rH+80);
  var bh=(_rBase-20)/8;
  c.fillStyle='#FFF1C9';
  for(var i=0;i<_rStars.length;i++){var st=_rStars[i],sx=st.x*_rW,sy=st.y*bh*3,z=st.s*.55*(.6+.4*Math.sin(_rT*2+st.t));if(sy>bh*3)continue;c.globalAlpha=.8;c.fillRect(sx-z/2,sy-z/2,z,z);}
  c.globalAlpha=1;
  _rSpr(c,'moon',_rW*.5-40,Math.max(64,bh*1.3-10),80,82);
  for(var i=0;i<_rClouds.length;i++){var cl=_rClouds[i],w=cl.w*.5,span=_rW+w*2,cx=((cl.x-_rScroll*cl.d)%span+span)%span-w,cy=cl.y*bh*5-w*.3;
    var cn='cloud'+[1,2,3,5][i%4],cf=_rAF[cn];c.globalAlpha=.5;_rSpr(c,cn,cx,cy,w,w*cf[3]/cf[2]);}
  c.globalAlpha=1;
}

// ── drawing ──
function _rWob(c,pts){c.beginPath();c.moveTo(pts[0],pts[1]);for(var i=2;i<pts.length;i+=2)c.lineTo(pts[i],pts[i+1]);c.closePath();}
function _rBlob(c,x,y,r,j,n,k){   // lumpy round shape: no perfect circles
  n=n||9;k=k||1;c.beginPath();
  for(var i=0;i<=n;i++){var a=i/n*Math.PI*2,rr=r*(1+k*(.13*Math.sin(a*3+j)+.07*Math.cos(a*5+j*2)));var px=x+Math.cos(a)*rr,py=y+Math.sin(a)*rr;if(i===0)c.moveTo(px,py);else c.lineTo(px,py);}
  c.closePath();
}
function _rDrawSkyLayer(Ly,par,col,litCol,base){
  var c=_rctx,off=(_rScroll*par)%Ly.span;
  c.fillStyle=col;
  for(var pass=0;pass<2;pass++){
    for(var i=0;i<Ly.b.length;i++){var b=Ly.b[i],x=b.x-off+pass*Ly.span;if(x>_rW+30||x+b.w<-30)continue;
      var y=base-b.h,w=b.w;c.fillStyle=col;
      c.beginPath();
      if(b.top==='slant'){c.moveTo(x,y+b.sl);c.lineTo(x+w,y-b.sl);}else{c.moveTo(x,y);c.lineTo(x+w,y);}
      c.lineTo(x+w,_rH+20);c.lineTo(x,_rH+20);c.closePath();c.fill();
      if(b.top==='step'){c.fillRect(x+w*.18,y-14,w*.64,15);c.fillRect(x+w*.34,y-26,w*.32,13);}
      else if(b.top==='dome'){c.beginPath();c.moveTo(x+w*.2,y+1);c.quadraticCurveTo(x+w*.22,y-w*.34,x+w*.52,y-w*.33);c.quadraticCurveTo(x+w*.8,y-w*.3,x+w*.8,y+1);c.fill();c.fillRect(x+w*.5-1,y-w*.33-12,2.5,12);}
      else if(b.top==='spire'){c.beginPath();c.moveTo(x+w*.32,y+1);c.lineTo(x+w*.5,y-30);c.lineTo(x+w*.66,y+1);c.fill();}
      else if(b.top==='tank'){c.fillRect(x+w*.22,y-20,w*.42,15);c.beginPath();c.moveTo(x+w*.2,y-20);c.lineTo(x+w*.43,y-29);c.lineTo(x+w*.66,y-20);c.fill();c.fillRect(x+w*.26,y-6,3,6);c.fillRect(x+w*.58,y-6,3,6);}
      else if(b.top==='ant'){c.fillRect(x+w*.7,y-34,2,34);c.fillRect(x+w*.7-6,y-26,14,2);}
      if(litCol){c.fillStyle=litCol;for(var k=0;k<b.win.length;k++){var q=b.win[k];c.fillRect(x+q[0],y+q[1],5*q[2],7);}}
    }
  }
}
function _rSketchRect(c,x,y,w,h,j){   // a rectangle drawn by hand: corners a little off, edges not quite straight
  c.beginPath();c.moveTo(x+j,y);c.lineTo(x+w*.5,y-j*.4);c.lineTo(x+w-j*.5,y+j*.3);c.lineTo(x+w+j*.3,y+h*.5);c.lineTo(x+w-j*.2,y+h);c.lineTo(x+w*.5,y+h+j*.4);c.lineTo(x-j*.3,y+h-j*.2);c.lineTo(x+j*.2,y+h*.5);c.closePath();
}
function _rDrawWin(c,L,x,y,q,st){
  var w=q.w,h=q.h;
  if(st===1){c.fillStyle=q.sh;c.beginPath();c.rect(x-8,y-1,7,h+2);c.rect(x+w+1,y-1,7,h+2);c.fill();c.lineWidth=1.8;c.stroke();
    c.beginPath();for(var s=y+4;s<y+h;s+=5){c.moveTo(x-7,s);c.lineTo(x-2,s);c.moveTo(x+w+2,s);c.lineTo(x+w+7,s);}c.lineWidth=1;c.stroke();}
  c.fillStyle=q.lit?'#FFD978':'#33295C';
  c.beginPath();
  if(st===0){c.moveTo(x,y+h);c.lineTo(x,y+6);c.quadraticCurveTo(x+1,y-1,x+w/2+.6,y-1.4);c.quadraticCurveTo(x+w,y,x+w,y+6);c.lineTo(x+w,y+h);c.closePath();}
  else _rSketchRect(c,x,y,w,h,q.tilt*14);
  c.fill();
  if(q.lit){ c.save();c.clip();
    c.fillStyle='#FFEDB0';c.fillRect(x+2,y+2,w*.35,h*.45);
    if(q.cur){c.fillStyle=q.cc;c.beginPath();c.moveTo(x-1,y-1);c.lineTo(x+w*.42,y-1);c.quadraticCurveTo(x+w*.08,y+h*.45,x+w*.22,y+h+1);c.lineTo(x-1,y+h+1);c.closePath();c.moveTo(x+w+1,y-1);c.lineTo(x+w*.58,y-1);c.quadraticCurveTo(x+w*.92,y+h*.45,x+w*.78,y+h+1);c.lineTo(x+w+1,y+h+1);c.closePath();c.fill();c.strokeStyle='rgba(0,0,0,.18)';c.lineWidth=1;c.stroke();}
    if(q.cat){var cx=x+w/2,cy=y+h;c.fillStyle='#2A2150';c.beginPath();c.moveTo(cx-6,cy);c.lineTo(cx-6,cy-8);c.lineTo(cx-5,cy-13);c.lineTo(cx-2,cy-9.5);c.lineTo(cx+2,cy-9.5);c.lineTo(cx+5,cy-13);c.lineTo(cx+6,cy-8);c.lineTo(cx+6,cy);c.closePath();c.fill();}
    c.restore(); }
  c.lineWidth=2.2;c.strokeStyle=L;c.stroke();
  if(st===2){c.lineWidth=1.6;c.beginPath();c.moveTo(x+w/2,y+1);c.lineTo(x+w/2,y+h-1);c.moveTo(x+1,y+h/2);c.lineTo(x+w-1,y+h/2);c.stroke();}
  // sill
  c.fillStyle='#F4EEE0';c.fillRect(x-2.5,y+h,w+5,3);c.lineWidth=1.4;c.strokeRect(x-2.5,y+h,w+5,3);
  if(q.box){c.fillStyle='#8A5530';c.fillRect(x-1,y+h+3,w+2,6);c.lineWidth=1.6;c.strokeRect(x-1,y+h+3,w+2,6);
    c.fillStyle='#5E8A45';c.fillRect(x+1,y+h-1,4,4);c.fillRect(x+w-6,y+h-2,4,5);c.fillStyle='#FF5A36';c.fillRect(x+w*.45,y+h-2,3,3);}
}
function _rDrawProp(c,L,x,y,p){
  c.lineWidth=2.2;c.strokeStyle=L;
  if(p.k==='ac'){c.fillStyle='#C9C2B4';_rSketchRect(c,x,y-16,26,16,.6);c.fill();c.stroke();c.lineWidth=1.3;c.beginPath();c.moveTo(x+4,y-11);c.lineTo(x+14,y-11);c.moveTo(x+4,y-7);c.lineTo(x+14,y-7);c.stroke();
    c.fillStyle='#8E877A';c.beginPath();c.moveTo(x+20,y-13);c.lineTo(x+23,y-8);c.lineTo(x+20,y-4);c.lineTo(x+17,y-8);c.closePath();c.fill();}
  else if(p.k==='plant'){c.fillStyle='#C66B3D';c.beginPath();c.moveTo(x,y-11);c.lineTo(x+14,y-11);c.lineTo(x+12,y);c.lineTo(x+2,y);c.closePath();c.fill();c.stroke();
    c.fillStyle='#5E8A45';c.beginPath();c.moveTo(x+7,y-11);c.quadraticCurveTo(x-4,y-18,x-1,y-26);c.quadraticCurveTo(x+6,y-20,x+7,y-11);c.moveTo(x+7,y-11);c.quadraticCurveTo(x+16,y-20,x+15,y-27);c.quadraticCurveTo(x+9,y-22,x+7,y-11);c.fill();c.stroke();}
  else if(p.k==='sky'){c.fillStyle='#8FC9D9';c.beginPath();c.moveTo(x,y);c.lineTo(x+5,y-9);c.lineTo(x+29,y-10);c.lineTo(x+33,y);c.closePath();c.fill();c.stroke();c.lineWidth=1.4;c.beginPath();c.moveTo(x+17,y-10);c.lineTo(x+17,y);c.stroke();}
  else if(p.k==='line'){var w=p.w;c.lineWidth=2.2;c.beginPath();c.moveTo(x,y);c.lineTo(x+1,y-34);c.moveTo(x+w,y);c.lineTo(x+w-1,y-34);c.stroke();
    c.lineWidth=1.3;c.beginPath();c.moveTo(x+1,y-32);c.quadraticCurveTo(x+w/2,y-24,x+w-1,y-32);c.stroke();
    for(var k=0;k<3;k++){var t=(k+.7)/3.4,cx=x+w*t,cy=y-32+Math.sin(t*Math.PI)*7,sw=Math.sin(_rT*3+k)*1.5;c.fillStyle=p.c[k];c.beginPath();c.moveTo(cx-6,cy);c.lineTo(cx+6,cy);c.lineTo(cx+5+sw,cy+12);c.lineTo(cx-5+sw,cy+11);c.closePath();c.fill();c.lineWidth=1.6;c.stroke();}}
}
function _rDrawRoof(r){
  var c=_rctx,L=_FL,x=r.x,y=r.top,w=r.w,j=r.j;
  if(x>_rW+40||x+w<-40) return;
  var bot=_rH+20,wall=_rWALL[r.col],dark=_rCAP[r.col];
  c.lineJoin='round';c.lineCap='round';c.lineWidth=3;c.strokeStyle=L;
  // wall, a touch crooked
  c.fillStyle=wall;
  _rWob(c,[x+j[0]*1.2,y+8,x+w*.5,y+8+j[1]*.5,x+w+j[1]*1.2,y+8,x+w+j[2]*1.5,bot,x+j[3]*1.5,bot]);c.fill();
  // a darker strip down one side gives the wall some depth
  c.save();c.clip();c.fillStyle='rgba(40,20,60,.13)';c.fillRect(x+w-14,y,16,bot-y);
  if(r.st===0){c.strokeStyle=dark;c.lineWidth=1.6;c.globalAlpha=.55;c.beginPath();for(var k=0;k<r.marks.length;k++){var m=r.marks[k];if(y+m[1]>_rH)continue;c.rect(x+m[0],y+m[1],12,5);}c.stroke();c.globalAlpha=1;}
  if(r.st===2){c.strokeStyle=dark;c.globalAlpha=.35;c.lineWidth=1.4;c.beginPath();for(var yy=y+22;yy<_rH;yy+=12){c.moveTo(x,yy);c.lineTo(x+w,yy+.8);}c.stroke();c.globalAlpha=1;}
  if(r.st===3&&r.crack){c.strokeStyle=dark;c.lineWidth=1.6;c.beginPath();c.moveTo(x+r.crack[0],y+r.crack[1]);for(var k=2;k<r.crack.length;k+=2)c.lineTo(x+r.crack[k],y+r.crack[k+1]);c.stroke();}
  c.restore();
  c.strokeStyle=L;c.lineWidth=3;
  _rWob(c,[x+j[0]*1.2,y+8,x+w*.5,y+8+j[1]*.5,x+w+j[1]*1.2,y+8,x+w+j[2]*1.5,bot,x+j[3]*1.5,bot]);c.stroke();
  // windows
  for(var k=0;k<r.wins.length;k++){var q=r.wins[k],wy=y+q.y;if(wy>_rH+10)continue;var wx=x+q.x;if(wx>_rW+20||wx+q.w<-20)continue;_rDrawWin(c,L,wx,wy,q,r.st);}
  if(r.st===3&&r.pipe){var px=x+r.pipe;c.fillStyle='#8E877A';c.fillRect(px-3,y+10,6,bot-y);c.lineWidth=2;c.strokeRect(px-3,y+10,6,bot-y);for(var yy=y+40;yy<_rH;yy+=70){c.fillStyle=L;c.fillRect(px-5,yy,10,3);}}
  if(r.st===2&&r.sign){var sg=r.sign;c.fillStyle=sg.c;c.lineWidth=2.4;_rSketchRect(c,x+sg.x,y+14,sg.w,12,.8);c.fill();c.stroke();c.fillStyle=L;for(var k=0;k<4;k++)c.fillRect(x+sg.x+8+k*(sg.w-16)/4,y+19,(sg.w-16)/6,2.5);}
  c.lineWidth=3;
  // roof cap: slightly wider than the wall, with a lighter top edge
  c.fillStyle=dark;
  _rWob(c,[x-6+j[4],y,x+w*.5,y-j[5]*.6,x+w+6+j[5],y+j[4]*.6,x+w+6,y+11,x-6,y+11+j[5]*.6]);c.fill();c.stroke();
  c.strokeStyle='rgba(255,255,255,.35)';c.lineWidth=2;c.beginPath();c.moveTo(x-2,y+3.5);c.lineTo(x+w+2,y+3.5+j[4]*.4);c.stroke();c.strokeStyle=L;
  // TV antenna: off since v278 (looked like an obstacle)
  if(false&&r.ant){var a=r.ant,ax=x+a.x;c.lineWidth=2.4;c.beginPath();c.moveTo(ax,y);c.lineTo(ax+2,y-a.h);c.moveTo(ax-12,y-a.h+10);c.lineTo(ax+16,y-a.h+6);c.moveTo(ax-7,y-a.h+20);c.lineTo(ax+11,y-a.h+17);c.stroke();c.lineWidth=3;}
  // chimneys
  for(var k=0;k<r.ch.length;k++){var h=r.ch[k],cx=x+h.x,ct=y-h.h,cj=h.j;
    c.fillStyle='#C4553A';_rWob(c,[cx+cj[0],ct,cx+h.w+cj[1],ct,cx+h.w,y+2,cx,y+2]);c.fill();c.stroke();
    c.fillStyle='rgba(60,20,20,.22)';c.fillRect(cx+h.w*.62,ct+2,h.w*.36,h.h-2);
    c.strokeStyle='#7E2E20';c.lineWidth=1.6;c.beginPath();for(var by=ct+10,rw=0;by<y-2;by+=9,rw++){c.moveTo(cx+2,by);c.lineTo(cx+h.w-2,by);var o=rw%2?h.w*.3:h.w*.6;c.moveTo(cx+o,by);c.lineTo(cx+o,by+9);}c.stroke();c.strokeStyle=L;c.lineWidth=3;
    c.fillStyle='#8E3424';_rWob(c,[cx-4,ct-7+cj[2],cx+h.w+4,ct-7+cj[3],cx+h.w+4,ct+1,cx-4,ct+1]);c.fill();c.stroke();
  }
}

function _rDrawFish(f){
  var c=_rctx,L=_FL,b=Math.sin(_rT*4+f.ph)*3,x=f.x,y=f.y+b,wg=Math.sin(_rT*10+f.ph)*2;
  c.save();c.translate(x,y);c.lineWidth=2.2;c.strokeStyle=L;c.lineJoin='round';
  c.fillStyle='#8FE3F2';
  c.beginPath();c.moveTo(-12,0);c.quadraticCurveTo(-3,-9,8,-2);c.lineTo(10,0);c.lineTo(8,2.5);c.quadraticCurveTo(-3,9,-12,0);c.closePath();c.fill();c.stroke();
  c.fillStyle='#4FB6CC';c.beginPath();c.moveTo(-11,0);c.lineTo(-19,-6+wg);c.lineTo(-17,0);c.lineTo(-19,6+wg);c.closePath();c.fill();c.stroke();
  c.fillStyle=L;c.fillRect(3,-3,2.6,2.6);
  c.restore();
}
// one leg: hip -> knee -> paw. bend: which way the knee points (1 forward, -1 back); far legs are a shade darker
var _rFarC='',_rFarOf='';
function _rFarCol(col){   // the same fur, 30% darker
  if(col!==_rFarOf){_rFarOf=col;var n=/^#[0-9a-f]{6}$/i.test(col)?parseInt(col.slice(1),16):-1;
    _rFarC=n<0?col:'rgb('+Math.round((n>>16)*.7+13)+','+Math.round((n>>8&255)*.7+6)+','+Math.round((n&255)*.7+15)+')';}
  return _rFarC;
}
function _rLeg(c,hx,hy,fx,fy,bend,col){
  var dx=fx-hx,dy=fy-hy,d=Math.sqrt(dx*dx+dy*dy),l=7.4,m=Math.min(d,l*1.98);
  if(d>m){fx=hx+dx*m/d;fy=hy+dy*m/d;dx=fx-hx;dy=fy-hy;d=m;}
  var h=Math.sqrt(Math.max(0,l*l-d*d/4)),kx=hx+dx/2+(d?dy/d:0)*h*bend,ky=hy+dy/2-(d?dx/d:0)*h*bend;
  for(var k=0;k<2;k++){
    c.strokeStyle=c.fillStyle=k?col:_FL;c.lineWidth=k?3.6:7.4;
    c.beginPath();c.moveTo(hx,hy);c.quadraticCurveTo(kx,ky,fx,fy-2.2);c.stroke();
    var g=k?0:1.9;   // the paw: flat under, rounder at the toes
    c.beginPath();c.moveTo(fx-2.6-g,fy+g*.6);c.lineTo(fx-2.2-g,fy-3.4-g);c.quadraticCurveTo(fx+4.6+g,fy-4.4-g,fx+5+g,fy-.6);c.lineTo(fx+4.4+g*.8,fy+g*.6);c.closePath();c.fill();
  }
}
// where a paw is in the run: half the cycle it stands and is carried back, half it lifts and swings forward
function _rPaw(t){
  t-=Math.floor(t);if(t<.5) return [8.5-34*t,0];
  var u=(t-.5)*2,e=u*u*(3-2*u);return [-8.5+17*e,-7.5*Math.sin(Math.PI*Math.pow(u,.8))];
}
var _rAirK=0;   // 0 running .. 1 in the air (drawing only)
function _rDrawCat(){
  var c=_rctx,L=_FL,p=_rP;if(!p) return;
  var col=_skinCur().cat,ph=p.run*1.5/(Math.PI*2),air=!p.ground||p.dead;
  _rAirK+=((air?1:0)-_rAirK)*.35;
  var k=_rAirK,v=Math.max(-1,Math.min(1,p.vy/420)),sq=p.land>0?1+p.land*2:1;
  var bob=(1-k)*Math.cos(ph*Math.PI*4)*1.3,lift=5-(sq-1)*14+bob,hip=-9.5-lift+bob*.4;
  c.save();c.translate(_rPX,p.y-1);
  if(p.dead)c.rotate(p.spin);else c.rotate(p.tilt*Math.PI/180+(1-k)*Math.sin(ph*Math.PI*4)*.025);
  c.lineCap='round';c.lineJoin='round';
  // tail behind the cat: swings against the legs, trails down on the way up and flies up on the way down
  var sw=(1-k)*Math.sin(ph*Math.PI*2+2.4)*5-k*v*9;
  c.strokeStyle=L;c.lineWidth=7;c.beginPath();c.moveTo(-12,-10-lift);c.quadraticCurveTo(-26,-14-lift+sw*.4,-26,-28-lift+sw);c.stroke();
  c.strokeStyle=col;c.lineWidth=3.6;c.beginPath();c.moveTo(-12,-10-lift);c.quadraticCurveTo(-26,-14-lift+sw*.4,-26,-28-lift+sw);c.stroke();
  // legs: [hip x, phase, front leg, far side]; the far pair first, then the near pair, the body covers the hips
  var legs=[[-6,.56,0,1],[10,.06,1,1],[-9,0,0,0],[7,.5,1,0]];
  for(var i=0;i<4;i++){
    var q=legs[i],s=_rPaw(ph+q[1]),fx=q[0]+s[0],fy=s[1],up=Math.max(0,-v),dn=Math.max(0,v),o=q[3]?2:0;
    // in the air: going up the back legs trail and the front ones tuck, going down all four reach for the roof
    var ax=q[2]?q[0]+7+dn*2-o:q[0]-7*up-1+dn*2+o,ay=q[2]?-9*up-4*(1-up)+dn*3-o:-2-3*(1-up)+dn*2-o;
    _rLeg(c,q[0],hip,fx+(ax-fx)*k,fy+(ay-fy)*k,q[2]?1:-1,q[3]?_rFarCol(col):col);
  }
  _flatCat(c,{x:0,y:-17*1.25/sq-lift,sx:1.25*sq,sy:1.25/sq,eye:1,feet:false,mood:p.dead?'down':(!p.ground&&p.vy<0?'up':(!p.ground?'down':'idle'))});
  c.restore();
}
function _rDraw(){
  var c=_rctx,L=_FL,art=_rArt();
  c.save();c.translate(_rShakeX,_rShakeY);
  if(art){
    _rDrawSkyArt();
    _rDrawSilLayer(_rFar,.12,_rBase+30,'#7A5794');
    _rDrawSilLayer(_rNear,.32,_rBase+60,'#523C78');
  } else {
  // dusk sky: flat bands, but each edge wavy like a painted wash
  var bands=['#3B2F6B','#4E3778','#6C4384','#91518A','#BE6585','#E07F7A','#F3A273','#F9C27C'],bh=(_rBase-20)/bands.length;
  c.fillStyle=bands[0];c.fillRect(-20,-40,_rW+40,_rH+80);
  for(var i=1;i<bands.length;i++){var by=i*bh,ph=_rScroll*.01*(i%2?1:-1);c.fillStyle=bands[i];c.beginPath();c.moveTo(-20,_rH+20);c.lineTo(-20,by);
    for(var xx=-20;xx<=_rW+20;xx+=24)c.lineTo(xx,by+Math.sin(xx/70+i*1.7+ph)*4+Math.sin(xx/23+i)*1.5);
    c.lineTo(_rW+20,_rH+20);c.closePath();c.fill();}
  // stars: small four-point twinkles in the dark top of the sky
  c.fillStyle='#FFF1C9';
  for(var i=0;i<_rStars.length;i++){var st=_rStars[i],sx=st.x*_rW,sy=st.y*bh*3,z=st.s*(.6+.4*Math.sin(_rT*2+st.t));if(sy>bh*3)continue;
    c.beginPath();c.moveTo(sx,sy-z);c.lineTo(sx+z*.3,sy-z*.3);c.lineTo(sx+z,sy);c.lineTo(sx+z*.3,sy+z*.3);c.lineTo(sx,sy+z);c.lineTo(sx-z*.3,sy+z*.3);c.lineTo(sx-z,sy);c.lineTo(sx-z*.3,sy-z*.3);c.closePath();c.fill();}
  // moon: a fat crescent, a little lopsided
  var mx=_rW*.5,my=Math.max(92,bh*1.3+30);
  c.fillStyle='#FFF1C9';c.strokeStyle=L;c.lineWidth=2.5;c.beginPath();
  c.moveTo(mx+4,my-27);c.quadraticCurveTo(mx-30,my-20,mx-26,my+4);c.quadraticCurveTo(mx-20,my+28,mx+8,my+25);c.quadraticCurveTo(mx-12,my+14,mx-11,my-1);c.quadraticCurveTo(mx-9,my-20,mx+4,my-27);c.closePath();c.fill();c.stroke();
  // long flat clouds drifting slowly
  for(var i=0;i<_rClouds.length;i++){var cl=_rClouds[i],span=_rW+cl.w*2,cx=((cl.x-_rScroll*cl.d)%span+span)%span-cl.w,cy=cl.y*bh*5,w=cl.w,jj=cl.j;
    c.fillStyle=i%2?'rgba(255,214,190,.55)':'rgba(240,160,170,.5)';c.beginPath();c.moveTo(cx,cy);
    c.quadraticCurveTo(cx+w*.12,cy-9-jj[0]*3,cx+w*.25,cy-5);c.quadraticCurveTo(cx+w*.38,cy-18-jj[1]*4,cx+w*.55,cy-8);c.quadraticCurveTo(cx+w*.7,cy-14-jj[2]*3,cx+w*.82,cy-4);c.quadraticCurveTo(cx+w*.95,cy-6,cx+w,cy);
    c.lineTo(cx+w*.9,cy+4+jj[3]);c.lineTo(cx+w*.1,cy+4-jj[4]);c.closePath();c.fill();}
  _rDrawSkyLayer(_rSky1,.12,'#7A5794','#C79BC2',_rBase+30);
  _rDrawSkyLayer(_rSky2,.32,'#523C78','#F3C47A',_rBase+60);
  }
  for(var i=0;i<_rSmoke.length;i++){var s=_rSmoke[i];c.globalAlpha=Math.max(0,s.life/1.6)*.7;c.fillStyle='#E9E1EF';_rBlob(c,s.x,s.y,s.r,s.j,8);c.fill();}
  c.globalAlpha=1;
  for(var i=0;i<_rRoofs.length;i++){if(art)_rDrawRoofArt(_rRoofs[i]);else _rDrawRoof(_rRoofs[i]);}
  for(var i=0;i<_rFish.length;i++){var f=_rFish[i];if(f.x>-30&&f.x<_rW+30){if(art)_rDrawFishArt(f);else _rDrawFish(f);}}
  _rDrawCat();
  for(var i=0;i<_rParts.length;i++){var p=_rParts[i];c.globalAlpha=Math.max(0,p.life/p.maxLife);c.fillStyle=p.color;c.fillRect(p.x-p.size/2,p.y-p.size/2,p.size,p.size);}
  c.globalAlpha=1;
  c.font='800 17px '+_soloFont();c.textAlign='center';c.lineJoin='round';
  for(var i=0;i<_rPopups.length;i++){var p=_rPopups[i];c.globalAlpha=p.life/p.maxLife;c.lineWidth=4;c.strokeStyle=L;c.strokeText(p.text,p.x,p.y);c.fillStyle=p.color;c.fillText(p.text,p.x,p.y);}
  c.globalAlpha=1;c.restore();
}

function _rLoop(now){
  _rFrameId=requestAnimationFrame(_rLoop);
  var dt=(now-_rLastT)/1000;if(_rState==='playing'&&_soloPace(dt,_rdpr)) _rSharp();
  if(dt>.05)dt=.05;if(!(dt>0))dt=0;_rLastT=now;
  if(_rState==='playing'&&((++_soloTick)%60===0)) _soloCheckPage();
  if(_rState==='playing'||_rState==='dead'){ _rAcc+=dt; while(_rAcc>=SOLO_STEP){ _rAcc-=SOLO_STEP; _rStep(); } }
  else if(_rState==='menu') _rUpdate(dt);
  _rDraw();
}

function _rStep(){ var pl=_rState==='playing'; _rUpdate(SOLO_STEP); if(pl) _rTick++; }
function _rPause(){
  if(_rState!=='playing') return;
  _soloEv(_rRec,_rTick,2,1);   // the hold ends without cutting the jump (replayed as just that)
  _rState='paused';_rHeld=false;
  document.getElementById('roof-pause').style.display='flex';
  document.getElementById('roof-hud').style.opacity='0';
}
function _rResume(){
  if(_rState!=='paused') return;
  _rState='playing';
  document.getElementById('roof-pause').style.display='none';
  document.getElementById('roof-hud').style.opacity='';
  _rLastT=performance.now();
}
window._rPause=_rPause;
document.addEventListener('visibilitychange',function(){ if(document.hidden) _rPause(); });

function _rStartGame(){
  _soloCheckPage();
  if(!_soloReady('roof',_rStartGame)) return;
  _rEnsureAudio();
  _rInit(_soloTake('roof'));_rState='playing';
  document.getElementById('roof-overlay').classList.add('in-run');
  document.getElementById('roof-start').style.display='none';
  var dd=document.getElementById('roof-death');dd.style.display='none';dd.classList.remove('visible');
  document.getElementById('roof-pause').style.display='none';
  document.getElementById('roof-settings').style.display='none';
  document.getElementById('roof-hud').style.opacity='';
  var hb=document.getElementById('roof-hud-best');if(hb) hb.textContent=_rBest>0?_t('roofBest').replace('{n}',_rBest):'';
  _rLastT=performance.now();
  if(!_rFrameId) _rLoop(_rLastT);
}

function _rDrawStartChar(){
  var bc=document.getElementById('roof-start-char');if(!bc) return;
  var b=bc.getContext('2d');bc.width=180;bc.height=180;b.clearRect(0,0,180,180);
  b.save();b.translate(90,150);b.lineJoin='round';b.lineWidth=3;b.strokeStyle=_FL;
  b.fillStyle='#C4553A';b.beginPath();b.moveTo(-70,0);b.lineTo(72,-3);b.lineTo(70,24);b.lineTo(-72,24);b.closePath();b.fill();b.stroke();
  b.save();b.scale(3,3);
  b.lineCap='round';b.strokeStyle=_FL;b.lineWidth=7/3*1.6;b.beginPath();b.moveTo(-10,-8);b.quadraticCurveTo(-21,-11,-20,-24);b.stroke();
  b.strokeStyle=_skinCur().cat;b.lineWidth=3.6/3*1.6;b.beginPath();b.moveTo(-10,-8);b.quadraticCurveTo(-21,-11,-20,-24);b.stroke();
  _flatCat(b,{x:0,y:-15,sx:1,sy:1,eye:1});
  b.restore();b.restore();
}

var _rBound=false;
function _rBind(){
  if(_rBound) return;_rBound=true;
  _rc.addEventListener('pointerdown',function(e){e.preventDefault();_rPress();});
  _rc.addEventListener('pointerup',function(e){_rRelease();});
  _rc.addEventListener('pointercancel',function(e){_rRelease();});
  _rc.addEventListener('touchstart',function(e){e.preventDefault();},{passive:false});
  _rc.addEventListener('touchmove',function(e){e.preventDefault();},{passive:false});
  _rc.addEventListener('contextmenu',function(e){e.preventDefault();});
  window.addEventListener('keydown',function(e){
    if(!_rg.active) return;
    var k=e.key;if(k===' '||k==='ArrowUp'||k==='w'||k==='W'||k==='Spacebar'){
      if(document.getElementById('roof-start').style.display==='flex'&&_rState==='menu'){e.preventDefault();_rStartGame();return;}
      if(_rState!=='playing') return;
      e.preventDefault();if(!e.repeat)_rPress();
    }
    else if((k==='p'||k==='P')&&_rState==='playing') _rPause();
  });
  window.addEventListener('keyup',function(e){if(!_rg.active) return;var k=e.key;if(k===' '||k==='ArrowUp'||k==='w'||k==='W'||k==='Spacebar')_rRelease();});
}

window.openRoofGame=function(){
  try{gpvQueue();}catch(e){}
  var ov=document.getElementById('roof-overlay');
  ov.classList.add('open');
  _rArtLoad();
  _rc=document.getElementById('roof-canvas');_rctx=_rc.getContext('2d');
  _rResize();
  _rg._resizeHandler=function(){if(_rg.active) _rResize();};
  window.addEventListener('resize',_rg._resizeHandler);
  _rBind();
  _rBest=soloBestGet('roof');
  try{var ss=localStorage.getItem('roof_sfx');if(ss!==null) _rSfxOn=ss!=='0';}catch(e){}
  var tg=document.getElementById('roof-sfx-toggle');
  if(tg){tg.className='tower-toggle'+(_rSfxOn?' on':'');tg.onclick=function(){_rSfxOn=!_rSfxOn;this.className='tower-toggle'+(_rSfxOn?' on':'');try{localStorage.setItem('roof_sfx',_rSfxOn?'1':'0');}catch(e){}};}
  document.getElementById('roof-btn-start').onclick=function(){_rStartGame();};
  document.getElementById('roof-btn-retry').onclick=function(){_rStartGame();};
  document.getElementById('roof-btn-pause').onclick=function(e){e.stopPropagation();_rPause();};
  document.getElementById('roof-btn-resume').onclick=function(){_rResume();};
  document.getElementById('roof-btn-settings').onclick=function(){_rSettingsFrom='pause';document.getElementById('roof-pause').style.display='none';document.getElementById('roof-settings').style.display='flex';};
  document.getElementById('roof-btn-exit').onclick=function(){if(_rState==='paused'&&!_rCheat&&!_rImpossible())_soloFinish(_rRec,_rTick,_rScore);_rState='menu';closeRoofGame();};
  document.getElementById('roof-btn-leave').onclick=function(){_rState='menu';closeRoofGame();};
  document.getElementById('roof-start-gear').onclick=function(e){e.stopPropagation();_rSettingsFrom='start';document.getElementById('roof-start').style.display='none';document.getElementById('roof-settings').style.display='flex';};
  document.getElementById('roof-settings-back').onclick=function(){document.getElementById('roof-settings').style.display='none';if(_rSettingsFrom==='start') document.getElementById('roof-start').style.display='flex';else document.getElementById('roof-pause').style.display='flex';};
  var bestEl=document.getElementById('roof-start-best');
  if(bestEl) bestEl.textContent=_rBest>0?_t('roofBest').replace('{n}',_rBest):'';
  _rDrawStartChar();
  _soloBoardLoad('roof');_soloTickets('roof');_soloResend('roof');
  _rState='menu';_rg.active=true;_rScroll=0;
  _rInit();_rLastT=performance.now();
  document.getElementById('roof-hud').style.opacity='0';
  document.getElementById('roof-start').style.display='flex';
  document.getElementById('roof-death').style.display='none';
  document.getElementById('roof-death').classList.remove('visible');
  document.getElementById('roof-pause').style.display='none';
  document.getElementById('roof-settings').style.display='none';
  if(!_rFrameId) _rLoop(_rLastT);
  try{applyTranslations();}catch(e){}
};

_soloReplayers.roof=function(rec,end){
  return _soloReplayRun(rec,end,{
    init:function(seed,vw,vh){ _rDims(vw,vh);_rInit(seed);_rState='playing'; },
    alive:function(){ return _rState==='playing'; },
    step:function(){ _rUpdate(SOLO_STEP); },
    apply:function(c,v){ if(c===1) _rPressApply(); else if(c===2){ _rHeld=false; if(v!==1&&_rP){ _rP.hold=0; if(_rP.vy<_rCUT) _rP.vy=_rCUT; } } else if(c===3) _rDims(Math.floor(v/65536),v%65536); },
    score:function(){ return _rScore; }
  });
};
window.closeRoofGame=function(){
  if(_rState==='playing'){_rPause();return;}
  var ov=document.getElementById('roof-overlay');
  ov.classList.remove('in-run','open');
  setTimeout(function(){try{gpvQueue();}catch(e){}},50);
  try{soloBestRender();}catch(e){}
  _rg.active=false;
  if(_rFrameId){cancelAnimationFrame(_rFrameId);_rFrameId=null;}
  if(_rg._resizeHandler) window.removeEventListener('resize',_rg._resizeHandler);
};
})();

// ══════════ BOX STACK (drop boxes into a tower; every box is a little smaller than the last, unless the last drop was perfect) ══════════
(function(){
var _kg={active:false};
var _kc,_kctx,_kdpr,_kS=1,_kVW=400,_kVH=700,_kOX=0;
var _kNow=performance.now.bind(performance),_kRealT0=0,_kW0=0;   // anti-cheat: the real clock, kept before any console script can replace it
var _kState='menu',_kPh='aim',_kBox=[],_kM=null,_kFallG=[],_kParts=[],_kPopups=[],_kClouds=[],_kStars=[],_kBirds=[];
var _kScore=0,_kBest=0,_kN=0,_kStreak=0,_kPerfN=0,_kGameTime=0,_kWait=0,_kCheat=false,_kT=0,_kWind=0;
var _kFrameId,_kLastT=0,_kCam=-600,_kShakeD=0,_kShakeX=0,_kShakeY=0,_kCatJ=null,_kWhy='';
var _kAudioCtx=null,_kOutG=null,_kSfxOn=true,_kSettingsFrom='start';
var _kRec=null,_kTick=0,_kAcc=0;   // the run's record and steps played (see VERIFIED RUNS)
// world: 400 units wide, the ground's top at y=0, the tower grows upward (negative y)
var _kWW=400,_kG=2400,_kW0B=118,_kSHR=.985,_kWMIN=22,_kDROP=150,_kSPD0=140,_kSPDMAX=430,_kAIMSHR=.08,_kAIMMIN=.7,_kWAIT=.3;
// a perfect drop makes the next box bigger (x _kGROW), up to a limit: full size for _kFULL boxes, then a little lower with every box, so every run ends
var _kGROW=1.1,_kFULL=40,_kCAPSHR=.986,_kNxt=118,_kCap=118,_kGrew=false;
var _kCOL=['#D9A86C','#C8925A','#E2B77E','#CF9F68','#B98450'];
var _kSTAMP=['fish','up','cup','paw','fish','none','up','paw'];

function _kPick(a){return a[Math.floor(Math.random()*a.length)];}
function _kRnd(a,b){return a+Math.random()*(b-a);}
function _kJit(n){var a=[];for(var i=0;i<n;i++)a.push(Math.random()*2-1);return a;}

function _kEnsureAudio(){
  if(!_kAudioCtx){try{_kAudioCtx=new(window.AudioContext||window.webkitAudioContext)();}catch(e){return;}}
  if(_kAudioCtx.state==='suspended') _kAudioCtx.resume();
  if(!_kOutG){_kOutG=_kAudioCtx.createGain();_kOutG.gain.value=.7;_kOutG.connect(_kAudioCtx.destination);}
}
function _kTone(type,f0,f1,dur,vol,delay){
  var ctx=_kAudioCtx,now=ctx.currentTime+(delay||0),o=ctx.createOscillator(),g=ctx.createGain();
  o.type=type;o.frequency.setValueAtTime(f0,now);o.frequency.exponentialRampToValueAtTime(f1,now+dur*.8);
  g.gain.setValueAtTime(vol,now);g.gain.exponentialRampToValueAtTime(.001,now+dur);
  o.connect(g);g.connect(_kOutG);o.start(now);o.stop(now+dur+.01);
  o.onended=function(){try{o.disconnect();g.disconnect();}catch(e){}};
}
function _kSfx(t,n){
  if(!_kSfxOn||_soloSim) return;_kEnsureAudio();if(!_kAudioCtx) return;
  if(t==='drop'){_kTone('triangle',420,260,.09,.08);}
  else if(t==='land'){_kTone('triangle',150,80,.12,.2);_kTone('square',90,60,.06,.05);}
  else if(t==='perfect'){var f=[660,740,830,990,1110][Math.min((n||1)-1,4)];_kTone('sine',f,f*1.5,.14,.24);_kTone('triangle',f*1.5,f*2,.1,.1,.03);}
  else if(t==='fall'){_kTone('sawtooth',380,60,.6,.2);}
}

// sizes: the same world on every screen; a tall phone and a wide desktop only see more sky or more ground on the sides
function _kDims(vw,vh){
  _kS=Math.min(vw/430,vh/660);
  _kVW=vw/_kS;_kVH=vh/_kS;_kOX=(_kVW-_kWW)/2;
}
function _kSharp(){
  var vw=window.innerWidth,vh=window.innerHeight;_kdpr=_soloDpr(vw,vh);
  _kc.width=vw*_kdpr;_kc.height=vh*_kdpr;
  _kctx.setTransform(_kdpr*_kS,0,0,_kdpr*_kS,0,0);
}
function _kResize(){
  var vw=window.innerWidth,vh=window.innerHeight;
  _kDims(vw,vh);
  if(_kState==='playing'||_kState==='paused') _soloEv(_kRec,_kTick,3,(vw|0)*65536+(vh|0));
  _kSharp();
}

// Gameplay randomness (which side a box comes from, the breeze) comes ONLY from this seeded generator, so a run can be
// rebuilt from its seed. Looks (box stamps, clouds, particles) use Math.random and never touch it.
var _kR=Math.random;
function _kTop(){return _kBox[_kBox.length-1];}
function _kNextSize(perf){   // the size of the next box
  if(_kN>_kFULL) _kCap*=_kCAPSHR;
  var w=_kNxt*_kSHR;if(perf) w=Math.max(w,Math.min(_kCap,_kNxt*_kGROW));
  w=Math.max(_kWMIN,w);_kGrew=w-_kNxt>=1.5;_kNxt=w;
}
function _kLook(b){   // a cardboard box drawn by hand: corners a little off, a tape strip, a stamp on the side
  b.col=_kPick(_kCOL);b.j=_kJit(10);b.st=_kPick(_kSTAMP);b.tp=_kRnd(-.12,.12);b.fl=Math.random()<.5;return b;
}
function _kSpawn(){
  var n=_kN,w=_kNxt,top=_kTop(),fromL=_kR()<.5;
  _kWind=(_kR()*2-1)*(3+Math.min(n,40)*.12);   // a light breeze: moves a falling box a few units at most
  _kM={w0:w,w:w,h:Math.max(19,w*.72),x:fromL?w/2+6:_kWW-w/2-6,dir:fromL?1:-1,spd:Math.min(_kSPDMAX,_kSPD0+n*4.5),aim:0,vy:0,y:0};
  _kM.y=top.y-_kDROP-_kM.h;
  _kLook(_kM);_kPh='aim';
  if(_kGrew&&!_soloSim) _kM.gr=.8;   // looks only: the box pops and shows a green +
}
function _kInit(seed){
  var tk=seed!=null; if(!tk) seed=_soloSeed();
  _kRec=_soloRec('stack',seed,tk);_kTick=0;_kAcc=0;
  _kR=_soloRng(seed>>>0);
  _kBox=[_kLook({x:_kWW/2,w:170,h:24,y:-24,base:true})];_kFallG=[];_kParts=[];_kPopups=[];
  _kN=0;_kScore=0;_kStreak=0;_kPerfN=0;_kGameTime=0;_kWait=0;_kCheat=false;_kWhy='';
  _kNxt=_kW0B;_kCap=_kW0B;_kGrew=false;
  _kSpawn();
  _kCatJ=null;_kRealT0=_kNow();_kW0=_soloWT;_soloWStale=false;
  _kShakeD=0;_kShakeX=0;_kShakeY=0;
  var se=document.getElementById('stack-score');if(se)se.textContent='0';
  var ce=document.getElementById('stack-combo');if(ce)ce.style.opacity='0';
}

function _kShake(a){_kShakeD=Math.max(_kShakeD,a);}
function _kSpawnParts(x,y,n,col,spr,life,up){
  if(_soloSim) return;
  for(var i=0;i<n;i++){var ang=up?-Math.PI*_kRnd(.05,.95):Math.random()*Math.PI*2,sp=spr*(.3+Math.random()*.7);_kParts.push({x:x,y:y,vx:Math.cos(ang)*sp,vy:Math.sin(ang)*sp,life:life*(.5+Math.random()*.5),maxLife:life,size:2+Math.random()*4,color:col});}
}
function _kPopup(x,y,t,c){if(!_soloSim)_kPopups.push({x:x,y:y,text:t,color:c,life:.9,maxLife:.9});}

function _kPress(){
  if(_kState==='menu'){_kStartGame();return;}
  if(_kState!=='playing'||_kPh!=='aim') return;
  _soloEv(_kRec,_kTick,1,0);_kDrop();
}
function _kDrop(){ if(_kPh!=='aim') return; _kPh='fall';_kM.vy=0;_kSfx('drop'); }

function _kLand(){
  var m=_kM,top=_kTop(),dx=m.x-top.x,ad=dx<0?-dx:dx;
  if(ad>=(m.w+top.w)/2){_kDie('miss',null);return;}
  if(ad>top.w/2){_kDie('tip',dx);return;}
  var tol=Math.max(3,top.w*.045),perf=ad<=tol;
  if(perf){m.x=top.x;_kStreak++;_kPerfN++;}else _kStreak=0;
  m.y=top.y-m.h;
  var nb={x:m.x,w:m.w,h:m.h,y:m.y,col:m.col,j:m.j,st:m.st,tp:m.tp,fl:m.fl,sq:.18};
  _kBox.push(nb);   // boxes are taped together: a box that lands with its middle over the top box always stays (no tower collapse)
  _kN++;_kNextSize(perf);
  var pts=1+(perf?Math.min(_kStreak,5):0);_kScore+=pts;
  _kSfx(perf?'perfect':'land',_kStreak);_kShake(perf?2:1.2);
  _kSpawnParts(m.x-m.w/2,top.y,4,'#F3E2C2',60,.3,true);_kSpawnParts(m.x+m.w/2,top.y,4,'#F3E2C2',60,.3,true);
  if(perf){_kPopup(m.x,m.y-12,'+'+pts,'#FFE07A');_kSpawnParts(m.x,m.y,10,'#FFE07A',140,.4,true);}
  var ce=document.getElementById('stack-combo');if(ce){if(_kStreak>1){ce.textContent='x'+_kStreak;ce.style.opacity='1';}else ce.style.opacity='0';}
  var se=document.getElementById('stack-score');if(se)se.textContent=_kScore;
  if(!_soloSim) _kCatJ={fx:top.x,fy:top.y,t:0};
  _kM=null;_kPh='wait';_kWait=_kWAIT;
}

function _kUpdate(dt){
  _kT+=dt;
  if(_kShakeD>0){_kShakeX=(Math.random()-.5)*_kShakeD*2;_kShakeY=(Math.random()-.5)*_kShakeD*2;_kShakeD*=.85;if(_kShakeD<.2){_kShakeD=0;_kShakeX=0;_kShakeY=0;}}
  if(_kState==='playing'||_kState==='menu'){
    if(_kState==='playing') _kGameTime+=dt;
    var m=_kM;
    if(_kPh==='aim'&&m){
      m.x+=m.dir*m.spd*dt;
      var lo=m.w/2+6,hi=_kWW-m.w/2-6;
      if(m.x>hi){m.x=hi-(m.x-hi);m.dir=-1;}else if(m.x<lo){m.x=lo+(lo-m.x);m.dir=1;}
      if(_kState==='playing'){   // the box shrinks while it slides: waiting costs size
        m.aim+=dt;var k=1-m.aim*_kAIMSHR;if(k<_kAIMMIN)k=_kAIMMIN;
        var nw=m.w0*k;if(nw<_kWMIN)nw=_kWMIN;if(nw>m.w)nw=m.w;
        var bot=m.y+m.h;m.w=nw;m.h=Math.max(19,nw*.72);m.y=bot-m.h;
      }
    }else if(_kPh==='fall'&&m){
      m.vy+=_kG*dt;m.y+=m.vy*dt;m.x+=_kWind*dt;
      if(m.y+m.h>=_kTop().y) _kLand();
    }else if(_kPh==='wait'){
      _kWait-=dt;if(_kWait<=0) _kSpawn();
    }
    if(_kState==='playing'){
      // Anti-cheat: the game's numbers can't change, a frame can't be longer than 50 ms, and the run can never be ahead
      // of the real clock or score more than its time allows. Past that the game was changed from outside: the run ends.
      if(!_soloSim&&(_kG!==2400||_kSHR!==.985||_kWMIN!==22||_kGROW!==1.1||_kFULL!==40||_kCAPSHR!==.986||_kAIMSHR!==.08||_kDROP!==150||dt>.0501||_kGameTime>(_kNow()-_kRealT0)/1000+1||_soloAhead(_kGameTime,_kW0)||_kImpossible()))_kCheat=true;
    }
  }
  if(_soloSim) return;
  // looks only from here on
  for(var i=0;i<_kBox.length;i++){var b=_kBox[i];if(b.sq>0){b.sq-=dt;if(b.sq<0)b.sq=0;}}
  if(_kM&&_kM.gr>0) _kM.gr-=dt;
  if(_kCatJ){_kCatJ.t+=dt*3.2;if(_kCatJ.t>=1)_kCatJ=null;}
  for(var i=_kPopups.length-1;i>=0;i--){var q=_kPopups[i];q.y-=36*dt;q.life-=dt;if(q.life<=0)_kPopups.splice(i,1);}
  for(var i=_kParts.length-1;i>=0;i--){var q=_kParts[i];q.x+=q.vx*dt;q.y+=q.vy*dt;q.vy+=420*dt;q.life-=dt;if(q.life<=0)_kParts.splice(i,1);}
  for(var i=0;i<_kFallG.length;i++){var g=_kFallG[i];g.t+=dt;g.va+=g.dir*(2.2+g.t*3)*dt;g.a+=g.va*dt;if(g.t>.35){g.vy+=_kG*.7*dt;g.dy+=g.vy*dt;g.dx+=g.dir*40*dt;}}
  var top=_kTop(),want=Math.min(top.y-_kVH*.58,-_kVH*.86);
  if(_kM&&_kPh==='aim') want=Math.min(want,_kM.y-_kVH*.16);
  _kCam+=(want-_kCam)*Math.min(1,dt*3.2);
}
// Anti-cheat: the most a run can score in its time (a box every half second, every one perfect in a full streak)
function _kImpossible(){var t=_kGameTime||0;return _kCheat||_kScore>(t/.5+2)*6+6;}

function _kDie(why,arg){
  if(_kState!=='playing') return;
  _kState='dead';_kWhy=why;_kSfx('fall');_kShake(why==='topple'?9:5);
  var cat=_kTop();
  if(why==='topple'){   // everything above the level that gave way tips over that box's edge
    var lv=arg,sup=_kBox[lv],sw=0,sx=0;for(var i=lv+1;i<_kBox.length;i++){var b=_kBox[i];sw+=b.w*b.h;sx+=b.x*b.w*b.h;}
    var dir=sx/sw>sup.x?1:-1,grp=_kBox.splice(lv+1);
    _kFallG.push({boxes:grp,px:sup.x+dir*sup.w/2,py:sup.y,dir:dir,a:0,va:0,t:0,vy:0,dx:0,dy:0,cat:true});
  }else if(_kM){
    var m=_kM,dir2=why==='tip'?(arg>0?1:-1):(m.x>_kTop().x?1:-1),top=_kTop();
    _kFallG.push({boxes:[{x:m.x,w:m.w,h:m.h,y:why==='tip'?top.y-m.h:m.y,col:m.col,j:m.j,st:m.st,tp:m.tp,fl:m.fl}],px:why==='tip'?top.x+dir2*top.w/2:m.x,py:why==='tip'?top.y:m.y+m.h,dir:dir2,a:0,va:why==='tip'?0:1.5,t:why==='tip'?0:.4,vy:why==='tip'?0:m.vy,dx:0,dy:0});
    _kM=null;
  }
  var isNew=_kScore>_kBest&&!_kCheat&&!_kImpossible();
  if(isNew){_kBest=_kScore;soloBestSet('stack',_kBest);}
  if(!_kCheat) _soloFinish(_kRec,_kTick+1,_kScore);   // death comes inside a step, before it is counted: the replay must play that step too
  if(_soloSim) return;
  setTimeout(function(){
    if(_kState!=='dead') return;
    var pool=isNew?['stackDeathBest1','stackDeathBest2']:why==='topple'?['stackDeathTop1','stackDeathTop2','stackDeathTop3']:why==='tip'?['stackDeathTip1','stackDeathTip2']:['stackDeathMiss1','stackDeathMiss2'];
    document.getElementById('stack-death-msg').textContent=_t(_kPick(pool));
    document.getElementById('stack-death-lbl').textContent=isNew?_t('stackNewBest'):_t('stackScore');
    var bestEl=document.getElementById('stack-best');
    bestEl.textContent=isNew?'':_t('stackBest').replace('{n}',_kBest);bestEl.style.display=isNew?'none':'';
    document.getElementById('stack-boxes').textContent=_t('stackBoxesN').replace('{n}',_kN).replace('{p}',_kPerfN);
    var dd=document.getElementById('stack-death');dd.style.display='flex';dd.offsetHeight;dd.classList.add('visible');
    var fc=document.getElementById('stack-final'),fs=_kScore,fi=0;fc.textContent='0';
    var fiv=setInterval(function(){fi+=Math.max(1,Math.ceil(fs/20));if(fi>=fs){fi=fs;clearInterval(fiv);}fc.textContent=fi;},30);
  },900);
}

// ── drawing ──
// ── artist art (v277): Kenney "Platformer Pack Remastered" crates + "Background Elements Remastered" (CC0) in
// /art/stack.png (see CREDITS.md). Looks only. Until the picture loads, the older hand-coded drawing is used.
var _kAF={"treeLong":[0,0,90,275],"treePine":[92,0,90,216],"hillsFar":[184,0,512,200],"hillsNear":[0,277,512,200],"tree":[514,277,90,195],"treeSmall_green1":[606,277,90,194],"box_fish":[698,277,248,178],"box_up":[0,479,248,178],"box_cup":[250,479,248,178],"box_paw":[500,479,248,178],"box_none":[750,479,248,178],"house1":[0,659,140,151],"houseAlt2":[142,659,140,126],"cloud2":[284,659,150,119],"ground":[436,659,512,100],"cloud3":[0,812,150,97],"houseSmall1":[152,812,140,93],"moon":[294,812,90,92],"cloud1":[386,812,150,89],"cloud5":[538,812,150,89],"bush2":[690,812,90,75],"fence":[782,812,90,67],"bush1":[874,812,90,45]};
var _kImg=null;
function _kArtLoad(){
  if(_kImg||typeof Image==='undefined'||typeof __SOLO_SIM__!=='undefined') return;
  try{_kImg=new Image();_kImg.src='/art/stack.png?v=279';}catch(e){_kImg=null;}
}
function _kArt(){return !!(_kImg&&_kImg.complete&&_kImg.naturalWidth>0);}
function _kSpr(n,x,y,w,h){var f=_kAF[n];if(f)_kctx.drawImage(_kImg,f[0],f[1],f[2],f[3],x,y,w,h);}
function _kSprW(n,x,y,w){var f=_kAF[n];if(f)_kctx.drawImage(_kImg,f[0],f[1],f[2],f[3],x,y,w,w*f[3]/f[2]);}
var _kCRATE={fish:'box_fish',up:'box_up',cup:'box_cup',paw:'box_paw',none:'box_none'};   // our own cardboard boxes (tools/art/draw_boxes.py)
function _kSkyArt(){
  var c=_kctx,alt=Math.max(0,-_kCam-_kVH*.86)/2600;if(alt>1)alt=1;
  var day=['#9FD3EA','#F2E6C8'],dusk=['#5B4A8C','#F0A27E'],night=['#1E1C45','#4E4288'];
  function mix(a,b,t){var x=parseInt(a.slice(1),16),y=parseInt(b.slice(1),16),r=Math.round((x>>16)+((y>>16)-(x>>16))*t),g=Math.round((x>>8&255)+((y>>8&255)-(x>>8&255))*t),bl=Math.round((x&255)+((y&255)-(x&255))*t);return 'rgb('+r+','+g+','+bl+')';}
  var g=c.createLinearGradient(0,0,0,_kVH);
  for(var i=0;i<2;i++) g.addColorStop(i,alt<.5?mix(day[i],dusk[i],alt*2):mix(dusk[i],night[i],alt*2-1));
  c.fillStyle=g;c.fillRect(-_kOX-20,-20,_kVW+40,_kVH+40);
  if(alt>.45){c.fillStyle='#FFF1C9';c.globalAlpha=Math.min(1,(alt-.45)*3);
    for(var i=0;i<_kStars.length;i++){var st=_kStars[i],sx=st.x*_kVW-_kOX,sy=st.y*_kVH,z=st.s*.6*(.6+.4*Math.sin(_kT*2+st.t));c.fillRect(sx-z/2,sy-z/2,z,z);}
    _kSpr('moon',_kVW-_kOX-110,40,60,61);c.globalAlpha=1;}
}
var _kDECO=[['treeLong',-190,.9],['house1',-120,1],['tree',-30,.8],['houseSmall1',60,.9],['treePine',150,.75],['houseAlt2',250,1],['treeSmall_green1',340,.7],['tree',420,.85],['house1',500,.95],['treePine',590,.8],['houseSmall1',-280,.9],['treeLong',-360,.8]];
// how high the hills and trees reach above the ground: the yard is drawn until all of it has slid off the screen
var _kBACKH=Math.max.apply(null,[30+_kAF.hillsFar[3]*.9].concat(_kDECO.map(function(d){return _kAF[d[0]][3]*d[2]*.55;})))+10;
function _kGroundArt(){
  var c=_kctx,gy=0,x0=-_kOX-20,x1=_kVW-_kOX+20;
  function row(n,y,s){var f=_kAF[n],w=f[2]*s,h=f[3]*s;for(var x=Math.floor(x0/w)*w;x<x1;x+=w-1)_kSpr(n,x,y-h,w,h);}
  row('hillsFar',gy-30,.9);row('hillsNear',gy-12,.8);
  for(var i=0;i<_kDECO.length;i++){var d=_kDECO[i],f=_kAF[d[0]],s=d[2]*.55,w=f[2]*s,h=f[3]*s;if(d[1]+w<x0||d[1]>x1)continue;_kSpr(d[0],d[1],gy-h+4,w,h);}
  var f=_kAF.fence,fw=f[2]*.55,fh=f[3]*.55;for(var x=Math.floor(x0/fw)*fw;x<x1;x+=fw-2)_kSpr('fence',x,gy-fh+3,fw,fh);
  c.fillStyle='#689F54';c.fillRect(x0,gy+6,x1-x0,400);
  row('ground',gy+20,.6);
}
function _kDrawCrate(c,b,x,y){
  var w=b.w,h=b.h,sq=b.sq>0?b.sq*.6:0;
  if(sq){y+=h*sq*.25;h*=1-sq*.25;x-=w*sq*.06;w*=1+sq*.12;}
  c.save();if(b.fl){c.translate(x+w,y);c.scale(-1,1);x=0;y=0;}
  _kSpr(_kCRATE[b.st]||'box_none',x-1,y-1,w+2,h+2);c.restore();
}

function _kSky(){
  // painted sky: wavy flat bands whose colours slide from day to dusk to night as the tower climbs
  var c=_kctx,alt=Math.max(0,-_kCam-_kVH*.86)/2600;if(alt>1)alt=1;
  var day=['#BFE3EE','#CDE7E6','#DCEBDD','#EEEBCF','#F7E2BE'],dusk=['#5B4A8C','#7D5A98','#A8679A','#D47F8C','#F0A27E'],night=['#1E1C45','#272459','#33306C','#40397A','#4E4288'];
  function mix(a,b,t){var x=parseInt(a.slice(1),16),y=parseInt(b.slice(1),16),r=Math.round((x>>16)+((y>>16)-(x>>16))*t),g=Math.round((x>>8&255)+((y>>8&255)-(x>>8&255))*t),bl=Math.round((x&255)+((y&255)-(x&255))*t);return 'rgb('+r+','+g+','+bl+')';}
  var cols=[];for(var i=0;i<5;i++)cols.push(alt<.5?mix(day[i],dusk[i],alt*2):mix(dusk[i],night[i],alt*2-1));
  var bh=_kVH/5;c.fillStyle=cols[0];c.fillRect(-_kOX-20,-20,_kVW+40,_kVH+40);
  for(var i=1;i<5;i++){var by=i*bh+((_kCam*.05)%40);c.fillStyle=cols[i];c.beginPath();c.moveTo(-_kOX-20,_kVH+20);c.lineTo(-_kOX-20,by);
    for(var xx=-_kOX-20;xx<=_kVW-_kOX+20;xx+=26)c.lineTo(xx,by+Math.sin(xx/64+i*1.9)*5+Math.sin(xx/21+i)*1.5);
    c.lineTo(_kVW-_kOX+20,_kVH+20);c.closePath();c.fill();}
  if(alt>.45){c.fillStyle='#FFF1C9';c.globalAlpha=Math.min(1,(alt-.45)*3);
    for(var i=0;i<_kStars.length;i++){var st=_kStars[i],sx=st.x*_kVW-_kOX,sy=st.y*_kVH,z=st.s*(.6+.4*Math.sin(_kT*2+st.t));
      c.beginPath();c.moveTo(sx,sy-z);c.lineTo(sx+z*.3,sy-z*.3);c.lineTo(sx+z,sy);c.lineTo(sx+z*.3,sy+z*.3);c.lineTo(sx,sy+z);c.lineTo(sx-z*.3,sy+z*.3);c.lineTo(sx-z,sy);c.lineTo(sx-z*.3,sy-z*.3);c.closePath();c.fill();}
    c.globalAlpha=1;}
}
function _kWob(c,pts){c.beginPath();c.moveTo(pts[0],pts[1]);for(var i=2;i<pts.length;i+=2)c.lineTo(pts[i],pts[i+1]);c.closePath();}
function _kDrawBox(c,b,x,y){   // x,y: top-left
  if(!b.base&&_kArt()){_kDrawCrate(c,b,x,y);return;}
  var L=_FL,w=b.w,h=b.h,j=b.j,a=Math.min(1.8,w*.025),sq=b.sq>0?b.sq*.6:0;
  if(sq){y+=h*sq*.25;h*=1-sq*.25;x-=w*sq*.06;w*=1+sq*.12;}
  c.lineJoin='round';c.lineCap='round';c.strokeStyle=L;c.lineWidth=Math.max(1.6,Math.min(2.6,w*.03));
  if(b.base){   // the wooden pallet the tower stands on
    c.fillStyle='#A9784A';_kWob(c,[x+j[0],y,x+w+j[1],y+j[2]*.5,x+w,y+8,x,y+8]);c.fill();c.stroke();
    for(var k=0;k<3;k++){var bx=x+8+k*(w-30)/2;c.fillRect(bx,y+8,14,h-8);c.strokeRect(bx,y+8,14,h-8);}
    c.fillStyle='#8E6038';_kWob(c,[x,y+h-6,x+w,y+h-6+j[3]*.4,x+w,y+h,x,y+h]);c.fill();c.stroke();
    return;
  }
  c.fillStyle=b.col;
  _kWob(c,[x+j[0]*a,y+j[1]*a,x+w*.5,y+j[2]*a*.5,x+w+j[3]*a,y+j[4]*a,x+w+j[5]*a*.6,y+h*.5,x+w+j[6]*a,y+h,x+j[7]*a,y+h+j[8]*a*.4,x+j[9]*a*.6,y+h*.5]);c.fill();
  c.save();c.clip();
  c.fillStyle='rgba(70,35,10,.13)';c.fillRect(x+w*.78,y-2,w*.25,h+4);   // shade on one side
  c.fillStyle='rgba(255,240,210,.55)';c.fillRect(x+w*.43,y-2,w*.14,h*.42);   // tape over the flaps
  c.strokeStyle='rgba(60,30,10,.5)';c.lineWidth=Math.max(1,w*.012);c.beginPath();c.moveTo(x+2,y+h*.18+b.tp*4);c.lineTo(x+w-2,y+h*.18-b.tp*4);c.stroke();
  if(w>34) _kStamp(c,b.st,x+w*(b.fl?.27:.72),y+h*.6,Math.min(w,h)*.22);
  c.restore();
  c.strokeStyle=L;c.lineWidth=Math.max(1.6,Math.min(2.6,w*.03));
  _kWob(c,[x+j[0]*a,y+j[1]*a,x+w*.5,y+j[2]*a*.5,x+w+j[3]*a,y+j[4]*a,x+w+j[5]*a*.6,y+h*.5,x+w+j[6]*a,y+h,x+j[7]*a,y+h+j[8]*a*.4,x+j[9]*a*.6,y+h*.5]);c.stroke();
}
function _kStamp(c,k,x,y,s){   // a printed mark on the box, drawn in a faded ink
  c.save();c.translate(x,y);c.strokeStyle='rgba(90,40,20,.6)';c.fillStyle='rgba(90,40,20,.55)';c.lineWidth=Math.max(1,s*.16);
  if(k==='fish'){c.beginPath();c.moveTo(-s,0);c.quadraticCurveTo(-s*.2,-s*.7,s*.7,-s*.1);c.lineTo(s*.9,0);c.lineTo(s*.7,s*.15);c.quadraticCurveTo(-s*.2,s*.7,-s,0);c.moveTo(-s*.9,0);c.lineTo(-s*1.5,-s*.5);c.lineTo(-s*1.4,s*.45);c.closePath();c.stroke();}
  else if(k==='up'){for(var i=-1;i<=1;i+=2){var ox=i*s*.45;c.beginPath();c.moveTo(ox,s*.8);c.lineTo(ox,-s*.6);c.moveTo(ox-s*.35,-s*.25);c.lineTo(ox,-s*.75);c.lineTo(ox+s*.35,-s*.25);c.stroke();}}
  else if(k==='cup'){c.beginPath();c.moveTo(-s*.55,-s*.8);c.lineTo(s*.55,-s*.8);c.quadraticCurveTo(s*.5,s*.1,0,s*.15);c.quadraticCurveTo(-s*.5,s*.1,-s*.55,-s*.8);c.moveTo(0,s*.15);c.lineTo(0,s*.75);c.moveTo(-s*.4,s*.8);c.lineTo(s*.4,s*.78);c.stroke();}
  else if(k==='paw'){c.beginPath();c.moveTo(-s*.45,s*.5);c.quadraticCurveTo(0,-s*.05,s*.45,s*.5);c.quadraticCurveTo(0,s*.75,-s*.45,s*.5);c.fill();
    var t=[[-s*.62,-s*.05],[-s*.22,-s*.45],[s*.22,-s*.45],[s*.62,-s*.05]];for(var i=0;i<4;i++){c.beginPath();c.moveTo(t[i][0]-s*.13,t[i][1]);c.lineTo(t[i][0],t[i][1]-s*.17);c.lineTo(t[i][0]+s*.14,t[i][1]+s*.01);c.lineTo(t[i][0],t[i][1]+s*.16);c.closePath();c.fill();}}
  c.restore();
}
function _kDrawGround(){
  var c=_kctx,L=_FL,gy=0,x0=-_kOX-20,x1=_kVW-_kOX+20;
  // far hills, then a fence and the yard
  c.fillStyle='#9CC77E';c.beginPath();c.moveTo(x0,gy);for(var xx=x0;xx<=x1;xx+=20)c.lineTo(xx,gy-46-Math.sin(xx/95)*18-Math.sin(xx/31)*4);c.lineTo(x1,gy);c.closePath();c.fill();
  c.fillStyle='#7FB26A';c.beginPath();c.moveTo(x0,gy);for(var xx=x0;xx<=x1;xx+=20)c.lineTo(xx,gy-22-Math.sin(xx/60+2)*10);c.lineTo(x1,gy);c.closePath();c.fill();
  c.strokeStyle=L;c.lineWidth=2.2;c.fillStyle='#F4EEE0';
  for(var fx=Math.floor(x0/26)*26;fx<x1;fx+=26){var jj=Math.sin(fx*1.7)*1.5;c.beginPath();c.moveTo(fx+3,gy);c.lineTo(fx+3+jj*.3,gy-34);c.lineTo(fx+9,gy-41+jj);c.lineTo(fx+15,gy-34);c.lineTo(fx+15,gy);c.closePath();c.fill();c.stroke();}
  c.beginPath();c.moveTo(x0,gy-24);c.lineTo(x1,gy-23);c.moveTo(x0,gy-10);c.lineTo(x1,gy-11);c.stroke();
  c.fillStyle='#6FA05A';c.fillRect(x0,gy,x1-x0,400);c.beginPath();c.moveTo(x0,gy);c.lineTo(x1,gy);c.stroke();
  c.strokeStyle='#4E7D3E';c.lineWidth=1.6;c.beginPath();
  for(var gx=Math.floor(x0/17)*17;gx<x1;gx+=17){var s=Math.sin(gx*.37);c.moveTo(gx,gy+6+s*3);c.lineTo(gx-2,gy+s*3-1);c.moveTo(gx+3,gy+6+s*3);c.lineTo(gx+5,gy+s*3-2);}
  c.stroke();
}
function _kDrawCat(){
  if(_kState==='dead'&&_kWhy==='topple') return;
  var top=_kTop(),c=_kctx,x=top.x,y=top.y,mood=_kState==='dead'?'down':'idle',s=Math.max(.7,Math.min(1.05,top.w/90+.45));
  if(_kCatJ){var t=_kCatJ.t,e=t*t*(3-2*t);x=_kCatJ.fx+(top.x-_kCatJ.fx)*e;y=_kCatJ.fy+(top.y-_kCatJ.fy)*e-Math.sin(t*Math.PI)*34;mood='up';}
  else if(_kM&&_kPh==='fall') mood='up';
  var look=_kM?(_kM.x>x?1:-1):0;
  c.save();c.translate(x,y);
  var sw=Math.sin(_kT*2.2)*4;c.lineCap='round';c.strokeStyle=_FL;c.lineWidth=6*s;c.beginPath();c.moveTo(-10*s,-6*s);c.quadraticCurveTo(-24*s,-6*s+sw,-22*s,-22*s+sw);c.stroke();
  c.strokeStyle=_skinCur().cat;c.lineWidth=3.2*s;c.beginPath();c.moveTo(-10*s,-6*s);c.quadraticCurveTo(-24*s,-6*s+sw,-22*s,-22*s+sw);c.stroke();
  _flatCat(c,{x:0,y:-14*s,sx:s,sy:s,eye:look,mood:mood});
  c.restore();
}
function _kDraw(){
  var c=_kctx,art=_kArt();
  c.save();c.translate(_kOX+_kShakeX,_kShakeY);
  if(art)_kSkyArt();else _kSky();
  c.translate(0,-_kCam);
  // clouds hang at fixed heights, so climbing past them shows the height
  for(var i=0;i<_kClouds.length;i++){var cl=_kClouds[i],cx=((cl.x+_kT*cl.d)%(_kVW+cl.w*2))-cl.w-_kOX,cy=cl.y,w=cl.w,jj=cl.j;
    if(cy+w<_kCam||cy-w>_kCam+_kVH) continue;
    if(art){c.globalAlpha=.9;_kSprW('cloud'+[1,2,3,5][i%4],cx,cy-w*.4,w);c.globalAlpha=1;continue;}
    c.fillStyle='rgba(255,255,255,.75)';c.beginPath();c.moveTo(cx,cy);
    c.quadraticCurveTo(cx+w*.12,cy-10-jj[0]*3,cx+w*.27,cy-6);c.quadraticCurveTo(cx+w*.4,cy-20-jj[1]*4,cx+w*.57,cy-9);c.quadraticCurveTo(cx+w*.72,cy-15-jj[2]*3,cx+w*.84,cy-5);c.quadraticCurveTo(cx+w*.96,cy-6,cx+w,cy);
    c.lineTo(cx+w*.9,cy+5+jj[3]);c.lineTo(cx+w*.1,cy+5-jj[4]);c.closePath();c.fill();}
  if(_kCam+_kVH>-_kBACKH){if(art)_kGroundArt();else _kDrawGround();}
  for(var i=0;i<_kBox.length;i++){var b=_kBox[i];if(b.y>_kCam+_kVH+20||b.y+b.h<_kCam-20)continue;_kDrawBox(c,b,b.x-b.w/2,b.y);}
  _kDrawCat();
  for(var g=0;g<_kFallG.length;g++){var G=_kFallG[g];
    c.save();c.translate(G.px+G.dx,G.py+G.dy);c.rotate(G.a);c.translate(-G.px,-G.py);
    for(var i=0;i<G.boxes.length;i++){var b=G.boxes[i];_kDrawBox(c,b,b.x-b.w/2,b.y);}
    if(G.cat){var tb=G.boxes[G.boxes.length-1];_flatCat(c,{x:tb.x,y:tb.y-14,sx:.9,sy:.9,eye:0,mood:'down'});}
    c.restore();}
  var m=_kState==='menu'?null:_kM;   // the start screen shows just the cat on its pallet
  if(m){
    // the hook line the box hangs from while it slides, and a faint guide straight down
    if(_kPh==='aim'){c.strokeStyle=_FL;c.lineWidth=2;c.beginPath();c.moveTo(m.x,_kCam-10);c.lineTo(m.x+Math.sin(_kT*5)*1.5,m.y-6);c.stroke();
      c.fillStyle='#E9E1EF';c.beginPath();c.moveTo(m.x-6,m.y-8);c.lineTo(m.x+6,m.y-8);c.lineTo(m.x+4,m.y);c.lineTo(m.x-4,m.y);c.closePath();c.fill();c.stroke();
      c.strokeStyle='rgba(42,33,80,.16)';c.setLineDash([4,7]);c.beginPath();c.moveTo(m.x,m.y+m.h+4);c.lineTo(m.x,_kTop().y-2);c.stroke();c.setLineDash([]);}
    if(m.gr>0){
      var gt=1-m.gr/.8,gs=1+.22*Math.sin(Math.min(1,gt*2)*Math.PI);
      c.save();c.translate(m.x,m.y);c.scale(gs,gs);_kDrawBox(c,m,-m.w/2,0);c.restore();
      c.save();c.globalAlpha=Math.min(1,m.gr*3);c.font='800 34px '+_soloFont();c.textAlign='center';c.lineJoin='round';
      c.lineWidth=6;c.strokeStyle=_FL;c.strokeText('+',m.x,m.y+m.h*.5+12-gt*14);c.fillStyle='#5BE07A';c.fillText('+',m.x,m.y+m.h*.5+12-gt*14);c.restore();
    }else _kDrawBox(c,m,m.x-m.w/2,m.y);
  }
  for(var i=0;i<_kParts.length;i++){var p=_kParts[i];c.globalAlpha=Math.max(0,p.life/p.maxLife);c.fillStyle=p.color;c.fillRect(p.x-p.size/2,p.y-p.size/2,p.size,p.size);}
  c.globalAlpha=1;
  c.font='800 17px '+_soloFont();c.textAlign='center';c.lineJoin='round';
  for(var i=0;i<_kPopups.length;i++){var p=_kPopups[i];c.globalAlpha=p.life/p.maxLife;c.lineWidth=4;c.strokeStyle=_FL;c.strokeText(p.text,p.x,p.y);c.fillStyle=p.color;c.fillText(p.text,p.x,p.y);}
  c.globalAlpha=1;
  c.restore();
}

function _kLoop(now){
  _kFrameId=requestAnimationFrame(_kLoop);
  var dt=(now-_kLastT)/1000;if(_kState==='playing'&&_soloPace(dt,_kdpr)) _kSharp();
  if(dt>.05)dt=.05;if(!(dt>0))dt=0;_kLastT=now;
  if(_kState==='playing'&&((++_soloTick)%60===0)) _soloCheckPage();
  if(_kState==='playing'||_kState==='dead'){ _kAcc+=dt; while(_kAcc>=SOLO_STEP){ _kAcc-=SOLO_STEP; _kStep(); } }
  else if(_kState==='menu') _kUpdate(dt);
  _kDraw();
}
function _kStep(){ var pl=_kState==='playing'; _kUpdate(SOLO_STEP); if(pl) _kTick++; }
function _kPause(){
  if(_kState!=='playing') return;
  _kState='paused';
  document.getElementById('stack-pause').style.display='flex';
  document.getElementById('stack-hud').style.opacity='0';
}
function _kResume(){
  if(_kState!=='paused') return;
  _kState='playing';
  document.getElementById('stack-pause').style.display='none';
  document.getElementById('stack-hud').style.opacity='';
  _kLastT=performance.now();
}
window._kPause=_kPause;
document.addEventListener('visibilitychange',function(){ if(document.hidden) _kPause(); });

function _kStartGame(){
  _soloCheckPage();
  if(!_soloReady('stack',_kStartGame)) return;
  _kEnsureAudio();
  _kInit(_soloTake('stack'));_kState='playing';
  document.getElementById('stack-overlay').classList.add('in-run');
  document.getElementById('stack-start').style.display='none';
  var dd=document.getElementById('stack-death');dd.style.display='none';dd.classList.remove('visible');
  document.getElementById('stack-pause').style.display='none';
  document.getElementById('stack-settings').style.display='none';
  document.getElementById('stack-hud').style.opacity='';
  var hb=document.getElementById('stack-hud-best');if(hb) hb.textContent=_kBest>0?_t('stackBest').replace('{n}',_kBest):'';
  _kLastT=performance.now();
  if(!_kFrameId) _kLoop(_kLastT);
}

function _kDrawStartChar(){
  var bc=document.getElementById('stack-start-char');if(!bc) return;
  var b=bc.getContext('2d');bc.width=180;bc.height=180;b.clearRect(0,0,180,180);
  b.save();b.translate(90,172);
  var bx=[{w:120,h:52,x:-2},{w:92,h:40,x:6},{w:70,h:32,x:-3}],y=0;
  for(var i=0;i<bx.length;i++){var o=_kLook({w:bx[i].w,h:bx[i].h});o.st=['fish','paw','up'][i];o.fl=i%2===0;y-=o.h;_kDrawBox(b,o,bx[i].x-o.w/2,y);}
  b.save();b.translate(-3,y);_flatCat(b,{x:0,y:-17,sx:1.25,sy:1.25,eye:1});b.restore();
  b.restore();
}

var _kBound=false;
function _kBind(){
  if(_kBound) return;_kBound=true;
  _kc.addEventListener('pointerdown',function(e){e.preventDefault();_kPress();});
  _kc.addEventListener('touchstart',function(e){e.preventDefault();},{passive:false});
  _kc.addEventListener('touchmove',function(e){e.preventDefault();},{passive:false});
  _kc.addEventListener('contextmenu',function(e){e.preventDefault();});
  window.addEventListener('keydown',function(e){
    if(!_kg.active) return;
    var k=e.key;if(k===' '||k==='ArrowDown'||k==='s'||k==='S'||k==='Spacebar'||k==='Enter'){
      if(document.getElementById('stack-start').style.display==='flex'&&_kState==='menu'){e.preventDefault();_kStartGame();return;}
      if(_kState!=='playing') return;
      e.preventDefault();if(!e.repeat)_kPress();
    }
    else if((k==='p'||k==='P')&&_kState==='playing') _kPause();
  });
}

window.openStackGame=function(){
  try{gpvQueue();}catch(e){}
  var ov=document.getElementById('stack-overlay');
  ov.classList.add('open');
  _kArtLoad();
  _kc=document.getElementById('stack-canvas');_kctx=_kc.getContext('2d');
  _kResize();
  _kg._resizeHandler=function(){if(_kg.active) _kResize();};
  window.addEventListener('resize',_kg._resizeHandler);
  _kBind();
  _kBest=soloBestGet('stack');
  try{var ss=localStorage.getItem('stack_sfx');if(ss!==null) _kSfxOn=ss!=='0';}catch(e){}
  var tg=document.getElementById('stack-sfx-toggle');
  if(tg){tg.className='tower-toggle'+(_kSfxOn?' on':'');tg.onclick=function(){_kSfxOn=!_kSfxOn;this.className='tower-toggle'+(_kSfxOn?' on':'');try{localStorage.setItem('stack_sfx',_kSfxOn?'1':'0');}catch(e){}};}
  document.getElementById('stack-btn-start').onclick=function(){_kStartGame();};
  document.getElementById('stack-btn-retry').onclick=function(){_kStartGame();};
  document.getElementById('stack-btn-pause').onclick=function(e){e.stopPropagation();_kPause();};
  document.getElementById('stack-btn-resume').onclick=function(){_kResume();};
  document.getElementById('stack-btn-settings').onclick=function(){_kSettingsFrom='pause';document.getElementById('stack-pause').style.display='none';document.getElementById('stack-settings').style.display='flex';};
  document.getElementById('stack-btn-exit').onclick=function(){if(_kState==='paused'&&!_kCheat&&!_kImpossible())_soloFinish(_kRec,_kTick,_kScore);_kState='menu';closeStackGame();};
  document.getElementById('stack-btn-leave').onclick=function(){_kState='menu';closeStackGame();};
  document.getElementById('stack-start-gear').onclick=function(e){e.stopPropagation();_kSettingsFrom='start';document.getElementById('stack-start').style.display='none';document.getElementById('stack-settings').style.display='flex';};
  document.getElementById('stack-settings-back').onclick=function(){document.getElementById('stack-settings').style.display='none';if(_kSettingsFrom==='start') document.getElementById('stack-start').style.display='flex';else document.getElementById('stack-pause').style.display='flex';};
  var bestEl=document.getElementById('stack-start-best');
  if(bestEl) bestEl.textContent=_kBest>0?_t('stackBest').replace('{n}',_kBest):'';
  _kClouds=[];for(var i=0;i<14;i++)_kClouds.push({x:_kRnd(0,900),y:-200-i*_kRnd(170,260),w:_kRnd(90,200),j:_kJit(6),d:_kRnd(4,12)});
  _kStars=[];for(var i=0;i<34;i++)_kStars.push({x:Math.random(),y:Math.random()*.8,s:_kRnd(1.5,3.4),t:Math.random()*6});
  _kDrawStartChar();
  _soloBoardLoad('stack');_soloTickets('stack');_soloResend('stack');
  _kState='menu';_kg.active=true;
  _kInit();_kCam=-_kVH*.86;_kLastT=performance.now();
  document.getElementById('stack-hud').style.opacity='0';
  document.getElementById('stack-start').style.display='flex';
  document.getElementById('stack-death').style.display='none';
  document.getElementById('stack-death').classList.remove('visible');
  document.getElementById('stack-pause').style.display='none';
  document.getElementById('stack-settings').style.display='none';
  if(!_kFrameId) _kLoop(_kLastT);
  try{applyTranslations();}catch(e){}
};

_soloReplayers.stack=function(rec,end){
  return _soloReplayRun(rec,end,{
    init:function(seed,vw,vh){ _kDims(vw,vh);_kInit(seed);_kState='playing'; },
    alive:function(){ return _kState==='playing'; },
    step:function(){ _kUpdate(SOLO_STEP); },
    apply:function(c,v){ if(c===1) _kDrop(); else if(c===3) _kDims(Math.floor(v/65536),v%65536); },
    score:function(){ return _kScore; }
  });
};
window.closeStackGame=function(){
  if(_kState==='playing'){_kPause();return;}
  var ov=document.getElementById('stack-overlay');
  ov.classList.remove('in-run','open');
  setTimeout(function(){try{gpvQueue();}catch(e){}},50);
  try{soloBestRender();}catch(e){}
  _kg.active=false;
  if(_kFrameId){cancelAnimationFrame(_kFrameId);_kFrameId=null;}
  if(_kg._resizeHandler) window.removeEventListener('resize',_kg._resizeHandler);
};
})();

// Lock the entry points: the site's buttons call these by name, so a pasted copy of the games (the cheat that was used
// on 2026-12-13 redefined openRoofGame & co. to run its own patched copy) can no longer take their place. Assigning to a
// locked name is silently ignored; redeclaring it throws.
// An error while a game opens must not end in a press that does nothing: if its screen is not up, the site shows a message.
if(!_soloSim) ['Dodge','Tower','Roof','Stack'].forEach(function(G){
  var open=window['open'+G+'Game'];
  window['open'+G+'Game']=function(){
    try{ open(); }catch(e){
      console.error('[solo] open failed',e);
      var o=document.getElementById(G.toLowerCase()+'-overlay');
      if((!o||!o.classList.contains('open'))&&window.soloFailShow) window.soloFailShow(G,'L3');
    }
  };
});
if(!_soloSim) ['openDodgeGame','closeDodgeGame','openTowerGame','closeTowerGame','openRoofGame','closeRoofGame','openStackGame','closeStackGame','_dPause','_twPause','_rPause','_kPause','__soloBR'].forEach(function(k){
  try{ Object.defineProperty(window,k,{value:window[k],writable:false,configurable:false,enumerable:false}); }catch(e){}
});
})();
