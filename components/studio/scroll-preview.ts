import type { KeyboardEvent } from "react";

// Native keyboard scrolling at the boundary of a nested preview can skip
// the next key press or scroll the surrounding page while an animation ends.
export function scrollPreview(event:KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  if (event.key!=="Home" && event.key!=="End") return;
  const region=event.currentTarget;
  if (region.scrollHeight<=region.clientHeight) return;
  event.preventDefault();
  region.scrollTo({top:event.key==="Home" ? 0 : region.scrollHeight,behavior:"instant"});
}
