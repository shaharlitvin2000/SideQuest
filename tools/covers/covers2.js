// Side Mission covers, v2: scenes with a flat cat shape, no outlines.
(function(){
var R=1;function rnd(){R=(R*16807)%2147483647;return R/2147483647;}
function mk(W){var v=document.createElement('canvas');v.width=v.height=W;return v;}
function lg(c,y0,y1,stops){var g=c.createLinearGradient(0,y0,0,y1);stops.forEach(function(s,i){g.addColorStop(i/(stops.length-1),s)});return g;}
function bgv(c,stops){c.fillStyle=lg(c,0,480,stops);c.fillRect(0,0,480,480);}
function glow(c,x,y,r,col,a){var g=c.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,col.replace('A',a));g.addColorStop(1,col.replace('A',0));c.fillStyle=g;c.fillRect(x-r,y-r,2*r,2*r);}
function rr(c,x,y,w,h,r,f){c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=f;c.fill();}
function poly(c,pts,f){c.beginPath();pts.forEach(function(p,i){i?c.lineTo(p[0],p[1]):c.moveTo(p[0],p[1])});c.closePath();c.fillStyle=f;c.fill();}
function circ(c,x,y,r,f){c.beginPath();c.arc(x,y,r,0,7);c.fillStyle=f;c.fill();}
function shad(c,x,y,rx,a){c.save();c.translate(x,y);c.scale(1,.22);circ(c,0,0,rx,'rgba(0,0,0,'+(a||.35)+')');c.restore();}
function cat(c,x,y,s,f,rot){f='#c4573a';c.save();c.translate(x,y);c.rotate(rot||0);c.scale(s,s);
 poly(c,[[-34,-46],[-34,-96],[-8,-62]],f);poly(c,[[34,-46],[34,-96],[8,-62]],f);rr(c,-40,-70,80,84,[26,26,14,14],f);c.restore();}
function sky(c,a,b,d){bgv(c,[a,b,d]);}
function ground(c,y,f){c.fillStyle=f;c.fillRect(0,y,480,480-y);}
var D={};
D.dig=function(c){bgv(c,['#f1d9b4','#d9a56d','#a8764a']);
 for(var i=0;i<6;i++){c.fillStyle=['#c58b57','#a9733f','#d69d66','#9a653a','#bb8250','#a06b3f'][i];c.beginPath();c.moveTo(0,40+i*72);for(var x=0;x<=480;x+=40)c.lineTo(x,40+i*72+Math.sin(x/53+i)*14);c.lineTo(480,480);c.lineTo(0,480);c.fill();}
 rr(c,190,0,100,360,[0,0,30,30],'#5b3a24');glow(c,240,330,230,'rgba(255,200,90,A)',.8);
 poly(c,[[240,150],[150,420],[330,420]],'rgba(255,230,150,.22)');
 [[90,160,'#37d5c8'],[400,230,'#e0568a'],[110,330,'#37d5c8'],[380,380,'#f2b84a'],[70,420,'#e0568a']].forEach(function(g){poly(c,[[g[0],g[1]-18],[g[0]+14,g[1]],[g[0],g[1]+18],[g[0]-14,g[1]]],g[2]);});
 cat(c,240,372,1.15,'#0c0a09');};
D.draw=function(c){bgv(c,['#d9c3a0','#b99a72']);glow(c,150,120,330,'rgba(255,250,230,A)',.5);
 c.save();c.translate(230,250);c.rotate(-.09);c.shadowColor='rgba(0,0,0,.5)';c.shadowBlur=30;c.shadowOffsetY=14;rr(c,-170,-190,340,380,4,'#ece8df');c.restore();
 c.save();c.translate(230,250);c.rotate(-.09);c.strokeStyle='#4a4d52';c.lineWidth=4;c.lineCap='round';c.lineJoin='round';c.beginPath();c.moveTo(-90,60);c.lineTo(-90,-10);c.lineTo(-30,-60);c.lineTo(30,-10);c.lineTo(30,60);c.closePath();c.moveTo(-60,60);c.lineTo(-60,20);c.lineTo(-30,20);c.lineTo(-30,60);c.stroke();c.beginPath();c.arc(90,-80,26,0,7);c.stroke();c.restore();
 c.save();c.translate(370,150);c.rotate(.9);c.shadowColor='rgba(0,0,0,.45)';c.shadowBlur=16;c.shadowOffsetY=10;rr(c,-16,-150,32,260,3,'#e9a92c');rr(c,-16,-150,12,260,3,'#f4c85d');poly(c,[[-16,110],[16,110],[0,160]],'#d9b48a');poly(c,[[-5,142],[5,142],[0,160]],'#2c2c2c');rr(c,-16,-170,32,26,3,'#c7524a');c.restore();};
D.memory=function(c){bgv(c,['#1e3a34','#12251f']);glow(c,240,200,330,'rgba(180,255,220,A)',.18);
 [[110,120,-.08,0],[250,100,.05,1],[385,130,-.04,0],[120,300,.06,0],[265,290,-.05,2],[390,320,.07,0]].forEach(function(p){c.save();c.translate(p[0],p[1]+40);c.rotate(p[2]);c.shadowColor='rgba(0,0,0,.45)';c.shadowBlur=18;c.shadowOffsetY=10;
  if(p[3]===1||p[3]===2){rr(c,-52,-74,104,148,10,'#efe9dd');c.shadowColor='transparent';poly(c,[[-22,4],[10,-20],[22,-8],[34,-24],[34,24],[22,10],[10,24]],'#cf5a3f');circ(c,-14,-1,3.2,'#efe9dd');}
  else{rr(c,-52,-74,104,148,10,'#8e2f2b');c.shadowColor='transparent';c.strokeStyle='rgba(255,255,255,.12)';c.lineWidth=5;c.beginPath();for(var k=-6;k<8;k++){c.moveTo(k*22-90,-90);c.lineTo(k*22+10,90);}c.save();rr(c,-52,-74,104,148,10,'rgba(0,0,0,0)');c.restore();c.stroke();rr(c,-44,-66,88,132,6,'rgba(0,0,0,.18)');}
  c.restore();});};
var SK='#e3a982',SK2='#c98b64';
function cap(c,x,y,len,w,ang,f){c.save();c.translate(x,y);c.rotate(ang);var g=c.createLinearGradient(-w/2,0,w/2,0);g.addColorStop(0,'#c98f68');g.addColorStop(.35,f);g.addColorStop(1,'#d99f78');rr(c,-w/2,-len,w,len,w/2,g);c.strokeStyle='rgba(110,55,30,.35)';c.lineWidth=2;c.beginPath();c.roundRect(-w/2,-len,w,len,w/2);c.stroke();circ(c,0,-len+w*.62,w*.17,'rgba(255,235,215,.35)');c.restore();}
function holdHand(c,x,lite,dark,cuff,flip){c.save();c.translate(x,0);if(flip)c.scale(-1,1);
 c.save();c.translate(0,0);c.rotate(0);c.translate(0,0);
 c.save();c.shadowColor='rgba(0,0,0,.25)';c.shadowBlur=22;c.shadowOffsetY=12;rr(c,-46,300,92,260,26,SK);c.restore();
 rr(c,-52,400,104,120,6,cuff);rr(c,-52,400,104,14,4,'rgba(255,255,255,.25)');
 var g=c.createRadialGradient(-14,150,6,0,170,60);g.addColorStop(0,lite);g.addColorStop(1,dark);circ(c,0,170,60,g);
 c.save();c.shadowColor='rgba(0,0,0,.18)';c.shadowBlur=10;c.shadowOffsetY=4;
 c.beginPath();c.ellipse(0,262,78,52,0,0,7);c.fillStyle=SK;c.fill();
 cap(c,-60,268,92,30,.3,'#e3a982');cap(c,-22,284,112,30,.1,'#e8b08a');cap(c,22,284,112,30,-.1,'#e8b08a');cap(c,60,268,92,30,-.3,'#e3a982');
 cap(c,62,330,70,34,-.7,'#efb893');c.restore();c.restore();c.restore();}
D.wyr=function(c){bgv(c,['#efe6d6','#d9cdb8']);glow(c,240,200,320,'rgba(255,250,230,A)',.5);
 glow(c,120,160,160,'rgba(224,70,50,A)',.5);glow(c,360,160,160,'rgba(60,120,230,A)',.5);
 holdHand(c,120,'#ff8a6a','#c92f1f','#b83a26',false);holdHand(c,360,'#7fb2ff','#1f55c4','#2a5db8',true);};
D.nhie=function(c){bgv(c,['#a9c3ae','#7fa08a']);glow(c,240,200,300,'rgba(255,250,220,A)',.35);
 ground(c,380,'#5f7e6a');
 poly(c,[[150,70],[330,70],[330,382],[150,382]],'#3f5a4b');
 var g=c.createLinearGradient(0,70,0,382);g.addColorStop(0,'#ffe7ae');g.addColorStop(1,'#ffb865');c.fillStyle=g;c.fillRect(166,86,148,296);
 poly(c,[[166,382],[314,382],[430,470],[60,470]],'rgba(255,214,140,.55)');
 c.save();poly(c,[[166,86],[166,382],[96,430],[96,40]],'#4d6b5a');c.restore();poly(c,[[96,40],[166,86],[166,382],[96,430]],'#4d6b5a');circ(c,118,236,6,'#e8c56a');
 rr(c,150,70,12,312,0,'#2f4639');rr(c,318,70,12,312,0,'#2f4639');rr(c,150,60,180,14,0,'#2f4639');
 rr(c,196,402,44,20,[8,8,3,3],'#2a3d52');rr(c,248,402,44,20,[8,8,3,3],'#2a3d52');};
D.ttal=function(c){bgv(c,['#6f8fc6','#456aa6']);
 [[70,70,'#e7e2d6',-.04],[100,190,'#e7e2d6',.03],[60,310,'#d0482f',-.02]].forEach(function(s,i){c.save();c.translate(s[0],s[1]);c.rotate(s[3]);c.shadowColor='rgba(0,0,0,.5)';c.shadowBlur=16;c.shadowOffsetY=8;rr(c,0,0,350,100,12,s[2]);c.shadowColor='transparent';rr(c,22,32,i===2?220:270,12,6,i===2?'rgba(255,255,255,.8)':'rgba(30,35,50,.55)');rr(c,22,58,170,12,6,i===2?'rgba(255,255,255,.55)':'rgba(30,35,50,.3)');c.restore();});
 cat(c,400,470,.95,'#06080f');};
D.rps=function(c){bgv(c,['#d98f55','#b0642f']);glow(c,230,170,320,'rgba(255,200,120,A)',.3);
 shad(c,130,300,80);poly(c,[[70,250],[110,210],[170,220],[200,270],[175,320],[100,330]],'#8a8d90');poly(c,[[110,210],[170,220],[160,250],[120,250]],'#aeb1b4');
 c.save();c.translate(330,160);c.rotate(.14);c.shadowColor='rgba(0,0,0,.5)';c.shadowBlur=18;c.shadowOffsetY=10;rr(c,-70,-90,140,180,4,'#ebe5d8');c.restore();
 c.save();c.translate(190,400);c.rotate(-.5);rr(c,-8,-120,16,120,6,'#c9ccd0');c.rotate(.6);rr(c,-8,-120,16,120,6,'#aeb2b8');circ(c,0,0,12,'#d9483a');c.restore();};
D.bball=function(c){bgv(c,['#6fa8dc','#a9cfe8','#e6eef0']);circ(c,90,80,36,'rgba(255,250,220,.9)');
 ground(c,380,'#d09a5c');c.fillStyle='rgba(255,255,255,.35)';c.fillRect(0,383,480,3);
 rr(c,300,70,130,96,6,'#e8e8ea');rr(c,336,100,58,42,3,'rgba(190,60,40,.0)');c.strokeStyle='#c7452e';c.lineWidth=5;c.strokeRect(338,102,54,40);c.strokeStyle='#e0643b';c.lineWidth=6;c.beginPath();c.moveTo(338,166);c.lineTo(392,166);c.stroke();c.strokeStyle='rgba(255,255,255,.7)';c.lineWidth=2;for(var k=0;k<5;k++){c.beginPath();c.moveTo(342+k*11,168);c.lineTo(350+k*8,206);c.stroke();}
 c.setLineDash([2,18]);c.lineCap='round';c.strokeStyle='rgba(255,255,255,.6)';c.lineWidth=6;c.beginPath();c.moveTo(130,330);c.quadraticCurveTo(220,40,330,168);c.stroke();c.setLineDash([]);
 circ(c,215,106,24,'#e0702c');c.strokeStyle='#3a1a0a';c.lineWidth=2.4;c.beginPath();c.arc(215,106,24,0,7);c.moveTo(191,106);c.lineTo(239,106);c.moveTo(215,82);c.lineTo(215,130);c.stroke();
 shad(c,110,392,60);cat(c,110,392,1.05,'#05070d',-.1);};
D.wiz=function(c){bgv(c,['#5b3d8f','#8a5aa8','#c4789a']);glow(c,330,210,200,'rgba(255,120,70,A)',.7);glow(c,330,210,80,'rgba(255,230,160,A)',.9);
 c.strokeStyle='rgba(255,255,255,.10)';c.lineWidth=2;for(var i=0;i<8;i++){c.beginPath();c.moveTo(0,300+i*28);c.lineTo(480,300+i*28);c.stroke();}
 poly(c,[[200,260],[320,200],[330,222]],'rgba(255,150,80,.35)');circ(c,330,210,26,'#ffd28a');circ(c,330,210,14,'#fff3d0');
 cat(c,150,440,1.3,'#07040d');poly(c,[[150,300],[188,370],[112,370]],'#2e2160');rr(c,92,360,116,16,8,'#2e2160');};
D.heli=function(c){sky(c,'#7d6aa8','#ec8f7a','#fbd29a');circ(c,350,250,70,'#fff0c4');
 c.fillStyle='#6a4a6c';for(var i=0;i<14;i++){var h=70+rnd()*150;c.fillRect(i*36,400-h,30,h+80);}
 ground(c,420,'#4a3350');
 c.save();c.translate(190,170);c.rotate(-.06);c.fillStyle='#2f4a44';c.beginPath();c.ellipse(0,0,78,34,0,0,7);c.fill();poly(c,[[60,-10],[190,-30],[190,-18],[70,14]],'#2f4a44');rr(c,-100,-56,240,6,3,'#2f4a44');rr(c,-2,-52,6,22,2,'#2f4a44');rr(c,-70,46,150,5,2,'#2f4a44');poly(c,[[-20,34],[-20,46],[-30,46]],'#2f4a44');rr(c,-50,-16,44,26,8,'rgba(255,190,120,.55)');c.restore();
 poly(c,[[300,420],[410,420],[400,384],[310,384]],'#58704f');rr(c,350,364,70,10,4,'#47603f');rr(c,340,372,40,14,4,'#47603f');circ(c,330,402,12,'#3a5034');};
D.dodge=function(c){bgv(c,['#3a9cab','#1f7482','#0f4a5a']);
 [[120,0,70],[250,0,50],[340,0,90]].forEach(function(r){poly(c,[[r[0],0],[r[0]+r[2],0],[r[0]+r[2]*2.4,480],[r[0]-r[2]*.6,480]],'rgba(220,250,250,.10)');});
 ground(c,420,'#c9b88a');
 c.fillStyle='#e8bf3a';c.beginPath();c.ellipse(215,250,82,44,0,0,7);c.fill();rr(c,196,190,40,34,12,'#e8bf3a');circ(c,215,248,18,'#c9972a');circ(c,215,248,13,'#bfe6ea');poly(c,[[290,250],[330,226],[322,250],[330,274]],'#c99a22');
 [[390,100,30],[70,140,24],[400,360,26]].forEach(function(m){for(var a=0;a<12;a++){var t=a/12*Math.PI*2;poly(c,[[m[0]+Math.cos(t-.12)*m[2],m[1]+Math.sin(t-.12)*m[2]],[m[0]+Math.cos(t)*m[2]*1.8,m[1]+Math.sin(t)*m[2]*1.8],[m[0]+Math.cos(t+.12)*m[2],m[1]+Math.sin(t+.12)*m[2]]],'#b8402f');}circ(c,m[0],m[1],m[2],'#d95a43');circ(c,m[0]+5,m[1]-5,m[2]*.28,'#ffd9c9');});};
D.tower=function(c){sky(c,'#79b6ea','#bcd9ef','#f7dfc2');circ(c,380,360,48,'rgba(255,245,215,.95)');
 [[60,380,150],[260,300,140],[130,200,130],[320,120,120]].forEach(function(p,i){rr(c,p[0],p[1],p[2],22,6,'#8a6a4a');rr(c,p[0],p[1],p[2],8,4,'#5fa05a');});
 circ(c,200,100,14,'#f0c24a');circ(c,200,100,8,'#ffe9a0');circ(c,400,230,10,'#f0c24a');
 cat(c,195,290,.95,'#07080d',.12);};
D.roof=function(c){sky(c,'#8a78b8','#f09a7a','#fcd5a0');circ(c,380,230,60,'#fff0c4');
 [[0,330,120,'#6a4f72'],[120,290,100,'#7d5a78'],[230,340,110,'#6a4f72'],[340,300,140,'#7d5a78']].forEach(function(b){c.fillStyle=b[3];c.fillRect(b[0],b[1],b[2],480-b[1]);for(var y=b[1]+22;y<460;y+=34)for(var x=b[0]+14;x<b[0]+b[2]-18;x+=30){c.fillStyle=rnd()<.45?'#ffd77a':'rgba(255,255,255,.14)';c.fillRect(x,y,14,18);}});
 rr(c,152,252,28,40,2,'#5a3f5c');rr(c,148,246,36,8,2,'#6a4a6a');
 cat(c,260,310,.95,'#06050a',-.28);};
D.stack=function(c){sky(c,'#9cc3e6','#d6e4ee','#f8e3c8');
 for(var i=0;i<4;i++){var w=170-i*8,y=400-i*66;c.save();c.shadowColor='rgba(0,0,0,.4)';c.shadowBlur=14;c.shadowOffsetY=6;rr(c,240-w/2+(i%2?10:-8),y,w,64,3,'#a8774a');c.restore();rr(c,240-w/2+(i%2?10:-8),y,w,10,3,'#bd8a58');rr(c,236+(i%2?10:-8)-8,y,16,64,0,'rgba(220,200,150,.55)');}
 ground(c,462,'#8e7c62');rr(c,350,30,4,130,1,'#4a5560');rr(c,320,26,70,8,3,'#4a5560');
 rr(c,330,160,50,40,3,'#a8774a');rr(c,350,160,10,40,0,'rgba(220,200,150,.55)');cat(c,236,128,.8,'#07080d');};
D.rooms=function(c){bgv(c,['#e8cfae','#c9a47e']);glow(c,240,200,300,'rgba(255,240,200,A)',.6);rr(c,60,260,360,120,30,'#7a4f52');rr(c,60,230,360,60,30,'#8f5f62');cat(c,150,262,.9,'#07050a');cat(c,240,262,.9,'#07050a');cat(c,330,262,.9,'#07050a');};
window.__covers2=function(W,only){var out={};R=5;for(var k in D){if(only&&only.indexOf(k)<0)continue;var cv=mk(W),c=cv.getContext('2d');c.scale(W/480,W/480);R=11;D[k](c);
  var x=mk(W).getContext('2d');var g=cv.getContext('2d');g.setTransform(1,0,0,1,0,0);
  var v=g.createRadialGradient(W/2,W*.45,W*.25,W/2,W/2,W*.75);v.addColorStop(0,'rgba(0,0,0,0)');v.addColorStop(1,'rgba(40,30,20,.10)');g.fillStyle=v;g.fillRect(0,0,W,W);
  var d=g.getImageData(0,0,W,W),p=d.data;R=99;for(var i=0;i<p.length;i+=4){var n=(rnd()-.5)*16;p[i]+=n;p[i+1]+=n;p[i+2]+=n;}g.putImageData(d,0,0);
  out[k]=cv.toDataURL('image/jpeg',.9);}return out;};
})();

