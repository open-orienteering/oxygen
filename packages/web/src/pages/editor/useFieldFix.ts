/** Field mode's GPS watch (docs/course-editor.md §9): running while `active`, stopped otherwise and on unmount; resilient (row L3: restarts after a timeout, pauses while the page is hidden). */

import { useEffect } from "react";
import { useGeolocationWatch } from "../../hooks/useGeolocationWatch";

export function useFieldFix(active: boolean) {
  const geo = useGeolocationWatch({ resilient: true });
  const { start, stop } = geo;
  useEffect(() => {
    if (active) start();
    else stop();
  }, [active, start, stop]);
  return geo;
}
