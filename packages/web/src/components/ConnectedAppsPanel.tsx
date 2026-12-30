import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@oxygen/api";
import { trpc } from "../lib/trpc";
import { useCurrentUser } from "../context/CurrentUserContext";
import { formatDate, formatDateTime } from "../lib/format";
import { useTimeAgo } from "../hooks/useTimeAgo";

type Connection = inferRouterOutputs<AppRouter>["connectedApps"]["list"][number];
type Call = inferRouterOutputs<AppRouter>["connectedApps"]["calls"][number];
type Scope = Connection["scopes"][number];

const SCOPES: readonly Scope[] = ["read", "write", "render", "people", "danger", "admin"];

const card = "bg-white rounded-2xl shadow-sm border border-slate-200 p-5";
const smallButton = "px-3 py-1.5 text-sm border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 cursor-pointer";
const primaryButton = "px-3 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 cursor-pointer";

/** Settings → Connected apps (docs/system/mcp.md §9.5): who may work in Oxygen for the user, how far, and what they did. */
export function ConnectedAppsPanel() {
  const { t } = useTranslation("connectedApps");
  const { user, authEnabled } = useCurrentUser();
  const [everybody, setEverybody] = useState(false);
  const state = trpc.connectedApps.state.useQuery();
  const list = trpc.connectedApps.list.useQuery({ everybody }, { enabled: authEnabled });
  if (!state.data) return <p className="text-sm text-slate-400">{state.isError ? state.error.message : t("loading", { ns: "common" })}</p>;
  if (!state.data.on) return <p data-testid="connected-apps-off" className="text-sm text-slate-600">{t("off", { reason: state.data.reason })}</p>;
  const { address, paused, whoMayConnect } = state.data;
  if (!address) {
    return (
      <section data-testid="connected-apps-local" className={`${card} text-sm text-slate-700 space-y-2`}>
        <h2 className="font-semibold text-slate-800">{t("localTitle")}</h2>
        <p>{t("localHint")}</p>
        <code className="block p-3 bg-slate-50 rounded-lg text-xs overflow-x-auto">claude mcp add --transport http oxygen {window.location.origin}/api/mcp</code>
      </section>
    );
  }
  const admin = Boolean(user?.isAdmin);
  return (
    <div data-testid="connected-apps-panel" className="space-y-4">
      <p className="text-sm text-slate-600">{t("intro")}</p>
      {paused && <p data-testid="connected-apps-paused" className="px-4 py-3 text-sm bg-amber-50 border border-amber-300 rounded-lg">{t("pausedNote")}</p>}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-800">{everybody ? t("everybody") : t("mine")}</h2>
          {admin && (
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" data-testid="connected-apps-everybody" checked={everybody} onChange={(e) => setEverybody(e.target.checked)} />
              {t("showEverybody")}
            </label>
          )}
        </div>
        {list.isError && <p className="text-sm text-red-600">{list.error.message}</p>}
        {list.data?.length === 0 && <p data-testid="connected-apps-none" className="text-sm text-slate-500">{t("none")}</p>}
        {list.data?.map((connection) => <ConnectionCard key={connection.id} connection={connection} admin={admin} />)}
      </section>

      {(admin || whoMayConnect === "members") && (
        <section className={`${card} text-sm text-slate-700 space-y-2`}>
          <h2 className="font-semibold text-slate-800">{t("addTitle")}</h2>
          <p>{t("addHint")}</p>
          <code data-testid="connected-apps-address" className="block p-3 bg-slate-50 rounded-lg text-xs overflow-x-auto">{address}</code>
        </section>
      )}
      {admin && <InstanceCard paused={paused} whoMayConnect={whoMayConnect} />}
    </div>
  );
}

