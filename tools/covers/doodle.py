import math,random,sys,os
from PIL import Image,ImageDraw,ImageFilter
S=4;W=400*S
INK=(33,28,45)
def newc(bg):
    return Image.new('RGB',(W,W),bg)
class D:
    def __init__(s,bg,seed=1):
        s.im=newc(bg);s.d=ImageDraw.Draw(s.im);random.seed(seed)
    def j(s,a=1.0): return random.uniform(-a,a)*S
    def stroke(s,pts,w=7,col=INK,closed=False):
        p=[(x*S,y*S) for x,y in pts]
        if closed:p=p+[p[0]]
        q=[]
        for (x0,y0),(x1,y1) in zip(p,p[1:]):
            n=max(2,int(math.hypot(x1-x0,y1-y0)/(14*S)))
            for i in range(n):
                t=i/n;q.append((x0+(x1-x0)*t+s.j(.9),y0+(y1-y0)*t+s.j(.9)))
        q.append((p[-1][0]+s.j(.5),p[-1][1]+s.j(.5)))
        for a,b in zip(q,q[1:]):
            ww=(w+random.uniform(-.8,.8))*S
            s.d.line([a,b],fill=col,width=int(ww))
            s.d.ellipse((a[0]-ww/2,a[1]-ww/2,a[0]+ww/2,a[1]+ww/2),fill=col)
        e=q[-1];s.d.ellipse((e[0]-w*S/2,e[1]-w*S/2,e[0]+w*S/2,e[1]+w*S/2),fill=col)
    def poly(s,pts,fill,w=7,off=(5,4),ink=True):
        if fill:
            s.d.polygon([(x*S+off[0]*S,y*S+off[1]*S) for x,y in pts],fill=fill)
        if ink:s.stroke(pts,w,INK,True)
    def blob(s,cx,cy,rx,ry,fill,w=7,n=18,rot=0,wob=.06,off=(5,4)):
        pts=[]
        for i in range(n):
            a=i/n*math.tau;k=1+random.uniform(-wob,wob)
            x=math.cos(a)*rx*k;y=math.sin(a)*ry*k
            pts.append((cx+x*math.cos(rot)-y*math.sin(rot),cy+x*math.sin(rot)+y*math.cos(rot)))
        s.poly(pts,fill,w,off)
    def rect(s,x,y,w_,h,fill,w=7,rot=0,wob=2):
        c=[(-w_/2,-h/2),(w_/2,-h/2),(w_/2,h/2),(-w_/2,h/2)];cx,cy=x+w_/2,y+h/2
        pts=[(cx+a*math.cos(rot)-b*math.sin(rot)+random.uniform(-wob,wob),cy+a*math.sin(rot)+b*math.cos(rot)+random.uniform(-wob,wob)) for a,b in c]
        s.poly(pts,fill,w)
    def dots(s,pts,r=4,col=INK):
        for x,y in pts:s.d.ellipse(((x-r)*S,(y-r)*S,(x+r)*S,(y+r)*S),fill=col)
    def sparkle(s,x,y,r,fill=(255,236,90)):
        pts=[]
        for i in range(8):
            a=i/8*math.tau-math.pi/2;q=r if i%2==0 else r*.38
            pts.append((x+math.cos(a)*q,y+math.sin(a)*q))
        s.poly(pts,fill,5)
    def cat(s,cx,cy,sz=1,fill=(255,128,70),face='happy',tilt=0):
        k=sz
        s.poly([(cx-62*k,cy-30*k),(cx-58*k,cy-92*k),(cx-18*k,cy-52*k)],fill,7)
        s.poly([(cx+62*k,cy-30*k),(cx+58*k,cy-92*k),(cx+18*k,cy-52*k)],fill,7)
        s.poly([(cx-52*k,cy-44*k),(cx-52*k,cy-74*k),(cx-30*k,cy-54*k)],(255,200,190),0,off=(0,0),ink=False)
        s.poly([(cx+52*k,cy-44*k),(cx+52*k,cy-74*k),(cx+30*k,cy-54*k)],(255,200,190),0,off=(0,0),ink=False)
        s.blob(cx,cy,70*k,58*k,fill,7,rot=tilt)
        if face=='happy':
            s.dots([(cx-26*k,cy-8*k),(cx+26*k,cy-8*k)],6*k)
            s.stroke([(cx-10*k,cy+10*k),(cx,cy+18*k),(cx+10*k,cy+10*k)],5)
        elif face=='shock':
            s.blob(cx-26*k,cy-8*k,9*k,11*k,(255,255,255),4,n=10,off=(0,0));s.blob(cx+26*k,cy-8*k,9*k,11*k,(255,255,255),4,n=10,off=(0,0))
            s.dots([(cx-26*k,cy-6*k),(cx+26*k,cy-6*k)],3.5*k);s.blob(cx,cy+22*k,9*k,11*k,(120,40,50),4,n=10,off=(0,0))
        elif face=='cool':
            s.rect(cx-44*k,cy-20*k,88*k,20*k,INK,4);s.stroke([(cx-10*k,cy+14*k),(cx,cy+20*k),(cx+10*k,cy+14*k)],5)
        for sx in (-1,1):
            s.stroke([(cx+sx*70*k,cy+4*k),(cx+sx*96*k,cy-4*k)],4);s.stroke([(cx+sx*70*k,cy+14*k),(cx+sx*96*k,cy+18*k)],4)
        s.poly([(cx-5*k,cy+2*k),(cx+5*k,cy+2*k),(cx,cy+8*k)],(255,150,160),3,off=(0,0))
    def confetti(s,cols,n=26,keep=((0,0,0,0),)):
        for i in range(n):
            x=random.uniform(10,390);y=random.uniform(10,390);c=random.choice(cols);t=random.choice('ox+')
            if t=='o':s.d.ellipse(((x-5)*S,(y-5)*S,(x+5)*S,(y+5)*S),outline=c,width=3*S)
            elif t=='x':s.stroke([(x-5,y-5),(x+5,y+5)],3,c);s.stroke([(x-5,y+5),(x+5,y-5)],3,c)
            else:s.stroke([(x-5,y),(x+5,y)],3,c);s.stroke([(x,y-5),(x,y+5)],3,c)
    def save(s,name):
        o=s.im.resize((400,400),Image.LANCZOS);o.save(os.path.join(os.environ.get('OUT','out'),name+'.jpg'),quality=92)
