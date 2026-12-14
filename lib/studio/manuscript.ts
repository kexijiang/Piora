import type { Blueprint, Condition } from "./types.ts";

/** A single locally runnable example of three paths sharing one durable
 * entry. The last completed note survives the other two skipped branches. */
export function storyLedger(c: (zh: string, en: string) => string): Blueprint {
  const title = c("篇名", "Title");
  const date = c("交稿日", "Due date");
  const target = c("目标字数", "Target words");
  const words = c("现稿字数", "Current words");
  const rate = c("千字单价", "Rate per 1,000");
  const status = c("进度", "Status");
  const writing = c("写作中", "Writing");
  const gap = (op: "gt" | "eq" | "lt"): Condition => ({ slot: "@1", op, value: "0" });
  return {
    title: c("短篇交稿簿", "Short story tracker"), icon: "story",
    description: c("逐篇登记，按现稿字数估算稿费。字数不足时写下补稿安排，达标后直接生成回执。只在本机保存。",
      "Track deadlines and estimated fees locally. Add a revision plan for a short draft or get a receipt when it reaches the target."),
    fields: [
      { name: title, kind: "text", required: true, hint: c("不用加书名号", "Use the story title without quotes") },
      { name: date, kind: "date", required: true },
      { name: target, kind: "number", whole: true, nonnegative: true, required: true, hint: c("按约定填写", "Enter the agreed word count") },
      { name: words, kind: "number", whole: true, nonnegative: true, required: true, hint: c("只填计入稿费的正文字数", "Count only the words that qualify for payment") },
      { name: rate, kind: "number", total: false, nonnegative: true, required: true, hint: c("单位为元，只统计字数可填 0", "Use 0 to track words only") },
      { name: status, kind: "choice", required: true, initial: writing,
        choices: [writing, c("待交稿", "Ready"), c("已交稿", "Submitted"), c("已结清", "Paid")] },
    ],
    steps: [
      { kind: "calculate", title: c("核对字数", "Check length"), text: "{{"+target+"}} - {{"+words+"}}" },
      { kind: "calculate", title: c("估算稿费", "Estimate fee"), text: "{{"+words+"}} * {{"+rate+"}} / 1000", column: c("预估稿费", "Estimated fee") },
      { kind: "confirm", title: c("安排补稿", "Plan revisions"), when: gap("gt"), text: c(
        "《{{篇名}}》还差 {{@1}} 字，约在 {{交稿日}} 交稿。\n准备补哪一处？如果已经商定调整字数，也可以写下约定。",
        "“{{Title}}” needs {{@1}} more words by {{Due date}}.\nWhat would you expand? If the target changed, note the agreement here.") },
      { kind: "text", title: c("记下补稿安排", "Note revision plan"), when: gap("gt"),
        text: c("还差 {{@1}} 字。{{@3}}", "{{@1}} words short. {{@3}}") },
      { kind: "text", title: c("核对达标", "Check target"), when: gap("eq"),
        text: c("字数正好达到目标。", "The draft is exactly on target.") },
      { kind: "calculate", title: c("算出多写的字数", "Count extra words"), when: gap("lt"), text: "{{"+words+"}} - {{"+target+"}}" },
      { kind: "text", title: c("核对超出部分", "Check overage"), when: gap("lt"),
        text: c("比目标多 {{@6}} 字，请核对超出部分是否计费。", "{{@6}} words over target. Check if the extra words will be paid.") },
      { kind: "record", title: c("写入交稿簿", "Save entry"), text: c("{{@date}} 登记时，{{@last}}", "Recorded {{@date}}. {{@last}}") },
      { kind: "report", title: c("生成交稿回执", "Prepare receipt"), text: c(
        "## 《{{篇名}}》\n\n交稿日 {{交稿日}} · {{进度}}\n\n{{@8}}\n\n现稿 {{现稿字数}} 字，目标 {{目标字数}} 字。按每千字 {{千字单价}} 元估算，稿费 **{{@2}} 元**。",
        "## {{Title}}\n\nDue {{Due date}} · {{Status}}\n\n{{@8}}\n\n{{Current words}} words of {{Target words}}. Estimated fee **{{@2}}** at {{Rate per 1,000}} per thousand words.") },
    ],
  };
}
