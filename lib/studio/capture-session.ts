import { editableApp } from "./changes.ts";
import { captureInstructions, captureLimit, captureRequest, parseCaptures } from "./capture-rows.ts";
import { transact } from "./database.ts";
import { complete } from "./model.ts";
import { parseBinding, str } from "./validation.ts";

/** A single tool-free design request. Assemble the column list from the
 * reviewed app revision. No automatic use of app roles, sources or defaults. */
export async function captureProposals(input: Record<string,unknown>, signal: AbortSignal) {
  const app=transact(db=>editableApp(db,input));
  const text=str(input.text,captureLimit);
  const prompt=captureRequest(app.spec.fields,text);
  const binding=parseBinding({model:str(input.model,400)});
  const {output,usage}=await complete(binding,captureInstructions,prompt,signal,{kind:"extract",appId:app.id},6000);
  signal.throwIfAborted();
  // If the form changed while waiting, do not reinterpret the proposal.
  transact(db=>editableApp(db,input));
  return {...parseCaptures(app.spec.fields,text,output),usage};
}
