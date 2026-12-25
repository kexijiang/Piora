export const pocketStorageEn = {
  "pocketStorage.cancel": "Cancel",
  "pocketStorage.change": "Change",
  "pocketStorage.error": "Could not read location",
  "pocketStorage.json": "JSON draft storage",
  "pocketStorage.jsonHint": "All tabs and temporary drafts are saved locally.",
  "pocketStorage.loading": "Loading…",
  "pocketStorage.other": "Other Pocket data",
  "pocketStorage.otherHint": "To-dos, focus sessions, memories and companion settings.",
  "pocketStorage.path": "Enter a full path. Existing data will be copied and verified. The original folder will be kept as a backup.",
  "pocketStorage.retry": "Retry",
  "pocketStorage.transfer": "Transfer station storage",
  "pocketStorage.transferHint": "Images are stored in separate files and text in transfer.json.",
};

export const pocketStorageZh = {
  "pocketStorage.cancel": "取消",
  "pocketStorage.change": "更改",
  "pocketStorage.error": "位置读取失败",
  "pocketStorage.json": "JSON 草稿存储位置",
  "pocketStorage.jsonHint": "所有标签和临时草稿自动保存到本地文件。",
  "pocketStorage.loading": "正在读取…",
  "pocketStorage.other": "随身舱其他数据",
  "pocketStorage.otherHint": "待办、专注、记忆与陪伴设置。",
  "pocketStorage.path": "输入完整路径。已有内容会复制并校验，原目录保留备份。",
  "pocketStorage.retry": "重试",
  "pocketStorage.transfer": "中转站存储位置",
  "pocketStorage.transferHint": "图片单独存为文件，文字保存在 transfer.json。",
} satisfies Record<keyof typeof pocketStorageEn, string>;
