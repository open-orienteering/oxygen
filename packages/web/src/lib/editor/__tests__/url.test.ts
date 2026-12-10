import { describe, expect, it, vi } from "vitest";
import { checkInbound, editorSearchFor, fetchIfIdle, parseEditorUrl, type EditorUrlState } from "../url";

// The editor's URL (docs/course-editor.md §1 "URL"; F31).
const BASE: EditorUrlState = { course: null, mode: null, view: "course", variantKey: null, layout: null, editTemplate: null };
const state = (s: Partial<EditorUrlState>): EditorUrlState => ({ ...BASE, ...s });
const strip = ({ control: _c, invalid: _i, layoutAllControls: _a, ...rest }: ReturnType<typeof parseEditorUrl>): EditorUrlState => rest;

describe("editorSearchFor", () => {
  it("omits every default: no course, Course mode, Course view", () => {
    expect(editorSearchFor(BASE)).toBe("");
    expect(editorSearchFor(state({ mode: "course" }))).toBe("");
  });

  it("writes the params in a fixed order", () => {
    expect(editorSearchFor(state({ course: 3, mode: "layout", layout: { sheet: 7 } }))).toBe("course=3&mode=layout&sheet=7");
    expect(editorSearchFor(state({ course: 3, view: "variant", variantKey: "AC" }))).toBe("course=3&view=variant&variant=AC");
    expect(editorSearchFor(state({ course: 3, view: "all-variations" }))).toBe("course=3&view=all-variations");
    expect(editorSearchFor(state({ mode: "field", view: "all" }))).toBe("mode=field&view=all");
  });

  it("writes Layout's variant (F8), and no stray variant or layout", () => {
    expect(editorSearchFor(state({ course: 1, mode: "layout", variantKey: "B", layout: { sheet: 4 } }))).toBe("course=1&mode=layout&variant=B&sheet=4");
    expect(editorSearchFor(state({ course: 1, view: "all", variantKey: "B" }))).toBe("course=1&view=all");
    expect(editorSearchFor(state({ course: 1, mode: "course", layout: { sheet: 4 } }))).toBe("course=1");
  });

  it("on a phone writes Course mode, its initial mode being Field; Field stays written", () => {
    expect(editorSearchFor(state({ mode: "course" }), undefined, { phone: true })).toBe("mode=course");
    expect(editorSearchFor(state({ mode: "field" }), undefined, { phone: true })).toBe("mode=field");
    expect(editorSearchFor(state({ mode: "field" }))).toBe("mode=field");
    // Map mode (§13, G6) is always written.
    expect(editorSearchFor(state({ course: 2, mode: "map" }))).toBe("course=2&mode=map");
    expect(parseEditorUrl("mode=map&course=2")).toMatchObject({ mode: "map", course: 2, invalid: [] });
    expect(parseEditorUrl("mode=course")).toMatchObject({ mode: "course", invalid: [] });
  });

  it("omits Layout's first variant (the F8 default), never Variant view's", () => {
    const opts = { firstVariant: "AB" };
    expect(editorSearchFor(state({ course: 1, mode: "layout", variantKey: "AB", layout: { sheet: 4 } }), undefined, opts)).toBe("course=1&mode=layout&sheet=4");
    expect(editorSearchFor(state({ course: 1, mode: "layout", variantKey: "BA", layout: { sheet: 4 } }), undefined, opts)).toBe("course=1&mode=layout&variant=BA&sheet=4");
    expect(editorSearchFor(state({ course: 1, view: "variant", variantKey: "AB" }), undefined, opts)).toBe("course=1&view=variant&variant=AB");
  });

  it("drops control and every other editor param, and keeps params it does not own", () => {
    expect(editorSearchFor(state({ course: 2 }), "control=9&mode=bogus&sheet=3&foo=bar")).toBe("course=2&foo=bar");
  });
});

describe("Layout has no view (K1, course-layout.md §2)", () => {
  it("writes neither view nor class with mode=layout; the drawn variant stays", () => {
    expect(editorSearchFor(state({ course: 3, mode: "layout", view: "all", layout: { sheet: 7 } }))).toBe("course=3&mode=layout&sheet=7");
    expect(editorSearchFor(state({ course: 3, mode: "layout", view: "variant", variantKey: "B", layout: { sheet: 7 } }))).toBe("course=3&mode=layout&variant=B&sheet=7");
    expect(editorSearchFor(state({ course: 3, mode: "layout", view: "all" }))).toBe("course=3&mode=layout");
  });

  it("an old link's mode=layout&view=all without a sheet asks for All controls", () => {
    expect(parseEditorUrl("course=3&mode=layout&view=all").layoutAllControls).toBe(true);
    expect(parseEditorUrl("mode=layout&view=all&sheet=7").layoutAllControls).toBe(false);
    // A template is no longer opened (K7a): the param is dropped and the link is the old all-controls one.
    expect(parseEditorUrl("mode=layout&view=all&template=2").layoutAllControls).toBe(true);
    expect(parseEditorUrl("course=3&view=all").layoutAllControls).toBe(false);
    expect(parseEditorUrl("course=3&mode=layout").layoutAllControls).toBe(false);
  });
});

