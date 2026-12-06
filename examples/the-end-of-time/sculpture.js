/** 时间的尽头 · 末光观测所
 * A sealed marine hourglass. Sand, sunlight and water share a reversible clock.
 * Interactive WebGL2 gallery and optical plate renderer for the Piora background.
 */
const TAU = Math.PI * 2;
const CHAMBER = 3.02;
const CENTER_Y = 4.02;
const LOOK_Y = 3.02;
const MIRROR_LAYER = 1;
const TRANSMISSION_LAYER = 2;

function createRng(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function buildProceduralEnvMap(THREE, renderer, size) {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x04060c);

    const panels = [
      // Cold zenith skylight strip
      { pos: [0, 12, 0], rot: [Math.PI / 2, 0, 0], size: [18, 12], color: 0xdbe8ff, intensity: 2.2 },
      // Left silver-blue rim softbox
      { pos: [-14, 4, 6], rot: [0, Math.PI / 2.2, 0], size: [12, 10], color: 0x7ea2cc, intensity: 1.4 },
      // Right champagne-amber bounce strip
      { pos: [12, -1, 8], rot: [0, -Math.PI / 2.4, 0], size: [10, 8], color: 0xe6b56d, intensity: 1.3 },
      // Low warm core reflection under vessel
      { pos: [0, -10, 2], rot: [-Math.PI / 2, 0, 0], size: [14, 14], color: 0x5c3a18, intensity: 0.85 },
      // Subtle cool backlight
      { pos: [2, 6, -15], rot: [0, 0, 0], size: [16, 8], color: 0x8fb0d8, intensity: 1.1 },
    ];

    const disposables = [];
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      const geo = new THREE.PlaneGeometry(p.size[0], p.size[1]);
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(p.color).multiplyScalar(p.intensity),
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(p.pos[0], p.pos[1], p.pos[2]);
      mesh.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
      envScene.add(mesh);
      disposables.push(geo, mat);
    }

    const rt = pmrem.fromScene(envScene, 0, 0.1, 100, { size });
    for (let i = 0; i < disposables.length; i++) disposables[i].dispose();
    pmrem.dispose();
    return rt;
  } catch (_) {
    return null;
  }
}

const LAST_SUN = `
  vec3 sunDirection(float rise) {
    return normalize(vec3(-.095+.037*rise, .041+.096*rise, -1.));
  }
  vec3 sunColor(float chapter) {
    return mix(mix(vec3(1.,.57,.27),vec3(.38,.71,.95),smoothstep(0.,1.,chapter)),
               vec3(.46,.54,.76),smoothstep(1.,2.,chapter));
  }
`;

// Keep the sand, the blown-glass wall and the engraved scale on the same profile.
function glassRadius(y) {
  const t=Math.min(Math.abs(y)/CHAMBER,1);
  return .105 + 1.45*smoothstep(0,.865,t) - .245*smoothstep(.755,1,t);
}
const VESSEL_PROFILE = `
  float glassRadius(float y) {
    float t=min(abs(y)/3.02,1.);
    return .105+1.45*smoothstep(0.,.865,t)-.245*smoothstep(.755,1.,t);
  }
  float surfaceOffset(float r,float upper) {
    return mix(max(0.,.77-.55*sqrt(r*r+.007)), -.21*exp(-7.2*r*r), upper);
  }
`;
function surfaceOffset(radius,upper) {
  return upper ? -.21*Math.exp(-7.2*radius*radius) : Math.max(0,.77-.55*Math.sqrt(radius*radius+.007));
}

// Measure the sand volume for each possible level, including the funnel and the pile.
// Sorting concentric volume elements once makes level changes cheap during rendering.
function measureChamber(upper) {
  const bottom=upper ? .015 : -2.99, top=upper ? 2.99 : -.015;
  const slices=112, rings=22, elements=[];
  let capacity=0;
  for (let i=0;i<slices;i++) {
    const y=lerp(bottom,top,(i+.5)/slices);
    const radius=glassRadius(y)-.036;
    for (let j=0;j<rings;j++) {
      const outer=radius*(j+1)/rings,inner=radius*j/rings;
      const volume=Math.PI*(outer*outer-inner*inner)*(top-bottom)/slices;
      elements.push({level:y-surfaceOffset((outer+inner)/2,upper),volume});
      capacity+=volume;
    }
  }
  elements.sort((a,b)=>a.level-b.level);
  const levels=new Float32Array(257);
  let element=0, filled=elements[0].volume;
  for(let i=0;i<levels.length;i++) {
    const volume=capacity*i/(levels.length-1);
    while(element<elements.length-1 && filled<volume) filled+=elements[++element].volume;
    levels[i]=elements[element].level;
  }
  levels[0]=bottom-surfaceOffset(0,upper)-.015;
  function level(volume) {
    const at=clamp(volume/capacity,0,1)*(levels.length-1), lo=Math.floor(at);
    return lerp(levels[lo],levels[Math.min(lo+1,levels.length-1)],at-lo);
  }
  return {capacity,level};
}

