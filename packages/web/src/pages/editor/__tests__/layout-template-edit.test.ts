import { describe, expect, it } from "vitest";
import type { ClubTemplateItem } from "@oxygen/shared";
import { editedTemplateOf, saveBackCheckOf, saveBackClickCounts, saveBackStepOf, sessionStateOf } from "../layout/template-edit";

// A club template's edit session (docs/course-layout.md §9 "Editing a template on a map"; K10b).
const ID = "018f0000-0000-7000-8000-00000000abcd";
const item = (over: Partial<ClubTemplateItem> = {}): ClubTemplateItem => ({
  ref: { source: "club", id: ID }, name: "Night", paper: "A4-portrait", updatedAt: "2026-12-10T08:00:00.000Z",
  template: { paper: "A4", orientation: "portrait", objects: [] } as unknown as ClubTemplateItem["template"], ...over,
});
const builtin = item({ ref: { source: "builtin", id: "a4-portrait" }, updatedAt: null });
const map = { frozen: false, hasLayout: true };

describe("the session's template", () => {
  it("is a club row of the list by its id: not a built-in, not an old row, not another template", () => {
    expect(editedTemplateOf([builtin, item()], ID)?.name).toBe("Night");
    expect(editedTemplateOf([builtin], ID)).toBeNull();
    expect(editedTemplateOf([item({ ref: { source: "legacy", id: "7" } })], ID)).toBeNull();
    expect(editedTemplateOf(undefined, ID)).toBeNull();
  });
});

describe("what the session's section offers", () => {
  const base = { id: ID, canEdit: true, venue: false as boolean | undefined, listed: [item()] as ClubTemplateItem[] | undefined, map: map as typeof map | null };

  it("Save back on a map with a layout that may be edited", () => {
    expect(sessionStateOf(base)).toBe("ready");
  });

  it("nothing for a reader, whatever else holds", () => {
    expect(sessionStateOf({ ...base, canEdit: false })).toBe("reader");
    expect(sessionStateOf({ ...base, canEdit: false, venue: true, listed: undefined, map: null })).toBe("reader");
  });

  it("nothing until the lease and the list have answered", () => {
    expect(sessionStateOf({ ...base, venue: undefined })).toBe("reading");
    expect(sessionStateOf({ ...base, listed: undefined })).toBe("reading");
  });

  it("a read that failed with nothing older to go by is said; a reader and a venue box still come first, and a read that came does not count as failed", () => {
    expect(sessionStateOf({ ...base, venue: undefined, failed: true })).toBe("unread");
    expect(sessionStateOf({ ...base, listed: undefined, failed: true })).toBe("unread");
    expect(sessionStateOf({ ...base, canEdit: false, listed: undefined, failed: true })).toBe("reader");
    expect(sessionStateOf({ ...base, venue: true, listed: undefined, failed: true })).toBe("venue");
    expect(sessionStateOf({ ...base, failed: true })).toBe("ready");
  });

  it("a venue box is said before a template that is not in its list (a box lists built-ins only)", () => {
    expect(sessionStateOf({ ...base, venue: true, listed: [builtin] })).toBe("venue");
    expect(sessionStateOf({ ...base, venue: true, listed: undefined })).toBe("venue");
  });

  it("a template that is not in the club's library is gone, whatever map is shown", () => {
    expect(sessionStateOf({ ...base, listed: [builtin] })).toBe("gone");
    expect(sessionStateOf({ ...base, listed: [], map: null })).toBe("gone");
  });

  it("no map shown asks for one; a frozen row and a map without a layout say why", () => {
    expect(sessionStateOf({ ...base, map: null })).toBe("pick");
    expect(sessionStateOf({ ...base, map: { frozen: true, hasLayout: true } })).toBe("frozen");
    expect(sessionStateOf({ ...base, map: { frozen: true, hasLayout: false } })).toBe("frozen");
    expect(sessionStateOf({ ...base, map: { frozen: false, hasLayout: false } })).toBe("noLayout");
  });
});

