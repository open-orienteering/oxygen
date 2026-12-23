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
  const field = (tagName = "INPUT") => ({ tagName, type: "text", isConnected: true, isContentEditable: false, ownerDocument: doc });
  /** An event as the window's capture listener sees it. */
  const send = (type: string, over: Record<string, unknown> = {}) => {
    const e = new Event(type);
    if (type === "pointerdown" && !("button" in over)) over = { ...over, button: 0 };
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

  it("another button than the main one holds nothing", () => {
    send("pointerdown", { pointerId: 1, button: 2 });
    expect(isExternalHeld()).toBe(false);
  });

  it("a mouse that comes back with no button down has let go", () => {
    send("pointerdown", { pointerId: 1 });
    send("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 1 });
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(true);
    send("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 0 });
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(false);
  });

  it("holds from the first typed character until the field is left, Enter and `change` or not", () => {
    const el = field();
    doc.activeElement = el;
    send("focusin", { target: el });
    expect(isExternalHeld()).toBe(false);
    send("input", { target: el });
    send("keydown", { target: el, key: "Enter" });
    send("change", { target: el });
    vi.advanceTimersByTime(5_000);
    expect(isExternalHeld()).toBe(true);
    send("focusout", { target: el });
    expect(isExternalHeld()).toBe(true);
    vi.advanceTimersByTime(0);
    expect(isExternalHeld()).toBe(false);
  });

  it("leaving one field for the next keeps the next one's hold", () => {
    const a = field(), b = field();
    doc.activeElement = a;
    send("input", { target: a });
    send("focusout", { target: a });
    doc.activeElement = b;
    send("input", { target: b });
    vi.advanceTimersByTime(10);
    expect(isExternalHeld()).toBe(true);
  });

  it.each(["checkbox", "range"])("a %s is no typing", (type) => {
    send("input", { target: { ...field(), type } });
    expect(isExternalHeld()).toBe(false);
  });

  it("a field that leaves the page while typed in lets go by itself, and so does one left alone for a minute", () => {
    const el = field();
    doc.activeElement = el;
    send("input", { target: el });
    el.isConnected = false;
    vi.advanceTimersByTime(1_000);
    expect(isExternalHeld()).toBe(false);

    const idle = field();
    doc.activeElement = idle;
    send("input", { target: idle });
    vi.advanceTimersByTime(50_000);
    send("input", { target: idle });
    vi.advanceTimersByTime(50_000);
    expect(isExternalHeld()).toBe(true);
    vi.advanceTimersByTime(12_000);
    expect(isExternalHeld()).toBe(false);
  });
});
