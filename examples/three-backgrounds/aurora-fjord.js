// @title 极光入湖
// @description 暮色雪岭映在峡湾中。移动指针改变视角，点击空白处唤起湖面的环形涟漪。
// @mode dark
// @accent #7AEDD4
export default function createEffect(ctx) {
  const { THREE, canvas } = ctx;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: false, antialias: false, powerPreference: "low-power" });
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 5);
  camera.position.z = 1;
  const u = {
    aspect: { value: 1 },
    time: { value: 0 },
    view: { value: new THREE.Vector2() },
    strength: { value: 0 },
    wake: { value: 15 },
  };
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: u,
    vertexShader: `
      varying vec2 uv0;
      void main() {
        uv0 = uv;
        gl_Position = vec4(position.xy, 0., 1.);
      }
    `,
    fragmentShader: `
      varying vec2 uv0;
      uniform float aspect, time, strength, wake;
      uniform vec2 view;
      float h(vec2 p) {
        vec3 a = fract(p.xyx * vec3(.1031,.1030,.0973));
        a += dot(a, a.yzx+33.33);
        return fract((a.x+a.y)*a.z);
      }
      float n(vec2 p) {
        vec2 i=floor(p), f=fract(p);
        f=f*f*(3.-2.*f);
        return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);
      }
      float fb(vec2 p) {
        return .54*n(p)+.27*n(p*2.12+6.)+.13*n(p*4.35-3.)+.06*n(p*9.13);
      }
      float stars(vec2 p,float scale,float threshold){
        vec2 q=p*scale;
        float seed=h(floor(q));
        vec2 z=fract(q)-.19-.62*vec2(h(floor(q)-17.),h(floor(q)+9.));
        float d=length(z);
        return smoothstep(threshold,1.,seed) * (.27+.73*pow(.5+.5*sin(seed*900.+time*.85),2.))*
          (exp(-d*d*1680.)+.11*exp(-d*13.));
      }
      vec3 sky(vec2 p) {
        float y=max(0.,p.y);
        float t=time*.065;
        float west=exp(-2.9*abs(p.x+.42));
        vec3 col=mix(vec3(.025,.045,.135),vec3(.17,.29,.46),exp(-y*4.9));
        col += mix(vec3(.29,.095,.145),vec3(.96,.48,.19),west)*exp(-y*(9.2-2.1*west));
        col += vec3(.25,.095,.29)*exp(-abs(p.x-.45+y*.76)*3.4)*exp(-y*1.5);
        col += vec3(.81,.92,1.)*(stars(p,35.,.78)*1.25+stars(p,93.,.88)*.76)*smoothstep(.086,.32,y);
        vec3 glow=vec3(0.);
        // Layers of light seen through shifting, nearly vertical folds.
        for (int i=0; i<3; i++) {
          float k=float(i);
          float x=p.x + (.25+.17*k)*y + .12*sin(4.*y+1.8*k+t*.18);
          float a=x*(4.65+k*.9)+k*2.2+t*.84;
          float fold=sin(a)+.36*cos(a*2.2-t*1.4)+.13*sin(a*4.7);
          float root=.295+.082*fold+.18*x+.032*(n(vec2(x*9.+k,t))-.5)-k*.04;
          float v=y-root;
          float span=clamp(.72+.40*cos(3.3*x+2.*k+t*.62),.18,1.);
          float rays=.25+.44*n(vec2(66.*x+sin(a)*2.,t*1.35+k))+.31*n(vec2(240.*x,t*3.));
          float core=exp(-abs(v)*30.)*.26;
          float shaft=smoothstep(-.022,.022,v)*exp(-max(v,0.)*(8.1+k*2.5))*rays;
          float mist=.085*exp(-abs(v)*9.);
          vec3 tint=mix(vec3(.13,.98,.73),vec3(.18,.7,1.0),smoothstep(-.19,.13,v));
          tint=mix(tint,vec3(.64,.29,1.),smoothstep(.045,.20,v));
          glow+=tint*(shaft+core+mist)*span/(1.+k*.7);
        }
        col+=glow*(.96+strength*.38+.4*exp(-wake*1.1));
        return col;
      }
      float ridge(float x) {
        return .041+.044*sin(x*10.+.8)+.031*cos(x*17.)
          +.236*exp(-6.9*abs(x-.426))+.17*exp(-9.*abs(x-.593))
          +.169*exp(-8.*abs(x+.7))+.08*exp(-17.*abs(x+.52))
          +.07*exp(-18.*abs(x-.07))+.104*exp(-25.*abs(x-.32))
          +.08*exp(-14.*abs(x+.29));
      }
      vec3 ranges(vec2 p,vec3 col) {
        float x=p.x,y=p.y;
        float light=exp(-3.8*abs(x+.44));
        float farHeight=.077+.047*sin(7.*x+.24)+.08*(fb(vec2(x*23.,8.))-.35);
        vec3 haze=mix(vec3(.10,.18,.3),vec3(.49,.31,.42),light);
        col=mix(col,haze+vec3(.065,.06,.11)*y,1.-smoothstep(farHeight-.001,farHeight+.002,y));
        float spine=fb(vec2(x*22.,3.5))-.49;
        float altitude=ridge(x)+.071*spine+.011*(n(vec2(x*240.,2.))-.5);
        if (y<altitude+.003) {
          float depth=altitude-y;
          // The snow follows twisting spurs down the face, away from the crest.
          float split=x+depth*(.19+.21*sin(x*16.)+.43*spine)+
            .18*min(.14,depth)*(n(vec2(x*95.+y*25.,y*18.))-.5);
          float slope=(ridge(split+.003)-ridge(split-.003))*88.;
          vec2 q=vec2((x+.56*y+.033*sin(12.*x+26.*y))*46.,y*19.);
          float rock=fb(q+spine*1.5);
          float detail=n(vec2(x*420.+y*217.,y*203.));
          float lit=smoothstep(-.56,.91,slope+1.7*spine+1.2*(rock-.46));
          float streak=.46*rock+.28*detail+.20*lit+.06*spine;
          float snow=smoothstep(.44,.54,streak+.28*y-.083-depth*.88);
          vec3 stone=mix(vec3(.024,.044,.104),vec3(.137,.20,.31),rock*rock+lit*.28);
          vec3 ice=mix(vec3(.16,.29,.53),vec3(.86,.79,.88),lit*.74+.19*rock);
          float rim=exp(-abs(depth)*67.)*lit;
          vec3 land=mix(stone,ice,snow*(.56+.44*rock));
          land+=rim*vec3(.93,.45,.28)*(.18+.82*smoothstep(.1,.22,y));
          land+=haze*(.23+.27*light)*exp(-y*10.);
          col=mix(col,land,1.-smoothstep(-.0015,.001, -depth));
        }
        float mist=fb(vec2(x*6.+time*.008, y*83.+.6*sin(13.*x)));
        col+=vec3(.31,.34,.48)*smoothstep(.38,.86,mist)*exp(-abs(y-.038)*33.);
        float shore=.006+.048*pow(smoothstep(.14,.88,abs(x+.12)),2.)+.016*fb(vec2(37.*x,7.));
        return mix(vec3(.009,.029,.065),col,smoothstep(shore-.002,shore+.001,y));
      }
      void main() {
        float crop=1.-smoothstep(.68,1.42,aspect);
        vec2 pt=vec2((uv0.x-.5)*aspect+.29*crop,uv0.y-.326);
        float water=1.-step(0.,pt.y);
        float d=abs(pt.y);
        float flow=n(vec2(pt.x*13.+time*.13,d*348.-time*.46));
        float rip=sin(560.*d+flow*8.+time*.5);
        float radius=length(vec2(pt.x-.17-.12*crop,(d-.112)*3.1));
        float wave=(radius-wake*.27)*11.;
        float ring=exp(-wave*wave)*sin(radius*90.-wake*24.)*exp(-wake*.88);
        vec2 p=vec2(pt.x, d)+view*vec2(.038,.014);
        if(water>.5){
          p.x+=.004*(flow-.5);
          p.y+=d*.046*(rip+.7*(flow-.5))+.034*ring;
        }
        vec3 col=ranges(p,sky(p));
        if (water>.5) {
          vec3 mirror=col*vec3(.69,.82,.90)*(.84-.95*d);
          mirror+=vec3(.05,.12,.19)*(.19+.22*flow)*(.65+rip*.48);
          mirror+=vec3(.54,.94,1.)*max(0.,ring)*.51;
          col=mirror;
        }
        vec2 v=uv0-.5;
        col*=1.-.75*dot(v,v);
        col+=.006*(h(gl_FragCoord.xy)-.5);
        gl_FragColor=vec4(col,1.);
      }
    `,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  scene.add(quad);

  function resize(w, h, dpr) {
    u.aspect.value = w / Math.max(h, 1);
    renderer.setPixelRatio(Math.min(dpr, Math.sqrt(1440000 / (w * h))));
    renderer.setSize(w, h, false);
  }
  resize(ctx.width, ctx.height, ctx.dpr);
  return {
    resize,
    onGreet() { u.wake.value = 0; },
    update(frame) {
      u.time.value = frame.elapsed;
      u.view.value.set(frame.pointerX * frame.pointerActive, frame.pointerY * frame.pointerActive);
      u.strength.value += (frame.energy - u.strength.value) * (1 - Math.exp(-frame.delta * 2.5));
      u.wake.value += frame.delta;
      renderer.render(scene, camera);
    },
  };
}
