"""Playwright (Chromium) flow test of the REAL index.html Dig integration against the LOCAL emulators only (project demo-dig-p5).
Start the emulators first:  firebase emulators:start --config firebase.p5-emu.json --project demo-dig-p5 --only auth,database,functions,hosting   (JDK 21)
Run:  python firebase/rules-tests-dig/test-dig-online-ui.py [scenario ...]   scenarios: en-mobile-real  he-mobile  en-desktop  en-anon  en-join  en-modes
The page is served by the hosting emulator and its firebase.initializeApp is rewritten in flight to use the emulators; users are Auth-emulator
password accounts (finishDigGame refuses anonymous callers). Nothing here can reach production: every URL is 127.0.0.1.
'scaled' scenarios start the match through an admin write that back-dates cfg/t0 (the rules force t0 = now for the host), so the match ends in ~40 s.
"""
import json, os, re, sys, time, urllib.request
from playwright.sync_api import sync_playwright

OUT = os.environ.get('UI_SHOTS', 'C:/Users/blitv/AppData/Local/Temp/claude/5aa073e86c03d2ef/467c9bff-d7ce-482f-b4db-66d5d3e4d213/scratchpad/shots/p5/')   # screenshots; the folder is created if missing
os.makedirs(OUT, exist_ok=True)
HOST, DB, AUTH, FN = 'http://127.0.0.1:5150', 'http://127.0.0.1:9150', 'http://127.0.0.1:9250', 'http://127.0.0.1:5151'
NS = 'demo-dig-p5'

def http(method, url, body=None, headers=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method, headers=dict({'Content-Type': 'application/json'}, **(headers or {})))
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read() or 'null')

def dbget(path): return http('GET', '%s/%s.json?ns=%s&access_token=owner' % (DB, path, NS))
def dbput(path, v): return http('PUT', '%s/%s.json?ns=%s&access_token=owner' % (DB, path, NS), v)
def dbpatch(path, v): return http('PATCH', '%s/%s.json?ns=%s&access_token=owner' % (DB, path, NS), v)

