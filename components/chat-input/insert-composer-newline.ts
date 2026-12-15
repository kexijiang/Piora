// A shortcut replaces native Enter handling. setRangeText keeps the selection
// in sync immediately, but browsers don't reveal it after a scripted edit.
export function insertComposerNewline(textarea: HTMLTextAreaElement) {
  textarea.setRangeText("\n", textarea.selectionStart, textarea.selectionEnd, "end");
  const { value, selectionStart: caret } = textarea;
  requestAnimationFrame(() => {
    if (!textarea.isConnected || textarea.value !== value || textarea.selectionStart !== caret
      || textarea.selectionEnd !== caret || textarea.scrollHeight <= textarea.clientHeight) return;
    if (caret === value.length) {
      textarea.scrollTop = textarea.scrollHeight;
      return;
    }

    // The caret begins a fresh line. Measure its bottom using the same font
    // and wrapping width, including any soft wraps in the preceding text.
    const mirror = textarea.cloneNode(false) as HTMLTextAreaElement;
    mirror.removeAttribute("id");
    mirror.removeAttribute("name");
    mirror.autofocus = false;
    mirror.tabIndex = -1;
    mirror.style.cssText += `;position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;
      box-sizing:border-box;border:0;overflow:hidden;height:0;min-height:0;width:${textarea.clientWidth}px`;
    mirror.value = value.slice(0, caret);
    textarea.after(mirror);
    const bottom = mirror.scrollHeight;
    mirror.remove();
    const style = getComputedStyle(textarea);
    const top = bottom - parseFloat(style.lineHeight) - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (bottom > textarea.scrollTop + textarea.clientHeight) textarea.scrollTop = bottom - textarea.clientHeight;
    else if (top < textarea.scrollTop) textarea.scrollTop = top;
  });
  return { value, caret };
}
