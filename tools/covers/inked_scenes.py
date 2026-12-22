import math,random,os
from PIL import Image,ImageDraw,ImageFilter,ImageChops
S=4;W=400*S
INK=(36,22,58)
R=random.Random(7)
def lay():return Image.new('RGBA',(W,W),(0,0,0,0))
def dark(c,k=.74):return tuple(int(v*k) for v in c)
def comp(bg,layers,sh=(7,8),shcol=None):
    base=Image.new('RGBA',(W,W),bg+(255,));shcol=shcol or dark(bg)
    for L in layers:
        if isinstance(L,tuple):L,doshadow=L
        else:doshadow=True
        if doshadow:
            a=Image.new('L',(W,W),0);a.paste(L.split()[3],(int(sh[0]*S),int(sh[1]*S)))
            base=Image.composite(Image.new('RGBA',(W,W),shcol+(255,)),base,a)
        base=Image.alpha_composite(base,L)
    return base.convert('RGB').resize((400,400),Image.LANCZOS)
def jit(pts,j):return [(x+R.uniform(-j,j),y+R.uniform(-j,j)) for x,y in pts]
def inkpoly(L,pts,fill=None,w=5,j=1.0,closed=True):
    pts=jit(pts,j);d=ImageDraw.Draw(L);P=[(x*S,y*S) for x,y in pts]
    if fill:d.polygon(P,fill=fill)
    if w<=0:return
    if closed:P=P+[P[0]]
    for a,b in zip(P,P[1:]):
        ww=int((w+R.uniform(-.7,.7))*S);d.line([a,b],fill=INK,width=ww)
        d.ellipse((a[0]-ww/2,a[1]-ww/2,a[0]+ww/2,a[1]+ww/2),fill=INK)
def ell(L,cx,cy,rx,ry,fill,w=5,rot=0,n=34):
    pts=[]
    for i in range(n):
        a=i/n*math.tau;k=1+R.uniform(-.025,.025);x=math.cos(a)*rx*k;y=math.sin(a)*ry*k
        pts.append((cx+x*math.cos(rot)-y*math.sin(rot),cy+x*math.sin(rot)+y*math.cos(rot)))
    inkpoly(L,pts,fill,w,.4)
def rr(L,x0,y0,x1,y1,r,fill,w=5,rot=0):
    pts=[]
    for (cx,cy,a0) in [(x1-r,y0+r,-90),(x1-r,y1-r,0),(x0+r,y1-r,90),(x0+r,y0+r,180)]:
        for t in range(6):
            a=math.radians(a0+t*18);pts.append((cx+math.cos(a)*r,cy+math.sin(a)*r))
    if rot:
        mx,my=(x0+x1)/2,(y0+y1)/2;c,s=math.cos(rot),math.sin(rot)
        pts=[(mx+(x-mx)*c-(y-my)*s,my+(x-mx)*s+(y-my)*c) for x,y in pts]
    inkpoly(L,pts,fill,w,.5)
def poly(L,pts,fill,w=5,j=.8):inkpoly(L,pts,fill,w,j)
def line(L,pts,col,w):
    d=ImageDraw.Draw(L);P=[(x*S,y*S) for x,y in jit(pts,.5)]
    d.line(P,fill=col,width=int(w*S),joint='curve')
    for p in (P[0],P[-1]):d.ellipse((p[0]-w*S/2,p[1]-w*S/2,p[0]+w*S/2,p[1]+w*S/2),fill=col)
def inkline(L,pts,col,w):
    line(L,pts,INK,w+6);line(L,pts,col,w)
def sprite(name,cx,cy,h,deg=0,flip=False):
    im=Image.open(os.path.join(os.environ['SPR'],name+'.png')).convert('RGBA');im=im.crop(im.getbbox())
    if flip:im=im.transpose(Image.FLIP_LEFT_RIGHT)
    sc=h*S/im.height;im=im.resize((int(im.width*sc),int(im.height*sc)),Image.LANCZOS)
    im=im.rotate(deg,expand=True,resample=Image.BICUBIC)
    L=lay();L.paste(im,(int(cx*S-im.width/2),int(cy*S-im.height/2)),im);return L
def star(L,x,y,r,fill,w=4,rot=0):
    pts=[]
    for i in range(10):
        a=rot+i/10*math.tau-math.pi/2;q=r if i%2==0 else r*.45;pts.append((x+math.cos(a)*q,y+math.sin(a)*q))
    poly(L,pts,fill,w,.5)
