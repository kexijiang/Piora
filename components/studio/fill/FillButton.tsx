"use client";

import { sourceLimit } from "@/lib/studio/fill/plan";
import { useStudio } from "../state";
import { Button } from "../UI";

export function FillButton({ text, source, label, disabled }: {
  text?: string; source?: string; label?: string; disabled?: boolean;
}) {
  const { c, go } = useStudio();
  if (text !== undefined && (!text.trim() || text.length > sourceLimit)) return null;
  return <Button small icon="edit" variant="plain" disabled={disabled}
    onClick={() => go({ view: "fill", text, source })}>
    {label ?? c("填空模板", "Fill-in template")}
  </Button>;
}
