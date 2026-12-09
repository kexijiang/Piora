/** Clipboard actions are only called in response to a user gesture. */
export async function readClipboardText(): Promise<string> {
  if (window.piDesktop?.clipboard) return window.piDesktop.clipboard.readText();
  if (!navigator.clipboard?.readText) throw new Error("Clipboard unavailable");
  return navigator.clipboard.readText();
}

export async function copyText(text: string): Promise<void> {
  if (window.piDesktop?.clipboard) return window.piDesktop.clipboard.writeText(text);
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
  } catch { /* A browser may expose the API but deny permission. Try user-gesture copy. */ }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = document.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;opacity:0;inset:0;pointer-events:none";
  (active?.closest("dialog[open]") ?? document.body).appendChild(ta);
  try {
    ta.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard copy was denied");
  } finally {
    ta.remove(); active?.focus({ preventScroll: true });
    selection?.removeAllRanges(); for (const range of ranges) selection?.addRange(range);
  }
}

/**
 * Copy a PNG Blob (or Promise<Blob>) to the system clipboard. Passing a Promise
 * directly into ClipboardItem preserves browser user-gesture activation across
 * async server rendering.
 */
export async function copyPngBlob(blobOrPromise: Blob | Promise<Blob>, signal?: AbortSignal): Promise<void> {
  const pngPromise = Promise.resolve(blobOrPromise).then((blob) => {
    signal?.throwIfAborted();
    if (blob.type !== "image/png" || blob.size === 0) throw new Error("Invalid clipboard PNG");
    return blob;
  });
  // Observe failures even if the clipboard API rejects before it reads the item.
  void pngPromise.catch(() => {});
  const desktopClipboard = window.piDesktop?.clipboard;
  if (desktopClipboard?.writeImage) {
    const bytes = new Uint8Array(await (await pngPromise).arrayBuffer());
    signal?.throwIfAborted();
    await desktopClipboard.writeImage(bytes);
    return;
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("Image clipboard is unavailable");
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngPromise })]);
}

/** Copy full image pixels, independently of the preview's zoom and pan. */
export async function copyImage(image: HTMLImageElement): Promise<void> {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) throw new Error("Image is not loaded");
  const desktopClipboard = window.piDesktop?.clipboard;
  if (desktopClipboard?.writeImage && /^data:image\/(png|jpeg|webp|gif);base64,/.test(image.src)) {
    await desktopClipboard.writeImage(image.src);
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image clipboard is unavailable");
  context.drawImage(image, 0, 0);
  if (desktopClipboard?.writeImage) {
    await desktopClipboard.writeImage(canvas.toDataURL("image/png"));
    return;
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Image clipboard is unavailable");
  const png = new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Unable to copy image")), "image/png");
  });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
