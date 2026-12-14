# Builds art/heli.png (Chopper Strike scenery) + prints the JS frame table. Sources (all Kenney, CC0): "Tank Pack" (crates,
# barrels, wrecked tank), "Platformer Pack Industrial" (rock ground texture), "Background Elements Remastered" (moon,
# mountains, town silhouettes). Night recolouring is done here.
import sys, json
from PIL import Image
K=sys.argv[2] if len(sys.argv)>2 else '/tmp/dl/k/2d/'
T=K+'Tank Pack/Retina/'; I=K+'Platformer Pack Industrial/Retina/'; BG=K+'Background Elements Remastered/'
def ld(p,w=None):
    im=Image.open(p).convert('RGBA'); im=im.crop(im.getbbox())
    if w: im=im.resize((w,max(1,round(im.size[1]*w/im.size[0]))),Image.LANCZOS)
    return im
def mul(im,m):
    r,g,b,a=im.split(); return Image.merge('RGBA',(r.point(lambda v:int(v*m[0])),g.point(lambda v:int(v*m[1])),b.point(lambda v:int(v*m[2])),a))
NIGHT=(0.72,0.7,0.86)
items=[]
for n in ['crateWood','crateAmmo','crateArmor','crateRepair','barrelGrey','barrelRed','barrelGreen']: items.append((n, mul(ld(T+'tanks_%s.png'%n,96),NIGHT)))
items.append(('rock', mul(ld(I+'platformIndustrial_005.png'),(0.42,0.36,0.42))))   # ground texture tile
items.append(('moon', ld(BG+'Retina/moon.png',110)))
for n in ['mountainA','mountainB','mountainC']: items.append((n, mul(ld(BG+'Backgrounds/Elements/%s.png'%n,220),(0.2,0.24,0.42))))
for n in ['house1','houseAlt1','houseSmall1','tower','towerAlt','castleSmall','houseSmall2']:
    im=ld(BG+'Retina/'+n+'.png',150); a=im.split()[3]; g=im.convert('L').point(lambda v:int(28+v*0.16)); t=Image.merge('RGBA',(g.point(lambda v:int(v*0.95)),g.point(lambda v:int(v*0.95)),g.point(lambda v:min(255,int(v*1.45))),a))
    items.append(('town_'+n, t))
W=1024; x=y=rowh=0; PAD=2; frames={}; place=[]
items.sort(key=lambda t:-t[1].size[1])
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
atlas=Image.new('RGBA',(W,y+rowh),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var HAF = '+json.dumps(frames,separators=(',',':'))+';')
