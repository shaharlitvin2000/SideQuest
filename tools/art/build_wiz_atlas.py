# Builds art/wiz.png (Wizard Duel floors + props) + prints the JS frame table. Sources (all Kenney, CC0):
# "Topdown Tanks Remastered" (grass/sand tiles, tree canopies), "RTS Medieval" (snow/stone/dirt tiles, rocks, bushes, stumps, logs).
import sys, json
from PIL import Image, ImageEnhance
K=sys.argv[2] if len(sys.argv)>2 else '/tmp/dl/k/2d/'
TT=K+'Topdown Tanks Remastered/Retina/'; M=K+'RTS Medieval/Retina/'
def ld(p,w=None,crop=True):
    im=Image.open(p).convert('RGBA')
    if crop: im=im.crop(im.getbbox())
    if w: im=im.resize((w,max(1,round(im.size[1]*w/im.size[0]))),Image.LANCZOS)
    return im
def mul(im,m):
    r,g,b,a=im.split(); return Image.merge('RGBA',(r.point(lambda v:min(255,int(v*m[0]))),g.point(lambda v:min(255,int(v*m[1]))),b.point(lambda v:min(255,int(v*m[2]))),a))
items=[]
# floors: 128px tiles drawn at 80px (2x2 arena cells)
for n,p in [('grass1',TT+'tileGrass1.png'),('grass2',TT+'tileGrass2.png'),('sand1',TT+'tileSand1.png'),('sand2',TT+'tileSand2.png'),
            ('snow1',M+'Tile/medievalTile_29.png'),('snow2',M+'Tile/medievalTile_30.png'),('stone1',M+'Tile/medievalTile_15.png'),('stone2',M+'Tile/medievalTile_16.png')]:
    im=ld(p,crop=False)
    if n.startswith('grass'): im=Image.blend(im,Image.new('RGBA',im.size,(158,215,154,255)),0.45)   # softer green, closer to the site's paper colours
    if n.startswith('stone'): im=Image.blend(im,Image.new('RGBA',im.size,(205,191,175,255)),0.4)    # warmer old stone
    items.append((n,im))
# tree canopies for the outer ring
for n in ['treeGreen_large','treeBrown_large','treeGreen_small','treeBrown_small','treeGreen_twigs','treeBrown_twigs']: items.append((n,ld(TT+n+'.png',96 if 'large' in n else 64)))
E=M+'Environment/medievalEnvironment_%02d.png'
for i,n in [(4,'stump'),(5,'log'),(6,'pebble'),(7,'rock1'),(8,'rock2'),(9,'rock3'),(10,'rock4'),(12,'bush'),(13,'bpebble'),(14,'brock1'),(15,'brock2'),(16,'brock3'),(19,'berry'),(1,'pine1'),(2,'fir1'),(3,'fir2')]:   # Retina files are numbered one lower than the 1x ones
    items.append((n,ld(E%i)))
# snowy rocks: grey rocks lifted toward white-blue
for n in ['rock1','rock2','rock3']:
    src=[im for k,im in items if k==n][0]; items.append(('s'+n, mul(ImageEnhance.Brightness(src).enhance(1.25),(0.95,1.0,1.08))))
W=1024; x=y=rowh=0; PAD=2; frames={}; place=[]
items.sort(key=lambda t:-t[1].size[1])
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
atlas=Image.new('RGBA',(W,y+rowh),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var WAF = '+json.dumps(frames,separators=(',',':'))+';')
