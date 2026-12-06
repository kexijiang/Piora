export function startObservatory(THREE, createEffect) {
  const byId = id => document.getElementById(id);
  const canvas = byId("stage");
  const chapterButtons = [...document.querySelectorAll("[data-chapter]")];
  const verses = [
    "最后一线日光，正穿过瓶颈。",
    "砂沿原路上升，海面接住了晨光。",
    "最后一粒砂悬在半空，群星在远处划过。",
  ];
  const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
  let paused = motionPreference.matches;
  let chapter = 0;
  let time = 0;
  let elapsed = 0;
  let lastTick = 0;
  let request = 0;
  let needsFrame = true;
  let contextLost = false;
  let yaw = 0;
  let pitch = 0;
  let zoom = 1;
  let viewX = 0;
  let viewY = 0;
  let hovering = false;
  let holdTimer = 0;
  let gestureMoved = false;
  let startX = 0;
  let startY = 0;
  let pinchSpan = 0;
  const holds = new Set();
  const pointers = new Map();
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const bounds = () => {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    return { width:w, height:h, dpr:Math.min(devicePixelRatio || 1, 1.6, Math.sqrt(2900000 / (w*h))) };
  };
  const instance = createEffect({ THREE, canvas, ...bounds(), isDark:true, standalone:true });
  const sound = createSoundField();
  const reverseButton = byId("reverse");
  let lastReadout = "";
  let lastShare = -1;
  let dawnSounded = false;

  function notice(message, retry = false) {
    byId("notice-text").textContent = message;
    byId("retry").hidden = !retry;
    byId("notice").hidden = false;
  }

  function frame(now) {
    request = 0;
    if (document.hidden || contextLost) return;
    const dt = lastTick ? clamp((now - lastTick) / 1000, 0, 0.08) : 0;
    lastTick = now;
    const forced = holds.size > 0;
    const moving = !paused || forced;
    const delta = moving ? dt : 0;
    elapsed += delta;
    try {
      const sand = instance.update({
        elapsed, delta, width:canvas.clientWidth, height:canvas.clientHeight,
        pointerX:viewX, pointerY:viewY, pointerActive:hovering ? 1 : 0,
        energy:0.24, ripple:0, mood:"idle", directorState:"idle", companionCount:0,
        paused:!moving, standalone:true, orbitYaw:yaw, orbitPitch:pitch, zoom,
        chapter, reversing:forced, manualView:true,
      });
      time=sand.time;
      const share=Math.round(sand.upperShare*100);
      if(share!==lastShare) {
        byId("sand-share").textContent="上腔余砂 "+share+"%";
        lastShare=share;
      }
      if (forced) {
        reverseButton.style.setProperty("--charge",sand.sunrise.toFixed(2));
        const label=sand.sunrise>.95 ? "日光已升起" : "正在倒流";
        if (reverseButton.textContent!==label) reverseButton.textContent=label;
        if(sand.sunrise>.95&&!dawnSounded){sound.chime();dawnSounded=true;}
      }
    } catch (error) {
      contextLost = true;
      notice("画面暂时中断。可以重新载入观测所。", true);
      console.error(error);
      return;
    }
    const tenths = Math.floor(Math.abs(time)*10);
    const seconds = Math.floor(tenths/10);
    const stamp = "T " + (time < 0 ? "− " : "+ ")
      + String(Math.floor(seconds / 60)).padStart(2,"0") + ":"
      + String(seconds % 60).padStart(2,"0")+"."+tenths%10;
    if (stamp !== lastReadout) {
      byId("timecode").textContent = stamp;
      lastReadout = stamp;
    }
    needsFrame = false;
    if (moving) request = requestAnimationFrame(frame);
    else lastTick = 0;
  }

  function invalidate() {
    needsFrame = true;
    if (!request && !document.hidden && !contextLost) request = requestAnimationFrame(frame);
  }

  function updatePause() {
    byId("motion-label").textContent = paused ? "播放" : "暂停";
    byId("motion-icon").textContent = paused ? "▷" : "Ⅱ";
    byId("motion").setAttribute("aria-label", paused ? "播放动画" : "暂停动画");
    invalidate();
  }

  function setHold(source, on) {
    const previous = holds.size > 0;
    if (on) holds.add(source); else holds.delete(source);
    const active = holds.size > 0;
    if (active === previous) return;
    reverseButton.setAttribute("aria-pressed", String(active));
    reverseButton.textContent = active ? "正在倒流" : "按住倒转时间";
    if (!active) {reverseButton.style.setProperty("--charge","0");dawnSounded=false;}
    sound.tune(chapter, active);
    invalidate();
  }

  function selectChapter(index) {
    if (index === chapter) return;
    chapter = index;
    chapterButtons.forEach((button, i) => {
      if (i === chapter) button.setAttribute("aria-current","true");
      else button.removeAttribute("aria-current");
    });
    byId("verse").textContent = verses[chapter];
    instance.onGreet?.();
    sound.tune(chapter, holds.size > 0);
    invalidate();
  }

  function resetView() {
    yaw = 0; pitch = 0; zoom = 1;
    hovering = false; viewX = 0; viewY = 0;
    invalidate();
  }

  function aim(event) {
    const rect = canvas.getBoundingClientRect();
    viewX = clamp((event.clientX-rect.left)/rect.width*2-1, -1, 1);
    viewY = clamp((event.clientY-rect.top)/rect.height*2-1, -1, 1);
    hovering = event.pointerType !== "touch";
  }
  function fingerSpan() {
    const [a,b] = [...pointers.values()];
    return Math.hypot(a.x-b.x, a.y-b.y);
  }
  function cancelHoldTimer() { clearTimeout(holdTimer); holdTimer = 0; }
  function finishPointer(event, allowTap) {
    if (!pointers.has(event.pointerId)) return;
    const tap = allowTap && pointers.size === 1 && !gestureMoved && !holds.has("canvas");
    cancelHoldTimer();
    setHold("canvas",false);
    pointers.delete(event.pointerId);
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (!pointers.size) {
      canvas.classList.remove("dragging");
      if (tap) selectChapter((chapter + 1) % 3);
      if (event.pointerType === "touch") hovering = false;
    } else {
      gestureMoved = true;
    }
    invalidate();
  }
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointers.size >= 2) return;
    aim(event);
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add("dragging");
    if (pointers.size === 1) {
      gestureMoved = false;
      startX = event.clientX; startY = event.clientY;
      cancelHoldTimer();
      holdTimer = setTimeout(() => setHold("canvas", true), 350);
    } else {
      gestureMoved = true;
      pinchSpan = fingerSpan();
      cancelHoldTimer(); setHold("canvas", false);
    }
  });
  canvas.addEventListener("pointermove", event => {
    aim(event);
    const last = pointers.get(event.pointerId);
    if (last) {
      const dx = event.clientX-last.x, dy = event.clientY-last.y;
      last.x = event.clientX; last.y = event.clientY;
      if (pointers.size === 2) {
        const nextSpan = fingerSpan();
        if (pinchSpan > 0 && nextSpan > 0) zoom = clamp(zoom * nextSpan / pinchSpan,0.58,1.95);
        pinchSpan = nextSpan;
      } else {
        if (Math.hypot(event.clientX-startX,event.clientY-startY)>5) gestureMoved = true;
        if (gestureMoved) {
          cancelHoldTimer(); setHold("canvas",false);
          yaw -= dx * Math.PI * 2 / Math.max(340,canvas.clientWidth*.85);
          pitch = clamp(pitch+dy*2.2/Math.max(300,canvas.clientHeight),-.42,.65);
        }
      }
    }
    invalidate();
  });
  canvas.addEventListener("pointerup", e => finishPointer(e,true));
  canvas.addEventListener("pointercancel", e => finishPointer(e,false));
  canvas.addEventListener("lostpointercapture", e => finishPointer(e,false));
  canvas.addEventListener("pointerleave", () => { hovering = false; invalidate(); });
  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    const units = event.deltaMode===1 ? 16 : event.deltaMode===2 ? canvas.clientHeight : 1;
    zoom = clamp(zoom * Math.exp(-event.deltaY*units*.0011), .58, 1.95);
    invalidate();
  },{passive:false});
  reverseButton.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    reverseButton.setPointerCapture(event.pointerId);
    setHold("button",true);
  });
  for (const name of ["pointerup","pointercancel","lostpointercapture"]) {
    reverseButton.addEventListener(name,() => setHold("button",false));
  }
  reverseButton.addEventListener("contextmenu", e => e.preventDefault());
  chapterButtons.forEach((button,i)=>button.addEventListener("click",()=>selectChapter(i)));
  byId("motion").addEventListener("click",()=>{ paused = !paused; updatePause(); });
  byId("reset").addEventListener("click",resetView);
  byId("retry").addEventListener("click",()=>location.reload());
  const soundButton = byId("sound");
  soundButton.addEventListener("click",async()=>{
    soundButton.disabled = true;
    try {
      const enabled = await sound.toggle(chapter,holds.size>0);
      soundButton.setAttribute("aria-pressed",String(enabled));
      soundButton.setAttribute("aria-label",enabled ? "关闭环境声" : "开启环境声");
      byId("sound-label").textContent = enabled ? "声音开" : "声音关";
    } catch { notice("本机浏览器当前无法播放环境声。"); }
    finally { soundButton.disabled = false; }
  });
  byId("screen").hidden = !document.fullscreenEnabled;
  byId("screen").addEventListener("click",async()=>{
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { notice("当前窗口无法进入全屏。"); }
  });
  document.addEventListener("fullscreenchange",()=>{
    byId("screen-label").textContent = document.fullscreenElement ? "退出" : "全屏";
    byId("screen").setAttribute("aria-label",document.fullscreenElement ? "退出全屏" : "进入全屏");
  });
  window.addEventListener("keydown", event=>{
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === "Space" || (event.key === "Enter" && event.target === reverseButton)) {
      if (event.target.closest?.("button") && event.target !== reverseButton) return;
      event.preventDefault();
      setHold("key",true);
      return;
    }
    if (event.target.closest?.("button")) return;
    switch(event.key) {
      case "1": case "2": case "3": selectChapter(Number(event.key)-1); break;
      case "ArrowLeft": yaw -= .13; break;
      case "ArrowRight": yaw += .13; break;
      case "ArrowUp": pitch = clamp(pitch+.08,-.42,.65); break;
      case "ArrowDown": pitch = clamp(pitch-.08,-.42,.65); break;
      case "+": case "=": zoom = clamp(zoom*1.1,.58,1.95); break;
      case "-": zoom = clamp(zoom/1.1,.58,1.95); break;
      case "Home": resetView(); break;
      default: return;
    }
    event.preventDefault(); invalidate();
  });
  window.addEventListener("keyup",event=>{
    if (event.code === "Space" || event.key === "Enter") setHold("key",false);
  });
  function clearGesture() {
    cancelHoldTimer();
    for (const id of [...holds]) setHold(id,false);
    pointers.clear(); canvas.classList.remove("dragging");
    hovering = false;
  }
  window.addEventListener("blur", clearGesture);
  document.addEventListener("visibilitychange",()=>{
    sound.visibility(!document.hidden);
    if (document.hidden) {
      clearGesture(); cancelAnimationFrame(request); request = 0; lastTick = 0;
    } else if (needsFrame || !paused) invalidate();
  });
  motionPreference.addEventListener("change", e=>{ paused = e.matches; updatePause(); });
  const observer = new ResizeObserver(()=>{
    const {width,height,dpr} = bounds();
    instance.resize?.(width,height,dpr); invalidate();
  });
  observer.observe(canvas);
  canvas.addEventListener("webglcontextlost",event=>{
    event.preventDefault(); contextLost = true;
    cancelAnimationFrame(request); request = 0;
    notice("图形设备连接中断，可以重新载入。",true);
  });
  canvas.addEventListener("webglcontextrestored",()=>{
    contextLost = false; lastTick = 0; byId("notice").hidden = true; invalidate();
  });
  updatePause();
}

