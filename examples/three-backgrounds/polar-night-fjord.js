// @title 极夜峡湾 · 雪幕
// @mode dark
// @accent #77E4CD
// 源自 deepseek-flash 的《极夜峡湾》，手工精修地貌、光幕、倒影和交互。
export default function createEffect(ctx) {
  const T = ctx.THREE;
  const canvas = ctx.canvas;
  const renderer = new T.WebGLRenderer({ canvas, alpha: false, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(ctx.dpr);
  renderer.setSize(ctx.width, ctx.height, false);

  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // --- Seeded noise texture (small, tiled) ---
  const TS = 256;
  const data = new Uint8Array(TS * TS * 4);
  let seed = 1337;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < TS * TS; i++) {
    data[i * 4] = Math.floor(rnd() * 255);
    data[i * 4 + 1] = Math.floor(rnd() * 255);
    data[i * 4 + 2] = Math.floor(rnd() * 255);
    data[i * 4 + 3] = 255;
  }
  const noiseTex = new T.DataTexture(data, TS, TS, T.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = T.RepeatWrapping;
  noiseTex.minFilter = noiseTex.magFilter = T.LinearFilter;
  noiseTex.needsUpdate = true;

  // 用高度场生成冰蚀岩面，按光照和坡度分开雪、冰与裸岩。纹理只在启动时烘焙一次。
  const W = 2240, H = 888, S = 1344;
  const surface = new Uint8Array(W * H * 4);
  const sat = x => Math.min(1, Math.max(0, x));
  const blend = (l,r,a) => l + (r-l)*a;
  const ease = t => t*t*(3-2*t);
  function n(x, y) {
    const i = Math.floor(x), j = Math.floor(y), f = ease(x-i), g = ease(y-j);
    const a = (j & 255) << 10, b = ((j + 1) & 255) << 10;
    const u = (i & 255) << 2, v = ((i + 1) & 255) << 2;
    return blend(blend(data[a+u],data[a+v],f),blend(data[b+u],data[b+v],f),g)/255;
  }
  function relief(x,y) {
    const w = n(x*0.4+4.2,y*0.31+17.5);
    const m = n(x+2.0*w,y-1.7*w);
    const r = n(2.28*x+w+1.3*m,2.32*y+14.2);
    const s = n(5.6*x+1.8*r,5.9*y-w+10.6);
    const t = n(13.4*x+r,13.2*y+3.2*s);
    const k = n(31.2*x+1.9*t,33.4*y+2.1*s);
    return (0.43*Math.abs(2*m-1)+0.26*Math.abs(2*r-1)
      +0.16*Math.abs(2*s-1)+0.1*Math.abs(2*t-1)+0.05*Math.abs(2*k-1));
  }
  function ranges(points, depth, freq, scale, air, shift, seed, snowLine) {
    const left = Math.max(0,Math.round((points[0]+0.04)*W/1.08));
    const right = Math.min(W,Math.round((points[points.length-2]+0.04)*W/1.08));
    const ridge = new Float32Array(W);
    for(let i=left,p=0;i<right;i++){
      const x=i*1.08/W-0.04;
      while(p < points.length-4 && x > points[p+2]) p+=2;
      const v=sat((x-points[p])/(points[p+2]-points[p]));
      const l=blend(points[p+1],points[p+3],0.8*v+0.2*ease(v));
      ridge[i]=Math.max(0,l + Math.min(l*.8,scale)*(
        0.62*(0.39-relief(freq*x*.755,seed)) + 0.081*(n(x*freq*17,seed+4)-.5) +
        0.037*(n(x*freq*48,seed+8)-.5)));
    }
    let last = new Float32Array(W), row = new Float32Array(W);
    const cracks = new Float32Array(W), unlit = new Float32Array(W);
    const worldDepth = (0.095+0.49*scale)*depth/178;

    for(let j=0;j<=depth;j++){
      const d=j/depth;
      const zd = Math.pow(d,0.84);
      let lightline=0;
      for(let i=left;i<right;i++){
        const x=i*1.08/W-0.04;
        const bend=d*(shift+.053*(n(x*12,seed+d*1.8)-.5)+.016*(n(x*23,seed+d*3.7)-.5))
          +.005*Math.sin(d*8.3)*(n(x*19,seed+1.3*d)-.5);
        const r=(i-bend*W/1.08);
        const idx=Math.max(left,Math.min(right-1,Math.floor(r)));
        const fadeIn=points[1]===0?ease(sat((i-left)/(W*.064))):1;
        const fadeOut=points[points.length-1]===0?ease(sat((right-1-i)/(W*.043))):1;
        const a=blend(ridge[idx],ridge[Math.min(idx+1,right-1)],sat(r-idx))*fadeIn*fadeOut;
        if(a<0.00001){row[i]=0;continue;}
        const u=(x-bend)*freq+.36*(n(x*36,seed+d*5)-.45);
        const z=seed+3.3*d;
        const v=relief(u,z);
        const crack=n(u*23.4+v*1.7+5.8*d,z*5.4);
        const gravel=n(u*58.2-9.5*d,z*22.4+0.6*v);
        const diff=(.39-v)*.79+(crack-.5)*.081+(gravel-.5)*.042;
        const h=a*(1-zd) + diff*Math.min(a*.83,scale)*Math.min(1,7.3*d,4*(1-d));
        const cut=sat((d-.46)*1.85);
        const val=Math.max(0,h - cut*cut*.006);
        row[i]=val;
        cracks[i]=.56*crack+.29*gravel+.15*n(u*6,z);
        unlit[i]=sat(0.22+155*(val-lightline));
        lightline=Math.max(lightline-.61*1.78/W,val);
      }
      if(j>0) for(let i=left+1;i<right-1;i++){
        const y0=Math.min(H,Math.round(last[i]*S));
        const y1=Math.min(H,Math.round(row[i]*S));
        if(y0<=y1)continue;
        const x=i*1.08/W-0.04, h=last[i];
        const dx=(last[i+1]-last[i-1])*W/3.78;
        const dz=(last[i]-row[i])*depth/worldDepth;
        const span=Math.abs(shift)>.04?11:5;
        const face=(last[Math.min(right-1,i+span)]-last[Math.max(left,i-span)])*W/(3.78*span);
        const inv=1/Math.sqrt(1+dx*dx+dz*dz);
        const terrace=sat(.20+.325*face);
        const exposure=sat((dx*.79+0.61+dz*.075)*inv);
        const sun=exposure*(.43+.57*unlit[i]);
        const grain=cracks[i];
        const fold=n(x*260+3.2*d,18*seed+12.8*d);
        const band=n((x-shift*d)*120+0.5*fold,seed+6.7*d);
        const drift=0.29*band+0.32*grain+.13*fold;
        const above=sat((h-snowLine+.07)/.14);
        const ice=ease(sat(5.2*(.47*inv+drift+above*.435+terrace*.21-.795)));
        const shoulder=(1-d)*(1-d);
        const shadow=0.46+.54*unlit[i];
        const light=sat(.20*inv+.52*sun+.32*terrace+.11*grain+.15*shoulder);
        const snow=ice*(.32+.79*light)*(.72+.28*shadow);
        const rock=light*(.29+.71*grain)*(1-.82*ice);
        const fog=sat(air*(.55+.51*(1-sat(h/.18)))+(.07+.18*air)*Math.exp(-h*40));
        const rim=.72*Math.exp(-j*.41)*(.25+.75*sun);
        const az=0.85+0.15*Math.sin(x*8+1.8);
        const rr=blend(5+snow*133+rock*39+rim*98,110*az,fog);
        const gg=blend(9+snow*183+rock*55+rim*162,166*az,fog);
        const bb=blend(19+snow*222+rock*73+rim*186,204,fog);
        for(let k=y1;k<y0;k++){
          let at=(k*W+i)*4;
          const detail=.91+.16*rnd();
          surface[at++]=Math.min(255,rr*detail);
          surface[at++]=Math.min(255,gg*detail);
          surface[at++]=Math.min(255,bb*detail);
          surface[at]=255;
        }
      }
      const r=last; last=row; row=r;
    }
  }
  // 横向坐标和高出水线的距离。每层山脊朝谷底沿不同方向倾斜。
  ranges([-.05,.082,.12,.092,.21,.068,.267,.11,.314,.069,.345,.081,.376,.05,.415,.071,.446,.029,.485,.045,.505,.026,.535,.047,.59,.096,.64,.068,.71,.055,.82,.19,1.05,.15],77,55,.036,.65,.006,5,.012);
  ranges([-.05,.16,.018,.105,.09,.169,.141,.116,.168,.136,.216,.087,.244,.074,.275,.096,.312,.047,.337,.053,.361,.028,.41,.022,.46,0],149,29,.056,.245,.055,17,.033);
  ranges([.441,0,.495,.024,.545,.064,.576,.053,.636,.127,.671,.122,.727,.215,.756,.202,.806,.242,.866,.14,.907,.18,1.05,.327],165,28,.063,.245,-.043,41,.039);
  ranges([-.05,.125,.01,.097,.048,.098,.075,.076,.104,.089,.154,.053,.237,.019,.31,0],106,47,.034,.025,.041,31,.07);
  ranges([.521,0,.577,.029,.621,.043,.648,.084,.662,.077,.684,.127,.695,.14,.715,.164,.741,.224,.753,.219,.778,.304,.791,.31,.817,.389,.833,.358,.846,.391,.871,.481,.883,.459,.900,.411,.932,.354,.946,.327,.971,.374,.981,.344,1.05,.412],390,15.3,.096,.014,-.098,12,.159);
  ranges([.703,0,.76,.021,.825,.098,.887,.122,.915,.158,.932,.14,.963,.206,1.05,.245],177,26,.049,.002,-.086,77,.195);
  const peaks = new T.DataTexture(surface,W,H,T.RGBAFormat);
  peaks.minFilter = peaks.magFilter = T.LinearFilter;
  peaks.needsUpdate = true;

  const uniforms = {
    uPeaks: { value: peaks },
    uRes: { value: new T.Vector2(ctx.width, ctx.height) },
    uTime: { value: 0 },
    uPtr: { value: new T.Vector2(0, 0) },
    uNoise: { value: noiseTex },
    uRipple: { value: new T.Vector4(0.5, 0.5, 0, -10) }, // origin uv x/y, amplitude, start time
    uEnergy: { value: 0 }
  };

  const vert = `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `;

  const frag = `
    precision highp float;
    varying vec2 vUv;
    uniform vec2 uRes;
    uniform float uTime;
    uniform vec2 uPtr;
    uniform sampler2D uNoise;
    uniform vec4 uRipple;
    uniform float uEnergy;

    uniform sampler2D uPeaks;
    const float HZ=0.342;
    const float PI=3.14159265;
    float sat(float f){return clamp(f,0.,1.);}
    float sq(float x){return x*x;}
    float gauss(float x){return exp(-x*x);}
    vec3 noise3d(vec2 p){return texture2D(uNoise,(p+0.5)/256.).rgb;}
    float starry(vec2 uv,float scale,float count, float t){
      vec2 c=uv*scale, id=floor(c);
      vec3 seed=noise3d(id);
      vec2 q=fract(c)-.25-.5*seed.gb;
      float d=length(q);
      float k=clamp((seed.r-count)/(1.-count),0.,1.);
      float s=mix(.018,.135,k*k)+.2*scale/max(450.,uRes.y);
      return (1.-smoothstep(0.,s,d))*k*(.8+.2*sin(t*1.9+seed.b*43.))+.09*gauss(d*6.)*k*k;
    }
    // 层叠光幕，窄的绿色发射带与上方散射的蓝紫色光尾分开处理。
    vec3 veil(float x, float dy, float t, float strength, float hue, float seed) {
      float g=x*2.7+seed+.045*t;
      vec3 silk=noise3d(vec2(12.*g,.45*t+seed));
      float fold=sin(43.*g+.34*t+silk.y*3.)*.0018+.007*silk.g+.01*silk.r;
      dy-=fold;
      float q=g+.034*silk.x+.023*sin(g*3.7+t*.39)+.002*silk.g;
      vec3 n=noise3d(vec2(83.*q+sin(t*.25),seed+.18*t));
      vec3 filament=noise3d(vec2(369.*q-2.*t,seed+.35*t));
      float ray=.14+.71*n.r+.35*sq(n.g)+.86*sq(filament.g)+.18*filament.b;
      float gain=(.39+1.02*silk.z)*(.84+.16*sin(7.*g+t*.57))*strength;
      float limb=max(0.,dy);
      float env=exp(-limb*(8.+3.*n.r))*smoothstep(-.024,.021,dy);
      float core=exp(-abs(dy)*31.)*(.5+.25*n.g);
      float halo=exp(-abs(dy)*9.);
      vec3 green=mix(vec3(.15,.94,.43),vec3(.10,.83,.91),hue);
      vec3 cyan=mix(green,vec3(.15,.50,.98),smoothstep(.018,.175,dy));
      vec3 violet=mix(cyan,vec3(.70,.23,.93),smoothstep(.087,.267,dy));
      vec3 a=violet*env*(.39+.81*ray);
      a+=green*(.26*halo+.36*core)+vec3(.49,.92,.75)*.16*core*ray;
      return gain*a;
    }
    vec3 lightShow(vec2 p, float t) {
      float x=p.x+(p.x-.54)*(p.y-.54)*.27+.045*(p.y-.69);
      float y=p.y;
      float a=sin(t*.22);
      float b=sin(t*.16+1.1);
      float h1=.505+.352*exp(-x*4.2)+.042*cos(11.*x+.39*t)+.034*sin(19.*x+.35*a+.19*t)
          +.022*sin(25.*x-t*.29)+.024*a;
      float h2=.526+.254*gauss((x-.75-.054*a)*5.0)+.047*sin(x*16.-b*.67)+.018*sin(x*31.+.24*t)+.013*sin(x*44.+.33*t)+.03*b;
      float h3=.476+.051*cos(x*9.2+.35*t)+.074*smoothstep(.5,.83,x);
      vec3 aur=veil(x,y-h1,t,(1.-smoothstep(.21,.63,x))*(.85+.18*b),.32,4.);
      aur+=veil(x,y-h2,t,smoothstep(.30,.68,x)*(.91+.11*a)+.14*gauss((x-.47)*10.),.08,12.);
      aur+=veil(x,y-h3,t,.32*gauss((x-.49)*2.4),.84,20.);
      return aur;
    }
    vec3 vault(vec2 p, float t) {
      float h=max(0.,p.y-HZ);
      float f=gauss((p.x-.424)*4.1);
      vec3 sky=mix(vec3(.058,.15,.31),vec3(.012,.036,.104),smoothstep(.0,.57,h));
      sky+=vec3(.37,.32,.26)*exp(-h*11.)+vec3(.47,.18,.045)*f*exp(-h*15.);
      vec2 s=vec2((p.x-.5)*1.78,p.y);
      vec3 haze=noise3d(s*6.4+2.);
      vec3 fine=noise3d(17.9*s+1.6*haze.rg);
      float milk=gauss((s.x+.11-.52*s.y+.19*haze.x)*4.3);
      sky+=vec3(.097,.104,.174)*milk*(.18+.38*fine.b+.52*haze.z+.19*noise3d(74.*s).b);
      sky+=vec3(.1,.15,.20)*(haze.g-.4)*.25;
      float stars=starry(s,115.,.924,t)*.79+starry(s+8.5,54.,.978,t*1.1)*.91;
      sky+=vec3(.90,.963,1.)*stars*smoothstep(.01,.24,h);
      sky+=lightShow(p,t)*(.85+.18*uEnergy);
      float vapour=(.31+.69*fine.x)*(.25+noise3d(vec2(7.*p.x+1.3*haze.g-.036*t,h*71.)).z);
      sky+=vec3(.15,.19,.22)*vapour*gauss((h-.071)*19.);
      return sky;
    }
    void main(){
      float t=uTime;
      float asp=uRes.x/max(1.,uRes.y);
      float sx=clamp(.79+.21*(asp/1.7778),.81,1.064);
      float sy=clamp(1.0+(1.7778-asp)*.17,.80,1.15);
      vec2 uv=vec2((vUv.x-.50)*sx+.50,vUv.y);
      vec2 p=uv;
      float z=HZ-uv.y;
      float r=length((vUv-uRipple.xy)*vec2(asp,2.45));
      float age=t-uRipple.w;
      float drift=r-.245*age;
      float front=gauss(drift*17.)*uRipple.z*exp(-1.18*age);
      float sparkle=0.;
      float wave=0.;
      if(z>0.){
        float d=z/HZ;
        float w=.14+1.12*d;
        vec2 coord=vec2(uv.x*34.,86.*sqrt(z+.004));
        vec3 a=noise3d(coord+vec2(t*.47,1.5*t));
        vec3 b=noise3d(coord*vec2(.33,4.5)+vec2(-.9*t,2.*t));
        vec3 c=noise3d(coord*vec2(2.6,7.8)+vec2(.58*t,1.25*t));
        wave=((a.g-.5)*.48+(b.b-.5)*.72+(c.x-.5)*.48)*w;
        float ripple=sin(121.*drift)*front;
        p.y=HZ+abs(z+wave*.027+.032*ripple);
        p.x+=.007*wave+.012*ripple;
        sparkle=.052*max(0.,wave)*d+.115*(.54+.46*cos(drift*121.))*front;
      }
      vec2 par=uPtr*vec2(.009,-.002);
      vec2 starUV=vec2(p.x+par.x*.4,HZ+(p.y-HZ)/sy+par.y*.33);
      vec3 col=vault(starUV,t);
      vec2 st=vec2((p.x+par.x+.04)/1.08,clamp(((p.y-HZ)/sy+par.y)*1.5135135,.00069,.999));
      vec4 m=texture2D(uPeaks,st);
      float mist=.019+.076*(.65+.35*sin(t*.18))*noise3d(vec2(14.*p.x-.035*t,p.y*100.)).r;
      col=col*(1.-m.a)+m.rgb*(.92+vec3(-.04,.065,.11)*sin(.3*t+3.*p.x));
      col+=vec3(.55,.72,.85)*mist*exp(-abs(p.y-HZ)*24.)*(.85+.35*cos(15.*p.x));
      if(z>0.){
        float d=z/HZ;
        col=col*vec3(.66,.79,.88)*(.78-.27*d+wave*.17)+vec3(.005,.014,.029)+vec3(.45,.84,1.)*sparkle;
        col+=vec3(.025,.045,.075)*exp(-z*19.);
      }
      col*=1.07-.44*dot(vUv-.5,vUv-.5);
      col=clamp(col,0.,3.);
      col=col/(.94+max(col-.56,vec3(0.))*.91);
      float grain=noise3d(gl_FragCoord.xy).x-.5;
      gl_FragColor=vec4(clamp(col+.015*grain,0.,1.),1.);
    }
  `;

  const material = new T.ShaderMaterial({
    uniforms,
    vertexShader: vert,
    fragmentShader: frag,
    depthTest: false,
    depthWrite: false
  });
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), material);
  scene.add(quad);

  let lastRipple = -10;
  let greet=false,previous=0;

  return {
    resize(w, h, dpr) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      uniforms.uRes.value.set(w, h);
    },
    onGreet(){greet=true;},
    update(frame) {
      uniforms.uTime.value = frame.elapsed;
      const px = frame.pointerActive * frame.pointerX;
      const py = frame.pointerActive * frame.pointerY;
      uniforms.uPtr.value.x += ((px - uniforms.uPtr.value.x) * 0.04);
      uniforms.uPtr.value.y += ((py - uniforms.uPtr.value.y) * 0.04);
      uniforms.uEnergy.value += (frame.energy - uniforms.uEnergy.value) * 0.05;

      if ((greet || (frame.ripple>.05 && previous<=.05)) && frame.elapsed-lastRipple>.14) {
        const rx=.5+.5*frame.pointerX;
        const ry=Math.max(.036,Math.min(.297,.5-.5*frame.pointerY));
        uniforms.uRipple.value.set(rx,ry,1.,frame.elapsed);
        lastRipple=frame.elapsed;
        greet=false;
      }
      previous=frame.ripple;
      if(frame.elapsed-lastRipple>5) uniforms.uRipple.value.z=0;
      renderer.render(scene, camera);
    }
  };
}