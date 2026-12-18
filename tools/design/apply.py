# v283 design system: applies the markup/JS edits to index.html (run once, from the repo root)
import re,math,sys
P='index.html'
s=open(P,encoding='utf-8').read()
def rep(old,new,count=1,must=True):
    global s
    n=s.count(old)
    if must and n<1: sys.exit('NOT FOUND: '+old[:90])
    s=s.replace(old,new,count if count else n)
# fonts
rep('family=Rubik:wght@400;500;700;800&family=Secular+One&family=Baloo+Bhaijaan+2:wght@400..800&display=swap','family=Rubik:wght@400;500;600;700;800&family=Secular+One&display=swap')
# design system block replaces the Shelf block
a=s.index('/* ===== SHELF THEME'); b=s.index('/* ===== END SHELF THEME ===== */')+len('/* ===== END SHELF THEME ===== */')
s=s[:a]+open('tools/design/design-system.css',encoding='utf-8').read().strip()+s[b:]
# ---- base stylesheet cleanup (main <style> only, before the design system block) ----
st=s.index('<style>',s.index('</style>')+1) if False else s.index('*{margin:0;padding:0;box-sizing:border-box')
en=s.index('/* ===== SIDE MISSION DESIGN SYSTEM')
css=s[st:en]
def fix_shadow(m):
    prop,val=m.group(1),m.group(2)
    parts=re.split(r',(?![^(]*\))',val)
    keep=[]
    for p in parts:
        q=p.strip(); imp=''
        if q.endswith('!important'): q=q[:-10].strip(); imp='!important'
        if q in('none','inherit','initial') or q.startswith('var('): keep.append(p.strip()); continue
        nums=re.findall(r'(-?[\d.]+)(px)?',re.sub(r'rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}|var\([^)]*\)','',q))
        L=[float(n[0]) for n in nums]
        blur=L[2] if len(L)>=3 else 0
        if blur==0: keep.append(p.strip())
    if not keep: return prop+':none'+('!important' if 'important' in val else '')
    return prop+':'+','.join(keep)
css=re.sub(r'(box-shadow):([^;}]+)',fix_shadow,css)
def fix_radius(m):
    prop,val=m.group(1),m.group(2)
    imp='!important' if '!important' in val else ''
    v=val.replace('!important','').strip()
    if '/' in v: return m.group(0)
    out=[]
    for t in v.split():
        mm=re.fullmatch(r'([\d.]+)px',t)
        if mm:
            x=float(mm.group(1))
            if x==0: out.append('0')
            elif x>=40: out.append(t)
            elif x<=10: out.append('var(--r-sm)')
            elif x<=17: out.append('var(--r)')
            else: out.append('var(--r-xl)')
        elif t in('var(--r-card)','var(--r-tile)','var(--r-lg)'): out.append({'var(--r-card)':'var(--r-xl)','var(--r-tile)':'var(--r)','var(--r-lg)':'var(--r)'}[t])
        else: out.append(t)
    return prop+':'+' '.join(out)+imp
css=re.sub(r'(border-radius):([^;}]+)',fix_radius,css)
css=re.sub(r'text-transform:uppercase;?','',css)
css=re.sub(r'letter-spacing:(\d*\.?\d+)(px|em);?',lambda m:'' if float(m.group(1))>0 else m.group(0),css)
s=s[:st]+css+s[en:]
# ---- icons ----
def gear():
    pts=[];N=8
    for i in range(N):
        a0=2*math.pi*i/N
        for da,r in((-0.30,7.2),(-0.17,9.6),(0.17,9.6),(0.30,7.2)):
            a=a0+da;pts.append('%.1f %.1f'%(12+r*math.cos(a),12+r*math.sin(a)))
    return 'M'+' L'.join(pts)+'Z'