function InstanceCard({ paused, whoMayConnect }: { paused: boolean; whoMayConnect: "members" | "admins" }) {
  const { t } = useTranslation("connectedApps");
  const utils = trpc.useUtils();
  const save = trpc.connectedApps.saveSettings.useMutation({ onSuccess: () => void utils.connectedApps.state.invalidate() });
  return (
    <section className={`${card} text-sm text-slate-700 space-y-3`}>
      <h2 className="font-semibold text-slate-800">{t("adminTitle")}</h2>
      <label className="flex flex-wrap items-center gap-3">
        {t("whoTitle")}
        <select
          data-testid="connected-apps-who"
          value={whoMayConnect}
          disabled={save.isPending}
          onChange={(e) => save.mutate({ whoMayConnect: e.target.value === "admins" ? "admins" : "members" })}
          className="px-3 py-1.5 border border-slate-200 rounded-lg bg-white"
        >
          <option value="members">{t("who_members")}</option>
          <option value="admins">{t("who_admins")}</option>
        </select>
      </label>
      <button type="button" data-testid="connected-apps-pause" className={smallButton} disabled={save.isPending} onClick={() => save.mutate({ paused: !paused })}>
        {paused ? t("resume") : t("pause")}
      </button>
      {save.isError && <p className="text-red-600">{save.error.message}</p>}
    </section>
  );
}

function ConnectionCard({ connection, admin }: { connection: Connection; admin: boolean }) {
  const { t } = useTranslation("connectedApps");
  const timeAgo = useTimeAgo();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState<"edit" | "end" | "activity" | null>(null);
  const toggle = (part: "edit" | "end" | "activity") => setOpen(open === part ? null : part);
  const revoke = trpc.connectedApps.revoke.useMutation({ onSuccess: () => void utils.connectedApps.list.invalidate() });
  return (
    <article data-testid="connected-app" className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-sm text-slate-600 space-y-1 min-w-0">
          <h3 className="font-semibold text-slate-900">
            {connection.name || connection.host}
            <span className="ml-2 font-normal text-slate-500">{connection.onComputer ? t("onComputer") : connection.host}</span>
          </h3>
          {!connection.mine && <p>{t("by", { name: connection.user.displayName })}</p>}
          <p data-testid="connected-app-scopes">{connection.scopes.map((scope) => t(`scope_${scope}`)).join(" · ")}</p>
          <p data-testid="connected-app-events">{connection.events ? connection.events.map(({ name }) => name).join(", ") : t("allEvents")}</p>
          <p className="text-xs text-slate-500">
            {connection.lastUsedAt ? t("lastUsed", { when: timeAgo(connection.lastUsedAt) }) : t("neverUsed")}
            {" · "}
            {t("approvedUntil", { date: formatDate(connection.approvedUntil) })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="connected-app-activity" className={smallButton} aria-expanded={open === "activity"} onClick={() => toggle("activity")}>
            {open === "activity" ? t("hideActivity") : t("activity")}
          </button>
          {connection.mine && (
            <button type="button" data-testid="connected-app-change" className={smallButton} aria-expanded={open === "edit"} onClick={() => toggle("edit")}>
              {t("change")}
            </button>
          )}
          <button type="button" data-testid="connected-app-end" className={smallButton} aria-expanded={open === "end"} onClick={() => toggle("end")}>
            {t("end")}
          </button>
        </div>
      </div>
      {open === "activity" && <Activity id={connection.id} />}
      {open === "edit" && <EditForm connection={connection} admin={admin} onDone={() => setOpen(null)} />}
      {open === "end" && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-slate-600">
          {t("endConfirm")}
          <button
            type="button"
            data-testid="connected-app-end-confirm"
            className="px-3 py-1.5 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 cursor-pointer"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate({ id: connection.id })}
          >
            {t("yesEnd")}
          </button>
          <button type="button" className={smallButton} onClick={() => setOpen(null)}>{t("cancel", { ns: "common" })}</button>
          {revoke.isError && <p className="text-red-600">{revoke.error.message}</p>}
        </div>
      )}
    </article>
  );
}