def make_user(tag):
    email = '%s%d@example.test' % (tag, int(time.time() * 1000) % 10**9)
    r = http('POST', AUTH + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', {'email': email, 'password': 'pw123456', 'returnSecureToken': True})
    dbput('users/' + r['localId'], {'username': tag, 'pts': 0, 'seasonPts': 0})
    return {'email': email, 'pw': 'pw123456', 'uid': r['localId'], 'tag': tag}

PATCH_INIT = """firebase.initializeApp(Object.assign({},firebaseConfig,{databaseURL:'https://demo-dig-p5.firebaseio.com',projectId:'demo-dig-p5',authDomain:'localhost'}));
    firebase.auth().useEmulator('http://127.0.0.1:9250',{disableWarnings:true});firebase.database().useEmulator('127.0.0.1',9150);firebase.functions().useEmulator('127.0.0.1',5151);"""

def route_index(route):
    if route.request.resource_type != 'document':
        return route.continue_()
    body = route.fetch().text()
    assert 'firebase.initializeApp(firebaseConfig);' in body
    body = body.replace('firebase.initializeApp(firebaseConfig);', PATCH_INIT, 1)
    body = body.replace("auth.signInAnonymously().then(function(){", "(window.__EMU&&window.__EMU.email?auth.signInWithEmailAndPassword(window.__EMU.email,window.__EMU.pw):auth.signInAnonymously()).then(function(){", 1)
    body = body.replace("if(auth) auth.signInAnonymously().catch(function(){});", "if(auth&&!(window.__EMU&&window.__EMU.email)) auth.signInAnonymously().catch(function(){});", 1)   # the initial null auth event must not race the password sign-in
    route.fulfill(body=body, content_type='text/html; charset=utf-8')

# drives the local drill by key events: heads for the nearest uncollected base item below the cave-in
CONTROLLER = """(()=>{ if(window.__ctl) return; const keys={ArrowLeft:0,ArrowRight:0,ArrowUp:0,ArrowDown:0};
 function set(c,on){ if(!!keys[c]===on) return; keys[c]=on?1:0; window.dispatchEvent(new KeyboardEvent(on?'keydown':'keyup',{code:c,key:c,bubbles:true})); }
 let world=null;
 window.__ctl=setInterval(()=>{ try{ const run=_dig; if(!run||!run.game) return; const s=run.game.state(); if(s.phase!=='play'){ for(const k in keys) set(k,false); return; }
  world=world||DigGame.genWorld(run.cfg.seed); const me=s.players.find(p=>!p.remote); const claims=(s.online&&s.online.claims)||{};
  let best=null,bd=1e9; for(const it of world.items){ if(!it.value||claims[it.id]!==undefined||it.y<s.ceil+110||it.y>s.floor-30) continue; const d=Math.abs(it.x-me.x)+Math.abs(it.y-me.y)*0.7; if(d<bd){bd=d;best=it;} }
  const tx=best?best.x:me.x, ty=best?best.y:me.y+200; const dx=tx-me.x, dy=ty-me.y;
  set('ArrowLeft',dx<-6); set('ArrowRight',dx>6); set('ArrowDown',dy>6); set('ArrowUp',dy<-6);
 }catch(e){} },100); })()"""

def snap(page, name):
    page.screenshot(path=OUT + name + '.png')

# the join step: the host's Start / the member's Join button in the Games tab, and the join popup (Join / Not now) for eligible members
START_BTN = '#room-tab-games .room-draw-submit-row .room-sheet-save'
POPUP = "document.getElementById('room-join-sheet').classList.contains('show')"
def popup_join(pg):
    pg.wait_for_selector('#room-join-sheet.show', timeout=15000); pg.click('#room-join-sheet .room-sheet-save')
def no_popup(pg, ms=1200):
    pg.wait_for_timeout(ms); assert not pg.evaluate(POPUP), 'no join popup expected here'

def run(sc, sync):
    he = sc.startswith('he'); mobile = 'mobile' in sc; scaled = 'real' not in sc; anon = sc.endswith('anon')
    b = sync.chromium.launch(channel='chrome', headless=True, args=['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults'])
    vp = {'width': 375, 'height': 812} if mobile else {'width': 1280, 'height': 800}
    users = [make_user('Host'), make_user('Guest')]
    pages, ctxs, errs, denied = [], [], [], []
    for i, u in enumerate(users):
        ctx = b.new_context(viewport=vp, device_scale_factor=2 if mobile else 1, has_touch=mobile, is_mobile=mobile, service_workers='block', locale='he-IL' if he else 'en-US')
        ctx.add_init_script("window.__EMU=%s; try{localStorage.setItem('sq_tutorial_done','1');localStorage.setItem('sq_nickname','%s');localStorage.setItem('fa_safety_ack','1');localStorage.setItem('gdpr-declined-v1','1');%s}catch(e){}" % ('null' if anon else json.dumps(u), ['Alma', 'Boaz'][i], "localStorage.setItem('sq_lang','he');localStorage.setItem('fa_lang','he');" if he else ''))
        ctx.route(lambda u: u.startswith(HOST), route_index)
        # the page keeps the production analytics / Sentry keys: never let a test run send them anything
        ctx.route(re.compile(r'^https://([a-z0-9-]+\.)*(googletagmanager\.com|google-analytics\.com|sentry-cdn\.com|sentry\.io)/|^https://(firebase|firebaseinstallations)\.googleapis\.com/'), lambda r: r.abort())
        pg = ctx.new_page(); pg.on('pageerror', lambda e, n=i: errs.append('p%d %s' % (n, e)))
        pg.on('console', lambda m, n=i: errs.append('p%d %s' % (n, m.text)) if m.type == 'error' else None)
        pg.on('response', lambda r, n=i: errs.append('p%d HTTP %d %s' % (n, r.status, r.url[:160])) if r.status >= 400 else None)
        pages.append(pg); ctxs.append(ctx)
    A, B = pages
    for pg in pages:
        pg.goto(HOST + '/', wait_until='load')
    if he:
        for pg in pages:
            pg.evaluate("curLang='he';document.documentElement.dir='rtl';document.documentElement.lang='he';applyTranslations()")
    for pg in pages:   # refused writes are logged by the SDK as warnings, not errors
        pg.on('console', lambda m: denied.append(m.text) if 'permission_denied' in m.text.lower() else None)
    # same login/nickname path as test-bball-online-ui.py: the nickname comes from localStorage, the room through landingCreateRoom / landingJoinRoom
    A.wait_for_selector('#home-panel-play.active'); A.evaluate('landingCreateRoom()')
    A.wait_for_selector('#room-create-sheet.show'); A.fill('#rc-name', 'Dig%d' % (int(time.time() * 1000) % 10**7)); A.click('#rc-create-btn')
    A.wait_for_selector('#room-overlay.show'); code = A.inner_text('#room-code-val').strip()
    print(sc, 'room', code)
    B.wait_for_selector('#home-panel-play.active'); B.evaluate("document.getElementById('landing-code').value=%s;landingJoinRoom()" % json.dumps(code))
    B.wait_for_selector('#room-overlay.show')
    A.wait_for_selector('.room-game-card'); snap(A, sc + '-0-picker')
    if scaled:   # no automatic host start (the game would start itself once everyone joined): the admin write below starts the match
        A.evaluate("window.__hostTransition=roomGameHostTransition;roomGameHostTransition=function(){}")
    A.click('.room-game-card:has-text("%s")' % ('חפירה' if he else 'Dig'))
    A.click('.room-start-bar .room-sheet-save'); A.wait_for_selector('#room-dig-start-sheet.show'); A.click('#room-dig-start-sheet .room-sheet-save')
    # the join step: the host's Start is disabled until the guest joined; the guest gets the popup and confirms
    A.wait_for_selector(START_BTN); assert A.is_disabled(START_BTN), 'host Start is disabled until one other player joined'
    B.wait_for_selector('#room-join-sheet.show', timeout=15000); snap(B, sc + '-0-join-popup-guest')
    B.click('#room-join-sheet .room-sheet-save')
    assert B.evaluate("!" + POPUP), 'the popup closes on Join'
    if scaled:
        A.wait_for_function("_roomGame&&_roomGame.joined&&Object.keys(_roomGame.joined).length===2"); A.wait_for_timeout(600)
        snap(A, sc + '-1-lobby-host'); snap(B, sc + '-1-lobby-guest')
        A.evaluate("digLoad()"); B.evaluate("digLoad()"); A.wait_for_timeout(500)
        # admin start with a back-dated t0: the match clock reads ~148 s when the pages look
        joined = dbget('rooms/%s/games/current/joined' % code)
        order = sorted(joined, key=lambda k: joined[k]['at'])
        now_ms = int(time.time() * 1000)
        players = {u: {'i': i, 'name': joined[u]['name']} for i, u in enumerate(order)}
        dbpatch('rooms/%s' % code, {'dig/cfg': {'seed': 4242, 't0': now_ms - 6000 - 148000, 'n': 2, 'ver': A.evaluate('DigNet.VER'), 'players': players}, 'games/current/status': 'active'})
    # real: both joined = everyone in the room, so the game starts at once (roomGameCheckFull)
    for pg in pages:
        pg.wait_for_selector('#dig-overlay .dig-root', timeout=20000)
    if not scaled:   # the host must play on the server-acknowledged t0, the same value the guest reads
        srv = dbget('rooms/%s/dig/cfg/t0' % code)
        t0s = [pg.evaluate('_dig.cfg.t0') for pg in pages]
        print(sc, 'cfg.t0 server', srv, 'host', t0s[0], 'guest', t0s[1], 'refused writes so far:', len(denied))
        assert t0s[0] == srv and t0s[1] == srv, ('t0 mismatch', srv, t0s)
    for pg in pages:
        pg.evaluate(CONTROLLER)
    t0 = time.time()
    if not scaled:
        A.wait_for_timeout(1500); snap(A, sc + '-2-countdown-host')
        A.wait_for_function("_dig.game.state().phase==='play'", timeout=15000); A.wait_for_timeout(25000)
    else:
        A.wait_for_timeout(8000)
    snap(A, sc + '-3-match-host'); snap(B, sc + '-3-match-guest')
    st = A.evaluate("(()=>{const s=_dig.game.state();return {t:s.t,claims:s.online.claimsCount,players:s.players.map(p=>[p.name,p.score,p.remote])}})()")
    print(sc, 'mid-match', st)
    A.wait_for_function("_dig&&_dig.game&&_dig.game.state().phase==='over'", timeout=260000)
    snap(A, sc + '-4-waiting-host')
    A.wait_for_function("_dig&&_dig.result", timeout=60000); B.wait_for_function("_dig&&_dig.result", timeout=60000)
    A.wait_for_timeout(1000)
    snap(A, sc + '-5-results-host'); snap(B, sc + '-5-results-guest')
    res = A.evaluate('_dig.result')
    print(sc, 'errors so far:', [e[:160] for e in errs[:6]])
    print(sc, 'result', json.dumps({'winners': res.get('winners'), 'unofficial': res.get('unofficial'), 'ranking': [(r['name'], r['score'], r.get('left')) for r in res['ranking']]}))
    txt = A.inner_text('#dig-overlay .dig-ov-end')
    if res.get('unofficial') and not anon: print(sc, 'DEBUG callable:', A.evaluate("firebase.functions().httpsCallable('finishDigGame')({roomCode:_roomCode}).then(r=>JSON.stringify(r.data).slice(0,200),e=>e.code+' '+e.message)"), A.evaluate('[userUID, firebase.auth().currentUser&&firebase.auth().currentUser.isAnonymous]'))
    if anon:
        # guests may call finishDigGame (official result), but awardRoomMatchWin pays real accounts only
        assert not res.get('unofficial') and res['winners'], 'official result expected for guests too'
        time.sleep(1)
        assert all(not dbget('users/%s/pts' % w) for w in res['winners']), 'no points for anonymous winners'
        print(sc, 'official result, anonymous winner not paid')
    else:
        assert not res.get('unofficial') and res['winners'], 'official result with a winner expected'
        time.sleep(1)
        for u in users:
            pts = dbget('users/%s/pts' % u['uid']); assert pts == (100 if u['uid'] in res['winners'] else 0), ('points', u['tag'], pts)
        assert users[0]['uid'] not in res['winners'] or '100' in txt or '100' in A.inner_text('#dig-overlay'), 'the +100 line is missing for the host'
        print(sc, 'points paid to winners:', [u['tag'] for u in users if u['uid'] in res['winners']])
    # Back to room (guest) and Play again (host)
    B.click('.dig-ov-btns button'); B.wait_for_selector('#dig-overlay', state='detached'); B.wait_for_timeout(500); snap(B, sc + '-6-back-to-room-guest')
    if anon:
        A.click('.dig-ov-btns button[onclick="digBackToRoom()"]'); A.wait_for_selector('#dig-overlay', state='detached')
    else:
        if scaled: A.evaluate("roomGameHostTransition=window.__hostTransition")   # the real start path for Play again
        A.click('.dig-ov-btns button:first-child')
        A.wait_for_function("_roomGame&&_roomGame.type==='dig'&&(_roomGame.status==='inviting'||_roomGame.status==='active')", timeout=15000)
        # Play again: a new join step; the guest (back in the room) joins from the popup and the new match starts for both
        popup_join(B)
        for pg in pages:
            pg.wait_for_selector('#dig-overlay .dig-root', timeout=20000)
        snap(A, sc + '-7-play-again-host'); snap(B, sc + '-7-play-again-guest')
        cfg2 = dbget('rooms/%s/dig/cfg' % code)
        assert sorted(cfg2['players']) == sorted(u['uid'] for u in users), ('play again seats', cfg2['players'])
        print(sc, 'Play again: the new match started for both, seats', len(cfg2['players']))
    bad = [e for e in errs if 'ERR_FAILED' not in e and 'firebase-analytics-compat' not in e and 'favicon' not in e]   # the blocked analytics hosts are expected noise
    # also expected: the first finishDigGame ask comes at match end, before the server's END_GRACE_MS, and gets 'not over yet' (HTTP 400); the client retries
    early = {}
    for e in bad:
        if re.match(r'p\d HTTP 400 .*/finishDigGame$', e): early[e[:2]] = early.get(e[:2], 0) + 1
    rest = []
    for e in bad:
        if re.match(r'p\d HTTP 400 .*/finishDigGame$', e): continue
        if e.endswith('status of 400 (Bad Request)') and early.get(e[:2], 0) > 0: early[e[:2]] -= 1; continue
        rest.append(e)
    print(sc, 'early finishDigGame asks (400, retried):', sum(1 for e in bad if re.match(r'p\d HTTP 400 .*/finishDigGame$', e)))
    bad = rest
    print(sc, 'errors:', bad[:5], 'refused writes:', denied[:5])
    assert not bad, bad
    for c in ctxs: c.close()
    b.close()

# the page's visibility is faked in the page itself (DOM injection): a backgrounded app / hidden tab
HIDE = "Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))"
SHOW = "delete document.visibilityState;delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))"

def run_join(sync):
    """The join step: a 1-member room gets a message. 4 members, Dana's tab is hidden: WYR -> popup for the visible members (not for Dana
    while hidden), host Start disabled until one joined, Chen presses 'Not now' and never joins, Dana joins from the popup when the tab
    is visible again, the host starts early with Start -> Chen is not seated. Memory -> everyone joins and it starts by itself. Dig ->
    two of three join, the third (hidden) never does, the host presses Start; the late one watches."""
    sc = 'en-join'
    b = sync.chromium.launch(channel='chrome', headless=True, args=['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults'])
    nicks = ['Alma', 'Boaz', 'Chen', 'Dana']
    users = [make_user(n) for n in nicks]
    pages, ctxs, errs, denied = [], [], [], []
    for i, u in enumerate(users):
        ctx = b.new_context(viewport={'width': 375, 'height': 812}, device_scale_factor=2, has_touch=True, is_mobile=True, service_workers='block', locale='en-US')
        ctx.add_init_script("window.__EMU=%s; try{localStorage.setItem('sq_tutorial_done','1');localStorage.setItem('sq_nickname','%s');localStorage.setItem('fa_safety_ack','1');localStorage.setItem('gdpr-declined-v1','1');}catch(e){}" % (json.dumps(u), nicks[i]))
        ctx.route(lambda u: u.startswith(HOST), route_index)
        ctx.route(re.compile(r'^https://([a-z0-9-]+\.)*(googletagmanager\.com|google-analytics\.com|sentry-cdn\.com|sentry\.io)/|^https://(firebase|firebaseinstallations)\.googleapis\.com/'), lambda r: r.abort())
        pg = ctx.new_page(); pg.on('pageerror', lambda e, n=i: errs.append('p%d %s' % (n, e)))
        pg.on('console', lambda m, n=i: errs.append('p%d %s' % (n, m.text)) if m.type == 'error' else None)
        pg.on('console', lambda m: denied.append(m.text) if 'permission_denied' in m.text.lower() else None)
        pages.append(pg); ctxs.append(ctx)
    A, B, C, D = pages
    uid = [u['uid'] for u in users]
    for pg in pages:
        pg.goto(HOST + '/', wait_until='load')
    A.wait_for_selector('#home-panel-play.active'); A.evaluate('landingCreateRoom()')
    A.wait_for_selector('#room-create-sheet.show'); A.fill('#rc-name', 'Join%d' % (int(time.time() * 1000) % 10**7)); A.click('#rc-create-btn')
    A.wait_for_selector('#room-overlay.show'); code = A.inner_text('#room-code-val').strip()
    print(sc, 'room', code)
    A.wait_for_selector('.room-game-card')
    # 1. the host alone: Start shows a message and writes no game
    A.click('.room-game-card:has-text("Dig")'); A.click('.room-start-bar .room-sheet-save'); A.wait_for_timeout(600)
    msg = A.inner_text('#toast'); snap(A, sc + '-1-alone')
    assert 'At least 2' in msg and A.evaluate("!document.getElementById('room-dig-start-sheet').classList.contains('show')"), ('alone message', msg)
    assert dbget('rooms/%s/games/current/status' % code) is None, 'no game may be written for a 1-member room'
    print(sc, '1-member room message:', msg)
    for pg in (B, C, D):
        pg.wait_for_selector('#home-panel-play.active'); pg.evaluate("document.getElementById('landing-code').value=%s;landingJoinRoom()" % json.dumps(code))
        pg.wait_for_selector('#room-overlay.show')
    A.wait_for_function("_roomMembersN===4")
    D.evaluate(HIDE)   # Dana backgrounds the app
    def joined_now(): return sorted((dbget('rooms/%s/games/current/joined' % code) or {}).keys())
    # 2. WYR: popups for Boaz and Chen only (Dana is hidden); Start disabled until one joined; Chen: Not now, never joins; Dana joins late; host presses Start
    A.evaluate("roomGamePick('wyr')"); A.click('.room-start-bar .room-sheet-save'); A.wait_for_selector('#room-wyr-start-sheet.show')
    A.click('#room-wyr-start-sheet .room-sheet-save')
    for pg in (B, C): pg.wait_for_selector('#room-join-sheet.show', timeout=15000)
    A.wait_for_selector(START_BTN); assert A.is_disabled(START_BTN), 'Start disabled before anyone joined'
    assert 'Waiting for at least one player' in A.inner_text('#room-tab-games'), A.inner_text('#room-tab-games')
    assert not D.evaluate(POPUP), 'a hidden tab gets no popup yet'
    assert joined_now() == [uid[0]], ('only the host is in', joined_now())
    snap(B, sc + '-2-wyr-popup-guest'); snap(A, sc + '-2-wyr-host-waiting')
    C.click('#room-join-sheet .room-sheet-cancel'); C.wait_for_function("!" + POPUP)
    assert C.locator(START_BTN).count() == 1 and C.inner_text(START_BTN).strip() == 'Join', 'Not now keeps the Join button in the Games tab'
    B.click('#room-join-sheet .room-sheet-save')
    A.wait_for_function("_roomGame&&_roomGame.joined&&Object.keys(_roomGame.joined).length===2"); A.wait_for_timeout(600)
    assert not A.is_disabled(START_BTN) and 'Start (2 players)' in A.inner_text(START_BTN), A.inner_text(START_BTN)
    assert 'Waiting for the host to start' in B.inner_text('#room-tab-games'), B.inner_text('#room-tab-games')
    snap(A, sc + '-2-wyr-start-enabled'); snap(B, sc + '-2-wyr-joined-guest')
    D.evaluate(SHOW)   # Dana comes back while the game is still inviting: the popup shows now and she can join
    D.wait_for_selector('#room-join-sheet.show', timeout=15000); snap(D, sc + '-2-wyr-popup-late')
    D.click('#room-join-sheet .room-sheet-save')
    A.wait_for_function("_roomGame&&_roomGame.joined&&Object.keys(_roomGame.joined).length===3"); A.wait_for_timeout(1500)
    assert A.evaluate("_roomGame.status") == 'inviting', 'Chen has not joined: the game is not full, it waits for the host'
    t0 = time.time(); A.click(START_BTN)
    A.wait_for_function("_roomGame&&_roomGame.type==='wyr'&&_roomGame.status==='active'", timeout=10000); dt = time.time() - t0
    assert joined_now() == sorted([uid[0], uid[1], uid[3]]), ('wyr joined', joined_now())
    for pg in pages: assert not pg.evaluate(POPUP)
    assert not C.evaluate("!!(_roomGame.joined&&_roomGame.joined[userUID])"), 'Not now + never joined: Chen watches'
    snap(C, sc + '-2-wyr-watcher')
    print(sc, 'WYR started by the host after %.1f s with %s (Not now: not seated)' % (dt, [nicks[uid.index(u)] for u in joined_now()]))
    dbpatch('rooms/%s/games/current' % code, {'status': 'cancelled'})   # test-only end of the round (emulator admin write)
    A.wait_for_function("_roomGame&&_roomGame.status==='cancelled'")
    # 3. Memory: everyone joins from the popup -> it starts by itself (all in, also the cap of 4); the server's memoryMove builds the order from joined
    A.evaluate("roomGamePick('memory')"); A.wait_for_timeout(300); A.click('.room-start-bar .room-sheet-save'); A.wait_for_selector('#room-memory-start-sheet.show')
    t0 = time.time(); A.click('#room-memory-start-sheet .room-sheet-save')
    for pg in (B, C, D): popup_join(pg)
    A.wait_for_function("_roomGame&&_roomGame.type==='memory'&&_roomGame.status==='active'&&_roomGame.memory&&_roomGame.memory.order", timeout=20000); dt = time.time() - t0
    order = dbget('rooms/%s/games/current/memory/order' % code)
    assert sorted(order) == sorted(uid), ('memory order', order)
    print(sc, 'Memory started by itself (everyone joined) after %.1f s, order of %d' % (dt, len(order)))
    dbpatch('rooms/%s/games/current' % code, {'status': 'cancelled'})
    A.wait_for_function("_roomGame&&_roomGame.status==='cancelled'")
    # 4. Dig: Dana is hidden again and never joins; Boaz and Chen join; the host starts early -> 3 seated; Dana watches once back
    D.evaluate(HIDE)
    A.evaluate("roomGamePick('dig')"); A.wait_for_timeout(300); A.click('.room-start-bar .room-sheet-save'); A.wait_for_selector('#room-dig-start-sheet.show')
    A.click('#room-dig-start-sheet .room-sheet-save')
    popup_join(B); popup_join(C)
    A.wait_for_function("_roomGame&&_roomGame.type==='dig'&&_roomGame.joined&&Object.keys(_roomGame.joined).length===3"); A.wait_for_timeout(1200)
    assert A.evaluate("_roomGame.status") == 'inviting', 'Dana has not joined: waits for the host'
    t0 = time.time(); A.click(START_BTN)
    for pg in (A, B, C):
        pg.wait_for_selector('#dig-overlay .dig-root', timeout=20000)
    dt = time.time() - t0
    cfg = dbget('rooms/%s/dig/cfg' % code)
    assert sorted(cfg['players']) == sorted(uid[:3]) and cfg['n'] == 3, ('dig seats', cfg.get('players'))
    assert uid[3] not in (dbget('rooms/%s/games/current/joined' % code) or {}), 'the hidden member must not be in joined'
    D.evaluate(SHOW); D.wait_for_timeout(1500)
    assert D.evaluate("_dig===null&&_roomGame.status==='active'&&!(_roomGame.joined&&_roomGame.joined[userUID])&&!" + POPUP), 'back from the background after the start: watches, not seated, no popup'
    assert D.locator('#room-tab-games').inner_text().strip() != '', 'the watcher sees the live panel'
    snap(A, sc + '-4-dig-host'); snap(D, sc + '-4-dig-watcher')
    print(sc, 'Dig: 3 seated after %.1f s (host pressed Start), the returning member watches' % dt)
    print(sc, 'errors:', errs[:5], 'refused writes:', denied[:5])
    assert not [e for e in errs if 'ERR_FAILED' not in e and 'firebase-analytics-compat' not in e and 'favicon' not in e], errs
    assert not denied, denied
    for c in ctxs: c.close()
    b.close()

def run_modes(sync):
    """Both start modes for every non-Dig room game, 5 members, with the join step:
    (A) no invites -> every member gets the popup; everyone joining starts it (Memory: the first 4 to join fill the cap, the 5th watches);
    (B) the host invited one member in the invite sheet -> only that member gets the popup; the host and that member play, the others watch."""
    sc = 'en-modes'
    b = sync.chromium.launch(channel='chrome', headless=True, args=['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults'])
    nicks = ['Alma', 'Boaz', 'Chen', 'Dana', 'Eli']
    users = [make_user(n) for n in nicks]
    pages, ctxs, errs, denied = [], [], [], []
    for i, u in enumerate(users):
        ctx = b.new_context(viewport={'width': 375, 'height': 812}, has_touch=True, is_mobile=True, service_workers='block', locale='en-US')
        ctx.add_init_script("window.__EMU=%s; try{localStorage.setItem('sq_tutorial_done','1');localStorage.setItem('sq_nickname','%s');localStorage.setItem('fa_safety_ack','1');localStorage.setItem('gdpr-declined-v1','1');}catch(e){}" % (json.dumps(u), nicks[i]))
        ctx.route(lambda u: u.startswith(HOST), route_index)
        ctx.route(re.compile(r'^https://([a-z0-9-]+\.)*(googletagmanager\.com|google-analytics\.com|sentry-cdn\.com|sentry\.io)/|^https://(firebase|firebaseinstallations)\.googleapis\.com/'), lambda r: r.abort())
        pg = ctx.new_page(); pg.on('pageerror', lambda e, n=i: errs.append('p%d %s' % (n, e)))
        pg.on('console', lambda m, n=i: errs.append('p%d %s' % (n, m.text)) if m.type == 'error' else None)
        pg.on('console', lambda m: denied.append(m.text) if 'permission_denied' in m.text.lower() else None)
        pages.append(pg); ctxs.append(ctx)
    A = pages[0]
    uid = [u['uid'] for u in users]
    for pg in pages:
        pg.goto(HOST + '/', wait_until='load')
    A.wait_for_selector('#home-panel-play.active'); A.evaluate('landingCreateRoom()')
    A.wait_for_selector('#room-create-sheet.show'); A.fill('#rc-name', 'Modes%d' % (int(time.time() * 1000) % 10**7)); A.click('#rc-create-btn')
    A.wait_for_selector('#room-overlay.show'); code = A.inner_text('#room-code-val').strip()
    print(sc, 'room', code)
    for pg in pages[1:]:
        pg.wait_for_selector('#home-panel-play.active'); pg.evaluate("document.getElementById('landing-code').value=%s;landingJoinRoom()" % json.dumps(code))
        pg.wait_for_selector('#room-overlay.show'); time.sleep(0.3)   # distinct member join times
    A.wait_for_function("_roomMembersN===5")
    SHEETS = {'draw': 'room-game-start-sheet', 'memory': 'room-memory-start-sheet', 'wyr': 'room-wyr-start-sheet', 'nhie': 'room-nhie-start-sheet', 'ttal': 'room-ttal-start-sheet'}
    def start(game, joiners, quiet=()):
        A.evaluate("roomGamePick(%s)" % json.dumps(game)); A.wait_for_timeout(400)
        A.click('.room-start-bar .room-sheet-save')
        if game != 'rps':   # RPS has no start sheet: the start bar goes straight to the join step
            A.wait_for_selector('#%s.show' % SHEETS[game])
            if game == 'draw': A.fill('#room-game-topic-input', 'A cat')
            A.click('#%s button[onclick*="StartConfirm"]' % SHEETS[game])
        for pg in quiet: no_popup(pg, 800)   # not invited: no popup
        for pg in joiners: popup_join(pg); pg.wait_for_timeout(250)   # in this order (distinct join times)
        A.wait_for_function("_roomGame&&_roomGame.type===%s&&_roomGame.status==='active'" % json.dumps(game), timeout=20000)
        A.wait_for_timeout(800)
        joined = sorted((dbget('rooms/%s/games/current/joined' % code) or {}).keys())
        if game == 'rps': assert sorted(dbget('rooms/%s/games/current/rps/players' % code) or {}) == joined, 'rps.players == the joined set'
        return joined
    def end():
        dbpatch('rooms/%s/games/current' % code, {'status': 'cancelled'})   # test-only end (emulator admin write)
        A.wait_for_function("_roomGame&&_roomGame.status==='cancelled'&&!(_roomPick&&_roomPick.inv)", timeout=10000)
    for game in ['draw', 'wyr', 'nhie', 'ttal', 'memory', 'rps']:
        j = start(game, pages[1:4] if game == 'memory' else pages[1:])   # (A) everyone joins (Memory: the cap of 4 is reached by the 3rd joiner; the 5th never joins; RPS cap 10, 5 members)
        seated = dbget('rooms/%s/games/current/memory/order' % code) if game == 'memory' else j
        if game == 'memory':
            # cap 4: the first 4 to join the game (by joined/at; the host is always first) play, the 5th watches
            assert j == sorted(uid[:4]) and sorted(seated) == sorted(uid[:4]), ('memory A', j, seated)
            assert not pages[4].evaluate(POPUP), 'the 5th member has no popup once the game is full'
        else:
            assert j == sorted(uid), (game, 'mode A', j)
        assert all(pg.evaluate("!" + POPUP) for pg in pages[1:]), 'no popup left after the start'
        end()
        # (B) the host invites Chen only, through the invite sheet
        A.evaluate("roomGamePick(%s)" % json.dumps(game)); A.wait_for_timeout(300)
        A.click('.room-pick-inv-btn'); A.wait_for_selector('#room-pick-invite-sheet.show')
        A.click('#room-pick-invite-list .room-tier-row[data-uid="%s"]' % uid[2])
        A.wait_for_function("_roomPick&&_roomPick.inv&&_roomPick.inv[%s]===true" % json.dumps(uid[2]))
        A.click('#room-pick-invite-sheet .room-sheet-cancel'); A.wait_for_timeout(300)
        assert 'Only invited play (1)' in A.inner_text('.room-pick-inv-row'), A.inner_text('.room-pick-inv-row')
        if game == 'memory': snap(A, sc + '-invite-row')
        j = start(game, [pages[2]], [pages[1], pages[3], pages[4]])
        assert j == sorted([uid[0], uid[2]]), (game, 'mode B', j)
        if game == 'memory': assert sorted(dbget('rooms/%s/games/current/memory/order' % code)) == sorted([uid[0], uid[2]])
        assert not pages[1].evaluate("!!(_roomGame.joined&&_roomGame.joined[userUID])"), 'a non-invited member watches'
        if game == 'wyr': snap(pages[1], sc + '-wyr-B-watcher'); snap(pages[2], sc + '-wyr-B-invited')
        print(sc, game, 'A: everyone (%d) | B: host + invited only' % len(seated))
        end()
    # Dig (B): only the host + Chen get seats in cfg; Dig (A) is covered by en-join and the match scenarios
    A.evaluate("roomGamePick('dig')"); A.wait_for_timeout(300)
    A.click('.room-pick-inv-btn'); A.wait_for_selector('#room-pick-invite-sheet.show')
    A.click('#room-pick-invite-list .room-tier-row[data-uid="%s"]' % uid[2])
    A.wait_for_function("_roomPick&&_roomPick.inv&&_roomPick.inv[%s]===true" % json.dumps(uid[2]))
    A.click('#room-pick-invite-sheet .room-sheet-cancel'); A.wait_for_timeout(300)
    A.click('.room-start-bar .room-sheet-save'); A.wait_for_selector('#room-dig-start-sheet.show'); A.click('#room-dig-start-sheet .room-sheet-save')
    for pg in (pages[1], pages[3], pages[4]): no_popup(pg, 800)
    popup_join(pages[2])
    for pg in (A, pages[2]):
        pg.wait_for_selector('#dig-overlay .dig-root', timeout=20000)
    cfg = dbget('rooms/%s/dig/cfg' % code)
    assert sorted(cfg['players']) == sorted([uid[0], uid[2]]), ('dig B seats', cfg['players'])
    assert pages[1].evaluate("_dig===null"), 'a non-invited member is not in the Dig match'
    print(sc, 'dig B: host + invited seated, others watch')
    real = [e for e in errs if 'ERR_FAILED' not in e and 'firebase-analytics-compat' not in e and 'favicon' not in e]
    # KNOWN, pre-existing and unrelated to the start flow: the Draw colour bar reads PE_COLORS, which index.html never defines
    # (the app's crash reporter logs it again as '[CRASH] Script error'). Listed, not hidden; anything else fails the run.
    known = [e for e in real if 'PE_COLORS' in e or '[CRASH] Script error' in e]
    print(sc, 'known pre-existing Draw errors:', len(known), 'refused writes:', denied[:5])
    assert not [e for e in real if e not in known], real
    assert not denied, denied
    for c in ctxs: c.close()
    b.close()

if __name__ == '__main__':
    todo = sys.argv[1:] or ['en-mobile-real', 'he-mobile', 'en-desktop', 'en-anon', 'en-join', 'en-modes']
    with sync_playwright() as p:
        for sc in todo:
            run_join(p) if sc == 'en-join' else run_modes(p) if sc == 'en-modes' else run(sc, p)
