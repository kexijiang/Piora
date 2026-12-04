"use client";

import { createContext, memo, useContext, useId, type CSSProperties } from "react";
import type {
  PptBounds,
  PptChartElement,
  PptConnectorElement,
  PptFill,
  PptGroupElement,
  PptImageElement,
  PptParagraph,
  PptShapeElement,
  PptSlide,
  PptSlideElement,
  PptStroke,
  PptTableElement,
  PptTextBody,
  PptTextRun,
} from "@/lib/file-preview/pptx-types";

const DEFAULT_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const SlideMedia = createContext<Record<string, string>>({});

const PRESET_SVG_PATHS: Record<string, string> = {
  triangle: "M 50 2 L 98 98 L 2 98 Z",
  rtTriangle: "M 2 2 L 98 98 L 2 98 Z",
  diamond: "M 50 2 L 98 50 L 50 98 L 2 50 Z",
  parallelogram: "M 20 2 L 98 2 L 80 98 L 2 98 Z",
  trapezoid: "M 18 2 L 82 2 L 98 98 L 2 98 Z",
  pentagon: "M 50 2 L 98 38 L 80 98 L 20 98 L 2 38 Z",
  homePlate: "M 2 2 L 74 2 L 98 50 L 74 98 L 2 98 Z",
  chevron: "M 2 2 L 74 2 L 98 50 L 74 98 L 2 98 L 26 50 Z",
  hexagon: "M 25 2 L 75 2 L 98 50 L 75 98 L 25 98 L 2 50 Z",
  octagon: "M 30 2 L 70 2 L 98 30 L 98 70 L 70 98 L 30 98 L 2 70 L 2 30 Z",
  rightArrow: "M 2 28 L 62 28 L 62 6 L 98 50 L 62 94 L 62 72 L 2 72 Z",
  leftArrow: "M 98 28 L 38 28 L 38 6 L 2 50 L 38 94 L 38 72 L 98 72 Z",
  upArrow: "M 28 98 L 28 38 L 6 38 L 50 2 L 94 38 L 72 38 L 72 98 Z",
  downArrow: "M 28 2 L 28 62 L 6 62 L 50 98 L 94 62 L 72 62 L 72 2 Z",
  leftRightArrow: "M 2 50 L 26 16 L 26 34 L 74 34 L 74 16 L 98 50 L 74 84 L 74 66 L 26 66 L 26 84 Z",
  upDownArrow: "M 50 2 L 84 26 L 66 26 L 66 74 L 84 74 L 50 98 L 16 74 L 34 74 L 34 26 L 16 26 Z",
  plus: "M 34 2 L 66 2 L 66 34 L 98 34 L 98 66 L 66 66 L 66 98 L 34 98 L 34 66 L 2 66 L 2 34 L 34 34 Z",
  star4: "M 50 2 L 63 37 L 98 50 L 63 63 L 50 98 L 37 63 L 2 50 L 37 37 Z",
  star5: "M 50 2 L 63 36 L 98 38 L 70 60 L 80 96 L 50 75 L 20 96 L 30 60 L 2 38 L 37 36 Z",
  star6: "M 50 2 L 62 28 L 92 26 L 75 50 L 92 74 L 62 72 L 50 98 L 38 72 L 8 74 L 25 50 L 8 26 L 38 28 Z",
};

function isSafeLink(href: string | undefined): href is string {
  return typeof href === "string" && /^(?:https?:\/\/|mailto:)/i.test(href) && URL.canParse(href);
}

function gradientDirection(fill: Extract<PptFill, { kind: "gradient" }>, width: number, height: number) {
  const radians = fill.angle * Math.PI / 180;
  return {
    x: Math.cos(radians) * (fill.scaled ? width : 1),
    y: Math.sin(radians) * (fill.scaled ? height : 1),
  };
}

