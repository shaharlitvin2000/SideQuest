"""Playwright (Chromium) flow test of the REAL index.html Hoops (game id 'bball') integration against the LOCAL emulators only (project demo-bball-ui).
Start ONE emulator first (JDK 21 on the PATH):
  firebase emulators:start --config firebase.ui-emu.json --project demo-bball-ui --only auth,database,functions,hosting
  (auth 9270, database 9170, functions 5177, hosting 5170; the config must NOT ignore games/bball*.js)
Run:  python firebase/rules-tests-bball/test-bball-online-ui.py [scenario ...]
  scenarios: en-real (3 real accounts + a 4th client with the gate off that can never join -> the host presses Start; Play again with a new join step)   he-real (2 accounts, Hebrew/RTL, one leaves through the exit button)
             en-anon (1 account + 2 guests, one guest reloads mid-match)   gate-off (home and rooms with the gate off: nothing of Hoops loads)
The page is served by the hosting emulator and its firebase.initializeApp is rewritten in flight to use the emulators; Nothing here can reach
production: every URL is 127.0.0.1 and the analytics / Sentry hosts are blocked. Matches are REAL TIME (about 2.5 minutes each).
Checks: identical final hash on every client, parity true, official result (points 0, unranked), rooms/<code>/bball gone, no points, no console errors.
"""
import json, os, re, sys, time, urllib.request
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

OUT = os.environ.get('UI_SHOTS', 'C:/Users/blitv/AppData/Local/Temp/claude/5aa073e86c03d2ef/467c9bff-d7ce-482f-b4db-66d5d3e4d213/scratchpad/shots/')   # screenshots; the folder is created if missing
os.makedirs(OUT, exist_ok=True)
HOST, DB, AUTH, FN = 'http://127.0.0.1:5170', 'http://127.0.0.1:9170', 'http://127.0.0.1:9270', 'http://127.0.0.1:5177'
NS = 'demo-bball-ui'

def http(method, url, body=None, headers=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method, headers=dict({'Content-Type': 'application/json'}, **(headers or {})))
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read() or 'null')

def dbget(path): return http('GET', '%s/%s.json?ns=%s&access_token=owner' % (DB, path, NS))
def dbput(path, v): return http('PUT', '%s/%s.json?ns=%s&access_token=owner' % (DB, path, NS), v)

