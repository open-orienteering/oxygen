import { EVENT_KINDS, type EventInfo, type EventKind } from "@oxygen/shared";

/** i18n keys in the `event` namespace for editable Oxygen event kinds. */
export const EVENT_KIND_LABEL_KEYS: Record<EventKind,
  | "eventKindCompetition"
  | "eventKindChampionship"
  | "eventKindInternational"
  | "eventKindNational"
  | "eventKindDistrict"
  | "eventKindLocal"
  | "eventKindClub"
  | "eventKindClubTraining"
  | "eventKindWeeklyCourse"
  | "eventKindTraining"
  | "eventKindOther"
> = {
  competition: "eventKindCompetition",
  championship: "eventKindChampionship",
  international: "eventKindInternational",
  national: "eventKindNational",
  district: "eventKindDistrict",
  local: "eventKindLocal",
  club: "eventKindClub",
  club_training: "eventKindClubTraining",
  weekly_course: "eventKindWeeklyCourse",
  training: "eventKindTraining",
  other: "eventKindOther",
} as const;

export function eventKindLabelKey(kind: EventKind) {
  return EVENT_KIND_LABEL_KEYS[kind];
}

export function eventKindDisplayLabel(
  event: Pick<EventInfo, "kind" | "kindCustom">,
  translate: (key: (typeof EVENT_KIND_LABEL_KEYS)[EventKind]) => string,
): string {
  return event.kind === "other"
    ? event.kindCustom
    : translate(eventKindLabelKey(event.kind));
}

export const EVENT_KIND_OPTIONS = EVENT_KINDS;
export type EventKindFilter = "all" | EventKind;

export function groupEvents(
  events: EventInfo[],
  todayIso: string,
): { upcoming: EventInfo[]; past: EventInfo[] } {
  const upcoming: EventInfo[] = [];
  const past: EventInfo[] = [];
  for (const event of events) {
    if (event.date >= todayIso) upcoming.push(event);
    else past.push(event);
  }
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  past.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return { upcoming, past };
}

export function filterEvents(
  events: EventInfo[],
  opts: { query: string; kind?: EventKindFilter; onlyMine?: boolean },
): EventInfo[] {
  const query = opts.query.trim().toLowerCase();
  const kind = opts.kind ?? "all";
  return events.filter((event) => {
    if (opts.onlyMine && event.ownedByMe !== true) return false;
    if (query) {
      const haystack =
        `${event.name} ${event.nameId} ${event.annotation} ${event.kind} ${event.kindCustom}`
          .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return kind === "all" || event.kind === kind;
  });
}

/**
 * What the selector says above a list it already shows
 * (docs/guide/platform.md "Event list offline"): nothing when the list is
 * current, a quiet "refreshing" while the saved list is being checked, and
 * why it is a saved list when the check failed. Without any list the page
 * shows its spinner or error panel instead ("none").
 */
const RECENT_MS = 60_000;

export type EventListStatus = "none" | "fresh" | "refreshing" | "offline" | "expired";

export function eventListStatus({
  hasData,
  isFetching,
  isError,
  confirmed,
  ageMs = Infinity,
  sessionState,
}: {
  hasData: boolean;
  isFetching: boolean;
  isError: boolean;
  /** The list shown is a server answer from since the page opened. */
  confirmed: boolean;
  /** How old the list shown is. A list from the last minute is not worth a note while it is checked. */
  ageMs?: number;
  sessionState: "ok" | "expired" | "unreachable";
}): EventListStatus {
  if (!hasData) return "none";
  if (sessionState === "expired") return "expired";
  // A failed check stays "offline" while it is retried (the query keeps
  // its error status until an answer arrives), so the strip does not flicker.
  if (confirmed) return "fresh";
  if (isError || sessionState === "unreachable") return "offline";
  if (ageMs < RECENT_MS) return "fresh";
  // A saved list being checked; one that is not being checked and has no
  // error has not been answered either (the server is silent).
  return isFetching ? "refreshing" : "offline";
}
