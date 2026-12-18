# v283 second pass: one room bar, result bars, players strip, Play cards, Me fixes, thick icons (run once after apply2.py)
import re,sys,json
P='index.html'
s=open(P,encoding='utf-8').read()
def rep(old,new,count=1):
    global s
    if s.count(old)<1: sys.exit('NOT FOUND: '+old[:110])
    s=s.replace(old,new,count)
# strings
S=json.load(open('tools/design/strings.json',encoding='utf-8'))
s=re.sub(r"(// v283 design system strings[^\n]*\n\(function\(\)\{\n  var add=)(.*?)(;\n)",lambda m:m.group(1)+json.dumps(S,ensure_ascii=False)+m.group(3),s,count=1,flags=re.S)
def icon(body,sw='3'): return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+sw+'" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+body+'</svg>'
INVITE=icon('<circle cx="9" cy="8" r="3.6"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M19 8v6M16 11h6"/>')
COPY=icon('<rect x="9" y="9" width="12" height="12" rx="3"/><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5"/>')
CLOSE=icon('<path d="M6 6l12 12M18 6 6 18"/>','3.2')
# ---- one room bar ----
m=re.search(r'<button class="room-topbar-invite" onclick="roomShareCode\(\)" aria-label="Invite">.*?</button>\n?',s,re.S)
if not m: sys.exit('invite btn')
s=s[:m.start()]+s[m.end():]
a=s.index('<div class="room-head">'); b=s.index('<div class="room-topbar">')
head=('<div class="room-head">\n'
 '        <button class="room-close" onclick="roomCloseClick()" aria-label="Close" data-i-aria="close">'+CLOSE+'</button>\n'
 '        <div class="rh-game" id="rh-game" hidden><span class="ghb-cv" aria-hidden="true"></span><span class="ghb-name" id="rh-game-name"></span></div>\n'
 '        <div class="room-head-center">\n'
 '          <div class="room-name" id="room-name-val" style="display:none"></div>\n'
 '          <div class="room-code-wrap" id="room-code-wrap" role="button" tabindex="0" onclick="roomCopyCode()" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();roomCopyCode()}" data-copied="Copied">\n'
 '            <span class="room-code-lbl" data-i="roomCode">Room</span>\n'
 '            <span class="room-code" id="room-code-val">—</span>\n'
 '            <button type="button" class="room-code-eye" id="room-code-eye" onclick="event.stopPropagation();roomCodeToggleHide()" aria-pressed="false" data-i-aria="roomCodeHide"></button>\n'
 '            <span class="rc-copy" aria-hidden="true">'+COPY+'</span>\n'
 '          </div>\n'
 '        </div>\n'
 '        <button class="room-topbar-invite" onclick="roomShareCode()" aria-label="Invite" data-i-aria="roomInviteBtn">'+INVITE+'<span data-i="roomInviteBtn">Invite</span></button>\n'
 '        <button type="button" class="ghb-end" id="rh-end" hidden onclick="roomHeadEnd(this)" data-i="roomGameEndGame">End game</button>\n'
 '      </div>\n      ')
s=s[:a]+head+s[b:]
# code pill: real code, hidden when there is none, "Copied" feedback
rep("""  var cv=document.getElementById('room-code-val'); if(cv) cv.textContent=h?'\\u2022\\u2022\\u2022\\u2022\\u2022':(_roomCode||'\\u2014');""",
"""  var cv=document.getElementById('room-code-val'); if(cv) cv.textContent=h?'\\u2022\\u2022\\u2022\\u2022\\u2022':(_roomCode||'\\u2014');
  var cw=document.getElementById('room-code-wrap'); if(cw) cw.style.display=_roomCode?'':'none';""")
