# Builds art/roof.png (sprite atlas) + prints the JS frame table. Sources: Kenney CC0 packs.
import sys, json, colorsys
from PIL import Image, ImageChops
K='/tmp/dl/k/2d/'
B=K+'Platformer Assets Buildings/'; BG=K+'Background Elements Remastered/Retina/'; FP=K+'Fish Pack/Double/'
NIGHT=(0.84,0.78,0.96)
def ld(p): return Image.open(p).convert('RGBA')
def mul(im,m):
    r,g,b,a=im.split(); return Image.merge('RGBA',(r.point(lambda v:int(v*m[0])),g.point(lambda v:int(v*m[1])),b.point(lambda v:int(v*m[2])),a))
def hue(im,dh,ds=1.0,dv=1.0):
    px=im.load(); im=im.copy(); px=im.load()
    for y in range(im.size[1]):
        for x in range(im.size[0]):
            r,g,b,a=px[x,y]
            if a==0: continue
            h,s,v=colorsys.rgb_to_hsv(r/255,g/255,b/255); h=(h+dh)%1; s=min(1,s*ds); v=min(1,v*dv)
            r2,g2,b2=colorsys.hsv_to_rgb(h,s,v); px[x,y]=(int(r2*255),int(g2*255),int(b2*255),a)
    return im
def glass(im,lit):
    im=im.copy(); px=im.load()
    c1,c2=((255,214,120),(236,184,92)) if lit else ((62,50,104),(50,41,88))
    for y in range(im.size[1]):
        for x in range(im.size[0]):
            r,g,b,a=px[x,y]
            if a and b>200 and r<205 and g>225: px[x,y]=c1+(a,)
            elif a and 160<b<230 and r<185 and g>200: px[x,y]=c2+(a,)
    return im
def sil(im,col):
    a=im.split()[3]; s=Image.new('RGBA',im.size,col+(255,)); s.putalpha(a); return s
frames={}; items=[]
def add(name,im): items.append((name,im))
fam={'beige':'Beige','dark':'Dark','gray':'Gray'}
for k,F in fam.items():
    for part in ['TopLeft','TopMid','TopRight','MidLeft','MidRight','','Alt','Alt2']:
        add('w_%s_%s'%(k,part or 'base'), mul(ld(B+'house%s%s.png'%(F,part)),NIGHT))
# two extra wall colours made from the beige set
for k,dh,ds,dv in [("rose",-0.13,1.45,.95),('sage',0.15,1.4,.93)]:
    for part in ['TopLeft','TopMid','TopRight','MidLeft','MidRight','','Alt','Alt2']:
        add('w_%s_%s'%(k,part or 'base'), mul(hue(ld(B+'houseBeige%s.png'%part),dh,ds,dv),NIGHT))
for c in ['Red','Grey','Yellow']:
    add('cap_'+c.lower(), mul(ld(B+'roof%sTopMid.png'%c).crop((0,0,70,26)),NIGHT))
for w in ['window','windowCheckered','windowLow','windowLowCheckered']:
    src=ld(B+w+'.png'); add('win_%s_on'%w, glass(src,True)); add('win_%s_off'%w, mul(glass(src,False),NIGHT))
for c in ['chimney','chimneyLow','chimneyThin','anemometer','fenceLow','awningRed','awningGreen','awningGreenRed','signHangingCup','signHangingBed','signHangingCoin']:
    add('p_'+c, mul(ld(B+c+'.png'),NIGHT))
add('moon', ld(BG+'moon.png').resize((110,113),Image.LANCZOS))
for i in [1,2,3,5]:
    cl=ld(BG+'cloud%d.png'%i); cl=cl.resize((cl.size[0]//2,cl.size[1]//2),Image.LANCZOS)
    add('cloud%d'%i, mul(cl,(1.0,0.78,0.86)))
for n in ['house1','houseAlt1','houseSmall1','houseSmallAlt2','tower','towerAlt','castleSmall','houseSmall2','treePine']:
    im=ld(BG+n+'.png'); im=im.resize((im.size[0]//2,im.size[1]//2),Image.LANCZOS)
    im=im.resize((im.size[0]*2//3,im.size[1]*2//3),Image.LANCZOS); add('far_'+n, mul(im,(0.52,0.42,0.66))); add('near_'+n, mul(im,(0.36,0.29,0.5)))
for f in ['blue','orange','pink','green']:
    add('fish_'+f, ld(FP+'fish_%s_outline.png'%f).resize((80,80),Image.LANCZOS))
# shelf pack
W=1024; x=y=rowh=0; PAD=2
items.sort(key=lambda t:-t[1].size[1])
place=[]
for n,im in items:
    w,h=im.size
    if x+w+PAD>W: x=0; y+=rowh+PAD; rowh=0
    place.append((n,im,x,y)); frames[n]=[x,y,w,h]; x+=w+PAD; rowh=max(rowh,h)
H=y+rowh
atlas=Image.new('RGBA',(W,H),(0,0,0,0))
for n,im,x,y in place: atlas.paste(im,(x,y))
atlas.save(sys.argv[1],optimize=True)
print('var _rAF='+json.dumps(frames,separators=(',',':'))+';')
print('// atlas',W,H,file=sys.stderr)