def sc_dig():
    bg=(238,150,86)
    back=lay();poly(back,[(0,230),(90,190),(210,215),(330,175),(400,205),(400,400),(0,400)],(214,112,68),5)
    ground=lay();poly(ground,[(-10,300),(140,282),(300,300),(410,272),(410,410),(-10,410)],(150,86,56),5)
    mound=lay();pts=[(230+math.cos(math.radians(a))*110,336+math.sin(math.radians(a))*90) for a in range(180,361,12)];poly(mound,[(120,340)]+pts[1:-1]+[(340,340)],(112,70,52),5)
    hole=lay();ell(hole,150,352,62,16,(44,24,34),5)
    gem1=lay();poly(gem1,[(262,284),(286,250),(314,284),(288,328)],(60,190,186),5);poly(gem1,[(262,284),(286,250),(300,284)],(140,232,226),3)
    gem2=lay();poly(gem2,[(318,296),(336,270),(358,296),(338,326)],(240,92,140),5)
    sh=lay();line(sh,[(236,60),(176,330)],INK,20);line(sh,[(236,60),(176,330)],(206,150,84),11)
    rr(sh,214,42,262,64,9,(206,150,84),5,rot=.26)
    poly(sh,[(148,318),(204,328),(196,372),(174,384),(152,360)],(176,190,206),5)
    cat=sprite('cat-classic',90,290,170,-6)
    rocks=lay();poly(rocks,[(350,372),(372,356),(396,372),(388,396),(358,398)],(176,150,130),4)
    return comp(bg,[back,ground,mound,hole,gem1,gem2,cat,sh,rocks])
def sc_draw():
    bg=(252,196,60)
    sun=lay();ell(sun,330,70,46,46,(252,226,120),5)
    pen=lay()
    poly(pen,[(300,10),(340,40),(120,330),(80,300)],(70,150,230),5);poly(pen,[(120,330),(80,300),(46,376)],(240,206,164),5);poly(pen,[(60,350),(80,300),(100,330)],INK,3)
    poly(pen,[(300,10),(340,40),(356,22),(322,-14)],(240,110,150),5);poly(pen,[(296,18),(336,48)],(190,198,210),5)
    zig=lay();inkline(zig,[(30,250),(110,170),(170,250),(250,150),(320,230),(380,140)],(228,60,56),12)
    cat=sprite('cat-classic',300,330,150,8,True)
    return comp(bg,[sun,zig,pen,cat])
def sc_wyr():
    bg=(236,80,70)
    r=lay();poly(r,[(214,-10),(410,-10),(410,410),(150,410)],(44,106,226),0,0)
    sep=lay();line(sep,[(214,-10),(150,410)],INK,10)
    a=lay();ell(a,36,110,92,92,(250,70,60),6)
    b=lay();ell(b,372,100,92,92,(40,150,250),6)
    cat=sprite('cat-classic',190,320,230,-4)
    return comp(bg,[r,sep,a,b,cat])
def sc_nhie():
    bg=(30,126,140)
    stripes=lay()
    for x in range(-20,420,60):poly(stripes,[(x,-10),(x+30,-10),(x+30,410),(x,410)],(36,138,152),0,0)
    floor=lay();poly(floor,[(-10,330),(410,330),(410,410),(-10,410)],(66,50,70),5)
    frame=lay();rr(frame,40,20,300,350,12,(150,92,60),6)
    light=lay();poly(light,[(58,38),(282,38),(282,350),(58,350)],(252,214,90),0,0)
    spill=lay();poly(spill,[(58,350),(282,350),(400,410),(0,410)],(252,226,130),0,0)
    door=lay();poly(door,[(58,38),(120,54),(120,338),(58,350)],(190,126,80),5);ell(door,104,200,7,7,(250,220,140),3)
    mat=lay();rr(mat,100,352,250,372,6,(226,90,70),5)
    cat=sprite('cat-ninja',215,270,190,5)
    return comp(bg,[stripes,floor,frame,light,spill,mat,cat,door])