describe("parseEditorUrl", () => {
  it("round-trips every state it writes", () => {
    const states: EditorUrlState[] = [
      BASE,
      state({ course: 3 }),
      state({ course: 3, mode: "layout", layout: { sheet: 7 } }),
      state({ course: 3, mode: "layout", variantKey: "AB", layout: { sheet: 7 } }),
      state({ course: 3, mode: "field", view: "all" }),
      state({ course: 3, view: "variant", variantKey: "AC" }),
      state({ course: 3, view: "all-variations" }),
    ];
    for (const s of states) {
      const parsed = parseEditorUrl(editorSearchFor(s));
      expect(parsed.invalid).toEqual([]);
      expect(strip(parsed)).toEqual(s);
    }
  });

  it("reads the inbound control link, which is never written back", () => {
    const p = parseEditorUrl("?control=12");
    expect(p.control).toBe(12);
    expect(p.invalid).toEqual([]);
    expect(editorSearchFor(strip(p))).toBe("");
  });

  it("reads the Courses page's links and layoutEditorHref's", () => {
    expect(strip(parseEditorUrl("course=4"))).toEqual(state({ course: 4 }));
    expect(strip(parseEditorUrl("mode=layout&sheet=7&course=3"))).toEqual(state({ course: 3, mode: "layout", layout: { sheet: 7 } }));
    expect(parseEditorUrl("mode=course").mode).toBe("course");
  });

  it("an old Class view link (K14) opens Course view of its course: `view=class` and `class` are dropped, with or without a variant", () => {
    const p = parseEditorUrl("course=3&view=class&class=5");
    expect(strip(p)).toEqual(state({ course: 3 }));
    expect(p.invalid).toEqual(["view", "class"]);
    expect(editorSearchFor(strip(p), "course=3&view=class&class=5")).toBe("course=3");
    // Class view's drawn variant is not Course view's: dropped too.
    const v = parseEditorUrl("course=3&view=class&class=5&variant=BA");
    expect(strip(v)).toEqual(state({ course: 3 }));
    expect(v.invalid).toEqual(["view", "class", "variant"]);
    // A stray class without the view is dropped the same way.
    expect(parseEditorUrl("course=3&class=5").invalid).toEqual(["class"]);
  });

  it("drops a value that is not a positive integer: course, control, sheet", () => {
    for (const bad of ["0", "-1", "abc", "1.5", "", "01", "9999999999"]) {
      const p = parseEditorUrl(`course=${bad}&control=${bad}&mode=layout&sheet=${bad}`);
      expect(p.course).toBeNull();
      expect(p.control).toBeNull();
      expect(p.layout).toBeNull();
      expect(p.invalid).toEqual(expect.arrayContaining(["course", "control", "sheet"]));
    }
  });

  it("drops an unknown mode and view", () => {
    const p = parseEditorUrl("mode=bogus&view=nope&course=2");
    expect(p.mode).toBeNull();
    expect(p.view).toBe("course");
    expect(p.course).toBe(2);
    expect(p.invalid).toEqual(["mode", "view"]);
  });

  it("drops Class view (K14) and any class, whatever the view", () => {
    expect(parseEditorUrl("view=class")).toMatchObject({ view: "course", invalid: ["view"] });
    expect(parseEditorUrl("view=all&class=3")).toMatchObject({ view: "all", invalid: ["class"] });
    expect("classSeq" in parseEditorUrl("view=all&class=3")).toBe(false);
  });

  it("drops Variant view without its key, and a key where no view or mode draws one", () => {
    expect(parseEditorUrl("view=variant")).toMatchObject({ view: "course", variantKey: null, invalid: ["view"] });
    expect(parseEditorUrl("view=variant&variant=a%20b")).toMatchObject({ view: "course", variantKey: null, invalid: ["variant", "view"] });
    expect(parseEditorUrl("variant=AC")).toMatchObject({ view: "course", variantKey: null, invalid: ["variant"] });
    expect(parseEditorUrl("view=all&variant=AC").invalid).toEqual(["variant"]);
  });

  it("drops a sheet outside Layout mode", () => {
    expect(parseEditorUrl("sheet=3")).toMatchObject({ layout: null, invalid: ["sheet"] });
  });

  it("an old template link (K7a) opens Layout mode's default: `template` is dropped wherever it is, and never written", () => {
    const p = parseEditorUrl("course=3&mode=layout&template=2");
    expect(strip(p)).toEqual(state({ course: 3, mode: "layout" }));
    expect(p.invalid).toEqual(["template"]);
    expect(editorSearchFor(strip(p), "course=3&mode=layout&template=2")).toBe("course=3&mode=layout");
    expect(parseEditorUrl("mode=field&template=3")).toMatchObject({ layout: null, invalid: ["template"] });
    expect(parseEditorUrl("mode=layout&sheet=3&template=4")).toMatchObject({ layout: { sheet: 3 }, invalid: ["template"] });
    expect(parseEditorUrl("mode=layout&template=abc").invalid).toEqual(["template"]);
  });

  it("is what the cleaned URL says: an invalid param is gone from the next write", () => {
    const p = parseEditorUrl("course=2&mode=bogus&view=class&sheet=3&control=x");
    expect(editorSearchFor(strip(p))).toBe("course=2");
  });
});

