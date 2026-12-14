// Runs in the isolated Electron renderer. Some engines cannot resolve the
// backdrop of a top-layer <dialog>. Also inspect actual rendered CSS values.
// This is a second check; do not mark an axe "incomplete" item as passed.
export function studioContrast() {
  const dialog=document.querySelector("dialog[data-studio][open]");
  if (!dialog) throw new Error("Expected Studio dialog");
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=1;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  const colors=new Map();
  function parse(color) {
    if (!colors.has(color)) {
      ctx.clearRect(0,0,1,1);
      ctx.fillStyle=color;
      ctx.fillRect(0,0,1,1);
      const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
      colors.set(color,[r,g,b,a/255]);
    }
    return colors.get(color);
  }
  function over(front,back,opacity) {
    const behind=(1-front[3])*back[3];
    const a=front[3]+behind;
    if (!a) return [0,0,0,0];
    return [...[0,1,2].map(i=>(front[i]*front[3]+back[i]*behind)/a),a*opacity];
  }
  function luminance(color) {
    const linear=color.slice(0,3).map(channel=>channel/255)
      .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return linear[0]*.2126+linear[1]*.7152+linear[2]*.0722;
  }
  const at=el=>el.tagName.toLowerCase()+[...el.classList].map(name=>"."+name).join("");
  const target=(el,pseudo)=>at(el.parentElement)+" > "+at(el)+pseudo;
  const rgb=pixel=>pixel.slice(0,3).map(Math.round).join(",");
  const failures=[],unresolved=[];
  let measured=0;
  for (const el of dialog.querySelectorAll("*")) {
    if (!(el instanceof HTMLElement) || el.closest(":disabled,[inert]") ||
      !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const input=el.matches("textarea,select,input:not([type=checkbox],[type=radio],[type=range],[type=color])");
    if (!input && ![...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim())) continue;
    const pseudo=el.matches(":placeholder-shown") && el.getAttribute("placeholder")?"::placeholder":"";
    const ink=getComputedStyle(el,pseudo || null);
    let foreground=parse(ink.color);
    if (pseudo) foreground=over(foreground,[0,0,0,0],Number(ink.opacity));
    let background=[0,0,0,0];
    for (let parent=el;parent;parent=parent.parentElement) {
      const css=getComputedStyle(parent);
      if (css.mixBlendMode!=="normal" || css.filter!=="none" || css.backdropFilter!=="none") break;
      let base=parse(css.backgroundColor);
      if (css.backgroundImage!=="none") {
        // The shared hover wash has two identical stops. Do not sample a
        // non-uniform gradient or assume a value behind a background image.
        const tint=/^linear-gradient\((.+), \1\)$/.exec(css.backgroundImage)?.[1];
        if (!tint || !CSS.supports("color",tint)) break;
        base=over(parse(tint),base,1);
      }
      foreground=over(foreground,base,Number(css.opacity));
      background=over(background,base,Number(css.opacity));
      if (background[3]===1) break;
    }
    if (background[3]!==1) {
      unresolved.push(target(el,pseudo));
      continue;
    }
    const font=parseFloat(ink.fontSize);
    const required=(font>=24 || font>=56/3 && Number(ink.fontWeight)>=700) ? 3 : 4.5;
    const a=luminance(background),b=luminance(foreground);
    const ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    measured++;
    if (ratio<required) failures.push({target:target(el,pseudo),color:rgb(foreground),
      background:rgb(background),required,ratio:Number(ratio.toFixed(3))});
  }
  return {measured,failures,unresolved};
}
