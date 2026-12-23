/**
 * External-refresh hold: while someone drags, types or waits for a write, what others changed is not read in
 * (docs/course-editor.md §11). `useExternalChanges` keeps polling and applies it all once the last hold is released.
 *
 * Module scope, as `performance-mode.ts`: the editor that holds and the shell's poller share no provider.
 */

import { useEffect, useSyncExternalStore } from "react";

let count = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const cb of listeners) cb();
}

/** Take a hold. Returns its release; idempotent (safe to call more than once). */
export function acquireExternalHold(): () => void {
  count++;
  if (count === 1) notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    count--;
    if (count === 0) notify();
  };
}

export function isExternalHeld(): boolean {
  return count > 0;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Flips while anyone holds. */
export function useExternalHeld(): boolean {
  return useSyncExternalStore(subscribe, isExternalHeld, () => false);
}

/** How often a typed-in field is checked: one that left the page while focused sends no `focusout`. */
const FIELD_CHECK_MS = 1_000;

/** A field typed in and left with the focus in it holds this long after the last character, not for ever. */
const FIELD_IDLE_MS = 60_000;

/** Inputs that hold no text: a change of one is the whole edit. */
const NOT_TYPED = new Set(["checkbox", "radio", "range", "color", "file", "button", "submit", "reset"]);
const isField = (el: HTMLElement): boolean =>
  (el.tagName === "INPUT" && !NOT_TYPED.has((el as HTMLInputElement).type)) || el.tagName === "TEXTAREA" || el.isContentEditable;

/** The key of a row being dragged (HTML drag and drop, whose start cancels the pointer), beside the pointers' ids. */
const DRAG = -1;

/**
 * Hold while a pointer is down or a row is dragged, and from the first character typed into a field until it is left
 * (Enter and the native `change` say nothing: some fields commit only as they are left).
 * Listens on `win`; returns the clean-up, which releases whatever is held.
 */
export function holdDuringGestures(win: Window): () => void {
  const presses = new Map<number, symbol>();
  let releasePresses: (() => void) | null = null;
  let field: { el: HTMLElement; release: () => void; timer: number; typedAt: number } | null = null;

  const changed = () => {
    if (presses.size > 0) releasePresses ??= acquireExternalHold();
    else { releasePresses?.(); releasePresses = null; }
  };
  const press = (id: number) => { presses.set(id, Symbol()); changed(); };
  // After the event's own handlers: the drag's end sends its write (and takes its own hold) before this one goes.
  const lift = (id: number) => {
    const was = presses.get(id);
    win.setTimeout(() => { if (presses.get(id) === was) presses.delete(id); changed(); }, 0);
  };
  // The main button only: the others pan or open a menu, and a menu can take their `pointerup`.
  const down = (e: PointerEvent) => { if (e.button === 0) { presses.delete(DRAG); press(e.pointerId); } };
  const up = (e: PointerEvent) => lift(e.pointerId);
  // A mouse that moves with no button down has let go somewhere the page did not hear of.
  const move = (e: PointerEvent) => { if (e.pointerType === "mouse" && e.buttons === 0 && presses.has(e.pointerId)) lift(e.pointerId); };
  const dragStart = () => press(DRAG);
  const dragEnd = () => lift(DRAG);
  const allUp = () => { presses.clear(); changed(); };

  const leaveField = () => {
    if (!field) return;
    win.clearInterval(field.timer);
    field.release();
    field = null;
  };
  const typed = (e: Event) => {
    const el = e.target as HTMLElement;
    if (!isField(el)) return;
    if (field?.el === el) { field.typedAt = Date.now(); return; }
    leaveField();
    const timer = win.setInterval(() => {
      if (!el.isConnected || el.ownerDocument.activeElement !== el || Date.now() - (field?.typedAt ?? 0) > FIELD_IDLE_MS) leaveField();
    }, FIELD_CHECK_MS);
    field = { el, release: acquireExternalHold(), timer, typedAt: Date.now() };
  };
  // After its own handlers: a field that commits as it is left sends its write first.
  const left = (e: Event) => {
    const was = field;
    if (was && e.target === was.el) win.setTimeout(() => { if (field === was) leaveField(); }, 0);
  };

  win.addEventListener("pointerdown", down, true);
  win.addEventListener("pointerup", up, true);
  win.addEventListener("pointercancel", up, true);
  win.addEventListener("pointermove", move, true);
  win.addEventListener("dragstart", dragStart, true);
  win.addEventListener("dragend", dragEnd, true);
  win.addEventListener("blur", allUp);
  win.addEventListener("input", typed, true);
  win.addEventListener("focusout", left, true);
  return () => {
    win.removeEventListener("pointerdown", down, true);
    win.removeEventListener("pointerup", up, true);
    win.removeEventListener("pointercancel", up, true);
    win.removeEventListener("pointermove", move, true);
    win.removeEventListener("dragstart", dragStart, true);
    win.removeEventListener("dragend", dragEnd, true);
    win.removeEventListener("blur", allUp);
    win.removeEventListener("input", typed, true);
    win.removeEventListener("focusout", left, true);
    allUp();
    leaveField();
  };
}

/** The editor's hold: a gesture or a field in progress, and `busy` (a write or an undo on its way). */
export function useEditHold(busy: boolean): void {
  useEffect(() => holdDuringGestures(window), []);
  useEffect(() => (busy ? acquireExternalHold() : undefined), [busy]);
}
