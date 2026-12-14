import { basename } from "node:path";
import { read, transact, write } from "./database.ts";
import { allowedProject, MAX_FILE_SIZE, readChild } from "./files.ts";
import { deleteSource, MAX_TEXT, putSource, requireSources, search } from "./library.ts";
import { findLiteral } from "./research/passages.ts";
import { loadDocuments, loadModel } from "./lazy.ts";
import { answer, checkedExcerpts } from "./research/question.ts";
import type { Passage, Source } from "./types.ts";
import { array, id, integer, option, parseBinding, requireThat, stamp, str } from "./validation.ts";

export async function sourceAction(action: string, body: Record<string, unknown>, signal: AbortSignal) {
  if (action.startsWith("source.folder.")) {
    const { folderAction } = await import("./folders/actions");
    return folderAction(action,body,signal);
  }
  switch (action) {
    case "source.note": {
      const kind = option(body.kind ?? "note", ["note", "chat"] as const);
      return write(db => putSource(db, {
        title: str(body.title, 160), kind, body: str(body.body, MAX_TEXT),
        ...(kind === "chat" && body.sessionId ? { sessionId: id(body.sessionId) } : {}),
        ...(body.id ? { id: id(body.id), revision: integer(body.revision) } : {}),
      }));
    }
    case "source.upload": {
      const title = str(body.title, 160);
      const bytes = Buffer.from(str(body.content, Math.ceil(MAX_FILE_SIZE / 3) * 4), "base64");
      const { extractDocument } = await loadDocuments();
      const text = await extractDocument(title, bytes);
      return write(db => putSource(db, { title, kind: "upload", body: text }));
    }
    case "source.file":
    case "source.refresh": {
      const prior = action === "source.refresh" ? transact(db => read<Source>(db, "sources", id(body.id))) : undefined;
      if (prior) {
        stamp(body.revision, prior.revision);
        requireThat(prior.kind === "file", "Only project files can be refreshed");
      }
      const project = prior?.project ?? str(body.project, 2048);
      const path = prior?.path ?? str(body.path, 2048);
      const file = await readChild(await allowedProject(project), path);
      const { extractDocument } = await loadDocuments();
      const text = await extractDocument(file.name, file.body);
      return write(db => putSource(db, {
        ...prior, title: prior?.title ?? basename(file.name), project, path, body: text, kind: "file", fileDigest: file.digest,
      }));
    }
    case "source.delete":
      write(db => deleteSource(db, id(body.id), integer(body.revision)));
      return { ok: true };
    case "source.excerpts": {
      signal.throwIfAborted();
      const query = str(body.query,600);
      const hits = transact(db=>checkedExcerpts(db,body));
      return answer(parseBinding(body.binding),query,hits,[],signal);
    }
    case "source.search":
    case "source.ask": {
      const query = str(body.query, 600);
      const ids = body.sources === undefined ? undefined : array(body.sources, 32, id);
      if (action === "source.search") return transact(db => {
        if (ids?.length) requireSources(db, ids);
        return body.exact===true ? findLiteral(db,query,ids) : search(db, query, ids);
      });
      // Only explicit Q&A sends content to a model. Expansion sees the question alone.
      transact(db => requireSources(db, ids));
      const binding = parseBinding(body.binding);
      const { complete } = await loadModel();
      const refined = await complete(binding,
        "Return up to four short phrases or alternate terms to search the user's local files. One per line, no extra text. Keep product names intact.",
        query, signal, {kind:"research"}, 300);
      const hits = transact(db => {
        requireSources(db, ids);
        const candidates: Passage[] = [];
        for (const q of [query, ...refined.output.split("\n").map(s => s.trim()).filter(Boolean).slice(0, 4)]) {
          for (const hit of search(db, q.slice(0, 600), ids, 3)) {
            if (!candidates.some(c => c.sourceId === hit.sourceId && c.offset === hit.offset)) candidates.push(hit);
          }
        }
        return candidates.slice(0, 7);
      });
      if (!hits.length) return { hits, answer: "", usage: [refined.usage] };
      return answer(binding,query,hits,[refined.usage],signal);
    }
    default: throw new Error("Unknown source action");
  }
}