def sc_ttal():
    bg=(70,130,232)
    a=lay();rr(a,-30,20,260,190,36,(60,200,150),6);poly(a,[(120,186),(96,246),(170,190)],(60,200,150),6);inkline(a,[(70,100),(112,142),(200,60)],(255,255,255),20)
    b=lay();rr(b,180,150,430,300,34,(244,96,86),6);poly(b,[(330,296),(364,350),(290,300)],(244,96,86),6);inkline(b,[(260,190),(340,260)],(255,255,255),16);inkline(b,[(340,190),(260,260)],(255,255,255),16)
    q=lay();star(q,60,290,22,(252,200,60),4,.3);star(q,370,60,16,(252,200,60),4,.6)
    cat=sprite('cat-classic',90,350,150,-6)
    return comp(bg,[q,a,b,cat])
def sc_rps():
    bg=(96,190,116)
    floor=lay();poly(floor,[(-10,300),(410,300),(410,410),(-10,410)],(70,160,92),5)
    rock=lay();poly(rock,[(-20,330),(-10,230),(60,170),(150,176),(200,250),(190,336),(110,356)],(158,166,182),6);poly(rock,[(10,232),(60,184),(110,188),(60,240)],(204,212,224),0,.3);line(rock,[(120,236),(140,270),(120,300)],INK,3)
    pap=lay();rr(pap,196,120,326,300,8,(252,252,254),6,rot=.14)
    for i in range(3):line(pap,[(230+i*6,170+i*34),(300+i*6,186+i*34)],(150,170,210),5)
    sc=lay();inkline(sc,[(340,396),(390,250)],(214,220,230),11);inkline(sc,[(392,396),(340,250)],(214,220,230),11);ell(sc,326,392,26,26,(246,70,64),6);ell(sc,404,392,26,26,(246,70,64),6)
    cat=sprite('cat-cool',90,134,130,-8)
    return comp(bg,[floor,rock,pap,sc,cat])
def sc_heli():
    bg=(110,194,244)
    cl=lay();ell(cl,70,330,76,26,(255,255,255),5);ell(cl,330,60,62,22,(255,255,255),5)
    h=lay();ell(h,170,210,150,86,(248,190,60),6);poly(h,[(290,186),(420,160),(424,196),(292,240)],(248,190,60),6);poly(h,[(396,128),(430,128),(430,214),(400,200)],(230,150,40),6)
    rr(h,150,108,196,132,5,(120,128,146),5);line(h,[(10,100),(330,96)],INK,12);line(h,[(10,100),(330,96)],(150,158,176),6);line(h,[(172,104),(172,126)],INK,8)
    line(h,[(60,330),(290,334)],INK,12);line(h,[(60,330),(290,334)],(120,128,146),6);line(h,[(110,286),(110,330)],INK,9);line(h,[(240,290),(240,333)],INK,9)
    win=lay();ell(win,120,206,70,56,(190,232,246),6)
    cat=sprite('cat-classic',120,208,104,0)
    m=Image.new('L',(W,W),0);ImageDraw.Draw(m).ellipse((60*S,152*S,180*S,260*S),fill=255);cat.putalpha(ImageChops.multiply(cat.split()[3],m))
    return comp(bg,[cl,h,win,cat])
def sc_dodge():
    bg=(30,134,180)
    rays=lay()
    for x in (40,150,260,370):poly(rays,[(x,-10),(x+50,-10),(x+10,410),(x-90,410)],(42,148,194),0,0)
    sand=lay();poly(sand,[(-10,356),(110,340),(240,358),(410,336),(410,410),(-10,410)],(236,204,140),5)
    weed=lay();inkline(weed,[(40,370),(30,330),(52,300)],(60,190,110),9);inkline(weed,[(360,368),(372,320),(352,290)],(60,190,110),9)
    rk=lay();poly(rk,[(290,10),(346,0),(386,44),(362,96),(300,88)],(160,166,182),5);poly(rk,[(60,-10),(124,0),(136,50),(92,76),(50,40)],(160,166,182),5)
    bub=lay()
    for (x,y,r_) in [(310,230,12),(332,196,8),(350,150,14)]:ell(bub,x,y,r_,r_,(190,236,250),4)
    sub=sprite('sub',180,240,220,7)
    return comp(bg,[rays,sand,weed,rk,bub,sub])
