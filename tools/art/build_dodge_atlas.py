# Builds art/dodge.png (sprite atlas for Dodge Run) + prints the JS frame table. Source: Kenney "Fish Pack" (CC0).
import sys, json
from PIL import Image, ImageOps
FP=sys.argv[2] if len(sys.argv)>2 else '/tmp/dl/k/2d/Fish Pack/Double/'
def ld(n,s=None):
    im=Image.open(FP+n+'.png').convert('RGBA')
    if s: im=im.resize((s,s),Image.LANCZOS)
    return im
def alpha(im,a):
    r,g,b,al=im.split(); return Image.merge('RGBA',(r,g,b,al.point(lambda v:int(v*a))))
items=[]
for n in 'abcdefgh': items.append(('bgweed_'+n, alpha(ld('background_seaweed_'+n,96),.55)))
for n in 'ab': items.append(('bgrock_'+n, alpha(ld('background_rock_'+n,96),.55)))
for n in ['green_a','green_b','green_c','green_d','pink_a','pink_b','pink_c','orange_a','orange_b','grass_a','grass_b']:
    items.append(('weed_'+n, ld('seaweed_%s_outline'%n,80)))
for n in 'abcdefgh': items.append(('sandtop_'+n, ld('terrain_sand_top_%s'%n,64)))
for n in 'abcd': items.append(('sand_'+n, ld('terrain_sand_'+n,64)))
for n in 'abcd': items.append(('dirt_'+n, ld('terrain_dirt_'+n,64)))
for n in 'abcd': items.append(('dirttop_'+n, ld('terrain_dirt_top_%s_outline'%n,64)))
items.append(('rock_a', ld('rock_a_outline',80))); items.append(('rock_b', ld('rock_b_outline',80)))
items.append(('puffer', ImageOps.mirror(ld('fish_brown_outline',96))))      # faces left, toward the sub
import os, subprocess, tempfile   # the fast fish is our own swordfish drawing (draw_swordfish.py)
_tf=os.path.join(tempfile.mkdtemp(),'sword.png'); subprocess.check_call([sys.executable,'-I',os.path.join(os.path.dirname(os.path.abspath(__file__)),'draw_swordfish.py'),_tf])
items.append(('eel', Image.open(_tf).convert('RGBA').resize((96,96),Image.LANCZOS)))
for c in ['red','green','pink']: items.append(('bones_'+c, ImageOps.mirror(ld('fish_%s_skeleton_outline'%c,80))))
items.append(('bubble', ld('bubble_c',48))); items.append(('bubble_s', ld('bubble_a',24)))
for c in ['blue','orange','green']: items.append(('fishbg_'+c, alpha(ld('fish_'+c,48),.5)))
W=1024; x=y=rowh=0; PAD=2; frames={}; place=[]
items.sort(key=lambda t:-t[1].size[1])
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
atlas=Image.new('RGBA',(W,y+rowh),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var _dAF='+json.dumps(frames,separators=(',',':'))+';')
