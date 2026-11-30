/* CG — fond « Vague d'étoiles » (WebGL) pour les sites (admin + vitrine).
   Même moteur et mêmes réglages que l'application. Les couleurs suivent le thème choisi.
   Utilisation : CGWave.init(canvas, {colors:()=>[a,b]}) puis CGWave.refreshColors() quand le thème change.
   Panneau de réglages prêt à l'emploi : CGWave.mountPanel(elementConteneur). Réglages gardés dans ce navigateur (clé cg_wave_prefs). */
(function(){
'use strict';
var KEY='cg_wave_prefs';
var LABELS={amp:'Hauteur des vagues',wl:"Longueur d'onde",speed:'Vitesse',blur:'Flou dans les creux',tw:'Scintillement',dens:"Densité d'étoiles"};
var OPTS={amp:[1,2,3],wl:[1,2,3],speed:[0.5,1],blur:[0.25,0.5,1],tw:[1.5],dens:[1,2,3]};
var EN={labels:{amp:'Wave height',wl:'Wavelength',speed:'Speed',blur:'Blur in troughs',tw:'Twinkle',dens:'Star density'},dirs:['Upwards','Downwards','Center to outside','Outside to center'],dir:'Direction',reset:'Reset waves'};
var langFn=null;function en(){try{return langFn&&langFn()==='en'}catch(e){return false}}
var DIRS=['Vers le haut','Vers le bas',"Du centre vers l'extérieur","De l'extérieur vers le centre"];
var KEYS=['amp','wl','speed','blur','tw','dens'];
var DEFAULT={mult:{amp:1,wl:1,speed:1,blur:0.5,tw:1.5,dens:1},on:{amp:true,wl:true,speed:true,blur:true,tw:true,dens:true},dir:0,el:{twinkle:true,spikes:true,blur:true,fog:true}};
var BASE={amp:0.38,wl:6.5,speed:1.1,blur:0.85,tw:2.2,dens:0.3};
var MINV={wl:0.8,dens:0.03};
var OFF={amp:0,speed:0,blur:0,tw:0};
var P={amp:0.38,wl:6.5,speed:0.55,blur:0.4,tw:3.3,size:1.0,dens:0.3,cam:3.0,mf:1.15,mr:1.1,inertie:1.35,near:0.7,far:140,fov:60,pitch:0.13,c1:'#00f5c4',c2:'#12b4ff',c3:'#a98bff'};

function clone(o){return JSON.parse(JSON.stringify(o))}
function load(){
  var p=clone(DEFAULT);
  try{
    var r=JSON.parse(localStorage.getItem(KEY)||'null');
    if(r&&typeof r==='object'){
      Object.assign(p.mult,r.mult||{});Object.assign(p.on,r.on||{});
      p.dir=Math.min(3,Math.max(0,Number(r.dir)||0));
      if(p.mult.speed!==0.5&&p.mult.speed!==1)p.mult.speed=1;
    }
  }catch(e){}
  return p;
}
var prefs=load();
var subs=[];
var gl=null,canvas=null,prog,U={},aGrid=0,aRand=0,aLogo=0,GL_MAX_PT=140,bufGrid,bufRand,bufLogo;
var count=0,ready=false,okFlag=false,visible=true,paused=false,raf=0,t0=0,builtDens=null,densTimer=0,colorFn=null;
var trail=new Float32Array(32*4),trailVel=new Float32Array(32*2);
var DIR={a:0,b:0,mix:1,t0:0,on:false};
var tweens={},colTw=null;
var TWEEN_MS=600,DIR_MS=1400;

var VS=`
  precision highp float;
  attribute vec2 aGrid;   // u ∈ [-1,1] (largeur), v ∈ [0,1] (profondeur)
  attribute vec4 aRand;
  attribute vec3 aLogo;        // position dans le logo (x, y, 1 = étoile du logo)
  uniform float uTime, uAspect, uTanHalf, uNear, uFar, uCamH, uPitch;
  uniform float uAmp, uK, uSpeed, uSize, uBlur, uTw, uPxH;
  uniform vec3 uC1, uC2, uC3;
  uniform vec4 uTrail[32];     // x, z, force, rayon
  uniform vec2 uTrailVel[32];  // vx, vz (courant d'air du curseur)
  uniform float uMouseF;
  uniform float uIntro, uLogoS;                 // intro (0 → 1) et taille du logo
  uniform float uSpikesOn, uTwOn, uFogOn;       // éléments activables
  uniform float uMaxPt;                         // taille max d'un point (px)
  varying vec3 vColor; varying float vBlur, vSpark, vAlpha;
  uniform float uDirA, uDirB, uDirMix;   // 0 haut, 1 bas, 2 centre → extérieur, 3 extérieur → centre

  // Hauteur de la vague selon la direction (mode 0 = vagues qui partent vers l'horizon, formule d'origine)
  float waveH(float mode, float x, float z, float t) {
    float zc = uCamH / tan(uPitch);                  // point du sol au centre de l'écran
    float d = mode < 1.5 ? z : length(vec2(x, z - zc));
    float s = (mode < 0.5 || (mode > 1.5 && mode < 2.5)) ? 1.0 : -1.0;
    return sin(d * uK - s * t + x * 0.12) * 0.62
         + sin(d * uK * 1.73 - s * t * 1.31 + x * 0.21 + 1.7) * 0.26
         + sin(d * uK * 0.57 + x * uK * 0.35 - s * t * 0.74 + 4.1) * 0.22;
  }

  void main() {
    // Profondeur logarithmique : devant l'écran jusqu'à l'horizon infini
    float z = uNear * pow(uFar / uNear, aGrid.y);
    float z0 = z;
    float x = aGrid.x * z * uTanHalf * uAspect * 1.25;

    // Vagues se propageant vers l'horizon (phase = k·z − ω·t)
    float t = uTime * uSpeed;
    // direction : transition douce entre l'ancien sens (A) et le nouveau (B)
    float h = mix(waveH(uDirA, x, z, t), waveH(uDirB, x, z, t), uDirMix);
    float hn = clamp(h / 1.1, -1.0, 1.0);
    float y = h * uAmp;

    // ---- Soulèvement fluide en poussière d'étoiles (sillage aérodynamique de 32 points) ----
    vec2 pXZ = vec2(x, z);
    float F = 0.0;
    vec2 flowVel = vec2(0.0);
    vec2 swirlVec = vec2(0.0);
    float Rm = 0.0;

    for (int i = 0; i < 32; i++) {
      vec4 tr = uTrail[i];
      if (tr.z < 0.0015) continue;
      vec2 d = pXZ - tr.xy;
      // Noyau gaussien doux pour une transition sans bordure nette
      float w = exp(-dot(d, d) / (tr.w * tr.w * 1.15)) * tr.z;
      F += w;
      Rm += tr.w * w;
      flowVel += uTrailVel[i] * w;
      // Légère poussée radiale et tangentielle (tourbillon de sillage)
      vec2 tang = vec2(-d.y, d.x);
      swirlVec += (d * 0.22 + tang * 0.38) * w;
    }

    float lift = 0.0;
    if (F > 0.0015) {
      Rm /= F;
      flowVel /= F;
      swirlVec /= F;

      // Enveloppe quintique ultra-smooth : décollage progressif et retombée apesanteur
      float rawLift = clamp(F * 0.85, 0.0, 1.0);
      lift = rawLift * rawLift * rawLift * (rawLift * (rawLift * 6.0 - 15.0) + 10.0);

      // Turbulence harmonique lente propre à chaque grain de poussière
      float phase1 = uTime * (0.85 + aRand.x * 1.35) + aRand.w * 6.2831;
      float phase2 = uTime * (0.55 + aRand.y * 0.95) + aRand.z * 6.2831;
      vec2 drift = vec2(
        sin(phase1) * 0.65 + cos(phase2 * 1.3) * 0.35,
        cos(phase1 * 0.9) * 0.65 + sin(phase2) * 0.35
      ) * Rm * (0.18 + aRand.y * 0.42);

      // Le grain est emporté par le courant d'air du curseur + tourbillon doux + flottement
      float grainInertia = 0.45 + aRand.z * 0.85;
      pXZ += (flowVel * 0.32 * grainInertia + swirlVec * 0.28 + drift) * lift;

      // Élévation verticale en nuage de poussière légère
      float floatWave = 0.88 + 0.12 * sin(uTime * 2.1 + aRand.x * 18.0);
      y += lift * uMouseF * Rm * (0.22 + aRand.z * 1.45) * floatWave;
    }
    x = pXZ.x; z = pXZ.y;

    // ---- INTRO : logo CG en étoiles qui se transforme en vague ----
    float introA = 1.0, introSharp = 0.0, introBoost = 1.0;
    if (uIntro < 1.0) {
      float cpI = cos(uPitch), spI = sin(uPitch);
      if (aLogo.z > 0.5) {
        // position de l'étoile dans le logo, face à la caméra
        float D = 6.0;
        vec3 c = vec3(aLogo.x * uLogoS * D * uTanHalf, aLogo.y * uLogoS * D * uTanHalf, D);
        c.xy += vec2(sin(uTime * 1.7 + aRand.w * 30.0), cos(uTime * 1.3 + aRand.x * 30.0)) * 0.004 * D;
        vec3 L = vec3(c.x, uCamH + c.y * cpI - c.z * spI, c.y * spI + c.z * cpI);
        // envol vers sa place dans la vague (chaque étoile part à son moment)
        float st0 = 0.50 + aRand.x * 0.16;
        float f = smoothstep(st0, st0 + 0.26, uIntro);
        f = f * f * (3.0 - 2.0 * f);
        vec3 Pp = mix(L, vec3(x, y, z), f);
        Pp.y += sin(f * 3.14159) * (0.3 + aRand.y * 0.9);
        Pp.x += sin(f * 3.14159) * (aRand.z - 0.5) * 2.2;
        x = Pp.x; y = Pp.y; z = Pp.z;
        introA = smoothstep(0.30, 0.42, uIntro);
        introSharp = 1.0 - f;
        introBoost = 1.0 + 1.1 * (1.0 - f);
      } else {
        // le reste de la vague apparaît de l'horizon vers l'écran
        float s0 = 0.60 + (1.0 - aGrid.y) * 0.22 + aRand.x * 0.06;
        float ap = smoothstep(s0, s0 + 0.14, uIntro);
        introA = ap;
        y -= (1.0 - ap) * 0.25;
      }
    }

    // Caméra inclinée vers la plage d'étoiles
    float dy = y - uCamH;
    float cp = cos(uPitch), sp = sin(uPitch);
    float yc = dy * cp + z * sp;
    float zc = z * cp - dy * sp;

    gl_Position = vec4(x / (uTanHalf * uAspect), yc / uTanHalf, 0.0, zc);
    if (zc < 0.05) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);

    // Flou bokeh dans les parties creuses des vagues (les grains soulevés redeviennent nets)
    float blur = smoothstep(0.15, -0.85, hn) * uBlur * (1.0 - lift * 0.92) * (1.0 - introSharp);
    vBlur = blur;

    // Taille en pixels
    float px = uSize * 0.022 / (zc * uTanHalf) * uPxH * (0.6 + aRand.x * 0.8);
    px *= 1.0 + blur * 3.2;
    float a = 1.0;
    if (px < 1.5) { a *= px / 1.5; px = 1.5; }
    gl_PointSize = min(px, uMaxPt);   // limite proportionnelle à l'écran (4K)

    // Scintillement
    float tw = 0.5 + 0.5 * sin(uTime * uTw * (1.0 + introSharp * 1.8) * (0.4 + aRand.z * 1.6) + aRand.w * 6.2831);
    tw = pow(tw, 3.0);
    tw = mix(0.55, tw, uTwOn);
    float crest = smoothstep(0.35, 1.0, hn);
    float intensity = (0.18 + 0.82 * tw) * (0.75 + crest * 0.6) * (1.0 + lift * 1.25) * introBoost;

    // Brouillard vers l'horizon + fondu au premier plan
    float fog = mix(1.0, 1.0 - smoothstep(uFar * 0.35, uFar, z), uFogOn);
    float nearFade = smoothstep(uNear, uNear * 2.2, z);

    a *= intensity * fog * nearFade / pow(1.0 + blur * 3.2, 1.25) * introA;
    vAlpha = a;
    vSpark = max(max(tw * (1.0 - blur) * smoothstep(3.0, 9.0, px), lift * tw * 0.75), introSharp * tw) * uSpikesOn;

    // Éclaircissement au premier plan + éveil de fines poussières sous le passage de la souris
    float keep = mix(clamp(pow(z0 / 10.0, 1.7), 0.015, 1.0), 1.0, lift * 0.88);
    float rk = fract(aRand.z * 7.137 + aRand.w * 3.71);
    if (rk > keep) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha *= smoothstep(keep, keep - 0.08, rk);

    vec3 col = aRand.y < 0.55 ? uC1 : (aRand.y < 0.85 ? uC2 : uC3);
    vColor = col;
  }`;
var FS=`
  precision mediump float;
  varying vec3 vColor; varying float vBlur, vSpark, vAlpha;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float r = sqrt(r2);
    // Étoile nette
    float core = exp(-r2 * 16.0) + exp(-r2 * 4.0) * 0.25;
    // Disque bokeh dans les creux
    float disc = smoothstep(1.0, 0.82, r) * (0.55 + 0.45 * r2) * 0.55;
    float shape = mix(core, disc + exp(-r2 * 3.0) * 0.15, vBlur);
    // Aigrettes de scintillement
    float spikes = (exp(-abs(p.x) * 28.0) * exp(-abs(p.y) * 2.6)
                  + exp(-abs(p.y) * 28.0) * exp(-abs(p.x) * 2.6)) * vSpark * 0.7;
    vec3 c = vColor * (shape + spikes) * vAlpha;
    gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
  }`;

var hex=function(h){return[1,3,5].map(function(i){return parseInt(h.substr(i,2),16)/255})};
var toRgb=function(h){return[1,3,5].map(function(i){return parseInt(h.substr(i,2),16)})};
var toHex=function(a){return'#'+a.map(function(v){return Math.round(v).toString(16).padStart(2,'0')}).join('')};
var easeIO=function(k){return k<0.5?4*k*k*k:1-Math.pow(-2*k+2,3)/2};
function mixHex(a,b,t){var pa=toRgb(a),pb=toRgb(b);return toHex(pa.map(function(x,i){return x+(pb[i]-x)*t}))}
function norm(c,d){c=String(c||'').trim();if(/^#[0-9a-f]{3}$/i.test(c))c='#'+c[1]+c[1]+c[2]+c[2]+c[3]+c[3];return /^#[0-9a-f]{6}$/i.test(c)?c.toLowerCase():d}

function compile(type,src){var s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s)||'shader');return s}

function build(){
  var k=Math.sqrt(P.dens),cols=Math.round(400*k),rows=Math.round(560*k);
  count=cols*rows;
  var g=new Float32Array(count*2),r=new Float32Array(count*4),i=0,x,y;
  for(y=0;y<rows;y++)for(x=0;x<cols;x++,i++){
    g[i*2]=((x+Math.random())/cols)*2-1;g[i*2+1]=(y+Math.random())/rows;
    r[i*4]=Math.random();r[i*4+1]=Math.random();r[i*4+2]=Math.random();r[i*4+3]=Math.random();
  }
  gl.bindBuffer(gl.ARRAY_BUFFER,bufGrid);gl.bufferData(gl.ARRAY_BUFFER,g,gl.STATIC_DRAW);gl.enableVertexAttribArray(aGrid);gl.vertexAttribPointer(aGrid,2,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER,bufRand);gl.bufferData(gl.ARRAY_BUFFER,r,gl.STATIC_DRAW);gl.enableVertexAttribArray(aRand);gl.vertexAttribPointer(aRand,4,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER,bufLogo);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(count*3),gl.STATIC_DRAW);gl.enableVertexAttribArray(aLogo);gl.vertexAttribPointer(aLogo,3,gl.FLOAT,false,0,0);
}

function resize(){
  if(!canvas||!gl)return;
  var dpr=Math.min(window.devicePixelRatio||1,2),w=innerWidth*dpr,h=innerHeight*dpr,cap=2560*1440;
  if(w*h>cap){var f=Math.sqrt(cap/(w*h));w*=f;h*=f}
  canvas.width=Math.max(2,Math.round(w));canvas.height=Math.max(2,Math.round(h));
  gl.viewport(0,0,canvas.width,canvas.height);
}

function target(k){return prefs.on[k]?Math.max(MINV[k]||0,BASE[k]*prefs.mult[k]):(k in OFF?OFF[k]:BASE[k])}

function themeCols(){
  var a='#7c5cff',b='#c06bff';
  try{var c=colorFn&&colorFn();if(c){a=norm(c[0],a);b=norm(c[1],b)}}catch(e){}
  var lift=function(c){return mixHex(c,'#ffffff',0.28)};
  return[lift(a),lift(mixHex(a,b,0.5)),lift(b)];
}

function rebuildDensity(){
  clearTimeout(densTimer);
  if(canvas)canvas.style.opacity='0';
  densTimer=setTimeout(function(){if(ready)build();if(canvas)canvas.style.opacity=''},260);
}

function applyTargets(instant){
  var now=performance.now();
  ['amp','wl','speed','blur','tw'].forEach(function(k){
    var to=target(k);
    if(instant){P[k]=to;delete tweens[k]}
    else if((!tweens[k]||tweens[k].to!==to)&&Math.abs(P[k]-to)>1e-6)tweens[k]={from:P[k],to:to,t0:now};
  });
  var dTo=target('dens');
  if(builtDens===null){P.dens=dTo;builtDens=dTo}
  else if(dTo!==builtDens){P.dens=dTo;builtDens=dTo;if(ready)rebuildDensity()}
  var wanted=themeCols();
  if(instant){P.c1=wanted[0];P.c2=wanted[1];P.c3=wanted[2];colTw=null}
  else if([P.c1,P.c2,P.c3].join()!==wanted.join())colTw={from:[P.c1,P.c2,P.c3].map(toRgb),to:wanted.map(toRgb),t0:now};
  if(prefs.dir!==DIR.b){
    DIR.a=DIR.mix<0.5?DIR.a:DIR.b;DIR.b=prefs.dir;DIR.mix=instant?1:0;DIR.t0=now;DIR.on=!instant;
    if(instant)DIR.a=DIR.b;
  }
}

function setWave(p){
  prefs=p;
  try{localStorage.setItem(KEY,JSON.stringify(p))}catch(e){}
  if(okFlag)applyTargets(false);
  subs=subs.filter(function(f){return !f.root||f.root.isConnected});
  subs.forEach(function(f){f(p)});
}

function stepTweens(now){
  Object.keys(tweens).forEach(function(k){
    var tw=tweens[k],e=Math.min(1,(now-tw.t0)/TWEEN_MS);
    P[k]=tw.from+(tw.to-tw.from)*easeIO(e);
    if(e>=1){P[k]=tw.to;delete tweens[k]}
  });
  if(colTw){
    var e=Math.min(1,(now-colTw.t0)/TWEEN_MS),q=easeIO(e);
    var v=colTw.from.map(function(f,i){return toHex(f.map(function(x,j){return x+(colTw.to[i][j]-x)*q}))});
    P.c1=v[0];P.c2=v[1];P.c3=v[2];
    if(e>=1)colTw=null;
  }
  if(DIR.on){
    var k=Math.min(1,(now-DIR.t0)/DIR_MS);DIR.mix=easeIO(k);
    if(k>=1){DIR.a=DIR.b;DIR.mix=1;DIR.on=false}
  }
}

function frame(){
  raf=requestAnimationFrame(frame);
  if(!gl||!ready||!visible||document.hidden)return;
  var now=performance.now();
  if(paused){t0+=now-(frame.last||now);frame.last=now;return}
  frame.last=now;
  var t=(now-t0)/1000;
  stepTweens(now);
  var E=prefs.el;
  gl.uniform4fv(U.uTrail,trail);gl.uniform2fv(U.uTrailVel,trailVel);gl.uniform1f(U.uMouseF,P.mf);
  gl.uniform1f(U.uIntro,1);gl.uniform1f(U.uLogoS,0.6);
  gl.uniform1f(U.uSpikesOn,E.spikes?1:0);gl.uniform1f(U.uTwOn,E.twinkle?1:0);gl.uniform1f(U.uFogOn,E.fog?1:0);
  gl.uniform1f(U.uMaxPt,Math.min(GL_MAX_PT,(140*canvas.height)/1080));
  gl.uniform1f(U.uDirA,DIR.a);gl.uniform1f(U.uDirB,DIR.b);gl.uniform1f(U.uDirMix,DIR.mix);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform1f(U.uTime,t);gl.uniform1f(U.uAspect,canvas.width/canvas.height);
  gl.uniform1f(U.uTanHalf,Math.tan(P.fov*Math.PI/360));gl.uniform1f(U.uNear,P.near);gl.uniform1f(U.uFar,P.far);
  gl.uniform1f(U.uCamH,P.cam);gl.uniform1f(U.uPitch,P.pitch);gl.uniform1f(U.uAmp,P.amp);
  gl.uniform1f(U.uK,2*Math.PI/P.wl);gl.uniform1f(U.uSpeed,P.speed);gl.uniform1f(U.uSize,P.size);
  gl.uniform1f(U.uBlur,E.blur?P.blur:0);gl.uniform1f(U.uTw,P.tw);gl.uniform1f(U.uPxH,canvas.height);
  gl.uniform3fv(U.uC1,hex(P.c1));gl.uniform3fv(U.uC2,hex(P.c2));gl.uniform3fv(U.uC3,hex(P.c3));
  gl.drawArrays(gl.POINTS,0,count);
}

function init(cv,opts){
  if(gl)return okFlag;
  canvas=cv;colorFn=opts&&opts.colors;langFn=opts&&opts.lang;
  try{
    gl=cv.getContext('webgl',{antialias:false,premultipliedAlpha:true,alpha:true});
    if(!gl)return false;
    prog=gl.createProgram();
    gl.attachShader(prog,compile(gl.VERTEX_SHADER,VS));gl.attachShader(prog,compile(gl.FRAGMENT_SHADER,FS));
    gl.linkProgram(prog);gl.useProgram(prog);
    ['uTime','uAspect','uTanHalf','uNear','uFar','uCamH','uPitch','uAmp','uK','uSpeed','uSize','uBlur','uTw','uPxH','uC1','uC2','uC3','uTrail','uTrailVel','uMouseF','uIntro','uLogoS','uSpikesOn','uTwOn','uFogOn','uMaxPt','uDirA','uDirB','uDirMix'].forEach(function(n){U[n]=gl.getUniformLocation(prog,n)});
    aGrid=gl.getAttribLocation(prog,'aGrid');aRand=gl.getAttribLocation(prog,'aRand');aLogo=gl.getAttribLocation(prog,'aLogo');
    GL_MAX_PT=gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]||140;
    bufGrid=gl.createBuffer();bufRand=gl.createBuffer();bufLogo=gl.createBuffer();
    gl.disable(gl.DEPTH_TEST);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);gl.clearColor(0,0,0,0);
  }catch(e){gl=null;okFlag=false;return false}
  okFlag=true;t0=performance.now();
  DIR.a=DIR.b=prefs.dir;DIR.mix=1;
  applyTargets(true);
  addEventListener('resize',resize);
  build();resize();ready=true;
  raf=requestAnimationFrame(frame);
  return true;
}

