import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {chromium} from "playwright-core";
import sharp from "sharp";

// Build the self-contained Piora import from the exhibition's own rendered optics.
// The tide and all moving grains are drawn live in the wallpaper worker.
const local=name=>new URL(name,import.meta.url);
const width=864,height=512,patchX=502,patchWidth=218;
const shares=[0,.075,.19,.34,.5,.66,.81,.925,1];
const skies=[[0,0],[0,.48],[1,.87],[2,0]];
const inputs=new Map([
  ["/sculpture.js",local("sculpture.js")],
  ["/three.core.js",local("../../node_modules/three/build/three.core.js")],
  ["/three.module.js",local("../../node_modules/three/build/three.module.js")],
]);
const pageSource=`<!doctype html><style>*{margin:0}canvas{display:block}</style><canvas></canvas><script type="module">
import * as T from './three.module.js';import build from './sculpture.js';
const canvas=document.querySelector('canvas');
const scene=build({THREE:T,canvas,width:innerWidth,height:innerHeight,dpr:1,standalone:true,plate:true});
window.exposePlate=(share,chapter,rise)=>{
  const levels=scene.renderPlate(share,chapter,rise);
  return {levels,image:canvas.toDataURL('image/png').split(',')[1]};
};</script>`;
const browser=await chromium.launch({channel:"msedge",headless:true,args:["--enable-unsafe-swiftshader"]});
const atlas={width,height,patchX,patchWidth,shares,levels:[],skies:[]};
const captures=[];
try {
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
  await page.route("http://observatory.test/**",async r=>{
    const path=new URL(r.request().url()).pathname;
    if(path==="/")return r.fulfill({contentType:"text/html",body:pageSource});
    if(!inputs.has(path))return r.fulfill({status:204});
    return r.fulfill({contentType:"text/javascript",body:await readFile(inputs.get(path))});
  });
  await page.goto("http://observatory.test/");
  await page.waitForFunction(()=>typeof window.exposePlate==="function");
  for(const [chapter,rise] of skies){
    let full;
    const crops=[];
    for(const [i,share] of shares.entries()){
      const state=await page.evaluate(([s,c,r])=>window.exposePlate(s,c,r),[share,chapter,rise]);
      const pixels=Buffer.from(state.image,"base64");
      if(!captures.length)atlas.levels.push(state.levels);
      if(share===.5)full=pixels;
      const patch=await sharp(pixels).extract({left:patchX,top:0,width:patchWidth,height}).png().toBuffer();
      crops.push({input:patch,left:i*patchWidth,top:0});
    }
    const strip=await sharp({create:{width:patchWidth*shares.length,height,channels:3,background:"black"}})
      .composite(crops).png().toBuffer();
    captures.push([full,strip]);
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
const template=await readFile(local("wallpaper.js"),"utf8");
assert.ok(template.includes("/* PACKED OPTICS */ null"));
let output;
for(const [baseQuality,sandQuality] of [[78,62],[73,55],[68,46]]){
  atlas.skies=await Promise.all(captures.map(async ([base,strip])=>
    Promise.all([[base,baseQuality],[strip,sandQuality]].map(async ([png,quality])=>
      (await sharp(png).webp({quality,effort:5}).toBuffer()).toString("base64")))));
  output=template.replace("/* PACKED OPTICS */ null",JSON.stringify(atlas));
  if(Buffer.byteLength(output)<512*1024)break;
}
assert.ok(Buffer.byteLength(output)<512*1024,"Piora wallpaper exceeds its import limit: "+Buffer.byteLength(output));
await writeFile(local("last-light.js"),output);
console.log("Piora wallpaper",Buffer.byteLength(output),"bytes.",atlas.skies.length,"skies,",shares.length,"measured levels.");
