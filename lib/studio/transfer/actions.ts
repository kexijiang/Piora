import { transact,write } from "../database.ts";
import { StudioError } from "../validation.ts";
import { previewCopy } from "./parse.ts";
import { prepareCopies,writeCopies } from "./restore.ts";
import { takeCopy } from "./take.ts";

export function transferAction(action:string,data:Record<string,unknown>,signal:AbortSignal) {
  signal.throwIfAborted();
  if(action==="copy.export") return transact(db=>takeCopy(db,data));
  if(action==="copy.preview") return previewCopy(data.copy).preview;
  if(action==="copy.restore") {
    const plan=prepareCopies(data);
    signal.throwIfAborted();
    return write(db=>writeCopies(db,plan));
  }
  throw new StudioError("Unknown transfer",404);
}
