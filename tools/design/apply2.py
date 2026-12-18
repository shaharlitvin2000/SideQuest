# v283 design system, part 2: JS for the new screens + strings (run once after apply.py)
import re,sys,json
P='index.html'
s=open(P,encoding='utf-8').read()
def rep(old,new,count=1):
    global s
    if s.count(old)<1: sys.exit('NOT FOUND: '+old[:100])
    s=s.replace(old,new,count)
# strings
S=json.load(open('tools/design/strings.json',encoding='utf-8'))
rep('\n// ══════════ CONTENT MODERATION CONSTANTS ══════════',
 '\n// v283 design system strings (Me lists, answered counts, solo legends, a game-over line for every way to lose)\n(function(){\n  var add='+json.dumps(S,ensure_ascii=False)+';\n  Object.keys(add).forEach(function(lang){ if(T[lang]) Object.assign(T[lang],add[lang]); });\n})();\n\n// ══════════ CONTENT MODERATION CONSTANTS ══════════')
# nickname: header + Me show the name or "Not set"
rep("""  if(nm) nm.textContent=n||_t('homeNickSet');
  if(av) av.textContent=n?Array.from(n)[0].toUpperCase():'?';
  if(mv) mv.textContent=n;""","""  if(nm) nm.textContent=n||_t('homeNickSet');
  if(av) av.textContent=n?Array.from(n)[0].toUpperCase():'?';
  if(mv) mv.textContent=n||_t('meNotSet');
  var ch=document.getElementById('home-nick-chip'), hn=document.getElementById('me-hero-name');
  if(ch) ch.classList.toggle('unset',!n); if(hn) hn.classList.toggle('unset',!n);""")
# nickname sheet: dim, Escape, focus trap + restore, above the keyboard, Save off while empty
rep("""  document.getElementById('nick-sheet').classList.add('show');
  setTimeout(function(){ try{inp.focus();}catch(e){} },60);
}""","""  _nickPrevFocus=document.activeElement;
  document.getElementById('nick-sheet').classList.add('show');
  var dm=document.getElementById('nick-dim'); if(dm) dm.classList.add('show');
  nickSheetSync(); _nickKb();
  setTimeout(function(){ try{inp.focus();}catch(e){} },60);
}
var _nickPrevFocus=null;
function nickSheetSync(){ var inp=document.getElementById('landing-nick'), b=document.getElementById('nick-save'); if(inp&&b) b.disabled=!inp.value.trim(); }
function _nickOpen(){ var sh=document.getElementById('nick-sheet'); return !!(sh&&sh.classList.contains('show')); }
function _nickHide(){
  var sh=document.getElementById('nick-sheet'); sh.classList.remove('show'); sh.style.bottom='';
  var dm=document.getElementById('nick-dim'); if(dm) dm.classList.remove('show');
  var f=_nickPrevFocus; _nickPrevFocus=null; if(f&&f.focus&&document.contains(f)) try{f.focus();}catch(e){}
}
// keep the sheet above the phone keyboard
function _nickKb(){
  var vv=window.visualViewport, sh=document.getElementById('nick-sheet'); if(!vv||!sh) return;
  sh.style.bottom=_nickOpen()?Math.max(0,Math.round(window.innerHeight-vv.height-vv.offsetTop))+'px':'';
}
if(window.visualViewport){ visualViewport.addEventListener('resize',_nickKb); visualViewport.addEventListener('scroll',_nickKb); }
document.addEventListener('keydown',function(e){
  if(!_nickOpen()) return;
  if(e.key==='Escape'){ e.preventDefault(); nickSheetClose(); return; }
  if(e.key!=='Tab') return;
  var f=[].filter.call(document.getElementById('nick-sheet').querySelectorAll('button,input,[href],[tabindex]:not([tabindex="-1"])'),function(el){ return !el.disabled&&el.offsetParent!==null; });
  if(!f.length) return;
  var first=f[0], last=f[f.length-1];
  if(e.shiftKey&&document.activeElement===first){ e.preventDefault(); last.focus(); }
  else if(!e.shiftKey&&document.activeElement===last){ e.preventDefault(); first.focus(); }
  else if(f.indexOf(document.activeElement)<0){ e.preventDefault(); first.focus(); }
});""")
rep("""  homeNickRender();
  document.getElementById('nick-sheet').classList.remove('show');
  var f=_nickThen; _nickThen=null;""","""  homeNickRender();
  _nickHide();
  var f=_nickThen; _nickThen=null;""")
