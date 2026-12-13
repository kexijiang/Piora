import { getActivityWait, type TaskRuntimeSnapshot } from "../task-status.ts";
import { needsAttention, type RunSummary } from "./types.ts";

/** The running snapshot and an app run can refer to the same agent session.
 * A subsequent user prompt in that session still gets its own place. */
export function organizeWork(sessions: readonly TaskRuntimeSnapshot[], open: readonly RunSummary[]) {
  const owners = new Map<string,RunSummary>();
  for (const run of open) {
    if (!run.agentSession || run.state === "completed" || run.state === "cancelled") continue;
    const previous = owners.get(run.agentSession);
    if (!previous || run.state==="running" || (previous.state!=="running" && run.updated>previous.updated))
      owners.set(run.agentSession,run);
  }
  const approvals = new Set<string>(), agents = new Set<string>();
  const chats: TaskRuntimeSnapshot[] = [], waiting: TaskRuntimeSnapshot[] = [];
  const unique = new Map(sessions.map(session=>[session.id,session]));
  for (const session of unique.values()) {
    const wait=getActivityWait(session);
    const owner=owners.get(session.id);
    if (owner && (owner.state==="running" || (session.startedAt ?? 0)<=owner.updated)) {
      if (wait && owner.state==="running") {
        agents.add(owner.id);
        if (wait.kind==="approval") approvals.add(owner.id);
      }
      continue;
    }
    if (wait) waiting.push(session);
    else if (session.runtime!=="idle" || session.activeGoal) chats.push(session);
  }
  waiting.sort((a,b)=>{
    const left=getActivityWait(a),right=getActivityWait(b);
    return Number(right?.kind==="approval")-Number(left?.kind==="approval") ||
      (left?.since ?? a.startedAt ?? 0)-(right?.since ?? b.startedAt ?? 0);
  });
  const linked=open.filter(run=>agents.has(run.id)).sort((a,b)=>Number(approvals.has(b.id))-Number(approvals.has(a.id)));
  return {
    waiting,linked,chats,
    review: open.filter(run=>needsAttention(run.state)),
    running: open.filter(run=>run.state==="running" && !agents.has(run.id) || run.state==="queued"),
    additional:waiting.length+linked.length,
  };
}
