/** 时间的尽头 · Piora 动态背景
 * The source gallery renders the glass, metal, shadows and tides into optical
 * plates. This worker projects and animates the sand with Three.js and composites
 * the plates locally. Click the background to move from dusk to dawn to night.
 * Run bake-wallpaper.mjs to produce the single importable last-light.js.
 */
const atlas=/* PACKED OPTICS */ null;
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi));
const mix=(a,b,t)=>a+(b-a)*t;
const ease=(a,b,t)=>mix(a,b,t*t*(3-2*t));
const damp=(a,b,rate,dt)=>mix(a,b,1-Math.exp(-rate*dt));

async function bitmap(encoded) {
  const str=atob(encoded),bytes=new Uint8Array(str.length);
  for(let i=0;i<str.length;i++)bytes[i]=str.charCodeAt(i);
  return createImageBitmap(new Blob([bytes],{type:"image/webp"}));
}
function scratch(w,h,alpha=false) {
  return new OffscreenCanvas(w,h).getContext("2d",{alpha});
}
function grains(count) {
  let seed=76017;
  function next(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;}
  return Array.from({length:count},()=>({phase:next(),reach:next(),angle:next()*Math.PI*2,light:next(),family:next()}));
}

export default async function createEffect(ctx) {
  const T=ctx.THREE,W=atlas.width,H=atlas.height;
  const display=ctx.canvas.getContext("2d",{alpha:false});
  const composed=scratch(W,H),first=scratch(W,H),second=scratch(W,H);
  const frames=atlas.skies.map(()=>({base:null,strip:null}));
  const camera=new T.PerspectiveCamera(35,W/H,.15,220);
  camera.setViewOffset(W,H,(.5-.707)*W,0,W,H);
  camera.position.set(Math.sin(.22)*Math.cos(.127)*18.4,3.02+Math.sin(.127)*18.4,Math.cos(.22)*Math.cos(.127)*18.4);
  camera.lookAt(0,3.02,0);camera.updateMatrixWorld();
  const point=new T.Vector3();
  function project(x,y,z){
    point.set(x,4.02+y,z).project(camera);
    point.set((point.x*.5+.5)*W,(.5-point.y*.5)*H,0);
    return point;
  }
  const pool=project(0,-4.02,0).clone(),sand=grains(236),stars=grains(125);
  const glint=scratch(32,32,true),lamp=glint.createRadialGradient(16,16,0,16,16,16);
  lamp.addColorStop(0,"rgba(255,249,212,.97)");lamp.addColorStop(.13,"rgba(255,205,125,.76)");
  lamp.addColorStop(.36,"rgba(255,173,72,.21)");lamp.addColorStop(1,"rgba(246,153,57,0)");
  glint.fillStyle=lamp;glint.fillRect(0,0,32,32);
  let w=1,h=1,disposed=false,frozen=Boolean(ctx.reducedMotion);
  let share=.63,flow=0,scene=0,sky=0,tide=1,slack=0,velocity=.027;
  let time=0,water=0,pulse=5,side=0,lift=0,lastPaint=-5,cachedShare=-1,cachedSky=-1;

  function fillBounds(){
    let high=1;
    while(high<atlas.shares.length-1 && atlas.shares[high]<share)high++;
    const low=high-1;
    return {low,high,t:clamp((share-atlas.shares[low])/(atlas.shares[high]-atlas.shares[low]),0,1)};
  }
  function plate(g,idx,fill){
    const {base,strip}=frames[idx];
    g.globalAlpha=1;g.drawImage(base,0,0,W,H);
    if(!strip)return;
    const x=atlas.patchX,sw=atlas.patchWidth;
    g.drawImage(strip,fill.low*sw,0,sw,H,x,0,sw,H);
    if(fill.t>.001){
      g.globalAlpha=fill.t;g.drawImage(strip,fill.high*sw,0,sw,H,x,0,sw,H);g.globalAlpha=1;
    }
  }
  function compose(fill) {
    if(Math.abs(cachedShare-share)<.002&&Math.abs(cachedSky-sky)<.004)return;
    let a=Math.floor(sky),b=Math.min(3,a+1);
    while(a>0&&!frames[a].base)a--;
    if(!frames[b].base)b=a;
    const blend=b===a?0:clamp((sky-a)/(b-a),0,1);
    plate(first,a,fill);
    composed.globalAlpha=1;composed.drawImage(first.canvas,0,0);
    if(blend>.001){
      plate(second,b,fill);composed.globalAlpha=ease(0,1,blend);
      composed.drawImage(second.canvas,0,0);composed.globalAlpha=1;
    }
    cachedShare=share;cachedSky=sky;
  }
  function drawWater(g){
    const begins=H*.43,foot=H*.748;
    for(let y=Math.floor(begins);y<H;y+=7){
      const depth=(y-begins)/(H-begins);
      const dx=(Math.sin(y*.079+water*.83)+.54*Math.sin(y*.27-water*.64))*(.15+depth*.97);
      const sh=Math.min(7,H-y);
      if(y<foot){
        g.drawImage(composed.canvas,0,y,atlas.patchX,sh,dx,y,atlas.patchX,sh);
        const right=atlas.patchX+atlas.patchWidth;
        g.drawImage(composed.canvas,right,y,W-right,sh,right+dx,y,W-right,sh);
      }else{
        g.drawImage(composed.canvas,0,y,W,sh,dx,y,W,sh);
      }
    }
    if(pulse<3.3){
      const t=pulse/3.3;
      g.strokeStyle='rgba(255,217,152,'+((1-t)*.25)+')';g.lineWidth=1-t*.54;
      g.beginPath();g.ellipse(pool.x,pool.y,5+157*t,1+22*t,0,0,Math.PI*2);g.stroke();
    }
  }
  function sparkle(g,x,y,r){
    g.drawImage(glint.canvas,x-r,y-r,2*r,2*r);
    g.fillStyle="#fff4d1";g.fillRect(x-.5,y-r*.38,1,r*.76);
    g.fillRect(x-r*.27,y-.45,r*.54,.9);
  }
  function liveSand(g,fill){
    const A=atlas.levels[fill.low],B=atlas.levels[fill.high];
    const bottom=mix(A.bottom,B.bottom,fill.t),top=mix(A.top,B.top,fill.t),landing=Math.min(-.087,bottom+.724);
    const still=clamp(sky-2,0,1),flux=clamp(Math.abs(velocity)/.027,0,1)*(1-still);
    if(share>.0001&&share<.9999&&flux>.003){
      g.globalAlpha=flux;
      for(const grain of sand){
        const t=((grain.phase+flow*(.86+.26*grain.reach))%1+1)%1, r=grain.reach;
        let spread, y;
        if(grain.family<.12){
          spread=.025+t*(.11+.42*r);
          y=bottom+Math.max(0,.77-.55*Math.sqrt(spread*spread+.007))+.011+Math.sin(t*Math.PI)*(.04+.09*r);
        }else if(grain.family<.18){
          spread=(.05+.41*t)*Math.sqrt(r);
          y=top-.21*Math.exp(-7.2*spread*spread)+.016;
        }else{
          const grav=t*(.29+.71*t);
          spread=(.026+.052*grav)*Math.sqrt(r);
          y=mix(-.015,landing,grav);
        }
        const p=project(Math.cos(grain.angle)*spread,y,Math.sin(grain.angle)*spread);
        const size=.43+grain.light*.80;
        g.fillStyle=grain.light>.77?"#ffefbc":grain.light>.41?"#dca755":"#a77d45";
        g.fillRect(p.x-size*.45,p.y,size,size*(.90+r*.59));
      }
      g.globalAlpha=1;
    }
    const phase=((flow*.55+.49)%1+1)%1;
    const lastY=mix(mix(-.04,landing,phase*phase),-.14,still);
    const p=project(.003,lastY,.02);
    sparkle(g,p.x,p.y,3.4+still*3.4+Math.sin(time*2.)*.55);
  }
  function drawStars(g){
    g.fillStyle="#d7e9ff";
    for(const star of stars){
      const y=H*star.reach*.36;
      const glow=Math.max(0,Math.sin(time*.63+star.angle*11.));
      g.globalAlpha=(.08+.38*glow)*(.28+.72*clamp(sky-1.35,0,1));
      const size=.36+.78*star.light;
      g.fillRect(W*star.phase+.6*Math.sin(water*.08+star.angle),y,size,size);
    }
    g.globalAlpha=1;
  }
  function paint(){
    if(disposed)return;
    const fill=fillBounds();compose(fill);
    const wide=clamp((w/h-.83)/.7,0,1),anchor=ease(.50,.707,wide);
    const scale=Math.max(w/W,h/H)*1.018,sw=scale*W,sh=scale*H;
    const left=clamp(w*anchor-sw*.707+side*scale*4.2,w-sw,0),top=clamp((h-sh)*.50+lift*scale*2,h-sh,0);
    display.setTransform(scale,0,0,scale,left,top);
    display.globalAlpha=1;display.drawImage(composed.canvas,0,0);
    drawWater(display);drawStars(display);liveSand(display,fill);
    lastPaint=time;
  }
  function resize(width,height,dpr){
    const ratio=Math.min(dpr||1,1.2,Math.sqrt(1350000/(Math.max(1,width)*Math.max(1,height))));
    w=Math.max(1,Math.round(width*ratio));h=Math.max(1,Math.round(height*ratio));
    ctx.canvas.width=w;ctx.canvas.height=h;
    display.imageSmoothingEnabled=true;display.imageSmoothingQuality="low";paint();
  }
  function update(frame={}){
    frozen=Boolean(frame.paused||ctx.reducedMotion);
    const dt=frozen?0:clamp(frame.delta??.033,0,.1);
    time+=dt;
    const target=[0,2,3][scene];
    sky=frozen?target:damp(sky,target,1.44,dt);if(Math.abs(sky-target)<.006)sky=target;
    const desired=scene===2?0:scene===1?-.048:slack>0?0:tide*.026;
    velocity=scene===2?0:damp(velocity,desired,5.2,dt);
    if(scene===0)slack=Math.max(0,slack-dt);
    const previous=share;share=clamp(share-velocity*dt,0,1);
    flow+=(previous-share)*32;water+=dt*(scene===1?-.82:scene===2?.10:1);pulse+=dt;
    if(!slack&&scene===0&&((share===0&&tide===1)||(share===1&&tide===-1))){tide*=-1;slack=2.9;velocity=0;}
    if(share===0||share===1)velocity=0;
    side=damp(side,(frame.pointerX||0)*(frame.pointerActive||0),3,dt);
    lift=damp(lift,(frame.pointerY||0)*(frame.pointerActive||0),3,dt);
    if(time-lastPaint>1/25||frozen)paint();
  }
  function onGreet(){scene=(scene+1)%3;pulse=0;slack=0;tide=1;if(frozen)update({paused:true,delta:0});}
  function dispose(){disposed=true;for(const pair of frames){pair.base?.close();pair.strip?.close();}}
  frames[0].base=await bitmap(atlas.skies[0][0]);
  resize(ctx.width||1,ctx.height||1,ctx.dpr);
  async function loadRest(){
    for(let i=0;i<frames.length;i++){
      for(const [name,encoded] of [["base",atlas.skies[i][0]],["strip",atlas.skies[i][1]]]){
        if(frames[i][name]||disposed)continue;
        const img=await bitmap(encoded);
        if(disposed){img.close();return;}
        frames[i][name]=img;cachedSky=-1;
        if(frozen)paint();
      }
    }
  }
  void loadRest();
  return {update,resize,onGreet,dispose};
}
