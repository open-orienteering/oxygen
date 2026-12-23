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

const isField = (el: HTMLElement): boolean => el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;

/** The key of a row being dragged (HTML drag and drop, whose start cancels the pointer), beside the pointers' ids. */
const DRAG = -1;

/**
 * Hold while a pointer is down or a row is dragged, and from the first character typed into a field until it is committed or left.
 * Listens on `win`; returns the clean-up, which releases whatever is held.
 */
export function holdDuringGestures(win: Window): () => void {
  const presses = new Map<number, symbol>();
  let releasePresses: (() => void) | null = null;
  let field: { el: HTMLElement; release: () => void; timer: number } | null = null;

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
  const down = (e: PointerEvent) => { presses.delete(DRAG); press(e.pointerId); };
  const up = (e: PointerEvent) => lift(e.pointerId);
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
    if (!isField(el) || field?.el === el) return;
    leaveField();
    const timer = win.setInterval(() => { if (!el.isConnected || el.ownerDocument.activeElement !== el) leaveField(); }, FIELD_CHECK_MS);
    field = { el, release: acquireExternalHold(), timer };
  };
  const committed = (e: Event) => { if (field && e.target === field.el) win.setTimeout(leaveField, 0); };
  const key = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "TEXTAREA") committed(e); };

  win.addEventListener("pointerdown", down, true);
  win.addEventListener("pointerup", up, true);
  win.addEventListener("pointercancel", up, true);
  win.addEventListener("dragstart", dragStart, true);
  win.addEventListener("dragend", dragEnd, true);
  win.addEventListener("blur", allUp);
  win.addEventListener("input", typed, true);
  win.addEventListener("change", committed, true);
  win.addEventListener("focusout", committed, true);
  win.addEventListener("keydown", key, true);
  return () => {
    win.removeEventListener("pointerdown", down, true);
    win.removeEventListener("pointerup", up, true);
    win.removeEventListener("pointercancel", up, true);
    win.removeEventListener("dragstart", dragStart, true);
    win.removeEventListener("dragend", dragEnd, true);
    win.removeEventListener("blur", allUp);
    win.removeEventListener("input", typed, true);
    win.removeEventListener("change", committed, true);
    win.removeEventListener("focusout", committed, true);
    win.removeEventListener("keydown", key, true);
    allUp();
    leaveField();
  };
}

/** The editor's hold: a gesture or a field in progress, and `busy` (a write or an undo on its way). */
export function useEditHold(busy: boolean): void {
  useEffect(() => holdDuringGestures(window), []);
  useEffect(() => (busy ? acquireExternalHold() : undefined), [busy]);
}