rep("""function nickSheetClose(){
  document.getElementById('nick-sheet').classList.remove('show');""","""function nickSheetClose(){
  _nickHide();""")
# Me: large preview of the chosen skin
rep("""  skinHomeRender();
  [].forEach.call(el.children,""","""  skinHomeRender(); skinHeroRender();
  [].forEach.call(el.children,""")
rep("""function skinHomeRender(){""","""function skinHeroRender(){
  var cv=document.getElementById('me-hero-cat'); if(!cv) return;
  var c=cv.getContext('2d'), W=cv.width; c.clearRect(0,0,W,W);
  c.save(); c.translate(W/2,W*0.66); c.scale(W/56,W/56); _flatCat(c,{skin:_skinCur(),mood:'up'}); c.restore();
}
// small round picture of a skin, for player lists (cached)
var _skinThumbs={};
function _skinThumb(id){
  if(_skinThumbs[id]) return _skinThumbs[id];
  var K=SKINS[0]; for(var i=0;i<SKINS.length;i++) if(SKINS[i].id===id) K=SKINS[i];
  var cv=document.createElement('canvas'); cv.width=cv.height=96; var c=cv.getContext('2d');
  c.fillStyle=K.bg||'#FFF1C9'; c.fillRect(0,0,96,96);
  c.save(); c.translate(48,66); c.scale(96/50,96/50); _flatCat(c,{skin:K}); c.restore();
  try{ _skinThumbs[id]=cv.toDataURL('image/png'); }catch(e){ _skinThumbs[id]=''; }
  return _skinThumbs[id];
}
// who is playing, with their cat, and who has answered. reveal: show A/B picks (Would You Rather only)
// Other players' skins are not stored in the room, so they show the classic cat; you see your own skin.
var _dsCheck='<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function dsPlayersHtml(joined,votes,reveal){
  var ids=Object.keys(joined||{}); if(ids.length<2) return '';
  votes=votes||{};
  return '<ul class="ds-players">'+ids.slice(0,16).map(function(u){
    var j=joined[u]||{}, v=votes[u], done=v!=null;
    var mark=!done?'':reveal&&(v==='a'||v==='b')?'<b class="'+v+'">'+(v==='a'?'A':'B')+'</b>':_dsCheck;
    return '<li class="ds-player'+(done?' done':'')+(u===userUID?' me':'')+'"><img src="'+_skinThumb(u===userUID?_skinId:'classic')+'" alt=""><span class="ds-pn" dir="auto">'+escHtml(j.name||_t('playerFallback'))+'</span><span class="ds-pm">'+mark+'</span></li>';
  }).join('')+'</ul>';
}
function skinHomeRender(){""")
# Would You Rather
a=s.index("  html+='<div class=\"wyr-title\">'+_t('roomWyrTitle')+'</div>';")
b=s.index("// ═══════════════════════════ END WOULD YOU RATHER")
s=s[:a]+"""  var votedA=myPick==='a', votedB=myPick==='b', hasVoted=myPick!=null||!joined[userUID];   // watching = can't pick
  // results stay hidden until you have voted; then each choice fills to its share and your own is marked
  function opt(k,txt,pct,mine){
    var h='<button class="wyr-opt wyr-opt-'+k+(mine?' picked':'')+(hasVoted?' has-result':'')+'" '+(hasVoted?'disabled':'onclick="wyrVote(\\''+k+'\\')"')+'>';
    if(hasVoted) h+='<span class="wyr-fill" style="--p:'+pct+'%"></span>';
    h+='<div class="wyr-opt-label">'+k.toUpperCase()+'</div><div class="wyr-opt-text" dir="auto">'+escHtml(txt)+'</div>';
    if(hasVoted) h+='<div class="wyr-pct">'+pct+'%</div>';
    if(mine) h+='<span class="wyr-mine">'+_t('wyrYours')+'</span>';
    return h+'</button>';
  }
  html+='<div class="wyr-options">'+opt('a',qData.a,pctA,votedA)+'<div class="wyr-vs">'+_t('roomWyrVs')+'</div>'+opt('b',qData.b,pctB,votedB)+'</div>';
  html+='<div class="wyr-stats">'+_t('answeredOf').replace('{n}',totalVotes).replace('{m}',totalJoined)+'</div>';
  if(_roomIsHost){
    var allIn=totalVotes>=totalJoined;
    html+='<button class="ds-next '+(allIn?'btn-primary':'btn-secondary')+'" onclick="wyrHostNextQ()">'+(curQ<totalQs-1?_t('roomWyrNextQ'):_t('roomWyrFinish'))+'</button>';
  }
  html+='</div>'+dsPlayersHtml(joined,votes,hasVoted);
  return html;
}
"""+s[b:]
# Never Have I Ever
a=s.index("  html+='<div class=\"nhie-title\">'+_t('roomNhieTitle')+'</div>';")
b=s.index("// ═══════════════════════════ END NEVER HAVE I EVER")
s=s[:a]+"""  html+='<div class="nhie-statement" dir="auto">'+escHtml(qText)+'</div>';
  html+='<div class="nhie-buttons">';
  html+='<button class="nhie-btn nhie-btn-did'+(myPick==='did'?' picked':'')+'" '+(hasVoted?'disabled':'onclick="nhieVote(\\'did\\')"')+'>'+_t('roomNhieDid')+'</button>';
  html+='<button class="nhie-btn nhie-btn-not'+(myPick==='not'?' picked':'')+'" '+(hasVoted?'disabled':'onclick="nhieVote(\\'not\\')"')+'>'+_t('roomNhieNot')+'</button>';
  html+='</div>';
  // the share only appears once you have answered and someone has
  if(hasVoted&&totalVotes>0){
    html+='<div class="nhie-result"><div class="nhie-result-bar"><div class="nhie-result-fill" style="width:'+pctDid+'%"></div></div>';
    html+='<div class="nhie-result-text">'+_t('nhieHave').replace('{n}',countDid).replace('{m}',totalVotes)+'</div></div>';
  }
  html+='<div class="nhie-stats">'+_t('answeredOf').replace('{n}',totalVotes).replace('{m}',totalJoined)+'</div>';
  if(_roomIsHost){
    var allIn=totalVotes>=totalJoined;
    html+='<button class="ds-next '+(allIn?'btn-primary':'btn-secondary')+'" onclick="nhieHostNextQ()">'+(curQ<totalQs-1?_t('roomNhieNextQ'):_t('roomNhieFinish'))+'</button>';
  }
  html+='</div>'+dsPlayersHtml(joined,votes,false);
  return html;
}
"""+s[b:]
# Two truths: no hourglass emoji
rep("""      html+='<div class="ttal-waiting">⏳</div>';\n""","")
rep("""    var _ttMissing=totalVoters-totalVotes;
    html+='<div class="nhie-stats">'+totalVotes+'/'+totalVoters+' '+_t('roomTtalVoted')+(_ttMissing>0?' <span style="color:#e74c3c;font-weight:700">('+_ttMissing+' ⏳)</span>':'')+'</div>';""",
"""    html+='<div class="nhie-stats">'+_t('answeredOf').replace('{n}',totalVotes).replace('{m}',totalVoters)+'</div>';""")
# Next button shape (same family as the other buttons)
rep('/* ===== END SIDE MISSION DESIGN SYSTEM ===== */','.ds-next{display:block;width:100%;max-width:520px;margin:16px auto 0;padding:12px 16px;font-size:17px}\n/* ===== END SIDE MISSION DESIGN SYSTEM ===== */')
open(P,'w',encoding='utf-8').write(s)
print('ok')