describe("a save back, checked against the list just read", () => {
  const base = { known: "2026-12-10T08:00:00.000Z" as string | null, listed: item() as ClubTemplateItem | null, pagePaper: "A4-portrait", loadedHere: true };

  it("is sent when nothing changed, the paper is the template's and the template was loaded onto this map", () => {
    expect(saveBackCheckOf(base)).toEqual({ confirm: [] });
  });

  it("says the template is gone when the list no longer has it", () => {
    expect(saveBackCheckOf({ ...base, listed: null })).toBe("gone");
  });

  it("asks first when the template was stored elsewhere meanwhile; a first read is not a change", () => {
    expect(saveBackCheckOf({ ...base, listed: item({ updatedAt: "2026-12-10T08:05:00.000Z" }) })).toEqual({ confirm: ["changed"] });
    expect(saveBackCheckOf({ ...base, listed: item({ name: "Renamed", updatedAt: "2026-12-10T08:05:00.000Z" }) })).toEqual({ confirm: ["changed"] });
    expect(saveBackCheckOf({ ...base, known: null })).toEqual({ confirm: [] });
  });

  it("asks first on another paper and on a map the template was not loaded onto, each named", () => {
    expect(saveBackCheckOf({ ...base, pagePaper: "A3-landscape" })).toEqual({ confirm: ["paper"] });
    expect(saveBackCheckOf({ ...base, loadedHere: false })).toEqual({ confirm: ["otherMap"] });
    expect(saveBackCheckOf({ ...base, listed: item({ updatedAt: "x" }), pagePaper: "A3-landscape", loadedHere: false })).toEqual({ confirm: ["changed", "paper", "otherMap"] });
  });
});

describe("a click on Save back", () => {
  it("counts, except the later clicks of a multi-click on an armed button: the answer is a click of its own", () => {
    expect(saveBackClickCounts({ again: false, armed: false })).toBe(true);
    expect(saveBackClickCounts({ again: false, armed: true })).toBe(true);
    // The second click of a double-click that found nothing to ask is one more save, not a confirm.
    expect(saveBackClickCounts({ again: true, armed: false })).toBe(true);
    expect(saveBackClickCounts({ again: true, armed: true })).toBe(false);
  });

  it("sends when there is nothing to ask, armed or not", () => {
    expect(saveBackStepOf({ check: { confirm: [] }, armed: null, map: 3 })).toBe("send");
    expect(saveBackStepOf({ check: { confirm: [] }, armed: { map: 3, reasons: ["changed"] }, map: 3 })).toBe("send");
  });

  it("arms with the reasons on the first click and sends on the next when they are the same", () => {
    expect(saveBackStepOf({ check: { confirm: ["changed", "otherMap"] }, armed: null, map: 3 })).toEqual({ arm: ["changed", "otherMap"] });
    expect(saveBackStepOf({ check: { confirm: ["changed", "otherMap"] }, armed: { map: 3, reasons: ["changed", "otherMap"] }, map: 3 })).toBe("send");
  });

  it("arms anew when the reasons changed since it was armed, or it was armed on another map", () => {
    expect(saveBackStepOf({ check: { confirm: ["changed", "paper"] }, armed: { map: 3, reasons: ["paper"] }, map: 3 })).toEqual({ arm: ["changed", "paper"] });
    expect(saveBackStepOf({ check: { confirm: ["paper"] }, armed: { map: 3, reasons: ["changed", "paper"] }, map: 3 })).toEqual({ arm: ["paper"] });
    expect(saveBackStepOf({ check: { confirm: ["otherMap"] }, armed: { map: 4, reasons: ["otherMap"] }, map: 3 })).toEqual({ arm: ["otherMap"] });
  });

  it("says gone whatever the button was armed with", () => {
    expect(saveBackStepOf({ check: "gone", armed: null, map: 3 })).toBe("gone");
    expect(saveBackStepOf({ check: "gone", armed: { map: 3, reasons: ["changed"] }, map: 3 })).toBe("gone");
  });
});