def make_user(tag):
    email = '%s%d@example.test' % (tag, int(time.time() * 1000) % 10**9)
    r = http('POST', AUTH + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', {'email': email, 'password': 'pw123456', 'returnSecureToken': True})
    dbput('users/' + r['localId'], {'username': tag, 'pts': 0, 'seasonPts': 0})
    return {'email': email, 'pw': 'pw123456', 'uid': r['localId'], 'tag': tag}

PATCH_INIT = """firebase.initializeApp(Object.assign({},firebaseConfig,{databaseURL:'https://demo-bball-ui.firebaseio.com',projectId:'demo-bball-ui',authDomain:'localhost'}));
    firebase.auth().useEmulator('http://127.0.0.1:9270',{disableWarnings:true});firebase.database().useEmulator('127.0.0.1',9170);firebase.functions().useEmulator('127.0.0.1',5177);"""

def route_index(route):
    if route.request.resource_type != 'document':
        return route.continue_()
    body = route.fetch().text()
    assert 'firebase.initializeApp(firebaseConfig);' in body
    body = body.replace('firebase.initializeApp(firebaseConfig);', PATCH_INIT, 1)
    body = body.replace("auth.signInAnonymously().then(function(){", "(window.__EMU&&window.__EMU.email?auth.signInWithEmailAndPassword(window.__EMU.email,window.__EMU.pw):auth.signInAnonymously()).then(function(){", 1)
    body = body.replace("if(auth) auth.signInAnonymously().catch(function(){});", "if(auth&&!(window.__EMU&&window.__EMU.email)) auth.signInAnonymously().catch(function(){});", 1)   # the initial null auth event must not race the password sign-in
    route.fulfill(body=body, content_type='text/html; charset=utf-8')

# a bot finger: one valid pull about every 1.25 s (the rules want >= 1 s between launches), random direction, through the same path a touch takes
BOT = """(()=>{ if(window.__bot) return; window.__bot=setInterval(()=>{ try{ const r=_bball; if(!r||!r.h||r.ended||r.h.sim.clockMs<0) return;
  const q=Bball.quantizePull(Math.random()*160-80,30+Math.random()*80,100); if(q) r.h.fire(q.x,q.y); }catch(e){} },1250); })()"""
DEBUG = "(()=>{const d=_bball.h.debug;return {finalHash:d.finalHash,parity:d.parity,myAcc:d.myAcc,myRej:d.myRej,allAcc:d.allAcc,allRej:d.allRej,rollbacks:d.rollbacks}})()"

def real_errs(errs):   # the blocked analytics / installations hosts (blocked on purpose above) are the only expected noise
    return [e for e in errs if 'ERR_FAILED' not in e and 'firebase-analytics-compat' not in e and 'favicon' not in e]

def snap(page, name): page.screenshot(path=OUT + name + '.png')

def new_page(b, sc, i, user, he, errs, reqs, gate, nick='Tester'):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=3, has_touch=True, is_mobile=True, service_workers='block', locale='he-IL' if he else 'en-US')
    ctx.add_init_script("window.__EMU=%s; try{localStorage.setItem('sq_tutorial_done','1');localStorage.setItem('sq_nickname','%s');localStorage.setItem('fa_safety_ack','1');localStorage.setItem('gdpr-declined-v1','1');%s}catch(e){}" % ('null' if user is None else json.dumps(user), nick, "localStorage.setItem('sq_lang','he');localStorage.setItem('fa_lang','he');" if he else ''))
    ctx.route(lambda u: u.startswith(HOST), route_index)
    ctx.route(re.compile(r'^https://([a-z0-9-]+\.)*(googletagmanager\.com|google-analytics\.com|sentry-cdn\.com|sentry\.io)/|^https://(firebase|firebaseinstallations)\.googleapis\.com/'), lambda r: r.abort())
    pg = ctx.new_page()
    pg.on('pageerror', lambda e, n=i: errs.append('p%d %s' % (n, e)))
    pg.on('console', lambda m, n=i: errs.append('p%d %s' % (n, m.text)) if m.type == 'error' else None)
    pg.on('request', lambda r, n=i: reqs.setdefault(n, []).append(r.url))
    pg.goto(HOST + '/?hoops=' + gate, wait_until='load')
    if he:
        pg.evaluate("curLang='he';document.documentElement.dir='rtl';document.documentElement.lang='he';applyTranslations()")
    return pg, ctx

def join_room(pg, nick, code):
    pg.wait_for_selector('#home-panel-play.active'); pg.evaluate("document.getElementById('landing-code').value=%s;landingJoinRoom()" % json.dumps(code))
    pg.wait_for_selector('#room-overlay.show')

