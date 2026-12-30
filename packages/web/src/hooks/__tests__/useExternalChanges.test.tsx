/**
 * The hook around `lib/external-changes.ts`: what the poll answers reaches the caches, and a hold keeps it back
 * (docs/course-layer.md §7). No DOM runner here, so each render is to static markup with effects run in place and
 * the hook's one ref kept between the renders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { state, invalidated } = vi.hoisted(() => ({
  state: { data: undefined as Record<string, number | string> | undefined, held: false, ref: { current: null as unknown } },
  invalidated: [] as string[],
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return { ...actual, useEffect: (fn: () => void) => void fn(), useRef: () => state.ref };
});
vi.mock("../usePageVisible", () => ({ usePageVisible: () => true }));
vi.mock("../../lib/performance-mode", () => ({ usePerformanceSensitive: () => false }));
vi.mock("../../lib/external-hold", () => ({ useExternalHeld: () => state.held }));
vi.mock("../../lib/trpc", () => {
  const node = (name: string) => ({ invalidate: () => { invalidated.push(name); } });
  return {
    trpc: {
      useUtils: () => ({
        course: { ...node("course"), mapMetadata: node("course.mapMetadata") },
        courseMap: node("courseMap"), courseObject: node("courseObject"),
      }),
      competition: { counterState: { useQuery: () => ({ data: state.data, refetch: () => undefined }) } },
    },
  };
});

import { useExternalChanges } from "../useExternalChanges";

function Probe() {
  useExternalChanges();
  return null;
}
const render = (data?: Record<string, number | string>, held = false) => {
  state.data = data;
  state.held = held;
  invalidated.length = 0;
  renderToStaticMarkup(<Probe />);
  return [...invalidated].sort();
};

describe("useExternalChanges", () => {
  beforeEach(() => { state.ref.current = null; });

  it("reads routers and single queries again as their keys move, and nothing on the first answer", () => {
    expect(render()).toEqual([]);
    expect(render({ courseObjects: "a", mapPatch: "" })).toEqual([]);
    expect(render({ courseObjects: "b", mapPatch: "" })).toEqual(["courseMap", "courseObject"]);
    expect(render({ courseObjects: "b", mapPatch: "x" })).toEqual(["course.mapMetadata"]);
    expect(render({ courseObjects: "b", mapPatch: "x" })).toEqual([]);
  });

  it("holds back while an edit is under way and reads it all once after", () => {
    render({ courseObjects: "a", mapPatch: "" });
    expect(render({ courseObjects: "b", mapPatch: "" }, true)).toEqual([]);
    expect(render({ courseObjects: "b", mapPatch: "x" }, true)).toEqual([]);
    expect(render({ courseObjects: "b", mapPatch: "x" })).toEqual(["course.mapMetadata", "courseMap", "courseObject"]);
  });

  it("leaves a key it does not know alone", () => {
    render({ oNew: 1 });
    expect(render({ oNew: 2 })).toEqual([]);
  });
});