function EditForm({ connection, admin, onDone }: { connection: Connection; admin: boolean; onDone: () => void }) {
  const { t } = useTranslation("connectedApps");
  const utils = trpc.useUtils();
  const events = trpc.event.list.useQuery();
  const [scopes, setScopes] = useState<ReadonlySet<Scope>>(new Set(connection.scopes));
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(connection.events && new Set(connection.events.map(({ id }) => id)));
  const update = trpc.connectedApps.update.useMutation({
    onSuccess: () => {
      void utils.connectedApps.list.invalidate();
      onDone();
    },
  });
  const flipped = <T,>(set: ReadonlySet<T>, value: T) => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };
  const code = update.error?.data?.code;
  return (
    <form
      data-testid="connected-app-form"
      className="mt-4 pt-4 border-t border-slate-100 text-sm text-slate-700 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        update.mutate({ id: connection.id, scopes: [...scopes], events: chosen && [...chosen] });
      }}
    >
      {SCOPES.filter((scope) => scope !== "admin" || admin).map((scope) => (
        <label key={scope} className="flex items-start gap-3">
          <input type="checkbox" className="mt-1" data-testid={`scope-${scope}`} checked={scope === "read" || scopes.has(scope)} disabled={scope === "read"} onChange={() => setScopes(flipped(scopes, scope))} />
          <span>
            {t(`scope_${scope}`)}
            <span className="block text-xs text-slate-500">{t(`hint_${scope}`)}</span>
          </span>
        </label>
      ))}
      <div className="flex flex-wrap gap-4 pt-1">
        <label className="flex items-center gap-2">
          <input type="radio" name={`events-${connection.id}`} data-testid="events-all" checked={chosen === null} onChange={() => setChosen(null)} />
          {t("allEvents")}
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name={`events-${connection.id}`} data-testid="events-some" checked={chosen !== null} onChange={() => setChosen(chosen ?? new Set())} />
          {t("onlyThese")}
        </label>
      </div>
      {chosen && (
        <div className="max-h-64 overflow-auto border border-slate-200 rounded-lg p-3 space-y-1">
          {events.data?.map(({ id, name, date }) => (
            <label key={id} className="flex items-center gap-2">
              <input type="checkbox" checked={chosen.has(String(id))} onChange={() => setChosen(flipped(chosen, String(id)))} />
              {name}
              <span className="text-xs text-slate-500">{date}</span>
            </label>
          ))}
        </div>
      )}
      {chosen?.size === 0 && <p className="text-xs text-slate-500">{t("chooseEvents")}</p>}
      {update.error && <p className="text-red-600">{code === "FORBIDDEN" || code === "NOT_FOUND" ? t(`error_${code}`) : update.error.message}</p>}
      <div className="flex gap-2">
        <button type="submit" data-testid="connected-app-save" className={primaryButton} disabled={update.isPending || chosen?.size === 0}>{t("save", { ns: "common" })}</button>
        <button type="button" className={smallButton} onClick={onDone}>{t("cancel", { ns: "common" })}</button>
      </div>
    </form>
  );
}

function Activity({ id }: { id: string }) {
  const { t } = useTranslation("connectedApps");
  const calls = trpc.connectedApps.calls.useQuery({ id });
  /** The operation in words, the step of the sign-in, or what the tool is for. */
  const words = (call: Call): string => {
    if (call.tool === "auth") return t(`step_${call.op}` as "step_approved");
    if (call.summary) return call.summary;
    if (call.tool === "oxygen_render") return t("tool_render");
    if (call.tool === "oxygen_file") return t("tool_file");
    if (["oxygen_find", "oxygen_describe", "oxygen_events"].includes(call.tool)) return t("tool_search");
    return call.op ?? call.tool;
  };
  if (!calls.data) return <p className="mt-4 text-sm text-slate-400">{calls.isError ? calls.error.message : t("loading", { ns: "common" })}</p>;
  if (calls.data.length === 0) return <p className="mt-4 text-sm text-slate-500">{t("noActivity")}</p>;
  return (
    <ol data-testid="connected-app-calls" className="mt-4 pt-4 border-t border-slate-100 text-sm text-slate-700 space-y-1.5 max-h-96 overflow-auto">
      {calls.data.map((call) => (
        <li key={call.id} className="flex flex-wrap gap-x-3">
          <time className="text-xs leading-5 text-slate-500 tabular-nums">{formatDateTime(call.at)}</time>
          <span>{words(call)}</span>
          {call.eventNameId && <span className="text-slate-500">{call.eventNameId}</span>}
          {call.outcome !== "ok" && <span className="text-amber-700">{t(`outcome_${call.outcome}` as "outcome_refused")}</span>}
        </li>
      ))}
    </ol>
  );
}
