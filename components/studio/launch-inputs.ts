"use client";

import { useRef, useState } from "react";
import type { StudioApp, Values } from "@/lib/studio/types";
import { localId } from "./client";
import { freshValues, usePageState, type Prefill } from "./state";

interface SavedInputs {
  values?: Values;
  key?: string;
  temporary?: boolean;
  prefill?: Prefill;
}

function read(key: string): SavedInputs {
  try { return JSON.parse(sessionStorage.getItem(key) || "{}") ?? {}; } catch { return {}; }
}
function store(key: string, draft?: SavedInputs) {
  try {
    if (draft) sessionStorage.setItem(key,JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch { /* Still allow the active form to recover using its in-memory key. */ }
}

/** A handoff or a re-run opens a separate form. Only an unresolved submission
 * needs to follow the user out of this view. Preserve their ordinary draft. */
export function useLaunchInputs(app: StudioApp, inputs?: Values, incoming?: Prefill) {
  const storageKey = "piora-studio-inputs:" + app.id + ":" + app.revision;
  const receiptKey = storageKey + ":pending";
  const [saved] = useState(() => read(storageKey));
  const [unconfirmed] = useState(() => {
    const receipt = read(receiptKey);
    return receipt.key ? receipt : saved.key ? saved : undefined;
  });
  const [temporary] = useState(!!inputs || !!unconfirmed?.temporary);
  const [prefill,setPrefill] = usePageState<Prefill | undefined>("prefill:" + app.revision,
    inputs ? incoming : unconfirmed?.prefill);
  const [typed,setTyped] = usePageState<Values>("typed:" + app.revision,() =>
    freshValues(app.spec, inputs ?? unconfirmed?.values ?? saved.values));
  const [ordinary,setOrdinary] = useState(() => freshValues(app.spec,unconfirmed?.values ?? saved.values));
  const values = temporary ? typed : ordinary;
  const key = useRef<string | undefined>(inputs ? undefined : unconfirmed?.key);
  const [pending,setPending] = useState(!!key.current);
  const [conflict,setConflict] = useState(!!inputs && !!unconfirmed?.key);
  function forget(id: string | undefined) {
    if (!id) return;
    if (read(receiptKey).key === id) store(receiptKey);
    if (read(storageKey).key === id) store(storageKey);
  }
  function change(next: Values) {
    forget(key.current);
    key.current = undefined;
    setPending(false);
    if (temporary) setTyped(next);
    else {
      setOrdinary(next);
      store(storageKey,{values:next});
    }
  }
  function prepare() {
    const id = key.current ?? localId();
    key.current = id;
    store(receiptKey,{values,key:id,temporary,prefill});
    setPending(true);
    return id;
  }
  function delivered(id: string) {
    forget(id);
    if (!temporary) store(storageKey);
  }
  return { values, change, pending, prepare, delivered, conflict, prefill,
    detach: () => { change(values); setPrefill(undefined); },
    dismiss: () => { forget(unconfirmed?.key); setConflict(false); } };
}
