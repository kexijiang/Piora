import { AsyncLocalStorage } from "node:async_hooks";
import { persistSessionImages } from "./attachments/session-images";
import type { Base64ImageAttachment } from "./image-attachments";

interface Enrichment {
  apply(text: string): string;
  consumed: boolean;
  imageFiles?: { storedName: string }[];
}

interface ImageSource {
  sessionFile?: string;
  images?: readonly Base64ImageAttachment[];
  room?: boolean;
}

export class PromptInputEnrichment {
  private readonly context = new AsyncLocalStorage<Enrichment | undefined>();

  run<Result>(apply: (text: string) => string, execute: () => Result, source?: ImageSource): Result {
    // The SDK can resize or re-encode images before message_start. Store the
    // exact input now and associate its names with the final SDK user message.
    const enrichment: Enrichment = { apply, consumed: false };
    if (source?.sessionFile && source.images?.length) {
      enrichment.imageFiles = source.room ? [] : persistSessionImages(source.sessionFile, source.images)
        .map(({ storedName }) => ({ storedName }));
    }
    return this.context.run(enrichment, execute);
  }

  isolate<Result>(inherit: boolean, execute: () => Result): Result {
    return this.context.run(inherit ? this.context.getStore() : undefined, execute);
  }

  apply(message: { content?: unknown; pioraImageFiles?: Enrichment["imageFiles"] }): void {
    const enrichment = this.context.getStore();
    if (!enrichment || enrichment.consumed) return;
    enrichment.consumed = true;
    if (enrichment.imageFiles) message.pioraImageFiles = enrichment.imageFiles;
    if (typeof message.content === "string") message.content = enrichment.apply(message.content);
    else if (Array.isArray(message.content)) {
      const text = message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
      message.content = [{ type: "text", text: enrichment.apply(text) }, ...message.content.filter(block => block.type !== "text")];
    }
  }
}
