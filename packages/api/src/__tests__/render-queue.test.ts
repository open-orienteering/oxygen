/** Pictures and prints share the print worker (docs/course-print.md §8.8). */
import { afterEach, expect, it } from "vitest";
import { inPictureQueue, LIMITS, MAX_WAITING, RenderBusyError } from "../course-maps/render-picture.js";
import { printGate, resetPrintWorkers } from "../course-maps/print-worker-host.js";

const usual = { ...LIMITS };
afterEach(async () => {
  Object.assign(LIMITS, usual);
  await resetPrintWorkers();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
function held() {
  let release!: () => void;
  const until = new Promise<void>((resolve) => (release = resolve));
  return { until, release };
}
const same = async (page: string) => page;

it("draws one at a time in order, lets four wait and turns the next away", async () => {
  const first = held();
  const log: string[] = [];
  const picture = (name: string, wait?: Promise<void>) =>
    inPictureQueue(async () => {
      log.push(name);
      await wait;
      return name;
    }, same);
  const all = [picture("0", first.until), ...Array.from({ length: MAX_WAITING }, (_, i) => picture(String(i + 1)))];
  await tick();
  expect(log).toEqual(["0"]);
  await expect(picture("one too many")).rejects.toBeInstanceOf(RenderBusyError);
  first.release();
  expect(await Promise.all(all)).toEqual(["0", "1", "2", "3", "4"]);
  expect(await picture("again")).toBe("again");
});

it("a print waits for one picture at most", async () => {
  const first = held();
  const log: string[] = [];
  const pictures = ["a", "b", "c"].map((name) =>
    inPictureQueue(async () => {
      if (name === "a") await first.until;
      log.push(name);
      return name;
    }, same),
  );
  await tick();
  const print = printGate(async () => log.push("print"));
  first.release();
  await Promise.all([...pictures, print]);
  expect(log).toEqual(["a", "print", "b", "c"]);
});

it("one that waited too long behind a print is told so and is not drawn afterwards", async () => {
  LIMITS.slotMs = 20;
  const print = held();
  const printing = printGate(() => print.until);
  let drawn = false;
  await expect(inPictureQueue(async () => { drawn = true; return "x"; }, same)).rejects.toMatchObject({ retryAfterS: 10 });
  print.release();
  await printing;
  await tick();
  expect(drawn).toBe(false);
  expect(await inPictureQueue(async () => "next", same)).toBe("next");
});

it("a composition that takes too long goes on without its caller, and is not rasterised", async () => {
  LIMITS.composeMs = 20;
  const slow = held();
  let composed = false;
  let rasterised = false;
  const picture = inPictureQueue(
    async () => {
      await slow.until;
      composed = true;
      return "x";
    },
    async () => (rasterised = true),
  );
  await expect(picture).rejects.toThrow("being prepared");
  slow.release();
  await tick();
  expect([composed, rasterised]).toEqual([true, false]);
});

it("a failure is the caller's, and frees the queue", async () => {
  for (let i = 0; i < MAX_WAITING + 2; i++) {
    await expect(inPictureQueue(async () => { throw new Error("broken"); }, same)).rejects.toThrow("broken");
    await expect(inPictureQueue(async () => "x", async () => { throw new Error("raster"); })).rejects.toThrow("raster");
  }
});
