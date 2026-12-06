// 时间的尽头 (The End of Time)
// Piora 独立纯 3D Three.js 动态背景脚本（运行于 Piora 沙箱 Worker + OffscreenCanvas，零外部贴图、零联网）
//
// 艺术构图与 7 层 3D 空间结构：
// 1. 相对论黑洞与引力透镜：纯黑事件视界 + 炽白光子环 + 多普勒增亮双层吸积盘 + 上下弯曲引力透镜光弧
// 2. 破碎永恒巨钟：6 片悬浮于不同 3D 纵深的残破罗马数字黄铜钟盘 + 相对论指针（点击或思考时逆流倒转）
// 3. 程序化 3D 咬合天文齿轮与三道时空陀螺仪星环
// 4. 9,000 粒子「时间之河」双螺旋熵流瀑布（冰蓝过去 → 炽金现在 → 暮红终焉，滑鼠触发局部时间减速涟漪）
// 5. 22 座悬浮黑曜石时间残碑（前景/中景/远景大纵深逆光菲涅尔剪影，极具史诗孤独感）
// 6. 极光相对论喷流 + 并发子代理「时序锚点星体」（最多 5 颗带光尾环绕奇点疾驰）
// 7. 自由交互与 AI 联动：鼠标大范围 3D 运镜视差与时间减速场、点击触发「时间逆流」冲波与指针倒转、AI 思考进入子弹时间凝滞