GEAR='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+gear()+'"/><circle cx="12" cy="12" r="2.8"/></svg>'
s,n=re.subn(r'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"[^>]*><circle cx="12" cy="12" r="3"/><path d="M19\.4 15a1\.65[^"]*"/></svg>',GEAR,s)
print('gears',n)
CAT='<path d="M5 9.6 4.6 4l4.2 2.7a8.6 8.6 0 0 1 6.4 0L19.4 4 19 9.6a7.4 7.4 0 0 1 1 3.7C20 17.5 16.4 20 12 20s-8-2.5-8-6.7c0-1.3.4-2.6 1-3.7z"/><path d="M9.4 13h.01M14.6 13h.01"/>'
PENCIL='<path d="M4.5 19.5l1.1-4.4L15.4 5.3a2 2 0 0 1 2.8 0l.5.5a2 2 0 0 1 0 2.8L8.9 18.4z"/><path d="M13.6 7.1l3.3 3.3"/>'
def icon(body,cls=''): return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'+(' class="'+cls+'"' if cls else '')+'>'+body+'</svg>'
# nav
NAV={'play':'<path d="M4 11.4 12 5l8 6.4V20h-5v-5H9v5H4z"/>',
     'rooms':'<circle cx="9" cy="9" r="3.4"/><path d="M3 20c0-3.5 2.7-5.6 6-5.6s6 2.1 6 5.6"/><path d="M15.4 5.9a3.2 3.2 0 1 1 1.3 6M17.6 14.6c2.1.6 3.4 2.5 3.4 5.4"/>',
     'solo':'<path d="M7.2 8h9.6a4.4 4.4 0 0 1 4.2 5.7l-1 3.3a2.3 2.3 0 0 1-3.9.9L14.4 16H9.6l-1.7 1.9a2.3 2.3 0 0 1-3.9-.9l-1-3.3A4.4 4.4 0 0 1 7.2 8z"/><path d="M8.2 10.8v3M6.7 12.3h3M15.6 11.6h.01M17.6 13.3h.01"/>',
     'me':CAT}
for k,body in NAV.items():
    s,n=re.subn(r'(<button class="home-nav-btn[^"]*" id="home-tab-'+k+r'"[^>]*>)<svg.*?</svg>',lambda m:m.group(1)+icon(body),s,flags=re.S)
    if n!=1: sys.exit('nav '+k)
# nickname field icon
rep('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.2 3.6-7 8-7s8 2.8 8 7"/></svg>\n      <input type="text" class="landing-nick-input"',
    icon(CAT)+'\n      <input type="text" class="landing-nick-input"')
# ---- header: one-colour logo, one profile button ----
rep('<a class="landing-nav-logo" href="#" dir="ltr">Side <span>Mission</span></a>','<a class="landing-nav-logo" href="#" dir="ltr">Side Mission</a>')
a=s.index('    <button type="button" class="home-skin-btn" id="home-skin-btn"'); b=s.index('</button>',s.index('<button class="home-nick-chip"'))+9
s=s[:a]+'    <button type="button" class="home-profile" id="home-nick-chip" onclick="homeTab(\'me\')" data-i-aria="profileOpen" aria-label="Your profile"><span class="home-skin-btn" id="home-skin-btn"><canvas width="128" height="128"></canvas></span><span id="home-nick-name" dir="auto"></span><span class="home-nick-av" id="home-nick-av" hidden>?</span></button>'+s[b:]
# ---- Me panel ----
a=s.index('  <div class="home-panel" id="home-panel-me">'); b=s.index('  <nav class="home-nav"')
old=s[a:b]
def grab(pat):
    m=re.search(pat,old,re.S); 
    if not m: sys.exit('me: '+pat)
    return m.group(0)
fx=grab(r'<div class="setting-row me-row">\s*<span class="setting-lbl" data-i="fxLabel">.*?</div>')
pv=grab(r'<div class="setting-row me-row">\s*<span class="setting-lbl" data-i="pvLabel">.*?</div>')
ana=grab(r'<div class="setting-row me-row">\s*<span class="setting-lbl" data-i="anaLabel">.*?</div>')
links=re.findall(r'(<button class="me-row" onclick="openSafety\(\)".*?</button>|<a class="me-row".*?</a>)',old,re.S)
links=[l.replace('class="me-row"','class="me-row opens"',1) for l in links]
new=('  <div class="home-panel" id="home-panel-me">\n'
 '    <h2 class="sr-only" data-i="navMe">Me</h2>\n'
 '    <div class="me-hero">\n'
 '      <canvas id="me-hero-cat" width="300" height="300" aria-hidden="true"></canvas>\n'
 '      <button type="button" class="me-hero-name" id="me-hero-name" onclick="nickSheetOpen(null)" data-i-aria="meEditNick" aria-label="Edit nickname"><span id="me-nick-val" dir="auto"></span>'+icon(PENCIL)+'</button>\n'
 '    </div>\n'
 '    <div class="me-list">\n'
 '      <div class="me-skin-box"><div class="me-skin-h" data-i="meSkin">Skin</div><div class="me-skins" id="me-skins"></div></div>\n'
 '      <h3 class="me-group-h" data-i="meSettings">Settings</h3>\n'
 '      <div class="me-group">\n'
 '        <button class="me-row opens" onclick="showPage(\'p-lang\')"><span data-i="language">Language</span><span class="me-row-val" id="cur-lang-val">English</span></button>\n'
 '        '+fx+'\n        '+pv+'\n        '+ana+'\n'
 '      </div>\n'
 '      <h3 class="me-group-h" data-i="meAbout">About</h3>\n'
 '      <div class="me-group me-group--quiet">\n        '+'\n        '.join(links)+'\n      </div>\n'
 '    </div>\n  </div>\n')
