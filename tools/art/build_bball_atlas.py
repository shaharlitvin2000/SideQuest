# Builds art/bball.png (Hoops backdrops) + prints the JS frame table. Sources (Kenney, CC0): "Jumper Pack" (hill layers),
# "Background Elements Remastered" (clouds, sun, moon, trees), "RTS Medieval" (dirt/stone textures for the platforms).
# Each map gets its own recolour of the hills here (day / sunset / night).
import sys, json
from PIL import Image
K=sys.argv[2] if len(sys.argv)>2 else '/tmp/dl/k/2d/'
J=K+'Jumper Pack/Background/'; BG=K+'Background Elements Remastered/Retina/'; M=K+'RTS Medieval/Retina/Tile/'
def ld(p,w=None,crop=True):
    im=Image.open(p).convert('RGBA')
    if crop: im=im.crop(im.getbbox())
    if w: im=im.resize((w,max(1,round(im.size[1]*w/im.size[0]))),Image.LANCZOS)
    return im
def tint(im,col,k):   # mix towards a colour, keep alpha
    r,g,b,a=im.split(); base=Image.merge('RGB',(r,g,b)); mixed=Image.blend(base,Image.new('RGB',im.size,col),k); r,g,b=mixed.split(); return Image.merge('RGBA',(r,g,b,a))
items=[]
TINT=[None,((90,40,100),0.55),((14,36,64),0.72)]
for n in [2,3,4]:
    im=ld(J+'bg_layer%d.png'%n,480)
    for m,t in enumerate(TINT): items.append(('hills%d_%d'%(n,m), im if t is None else tint(im,t[0],t[1])))
for i in [1,2,3,5,7]:
    im=ld(BG+'cloud%d.png'%i,140); items.append(('cloud%d'%i,im))
items.append(('sun',ld(BG+'sun.png',80))); items.append(('moon',ld(BG+'moon.png',70)))
for m,t in enumerate(TINT):
    for n in ['tree','treePine','bush1']:
        im=ld(BG+n+'.png',40 if 'bush' not in n else 34); items.append(('%s_%d'%(n,m), im if t is None else tint(im,t[0],t[1])))
items.append(('dirt',ld(M+'medievalTile_13.png',crop=False))); items.append(('stone',ld(M+'medievalTile_15.png',crop=False)))
items.append(('dusk',tint(ld(M+'medievalTile_15.png',crop=False),(75,52,102),0.55)))
W=1024; x=y=rowh=0; PAD=2; frames={}; place=[]
items.sort(key=lambda t:-t[1].size[1])
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
atlas=Image.new('RGBA',(W,y+rowh),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var BAF = '+json.dumps(frames,separators=(',',':'))+';')
