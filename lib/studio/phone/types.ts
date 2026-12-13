export interface SharedApp { id: string; revision: number; epoch?: number; agendaRevision?: number }
export interface PhoneOptions {
  host: string;
  apps: SharedApp[];
  control: boolean;
  launch: boolean;
  tools?: boolean;
  language: "zh-CN" | "en";
  /** A separate grant. In this mode no task endpoints or summaries are exposed. */
  agenda?: "view" | "complete";
  /** Created in memory by bindPhone. Never accepted from clients or included in status. */
  agendaSecret?: string;
}
export type PhoneState = {
  state: "off" | "pairing" | "pending" | "active";
  hosts: string[];
  usb: boolean;
  forwarded?: boolean;
  url?: string;
  expires?: number;
  code?: string;
  fingerprint?: string;
  challenge?: string;
  control?: boolean;
  launch?: boolean;
  tools?: boolean;
  apps?: SharedApp[];
  agenda?: PhoneOptions["agenda"];
};