function makeInstrumentFrame(T,group) {
  const bronze=new T.MeshStandardMaterial({color:0xb19a6d,metalness:.87,roughness:.27,envMapIntensity:1.45});
  const gold=new T.MeshStandardMaterial({color:0xf3d598,metalness:.86,roughness:.2,envMapIntensity:1.55});
  const enamel=new T.MeshPhysicalMaterial({color:0x163133,metalness:.57,roughness:.22,clearcoat:.85,clearcoatRoughness:.18});
  const niello=new T.MeshStandardMaterial({color:0x38372f,metalness:.8,roughness:.35});
  const cap=[[.001,-.075],[1.34,-.075],[1.43,-.054],[1.51,-.020],[1.57,.018],[1.62,.046],
    [1.65,.096],[1.65,.172],[1.62,.213],[1.55,.228],[1.50,.252],[1.39,.268],[1.34,.316],
    [1.20,.336],[1.11,.306],[.62,.306],[.49,.365],[.26,.40],[.001,.40]];
  const instance=new T.Object3D();
  for(const sign of [-1,1]) {
    const points=cap.map(([r,y])=>new T.Vector2(r,sign*(CHAMBER+y)));
    if(sign<0) points.reverse();
    group.add(new T.Mesh(new T.LatheGeometry(points,112),bronze));
    const drum=new T.Mesh(new T.CylinderGeometry(1.653,1.653,.102,112,1,true),enamel);
    drum.position.y=sign*(CHAMBER+.126); group.add(drum);
    for(const [r,y,tube] of [[1.453,-.044,.021],[1.637,.069,.017],[1.642,.185,.018],[1.375,.29,.014]]) {
      const lip=new T.Mesh(new T.TorusGeometry(r,tube,8,112),gold);
      lip.rotation.x=Math.PI/2; lip.position.y=sign*(CHAMBER+y); group.add(lip);
    }
    const ticks=new T.InstancedMesh(new T.BoxGeometry(.012,.055,.013),gold,96);
    for(let i=0;i<ticks.count;i++) {
      const a=TAU*i/ticks.count;
      instance.position.set(Math.sin(a)*1.657,sign*(CHAMBER+.125),Math.cos(a)*1.657);
      instance.rotation.set(0,a, i%8===0 ? 0 : sign*.27);
      instance.scale.set(1,i%8===0?1.32:.66,1);
      instance.updateMatrix(); ticks.setMatrixAt(i,instance.matrix);
    }
    group.add(ticks);
    const disk=new T.Mesh(new T.CylinderGeometry(.49,.49,.021,64),niello);
    disk.position.y=sign*(CHAMBER+.365);group.add(disk);
    const jewel=new T.Mesh(new T.SphereGeometry(.25,32,16),enamel);
    jewel.position.y=sign*(CHAMBER+.393);jewel.scale.set(1,.48,1);group.add(jewel);
  }
  // The three continuous, gently twisted pillars terminate inside matching ferrules.
  const pinGeometry=new T.SphereGeometry(.125,18,12);
  for(let i=0;i<3;i++) {
    const a=.17+TAU*i/3;
    const spine=[], bead=[];
    for(let j=0;j<=36;j++) {
      const u=j/36, y=lerp(-3.03,3.03,u);
      const angle=a+.22*Math.sin((u-.5)*Math.PI*1.65);
      const radius=1.515+.225*Math.sin(Math.PI*u);
      spine.push(new T.Vector3(Math.cos(angle)*radius,y,Math.sin(angle)*radius));
      bead.push(new T.Vector3(Math.cos(angle)*(radius+.063),y,Math.sin(angle)*(radius+.063)));
    }
    const curve=new T.CatmullRomCurve3(spine);
    group.add(new T.Mesh(new T.TubeGeometry(curve,64,.075,12,false),bronze));
    group.add(new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(bead),64,.016,6,false),gold));
    for(const u of [0,1]) {
      const pin=new T.Mesh(pinGeometry,gold);
      pin.position.copy(curve.getPointAt(u)); pin.scale.set(1,1.52,1); group.add(pin);
    }
  }
}

function makeGlass(T,group,common,segments=128) {
  // Closed end disks sit inside the collars. The polished outer surface has no missing faces.
  const profile=[new T.Vector2(0,-3.055),new T.Vector2(1.22,-3.048)];
  for(let i=0;i<=144;i++) {
    const y=lerp(-CHAMBER,CHAMBER,i/144);
    profile.push(new T.Vector2(glassRadius(y),y));
  }
  profile.push(new T.Vector2(1.22,3.048),new T.Vector2(0,3.055));
  const shell=new T.LatheGeometry(profile,segments);
  for(const front of [false,true]) {
    const material=new T.ShaderMaterial({
      uniforms:{...common,uFront:{value:front?1:0}},
      transparent:true,depthWrite:false,side:front?T.FrontSide:T.BackSide,
      vertexShader:`
        varying vec3 vP,vN,vLocal;
        void main(){
          vLocal=position; vec4 p=modelMatrix*vec4(position,1.);
          vP=p.xyz;vN=normalize(mat3(modelMatrix)*normal);
          gl_Position=projectionMatrix*viewMatrix*p;
        }`,
      fragmentShader:`
        uniform float uFront,uRise,uNight,uHasTransmission;
        uniform sampler2D uTransmission;
        uniform mat4 uLensMatrix;
        varying vec3 vP,vN,vLocal;
        vec2 projectWaterfront(vec3 p){
          vec4 q=uLensMatrix*vec4(p,1.);return q.xy/q.w*.5+.5;
        }
        void main(){
          vec3 V=normalize(cameraPosition-vP),N=normalize(vN);
          vec3 R=reflect(-V,N); float nv=abs(dot(N,V));
          float edge=pow(1.-nv,2.65), razor=pow(1.-nv,9.);
          float line=exp(-pow((R.x+.48+.028*sin(vLocal.y*1.34))/.075,2.))*smoothstep(-.25,.62,R.z);
          float doublet=exp(-pow((R.x+.56+.028*sin(vLocal.y*1.34))/.015,2.))*smoothstep(-.12,.53,R.z);
          float warm=exp(-pow((R.x-.72)/.16,2.))*smoothstep(-.45,.45,R.z);
          float tip=exp(-abs(R.y-.32)*9.)*smoothstep(.18,.88,abs(R.x));
          vec3 ice=mix(vec3(.68,.86,.91),vec3(.47,.70,1.),uNight);
          vec3 honey=mix(vec3(.90,.67,.35),vec3(1.,.82,.46),uRise);
          vec3 polish=ice*(.21*edge+.57*razor+.32*line+.23*doublet+.07*tip)+honey*.25*warm;
          if(uFront>.5 && uHasTransmission>.5){
            float radius=length(vLocal.xz);
            vec3 ray=refract(-V,N,1./1.47);
            vec2 uv=projectWaterfront(vP);
            vec2 bend=projectWaterfront(vP+ray*(.055+.96*radius)*(.67+.33*nv))-uv;
            vec2 refracted=clamp(uv+bend,vec2(.002),vec2(.998));
            vec3 view=vec3(texture2D(uTransmission,refracted+bend*.037).r,
                           texture2D(uTransmission,refracted).g,
                           texture2D(uTransmission,refracted-bend*.041).b);
            vec3 glass=view*mix(vec3(.98,1.,.99),vec3(.74,.93,.94),edge)+polish;
            gl_FragColor=vec4(glass,.68+.25*edge);
          }else{
            gl_FragColor=vec4(vec3(.085,.16,.19)+polish*1.63,
                              min(.91,uFront>.5?.09+.67*edge+.38*line+.25*warm:.03+.24*edge+.10*line));
          }
        }`,
    });
    const glass=new T.Mesh(shell,material);glass.renderOrder=front?4:1;
    glass.userData.opticalSurface=true;
    group.add(glass);
  }
  const lines=[];
  for (const sign of [-1,1]) for(let i=0;i<19;i++){
    const y=sign*(.56+i*.118), r=glassRadius(y)+.006;
    const a=2.34, end=a+(i%4===0?.17:.061);
    lines.push(Math.cos(a)*r,y,Math.sin(a)*r,Math.cos(end)*r,y,Math.sin(end)*r);
  }
  const marks=new T.BufferGeometry();
  marks.setAttribute('position',new T.Float32BufferAttribute(lines,3));
  const scale=new T.LineSegments(marks,new T.LineBasicMaterial({color:0xf5ddad,transparent:true,opacity:.36,depthWrite:false}));
  scale.userData.opticalSurface=true;scale.renderOrder=5;group.add(scale);
}

