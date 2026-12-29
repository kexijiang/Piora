import { useCallback, useRef, useState } from "react";
import { attachmentsFit, type AttachmentSize } from "@/lib/prompt-input-policy";

type Batch = { scope?: string; files: readonly AttachmentSize[] };

/** Reserve synchronously, before starting I/O. Consecutive drops may run
 * before React renders the first one. Only the originating draft is busy. */
export function useFileReservations(scope?: string) {
  const batches = useRef<Batch[]>([]);
  const [busyScopes, setBusyScopes] = useState<(string | undefined)[]>([]);
  const isPending = useCallback(() => batches.current.some(batch => batch.scope === scope), [scope]);
  const fits = useCallback((files: Batch["files"]) => attachmentsFit([
    ...files, ...batches.current.flatMap(batch => batch.scope === scope ? batch.files : []),
  ]), [scope]);
  const reserve = useCallback((existing: Batch["files"], files: Batch["files"]) => {
    if (!fits([...existing, ...files])) return null;
    const batch = { scope, files };
    batches.current.push(batch);
    setBusyScopes(batches.current.map(item => item.scope));
    return () => {
      batches.current = batches.current.filter(item => item !== batch);
      setBusyScopes(batches.current.map(item => item.scope));
    };
  }, [fits, scope]);
  return { reserve, fits, isPending, busy: busyScopes.includes(scope) };
}