/* ---------- panneau de réglages ---------- */
function injectCss(){
  if(document.getElementById('cgw-css'))return;
  var s=document.createElement('style');s.id='cgw-css';
  s.textContent='.cgw .r{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin:12px 0;font-size:.86rem;color:#e2e8f0}'+
  '.cgw .r.off{color:#64748b}.cgw label{display:flex;align-items:center;gap:8px;min-width:0}.cgw label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'+
  '.cgw input[type=checkbox]{width:15px;height:15px;accent-color:var(--accent,#a98bff);cursor:pointer;flex:none}'+
  '.cgw .b{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-start;padding-left:23px}'+
  '.cgw button.o{min-width:40px;padding:4px 7px;border-radius:8px;font:700 .72rem/1 inherit;color:#cbd5e1;background:#00000040;border:1px solid #ffffff1a;cursor:pointer;transition:background .2s,border-color .2s}'+
  '.cgw button.o:hover:not(:disabled){background:#ffffff1a}.cgw button.o.on{border-color:#ffffffb3;background:#ffffff26;color:#fff}.cgw button.o:disabled{opacity:.4;cursor:default}'+
  '.cgw .dirs{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0}.cgw .dirs button.o{min-width:0;padding:7px 6px;font-weight:600;line-height:1.2}'+
  '.cgw .rs{width:100%;margin-top:12px;padding:8px;border-radius:10px;font:700 .74rem/1 inherit;color:#e2e8f0;background:transparent;border:1px solid #ffffff2e;cursor:pointer}.cgw .rs:hover{background:#ffffff14}';
  document.head.appendChild(s);
}
function mountPanel(host){
  injectCss();
  var root=document.createElement('div');root.className='cgw';host.appendChild(root);
  function render(){
    var h='';
    KEYS.forEach(function(k){
      h+='<div class="r'+(prefs.on[k]?'':' off')+'"><label><input type="checkbox" data-on="'+k+'"'+(prefs.on[k]?' checked':'')+'><span>'+(en()?EN.labels[k]:LABELS[k])+'</span></label><div class="b">';
      OPTS[k].forEach(function(m){h+='<button type="button" class="o'+(prefs.on[k]&&Math.abs(prefs.mult[k]-m)<0.01?' on':'')+'" data-k="'+k+'" data-m="'+m+'"'+(prefs.on[k]?'':' disabled')+'>×'+m+'</button>'});
      h+='</div></div>';
    });
    h+='<div style="font-size:.86rem;color:#e2e8f0;margin-top:12px">'+(en()?EN.dir:'Direction')+'</div><div class="dirs">';
    (en()?EN.dirs:DIRS).forEach(function(d,i){h+='<button type="button" class="o'+(prefs.dir===i?' on':'')+'" data-d="'+i+'">'+d+'</button>'});
    h+='</div><button type="button" class="rs" data-reset="1">'+(en()?EN.reset:'Réinitialiser les vagues')+'</button>';
    root.innerHTML=h;
  }
  root.addEventListener('change',function(e){var k=e.target.getAttribute&&e.target.getAttribute('data-on');if(!k)return;var p=clone(prefs);p.on[k]=e.target.checked;setWave(p)});
  root.addEventListener('click',function(e){
    var b=e.target.closest&&e.target.closest('button');if(!b)return;
    var p=clone(prefs);
    if(b.hasAttribute('data-reset')){setWave(clone(DEFAULT));return}
    if(b.hasAttribute('data-d')){p.dir=+b.getAttribute('data-d');setWave(p);return}
    var k=b.getAttribute('data-k');if(k){p.mult[k]=+b.getAttribute('data-m');setWave(p)}
  });
  render.root=root;subs.push(render);render();
}

window.CGWave={
  init:init,
  get ok(){return okFlag},
  refreshColors:function(){if(okFlag)applyTargets(false)},
  setVisible:function(v){visible=v;if(canvas)canvas.style.display=v?'block':'none'},
  pause:function(v){paused=!!v;if(!v)frame.last=0},
  reset:function(){setWave(clone(DEFAULT))},
  mountPanel:mountPanel,
  get prefs(){return prefs}
};
})();