function getFillCss(
  fill: PptFill | null,
  media: Record<string, string>,
  width: number,
  height: number,
): CSSProperties {
  if (!fill || fill.kind === "none") return {};
  if (fill.kind === "solid") {
    return { backgroundColor: fill.color };
  }
  if (fill.kind === "gradient" && fill.stops.length > 0) {
    const stops = fill.stops.map((s) => `${s.color} ${s.position * 100}%`).join(", ");
    if (fill.radial) {
      return { backgroundImage: `radial-gradient(circle, ${stops})` };
    }
    const { x, y } = gradientDirection(fill, width, height);
    const cssAngle = 90 + Math.atan2(y, x) * 180 / Math.PI;
    return { backgroundImage: `linear-gradient(${cssAngle}deg, ${stops})` };
  }
  if (fill.kind === "image" && Object.hasOwn(media, fill.mediaId)) {
    return {
      backgroundImage: `url("${media[fill.mediaId]}")`,
      backgroundSize: fill.stretch === false ? "contain" : "cover",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
    };
  }
  return {};
}

function strokeToBorderCss(stroke: PptStroke | null | undefined): string | undefined {
  if (!stroke || stroke.width <= 0) return undefined;
  const style =
    stroke.dash === "dot"
      ? "dotted"
      : stroke.dash === "dash" || stroke.dash === "dashDot"
        ? "dashed"
        : "solid";
  return `${Math.max(0.75, stroke.width)}px ${style} ${stroke.color}`;
}

function strokeDashArray(stroke: PptStroke | null | undefined): string | undefined {
  if (!stroke?.dash || stroke.dash === "solid") return undefined;
  const w = Math.max(1, stroke.width);
  if (stroke.dash === "dot") return `${w} ${w * 2}`;
  if (stroke.dash === "dashDot") return `${w * 4} ${w * 2} ${w} ${w * 2}`;
  return `${w * 4} ${w * 2.5}`;
}

