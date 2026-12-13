export const folderLimits = {
  files: 32,
  bytes: 32 * 1024 * 1024,
  text: 1_200_000,
  depth: 6,
  entries: 2500,
  candidates: 400,
} as const;

export interface FolderScope {
  project: string;
  folder: string;
  nested: boolean;
}
export interface FileMark {
  /** Relative to the authorized project, never the filesystem root. */
  path: string;
  stamp: string;
}
export type LinkStatus = "new" | "linked" | "ambiguous";
export interface DocumentMeta extends FileMark {
  size: number;
  modified: number;
  link: LinkStatus;
}
export interface DirectoryList {
  folders: string[];
  documents: DocumentMeta[];
  excluded: { hidden: number; other: number; size: number; inaccessible: number };
  limited: boolean;
}
export interface ReviewedFile extends FileMark {
  status: "new" | "updated" | "same";
  token: string;
  title: string;
  prior?: { revision: number; size: number };
  excerpt: string;
  length: number;
  apps: string[];
  rules: string[];
  pending: number;
}
export interface UnavailableFile extends FileMark {
  status: "changed" | "ambiguous" | "unreadable" | "tooLarge";
}
export type ReviewItem = ReviewedFile | UnavailableFile;
export function available(item: ReviewItem): item is ReviewedFile {
  return "token" in item;
}
export interface LinkedDocument {
  path: string;
  title: string;
  id: string;
  revision: number;
  status: ReviewedFile["status"];
}