s=s[:a]+new+s[b:]
if '.sr-only{' not in s:
    rep('/* ===== END SIDE MISSION DESIGN SYSTEM ===== */','.sr-only{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}\n/* ===== END SIDE MISSION DESIGN SYSTEM ===== */')
# ---- nickname sheet: dim, quiet cancel, ids for focus handling ----
rep('<div class="room-sheet" id="nick-sheet" onclick="if(event.target===this)nickSheetClose()">','<div class="sheet-dim" id="nick-dim" onclick="nickSheetClose()"></div>\n<div class="room-sheet" id="nick-sheet" role="dialog" aria-modal="true" aria-labelledby="nick-sheet-title" onclick="if(event.target===this)nickSheetClose()">')
rep('<div class="room-sheet-title" data-i="landingNickTitle">Choose a nickname</div>','<div class="room-sheet-title" id="nick-sheet-title" data-i="landingNickTitle">Choose a nickname</div>')
rep('<div class="landing-nick-error-msg" id="landing-nick-error" data-i="landingEnterNick">Enter a nickname first</div>','<div class="landing-nick-error-msg" id="landing-nick-error" role="alert" data-i="landingEnterNick">Enter a nickname first</div>')
rep('<button type="button" class="room-sheet-save" onclick="nickSheetSave()" data-i="save">Save</button>\n    <button type="button" class="room-sheet-cancel" onclick="nickSheetClose()" data-i="cancel">Cancel</button>',
    '<button type="button" class="room-sheet-save" id="nick-save" onclick="nickSheetSave()" data-i="save">Save</button>\n    <button type="button" class="room-sheet-cancel btn-quiet" onclick="nickSheetClose()" data-i="cancel">Cancel</button>')
rep('oninput=""','oninput=""',must=False)
rep('data-i="landingNickPh" required onkeydown="if(event.key===&quot;Enter&quot;)nickSheetSave()">','data-i="landingNickPh" required oninput="nickSheetSync()" onkeydown="if(event.key===&quot;Enter&quot;)nickSheetSave()">')
# ---- solo start screens ----
LG=lambda i,t: '<i style="background-position:%dpx 0" role="img" data-i-aria="%s" aria-label=""></i>'%(-34*i,t)
DRAG=icon('<path d="M12 3v18M8 6.5 12 3l4 3.5M8 17.5l4 3.5 4-3.5"/>')
TAP=icon('<path d="M9.5 11V5.8a1.8 1.8 0 0 1 3.6 0V11l4.4.9a2 2 0 0 1 1.6 2.3l-.8 4.6A2.4 2.4 0 0 1 16 21h-4.4a3 3 0 0 1-2.4-1.2L6 15.5a1.7 1.7 0 0 1 2.6-2.2l.9.9"/>')
m=re.search(r'(<div class="dodge-screen dodge-screen-start" id="dodge-start">\s*<button class="dodge-start-gear".*?</button>\s*<canvas class="dodge-start-bird"[^>]*></canvas>)(.*?)(\n  </div>\n  <div class="dodge-screen dodge-screen-death")',s,re.S)
s=s[:m.start()]+m.group(1)+('\n    <div class="ds-top"><div class="ds-plaque"><div class="dodge-title" data-i="dodgeTitle">Dodge Run</div><div class="dodge-sub" data-i="dodgeSub">Steer the sub through the reef.</div></div></div>'
 '\n    <div class="ds-bottom">'
 '\n      <ul class="ds-legend"><li>'+LG(0,'lgPuffer')+LG(1,'lgSword')+LG(2,'lgBones')+LG(3,'lgRocks')+'<span data-i="lgDodge">Dodge these</span></li><li class="lg-sep" aria-hidden="true"></li><li>'+LG(4,'lgBubble')+'<span data-i="lgBubbles">Grab bubbles</span></li></ul>'
 '\n      <button class="dodge-play" id="dodge-btn-start" data-i="dodgePlay">Play</button>'
 '\n      <div class="ds-hint">'+DRAG+'<span class="game-hint-touch" data-i="dodgeHint">Drag up and down to steer</span><span class="game-hint-desk" data-i="dodgeHintDesk">Move the mouse up and down to steer</span></div>'
 '\n      <div class="dodge-start-best ds-start-best" id="dodge-start-best"></div>'
 '\n      <div class="solo-board" id="dodge-board" style="display:none"></div>'
 '\n    </div>')+m.group(3)+s[m.end():]