describe("editTemplate (K10b, course-layout.md §9 \"Editing a template on a map\")", () => {
  const id = "018f0000-0000-7000-8000-00000000abcd";
  const layout = { course: 4, mode: "layout" as const, view: "course" as const, variantKey: null, layout: { sheet: 9 } };

  it("is written with mode=layout only, after the sheet, and round-trips", () => {
    expect(editorSearchFor({ ...layout, editTemplate: id })).toBe(`course=4&mode=layout&sheet=9&editTemplate=${id}`);
    expect(editorSearchFor({ ...layout, layout: null, course: null, editTemplate: id })).toBe(`mode=layout&editTemplate=${id}`);
    expect(parseEditorUrl(editorSearchFor({ ...layout, editTemplate: id }))).toMatchObject({ mode: "layout", layout: { sheet: 9 }, editTemplate: id, invalid: [] });
    // Another mode writes none (the page keeps the session while the editor is open), and a phone never does.
    expect(editorSearchFor({ ...layout, mode: "course", editTemplate: id })).toBe("course=4");
    expect(editorSearchFor({ ...layout, editTemplate: id }, undefined, { phone: true })).toBe("course=4&mode=layout&sheet=9");
    expect(editorSearchFor({ ...layout, editTemplate: null })).toBe("course=4&mode=layout&sheet=9");
    expect(editorSearchFor(layout)).toBe("course=4&mode=layout&sheet=9");
  });

  it("is an owned param: one that is not a uuid, or outside Layout mode, is dropped and named; an old value is never carried over", () => {
    expect(parseEditorUrl("mode=layout&editTemplate=12")).toMatchObject({ editTemplate: null, invalid: ["editTemplate"] });
    expect(parseEditorUrl("mode=layout&editTemplate=")).toMatchObject({ editTemplate: null, invalid: ["editTemplate"] });
    expect(parseEditorUrl(`course=4&editTemplate=${id}`)).toMatchObject({ mode: null, editTemplate: null, invalid: ["editTemplate"] });
    expect(parseEditorUrl(`mode=field&editTemplate=${id}`)).toMatchObject({ editTemplate: null, invalid: ["editTemplate"] });
    expect(parseEditorUrl("mode=layout").editTemplate).toBeNull();
    expect(parseEditorUrl(`mode=layout&editTemplate=${id.toUpperCase()}`).editTemplate).toBe(id);
    expect(editorSearchFor(layout, `editTemplate=${id}&x=1`)).toBe("course=4&mode=layout&sheet=9&x=1");
  });
});

describe("checkInbound (the persisted cache)", () => {
  const q = (o: Partial<{ isFetchedAfterMount: boolean; isError: boolean; isFetching: boolean }> = {}) =>
    ({ isFetchedAfterMount: false, isError: false, isFetching: false, refetch: vi.fn(), ...o });

  it("takes a value the cache already has", () => {
    expect(checkInbound(true, q())).toBe(true);
  });

  it("rejects a miss only once the query has fetched since mount, or failed", () => {
    expect(checkInbound(false, q({ isFetchedAfterMount: true }))).toBe(false);
    expect(checkInbound(false, q({ isError: true }))).toBe(false);
  });

  it("waits on a miss while a fetch is in flight, even after one since mount (a template just created and opened)", () => {
    expect(checkInbound(false, q({ isFetchedAfterMount: true, isFetching: true }))).toBeNull();
  });

  it("waits on a miss in cached data, and fetchIfIdle fetches it once", () => {
    const idle = q();
    expect(checkInbound(false, idle)).toBeNull();
    fetchIfIdle(idle);
    expect(idle.refetch).toHaveBeenCalledTimes(1);
    const busy = q({ isFetching: true });
    fetchIfIdle(busy);
    expect(busy.refetch).not.toHaveBeenCalled();
  });
});
