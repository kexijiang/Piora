interface BottomFollower {
  isActive: () => boolean;
  pin: () => void;
}

const jumpFollowers = new WeakMap<HTMLElement, { stop: () => void }>();
const activeFollowers = new WeakMap<HTMLElement, Set<BottomFollower>>();
export const CHAT_BOTTOM_FOLLOW_EVENT = "piora:chat-bottom-follow";

function registerBottomFollower(container: HTMLElement, entry: BottomFollower): () => void {
  let set = activeFollowers.get(container);
  if (!set) {
    set = new Set();
    activeFollowers.set(container, set);
  }
  set.add(entry);
  return () => {
    set.delete(entry);
    if (set.size === 0) activeFollowers.delete(container);
  };
}

/** Virtual rows must settle against the same target as the scroll controller. */
export function isChatBottomFollowing(container: HTMLElement): boolean {
  const set = activeFollowers.get(container);
  if (!set) return false;
  for (const follower of set) {
    if (follower.isActive()) return true;
  }
  return false;
}

/** Reconcile a virtual-list commit before it can paint at the previous offset. */
export function pinChatBottom(container: HTMLElement): void {
  const set = activeFollowers.get(container);
  if (!set) return;
  for (const follower of set) {
    if (follower.isActive()) {
      follower.pin();
      return;
    }
  }
}

export function observeChatBottomLayout(
  container: HTMLElement,
  pin: () => void,
  isFollowing?: () => boolean,
): () => void {
  const update = () => {
    if (isFollowing && !isFollowing()) return;
    pin();
  };
  const unregister = isFollowing
    ? registerBottomFollower(container, { isActive: isFollowing, pin: update })
    : null;
  if (isFollowing?.()) {
    container.dispatchEvent(new Event(CHAT_BOTTOM_FOLLOW_EVENT));
  }
  // Correct the offset in the resize callback, before the new layout paints.
  const resize = new ResizeObserver(update);
  resize.observe(container);
  if (container.firstElementChild) resize.observe(container.firstElementChild);
  // Images and embedded UI can load independently of the stream update.
  container.addEventListener("load", update, true);
  return () => {
    unregister?.();
    resize.disconnect();
    container.removeEventListener("load", update, true);
  };
}

/** Keep a requested bottom jump anchored while virtual rows and lazy content settle. */
export function followChatBottom(container: HTMLElement, pin: () => void): () => void {
  jumpFollowers.get(container)?.stop();
  let frame = 0;
  let stopped = false;
  const update = () => { if (!stopped && container.clientHeight > 0) pin(); };
  const stopObservingLayout = observeChatBottomLayout(container, update);
  const mutation = new MutationObserver(update);
  mutation.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  const unregister = registerBottomFollower(container, {
    isActive: () => !stopped,
    pin: update,
  });
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    unregister();
    if (jumpFollowers.get(container) === follower) jumpFollowers.delete(container);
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
  const follower = { stop: cleanup };
  jumpFollowers.set(container, follower);
  // A jump can happen without a React state change. Mount the virtual tail
  // immediately instead of waiting for a later native scroll event.
  container.dispatchEvent(new Event(CHAT_BOTTOM_FOLLOW_EVENT));
  update();
  frame = requestAnimationFrame(() => { frame = 0; update(); });
  return cleanup;
}
