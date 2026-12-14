"use client";

import type { Run } from "@/lib/studio/types";
import { RunRecords } from "../find/Record";
import { useStudio, type Copy } from "../state";
import { Button, Heading, Problem, s } from "../UI";

export function canRetry(run: Run) {
  return (run.state === "failed" || run.state === "interrupted") && run.reason !== "attemptLimit";
}

export function retryQuestion(run: Run, c: Copy) {
  const step = run.app.spec.steps[run.cursor];
  if (step.kind === "agent") {
    return c("请先检查上次会话和实际改动。重试会重新启动智能体，仍要继续吗？",
      "Check the last chat and any changes it made. Start the agent again?");
  }
  if (step.kind === "prompt") {
    return c("原请求可能已送达模型。再次请求可能产生费用，继续吗？",
      "The model may have received the request. Another request may incur an additional charge. Retry?");
  }
  return c("从第 " + (run.cursor + 1) + " 步继续？之前的步骤不会重做。",
    "Resume at step " + (run.cursor + 1) + "? Earlier steps will not run again.");
}

export function Checkpoint({ run }: { run: Run }) {
  const { c, openSession, state } = useStudio();
  const step = run.app.spec.steps[run.cursor];
  const attempt = run.attempts.at(-1);
  const previous = run.attempts.findLast(a => a.index < run.cursor && a.state === "done");
  const current = state.apps.find(a => a.id === run.app.id);
  const error = attempt?.error;
  const sessionId = attempt?.sessionId;
  return <div className={s.short} data-studio-checkpoint="">
    <Heading actions={sessionId && <Button small icon="chat-bubble" onClick={() => openSession(sessionId)}>
      {c("核对上次会话", "Review last chat")}
    </Button>}>
      {c("第 " + (run.cursor + 1) + " 步", "Step " + (run.cursor + 1))} · {step.title}
    </Heading>
    {error === "leaseExpired" ?
      <p role="alert">{c("上次运行中断，尚未收到这一步的结果。", "The run ended before this step reported its result.")}</p> :
      <Problem error={error || "interrupted"} />}
    {previous && <p>
      {c("最近完成", "Last completed step")} · {run.app.spec.steps[previous.index].title}
    </p>}
    <RunRecords run={run} />
    <p className={s.hint}>
      {c("重试从这一步开始，沿用本次任务的输入和步骤。", "Retry resumes here using the original inputs and steps.")}
      {current && current.revision !== run.app.revision &&
        c(" 将使用 v" + run.app.revision + "，当前应用已是 v" + current.revision + "。",
          " This run uses v" + run.app.revision + ". The app is now at v" + current.revision + ".")}
      {step.kind === "agent" && c(" 工具可能已修改项目，请先核对。", " Check for changes the tools may have made.")}
      {step.kind === "prompt" && c(" 模型请求会计入本次任务的用量限制。", " Another request counts toward this task’s limit.")}
    </p>
  </div>;
}