function getRotationTransform(bounds: PptBounds, includeFlips: boolean): string | undefined {
  const parts: string[] = [];
  if (bounds.rotation) parts.push(`rotate(${bounds.rotation}deg)`);
  if (includeFlips) {
    if (bounds.flipH) parts.push("scaleX(-1)");
    if (bounds.flipV) parts.push("scaleY(-1)");
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function renderRun(run: PptTextRun, key: number, wrap: boolean) {
  const textDecorations: string[] = [];
  if (run.underline) textDecorations.push("underline");
  if (run.strikethrough) textDecorations.push("line-through");

  const style: CSSProperties = {
    fontSize: run.fontSize ? `${run.fontSize}px` : "16px",
    fontFamily: run.fontFamily ? `${run.fontFamily.map((name) => JSON.stringify(name)).join(", ")}, ${DEFAULT_FONT_STACK}` : DEFAULT_FONT_STACK,
    fontWeight: run.bold ? 700 : 400,
    fontStyle: run.italic ? "italic" : "normal",
    textDecoration: textDecorations.length > 0 ? textDecorations.join(" ") : undefined,
    color: run.color ?? "#1e293b",
    backgroundColor: run.highlight,
    whiteSpace: wrap ? "pre-wrap" : "pre",
    overflowWrap: "break-word",
  };

  if (isSafeLink(run.link)) {
    return (
      <a
        key={key}
        href={run.link}
        target="_blank"
        rel="noopener noreferrer"
        style={{
          ...style,
          color: run.color ?? "#2563eb",
          textDecoration: textDecorations.length > 0 ? textDecorations.join(" ") : "underline",
        }}
      >
        {run.text}
      </a>
    );
  }

  return (
    <span key={key} style={style}>
      {run.text}
    </span>
  );
}

function SlideTextBody({ textBody }: { textBody: PptTextBody }) {
  const justifyContent =
    textBody.verticalAlign === "middle"
      ? "center"
      : textBody.verticalAlign === "bottom"
        ? "flex-end"
        : "flex-start";

  return (
    <div
      style={{
        position: "relative",
        zIndex: 1,
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent,
        paddingTop: textBody.paddingTop ?? 5,
        paddingRight: textBody.paddingRight ?? 8,
        paddingBottom: textBody.paddingBottom ?? 5,
        paddingLeft: textBody.paddingLeft ?? 8,
        whiteSpace: textBody.wrap === false ? "nowrap" : "normal",
        overflow: "visible",
      }}
    >
      {textBody.paragraphs.map((para: PptParagraph, idx: number) => {
        const firstRun = para.runs[0];
        const hasText = para.runs.some((r) => r.text.length > 0);
        const marginLeft = para.marginLeft ?? 0;
        const textIndent = para.indent ?? 0;
        const lineHeight =
          para.lineHeight != null
            ? para.lineHeight <= 4
              ? para.lineHeight
              : `${para.lineHeight}px`
            : 1.28;

        return (
          <div
            key={idx}
            style={{
              textAlign: para.align ?? "left",
              marginTop: para.spaceBefore ?? 0,
              marginBottom: para.spaceAfter ?? 0,
              paddingLeft: Math.max(0, marginLeft),
              textIndent: Math.max(-marginLeft, textIndent),
              lineHeight,
              minHeight: hasText ? undefined : "0.85em",
            }}
          >
            {para.bullet ? (
              <span
                aria-hidden="true"
                style={{
                  marginRight: "0.35em",
                  fontSize: firstRun?.fontSize ? `${firstRun.fontSize}px` : "16px",
                  color: firstRun?.color ?? "#1e293b",
                  fontWeight: firstRun?.bold ? 700 : 400,
                }}
              >
                {para.bullet}
              </span>
            ) : null}
            {para.runs.length > 0 ? para.runs.map((run, rIdx) => renderRun(run, rIdx, textBody.wrap !== false)) : "\u00A0"}
          </div>
        );
      })}
    </div>
  );
}

function SvgFillDefs({ id, fill, bounds, viewWidth, viewHeight }: {
  id: string;
  fill: PptFill | null;
  bounds: PptBounds;
  viewWidth: number;
  viewHeight: number;
}) {
  const media = useContext(SlideMedia);
  if (!fill || fill.kind === "none" || fill.kind === "solid") return null;
  if (fill.kind === "gradient" && fill.stops.length > 0) {
    if (fill.radial) {
      return (
        <radialGradient id={id} cx="50%" cy="50%" r="55%">
          {fill.stops.map((s, idx) => (
            <stop key={idx} offset={s.position} stopColor={s.color} />
          ))}
        </radialGradient>
      );
    }
    const direction = gradientDirection(fill, bounds.width, bounds.height);
    // Express the physical gradient in the coordinates of the SVG viewBox.
    const x = direction.x * bounds.width / viewWidth;
    const y = direction.y * bounds.height / viewHeight;
    const t = (Math.abs(x) * viewWidth + Math.abs(y) * viewHeight) / (2 * (x * x + y * y) || 1);
    const centerX = viewWidth / 2;
    const centerY = viewHeight / 2;
    return (
      <linearGradient id={id} gradientUnits="userSpaceOnUse"
        x1={centerX - x * t} y1={centerY - y * t} x2={centerX + x * t} y2={centerY + y * t}>
        {fill.stops.map((s, idx) => (
          <stop key={idx} offset={s.position} stopColor={s.color} />
        ))}
      </linearGradient>
    );
  }
  if (fill.kind === "image" && Object.hasOwn(media, fill.mediaId)) {
    return (
      <pattern id={id} width="1" height="1" patternContentUnits="objectBoundingBox">
        <image
          href={media[fill.mediaId]}
          width="1"
          height="1"
          preserveAspectRatio={fill.stretch === false ? "xMidYMid meet" : "xMidYMid slice"}
        />
      </pattern>
    );
  }
  return null;
}

function ShapeView({ el }: { el: PptShapeElement }) {
  const gradId = useId();
  const media = useContext(SlideMedia);
  const presetPath = Object.hasOwn(PRESET_SVG_PATHS, el.geometry) ? PRESET_SVG_PATHS[el.geometry] : undefined;
  const isLine = el.geometry === "line" || el.geometry === "straightConnector1";
  const isVector = Boolean(el.customPath || presetPath || isLine);

  const flipTransform =
    el.flipH || el.flipV
      ? [el.flipH ? "scaleX(-1)" : "", el.flipV ? "scaleY(-1)" : ""].filter(Boolean).join(" ")
      : undefined;

  if (isLine) {
    const stroke = el.stroke ?? { color: "#64748b", width: 1.5 };
    const x1 = el.flipH ? el.width : 0;
    const x2 = el.flipH ? 0 : el.width;
    const y1 = el.flipV ? el.height : 0;
    const y2 = el.flipV ? 0 : el.height;
    return (
      <svg
        width={Math.max(el.width, 2)}
        height={Math.max(el.height, 2)}
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          overflow: "visible",
          pointerEvents: "none",
          transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
        }}
      >
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={stroke.color}
          strokeWidth={Math.max(1, stroke.width)}
          strokeDasharray={strokeDashArray(stroke)}
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (isVector) {
    const svgFill =
      !el.fill || el.fill.kind === "none"
        ? "none"
        : el.fill.kind === "solid"
          ? el.fill.color
          : `url(#${gradId})`;
    const viewW = el.customPath ? el.customPath.viewWidth : 100;
    const viewH = el.customPath ? el.customPath.viewHeight : 100;
    const pathData = el.customPath ? el.customPath.d : presetPath!;

    return (
      <div
        style={{
          position: "absolute",
          left: el.x,
          top: el.y,
          width: el.width,
          height: el.height,
          transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
          filter: el.shadow ? "drop-shadow(0 3px 6px rgba(15, 23, 42, 0.18))" : undefined,
        }}
      >
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${viewW} ${viewH}`}
          preserveAspectRatio="none"
          style={{
            position: "absolute",
            inset: 0,
            overflow: "visible",
            transform: flipTransform,
            pointerEvents: "none",
          }}
        >
          <defs>
            <SvgFillDefs id={gradId} fill={el.fill} bounds={el} viewWidth={viewW} viewHeight={viewH} />
          </defs>
          <path
            d={pathData}
            fill={svgFill}
            stroke={el.stroke?.color ?? "none"}
            strokeWidth={el.stroke ? Math.max(1, el.stroke.width) : 0}
            strokeDasharray={strokeDashArray(el.stroke)}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        </svg>
        {el.textBody ? <SlideTextBody textBody={el.textBody} /> : null}
      </div>
    );
  }

  const isEllipse = el.geometry === "ellipse" || el.geometry === "oval";
  const borderRadius = isEllipse ? "50%" : el.borderRadius ? `${el.borderRadius}px` : undefined;

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        boxSizing: "border-box",
        ...getFillCss(el.fill, media, el.width, el.height),
        border: strokeToBorderCss(el.stroke),
        borderRadius,
        boxShadow: el.shadow ? "0 4px 12px rgba(15, 23, 42, 0.14)" : undefined,
        transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
      }}
    >
      {el.textBody ? <SlideTextBody textBody={el.textBody} /> : null}
    </div>
  );
}

function ImageView({ el }: { el: PptImageElement }) {
  const media = useContext(SlideMedia);
  if (!Object.hasOwn(media, el.mediaId)) return null;
  const isEllipse = el.geometry === "ellipse" || el.geometry === "oval";
  const borderRadius = isEllipse ? "50%" : el.geometry === "roundRect" ? "10px" : undefined;

  let imgStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    display: "block",
    objectFit: "fill",
  };

  if (el.crop) {
    const visibleW = Math.max(0.01, 1 - el.crop.left - el.crop.right);
    const visibleH = Math.max(0.01, 1 - el.crop.top - el.crop.bottom);
    imgStyle = {
      position: "absolute",
      left: `${(-el.crop.left / visibleW) * 100}%`,
      top: `${(-el.crop.top / visibleH) * 100}%`,
      width: `${(1 / visibleW) * 100}%`,
      height: `${(1 / visibleH) * 100}%`,
      maxWidth: "none",
      maxHeight: "none",
      display: "block",
      objectFit: "fill",
    };
  }

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        overflow: "hidden",
        boxSizing: "border-box",
        borderRadius,
        border: strokeToBorderCss(el.stroke),
        opacity: el.opacity ?? 1,
        transform: getRotationTransform(el, true),
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={media[el.mediaId]} alt={el.alt ?? ""} draggable={false} loading="lazy" style={imgStyle} />
    </div>
  );
}

function TableView({ el }: { el: PptTableElement }) {
  const media = useContext(SlideMedia);
  const trackEdges = (sizes: number[]) => {
    const edges = [0];
    for (const size of sizes) edges.push(edges[edges.length - 1] + size);
    return edges;
  };
  const colEdges = trackEdges(el.colWidths);
  const rowEdges = trackEdges(el.rowHeights);
  const totalColWidth = colEdges[colEdges.length - 1];
  const scaleX = totalColWidth > 0 ? el.width / totalColWidth : 1;
  const totalRowHeight = rowEdges[rowEdges.length - 1];
  const scaleY = totalRowHeight > 0 ? el.height / totalRowHeight : 1;

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        overflow: "hidden",
        transform: getRotationTransform(el, true),
      }}
    >
      <table
        style={{
          width: "100%",
          height: "100%",
          borderCollapse: "collapse",
          tableLayout: "fixed",
        }}
      >
        {el.colWidths.length > 0 ? (
          <colgroup>
            {el.colWidths.map((w, idx) => (
              <col key={idx} style={{ width: `${Math.max(1, w * scaleX)}px` }} />
            ))}
          </colgroup>
        ) : null}
        <tbody>
          {el.rows.map((row, rIdx) => (
            <tr key={rIdx} style={{ height: el.rowHeights[rIdx] * scaleY }}>
              {row.map((cell, cIdx) => {
                if (cell.hidden) return null;
                const width = el.colWidths.length
                  ? (colEdges[cIdx + cell.colSpan] - colEdges[cIdx]) * scaleX : el.width * cell.colSpan / row.length;
                const height = (rowEdges[rIdx + cell.rowSpan] - rowEdges[rIdx]) * scaleY;
                return (
                  <td
                    key={cIdx}
                    colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                    rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                    style={{
                      ...getFillCss(cell.fill, media, width, height),
                      borderTop: strokeToBorderCss(cell.borderTop) ?? "1px solid rgba(148, 163, 184, 0.35)",
                      borderRight: strokeToBorderCss(cell.borderRight) ?? "1px solid rgba(148, 163, 184, 0.35)",
                      borderBottom: strokeToBorderCss(cell.borderBottom) ?? "1px solid rgba(148, 163, 184, 0.35)",
                      borderLeft: strokeToBorderCss(cell.borderLeft) ?? "1px solid rgba(148, 163, 184, 0.35)",
                      padding: 0,
                      verticalAlign:
                        cell.textBody?.verticalAlign === "middle"
                          ? "middle"
                          : cell.textBody?.verticalAlign === "bottom"
                            ? "bottom"
                            : "top",
                    }}
                  >
                    {cell.textBody ? <SlideTextBody textBody={cell.textBody} /> : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConnectorView({ el }: { el: PptConnectorElement }) {
  const markerId = useId();
  const x1 = el.flipH ? el.width : 0;
  const x2 = el.flipH ? 0 : el.width;
  const y1 = el.flipV ? el.height : 0;
  const y2 = el.flipV ? 0 : el.height;

  return (
    <svg
      width={Math.max(el.width, 2)}
      height={Math.max(el.height, 2)}
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        overflow: "visible",
        pointerEvents: "none",
        transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
      }}
    >
      {(el.startArrow || el.endArrow) ? (
        <defs>
          <marker
            id={`${markerId}-end`}
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path d="M 0 1 L 8 4 L 0 7 Z" fill={el.stroke.color} />
          </marker>
          <marker
            id={`${markerId}-start`}
            markerWidth="8"
            markerHeight="8"
            refX="1"
            refY="4"
            orient="auto"
          >
            <path d="M 8 1 L 0 4 L 8 7 Z" fill={el.stroke.color} />
          </marker>
        </defs>
      ) : null}
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={el.stroke.color}
        strokeWidth={Math.max(1, el.stroke.width)}
        strokeDasharray={strokeDashArray(el.stroke)}
        strokeLinecap="round"
        markerStart={el.startArrow ? `url(#${markerId}-start)` : undefined}
        markerEnd={el.endArrow ? `url(#${markerId}-end)` : undefined}
      />
    </svg>
  );
}

function formatChartTick(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function ChartView({ el }: { el: PptChartElement }) {
  const w = Math.max(160, el.width);
  const h = Math.max(120, el.height);
  const titleHeight = el.title ? 28 : 8;
  const legendHeight = el.series.length > 1 || el.chartType === "pie" ? 24 : 8;
  const padLeft = el.chartType === "bar" ? 76 : 44;
  const padRight = 18;
  const padTop = titleHeight + 8;
  const padBottom = legendHeight + (el.chartType === "pie" ? 10 : 28);
  const plotW = Math.max(40, w - padLeft - padRight);
  const plotH = Math.max(40, h - padTop - padBottom);

  const allValues = el.series.flatMap((s) => s.values).filter((value): value is number => value !== null);
  const magnitude = allValues.reduce((max, value) => Math.max(max, Math.abs(value)), 0) || 1;
  const normalized = allValues.map((value) => value / magnitude);
  const maxVal = Math.max(0, ...normalized);
  const minVal = Math.min(0, ...normalized);
  const span = maxVal - minVal || 1;
  const ratio = (value: number) => (value / magnitude - minVal) / span;
  const tick = (fraction: number) => formatChartTick((minVal + fraction * span) * magnitude);
  const zeroX = padLeft + ratio(0) * plotW;
  const zeroY = padTop + (1 - ratio(0)) * plotH;
  const catCount = Math.max(1, el.categories.length, ...el.series.map((s) => s.values.length));
  const categories = Array.from({ length: catCount }, (_, i) => el.categories[i] ?? String(i + 1));

  return (
    <div
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.width,
        height: el.height,
        transform: getRotationTransform(el, true),
        backgroundColor: "rgba(255, 255, 255, 0.96)",
        border: "1px solid rgba(148, 163, 184, 0.35)",
        borderRadius: 6,
        boxSizing: "border-box",
        overflow: "hidden",
      }}
    >
      <svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: "block" }}>
        {el.title ? (
          <text
            x={w / 2}
            y={20}
            textAnchor="middle"
            fontSize={13}
            fontWeight={600}
            fill="#1e293b"
            fontFamily={DEFAULT_FONT_STACK}
          >
            {el.title}
          </text>
        ) : null}

        {el.chartType === "pie" ? (() => {
          const vals = (el.series[0]?.values ?? []).map((value) => Math.max(0, value ?? 0) / magnitude);
          const total = vals.reduce((acc, v) => acc + v, 0) || 1;
          const palette = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"];
          const cx = w / 2;
          const cy = padTop + plotH / 2;
          const r = Math.max(20, Math.min(plotW, plotH) * 0.44);
          let angle = -Math.PI / 2;

          return (
            <g>
              {vals.map((val, idx) => {
                const frac = val / total;
                if (frac <= 0) return null;
                const next = angle + frac * Math.PI * 2;
                const largeArc = frac > 0.5 ? 1 : 0;
                const x1 = cx + Math.cos(angle) * r;
                const y1 = cy + Math.sin(angle) * r;
                const x2 = cx + Math.cos(next) * r;
                const y2 = cy + Math.sin(next) * r;
                const d =
                  frac >= 0.9999
                    ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
                    : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
                angle = next;
                return (
                  <path
                    key={idx}
                    d={d}
                    fill={palette[idx % palette.length]}
                    stroke="#ffffff"
                    strokeWidth={1.5}
                  />
                );
              })}
              {categories.slice(0, 6).map((cat, idx) => (
                <g key={idx} transform={`translate(${16 + idx * Math.min(115, (w - 32) / Math.min(6, categories.length))}, ${h - 14})`}>
                  <rect width={8} height={8} y={-7} rx={2} fill={palette[idx % palette.length]} />
                  <text x={12} y={0} fontSize={10} fill="#475569" fontFamily={DEFAULT_FONT_STACK}>
                    {cat.slice(0, 12)}
                  </text>
                </g>
              ))}
            </g>
          );
        })() : el.chartType === "bar" ? (
          <g>
            {[0, 0.25, 0.5, 0.75, 1].map((t, idx) => {
              const x = padLeft + t * plotW;
              return (
                <g key={idx}>
                  <line x1={x} y1={padTop} x2={x} y2={padTop + plotH} stroke="#e2e8f0" strokeWidth={1} />
                  <text x={x} y={padTop + plotH + 14} textAnchor="middle" fontSize={10} fill="#64748b" fontFamily={DEFAULT_FONT_STACK}>
                    {tick(t)}
                  </text>
                </g>
              );
            })}
            {categories.map((cat, cIdx) => {
              const groupH = plotH / catCount;
              const barH = (groupH * 0.72) / Math.max(1, el.series.length);
              const groupTop = padTop + cIdx * groupH + groupH * 0.14;
              return (
                <g key={cIdx}>
                  <text
                    x={padLeft - 6}
                    y={padTop + (cIdx + 0.5) * groupH + 3}
                    textAnchor="end"
                    fontSize={10}
                    fill="#475569"
                    fontFamily={DEFAULT_FONT_STACK}
                  >
                    {cat.slice(0, 11)}
                  </text>
                  {el.series.map((s, sIdx) => {
                    const val = s.values[cIdx];
                    if (val == null) return null;
                    const x = padLeft + ratio(val) * plotW;
                    return (
                      <rect
                        key={sIdx}
                        x={Math.min(zeroX, x)}
                        y={groupTop + sIdx * barH}
                        width={Math.abs(x - zeroX)}
                        height={barH * 0.85}
                        rx={2}
                        fill={s.color}
                      />
                    );
                  })}
                </g>
              );
            })}
          </g>
        ) : (
          <g>
            {[0, 0.25, 0.5, 0.75, 1].map((t, idx) => {
              const y = padTop + plotH - t * plotH;
              return (
                <g key={idx}>
                  <line x1={padLeft} y1={y} x2={padLeft + plotW} y2={y} stroke="#e2e8f0" strokeWidth={1} />
                  <text x={padLeft - 6} y={y + 3} textAnchor="end" fontSize={10} fill="#64748b" fontFamily={DEFAULT_FONT_STACK}>
                    {tick(t)}
                  </text>
                </g>
              );
            })}
            {el.chartType === "column"
              ? categories.map((cat, cIdx) => {
                  const groupW = plotW / catCount;
                  const barW = (groupW * 0.68) / Math.max(1, el.series.length);
                  const groupLeft = padLeft + cIdx * groupW + groupW * 0.16;
                  return (
                    <g key={cIdx}>
                      {el.series.map((s, sIdx) => {
                        const val = s.values[cIdx];
                        if (val == null) return null;
                        const y = padTop + (1 - ratio(val)) * plotH;
                        return (
                          <rect
                            key={sIdx}
                            x={groupLeft + sIdx * barW}
                            y={Math.min(zeroY, y)}
                            width={barW * 0.85}
                            height={Math.abs(y - zeroY)}
                            rx={2}
                            fill={s.color}
                          />
                        );
                      })}
                      <text
                        x={padLeft + (cIdx + 0.5) * groupW}
                        y={padTop + plotH + 14}
                        textAnchor="middle"
                        fontSize={10}
                        fill="#475569"
                        fontFamily={DEFAULT_FONT_STACK}
                      >
                        {cat.slice(0, 10)}
                      </text>
                    </g>
                  );
                })
              : (
                <g>
                  {categories.map((cat, cIdx) => {
                    const x = padLeft + ((cIdx + 0.5) / catCount) * plotW;
                    return (
                      <text
                        key={cIdx}
                        x={x}
                        y={padTop + plotH + 14}
                        textAnchor="middle"
                        fontSize={10}
                        fill="#475569"
                        fontFamily={DEFAULT_FONT_STACK}
                      >
                        {cat.slice(0, 10)}
                      </text>
                    );
                  })}
                  {el.series.map((s, sIdx) => {
                    const pts = s.values.map((val, cIdx) => {
                      if (val === null) return null;
                      const x = padLeft + ((cIdx + 0.5) / catCount) * plotW;
                      const y = padTop + (1 - ratio(val)) * plotH;
                      return { x, y };
                    });
                    const lineParts: string[] = [];
                    const areaParts: string[] = [];
                    let firstX = 0;
                    pts.forEach((point, index) => {
                      if (!point) return;
                      const isStart = !pts[index - 1];
                      if (isStart) firstX = point.x;
                      const coord = `${point.x} ${point.y}`;
                      lineParts.push(`${isStart ? "M" : "L"} ${coord}`);
                      areaParts.push(isStart ? `M ${point.x} ${zeroY} L ${coord}` : `L ${coord}`);
                      if (!pts[index + 1]) areaParts.push(`L ${point.x} ${zeroY} L ${firstX} ${zeroY} Z`);
                    });
                    return (
                      <g key={sIdx}>
                        {el.chartType === "area" ? <path d={areaParts.join(" ")} fill={s.color} fillOpacity={0.2} /> : null}
                        <path d={lineParts.join(" ")} fill="none" stroke={s.color} strokeWidth={2.2} strokeLinejoin="round" />
                        {pts.map((p, idx) => p && (
                          <circle key={idx} cx={p.x} cy={p.y} r={3} fill="#ffffff" stroke={s.color} strokeWidth={2} />
                        ))}
                      </g>
                    );
                  })}
                </g>
              )}
            {el.series.length > 1 ? (
              <g>
                {el.series.slice(0, 6).map((s, idx) => (
                  <g key={idx} transform={`translate(${padLeft + idx * Math.min(115, plotW / Math.min(6, el.series.length))}, ${h - 10})`}>
                    <rect width={8} height={8} y={-7} rx={2} fill={s.color} />
                    <text x={12} y={0} fontSize={10} fill="#475569" fontFamily={DEFAULT_FONT_STACK}>
                      {s.name.slice(0, 12)}
                    </text>
                  </g>
                ))}
              </g>
            ) : null}
          </g>
        )}
      </svg>
    </div>
  );
}

function GroupView({ el }: { el: PptGroupElement }) {
  return (
    <div style={{
      position: "absolute", left: el.x, top: el.y, width: el.width, height: el.height,
      transform: getRotationTransform(el, true),
    }}>
      <div style={{
        width: el.childWidth, height: el.childHeight, position: "relative",
        transformOrigin: "top left",
        transform: `scale(${el.width / el.childWidth}, ${el.height / el.childHeight}) translate(${-el.childX}px, ${-el.childY}px)`,
      }}>
        {el.elements.map((child, index) => <SlideElementView key={index} el={child} />)}
      </div>
    </div>
  );
}

function SlideElementView({ el }: { el: PptSlideElement }) {
  switch (el.kind) {
    case "shape":
      return <ShapeView el={el} />;
    case "group":
      return <GroupView el={el} />;
    case "image":
      return <ImageView el={el} />;
    case "table":
      return <TableView el={el} />;
    case "connector":
      return <ConnectorView el={el} />;
    case "chart":
      return <ChartView el={el} />;
  }
}

export interface PptxSlideCanvasProps {
  slide: PptSlide;
  media: Record<string, string>;
  slideWidth: number;
  slideHeight: number;
  scale: number;
  emptyLabel: string;
}

export const PptxSlideCanvas = memo(function PptxSlideCanvas({
  slide,
  media,
  slideWidth,
  slideHeight,
  scale,
  emptyLabel,
}: PptxSlideCanvasProps) {
  const scaledWidth = Math.max(1, Math.round(slideWidth * scale));
  const scaledHeight = Math.max(1, Math.round(slideHeight * scale));

  return (
    <div
      data-ppt-slide-frame={slide.index}
      style={{
        width: scaledWidth,
        height: scaledHeight,
        position: "relative",
        overflow: "hidden",
        flexShrink: 0,
      }}
    >
      <div
        data-ppt-slide-canvas={slide.index}
        style={{
          width: slideWidth,
          height: slideHeight,
          position: "relative",
          overflow: "hidden",
          backgroundColor: "#ffffff",
          ...getFillCss(slide.background, media, slideWidth, slideHeight),
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          color: "#1e293b",
          fontFamily: DEFAULT_FONT_STACK,
        }}
      >
        {slide.elements.length === 0 ? (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#94a3b8",
              fontSize: 20,
            }}
          >
            {emptyLabel}
          </div>
        ) : (
          <SlideMedia.Provider value={media}>
            {slide.elements.map((el, idx) => <SlideElementView key={idx} el={el} />)}
          </SlideMedia.Provider>
        )}
      </div>
    </div>
  );
});