def bgc(h):return tuple(int(h[i:i+2],16) for i in (1,3,5))
def dig():
    d=D(bgc('#ffb45a'),1);d.confetti([(255,235,200)],30)
    d.blob(200,360,190,90,(150,96,54),8,n=22);d.blob(200,330,120,50,(40,26,20),6,n=16)
    d.cat(200,300,.9,fill=(255,128,70))
    d.poly([(300,110),(330,60),(345,70),(318,125)],(180,180,190),7);d.rect(300,120,22,70,(160,100,50),7,rot=.5)
    d.poly([(60,240),(90,205),(120,240),(90,285)],(80,220,230),6);d.poly([(300,270),(325,240),(350,270),(325,305)],(255,90,150),6)
    d.sparkle(70,200,16);d.sparkle(340,230,14);d.save('dig')
def draw():
    d=D(bgc('#ffe14d'),2);d.confetti([(255,255,255)],26)
    d.stroke([(40,300),(90,230),(140,320),(200,210),(260,330),(320,220),(360,300)],14,(235,70,60))
    d.rect(150,90,34,230,(255,190,40),7,rot=.7);d.poly([(255,215),(280,232),(305,285)],(240,200,160),6)
    d.poly([(300,284),(312,310),(288,300)],INK,4)
    d.rect(120,70,40,32,(255,120,160),7,rot=.7)
    d.cat(110,330,.7,fill=(255,128,70),face='cool');d.save('draw')
def memory():
    d=D(bgc('#2dd4bf'),3);d.confetti([(255,255,255)],20)
    for i,(x,y,r,fl) in enumerate([(50,60,-.12,0),(210,50,.08,1),(60,220,.06,1),(215,215,-.07,0)]):
        d.rect(x,y,130,150,(255,255,255) if fl else (255,90,90),8,rot=r)
        if not fl:
            for k in range(3):d.stroke([(x+22,y+40+k*34),(x+108,y+16+k*34)],4,(255,200,200))
        else:d.sparkle(x+65,y+75,30,(255,150,40)) if i==1 else d.blob(x+65,y+75,28,22,(120,170,255),6)
    d.cat(330,330,.55,fill=(255,128,70),face='shock');d.save('memory')
def wyr():
    d=D(bgc('#ff6b5a'),4)
    d.poly([(205,0),(400,0),(400,400),(165,400)],(70,130,240),0,off=(0,0),ink=False)
    d.stroke([(205,0),(165,400)],9)
    d.blob(95,110,55,55,(255,235,90),7);d.stroke([(70,100),(70,110)],4);d.dots([(78,100),(112,100)],5);d.stroke([(75,125),(95,135),(115,125)],5)
    d.blob(305,110,55,40,(255,255,255),7);d.poly([(270,105),(305,70),(340,105)],(255,150,80),6)
    d.cat(200,300,.95,fill=(255,200,70),face='shock')
    for x,y in [(60,215),(345,215)]:
        d.stroke([(x-26,y-30),(x-24,y-58),(x,y-72),(x+26,y-56),(x+20,y-28),(x,y-6),(x,y+10)],13,INK);d.stroke([(x-26,y-30),(x-24,y-58),(x,y-72),(x+26,y-56),(x+20,y-28),(x,y-6),(x,y+10)],7,(255,255,255));d.dots([(x,y+36)],9,INK);d.dots([(x,y+36)],5,(255,255,255))
    d.save('wyr')
