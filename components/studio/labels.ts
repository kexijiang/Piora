import type { AppIcon, Blueprint, FieldKind, Origin, ProofKind, RunState, SourceType, StepKind, Trigger } from "@/lib/studio/types";
import type { AliIconName } from "../AliIcon";
import type { Copy, Section } from "./state";

export const appGlyph: Record<AppIcon, AliIconName> = {
  book: "bookmark", code: "code", chart: "chart-no-axes-column", device: "mobile",
  list: "list-check", pen: "pencil", files: "snippets", spark: "sparkles",
  branch: "branch-network", team:"team", calendar:"calendar", story:"square-pen",
};
export const navigation: [Section, AliIconName, string, string][] = [
  ["today", "home", "今天", "Today"], ["apps", "layout", "我的应用", "My apps"],
  ["tasks", "list-check", "任务", "Tasks"], ["library", "database", "资料库", "Library"],
  ["rules", "zap", "自动执行", "Triggers"], ["phone", "mobile", "手机", "Phone"],
];
export const steps: Record<StepKind, [AliIconName, string, string, string, string]> = {
  text: ["file", "整理文本", "Format text", "组合参数和前面步骤的结果。", "Combine inputs and earlier results."],
  calculate: ["chart-no-axes-column", "计算", "Calculate", "可使用数字、参数、括号和 + - * /。", "Use numbers, variables, parentheses and + - * /."],
  record: ["database", "保存记录", "Save entry", "本次输入会自动保存到应用表格。可在这里写备注。", "Inputs are saved to the app table. Add an optional note here."],
  confirm: ["user", "等待确认", "Ask for review", "写下需要用户回答的问题，收到答复后继续。", "Ask a question. Wait for a reply before continuing."],
  search: ["file-search", "检索资料", "Search sources", "只搜索为此应用选择的资料。输入关键词或问题，最多 600 字。", "Search this app’s selected sources. Enter up to 600 characters."],
  prompt: ["sparkles", "询问模型", "Ask a model", "把这里的内容发送给模型。此步骤不能使用工具。", "Send this text to a model with no tools."],
  agent: ["robot", "运行智能体", "Run an agent", "新建真实会话，沿用 Piora 的工具权限，可能修改项目或需要审批。", "Start a real session with Piora tool permissions. It may change files or request approval."],
  check: ["check-circle", "检查文件", "Verify file", "输入项目中的相对路径。核对文件指纹和可选的指定文字。", "Enter a relative path. Record its digest and optionally check literal text."],
  harmony: ["mobile", "核验鸿蒙记录", "Verify Harmony", "填写本机场景记录 ID，或用 {{@event}} 读取新记录。只读核验全部步骤。", "Use a local scenario ID or {{@event}} for a new record. Verifies all steps without controlling the device."],
  report: ["solution", "输出报告", "Create report", "编辑最终结果，可在任务中复制或导出为 Markdown。", "Compose the result. Copy or export it as Markdown from the task."],
};
export function stepLabel(kind: StepKind, c: Copy) { return c(steps[kind][1], steps[kind][2]); }
export function fieldName(kind: FieldKind, c: Copy) {
  return { text: c("短文本", "Text"), multiline: c("长文本", "Paragraph"), date: c("日期", "Date"),
    number: c("数字", "Number"), choice: c("单选", "Choice") }[kind];
}
export function origin(kind: Origin, c: Copy) {
  return { manual: c("手动", "Manual"), trigger: c("自动", "Trigger"), mobile: c("手机", "Phone") }[kind];
}
export function triggerLabel(kind: Trigger["kind"], c: Copy) {
  return { time: c("按时间", "Schedule"), git: c("Git 提交变化", "Git HEAD changes"), file: c("文件或目录变化", "File or folder changes"),
    source: c("资料更新", "Source updates"), completed:c("接收其他应用的结果","Receive another app’s result"), entries: c("其他应用的记录变化", "Another app’s entries"), harmony: c("新的鸿蒙场景记录", "New Harmony record") }[kind];
}
export function stateLabel(status: RunState | "done" | "skipped", c: Copy) {
  return { queued: c("排队中", "Queued"), running: c("执行中", "Running"), paused: c("已暂停", "Paused"),
    waiting: c("等你确认", "Your review"), failed: c("失败", "Failed"), interrupted: c("待核对", "Interrupted"),
    completed: c("已完成", "Completed"), cancelled: c("已停止", "Stopped"), done: c("已完成", "Done"), skipped: c("已跳过", "Skipped") }[status];
}
export function proofLabel(kind: ProofKind, c: Copy) {
  return { local: c("本机结果", "Local result"), model: c("模型回复", "Model output"), command: c("命令结果", "Command result"),
    source: c("引用资料", "Source"), device: c("设备记录", "Device record"), human: c("人工确认", "Human review") }[kind];
}
export function sourceLabel(kind: SourceType, c: Copy) {
  return { note: c("笔记", "Note"), file: c("项目文件", "Project file"), upload: c("导入文档", "Uploaded document"), chat: c("对话", "Chat") }[kind];
}
export function engine(spec: Blueprint, c: Copy) {
  const has = (kind: StepKind) => spec.steps.some(s => s.kind === kind);
  return has("agent") ? c("智能体", "Agent") : has("prompt") ? c("模型", "Model") :
    has("harmony") ? c("鸿蒙", "Harmony") : has("check") ? c("项目", "Project") : c("本地", "Local");
}

