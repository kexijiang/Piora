export const PREVIEW_SLIDE_LIMIT = 200;

export type PptFill =
  | { kind: "solid"; color: string }
  | { kind: "gradient"; angle: number; stops: Array<{ position: number; color: string }>; radial?: boolean; scaled?: boolean }
  | { kind: "image"; mediaId: string; stretch?: boolean }
  | { kind: "none" };

export interface PptStroke {
  color: string;
  width: number;
  dash?: "solid" | "dash" | "dot" | "dashDot";
}

export interface PptTextRun {
  text: string;
  fontSize?: number;
  fontFamily?: string[];
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  color?: string;
  highlight?: string;
  link?: string;
}

export interface PptParagraph {
  runs: PptTextRun[];
  align?: "left" | "center" | "right" | "justify";
  level?: number;
  bullet?: string;
  marginLeft?: number;
  indent?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  lineHeight?: number;
}

export interface PptTextBody {
  paragraphs: PptParagraph[];
  verticalAlign?: "top" | "middle" | "bottom";
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  wrap?: boolean;
}

export interface PptBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
}

export interface PptShapeElement extends PptBounds {
  kind: "shape";
  geometry: string;
  customPath?: { viewWidth: number; viewHeight: number; d: string };
  fill: PptFill | null;
  stroke: PptStroke | null;
  borderRadius?: number;
  shadow?: boolean;
  textBody: PptTextBody | null;
}

export interface PptGroupElement extends PptBounds {
  kind: "group";
  childX: number;
  childY: number;
  childWidth: number;
  childHeight: number;
  elements: PptSlideElement[];
}

export interface PptImageElement extends PptBounds {
  kind: "image";
  mediaId: string;
  alt?: string;
  geometry?: string;
  stroke?: PptStroke | null;
  opacity?: number;
  crop?: { top: number; right: number; bottom: number; left: number };
}

export interface PptTableCell {
  colSpan: number;
  rowSpan: number;
  hidden?: boolean;
  fill: PptFill | null;
  borderTop?: PptStroke | null;
  borderRight?: PptStroke | null;
  borderBottom?: PptStroke | null;
  borderLeft?: PptStroke | null;
  textBody: PptTextBody | null;
}

export interface PptTableElement extends PptBounds {
  kind: "table";
  colWidths: number[];
  rowHeights: number[];
  rows: PptTableCell[][];
}

export interface PptConnectorElement extends PptBounds {
  kind: "connector";
  stroke: PptStroke;
  startArrow?: boolean;
  endArrow?: boolean;
}

export interface PptChartSeries {
  name: string;
  color: string;
  values: Array<number | null>;
}

export interface PptChartElement extends PptBounds {
  kind: "chart";
  chartType: "bar" | "column" | "line" | "pie" | "area";
  title?: string;
  categories: string[];
  series: PptChartSeries[];
}

export type PptSlideElement =
  | PptShapeElement
  | PptGroupElement
  | PptImageElement
  | PptTableElement
  | PptConnectorElement
  | PptChartElement;

export interface PptSlide {
  index: number;
  hidden?: boolean;
  background: PptFill | null;
  elements: PptSlideElement[];
  notes: string;
}

export interface PptPresentationPreview {
  format: "pptx" | "ppt";
  fileName: string;
  slideWidth: number;
  slideHeight: number;
  slides: PptSlide[];
  media: Record<string, string>;
  warnings: string[];
  truncated?: boolean;
}