def sc_tower():
    bg=(96,176,244)
    cl=lay();ell(cl,60,70,60,22,(255,255,255),5);ell(cl,330,150,56,20,(255,255,255),5)
    pl=lay()
    for (x,y,w) in [(-20,340,190),(260,260,170),(70,190,110)]:
        poly(pl,[(x,y),(x+w,y+4),(x+w-4,y+44),(x+4,y+42)],(150,98,62),5);poly(pl,[(x,y),(x+w,y+4),(x+w,y+20),(x,y+18)],(96,196,100),5)
    coin=lay();ell(coin,330,170,34,34,(252,200,60),5);ell(coin,330,170,17,17,(255,232,130),4)
    cat=sprite('cat-classic',160,150,150,14,True)
    tr=lay()
    for (x,y) in [(110,250),(94,282)]:line(tr,[(x,y),(x-14,y+26)],(255,255,255),4)
    return comp(bg,[cl,pl,coin,tr,cat])
def sc_roof():
    bg=(240,120,96)
    band=lay();poly(band,[(-10,160),(410,120),(410,260),(-10,260)],(248,160,110),0,0)
    moon=lay();ell(moon,320,50,64,64,(255,240,200),5)
    b1=lay();rr(b1,-30,220,150,430,6,(60,52,110),6)
    b2=lay();rr(b2,230,150,420,430,6,(86,70,138),6)
    wins=lay()
    for r_ in range(4):
        for c_ in range(2):rr(wins,-10+c_*58,244+r_*48,24+c_*58,274+r_*48,3,(252,214,100) if (r_+c_)%2 else (120,112,170),4)
    for r_ in range(5):
        for c_ in range(3):rr(wins,246+c_*56,174+r_*48,280+c_*56,204+r_*48,3,(252,214,100) if (r_*2+c_)%3 else (120,112,170),4)
    cat=sprite('cat-ninja',190,160,150,-20)
    lines=lay();line(lines,[(120,190),(150,210)],(255,255,255),4);line(lines,[(110,160),(145,180)],(255,255,255),4)
    return comp(bg,[band,moon,b1,b2,wins,lines,cat])
def sc_stack():
    bg=(250,200,72)
    gr=lay();poly(gr,[(-10,354),(410,354),(410,410),(-10,410)],(90,170,100),5)
    L=lay()
    for (x,y,w,h,c_,rt) in [(40,276,250,80,(196,142,86),0),(70,200,200,78,(214,158,100),-.04),(104,128,150,74,(226,172,112),.05)]:
        rr(L,x,y,x+w,y+h,6,c_,6,rot=rt);line(L,[(x+w/2-4,y+6),(x+w/2-4,y+h-6)],(240,214,160),12)
    fall=lay();rr(fall,300,120,380,190,6,(206,150,92),6,rot=.5);line(fall,[(330,130),(352,176)],(240,214,160),9)
    mv=lay()
    for y in (80,100,120):line(mv,[(322,y),(334,y+16)],(255,255,255),4)
    cat=sprite('cat-classic',180,70,120,10)
    return comp(bg,[gr,L,fall,mv,cat])
def sc_rooms():
    bg=(232,96,138)
    wall=lay();poly(wall,[(-10,-10),(410,-10),(410,270),(-10,270)],(222,84,128),0,0)
    frame=lay();rr(frame,300,30,380,110,6,(250,222,120),6);star(frame,340,70,22,(236,70,56),4,0)
    cs=[sprite('cat-classic',90,210,150,-6),sprite('cat-cool',200,190,120,4),sprite('cat-king',310,205,136,8)]
    sofa=lay();rr(sofa,20,250,380,350,34,(140,82,196),6);rr(sofa,-10,220,70,360,26,(114,62,170),6);rr(sofa,330,220,410,360,26,(114,62,170),6)
    cush=lay();rr(cush,130,262,250,330,16,(250,190,70),5)
    floor=lay();poly(floor,[(-10,356),(410,356),(410,410),(-10,410)],(164,52,92),5)
    return comp(bg,[wall,frame,floor]+cs+[sofa,cush])