function makeReservoir(T,group,common,upper) {
  const ymin=upper?.013:-2.994, ymax=upper?2.994:-.013;
  const points=[];
  for(let i=0;i<=88;i++){
    const y=lerp(ymin,ymax,i/88);
    points.push(new T.Vector2(glassRadius(y)-.036,y));
  }
  const wall=new T.LatheGeometry(points,100);
  const surface=new T.PlaneGeometry(3.16,3.16,66,66);
  surface.rotateX(-Math.PI/2);
  for(const [geometry,cap] of [[wall,0],[surface,1]]) {
    const material=new T.ShaderMaterial({
      side:T.DoubleSide,
      uniforms:{...common,uUpper:{value:upper?1:0},uCap:{value:cap}},
      vertexShader:`
        uniform float uUpper,uCap,uTop,uBottom;
        varying vec3 vLocal,vP,vN;
        ${VESSEL_PROFILE}
        void main() {
          vec3 p=position,n=normal;
          float r=length(p.xz);
          if(uCap>.5){
            float lvl=mix(uBottom,uTop,uUpper);
            p.y=lvl+surfaceOffset(r,uUpper);
            float slope=(surfaceOffset(r+.003,uUpper)-surfaceOffset(max(0.,r-.003),uUpper))/.006;
            n=normalize(vec3(-p.x*slope/max(r,.001),1.,-p.z*slope/max(r,.001)));
          }
          vec4 wp=modelMatrix*vec4(p,1.);
          vP=wp.xyz;vLocal=p;vN=normalize(mat3(modelMatrix)*n);
          gl_Position=projectionMatrix*viewMatrix*wp;
        }`,
      fragmentShader:`
        uniform float uUpper,uCap,uTop,uBottom,uShare,uRise,uNight,uTime;
        varying vec3 vLocal,vP,vN;
        ${VESSEL_PROFILE}
        float hash(vec3 p){p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
        void main() {
          float r=length(vLocal.xz);
          float level=mix(uBottom,uTop,uUpper);
          float edge=level+surfaceOffset(r,uUpper);
          if(mix(1.-uShare,uShare,uUpper)<.0007) discard;
          if(uCap<.5 && vLocal.y>edge) discard;
          if(uCap>.5 && (r>glassRadius(vLocal.y)-.034 || vLocal.y>mix(-.01,2.995,uUpper)
                            || vLocal.y<mix(-2.995,.01,uUpper))) discard;
          vec3 N=normalize(vN),V=normalize(cameraPosition-vP);
          vec3 L=normalize(vec3(-.65,.71,.48)),H=normalize(L+V);
          float facing=max(dot(N,L),0.);
          float az=atan(vLocal.z,vLocal.x);
          float bed=.5+.5*sin(vLocal.y*28.+r*17.+2.1*sin(az*2.0+r*9.));
          float sand=hash(floor(vLocal*118.));
          float flakes=hash(floor(vLocal*78.));
          float glitter=smoothstep(.958,.998,flakes)*(.39+.61*pow(max(dot(N,H),0.),5.))
                      *(.58+.42*sin(flakes*137.+uTime*.9+dot(V,vec3(37.,19.,23.))));
          vec3 shade=mix(vec3(.26,.135,.053),vec3(.16,.19,.21),uNight*.81);
          vec3 sun=mix(vec3(.91,.69,.36),vec3(.78,.79,.62),uNight*.83);
          vec3 c=mix(shade,sun,.17+.54*facing+.17*uCap+.075*bed);
          c*=.75+.25*sand;
          float glow=exp(-r*r*4.5)*(.13+.38*uRise);
          c+=vec3(1.,.68,.3)*glow+vec3(1.,.89,.64)*glitter*.86;
          float rim=pow(1.-abs(dot(N,V)),4.);
          c+=sun*rim*.17;
          gl_FragColor=vec4(c,1.);
        }`,
    });
    const mesh=new T.Mesh(geometry,material);
    mesh.frustumCulled=false; group.add(mesh);
  }
}

