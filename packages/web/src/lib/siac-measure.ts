/**
 * Whether a USB station asks a SIAC to measure its battery at readout. Kept per
 * browser, on unless switched off in the reader dialog.
 */
const KEY = "oxygen-siac-measure";

export function getSiacMeasure(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setSiacMeasure(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // Private mode without storage: the default stays.
  }
}
