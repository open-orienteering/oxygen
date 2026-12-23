/**
 * The Event page's restore points (docs/system/restore-points.md §6): the list,
 * making one, and what going back to one would change before it is done.
 * Nothing floats: the comparison opens under its point, in the page's flow.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@oxygen/api";
import { useCapabilities } from "../context/CapabilitiesContext";
import { formatDateTime } from "../lib/format";
import { trpc } from "../lib/trpc";

type RouterOutputs = inferRouterOutputs<AppRouter>;
type Point = RouterOutputs["restorePoint"]["list"][number];
type Preview = RouterOutputs["restorePoint"]["preview"];

const KINDS = ["controls", "courses", "classes", "maps", "objects", "images", "routes"] as const;
const WAYS = ["back", "changed", "away"] as const;
const button = "rounded-lg border px-3 py-1.5 text-sm font-medium cursor-pointer disabled:cursor-default disabled:opacity-50";

export function RestorePoints({ canRestore }: { canRestore: boolean }) {
  const { t } = useTranslation("event");
  const { has, loaded } = useCapabilities();
  const canMake = loaded && has("courses.edit");
  const lease = trpc.lease.status.useQuery(undefined, { enabled: canMake });
  // A venue box has none of its own.
  const shown = canMake && lease.data !== undefined && lease.data.nodeRole !== "venue";
  const list = trpc.restorePoint.list.useQuery(undefined, { enabled: shown });
  const utils = trpc.useUtils();
  const [label, setLabel] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const create = trpc.restorePoint.create.useMutation({
    onSuccess: async () => {
      setLabel("");
      await utils.restorePoint.list.invalidate();
    },
  });
  if (!shown) return null;

  return (
    <section data-testid="restore-points" aria-label={t("restorePoints")}>
      <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-3">{t("restorePoints")}</h2>
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <p className="text-xs text-slate-500">{t("restorePointsDescription")}</p>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({ label: label.trim() || undefined });
          }}
        >
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={120}
            aria-label={t("restorePointName")}
            placeholder={t("restorePointName")}
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm sm:max-w-xs"
          />
          <button type="submit" disabled={create.isPending} className={`${button} border-slate-300 text-slate-700 hover:bg-slate-50`}>
            {t("restorePointCreate")}
          </button>
          {create.data?.existing && <span role="status" className="text-xs text-slate-500">{t("restorePointExisting")}</span>}
          {create.error && <span role="alert" className="text-xs text-red-700">{t("restorePointFailed", { message: create.error.message })}</span>}
        </form>
        {list.error && <p role="alert" className="text-xs text-red-700">{t("restorePointFailed", { message: list.error.message })}</p>}
        {list.data?.length === 0 && <p className="text-sm text-slate-400">{t("restorePointsNone")}</p>}
        {list.data && list.data.length > 0 && (
          <ul className="divide-y divide-slate-100">
            {list.data.map((point) => (
              <li key={point.id} data-testid="restore-point" data-kind={point.kind} className="py-2">
                <PointRow point={point} open={open === point.id} onToggle={() => setOpen(open === point.id ? null : point.id)} />
                {open === point.id && <Comparison point={point} canRestore={canRestore} onDone={() => setOpen(null)} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function PointRow({ point, open, onToggle }: { point: Point; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation("event");
  const { controls, courses, maps } = point.counts;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-slate-900">
          {formatDateTime(point.createdAt)}
          {point.label && <span className="ml-2 font-medium">{point.label}</span>}
        </div>
        <div className="text-xs text-slate-500">
          {t(`restorePointKind_${point.kind}`)} · {t("restorePointControls", { count: controls })} · {t("restorePointCourses", { count: courses })} · {t("restorePointMaps", { count: maps })}
        </div>
      </div>
      <button type="button" aria-expanded={open} onClick={onToggle} className={`${button} border-slate-300 text-slate-700 hover:bg-slate-50`}>
        {t("restorePointCompare")}
      </button>
    </div>
  );
}

/** What going back would change, and the button that does it. */
function Comparison({ point, canRestore, onDone }: { point: Point; canRestore: boolean; onDone: () => void }) {
  const { t } = useTranslation("event");
  const utils = trpc.useUtils();
  // Never from the cache: it is what the button acts on.
  const preview = trpc.restorePoint.preview.useQuery({ id: point.id }, { gcTime: 0, staleTime: 0 });
  const restore = trpc.restorePoint.restore.useMutation({
    onSuccess: async () => {
      // The poll's own answer reads everything again and shows the line on top, here as in every other tab.
      await utils.competition.counterState.invalidate();
      onDone();
    },
    // It changed meanwhile, or became impossible: show how it is now.
    onError: () => preview.refetch(),
  });
  // It is read again when the window gets focus or the list moves, too: say so when it is not what was first shown.
  const [first, setFirst] = useState<string | null>(null);
  if (first === null && preview.data) setFirst(preview.data.state);
  if (preview.error) return <p role="alert" className="mt-2 text-sm text-red-700">{t("restorePointFailed", { message: preview.error.message })}</p>;
  if (!preview.data) return <p className="mt-2 text-sm text-slate-400">{t("restorePointComparing")}</p>;
  const { same, blocked, state } = preview.data;
  const code = restore.error?.data?.code;
  const known = code === "CONFLICT" || (code === "PRECONDITION_FAILED" && blocked.length > 0);

  return (
    <div data-testid="restore-point-comparison" className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
      {same ? <p className="text-sm text-slate-600">{t("restorePointSame")}</p> : <Differences preview={preview.data} />}
      {first !== null && first !== state && <p role="alert" className="text-sm text-amber-800">{t("restorePointChangedMeanwhile")}</p>}
      {restore.error && !known && <p role="alert" className="text-sm text-red-700">{t("restorePointFailed", { message: restore.error.message })}</p>}
      {!same && blocked.map(({ reason }) => (
        <p key={reason} data-testid="restore-point-blocked" data-reason={reason} className="text-sm text-amber-800">{t(`restorePointBlocked_${reason}`)}</p>
      ))}
      {!same && blocked.length === 0 && canRestore && (
        <>
          <p className="text-sm text-slate-600">{t("restorePointWarning")}</p>
          <button
            type="button"
            disabled={restore.isPending || preview.isFetching}
            onClick={() => restore.mutate({ id: point.id, expect: state })}
            className={`${button} border-red-700 bg-red-600 text-white hover:bg-red-700`}
          >
            {restore.isPending ? t("restorePointRestoring") : t("restorePointRestore", { when: formatDateTime(point.createdAt) })}
          </button>
        </>
      )}
      {!same && blocked.length === 0 && !canRestore && <p className="text-sm text-slate-500">{t("restorePointNoRight")}</p>}
    </div>
  );
}

function Differences({ preview: { parts, settings } }: { preview: Preview }) {
  const { t } = useTranslation("event");
  return (
    <>
      <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500">
          <tr>
            <td />
            {WAYS.map((way) => <th key={way} scope="col" className="py-1 pr-3 font-medium">{t(`restorePointWay_${way}`)}</th>)}
          </tr>
        </thead>
        <tbody>
          {KINDS.map((kind) => {
            const part = parts[kind];
            return part && (
              <tr key={kind} data-kind={kind} className="border-t border-slate-200 align-top">
                <th scope="row" className="py-1 pr-3 font-medium text-slate-700">{t(`restorePointPart_${kind}`)}</th>
                {WAYS.map((way) => (
                  <td key={way} data-way={way} className="py-1 pr-3 text-slate-600">
                    {part[way] > 0 && (
                      <>
                        <span className="tabular-nums">{part[way]}</span>
                        {part.names[way].length > 0 && <span className="ml-1.5 text-xs text-slate-500">{part.names[way].join(", ")}{part.names[way].length < part[way] ? " …" : ""}</span>}
                      </>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {settings && <p className="text-sm text-slate-600">{t("restorePointSettings")}</p>}
    </>
  );
}