export default function createEffect(ctx) {
  const { THREE, canvas, width, height, dpr, isDark } = ctx;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "low-power",
  });
  renderer.setPixelRatio(Math.min(dpr || 1, 1.5));
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, width / Math.max(1, height), 0.1, 100);
  camera.position.set(0, 0.4, 12.2);
  camera.lookAt(0, 0, 0);

  // 确定性伪随机，确保每一座残碑与星轨布局具有雕塑级平衡美感
  let rng = 987654321;
  function rand() {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  }

  // ---------------------------------------------------------------------------
  // 1. 熵寂星渊背景（深邃宇宙暗紫黑 + 暮星余晖 + 引力波暗影，左半区干净护眼）
  // ---------------------------------------------------------------------------
  const bgGeo = new THREE.PlaneGeometry(2, 2);
  const bgMat = new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uAspect: { value: width / Math.max(1, height) },
      uCenterUv: { value: new THREE.Vector2(0.64, 0.50) },
      uEnergy: { value: 0.2 },
      uRewind: { value: 0 },
      uDilation: { value: 0 },
      uIsDark: { value: isDark ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.9999, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uAspect;
      uniform vec2 uCenterUv;
      uniform float uEnergy;
      uniform float uRewind;
      uniform float uDilation;
      uniform float uIsDark;

      float hash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 41.23);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = m * p * 2.03 + vec2(2.3, 7.1);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 delta = (vUv - uCenterUv) * vec2(uAspect, 1.0);
        float dist = length(delta);

        // 宇宙尽头的极深蓝黑虚空
        vec3 abyss = mix(vec3(0.018, 0.020, 0.038), vec3(0.010, 0.011, 0.024), uIsDark);
        vec3 coldNeb = vec3(0.045, 0.078, 0.148);
        vec3 dyingAmber = vec3(0.46, 0.21, 0.06);
        vec3 chronoCyan = vec3(0.10, 0.44, 0.62);

        vec3 col = mix(coldNeb * 0.72, abyss, smoothstep(0.08, 0.96, dist));

        // 缓慢漂移的宇宙星尘暗雾（左半区压暗，确保正文清晰）
        float rightBias = smoothstep(0.14, 0.60, vUv.x);
        float neb1 = fbm(vUv * vec2(2.9, 2.2) + vec2(uTime * 0.018, -uTime * 0.012));
        float neb2 = fbm(vUv * vec2(5.4, 4.1) - vec2(uTime * 0.014, uTime * 0.018));
        float mist = smoothstep(0.32, 0.88, neb1 * 0.6 + neb2 * 0.4);

        vec3 tintNeb = mix(dyingAmber * 0.45, chronoCyan * 0.58, clamp(0.42 + uDilation * 0.55 + uRewind * 0.5, 0.0, 1.0));
        col += tintNeb * mist * (0.22 + 0.16 * uEnergy) * (0.28 + 0.72 * rightBias);

        // 奇点周围炽热大气散射光晕（随事件视界向内暗陷）
        float corona = exp(-dist * dist * 4.2);
        float wideGlow = exp(-dist * dist * 1.45);
        vec3 glowCol = mix(vec3(0.86, 0.44, 0.12), vec3(0.30, 0.78, 0.98), clamp(uDilation * 0.7 + uRewind * 0.75, 0.0, 1.0));
        col += glowCol * corona * (0.34 + 0.28 * uEnergy);
        col += mix(dyingAmber, chronoCyan, 0.45 + 0.4 * uDilation) * wideGlow * 0.14;

        // 暗角雕塑氛围
        float vig = smoothstep(1.35, 0.20, length((vUv - 0.5) * vec2(uAspect * 0.82, 1.0)));
        col *= 0.62 + 0.38 * vig;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const bgMesh = new THREE.Mesh(bgGeo, bgMat);
  bgMesh.frustumCulled = false;
  bgMesh.renderOrder = -20;
  scene.add(bgMesh);

  // ---------------------------------------------------------------------------
  // 2. 宏大 3D 场景根节点（构图偏右，留白护眼；鼠标驱动 3D 运镜）
  // ---------------------------------------------------------------------------
  const worldRoot = new THREE.Group();
  worldRoot.position.set(1.75, 0.0, 0);
  scene.add(worldRoot);

  // 黑洞与吸积盘倾斜轴（经典《星际穿越》微斜构图）
  const horizonGroup = new THREE.Group();
  horizonGroup.rotation.set(0.24, -0.18, -0.22);
  worldRoot.add(horizonGroup);

  // ---------------------------------------------------------------------------
  // 3. 相对论黑洞：纯黑事件视界 + 炽白光子环 + 引力透镜弯曲上下光弧 + 旋转吸积盘
  // ---------------------------------------------------------------------------
  // 3a. 纯黑事件视界球体（遮挡后方吸积盘与星光，造就极具压迫感的“绝对虚无”）
  const holeRadius = 1.06;
  const bhSphereGeo = new THREE.SphereGeometry(holeRadius, 48, 48);
  const bhSphereMat = new THREE.ShaderMaterial({
    depthWrite: true,
    depthTest: true,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.25 },
      uRewind: { value: 0 },
      uDilation: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      uniform float uTime;
      uniform float uEnergy;
      uniform float uRewind;
      uniform float uDilation;

      void main() {
        float ndotv = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);
        // 刀锋般锐利的光子环（Photon Ring）：中心绝对纯黑，极边缘炽白熔金
        float photonRing = pow(1.0 - ndotv, 7.5);
        float innerEdge = pow(1.0 - ndotv, 18.0);
        float flicker = 0.88 + 0.12 * sin(uTime * 4.5 + vNormal.x * 8.0);

        vec3 ringGold = vec3(1.0, 0.78, 0.38);
        vec3 ringCyan = vec3(0.45, 0.92, 1.0);
        vec3 rimColor = mix(ringGold, ringCyan, clamp(uRewind * 0.85 + uDilation * 0.65, 0.0, 1.0));

        vec3 col = rimColor * photonRing * (1.25 + 0.75 * uEnergy) * flicker
          + vec3(1.0, 0.97, 0.90) * innerEdge * (1.5 + 0.6 * uEnergy);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const bhSphere = new THREE.Mesh(bhSphereGeo, bhSphereMat);
  bhSphere.renderOrder = 1;
  horizonGroup.add(bhSphere);

  // 3b. 引力透镜弯曲光弧（朝向相机的屏幕平面：模拟光线绕过黑洞上下弯曲的卡冈图雅双拱！）
  const lensGeo = new THREE.PlaneGeometry(7.2, 7.2);
  const lensMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.25 },
      uRewind: { value: 0 },
      uDilation: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uEnergy;
      uniform float uRewind;
      uniform float uDilation;

      float hash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 31.4);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0 || r < 0.26) discard;
        float ang = atan(p.y, p.x);

        // 上下引力透镜光拱（主光拱半径 0.34，上拱更炽烈，还原卡冈图雅经典双拱）
        float archDist = abs(r - 0.342);
        float archCore = exp(-pow(archDist / 0.020, 2.0));
        float archSoft = exp(-pow((r - 0.385) / 0.105, 2.0)) * 0.46;
        float secondaryArch = exp(-pow(abs(r - 0.415) / 0.014, 2.0)) * 0.38;

        // 上下强于左右的经典透镜弯曲（上拱略强于下拱）+ 左侧多普勒增亮
        float topBias = 0.84 + 0.30 * smoothstep(-0.2, 0.7, sin(ang));
        float verticalWeight = (0.38 + 0.76 * pow(abs(sin(ang)), 1.35)) * topBias;
        float doppler = 0.70 + 0.48 * smoothstep(0.6, -0.7, p.x);
        float plasma = 0.64 + 0.50 * noise(vec2(ang * 5.0 - uTime * 1.4, r * 14.0 - uTime * 0.6));

        vec3 hotWhite = vec3(1.0, 0.96, 0.86);
        vec3 warmGold = vec3(1.0, 0.64, 0.22);
        vec3 deepAmber = vec3(0.84, 0.28, 0.08);
        vec3 chronoBlue = vec3(0.38, 0.88, 1.0);

        vec3 baseCol = mix(deepAmber, warmGold, smoothstep(0.54, 0.33, r));
        baseCol = mix(baseCol, hotWhite, clamp(archCore * 0.82 + secondaryArch * 0.4, 0.0, 1.0));
        baseCol = mix(baseCol, chronoBlue, clamp(uRewind * 0.72 + uDilation * 0.55, 0.0, 0.85));

        float intensity = (archCore * 1.12 + secondaryArch + archSoft) * verticalWeight * doppler * plasma;
        float alpha = clamp(intensity * (0.64 + 0.38 * uEnergy), 0.0, 0.94);
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(baseCol, alpha);
      }
    `,
  });
  const lensMesh = new THREE.Mesh(lensGeo, lensMat);
  lensMesh.position.z = -0.05;
  lensMesh.renderOrder = 2;
  horizonGroup.add(lensMesh);

  // 3c. 主相对论旋转吸积盘（大倾角薄片等离子体旋涡，带多普勒红移/蓝移亮差）
  const diskGeo = new THREE.RingGeometry(1.16, 4.45, 128, 8);
  const diskMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.25 },
      uRewind: { value: 0 },
      uDilation: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocal;
      void main() {
        vLocal = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vLocal;
      uniform float uTime;
      uniform float uEnergy;
      uniform float uRewind;
      uniform float uDilation;

      float hash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = p * 2.05 + vec2(4.1, 2.7);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        float r = length(vLocal.xy);
        float rn = clamp((r - 1.16) / (4.45 - 1.16), 0.0, 1.0);
        float ang = atan(vLocal.y, vLocal.x);

        // 开普勒差动旋转（内圈转速远快于外圈，拉出炽烈螺旋等离子丝带！）
        float spiralAngle = ang + (3.8 / (rn + 0.24)) - uTime * (1.25 + 0.55 * uEnergy);
        vec2 polar = vec2(cos(spiralAngle) * (1.8 + rn * 2.2), sin(spiralAngle) * (1.8 + rn * 2.2));
        float streaks = fbm(polar + vec2(rn * 4.5, -uTime * 0.4));
        float fineRings = 0.65 + 0.35 * sin(rn * 38.0 - uTime * 2.4 + streaks * 4.0);

        // 内缘炽亮光子边界 + 外缘柔和消散
        float innerEdge = smoothstep(0.0, 0.06, rn);
        float outerFade = pow(1.0 - rn, 1.85);
        float hotBand = exp(-pow(rn / 0.26, 2.0));

        // 相对论多普勒增亮（左侧朝向镜头更炽白，右侧远离更深红琥珀）+ 前缘横贯事件视界的高光炽带
        float doppler = 0.68 + 0.62 * smoothstep(2.8, -2.8, vLocal.x);
        float frontBelt = 0.88 + 0.65 * smoothstep(-0.3, 1.5, vLocal.y);

        vec3 coreWhite = vec3(1.0, 0.98, 0.90);
        vec3 moltenGold = vec3(1.0, 0.70, 0.24);
        vec3 crimsonEdge = vec3(0.82, 0.26, 0.08);
        vec3 temporalCyan = vec3(0.38, 0.92, 1.0);

        vec3 col = mix(crimsonEdge, moltenGold, smoothstep(0.84, 0.12, rn));
        col = mix(col, coreWhite, clamp(hotBand * 0.95 + streaks * 0.34, 0.0, 1.0));
        col = mix(col, temporalCyan, clamp(uRewind * 0.78 + uDilation * 0.52, 0.0, 0.85));

        float density = (0.56 + 0.94 * streaks) * fineRings * innerEdge * outerFade * doppler * frontBelt;
        float alpha = clamp(density * (0.88 + 0.42 * uEnergy), 0.0, 0.98);
        if (alpha < 0.004) discard;
        // 增强炽热等离子体光通量，确保横跨纯黑事件视界前方时依然炽烈夺目
        gl_FragColor = vec4(col * (1.28 + 0.45 * hotBand), alpha);
      }
    `,
  });
  const accretionDisk = new THREE.Mesh(diskGeo, diskMat);
  // 与 horizonGroup.rotation.x(0.24) 叠加后呈 ~78° 经典《星际穿越》卡冈图雅横贯黑洞赤道倾角！
  accretionDisk.rotation.x = 1.12;
  accretionDisk.renderOrder = 3;
  horizonGroup.add(accretionDisk);

  // 3d. 对称相对论极光喷流（双正交高斯羽化光幕，从南北两极对称向外舒展，零生硬棱边）
  const jetGeo = new THREE.PlaneGeometry(1.7, 9.8);
  const jetMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.18 },
      uRewind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uRewind;
      void main() {
        if (uOpacity <= 0.004) discard;
        float ax = abs(vUv.x - 0.5) * 2.0; // 0 = 轴心, 1 = 边缘
        float ay = abs(vUv.y - 0.5) * 2.0; // 0 = 奇点中心, 1 = 两极远端
        // 从两极光子环外对称微张的极细喷流
        float beamW = mix(0.06, 0.34, ay);
        float coreBeam = exp(-pow(ax / max(0.01, beamW * 0.40), 2.0));
        float softHalo = exp(-pow(ax / max(0.01, beamW), 2.0)) * 0.42;
        float axialMask = smoothstep(0.21, 0.35, ay) * pow(1.0 - ay, 1.75);
        float pulse = 0.62 + 0.38 * sin(ay * 18.0 - uTime * 3.6);

        vec3 coreCol = vec3(0.95, 0.98, 1.0);
        vec3 outerCol = mix(vec3(0.42, 0.88, 1.0), vec3(1.0, 0.78, 0.40), 0.38 - 0.32 * uRewind);
        vec3 col = mix(outerCol, coreCol, coreBeam * 0.7);
        float alpha = clamp((coreBeam * 0.95 + softHalo) * axialMask * pulse * uOpacity, 0.0, 0.9);
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const jetGroup = new THREE.Group();
  const jetPlaneA = new THREE.Mesh(jetGeo, jetMat);
  const jetPlaneB = new THREE.Mesh(jetGeo, jetMat);
  jetPlaneB.rotation.y = Math.PI * 0.5;
  jetGroup.add(jetPlaneA, jetPlaneB);
  jetGroup.rotation.x = 1.12 - Math.PI / 2;
  jetGroup.renderOrder = 2;
  horizonGroup.add(jetGroup);

  // ---------------------------------------------------------------------------
  // 4. 破碎的永恒巨钟：6 片漂浮在 3D 空间中的残破罗马数字天文钟盘 + 相对论指针
  // ---------------------------------------------------------------------------
  function buildAntiqueClockTexture() {
    const size = 1024;
    const oc = new OffscreenCanvas(size, size);
    const g = oc.getContext("2d");
    g.clearRect(0, 0, size, size);
    g.translate(size / 2, size / 2);

    const drawRing = (r, w, color, glow, blur) => {
      g.save();
      g.shadowColor = glow;
      g.shadowBlur = blur;
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.lineWidth = w;
      g.strokeStyle = color;
      g.stroke();
      g.restore();
    };

    drawRing(476, 3.2, "rgba(255, 224, 156, 0.92)", "rgba(255, 180, 72, 0.85)", 14);
    drawRing(458, 1.5, "rgba(130, 232, 255, 0.65)", "rgba(80, 210, 255, 0.75)", 10);
    drawRing(368, 2.4, "rgba(255, 216, 142, 0.84)", "rgba(255, 174, 68, 0.75)", 12);
    drawRing(348, 1.2, "rgba(255, 216, 142, 0.42)", "rgba(255, 174, 68, 0.4)", 6);

    // 60 分度游标刻度 + 12 宫星辰菱标
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const major = i % 5 === 0;
      g.save();
      g.rotate(a);
      g.beginPath();
      g.moveTo(0, -458);
      g.lineTo(0, major ? -436 : -446);
      g.lineWidth = major ? 2.8 : 1.2;
      g.strokeStyle = major ? "rgba(255, 236, 182, 0.95)" : "rgba(255, 212, 136, 0.48)";
      g.stroke();
      g.restore();
    }

    // 12 宫经典罗马数字（带鎏金辉光）
    const romans = ["XII", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI"];
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "600 44px 'Georgia', 'Times New Roman', serif";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.save();
      g.rotate(a);
      g.shadowColor = "rgba(255, 184, 68, 0.92)";
      g.shadowBlur = 14;
      g.fillStyle = "rgba(255, 238, 194, 0.96)";
      g.fillText(romans[i], 0, -408);
      g.restore();
    }

    // 内部精密天文星历圆弧
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      g.save();
      g.rotate(a);
      g.beginPath();
      g.moveTo(0, -348);
      g.lineTo(0, -322);
      g.lineWidth = 1.2;
      g.strokeStyle = "rgba(124, 228, 255, 0.45)";
      g.stroke();
      g.restore();
    }

    const tex = new THREE.CanvasTexture(oc);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const clockTexture = buildAntiqueClockTexture();
  const clockGroup = new THREE.Group();
  clockGroup.rotation.set(0.34, -0.32, 0.12);
  worldRoot.add(clockGroup);

  // 将完整巨钟切割为 6 片悬浮的 3D 碎裂扇环（各自悬浮在不同半径与微倾角上，形成震撼的“时间碎裂”奇观！）
  const clockShards = [];
  const SHARD_COUNT = 6;
  const arcSpan = (Math.PI * 2) / SHARD_COUNT;
  for (let i = 0; i < SHARD_COUNT; i++) {
    const startAngle = i * arcSpan + 0.055;
    const thetaLen = arcSpan - 0.11;
    const segGeo = new THREE.RingGeometry(2.35, 3.85, 24, 1, startAngle, thetaLen);
    // 重新映射平面 UV 以精准采样整张罗马数字圆盘贴图
    const posAttr = segGeo.attributes.position;
    const uvAttr = segGeo.attributes.uv;
    for (let v = 0; v < posAttr.count; v++) {
      const x = posAttr.getX(v);
      const y = posAttr.getY(v);
      uvAttr.setXY(v, x / (3.85 * 2) + 0.5, y / (3.85 * 2) + 0.5);
    }
    uvAttr.needsUpdate = true;

    const shardMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uMap: { value: clockTexture },
        uTime: { value: 0 },
        uOpacity: { value: 0.78 },
        uRewind: { value: 0 },
        uPhase: { value: i * 1.05 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uMap;
        uniform float uTime;
        uniform float uOpacity;
        uniform float uRewind;
        uniform float uPhase;
        void main() {
          vec4 tex = texture2D(uMap, vUv);
          if (tex.a < 0.01) discard;
          float shimmer = 0.76 + 0.36 * sin(uTime * 1.4 + uPhase + vUv.x * 5.0);
          vec3 tint = mix(tex.rgb, vec3(0.46, 0.92, 1.0), uRewind * 0.65);
          gl_FragColor = vec4(tint * shimmer, tex.a * uOpacity);
        }
      `,
    });

    const mesh = new THREE.Mesh(segGeo, shardMat);
    mesh.renderOrder = 4;
    clockGroup.add(mesh);

    const midAng = startAngle + thetaLen * 0.5;
    clockShards.push({
      mesh,
      mat: shardMat,
      midAng,
      driftZ: (i % 2 === 0 ? 1 : -1) * (0.28 + (i % 3) * 0.22),
      driftOut: 0.14 + (i % 3) * 0.13,
      tiltX: (rand() - 0.5) * 0.26,
      tiltY: (rand() - 0.5) * 0.26,
      phase: i * 1.15,
    });
  }

  // 4b. 镂空星盘外环指针（从事件视界外缘 r=1.50 向外放射，绝不遮挡中心纯黑奇点！）
  const collarGeo = new THREE.RingGeometry(1.48, 1.535, 96);
  const collarMat = new THREE.MeshBasicMaterial({
    color: 0xffd786,
    transparent: true,
    opacity: 0.46,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const astrolabeCollar = new THREE.Mesh(collarGeo, collarMat);
  astrolabeCollar.position.z = 0.36;
  astrolabeCollar.renderOrder = 4;
  clockGroup.add(astrolabeCollar);

  function createClockHand(innerR, outerR, widthBase, colorHex) {
    const shape = new THREE.Shape();
    const midR = innerR + (outerR - innerR) * 0.24;
    shape.moveTo(0, innerR);
    shape.lineTo(widthBase, midR);
    shape.lineTo(widthBase * 0.22, outerR * 0.90);
    shape.lineTo(0, outerR);
    shape.lineTo(-widthBase * 0.22, outerR * 0.90);
    shape.lineTo(-widthBase, midR);
    shape.closePath();

    // 指针中段镂空菱形星窗，增加精密古董天文仪质感
    const hole = new THREE.Path();
    const h0 = innerR + (outerR - innerR) * 0.14;
    const h1 = innerR + (outerR - innerR) * 0.42;
    const hw = widthBase * 0.42;
    hole.moveTo(0, h0);
    hole.lineTo(hw, (h0 + h1) * 0.5);
    hole.lineTo(0, h1);
    hole.lineTo(-hw, (h0 + h1) * 0.5);
    hole.closePath();
    shape.holes.push(hole);

    const geo = new THREE.ShapeGeometry(shape);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 5;
    return { mesh, mat };
  }

  const minuteHand = createClockHand(1.50, 3.68, 0.088, 0xffe09c);
  minuteHand.mesh.position.z = 0.42;
  const hourHand = createClockHand(1.50, 2.68, 0.11, 0x72ebff);
  hourHand.mesh.position.z = 0.46;
  clockGroup.add(minuteHand.mesh, hourHand.mesh);

  // ---------------------------------------------------------------------------
  // 5. 程序化 3D 天文咬合齿轮 + 三道时空陀螺仪星环
  // ---------------------------------------------------------------------------
  function createGearMesh(innerR, outerR, teeth, colorHex) {
    const shape = new THREE.Shape();
    const step = (Math.PI * 2) / teeth;
    for (let i = 0; i < teeth; i++) {
      const a0 = i * step;
      const a1 = a0 + step * 0.25;
      const a2 = a0 + step * 0.45;
      const a3 = a0 + step * 0.70;
      const rTip = outerR + 0.16;
      if (i === 0) shape.moveTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
      else shape.lineTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
      shape.lineTo(Math.cos(a1) * rTip, Math.sin(a1) * rTip);
      shape.lineTo(Math.cos(a2) * rTip, Math.sin(a2) * rTip);
      shape.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
    }
    shape.closePath();

    const hole = new THREE.Path();
    hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
    shape.holes.push(hole);

    const geo = new THREE.ShapeGeometry(shape, 12);
    const edges = new THREE.EdgesGeometry(geo, 12);
    const lineMat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fillMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geo, fillMat), new THREE.LineSegments(edges, lineMat));
    group.renderOrder = 2;
    return { group, lineMat, fillMat };
  }

  const gearA = createGearMesh(2.85, 3.22, 36, 0xf2bf6d);
  gearA.group.position.set(0.35, -0.25, -1.25);
  gearA.group.rotation.set(0.45, -0.35, 0);

  const gearB = createGearMesh(1.45, 1.78, 24, 0x62e2ff);
  gearB.group.position.set(-2.35, 1.55, -1.85);
  gearB.group.rotation.set(-0.55, 0.42, 0);

  const gearC = createGearMesh(1.95, 2.28, 30, 0xffb35c);
  gearC.group.position.set(2.55, -1.75, -1.55);
  gearC.group.rotation.set(0.65, 0.30, 0);

  worldRoot.add(gearA.group, gearB.group, gearC.group);

  // 三道时空陀螺仪细光环
  function createGyroRing(radius, tube, colorA, colorB) {
    const geo = new THREE.TorusGeometry(radius, tube, 10, 128);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.45 },
        uColorA: { value: new THREE.Color(colorA) },
        uColorB: { value: new THREE.Color(colorB) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform float uTime;
        uniform float uOpacity;
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        void main() {
          float a = vUv.x * 6.2831853;
          float arc = pow(0.5 + 0.5 * sin(a - uTime * 1.4), 4.0);
          float arc2 = pow(0.5 + 0.5 * sin(a * 2.0 + uTime * 0.9), 5.0) * 0.55;
          vec3 col = mix(uColorA, uColorB, 0.5 + 0.5 * sin(a + uTime * 0.5));
          gl_FragColor = vec4(mix(col, vec3(1.0), arc * 0.4), (0.16 + 0.84 * clamp(arc + arc2, 0.0, 1.0)) * uOpacity);
        }
      `,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 4;
    return mesh;
  }

  const gyroA = createGyroRing(3.95, 0.014, 0xffcf72, 0x62e6ff);
  const gyroB = createGyroRing(4.65, 0.012, 0x5ce0ff, 0xff9a44);
  worldRoot.add(gyroA, gyroB);

  // ---------------------------------------------------------------------------
  // 6. 22 座悬浮黑曜石时间残碑（暗核 + 炽金/冰蓝逆光菲涅尔剪影，构建史诗纵深）
  // ---------------------------------------------------------------------------
  const monolithMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.25 },
      uRewind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vec4 mvPos = viewMatrix * worldPos;
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      uniform float uTime;
      uniform float uEnergy;
      uniform float uRewind;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(vViewDir);
        float fresnel = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.2);

        // 朝向奇点方向的强烈炽金逆光 + 宇宙冷蓝环境边缘光 + 细微时空金纹裂隙
        vec3 lightDir = normalize(vec3(1.75, 0.0, 0.0) - vWorldPos);
        float rimGold = max(0.0, dot(N, lightDir)) * 0.72 + fresnel * 0.90;

        float veinWave = sin(vWorldPos.y * 6.8 + sin(vWorldPos.x * 4.6 + vWorldPos.z * 3.7) * 2.4);
        float vein = pow(smoothstep(0.968, 0.999, abs(veinWave)), 3.2) * (0.45 + 0.55 * sin(uTime * 1.6 + vWorldPos.x * 2.0));

        vec3 obsidian = vec3(0.022, 0.028, 0.052);
        vec3 goldEdge = mix(vec3(1.0, 0.68, 0.24), vec3(0.45, 0.90, 1.0), uRewind * 0.72);
        vec3 coldEdge = vec3(0.28, 0.76, 1.0);

        vec3 col = obsidian
          + goldEdge * rimGold * (0.48 + 0.42 * uEnergy)
          + mix(goldEdge, coldEdge, 0.4) * vein * (0.52 + 0.38 * uEnergy)
          + coldEdge * fresnel * 0.28;
        gl_FragColor = vec4(col, 0.94);
      }
    `,
  });

  const monoliths = [];
  // 削尖五棱黑曜石尖碑与多面碎晶，避免普通长方体方块感
  const monolithSpireGeo = new THREE.CylinderGeometry(0.08, 0.38, 1.85, 5, 1);
  const monolithOctGeo = new THREE.OctahedronGeometry(0.52, 0);

  for (let i = 0; i < 22; i++) {
    const isForeground = i < 6;
    const isShard = i % 3 === 0;
    const mesh = new THREE.Mesh(isShard ? monolithOctGeo : monolithSpireGeo, monolithMat);

    const orbitAngle = (i / 22) * Math.PI * 2 + rand() * 0.4;
    const radius = isForeground ? 5.35 + rand() * 2.0 : 3.6 + rand() * 3.6;
    let yOff = (rand() - 0.5) * (isForeground ? 5.2 : 5.4);
    if (isForeground && Math.abs(yOff) < 1.45) {
      yOff = (yOff >= 0 ? 1 : -1) * (1.55 + rand() * 1.2);
    }
    const zOff = isForeground ? 1.45 + rand() * 1.35 : -2.9 + rand() * 3.3;

    // 尖锐修长尖碑 / 锋利浮空碎晶比例
    const sx = isShard ? 0.20 + rand() * 0.24 : 0.24 + rand() * 0.24;
    const sy = isShard ? 0.44 + rand() * 0.50 : 0.48 + rand() * 0.74;
    const sz = sx * (0.72 + rand() * 0.45);
    mesh.scale.set(sx, sy, sz);
    mesh.renderOrder = isForeground ? 6 : 2;
    worldRoot.add(mesh);

    monoliths.push({
      mesh,
      orbitAngle,
      radius,
      yOff,
      zOff,
      orbitSpeed: (0.045 + rand() * 0.065) * (i % 2 === 0 ? 1 : -1),
      rotX: rand() * Math.PI,
      rotY: rand() * Math.PI,
      rotZ: (rand() - 0.5) * 0.9,
      tumble: 0.14 + rand() * 0.24,
      phase: rand() * Math.PI * 2,
    });
  }

  // ---------------------------------------------------------------------------
  // 7. 9,000 粒子「时间之河」双螺旋熵流瀑布（从苍穹奔涌坠入奇点，支持逆流与局部减速）
  // ---------------------------------------------------------------------------
  const RIVER_COUNT = 9000;
  const riverSeed = new Float32Array(RIVER_COUNT * 4); // progress(0..1), streamArm, radialSpread, size
  const riverPos = new Float32Array(RIVER_COUNT * 3);
  for (let i = 0; i < RIVER_COUNT; i++) {
    riverSeed[i * 4] = rand();
    riverSeed[i * 4 + 1] = i % 3; // 0, 1 = 双臂时间之河; 2 = 吸积星环微尘
    riverSeed[i * 4 + 2] = (rand() - 0.5) * 2.0;
    riverSeed[i * 4 + 3] = 1.6 + Math.pow(rand(), 1.8) * 4.8;
  }

  const riverGeo = new THREE.BufferGeometry();
  riverGeo.setAttribute("position", new THREE.BufferAttribute(riverPos, 3));
  riverGeo.setAttribute("aSeed", new THREE.BufferAttribute(riverSeed, 4));

  const riverMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uFlowTime: { value: 0 },
      uPixelRatio: { value: Math.min(dpr || 1, 1.5) },
      uEnergy: { value: 0.25 },
      uRewind: { value: 0 },
      uDilation: { value: 0 },
      uPointerWorld: { value: new THREE.Vector2(0, 0) },
      uPointerActive: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed; // u0, arm, spread, size

      uniform float uFlowTime;
      uniform float uPixelRatio;
      uniform float uEnergy;
      uniform float uRewind;
      uniform float uDilation;
      uniform vec2 uPointerWorld;
      uniform float uPointerActive;

      varying float vProgress;
      varying float vSpark;
      varying float vHighlight;

      void main() {
        float arm = aSeed.y;
        float spread = aSeed.z;
        float t = fract(aSeed.x + uFlowTime * (arm > 1.5 ? 0.08 : 0.055));

        vec3 p;
        if (arm < 1.5) {
          // 双臂时间之河：从远方时空螺旋俯冲坠入黑洞吸积盘（t=0 遥远过去 -> t=1 坠入事件视界）
          float armOffset = arm * 3.14159265;
          float r = mix(6.8, 1.18, pow(t, 0.78));
          float angle = armOffset + t * 8.6 + spread * 0.28;
          float tubeWidth = mix(0.95, 0.14, t);
          float yArch = (1.0 - t) * (1.0 - t) * (arm < 0.5 ? 2.4 : -1.8) + sin(angle * 2.0) * 0.32 * (1.0 - t);
          p.x = cos(angle) * r + cos(angle * 3.0) * spread * tubeWidth * 0.45;
          p.y = yArch + spread * tubeWidth * 0.42;
          p.z = sin(angle) * r * 0.56 + sin(t * 9.0 + spread * 4.0) * 0.28;
        } else {
          // 围绕破碎时钟外围的熵尘星带
          float a = t * 6.2831853 + spread * 1.4;
          float r = 2.2 + abs(spread) * 3.2;
          p.x = cos(a) * r;
          p.y = sin(a) * r * 0.42 + spread * 0.55;
          p.z = sin(a) * r * 0.65;
        }

        // 鼠标局部时间减速场：靠近光标的粒子向周围柔和排开并闪烁时间冰蓝高亮
        float ptrGlow = 0.0;
        if (uPointerActive > 0.01) {
          vec2 dPtr = p.xy - uPointerWorld;
          float distPtr = length(dPtr);
          float field = exp(-distPtr * distPtr * 0.45) * uPointerActive;
          p.xy += normalize(dPtr + vec2(0.0001)) * field * 0.48;
          p.z += field * 0.9;
          ptrGlow = field;
        }

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float fadeEnds = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.92, 1.0, t));
        float twinkle = 0.52 + 0.48 * sin(uFlowTime * 5.0 + aSeed.x * 47.0);
        float sz = aSeed.w * (0.85 + 0.35 * uEnergy + 0.55 * ptrGlow + 0.35 * uRewind);
        gl_PointSize = clamp(sz * uPixelRatio * (11.0 / max(1.6, -mvPos.z)), 1.4, 15.0);

        vProgress = t;
        vSpark = fadeEnds * twinkle;
        vHighlight = clamp(ptrGlow + uRewind * 0.75 + uDilation * 0.5, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vProgress;
      varying float vSpark;
      varying float vHighlight;

      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p);
        if (d > 0.5) discard;
        float core = exp(-d * d * 24.0);
        float halo = exp(-d * d * 6.8) * 0.42;

        // 冰蓝过去 -> 炽金现在 -> 暮红终焉
        vec3 pastCyan = vec3(0.38, 0.88, 1.0);
        vec3 nowGold = vec3(1.0, 0.82, 0.46);
        vec3 endEmber = vec3(1.0, 0.44, 0.20);

        vec3 col = vProgress < 0.55
          ? mix(pastCyan, nowGold, vProgress / 0.55)
          : mix(nowGold, endEmber, (vProgress - 0.55) / 0.45);

        col = mix(col, pastCyan, vHighlight * 0.65);
        col = mix(col, vec3(1.0), core * 0.6);

        gl_FragColor = vec4(col, clamp(core + halo, 0.0, 1.0) * vSpark * 0.84);
      }
    `,
  });
  const timeRiver = new THREE.Points(riverGeo, riverMat);
  timeRiver.frustumCulled = false;
  timeRiver.renderOrder = 5;
  worldRoot.add(timeRiver);

  // ---------------------------------------------------------------------------
  // 8. 3D 时空逆流冲击波环（贴合时钟平面扩散的冰蓝/鎏金引力波）
  // ---------------------------------------------------------------------------
  const waveGeo = new THREE.PlaneGeometry(11.5, 11.5);
  const waveMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uWave: { value: 0 },
      uRewind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uWave;
      uniform float uRewind;
      void main() {
        if (uWave <= 0.002 || uWave >= 0.998) discard;
        float r = length((vUv - 0.5) * 2.0);
        if (r > 1.0) discard;
        float r1 = mix(0.16, 0.98, uWave);
        float r2 = mix(0.10, 0.80, uWave);
        float ring1 = exp(-pow((r - r1) / 0.026, 2.0));
        float ring2 = exp(-pow((r - r2) / 0.048, 2.0)) * 0.5;
        float env = sin(uWave * 3.14159265);
        vec3 col = mix(vec3(1.0, 0.78, 0.36), vec3(0.42, 0.92, 1.0), 0.35 + 0.65 * uRewind);
        float alpha = clamp((ring1 + ring2) * env * 0.85, 0.0, 1.0);
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const shockWave = new THREE.Mesh(waveGeo, waveMat);
  shockWave.position.z = 0.25;
  shockWave.renderOrder = 5;
  clockGroup.add(shockWave);

  // ---------------------------------------------------------------------------
  // 9. 并发子代理「时序锚点星体」（最多 5 颗沿倾角椭圆疾驰的钻石星核）
  // ---------------------------------------------------------------------------
  const MAX_ANCHORS = 5;
  const anchorGeo = new THREE.OctahedronGeometry(0.14, 0);
  const anchors = [];
  for (let i = 0; i < MAX_ANCHORS; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? 0xffe29a : 0x6ef0ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(anchorGeo, mat);
    mesh.renderOrder = 6;
    worldRoot.add(mesh);
    anchors.push({ mesh, mat, index: i, tilt: 0.4 + i * 0.28, radius: 3.15 + i * 0.34 });
  }

  // ---------------------------------------------------------------------------
  // 10. 远景深空星辰 + 前景慢镜尘埃
  // ---------------------------------------------------------------------------
  const STAR_COUNT = 360;
  const starPos = new Float32Array(STAR_COUNT * 3);
  const starMeta = new Float32Array(STAR_COUNT * 3); // layer, phase, size
  for (let i = 0; i < STAR_COUNT; i++) {
    const isNear = i < 55;
    const layer = isNear ? 0.76 + rand() * 0.24 : rand() * 0.42;
    const z = isNear ? 2.4 + rand() * 2.8 : -11.0 + rand() * 6.5;
    let x = (rand() - 0.5) * (isNear ? 16.0 : 34.0);
    if (isNear && x > -3.5 && x < 0.8) {
      x = rand() < 0.75 ? 1.4 + rand() * 5.8 : -7.0 + rand() * 2.8;
    }
    starPos[i * 3] = x;
    starPos[i * 3 + 1] = (rand() - 0.5) * (isNear ? 10.0 : 20.0);
    starPos[i * 3 + 2] = z;
    starMeta[i * 3] = layer;
    starMeta[i * 3 + 1] = rand() * Math.PI * 2;
    starMeta[i * 3 + 2] = isNear ? 5.0 + rand() * 8.5 : 1.5 + rand() * 3.0;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute("aMeta", new THREE.BufferAttribute(starMeta, 3));
  const starMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(dpr || 1, 1.5) },
      uParallax: { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aMeta;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform vec2 uParallax;
      varying float vAlpha;
      varying float vLayer;
      void main() {
        vec3 p = position;
        p.x += uParallax.x * (0.18 + aMeta.x * 1.45) + sin(uTime * 0.25 + aMeta.y) * 0.18 * aMeta.x;
        p.y += uParallax.y * (0.14 + aMeta.x * 1.05) + cos(uTime * 0.22 + aMeta.y) * 0.14 * aMeta.x;
        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;
        float tw = 0.42 + 0.58 * sin(uTime * (1.2 + aMeta.x * 1.6) + aMeta.y);
        gl_PointSize = clamp(aMeta.z * uPixelRatio * (11.0 / max(1.5, -mvPos.z)), 1.3, 20.0);
        vAlpha = tw * mix(0.48, 0.70, aMeta.x);
        vLayer = aMeta.x;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vAlpha;
      varying float vLayer;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p);
        if (d > 0.5) discard;
        float shape = mix(exp(-d * d * 24.0), smoothstep(0.5, 0.08, d) * 0.72, vLayer * 0.62);
        vec3 col = mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 0.82, 0.52), vLayer);
        gl_FragColor = vec4(col, shape * vAlpha);
      }
    `,
  });
  const starField = new THREE.Points(starGeo, starMat);
  starField.frustumCulled = false;
  starField.renderOrder = 0;
  scene.add(starField);

  // ---------------------------------------------------------------------------
  // 11. 时空流速物理状态与自由交互驱动
  // ---------------------------------------------------------------------------
  let flowTime = 0;
  let clockAngle = 0;
  let rewindEnergy = 0;   // 点击触发：0 -> 1 剧烈时间逆流后平滑衰减
  let waveProgress = 0;
  let smoothDilation = 0; // AI thinking 触发：进入相对论子弹时间凝滞
  let camYaw = 0;
  let camPitch = 0;

  function applyLayout(w, h) {
    const aspect = w / Math.max(1, h);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    bgMat.uniforms.uAspect.value = aspect;

    // 偏右构图，保护左侧聊天区与侧边栏清爽可读
    const xShift = Math.min(2.35, Math.max(0.8, aspect * 0.96));
    worldRoot.position.set(xShift, 0.02, 0);
    const scale = aspect < 1.15 ? 0.68 : aspect < 1.45 ? 0.82 : 0.92;
    worldRoot.scale.setScalar(scale);

    const projected = new THREE.Vector3(xShift, 0.02, 0).project(camera);
    bgMat.uniforms.uCenterUv.value.set(projected.x * 0.5 + 0.5, projected.y * 0.5 + 0.5);
  }
  applyLayout(width, height);

  return {
    resize(nextWidth, nextHeight, nextDpr) {
      const clamped = Math.min(nextDpr || 1, 1.5);
      renderer.setPixelRatio(clamped);
      renderer.setSize(nextWidth, nextHeight, false);
      riverMat.uniforms.uPixelRatio.value = clamped;
      starMat.uniforms.uPixelRatio.value = clamped;
      applyLayout(nextWidth, nextHeight);
    },
    onGreet() {
      // 点击触发「时间逆流」：指针与星河瞬间倒转、破碎巨钟回溯聚拢、时空波纹震荡！
      rewindEnergy = 1.0;
      waveProgress = 0.001;
    },
    update(frame) {
      const dt = Math.min(frame.delta || 0.016, 0.1);
      const t = frame.elapsed || 0;
      const energy = frame.energy || 0.22;

      rewindEnergy = Math.max(0, rewindEnergy - dt * 0.42);
      if (waveProgress > 0) {
        waveProgress += dt * 0.62;
        if (waveProgress >= 1) waveProgress = 0;
      }
      const activeWave = Math.max(frame.ripple || 0, waveProgress);

      // AI 思考状态进入「时间凝滞 / 子弹时间」
      const isThinking = frame.mood === "waiting" || frame.directorState === "thinking";
      const isRunning = frame.mood === "running" || frame.directorState === "working_tools";
      smoothDilation += ((isThinking ? 1 : 0) - smoothDilation) * (1 - Math.exp(-dt * 2.8));

      // 计算有效时间流速：待机 1.0、思考凝滞 0.16、运行超频 1.95、点击逆流高达 -3.2！
      let timeVelocity = 1.0 + energy * 0.95 + (isRunning ? 0.65 : 0);
      timeVelocity = timeVelocity * (1.0 - smoothDilation * 0.84);
      if (rewindEnergy > 0.01) {
        timeVelocity = timeVelocity * (1.0 - rewindEnergy) - rewindEnergy * 3.4;
      }

      flowTime += dt * timeVelocity;
      clockAngle += dt * 0.42 * timeVelocity;

      // 鼠标自由 3D 环绕运镜（阻尼丝滑）
      const ptrX = (frame.pointerX || 0) * (frame.pointerActive || 0);
      const ptrY = (frame.pointerY || 0) * (frame.pointerActive || 0);
      const camApproach = 1 - Math.exp(-dt * 4.5);
      camYaw += (ptrX * 0.42 - camYaw) * camApproach;
      camPitch += (ptrY * 0.28 - camPitch) * camApproach;

      worldRoot.rotation.y = camYaw + Math.sin(t * 0.22) * 0.08;
      worldRoot.rotation.x = camPitch + Math.cos(t * 0.18) * 0.05;

      // 1. 黑洞事件视界、引力透镜与吸积盘更新
      bhSphereMat.uniforms.uTime.value = t;
      bhSphereMat.uniforms.uEnergy.value = energy + (isRunning ? 0.35 : 0);
      bhSphereMat.uniforms.uRewind.value = rewindEnergy;
      bhSphereMat.uniforms.uDilation.value = smoothDilation;

      lensMat.uniforms.uTime.value = flowTime;
      lensMat.uniforms.uEnergy.value = energy + (isRunning ? 0.35 : 0);
      lensMat.uniforms.uRewind.value = rewindEnergy;
      lensMat.uniforms.uDilation.value = smoothDilation;

      diskMat.uniforms.uTime.value = flowTime;
      diskMat.uniforms.uEnergy.value = energy + (isRunning ? 0.4 : 0);
      diskMat.uniforms.uRewind.value = rewindEnergy;
      diskMat.uniforms.uDilation.value = smoothDilation;

      // 极光相对论喷流（平时极淡，运行态/完成冲波时爆发！）
      jetMat.uniforms.uTime.value = flowTime;
      jetMat.uniforms.uRewind.value = rewindEnergy;
      jetMat.uniforms.uOpacity.value = 0.08 + energy * 0.24 + (isRunning ? 0.22 : 0) + activeWave * 0.35;

      // 2. 破碎永恒巨钟的 6 片 3D 残片：待机优雅离散漂浮，逆流/思考时向完整回溯聚拢！
      const fractureFactor = 1.0 - Math.max(rewindEnergy * 0.82, smoothDilation * 0.55);
      clockGroup.rotation.z = 0.12 + clockAngle * 0.18;
      for (const s of clockShards) {
        const breathe = Math.sin(t * 0.9 + s.phase) * 0.08 * fractureFactor;
        const out = s.driftOut * fractureFactor + breathe;
        s.mesh.position.set(
          Math.cos(s.midAng) * out,
          Math.sin(s.midAng) * out,
          s.driftZ * fractureFactor + Math.cos(t * 0.8 + s.phase) * 0.09,
        );
        s.mesh.rotation.set(s.tiltX * fractureFactor, s.tiltY * fractureFactor, 0);
        s.mat.uniforms.uTime.value = t;
        s.mat.uniforms.uRewind.value = Math.max(rewindEnergy, smoothDilation * 0.6);
        s.mat.uniforms.uOpacity.value = 0.62 + 0.28 * energy + 0.25 * rewindEnergy;
      }

      // 相对论指针与星盘外环：分针与时针在逆流时反向疾旋
      minuteHand.mesh.rotation.z = -clockAngle * 1.45;
      hourHand.mesh.rotation.z = -clockAngle * 0.24;
      minuteHand.mat.color.setHex(rewindEnergy > 0.25 ? 0x70f0ff : 0xffe09c);
      collarMat.color.setHex(rewindEnergy > 0.25 ? 0x70f0ff : 0xffd786);
      collarMat.opacity = 0.36 + 0.28 * energy + 0.26 * rewindEnergy;

      // 3. 天文齿轮与陀螺仪星环
      gearA.group.rotation.z = clockAngle * 0.55;
      gearB.group.rotation.z = -clockAngle * 0.82;
      gearC.group.rotation.z = clockAngle * 0.68;
      gearA.lineMat.opacity = 0.28 + 0.32 * energy + 0.24 * rewindEnergy;
      gearB.lineMat.opacity = 0.24 + 0.34 * energy + 0.30 * smoothDilation;
      gearC.lineMat.opacity = 0.24 + 0.28 * energy;

      gyroA.rotation.set(1.18 + Math.sin(t * 0.3) * 0.12, 0.32, flowTime * 0.24);
      gyroA.material.uniforms.uTime.value = flowTime;
      gyroA.material.uniforms.uOpacity.value = 0.32 + 0.34 * energy + 0.28 * rewindEnergy;

      gyroB.rotation.set(-0.96, -0.45 + Math.cos(t * 0.26) * 0.14, -flowTime * 0.18);
      gyroB.material.uniforms.uTime.value = -flowTime * 0.9;
      gyroB.material.uniforms.uOpacity.value = 0.28 + 0.34 * energy + 0.24 * smoothDilation;

      // 4. 22 座悬浮黑曜石残碑在无重力轨道中缓缓公转翻滚
      monolithMat.uniforms.uTime.value = t;
      monolithMat.uniforms.uEnergy.value = energy + (isRunning ? 0.3 : 0);
      monolithMat.uniforms.uRewind.value = rewindEnergy;
      for (const m of monoliths) {
        const a = m.orbitAngle + flowTime * m.orbitSpeed;
        m.mesh.position.set(
          Math.cos(a) * m.radius,
          m.yOff + Math.sin(t * 0.65 + m.phase) * 0.22,
          m.zOff + Math.sin(a) * m.radius * 0.35,
        );
        m.mesh.rotation.set(
          m.rotX + flowTime * m.tumble * 0.45,
          m.rotY + flowTime * m.tumble * 0.65,
          m.rotZ,
        );
      }

      // 5. 9,000 粒子时间之河更新
      riverMat.uniforms.uFlowTime.value = flowTime;
      riverMat.uniforms.uEnergy.value = energy + (isRunning ? 0.35 : 0);
      riverMat.uniforms.uRewind.value = rewindEnergy;
      riverMat.uniforms.uDilation.value = smoothDilation;
      riverMat.uniforms.uPointerWorld.value.set(ptrX * 4.5, -ptrY * 3.2);
      riverMat.uniforms.uPointerActive.value = frame.pointerActive || 0;

      // 6. 时空冲击波
      waveMat.uniforms.uWave.value = activeWave;
      waveMat.uniforms.uRewind.value = Math.max(rewindEnergy, smoothDilation * 0.6);

      // 7. 并发子代理「时序锚点星体」
      const activeCompanions = Math.max(0, Math.min(MAX_ANCHORS, frame.companionCount || 0));
      for (const a of anchors) {
        const w = Math.max(0, Math.min(1, activeCompanions - a.index));
        const idleSpark = a.index < 2 ? 0.22 : 0;
        const opacity = Math.max(idleSpark, w * 0.94);
        a.mat.opacity = opacity;
        a.mesh.visible = opacity > 0.01;
        if (a.mesh.visible) {
          const ang = flowTime * (0.95 + a.index * 0.16) + a.index * 1.25;
          a.mesh.position.set(
            Math.cos(ang) * a.radius,
            Math.sin(ang) * a.radius * Math.cos(a.tilt),
            Math.sin(ang) * a.radius * Math.sin(a.tilt),
          );
          a.mesh.rotation.set(t * 1.4, t * 1.8, 0);
        }
      }

      // 8. 背景苍穹与深空/前景星尘
      bgMat.uniforms.uTime.value = t;
      bgMat.uniforms.uEnergy.value = energy + (isRunning ? 0.3 : 0);
      bgMat.uniforms.uRewind.value = rewindEnergy;
      bgMat.uniforms.uDilation.value = smoothDilation;

      starMat.uniforms.uTime.value = t;
      starMat.uniforms.uParallax.value.set(-ptrX * 1.1, ptrY * 0.85);

      renderer.render(scene, camera);
    },
  };
}
