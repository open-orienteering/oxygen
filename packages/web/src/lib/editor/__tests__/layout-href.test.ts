import { describe, expect, it } from "vitest";
import { layoutEditorHref, retiredPageHref, templateEditHref } from "../layout-href";
import { parseEditorUrl } from "../url";

// The Courses page's *Edit layout* is this link (docs/course-layout.md §4);
// the Maps and Map templates pages redirect (E-pages).
describe("layoutEditorHref", () => {
  it("opens a sheet in Layout mode with its course", () => {
    expect(layoutEditorHref("my-event", { sheet: 7 }, 3)).toBe("/my-event/course-editor?course=3&mode=layout&sheet=7");
  });

  it("omits a null course (the all-controls sheet) and encodes the event name", () => {
    expect(layoutEditorHref("vår cup/1", { sheet: 1 }, null)).toBe("/v%C3%A5r%20cup%2F1/course-editor?mode=layout&sheet=1");
  });
});

describe("retiredPageHref (E-pages: /maps and /map-templates redirect)", () => {
  it("/maps goes to the Courses page with its query (?course= opens the course)", () => {
    expect(retiredPageHref("my-event", "maps", "?course=4")).toBe("/my-event/courses?course=4");
    expect(retiredPageHref("my-event", "maps", "")).toBe("/my-event/courses");
  });

  it("/map-templates goes to Layout mode; a ?template= is dropped (K7a: a template is not opened there)", () => {
    expect(retiredPageHref("my-event", "map-templates", "?template=2")).toBe("/my-event/course-editor?mode=layout");
    expect(retiredPageHref("my-event", "map-templates", "")).toBe("/my-event/course-editor?mode=layout");
    expect(retiredPageHref("my-event", "map-templates", "?template=x")).toBe("/my-event/course-editor?mode=layout");
  });
});

describe("templateEditHref (K10b)", () => {
  it("opens Layout mode on the event with the template's edit session, and the editor reads it back", () => {
    const id = "018f0000-0000-7000-8000-00000000abcd";
    const href = templateEditHref("vår cup/1", id);
    expect(href).toBe(`/v%C3%A5r%20cup%2F1/course-editor?mode=layout&editTemplate=${id}`);
    expect(parseEditorUrl(href.split("?")[1]!)).toMatchObject({ mode: "layout", editTemplate: id, course: null, layout: null, invalid: [] });
  });
});
