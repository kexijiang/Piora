import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_BRAND, APP_DISPLAY_NAME } from "./branding.js";

// Use Lucent's porcelain backdrop from the first native paint through video decoding.
const piora = APP_BRAND.id === "piora";
export const STARTUP_SHELL_BACKGROUND = piora ? "#e6e9f1" : "#080a0f";
export const STARTUP_CINEMATIC_MS = 8_000;
// Allow media initialization without cutting the eight-second film's closing shot.
export const STARTUP_MEDIA_TIMEOUT_MS = STARTUP_CINEMATIC_MS + 2_000;
export const STARTUP_MINIMUM_PLAY_MS = 2_400;
export const STARTUP_POST_LOAD_RENDER_WAIT_MS = 8_000;
export const STARTUP_FADE_OUT_MS = 380;
export const STARTUP_CONTINUE_CHANNEL = "pi:startup-continue";
export const STARTUP_RENDER_READY_CHANNEL = "pi:startup-render-ready";

export function isStartupDocumentUrl(url: string, expectedPath: string): boolean {
  const normalize = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  try {
    const actualPath = fileURLToPath(url);
    // Chromium and Node serialize characters such as ~ differently. Windows
    // can also represent the same file using a DOS short path or its long name.
    if (normalize(actualPath) === normalize(expectedPath)) return true;
    return normalize(realpathSync.native(actualPath)) === normalize(realpathSync.native(expectedPath));
  } catch { return false; }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export function loadStartupMedia(directory: string, play = true, linked = false): { video?: string; poster?: string; icon?: string } {
  const asset = (name: string, mime: string, maximum: number) => {
    const path = join(directory, name);
    try {
      const info = statSync(path);
      if (!info.isFile() || info.size > maximum) return undefined;
      return linked ? pathToFileURL(path).href : `data:${mime};base64,${readFileSync(path).toString("base64")}`;
    } catch { return undefined; }
  };
  const video = play && APP_BRAND.startup.video ? asset(APP_BRAND.startup.video, "video/mp4", 12_000_000) : undefined;
  const poster = APP_BRAND.startup.poster ? asset(APP_BRAND.startup.poster, "image/jpeg", 1_000_000) : undefined;
  const icon = asset("icon.png", "image/png", 2_000_000);
  return { ...(video ? { video } : {}), ...(poster ? { poster } : {}), ...(icon ? { icon } : {}) };
}

export function createStartupDocument(options: {
  chinese: boolean;
  version: string;
  updated: boolean;
  video?: string;
  poster?: string;
  icon?: string;
  allowSkip?: boolean;
}): string {
  const { chinese: zh, updated, video, poster, icon } = options;
  const name = escapeHtml(APP_DISPLAY_NAME);
  const status = zh ? `正在启动 ${name}` : `Starting ${name}`;
  const canSkip = options.allowSkip !== false;
  // The Piora poster already contains the wordmark. Keep it out of the first
  // decoded shot so the reveal doesn't flash briefly before playback begins.
  const identity = !piora || !poster ? `<div class="identity">
    ${icon ? `<img width="78" height="78" src="${escapeHtml(icon)}" alt="">` : ""}
    <h1>${piora ? "PIORA" : name}</h1>
  </div>` : "";
  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}" class="${piora ? "piora" : "custom"}"><head>
<meta charset="utf-8"><title>${status}</title>
<meta name="color-scheme" content="${piora ? "light" : "dark"}"><meta name="theme-color" content="${STARTUP_SHELL_BACKGROUND}">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: file:; media-src data: file:; style-src 'unsafe-inline'; script-src 'nonce-piora-startup'; base-uri 'none'">
<style>
*{box-sizing:border-box}
html,body{height:100%;width:100%;margin:0}
body{overflow:hidden;font-family:'Segoe UI','Microsoft YaHei UI',sans-serif;color:#eff8ff;opacity:1;transition:opacity ${STARTUP_FADE_OUT_MS}ms ease-out}
body.leaving{opacity:0;pointer-events:none}
main,.scene,.identity{position:absolute;inset:0;width:100%;height:100%}
main{background:radial-gradient(ellipse at 50% 46%,#16223f,transparent 65%),#080a0f}
.scene{object-fit:cover;pointer-events:none}
.film .scene{object-fit:contain}
.film main{background:#050810}
.piora main{background:${STARTUP_SHELL_BACKGROUND}}
.piora video{opacity:0}
.piora video.decoded{opacity:1}
.piora .scene{object-fit:cover}
/* Stop cropping at the verified framing limits. Feather the film and the
   still into the same backdrop on taller or wider windows. */
@media (aspect-ratio > 5/2){
  .piora .scene{width:250vh;margin:auto;mask-image:linear-gradient(90deg,transparent,#000 12% 88%,transparent)}
}
@media (aspect-ratio < 4/5){
  .piora .scene{height:125vw;margin:auto;mask-image:linear-gradient(transparent,#000 14% 86%,transparent)}
}
.identity{display:grid;align-content:center;justify-items:center;gap:18px;text-align:center;padding:7%;background:linear-gradient(#080a0f33,#080a0faa)}
h1{max-width:100%;margin:0;font-size:clamp(24px,5vw,60px);font-weight:500;letter-spacing:.03em;overflow-wrap:anywhere}
.piora h1{letter-spacing:.28em;padding-left:.28em}
.film:not(.still) .standby,.still video{display:none}
footer{position:absolute;inset:auto 0 0;display:flex;align-items:center;gap:18px;justify-content:space-between;min-height:76px;padding:54px clamp(18px,3.2vw,60px) clamp(18px,4vh,48px);background:linear-gradient(transparent,rgba(3,6,15,.78));text-shadow:0 1px 5px #000}
.readout{min-width:0;display:flex;align-items:center;gap:12px;font-size:12px;line-height:1.5;letter-spacing:.045em}
.status{overflow-wrap:anywhere}
.beacon{width:6px;height:6px;flex:none;border-radius:50%;background:#beeeff;box-shadow:0 0 6px #60d8ff,0 0 14px #59acff;animation:pulse 1.5s ease-in-out 6 alternate both}
.holding .beacon{animation:none}
@keyframes pulse{to{opacity:.54}}
.version{font:11px ui-monospace,Consolas,monospace;letter-spacing:.025em;color:#bdc9df;border-left:1px solid #d5e6ff52;padding-left:12px}
button{flex:none;display:inline-flex;align-items:center;gap:10px;cursor:pointer;min-height:36px;padding:6px 10px 6px 14px;border:1px solid #d1edff40;border-radius:20px;background:#05091085;color:#f1f8ff;font:inherit;font-size:12px;letter-spacing:.04em}
kbd{padding:1px 5px;border:1px solid #cee5ff4d;border-radius:4px;color:#ceddf0;font:11px/1.4 'Segoe UI',sans-serif}
button:hover{background:#263e58c9;border-color:#c9eaff99}
button:focus-visible{outline:2px solid #8eedff;outline-offset:4px}
.piora body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',sans-serif;color:#292e39}
.piora .identity{background:none}
.piora footer{min-height:0;padding:clamp(18px,3.6vh,42px) clamp(20px,3vw,52px);background:none;text-shadow:none}
.piora .readout,.piora button{min-height:36px;letter-spacing:.01em;background:rgba(250,251,255,.72);backdrop-filter:blur(14px);border:1px solid #ffffffb3;border-radius:24px;box-shadow:0 1px 5px #303c550d}
.piora .readout{padding:6px 15px;gap:10px;font-weight:500}
.piora .beacon{background:#657ba1;box-shadow:0 0 0 3px #617fb21a}
.piora .version{font:inherit;font-size:11px;font-variant-numeric:tabular-nums;letter-spacing:0;color:#565e70;border-color:#27345630;padding-left:10px}
.piora button{color:inherit;font-weight:500}
.piora kbd{color:#515663;border-color:#3c45572e}
.piora button:hover{background:#ffffffed;border-color:#fff}
.piora button:focus-visible{outline-color:#255eac}
.poster button,.holding button,button[hidden]{display:none}
@media(max-width:560px){.version,kbd{display:none}button{padding-inline:12px}.readout{gap:8px}}
@media(prefers-reduced-motion:reduce){
  body{transition:none}.beacon{animation:none}.film video,button{display:none}
  .film:not(.still) .standby{display:block}
}
</style></head>
<body class="${video ? "film" : "poster"}">
<main>
<div class="standby">${poster ? `<img class="scene" src="${escapeHtml(poster)}" alt="">` : ""}${identity}</div>
${video ? `<video class="scene" autoplay muted playsinline preload="auto" aria-hidden="true"><source src="${escapeHtml(video)}" type="video/mp4"></video>` : ""}
</main>
<footer>
  <div class="readout">
    <span class="beacon" aria-hidden="true"></span>
    <span class="status" role="status">${updated ? (zh ? "更新就绪 · " : "Update ready · ") : ""}${status}</span>
    <span class="version">v${escapeHtml(options.version)}</span>
  </div>
  <button type="button" id="skip-intro" aria-keyshortcuts="Escape"${canSkip ? "" : " hidden"}>${zh ? "跳过动画" : "Skip intro"} <kbd aria-hidden="true">Esc</kbd></button>
</footer>
<script nonce="piora-startup">
const clip=document.querySelector('video');
if(clip){
  const reveal=()=>clip.classList.add('decoded');
  if(clip.readyState>=2)reveal();
  else clip.addEventListener('loadeddata',reveal,{once:true});
}
const motion=matchMedia('(prefers-reduced-motion: reduce)');
const skip=document.querySelector('#skip-intro');
let continued=false;
function continueStartup(event){
  if(continued)return;
  continued=true;
  clip?.pause();
  document.body?.classList.add('holding');
  if(event?.type==='ended'){
    window.piDesktop?.finishStartupIntro('ended');
  }else{
    document.body?.classList.add('still');
    window.piDesktop?.finishStartupIntro();
  }
}
function settleMotion(){if(motion.matches)continueStartup();}
if(skip&&!skip.hidden){
  skip.addEventListener('click',continueStartup);
  window.addEventListener?.('keydown',event=>{
    if(event.key==='Escape'&&!event.repeat)continueStartup();
  });
}
motion.addEventListener('change',settleMotion);
clip?.addEventListener('error',continueStartup,true);
clip?.addEventListener('ended',continueStartup,{once:true});
settleMotion();
</script>
</body></html>`;
}
