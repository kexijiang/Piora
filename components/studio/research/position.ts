/** A whole match can span more than a screen. Scroll to the word inside
 * the existing mark without fragmenting it or selecting text for the user. */
export function focusPassage(mark:HTMLElement,offset?:number) {
  mark.scrollIntoView({block:"center"});
  const text=mark.firstChild;
  const main=mark.closest("main");
  if (offset===undefined || !main || !text || text.nodeType!==Node.TEXT_NODE || offset>=(text.textContent?.length??0)) return;
  const range=document.createRange();
  range.setStart(text,offset);
  range.setEnd(text,offset+1);
  const top=range.getBoundingClientRect().top;
  main.scrollTop+=top-main.getBoundingClientRect().top-main.clientHeight/3;
}
