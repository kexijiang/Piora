import type { ExtensionUiRequest } from "../types";

export type PendingDialog = Extract<ExtensionUiRequest,{
  method:"request_user_input"|"input"|"editor"|"confirm"|"select";
}>;

/** Only these requests have a position in the chat's FIFO. A status,
 * notification or custom UI event is never a decision to replay. */
export function isPendingDialog(item:ExtensionUiRequest):item is PendingDialog {
  switch (item?.method) {
    case "request_user_input":case "input":case "editor":case "confirm":case "select":
      return typeof item.id==="string" && !!item.id;
    default: return false;
  }
}

/** The initial chat reply may beat a slow SSE handshake. Keep this
 * optimization small and all-or-nothing; the stream still replays the full
 * queue, including when a large approval needs its own transport. */
export function dialogReplay(requests?:readonly ExtensionUiRequest[]) {
  if (!requests?.length) return;
  const dialogs=requests.filter(isPendingDialog);
  if (!dialogs.length || dialogs.length>64) return;
  let size=0;
  for (const item of dialogs) {
    size+=JSON.stringify(item).length;
    if (size>256*1024) return;
  }
  return dialogs;
}