function makeGrains(T,group,common,count) {
  const random=createRng(63512), seeds=new Float32Array(count*3);
  for(let i=0;i<seeds.length;i++) seeds[i]=random();
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.BufferAttribute(seeds,3));
  const material=new T.ShaderMaterial({
    uniforms:common,transparent:true,depthWrite:false,blending:T.AdditiveBlending,
    vertexShader:`
      uniform float uFlow,uTime,uBottom,uTop,uSize,uFlux,uStill,uRise;
      varying float vShade,vOpacity;
      void main() {
        float t=fract(position.x+uFlow*(.84+position.z*.35));
        float a=position.y*6.28318+position.z*23.;
        float landing=uBottom+.724;
        vec3 p;
        float family=fract(position.y*53.13+position.z*11.71);
        if(family<.12) {
          float arc=sin(t*3.14159);
          float spread=.025+t*(.17+.53*position.z);
          float mound=uBottom+max(0.,.77-.55*sqrt(spread*spread+.007));
          p=vec3(cos(a)*spread,mound+arc*(.025+.11*position.z)+.007,sin(a)*spread);
        } else if(family<.22) {
          float spread=(.03+.49*t)*sqrt(position.z);
          p=vec3(cos(a)*spread,uTop-.202+sin(t*3.14159)*(.045+.12*uRise)+.2*t,sin(a)*spread);
        } else {
          float gravity=t*(.28+.72*t);
          float spread=sqrt(position.z)*(.038+.054*gravity);
          p=vec3(cos(a)*spread,mix(.012,landing,gravity),sin(a)*spread);
          p.x+=sin(t*10.+a)*.012*gravity;
        }
        vec4 vp=modelViewMatrix*vec4(p,1.);
        gl_Position=projectionMatrix*vp;
        gl_PointSize=clamp((15.+position.y*20.)*uSize/max(-vp.z,1.),1.,3.2);
        vShade=position.y;
        vOpacity=(.29+.57*position.z)*uFlux*(1.-uStill);
      }`,
    fragmentShader:`
      varying float vShade,vOpacity;
      uniform float uRise;
      void main(){
        vec2 p=gl_PointCoord*2.-1.;float r=dot(p,p);if(r>1.)discard;
        vec3 c=mix(vec3(.86,.48,.16),vec3(1.,.93,.72),vShade);
        c=mix(c,vec3(.72,.93,1.),uRise*(1.-vShade)*.48);
        gl_FragColor=vec4(c,exp(-3.1*r)*vOpacity);
      }`,
  });
  const grains=new T.Points(geometry,material);
  grains.frustumCulled=false;grains.renderOrder=3;group.add(grains);

  const grain=new T.Group();
  const grainMaterial=new T.MeshStandardMaterial({
    color:0xffdfa0,emissive:0xffa644,emissiveIntensity:1.45,metalness:.46,roughness:.2
  });
  const pearl=new T.Mesh(new T.IcosahedronGeometry(.075,2),grainMaterial);
  pearl.scale.set(.73,1,.78);grain.add(pearl);
  const glint=new T.Mesh(new T.PlaneGeometry(1.15,1.15),new T.ShaderMaterial({
    uniforms:common,transparent:true,depthWrite:false,blending:T.AdditiveBlending,
    vertexShader:`
      varying vec2 vUv;
      void main(){
        vUv=uv;vec4 vp=modelViewMatrix*vec4(0.,0.,0.,1.);
        vp.xy+=position.xy;gl_Position=projectionMatrix*vp;
      }`,
    fragmentShader:`
      varying vec2 vUv;uniform float uRise,uStill;
      void main(){
        vec2 p=vUv*2.-1.;float d=length(p);
        float tail=exp(-d*5.1),rays=exp(-abs(p.x)*38.-abs(p.y)*5.)+exp(-abs(p.y)*57.-abs(p.x)*5.);
        vec3 c=mix(vec3(1.,.64,.26),vec3(.91,.94,1.),uStill*.71);
        gl_FragColor=vec4(c,(.26*tail+.25*rays)*(1.-smoothstep(.7,1.,d))*(.65+.8*max(uRise,uStill)));
      }`,
  }));
  glint.renderOrder=5;grain.add(glint);group.add(grain);
  return grain;
}

