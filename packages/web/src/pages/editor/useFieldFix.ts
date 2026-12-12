/**
 * Field mode's GPS watch (docs/course-editor.md §9): running while `active`, stopped otherwise and on unmount;
 * resilient (row L3: restarts after a timeout, pauses while the page is hidden). Inside the Oxygen app
 * (docs/system/android-app.md) placing and collecting take the app's GPS instead, which keeps going with the
 * screen off; checking stays on the page's own GPS (the user's pick, 2026-12-12: the app's GPS only while placing
 * or collecting).
 */

import { useEffect } from "react";
import { useGeolocationWatch } from "../../hooks/useGeolocationWatch";
import type { FieldTask } from "../../lib/editor/field";

export function useFieldFix(active: boolean, task: FieldTask) {
  const geo = useGeolocationWatch({ resilient: true, native: task !== "check" });
  const { start, stop, native } = geo;
  // `native` is in the list: a new task can swap the watch, and the new one must be started.
  useEffect(() => {
    if (active) start();
    else stop();
  }, [active, start, stop, native]);
  return geo;
}
