"use client";

import { useEffect, useState, type RefObject } from "react";
import { useStudio } from "./state";
import { Button } from "./UI";

const maxQuote = 16000;

export function useExcerpt(reader?: RefObject<HTMLElement | null>) {
  const [selected, set] = useState("");
  useEffect(() => {
    if (!reader) return;
    const update = () => {
      const range = document.getSelection();
      const inside = range?.rangeCount && reader.current?.contains(range.getRangeAt(0).commonAncestorContainer);
      set(inside ? range.toString().trim() : "");
    };
    document.addEventListener("selectionchange",update);
    return () => document.removeEventListener("selectionchange",update);
  }, [reader]);
  return selected;
}

export function Quote({ title, text, reader }: { title: string; text: string; reader?: RefObject<HTMLElement | null> }) {
  const { c, quote } = useStudio();
  const selected = useExcerpt(quote ? reader : undefined);
  if (!quote || !text.trim()) return null;
  const content = selected || text;
  const tooLong = content.length > maxQuote;
  const hint = tooLong ? c("请先选择少于 16,000 字的原文。","Select up to 16,000 characters.") :
    c("追加到当前对话草稿，检查后自行发送。","Append to the current draft for review before sending.");
  return <Button small icon="chat-bubble" title={hint} disabled={tooLong} data-quote-studio=""
    onMouseDown={event => event.preventDefault()}
    onClick={() => {
      const label = title.replace(/\s+/g," ").trim().slice(0,180);
      const body = content.trim().replace(/\r\n?|\n/g,"\n> ");
      quote((c("引用自工作室 · ","Studio excerpt · ") + label) + "\n\n> " + body);
    }}>
    {tooLong ? c("请先选取一段","Select an excerpt") : selected ? c("引用选中内容","Quote selection") : c("引用到对话","Quote in chat")}
  </Button>;
}