function createSoundField() {
  let ctx, master, filter;
  const voices = [];
  let active = false;
  let stopTimer;
  const chords = [[55,82.4069,123.4708],[48.9994,73.4162,110],[41.2034,61.7354,92.4986]];
  function tune(chapter,held) {
    if (!ctx) return;
    const now = ctx.currentTime;
    voices.forEach((pair,i)=>{
      const hz = chords[chapter][i]*(held ? .943874 : 1);
      pair[0].frequency.setTargetAtTime(hz,now,.6);
      pair[1].frequency.setTargetAtTime(hz*2.003,now,.8);
    });
    filter.frequency.setTargetAtTime(held ? 380 : [650,850,315][chapter],now,.65);
  }
  function fade(audible) {
    clearTimeout(stopTimer);
    if (!ctx) return;
    if (audible) void ctx.resume().catch(()=>{});
    master.gain.setTargetAtTime(audible ? .15 : 0,ctx.currentTime,.14);
    if (!audible) stopTimer = setTimeout(()=>{ void ctx.suspend().catch(()=>{}); },800);
  }
  return {
    tune,
    chime() {
      if(!active||!ctx||ctx.state!=="running")return;
      const now=ctx.currentTime;
      for(const [hz,gain,decay] of [[659.25,.14,1.6],[990.7,.062,1.05],[1768,.025,.66]]) {
        const osc=ctx.createOscillator(),envelope=ctx.createGain();
        osc.type="sine";osc.frequency.value=hz;
        envelope.gain.setValueAtTime(.0001,now);
        envelope.gain.exponentialRampToValueAtTime(gain,now+.014);
        envelope.gain.exponentialRampToValueAtTime(.0001,now+decay);
        osc.connect(envelope);envelope.connect(master);
        osc.onended=()=>{osc.disconnect();envelope.disconnect();};
        osc.start(now);osc.stop(now+decay+.02);
      }
    },
    visibility(visible) { fade(active && visible); },
    async toggle(chapter,held) {
      if (!ctx) {
        ctx = new AudioContext();
        master = ctx.createGain(); master.gain.value = 0;
        filter = ctx.createBiquadFilter(); filter.type = "lowpass";
        filter.Q.value = .54; filter.connect(master); master.connect(ctx.destination);
        for (let i=0;i<3;i++) {
          const pair = [];
          for(let j=0;j<2;j++) {
            const osc = ctx.createOscillator(), gain = ctx.createGain();
            osc.type = j ? "sine" : "triangle";
            gain.gain.value = (j ? .13 : .24)/(1+i*.45);
            osc.connect(gain); gain.connect(filter); osc.start(); pair.push(osc);
          }
          voices.push(pair);
        }
      }
      if (!active) await ctx.resume();
      active = !active; tune(chapter,held); fade(active); return active;
    },
  };
}