def hand(d,cx,cy,k=1,fill=(255,205,160)):
    P=[(-45,150),(-62,60),(-100,20),(-128,-25),(-112,-42),(-78,-10),(-55,-30),(-52,-115),(-36,-128),(-22,-115),(-18,-40),(-12,-40),(-8,-135),(8,-148),(24,-135),(24,-40),(30,-40),(34,-125),(50,-135),(64,-120),(60,-35),(66,-30),(76,-90),(92,-98),(104,-82),(88,-5),(70,70),(50,150)]
    d.poly([(cx+x*k,cy+y*k) for x,y in P],fill,7)
    d.stroke([(cx-30*k,cy+40*k),(cx+10*k,cy+55*k),(cx+50*k,cy+35*k)],4,(200,140,100))
def nhie():
    d=D(bgc('#a78bfa'),5);d.confetti([(255,255,255)],24)
    hand(d,175,225,1.05)
    d.cat(325,95,.5,fill=(255,128,70),face='shock');d.sparkle(70,90,20);d.sparkle(350,300,14);d.save('nhie')
def ttal():
    d=D(bgc('#4f9dff'),6);d.confetti([(255,255,255)],20)
    for i,(y,ok) in enumerate([(40,1),(140,1),(240,0)]):
        d.blob(190,y+45,150,48,(255,255,255) if ok else (255,235,90),7,n=14,wob=.03)
        d.poly([(120,y+80),(100,y+112),(150,y+88)],(255,255,255) if ok else (255,235,90),7)
        d.stroke([(80,y+40),(100,y+60),(135,y+25)],8,(40,180,90)) if ok else (d.stroke([(80,y+28),(122,y+62)],8,(235,60,60)),d.stroke([(80,y+62),(122,y+28)],8,(235,60,60)))
        d.stroke([(160,y+35),(290,y+35)],6,(150,150,170));d.stroke([(160,y+58),(250,y+58)],6,(150,150,170))
    d.cat(335,330,.55,fill=(255,128,70),face='happy');d.save('ttal')
def rps():
    d=D(bgc('#4ade80'),7);d.confetti([(255,255,255)],20)
    d.poly([(45,170),(38,110),(80,66),(140,58),(185,100),(178,165),(110,182)],(150,155,170),8);d.stroke([(80,110),(110,130),(105,160)],4,(95,98,115));d.stroke([(140,85),(150,115)],4,(95,98,115));d.poly([(60,120),(85,80),(120,76)],(200,204,214),0,off=(0,0),ink=False);d.rect(235,60,100,125,(255,255,255),8,rot=.1);[d.stroke([(255,95+k*26),(315,89+k*26)],5,(150,160,190)) for k in range(3)]
    d.stroke([(110,330),(200,230)],14,(235,235,240));d.stroke([(200,330),(110,230)],14,(235,235,240))
    d.stroke([(110,330),(200,230)],5);d.stroke([(200,330),(110,230)],5);d.blob(120,340,22,22,(255,90,90),7);d.blob(190,340,22,22,(255,90,90),7)
    d.cat(310,320,.6,fill=(255,128,70),face='cool');d.save('rps')
def bball():
    d=D(bgc('#ff9e3d'),8);d.confetti([(255,230,180)],22)
    d.rect(205,50,150,110,(255,255,255),8);d.rect(245,90,70,50,(255,255,255),6)
    d.stroke([(245,140),(315,140)],10,(255,80,60));[d.stroke([(250+k*12,148),(256+k*9,215)],4) for k in range(6)]
    d.stroke([(280,160),(280,380)],12,(90,90,110))
    d.stroke([(110,300),(150,180),(210,120)],6,(255,255,255))
    d.blob(120,160,48,48,(255,130,40),8);d.stroke([(72,160),(168,160)],5);d.stroke([(120,112),(120,208)],5)
    d.cat(90,330,.8,fill=(120,190,255),face='cool');d.d.rectangle((0,380*S,W,W),fill=(200,130,60));d.save('bball')
def wiz():
    d=D(bgc('#7c3aed'),9)
    for x,y,r in [(60,70,22),(340,60,16),(350,220,20),(50,230,14),(190,40,12)]:d.sparkle(x,y,r)
    d.cat(200,315,.95,fill=(200,200,215),face='happy')
    d.poly([(118,252),(200,70),(288,252)],(109,78,220),8);d.blob(203,255,100,18,(109,78,220),8,n=16)
    d.sparkle(200,150,24,(255,236,90));d.stroke([(280,370),(350,260)],9,(190,130,70));d.sparkle(355,250,28,(255,236,90));d.save('wiz')