def run_gate_off():
    errs, reqs = [], {}
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chrome', headless=True, args=['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults'])
        u = make_user('Off')
        A, ca = new_page(b, 'gate-off', 0, u, False, errs, reqs, '0', 'Alma')
        A.wait_for_selector('#home-panel-play.active'); A.evaluate('landingCreateRoom()')
        A.wait_for_selector('#room-create-sheet.show'); A.fill('#rc-name', 'Off%d' % (int(time.time() * 1000) % 10**7)); A.click('#rc-create-btn')
        A.wait_for_selector('#room-overlay.show'); A.wait_for_selector('.room-game-card')
        cards = A.eval_on_selector_all('.room-game-card', 'els=>els.map(e=>e.innerText.trim())')
        print('gate-off cards:', cards)
        assert not any('Hoops' in c for c in cards), 'no Hoops card with the gate off'
        assert A.evaluate("typeof BBALL_ON!=='undefined'&&BBALL_ON===false&&!ROOM_GAMES.some(g=>g.id==='bball')&&typeof Bball==='undefined'&&typeof BballNet==='undefined'")
        snap(A, 'gate-off-picker')
        # gate on: the card shows in the picker, but the home page still has no Hoops tile
        B, cb = new_page(b, 'gate-on-home', 1, None, False, errs, reqs, '1')
        B.wait_for_selector('#home-panel-play.active'); B.wait_for_timeout(800)
        assert B.evaluate("ROOM_GAMES.some(g=>g.id==='bball')") and B.evaluate("document.querySelectorAll('.gsq--bball').length")==0, 'home tile must stay hidden with ?hoops=1'
        assert not any('/games/bball' in r for r in reqs.get(1, [])), 'nothing of Hoops loads before a match'
        bad = [r for n in reqs for r in reqs[n] if 'bball' in urlparse(r).path.lower().replace('demo-bball-ui', '')]
        assert not bad, bad
        print('gate-off: no card, no script, no request containing bball; gate-on home has no tile and loads nothing; errors:', real_errs(errs)[:5])
        assert not real_errs(errs), real_errs(errs)
        ca.close(); cb.close(); b.close()