def sc_hoops():
    bg=(56,104,204)
    wall=lay();poly(wall,[(-20,-20),(420,-20),(420,250),(-20,250)],(48,92,186),0,0)
    floor=lay();poly(floor,[(-20,262),(420,262),(420,420),(-20,420)],(226,148,76),5)
    for x in range(-40,440,70):line(floor,[(x,262),(x-60,420)],(196,112,56),4)
    line(floor,[(0,262),(400,262)],INK,6)
    pole=lay();rr(pole,330,150,350,300,4,(150,160,186),5)
    board=lay();rr(board,230,20,400,140,12,(248,246,250),6);rr(board,290,64,350,108,4,(236,70,56),5)
    net=lay()
    for i in range(6):line(net,[(272+i*10,118),(278+i*7,172)],(252,252,252),3)
    line(net,[(274,140),(334,140)],(252,252,252),3)
    rim=lay();ell(rim,300,114,48,11,(236,70,56),5)
    ball=lay();ell(ball,208,92,40,40,(244,128,40),5)
    line(ball,[(168,92),(248,92)],INK,4);line(ball,[(208,52),(208,132)],INK,4);line(ball,[(180,64),(196,92),(180,120)],INK,3)
    cat=sprite('cat-classic',110,310,210,-16)
    streak=lay()
    for y in (170,200,230):line(streak,[(168-y/6,y),(140-y/6,y+14)],(255,255,255),4)
    return comp(bg,[wall,floor,pole,board,net,rim,streak,cat,ball])
def sc_wiz():
    bg=(104,70,196)
    rays=lay()
    for i in range(14):
        a0=i/14*math.tau;a1=a0+math.tau/28
        P=[(200,300),(200+math.cos(a0)*600,300+math.sin(a0)*600),(200+math.cos(a1)*600,300+math.sin(a1)*600)];ImageDraw.Draw(rays).polygon([(x*S,y*S) for x,y in P],fill=(122,88,214,255))
    st=lay()
    for (x,y,r_,rt) in [(60,70,26,.2),(340,60,18,.5),(322,170,12,.1),(36,190,12,.4),(110,30,12,.3),(372,258,20,.6)]:star(st,x,y,r_,(252,200,60),4,rt)
    cat=sprite('cat-wizard',170,290,300,8)
    wand=lay();line(wand,[(300,360),(350,250)],INK,16);line(wand,[(300,360),(350,250)],(250,236,210),8);star(wand,356,238,24,(252,200,60),4,.3)
    sp=lay()
    for (x,y,r_) in [(300,200,8),(340,190,6),(378,214,9),(318,150,6)]:ell(sp,x,y,r_,r_,(244,114,160),3)
    return comp(bg,[(rays,False),st,cat,wand,sp])
def sc_mem():
    bg=(40,164,138)
    dots=lay()
    for x in range(10,420,46):
        for y in range(10,420,46):ImageDraw.Draw(dots).ellipse(((x-2)*S,(y-2)*S,(x+2)*S,(y+2)*S),fill=(52,178,150,255))
    def card(cx,cy,rot,face,w=118,h=168):
        L=lay();rr(L,cx-w/2,cy-h/2,cx+w/2,cy+h/2,12,(250,248,252) if face else (44,48,128),5,rot=rot)
        pts=lambda ps:[(cx+(x*math.cos(rot)-y*math.sin(rot)),cy+(x*math.sin(rot)+y*math.cos(rot))) for x,y in ps]
        if face:star(L,cx+4*math.cos(rot),cy+4*math.sin(rot),44,(252,200,60),4,rot)
        else:poly(L,pts([(0,-40),(26,0),(0,40),(-26,0)]),(250,190,70),4)
        return L
    cat=sprite('cat-classic',300,385,200,-14)
    cards=[card(90,250,-.3,0),card(210,210,.08,1),card(120,130,.2,0)]
    flying=card(318,110,.5,1,100,142)
    chips=lay();ell(chips,60,60,22,22,(236,70,56),5);ell(chips,92,76,22,22,(250,190,70),5)
    return comp(bg,[(dots,False),chips]+cards+[cat,flying])
fn={'dig':sc_dig,'draw':sc_draw,'memory':sc_mem,'wyr':sc_wyr,'nhie':sc_nhie,'ttal':sc_ttal,'rps':sc_rps,'bball':sc_hoops,'wiz':sc_wiz,'heli':sc_heli,'dodge':sc_dodge,'tower':sc_tower,'roof':sc_roof,'stack':sc_stack,'rooms':sc_rooms}
OUT=os.environ.get('OUT','out');os.makedirs(OUT,exist_ok=True)
for n,f in fn.items():f().save(os.path.join(OUT,n+'.jpg'),quality=93)