def heli():
    d=D(bgc('#6dd3ff'),10)
    d.blob(80,70,55,26,(255,255,255),7,n=14);d.blob(320,110,60,28,(255,255,255),7,n=14)
    d.blob(190,215,100,60,(90,200,110),8);d.poly([(270,200),(380,185),(380,205),(275,235)],(90,200,110),8)
    d.stroke([(190,150),(190,110)],7);d.stroke([(50,105),(330,100)],10)
    d.blob(160,205,42,32,(190,235,255),6,n=12);d.stroke([(110,285),(280,290)],7);d.stroke([(140,262),(140,285)],5);d.stroke([(250,262),(250,288)],5)
    d.cat(160,208,.28,fill=(255,128,70));d.sparkle(350,300,18,(255,255,255));d.save('heli')
def dodge():
    d=D(bgc('#2fb6d9'),11);d.confetti([(255,255,255)],10)
    d.d.rectangle((0,340*S,W,W),fill=(240,205,120))
    d.blob(190,200,95,52,(255,215,60),8);d.rect(160,125,60,40,(255,215,60),7);d.stroke([(190,125),(190,100),(215,100)],6)
    d.blob(205,200,28,28,(190,235,255),6);d.cat(205,203,.18,fill=(255,128,70))
    d.poly([(95,200),(55,175),(60,225)],(255,215,60),7)
    d.blob(320,100,52,46,(255,150,70),8);[d.stroke([(320+math.cos(a)*50,100+math.sin(a)*44),(320+math.cos(a)*68,100+math.sin(a)*60)],5) for a in [i/10*math.tau for i in range(10)]]
    d.dots([(305,92),(335,92)],5);d.stroke([(305,115),(320,108),(335,115)],4)
    d.stroke([(60,380),(50,320),(70,290)],8,(60,190,110));d.stroke([(350,380),(360,300)],8,(60,190,110))
    for x,y in [(120,110),(140,80),(110,60)]:d.d.ellipse(((x-9)*S,(y-9)*S,(x+9)*S,(y+9)*S),outline=(255,255,255),width=3*S)
    d.save('dodge')
def tower():
    d=D(bgc('#8ad0ff'),12);d.blob(60,60,40,26,(255,255,255),7,n=14);d.blob(330,130,50,28,(255,255,255),7,n=14)
    for x,y,w in [(40,330,150),(210,250,140),(80,150,130),(240,80,120)]:
        d.rect(x,y,w,26,(120,200,90),7);d.d.rectangle(((x+6)*S,(y+16)*S,(x+w-6)*S,(y+34)*S),fill=(165,110,60))
    d.stroke([(120,330),(120,300)],5);d.cat(150,265,.62,fill=(255,128,70),face='happy');d.sparkle(300,180,16);d.blob(285,60,14,14,(255,225,60),5)
    d.save('tower')
def roof():
    d=D(bgc('#ff7a5a'),13);d.blob(320,90,44,44,(255,245,190),7)
    d.rect(-10,250,170,200,(95,70,150),8);d.rect(190,200,130,260,(70,55,130),8);d.rect(330,270,100,200,(95,70,150),8)
    for x,y in [(30,290),(100,290),(30,350),(100,350),(215,240),(265,240),(215,310),(265,310)]:d.rect(x,y,30,36,(255,225,110),5)
    d.cat(100,215,.52,fill=(255,128,70),tilt=.1);d.blob(240,120,26,12,(60,200,230),5);d.sparkle(60,90,14);d.save('roof')
def stack():
    d=D(bgc('#ffd23f'),14);d.confetti([(255,255,255)],16)
    for i,(x,w,y) in enumerate([(70,260,300),(95,220,215),(120,170,140)]):
        d.rect(x,y,w,82,(215,160,95),8,rot=(i-1)*.03)
        d.stroke([(x+w/2,y+4),(x+w/2,y+78)],6,(240,215,160));d.stroke([(x+16,y+55),(x+60,y+55)],5)
    d.cat(210,100,.52,fill=(255,128,70),face='shock');d.d.rectangle((0,382*S,W,W),fill=(90,170,100));d.save('stack')
def rooms():
    d=D(bgc('#fb7185'),15);d.confetti([(255,255,255)],20)
    d.rect(40,250,320,100,(120,80,170),8);d.rect(40,210,320,60,(150,105,200),8)
    d.cat(110,210,.62,fill=(255,128,70));d.cat(200,205,.62,fill=(120,190,255),face='cool');d.cat(290,210,.62,fill=(255,225,90),face='shock')
    d.save('rooms')
for n in (sys.argv[1:] or ['dig','draw','memory','wyr','nhie','ttal','rps','bball','wiz','heli','dodge','tower','roof','stack','rooms']):
    try:globals()[n]()
    except Exception as e:print('ERR',n,e)
