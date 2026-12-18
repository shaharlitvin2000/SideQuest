# v283: solo game looks (no gameplay change): no dashed surface line, moon away from the settings button,
# Roof Run start sits above the roofs, a game-over line for the thing you actually hit, gap to best, record stamp
import sys
P='tools/solo/solo-games.src.js'
s=open(P,encoding='utf-8').read()
def rep(old,new,count=1):
    global s
    if s.count(old)<1: sys.exit('NOT FOUND: '+old[:100])
    s=s.replace(old,new,count)
rep("""  c.fillStyle='#7FD3D6';var wo=(_dScroll*.5)%24;
  for(var x=-wo-24;x<_dW+24;x+=24){c.fillRect(x,0,14,3);c.fillRect(x+12,3,10,2);}
""","")
rep("_rSpr(c,'moon',_rW*.78-40,Math.max(30,bh*1.3-40),80,82);","_rSpr(c,'moon',_rW*.5-40,Math.max(64,bh*1.3-10),80,82);")
rep("var mx=_rW*.78,my=Math.max(58,bh*1.3);","var mx=_rW*.5,my=Math.max(92,bh*1.3+30);")
rep("""  var vw=window.innerWidth,vh=window.innerHeight;
  _rDims(vw,vh);""","""  var vw=window.innerWidth,vh=window.innerHeight;
  _rDims(vw,vh);
  try{var rs=document.getElementById('roof-start');if(rs)rs.style.setProperty('--roof-gap',Math.round(vh-_rBase*_rS+64*_rS)+'px');}catch(e){}""")
# Dodge: remember what was hit
rep("if(_dState==='playing'&&!ob.hit&&_dCheckCol(ob)){ob.hit=true;_dDie();}","if(_dState==='playing'&&!ob.hit&&_dCheckCol(ob)){ob.hit=true;_dDie(ob);}")
rep("""function _dDie(){
  _dState='dead';""","""// one line for each thing you can hit (the obstacle types are drawn as: saw = pufferfish, missile = swordfish,
// mine = fish bones, barrier = rock column, sweep = reef wall with a gap)
var _dCauseKeys={saw:['dDiePuffer1','dDiePuffer2'],missile:['dDieSword1','dDieSword2'],mine:['dDieBones1','dDieBones2'],barrier:['dDieRock1','dDieRock2'],sweep:['dDieWall1','dDieWall2']};
function _soloGapText(score,best){var g=best-score;return g>0?_t('soloShort').replace('{n}',g):_t('soloTie');}
function _dDie(ob){
  var cause=ob&&_dCauseKeys[ob.type];
  _dState='dead';""")
rep("""    document.getElementById('dodge-death-msg').textContent=_dDeathMsg();
    document.getElementById('dodge-death-lbl').textContent=isNew?_t('dodgeNewBest'):_t('dodgeDistance');
    var bestEl=document.getElementById('dodge-best');
    bestEl.textContent=isNew?'':_t('dodgeBest').replace('{n}',_dBest);
    bestEl.style.display=isNew?'none':'';""","""    document.getElementById('dodge-death-msg').textContent=cause?_t(_dPick(cause)):_dDeathMsg();
    document.getElementById('dodge-death-lbl').textContent=_t('soloPts');
    var bestEl=document.getElementById('dodge-best');
    bestEl.textContent=isNew?'':_soloGapText(_dScore,_dBest);
    bestEl.style.display=isNew?'none':'';
    document.getElementById('dodge-death').classList.toggle('is-record',!!isNew);""")
rep("""    document.getElementById('roof-death-lbl').textContent=isNew?_t('roofNewBest'):_t('roofScore');
    var bestEl=document.getElementById('roof-best');
    bestEl.textContent=isNew?'':_t('roofBest').replace('{n}',_rBest);bestEl.style.display=isNew?'none':'';""","""    document.getElementById('roof-death-lbl').textContent=_t('soloPts');
    var bestEl=document.getElementById('roof-best');
    bestEl.textContent=isNew?'':_soloGapText(_rScore,_rBest);bestEl.style.display=isNew?'none':'';
    document.getElementById('roof-death').classList.toggle('is-record',!!isNew);""")
# Roof: a new record still says how you fell, the stamp celebrates the record
rep("""    var pool=isNew?['roofDeathBest1','roofDeathBest2']:why==='fall'""","""    var pool=why==='fall'""")
open(P,'w',encoding='utf-8').write(s)
print('ok')