def run(sc):
    he = sc.startswith('he'); anon = sc.endswith('anon')
    nicks = ['Alma', 'Boaz', 'Chen'][:2 if he else 3]
    users = [make_user(n) if not (anon and i > 0) else None for i, n in enumerate(nicks)]
    errs, reqs = [], {}
    name = 'כדורסל' if he else 'Hoops'
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chrome', headless=True, args=['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults'])
        pages, ctxs = [], []
        for i in range(len(nicks)):
            pg, c = new_page(b, sc, i, users[i], he, errs, reqs, '1', nicks[i]); pages.append(pg); ctxs.append(c)
        A = pages[0]
        A.wait_for_selector('#home-panel-play.active'); A.evaluate('landingCreateRoom()')
        A.wait_for_selector('#room-create-sheet.show'); A.fill('#rc-name', 'Hoops%d' % (int(time.time() * 1000) % 10**7)); A.click('#rc-create-btn')
        A.wait_for_selector('#room-overlay.show'); code = A.inner_text('#room-code-val').strip()
        print(sc, 'room', code)
        for pg, nk in zip(pages[1:], nicks[1:]): join_room(pg, nk, code)
        D = None
        if sc == 'en-real':   # a 4th client with the gate off: no card, never loads a Hoops file, not seated
            D, cd = new_page(b, sc, 9, make_user('Dee'), False, errs, reqs, '0', 'Dee'); ctxs.append(cd)
            join_room(D, 'Dee', code)
        A.wait_for_selector('.room-game-card'); A.wait_for_timeout(500)
        assert A.locator('.room-game-card:has-text("%s")' % name).count() == 1, 'Hoops card in the picker'
        snap(A, sc + '-0-picker')
        A.click('.room-game-card:has-text("%s")' % name)
        A.click('.room-start-bar .room-sheet-save')
        # the join step: eligible members get the popup and confirm; the host's Start waits for one other player; the gate-off client gets no popup
        START_BTN = '#room-tab-games .room-draw-submit-row .room-sheet-save'
        A.wait_for_selector(START_BTN); assert A.is_disabled(START_BTN), 'Start is disabled until one other player joined'
        for pg in pages[1:]:
            pg.wait_for_selector('#room-join-sheet.show', timeout=15000)
        snap(pages[1], sc + '-1-join-popup-guest')
        if D is not None:
            D.wait_for_timeout(1500)
            assert D.evaluate("!document.getElementById('room-join-sheet').classList.contains('show')") and D.locator('#room-tab-games .room-sheet-save').count() == 0, 'gate-off client: no popup, no Join button'
        pages[1].click('#room-join-sheet .room-sheet-save')
        A.wait_for_function("_roomGame&&_roomGame.joined&&Object.keys(_roomGame.joined).length===2", timeout=15000); A.wait_for_timeout(300)
        if len(pages) > 2:
            if D is not None:
                assert not A.is_disabled(START_BTN), 'Start enabled once one other player joined'
                snap(A, sc + '-1-start-enabled-host')
            # 'Not now' keeps the Join button in the Games tab; joining from there seats the third player
            C = pages[2]
            C.click('#room-join-sheet .room-sheet-cancel'); C.wait_for_function("!document.getElementById('room-join-sheet').classList.contains('show')")
            assert C.locator(START_BTN).count() == 1, 'the Join button stays in the Games tab after Not now'
            C.click(START_BTN)
        if D is not None:   # a 4th member (gate off) can never join: the game must NOT start by itself, the host presses Start
            A.wait_for_function("_roomGame&&_roomGame.joined&&Object.keys(_roomGame.joined).length===3", timeout=15000); A.wait_for_timeout(1500)
            assert A.evaluate("_roomGame.status")=='inviting', 'not full: the game waits for the host'
            assert pages[1].locator('#room-tab-games').inner_text().find("You're in") >= 0
            A.click(START_BTN)
        A.wait_for_function("_roomGame&&_roomGame.joined&&Object.keys(_roomGame.joined).length===%d" % len(pages), timeout=15000); A.wait_for_timeout(300)
        assert all(pg.evaluate("!document.getElementById('room-join-sheet').classList.contains('show')") for pg in pages), 'the join popup must be gone'
        snap(pages[1], sc + '-1-joined-guest')
        snap(A, sc + '-2-lobby-host')
        for pg in pages:
            pg.wait_for_selector('#bball-overlay .bb-root', timeout=40000)
        for pg in pages:
            pg.evaluate(BOT)
        A.wait_for_timeout(1500); snap(A, sc + '-3-countdown-host')
        for pg in pages:
            pg.wait_for_function("_bball&&_bball.h&&_bball.h.sim.clockMs>45000", timeout=90000)
        snap(A, sc + '-4-match-host'); snap(pages[1], sc + '-4-match-guest')
        if D is not None:
            assert D.locator('.room-game-card:has-text("Hoops")').count() == 0, 'gate-off client must show no Hoops card'
            assert D.evaluate("typeof _bball!=='undefined'&&_bball===null&&typeof Bball==='undefined'")
        allpages = list(pages)
        if sc == 'he-real':   # the guest leaves through the exit button (a leave record, ranked after the stayer)
            B = pages[1]
            snap(B, sc + '-5-exit-button')
            B.click('.bball-exit'); B.wait_for_selector('#confirm-modal.show'); snap(B, sc + '-5-leave-confirm')
            B.click('#confirm-ok'); B.wait_for_selector('#bball-overlay', state='detached'); B.wait_for_timeout(600); snap(B, sc + '-5-left-panel')
            pages = [A]
        if anon:   # guest 2 reloads about a minute into the match and has to rejoin it from the stored state
            C = pages[2]
            C.wait_for_function("_bball.h.sim.clockMs>55000", timeout=60000)
            C.reload(wait_until='load')
            join_room(C, nicks[2], code)
            C.wait_for_selector('#bball-overlay .bb-root', timeout=40000); C.evaluate(BOT)
            print(sc, 'guest reloaded and is back in the match')
        SNAP = "JSON.stringify({rec:_bball.h.sim.rec,inputs:_bball.h.sim.world.inputs,l:_bball.h.sim.l,tick:_bball.h.sim.world.st.tick,dbg:_bball.h.debug,seed:_bball.h.sim.seed,t0:_bball.h.sim.t0,n:_bball.h.sim.n,players:_bball.h.sim.players})"
        snaps = []
        for pg in pages:
            pg.wait_for_function("_bball&&_bball.ended", timeout=200000)
            snaps.append(pg.evaluate(SNAP))
        snap(A, sc + '-6-end-host')
        for pg in pages:
            pg.wait_for_function("_bball&&_bball.result", timeout=60000)
        A.wait_for_timeout(800)
        snap(A, sc + '-7-official-host'); snap(pages[-1], sc + '-7-official-last')
        dbg = [pg.evaluate(DEBUG) for pg in pages]
        print(sc, 'debug', json.dumps(dbg))
        if len(set(d['finalHash'] for d in dbg)) != 1:   # which stored launches differ between the clients? (kept in the scratchpad)
            for i, pg in enumerate(pages):
                open(OUT + sc + '-rec-p%d.json' % i, 'w').write(snaps[i])
        assert len(set(d['finalHash'] for d in dbg)) == 1 and all(d['parity'] is True for d in dbg), ('hash parity', dbg)
        game = dbget('rooms/%s/games/current' % code)
        res = game.get('bballResult'); assert res, 'bballResult missing'
        assert res.get('points') == 0 and res.get('unranked') is True and not res.get('unofficial'), res
        assert dbget('rooms/%s/bball' % code) is None, 'rooms/<code>/bball must be gone'
        print(sc, 'result', json.dumps([(r['name'], r['score'], r.get('left'), r['rank']) for r in res['ranking']]), 'winners', res['winners'])
        if he: assert any(r.get('left') for r in res['ranking']), 'the player who left is marked left'
        for u in users:
            if u: assert dbget('users/%s/pts' % u['uid']) == 0, 'no points for Hoops'
        assert len(res['ranking']) == len(nicks)
        # room panel result card (everyone but the host goes back to the room), then Play again
        last = pages[-1] if len(pages) > 1 else None
        if last is not None:
            last.click('.dig-ov-btns button:first-child'); last.wait_for_selector('#bball-overlay', state='detached'); last.wait_for_timeout(700)
            assert last.locator('#room-tab-games .dig-res-row').count() == len(nicks), 'result card rows'
            snap(last, sc + '-8-room-result')
        if sc in ('en-real', 'he-real'):
            A.click('.dig-ov-btns button:first-child')
            # Play again: a new join step. Everyone still in the room (incl. a player who left the last match through the exit) gets the popup
            # again (also on top of a results screen); the gate-off 4th member never joins, so the host presses Start
            for pg in allpages[1:]:
                pg.wait_for_selector('#room-join-sheet.show', timeout=15000)
            snap(allpages[1], sc + '-9-play-again-popup')
            for pg in allpages[1:]:
                pg.click('#room-join-sheet .room-sheet-save')
            if D is not None:
                A.wait_for_function("_roomGame&&_roomGame.status==='inviting'&&Object.keys(_roomGame.joined||{}).length===%d" % len(allpages), timeout=15000); A.wait_for_timeout(1000)
                assert A.evaluate("_roomGame.status")=='inviting', 'not full: waits for the host'
                A.click('#room-tab-games .room-draw-submit-row .room-sheet-save')
            A.wait_for_selector('#bball-overlay .bb-root', timeout=40000)
            snap(A, sc + '-9-play-again-host')
            for pg in allpages[1:]:
                pg.wait_for_selector('#bball-overlay .bb-root', timeout=40000)
            snap(allpages[1], sc + '-9-play-again-guest')
            cfg2 = dbget('rooms/%s/bball/cfg' % code)
            assert cfg2 and cfg2['n'] == len(nicks), ('play again seats', cfg2 and cfg2.get('players'))
            print(sc, 'Play again: the new match started for all %d after the join step' % cfg2['n'])
        bad = real_errs(errs)
        print(sc, 'errors:', bad[:6])
        if D is not None:
            assert not [r for r in reqs.get(9, []) if 'bball' in urlparse(r).path.lower().replace('demo-bball-ui', '')], 'gate-off client requested a Hoops file'
        assert not bad, bad
        for c in ctxs: c.close()
        b.close()

if __name__ == '__main__':
    todo = sys.argv[1:] or ['gate-off', 'en-real', 'he-real', 'en-anon']
    for sc in todo:
        run_gate_off() if sc == 'gate-off' else run(sc)
