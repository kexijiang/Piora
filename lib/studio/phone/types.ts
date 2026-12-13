export interface SharedApp { id: string; revision: number; epoch?: number }
export interface PhoneOptions {
  host: string;
  apps: SharedApp[];
  control: boolean;
  launch: boolean;
  tools?: boolean;
  language: "zh-CN" | "en";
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
};
