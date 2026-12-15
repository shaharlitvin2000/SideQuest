# Draws the Dodge Run fast fish: a swordfish facing left (our own drawing, Kenney-like flat style with a dark outline).
import sys
from PIL import Image, ImageDraw, ImageFilter
OUT=sys.argv[1]; S=4; N=128*S
im=Image.new('RGBA',(N,N),(0,0,0,0)); d=ImageDraw.Draw(im)
def P(pts): return [(x*S,y*S) for x,y in pts]
OL=(28,44,70,255); BODY=(96,136,196,255); BELLY=(196,224,240,255); FIN=(226,86,58,255); BILL=(150,170,190,255)
shape=[]
# tail (forked, sharp)
tail=P([(98,64),(124,38),(114,62),(124,90)])
dorsal=P([(54,50),(70,22),(80,50)])
lower=P([(64,74),(74,92),(80,74)])
body=P([(26,64),(40,54),(62,48),(86,52),(100,60),(100,68),(86,76),(62,80),(40,74)])
bill=P([(2,63),(30,60),(30,68)])
# outline: draw everything thicker in OL first
for poly in (tail,dorsal,lower,body,bill):
    d.polygon(poly,fill=OL)
o=im.filter(ImageFilter.MaxFilter(4*S+1)); im=Image.new('RGBA',(N,N),(0,0,0,0)); im.paste(o,(0,0),o); d=ImageDraw.Draw(im)
d.polygon(tail,fill=FIN); d.polygon(dorsal,fill=FIN); d.polygon(lower,fill=FIN); d.polygon(bill,fill=BILL)
d.polygon(body,fill=BODY)
d.polygon(P([(30,66),(44,70),(64,74),(86,72),(98,66),(86,76),(62,80),(40,74)]),fill=BELLY)   # pale belly
d.line(P([(36,57),(60,51),(84,54)]),fill=(130,180,235,255),width=2*S)                          # light on the back
for x in (58,66,74): d.line(P([(x,54),(x-3,62)]),fill=(50,92,160,255),width=S*2)              # stripes
d.ellipse(P([(34,58),(40,64)]),fill=(255,255,255,255)); d.ellipse(P([(35,59),(38,62)]),fill=(20,20,30,255))   # eye
d.polygon(P([(52,64),(62,62),(58,70)]),fill=FIN)                                                # side fin
im=im.resize((128,128),Image.LANCZOS); im.save(OUT)
