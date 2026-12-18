// Game cover pictures (v283). Run inside the site page (needs _flatCat/_flatSub/SKINS).
// Look: our cat as the hero, ink outlines like the cat, every object cel-shaded (dark rim bottom-right,
// light rim top-left), brush marks in the background, contact shadows, and a fine paper grain on top.
(function(){
var L=typeof _FL!=='undefined'?_FL:'#22163A';
function sk(id){for(var i=0;i<SKINS.length;i++)if(SKINS[i].id===id)return SKINS[i];return SKINS[0];}
var R=1;function rnd(){R=(R*16807)%2147483647;return R/2147483647;}
function mk(W){var v=document.createElement('canvas');v.width=v.height=W;return v;}
function cat(c,x,y,s,o){c.save();c.translate(x,y);c.scale(s,s);o=o||{};o.skin=sk(o.skin||'classic');_flatCat(c,o);c.restore();}
function sub(c,x,y,s,o){o=o||{};_flatSub(c,{x:x,y:y,s:s,tilt:o.tilt||0,skin:sk(o.skin||'classic'),t:.03});}
function blob(c,x,y,rx,ry,j,seed){var n=9,p=[];seed=seed||1;for(var i=0;i<n;i++){var a=i/n*Math.PI*2,k=1+j*Math.sin(seed*7.3+i*2.1);p.push([x+Math.cos(a)*rx*k,y+Math.sin(a)*ry*k]);}
  c.beginPath();for(i=0;i<n;i++){var a1=p[i],b=p[(i+1)%n],m=[(a1[0]+b[0])/2,(a1[1]+b[1])/2];if(!i){var z=p[n-1];c.moveTo((z[0]+a1[0])/2,(z[1]+a1[1])/2);}c.quadraticCurveTo(a1[0],a1[1],m[0],m[1]);}c.closePath();}
function ink(c,w){c.lineWidth=w||2.4;c.strokeStyle=L;c.lineJoin='round';c.lineCap='round';}
function fs(c,f){c.fillStyle=f;c.fill();c.stroke();}
function rr(c,x,y,w,h,r){c.beginPath();c.roundRect(x,y,w,h,r);}
function hill(c,y,col,amp,ph,W){c.beginPath();c.moveTo(-10,W+10);c.lineTo(-10,y);for(var x=0;x<=W+20;x+=20)c.lineTo(x,y+Math.sin(x/70+ph)*amp+Math.sin(x/23+ph*2)*amp*.25);c.lineTo(W+10,W+10);c.closePath();c.fillStyle=col;c.fill();}
function bubble(c,x,y,w,h,tx,ty,f){c.beginPath();c.roundRect(x,y,w,h,[h*.42,h*.3,h*.45,h*.28]);c.fillStyle=f;c.fill();c.stroke();
  c.beginPath();var bx=Math.max(x+18,Math.min(x+w-40,tx-14));c.moveTo(bx,y+h-2);c.lineTo(tx,ty);c.lineTo(bx+26,y+h-2);c.fillStyle=f;c.fill();c.stroke();
  c.fillRect(bx+3,y+h-c.lineWidth*1.2,20,c.lineWidth*1.6);}
function spark(c,x,y,r,f){c.beginPath();for(var i=0;i<8;i++){var a=i/8*Math.PI*2-Math.PI/2,q=i%2?r*.38:r;c.lineTo(x+Math.cos(a)*q,y+Math.sin(a)*q);}c.closePath();fs(c,f);}
function img(src){return new Promise(function(res){var i=new Image();i.onload=function(){res(i)};i.onerror=function(){res(null)};i.src=src;});}
function shadeHex(h,k){var n=parseInt(h.slice(1),16),r=n>>16,g=n>>8&255,b=n&255;function f(v){return Math.max(0,Math.min(255,Math.round(k<0?v*(1+k):v+(255-v)*k)));}return 'rgb('+f(r)+','+f(g)+','+f(b)+')';}
// cel shading of one drawn object (its own transparent canvas)
function rim(cv,dx,dy,col,a){var W=cv.width,m=mk(W),x=m.getContext('2d');x.drawImage(cv,0,0);x.globalCompositeOperation='source-in';x.fillStyle=col;x.fillRect(0,0,W,W);
  x.globalCompositeOperation='destination-out';x.drawImage(cv,dx,dy);var c=cv.getContext('2d');c.save();c.globalCompositeOperation='source-atop';c.globalAlpha=a;c.drawImage(m,0,0);c.restore();}
var HP={};function hatch(c,W){var k=W;if(HP[k])return HP[k];var n=Math.max(8,Math.round(W/48)),p=mk(n),x=p.getContext('2d');x.strokeStyle='#1A0F33';x.lineWidth=Math.max(1.2,W/420);x.lineCap='round';
  x.beginPath();x.moveTo(-1,n+1);x.lineTo(n+1,-1);x.moveTo(-1,1);x.lineTo(1,-1);x.moveTo(n-1,n+1);x.lineTo(n+1,n-1);x.stroke();return HP[k]=c.createPattern(p,'repeat');}
function obj(c,fn,o){o=o||{};var W=c.canvas.width,cv=mk(W),x=cv.getContext('2d');fn(x,W/480);var d=W*(o.d||.03),sh=o.sh==null?.2:o.sh;
  rim(cv,-d,-d,'#1A0F33',sh*.45);rim(cv,-d*1.25,-d*1.25,hatch(x,W),sh*1.6);rim(cv,d*.55,d*.55,'#FFFFFF',o.hi==null?.2:o.hi);c.drawImage(cv,0,0);}
function shadow(c,x,y,rx,S){c.fillStyle='rgba(26,15,51,.2)';blob(c,x*S,y*S,rx*S,rx*.28*S,.08,3);c.fill();}
// brush marks: short strokes a bit darker / lighter than the ground they sit on
function marks(c,W,col,n,area,seed){R=seed||7;var S=W/480;c.save();c.lineCap='round';c.strokeStyle=col;for(var i=0;i<n;i++){var x=(area[0]+rnd()*(area[2]-area[0]))*S,y=(area[1]+rnd()*(area[3]-area[1]))*S,l=(10+rnd()*22)*S,a=-.25+rnd()*.5;
  c.lineWidth=(3+rnd()*4)*S;c.beginPath();c.moveTo(x,y);c.quadraticCurveTo(x+l*.5,y-4*S+a*10*S,x+l,y+a*l);c.stroke();}c.restore();}
function grain(c,W){var g=mk(W),x=g.getContext('2d'),d=x.createImageData(W,W),p=d.data;R=99;for(var i=0;i<p.length;i+=4){var v=rnd();p[i]=p[i+1]=p[i+2]=v<.5?0:255;p[i+3]=Math.floor(rnd()*14);}x.putImageData(d,0,0);c.drawImage(g,0,0);
  c.save();c.globalCompositeOperation='multiply';var v=c.createRadialGradient(W/2,W*.45,W*.35,W/2,W/2,W*.78);v.addColorStop(0,'rgba(255,255,255,0)');v.addColorStop(1,'rgba(60,40,90,.22)');c.fillStyle=v;c.fillRect(0,0,W,W);c.restore();}
function wobble(c,W,amp,cell){var src=c.getImageData(0,0,W,W),out=c.createImageData(W,W),a=src.data,b=out.data;amp=(amp||1.7)*W/480;cell=(cell||22)*W/480;
  var gw=Math.ceil(W/cell)+2,gx=[],gy=[];R=4242;for(var i=0;i<gw*gw;i++){gx.push(rnd()*2-1);gy.push(rnd()*2-1);}
  function n(g,x,y){var X=x/cell,Y=y/cell,ix=Math.floor(X),iy=Math.floor(Y),fx=X-ix,fy=Y-iy;fx=fx*fx*(3-2*fx);fy=fy*fy*(3-2*fy);var o=iy*gw+ix;return (g[o]*(1-fx)+g[o+1]*fx)*(1-fy)+(g[o+gw]*(1-fx)+g[o+gw+1]*fx)*fy;}
  for(var y=0;y<W;y++)for(var x=0;x<W;x++){var sx=Math.round(x+n(gx,x,y)*amp),sy=Math.round(y+n(gy,x,y)*amp);if(sx<0)sx=0;if(sy<0)sy=0;if(sx>=W)sx=W-1;if(sy>=W)sy=W-1;var si=(sy*W+sx)*4,di=(y*W+x)*4;b[di]=a[si];b[di+1]=a[si+1];b[di+2]=a[si+2];b[di+3]=a[si+3];}
  c.putImageData(out,0,0);}
function bg(c,W,col){c.fillStyle=col;c.fillRect(0,0,W,W);}

var D={};
D.dig=function(c,W){var S=W/480;bg(c,W,'#B9773F');c.fillStyle='#8FD3FF';c.fillRect(0,0,W,96*S);hill(c,92*S,'#6CC36B',6*S,1,W);c.fillStyle='#B9773F';c.fillRect(0,118*S,W,W);hill(c,112*S,'#B9773F',5*S,2,W);
  c.fillStyle=shadeHex('#B9773F',-.12);[[60,260,40,8],[380,230,60,9],[300,430,70,10]].forEach(function(b,i){blob(c,b[0]*S,b[1]*S,b[2]*S,b[3]*S,.2,i);c.fill();});
  marks(c,W,shadeHex('#B9773F',-.2),26,[0,130,480,480],3);marks(c,W,shadeHex('#B9773F',.15),14,[0,130,480,480],4);marks(c,W,shadeHex('#6CC36B',-.25),10,[0,84,480,104],5);
  c.strokeStyle='#4A2C17';c.lineCap='round';c.lineJoin='round';c.lineWidth=120*S;c.beginPath();c.moveTo(150*S,175*S);c.lineTo(160*S,190*S);c.lineTo(250*S,250*S);c.lineTo(250*S,330*S);c.stroke();
  c.strokeStyle='#5B3820';c.lineWidth=96*S;c.stroke();
  [[70,180],[410,170],[80,420],[400,420],[330,140],[150,380]].forEach(function(g,i){obj(c,function(c,S){c.translate(g[0]*S,g[1]*S);c.rotate(i*.4);ink(c,5*S);c.beginPath();for(var k=0;k<6;k++){var a=k/6*Math.PI*2;c.lineTo(Math.cos(a)*16*S*(k%2?1:.9),Math.sin(a)*16*S);}c.closePath();fs(c,'#3FE0C5');},{d:.012,hi:.5});});
  obj(c,function(c,S){cat(c,235*S,300*S,7*S,{mood:'up',tilt:-8,eye:1});
    c.translate(345*S,360*S);c.rotate(.7);ink(c,6*S);c.beginPath();c.moveTo(-40*S,-34*S);c.lineTo(80*S,0);c.lineTo(-40*S,34*S);c.closePath();fs(c,'#C9D3DC');
    c.beginPath();c.moveTo(-5*S,-24*S);c.lineTo(5*S,24*S);c.moveTo(25*S,-16*S);c.lineTo(33*S,15*S);c.moveTo(52*S,-8*S);c.lineTo(57*S,8*S);c.stroke();rr(c,-80*S,-30*S,44*S,60*S,10*S);fs(c,'#FFD23F');});
  c.fillStyle='rgba(120,80,40,.7)';[[395,445,7],[420,430,5],[375,425,4]].forEach(function(p,i){blob(c,p[0]*S,p[1]*S,p[2]*S,p[2]*S,.2,i);c.fill();});};
D.draw=function(c,W){var S=W/480;bg(c,W,'#FFD23F');marks(c,W,shadeHex('#FFD23F',-.08),30,[0,0,480,480],11);
  c.fillStyle='#FF6B4A';blob(c,60*S,430*S,40*S,22*S,.25,7);c.fill();c.fillStyle='#4A9BFF';blob(c,420*S,70*S,30*S,20*S,.3,9);c.fill();
  c.fillStyle='rgba(26,15,51,.18)';c.save();c.translate(202*S,229*S);c.rotate(-.1);c.fillRect(-150*S,-150*S,290*S,300*S);c.restore();
  obj(c,function(c,S){c.translate(190*S,215*S);c.rotate(-.1);ink(c,6*S);rr(c,-150*S,-150*S,290*S,300*S,6*S);fs(c,'#FFFDF6');
    c.strokeStyle='rgba(74,155,255,.35)';c.lineWidth=2*S;for(var i=-4;i<6;i++){c.beginPath();c.moveTo(-140*S,i*28*S);c.lineTo(130*S,i*28*S);c.stroke();}
    ink(c,5*S);c.beginPath();blob(c,-75*S,-75*S,34*S,32*S,.12,5);c.stroke();
    for(var k=0;k<8;k++){var a=k/8*Math.PI*2;c.beginPath();c.moveTo(-75*S+Math.cos(a)*48*S,-75*S+Math.sin(a)*48*S);c.lineTo(-75*S+Math.cos(a)*64*S,-75*S+Math.sin(a)*66*S);c.stroke();}
    c.beginPath();c.moveTo(0,90*S);c.lineTo(2*S,10*S);c.lineTo(52*S,-38*S);c.lineTo(104*S,8*S);c.lineTo(100*S,92*S);c.moveTo(38*S,90*S);c.lineTo(40*S,50*S);c.lineTo(64*S,50*S);c.lineTo(66*S,91*S);c.stroke();
    c.beginPath();c.moveTo(-130*S,96*S);c.bezierCurveTo(-60*S,80*S,40*S,104*S,130*S,92*S);c.stroke();
    c.fillStyle='rgba(255,138,61,.55)';c.beginPath();c.moveTo(4*S,12*S);c.lineTo(52*S,-30*S);c.lineTo(98*S,10*S);c.lineTo(96*S,86*S);c.lineTo(4*S,86*S);c.closePath();c.fill();},{sh:.1});
  obj(c,function(c,S){c.translate(370*S,250*S);c.rotate(-.75);ink(c,6*S);rr(c,-26*S,-120*S,52*S,190*S,4*S);fs(c,'#FF8A3D');c.beginPath();c.moveTo(-9*S,-118*S);c.lineTo(-9*S,68*S);c.moveTo(9*S,-118*S);c.lineTo(9*S,68*S);c.lineWidth=2.5*S;c.stroke();ink(c,6*S);
    c.beginPath();c.moveTo(-26*S,70*S);c.lineTo(0,130*S);c.lineTo(26*S,70*S);c.closePath();fs(c,'#F6D7A7');c.beginPath();c.moveTo(-8*S,112*S);c.lineTo(0,130*S);c.lineTo(8*S,112*S);c.closePath();fs(c,L);
    rr(c,-26*S,-150*S,52*S,34*S,[12*S,12*S,0,0]);fs(c,'#FF9CB8');rr(c,-28*S,-120*S,56*S,12*S,2*S);fs(c,'#C9D3DC');});
  obj(c,function(c,S){cat(c,370*S,390*S,6.4*S,{mood:'up',eye:-1.2,tilt:6});});};
D.memory=function(c,W){var S=W/480;bg(c,W,'#3FC4A8');marks(c,W,shadeHex('#3FC4A8',-.12),24,[0,0,480,480],21);marks(c,W,shadeHex('#3FC4A8',.18),12,[0,0,480,480],22);
  function card(x,y,r,up,fish){c.fillStyle='rgba(26,15,51,.2)';c.save();c.translate((x+10)*S,(y+12)*S);c.rotate(r);c.fillRect(-62*S,-82*S,124*S,164*S);c.restore();
    obj(c,function(c,S){c.translate(x*S,y*S);c.rotate(r);ink(c,6*S);rr(c,-62*S,-82*S,124*S,164*S,14*S);fs(c,up?'#FFFDF6':'#FF6B4A');
    if(!up){c.save();c.clip();c.strokeStyle='rgba(255,255,255,.5)';c.lineWidth=7*S;for(var k=-6;k<7;k++){c.beginPath();c.moveTo(k*30*S-100*S,-100*S);c.lineTo(k*30*S+100*S,100*S);c.stroke();}c.restore();ink(c,6*S);rr(c,-62*S,-82*S,124*S,164*S,14*S);c.stroke();ink(c,4*S);rr(c,-48*S,-68*S,96*S,136*S,8*S);c.stroke();}
    else{ink(c,5*S);c.beginPath();c.moveTo(-38*S,0);c.bezierCurveTo(-20*S,-34*S,26*S,-30*S,30*S,0);c.bezierCurveTo(26*S,30*S,-20*S,34*S,-38*S,0);c.closePath();fs(c,fish);
      c.beginPath();c.moveTo(26*S,0);c.lineTo(48*S,-20*S);c.lineTo(46*S,20*S);c.closePath();fs(c,fish);c.fillStyle=L;c.fillRect(-24*S,-8*S,7*S,8*S);c.lineWidth=3*S;c.beginPath();c.moveTo(-4*S,-14*S);c.quadraticCurveTo(4*S,0,-4*S,14*S);c.stroke();}});}
  card(120,130,-.12,false);card(268,112,.07,true,'#FFD23F');card(115,320,.05,false);card(395,150,.16,false);card(250,300,-.09,true,'#FFD23F');
  obj(c,function(c,S){spark(c,335*S,215*S,22*S,'#FFFDF6');},{d:.01});
  shadow(c,385,445,70,S);obj(c,function(c,S){cat(c,385*S,385*S,6.6*S,{mood:'up',eye:-1.4,tilt:-6});});};
D.wyr=function(c,W){var S=W/480;bg(c,W,'#4A9BFF');c.fillStyle='#FF6B4A';c.beginPath();c.moveTo(0,0);c.lineTo(270*S,0);c.lineTo(210*S,W);c.lineTo(0,W);c.closePath();c.fill();
  marks(c,W,shadeHex('#4A9BFF',-.12),14,[260,0,480,400],31);marks(c,W,shadeHex('#FF6B4A',-.12),14,[0,0,220,400],32);
  hill(c,410*S,'#6CC36B',8*S,3,W);marks(c,W,shadeHex('#6CC36B',-.25),14,[0,415,480,480],33);
  shadow(c,239,438,40,S);
  obj(c,function(c,S){ink(c,6*S);rr(c,224*S,110*S,30*S,330*S,6*S);fs(c,'#B8773E');c.lineWidth=3*S;c.beginPath();c.moveTo(234*S,140*S);c.lineTo(233*S,200*S);c.moveTo(244*S,300*S);c.lineTo(245*S,380*S);c.stroke();
    function board(y,dir,col,r){c.save();c.translate(239*S,y*S);c.rotate(r);ink(c,6*S);c.beginPath();if(dir<0){c.moveTo(20*S,-30*S);c.lineTo(-130*S,-30*S);c.lineTo(-165*S,0);c.lineTo(-130*S,30*S);c.lineTo(20*S,30*S);}else{c.moveTo(-20*S,-30*S);c.lineTo(130*S,-30*S);c.lineTo(165*S,0);c.lineTo(130*S,30*S);c.lineTo(-20*S,30*S);}c.closePath();fs(c,col);
      c.lineWidth=4*S;c.beginPath();c.moveTo(dir*30*S,-8*S);c.lineTo(dir*110*S,-10*S);c.moveTo(dir*30*S,10*S);c.lineTo(dir*90*S,9*S);c.stroke();c.fillStyle=L;c.fillRect(dir*8*S-3*S,-3*S,6*S,6*S);c.restore();}
    board(160,-1,'#FFD23F',-.05);board(250,1,'#FFFDF6',.06);c.fillStyle=L;blob(c,239*S,112*S,16*S,12*S,.1,4);c.fill();});
  shadow(c,140,440,64,S);obj(c,function(c,S){cat(c,140*S,385*S,6.6*S,{mood:'idle',eye:1.4,tilt:-4});});
  obj(c,function(c,S){c.font='900 '+(60*S)+'px system-ui';c.fillStyle='#FFFDF6';c.lineWidth=8*S;c.strokeStyle=L;c.lineJoin='round';c.strokeText('?',330*S,390*S);c.fillText('?',330*S,390*S);},{d:.01});};
D.nhie=function(c,W){var S=W/480;bg(c,W,'#8BD450');marks(c,W,shadeHex('#8BD450',.18),18,[0,0,480,380],41);hill(c,400*S,'#5DAE3A',10*S,1.5,W);marks(c,W,shadeHex('#5DAE3A',-.25),18,[0,405,480,480],42);
  obj(c,function(c,S){ink(c,6*S);bubble(c,60*S,50*S,250*S,150*S,215*S,255*S,'#FFFDF6');c.fillStyle=L;[0,1,2].forEach(function(i){blob(c,(125+i*58)*S,125*S,11*S,11*S,.12,i+1);c.fill();});});
  obj(c,function(c,S){ink(c,6*S);bubble(c,300*S,140*S,140*S,96*S,330*S,280*S,'#FFD23F');c.font='900 '+(64*S)+'px system-ui';c.fillStyle=L;c.fillText('!',356*S,213*S);});
  shadow(c,250,432,74,S);obj(c,function(c,S){cat(c,250*S,370*S,7.2*S,{mood:'up',eye:.8,tilt:5});
    c.fillStyle='rgba(255,90,90,.55)';blob(c,213*S,370*S,14*S,8*S,.1,2);c.fill();blob(c,283*S,370*S,14*S,8*S,.1,3);c.fill();
    ink(c,5*S);c.beginPath();c.moveTo(330*S,290*S);c.quadraticCurveTo(342*S,312*S,330*S,322*S);c.quadraticCurveTo(318*S,312*S,330*S,290*S);fs(c,'#8FD3FF');});};
D.ttal=function(c,W){var S=W/480;bg(c,W,'#4C8DFF');marks(c,W,shadeHex('#4C8DFF',-.12),22,[0,0,480,480],51);marks(c,W,shadeHex('#4C8DFF',.15),12,[0,0,480,480],52);
  function card(x,y,r,col,n){c.fillStyle='rgba(26,15,51,.2)';c.save();c.translate((x+8)*S,(y+10)*S);c.rotate(r);rr(c,-120*S,-40*S,240*S,80*S,20*S);c.fill();c.restore();
    obj(c,function(c,S){c.translate(x*S,y*S);c.rotate(r);ink(c,6*S);rr(c,-120*S,-40*S,240*S,80*S,[22*S,14*S,20*S,12*S]);fs(c,col);
    c.fillStyle=L;blob(c,-88*S,0,16*S,16*S,.08,n);c.fill();c.fillStyle='#FFFDF6';c.font='900 '+(22*S)+'px system-ui';c.textAlign='center';c.textBaseline='middle';c.fillText(n,-88*S,1*S);
    c.fillStyle='rgba(34,22,58,.28)';rr(c,-58*S,-14*S,150*S,11*S,5*S);c.fill();rr(c,-58*S,6*S,100*S,11*S,5*S);c.fill();});}
  card(170,95,-.06,'#FFFDF6',1);card(195,205,.08,'#FF6B4A',2);card(165,315,-.03,'#FFFDF6',3);
  obj(c,function(c,S){c.translate(270*S,205*S);c.lineCap='round';c.beginPath();c.moveTo(-26*S,-26*S);c.lineTo(26*S,26*S);c.moveTo(26*S,-26*S);c.lineTo(-26*S,26*S);c.lineWidth=24*S;c.strokeStyle=L;c.stroke();c.lineWidth=12*S;c.strokeStyle='#FFFDF6';c.stroke();},{d:.01});
  obj(c,function(c,S){cat(c,385*S,395*S,6.6*S,{mood:'idle',eye:-1.5,tilt:-10});});};
D.rps=function(c,W){var S=W/480;bg(c,W,'#FF8A3D');marks(c,W,shadeHex('#FF8A3D',-.12),26,[0,0,480,480],61);marks(c,W,shadeHex('#FF8A3D',.18),12,[0,0,480,480],62);
  shadow(c,140,222,80,S);obj(c,function(c,S){ink(c,6*S);c.beginPath();var rp=[[60,190],[80,120],[140,95],[200,120],[215,180],[180,215],[100,220]];c.moveTo(rp[0][0]*S,rp[0][1]*S);rp.forEach(function(p){c.lineTo(p[0]*S,p[1]*S);});c.closePath();fs(c,'#A7B1BC');
    c.lineWidth=4*S;c.beginPath();c.moveTo(120*S,140*S);c.lineTo(150*S,150*S);c.moveTo(165*S,180*S);c.lineTo(185*S,168*S);c.moveTo(90*S,180*S);c.lineTo(110*S,196*S);c.stroke();c.fillStyle='#8B96A3';blob(c,170*S,195*S,14*S,8*S,.2,2);c.fill();},{d:.05});
  obj(c,function(c,S){ink(c,6*S);c.translate(345*S,140*S);c.rotate(.18);c.beginPath();c.moveTo(-70*S,-85*S);c.lineTo(40*S,-85*S);c.lineTo(70*S,-55*S);c.lineTo(70*S,85*S);c.lineTo(-70*S,85*S);c.closePath();fs(c,'#FFFDF6');
    c.beginPath();c.moveTo(40*S,-85*S);c.lineTo(40*S,-55*S);c.lineTo(70*S,-55*S);c.stroke();c.lineWidth=4*S;c.strokeStyle='rgba(34,22,58,.3)';for(var i=0;i<4;i++){c.beginPath();c.moveTo(-48*S,(-30+i*28)*S);c.lineTo(46*S,(-30+i*28)*S);c.stroke();}});
  obj(c,function(c,S){c.translate(110*S,350*S);c.rotate(-.5);ink(c,6*S);
    c.beginPath();c.moveTo(0,0);c.lineTo(120*S,-22*S);c.lineTo(118*S,-8*S);c.closePath();fs(c,'#DDE4EA');c.beginPath();c.moveTo(0,0);c.lineTo(120*S,22*S);c.lineTo(118*S,8*S);c.closePath();fs(c,'#DDE4EA');
    blob(c,-36*S,-24*S,30*S,20*S,.12,2);fs(c,'#E5383B');c.fillStyle='#FF8A3D';blob(c,-36*S,-24*S,13*S,8*S,.1,3);c.fill();c.stroke();
    blob(c,-36*S,24*S,30*S,20*S,.12,5);fs(c,'#E5383B');c.fillStyle='#FF8A3D';blob(c,-36*S,24*S,13*S,8*S,.1,6);c.fill();c.stroke();c.fillStyle=L;blob(c,0,0,7*S,7*S,.1,1);c.fill();});
  obj(c,function(c,S){cat(c,340*S,390*S,7*S,{mood:'up',eye:-1,tilt:8,skin:'ninja'});});};
D.bball=async function(c,W){var S=W/480;bg(c,W,'#5BB3F0');marks(c,W,shadeHex('#5BB3F0',.15),16,[0,0,480,380],71);
  obj(c,function(c,S){c.fillStyle='#FFFDF6';blob(c,90*S,80*S,60*S,26*S,.18,3);c.fill();blob(c,380*S,300*S,50*S,20*S,.2,8);c.fill();},{sh:.12,hi:0});
  hill(c,410*S,'#6CC36B',12*S,.4,W);marks(c,W,shadeHex('#6CC36B',-.25),16,[0,420,480,480],72);
  obj(c,function(c,S){ink(c,6*S);rr(c,330*S,60*S,120*S,90*S,8*S);fs(c,'#FFFDF6');c.lineWidth=5*S;c.strokeStyle='#E5383B';c.strokeRect(362*S,92*S,56*S,40*S);ink(c,6*S);
    c.beginPath();c.moveTo(330*S,150*S);c.lineTo(345*S,215*S);c.lineTo(385*S,215*S);c.lineTo(400*S,150*S);c.fillStyle='rgba(255,255,255,.5)';c.fill();
    c.lineWidth=3.5*S;c.beginPath();for(var i=0;i<4;i++){c.moveTo((333+i*22)*S,150*S);c.lineTo((350+i*11)*S,215*S);}c.moveTo(336*S,175*S);c.lineTo(394*S,175*S);c.moveTo(341*S,197*S);c.lineTo(389*S,197*S);c.stroke();
    ink(c,6*S);rr(c,318*S,142*S,94*S,14*S,6*S);fs(c,'#E5383B');});
  c.setLineDash([2*S,22*S]);c.lineCap='round';c.lineWidth=8*S;c.strokeStyle='rgba(255,255,255,.9)';c.beginPath();c.moveTo(150*S,330*S);c.quadraticCurveTo(220*S,60*S,330*S,120*S);c.stroke();c.setLineDash([]);
  var b=await img('/tools/covers/ball_basket1.png');if(b)obj(c,function(c,S){c.translate(250*S,170*S);c.rotate(.3);c.drawImage(b,-42*S,-42*S,84*S,84*S);},{d:.012});
  shadow(c,140,445,66,S);obj(c,function(c,S){cat(c,140*S,385*S,7*S,{mood:'up',eye:1.5,tilt:-10,skin:'cool'});});};
D.wiz=function(c,W){var S=W/480;bg(c,W,'#5DBB63');marks(c,W,shadeHex('#5DBB63',-.15),30,[0,0,480,480],81);marks(c,W,shadeHex('#5DBB63',.15),16,[0,0,480,480],82);
  c.strokeStyle='rgba(34,22,58,.1)';c.lineWidth=4*S;for(var i=1;i<6;i++){c.beginPath();c.moveTo(i*80*S,0);c.lineTo(i*80*S,W);c.stroke();c.beginPath();c.moveTo(0,i*80*S);c.lineTo(W,i*80*S);c.stroke();}
  [[40,60,[16,10,14,8]],[340,380,[10,16,8,14]]].forEach(function(h){c.fillStyle='rgba(26,15,51,.2)';rr(c,(h[0]+8)*S,(h[1]+10)*S,110*S,60*S,12*S);c.fill();obj(c,function(c,S){ink(c,6*S);rr(c,h[0]*S,h[1]*S,110*S,60*S,h[2].map(function(v){return v*S}));fs(c,'#3E8E45');c.fillStyle='#57A85D';blob(c,(h[0]+40)*S,(h[1]+24)*S,22*S,12*S,.2,2);c.fill();});});
  obj(c,function(c,S){c.translate(330*S,190*S);c.rotate(-.35);c.fillStyle='#FFD23F';c.beginPath();c.moveTo(-150*S,-6*S);c.quadraticCurveTo(-40*S,-46*S,0,-38*S);c.lineTo(0,38*S);c.quadraticCurveTo(-40*S,46*S,-150*S,6*S);c.closePath();c.fill();
    ink(c,6*S);blob(c,10*S,0,46*S,40*S,.16,4);fs(c,'#FF6B4A');c.fillStyle='#FFD23F';blob(c,14*S,-4*S,22*S,18*S,.2,6);c.fill();},{sh:.12});
  obj(c,function(c,S){spark(c,420*S,90*S,22*S,'#FFFDF6');spark(c,120*S,190*S,16*S,'#FFD23F');spark(c,440*S,260*S,14*S,'#FFD23F');},{d:.008});
  shadow(c,180,412,70,S);obj(c,function(c,S){cat(c,180*S,350*S,7.4*S,{mood:'up',eye:1.6,tilt:-6,skin:'wizard'});});};
D.heli=function(c,W){var S=W/480;
  [['#FFB067',0],['#FF9566',70],['#F07B6E',130],['#C9677E',190]].forEach(function(b){c.fillStyle=b[0];c.fillRect(0,b[1]*S,W,W);});
  c.fillStyle='#FFE6A8';blob(c,110*S,170*S,48*S,46*S,.04,2);c.fill();
  obj(c,function(c,S){c.fillStyle='#FFF1DC';blob(c,330*S,70*S,70*S,20*S,.22,3);c.fill();blob(c,70*S,95*S,50*S,15*S,.25,6);c.fill();},{sh:.12,hi:0});
  c.fillStyle='#A65C7A';c.beginPath();c.moveTo(0,300*S);[[60,230],[120,270],[190,210],[260,262],[330,200],[400,250],[480,215],[480,480],[0,480]].forEach(function(p){c.lineTo(p[0]*S,p[1]*S);});c.closePath();c.fill();
  marks(c,W,'rgba(255,255,255,.12)',10,[0,220,480,300],141);
  c.fillStyle='#7C4566';[[10,300,46,0],[62,276,40,1],[112,310,54,0],[300,290,44,1],[352,262,58,0],[418,300,50,1]].forEach(function(b){c.beginPath();c.moveTo(b[0]*S,480*S);c.lineTo(b[0]*S,(b[1]+(b[3]?10:0))*S);c.lineTo((b[0]+b[2]*.35)*S,b[1]*S);c.lineTo((b[0]+b[2]*.6)*S,(b[1]+14)*S);c.lineTo((b[0]+b[2])*S,(b[1]+4)*S);c.lineTo((b[0]+b[2])*S,480*S);c.closePath();c.fill();});
  c.fillStyle='#FFD27A';[[22,320],[76,300],[130,330],[312,310],[368,290],[380,318],[430,322]].forEach(function(p){c.fillRect(p[0]*S,p[1]*S,7*S,9*S);});
  hill(c,402*S,'#5E3A4E',7*S,2.2,W);marks(c,W,'rgba(0,0,0,.18)',14,[0,410,480,480],142);
  // tank on the ground
  shadow(c,370,424,60,S);obj(c,function(c,S){c.translate(370*S,395*S);c.rotate(.04);ink(c,5*S);rr(c,-58*S,0,116*S,26*S,13*S);fs(c,'#4A4F63');c.fillStyle='#8A90A3';[-40,-20,0,20,40].forEach(function(x){blob(c,x*S,13*S,7*S,7*S,.05,x+50);c.fill();c.stroke();});
    rr(c,-48*S,-20*S,96*S,24*S,6*S);fs(c,'#6E8B4E');rr(c,-24*S,-40*S,50*S,24*S,[10*S,10*S,2*S,2*S]);fs(c,'#7FA05A');
    c.save();c.rotate(-.55);rr(c,10*S,-44*S,70*S,10*S,3*S);fs(c,'#5C7642');c.restore();},{d:.02});
  c.fillStyle='rgba(255,255,255,.75)';blob(c,425*S,325*S,14*S,11*S,.2,3);c.fill();blob(c,440*S,308*S,10*S,8*S,.2,5);c.fill();
  // the chopper, big, cat in a wide window
  obj(c,function(c,S){c.translate(225*S,205*S);c.rotate(-.12);ink(c,6*S);
    c.beginPath();c.moveTo(60*S,-8*S);c.lineTo(215*S,-26*S);c.lineTo(218*S,0);c.lineTo(60*S,24*S);c.closePath();fs(c,'#2F6B4F');
    c.beginPath();c.moveTo(198*S,-26*S);c.lineTo(222*S,-70*S);c.lineTo(234*S,-66*S);c.lineTo(226*S,0);c.closePath();fs(c,'#2F6B4F');
    c.fillStyle='#FFFDF6';blob(c,226*S,-18*S,14*S,14*S,.08,2);c.fill();c.stroke();c.beginPath();c.moveTo(212*S,-32*S);c.lineTo(240*S,-4*S);c.moveTo(240*S,-32*S);c.lineTo(212*S,-4*S);c.stroke();
    c.beginPath();c.moveTo(-124*S,0);c.bezierCurveTo(-124*S,-72*S,40*S,-82*S,86*S,-22*S);c.bezierCurveTo(98*S,12*S,86*S,56*S,24*S,60*S);c.lineTo(-90*S,60*S);c.bezierCurveTo(-124*S,54*S,-126*S,26*S,-124*S,0);c.closePath();fs(c,'#3F8A63');
    c.fillStyle='#FFD23F';rr(c,-20*S,22*S,90*S,14*S,3*S);c.fill();c.stroke();
    c.lineWidth=3*S;c.beginPath();c.moveTo(0,-30*S);c.lineTo(-4*S,58*S);c.stroke();c.fillStyle=L;[[14,-10],[14,8],[54,-12],[54,6]].forEach(function(p){c.fillRect(p[0]*S,p[1]*S,4*S,4*S);});
    var win=function(){c.beginPath();c.moveTo(-114*S,4*S);c.bezierCurveTo(-110*S,-60*S,-26*S,-66*S,-8*S,-4*S);c.lineTo(-8*S,10*S);c.lineTo(-112*S,14*S);c.closePath();};
    win();c.fillStyle='#BFE6FF';c.fill();c.save();win();c.clip();cat(c,-62*S,-6*S,3.8*S,{mood:'up',eye:-1.6});c.restore();
    ink(c,6*S);win();c.stroke();c.strokeStyle='rgba(255,255,255,.85)';c.lineWidth=5*S;c.beginPath();c.moveTo(-96*S,-16*S);c.quadraticCurveTo(-88*S,-42*S,-64*S,-48*S);c.stroke();
    ink(c,6*S);c.beginPath();c.moveTo(-80*S,60*S);c.lineTo(-90*S,92*S);c.moveTo(30*S,60*S);c.lineTo(40*S,92*S);c.moveTo(-132*S,92*S);c.lineTo(86*S,92*S);c.stroke();
    rr(c,-26*S,-92*S,30*S,22*S,5*S);fs(c,'#4A4F63');
    c.lineWidth=10*S;c.beginPath();c.moveTo(-190*S,-98*S);c.lineTo(180*S,-90*S);c.stroke();c.strokeStyle='#8A90A3';c.lineWidth=4*S;c.stroke();});
  c.strokeStyle='rgba(255,255,255,.55)';c.lineWidth=4*S;c.lineCap='round';[[38,92,90,86],[400,108,440,110],[30,118,70,114]].forEach(function(l){c.beginPath();c.moveTo(l[0]*S,l[1]*S);c.quadraticCurveTo(((l[0]+l[2])/2)*S,(l[1]-8)*S,l[2]*S,l[3]*S);c.stroke();});};
D.dodge=function(c,W){var S=W/480;bg(c,W,'#1F8A9A');
  c.fillStyle='rgba(255,255,255,.08)';[[60,0,140],[230,0,90],[360,0,120]].forEach(function(r){c.beginPath();c.moveTo(r[0]*S,0);c.lineTo((r[0]+r[2])*S,0);c.lineTo((r[0]+r[2]-60)*S,W);c.lineTo((r[0]-90)*S,W);c.closePath();c.fill();});
  marks(c,W,'rgba(255,255,255,.12)',14,[0,0,480,400],101);
  hill(c,420*S,'#E8C77E',10*S,1.1,W);marks(c,W,shadeHex('#E8C77E',-.18),16,[0,428,480,480],102);
  [[40,430],[90,440],[420,425],[455,438]].forEach(function(p,i){obj(c,function(c,S){ink(c,5*S);c.beginPath();c.moveTo(p[0]*S,p[1]*S);for(var k=1;k<5;k++)c.lineTo((p[0]+(k%2?12:-4))*S,(p[1]-k*28)*S);c.stroke();c.strokeStyle='#3FC46A';c.lineWidth=2.5*S;c.stroke();},{d:.01,sh:.1,hi:0});});
  [[360,120,34],[400,320,26],[110,95,22]].forEach(function(u,i){obj(c,function(c,S){c.translate(u[0]*S,u[1]*S);ink(c,5*S);for(var k=0;k<12;k++){var a=k/12*Math.PI*2+i;c.beginPath();c.moveTo(Math.cos(a)*u[2]*.8*S,Math.sin(a)*u[2]*.8*S);c.lineTo(Math.cos(a)*u[2]*1.5*S,Math.sin(a)*u[2]*1.5*S);c.stroke();}
    blob(c,0,0,u[2]*S,u[2]*.95*S,.06,i+2);fs(c,'#8E5BD6');c.fillStyle='rgba(255,255,255,.35)';blob(c,-u[2]*.35*S,-u[2]*.35*S,u[2]*.25*S,u[2]*.2*S,.1,1);c.fill();});});
  c.strokeStyle='rgba(255,255,255,.6)';c.lineWidth=3*S;[[95,250,8],[70,215,6],[88,190,4]].forEach(function(b){blob(c,b[0]*S,b[1]*S,b[2]*S,b[2]*S,.1,b[2]);c.stroke();});
  obj(c,function(c,S){sub(c,220*S,250*S,5.4*S,{tilt:-8});});};
D.tower=function(c,W){var S=W/480;bg(c,W,'#6FB4EA');marks(c,W,shadeHex('#6FB4EA',.15),14,[0,0,480,480],111);
  c.fillStyle='#FFE37A';blob(c,400*S,80*S,40*S,38*S,.05,2);c.fill();
  obj(c,function(c,S){c.fillStyle='#FFFDF6';blob(c,90*S,140*S,62*S,24*S,.2,3);c.fill();blob(c,380*S,250*S,54*S,22*S,.2,5);c.fill();blob(c,150*S,420*S,70*S,26*S,.2,7);c.fill();},{sh:.12,hi:0});
  function plat(x,y,w){c.fillStyle='rgba(26,15,51,.18)';rr(c,(x+6)*S,(y+10)*S,w*S,26*S,10*S);c.fill();obj(c,function(c,S){ink(c,6*S);rr(c,x*S,y*S,w*S,28*S,[12*S,12*S,8*S,8*S]);fs(c,'#A86B3C');rr(c,x*S,y*S,w*S,12*S,[12*S,12*S,3*S,3*S]);fs(c,'#6CC36B');c.lineWidth=3*S;c.beginPath();c.moveTo((x+w*.3)*S,(y+18)*S);c.lineTo((x+w*.45)*S,(y+18)*S);c.moveTo((x+w*.65)*S,(y+21)*S);c.lineTo((x+w*.75)*S,(y+21)*S);c.stroke();});}
  plat(60,380,150);plat(250,270,130);plat(120,150,120);plat(330,60,110);
  [[300,200],[350,160],[200,90]].forEach(function(p,i){obj(c,function(c,S){c.translate(p[0]*S,p[1]*S);c.rotate(.2*i);ink(c,5*S);blob(c,0,0,14*S,17*S,.04,i);fs(c,'#FFC531');c.lineWidth=3*S;c.beginPath();c.moveTo(0,-8*S);c.lineTo(0,8*S);c.stroke();},{d:.01,hi:.4});});
  obj(c,function(c,S){cat(c,150*S,300*S,5.6*S,{mood:'up',eye:1.2,tilt:-12});});};
D.roof=function(c,W){var S=W/480;bg(c,W,'#E58C8A');c.fillStyle='#F2B27A';c.fillRect(0,200*S,W,W);c.fillStyle='#FFD9A0';blob(c,120*S,200*S,60*S,58*S,.04,2);c.fill();
  c.fillStyle='#7A4E86';[[0,150,70],[60,180,60],[130,130,80],[230,170,60],[300,120,90],[400,160,80]].forEach(function(b){c.fillRect(b[0]*S,b[1]*S,b[2]*S,W);});
  c.fillStyle='#FFD23F';R=3;for(var i=0;i<22;i++){c.fillRect(rnd()*W,(150+rnd()*120)*S,7*S,9*S);}
  obj(c,function(c,S){ink(c,6*S);rr(c,-20*S,300*S,560*S,240*S,0);fs(c,'#3FA6A0');rr(c,-20*S,292*S,560*S,22*S,4*S);fs(c,'#2C7F7A');
    for(var r=0;r<2;r++)for(var k=0;k<8;k++){rr(c,(14+k*60)*S,(340+r*70)*S,34*S,44*S,4*S);fs(c,(k+r)%3?'#2A2147':'#FFD23F');}},{sh:.15});
  obj(c,function(c,S){ink(c,6*S);rr(c,330*S,220*S,56*S,74*S,3*S);fs(c,'#C2553A');c.lineWidth=3*S;for(var k=0;k<4;k++){c.beginPath();c.moveTo(330*S,(238+k*16)*S);c.lineTo(386*S,(238+k*16)*S);c.stroke();}ink(c,6*S);rr(c,322*S,210*S,72*S,16*S,3*S);fs(c,'#8E3A28');});
  c.fillStyle='rgba(230,230,240,.7)';blob(c,360*S,185*S,18*S,14*S,.2,3);c.fill();blob(c,372*S,160*S,13*S,10*S,.2,5);c.fill();
  obj(c,function(c,S){c.translate(430*S,250*S);c.rotate(-.3);ink(c,5*S);c.beginPath();c.moveTo(-26*S,0);c.bezierCurveTo(-12*S,-18*S,14*S,-16*S,18*S,0);c.bezierCurveTo(14*S,16*S,-12*S,18*S,-26*S,0);c.closePath();fs(c,'#8FD3FF');c.beginPath();c.moveTo(16*S,0);c.lineTo(30*S,-12*S);c.lineTo(30*S,12*S);c.closePath();fs(c,'#8FD3FF');},{d:.01});
  shadow(c,215,330,46,S);obj(c,function(c,S){cat(c,215*S,230*S,5.8*S,{mood:'up',eye:1.4,tilt:-14});});
  c.strokeStyle='rgba(255,255,255,.75)';c.lineWidth=5*S;c.lineCap='round';[[100,200,60],[95,236,50],[110,268,40]].forEach(function(l){c.beginPath();c.moveTo(l[0]*S,l[1]*S);c.lineTo((l[0]-l[2])*S,l[1]*S);c.stroke();});};
D.stack=function(c,W){var S=W/480;bg(c,W,'#BFE3EE');c.fillStyle='#F4D9B0';c.fillRect(0,300*S,W,W);hill(c,330*S,'#8CC77A',14*S,.8,W);c.fillStyle='#E9C08A';c.fillRect(0,420*S,W,W);marks(c,W,shadeHex('#E9C08A',-.15),14,[0,425,480,480],121);
  obj(c,function(c,S){c.fillStyle='#FFFDF6';blob(c,90*S,90*S,58*S,22*S,.2,3);c.fill();blob(c,400*S,160*S,46*S,18*S,.2,5);c.fill();},{sh:.12,hi:0});
  function box(x,y,w,h,r){obj(c,function(c,S){c.translate(x*S,y*S);c.rotate(r);ink(c,6*S);rr(c,-w/2*S,-h/2*S,w*S,h*S,4*S);fs(c,'#D39A5C');c.fillStyle='#E7C08A';c.fillRect((-w/2+6)*S,(-h/2+4)*S,(w-12)*S,8*S);rr(c,-10*S,-h/2*S,20*S,h*S,1);c.fillStyle='rgba(255,240,200,.55)';c.fill();
    c.lineWidth=3*S;c.beginPath();c.moveTo((-w/2+12)*S,(h/2-12)*S);c.lineTo((-w/2+12)*S,(h/2-26)*S);c.moveTo((-w/2+18)*S,(h/2-12)*S);c.lineTo((-w/2+18)*S,(h/2-26)*S);c.stroke();},{sh:.22});}
  c.fillStyle='rgba(26,15,51,.2)';blob(c,240*S,440*S,110*S,18*S,.06,2);c.fill();
  box(240,400,170,80,.01);box(232,325,150,72,-.03);box(246,258,130,64,.04);box(238,198,112,58,-.02);
  obj(c,function(c,S){cat(c,238*S,130*S,5.6*S,{mood:'up',eye:-1});});
  obj(c,function(c,S){ink(c,5*S);c.beginPath();c.moveTo(380*S,0);c.lineTo(380*S,40*S);c.stroke();c.beginPath();c.moveTo(380*S,40*S);c.quadraticCurveTo(392*S,58*S,378*S,62*S);c.stroke();c.translate(378*S,92*S);c.rotate(.12);rr(c,-36*S,-28*S,72*S,56*S,4*S);fs(c,'#D39A5C');rr(c,-8*S,-28*S,16*S,56*S,1);c.fillStyle='rgba(255,240,200,.55)';c.fill();});};
D.rooms=function(c,W){var S=W/480;
  // a living room seen from the front; the useful band is y 150..330
  bg(c,W,'#8FC6C0');marks(c,W,shadeHex('#8FC6C0',-.1),40,[0,0,480,320],151);
  c.strokeStyle=shadeHex('#8FC6C0',-.14);c.lineWidth=3*S;for(var x=20;x<480;x+=40){c.beginPath();c.moveTo(x*S,0);c.lineTo(x*S,300*S);c.stroke();}
  c.fillStyle='#C98A58';c.fillRect(0,300*S,W,W);marks(c,W,shadeHex('#C98A58',-.18),30,[0,305,480,480],152);
  c.fillStyle=shadeHex('#C98A58',-.25);c.fillRect(0,298*S,W,8*S);
  obj(c,function(c,S){ink(c,5*S);rr(c,40*S,160*S,66*S,52*S,3*S);fs(c,'#FFFDF6');c.fillStyle='#FFD23F';blob(c,58*S,178*S,8*S,8*S,.1,2);c.fill();c.fillStyle='#6CC36B';c.beginPath();c.moveTo(44*S,208*S);c.lineTo(70*S,184*S);c.lineTo(102*S,208*S);c.closePath();c.fill();rr(c,40*S,160*S,66*S,52*S,3*S);c.stroke();},{d:.012});
  obj(c,function(c,S){ink(c,5*S);rr(c,404*S,150*S,46*S,60*S,3*S);fs(c,'#FFFDF6');c.fillStyle='#FF6B4A';blob(c,427*S,182*S,12*S,14*S,.15,3);c.fill();c.stroke();},{d:.012});
  // sofa
  shadow(c,240,318,170,S);obj(c,function(c,S){ink(c,6*S);rr(c,80*S,196*S,320*S,80*S,[26*S,26*S,8*S,8*S]);fs(c,'#E2574C');rr(c,64*S,236*S,48*S,72*S,14*S);fs(c,'#C8443B');rr(c,368*S,236*S,48*S,72*S,14*S);fs(c,'#C8443B');
    rr(c,104*S,262*S,272*S,40*S,8*S);fs(c,'#EE6B5F');c.beginPath();c.moveTo(240*S,264*S);c.lineTo(240*S,300*S);c.stroke();rr(c,96*S,300*S,14*S,14*S,3*S);fs(c,'#5B3820');rr(c,370*S,300*S,14*S,14*S,3*S);fs(c,'#5B3820');});
  [[160,'cool',-6,1.4],[240,'classic',3,0],[320,'king',8,-1.4]].forEach(function(k){obj(c,function(c,S){cat(c,k[0]*S,246*S,3.5*S,{mood:'up',tilt:k[2],eye:k[3],skin:k[1]});});});
  // a game controller in the middle cat's paws and cards on the floor
  obj(c,function(c,S){c.translate(240*S,280*S);ink(c,5*S);rr(c,-26*S,-11*S,52*S,22*S,10*S);fs(c,'#4A4F63');c.fillStyle='#FFD23F';c.fillRect(-16*S,-3*S,9*S,3*S);c.fillRect(-13*S,-6*S,3*S,9*S);c.fillStyle='#3FC4A8';blob(c,12*S,-2*S,3*S,3*S,.1,1);c.fill();c.fillStyle='#FF6B4A';blob(c,18*S,2*S,3*S,3*S,.1,2);c.fill();},{d:.01});
  [[150,350,-.3,'#FFFDF6'],[175,356,.2,'#FF6B4A'],[330,352,.4,'#FFFDF6']].forEach(function(k){obj(c,function(c,S){c.translate(k[0]*S,k[1]*S);c.rotate(k[2]);ink(c,4*S);rr(c,-14*S,-20*S,28*S,40*S,5*S);fs(c,k[3]);},{d:.01});});};

// site background: faint doodles (fish, paws, stars, gems, cat heads, controllers) on light gray, tileable
window.__pattern=function(W,bgc,ink2){var c=mk(W).getContext('2d'),S=W/480;c.fillStyle=bgc;c.fillRect(0,0,W,W);c.strokeStyle=ink2;c.fillStyle=ink2;c.lineWidth=3.2*S;c.lineJoin='round';c.lineCap='round';
  function at(x,y,r,f){for(var dx=-1;dx<=1;dx++)for(var dy=-1;dy<=1;dy++){c.save();c.translate((x+dx*480)*S,(y+dy*480)*S);c.rotate(r);f();c.restore();}}
  var D2={fish:function(){c.beginPath();c.moveTo(-22*S,0);c.bezierCurveTo(-10*S,-16*S,12*S,-14*S,16*S,0);c.bezierCurveTo(12*S,14*S,-10*S,16*S,-22*S,0);c.moveTo(14*S,0);c.lineTo(26*S,-10*S);c.lineTo(26*S,10*S);c.closePath();c.stroke();c.fillRect(-13*S,-4*S,3*S,3*S);},
    paw:function(){blob(c,0,6*S,11*S,9*S,.12,2);c.fill();[[-12,-8],[-4,-14],[5,-14],[13,-8]].forEach(function(p,i){blob(c,p[0]*S,p[1]*S,4*S,5*S,.1,i);c.fill();});},
    star:function(){c.beginPath();for(var i=0;i<10;i++){var a=i/10*Math.PI*2-Math.PI/2,q=i%2?7*S:17*S;c.lineTo(Math.cos(a)*q,Math.sin(a)*q);}c.closePath();c.stroke();},
    gem:function(){c.beginPath();c.moveTo(-14*S,-6*S);c.lineTo(-7*S,-14*S);c.lineTo(7*S,-14*S);c.lineTo(14*S,-6*S);c.lineTo(0,14*S);c.closePath();c.moveTo(-14*S,-6*S);c.lineTo(14*S,-6*S);c.stroke();},
    cat:function(){c.beginPath();c.moveTo(-14*S,10*S);c.lineTo(-14*S,-6*S);c.lineTo(-12*S,-20*S);c.lineTo(-4*S,-12*S);c.lineTo(4*S,-12*S);c.lineTo(12*S,-20*S);c.lineTo(14*S,-6*S);c.lineTo(14*S,10*S);c.closePath();c.stroke();c.fillRect(-7*S,-4*S,3*S,5*S);c.fillRect(4*S,-4*S,3*S,5*S);},
    pad:function(){c.beginPath();c.roundRect(-20*S,-10*S,40*S,20*S,9*S);c.stroke();c.beginPath();c.moveTo(-12*S,0);c.lineTo(-4*S,0);c.moveTo(-8*S,-4*S);c.lineTo(-8*S,4*S);c.stroke();c.fillRect(7*S,-3*S,3*S,3*S);c.fillRect(12*S,1*S,3*S,3*S);},
    heart:function(){c.beginPath();c.moveTo(0,12*S);c.bezierCurveTo(-18*S,0,-14*S,-16*S,0,-7*S);c.bezierCurveTo(14*S,-16*S,18*S,0,0,12*S);c.stroke();},
    dots:function(){[[0,0],[9,4],[-6,8]].forEach(function(p,i){blob(c,p[0]*S,p[1]*S,2.4*S,2.4*S,.1,i);c.fill();});}};
  var K=Object.keys(D2);R=77;var pts=[];for(var gy=0;gy<6;gy++)for(var gx=0;gx<6;gx++){pts.push([gx*80+20+rnd()*40+(gy%2)*20,gy*80+20+rnd()*40]);}
  pts.forEach(function(p,i){var f=D2[K[i%K.length]],r=(rnd()-.5)*1.2;at(p[0],p[1],r,f);});
  wobble(c,W,1.4,26);return c.canvas.toDataURL('image/png');};

// a cat peeking over the top edge of a card (transparent PNG, 3:2)
window.__peek=function(W,skin){var c=mk(W).getContext('2d'),S=W/480;
  obj(c,function(c,S){cat(c,240*S,300*S,9*S,{mood:'up',eye:.6,skin:skin||'classic'});
    ink(c,6*S);[[150,312],[330,312]].forEach(function(p,i){c.beginPath();c.roundRect((p[0]-30)*S,(p[1]-26)*S,60*S,40*S,[22*S,22*S,6*S,6*S]);c.fillStyle=sk(skin||'classic').cat;c.fill();c.stroke();c.lineWidth=3.5*S;c.beginPath();c.moveTo((p[0]-9)*S,(p[1]-12)*S);c.lineTo((p[0]-9)*S,(p[1]-2)*S);c.moveTo((p[0]+9)*S,(p[1]-12)*S);c.lineTo((p[0]+9)*S,(p[1]-2)*S);c.stroke();ink(c,6*S);});},{d:.02});
  c.clearRect(0,326*S,W,W);wobble(c,W,1.5,24);var o=mk(W);o.height=Math.round(330*S);o.getContext('2d').drawImage(c.canvas,0,0);return o.toDataURL('image/png');};
window.__covers=async function(W,only){var out={};for(var k in D){if(only&&only.indexOf(k)<0)continue;var cv=document.createElement('canvas');cv.width=cv.height=W;var c=cv.getContext('2d');await D[k](c,W);wobble(c,W);grain(c,W);out[k]=cv.toDataURL('image/jpeg',.88);}return out;};
})();
