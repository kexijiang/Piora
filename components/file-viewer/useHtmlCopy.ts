"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";

export function useHtmlCopy() {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const request = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    request.current++;
    window.clearTimeout(timer.current);
  }, []);

  const copy = useCallback(async (html: string) => {
    const current = ++request.current;
    let result: "copied" | "failed" = "copied";
    try {
      await copyText(html);
    } catch {
      result = "failed";
    }
    if (request.current !== current) return;
    setStatus(result);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 1500);
  }, []);

  return { copy, status };
}
