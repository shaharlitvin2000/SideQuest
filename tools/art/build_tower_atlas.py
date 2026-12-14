# Builds art/tower.png (Sky Hop) + prints the JS frame table. Sources: Kenney "Jumper Pack" and
# "Background Elements Remastered" (both CC0).
import sys, json
from PIL import Image
K=sys.argv[2] if len(sys.argv)>2 else '/tmp/dl/k/2d/'
J=K+'Jumper Pack/'; BG=K+'Background Elements Remastered/Retina/'
def ld(p,w=None):
    im=Image.open(p).convert('RGBA'); im=im.crop(im.getbbox())
    if w: im=im.resize((w,max(1,round(im.size[1]*w/im.size[0]))),Image.LANCZOS)
    return im
items=[]
for n in ['grass','sand_broken','wood','stone','snow']: items.append(('plat_'+n, ld(J+'Environment/ground_%s.png'%n,190)))
def byh(p,h):
    im=ld(p); return im.resize((max(1,round(im.size[0]*h/im.size[1])),h),Image.LANCZOS)
for i in [1,2,3,4]: items.append(('coin%d'%i, byh(J+'Items/gold_%d.png'%i,48)))
items.append(('sun', ld(J+'Enemies/sun1.png',96)))
items.append(('moon', ld(BG+'moon.png',90)))
for i in [1,2,3,5,7]: items.append(('cloud%d'%i, ld(BG+'cloud%d.png'%i,150)))
for n in [2,3,4]: items.append(('hills%d'%n, ld(J+'Background/bg_layer%d.png'%n,512)))
for n in ['grass1','grass2','mushroom_red','mushroom_brown']: items.append(('deco_'+n, ld(J+'Environment/%s.png'%n,48)))
W=1024; x=y=rowh=0; PAD=2; frames={}; place=[]
items.sort(key=lambda t:-t[1].size[1])
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
atlas=Image.new('RGBA',(W,y+rowh),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var _twAF='+json.dumps(frames,separators=(',',':'))+';')
