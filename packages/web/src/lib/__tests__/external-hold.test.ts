/** The hold that keeps others' changes out while someone edits (docs/course-editor.md §11). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireExternalHold, holdDuringGestures, isExternalHeld } from "../external-hold";

describe("acquireExternalHold", () => {
  it("holds until the last release, and a release twice counts once", () => {
    const a = acquireExternalHold(), b = acquireExternalHold();
    a(); a();
    expect(isExternalHeld()).toBe(true);
    b();
    expect(isExternalHeld()).toBe(false);
  });
});

describe("holdDuringGestures", () => {
  let win: EventTarget & { setTimeout: typeof setTimeout };
  let stop: () => void;
  const doc = { activeElement: null as unknown };
  const field = (tagName = "INPUT") => ({ tagName, isConnected: true, isContentEditable: false, ownerDocument: doc });
  /** An event as the window's capture listener sees it. */
  const send = (type: string, over: Record<string, unknown> = {}) => {
    const e = new Event(type);
    for (const [k, value] of Object.entries(over)) Object.defineProperty(e, k, { value });
    win.dispatchEvent(e);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    win = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval });
    stop = holdDuringGestures(win as unknown as Window);
  });
  afterEach(() => {
    stop();
    expect(isExternalHeld()).toBe(false);
    vi.useRealTimers();
  });

  it("holds from pointerdown until after the pointerup's own handlers, for every pointer", () => {
    send("pointerdown", { pointerId: 1 });
    send("pointerdown", { pointerId: 2 });
    send("pointerup", { pointerId: 1 });
    vi.advanceTimersByTime(0);
    expect(isExternalHeld()).toBe(true);
    send("pointercancel", { pointerId: 2 });
    expect(isExternalHeld()).toBe(true);
    vi.advanceTimersByTime(0);
    expect(isExternalHeld()).toBe(false);
  });

  it("a press right after a release keeps its own hold", () => {
    send("pointerdown", { pointerId: 1 });
    send("pointerup", { pointerId: 1 });
    send("pointerdown", { pointerId: 1 });
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(true);
  });

  it("a window that loses focus mid-press lets go", () => {
    send("pointerdown", { pointerId: 1 });
    send("blur");
    expect(isExternalHeld()).toBe(false);
  });

  it("a dragged row holds after its pointer is cancelled, until the drop", () => {
    send("pointerdown", { pointerId: 1 });
    send("dragstart");
    send("pointercancel", { pointerId: 1 });
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(true);
    send("dragend");
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(false);
  });

  it.each([["focusout", {}], ["change", {}], ["keydown", { key: "Enter" }]])("holds from the first typed character to %s", (type, over) => {
    const el = field();
    doc.activeElement = el;
    send("focusin", { target: el });
    expect(isExternalHeld()).toBe(false);
    send("input", { target: el });
    send("input", { target: el });
    vi.advanceTimersByTime(5_000);
    expect(isExternalHeld()).toBe(true);
    send(type, { target: el, ...over });
    vi.advanceTimersByTime(0);
    expect(isExternalHeld()).toBe(false);
  });

  it("Enter in a text area is a new line, not the end", () => {
    const el = field("TEXTAREA");
    doc.activeElement = el;
    send("input", { target: el });
    send("keydown", { target: el, key: "Enter" });
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(true);
  });

  it("a field that leaves the page while typed in lets go by itself", () => {
    const el = field();
    doc.activeElement = el;
    send("input", { target: el });
    el.isConnected = false;
    vi.advanceTimersByTime(1_000);
    expect(isExternalHeld()).toBe(false);
  });
});
