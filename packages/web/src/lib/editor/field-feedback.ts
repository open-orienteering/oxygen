/**
 * The buzz and the beep of a GPS mark (docs/course-editor.md §9 "Field tasks", row L4). Vibration where the
 * browser has it (not Safari on iOS); a short tone through Web Audio, whose context iOS only lets run after a
 * tap: `unlockFieldAudio` is called from the tap that picks Place or Collect. Inside the Oxygen app
 * (docs/system/android-app.md) the app buzzes and beeps instead, since the page's own vibration and audio do not
 * run with the screen off.
 */

import { nativeChannel } from "../native-bridge";

let ctx: AudioContext | null = null;

/** Make (or resume) the audio context inside a user gesture. */
export function unlockFieldAudio(): void {
  try {
    const Ctor = typeof window !== "undefined" ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined;
    if (!Ctor) return;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume();
  } catch {
    ctx = null;
  }
}

/** A mark was made by GPS: buzz and beep where the device can. `label` (the control's code) goes into the app's track. */
export function signalFieldMark(label?: string): void {
  const app = nativeChannel();
  if (app) { app.post(label ? { type: "signal.mark", label } : { type: "signal.mark" }); return; }
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate([120, 80, 120]);
  } catch { /* no vibration */ }
  try {
    if (!ctx || ctx.state !== "running") return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch { /* no sound */ }
}
