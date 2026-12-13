import type { Attempt, Citations, Passage, Proof } from "./types.ts";

const maxLinks = 160;

/** A retrieval owns its numbers. Embedded page numbers or brackets in a document
 * are just content. Store the excerpt once, as part of the step checkpoint. */
export function numberedPassages(attempts: Attempt[], hits: Passage[], at: number) {
  let number = 0;
  for (const attempt of attempts) {
    for (const proof of attempt.proofs) number = Math.max(number, proof.citation?.number ?? 0);
  }
  const citations: Citations = { spans: [] };
  const proofs: Proof[] = [];
  let output = "";
  for (const hit of hits) {
    if (output) output += "\n\n";
    number++;
    citations.spans.push({ at: output.length, number });
    output += "[" + number + "] " + hit.title + "\n";
    proofs.push({
      kind: "source", label: hit.title, sourceId: hit.sourceId, digest: hit.digest,
      detail: String(hit.offset), at, citation: { number, start: output.length, length: hit.text.length },
    });
    output += hit.text;
  }
  return { output, proofs, citations };
}

/** Follow a slot once, at substitution time. Never scan an assembled form, table
 * or report for bracketed numbers. Never bind a number to an unrelated search. */
export function trackInputs(attempts: Attempt[]) {
  const slots = new Map<string, Citations | undefined>();
  for (const a of attempts) {
    if (a.state !== "done") continue;
    slots.set("@" + (a.index + 1), a.citations);
    slots.set("@last", a.citations);
  }
  let collected: Citations | undefined;
  const collect = (key: string, offset: number) => {
    const from = slots.get(key);
    if (!from) return;
    const out = collected ??= { spans: [] };
    if (from.unnumbered) out.unnumbered = true;
    if (from.overflow) out.overflow = true;
    if (from.unmatched) out.unmatched = [...new Set([...(out.unmatched ?? []), ...from.unmatched])].slice(0, 20);
    for (const span of from.spans) {
      if (out.spans.length >= maxLinks) { out.overflow = true; break; }
      out.spans.push({ at: offset + span.at, number: span.number });
    }
  };
  return { collect, result: () => collected };
}

export function modelCitations(text: string, input?: Citations): Citations | undefined {
  if (!input) return;
  const citations: Citations = { spans: [] };
  const numbers = new Set(input.spans.map(s => s.number));
  const unmatched = new Set<number>();
  for (const match of text.matchAll(/\[([1-9]\d{0,3})\]/g)) {
    const number = Number(match[1]);
    if (!numbers.has(number)) {
      if (unmatched.size < 20) unmatched.add(number);
      continue;
    }
    if (citations.spans.length >= maxLinks) { citations.overflow = true; break; }
    citations.spans.push({ number, at: match.index });
  }
  if (unmatched.size) citations.unmatched = [...unmatched];
  if (!citations.spans.length && !unmatched.size && numbers.size) citations.unnumbered = true;
  if (input.overflow) citations.overflow = true;
  return citations;
}

export function runPassages(attempts: Attempt[]) {
  const passages = new Map<number, Passage>();
  for (const a of attempts) {
    if (a.state !== "done") continue;
    for (const p of a.proofs) {
      if (p.kind !== "source" || !p.sourceId || !p.citation || !p.digest) continue;
      const { start, length, number } = p.citation;
      const text = a.output.slice(start, start + length);
      if (!text || text.length !== length) continue;
      passages.set(number, { sourceId: p.sourceId, title: p.label, digest: p.digest, text, offset: Number(p.detail) });
    }
  }
  return passages;
}

export function citedPassages(attempt: Attempt, passages: Map<number, Passage>) {
  const result = new Map<number, Passage>();
  for (const { at, number } of attempt.citations?.spans ?? []) {
    const hit = passages.get(number);
    if (hit && attempt.output.startsWith("[" + number + "]", at)) result.set(number, hit);
  }
  return result;
}
