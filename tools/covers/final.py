import sys,os;sys.argv=['x','none']
DOODLE=os.path.join(os.path.dirname(os.path.abspath(__file__)),'doodle.py')
exec(open(DOODLE).read().split("for n in (sys.argv")[0])
from PIL import ImageChops,ImageFilter
R=os.environ['KEN']+'/PNG/Retina/'
def spr(d,name,cx,cy,size,fill,rot=0,ow=7):
    im=Image.open(R+name+'.png').convert('RGBA')
    sc=size*S/max(im.size);im=im.resize((int(im.width*sc),int(im.height*sc)),Image.LANCZOS)
    if rot:im=im.rotate(rot,expand=True,resample=Image.BICUBIC)
    a=im.split()[3]
    lum=im.convert('L')
    body=Image.new('RGBA',im.size,fill+(255,))
    inner=lum.point(lambda v:max(0,min(255,(235-v)*3)))
    ink=Image.new('RGBA',im.size,(33,28,45,255))
    body.paste(ink,(0,0),ImageChops.multiply(inner,a).point(lambda v:v*0.55))
    body.putalpha(a)
    k=int(ow*S)|1
    x=int(cx*S-im.width/2);y=int(cy*S-im.height/2)
    pad=k
    base=d.im
    layer=Image.new('RGBA',(im.width+2*pad,im.height+2*pad),(0,0,0,0))
    o2=Image.new('L',layer.size,0);o2.paste(a,(pad,pad));o2=o2.filter(ImageFilter.MaxFilter(k))
    layer.paste(Image.new('RGBA',layer.size,(33,28,45,255)),(0,0),o2)
    base.paste(layer,(x-pad,y-pad),layer)
    base.paste(body,(x,y),body)
def stack2():
    d=D(bgc('#ffd23f'),14);d.confetti([(255,255,255)],16)
    spr(d,'tile_crate',200,330,150,(215,160,95))
    spr(d,'tile_crate',95,330,150,(215,160,95),3);spr(d,'tile_crate',300,330,150,(205,150,85),-3)
    spr(d,'tile_crate',150,200,130,(225,175,105),-4);spr(d,'tile_crate',255,205,120,(215,160,95),5)
    spr(d,'tile_crate',205,95,100,(230,185,115),2)
    d.cat(205,40,.38,fill=(255,128,70),face='shock');d.d.rectangle((0,392*S,W,W),fill=(90,170,100));d.save('stack')
def draw2():
    d=D(bgc('#ffe14d'),2);d.confetti([(255,255,255)],26)
    d.stroke([(40,300),(90,230),(140,320),(200,210),(260,330),(320,220),(360,300)],14,(235,70,60))
    spr(d,'item_pencil',225,150,340,(255,190,40),-35)
    d.cat(110,330,.7,fill=(255,128,70),face='cool');d.save('draw')
def emo(d,code,cx,cy,size,rot=0,ow=7):
    im=Image.open(os.environ['TW']+f'/{code}.png').convert('RGBA');bb=im.getbbox();im=im.crop(bb)
    sc=size*S/max(im.size);im=im.resize((int(im.width*sc),int(im.height*sc)),Image.LANCZOS)
    if rot:im=im.rotate(rot,expand=True,resample=Image.BICUBIC)
    k=int(ow*S)|1;pad=k;a=im.split()[3]
    o=Image.new('L',(im.width+2*pad,im.height+2*pad),0);o.paste(a,(pad,pad));o=o.filter(ImageFilter.MaxFilter(k))
    x=int(cx*S-im.width/2);y=int(cy*S-im.height/2)
    d.im.paste(Image.new('RGB',o.size,INK),(x-pad,y-pad),o)
    d.im.paste(im,(x,y),im)
def bball2():
    d=D(bgc('#ff9e3d'),8);d.confetti([(255,230,180)],22)
    d.rect(205,50,150,110,(255,255,255),8);d.rect(245,90,70,50,(255,255,255),6)
    d.stroke([(245,140),(315,140)],10,(255,80,60));[d.stroke([(250+k*12,148),(256+k*9,215)],4) for k in range(6)]
    d.stroke([(280,160),(280,380)],12,(90,90,110));d.stroke([(110,300),(150,180),(210,120)],6,(255,255,255))
    emo(d,'1f3c0',120,160,105,15)
    d.cat(90,330,.8,fill=(120,190,255),face='cool');d.d.rectangle((0,380*S,W,W),fill=(200,130,60));d.save('bball')
def rps2():
    d=D(bgc('#4ade80'),7);d.confetti([(255,255,255)],20)
    emo(d,'1faa8',110,115,125,-6)
    d.rect(235,60,100,125,(255,255,255),8,rot=.1);[d.stroke([(255,95+k*26),(315,89+k*26)],5,(150,160,190)) for k in range(3)]
    d.stroke([(110,330),(200,230)],14,(235,235,240));d.stroke([(200,330),(110,230)],14,(235,235,240))
    d.stroke([(110,330),(200,230)],5);d.stroke([(200,330),(110,230)],5);d.blob(120,340,22,22,(255,90,90),7);d.blob(190,340,22,22,(255,90,90),7)
    d.cat(310,320,.6,fill=(255,128,70),face='cool');d.save('rps')
def nhie2():
    d=D(bgc('#a78bfa'),5);d.confetti([(255,255,255)],24)
    emo(d,'1f590',185,200,290,0,8)
    d.cat(325,90,.5,fill=(255,128,70),face='shock');d.sparkle(65,85,20);d.sparkle(350,310,14);d.save('nhie')
def wiz2():
    d=D(bgc('#7c3aed'),9)
    for x,y,r in [(60,70,22),(340,60,16),(350,220,20),(50,230,14),(190,40,12)]:d.sparkle(x,y,r)
    d.cat(200,315,.95,fill=(200,200,215),face='happy')
    d.poly([(118,252),(200,70),(288,252)],(109,78,220),8);d.blob(203,255,100,18,(109,78,220),8,n=16)
    d.sparkle(200,150,24,(255,236,90));emo(d,'1fa84',335,300,120,0,7);d.save('wiz')
for n in ['stack2','draw2','bball2','rps2','nhie2','wiz2']:globals()[n]()
