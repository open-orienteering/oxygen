/**
 * M5a (docs/course-print.md §6.3 "Export quality", "The tick"): the
 * quality radios are read-only without courses.edit while the Flatten tick
 * stays usable; a failed save reaches the surface's error line.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { mutationOptions, mutate } = vi.hoisted(() => ({
  mutationOptions: { current: null as null | { networkMode?: string; onError?: (e: Error) => void } },
  mutate: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ course: { getPrintQuality: { setData: vi.fn(), invalidate: vi.fn() } } }),
    course: {
      getPrintQuality: { useQuery: () => ({ data: { quality: "high" }, isLoading: false }) },
      setPrintQuality: {
        useMutation: (o: typeof mutationOptions.current) => {
          mutationOptions.current = o;
          return { mutate, isPending: false, variables: undefined };
        },
      },
    },
  },
}));

import { PrintExportSettings } from "../PrintExportSettings";

const render = (canEdit: boolean, onError = vi.fn()) =>
  renderToStaticMarkup(<PrintExportSettings ns="courses" testIdPrefix="course-export" canEdit={canEdit} flatten={false} onFlattenChange={vi.fn()} onError={onError} />);

/** The `<input>` tag carrying `testId`. */
const input = (html: string, testId: string) => new RegExp(`<input[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "";

describe("PrintExportSettings (M5a)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the event's quality; with courses.edit the radios are enabled", () => {
    const html = render(true);
    expect(input(html, "course-export-quality-high")).toContain("checked");
    for (const q of ["draft", "high", "original"]) expect(input(html, `course-export-quality-${q}`)).not.toContain("disabled");
  });

  it("without courses.edit the radios are read-only and the Flatten tick is not", () => {
    const html = render(false);
    for (const q of ["draft", "high", "original"]) expect(input(html, `course-export-quality-${q}`)).toContain("disabled");
    expect(input(html, "course-export-quality-high")).toContain("checked");
    expect(input(html, "course-export-flatten")).not.toContain("disabled");
  });

  it("a failed save goes to the surface's error line, at once even offline", () => {
    const onError = vi.fn();
    render(true, onError);
    expect(mutationOptions.current?.networkMode).toBe("always");
    mutationOptions.current?.onError?.(new Error("No permission"));
    expect(onError).toHaveBeenCalledWith("No permission");
  });
});
