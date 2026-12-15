# Draws the Box Stack cardboard boxes (our own art, not from a pack): kraft board with grain, a lid seam, packing tape,
# printed ink marks (fish / this-side-up / fragile / paw / none), a shipping label on some. Writes PNGs into a folder.
import sys, random, math
from PIL import Image, ImageDraw, ImageFilter
OUT=sys.argv[1]; S=3; W,H=240*S,170*S
INK=(92,58,32)
def board(seed):
    rnd=random.Random(seed); im=Image.new('RGBA',(W,H),(0,0,0,0)); d=ImageDraw.Draw(im)
    base=(rnd.randint(196,210),rnd.randint(146,158),rnd.randint(92,104))
    d.rounded_rectangle([0,0,W-1,H-1],radius=7*S,fill=base+(255,))
    # grain: fine vertical fibres + speckles
    g=Image.new('RGBA',(W,H),(0,0,0,0)); gd=ImageDraw.Draw(g)
    for i in range(900):
        x=rnd.uniform(0,W); y=rnd.uniform(0,H); l=rnd.uniform(4,22)*S; c=rnd.choice([(255,236,200,26),(90,55,25,22)])
        gd.line([x,y,x+rnd.uniform(-1,1)*S,y+l],fill=c,width=S)
    for i in range(500):
        x=rnd.uniform(0,W); y=rnd.uniform(0,H); r=rnd.uniform(.4,1.2)*S; gd.ellipse([x-r,y-r,x+r,y+r],fill=(80,48,20,40))
    im=Image.alpha_composite(im,g)
    d=ImageDraw.Draw(im,'RGBA')
    # light from the top: soft top band, darker bottom
    sh=Image.new('RGBA',(W,H),(0,0,0,0)); sd=ImageDraw.Draw(sh)
    for y in range(H):
        a=int(34*(y/H)**1.6); sd.line([0,y,W,y],fill=(60,34,14,a))
    im=Image.alpha_composite(im,sh); L=Image.new('RGBA',(W,H),(0,0,0,0)); d=ImageDraw.Draw(L)
    # lid: the top flap seam and its shadow
    ly=int(H*.2)+rnd.randint(-3,3)*S
    d.line([6*S,ly,W-6*S,ly+rnd.randint(-2,2)*S],fill=(120,78,42,200),width=2*S)
    d.line([6*S,ly+2*S,W-6*S,ly+2*S],fill=(255,230,190,60),width=S)
    d.rectangle([4*S,4*S,W-4*S,ly-2*S],fill=(255,240,210,22))
    # vertical corner folds near the sides
    for x in (int(W*.035),int(W*.965)): d.line([x,8*S,x,H-8*S],fill=(110,70,36,70),width=2*S)
    # a crease or a dent
    for k in range(rnd.randint(1,2)):
        x=rnd.uniform(.15,.85)*W; y=rnd.uniform(.35,.85)*H; a=rnd.uniform(-.5,.5); l=rnd.uniform(14,30)*S
        d.line([x,y,x+math.cos(a)*l,y+math.sin(a)*l],fill=(110,70,36,90),width=S)
        d.line([x,y+S,x+math.cos(a)*l,y+math.sin(a)*l+S],fill=(255,235,200,70),width=S)
    return Image.alpha_composite(im,L),ly,rnd
def tape(im,ly,rnd):
    L=Image.new('RGBA',(W,H),(0,0,0,0)); d=ImageDraw.Draw(L); tw=int(W*.17); x0=int(W/2-tw/2)+rnd.randint(-6,6)*S
    d.rectangle([x0,0,x0+tw,int(ly+H*.16)],fill=(232,196,130,170))
    d.line([x0,0,x0,int(ly+H*.16)],fill=(150,110,60,110),width=S); d.line([x0+tw,0,x0+tw,int(ly+H*.16)],fill=(150,110,60,110),width=S)
    d.polygon([(x0,int(ly+H*.16)),(x0+tw,int(ly+H*.16)),(x0+tw-3*S,int(ly+H*.16)+5*S),(x0+tw*0.4,int(ly+H*.16)+2*S),(x0+2*S,int(ly+H*.16)+6*S)],fill=(232,196,130,170))
    d.line([x0+tw*.25,2*S,x0+tw*.25,ly],fill=(255,250,230,90),width=2*S)   # sheen
    return Image.alpha_composite(im,L)