const codes: Record<string, [string, string]> = {
  noReviewTargets:["当前没有可核对的项目，请刷新任务。","Refresh this task. There are no resources to compare."],
  reviewChanged:["核对期间应用状态有变化，请刷新后重试。","The app changed while comparing. Refresh and try again."],
  invalidChecks:["请为智能体选择 1 到 4 条检查命令。","Choose one to four checks for an agent step."],
  invalidCheck:["请选择常用命令，或填写一条支持的检查命令。","Choose a preset or specify one supported check."],
  conditionalChecks:["必做检查不能设置跳过条件。","Required checks cannot be conditional."],
  duplicateCheck:["同一步内的检查命令不能重复。","Choose distinct commands for this step."],
  verificationRequired:["未通过必做检查，后续步骤已停止。请核对命令和执行会话。","Required checks were not verified. Later steps are on hold. Review the commands and session."],
  findEntryMissing: ["这条记录已移除或与当前任务不符，请在表格中核对。","This entry was removed or no longer matches the task. Check the table."],
  findScope: ["查找范围有变化，请刷新后重新选择。","The scope changed. Refresh and choose again."],
  batchInvalid:["请选择 1 至 20 条不同的记录并检查每个输入栏。","Select 1–20 distinct records and check each mapped input."],
  batchTooLarge:["这批文字太多，请减少条数或缩短文字。","Too much text. Try a smaller batch or shorter inputs."],
  batchNeedsFields:["请选择带输入栏的应用。","Choose an app with form fields."],
  batchEntryChanged:["选中的记录已经变化，请返回表格重新选择。","A selected entry changed. Return to the table and reselect."],
  batchPreviewChanged:["输入、授权或进度已变化，请重新核对。","Inputs, grants or progress changed. Check again."],
  batchHeld:["请在批次中处理等待放行的任务。","Open the batch to review a held task."],
  captureSize: ["原文和列定义过长。请减少文字或选用列较少的表格。","The source and columns are too long together. Shorten the text or use a smaller form."],
  captureLines: ["一次最多整理 40 条。请把文字分批粘贴。","Use at most 40 non-empty lines per batch."],
  captureColumn: ["本地按行整理需要文本列。","Local line splitting needs a text field."],
  captureFormat: ["模型返回的格式无法核对。请减少文字或改用按行整理。没有写入记录。","The response cannot be reviewed. Try a shorter passage or split by line. No entries were saved."],
  insightRange: ["请检查统计日期范围。","Check the date range."],
  insightFields: ["统计所用的列已变更，请重新选择。","These columns changed. Select the fields again."],
  insightHidden: ["此目标已取消展示，请刷新。","This goal is no longer shown. Refresh to update."],
  insightSize: ["当前范围超过 10 万条记录，请缩小日期范围。","More than 100,000 entries. Narrow the date range."],
  insightGoal: ["目标须为正数。记录数只接受整数，金额等数值最多保留六位小数。","Set a positive target. Use whole counts or up to six decimal places for amounts."],
  longMarkdownTable: ["请只粘贴需要的表格，Markdown 最多 24,000 字。","Paste just the tables you need, up to 24,000 Markdown characters."],
  noTextTable: ["没有找到可用的 Markdown 表格。请检查表头、分隔行和数据行。","No Markdown table found. Include a heading row, separator and data."],
  pasteColumns: ["各行的列数不一致，检查分隔符和缺失单元格后再试。","The rows have different widths. Check the separator and missing cells."],
  tableSourceChanged: ["原表或所选行已变动。请返回原任务重新选择。","The source table or selected rows changed. Reopen the task."],
  relayReview: ["请先核对传入的结果。","Review the incoming result first."],
  relaySourceChanged: ["来源应用已更新或归档。请重新选择并核对来源。","The source app changed or was archived. Select and review it again."],
  relayOutputRequired: ["来源应用最后一步需要输出正文、报告、计算结果或记录说明。","Choose a source ending in text, a report, calculation or entry note."],
  relayFieldRequired: ["接收结果的应用需要一个长文本参数。","Choose a destination with a paragraph input."],
  relayReviewRequired: ["此任务需要在电脑上逐次核对。","Review each handoff on the computer."],
  relayWaiting: ["正在等上一条结束。新结果已按完成顺序排队。","Waiting for the previous task. New results are queued in completion order."],
  relayQueueChanged: ["这条结果已处理或不再排队，请刷新。","This result is no longer pending. Refresh and try again."],
  relayTooLong: ["完整结果无法放入表单，队列已暂停。可打开原任务，手动选取需要的段落，处理后跳过此条。","The full result does not fit the form. Open the source task, hand off the part you need, then skip this item to continue."],
  appChanged: ["应用已更新或归档，请重新核对后启用。", "App changed or archived. Review it before enabling this rule."],
  folderProject: ["请重新打开这个项目，再从项目根目录选择文件夹。","Open this project in Piora and start at its project root."],
  folderPrivate: ["请避开隐藏目录、链接、依赖包和含凭据的路径。","Avoid hidden folders, links, dependencies and credential paths."],
  folderUnavailable: ["无法列出这个文件夹，请确认路径、访问权限或换一个目录。","This folder could not be listed. Check the path and permissions or try another folder."],
  folderChanged: ["文件或引用发生了变化，请重新查看目录并核对所选资料。","Files or their references changed. List files again and check the new preview."],
  folderConsent: ["部分资料关联了自动化或未完成的任务。请核对更新影响。","Some files have automations or unfinished tasks. Check what will be affected."],
  folderBytes: ["文件总大小不能超过 32 MiB，请分批关联。","Select up to 32 MiB at a time."],
  folderLength: ["正文合计超过 120 万字，请分批关联。","Over 1.2 million characters. Select fewer documents."],
  folderOutside: ["请在已选目录中选择支持的文档。","Choose supported documents within the selected folder."],
  folderEmpty: ["请至少选择一个文件。","Select at least one file."],
  folderDuplicate: ["同一批次内请勿重复选择文件。","Select each file at most once."],
  excerptsChanged: ["原资料已改变，请移除旧选段并重新检索。","A source changed. Remove the old excerpt and search again."],
  excerptsConsent: ["请先核对问题和要发送的选段。","Review the question and excerpts before sending."],
  excerptsScope: ["选段范围无效，请重新选择原文。","Those excerpts are out of range. Select the text again."],
  excerptsOverlap: ["同一篇资料的选段不能重叠。","Excerpts of one source cannot overlap."],
  excerptsEmpty: ["请选中一段非空文字。","Choose a non-empty excerpt."],
  sourceDeleted: ["资料已移除，请重新选择。", "This source was removed. Choose another."],
  watchedAppRemoved: ["观察的应用已删除，请选择其他应用。", "The watched app was deleted. Choose another."],
  agendaDate: ["请选择有效的日期。","Select a valid date."],
  agendaFields: ["日程的字段已变动，请重新选择日期、标题和完成状态。","Check the date, title and completed status fields again."],
  agendaChanged: ["此事项已完成、已移除或不再显示，请返回今天。","This item is no longer on the agenda. Return to Today."],
  copyChanged: ["备份清单已变化。请刷新后重新核对，或先查看已归档的副本。", "The selection changed. Refresh and review it or check archived copies first."],
  recentScope: ["请到「连接与用量」核对最近记录的列和读取范围。","Review recent entries and columns in Connections."],
  copyFile: ["文件格式不受支持或内容不完整。请使用完整的工作室备份。", "Unsupported or incomplete file. Select a complete Studio backup."],
  copySelect: ["请至少选择一个应用。", "Select at least one app."],
  copySize: ["超过单次备份上限。请分批选择应用或减少随附资料。", "Over the backup limit. Select fewer apps or omit sources."],
  copyPassword: ["请输入 10 至 256 个字符的密码。", "Use a password of 10 to 256 characters."],
  copyUnlock: ["无法解密。请核对密码和文件是否完整。", "Could not decrypt. Check the password and file integrity."],
  requestRemoved: ["原提交的内容已删除，不能重复执行。", "The original submission was deleted and cannot run again."],
  finishBeforeDeleting: ["请先处理或停止所有未结束的任务。", "Finish or stop all open runs first."],
  archiveBeforeDeleting: ["请先将应用归档。", "Archive this app first."],
  nameMismatch: ["应用名称不一致，请核对。", "Check the app name."],
  removalChanged: ["清理范围已经改变，请刷新并重新核对。", "The deletion scope changed. Refresh and review it again."],
  restored: ["从备份导入后已停止自动执行。请核对项目、资料与输入后再启用或重新运行。", "Stopped after backup import. Review projects, sources and inputs before enabling or running again."],
  unfinished: ["上一项任务还未结束，当前变化将合并处理。", "Waiting for the previous run to finish."],
  dailyLimit: ["已达每日上限，明天继续。", "Daily limit reached. Resumes tomorrow."],
  fileMismatch: ["文件不包含指定内容。请检查后重试。", "The expected text is missing. Check the file and retry."],
  attemptLimit: ["已达本次任务的尝试上限。", "This task reached its attempt limit."],
  budget: ["本次任务的模型步骤额度已用完。", "This task reached its model step limit."],
  commandMismatch: ["会话执行编号不匹配，请先核对原会话。", "Command ID changed. Review the session first."],
  leaseExpired: ["执行中断，外部操作可能已生效。请先核对再决定是否重试。", "The worker stopped. Check for external changes before retrying."],
  resultUnavailable: ["原任务没有可用结果，无法接续。", "The original task no longer has an available result."],
  handoffFieldInvalid: ["请填写接收上次结果的参数。", "Fill the input for the previous result."],
  officeTooLarge: ["数据量超出导出上限。请缩小筛选范围，或导出 CSV。", "Reduce the number of rows or export as CSV."],
  officeInvalidText: ["内容里有 Office 无法保存的控制字符。可以改用纯文本格式。", "Some characters cannot be represented in Office. Use a plain text format."],
  interrupted: ["执行被中断，请核对结果。", "The run was interrupted. Review its effects."],
  scenarioBinding: ["要按新场景验收，请在每个「核验鸿蒙记录」步骤中只填 {{@event}} 或一个文本参数。", "To verify new scenarios, use only {{@event}} or a single text field in each Harmony step."],
  scenarioReview: ["旧规则可能仍在核对固定编号，已暂停。请核对自动填入的场景编号，再启用规则。", "This trigger could still check a fixed record. Review the new scenario mapping before enabling it again."],
  scenarioIncomplete: ["场景记录不完整或有未通过的步骤。", "The scenario is incomplete or has steps that did not pass."],
  scenarioPassed: ["场景记录全部通过", "All recorded steps passed"],
  calculation: ["本地计算", "Local calculation"], text: ["模板文本", "Template text"], report: ["生成报告", "Report generated"],
  entry: ["已保存记录", "Entry saved"], confirmed: ["用户已回答", "Answered"], response: ["模型响应", "Model response"],
  noMatches: ["未找到匹配资料", "No matches"], fileChecked: ["已核对文件", "File verified"],
};
const messages: Record<string, string> = {
  "Office export failed":"无法生成 Office 文件，请重试。",
  "Invalid Office file":"生成的文件不完整，未保存。",
  "No entries to export":"没有可导出的记录。",
  "No visible worksheets": "工作簿中没有可见的工作表。",
  "Invalid spreadsheet cell": "表格中的单元格格式异常。",
  "Column mapping changed": "列设置已更改，请重新核对数据。",
  "Select only one note column": "只能选择一列作为备注。",
  "Select between 1 and 24 fields": "请保留 1 至 24 个应用字段。",
  "Use unique column names": "请为每个字段填写不重复的名称。",
  "Too many shared values": "工作簿过大，请选取较小的表格。",
  "Worksheet exceeds the text limit": "工作表超过 50 万字，请减少内容。",
  "Workbook exceeds the text limit": "工作簿超过 50 万字，请减少内容。",
  "Failed to fetch": "暂时无法连接 Piora，请检查连接后重试。",
  "A value is required": "请补全必填内容。", "Invalid number": "请检查数字和范围。",
  "Changed elsewhere. Refresh and try again.": "内容已在别处更新，请刷新后重试。",
  "Invalid choice": "请检查所选类型。", "Invalid time": "请填写正确时间。",
  "Duplicate field name": "参数名称不能重复。", "Add a step": "至少需要一个步骤。",
  "Invalid identifier": "请选择有效的项目。", "Invalid application": "请选择应用。",
  "Unsupported Piora app file": "请选择有效的 Piora 应用文件。",
  "Select reference materials for this app first": "请先在编辑器中选择用于检索的资料。",
  "Configure an available model in Settings first": "请先在设置中配置一个可用模型。",
  "The selected model is no longer available": "此模型已不可用，请重新选择模型。",
  "Select a local project first": "请先选择本地项目。",
  "Reopen this project in Piora to grant access": "请先在 Piora 中重新打开此项目以授予访问权限。",
  "Project links are not followed": "不支持项目中的符号链接。",
  "Use a relative project path without links or private files": "请填写项目内的相对路径，避开链接和私密文件。",
  "The model response was truncated": "模型回复被截断，请精简要求后重试。",
  "The model did not finish": "模型未能完成请求，请检查模型设置或稍后重试。",
  "The model did not return a usable text result": "模型返回的文本为空、过长或包含无效字符。请调整提示后重试。",
  "Use a single line for the app name": "请将应用名称写在一行内。",
  "Enter one option per line": "每个选项只能包含一行文字。",
  "The model returned invalid app JSON. No changes were saved.": "模型返回的应用格式无效，原草稿还在。请精简要求后重试。",
  "Select a source bound to this app": "请先在编辑器中绑定要监听的资料。",
  "This trigger would form a loop": "这条规则会让应用相互触发。请换一个应用，或暂停相关规则。",
  "Open the desktop Harmony workbench to use this action": "请在桌面端启用鸿蒙工作台后使用此功能。",
  "Select an existing Harmony scenario record": "请选择已有的鸿蒙场景执行记录。",
  "Select one to eight applications": "请选择 1 至 8 个应用。",
  "The confirmation question cannot be empty": "确认问题不能为空。",
  "Invalid calculation or division by zero": "计算无效，请检查公式和除数。",
  "Calculation result exceeds 500 characters": "计算结果超过 500 个字符，请调整公式或计量单位。",
  "Calculation is too long": "替换参数后的算式最多 1,000 个字符。",
  "Calculation is too deeply nested": "算式嵌套超过 32 层，请分成多个步骤。",
  "Missing closing parenthesis": "算式缺少右括号。",
  "Use numbers, parentheses and + - * / only": "只支持数字、括号与 + - * / 运算。",
  "Expected a number": "请检查算式中的数字。",
  "Calculated columns can only reference numeric inputs": "结果列只能引用表单中的数字参数。",
  "Calculated columns must always run": "结果列会在编辑记录时重算，请移除条件或清空结果列名。",
  "Condition choice no longer exists": "条件中的选项已变更，请重新选择。",
  "Choose a numeric field for comparison": "请使用数字参数比较大小。",
  "Enter a numeric condition": "请填写要比较的数字。",
  "Restart Piora to complete the pending restore": "数据正在等待恢复，请重启 Piora。",
  "Select between 1 and 2,000 entries": "请选择含有 1 至 2,000 条记录的文件。",
  "Choose a category": "请选择有效的单选参数。",
  "Select a flat table of text and numbers": "请在表格中使用文本、数字或布尔值，避免嵌套对象。",
  "No new entries": "没有可新增的记录。",
  "Too many columns": "列数过多，请保留需要的列。",
  "Invalid CSV quotes": "CSV 文件中有未配对或位置错误的双引号。",
  "CSV columns do not match the header": "有数据行的列数与表头不一致，请检查分隔符和引号。",
  "Imported cell is too long": "有单元格内容过长，请拆分后重试。",
  "Import data is too large": "导入数据过大，请分批导入。",
  "Select CSV or JSON": "请选择 CSV 或 JSON 文件。",
  "Invalid import file": "无法识别导入文件。",
  "Invalid numeric rule": "数字参数的填写限制无效。",
  "Invalid JSON table": "JSON 格式无效。",
  "Choose a short role name": "请填写简短的角色名，不含大括号或换行。",
  "Duplicate role assignment": "同一角色只需要分配一次。",
  "Fix invalid entries before importing": "请先修正无效数据。",
  "This action was already submitted with different inputs": "这次提交已被接收，请刷新核对后重新操作。",
  "Select a file up to 8 MiB": "请选择不超过 8 MiB 的文件。",
  "Step text exceeds 24,000 characters": "展开后的步骤文字超过 24,000 字，请精简输入。",
};
export function localError(error: unknown, c: Copy) {
  const msg = error instanceof Error ? error.message : String(error);
  if (Object.hasOwn(codes, msg)) return c(...codes[msg]);
  if (Object.hasOwn(messages, msg)) return c(messages[msg], msg);
  return c(msg.replace(/^Unknown field or step: /, "找不到参数或先前步骤 · ").replace(/^Invalid field name: /, "参数名无效 · ")
    .replace(/^Unknown condition target: /, "找不到条件所引用的参数或步骤 · ")
    .replace(/^Expected a number: /, "需要数字 · ").replace(/ · required$/, " · 必填")
    .replace(/ · add options$/, " · 请添加选项").replace(/ · invalid option$/, " · 请检查选项")
    .replace(/ · invalid date$/, " · 日期无效，请使用 YYYY-MM-DD").replace(/ · expected one line$/, " · 只允许一行文字")
    .replace(/ · must be zero or more$/, " · 请填写 0 或正数").replace(/ · must be an integer$/, " · 请填写整数")
    .replace(/ · invalid number$/, " · 数字无效").replace(/^ENOENT.*?, (?:lstat|open|stat|realpath) /, "找不到文件 · "), msg);
}
export function stamp(at: number, lang: string, full = false) {
  return new Date(at).toLocaleString(lang, {
    ...(full ? { year: "numeric" as const } : {}), month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}
export function money(cost?: number) {
  return cost ? "$" + cost.toLocaleString("en", { maximumFractionDigits: 6, minimumFractionDigits: 2 }) : "—";
}
