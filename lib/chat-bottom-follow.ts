const followers = new WeakMap<HTMLElement, { stop: () => void; pin: () => void }>();
export const CHAT_BOTTOM_FOLLOW_EVENT = "piora:chat-bottom-follow";

/** Virtual rows must settle against the same target as the scroll controller. */
export function isChatBottomFollowing(container: HTMLElement): boolean {
  return followers.has(container);
}

/** Reconcile a virtual-list commit before it can paint at the previous offset. */
export function pinChatBottom(container: HTMLElement): void {
  followers.get(container)?.pin();
}

export function observeChatBottomLayout(container: HTMLElement, pin: () => void): () => void {
  // Correct the offset in the resize callback, before the new layout paints.
  const resize = new ResizeObserver(pin);
  resize.observe(container);
  if (container.firstElementChild) resize.observe(container.firstElementChild);
  // Images and embedded UI can load independently of the stream update.
  container.addEventListener("load", pin, true);
  return () => {
    resize.disconnect();
    container.removeEventListener("load", pin, true);
  };
}

/** Keep a requested bottom jump anchored while virtual rows and lazy content settle. */
export function followChatBottom(container: HTMLElement, pin: () => void): () => void {
  followers.get(container)?.stop();
  let frame = 0;
  let stopped = false;
  const update = () => { if (!stopped && container.clientHeight > 0) pin(); };
  const stopObservingLayout = observeChatBottomLayout(container, update);
  const mutation = new MutationObserver(update);
  mutation.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (followers.get(container) === follower) followers.delete(container);
    stopObservingLayout();
    mutation.disconnect();
    container.removeEventListener("wheel", cleanup);
    container.removeEventListener("touchstart", cleanup);
    container.removeEventListener("pointerdown", cleanup);
    container.removeEventListener("keydown", onKeyDown);
    if (frame) cancelAnimationFrame(frame);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cleanup();
  };
  container.addEventListener("wheel", cleanup, { passive: true });
  container.addEventListener("touchstart", cleanup, { passive: true });
  container.addEventListener("pointerdown", cleanup, { passive: true });
  container.addEventListener("keydown", onKeyDown);
  const follower = { stop: cleanup, pin: update };
  followers.set(container, follower);
  // A jump can happen without a React state change. Mount the virtual tail
  // immediately instead of waiting for a later native scroll event.
  container.dispatchEvent(new Event(CHAT_BOTTOM_FOLLOW_EVENT));
  update();
  frame = requestAnimationFrame(() => { frame = 0; update(); });
  return cleanup;
}