function buildBasaltCoast(THREE, uniforms) {
  const positions = [], layers = [], indices = [];
  const slices = 570, rows = 10;
  for (let layer = 0; layer < 2; layer++) {
    const base = positions.length / 3;
    for (let column = 0; column <= slices; column++) {
      const a = column / slices * Math.PI * 2;
      const u = a + layer * 1.37;
      const fold = Math.sin(u * 5.0 + Math.cos(u * 7.0)) * .9
        + Math.sin(u * 13.0 - .4) * .56 + Math.cos(u * 39.0) * .22 + Math.sin(u * 91.0) * .07;
      const crags=.28*Math.abs(Math.sin(37.*u+1.3*Math.sin(15.*u)))+
                  .14*Math.abs(Math.sin(83.*u+Math.cos(23.*u)))+.065*Math.cos(171.*u);
      const height = 1.0 + Math.pow(Math.abs(fold)+crags, 1.22) * (layer ? 4.24 : 2.05);
      for (let row = 0; row <= rows; row++) {
        const v = row / rows;
        const buttress=Math.abs(Math.sin(u*31.+v*2.4+Math.sin(u*6.)))*2.35;
        const radius = (layer ? 75 : 47) + v * 9.5 + 2.4 * Math.cos(u*9.0 + v*2.1)-buttress*(1.-v);
        const y = -0.75 + v * height + Math.sin(v * Math.PI) * Math.cos(u*31.0 + v*5.0) * height * .19;
        positions.push(Math.sin(a)*radius, y, Math.cos(a)*radius);
        layers.push(layer);
        if (column && row) {
          const i = base + column*(rows+1)+row, left = i-rows-1;
          indices.push(left-1, i-1, left, left, i-1, i);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aLayer', new THREE.Float32BufferAttribute(layers, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material = new THREE.ShaderMaterial({
    uniforms, side:THREE.DoubleSide,
    vertexShader:`
      attribute float aLayer;
      varying float vLayer;
      varying vec3 vP, vN;
      void main() {
        vLayer=aLayer; vP=position; vN=normal;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
      }`,
    fragmentShader:`
      uniform vec3 uSkyHorizon;
      uniform float uChapter,uRise;
      varying float vLayer;
      varying vec3 vP,vN;
      ${LAST_SUN}
      void main(){
        vec3 n=normalize(vN);if(n.y<0.)n=-n;
        float light=max(0.,dot(n,normalize(vec3(-.72,.28,-.42))));
        float vein=.5+.5*sin(vP.y*8.+vP.x*1.4+vP.z*.55+.8*sin(vP.x*2.3));
        float towardSun=max(0.0,dot(normalize(vP.xz),normalize(sunDirection(uRise).xz)));
        vec3 rock=mix(vec3(.053,.069,.09),mix(vec3(.122,.162,.198),uSkyHorizon,.52),vLayer);
        rock+=(.19+.81*light)*(.64+.36*vein)*vec3(.057,.060,.073);
        rock+=mix(sunColor(uChapter),vec3(.94,.62,.41),uRise)*pow(towardSun,22.)*(.022+vLayer*.097+.039*light);
        float mist=exp(-max(vP.y,0.)*.47)*(.22+.23*vLayer);
        rock=mix(rock,uSkyHorizon*.73+vec3(.029,.053,.067),mist);
        gl_FragColor=vec4(rock,1.0);
      }`,
  });
  return new THREE.Mesh(geometry,material);
}


function buildSea(T,common) {
  const geometry=new T.CircleGeometry(116,112);geometry.rotateX(-Math.PI/2);
  const material=new T.ShaderMaterial({
    uniforms:common,
    vertexShader:`
      uniform mat4 uMirrorMatrix;
      varying vec3 vWorld;
      varying vec4 vMirror;
      void main(){
        vec4 wp=modelMatrix*vec4(position,1.);
        vWorld=wp.xyz;vMirror=uMirrorMatrix*wp;
        gl_Position=projectionMatrix*viewMatrix*wp;
      }`,
    fragmentShader:`
      uniform sampler2D uMirror;
      uniform vec2 uMirrorTexel;
      uniform float uTime,uWaveTime,uRise,uNight,uStill,uChapter,uWave;
      uniform vec3 uHorizon;
      varying vec3 vWorld;
      varying vec4 vMirror;
      ${LAST_SUN}
      float hash2(vec2 p){p=fract(p*vec2(153.34,317.27));p+=dot(p,p+23.17);return fract(p.x*p.y);}
      float noise2(vec2 p){
        vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
        return mix(mix(hash2(i),hash2(i+vec2(1,0)),f.x),mix(hash2(i+vec2(0,1)),hash2(i+1.),f.x),f.y);
      }
      void main(){
        vec2 xz=vWorld.xz;
        float t=uWaveTime,r=length(xz);
        float wind=noise2(xz*.43+vec2(t*.048,-t*.032));
        float crosswind=noise2(xz*1.73+wind+vec2(-t*.036,t*.021));
        float swell=sin(xz.x*.71+xz.y*1.57+t*.54+wind*3.);
        float capillary=sin(xz.y*6.9+xz.x*1.17+crosswind*4.-t*.77);
        float near=1.-smoothstep(20.,93.,r);
        float crestRadius=uWave*17.;
        float wave=exp(-pow((r-crestRadius)/(.13+.016*crestRadius),2.))*(1.-uWave)*smoothstep(0.,.09,uWave);
        float agitation=(1.-.89*uStill)*(.65+.35*near);
        vec2 slope=vec2((wind-.5)*.14+swell*.026,(crosswind-.5)*.088+capillary*.018)*agitation;
        slope+=xz/max(r,.01)*wave*.064;
        vec3 normal=normalize(vec3(slope.x,1.,slope.y)),V=normalize(cameraPosition-vWorld);
        vec3 R=reflect(-V,normal);
        float fresnel=pow(1.-max(dot(normal,V),0.),3.4);
        vec3 sun=sunDirection(uRise);
        vec3 sunTint=mix(sunColor(uChapter),vec3(1.,.66,.34),uRise*.94);
        float alignment=max(dot(R,sun),0.);
        vec3 deep=mix(vec3(.039,.073,.087),vec3(.024,.036,.064),uNight);
        vec3 col=mix(deep,uHorizon*.88,fresnel*.81);
        float glitter=pow(alignment,310.)*(.42+.72*uRise)+pow(alignment,40.)*.10;
        float sliver=smoothstep(-.28,.88,capillary*.6+swell*.22+crosswind*.43);
        col+=sunTint*glitter*(.08+.92*sliver)*(1.-.68*uNight+.38*uRise);

        vec2 uv=vMirror.xy/vMirror.w*.5+.5;
        vec2 bent=slope*(.021+.011*near);
        vec2 edge=smoothstep(vec2(.0),vec2(.024),uv)*smoothstep(vec2(.0),vec2(.024),1.-uv);
        float inside=edge.x*edge.y*step(.01,vMirror.w);
        vec2 tap=uMirrorTexel*vec2(1.5,.42)*(1.-uStill*.7);
        vec4 reflection=(texture2D(uMirror,uv+bent-tap)+2.*texture2D(uMirror,uv+bent)+texture2D(uMirror,uv+bent+tap))*.25;
        float silver=.66+.28*fresnel+.052*uStill;
        col=col*(1.-reflection.a*inside*silver)+reflection.rgb*inside*silver;

        // Two sets of cusps from the curved glass break up a pool of golden caustics.
        vec2 caust=xz*vec2(1.41,1.15);
        float filament=abs(sin(caust.x*2.4+.8*sin(caust.y*2.+t*.43))
                          +cos(caust.y*3.1+.94*sin(caust.x*1.9-t*.36)));
        float pool=exp(-dot(xz,xz)*.31);
        col+=sunTint*(.024+exp(-filament*14.)*.38)*pool*(.64+1.16*uRise);
        col+=mix(vec3(.58,.79,.87),sunTint,.65)*wave*(.36+.56*sliver);
        gl_FragColor=vec4(col,1.);
      }`,
  });
  return new T.Mesh(geometry,material);
}

// Only the instrument and its lights enter this pass. Water samples its projected
// colour and alpha, so the silhouette and the two sand levels also invert in the tide.
function createWaterMirror(T,renderer,scene,common) {
  const target=new T.WebGLRenderTarget(1,1,{minFilter:T.LinearFilter,magFilter:T.LinearFilter,
    generateMipmaps:false,depthBuffer:true,stencilBuffer:false});
  const mirror=new T.PerspectiveCamera();
  const direction=new T.Vector3(), look=new T.Vector3(), up=new T.Vector3();
  common.uMirror.value=target.texture;
  let lastTime=-10;
  function resize(w,h) {
    const scale=Math.min(.64,900/Math.max(w,h));
    const width=Math.max(2,Math.round(w*scale)),height=Math.max(2,Math.round(h*scale));
    target.setSize(width,height);common.uMirrorTexel.value.set(1/width,1/height);lastTime=-10;
  }
  function draw(camera,now,force) {
    if(!force && now-lastTime<1/27)return;
    lastTime=now;
    camera.updateMatrixWorld();
    camera.getWorldDirection(direction);
    mirror.position.copy(camera.position); mirror.position.y*=-1;
    look.copy(camera.position).add(direction);look.y*=-1;
    up.set(0,1,0).applyQuaternion(camera.quaternion);up.y*=-1;
    mirror.up.copy(up);mirror.lookAt(look);
    mirror.near=camera.near;mirror.far=camera.far;
    mirror.projectionMatrix.copy(camera.projectionMatrix);
    mirror.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    mirror.updateMatrixWorld();mirror.layers.set(MIRROR_LAYER);
    common.uHasTransmission.value=0;
    common.uMirrorMatrix.value.multiplyMatrices(mirror.projectionMatrix,mirror.matrixWorldInverse);
    renderer.setRenderTarget(target);renderer.setClearColor(0x000000,0);
    renderer.render(scene,mirror);
    renderer.setRenderTarget(null);renderer.setClearColor(0x090d14,1);
  }
  return {resize,draw,dispose:()=>target.dispose()};
}

// Capture the scenery through which the front wall bends light, including the sand
// behind that wall. Excluding both glass faces avoids recursive texture feedback.
function createGlassView(T,renderer,scene,common) {
  const target=new T.WebGLRenderTarget(1,1,{minFilter:T.LinearFilter,magFilter:T.LinearFilter,
    generateMipmaps:false,depthBuffer:true,stencilBuffer:false});
  common.uTransmission.value=target.texture;
  let lastTime=-10;
  function resize(w,h) {
    const scale=Math.min(.59,790/Math.max(w,h));
    target.setSize(Math.max(2,Math.round(w*scale)),Math.max(2,Math.round(h*scale)));
    lastTime=-10;
  }
  function draw(camera,now,force) {
    if(force || now-lastTime>=1/24){
      lastTime=now;
      camera.updateMatrixWorld();
      common.uLensMatrix.value.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      const mask=camera.layers.mask;
      camera.layers.set(TRANSMISSION_LAYER);
      renderer.setRenderTarget(target);
      renderer.render(scene,camera);
      renderer.setRenderTarget(null);
      camera.layers.mask=mask;
    }
    common.uHasTransmission.value=1;
  }
  return {resize,draw,dispose:()=>target.dispose()};
}

function buildShore(THREE, uniforms, basaltRockMat) {
  const worldGroup=new THREE.Group();
  worldGroup.add(buildBasaltCoast(THREE,uniforms));
  // Drowned ledges leave an open channel beneath the instrument and its reflection.
  const nearStones = [
    { x: -7.4, z: 3.3, sx: 2.45, sy: 0.22, sz: 0.75, ry: 0.42 },
    { x: -8.7, z: 2.8, sx: 1.56, sy: 0.21, sz: 0.64, ry: -0.18 },
    { x: -7.6, z: -1.8, sx: 1.3, sy: 0.12, sz: 0.65, ry: -0.28 },
    { x: 6.9, z: -4.7, sx: 0.84, sy: 0.14, sz: 0.50, ry: 0.86 },
    { x: 7.9, z: -4.2, sx: 1.46, sy: 0.24, sz: 0.65, ry: 0.54 },
    { x: 5.7, z: 4.9, sx: 1.62, sy: 0.16, sz: 0.66, ry: -0.56 },
    { x: 6.7, z: 4.5, sx: 2.05, sy: 0.28, sz: 0.78, ry: -0.39 },
  ];

  const slabGeo = new THREE.IcosahedronGeometry(1, 3);
  const rock = slabGeo.getAttribute('position');
  for (let i=0;i<rock.count;i++) {
    const x=rock.getX(i),y=rock.getY(i),z=rock.getZ(i);
    const fold=.88+.15*Math.sin(3*x+z)*Math.cos(4*z-y)+.075*Math.cos(8*x-4*z);
    rock.setXYZ(i,x*fold,Math.min(y,.53)*fold+.085*Math.sin(x*7+z*3),z*fold);
  }
  slabGeo.computeVertexNormals();
  for (let i = 0; i < nearStones.length; i++) {
    const s = nearStones[i];
    const stone = new THREE.Mesh(slabGeo, basaltRockMat);
    stone.scale.set(s.sx, s.sy*1.65, s.sz);
    stone.position.set(s.x, s.sy * 0.32, s.z);
    stone.rotation.y = s.ry;
    worldGroup.add(stone);
  }

  return worldGroup;
}

function buildSky(THREE,uniforms) {
  const skyGeo = new THREE.SphereGeometry(150, 40, 24);
  const skyMat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      uniform vec3 uHorizonWarmth;
      uniform float uChapter;
      uniform float uReturn;
      uniform float uNight;
      uniform float uTime;
      varying vec3 vDir;
      ${LAST_SUN}

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      float cloudNoise(vec2 p) {
        vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(hash31(vec3(i,1.)),hash31(vec3(i+vec2(1.,0.),1.)),f.x),
                   mix(hash31(vec3(i+vec2(0.,1.),1.)),hash31(vec3(i+1.,1.)),f.x),f.y);
      }
      float cloudField(vec2 p) {
        float total=0., amp=.55;
        for(int i=0;i<4;i++){total+=amp*cloudNoise(p);p=p*2.05+vec2(9.2,5.7);amp*=.49;}
        return total;
      }
      float stars(vec2 uv, float grid) {
        vec2 cell=floor(uv*grid), f=fract(uv*grid);
        float rand=hash31(vec3(cell,grid));
        vec2 delta=f-mix(vec2(.15),vec2(.85),vec2(hash31(vec3(cell,5.)),hash31(vec3(cell,8.))));
        float radius=mix(.024,.095,pow(rand,17.));
        float aa=clamp(length(fwidth(uv))*grid*.57,.02,.18);
        return (1.-smoothstep(radius*.22,radius+aa,length(delta)))*step(.953,rand);
      }
      float starTrails(vec3 d,float time) {
        vec3 pole=normalize(vec3(-.46,.49,-.75));
        vec3 east=normalize(cross(vec3(0,1,0),pole));
        vec3 north=cross(pole,east);
        float radius=acos(clamp(dot(d,pole),-1.,1.));
        float band=radius*210.;
        float id=floor(band), seed=hash31(vec3(id,25.,9.));
        float offset=fract(band)-(.2+.6*seed);
        float hair=1.-smoothstep(.005,max(.046,fwidth(band)*.79),abs(offset));
        float angle=atan(dot(d,north),dot(d,east))/6.283185;
        float run=fract(angle*8.+seed*63.+time*.003);
        return hair*step(.43,seed)*smoothstep(.58,.96,run)*(1.-smoothstep(.96,.993,run));
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);

        // Layered twilight atmosphere
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.24, h));
        col = mix(col, uZenith, smoothstep(0.18, 0.78, h));

        // Subtle off-center afterglow band along the horizon
        float azim = max(dot(normalize(vec2(d.x, d.z) + 0.0001), normalize(vec2(0.45, -0.89))), 0.0);
        float glowBand = exp(-h * 11.5) * (0.45 + 0.55 * pow(azim, 2.2));
        col += uHorizonWarmth * glowBand * 0.72;

        vec3 sun=sunDirection(uReturn); float sep=length(d-sun);
        vec3 light=mix(sunColor(uChapter),vec3(1.,.71,.41),uReturn*.96);
        float evening=1.-.71*uNight;
        vec2 cloudUV=vec2(d.x*2.4+d.z*1.12,h*12.+d.z*.9);
        float clouds=cloudField(cloudUV*2.25+vec2(uTime*.012,3.1));
        float veil=smoothstep(.34,.76,clouds);
        float band=exp(-abs(h-.11)*8.0);
        col+=vec3(.018,.063,.113)*smoothstep(.11,.52,sep)*(.65+.35*clouds);
        col+=mix(vec3(.13,.14,.21),light*.63,exp(-sep*4.6))*(veil-.22)*band*.69;
        col+=light*(exp(-sep*5.8)*(.24+.11*uReturn)+exp(-sep*38.)*.49)*evening*(1.18-.53*veil);
        // A grazing eclipse over the sea, partially covered by the moving cloud deck.
        float disk=1.-smoothstep(.0248,.0262,sep);
        float shadow=1.-smoothstep(.0243,.0257,length(d-normalize(sun+vec3(-.007,.004,.001))));
        float occlusion=shadow*(1.-uReturn);
        col=mix(col,col*.49,disk);
        col+=light*(disk*(1.-occlusion)*(1.39-.28*veil)+exp(-abs(sep-.0254)*790.)*.28)
             *evening*(1.-.46*veil);
        vec2 suv=vec2(atan(d.z,d.x)/6.283185+.5,asin(clamp(d.y,-1.,1.))/6.283185+.5);
        col+=vec3(.71,.81,1.)*(stars(suv,740.)*.75+stars(suv,1370.)*.32)
             *smoothstep(.018,.22,h)*(1.-.6*veil)*(.62+.38*uChapter);
        col+=vec3(.55,.76,.93)*starTrails(d,uTime)*smoothstep(.025,.18,h)
            *smoothstep(.83,1.9,uChapter)*(1.-.89*uReturn)*(.29+.24*(1.-veil));
        col+=(hash31(vec3(gl_FragCoord.xy,13.))-.5)/255.;

        // Below horizon darkens smoothly to abyssal obsidian
        col = mix(uZenith * 0.5, col, smoothstep(-0.08, 0.02, d.y));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  return skyDome;

}