m=re.search(r'(<div class="tower-screen tower-screen-start" id="roof-start">\s*<button class="tower-start-gear".*?</button>\s*<canvas class="tower-start-char"[^>]*></canvas>)(.*?)(\n  </div>\n  <div class="tower-screen tower-screen-death" id="roof-death">)',s,re.S)
s=s[:m.start()]+m.group(1)+('\n    <div class="ds-sign"><div class="tower-title" data-i="roofTitle">Roof Run</div><div class="tower-sub" data-i="roofSub">Run the rooftops, grab fish, jump the chimneys.</div></div>'
 '\n    <div class="ds-bottom">'
 '\n      <ul class="ds-legend"><li>'+LG(5,'lgFish')+'<span data-i="lgGrabFish">Grab fish</span></li><li class="lg-sep" aria-hidden="true"></li><li>'+LG(6,'lgChimney')+'<span data-i="lgJump">Jump chimneys and gaps</span></li></ul>'
 '\n      <button class="tower-play" id="roof-btn-start" data-i="towerPlay">Play</button>'
 '\n      <div class="ds-hint">'+TAP+'<span class="game-hint-touch" data-i="roofHint">Tap for a small jump, hold for a high jump</span><span class="game-hint-desk" data-i="roofHintDesk">Space or ↑: tap for a small jump, hold for a high jump</span></div>'
 '\n      <div class="tower-start-best ds-start-best" id="roof-start-best"></div>'
 '\n      <div class="solo-board" id="roof-board" style="display:none"></div>'
 '\n    </div>')+m.group(3)+s[m.end():]
# ---- game over: one card for every solo game ----
for gid,cls in(('dodge','dodge'),('tower','tower'),('roof','tower'),('stack','tower')):
    m=re.search(r'(<div class="'+cls+'-screen '+cls+r'-screen-death" id="'+gid+r'-death">\n)(.*?)(    <div class="solo-board solo-board-d")',s,re.S)
    if not m: sys.exit('death '+gid)
    s=s[:m.start()]+m.group(1)+'    <div class="over-card">\n    <div class="ds-record" data-i="soloRecord">New best!</div>\n'+m.group(2)+'    </div>\n'+m.group(3)+s[m.end():]
# ---- party games: one header with End game, no LIVE, no End buttons inside the games ----
rep("""  return '<div class="game-header-bar gsq--'+g.type+'"><span class="ghb-icon">'+_roomGameIcon16(g.type)+'</span><span class="ghb-name">'+escHtml(_roomGameLabel(g.type))+'</span><span class="ghb-live"><span class="ghb-dot"></span>LIVE</span></div>';""",
"""  return '<div class="game-header-bar gsq--'+g.type+'"><span class="ghb-cv" aria-hidden="true"></span><span class="ghb-name">'+escHtml(_roomGameLabel(g.type))+'</span>'
    +(_roomIsHost&&g.status!=='finished'?'<button type="button" class="ghb-end" onclick="'+(g.type==='rps'?'rpsStopTimer();':'')+'roomGameEndGame(this)">'+_t('roomGameEndGame')+'</button>':'')+'</div>';""")
E="'<div class=\"room-draw-submit-row\"><button class=\"room-sheet-cancel is-danger\" onclick=\"roomGameEndGame(this)\">'+_t('roomGameEndGame')+'</button></div>'"
rep("  if(_roomIsHost) html+="+E+";\n","")
rep("      +(_roomIsHost?"+E+":'')\n","",count=0)
rep("\n      +(_roomIsHost?"+E+":'');",";",count=0)
rep("\n      +(_roomIsHost?'<div class=\"room-draw-submit-row\"><button class=\"room-sheet-cancel is-danger\" onclick=\"rpsStopTimer();roomGameEndGame(this)\">'+_t('roomGameEndGame')+'</button></div>':'');",";")
open(P,'w',encoding='utf-8').write(s)
print('ok')
