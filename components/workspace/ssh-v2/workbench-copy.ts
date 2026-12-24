const zh = {
  manual: "手动", ai: "交给 AI", owned: "AI 控制", take: "手动接管", running: "后台命令运行中",
  manualHint: "当前任务将暂停操作此终端，现有连接和输出会保留",
  linkHint: "允许当前 AI 任务使用此终端，手动输入会暂停",
  duplicate: "新开终端", duplicateHint: "复用此连接，新开一个手动终端",
  split: "分屏", splitOne: "在此连接新开一个手动终端并分屏", single: "合并分屏",
  maximize: "最大化终端", restore: "还原布局", tools: "工具与设置",
  toolsHint: "端口转发、日志、后台任务、命令超时与保活设置",
  discard: "此终端有尚未保存的远程文件。放弃修改并关闭终端？",
  zoomTool: "最大化工具区", hideTool: "收起工具区", resizeTool: "调整工具区大小",
  dismiss: "关闭提示", transfer: "文件正在传输", stop: "正在停止…",
  interrupted: "已中断命令。",
  shellReset: "已重建终端，原来的目录和环境变量已重置。",
  connectionLost: "与主机的连接已断开，之前的输出已保留。",
  shellUnavailable: "无法打开远程终端，请重新连接。",
};

const en: typeof zh = {
  manual: "Manual", ai: "Hand to AI", owned: "AI control", take: "Take control", running: "Running job",
  manualHint: "Pause AI access to this terminal and keep the connection and output",
  linkHint: "Allow the current AI task to use this terminal and pause manual input",
  duplicate: "New terminal", duplicateHint: "Open a manual terminal over this connection",
  split: "Split", splitOne: "Open another manual terminal on this connection in a split view", single: "Unsplit",
  maximize: "Maximize terminal", restore: "Restore layout", tools: "Tools & settings",
  toolsHint: "Port forwarding, logs, background tasks, command timeout and keepalive",
  discard: "This terminal has unsaved remote file edits. Discard them and close the terminal?",
  zoomTool: "Maximize tools", hideTool: "Collapse tools", resizeTool: "Resize tools",
  dismiss: "Dismiss", transfer: "Transferring files", stop: "Stopping…",
  interrupted: "Command interrupted.",
  shellReset: "A new shell is open. Its directory and environment have reset.",
  connectionLost: "Connection lost. Previous output is still available.",
  shellUnavailable: "The remote shell couldn't open. Reconnect to try again.",
};

export const workbenchCopy = { "zh-CN": zh, en };