const PALETTES=[
  {zenith:[.022,.052,.085],mid:[.081,.121,.151],horizon:[.245,.205,.176],warmth:[.34,.18,.092]},
  {zenith:[.012,.035,.075],mid:[.045,.102,.149],horizon:[.118,.178,.217],warmth:[.15,.18,.18]},
  {zenith:[.007,.015,.042],mid:[.026,.062,.101],horizon:[.065,.095,.147],warmth:[.043,.066,.109]},
];

export default function createEffect(ctx) {
  const T=ctx.THREE;
  let width=ctx.width||1, height=ctx.height||1;
  const renderer=new T.WebGLRenderer({canvas:ctx.canvas,alpha:false,antialias:true,powerPreference:'high-performance'});
  renderer.toneMapping=T.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.10;
  renderer.outputColorSpace=T.SRGBColorSpace;
  const scene=new T.Scene();
  const environment=buildProceduralEnvMap(T,renderer,64);
  if(environment)scene.environment=environment.texture;
  const camera=new T.PerspectiveCamera(35,width/height,.15,220);
  const rise={value:0},horizon={value:new T.Color()};
  const common={
    uChapter:{value:0},uTime:{value:0},uWaveTime:{value:0},uWave:{value:1},
    uRise:rise,uReturn:rise,uNight:{value:0},uStill:{value:0},
    uZenith:{value:new T.Color()},uMid:{value:new T.Color()},uHorizon:horizon,
    uSkyHorizon:horizon,uHorizonWarmth:{value:new T.Color()},
    uMirror:{value:null},uMirrorTexel:{value:new T.Vector2()},uMirrorMatrix:{value:new T.Matrix4()},
    uTransmission:{value:null},uLensMatrix:{value:new T.Matrix4()},uHasTransmission:{value:0},
    uTop:{value:2},uBottom:{value:-2.5},uShare:{value:.63},uFlow:{value:0},
    uFlux:{value:1},uSize:{value:1},
  };
  const palette=PALETTES.map(p=>Object.fromEntries(Object.entries(p).map(([k,rgb])=>[k,new T.Color().setRGB(...rgb)])));
  const sunset=new T.Color(.39,.255,.15);
  const sky=buildSky(T,common);
  scene.add(sky);
  const ambient=new T.HemisphereLight(0xc9e0ed,0x54402b,1.21);
  const key=new T.DirectionalLight(0xffe4b1,2.9);
  key.position.set(-6.5,11.5,7);
  const rim=new T.DirectionalLight(0x9cc5e4,2.2);
  rim.position.set(7,5,-4);
  const bounce=new T.PointLight(0xffb65a,5.5,10,1.65);bounce.position.set(.7,CENTER_Y-.8,1.0);
  for(const light of [ambient,key,rim,bounce]) {light.layers.enable(MIRROR_LAYER);scene.add(light);}
  const stones=new T.MeshStandardMaterial({color:0x13202a,roughness:.48,metalness:.31});
  scene.add(buildShore(T,common,stones),buildSea(T,common));
  const instrument=new T.Group();
  instrument.position.y=CENTER_Y;
  makeInstrumentFrame(T,instrument);
  makeGlass(T,instrument,common);
  makeReservoir(T,instrument,common,true);makeReservoir(T,instrument,common,false);
  const lastGrain=makeGrains(T,instrument,common,3200);
  instrument.traverse(obj=>obj.layers.enable(MIRROR_LAYER));
  scene.add(instrument);
  scene.traverse(obj=>{if(!obj.userData.opticalSurface)obj.layers.enable(TRANSMISSION_LAYER);});
  const mirror=createWaterMirror(T,renderer,scene,common);
  const transmission=createGlassView(T,renderer,scene,common);

  const capacityTop=measureChamber(true),capacityBottom=measureChamber(false);
  const load=Math.min(capacityTop.capacity,capacityBottom.capacity)*.75;
  const look=new T.Vector3(0,LOOK_Y,0);
  let chapterBlend=0,elapsed=0,waveTime=0,time=0,share=.63;
  let sandVelocity=.027, tideDirection=1, slack=0, wave=1, triggered=false;
  let yaw=.22,pitch=.13,distance=20,baseDistance=20;
  let lastChapter=0,forceReflection=true;
  const readout={time:0,sunrise:0,upperShare:share};

  function resize(w,h,dpr) {
    width=Math.max(1,Math.floor(w));height=Math.max(1,Math.floor(h));
    const aspect=width/height, ratio=clamp(dpr||1,.55,1.6);
    common.uSize.value=ratio;
    renderer.setPixelRatio(ratio);renderer.setSize(width,height,false);
    const wide=smoothstep(.85,1.45,aspect);
    const anchor=lerp(.5,ctx.plate ? .707 : .625,wide);
    const portrait=(1-smoothstep(.65,1.03,aspect))*.084;
    camera.aspect=aspect;camera.setViewOffset(width,height,(.5-anchor)*width,-portrait*height,width,height);
    camera.updateProjectionMatrix();
    baseDistance=lerp(25.8,18.4,smoothstep(.45,1.11,aspect));
    mirror.resize(width,height);transmission.resize(width,height);forceReflection=true;
  }
  function update(frame={}) {
    const paused=Boolean(frame.paused),dt=paused?0:clamp(frame.delta??1/30,0,.1);
    elapsed+=dt;
    const choice=Number.isFinite(frame.chapter)?clamp(Math.round(frame.chapter),0,2):0;
    if(choice!==lastChapter){slack=0;tideDirection=1;lastChapter=choice;}
    const held=Boolean(frame.reversing);
    chapterBlend=paused?choice:damp(chapterBlend,choice,3.2,dt);
    const still=paused?Number(choice===2):damp(common.uStill.value,choice===2&&!held?1:0,4.4,dt);
    common.uStill.value=still;
    const wantRise=frame.plateRise??(held?1:choice===1?.39:0);
    rise.value=paused?wantRise:damp(rise.value,wantRise,held?1.68:1.6,dt);
    if(rise.value>.95&&!triggered){triggered=true;wave=.001;}
    if(rise.value<.72)triggered=false;
    const night=smoothstep(.12,1.78,chapterBlend)*(1.-.83*rise.value);
    common.uNight.value=night;common.uChapter.value=chapterBlend;
    const a=Math.floor(chapterBlend), b=Math.min(2,a+1),mix=smoothstep(0,1,chapterBlend-a);
    common.uZenith.value.copy(palette[a].zenith).lerp(palette[b].zenith,mix);
    common.uMid.value.copy(palette[a].mid).lerp(palette[b].mid,mix);
    common.uHorizon.value.copy(palette[a].horizon).lerp(palette[b].horizon,mix).lerp(sunset,rise.value*.57);
    common.uHorizonWarmth.value.copy(palette[a].warmth).lerp(palette[b].warmth,mix);

    // The lower chamber receives exactly the amount taken from the upper one.
    // At an unattended endpoint the tide rests, then turns; a held gesture always wins.
    if(!held&&choice===0)slack=Math.max(0,slack-dt);
    const sense=held||choice===1?-1:choice===2||slack>0?0:tideDirection;
    const speed=held?.14 : choice===1?.049:.027;
    sandVelocity=paused?sandVelocity:damp(sandVelocity,sense*speed,held?6.3:4.6,dt);
    if(choice===2&&!held)sandVelocity=0;
    const previous=share;share=clamp(share-sandVelocity*dt,0,1);
    if(choice===0&&!held&&slack===0&&((share<=0&&tideDirection>0)||(share>=1&&tideDirection<0))) {
      tideDirection=-tideDirection;slack=3.8;sandVelocity=0;wave=.001;
    }
    const transferred=previous-share;
    time+=transferred/(held?.14:choice===1?.049:.027);
    common.uFlow.value+=transferred*31.;
    common.uFlux.value=dt?clamp(Math.abs(transferred)/dt/.026,0,1):common.uFlux.value;
    common.uShare.value=share;
    common.uTop.value=capacityTop.level(load*share);
    common.uBottom.value=capacityBottom.level(load*(1-share));
    const landing=common.uBottom.value+surfaceOffset(0,false);
    const phase=((common.uFlow.value*.53+.48)%1+1)%1;
    const freeY=lerp(-.055,Math.min(-.09,landing+.045),phase*(.25+.75*phase));
    const ascent=smoothstep(.02,.97,rise.value);
    lastGrain.position.set(.004,lerp(lerp(freeY,-.16,still),-.035,ascent),.012);
    lastGrain.rotation.y=common.uFlow.value*1.4;
    lastGrain.scale.setScalar(.75+.45*Math.max(still,ascent));
    const scenicPace=held?-1.6:choice===1?-.7:1.-still*.96;
    waveTime+=dt*scenicPace;
    common.uWaveTime.value=waveTime;common.uTime.value=elapsed;
    wave=Math.min(1,wave+dt*.41);common.uWave.value=wave;
    bounce.intensity=3.7+rise.value*6.4+still*1.05;
    instrument.position.y=CENTER_Y+Math.sin(waveTime*.31)*.042;
    instrument.rotation.y=Math.sin(waveTime*.14)*.026;

    const aim=frame.pointerActive||0, manual=Boolean(frame.manualView);
    const yawTarget=.22+(frame.orbitYaw||0)+(manual?0:-(frame.pointerX||0)*aim*.126+Math.sin(elapsed*.091)*.034);
    const pitchTarget=clamp(.127+(frame.orbitPitch||0)+(manual?0:(frame.pointerY||0)*aim*.076),-.08,1.05);
    const distTarget=baseDistance/clamp(frame.zoom||1,.46,2.3);
    const follow=manual?10:4.4;
    yaw=paused?yawTarget:damp(yaw,yawTarget,follow,dt);
    pitch=paused?pitchTarget:damp(pitch,pitchTarget,follow,dt);
    distance=paused?distTarget:damp(distance,distTarget,follow,dt);
    camera.position.set(Math.sin(yaw)*Math.cos(pitch)*distance,Math.max(.52,LOOK_Y+Math.sin(pitch)*distance),
                        Math.cos(yaw)*Math.cos(pitch)*distance);
    camera.lookAt(look);sky.position.copy(camera.position);
    mirror.draw(camera,elapsed,forceReflection||paused);
    transmission.draw(camera,elapsed,forceReflection||paused);forceReflection=false;
    renderer.render(scene,camera);
    readout.time=time;readout.sunrise=rise.value;readout.upperShare=share;
    return readout;
  }
  function dispose() {
    const geometries=new Set(),materials=new Set();
    scene.traverse(obj=>{
      if(obj.geometry)geometries.add(obj.geometry);
      for(const mat of [].concat(obj.material||[]))materials.add(mat);
      if(obj.isInstancedMesh)obj.dispose();
    });
    for(const g of geometries)g.dispose();for(const m of materials)m.dispose();
    mirror.dispose();transmission.dispose();environment?.dispose();renderer.dispose();
  }
  resize(width,height,ctx.dpr);distance=baseDistance;
  update({delta:0,paused:true});
  function renderPlate(upperShare,chapter,sunrise) {
    share=upperShare;
    common.uFlux.value=0;
    lastGrain.visible=false;
    update({delta:0,paused:true,manualView:true,chapter,plateRise:sunrise});
    return {top:common.uTop.value,bottom:common.uBottom.value};
  }
  return {update,resize,dispose,...(ctx.plate?{renderPlate}:{})};
}
