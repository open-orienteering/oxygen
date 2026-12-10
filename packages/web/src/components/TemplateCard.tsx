/**
 * A page template's card (docs/course-layout.md §9 "In Layout mode"; Q15; slice K row K9a): the template's
 * furniture on blank paper at the paper's aspect, as an SVG of `cardShapesOf`. No course, no map, no GL: a list
 * of cards is cheap. Outside the editor so that the club's library page can show the same cards (K10).
 *
 * `imageUrl` gives a picture's thumbnail; without one (or for a graphic it does not know) the image is a
 * crossed box.
 */

import { useMemo } from "react";
import type { PageTemplate } from "@oxygen/shared";
import { cardShapesOf, type CardShape } from "../lib/template-card";

const rotated = (deg: number, cx: number, cy: number) => (deg ? `rotate(${deg} ${cx} ${cy})` : undefined);
const dash = (on: boolean, width: number) => (on ? `${Math.max(1.5, width * 4)} ${Math.max(1, width * 3)}` : undefined);

function Shape({ s, imageUrl }: { s: CardShape; imageUrl?: (graphicId: number) => string | null }) {
  switch (s.kind) {
    case "frame":
      return <rect x={s.x} y={s.y} width={s.width} height={s.height} fill="#f1f5f9" stroke="#94a3b8" strokeWidth={0.6} data-shape="frame" />;
    case "block": {
      const rows = Math.round(s.height / s.cell);
      return (
        <g data-shape="block">
          <rect x={s.x} y={s.y} width={s.width} height={s.height} fill="#ffffff" stroke="#475569" strokeWidth={0.5} />
          {Array.from({ length: rows - 1 }, (_, i) => (
            <line key={i} x1={s.x} x2={s.x + s.width} y1={s.y + (i + 1) * s.cell} y2={s.y + (i + 1) * s.cell} stroke="#94a3b8" strokeWidth={0.25} />
          ))}
        </g>
      );
    }
    case "rect":
      return (
        <rect x={s.x} y={s.y} width={s.width} height={s.height} fill={s.fill ?? "none"} stroke={s.stroke ?? "none"} strokeWidth={s.strokeWidth}
          strokeDasharray={dash(s.dashed, s.strokeWidth)} transform={rotated(s.rotationDeg, s.x + s.width / 2, s.y + s.height / 2)} data-shape="rect" />
      );
    case "line":
      return <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.stroke} strokeWidth={s.strokeWidth} strokeDasharray={dash(s.dashed, s.strokeWidth)} data-shape="line" />;
    case "path":
      return <path d={s.d} fill={s.fill ?? "none"} stroke={s.stroke ?? "none"} strokeWidth={s.strokeWidth} strokeDasharray={dash(s.dashed, s.strokeWidth)} data-shape="path" />;
    case "text":
      return (
        <text x={s.x} y={s.y} fontSize={s.size} fill={s.color} textAnchor={s.anchor} fontFamily="sans-serif" transform={rotated(s.rotationDeg, s.x, s.y)} data-shape="text">
          {s.text}
        </text>
      );
    case "image": {
      const href = imageUrl?.(s.graphicId) ?? null;
      const turn = rotated(s.rotationDeg, s.x + s.width / 2, s.y + s.height / 2);
      if (href) return <image href={href} x={s.x} y={s.y} width={s.width} height={s.height} preserveAspectRatio="xMidYMid meet" transform={turn} data-shape="image" />;
      return (
        <g transform={turn} data-shape="image">
          <rect x={s.x} y={s.y} width={s.width} height={s.height} fill="#e2e8f0" stroke="#94a3b8" strokeWidth={0.35} />
          <line x1={s.x} y1={s.y} x2={s.x + s.width} y2={s.y + s.height} stroke="#94a3b8" strokeWidth={0.35} />
          <line x1={s.x + s.width} y1={s.y} x2={s.x} y2={s.y + s.height} stroke="#94a3b8" strokeWidth={0.35} />
        </g>
      );
    }
  }
}

export function TemplateCard(p: { template: PageTemplate; imageUrl?: (graphicId: number) => string | null; className?: string }) {
  const card = useMemo(() => cardShapesOf(p.template), [p.template]);
  return (
    <svg viewBox={`0 0 ${card.width} ${card.height}`} className={p.className} role="img" aria-hidden="true" preserveAspectRatio="xMidYMid meet"
      style={{ aspectRatio: `${card.width} / ${card.height}`, background: "#ffffff" }} data-more={card.more || undefined}>
      {card.shapes.map((s, i) => (
        <Shape key={i} s={s} imageUrl={p.imageUrl} />
      ))}
    </svg>
  );
}
