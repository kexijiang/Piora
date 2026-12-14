import type { Binding, Blueprint, Field } from "./types.ts";
import { parseSpec } from "./validation.ts";

type Outline = { spec: Blueprint; error?: never } | { error: string; spec?: never };

export function outlineExample(zh: boolean) {
  return zh ? "借书登记：书名、借阅人、归还日期、押金、状态[借出/已还]、备注"
    : "Book loans: Title, Borrower, Due date, Deposit, Status[Out/Returned], Notes";
}

/** Only interpret column labels. Anything uncertain, including identifiers, stays text. */
function suggest(name: string): Partial<Field> {
  if (/(?:编号|编码|证件|号码|电话|手机|邮编|账号|单号|序号|条码|(?:^|[\s_-])(?:id|tel|phone|zip|code|sku|isbn)\b)/iu.test(name)) return {};
  if (/(?:日期|截止日|到期日|生日|交付日|还书日|(?:^|\s)(?:date|deadline|birthday|due))$/iu.test(name)) return { kind: "date" };
  if (/(?:备注|说明|描述|详情|正文|想法|(?:^|\s)(?:notes?|details|description|comments?))$/iu.test(name)) return { kind: "multiline" };
  if (/(?:单价|价格|比率|(?:^|\s)(?:price|rate))$/iu.test(name)) return { kind: "number", total: false };
  if (/(?:金额|押金|支出|收入|费用|成本|数量|字数|页数|工时|时长|人数|件数|次数|(?:^|\s)(?:amount|cost|deposit|income|expenses?|quantity|count|qty|hours|words|pages))$/iu.test(name)) return { kind: "number" };
  return {};
}

/** Build an editable, local record form. No commands, prompts, external bindings or saved values. */
export function outlineDraft(text: string, lang: Binding["language"]): Outline {
  const copy = (zh: string, en: string) => lang === "zh-CN" ? zh : en;
  const input = text.trim();
  const split = input.search(/[:：\n\r]/);
  if (input.length > 6000) return { error: copy("请把列名精简到 6,000 字以内。", "Keep the outline under 6,000 characters.") };
  if (split < 1 || !input.slice(split+1).trim()) {
    return { error: copy("先写应用名，加上冒号，再用顿号或逗号分隔列名。", "Enter an app name, a colon and comma-separated column names.") };
  }
  const title = input.slice(0,split).trim();
  if (title.length > 80 || /[\p{Cc}]/u.test(title)) return { error: copy("用一行写应用名，最多 80 字。", "Use a single line of up to 80 characters for the name.") };
  const body = input.slice(split+1).trim();
  if (/[\r\n\t]/u.test(body)) return { error: copy("列名请放在同一行。有数据的表格可用「从表格创建」。", "Keep columns on one line. Use From a table for existing rows.") };
  const columns = body.split(/[、,，]/u);
  if (columns.length > 24) return { error: copy("最多可以添加 24 列。", "Use at most 24 columns.") };
  const fields: Field[] = [];
  for (const column of columns) {
    const parts = /^([^【】[\]]+?)(?:\[([^[\]【】]*)\]|【([^[\]【】]*)】)?$/u.exec(column.trim());
    const name = parts?.[1].trim();
    if (!name || name.length > 40 || /[{}:：\p{Cc}]/u.test(name) || name.startsWith("@") || name in Object.prototype) {
      return { error: copy("检查第 ", "Check column ") + (fields.length+1) +
        copy(" 列的名称或括号。列名限 40 字，选项写成「状态[借出/已还]」。", ". Use up to 40 characters and enclose choices like Status[Out/Returned].") };
    }
    if (fields.some(field => field.name === name)) return { error: copy("列名重复了，换一个名称 · ", "Choose a unique column name · ") + name };
    const values = parts?.[2] ?? parts?.[3];
    const field: Field = { name, kind: "text", ...suggest(name) };
    if (values !== undefined) {
      const choices = values.split(/[/／]/u).map(item => item.trim());
      if (choices.length < 2 || choices.length > 40 || new Set(choices).size !== choices.length ||
          choices.some(v => !v || v.length > 120 || /[\p{Cc}]/u.test(v))) {
        return { error: name + copy(" · 用斜杠分隔 2 到 40 个不同的选项，每项最多 120 字。", " · Separate 2 to 40 distinct choices with slashes, up to 120 characters each.") };
      }
      fields.push({ name, kind: "choice", choices });
    } else fields.push(field);
  }
  fields[0].required = true;
  const icon = fields.some(f => f.kind === "date") ? "calendar" : fields.some(f => f.kind === "number") ? "chart" : "list";
  return { spec: parseSpec({
    title, description: "", fields, icon,
    steps: [{ title: copy("保存记录", "Save entry"), kind: "record", text: "" }],
  }) };
}

const clues = [
  ["story",["短篇","交稿","补稿","短故事","short story","story tracker","manuscript deadline"]],
  ["pen",["写作","稿酬","字数","稿费","章节","每章","千字","writing","word count","chapter"]],
  ["calendar",["待办","日历","截止日","日程","提醒我","排期","todo","to do","to-do","task list","deadline","calendar"]],
  ["list",["每日复盘","今天的进展","复盘","明日计划","daily review","daily journal","tomorrow"]],
  ["chart",["花销","开支","消费","支出","记账","花费","开销","purchase","expenses","expense log","spending"]],
  ["branch",["稿件复核","稿件审核","退修","manuscript review","revisions"]],
] as const;

/** Local keyword hints lead to reviewable templates. Never personalize
 * a draft with the user's prompt or guess at an executable instruction. */
export function localSuggestions(items: Blueprint[], value: string) {
  const text=value.toLowerCase().slice(0,1024);
  if (!text.trim()) return [];
  return clues.map(([icon,words])=>({spec:items.find(item=>item.icon===icon),
    hits:words.filter(word=>text.includes(word)).length}))
    .filter(({spec,hits})=>hits>0 && spec && spec.steps.every(step=>["calculate","confirm","record","text","report"].includes(step.kind)))
    .sort((a,b)=>b.hits-a.hits).slice(0,2).map(item=>item.spec!);
}
