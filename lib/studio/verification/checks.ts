import { runtimeVerificationLabel } from "../../runtime-evidence.ts";

export const presets=[
  "npm test","npm run typecheck","npm run lint","git diff --check",
  "node --test","pytest","go test ./...","cargo test","dotnet test",
] as const;
export const checkLimit=4;

// An acceptance condition is a literal, recognizable local check, never
// a shell fragment, package install, placeholder or user-specified script.
export function checkedCommand(value:unknown) {
  if (typeof value!=="string" || value.length>240 || !runtimeVerificationLabel(value)) return;
  const command=value.trim().replace(/[ \t]+/g," ");
  if (command.includes(":") || /^npx(?:\.cmd)? /i.test(command) ||
      command.split(" ").some(part=>/^(?:[\\/]|[A-Za-z]:)/.test(part) ||
        (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(part) && part!=="./..."))) return;
  return command;
}

export type Incomplete="missing"|"failed"|"parallel"|"sequence"|"later"|"unpaired"|"unfinished";
export interface CheckResult {
  command:string;
  tool:"bash"|"powershell";
  code?:number;
  ok:boolean;
}
export interface Verification {
  results:CheckResult[];
  incomplete?:Incomplete;
}

/** The frozen step selects the required commands. Run admission and
 * local recording can never be satisfied by model output or a prior step. */
export function verified(commands:string[],record?:Verification) {
  return commands.length > 0 && commands.length <= checkLimit && !!record && record.incomplete===undefined &&
    Array.isArray(record.results) && commands.length===record.results.length &&
    Array.from(commands).every((command,n)=>{
      const result=record.results[n];
      return !!command && !!result && result.command===command && result.ok===true && result.code===0 &&
        (result.tool==="bash" || result.tool==="powershell");
    });
}

export function checkInstruction(commands:string[]|undefined,lang:string) {
  if (!commands?.length) return "";
  const intro=lang==="zh-CN" ? [
    "用户要求用以下检查命令结束这个步骤。",
    "请核对项目和权限。安全且获得允许时，完成其他工作后，按列出的顺序通过 bash 或 powershell 逐条执行。每次只执行一条并等待结束。",
    "不要拼接、改写、并行执行或转交命令。若之后又调用了工具，请重新完成整组检查。",
    "不能执行或检查未通过时如实报告。只有实际的退出码可作为依据。",
  ] : [
    "The user requires the following checks at the end of this step.",
    "Check project scope and permissions. If safe and permitted, finish other work first. Use bash or powershell for one exact command at a time, in order, waiting for each result.",
    "Do not combine, alter, parallelize or delegate these commands. After any further tool call, repeat all checks.",
    "Report failures and unavailable checks honestly. Only actual exit codes count.",
  ];
  return "\n\n"+[...intro,...commands].join("\n");
}