rep("""  _copyText(_roomCode); toast(_t('codeCopied'));
}""","""  _copyText(_roomCode); toast(_t('codeCopied'));
  var cw=document.getElementById('room-code-wrap');
  if(cw){ cw.setAttribute('data-copied',_t('copiedShort')); cw.classList.add('copied'); clearTimeout(cw._cp); cw._cp=setTimeout(function(){ cw.classList.remove('copied'); },1600); }
}
// the one room bar: when a party game runs it also shows that game's picture and name, and End game for the host
function roomHeadSetGame(g){
  var h=document.getElementById('rh-game'), e=document.getElementById('rh-end'), p=document.querySelector('.room-panel');
  if(!h) return;
  if(!g){ h.hidden=true; if(e) e.hidden=true; if(p) p.classList.remove('in-game'); return; }
  h.className='rh-game gsq--'+g.type; h.hidden=false;
  var n=document.getElementById('rh-game-name'); if(n) n.textContent=_roomGameLabel(g.type);
  if(e) e.hidden=!(_roomIsHost&&g.status!=='finished');
  if(p) p.classList.add('in-game');
}
function roomHeadEnd(btn){ if(_roomGame&&_roomGame.type==='rps'){ try{rpsStopTimer();}catch(e){} } roomGameEndGame(btn); }""")
# game bar now lives in the room bar
a=s.index("function _roomGameHeaderBar(g){"); b=s.index("\n}\n",a)+3
s=s[:a]+"function _roomGameHeaderBar(g){\n  if(!g) return '';\n  roomHeadSetGame(g);   // v283: one bar for the room and the game (see roomHeadSetGame)\n  return '';\n}\n"+s[b:]
rep("  _roomGameLastRenderKey=key;\n  if(mode!=='result') _gameResultSounded=false;","  _roomGameLastRenderKey=key;\n  roomHeadSetGame(null);\n  if(mode!=='result') _gameResultSounded=false;")
# ---- players strip: bigger, with a clear state ----
a=s.index("function dsPlayersHtml(joined,votes,reveal){"); b=s.index("function skinHomeRender(){")
s=s[:a]+"""function dsPlayersHtml(joined,votes,reveal){
  var ids=Object.keys(joined||{}); if(ids.length<2) return '';
  votes=votes||{};
  return '<ul class="ds-players">'+ids.slice(0,16).map(function(u){
    var j=joined[u]||{}, v=votes[u], done=v!=null;
    var mark=reveal&&(v==='a'||v==='b')?'<b class="'+v+'">'+(v==='a'?'A':'B')+'</b>':done?_dsCheck+' '+_t('playerAnswered'):_t('playerWaiting');
    return '<li class="ds-player'+(done?' done':'')+(u===userUID?' me':'')+'"><img src="'+_skinThumb(u===userUID?_skinId:'classic')+'" alt=""><span class="ds-pn" dir="auto">'+escHtml(j.name||_t('playerFallback'))+'</span><span class="ds-pm">'+mark+'</span></li>';
  }).join('')+'</ul>';
}
"""+s[b:]
# ---- result bars animate once per question ----
rep("  var votedA=myPick==='a', votedB=myPick==='b', hasVoted=myPick!=null||!joined[userUID];   // watching = can't pick\n  // results stay hidden",
    "  var votedA=myPick==='a', votedB=myPick==='b', hasVoted=myPick!=null||!joined[userUID];   // watching = can't pick\n  var animKey='wyr:'+(_roomCode||'')+':'+curQ, anim=false; if(hasVoted&&_dsAnim!==animKey){ anim=true; _dsAnim=animKey; }\n  // results stay hidden")
rep("""if(hasVoted) h+='<span class="wyr-fill" style="--p:'+pct+'%"></span>';""","""if(hasVoted) h+='<span class="wyr-fill'+(anim?' anim':'')+'" style="--p:'+pct+'%"></span>';""")
rep("""    html+='<div class="nhie-result"><div class="nhie-result-bar"><div class="nhie-result-fill" style="width:'+pctDid+'%"></div></div>';""","""    var animKey='nhie:'+(_roomCode||'')+':'+curQ, anim=false; if(_dsAnim!==animKey){ anim=true; _dsAnim=animKey; }
    html+='<div class="nhie-result"><div class="nhie-result-bar"><div class="nhie-result-fill'+(anim?' anim':'')+'" style="--p:'+pctDid+'%;width:'+pctDid+'%"></div></div>';""")
rep("var _dsCheck=","var _dsAnim='';\nvar _dsCheck=")
# ---- Me: name pill with a thick pencil, one list treatment ----
PEN=icon('<path d="M4.5 19.5l1-4.2L15.6 5.2a2.1 2.1 0 0 1 3 0l.2.2a2.1 2.1 0 0 1 0 3L8.7 18.5z"/><path d="M13.4 7.4l3.2 3.2"/>','3')
a=s.index('<button type="button" class="me-hero-name"'); b=s.index('</button>',a)+9
s=s[:a]+'<button type="button" class="me-hero-name" id="me-hero-name" onclick="nickSheetOpen(null)" data-i-aria="meEditNick" aria-label="Edit nickname"><span id="me-nick-val" dir="auto"></span><i class="me-pen">'+PEN+'</i></button>'+s[b:]
rep('<div class="me-group me-group--quiet">','<div class="me-group">')
# ---- Play: compact action cards with a thick icon tile ----
rep("""<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span class="home-card-txt"><b data-i="roomCreate">""","""<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span class="home-card-txt"><b data-i="roomCreate">""")
rep("""<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/></svg><span class="home-card-txt"><b data-i="homeJoinTitle">""","""<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15.5" r="4"/><path d="M11 12.5 20 3.5M16.5 7l3 3M14 9.5l2 2"/></svg><span class="home-card-txt"><b data-i="homeJoinTitle">""")
# ---- featured card works for any game ----
rep("""function renderHomeFeatured(){
  var el=document.getElementById('home-featured'); if(!el) return;
  var id=homeFeaturedId(); if(!id){ el.innerHTML=''; return; }
  el.innerHTML='<button class="home-feat gsq--'+id+'" data-pv="'+id+'" onclick="homeGameOpen(\\''+id+'\\')">'
    +'<span class="home-feat-tag">'+escHtml(_t('homeFeatNew'))+'</span>'""","""function renderHomeFeatured(forceId){
  var el=document.getElementById('home-featured'); if(!el) return;
  var id=forceId||homeFeaturedId(); if(!id||!HOME_GAME_GLYPHS[id]){ el.innerHTML=''; return; }
  el.innerHTML='<button class="home-feat gsq--'+id+'" data-pv="'+id+'" onclick="homeGameOpen(\\''+id+'\\')">'
    +(id===homeFeaturedId()?'<span class="home-feat-tag">'+escHtml(_t('homeFeatNew'))+'</span>':'')""")
rep("""    +'<p>'+escHtml(_t('homeFeatSub_'+id))+'</p>'""","""    +'<p>'+escHtml(_t('homeFeatSub_'+id))+'</p>'""")
open(P,'w',encoding='utf-8').write(s)
print('ok')