def stamp(im,kind,rnd):
    m=Image.new('RGBA',(W,H),(0,0,0,0)); d=ImageDraw.Draw(m); a=185
    cx=W*(.3 if kind!='none' else .5); cy=H*.6; s=H*.2; c=INK+(a,)
    if kind=='fish':
        d.ellipse([cx-s*1.1,cy-s*.55,cx+s*.7,cy+s*.55],outline=c,width=4*S); d.polygon([(cx+s*.6,cy),(cx+s*1.25,cy-s*.5),(cx+s*1.25,cy+s*.5)],outline=c,width=4*S)
        d.ellipse([cx-s*.75,cy-s*.18,cx-s*.55,cy+s*.02],fill=c)
    elif kind=='up':
        for dx in (-s*.55,s*.55):
            x=cx+dx; d.line([x,cy+s*.8,x,cy-s*.4],fill=c,width=5*S); d.polygon([(x-s*.38,cy-s*.3),(x+s*.38,cy-s*.3),(x,cy-s*.9)],fill=c)
        d.line([cx-s*1.05,cy+s*.95,cx+s*1.05,cy+s*.95],fill=c,width=4*S)
    elif kind=='cup':
        d.polygon([(cx-s*.55,cy-s*.85),(cx+s*.55,cy-s*.85),(cx+s*.38,cy-s*.1),(cx-s*.38,cy-s*.1)],outline=c,width=4*S)
        d.line([cx,cy-s*.1,cx,cy+s*.65],fill=c,width=4*S); d.line([cx-s*.4,cy+s*.7,cx+s*.4,cy+s*.7],fill=c,width=4*S)
        d.line([cx-s*.15,cy-s*.85,cx-s*.02,cy-s*.55,cx-s*.2,cy-s*.35],fill=c,width=3*S)
    elif kind=='paw':
        d.ellipse([cx-s*.5,cy-s*.05,cx+s*.5,cy+s*.75],fill=c)
        for (ox,oy) in [(-.62,-.32),(-.22,-.7),(.22,-.7),(.62,-.32)]: d.ellipse([cx+ox*s-s*.2,cy+oy*s-s*.24,cx+ox*s+s*.2,cy+oy*s+s*.24],fill=c)
    # worn ink: knock out random specks
    if kind!='none':
        k=Image.new('L',(W,H),255); kd=ImageDraw.Draw(k)
        for i in range(260): x=rnd.uniform(0,W); y=rnd.uniform(0,H); r=rnd.uniform(.6,2.2)*S; kd.ellipse([x-r,y-r,x+r,y+r],fill=0)
        m.putalpha(Image.composite(m.split()[3],Image.new('L',(W,H),0),k))
    return Image.alpha_composite(im,m)
def label(im,rnd):
    x0=W*.6; y0=H*.42; w=W*.28; h=H*.34; t=rnd.uniform(-.06,.06)
    lab=Image.new('RGBA',(int(w),int(h)),(0,0,0,0)); ld=ImageDraw.Draw(lab)
    ld.rectangle([0,0,w-1,h-1],fill=(250,246,236,255),outline=(170,150,120,255),width=S)
    for i,yy in enumerate([.2,.38,.56,.74]): ld.line([w*.1,h*yy,w*(.85 if i%2 else .65),h*yy],fill=(110,100,90,200),width=2*S)
    ld.rectangle([w*.68,h*.55,w*.9,h*.88],fill=(60,60,60,220))
    lab=lab.rotate(math.degrees(t),expand=True,resample=Image.BICUBIC)
    sh=Image.new('RGBA',lab.size,(40,20,0,60)); sh.putalpha(lab.split()[3].point(lambda v:v*60//255))
    im.alpha_composite(sh,(int(x0)+2*S,int(y0)+2*S)); im.alpha_composite(lab,(int(x0),int(y0)))
def outline(im):
    P=4*S; big=Image.new('RGBA',(W+2*P,H+2*P),(0,0,0,0)); big.paste(im,(P,P)); im=big
    a=im.split()[3].filter(ImageFilter.MaxFilter(2*P-1)); o=Image.new('RGBA',im.size,(70,42,20,255)); out=Image.new('RGBA',im.size,(0,0,0,0)); out.paste(o,(0,0),a)
    inner=im.split()[3].filter(ImageFilter.MinFilter(2*S+1)); body=Image.new('RGBA',im.size,(0,0,0,0)); body.paste(im,(0,0),inner)
    return Image.alpha_composite(out,body)
for i,kind in enumerate(['fish','up','cup','paw','none']):
    im,ly,rnd=board(100+i); im=tape(im,ly,rnd); im=stamp(im,kind,rnd)
    if kind in ('up','none','fish'): label(im,rnd)
    im=outline(im); im=im.resize((im.size[0]//S,im.size[1]//S),Image.LANCZOS); im.save('%s/box_%s.png'%(OUT,kind))
