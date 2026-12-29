export interface DesktopWindow {
  appId: string;
  appName: string;
  windowId: string;
  title: string;
  pid?: number;
}

export interface DesktopCapture {
  image: Buffer;
  /** Size of the target in the backend's input coordinate system. */
  width: number;
  height: number;
  /** Stable until identity, geometry or focus changes. */
  geometry: string;
  /** Local guards. Do not send the OS caption or element identifiers to the model. */
  title?: string;
  selection?: "range" | "caret";
  buttons?: { ref: string; left: number; top: number; width: number; height: number }[];
  controls?: string;
  /** Frame ref to UIA runtime ID. Internal only, never sent to the model. */
  controlIds?: Record<string, string>;
}

export type DesktopPoint = { x: number; y: number };
export type DesktopAction =
  | { kind: "invoke"; ref: string }
  | ({ kind: "click"; button: "left" | "right"; count: 1 | 2 } & DesktopPoint)
  | ({ kind: "scroll"; direction: "up" | "down" | "left" | "right"; amount: number } & DesktopPoint)
  | ({ kind: "drag"; fromX: number; fromY: number } & DesktopPoint)
  | { kind: "type"; text: string }
  | { kind: "key"; keys: string[] };

export type RequestConsent = (app: string, reason: string, signal?: AbortSignal, kind?: "save-all") => Promise<boolean>;

export interface DesktopBackend {
  connected?(): boolean;
  connect(signal?: AbortSignal): Promise<void>;
  list(signal?: AbortSignal): Promise<DesktopWindow[]>;
  windows?(appId: string, signal?: AbortSignal): Promise<DesktopWindow[]>;
  capture(target: DesktopWindow, signal?: AbortSignal): Promise<DesktopCapture>;
  /** Input points are unscaled window pixels. Reject stale target/geometry. Never replay input. */
  act(target: DesktopWindow, geometry: string, action: DesktopAction, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
