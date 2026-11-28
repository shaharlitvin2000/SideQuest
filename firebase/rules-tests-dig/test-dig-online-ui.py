"""Playwright (Chromium) flow test of the REAL index.html Dig integration against the LOCAL emulators only (project demo-dig-p5).
Start the emulators first:  firebase emulators:start --config firebase.p5-emu.json --project demo-dig-p5 --only auth,database,functions,hosting   (JDK 21)
Run:  python firebase/rules-tests-dig/test-dig-online-ui.py [scenario ...]   scenarios: en-mobile-real  he-mobile  en-desktop  en-anon
The page is served by the hosting emulator and its firebase.initializeApp is rewritten in flight to use the emulators; users are Auth-emulator
password accounts (finishDigGame refuses anonymous callers). Nothing here can reach production: every URL is 127.0.0.1.
'scaled' scenarios start the match through an admin write that back-dates cfg/t0 (the rules force t0 = now for the host), so the match ends in ~40 s.
"""
import json, re, sys, time, urllib.request
from playwright.sync_api import sync_playwright

OUT = 'C:/Users/blitv/AppData/Local/Temp/claude/5aa073e86c03d2ef/467c9bff-d7ce-482f-b4db-66d5d3e4d213/scratchpad/shots/p5/'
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
    if scaled:   # no automatic host start (all in / 3 s join window): the admin write below starts the match
        A.evaluate("roomGameHostTransition=function(){}")
    A.click('.room-game-card:has-text("%s")' % ('חפירה' if he else 'Dig'))
    A.click('.room-start-bar .room-sheet-save'); A.wait_for_selector('#room-dig-start-sheet.show'); A.click('#room-dig-start-sheet .room-sheet-save')
    B.wait_for_selector('#room-game-invite.show'); B.click('#room-game-invite .room-sheet-save')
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
    # real: both joined = everyone in the room, so the host starts at once (roomGameCheckEarlyStart)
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
        A.click('.dig-ov-btns button:first-child')
        A.wait_for_function("_roomGame&&_roomGame.type==='dig'&&_roomGame.status==='inviting'", timeout=15000); A.wait_for_timeout(500)
        snap(A, sc + '-7-play-again-lobby-host')
        B.wait_for_selector('#room-game-invite.show', timeout=10000)
        print(sc, 'Play again: new Dig invite reached the guest')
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

if __name__ == '__main__':
    todo = sys.argv[1:] or ['en-mobile-real', 'he-mobile', 'en-desktop', 'en-anon']
    with sync_playwright() as p:
        for sc in todo:
            run(sc, p)
