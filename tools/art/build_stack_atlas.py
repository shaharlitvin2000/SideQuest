# Builds art/stack.png (Box Stack) + prints the JS frame table. Boxes: our own drawing (draw_boxes.py). Sources:
# "Background Elements Remastered" (hills, trees, fence, houses, clouds, moon), all CC0. The pale hill shapes are recoloured.
import sys, json
from PIL import Image
K=sys.argv[2] if len(sys.argv)>2 else '/tmp/dl/k/2d/'
P=K+'Platformer Pack Remastered/Tiles/'; BG=K+'Background Elements Remastered/'
def ld(p,w=None):
    im=Image.open(p).convert('RGBA'); im=im.crop(im.getbbox())
    if w: im=im.resize((w,max(1,round(im.size[1]*w/im.size[0]))),Image.LANCZOS)
    return im
def recol(im,top,body):
    # the shapes are two flat tones (a light rim on top, a body); map light->top, other->body
    px=im.load()
    for y in range(im.size[1]):
        for x in range(im.size[0]):
            r,g,b,a=px[x,y]
            if a: px[x,y]=(top if r>200 and g>235 else body)+(a,)
    return im
items=[]
import os, subprocess, tempfile   # the boxes are our own drawing (draw_boxes.py), not from a pack
TD=tempfile.mkdtemp(); subprocess.check_call([sys.executable,'-I',os.path.join(os.path.dirname(os.path.abspath(__file__)),'draw_boxes.py'),TD])
for n in ['fish','up','cup','paw','none']: items.append(('box_'+n, Image.open(os.path.join(TD,'box_%s.png'%n)).convert('RGBA')))
items.append(('hillsFar', recol(ld(BG+'Backgrounds/Elements/hillsLarge.png',512),(170,214,140),(150,199,120))))
items.append(('hillsNear', recol(ld(BG+'Backgrounds/Elements/hills.png',512),(140,196,110),(120,178,95))))
items.append(('ground', recol(ld(BG+'Backgrounds/Elements/groundLayer2.png',512),(130,190,100),(104,160,84))))
R=BG+'Retina/'
for n in ['fence','tree','treeLong','treePine','treeSmall_green1','house1','houseSmall1','houseAlt2','bush1','bush2']: items.append((n, ld(R+n+'.png',140 if 'house' in n else 90)))
for i in [1,2,3,5]: items.append(('cloud%d'%i, ld(R+'cloud%d.png'%i,150)))
items.append(('moon', ld(R+'moon.png',90)))
W=1024; x=y=rowh=0; PAD=2; frames={}; place=[]
items.sort(key=lambda t:-t[1].size[1])
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
atlas=Image.new('RGBA',(W,y+rowh),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var _kAF='+json.dumps(frames,separators=(',',':'))+';')
