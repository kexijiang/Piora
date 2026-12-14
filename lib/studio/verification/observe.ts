import type { AgentEvent } from "../../rpc/types.ts";
import { verifiedRuntimeCheck } from "../../runtime-evidence.ts";
import { checkedCommand, type CheckResult, type Incomplete, type Verification } from "./checks.ts";

/** One observer per admitted agent attempt. Keep no arbitrary tool input,
 * output, environment, path or assistant text in the verification record. */
export function checkObserver(commands:string[]) {
  const seen=new Set<string>();
  const active=new Map<string,string>();
  let inFlight:{id:string;command:string;tool:"bash"|"powershell"}|undefined;
  let results:CheckResult[]=[];
  let incomplete:Incomplete|undefined;
  let broken=false;

  function interrupted(cause:Incomplete) {
    inFlight=undefined;
    results=[];
    incomplete=cause;
  }
  function observe(event:AgentEvent) {
    if (broken || (event.type!=="tool_execution_start" && event.type!=="tool_execution_end")) return;
    const id=event.toolCallId, tool=event.toolName;
    if (typeof id!=="string" || !id || typeof tool!=="string" || !tool) {
      broken=true;
      return;
    }
    if (event.type==="tool_execution_start") {
      if (seen.has(id)) { broken=true; return; }
      seen.add(id);
      active.set(id,tool);
      if (active.size>1) return interrupted("parallel");
      const args=event.args as {command?:unknown;timeout?:unknown}|undefined;
      const command=args && typeof args==="object" && Object.hasOwn(args,"command") &&
        Object.keys(args).every(k=>k==="command" || k==="timeout") &&
        (args.timeout===undefined || (typeof args.timeout==="number" && Number.isFinite(args.timeout) && args.timeout>0))
        ? checkedCommand(args.command) : undefined;
      if ((tool!=="bash" && tool!=="powershell") || !command || !commands.includes(command)) {
        if (results.length && !incomplete) interrupted("later");
        return;
      }
      if (command===commands[0]) {
        results=[];
        incomplete=undefined;
      }
      if (incomplete || command!==commands[results.length]) return interrupted("sequence");
      inFlight={id,tool,command};
      return;
    }
    if (active.get(id)!==tool) { broken=true; return; }
    active.delete(id);
    if (inFlight?.id!==id) return;
    const {command,tool:shell}=inFlight;
    inFlight=undefined;
    const exit=(event.result as {structuredContent?:{exit_code?:unknown}}|undefined)?.structuredContent?.exit_code;
    const code=typeof exit==="number" && Number.isSafeInteger(exit) ? exit : undefined;
    const ok=code===0 && !!verifiedRuntimeCheck({command},event.result,!!event.isError);
    results.push({command,tool:shell,code,ok});
    if (!ok) incomplete="failed";
  }

  function snapshot():Verification {
    if (broken) return {results:[],incomplete:"unpaired"};
    if (active.size) return {results:[],incomplete:"unfinished"};
    return {results:[...results],incomplete:incomplete ?? (results.length===commands.length ? undefined : "missing")};
  }
  return {observe,snapshot};
}
