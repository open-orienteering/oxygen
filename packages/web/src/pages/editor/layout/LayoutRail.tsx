/**
 * Layout mode's tool rail (docs/course-layout.md §3; 08 §5.2 "in Layout
 * mode: frame, header, text, image, description block, whiteout"): `V`
 * select / move (the frame is selected with it), `H` header, `T` text, `I`
 * image (the graphics library opens as a section of the panel, `GraphicsSection`,
 * K3; a picked graphic arms the click), `D` description block, `W`
 * white-out, `L` line, `R` rectangle, `P` polygon,
 * the 1 mm grid toggle. The page owns the keyboard.
 */

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { GraphicPicker } from "../../../components/GraphicPicker";
import { InspectorSection } from "../Inspector";
import { LAYOUT_KEYS, type LayoutTool, type PlaceKind } from "./bindings";

const LABEL: Record<PlaceKind | "select", string> = {
  select: "toolSelect", header: "layoutToolHeader", text: "layoutToolText", image: "layoutToolImage", description: "layoutToolDescription",
  whiteout: "layoutToolWhiteout", line: "layoutToolLine", rectangle: "layoutToolRectangle", path: "layoutToolPath",
};

const BTN = "w-8 h-8 rounded-md text-xs font-semibold flex items-center justify-center";

export function LayoutRail(p: {
  tool: LayoutTool;
  onTool: (what: PlaceKind | "select") => void;
  /** `I` has a library to pick from (an event is open). */
  imageEnabled: boolean;
  /** Template scope only: sheet scope edits its own objects too, so every tool is enabled. */
  snapping: boolean;
  onSnapping: () => void;
  /** An old class row (K14): nothing is placed or moved on its page, so every tool is off. */
  disabled?: boolean;
}) {
  const { t } = useTranslation("editor");
  const active = p.tool.kind === "select" ? "select" : p.tool.kind === "draw" ? "path" : p.tool.what;
  return (
    <div data-testid="editor-layout-rail" role="toolbar" aria-orientation="vertical" aria-label={t("layoutRail")}
      className="relative shrink-0 flex flex-col gap-1 bg-white border-r border-slate-200 p-1 min-h-0 overflow-y-auto">
      {Object.entries(LAYOUT_KEYS).map(([key, what]) => {
        const label = t(LABEL[what] as "toolSelect");
        const disabled = !!p.disabled || (what === "image" && !p.imageEnabled);
        return (
          <button key={key} type="button" data-testid={`editor-layout-tool-${key}`} aria-pressed={active === what} disabled={disabled}
            title={label} aria-label={label} onClick={() => p.onTool(what)}
            className={`${BTN} ${active === what ? "bg-purple-100 text-purple-700" : "text-slate-600 hover:bg-slate-100"} disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer`}>
            {key}
          </button>
        );
      })}
      <div className="h-px bg-slate-200 my-0.5" />
      <button type="button" data-testid="editor-snapping" aria-pressed={p.snapping} title={t("layoutGrid")} aria-label={t("layoutGrid")} onClick={p.onSnapping} disabled={!!p.disabled}
        className={`${BTN} ${p.snapping ? "bg-purple-100 text-purple-700" : "text-slate-500 hover:bg-slate-100"} disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer`}>
        <svg viewBox="0 0 16 16" className="w-4 h-4" aria-hidden><path d="M2 5h12M2 11h12M5 2v12M11 2v12" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
      </button>
    </div>
  );
}

/**
 * `I`'s graphics library (J8; K3, docs/course-layout.md §2 "Inspector"): a section of the panel while the tool is
 * armed, first in it and scrolled into sight when it appears. Upload, delete and *Place* are the picker's; a placed
 * pick arms the click on the page. Nothing opens over the page.
 */
export function GraphicsSection(p: { nameId: string; canEdit: boolean; armed: number | null; onPick: (graphicId: number) => void }) {
  const { t } = useTranslation("editor");
  const at = useRef<HTMLDivElement | null>(null);
  useEffect(() => { at.current?.scrollIntoView({ block: "nearest" }); }, []);
  return (
    <div ref={at} className="shrink-0 flex flex-col">
      <InspectorSection title={t("layoutGraphics")} testId="editor-layout-graphics">
        <div className="px-2.5 pb-2 max-h-[400px] overflow-y-auto">
          {p.armed === null && <p data-testid="editor-layout-image-hint" className="mb-1.5 text-[11px] text-slate-500">{t("imagePickFirst")}</p>}
          <GraphicPicker nameId={p.nameId} active={p.armed} onPick={p.onPick} canEdit={p.canEdit} testIdPrefix="editor-layout-graphic" />
        </div>
      </InspectorSection>
    </div>
  );
}
