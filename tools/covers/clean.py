import math
from PIL import Image,ImageDraw,ImageFilter,ImageChops
S=4;W=400*S
def lay():return Image.new('RGBA',(W,W),(0,0,0,0))
def comp(bg,layers,shadow=(0.25,14,10,(40,50,80))):
    base=Image.new('RGBA',(W,W),bg+(255,))
    for L in layers:
        a=L.split()[3]
        if shadow:
            op,bl,off,col=shadow
            sh=ImageChops.offset(a,0,off*S).filter(ImageFilter.GaussianBlur(bl*S))
            base=Image.composite(Image.new('RGBA',(W,W),col+(255,)),base,sh.point(lambda v:int(v*op)))
        base=Image.alpha_composite(base,L)
    return base.convert('RGB').resize((400,400),Image.LANCZOS)
def shift(L,dx,dy):
    o=lay();o.paste(L,(dx,dy));return o
def rot(L,deg,c=(W//2,W//2)):return L.rotate(deg,center=c,resample=Image.BICUBIC)
def hoops():
    L=lay();d=ImageDraw.Draw(L);cx,cy,r=200*S,205*S,135*S
    d.ellipse((cx-r,cy-r,cx+r,cy+r),fill=(242,107,58))
    seam=(190,72,32);w=7*S
    d.line((cx-r,cy,cx+r,cy),fill=seam,width=w);d.line((cx,cy-r,cx,cy+r),fill=seam,width=w)
    d.arc((cx-r*1.55,cy-r*1.0,cx-r*0.3,cy+r*1.0),-62,62,fill=seam,width=w)
    d.arc((cx+r*0.3,cy-r*1.0,cx+r*1.55,cy+r*1.0),118,242,fill=seam,width=w)
    m=Image.new('L',(W,W),0);ImageDraw.Draw(m).ellipse((cx-r,cy-r,cx+r,cy+r),fill=255)
    L.putalpha(ImageChops.multiply(L.split()[3],m))
    hl=lay();ImageDraw.Draw(hl).ellipse((cx-r*0.78,cy-r*0.86,cx-r*0.2,cy-r*0.34),fill=(255,255,255,38));hl=hl.filter(ImageFilter.GaussianBlur(10*S))
    hl.putalpha(ImageChops.multiply(hl.split()[3],m));L=Image.alpha_composite(L,hl)
    return comp((216,228,241),[L],(0.28,16,14,(30,50,90)))
def memory():
    L=lay();d=ImageDraw.Draw(L);w,h=190*S,270*S;x0,y0=(W-w)//2,(W-h)//2
    d.rounded_rectangle((x0,y0,x0+w,y0+h),radius=22*S,fill=(37,55,90))
    d.rounded_rectangle((x0+14*S,y0+14*S,x0+w-14*S,y0+h-14*S),radius=14*S,outline=(120,150,200),width=3*S)
    cx,cy=W//2,W//2;q=62*S
    d.polygon([(cx,cy-q),(cx+q*.62,cy),(cx,cy+q),(cx-q*.62,cy)],fill=(238,184,72))
    d.polygon([(cx,cy-q*.45),(cx+q*.28,cy),(cx,cy+q*.45),(cx-q*.28,cy)],fill=(37,55,90))
    L=rot(L,-9)
    return comp((221,235,227),[L],(0.30,16,14,(30,60,50)))
def dig():
    mound=lay();d=ImageDraw.Draw(mound)
    d.pieslice((60*S,250*S,340*S,420*S),180,360,fill=(139,106,85))
    d.rectangle((60*S,335*S,340*S,355*S),fill=(139,106,85))
    sh=lay();s=ImageDraw.Draw(sh)
    s.rounded_rectangle((192*S,60*S,208*S,290*S),radius=8*S,fill=(197,138,82))
    s.rounded_rectangle((172*S,48*S,228*S,72*S),radius=12*S,fill=(197,138,82))
    s.polygon([(158*S,200*S),(242*S,200*S),(232*S,270*S),(200*S,302*S),(168*S,270*S)],fill=(154,167,181))
    s.polygon([(178*S,206*S),(200*S,206*S),(200*S,292*S),(180*S,266*S)],fill=(190,201,212))
    sh=shift(rot(sh,14,(200*S,330*S)),0,0)
    return comp((243,217,207),[sh,mound],(0.26,14,12,(80,40,30)))
def D_(L):return ImageDraw.Draw(L)
def P(L,pts,fill):D_(L).polygon([(x*S,y*S) for x,y in pts],fill=fill)
def RR(L,x0,y0,x1,y1,r,fill):D_(L).rounded_rectangle((x0*S,y0*S,x1*S,y1*S),radius=r*S,fill=fill)
def EL(L,x0,y0,x1,y1,fill):D_(L).ellipse((x0*S,y0*S,x1*S,y1*S),fill=fill)
def LN(L,pts,fill,w):D_(L).line([(x*S,y*S) for x,y in pts],fill=fill,width=int(w*S),joint='curve')
def draw():
    L=lay();RR(L,176,70,224,300,6,(247,201,64))
    P(L,[(176,300),(224,300),(200,350)],(238,206,160));P(L,[(193,334),(207,334),(200,350)],(60,50,60))
    RR(L,176,48,224,92,8,(240,130,150));RR(L,176,88,224,102,0,(190,196,204))
    LN(L,[(200,80),(200,296)],(224,170,40),5)
    L=rot(L,32);return comp((230,225,242),[L],(0.26,14,12,(60,50,90)))
def wyr():
    a=lay();EL(a,70,120,250,300,(226,72,72));b=lay();EL(b,150,100,330,280,(60,110,225))
    return comp((236,232,238),[a,b],(0.26,14,12,(50,50,80)))
def nhie():
    L=lay();RR(L,110,40,290,360,10,(120,84,60));EL(L,110,30,290,150,(120,84,60))
    L2=lay();P(L2,[(110,90),(290,90),(290,360),(110,360)],(250,206,90))
    m=lay();RR(m,110,40,290,360,10,(255,255,255,255));EL(m,110,30,290,150,(255,255,255,255))
    L2.putalpha(ImageChops.multiply(L2.split()[3],m.split()[3]))
    door=lay();P(door,[(120,60),(215,85),(215,350),(120,345)],(181,128,86))
    EL(door,190,205,203,218,(240,210,130))
    return comp((228,238,235),[L,L2,door],(0.25,14,12,(50,60,60)))
def ttal():
    a=lay();RR(a,60,70,300,230,34,(54,160,150));P(a,[(110,225),(100,290),(170,228)],(54,160,150))
    LN(a,[(120,150),(158,185),(235,112)],(255,255,255),16)
    b=lay();RR(b,200,210,350,310,26,(240,112,96));P(b,[(300,305),(320,350),(280,308)],(240,112,96))
    LN(b,[(250,238),(300,282)],(255,255,255),11);LN(b,[(300,238),(250,282)],(255,255,255),11)
    return comp((235,238,224),[a,b],(0.26,14,12,(40,60,50)))
def rps():
    p=lay();RR(p,200,70,330,230,10,(255,255,255))
    for i in range(3):LN(p,[(222,110+i*34),(308,110+i*34)],(190,198,214),6)
    p=rot(p,10)
    r=lay();P(r,[(60,280),(70,200),(130,150),(210,160),(262,220),(250,290),(160,320)],(150,158,170))
    P(r,[(80,200),(130,160),(190,170),(120,215)],(184,192,203))
    r=r.filter(ImageFilter.GaussianBlur(1.2*S))
    return comp((226,238,226),[p,r],(0.26,14,12,(40,60,40)))
def wiz():
    L=lay();EL(L,70,285,330,345,(96,68,190));P(L,[(110,300),(160,110),(200,40),(250,120),(290,300)],(96,68,190))
    LN(L,[(110,300),(290,300)],(240,190,70),10)
    P(L,[(200,150),(210,175),(236,178),(216,194),(224,220),(200,206),(176,220),(184,194),(164,178),(190,175)],(250,206,90))
    return comp((233,229,244),[L],(0.26,14,12,(60,40,100)))
def heli():
    L=lay();EL(L,80,160,280,260,(40,150,160));P(L,[(260,190),(380,175),(380,200),(262,230)],(40,150,160))
    P(L,[(360,160),(385,160),(385,215),(365,205)],(30,120,130))
    RR(L,170,135,200,162,4,(90,100,110));LN(L,[(60,125),(310,125)],(90,100,110),8);LN(L,[(185,128),(185,162)],(90,100,110),8)
    EL(L,110,172,190,230,(190,230,240));LN(L,[(110,285),(270,285)],(90,100,110),8);LN(L,[(150,262),(150,285)],(90,100,110),6);LN(L,[(230,262),(230,285)],(90,100,110),6)
    return comp((222,236,246),[L],(0.26,14,12,(40,60,90)))
def dodge():
    L=lay();EL(L,60,150,300,270,(246,196,50));RR(L,160,100,220,160,8,(246,196,50));LN(L,[(190,100),(190,70),(225,70)],(246,196,50),9)
    EL(L,160,185,215,240,(190,230,240));P(L,[(70,210),(25,170),(30,250)],(222,170,30))
    L=shift(L,40*S,0);return comp((218,240,244),[L],(0.26,14,12,(30,70,90)))
def tower():
    L=lay();RR(L,60,290,340,340,12,(110,190,110));RR(L,60,325,340,365,12,(160,110,70))
    EL(L,160,120,240,200,(246,196,50));EL(L,176,136,224,184,(255,226,120))
    return comp((218,234,247),[L],(0.26,14,12,(30,60,90)))
def roof():
    L=lay();RR(L,100,70,300,350,8,(54,70,104))
    for r in range(5):
        for c in range(3):RR(L,128+c*58,100+r*50,160+c*58,128+r*50,4,(250,210,100) if (r+c)%3 else (110,126,160))
    return comp((245,222,214),[L],(0.28,14,12,(80,50,40)))
def stack():
    L=lay()
    for (x,y,w,h,c) in [(60,270,280,80,(196,150,96)),(100,190,200,80,(210,164,108)),(140,110,120,80,(222,178,122))]:
        RR(L,x,y,x+w,y+h,6,c);RR(L,x+w/2-12,y,x+w/2+12,y+h,0,(236,206,160))
    return comp((246,238,200),[L],(0.26,14,12,(80,60,30)))
def rooms():
    L=lay();RR(L,70,170,330,300,40,(156,96,200));RR(L,100,110,300,210,30,(180,126,220));RR(L,50,200,100,310,22,(130,76,176));RR(L,300,200,350,310,22,(130,76,176))
    RR(L,100,300,115,330,4,(90,60,110));RR(L,285,300,300,330,4,(90,60,110))
    return comp((247,228,232),[L],(0.26,14,12,(80,40,80)))
import os
OUT=os.environ.get('OUT','out');os.makedirs(OUT,exist_ok=True)
fn={'dig':dig,'draw':draw,'memory':memory,'wyr':wyr,'nhie':nhie,'ttal':ttal,'rps':rps,'bball':hoops,'wiz':wiz,'heli':heli,'dodge':dodge,'tower':tower,'roof':roof,'stack':stack,'rooms':rooms}
for n,f in fn.items():f().save(os.path.join(OUT,n+'.jpg'),quality=93)
